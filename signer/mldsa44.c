/*
 * mldsa44 - a command-line front end for mldsa-native (ML-DSA-44, FIPS 204).
 *
 * No cryptography is implemented here. Key generation, signing and verification are mldsa-native's
 * (https://github.com/pq-code-package/mldsa-native, pinned in SOURCES.md); this file reads input,
 * calls the library and prints hex. The only other piece is randombytes(), which the library asks
 * the integrator to supply: it reads the operating system's generator (getrandom).
 *
 *   mldsa44 pk <seed-file>
 *       Public key (1312 bytes, hex) of the key generated from the 32-byte seed in <seed-file>
 *       (FIPS 204 ML-DSA.KeyGen_internal).
 *   mldsa44 sign <seed-file>
 *       Reads one message as hex on stdin and prints its signature (2420 bytes, hex): pure ML-DSA,
 *       empty context, hedged with fresh randomness. The signature is verified before it is printed.
 *   mldsa44 verify
 *       Reads lines "pk_hex msg_hex sig_hex [ctx_hex]" on stdin and prints 1 (valid) or 0 per line.
 *   mldsa44 kat-keygen <seed-hex> <expected-pk-hex> <expected-sk-hex>
 *       For published test vectors only: generates the key from the seed and prints "match" or
 *       "mismatch". It never prints a private key.
 *
 * The private key exists only in memory and is wiped after use. The seed file is never printed.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>

#include "mldsa_native.h"

#define PK_BYTES MLDSA_PUBLICKEYBYTES(44)
#define SK_BYTES MLDSA_SECRETKEYBYTES(44)
#define SIG_BYTES MLDSA_BYTES(44)
#define SEED_BYTES MLDSA_SEEDBYTES
#define MAX_MSG 65536
#define MAX_CTX 255

int randombytes(uint8_t *out, size_t outlen);
int randombytes(uint8_t *out, size_t outlen)
{
  while (outlen > 0)
  {
    ssize_t n = getrandom(out, outlen, 0);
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

static void wipe(void *p, size_t n)
{
  volatile uint8_t *v = (volatile uint8_t *)p;
  while (n--)
  {
    *v++ = 0;
  }
}

static int hexval(int c)
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

/* Parses hex into out (at most cap bytes). Returns the byte count, or -1. */
static long unhex(const char *s, size_t slen, uint8_t *out, size_t cap)
{
  size_t i;
  if (slen % 2 != 0 || slen / 2 > cap) return -1;
  for (i = 0; i < slen / 2; i++)
  {
    int hi = hexval((unsigned char)s[2 * i]), lo = hexval((unsigned char)s[2 * i + 1]);
    if (hi < 0 || lo < 0) return -1;
    out[i] = (uint8_t)((hi << 4) | lo);
  }
  return (long)(slen / 2);
}

static void puthex(const uint8_t *b, size_t n)
{
  size_t i;
  for (i = 0; i < n; i++) printf("%02x", b[i]);
  printf("\n");
}

static int read_seed(const char *path, uint8_t seed[SEED_BYTES])
{
  FILE *f = fopen(path, "rb");
  size_t got;
  int extra;
  if (!f) return -1;
  got = fread(seed, 1, SEED_BYTES, f);
  extra = fgetc(f);
  fclose(f);
  return (got == SEED_BYTES && extra == EOF) ? 0 : -1;
}

static int keypair_from_seed_file(const char *path, uint8_t pk[PK_BYTES], uint8_t sk[SK_BYTES])
{
  uint8_t seed[SEED_BYTES];
  int rc;
  if (read_seed(path, seed) != 0)
  {
    fprintf(stderr, "seed file must hold exactly %d bytes\n", SEED_BYTES);
    return -1;
  }
  rc = mldsa44_keypair_internal(pk, sk, seed);
  wipe(seed, sizeof seed);
  return rc;
}

/* Reads all of stdin into a static buffer, trimming whitespace at the end. */
static char *read_stdin(size_t *len)
{
  static char buf[2 * (MAX_MSG + PK_BYTES + SIG_BYTES + MAX_CTX) + 16];
  size_t n = fread(buf, 1, sizeof buf - 1, stdin);
  while (n > 0 && (buf[n - 1] == '\n' || buf[n - 1] == '\r' || buf[n - 1] == ' ')) n--;
  buf[n] = 0;
  *len = n;
  return buf;
}

static int cmd_pk(const char *seed_path)
{
  static uint8_t pk[PK_BYTES], sk[SK_BYTES];
  int rc = keypair_from_seed_file(seed_path, pk, sk);
  wipe(sk, sizeof sk);
  if (rc != 0) return 1;
  puthex(pk, sizeof pk);
  return 0;
}

static int cmd_sign(const char *seed_path)
{
  static uint8_t pk[PK_BYTES], sk[SK_BYTES], sig[SIG_BYTES], msg[MAX_MSG];
  size_t hexlen;
  char *hex = read_stdin(&hexlen);
  long mlen = unhex(hex, hexlen, msg, sizeof msg);
  int rc;
  if (mlen < 0)
  {
    fprintf(stderr, "stdin must be one message in hex (at most %d bytes)\n", MAX_MSG);
    return 1;
  }
  if (keypair_from_seed_file(seed_path, pk, sk) != 0)
  {
    wipe(sk, sizeof sk);
    return 1;
  }
  rc = mldsa44_signature(sig, msg, (size_t)mlen, NULL, 0, sk);
  wipe(sk, sizeof sk);
  if (rc != 0)
  {
    fprintf(stderr, "signing failed (%d)\n", rc);
    return 1;
  }
  if (mldsa44_verify(sig, msg, (size_t)mlen, NULL, 0, pk) != 0)
  {
    fprintf(stderr, "the new signature does not verify\n");
    return 1;
  }
  puthex(sig, sizeof sig);
  return 0;
}

static int cmd_verify(void)
{
  static char line[2 * (MAX_MSG + PK_BYTES + SIG_BYTES + MAX_CTX) + 16];
  static uint8_t pk[PK_BYTES], sig[SIG_BYTES], msg[MAX_MSG], ctx[MAX_CTX];
  while (fgets(line, sizeof line, stdin))
  {
    char *f[4] = {0};
    int nf = 0;
    char *tok = strtok(line, " \t\r\n");
    long pkl, ml, sl, cl = 0;
    while (tok && nf < 4)
    {
      f[nf++] = tok;
      tok = strtok(NULL, " \t\r\n");
    }
    if (nf < 3)
    {
      continue;
    }
    pkl = unhex(f[0], strlen(f[0]), pk, sizeof pk);
    ml = unhex(f[1], strlen(f[1]), msg, sizeof msg);
    sl = unhex(f[2], strlen(f[2]), sig, sizeof sig);
    if (nf == 4) cl = unhex(f[3], strlen(f[3]), ctx, sizeof ctx);
    if (pkl != PK_BYTES || ml < 0 || sl != SIG_BYTES || cl < 0)
    {
      printf("0\n");
      continue;
    }
    printf("%d\n", mldsa44_verify(sig, msg, (size_t)ml, ctx, (size_t)cl, pk) == 0 ? 1 : 0);
  }
  return 0;
}

static int cmd_kat_keygen(const char *seed_hex, const char *pk_hex, const char *sk_hex)
{
  static uint8_t seed[SEED_BYTES], pk[PK_BYTES], sk[SK_BYTES], epk[PK_BYTES], esk[SK_BYTES];
  int ok;
  if (unhex(seed_hex, strlen(seed_hex), seed, sizeof seed) != SEED_BYTES ||
      unhex(pk_hex, strlen(pk_hex), epk, sizeof epk) != PK_BYTES ||
      unhex(sk_hex, strlen(sk_hex), esk, sizeof esk) != SK_BYTES)
  {
    fprintf(stderr, "bad test vector lengths\n");
    return 1;
  }
  if (mldsa44_keypair_internal(pk, sk, seed) != 0) return 1;
  ok = memcmp(pk, epk, PK_BYTES) == 0 && memcmp(sk, esk, SK_BYTES) == 0;
  wipe(sk, sizeof sk);
  printf("%s\n", ok ? "match" : "mismatch");
  return ok ? 0 : 2;
}

int main(int argc, char **argv)
{
  if (argc == 3 && strcmp(argv[1], "pk") == 0) return cmd_pk(argv[2]);
  if (argc == 3 && strcmp(argv[1], "sign") == 0) return cmd_sign(argv[2]);
  if (argc == 2 && strcmp(argv[1], "verify") == 0) return cmd_verify();
  if (argc == 5 && strcmp(argv[1], "kat-keygen") == 0) return cmd_kat_keygen(argv[2], argv[3], argv[4]);
  fprintf(stderr,
          "usage: mldsa44 pk <seed-file> | sign <seed-file> | verify | "
          "kat-keygen <seed-hex> <pk-hex> <sk-hex>\n");
  return 64;
}
