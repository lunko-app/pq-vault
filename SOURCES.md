# Sources and licences

Everything outside this repository is pinned. The scripts fetch it into `$PQV_WORK` (default
`~/lunko-pq-work`); nothing of it is copied here except where noted.

| What | Where | Pinned at | Licence | How it is used |
|---|---|---|---|---|
| Vector program | https://github.com/blueshift-gg/vector | commit `4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a` (no tags upstream) | MIT, © 2026 Blueshift Labs Limited | Built by `scripts/build-vector.sh` as SBPF v3 (devnet deploys nothing older, SIMD-0500). Changes, all build plumbing: our program address in `programs/vector/src/lib.rs`; the `static-syscalls` feature of four dependencies; the brine-ed25519 patch below. Deployed to devnet by us. `client/lib/vector.mjs` is adapted from its TypeScript SDK (`sdk/ts/src/instructions.ts`, `digest.ts`, `scheme.ts`); notice below. |
| brine-ed25519 | https://crates.io/crates/brine-ed25519 | `0.7.0`, sha256 `536f8bb9…ae6195` (as in Vector's lock file) | MIT | A dependency of Vector. For the v3 build its one syscall declaration (`sol_curve_multiscalar_mul`, an `extern "C"` block) is replaced by the same syscall from solana-define-syscall; nothing else changes. |
| solana-define-syscall | https://github.com/anza-xyz/solana-sdk | `4.0.1` (already in Vector's lock file) | Apache-2.0 | Emits the static syscall call SBPF v3 needs, for the brine-ed25519 patch. |
| mldsa-native | https://github.com/pq-code-package/mldsa-native | `v2.1.0` = `c9999d77599a9f0f0281ad745ad59a83f177b22c` | Apache-2.0 OR ISC OR MIT | Compiled with the signing core `signer/pq_signer.c` (parameter set 44 only) into `signer/mldsa44`, its Android build (`signer/build-android.sh`) and the app's native module. Every build checks out this commit and verifies it. Its own ACVP, KAT, functional and unit tests run in `kat/run-upstream-tests.sh`. |
| Squads Smart Account Program | https://github.com/Squads-Protocol/smart-account-program | commit `c1e23c50d6b43461a5c85dfed83ad665c4e7bed8` | AGPL-3.0 | Not vendored, not built. Called on devnet at `SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG`. `client/lib/squads.mjs` encodes its instructions and accounts from the IDL and source at this commit. `scripts/check-squads.sh` compares the deployed binaries with it. |
| @solana/kit | npm | `8.6.0` (lock file in `client/`) | MIT | Transactions (legacy and v1), RPC, Ed25519 signing of the fee payer and the Ed25519 signers. |
| NIST ACVP vectors | fetched by mldsa-native's `test/acvp/acvp_client.py` | ACVP-Server `v1.1.0.43` | public | `ML-DSA-keyGen-FIPS204`, `ML-DSA-sigVer-FIPS204` (vsId 42) for the CLI in `kat/run-cli-kat.py`. |
| OpenSSL | system | 3.5 or later | Apache-2.0 | Independent ML-DSA-44 implementation for `kat/cross-check-openssl.sh`. |
| Android NDK | https://developer.android.com/ndk | r27 (`27.1.12297006`), API level 24 | Apache-2.0 (its LLVM toolchain: Apache-2.0 with LLVM exceptions) | Builds the signer for Android phones in `signer/build-android.sh`; the signer needs only the phone's own `libc.so` and `libdl.so`. |
| Agave | https://github.com/anza-xyz/agave releases | `v4.4.2` CLI, `cargo-build-sbf` 4.5.0, platform tools v1.57 | Apache-2.0 | Build (`cargo build-sbf --arch v0`), deploy, local validator. |

No JavaScript implementation of ML-DSA is used anywhere: the client hands the 39-byte message to the
native signer, and only the signature comes back.

## Vector notice

`client/lib/vector.mjs` contains code adapted from Vector's TypeScript SDK:

```
MIT License

Copyright (c) 2026 Blueshift Labs Limited

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
