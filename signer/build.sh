#!/usr/bin/env bash
# Build the mldsa44 command-line signer against the pinned mldsa-native release (portable C backend).
set -euo pipefail
source "$(dirname "$0")/../scripts/env.sh"
SRC="$PQV_WORK/build/mldsa-native"
if [ ! -d "$SRC/.git" ]; then git clone -q "$MLDSA_NATIVE_REPO" "$SRC"; fi
git -C "$SRC" fetch -q --tags
git -C "$SRC" checkout -q "$MLDSA_NATIVE_TAG"
OUT="$PQV_WORK/bin"
mkdir -p "$OUT"
gcc -O2 -std=c99 -Wall -Wextra -Wpedantic -Werror=unused-result \
  -DMLD_CONFIG_PARAMETER_SET=44 -DMLD_CONFIG_NAMESPACE_PREFIX=mldsa44 -DMLD_CONFIG_INTERNAL_API_QUALIFIER=static \
  -I"$SRC/mldsa" "$(dirname "$0")/mldsa44.c" "$SRC/mldsa/mldsa_native.c" -o "$OUT/mldsa44"
echo "built $OUT/mldsa44 against mldsa-native $(git -C "$SRC" describe --tags) ($(git -C "$SRC" rev-parse --short HEAD))"
