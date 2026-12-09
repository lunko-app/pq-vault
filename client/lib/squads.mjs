// Instructions, addresses and accounts of the Squads Smart Account Program, encoded from its IDL
// (`sdk/smart-account/idl/squads_smart_account_program.json`) and program source at the commit in
// SOURCES.md. Only what the practice vault uses.
import { AccountRole, address, getProgramDerivedAddress } from '@solana/kit';

import {
  Reader,
  bool,
  bytes,
  concat,
  i64,
  instructionDiscriminator,
  option,
  pubkey,
  string,
  text,
  u128,
  u16,
  u32,
  u64,
  u8,
  vec,
} from './enc.mjs';
import { SYSTEM_PROGRAM } from './vector.mjs';

export const SQUADS = address(process.env.SQUADS_PROGRAM_ID ?? 'SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG');
/** SOL in a spending limit: the default public key. */
export const NATIVE_MINT = address('11111111111111111111111111111111');

export const Permission = { Initiate: 1, Vote: 2, Execute: 4, All: 7 };

const PREFIX = text('smart_account');
const pda = async (seeds) => (await getProgramDerivedAddress({ programAddress: SQUADS, seeds }))[0];

export const programConfigAddress = () => pda([PREFIX, text('program_config')]);
export const settingsAddress = (seed) => pda([PREFIX, text('settings'), u128(seed)]);
export const vaultAddress = (settings, index = 0) => pda([PREFIX, pubkey(settings), text('smart_account'), u8(index)]);
export const transactionAddress = (settings, index) => pda([PREFIX, pubkey(settings), text('transaction'), u64(index)]);
export const proposalAddress = (settings, index) =>
  pda([PREFIX, pubkey(settings), text('transaction'), u64(index), text('proposal')]);
export const policyAddress = (settings, seed) => pda([PREFIX, text('policy'), pubkey(settings), u64(seed)]);

const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;
const meta = (a, role) => ({ address: a, role });
const ix = (accounts, data) => ({ programAddress: SQUADS, accounts, data });
const signerEncoder = (s) => concat(pubkey(s.key), u8(s.mask));

// ── Smart account ────────────────────────────────────────────────────────

/** `create_smart_account`, autonomous (no settings authority). The new settings account rides as a remaining account. */
export function createSmartAccount({ programConfig, treasury, creator, settings, threshold, signers, timeLock }) {
  const data = concat(
    instructionDiscriminator('create_smart_account'),
    option(null, pubkey), // settings_authority: none, changes go through the signers
    u16(threshold),
    vec(signers, signerEncoder),
    u32(timeLock),
    option(null, pubkey), // rent_collector
    option(null, string), // memo
  );
  return ix(
    [
      meta(programConfig, WRITABLE),
      meta(treasury, WRITABLE),
      meta(creator, WRITABLE_SIGNER),
      meta(SYSTEM_PROGRAM, READONLY),
      meta(SQUADS, READONLY),
      meta(settings, WRITABLE),
    ],
    data,
  );
}

/**
 * A Squads transaction message for instructions the vault signs: the vault is the only signer, then the
 * writable accounts, then the read-only ones and the programs.
 */
export function vaultMessage(vault, instructions) {
  const writable = [];
  const readonly = [];
  const add = (list, a) => {
    if (a !== vault && !writable.includes(a) && !readonly.includes(a)) list.push(a);
  };
  for (const i of instructions) for (const m of i.accounts) if (m.role & 1) add(writable, m.address);
  for (const i of instructions) {
    for (const m of i.accounts) if (!(m.role & 1)) add(readonly, m.address);
    add(readonly, i.programAddress);
  }
  const keys = [vault, ...writable, ...readonly];
  const index = (a) => keys.indexOf(a);
  return concat(
    u8(1), // num_signers
    u8(1), // num_writable_signers
    u8(writable.length), // num_writable_non_signers
    u8(keys.length),
    ...keys.map(pubkey),
    u8(instructions.length),
    ...instructions.map((i) =>
      concat(u8(index(i.programAddress)), u8(i.accounts.length), ...i.accounts.map((m) => u8(index(m.address))), u16(i.data.length), i.data),
    ),
    u8(0), // address table lookups
  );
}

/** The accounts `execute_transaction` needs after its own: the message's keys in order. */
export function vaultMessageAccounts(vault, instructions) {
  const writable = [];
  const readonly = [];
  const add = (list, a) => {
    if (a !== vault && !writable.includes(a) && !readonly.includes(a)) list.push(a);
  };
  for (const i of instructions) for (const m of i.accounts) if (m.role & 1) add(writable, m.address);
  for (const i of instructions) {
    for (const m of i.accounts) if (!(m.role & 1)) add(readonly, m.address);
    add(readonly, i.programAddress);
  }
  return [meta(vault, WRITABLE), ...writable.map((a) => meta(a, WRITABLE)), ...readonly.map((a) => meta(a, READONLY))];
}

export function createTransaction({ settings, transaction, creator, rentPayer, accountIndex = 0, message }) {
  const data = concat(
    instructionDiscriminator('create_transaction'),
    u8(0), // CreateTransactionArgs::TransactionPayload
    u8(accountIndex),
    u8(0), // ephemeral signers
    bytes(message),
    option(null, string),
  );
  return ix(
    [
      meta(settings, WRITABLE),
      meta(transaction, WRITABLE),
      meta(creator, READONLY_SIGNER),
      meta(rentPayer, WRITABLE_SIGNER),
      meta(SYSTEM_PROGRAM, READONLY),
      meta(SQUADS, READONLY),
    ],
    data,
  );
}

export function createProposal({ settings, proposal, creator, rentPayer, transactionIndex }) {
  const data = concat(instructionDiscriminator('create_proposal'), u64(transactionIndex), bool(false));
  return ix(
    [
      meta(settings, READONLY),
      meta(proposal, WRITABLE),
      meta(creator, READONLY_SIGNER),
      meta(rentPayer, WRITABLE_SIGNER),
      meta(SYSTEM_PROGRAM, READONLY),
      meta(SQUADS, READONLY),
    ],
    data,
  );
}

export function approveProposal({ settings, signer, proposal, memo = null }) {
  const data = concat(instructionDiscriminator('approve_proposal'), option(memo, string));
  return ix(
    [
      meta(settings, READONLY),
      meta(signer, WRITABLE_SIGNER),
      meta(proposal, WRITABLE),
      meta(SYSTEM_PROGRAM, READONLY),
      meta(SQUADS, READONLY),
    ],
    data,
  );
}

export function executeTransaction({ settings, proposal, transaction, signer, messageAccounts }) {
  return ix(
    [
      meta(settings, WRITABLE),
      meta(proposal, WRITABLE),
      meta(transaction, READONLY),
      meta(signer, READONLY_SIGNER),
      meta(SQUADS, READONLY),
      ...messageAccounts,
    ],
    instructionDiscriminator('execute_transaction'),
  );
}

// ── Settings actions and policies ─────────────────────────────────────────

export const SettingsAction = {
  setTimeLock: (t) => concat(u8(3), u32(t)),
  /** PolicyCreate. The program derives the address from the settings' policy counter; `seed` is the next value. */
  policyCreate: ({ seed, payload, signers, threshold, timeLock }) =>
    concat(
      u8(7),
      u64(seed),
      payload,
      vec(signers, signerEncoder),
      u16(threshold),
      u32(timeLock),
      option(null, i64), // start: now
      option(null, () => new Uint8Array()), // no expiration
    ),
};

export const PolicyCreation = {
  /** SOL from vault `sourceIndex` to the listed destinations, at most `maxPerPeriod` lamports a day. */
  dailySolLimit: ({ sourceIndex = 0, start, maxPerPeriod, maxPerUse, destinations }) =>
    concat(
      u8(1), // PolicyCreationPayload::SpendingLimit
      pubkey(NATIVE_MINT),
      u8(sourceIndex),
      i64(start),
      option(null, i64), // expiration
      u8(1), // PeriodV2::Daily
      bool(false), // accumulate_unused
      u64(maxPerPeriod),
      u64(maxPerUse),
      bool(false), // enforce_exact_quantity
      option(null, () => new Uint8Array()), // usage state: fresh
      vec(destinations, pubkey),
    ),
  /** SettingsChange that allows one thing: set the time lock to exactly `timeLock`. */
  fixedTimeLock: (timeLock) =>
    concat(
      u8(2), // PolicyCreationPayload::SettingsChange
      vec([timeLock], (t) => concat(u8(3), option(t, u32))), // AllowedSettingsChange::ChangeTimeLock { Some(t) }
    ),
};

export const PolicyUse = {
  spendingLimit: ({ amount, destination }) => concat(u8(2), u64(amount), pubkey(destination), u8(9)),
  setTimeLock: (t) => concat(u8(3), bytes(u8(0)), vec([t], (x) => concat(u8(3), u32(x)))),
};

export function executeSettingsTransactionSync({ settings, rentPayer, signers, actions, extraAccounts = [] }) {
  const data = concat(
    instructionDiscriminator('execute_settings_transaction_sync'),
    u8(signers.length),
    vec(actions, (a) => a),
    option(null, string),
  );
  return ix(
    [
      meta(settings, WRITABLE),
      meta(rentPayer, WRITABLE_SIGNER),
      meta(SYSTEM_PROGRAM, READONLY),
      meta(SQUADS, READONLY),
      ...signers.map((s) => meta(s, READONLY_SIGNER)),
      ...extraAccounts,
    ],
    data,
  );
}

/** `execute_transaction_sync_v2` on a policy: the policy's own signers, then the policy's accounts. */
export function executePolicySync({ policy, signers, payload, accounts, accountIndex = 0 }) {
  const data = concat(
    instructionDiscriminator('execute_transaction_sync_v2'),
    u8(accountIndex),
    u8(signers.length),
    u8(1), // SyncPayload::Policy
    payload,
  );
  return ix([meta(policy, WRITABLE), meta(SQUADS, READONLY), ...signers.map((s) => meta(s, READONLY_SIGNER)), ...accounts], data);
}

// ── Accounts ────────────────────────────────────────────────────────────

export function decodeProgramConfig(data) {
  const r = new Reader(data, 8);
  return { smartAccountIndex: r.u128(), authority: r.pubkey(), creationFee: r.u64(), treasury: r.pubkey() };
}

export function decodeSettings(data) {
  const r = new Reader(data, 8);
  return {
    seed: r.u128(),
    settingsAuthority: r.pubkey(),
    threshold: r.u16(),
    timeLock: r.u32(),
    transactionIndex: r.u64(),
    staleTransactionIndex: r.u64(),
    archivalAuthority: r.option(() => r.pubkey()),
    archivableAfter: r.u64(),
    bump: r.u8(),
    signers: r.vec(() => ({ key: r.pubkey(), mask: r.u8() })),
    accountUtilization: r.u8(),
    policySeed: r.option(() => r.u64()),
  };
}

const PROPOSAL_STATUS = ['Draft', 'Active', 'Rejected', 'Approved', 'Executing', 'Executed', 'Cancelled'];

export function decodeProposal(data) {
  const r = new Reader(data, 8);
  const settings = r.pubkey();
  const transactionIndex = r.u64();
  const rentCollector = r.pubkey();
  const tag = r.u8();
  const timestamp = PROPOSAL_STATUS[tag] === 'Executing' ? null : r.i64();
  const bump = r.u8();
  return {
    settings,
    transactionIndex,
    rentCollector,
    status: PROPOSAL_STATUS[tag],
    timestamp,
    bump,
    approved: r.vec(() => r.pubkey()),
    rejected: r.vec(() => r.pubkey()),
  };
}
