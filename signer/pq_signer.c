/*
 * pq_signer - see pq_signer.h. Build it together with mldsa-native's single compilation unit
 * (mldsa/mldsa_native.c) and these definitions:
 *   -DMLD_CONFIG_PARAMETER_SET=44 -DMLD_CONFIG_NAMESPACE_PREFIX=mldsa44 -DMLD_CONFIG_INTERNAL_API_QUALIFIER=static
 */
#define _GNU_SOURCE
#include "pq_signer.h"

#include <errno.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "mldsa_native.h"

/* The sizes above are the library's own for ML-DSA-44 (a negative array size stops the build). */
typedef char pqs_pk_size_matches[(PQS_PUBLIC_KEY_BYTES == MLDSA_PUBLICKEYBYTES(44)) ? 1 : -1];
typedef char pqs_sk_size_matches[(PQS_SECRET_KEY_BYTES == MLDSA_SECRETKEYBYTES(44)) ? 1 : -1];
typedef char pqs_sig_size_matches[(PQS_SIGNATURE_BYTES == MLDSA_BYTES(44)) ? 1 : -1];
typedef char pqs_seed_size_matches[(PQS_SEED_BYTES == MLDSA_SEEDBYTES) ? 1 : -1];

static const uint8_t VECTOR_PREFIX[PQS_VECTOR_PREFIX_BYTES] = {'v', 'e', 'c', 't', 'o', 'r', ':'};

void pqs_wipe(void *p, size_t n)
{
  volatile uint8_t *v = (volatile uint8_t *)p;
  while (n--)
  {
    *v++ = 0;
  }
}

/*
 * The randomness mldsa-native asks the integrator for (hedged signing). The getrandom system call is
 * used directly, so the same code runs on glibc and on Android at any API level.
 */
int randombytes(uint8_t *out, size_t outlen);
int randombytes(uint8_t *out, size_t outlen)
{
  while (outlen > 0)
  {
    long n = syscall(SYS_getrandom, out, outlen, 0);
    if (n < 0)
    {
      if (errno == EINTR)
      {
        continue;
      }
      return -1;
    }
    out += n;
    outlen -= (size_t)n;
  }
  return 0;
}

int pqs_new_seed(uint8_t seed[PQS_SEED_BYTES])
{
  if (randombytes(seed, PQS_SEED_BYTES) != 0)
  {
    pqs_wipe(seed, PQS_SEED_BYTES);
    return PQS_ERR_RANDOM;
  }
  return PQS_OK;
}

int pqs_public_key(const uint8_t seed[PQS_SEED_BYTES], uint8_t pk[PQS_PUBLIC_KEY_BYTES])
{
  uint8_t sk[PQS_SECRET_KEY_BYTES];
  int rc = mldsa44_keypair_internal(pk, sk, seed);
  pqs_wipe(sk, sizeof sk);
  return rc == 0 ? PQS_OK : PQS_ERR_LIBRARY;
}

int pqs_is_vector_message(const uint8_t *msg, size_t len)
{
  return msg != NULL && len == PQS_VECTOR_MESSAGE_BYTES && memcmp(msg, VECTOR_PREFIX, PQS_VECTOR_PREFIX_BYTES) == 0;
}

int pqs_sign_vector(const uint8_t seed[PQS_SEED_BYTES], const uint8_t *msg, size_t len, uint8_t sig[PQS_SIGNATURE_BYTES])
{
  uint8_t pk[PQS_PUBLIC_KEY_BYTES];
  uint8_t sk[PQS_SECRET_KEY_BYTES];
  int rc;
  memset(sig, 0, PQS_SIGNATURE_BYTES);
  if (!pqs_is_vector_message(msg, len))
  {
    return PQS_ERR_MESSAGE;
  }
  if (mldsa44_keypair_internal(pk, sk, seed) != 0)
  {
    pqs_wipe(sk, sizeof sk);
    return PQS_ERR_LIBRARY;
  }
  rc = mldsa44_signature(sig, msg, len, NULL, 0, sk);
  pqs_wipe(sk, sizeof sk);
  if (rc != 0)
  {
    memset(sig, 0, PQS_SIGNATURE_BYTES);
    return PQS_ERR_LIBRARY;
  }
  if (mldsa44_verify(sig, msg, len, NULL, 0, pk) != 0)
  {
    memset(sig, 0, PQS_SIGNATURE_BYTES);
    return PQS_ERR_SELF_CHECK;
  }
  return PQS_OK;
}

int pqs_verify(const uint8_t pk[PQS_PUBLIC_KEY_BYTES], const uint8_t *msg, size_t len, const uint8_t *ctx, size_t ctxlen,
               const uint8_t sig[PQS_SIGNATURE_BYTES])
{
  return mldsa44_verify(sig, msg, len, ctx, ctxlen, pk) == 0 ? 1 : 0;
}

int pqs_keygen_matches(const uint8_t seed[PQS_SEED_BYTES], const uint8_t pk[PQS_PUBLIC_KEY_BYTES],
                       const uint8_t sk[PQS_SECRET_KEY_BYTES])
{
  uint8_t gpk[PQS_PUBLIC_KEY_BYTES];
  uint8_t gsk[PQS_SECRET_KEY_BYTES];
  int ok = mldsa44_keypair_internal(gpk, gsk, seed) == 0 && memcmp(gpk, pk, sizeof gpk) == 0 && memcmp(gsk, sk, sizeof gsk) == 0;
  pqs_wipe(gsk, sizeof gsk);
  return ok;
}
