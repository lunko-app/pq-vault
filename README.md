<picture>
  <source media="(max-width: 600px)" srcset="docs/hero-phone.jpg">
  <img src="docs/hero.jpg" width="100%" alt="LUNKO Practice Vault. A payout on Solana devnet that needs two signatures. One of them is post-quantum.">
</picture>

# LUNKO Practice Vault

[What is protected](#what-is-protected-today) · [The run on devnet](#on-devnet) · [How it works](#how-the-ml-dsa-44-signature-reaches-squads) · [Run it](#run) · [Limits](#limits)

LUNKO is the private messenger with money on Solana. This repository holds what its practice vault, a
module of the app, runs on: the ML-DSA-44 signer the phone uses, its tests, the devnet build of the Vector
verifier program, and test runs on Solana devnet.

> Practice vault: two keys on your phone confirm a payout — a classical one and a post-quantum one. Without the post-quantum signature the payout does not go through
>
> Practice money only: it has no real value
>
> The post-quantum signature is ML-DSA-44, the FIPS 204 standard. Your phone makes it, and a program on Solana verifies it
>
> No audit of the verifier program or of the signing library has been published, which is why this vault is for practice
>
> The second key, the fee payment and the Solana network itself use classical signatures. Squads can upgrade the vault program, and LUNKO can upgrade the verifier program

Devnet and a local validator only: the scripts refuse any other endpoint, and nothing here signs for mainnet.

## What is protected today

- **Messages.** Messages are encrypted on your device using the open MLS standard. Post-quantum protection is not verified yet
- **Money.** Your wallet signs with a classical key. There is no post-quantum protection
- **Recovery.** There is no post-quantum path
- **The Solana network.** Signatures are classical. Solana's registry of post-quantum keys has been announced; it is not live yet
- **Practice vault.** One of the payout's two signatures is post-quantum. Practice money only

## On devnet

> On Solana devnet a payout from a Squads Smart Account does not go through without an ML-DSA-44 signature verified by the Vector program

The run below is the vault as the app builds it (`client/two-member-chain.mjs`, 9 December 2026). Its
ML-DSA-44 vote was signed on an Android phone (Seeker, arm64-v8a, Android 16) by the signer in `signer/`,
over adb (`kat/run-on-android.sh`); the wallet member is a devnet practice key on the computer.

| Step | What | Outcome | Format | Bytes | Compute units | Transaction |
|---|---|---|---|---|---|---|
| CREATE | the ML-DSA-44 key's Vector account and the vault: two members, threshold 2, 30-second time lock, 0.02 SOL in | landed | v1 | 1,854 | 1,121,484 | [XPGDq1Ph…](https://explorer.solana.com/tx/XPGDq1PhGLWnH3dH1pSbCY2dxUpL22md3nqcmKvvp4uimwTLyurwmXXdMq5hsj42nVwW1dfYFVHhCPXNXUA1GGH?cluster=devnet) |
| REQ | the wallet asks for a payout of 0.01 SOL to itself | landed | legacy | 466 | 52,688 | [56xgQ8nG…](https://explorer.solana.com/tx/56xgQ8nGdMgYkXb4x3S34CbZZLfCuj5742k5Bfvs7ppLYo9M5qnyXwSStVjMWWPKMq1CPorLHdbTJTCdDPtXX8zz?cluster=devnet) |
| APP-W | confirmation 1 of 2: the wallet approves | landed | legacy | 279 | 17,792 | [5hPf7a5n…](https://explorer.solana.com/tx/5hPf7a5nnU36ita2oeRiSKvhNGSdXHZS3bdLy9N2GVozXFtYgZk6Ti4BJYR7rB7k41hUQdjTywCN6ytvYhqwgpGC?cluster=devnet) |
| NEG-1 | the payout with the wallet's confirmation only | failed: `InvalidProposalStatus` | legacy | 345 | 22,866 | [2WRF1DKn…](https://explorer.solana.com/tx/2WRF1DKnQPS5ZQdhxUrv8xTucRL2ui8AiNZJFsf2V1Ujcxw5ScvfDzjR1EJZEJpbhduD4zgzsaaqDE1iDDAA3Sgr?cluster=devnet) |
| APP-PQ | confirmation 2 of 2: the ML-DSA-44 key approves through Vector, signed on the phone; the wallet pays the fee | landed | v1 | 2,833 | 280,999 | [FoNSpuhM…](https://explorer.solana.com/tx/FoNSpuhMSpsD6xKQmGJzHQJ7N7RU3TMDrCpfeVe5rZUuWSMFWobmckbk7qeaYf55XwKShPPU5G7V7SstwbWS1A9?cluster=devnet) |
| NEG-2 | the payout before the time lock ends | failed: `TimeLockNotReleased` | legacy | 345 | 23,451 | [4iEJzPQm…](https://explorer.solana.com/tx/4iEJzPQmsQsCMLTNAGEAnjLefskpZ5rAXwiDXUEBiRCiQGHNPKiL9NqjoqKj3q33XixVpjghfj7xGNHh2hPzLUsU?cluster=devnet) |
| EXEC | the payout after the time lock, to the wallet itself | landed; 0.01 SOL paid, proposal `Executed` | legacy | 345 | 38,874 | [5D8zc6Qu…](https://explorer.solana.com/tx/5D8zc6QuZvmb4XPwzPrdhgrVvq3oGiniqiDqLUW3MgYJMj9w79njVPJiVU6WXPyC5KibGTsnSoKK1RofGeyodAa6?cluster=devnet) |

Steps that must fail are sent without preflight, so they land as failed transactions with their signatures
on the chain, and count only when they fail for the expected reason.

## The vault

| Member | Key | Rights in the vault |
|---|---|---|
| your wallet | Ed25519, in the wallet app | initiate, vote, execute |
| the phone's ML-DSA-44 key | a Vector account | vote |

Threshold 2, so a payout needs both votes. A 30-second time lock holds an approved payout before it may be
executed, and a payout goes only to the wallet itself. In the app the wallet signs through Mobile Wallet
Adapter and pays the fees, and the phone makes the ML-DSA-44 signature.

## How the ML-DSA-44 signature reaches Squads

1. The client builds the transaction with a placeholder Vector `advance` instruction first and a
   `passthrough` instruction that wraps the Squads instruction (an approval, or a settings change).
2. It computes what Vector will hash: the instructions sysvar of that transaction with the signature
   bytes cut out, then that hash with the account's current nonce and the account address
   (`client/lib/vector.mjs`).
3. The signer signs `"vector:" || digest` (39 bytes; pure ML-DSA-44, empty context). No JavaScript
   implementation of ML-DSA is used.
4. On-chain, `advance` verifies the signature and moves the nonce, so the signature cannot be used again;
   `passthrough` calls Squads with the Vector account as a signer.

## The signer

`signer/pq_signer.c` is the signing core: the key from a 32-byte seed, signing and verification, on
mldsa-native v2.1.0 (ML-DSA-44 only, its portable C code). The command-line tool (`signer/mldsa44.c`) and
the app's native module build this same file. The core signs nothing but a Vector message, `"vector:"` and a
32-byte digest; anything else is refused before the key is used. A new seed file is created with mode 600 and
never overwritten.

| Check | x86_64 Linux | Android phone (Seeker, arm64-v8a) |
|---|---|---|
| NIST ACVP keyGen, ML-DSA-44 (vsId 42) | 25/25 | 25/25 |
| NIST ACVP sigVer, ML-DSA-44 (vsId 42) | 15/15 | 15/15 |
| mldsa-native's own ACVP, KAT and unit tests | pass | not run |
| against OpenSSL 3.5 on a fresh key, both directions | pass | not run |
| a message that is not a Vector message is refused | yes | yes |
| the phone's signature verifies on the computer | | yes |

On the phone the signer runs from `/data/local/tmp` over adb: nothing is installed, and the folder, its
one-time key with it, is removed at the end and its absence checked.

## The three-signer run

`client/chain.mjs` is a longer run on a vault with three signers, which also tries Squads policies:

| Signer | Key | Rights in the vault |
|---|---|---|
| phone key | Ed25519 | initiate, vote, execute |
| ML-DSA-44 key | a Vector account | vote |
| computer key | Ed25519 | initiate, execute |

Threshold 2; only the phone key and the ML-DSA-44 key vote. Two policies: a **daily top-up** (the phone key
alone may move up to 0.005 SOL a day from the vault to one everyday wallet) and a **brake** (any one key may
set the vault's time lock to one fixed value, a week, and to no other).

| Step | What | Expected |
|---|---|---|
| INIT | create the ML-DSA-44 account in Vector (21,932 bytes, one transaction) | lands |
| VAULT, FUND | create the smart account, fund the vault | lands |
| RULES | both policies and the time lock, signed by the phone key and the ML-DSA-44 key in one transaction | lands |
| REQ-1, APP-A | the computer key requests a payout, the phone key approves | lands |
| NEG-1 | execute with one approval | fails: `InvalidProposalStatus` |
| NEG-2 | the computer key votes | fails: `Unauthorized` |
| NEG-3 | approve as the Vector account with no ML-DSA-44 signature | fails: Vector `NotAdvanced` |
| NEG-4 | the same, signed by another ML-DSA-44 key | fails: missing required signature |
| NEG-5 | a valid signature, the transaction changed after signing | fails: missing required signature |
| APP-PQ | the ML-DSA-44 key approves | lands |
| NEG-6 | replay that signature in a new transaction | fails: missing required signature |
| NEG-7 | execute before the time lock ends | fails: `TimeLockNotReleased` |
| TOPUP | daily top-up, phone key alone | lands |
| NEG-8, NEG-9 | over the daily limit; to another address | fails: `SpendingLimitInsufficientRemainingAmount`; `InvalidDestination` |
| EXEC | execute after the time lock | lands, the payout arrives |
| REQ-2, APP-A2, APP-PQ2 | a second payout, approved by both | lands |
| BRAKE | the computer key alone sets the brake value | lands |
| NEG-10 | the brake with another value | fails: `SettingsChangeChangeTimelockViolation` |
| BRAKE-STATE | the vault's time lock after the brake | a week |
| NEG-11 | execute the approved second payout after the old time lock | fails: `TimeLockNotReleased` |

If the brake did not change the time lock, the run records BRAKE-STATE as a finding, sends the second
payout as EXEC-2 and records whether it was held (BRAKE-HOLD).

Every run writes one line per step (signature, transaction version and size, compute units) to stdout, and
`steps.json` and `summary.md` to `PQV_OUT`.

## Run

Linux (WSL works). Keys live in `PQV_KEYS` (default `~/.config/lunko-pq-vault/devnet`), outside this
repository; no script prints them. Upstream sources and builds go to `PQV_WORK` (default `~/lunko-pq-work`).

```sh
scripts/setup-tools.sh       # Agave CLI 4.4.2 and Node 24, pinned and checked, under $PQV_WORK/tools
signer/build.sh              # the mldsa44 CLI on mldsa-native v2.1.0, checked out by commit
kat/run-upstream-tests.sh    # mldsa-native's ACVP, KAT and unit tests, then the CLI on the same ACVP vectors
kat/cross-check-openssl.sh   # the CLI against OpenSSL 3.5 or later on a fresh random key
scripts/make-keys.sh         # devnet practice keys
scripts/build-vector.sh      # Vector at a pinned commit, under our own program address, as SBPF v3
scripts/check-squads.sh      # read-only: the deployed Squads program against its source

# rehearsal on a local validator (Squads cloned from devnet; PQV_SQUADS_SO=<file> loads another build)
scripts/local-validator.sh
PQV_RPC=http://127.0.0.1:8899 scripts/run-chain.sh

# devnet (one run at a time: runs share $PQV_WORK/client)
scripts/deploy-vector.sh                              # 1.48 SOL on the payer; 1.47 SOL of it stays as the program's rent
PQV_CHAIN=two-member-chain.mjs scripts/run-chain.sh   # the vault as the app builds it, about 0.07 SOL
scripts/run-chain.sh                                  # the three-signer run, about 0.1 SOL
PQV_MLDSA_SEED=~/.config/lunko-pq-vault/devnet/run2.seed scripts/run-chain.sh   # with a fresh ML-DSA-44 key

# an Android phone over adb (developer options on); nothing is installed
ANDROID_NDK_HOME=<ndk> ANDROID_ABI=arm64-v8a signer/build-android.sh   # the signer for the phone, by commit
kat/run-on-android.sh                     # the ACVP vectors and the signer's rules on the phone
PQV_PHONE_CHAIN=1 kat/run-on-android.sh   # and a two-member devnet run whose vote is signed on the phone
```

From WSL the Windows adb works: `ADB=/mnt/c/<sdk>/platform-tools/adb.exe`; with more than one phone
attached, `SERIAL` picks one.

## Sizes and cost

| | |
|---|---|
| ML-DSA-44 public key | 1,312 bytes |
| ML-DSA-44 signature | 2,420 bytes |
| Vector account | 21,932 bytes; rent 0.0568045 SOL on devnet |
| Create the vault (Vector account and smart account) | v1 transaction, 1,854 bytes, 1,121,484 compute units |
| Post-quantum vote | v1 transaction, 2,833 bytes, 280,999 compute units |
| Other steps | legacy transactions, 279–466 bytes |
| Fee | 5,000 lamports per transaction |
| One two-member run, from the wallet | 0.069757 SOL: the Vector account's rent (0.0568045 SOL), the rent of the Squads accounts (settings, transaction, proposal), five fees, and 0.01 SOL left in the vault |
| Deploying Vector | 1.48 SOL; 1.47 SOL of it stays as the program's rent |

Both the vault's creation and the post-quantum vote are bigger than a legacy or v0 transaction may be
(1,232 bytes), so they are sent as v1 transactions, which carry up to 4,096 bytes.

## Limits

- Vector upstream builds SBPF v0 only, and devnet no longer deploys v0, v1 or v2 programs (SIMD-0500,
  active since epoch 1224; on mainnet not yet). `scripts/build-vector.sh` builds v3 instead: it switches
  on the static syscalls four dependencies already ship and patches one declaration in brine-ed25519
  (see the script's header). Program logic is unchanged.
- The signer has been checked on x86_64 Linux and on one Android phone (Seeker, arm64-v8a, Android 16).
- The fee payer in these runs is a devnet practice key. Whether a phone wallet signs a v1 transaction as
  fee payer is not checked here.
- Squads (devnet and mainnet builds alike): a settings change through a SettingsChange policy lands but
  does not change the time lock, because `execute_payload` in
  `state/policies/implementations/settings_change.rs` changes a copy of the settings account that is
  never written back. See BRAKE-STATE and BRAKE-HOLD in a run's output. Such a policy also allows one
  exact time lock or any, not a range.
- The public devnet endpoint answers HTTP 429 under load; the client waits and asks again.
- In the app, the 30-second countdown may pass behind the wallet's "Done" screen: back in the app, the payout
  is already open and no countdown shows.

## Third-party components

Everything outside this repository is fetched at a pinned version or commit; `SOURCES.md` lists each one
with its licence and how it is used, and `NOTICE` carries the attributions.

| Component | Licence | Use |
|---|---|---|
| Vector | MIT | the verifier program, built here for devnet; `client/lib/vector.mjs` is adapted from its SDK |
| mldsa-native | Apache-2.0 OR ISC OR MIT | the ML-DSA-44 implementation under the signer |
| Squads Smart Account Program | AGPL-3.0 | the vault program, called on devnet; not included or built here |
| @solana/kit | MIT | transactions, RPC and Ed25519 signing in the client |
| Agave | Apache-2.0 | build, deploy and the local validator |
| OpenSSL | Apache-2.0 | an independent ML-DSA-44 for the cross-check |
| NIST ACVP vectors | public | the test vectors for the signer |

## Licence

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The name LUNKO, the mark and the pictures are not part of
it: see [TRADEMARKS.md](TRADEMARKS.md). Found a hole? Write to [hello@lunko.app](mailto:hello@lunko.app) first.
