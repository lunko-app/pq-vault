/*
 * pq_signer - the ML-DSA-44 core shared by the command-line signer (mldsa44.c) and the phone's native
 * module. The same file builds both.
 *
 * No cryptography is implemented here: key generation, signing and verification are mldsa-native's
 * (FIPS 204; https://github.com/pq-code-package/mldsa-native, pinned by commit). This file adds what
 * the library leaves to the integrator, the operating system's random generator, and two rules:
 *   - a key exists only as its 32-byte seed; the expanded private key lives on the stack for one call
 *     and is wiped before the call returns;
 *   - only a Vector message is signed: "vector:" followed by a 32-byte digest, 39 bytes in all.
 */
#ifndef PQ_SIGNER_H
#define PQ_SIGNER_H

#include <stddef.h>
#include <stdint.h>

#define PQS_SEED_BYTES 32
#define PQS_PUBLIC_KEY_BYTES 1312
#define PQS_SECRET_KEY_BYTES 2560
#define PQS_SIGNATURE_BYTES 2420
#define PQS_VECTOR_PREFIX_BYTES 7 /* "vector:" */
#define PQS_VECTOR_MESSAGE_BYTES (PQS_VECTOR_PREFIX_BYTES + 32)

#define PQS_OK 0
#define PQS_ERR_RANDOM 1     /* the system generator failed */
#define PQS_ERR_MESSAGE 2    /* not a Vector message: nothing was signed */
#define PQS_ERR_LIBRARY 3    /* mldsa-native reported an error */
#define PQS_ERR_SELF_CHECK 4 /* the new signature did not verify: nothing is returned */

/* A new seed from the operating system's generator (the getrandom system call). */
int pqs_new_seed(uint8_t seed[PQS_SEED_BYTES]);

/* The public key of the key generated from `seed` (FIPS 204 ML-DSA.KeyGen_internal). */
int pqs_public_key(const uint8_t seed[PQS_SEED_BYTES], uint8_t pk[PQS_PUBLIC_KEY_BYTES]);

/* 1 if `msg` is a Vector message, otherwise 0. */
int pqs_is_vector_message(const uint8_t *msg, size_t len);

/*
 * Signs a Vector message and nothing else: pure ML-DSA-44, empty context, hedged with fresh randomness.
 * The signature is checked against the seed's public key before it is returned; on any error `sig` is
 * zeroed.
 */
int pqs_sign_vector(const uint8_t seed[PQS_SEED_BYTES], const uint8_t *msg, size_t len, uint8_t sig[PQS_SIGNATURE_BYTES]);

/* 1 if `sig` is a valid ML-DSA-44 signature of `msg` under `pk` with context `ctx`, otherwise 0. */
int pqs_verify(const uint8_t pk[PQS_PUBLIC_KEY_BYTES], const uint8_t *msg, size_t len, const uint8_t *ctx, size_t ctxlen,
               const uint8_t sig[PQS_SIGNATURE_BYTES]);

/* Published test vectors only: 1 if the key generated from `seed` is exactly (`pk`, `sk`), otherwise 0. */
int pqs_keygen_matches(const uint8_t seed[PQS_SEED_BYTES], const uint8_t pk[PQS_PUBLIC_KEY_BYTES],
                       const uint8_t sk[PQS_SECRET_KEY_BYTES]);

/* Overwrites `n` bytes at `p` with zeros, in a way the compiler keeps. */
void pqs_wipe(void *p, size_t n);

#endif
