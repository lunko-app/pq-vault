#!/usr/bin/env bash
# Run a practice-vault chain against PQV_RPC: devnet by default, or a local validator with
# PQV_RPC=http://127.0.0.1:8899. PQV_CHAIN picks the script: chain.mjs (three signers, the default) or
# two-member-chain.mjs (the wallet and the ML-DSA-44 key, as a phone runs it). Output goes to PQV_OUT
# (default: a new folder under $PQV_WORK/runs). Keys stay in PQV_KEYS and are never printed.
set -euo pipefail
. "$(dirname "$0")/env.sh"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

export PQV_VECTOR_PROGRAM="${PQV_VECTOR_PROGRAM:-$(solana-keygen pubkey "$PQV_KEYS/vector-program.json")}"
export PQV_MLDSA44="${PQV_MLDSA44:-$PQV_WORK/bin/mldsa44}"
case "$PQV_RPC" in *devnet*) export PQV_CLUSTER=devnet ;; *) export PQV_CLUSTER=local ;; esac
export PQV_OUT="${PQV_OUT:-$PQV_WORK/runs/$PQV_CLUSTER-$(date -u +%Y%m%dT%H%M%SZ)}"
export PQV_KEYS PQV_WORK PQV_RPC SQUADS_PROGRAM_ID

[ -x "$PQV_MLDSA44" ] || { echo "build the signer first (signer/build.sh)" >&2; exit 1; }
[ -f "$PQV_KEYS/recipient.json" ] || solana-keygen new --no-bip39-passphrase --silent -o "$PQV_KEYS/recipient.json" >/dev/null
chmod 600 "$PQV_KEYS"/* 2>/dev/null || true

# The client runs from a copy on the Linux file system, with its dependencies pinned by the lock file.
mkdir -p "$PQV_WORK/client"
cp -r "$REPO/client/." "$PQV_WORK/client/"
( cd "$PQV_WORK/client" && if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --loglevel=error; else npm install --no-audit --no-fund --loglevel=error; fi ) >/dev/null
[ -f "$REPO/client/package-lock.json" ] || cp "$PQV_WORK/client/package-lock.json" "$REPO/client/"

if [ "$PQV_CLUSTER" = local ]; then
  solana airdrop 50 "$(solana-keygen pubkey "$PQV_KEYS/payer.json")" -u "$PQV_RPC" >/dev/null
fi

mkdir -p "$(dirname "$PQV_OUT")"
# Which programs this run talks to: the ELF as deployed on the target cluster, hashed over the ELF's own
# length (a program account is zero-padded). Read-only.
provenance() {
  local tmp
  tmp="$(mktemp)"
  if solana program dump "$2" "$tmp" -u "$PQV_RPC" -k "$PQV_KEYS/payer.json" > /dev/null 2>&1; then
    python3 - "$1" "$2" "$tmp" <<'PY'
import hashlib, struct, sys
d = open(sys.argv[3], "rb").read()
shoff, = struct.unpack_from("<Q", d, 0x28)
shentsize, shnum = struct.unpack_from("<HH", d, 0x3A)
end = shoff + shentsize * shnum
print(f"{sys.argv[1]} {sys.argv[2]}: ELF {end} bytes, sha256 {hashlib.sha256(d[:end]).hexdigest()}")
PY
  else
    echo "$1 $2: not deployed on this cluster"
  fi
  rm -f "$tmp"
}
{
  echo "run: $PQV_CLUSTER, output $PQV_OUT"
  provenance squads "$SQUADS_PROGRAM_ID"
  provenance vector "$PQV_VECTOR_PROGRAM"
} | tee "$PQV_OUT.log"
cd "$PQV_WORK/client"
set +e
node "${PQV_CHAIN:-chain.mjs}" 2>&1 | tee -a "$PQV_OUT.log"
status=${PIPESTATUS[0]}
set -e
mkdir -p "$PQV_OUT" && mv "$PQV_OUT.log" "$PQV_OUT/chain.log"
exit "$status"
