#!/usr/bin/env bash
# FIPS 204 known-answer tests of mldsa-native itself, at the pinned commit: the NIST ACVP vectors
# (keyGen from a 32-byte seed, sigGen, sigVer; ML-DSA-44, -65, -87), the KAT, functional and unit tests.
# Then the same vectors through our signer CLI (kat/run-cli-kat.py). Prints a summary; the full output of
# each upstream test goes to $PQV_WORK/kat-logs/.
set -euo pipefail
source "$(dirname "$0")/../scripts/env.sh"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$PQV_WORK/build/mldsa-native"
LOGS="$PQV_WORK/kat-logs"
mkdir -p "$LOGS"
if [ ! -d "$SRC/.git" ]; then git clone -q "$MLDSA_NATIVE_REPO" "$SRC"; fi
git -C "$SRC" cat-file -e "$MLDSA_NATIVE_COMMIT^{commit}" 2>/dev/null || git -C "$SRC" fetch -q --tags
git -C "$SRC" checkout -q "$MLDSA_NATIVE_COMMIT"
echo "mldsa-native $(git -C "$SRC" describe --tags) $(git -C "$SRC" rev-parse HEAD)"
echo "compiler: $(gcc --version | head -1); machine: $(uname -m); $(uname -sr)"
cd "$SRC"
make -s -j"$(nproc)" build > "$LOGS/build.log" 2>&1

echo "== ACVP (NIST ACVP-Server vectors, as mldsa-native's own client fetches them)"
python3 ./test/acvp/acvp_client.py -j "$(nproc)" > "$LOGS/acvp.log" 2>&1 && acvp=0 || acvp=$?
grep -E "ACVP-Server|version|ALL GOOD|FAIL|Error" "$LOGS/acvp.log" | head -12 | sed 's/^/   /'
echo "   exit $acvp"

for t in kat func unit; do
  make -s "run_$t" > "$LOGS/$t.log" 2>&1 && rc=0 || rc=$?
  echo "== $t tests: exit $rc"
  grep -iE "ok|pass|fail|error|ML-DSA|mldsa" "$LOGS/$t.log" | sort | uniq -c | sort -rn | head -8 | sed 's/^/   /'
done

echo "== the signer CLI on the same vectors"
ACVP_FILES="$(ls -d "$SRC"/test/acvp/.acvp-data/*/files | head -1)"
python3 -I "$HERE/run-cli-kat.py" "$PQV_WORK/bin/mldsa44" "$ACVP_FILES" | sed 's/^/   /'
