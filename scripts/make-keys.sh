#!/usr/bin/env bash
# Devnet practice keys in PQV_KEYS (outside the repository, mode 600). Prints public keys only.
#   payer           fee payer, rent payer, upgrade authority of our Vector deployment
#   member-a        the phone key (Ed25519): initiate, vote, execute
#   member-b        the computer key (Ed25519): initiate, execute, no vote
#   everyday        the everyday wallet the daily top-up may pay
#   recipient       where the practice payout goes
#   vector-program  the program address of our Vector deployment
#   mldsa44.seed, mldsa44-foreign.seed   32-byte ML-DSA-44 seeds: the member key and a stranger's key
set -euo pipefail
source "$(dirname "$0")/env.sh"
mkdir -p "$PQV_KEYS" && chmod 700 "$PQV_KEYS"
for n in payer member-a member-b everyday recipient vector-program; do
  [ -f "$PQV_KEYS/$n.json" ] || solana-keygen new --no-bip39-passphrase --silent -o "$PQV_KEYS/$n.json" > /dev/null
  chmod 600 "$PQV_KEYS/$n.json"
  printf "%-16s %s\n" "$n" "$(solana-keygen pubkey "$PQV_KEYS/$n.json")"
done
for n in mldsa44 mldsa44-foreign; do
  [ -f "$PQV_KEYS/$n.seed" ] || (umask 077 && head -c 32 /dev/urandom > "$PQV_KEYS/$n.seed")
  chmod 600 "$PQV_KEYS/$n.seed"
  printf "%-16s %s\n" "$n" "32-byte seed; public key: $PQV_WORK/bin/mldsa44 pk <seed file>"
done
