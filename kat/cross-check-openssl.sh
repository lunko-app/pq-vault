#!/usr/bin/env bash
# Cross-check the signer CLI against an independent ML-DSA-44 implementation: OpenSSL (3.5 or later).
# A fresh random test seed (never a real key):
#   1. both derive the public key from the same 32-byte seed: the keys must be equal;
#   2. the CLI verifies OpenSSL's signatures (pure ML-DSA, empty context) of a 39-byte Vector message
#      ("vector:" + 32 bytes) and of 1,000 random bytes; OpenSSL verifies the CLI's signature of the
#      Vector message, and the CLI refuses to sign the random bytes (it signs Vector messages only);
#   3. a signature with one flipped byte is rejected by both.
#
# Variables: OPENSSL (default: openssl), MLDSA44 (command that runs the CLI), WORK (a folder both can
# read), WORK_FOR_CLI (the same folder as the CLI sees it, if its file system differs, e.g. WSL).
set -euo pipefail
OPENSSL="${OPENSSL:-openssl}"
MLDSA44="${MLDSA44:-mldsa44}"
WORK="${WORK:-$(mktemp -d)}"
WORK_FOR_CLI="${WORK_FOR_CLI:-$WORK}"
mkdir -p "$WORK"
cli() { $MLDSA44 "$@"; }
hexof() { od -An -v -tx1 "$1" | tr -d ' \n'; }
unhex() { printf '%s' "$1" | sed 's/../\\x&/g' | xargs -0 printf '%b'; }

echo "openssl: $($OPENSSL version)"
fails=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got $2, want $3)"; fails=$((fails + 1)); fi; }

$OPENSSL rand 32 > "$WORK/test.seed"
$OPENSSL genpkey -algorithm ML-DSA-44 -pkeyopt "hexseed:$(hexof "$WORK/test.seed")" -out "$WORK/test.pem" 2>/dev/null
$OPENSSL pkey -in "$WORK/test.pem" -pubout -out "$WORK/test.pub.pem"
$OPENSSL pkey -pubin -in "$WORK/test.pub.pem" -outform DER -out "$WORK/test.pub.der"
pk_openssl="$(hexof "$WORK/test.pub.der" | tail -c 2624)"   # the 1,312-byte key ends the SubjectPublicKeyInfo
pk_cli="$(cli pk "$WORK_FOR_CLI/test.seed")"
check "public key from the same seed: CLI = OpenSSL (1,312 bytes)" "$pk_cli" "$pk_openssl"

{ printf 'vector:'; $OPENSSL rand 32; } > "$WORK/m1.bin"
$OPENSSL rand 1000 > "$WORK/m2.bin"
for m in m1 m2; do
  msg="$(hexof "$WORK/$m.bin")"
  # OpenSSL signs, CLI verifies
  $OPENSSL pkeyutl -sign -inkey "$WORK/test.pem" -rawin -in "$WORK/$m.bin" -out "$WORK/$m.ossl.sig"
  sig_ossl="$(hexof "$WORK/$m.ossl.sig")"
  check "$m ($(wc -c < "$WORK/$m.bin") bytes): CLI verifies the OpenSSL signature" "$(printf '%s %s %s\n' "$pk_cli" "$msg" "$sig_ossl" | cli verify)" 1
  if [ "$m" = m1 ]; then
    # CLI signs the Vector message, OpenSSL verifies
    sig="$(printf '%s' "$msg" | cli sign "$WORK_FOR_CLI/test.seed")"
    unhex "$sig" > "$WORK/$m.cli.sig"
    if $OPENSSL pkeyutl -verify -pubin -inkey "$WORK/test.pub.pem" -rawin -in "$WORK/$m.bin" -sigfile "$WORK/$m.cli.sig" >/dev/null 2>&1; then r=1; else r=0; fi
    check "$m: OpenSSL verifies the CLI signature" "$r" 1
  else
    # Anything but a Vector message is refused
    if printf '%s' "$msg" | cli sign "$WORK_FOR_CLI/test.seed" >/dev/null 2>&1; then r=signed; else r=refused; fi
    check "$m: the CLI refuses to sign it (not a Vector message)" "$r" refused
    sig="$sig_ossl"
  fi
  # One flipped byte
  bad="$(printf '%s' "$sig" | sed 's/^\(.\{20\}\)\(..\)/\1ff/')"
  [ "$bad" != "$sig" ] || bad="$(printf '%s' "$sig" | sed 's/^\(.\{20\}\)\(..\)/\100/')"
  unhex "$bad" > "$WORK/$m.bad.sig"
  if $OPENSSL pkeyutl -verify -pubin -inkey "$WORK/test.pub.pem" -rawin -in "$WORK/$m.bin" -sigfile "$WORK/$m.bad.sig" >/dev/null 2>&1; then r=1; else r=0; fi
  check "$m: OpenSSL rejects a changed signature" "$r" 0
  check "$m: CLI rejects a changed signature" "$(printf '%s %s %s\n' "$pk_cli" "$msg" "$bad" | cli verify)" 0
done

rm -f "$WORK/test.seed" "$WORK/test.pem"
echo "RESULT: $([ "$fails" -eq 0 ] && echo PASS || echo "FAIL ($fails)")"
exit "$fails"
