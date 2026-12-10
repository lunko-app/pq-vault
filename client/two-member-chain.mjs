// The practice vault as a phone runs it, end to end, on devnet or a local validator.
//
// Two members: the person's wallet (Ed25519; initiate, vote, execute) and a post-quantum key (ML-DSA-44
// through a Vector account; vote only). Threshold 2 and a time lock, so a payout needs both keys and then
// waits. The wallet pays every fee, as a wallet does through Mobile Wallet Adapter, and the payout goes
// back to the wallet itself. Each transaction here is one the phone sends, in the same shape.
//
// PQV_MLDSA_SEED names the key: a local seed file, or, with PQV_MLDSA44 pointing at a wrapper that runs
// the signer on a phone, a path on that phone. Steps meant to fail are sent without preflight.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { address } from '@solana/kit';

import * as ML from './lib/mldsa.mjs';
import * as net from './lib/net.mjs';
import { createRun, pqTransaction, sol, systemTransfer } from './lib/run.mjs';
import * as S from './lib/squads.mjs';
import * as V from './lib/vector.mjs';

const KEYS = process.env.PQV_KEYS;
const OUT = process.env.PQV_OUT;
if (!KEYS || !OUT || !process.env.PQV_VECTOR_PROGRAM) throw new Error('PQV_KEYS, PQV_OUT and PQV_VECTOR_PROGRAM are required');
const VECTOR = address(process.env.PQV_VECTOR_PROGRAM);
const CLUSTER = process.env.PQV_CLUSTER ?? 'devnet';
const TIME_LOCK = Number(process.env.PQV_TIME_LOCK ?? 30); // seconds
const PAYOUT = 10_000_000n; // 0.01 SOL
const VAULT_FUNDING = 20_000_000n;
const WALLET_FLOOR = 150_000_000n; // what one run needs on the wallet: the key's account rent, the vault's funding, fees

const run = createRun({ title: 'Two-member practice vault run', cluster: CLUSTER });
const { step, check, facts } = run;

async function main() {
  const payer = await net.loadSigner(join(KEYS, 'payer.json')); // only tops the wallet up with practice SOL
  const wallet = await net.loadSigner(join(KEYS, 'member-a.json')); // the person's wallet: member and fee payer
  const seed = process.env.PQV_MLDSA_SEED ?? join(KEYS, 'mldsa44-two-member.seed');
  if (!process.env.PQV_MLDSA_SEED && !existsSync(seed)) writeFileSync(seed, randomBytes(32), { mode: 0o600 });
  const signVector = async (message) => ML.sign(seed, message);

  const identity = ML.publicKey(seed);
  const pq = await V.findVectorAccount(VECTOR, identity);
  Object.assign(facts, {
    cluster: CLUSTER,
    rpc: net.RPC_URL.replace(/api-key=[^&]+/, 'api-key=…'),
    squadsProgram: S.SQUADS,
    vectorProgram: VECTOR,
    walletAddress: wallet.address,
    pqAccountAddress: pq,
    timeLock: TIME_LOCK,
    payout: Number(PAYOUT),
  });
  console.log(`cluster ${CLUSTER}; wallet ${wallet.address}; post-quantum account ${pq} (public key ${identity.length} bytes)`);

  // ── 0. Practice SOL on the wallet ──────────────────────────────────────
  const have = await net.balance(wallet.address);
  if (have < WALLET_FLOOR) {
    const topUp = await net.build({ feePayer: payer.address, instructions: [systemTransfer(payer.address, wallet.address, WALLET_FLOOR - have)] });
    await step('SETUP', `Practice SOL for the wallet: ${sol(WALLET_FLOOR - have)}`, 'pass', () => net.send(topUp, [payer]));
  }
  const walletStart = await net.balance(wallet.address);

  // ── 1. Create: the key's account, the vault and its funding, one v1 transaction the wallet signs ──
  const programConfig = await S.programConfigAddress();
  const members = [
    { key: wallet.address, mask: S.Permission.All },
    { key: pq, mask: S.Permission.Vote },
  ];
  const needsInit = !(await net.accountData(pq));
  let settings;
  let vault;
  await step('CREATE', `Create the vault: the ML-DSA-44 key's account, two members, threshold 2, ${TIME_LOCK}-second time lock, ${sol(VAULT_FUNDING)} in`, 'pass', async () => {
    // The vault's address comes from the program's running account index; someone may take that index
    // between our read and our transaction, so read it again then.
    for (let attempt = 1; ; attempt++) {
      const config = S.decodeProgramConfig(await net.accountData(programConfig));
      facts.creationFee = Number(config.creationFee);
      settings = await S.settingsAddress(config.smartAccountIndex + 1n);
      vault = await S.vaultAddress(settings, 0);
      const create = await net.build({
        feePayer: wallet.address,
        version: 1,
        instructions: [
          ...(needsInit ? V.initializeInstructions(VECTOR, wallet.address, pq, identity) : []),
          S.createSmartAccount({ programConfig, treasury: config.treasury, creator: wallet.address, settings, threshold: 2, signers: members, timeLock: TIME_LOCK }),
          systemTransfer(wallet.address, vault, VAULT_FUNDING),
        ],
      });
      const r = await net.send(create, [wallet]);
      if (r.ok || attempt === 3) return r;
      console.log(`CREATE: account index ${config.smartAccountIndex + 1n} was taken (${r.error}); reading it again`);
    }
  });
  Object.assign(facts, { settingsAddress: settings, vaultAddress: vault });
  if (needsInit) {
    facts.pqAccountBytes = (await net.accountData(pq)).length;
    facts.pqAccountRent = Number(await net.balance(pq));
  }
  const s0 = S.decodeSettings(await net.accountData(settings));
  const shape = `${s0.signers.length} members, threshold ${s0.threshold}, time lock ${s0.timeLock} s`;
  const pqMember = s0.signers.find((m) => m.key === pq);
  check('SHAPE', 'Vault as created', s0.signers.length === 2 && s0.threshold === 2 && s0.timeLock === TIME_LOCK && pqMember?.mask === S.Permission.Vote, shape);

  // ── 2. Request: the wallet asks for a payout to itself ──────────────────
  const payoutIx = systemTransfer(vault, wallet.address, PAYOUT);
  const index = s0.transactionIndex + 1n;
  const transaction = await S.transactionAddress(settings, index);
  const proposal = await S.proposalAddress(settings, index);
  const request = await net.build({
    feePayer: wallet.address,
    instructions: [
      S.createTransaction({ settings, transaction, creator: wallet.address, rentPayer: wallet.address, message: S.vaultMessage(vault, [payoutIx]) }),
      S.createProposal({ settings, proposal, creator: wallet.address, rentPayer: wallet.address, transactionIndex: index }),
    ],
  });
  await step('REQ', `The wallet asks for a payout of ${sol(PAYOUT)} to itself (transaction #${index} + proposal)`, 'pass', () => net.send(request, [wallet]));
  const messageAccounts = S.vaultMessageAccounts(vault, [payoutIx]);
  const execute = () =>
    net.build({ feePayer: wallet.address, instructions: [S.executeTransaction({ settings, proposal, transaction, signer: wallet.address, messageAccounts })] });

  // ── 3. Confirmation 1 of 2: the wallet ─────────────────────────────────
  const byWallet = await net.build({ feePayer: wallet.address, instructions: [S.approveProposal({ settings, signer: wallet.address, proposal })] });
  await step('APP-W', 'Confirmation 1 of 2: the wallet approves (Ed25519)', 'pass', () => net.send(byWallet, [wallet]));
  await step('NEG-1', 'Payout with the wallet\'s confirmation only, without the post-quantum one', /InvalidProposalStatus/, async () =>
    net.send(await execute(), [wallet]),
  );

  // ── 4. Confirmation 2 of 2: the ML-DSA-44 key, in a v1 transaction the wallet pays for ──
  const byPq = await pqTransaction({ program: VECTOR, feePayer: wallet.address, pq, signVector, subInstructions: [S.approveProposal({ settings, signer: pq, proposal })] });
  const app = await step('APP-PQ', 'Confirmation 2 of 2: the ML-DSA-44 key approves through Vector; the wallet pays the fee (v1)', 'pass', () =>
    net.send(byPq.built, [wallet]),
  );
  facts.pqApproval = { bytes: app.bytes, computeUnits: app.computeUnits, fee: app.fee, signatureBytes: V.MLDSA44.signatureLen };
  const approved = S.decodeProposal(await net.accountData(proposal));
  if (approved.status !== 'Approved') throw new Error(`proposal is ${approved.status}, not Approved`);
  await step('NEG-2', `Payout before the ${TIME_LOCK}-second time lock ends`, /TimeLockNotReleased/, async () => net.send(await execute(), [wallet]));

  // ── 5. After the time lock: the payout, back to the wallet ─────────────
  await net.waitForClusterTime(Number(approved.timestamp) + TIME_LOCK + 1);
  const vaultBefore = await net.balance(vault);
  await step('EXEC', 'Payout after the time lock, to the wallet itself', 'pass', async () => net.send(await execute(), [wallet]));
  const paid = vaultBefore - (await net.balance(vault));
  check('PAID', 'The vault paid out', paid === PAYOUT, sol(paid));
  const executed = S.decodeProposal(await net.accountData(proposal));
  check('STATUS', 'Proposal after the payout', executed.status === 'Executed', executed.status);

  facts.walletSignatures = run.steps.filter((s) => s.signature && !s.id.startsWith('NEG') && s.id !== 'SETUP').length;
  facts.walletSpent = Number(walletStart - (await net.balance(wallet.address)));
  facts.vaultBalanceEnd = Number(await net.balance(vault));
}

let failure = null;
try {
  await main();
} catch (e) {
  failure = e.message;
  console.error(`STOPPED: ${e.message}`);
}
run.write(OUT, failure);
process.exit(failure ? 1 : 0);
