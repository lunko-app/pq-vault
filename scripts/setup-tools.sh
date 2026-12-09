#!/usr/bin/env bash
# Pinned tools under $PQV_WORK/tools, checked against published digests: the Agave CLI (solana,
# solana-keygen, solana-test-validator, cargo-build-sbf) and Node.js. Nothing is installed system-wide.
# Also needed on the machine: git, gcc, make, python3, curl (and rustup's cargo for cargo-build-sbf).
set -euo pipefail
source "$(dirname "$0")/env.sh"
T="$PQV_WORK/tools"
mkdir -p "$T"

AGAVE=v4.4.2
AGAVE_SHA256=165d29fa81f8a0bce57c647124e38b3e0f1a03fedbb29c2d197df1a780467b1b # GitHub release asset digest
NODE=v24.15.0

if [ ! -x "$T/agave/solana-release/bin/solana" ]; then
  mkdir -p "$T/agave"
  curl -sSfL -o "$T/agave/release.tar.bz2" \
    "https://github.com/anza-xyz/agave/releases/download/$AGAVE/solana-release-x86_64-unknown-linux-gnu.tar.bz2"
  echo "$AGAVE_SHA256  $T/agave/release.tar.bz2" | sha256sum -c -
  tar -xjf "$T/agave/release.tar.bz2" -C "$T/agave" && rm "$T/agave/release.tar.bz2"
fi
if [ ! -x "$T/node/bin/node" ]; then
  curl -sSfL -o "$T/node.tar.xz" "https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz"
  curl -sSfL "https://nodejs.org/dist/$NODE/SHASUMS256.txt" | grep " node-$NODE-linux-x64.tar.xz\$" |
    sed "s# node-$NODE-linux-x64.tar.xz# $T/node.tar.xz#" | sha256sum -c -
  mkdir -p "$T/node" && tar -xJf "$T/node.tar.xz" -C "$T/node" --strip-components=1 && rm "$T/node.tar.xz"
fi
solana --version
cargo-build-sbf --version
node --version
