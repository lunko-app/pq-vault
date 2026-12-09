// RPC, keys and transactions: build (legacy or v1), sign, send, wait, and measure what landed.
import { readFileSync } from 'node:fs';

import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createDefaultRpcTransport,
  createKeyPairSignerFromBytes,
  createSolanaRpcFromTransport,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  signTransaction,
} from '@solana/kit';

import { Reader } from './enc.mjs';

export const RPC_URL = process.env.PQV_RPC ?? 'https://api.devnet.solana.com';
if (!/devnet|localhost|127\.0\.0\.1/.test(RPC_URL)) throw new Error('refusing to run: not a devnet or local endpoint');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rateLimited = (e) => e?.context?.statusCode === 429 || /\(429\)/.test(String(e?.message ?? ''));

/** The public devnet endpoint answers HTTP 429 when calls come too fast: wait and ask again (about a minute at most). */
function patient(transport) {
  return async (request) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await transport(request);
      } catch (e) {
        if (!rateLimited(e) || attempt >= 8) throw e;
        const wait = Math.min(16_000, 500 * 2 ** attempt);
        console.error(`rpc: HTTP 429 from the endpoint, asking again in ${wait / 1000} s`);
        await sleep(wait);
      }
    }
  };
}

export const rpc = createSolanaRpcFromTransport(patient(createDefaultRpcTransport({ url: RPC_URL })));
const CLOCK = address('SysvarC1ock11111111111111111111111111111111');

/** A signer from a key file (64-byte array, as solana-keygen writes it). The file is never printed. */
export async function loadSigner(path) {
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}

export async function accountData(a) {
  const { value } = await rpc.getAccountInfo(a, { encoding: 'base64', commitment: 'confirmed' }).send();
  return value ? Uint8Array.from(Buffer.from(value.data[0], 'base64')) : null;
}

export async function balance(a) {
  return (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value;
}

export async function rentExempt(size) {
  return rpc.getMinimumBalanceForRentExemption(BigInt(size)).send();
}

export async function slot() {
  return rpc.getSlot({ commitment: 'confirmed' }).send();
}

/** The cluster's own clock (Clock sysvar `unix_timestamp`), which the time lock is measured against. */
export async function clusterTime() {
  const r = new Reader(await accountData(CLOCK), 32);
  return Number(r.i64());
}

/** Wait until the cluster clock reaches `t`. */
export async function waitForClusterTime(t) {
  for (;;) {
    const now = await clusterTime();
    if (now >= t) return now;
    await sleep(Math.min(5000, Math.max(1000, (t - now) * 1000)));
  }
}

/**
 * Compile a transaction. v1 (SIMD-0385, up to 4,096 bytes) carries its compute and account-data limits
 * in the message; a limit left out is zero there, so both are always set.
 */
export async function build({ feePayer, instructions, version = 'legacy', computeUnitLimit = 1_400_000, loadedAccountsDataSizeLimit = 64 * 1024 * 1024 }) {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  let message = pipe(
    createTransactionMessage({ version }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  if (version === 1) {
    message = pipe(
      message,
      (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
      (m) => setTransactionMessageLoadedAccountsDataSizeLimit(loadedAccountsDataSizeLimit, m),
    );
  }
  return { transaction: compileTransaction(message), lastValidBlockHeight: lifetime.lastValidBlockHeight, version };
}

function reason(err, logs) {
  if (!err) return null;
  const anchor = logs.find((l) => l.includes('Error Code:'));
  if (anchor) return anchor.replace(/^Program log: /, '').replace(/\. Error Message:.*$/, '');
  const failed = [...logs].reverse().find((l) => / failed: /.test(l));
  return failed ? failed.replace(/^Program \S+ /, '') : JSON.stringify(err, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
}

/**
 * Sign with `signers`, send without preflight (a transaction meant to fail still lands, so its
 * signature is on the chain), wait for it, and read back what it cost.
 */
export async function send({ transaction, lastValidBlockHeight, version }, signers) {
  const signed = await signTransaction(
    signers.map((s) => s.keyPair),
    transaction,
  );
  const wire = getBase64EncodedWireTransaction(signed);
  const size = getTransactionEncoder().encode(signed).length;
  const signature = getSignatureFromTransaction(signed);
  const submit = () =>
    rpc.sendTransaction(wire, { encoding: 'base64', skipPreflight: true, preflightCommitment: 'confirmed', maxRetries: 0n }).send();
  await submit();
  let sentAt = Date.now();
  for (;;) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const s = value[0];
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) break;
    const height = await rpc.getBlockHeight({ commitment: 'confirmed' }).send();
    if (height > lastValidBlockHeight) throw new Error(`expired before landing: ${signature}`);
    if (Date.now() - sentAt > 4000) {
      await submit().catch(() => {});
      sentAt = Date.now();
    }
    await sleep(800);
  }
  let tx = null;
  for (let i = 0; i < 20 && !tx; i++) {
    tx = await rpc
      .getTransaction(signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 })
      .send()
      .catch(() => null);
    if (!tx) await sleep(1000);
  }
  if (!tx) throw new Error(`landed but not readable: ${signature}`);
  const logs = tx.meta.logMessages ?? [];
  return {
    signature,
    version: version === 1 ? 'v1' : 'legacy',
    bytes: size,
    computeUnits: Number(tx.meta.computeUnitsConsumed ?? 0n),
    fee: Number(tx.meta.fee),
    slot: Number(tx.slot),
    ok: tx.meta.err === null,
    error: reason(tx.meta.err, logs),
    logs,
  };
}
