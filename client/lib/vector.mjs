// Instructions and digests of the Vector program for an ML-DSA-44 account.
// Adapted from Vector's TypeScript SDK (MIT, blueshift-gg/vector at the commit in SOURCES.md):
// `sdk/ts/src/instructions.ts`, `digest.ts` and `scheme.ts`, rewritten for @solana/kit instruction
// objects and without the SDK's JavaScript cryptography. Signing happens outside, in the native signer.
import { AccountRole, address, getProgramDerivedAddress } from '@solana/kit';

import { concat, pubkey, sha256, text, u16, u64, u8 } from './enc.mjs';

export const SYSVAR_INSTRUCTIONS = address('Sysvar1nstructions1111111111111111111111111');
export const SYSTEM_PROGRAM = address('11111111111111111111111111111111');

/** ML-DSA-44 with an empty FIPS 204 context, as the program verifies it. */
export const MLDSA44 = {
  id: 5,
  signatureLen: 2420,
  identityLen: 1312,
  storedIdentityLen: 1312 + 20544,
};

export const VECTOR_HEADER_LEN = 76; // nonce[32] seed[32] created[8] scheme bump system_bump pad
export const MAX_PERMITTED_DATA_INCREASE = 10_240;
export const NEVER_EXPIRES = 0xffff_ffff_ffff_ffffn;
const VALID_UNTIL_LEN = 8;
const ADVANCE = 0;
const PASSTHROUGH = 1;
const INITIALIZE = 2;

/** What every signature starts with, so a signature made for anything else is not an authorization. */
const SIGNED_PREFIX = text('vector:');

export const accountLen = () => VECTOR_HEADER_LEN + MLDSA44.storedIdentityLen;

/** The account of an ML-DSA-44 key: `["vector", [5], sha256(public key)]`. */
export async function findVectorAccount(programId, identity) {
  if (identity.length !== MLDSA44.identityLen) throw new Error(`public key must be ${MLDSA44.identityLen} bytes`);
  const [account] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [text('vector'), u8(MLDSA44.id), sha256(identity)],
  });
  return account;
}

/** The account's current nonce: the first 32 bytes of its data. */
export const nonceOf = (accountData) => accountData.subarray(0, 32);

/**
 * Every `initialize` that creates the account: the first carries the key, each later one grows the
 * account by what one instruction may allocate. Three for ML-DSA-44; they fit one v1 transaction.
 */
export function initializeInstructions(programId, payer, account, identity) {
  const accounts = [
    { address: payer, role: AccountRole.WRITABLE_SIGNER },
    { address: account, role: AccountRole.WRITABLE },
    { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
  ];
  const first = { programAddress: programId, accounts, data: concat(u8(INITIALIZE), u8(MLDSA44.id), identity) };
  const calls = Math.ceil(accountLen() / MAX_PERMITTED_DATA_INCREASE);
  const grow = () => ({ programAddress: programId, accounts, data: u8(INITIALIZE) });
  return [first, ...Array.from({ length: calls - 1 }, grow)];
}

/** `advance` for one account: verifies its signature over the transaction and moves its nonce. */
export function advanceInstruction(programId, account, signature, validUntil = NEVER_EXPIRES) {
  if (signature.length !== MLDSA44.signatureLen) {
    throw new Error(`signature must be ${MLDSA44.signatureLen} bytes, got ${signature.length}`);
  }
  return {
    programAddress: programId,
    accounts: [
      { address: account, role: AccountRole.WRITABLE },
      { address: SYSVAR_INSTRUCTIONS, role: AccountRole.READONLY },
    ],
    data: concat(u8(ADVANCE), u64(validUntil), signature),
  };
}

const isSigner = (role) => (role & 2) !== 0;
const isWritable = (role) => (role & 1) !== 0;
const role = (signer, writable) => (signer ? 2 : 0) | (writable ? 1 : 0);

/**
 * `passthrough`: run `subInstructions` with the vector account as a signer. Needs an `advance` listing
 * the account earlier in the same transaction; that advance's signature covers this instruction.
 */
export function passthroughInstruction(programId, account, subInstructions) {
  if (subInstructions.length === 0 || subInstructions.length > 255) throw new Error('1 to 255 sub-instructions');
  const accounts = [
    { address: SYSVAR_INSTRUCTIONS, role: AccountRole.READONLY },
    { address: account, role: AccountRole.READONLY },
  ];
  const parts = [u8(PASSTHROUGH), u8(1), u8(0), u8(subInstructions.length)];
  for (const ix of subInstructions) {
    accounts.push({ address: ix.programAddress, role: AccountRole.READONLY });
    for (const meta of ix.accounts) {
      // The program gives the vector account its signature during the call.
      accounts.push({ address: meta.address, role: role(isSigner(meta.role) && meta.address !== account, isWritable(meta.role)) });
    }
    if (ix.accounts.length > 255 || ix.data.length > 65_535) throw new Error('sub-instruction too large');
    parts.push(u8(ix.accounts.length), u16(ix.data.length), ix.data);
  }
  return { programAddress: programId, accounts, data: concat(...parts) };
}

/**
 * The instructions sysvar as the runtime writes it (`construct_instructions_data`): every account with
 * its flags merged over the whole transaction, the fee payer a writable signer; the footer is the
 * executing instruction's index.
 */
function instructionsSysvar(instructions, feePayer, currentIndex) {
  const flags = new Map([[feePayer, AccountRole.WRITABLE_SIGNER]]);
  for (const ix of instructions) {
    for (const meta of ix.accounts) flags.set(meta.address, (flags.get(meta.address) ?? 0) | meta.role);
  }
  const offsets = [];
  const body = [];
  let off = 2 + 2 * instructions.length;
  for (const ix of instructions) {
    offsets.push(off);
    const chunk = [u16(ix.accounts.length)];
    for (const meta of ix.accounts) {
      const merged = flags.get(meta.address);
      chunk.push(u8((isSigner(merged) ? 0x01 : 0) | (isWritable(merged) ? 0x02 : 0)), pubkey(meta.address));
    }
    chunk.push(pubkey(ix.programAddress), u16(ix.data.length), ix.data);
    const bytes = concat(...chunk);
    body.push(bytes);
    off += bytes.length;
  }
  return concat(u16(instructions.length), ...offsets.map(u16), ...body, u16(currentIndex));
}

/**
 * The message every signer of the advance at `advanceIndex` approves: the SHA-256 of the instructions
 * sysvar with that advance's signatures cut out (its `validUntil` stays in). Only the signatures' length
 * matters, so a placeholder of the right length gives the same message as the real signature.
 */
export function advanceMessage(instructions, advanceIndex, feePayer) {
  const sysvar = instructionsSysvar(instructions, feePayer, advanceIndex);
  const advance = instructions[advanceIndex];
  const view = new DataView(sysvar.buffer, sysvar.byteOffset);
  const offset = view.getUint16(2 + 2 * advanceIndex, true);
  const dataEnd = offset + 2 + 33 * advance.accounts.length + 32 + 2 + advance.data.length;
  const cut = advance.data.length - 1 - VALID_UNTIL_LEN;
  return sha256(sysvar.subarray(0, dataEnd - cut), sysvar.subarray(dataEnd));
}

/** What the key signs, after the prefix: `SHA256(message || nonce || vector account)`. */
export const signerDigest = (message, nonce, account) => sha256(message, nonce, pubkey(account));

/** The bytes handed to ML-DSA-44: `"vector:" || digest`, 39 bytes. */
export const signedMessage = (digest) => concat(SIGNED_PREFIX, digest);

/** A placeholder signature: same length as a real one, so the message is the same. */
export const placeholderSignature = () => new Uint8Array(MLDSA44.signatureLen);

/** Vector's own error codes (`ProgramError::Custom`). */
export const VECTOR_ERRORS = {
  0: 'NotTopLevel',
  1: 'NotAdvanced',
  2: 'KeyReused',
  3: 'LeafUsed',
  4: 'TreeExhausted',
  5: 'ForeignNonce',
  6: 'KeyRotates',
  7: 'FreshNonce',
  8: 'FreshVector',
  9: 'Expired',
};
