#!/usr/bin/env bash
# Deploy our Vector build to devnet at our own program address (keypair in PQV_KEYS), the practice key as
# fee payer and upgrade authority. Devnet only: env.sh refuses any other endpoint.
set -euo pipefail
. "$(dirname "$0")/env.sh"
case "$PQV_RPC" in *devnet*) ;; *) echo "deploy-vector.sh deploys to devnet only" >&2; exit 1 ;; esac

SO="$PQV_WORK/build/vector/target/deploy/vector.so"
PROGRAM="$PQV_KEYS/vector-program.json"
PAYER="$PQV_KEYS/payer.json"
# A buffer keypair of our own, so an interrupted deploy resumes by running this script again (the CLI
# writes only the chunks the buffer does not hold yet) and no recovery phrase is printed.
BUFFER="$PQV_KEYS/vector-buffer.json"
ID="$(solana-keygen pubkey "$PROGRAM")"
[ -f "$SO" ] || { echo "build Vector first (scripts/build-vector.sh)" >&2; exit 1; }
[ -f "$BUFFER" ] || solana-keygen new --no-bip39-passphrase --silent -o "$BUFFER" > /dev/null
chmod 600 "$BUFFER"

echo "vector.so: $(stat -c %s "$SO") bytes, sha256 $(sha256sum "$SO" | cut -d' ' -f1)"
echo "program id: $ID; buffer: $(solana-keygen pubkey "$BUFFER")"
echo "payer: $(solana-keygen pubkey "$PAYER") $(solana balance -u "$PQV_RPC" -k "$PAYER")"
echo "rent for the program data: $(solana rent -u "$PQV_RPC" $(( $(stat -c %s "$SO") + 45 )) | head -1)"
if solana program show "$ID" -u "$PQV_RPC" -k "$PAYER" > /dev/null 2>&1; then
  echo "already deployed:"
  solana program show "$ID" -u "$PQV_RPC" -k "$PAYER" | sed 's/^/   /'
  exit 0
fi
# Writes go straight to the leaders over QUIC. The public devnet endpoint rate-limits a deploy sent
# through RPC (--use-rpc: HTTP 429 after a few dozen writes); set PQV_DEPLOY_USE_RPC=1 to use it anyway.
EXTRA=()
[ "${PQV_DEPLOY_USE_RPC:-0}" = 1 ] && EXTRA+=(--use-rpc)
start=$(date +%s)
solana program deploy "$SO" --program-id "$PROGRAM" --buffer "$BUFFER" -u "$PQV_RPC" -k "$PAYER" \
  --upgrade-authority "$PAYER" --max-sign-attempts 50 "${EXTRA[@]}"
echo "deploy took $(( $(date +%s) - start )) s"
solana program show "$ID" -u "$PQV_RPC" -k "$PAYER" | sed 's/^/   /'
echo "payer after deploy: $(solana balance -u "$PQV_RPC" -k "$PAYER")"
