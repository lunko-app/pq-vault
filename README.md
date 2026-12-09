# pq-vault

A practice vault on Solana devnet: a [Squads Smart Account](https://github.com/Squads-Protocol/smart-account-program)
in which one of three signers is an ML-DSA-44 key (FIPS 204, the module-lattice signature standard).
The [Vector](https://github.com/blueshift-gg/vector) program verifies that key's signature over the whole
transaction on-chain, then signs for its account in the same transaction.

The run shows, with transactions on the chain, that a payout does not go through without a signature of
that key and goes through with it.

Devnet and a local validator only: the scripts refuse any other endpoint, and nothing here signs for mainnet.

## The vault

| Signer | Key | Rights in the vault |
|---|---|---|
| phone key | Ed25519 | initiate, vote, execute |
| ML-DSA-44 key | a Vector account | vote |
| computer key | Ed25519 | initiate, execute |

Threshold 2. Only the phone key and the ML-DSA-44 key vote, so a payout needs both. A time lock (30 s in
the practice run) holds an approved payout before anyone may execute it. Two policies:

- **daily top-up**: the phone key alone may move up to 0.005 SOL a day from the vault to one everyday
  wallet, in one transaction;
- **brake**: any one key may set the vault's time lock to one fixed value (a week), and to no other.

## What the run does

`client/chain.mjs` sends every step as a real transaction. Steps that must fail are sent without
preflight, so they land as failed transactions and their signatures are on the chain. A step meant to
fail counts only when it fails for the expected reason.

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

Output: one line per step (signature, transaction version and size, compute units) on stdout, and
`steps.json` and `summary.md` in `PQV_OUT`.

## Run

Linux (WSL works). Keys live in `PQV_KEYS` (default `~/.config/lunko-pq-vault/devnet`), outside this
repository; no script prints them. Upstream sources and builds go to `PQV_WORK` (default `~/lunko-pq-work`).

```sh
scripts/setup-tools.sh       # Agave CLI 4.4.2 and Node 24, pinned and checked, under $PQV_WORK/tools
signer/build.sh              # the mldsa44 CLI on mldsa-native v2.1.0
kat/run-upstream-tests.sh    # mldsa-native's ACVP, KAT and unit tests, then the CLI on the same ACVP vectors
scripts/make-keys.sh         # devnet practice keys
scripts/build-vector.sh      # Vector at a pinned commit, under our own program address, as SBPF v3
scripts/check-squads.sh      # read-only: the deployed Squads program against its source

# rehearsal on a local validator (Squads cloned from devnet; PQV_SQUADS_SO=<file> loads another build)
scripts/local-validator.sh
PQV_RPC=http://127.0.0.1:8899 scripts/run-chain.sh

# devnet (one run at a time: runs share $PQV_WORK/client)
scripts/deploy-vector.sh     # 1.48 SOL on the payer; 1.47 SOL of it stays as the program's rent
scripts/run-chain.sh         # about 0.1 SOL, most of it rent and the vault's own balance
PQV_MLDSA_SEED=~/.config/lunko-pq-vault/devnet/run2.seed scripts/run-chain.sh   # with a fresh ML-DSA-44 key
```

`kat/cross-check-openssl.sh` checks the CLI against OpenSSL 3.5 or later on a fresh random key.

## How the ML-DSA-44 signature reaches Squads

1. The client builds the transaction with a placeholder Vector `advance` instruction first and a
   `passthrough` instruction that wraps the Squads instruction (an approval, or a settings change).
2. It computes what Vector will hash: the instructions sysvar of that transaction with the signature
   bytes cut out, then that hash with the account's current nonce and the account address
   (`client/lib/vector.mjs`).
3. The native CLI signs `"vector:" || digest` (39 bytes; pure ML-DSA-44, empty context). No JavaScript
   implementation of ML-DSA is used.
4. On-chain, `advance` verifies the signature and moves the nonce, so the signature cannot be used again;
   `passthrough` calls Squads with the Vector account as a signer.

## Limits

- Vector upstream builds SBPF v0 only, and devnet no longer deploys v0, v1 or v2 programs (SIMD-0500,
  active since epoch 1224; on mainnet not yet). `scripts/build-vector.sh` builds v3 instead: it switches
  on the static syscalls four dependencies already ship and patches one declaration in brine-ed25519
  (see the script's header). Program logic is unchanged.
- The signer has been checked on x86_64 Linux only, not on an Android phone.
- The fee payer here is a devnet practice key. Whether a phone wallet signs a v1 transaction as fee
  payer is not checked here.
- Squads (devnet and mainnet builds alike): a settings change through a SettingsChange policy lands but
  does not change the time lock, because `execute_payload` in
  `state/policies/implementations/settings_change.rs` changes a copy of the settings account that is
  never written back. See BRAKE-STATE and BRAKE-HOLD in a run's output. Such a policy also allows one
  exact time lock or any, not a range.
- The public devnet endpoint answers HTTP 429 under load; the client waits and asks again.
