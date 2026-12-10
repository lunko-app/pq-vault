/*
 * mldsa44 - a command-line front end for the ML-DSA-44 core (pq_signer.c, on mldsa-native; FIPS 204).
 *
 * No cryptography is implemented here: this file reads input, calls the core and prints hex. The
 * phone's native module calls the same core through JNI.
 *
 *   mldsa44 new-seed <seed-file>
 *       Creates <seed-file> (mode 600; it must not exist yet) holding a new 32-byte seed from the
 *       operating system's generator. Prints nothing.
 *   mldsa44 pk <seed-file>
 *       Public key (1312 bytes, hex) of the key generated from the 32-byte seed in <seed-file>
 *       (FIPS 204 ML-DSA.KeyGen_internal).
 *   mldsa44 sign <seed-file>
 *       Reads one message as hex on stdin and prints its signature (2420 bytes, hex): pure ML-DSA,
 *       empty context, hedged with fresh randomness. Only a Vector message ("vector:" and a 32-byte
 *       digest) is signed; anything else is refused. The signature is verified before it is printed.
 *   mldsa44 verify
 *       Reads lines "pk_hex msg_hex sig_hex [ctx_hex]" on stdin and prints 1 (valid) or 0 per line.
 *   mldsa44 kat-keygen <seed-hex> <expected-pk-hex> <expected-sk-hex>
 *       For published test vectors only: generates the key from the seed and prints "match" or
 *       "mismatch". It never prints a private key.
 *
 * The seed file is never printed; the private key exists only inside one call of the core.
 */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "pq_signer.h"

#define MAX_MSG 65536
#define MAX_CTX 255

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

static int read_seed(const char *path, uint8_t seed[PQS_SEED_BYTES])
{
  FILE *f = fopen(path, "rb");
  size_t got;
  int extra;
  if (!f) return -1;
  got = fread(seed, 1, PQS_SEED_BYTES, f);
  extra = fgetc(f);
  fclose(f);
  if (got == PQS_SEED_BYTES && extra == EOF) return 0;
  pqs_wipe(seed, PQS_SEED_BYTES);
  fprintf(stderr, "seed file must hold exactly %d bytes\n", PQS_SEED_BYTES);
  return -1;
}

/* Reads all of stdin into a static buffer, trimming whitespace at the end. */
static char *read_stdin(size_t *len)
{
  static char buf[2 * (MAX_MSG + PQS_PUBLIC_KEY_BYTES + PQS_SIGNATURE_BYTES + MAX_CTX) + 16];
  size_t n = fread(buf, 1, sizeof buf - 1, stdin);
  while (n > 0 && (buf[n - 1] == '\n' || buf[n - 1] == '\r' || buf[n - 1] == ' ')) n--;
  buf[n] = 0;
  *len = n;
  return buf;
}

static int cmd_new_seed(const char *seed_path)
{
  uint8_t seed[PQS_SEED_BYTES];
  int fd;
  ssize_t w;
  if (pqs_new_seed(seed) != PQS_OK)
  {
    fprintf(stderr, "the system random generator failed\n");
    return 1;
  }
  fd = open(seed_path, O_WRONLY | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR);
  if (fd < 0)
  {
    pqs_wipe(seed, sizeof seed);
    fprintf(stderr, "cannot create the seed file (it must not exist yet)\n");
    return 1;
  }
  w = write(fd, seed, sizeof seed);
  pqs_wipe(seed, sizeof seed);
  if (w != (ssize_t)sizeof seed || fsync(fd) != 0 || close(fd) != 0)
  {
    unlink(seed_path);
    fprintf(stderr, "cannot write the seed file\n");
    return 1;
  }
  return 0;
}

static int cmd_pk(const char *seed_path)
{
  uint8_t seed[PQS_SEED_BYTES], pk[PQS_PUBLIC_KEY_BYTES];
  int rc;
  if (read_seed(seed_path, seed) != 0) return 1;
  rc = pqs_public_key(seed, pk);
  pqs_wipe(seed, sizeof seed);
  if (rc != PQS_OK) return 1;
  puthex(pk, sizeof pk);
  return 0;
}

static int cmd_sign(const char *seed_path)
{
  static uint8_t msg[MAX_MSG];
  uint8_t seed[PQS_SEED_BYTES], sig[PQS_SIGNATURE_BYTES];
  size_t hexlen;
  char *hex = read_stdin(&hexlen);
  long mlen = unhex(hex, hexlen, msg, sizeof msg);
  int rc;
  if (mlen < 0)
  {
    fprintf(stderr, "stdin must be one message in hex (at most %d bytes)\n", MAX_MSG);
    return 1;
  }
  if (!pqs_is_vector_message(msg, (size_t)mlen))
  {
    fprintf(stderr, "refused: only a Vector message (\"vector:\" and a 32-byte digest) is signed\n");
    return 1;
  }
  if (read_seed(seed_path, seed) != 0) return 1;
  rc = pqs_sign_vector(seed, msg, (size_t)mlen, sig);
  pqs_wipe(seed, sizeof seed);
  if (rc != PQS_OK)
  {
    fprintf(stderr, rc == PQS_ERR_SELF_CHECK ? "the new signature does not verify\n" : "signing failed (%d)\n", rc);
    return 1;
  }
  puthex(sig, sizeof sig);
  return 0;
}

static int cmd_verify(void)
{
  static char line[2 * (MAX_MSG + PQS_PUBLIC_KEY_BYTES + PQS_SIGNATURE_BYTES + MAX_CTX) + 16];
  static uint8_t pk[PQS_PUBLIC_KEY_BYTES], sig[PQS_SIGNATURE_BYTES], msg[MAX_MSG], ctx[MAX_CTX];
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
    if (pkl != PQS_PUBLIC_KEY_BYTES || ml < 0 || sl != PQS_SIGNATURE_BYTES || cl < 0)
    {
      printf("0\n");
      continue;
    }
    printf("%d\n", pqs_verify(pk, msg, (size_t)ml, ctx, (size_t)cl, sig));
  }
  return 0;
}

static int cmd_kat_keygen(const char *seed_hex, const char *pk_hex, const char *sk_hex)
{
  static uint8_t seed[PQS_SEED_BYTES], epk[PQS_PUBLIC_KEY_BYTES], esk[PQS_SECRET_KEY_BYTES];
  int ok;
  if (unhex(seed_hex, strlen(seed_hex), seed, sizeof seed) != PQS_SEED_BYTES ||
      unhex(pk_hex, strlen(pk_hex), epk, sizeof epk) != PQS_PUBLIC_KEY_BYTES ||
      unhex(sk_hex, strlen(sk_hex), esk, sizeof esk) != PQS_SECRET_KEY_BYTES)
  {
    fprintf(stderr, "bad test vector lengths\n");
    return 1;
  }
  ok = pqs_keygen_matches(seed, epk, esk);
  printf("%s\n", ok ? "match" : "mismatch");
  return ok ? 0 : 2;
}

int main(int argc, char **argv)
{
  if (argc == 3 && strcmp(argv[1], "new-seed") == 0) return cmd_new_seed(argv[2]);
  if (argc == 3 && strcmp(argv[1], "pk") == 0) return cmd_pk(argv[2]);
  if (argc == 3 && strcmp(argv[1], "sign") == 0) return cmd_sign(argv[2]);
  if (argc == 2 && strcmp(argv[1], "verify") == 0) return cmd_verify();
  if (argc == 5 && strcmp(argv[1], "kat-keygen") == 0) return cmd_kat_keygen(argv[2], argv[3], argv[4]);
  fprintf(stderr,
          "usage: mldsa44 new-seed <seed-file> | pk <seed-file> | sign <seed-file> | verify | "
          "kat-keygen <seed-hex> <pk-hex> <sk-hex>\n");
  return 64;
}
