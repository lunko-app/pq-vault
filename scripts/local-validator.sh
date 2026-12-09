#!/usr/bin/env bash
# A local validator for rehearsals: the Squads Smart Account Program and its program config cloned from
# devnet as they are deployed there, and our Vector build at our program address. Runs in the background;
# stop it with `pkill -f solana-test-validator`.
set -euo pipefail
. "$(dirname "$0")/env.sh"

VECTOR_ID="$(solana-keygen pubkey "$PQV_KEYS/vector-program.json")"
SO="$PQV_WORK/build/vector/target/deploy/vector.so"
LEDGER="$PQV_WORK/ledger"
CONFIG="$(solana find-program-derived-address "$SQUADS_PROGRAM_ID" string:smart_account string:program_config | awk '{print $1}')"
[ -f "$SO" ] || { echo "build Vector first (scripts/build-vector.sh)" >&2; exit 1; }

# The program config (who may create accounts, the fee) as it is on devnet, saved once, so a run with a
# local Squads build needs no network.
CONFIG_JSON="$PQV_WORK/squads-check/devnet-program-config.json"
if [ ! -s "$CONFIG_JSON" ]; then
  mkdir -p "$(dirname "$CONFIG_JSON")"
  solana account "$CONFIG" -u devnet -k "$PQV_KEYS/payer.json" --output json > "$CONFIG_JSON"
fi

# PQV_SQUADS_SO: load this build of the Squads program instead (for example the mainnet binary from
# scripts/check-squads.sh), so the same chain runs against it.
if [ -n "${PQV_SQUADS_SO:-}" ]; then
  SQUADS_ARGS=(--upgradeable-program "$SQUADS_PROGRAM_ID" "$PQV_SQUADS_SO" none)
  SQUADS_FROM="$PQV_SQUADS_SO"
else
  SQUADS_ARGS=(--url https://api.devnet.solana.com --clone-upgradeable-program "$SQUADS_PROGRAM_ID")
  SQUADS_FROM="cloned from devnet"
fi

pkill -f solana-test-validator 2>/dev/null || true
sleep 1
nohup solana-test-validator --reset --quiet --ledger "$LEDGER" \
  "${SQUADS_ARGS[@]}" \
  --account "$CONFIG" "$CONFIG_JSON" \
  --bpf-program "$VECTOR_ID" "$SO" \
  --rpc-port 8899 > "$PQV_WORK/validator.log" 2>&1 &

for _ in $(seq 1 60); do
  if solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1; then
    echo "local validator up: $(solana cluster-version -u http://127.0.0.1:8899)"
    echo "squads $SQUADS_PROGRAM_ID ($SQUADS_FROM), vector $VECTOR_ID, program config $CONFIG"
    exit 0
  fi
  sleep 2
done
echo "validator did not start; see $PQV_WORK/validator.log" >&2
tail -20 "$PQV_WORK/validator.log" >&2
exit 1
