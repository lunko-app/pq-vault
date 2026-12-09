#!/usr/bin/env bash
# Build the Vector verifier (MIT) at a pinned commit, under this deployment's own program address, as an
# SBPF v3 program.
#
# Why v3: SIMD-0500 ("Disable deployment of SBPF v0, v1 and v2 programs") is active on devnet since epoch
# 1224, so only v3 programs can be deployed there (mainnet: not active yet). Upstream builds v0 only,
# because some dependencies reach four syscalls through dynamic symbols, which a v3 build cannot link.
# Changes to the upstream source, all of them build plumbing (no program logic, no cryptography):
#   1. the program address in `declare_id!`;
#   2. the `static-syscalls` feature of solana-nostd-sha256, solana-nostd-keccak,
#      solana-nostd-secp256k1-recover and solana-winternitz (each crate ships it for SBPF v3);
#   3. brine-ed25519 0.7.0, which has no such feature: its one syscall declaration (sol_curve_multiscalar_mul)
#      is replaced by the same syscall from solana-define-syscall, which emits a static call on v3.
# PQV_SBPF_ARCH=v0 builds the unchanged upstream source (address aside), as upstream documents it.
set -euo pipefail
source "$(dirname "$0")/env.sh"

ARCH="${PQV_SBPF_ARCH:-v3}"
PROGRAM_ID="$(solana-keygen pubkey "$PQV_KEYS/vector-program.json")"
SRC="$PQV_WORK/build/vector"
BRINE_SHA256=536f8bb9c3ff933cec479bc6e2e109326aa0740a1bb24ac6064d142f85ae6195 # upstream Cargo.lock

rm -rf "$SRC"
git clone -q "$VECTOR_REPO" "$SRC"
git -C "$SRC" checkout -q "$VECTOR_COMMIT"
sed -i "s/$VECTOR_UPSTREAM_ID/$PROGRAM_ID/" "$SRC/programs/vector/src/lib.rs"
echo "upstream: $VECTOR_REPO @ $VECTOR_COMMIT"
echo "program id: $PROGRAM_ID; SBPF $ARCH"

if [ "$ARCH" = v3 ]; then
  mkdir -p "$SRC/patches"
  curl -sSfL -o "$SRC/patches/brine-ed25519-0.7.0.crate" https://static.crates.io/crates/brine-ed25519/brine-ed25519-0.7.0.crate
  echo "$BRINE_SHA256  $SRC/patches/brine-ed25519-0.7.0.crate" | sha256sum -c - > /dev/null
  tar -xzf "$SRC/patches/brine-ed25519-0.7.0.crate" -C "$SRC/patches"
  mv "$SRC/patches/brine-ed25519-0.7.0" "$SRC/patches/brine-ed25519"
  cp -r "$SRC/patches/brine-ed25519" "$SRC/patches/brine-ed25519.orig"
  python3 -I - "$SRC" <<'PY'
import sys
from pathlib import Path

src = Path(sys.argv[1])

def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        sys.exit(f"{path}: expected exactly one match for {old!r}")
    path.write_text(text.replace(old, new))

ws = src / "Cargo.toml"
replace(ws, 'solana-nostd-sha256 = "0.2.0"', 'solana-nostd-sha256 = { version = "0.2.0", features = ["static-syscalls"] }')
replace(ws, 'solana-nostd-keccak = "0.2.0"', 'solana-nostd-keccak = { version = "0.2.0", features = ["static-syscalls"] }')
replace(ws, 'solana-winternitz = { version = "0.3.0", default-features = false }',
        'solana-winternitz = { version = "0.3.0", default-features = false, features = ["static-syscalls"] }')
ws.write_text(ws.read_text() + '\n[patch.crates-io]\nbrine-ed25519 = { path = "patches/brine-ed25519" }\n')

replace(src / "programs/vector/Cargo.toml", 'solana-xmss = { workspace = true }\n',
        'solana-xmss = { workspace = true }\n'
        '# Only to switch on its static syscalls (it comes in through solana-secp256k1).\n'
        'solana-nostd-secp256k1-recover = { version = "0.2.0", features = ["static-syscalls"] }\n')

brine = src / "patches/brine-ed25519"
replace(brine / "src/curve.rs",
        '''    extern "C" {
        fn sol_curve_multiscalar_mul(
            curve_id: u64,
            scalars_addr: *const u8,
            points_addr: *const u8,
            points_len: u64,
            result_point_addr: *mut u8,
        ) -> u64;
    }
''',
        '''    // Static on SBPF v3, a dynamic symbol before it: solana-define-syscall decides.
    use solana_define_syscall::definitions::sol_curve_multiscalar_mul;
''')
toml = brine / "Cargo.toml"
toml.write_text(toml.read_text() + '''
[target.'cfg(any(target_arch = "bpf", target_os = "solana"))'.dependencies.solana-define-syscall]
version = "4"
''')
PY
  echo "== changes to the upstream source"
  git -C "$SRC" diff
  diff -ru "$SRC/patches/brine-ed25519.orig" "$SRC/patches/brine-ed25519" || true
  rm -rf "$SRC/patches/brine-ed25519.orig"
else
  git -C "$SRC" diff --stat
fi

cd "$SRC"
cargo-build-sbf --version
cargo build-sbf --arch "$ARCH" --manifest-path programs/vector/Cargo.toml
ls -l target/deploy/vector.so
sha256sum target/deploy/vector.so
