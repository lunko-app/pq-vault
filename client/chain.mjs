// The practice vault, end to end, on devnet or a local validator.
//
// A Squads smart account with three signers: a phone key (Ed25519; initiate, vote, execute), a
// post-quantum key (ML-DSA-44 through a Vector account; vote) and a computer key (Ed25519; initiate,
// execute, no vote). Threshold 2, so a payout needs both the phone key and the post-quantum key.
//
// Every step that must fail is sent without preflight, so it lands and its signature is on the chain.
// Output: one line per step on stdout, and `steps.json` and `summary.md` in PQV_OUT.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { AccountRole, address } from '@solana/kit';

import * as ML from './lib/mldsa.mjs';
import * as net from './lib/net.mjs';
import * as S from './lib/squads.mjs';
import * as V from './lib/vector.mjs';

const KEYS = process.env.PQV_KEYS;
const OUT = process.env.PQV_OUT;
const VECTOR = address(process.env.PQV_VECTOR_PROGRAM);
const CLUSTER = process.env.PQV_CLUSTER ?? 'devnet';
const TIME_LOCK = Number(process.env.PQV_TIME_LOCK ?? 30); // seconds, practice value
const BRAKE = Number(process.env.PQV_BRAKE ?? 604_800); // the one value the brake may set: a week
const PAYOUT = 10_000_000n; // 0.01 SOL
const VAULT_FUNDING = 30_000_000n;
const DAILY_LIMIT = 5_000_000n;
const TOP_UP = 3_000_000n;
if (!KEYS || !OUT || !process.env.PQV_VECTOR_PROGRAM) throw new Error('PQV_KEYS, PQV_OUT and PQV_VECTOR_PROGRAM are required');

const { WRITABLE, READONLY, WRITABLE_SIGNER } = AccountRole;
const sol = (lamports) => `${(Number(lamports) / 1e9).toFixed(6)} SOL`;
const steps = [];
const facts = {};

function explorer(sig) {
  return CLUSTER === 'devnet' ? `https://explorer.solana.com/tx/${sig}?cluster=devnet` : null;
}

/**
 * Run one step. `expect` is 'pass' or a pattern the failure must match: a step meant to fail only
 * counts when it fails for that reason.
 */
async function step(id, title, expect, run) {
  const r = await run();
  const verdict = expect === 'pass' ? r.ok : !r.ok && expect.test(r.error ?? '');
  const entry = {
    id,
    title,
    expected: expect === 'pass' ? 'lands' : `fails: ${expect.source}`,
    outcome: r.ok ? 'landed' : 'failed',
    verdict: verdict ? 'as expected' : 'UNEXPECTED',
    signature: r.signature,
    version: r.version,
    bytes: r.bytes,
    computeUnits: r.computeUnits,
    fee: r.fee,
    slot: r.slot,
    error: r.error,
    explorer: explorer(r.signature),
  };
  steps.push(entry);
  console.log(
    `${verdict ? 'OK ' : 'BAD'} ${id.padEnd(7)} ${entry.outcome.padEnd(6)} ${String(r.bytes).padStart(5)} B ${String(r.computeUnits).padStart(8)} CU  ${r.signature}  ${title}${r.error ? `  [${r.error}]` : ''}`,
  );
  if (!verdict) {
    console.log(r.logs.slice(-12).join('\n'));
    throw new Error(`step ${id} did not go as expected`);
  }
  return r;
}

/** A state check with no transaction of its own. A failed check is recorded as a finding; the run goes on. */
function check(id, title, ok, value) {
  steps.push({ id, title, expected: 'state check', outcome: value, verdict: ok ? 'as expected' : 'FINDING' });
  console.log(`${ok ? 'OK ' : 'FND'} ${id.padEnd(7)} ${title}: ${value}`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const payer = await net.loadSigner(join(KEYS, 'payer.json'));
  const phone = await net.loadSigner(join(KEYS, 'member-a.json'));
  const computer = await net.loadSigner(join(KEYS, 'member-b.json'));
  const everyday = await net.loadSigner(join(KEYS, 'everyday.json'));
  const recipient = await net.loadSigner(join(KEYS, 'recipient.json'));
  // PQV_MLDSA_SEED: another member key, for a run that creates its account afresh.
  const seed = process.env.PQV_MLDSA_SEED ?? join(KEYS, 'mldsa44.seed');
  const foreignSeed = join(KEYS, 'mldsa44-foreign.seed'); // a second, unrelated test key
  for (const s of [seed, foreignSeed]) if (!existsSync(s)) writeFileSync(s, randomBytes(32), { mode: 0o600 });

  const identity = ML.publicKey(seed);
  const pq = await V.findVectorAccount(VECTOR, identity);
  Object.assign(facts, {
    cluster: CLUSTER,
    rpc: net.RPC_URL.replace(/api-key=[^&]+/, 'api-key=…'),
    squadsProgram: S.SQUADS,
    vectorProgram: VECTOR,
    feePayer: payer.address,
    phoneKey: phone.address,
    computerKey: computer.address,
    pqAccount: pq,
    everyday: everyday.address,
    recipient: recipient.address,
    timeLock: TIME_LOCK,
    brake: BRAKE,
  });
  console.log(`cluster ${CLUSTER}; payer ${payer.address} ${sol(await net.balance(payer.address))}`);
  console.log(`post-quantum account ${pq} (ML-DSA-44, public key ${identity.length} bytes)`);

  // ── 1. The post-quantum key's account ──────────────────────────────────
  if (!(await net.accountData(pq))) {
    const init = await net.build({ feePayer: payer.address, version: 1, instructions: V.initializeInstructions(VECTOR, payer.address, pq, identity) });
    await step('INIT', 'Create the ML-DSA-44 account (three initialize calls, one transaction)', 'pass', () => net.send(init, [payer]));
  } else {
    console.log('post-quantum account exists; initialisation measured in an earlier run');
  }
  const pqData = await net.accountData(pq);
  facts.pqAccountBytes = pqData.length;
  facts.pqAccountRent = Number(await net.balance(pq));

  // ── 2. The vault ───────────────────────────────────────────────────────
  const programConfig = await S.programConfigAddress();
  const members = [
    { key: phone.address, mask: S.Permission.All },
    { key: pq, mask: S.Permission.Vote },
    { key: computer.address, mask: S.Permission.Initiate | S.Permission.Execute },
  ];
  // The new account's address comes from the program's running account index. On a shared cluster
  // someone may take that index between our read and our transaction: then read it again.
  let settings;
  await step('VAULT', 'Create the smart account: three signers, threshold 2, open creation', 'pass', async () => {
    for (let attempt = 1; ; attempt++) {
      const config = S.decodeProgramConfig(await net.accountData(programConfig));
      facts.creationFee = Number(config.creationFee);
      settings = await S.settingsAddress(config.smartAccountIndex + 1n);
      const create = await net.build({
        feePayer: payer.address,
        instructions: [
          S.createSmartAccount({ programConfig, treasury: config.treasury, creator: payer.address, settings, threshold: 2, signers: members, timeLock: 0 }),
        ],
      });
      const r = await net.send(create, [payer]);
      if (r.ok || attempt === 3) return r;
      console.log(`VAULT: account index ${config.smartAccountIndex + 1n} was taken (${r.error}); reading it again`);
    }
  });
  const vault = await S.vaultAddress(settings, 0);
  Object.assign(facts, { settings, vault });
  const fund = await net.build({
    feePayer: payer.address,
    instructions: [systemTransfer(payer.address, vault, VAULT_FUNDING)],
  });
  await step('FUND', `Fund the vault with ${sol(VAULT_FUNDING)}`, 'pass', () => net.send(fund, [payer]));

  // ── 3. Policies and the time lock, in one synchronous settings change signed by the phone key and the PQ key
  const before = S.decodeSettings(await net.accountData(settings));
  const limitSeed = (before.policySeed ?? 0n) + 1n;
  const brakeSeed = limitSeed + 1n;
  const limitPolicy = await S.policyAddress(settings, limitSeed);
  const brakePolicy = await S.policyAddress(settings, brakeSeed);
  Object.assign(facts, { limitPolicy, brakePolicy });
  const now = await net.clusterTime();
  const policyActions = [
    S.SettingsAction.policyCreate({
      seed: limitSeed,
      payload: S.PolicyCreation.dailySolLimit({ start: now, maxPerPeriod: DAILY_LIMIT, maxPerUse: DAILY_LIMIT, destinations: [everyday.address] }),
      signers: [{ key: phone.address, mask: S.Permission.All }],
      threshold: 1,
      timeLock: 0,
    }),
    S.SettingsAction.policyCreate({
      seed: brakeSeed,
      payload: S.PolicyCreation.fixedTimeLock(BRAKE),
      signers: [phone.address, computer.address, pq].map((key) => ({ key, mask: S.Permission.All })),
      threshold: 1,
      timeLock: 0,
    }),
    S.SettingsAction.setTimeLock(TIME_LOCK),
  ];
  const syncSettings = S.executeSettingsTransactionSync({
    settings,
    rentPayer: payer.address,
    signers: [phone.address, pq],
    actions: policyActions,
    extraAccounts: [
      { address: limitPolicy, role: WRITABLE },
      { address: brakePolicy, role: WRITABLE },
    ],
  });
  const rules = await pqTransaction({ payer, pq, seed, subInstructions: [syncSettings] });
  await step('RULES', 'Phone key + PQ key, one transaction: daily top-up limit, brake rule, time lock', 'pass', () =>
    net.send(rules.built, [payer, phone]),
  );
  const s1 = S.decodeSettings(await net.accountData(settings));
  facts.settingsAfterRules = { threshold: s1.threshold, timeLock: s1.timeLock, signers: s1.signers };

  // ── 4. The payout: request → approvals → time lock → execution ─────────
  const payoutIx = systemTransfer(vault, recipient.address, PAYOUT);
  const p1 = await requestPayout({ payer, computer, settings, vault, payoutIx, id: 'REQ-1' });
  await approveClassic({ payer, phone, settings, proposal: p1.proposal, id: 'APP-A' });

  const execute1 = () =>
    net.build({
      feePayer: payer.address,
      instructions: [S.executeTransaction({ settings, proposal: p1.proposal, transaction: p1.transaction, signer: computer.address, messageAccounts: p1.messageAccounts })],
    });
  await step('NEG-1', 'Execute with the phone key\'s approval only (1 of 2)', /InvalidProposalStatus/, async () => net.send(await execute1(), [payer, computer]));

  const approveBy = (signer, memo = null) => S.approveProposal({ settings, signer, proposal: p1.proposal, memo });
  const byComputer = await net.build({ feePayer: payer.address, instructions: [approveBy(computer.address)] });
  await step('NEG-2', 'Computer key (no vote right) tries to approve', /Unauthorized/, () => net.send(byComputer, [payer, computer]));

  const noAdvance = await net.build({ feePayer: payer.address, instructions: [V.passthroughInstruction(VECTOR, pq, [approveBy(pq)])] });
  await step('NEG-3', 'Approve as the PQ account with no ML-DSA-44 signature at all', /custom program error: 0x1\b/, () => net.send(noAdvance, [payer]));

  const foreign = await pqTransaction({ payer, pq, seed: foreignSeed, subInstructions: [approveBy(pq)] });
  await step('NEG-4', 'Approve as the PQ account, signed by another ML-DSA-44 key', /missing required signature/i, () => net.send(foreign.built, [payer]));

  const signedForOther = await pqTransaction({ payer, pq, seed, subInstructions: [approveBy(pq)] });
  const tampered = await net.build({
    feePayer: payer.address,
    version: 1,
    instructions: [signedForOther.advance, V.passthroughInstruction(VECTOR, pq, [approveBy(pq, 'changed after signing')])],
  });
  await step('NEG-5', 'Valid PQ signature, but the transaction was changed after signing', /missing required signature/i, () => net.send(tampered, [payer]));

  const approvePq = await pqTransaction({ payer, pq, seed, subInstructions: [approveBy(pq)] });
  const app = await step('APP-PQ', 'PQ key approves: Vector advance (ML-DSA-44) + passthrough to Squads', 'pass', () => net.send(approvePq.built, [payer]));
  facts.pqApproval = { bytes: app.bytes, computeUnits: app.computeUnits, fee: app.fee, signatureBytes: V.MLDSA44.signatureLen };
  const approved = S.decodeProposal(await net.accountData(p1.proposal));
  if (approved.status !== 'Approved') throw new Error(`proposal is ${approved.status}, not Approved`);

  const replay = await net.build({ feePayer: payer.address, version: 1, instructions: approvePq.built.instructions });
  await step('NEG-6', 'Replay the used PQ signature in a new transaction', /missing required signature/i, () => net.send(replay, [payer]));

  await step('NEG-7', `Execute before the ${TIME_LOCK}-second time lock ends`, /TimeLockNotReleased/, async () => net.send(await execute1(), [payer, computer]));

  // ── 5a. «Щоденний» top-up within the daily limit, one key, one transaction (while the time lock runs)
  const topUp = (amount, destination) =>
    net.build({
      feePayer: payer.address,
      instructions: [
        S.executePolicySync({
          policy: limitPolicy,
          signers: [phone.address],
          payload: S.PolicyUse.spendingLimit({ amount, destination }),
          accounts: [
            { address: vault, role: WRITABLE },
            { address: destination, role: WRITABLE },
            { address: V.SYSTEM_PROGRAM, role: READONLY },
          ],
        }),
      ],
    });
  await step('TOPUP', `Top up «Щоденний» with ${sol(TOP_UP)}: phone key alone, one transaction`, 'pass', async () =>
    net.send(await topUp(TOP_UP, everyday.address), [payer, phone]),
  );
  await step('NEG-8', `Second top-up of ${sol(TOP_UP)} the same day: over the ${sol(DAILY_LIMIT)} limit`, /SpendingLimitInsufficientRemainingAmount/, async () =>
    net.send(await topUp(TOP_UP, everyday.address), [payer, phone]),
  );
  await step('NEG-9', 'Top-up rule used to pay another address', /InvalidDestination/, async () =>
    net.send(await topUp(1_000_000n, recipient.address), [payer, phone]),
  );

  // ── 4 (end). After the time lock: the payout goes through ──────────────
  await net.waitForClusterTime(Number(approved.timestamp) + TIME_LOCK + 1);
  const recipientBefore = await net.balance(recipient.address);
  await step('EXEC', 'Execute after the time lock: computer key executes the approved payout', 'pass', async () => net.send(await execute1(), [payer, computer]));
  facts.payoutReceived = Number((await net.balance(recipient.address)) - recipientBefore);

  // ── 5b. The brake: one key sets the time lock to the one allowed value ──
  const p2 = await requestPayout({ payer, computer, settings, vault, payoutIx, id: 'REQ-2' });
  await approveClassic({ payer, phone, settings, proposal: p2.proposal, id: 'APP-A2' });
  const approvePq2 = await pqTransaction({ payer, pq, seed, subInstructions: [S.approveProposal({ settings, signer: pq, proposal: p2.proposal })] });
  await step('APP-PQ2', 'PQ key approves the second payout', 'pass', () => net.send(approvePq2.built, [payer]));
  const approved2 = S.decodeProposal(await net.accountData(p2.proposal));

  const brake = (t) =>
    net.build({
      feePayer: payer.address,
      instructions: [
        S.executePolicySync({
          policy: brakePolicy,
          signers: [computer.address],
          payload: S.PolicyUse.setTimeLock(t),
          accounts: [
            { address: settings, role: WRITABLE },
            { address: payer.address, role: WRITABLE_SIGNER },
            { address: V.SYSTEM_PROGRAM, role: READONLY },
            { address: S.SQUADS, role: READONLY },
          ],
        }),
      ],
    });
  await step('BRAKE', `Computer key alone asks the brake rule for a ${BRAKE}-second time lock, one transaction`, 'pass', async () =>
    net.send(await brake(BRAKE), [payer, computer]),
  );
  await step('NEG-10', 'The brake rule asked for another value (90 days)', /SettingsChangeChangeTimelockViolation/, async () =>
    net.send(await brake(7_776_000), [payer, computer]),
  );
  const lockAfterBrake = S.decodeSettings(await net.accountData(settings)).timeLock;
  facts.timeLockAfterBrake = lockAfterBrake;
  check('BRAKE-STATE', `Vault time lock after the brake transaction (wanted ${BRAKE} s)`, lockAfterBrake === BRAKE, `${lockAfterBrake} s`);

  await net.waitForClusterTime(Number(approved2.timestamp) + TIME_LOCK + 1);
  const execute2 = await net.build({
    feePayer: payer.address,
    instructions: [S.executeTransaction({ settings, proposal: p2.proposal, transaction: p2.transaction, signer: computer.address, messageAccounts: p2.messageAccounts })],
  });
  if (lockAfterBrake === BRAKE) {
    await step('NEG-11', 'Approved payout after the old time lock: the brake holds it', /TimeLockNotReleased/, () => net.send(execute2, [payer, computer]));
  } else {
    const r = await step('EXEC-2', 'Approved payout after the old time lock (the brake did not take effect)', 'pass', () => net.send(execute2, [payer, computer]));
    check('BRAKE-HOLD', 'The brake held an already approved payout', !r.ok, r.ok ? 'payout executed' : 'payout held');
  }

  facts.vaultBalanceEnd = Number(await net.balance(vault));
  facts.everydayBalanceEnd = Number(await net.balance(everyday.address));
}

function systemTransfer(from, to, lamports) {
  const data = new Uint8Array(12);
  const v = new DataView(data.buffer);
  v.setUint32(0, 2, true); // SystemInstruction::Transfer
  v.setBigUint64(4, BigInt(lamports), true);
  return {
    programAddress: V.SYSTEM_PROGRAM,
    accounts: [
      { address: from, role: WRITABLE_SIGNER },
      { address: to, role: WRITABLE },
    ],
    data,
  };
}

/**
 * A v1 transaction in which the PQ key acts: `advance` (its ML-DSA-44 signature over the whole
 * transaction) and `passthrough` (the instructions, with the PQ account as signer).
 */
async function pqTransaction({ payer, pq, seed, subInstructions }) {
  const pass = V.passthroughInstruction(VECTOR, pq, subInstructions);
  const placeholder = V.advanceInstruction(VECTOR, pq, V.placeholderSignature());
  const message = V.advanceMessage([placeholder, pass], 0, payer.address);
  const nonce = V.nonceOf(await net.accountData(pq));
  const signature = ML.sign(seed, V.signedMessage(V.signerDigest(message, nonce, pq)));
  const advance = V.advanceInstruction(VECTOR, pq, signature);
  const built = await net.build({ feePayer: payer.address, version: 1, instructions: [advance, pass] });
  built.instructions = [advance, pass];
  return { built, advance, pass };
}

async function requestPayout({ payer, computer, settings, vault, payoutIx, id }) {
  const index = S.decodeSettings(await net.accountData(settings)).transactionIndex + 1n;
  const transaction = await S.transactionAddress(settings, index);
  const proposal = await S.proposalAddress(settings, index);
  const message = S.vaultMessage(vault, [payoutIx]);
  const built = await net.build({
    feePayer: payer.address,
    instructions: [
      S.createTransaction({ settings, transaction, creator: computer.address, rentPayer: payer.address, message }),
      S.createProposal({ settings, proposal, creator: computer.address, rentPayer: payer.address, transactionIndex: index }),
    ],
  });
  await step(id, `Computer key requests a payout of ${sol(PAYOUT)} (transaction #${index} + proposal)`, 'pass', () => net.send(built, [payer, computer]));
  return { index, transaction, proposal, messageAccounts: S.vaultMessageAccounts(vault, [payoutIx]) };
}

async function approveClassic({ payer, phone, settings, proposal, id }) {
  const built = await net.build({ feePayer: payer.address, instructions: [S.approveProposal({ settings, signer: phone.address, proposal })] });
  await step(id, 'Phone key approves (Ed25519)', 'pass', () => net.send(built, [payer, phone]));
}

function summary(error) {
  const rows = steps.map((s) =>
    s.signature
      ? `| ${s.id} | ${s.title} | ${s.expected} | ${s.outcome} | ${s.verdict} | ${s.version} | ${s.bytes} | ${s.computeUnits} | ${s.fee} | ${s.explorer ? `[${s.signature.slice(0, 12)}…](${s.explorer})` : s.signature} |`
      : `| ${s.id} | ${s.title} | ${s.expected} | ${s.outcome} | ${s.verdict} | | | | | |`,
  );
  const findings = steps.filter((s) => s.verdict === 'FINDING');
  return [
    `# Practice vault run: ${CLUSTER}, ${new Date().toISOString()}`,
    '',
    error ? `**Stopped: ${error}**` : findings.length ? `**Every transaction went as expected; findings: ${findings.map((s) => s.id).join(', ')}.**` : '**All steps went as expected.**',
    '',
    '| Step | What | Expected | Outcome | Verdict | Format | Bytes | Compute units | Fee (lamports) | Signature |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '```json',
    JSON.stringify(facts, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2),
    '```',
    '',
  ].join('\n');
}

let failure = null;
try {
  await main();
} catch (e) {
  failure = e.message;
  console.error(`STOPPED: ${e.message}`);
}
writeFileSync(join(OUT, 'steps.json'), JSON.stringify({ facts, steps, failure }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
writeFileSync(join(OUT, 'summary.md'), summary(failure));
process.exit(failure ? 1 : 0);
