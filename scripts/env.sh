# Shared environment for the scripts in this repository. They run in Linux (WSL or a CI runner).
# Every path can be overridden from the caller's environment.
export PQV_WORK="${PQV_WORK:-$HOME/lunko-pq-work}"                    # tools, upstream sources, builds
export PQV_KEYS="${PQV_KEYS:-$HOME/.config/lunko-pq-vault/devnet}"    # devnet keys: never inside this repository
export PQV_RPC="${PQV_RPC:-https://api.devnet.solana.com}"            # devnet only
export PATH="$PQV_WORK/tools/agave/solana-release/bin:$PQV_WORK/tools/node/bin:$HOME/.cargo/bin:$PATH"

# Some WSL images have /lib as a plain directory instead of a link to /usr/lib, so the linker script of
# libc.so (which names /lib/x86_64-linux-gnu/libc.so.6) breaks every native link. Point the linker at a
# copy of that script with /usr paths, without touching the system.
if [ ! -e /lib/x86_64-linux-gnu/libc.so.6 ] && [ -e /usr/lib/x86_64-linux-gnu/libc.so.6 ]; then
  FIX="$PQV_WORK/tools/libc-fix"
  mkdir -p "$FIX/bin"
  # Copies of every linker script that names /lib/x86_64-linux-gnu, rewritten to /usr/lib/x86_64-linux-gnu.
  for s in $(grep -l -s "/lib/x86_64-linux-gnu/" /usr/lib/x86_64-linux-gnu/*.so 2>/dev/null); do
    file -b "$s" | grep -q "ASCII text" && sed 's#\([ (]\)/lib/x86_64-linux-gnu/#\1/usr/lib/x86_64-linux-gnu/#g' "$s" > "$FIX/$(basename "$s")"
  done
  # A user -L comes before gcc's own library directories, so these copies win.
  for c in cc gcc; do printf '#!/bin/sh\nexec /usr/bin/%s -L%s "$@"\n' "$c" "$FIX" > "$FIX/bin/$c"; chmod +x "$FIX/bin/$c"; done
  export PATH="$FIX/bin:$PATH"
fi

# Upstream sources, pinned. See SOURCES.md.
export VECTOR_REPO="https://github.com/blueshift-gg/vector.git"
export VECTOR_COMMIT="4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a"
export VECTOR_UPSTREAM_ID="vectorcLBXJ2TuoKuUygkEi6FWqvBnbHDEDWoYamfjV"
export MLDSA_NATIVE_REPO="https://github.com/pq-code-package/mldsa-native.git"
export MLDSA_NATIVE_TAG="v2.1.0"
export MLDSA_NATIVE_COMMIT="c9999d77599a9f0f0281ad745ad59a83f177b22c" # what v2.1.0 points to; builds check out this commit
export SQUADS_REPO="https://github.com/Squads-Protocol/smart-account-program.git"
export SQUADS_COMMIT="c1e23c50d6b43461a5c85dfed83ad665c4e7bed8"
export SQUADS_PROGRAM_ID="SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG"

case "$PQV_RPC" in
  *devnet*|*localhost*|*127.0.0.1*) ;;
  *) echo "refusing to run: PQV_RPC is not a devnet or local endpoint" >&2; return 1 2>/dev/null || exit 1 ;;
esac
