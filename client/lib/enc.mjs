// Byte helpers: little-endian integers, Borsh pieces, SHA-256 and Anchor discriminators.
// Hashing is Node's own (OpenSSL); nothing here implements a primitive.
import { createHash } from 'node:crypto';
import { getAddressDecoder, getAddressEncoder } from '@solana/kit';

const addressEncoder = getAddressEncoder();
const addressDecoder = getAddressDecoder();
const utf8 = new TextEncoder();

export const text = (s) => utf8.encode(s);

export function sha256(...parts) {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? utf8.encode(p) : p);
  return new Uint8Array(h.digest());
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function fixed(len, write) {
  const b = new Uint8Array(len);
  write(new DataView(b.buffer));
  return b;
}

export const u8 = (n) => Uint8Array.of(n);
export const u16 = (n) => fixed(2, (v) => v.setUint16(0, n, true));
export const u32 = (n) => fixed(4, (v) => v.setUint32(0, n, true));
export const u64 = (n) => fixed(8, (v) => v.setBigUint64(0, BigInt(n), true));
export const i64 = (n) => fixed(8, (v) => v.setBigInt64(0, BigInt(n), true));
export const u128 = (n) =>
  fixed(16, (v) => {
    const x = BigInt(n);
    v.setBigUint64(0, x & 0xffffffffffffffffn, true);
    v.setBigUint64(8, x >> 64n, true);
  });
export const bool = (b) => u8(b ? 1 : 0);
export const pubkey = (a) => new Uint8Array(addressEncoder.encode(a));
export const toAddress = (bytes) => addressDecoder.decode(bytes);

// Borsh
export const vec = (items, encode) => concat(u32(items.length), ...items.map(encode));
export const bytes = (b) => concat(u32(b.length), b);
export const option = (value, encode) => (value === undefined || value === null ? u8(0) : concat(u8(1), encode(value)));
export const string = (s) => bytes(utf8.encode(s));

// Anchor
export const instructionDiscriminator = (name) => sha256(`global:${name}`).subarray(0, 8);
export const accountDiscriminator = (name) => sha256(`account:${name}`).subarray(0, 8);

export const hex = (b) => Buffer.from(b).toString('hex');
export const fromHex = (s) => Uint8Array.from(Buffer.from(s.trim(), 'hex'));

export function equal(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Sequential Borsh reader for account data. */
export class Reader {
  constructor(data, offset = 0) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.off = offset;
  }
  u8() {
    return this.data[this.off++];
  }
  u16() {
    const v = this.view.getUint16(this.off, true);
    this.off += 2;
    return v;
  }
  u32() {
    const v = this.view.getUint32(this.off, true);
    this.off += 4;
    return v;
  }
  u64() {
    const v = this.view.getBigUint64(this.off, true);
    this.off += 8;
    return v;
  }
  i64() {
    const v = this.view.getBigInt64(this.off, true);
    this.off += 8;
    return v;
  }
  u128() {
    const lo = this.u64();
    return lo + (this.u64() << 64n);
  }
  bool() {
    return this.u8() !== 0;
  }
  pubkey() {
    const a = toAddress(this.data.subarray(this.off, this.off + 32));
    this.off += 32;
    return a;
  }
  option(read) {
    return this.u8() === 0 ? null : read();
  }
  vec(read) {
    const n = this.u32();
    return Array.from({ length: n }, () => read());
  }
}
