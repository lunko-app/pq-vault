#!/usr/bin/env bash
# Build the mldsa44 command-line signer: the shared core (pq_signer.c) on mldsa-native at the pinned
# commit (portable C backend), for the machine it runs on.
set -euo pipefail
source "$(dirname "$0")/../scripts/env.sh"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$PQV_WORK/build/mldsa-native"
if [ ! -d "$SRC/.git" ]; then git clone -q "$MLDSA_NATIVE_REPO" "$SRC"; fi
git -C "$SRC" cat-file -e "$MLDSA_NATIVE_COMMIT^{commit}" 2>/dev/null || git -C "$SRC" fetch -q --tags
git -C "$SRC" checkout -q "$MLDSA_NATIVE_COMMIT"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$MLDSA_NATIVE_COMMIT" ] || { echo "mldsa-native is not at the pinned commit" >&2; exit 1; }
OUT="$PQV_WORK/bin"
mkdir -p "$OUT"
gcc -O2 -std=c99 -Wall -Wextra -Wpedantic -Werror=unused-result \
  -DMLD_CONFIG_PARAMETER_SET=44 -DMLD_CONFIG_NAMESPACE_PREFIX=mldsa44 -DMLD_CONFIG_INTERNAL_API_QUALIFIER=static \
  -I"$HERE" -I"$SRC/mldsa" "$HERE/mldsa44.c" "$HERE/pq_signer.c" "$SRC/mldsa/mldsa_native.c" -o "$OUT/mldsa44"
echo "built $OUT/mldsa44 against mldsa-native $(git -C "$SRC" describe --tags) ($(git -C "$SRC" rev-parse HEAD))"
