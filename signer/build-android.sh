#!/usr/bin/env bash
# Build the mldsa44 command-line signer for Android with the NDK: the same core (pq_signer.c) and the
# same pinned mldsa-native commit as signer/build.sh. It runs the test vectors and real signatures on a
# phone over adb (kat/run-on-android.sh), without building an app.
#
#   ANDROID_NDK_HOME  the NDK (r27 was used)
#   ANDROID_ABI       arm64-v8a (default) or x86_64 (an emulator)
#   MLDSA_SRC         a mldsa-native checkout at $MLDSA_NATIVE_COMMIT; default $PQV_WORK/build/mldsa-native
#   OUT               output folder; default $PQV_WORK/bin
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/../scripts/env.sh"
ABI="${ANDROID_ABI:-arm64-v8a}"
API=24 # the signer needs no newer API: randomness comes from the getrandom system call
case "$ABI" in
  arm64-v8a) TRIPLE=aarch64-linux-android ;;
  x86_64) TRIPLE=x86_64-linux-android ;;
  *) echo "ANDROID_ABI must be arm64-v8a or x86_64" >&2; exit 1 ;;
esac
NDK="${ANDROID_NDK_HOME:?set ANDROID_NDK_HOME to the NDK}"
BIN_DIR="$(ls -d "$NDK"/toolchains/llvm/prebuilt/*/bin | head -1)"
SRC="${MLDSA_SRC:-$PQV_WORK/build/mldsa-native}"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$MLDSA_NATIVE_COMMIT" ] || { echo "mldsa-native at $SRC is not at the pinned commit" >&2; exit 1; }
OUT="${OUT:-$PQV_WORK/bin}"
mkdir -p "$OUT"
"$BIN_DIR/clang" --target="$TRIPLE$API" -O2 -std=c99 -Wall -Wextra -Wpedantic -Werror=unused-result -fPIE -pie \
  -DMLD_CONFIG_PARAMETER_SET=44 -DMLD_CONFIG_NAMESPACE_PREFIX=mldsa44 -DMLD_CONFIG_INTERNAL_API_QUALIFIER=static \
  -I"$HERE" -I"$SRC/mldsa" "$HERE/mldsa44.c" "$HERE/pq_signer.c" "$SRC/mldsa/mldsa_native.c" -o "$OUT/mldsa44-android-$ABI"
"$BIN_DIR/llvm-strip" "$OUT/mldsa44-android-$ABI"
echo "built $OUT/mldsa44-android-$ABI ($TRIPLE, API $API, NDK $(basename "$NDK")) against mldsa-native $MLDSA_NATIVE_COMMIT"
