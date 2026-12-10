// Bookkeeping shared by the chain scripts: one line per step on stdout, and `steps.json` and
// `summary.md` in the output folder. A step meant to fail only counts when it fails for the stated reason.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { AccountRole } from '@solana/kit';

import * as net from './net.mjs';
import * as V from './vector.mjs';

const { WRITABLE, WRITABLE_SIGNER } = AccountRole;

export const sol = (lamports) => `${(Number(lamports) / 1e9).toFixed(6)} SOL`;
const json = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);

export function createRun({ title, cluster }) {
  const steps = [];
  const facts = {};
  const explorer = (sig) => (cluster === 'devnet' && sig ? `https://explorer.solana.com/tx/${sig}?cluster=devnet` : null);

  /** `expect` is 'pass' or a pattern the failure must match. */
  async function step(id, what, expect, run) {
    const r = await run();
    const verdict = expect === 'pass' ? r.ok : !r.ok && expect.test(r.error ?? '');
    const entry = {
      id,
      title: what,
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
      `${verdict ? 'OK ' : 'BAD'} ${id.padEnd(7)} ${entry.outcome.padEnd(6)} ${String(r.bytes).padStart(5)} B ${String(r.computeUnits).padStart(8)} CU  ${r.signature}  ${what}${r.error ? `  [${r.error}]` : ''}`,
    );
    if (!verdict) {
      console.log(r.logs.slice(-12).join('\n'));
      throw new Error(`step ${id} did not go as expected`);
    }
    return r;
  }

  /** A state check with no transaction of its own; a failed one is recorded as a finding. */
  function check(id, what, ok, value) {
    steps.push({ id, title: what, expected: 'state check', outcome: value, verdict: ok ? 'as expected' : 'FINDING' });
    console.log(`${ok ? 'OK ' : 'FND'} ${id.padEnd(7)} ${what}: ${value}`);
  }

  function summary(error) {
    const rows = steps.map((s) =>
      s.signature
        ? `| ${s.id} | ${s.title} | ${s.expected} | ${s.outcome} | ${s.verdict} | ${s.version} | ${s.bytes} | ${s.computeUnits} | ${s.fee} | ${s.explorer ? `[${s.signature.slice(0, 12)}…](${s.explorer})` : s.signature} |`
        : `| ${s.id} | ${s.title} | ${s.expected} | ${s.outcome} | ${s.verdict} | | | | | |`,
    );
    const findings = steps.filter((s) => s.verdict === 'FINDING');
    return [
      `# ${title}: ${cluster}, ${new Date().toISOString()}`,
      '',
      error
        ? `**Stopped: ${error}**`
        : findings.length
          ? `**Every transaction went as expected; findings: ${findings.map((s) => s.id).join(', ')}.**`
          : '**All steps went as expected.**',
      '',
      '| Step | What | Expected | Outcome | Verdict | Format | Bytes | Compute units | Fee (lamports) | Signature |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...rows,
      '',
      '```json',
      json(facts),
      '```',
      '',
    ].join('\n');
  }

  function write(out, failure) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'steps.json'), json({ facts, steps, failure }));
    writeFileSync(join(out, 'summary.md'), summary(failure));
  }

  return { steps, facts, step, check, write };
}

export function systemTransfer(from, to, lamports) {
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
 * A v1 transaction in which the post-quantum key acts: `advance` (its ML-DSA-44 signature over the whole
 * transaction) and `passthrough` (the instructions, with the Vector account as signer). `signVector`
 * gets the 39-byte message Vector checks and returns the 2,420-byte signature, from wherever the key is.
 */
export async function pqTransaction({ program, feePayer, pq, signVector, subInstructions }) {
  const pass = V.passthroughInstruction(program, pq, subInstructions);
  const placeholder = V.advanceInstruction(program, pq, V.placeholderSignature());
  const message = V.advanceMessage([placeholder, pass], 0, feePayer);
  const nonce = V.nonceOf(await net.accountData(pq));
  const signature = await signVector(V.signedMessage(V.signerDigest(message, nonce, pq)));
  const advance = V.advanceInstruction(program, pq, signature);
  const built = await net.build({ feePayer, version: 1, instructions: [advance, pass] });
  return { built, advance, pass };
}
