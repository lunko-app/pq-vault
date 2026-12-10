#!/usr/bin/env bash
# The signer on an Android phone over adb, without building or installing an app:
#   1. push the NDK build (signer/build-android.sh) to /data/local/tmp/lunko-pq;
#   2. the NIST ACVP vectors through it (kat/run-cli-kat.py; every call runs on the phone);
#   3. its rules on the phone: a message that is not a Vector message is refused, a new seed file is mode 600;
#   4. with PQV_PHONE_CHAIN=1, a two-member practice-vault run (client/two-member-chain.mjs) whose
#      post-quantum vote is signed on the phone by a one-time practice key made there;
#   5. the folder, the key with it, is removed from the phone, and its absence is checked.
# Only adb push, shell and rm: nothing is installed, tapped or rebooted. Runs where the KAT runner and the
# client run (Linux or WSL); from WSL the Windows adb.exe works.
#
#   ADB              adb command (default: adb)
#   SERIAL           the device, when more than one is attached
#   ANDROID_BIN_DIR  folder holding mldsa44-android-<abi> (default: $PQV_WORK/bin)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/../scripts/env.sh"
ADB="${ADB:-adb}"
DIR=/data/local/tmp/lunko-pq
A() { "$ADB" ${SERIAL:+-s "$SERIAL"} "$@"; }
hostpath() { case "$ADB" in *.exe) wslpath -w "$1" ;; *) printf '%s' "$1" ;; esac; }
cleanup() {
  A shell -n rm -rf "$DIR" >/dev/null 2>&1 || true
  if [ -n "$(A shell -n ls -d "$DIR" 2>/dev/null | tr -d '\r')" ]; then echo "FAIL  $DIR is still on the phone"; else echo "removed $DIR from the phone (checked)"; fi
}

[ "$(A get-state 2>/dev/null | tr -d '\r')" = device ] || { echo "no phone attached (adb get-state)" >&2; exit 1; }
abi="$(A shell -n getprop ro.product.cpu.abi | tr -d '\r')"
echo "phone: $(A shell -n getprop ro.product.model | tr -d '\r'), Android $(A shell -n getprop ro.build.version.release | tr -d '\r'), $abi"
BIN="${ANDROID_BIN_DIR:-$PQV_WORK/bin}/mldsa44-android-$abi"
[ -f "$BIN" ] || { echo "no build for $abi: run signer/build-android.sh with ANDROID_ABI=$abi" >&2; exit 1; }
echo "signer: $(basename "$BIN"), sha256 $(sha256sum "$BIN" | cut -d' ' -f1)"

trap cleanup EXIT
A shell -n mkdir -p "$DIR"
A push "$(hostpath "$BIN")" "$DIR/mldsa44" >/dev/null 2>&1
A shell -n chmod 700 "$DIR/mldsa44"
echo "on the phone: sha256 $(A shell -n sha256sum "$DIR/mldsa44" | tr -d '\r' | cut -d' ' -f1)"

# The CLI as the KAT runner and the client call it, running on the phone. Only sign and verify read stdin.
WRAP="$PQV_WORK/mldsa44-on-phone"
{
  echo '#!/usr/bin/env bash'
  printf 'ADB=%q; SERIAL=%q; BIN=%q\n' "$ADB" "${SERIAL:-}" "$DIR/mldsa44"
  echo 'case "${1:-}" in sign|verify) n= ;; *) n=-n ;; esac'
  echo 'exec "$ADB" ${SERIAL:+-s "$SERIAL"} shell -T $n "$BIN" "$@"'
} > "$WRAP"
chmod 700 "$WRAP"

fails=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got $2, want $3)"; fails=$((fails + 1)); fi; }

echo "== ACVP on the phone"
ACVP_FILES="$(ls -d "$PQV_WORK"/build/mldsa-native/test/acvp/.acvp-data/*/files | head -1)"
python3 -I "$HERE/run-cli-kat.py" "$WRAP" "$ACVP_FILES" || fails=$((fails + 1))

echo "== the signer's rules on the phone"
"$WRAP" new-seed "$DIR/rules.seed"
# adb shell joins its arguments into one command line: a format with a space goes as one quoted string.
check "new-seed makes a 32-byte file, mode 600" "$(A shell -n "stat -c '%a %s' $DIR/rules.seed" | tr -d '\r')" "600 32"
if "$WRAP" new-seed "$DIR/rules.seed" 2>/dev/null; then r=overwrote; else r=refused; fi
check "new-seed refuses an existing file" "$r" refused
vmsg="$(printf 'vector:' | od -An -v -tx1 | tr -d ' \n')$(head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n')"
pk="$("$WRAP" pk "$DIR/rules.seed" | tr -d '\r')"
sig="$(printf '%s' "$vmsg" | "$WRAP" sign "$DIR/rules.seed" | tr -d '\r')"
check "a Vector message: signed on the phone, 2,420 bytes" "$(( ${#sig} / 2 ))" 2420
check "the phone's signature verifies on the phone" "$(printf '%s %s %s\n' "$pk" "$vmsg" "$sig" | "$WRAP" verify | tr -d '\r')" 1
if [ -x "$PQV_WORK/bin/mldsa44" ]; then
  check "the phone's signature verifies on this computer" "$(printf '%s %s %s\n' "$pk" "$vmsg" "$sig" | "$PQV_WORK/bin/mldsa44" verify)" 1
fi
other="$(head -c 1000 /dev/urandom | od -An -v -tx1 | tr -d ' \n')"
if printf '%s' "$other" | "$WRAP" sign "$DIR/rules.seed" >/dev/null 2>&1; then r=signed; else r=refused; fi
check "1,000 random bytes: refused (not a Vector message)" "$r" refused

if [ "${PQV_PHONE_CHAIN:-0}" = 1 ]; then
  echo "== a practice-vault run on $PQV_RPC with the vote signed on the phone"
  "$WRAP" new-seed "$DIR/vault.seed"
  PQV_CHAIN=two-member-chain.mjs PQV_MLDSA44="$WRAP" PQV_MLDSA_SEED="$DIR/vault.seed" \
    bash "$HERE/../scripts/run-chain.sh" || fails=$((fails + 1))
fi

echo "RESULT: $([ "$fails" -eq 0 ] && echo PASS || echo "FAIL ($fails)")"
exit "$fails"
