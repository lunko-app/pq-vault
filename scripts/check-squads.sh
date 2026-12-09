#!/usr/bin/env bash
# Question 1: is the Smart Account Program deployed on devnet the build of the main branch (policies included),
# and is account creation open there? Read-only: this script sends no transaction.
set -euo pipefail
source "$(dirname "$0")/env.sh"

OUT="$PQV_WORK/squads-check"
mkdir -p "$OUT"
SRC="$PQV_WORK/build/smart-account-program"
if [ ! -d "$SRC/.git" ]; then git clone -q "$SQUADS_REPO" "$SRC"; fi
git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q "$SQUADS_COMMIT"
echo "source: $SQUADS_REPO @ $SQUADS_COMMIT ($(git -C "$SRC" log -1 --format=%cI))"
echo "program commits since 2025-11-15:"
git -C "$SRC" log --format='   %h %cI %s' --since=2025-11-15 -- programs/
echo

rpc_url() { case "$1" in devnet) echo https://api.devnet.solana.com ;; *) echo https://api.mainnet-beta.solana.com ;; esac; }
block_time() {
  curl -s "$(rpc_url "$1")" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getBlockTime\",\"params\":[$2]}" |
    python3 -c 'import json,sys,datetime; t=json.load(sys.stdin).get("result"); print(datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if t else "unknown")'
}
# Hashes of a dumped program: of the ELF itself (its length from the section headers), and with trailing
# zeros stripped (the convention of solana-verify and OtterSec).
hashes() {
  python3 - "$1" <<'PY'
import hashlib, struct, sys
d = open(sys.argv[1], "rb").read()
shoff, = struct.unpack_from("<Q", d, 0x28)
shentsize, shnum = struct.unpack_from("<HH", d, 0x3A)
end = shoff + shentsize * shnum
s = d.rstrip(b"\0")
print(f"elf {end} bytes sha256 {hashlib.sha256(d[:end]).hexdigest()}; zero-stripped {len(s)} bytes sha256 {hashlib.sha256(s).hexdigest()}")
open(sys.argv[1] + ".elf", "wb").write(d[:end])
PY
}

for cluster in devnet mainnet-beta; do
  echo "== $cluster: program account"
  solana program show "$SQUADS_PROGRAM_ID" -u "$cluster" -k "$PQV_KEYS/payer.json" > "$OUT/$cluster-show.txt" 2>&1
  sed 's/^/   /' "$OUT/$cluster-show.txt"
  slot="$(awk -F': *' '/Last Deployed In Slot/ {print $2}' "$OUT/$cluster-show.txt")"
  echo "   last deployed: $(block_time "$cluster" "$slot")"
  solana program dump "$SQUADS_PROGRAM_ID" "$OUT/$cluster.so" -u "$cluster" -k "$PQV_KEYS/payer.json" > /dev/null
  echo "   $(hashes "$OUT/$cluster.so")"
done
echo
python3 - "$SRC/sdk/smart-account-core/test/fixtures/mainnet/PINNED.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
print(f"pinned by Squads' SDK (PINNED.json): soSha256 {p['soSha256']} soLength {p['soLength']} lastDeploySlot {p['lastDeploySlot']}")
PY
if cmp -s "$OUT/devnet.so.elf" "$OUT/mainnet-beta.so.elf"; then echo "devnet ELF == mainnet ELF: YES"; else echo "devnet ELF == mainnet ELF: NO"; fi
echo "OtterSec verification of the mainnet program:"
curl -s "https://verify.osec.io/status/$SQUADS_PROGRAM_ID" > "$OUT/osec-status.json" || true
python3 - "$OUT/osec-status.json" <<'PY'
import json, sys
try:
    s = json.load(open(sys.argv[1]))
    print("   " + ", ".join(f"{k}: {s[k]}" for k in ("is_verified", "on_chain_hash", "executable_hash", "repo_url", "commit", "last_verified_at") if k in s))
except Exception as e:
    print(f"   not readable ({e})")
PY
VERIFIED="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("commit",""))' "$OUT/osec-status.json" 2>/dev/null || true)"
if [ -n "$VERIFIED" ] && git -C "$SRC" cat-file -e "$VERIFIED^{commit}" 2>/dev/null; then
  changed="$(git -C "$SRC" diff --stat "$VERIFIED" "$SQUADS_COMMIT" -- programs/ | tail -1)"
  echo "   programs/ between the verified commit and $SQUADS_COMMIT: ${changed:-no change}"
fi
echo

echo "== every instruction of the main-branch source, as its log name in each binary (devnet / mainnet)"
grep -o "pub fn [a-z_0-9]*" "$SRC/programs/squads_smart_account_program/src/lib.rs" | sed 's/pub fn //' |
  python3 -c 'import sys; [print("".join(w.capitalize() for w in l.strip().split("_"))) for l in sys.stdin]' | sort -u > "$OUT/source-ix.txt"
strings -n 4 "$OUT/devnet.so.elf" > "$OUT/devnet-strings.txt"
strings -n 4 "$OUT/mainnet-beta.so.elf" > "$OUT/mainnet-strings.txt"
missing=0
while read -r n; do
  d="$(grep -c -- "$n" "$OUT/devnet-strings.txt" || true)"
  m="$(grep -c -- "$n" "$OUT/mainnet-strings.txt" || true)"
  [ "$d" -gt 0 ] || missing=$((missing + 1))
  printf "   %-36s %s / %s\n" "$n" "$d" "$m"
done < "$OUT/source-ix.txt"
echo "   source instructions: $(wc -l < "$OUT/source-ix.txt"); absent from the devnet binary: $missing"
for s in SettingsChangePolicy SpendingLimitPolicy InternalFundTransferPolicy ProgramInteractionPolicy PolicyCreate; do
  printf "   %-36s devnet %s / mainnet %s\n" "$s" "$(grep -c -- "$s" "$OUT/devnet-strings.txt" || true)" "$(grep -c -- "$s" "$OUT/mainnet-strings.txt" || true)"
done
echo

echo "== devnet ProgramConfig (who may create, and the fee)"
CFG="$(solana find-program-derived-address "$SQUADS_PROGRAM_ID" string:smart_account string:program_config | awk '{print $1}')"
solana account "$CFG" -u devnet -k "$PQV_KEYS/payer.json" --output json > "$OUT/devnet-program-config.json"
python3 - "$OUT/devnet-program-config.json" "$CFG" <<'PY'
import base64, json, sys
A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def b58(b):
    n = int.from_bytes(b, "big"); s = ""
    while n:
        n, r = divmod(n, 58); s = A[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s
acc = json.load(open(sys.argv[1]))["account"]
d = base64.b64decode(acc["data"][0])
# ProgramConfig: 8-byte discriminator, smart_account_index u128, authority, smart_account_creation_fee u64, treasury, reserved
print("   program_config", sys.argv[2], "owner", acc["owner"], "bytes", len(d))
print("   smart_account_index", int.from_bytes(d[8:24], "little"))
print("   authority", b58(d[24:56]))
print("   smart_account_creation_fee (lamports)", int.from_bytes(d[56:64], "little"))
print("   treasury", b58(d[64:96]))
PY
echo "   creation in the source: any signer may call create_smart_account (instructions/smart_account_create.rs);"
echo "   the chain run (client/chain.mjs, step VAULT) creates one with a fresh key."
