// ML-DSA-44 through the native signer (`signer/mldsa44`, built on mldsa-native). The seed stays in its
// file; this module never reads it, and no key or seed is ever printed.
import { spawnSync } from 'node:child_process';

import { fromHex, hex } from './enc.mjs';

const BIN = process.env.PQV_MLDSA44 ?? `${process.env.PQV_WORK}/bin/mldsa44`;

function run(args, input) {
  const r = spawnSync(BIN, args, { input, encoding: 'utf8', maxBuffer: 1 << 20 });
  if (r.status !== 0) throw new Error(`mldsa44 ${args[0]} failed: ${(r.stderr || '').trim() || r.status}`);
  return r.stdout.trim();
}

/** The 1,312-byte public key of the key in `seedPath` (FIPS 204 key generation from a 32-byte seed). */
export function publicKey(seedPath) {
  const pk = fromHex(run(['pk', seedPath]));
  if (pk.length !== 1312) throw new Error('unexpected public key length');
  return pk;
}

/** A 2,420-byte ML-DSA-44 signature of `message` (pure, empty context); the signer checks it before returning. */
export function sign(seedPath, message) {
  const sig = fromHex(run(['sign', seedPath], hex(message)));
  if (sig.length !== 2420) throw new Error('unexpected signature length');
  return sig;
}
