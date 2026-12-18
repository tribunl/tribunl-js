// Pure TypeScript keccak256 (Keccak-f1600, rate 136 bytes), the hash
// Ethereum uses. Ported from the Python SDK's vendored implementation
// so leaf and Merkle math match byte for byte with no dependency.
// Self-checked at load against the canonical empty-input vector.

const MASK64 = (1n << 64n) - 1n;

const R: readonly (readonly number[])[] = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];

const RC: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

function rol(v: bigint, n: number): bigint {
  const shift = BigInt(n % 64);
  if (shift === 0n) return v;
  return ((v << shift) | (v >> (64n - shift))) & MASK64;
}

function keccakF1600(a: bigint[]): bigint[] {
  for (let rnd = 0; rnd < 24; rnd++) {
    const c: bigint[] = [];
    for (let x = 0; x < 5; x++) {
      c.push((a[x] as bigint) ^ (a[x + 5] as bigint) ^ (a[x + 10] as bigint) ^ (a[x + 15] as bigint) ^ (a[x + 20] as bigint));
    }
    const d: bigint[] = [];
    for (let x = 0; x < 5; x++) {
      d.push((c[(x + 4) % 5] as bigint) ^ rol(c[(x + 1) % 5] as bigint, 1));
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        a[x + 5 * y] = (a[x + 5 * y] as bigint) ^ (d[x] as bigint);
      }
    }
    const b: bigint[] = new Array<bigint>(25).fill(0n);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rol(a[x + 5 * y] as bigint, (R[x] as readonly number[])[y] as number);
      }
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        const i = x + 5 * y;
        a[i] =
          ((b[i] as bigint) ^
            (~(b[((x + 1) % 5) + 5 * y] as bigint) & (b[((x + 2) % 5) + 5 * y] as bigint))) &
          MASK64;
      }
    }
    a[0] = (a[0] as bigint) ^ (RC[rnd] as bigint);
  }
  return a;
}

/** Encode a string as UTF-8 bytes without relying on host globals. */
export function utf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.codePointAt(i) as number;
    if (cp > 0xffff) i++; // skip the low surrogate of the pair
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Parse a hex string (with or without 0x) into bytes. Throws on bad hex. */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase().replace(/^0x/, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error(`not valid hex: ${JSON.stringify(hex)}`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  }
  return out;
}

/** Keccak-256 as used by Ethereum. Returns 32 bytes. */
export function keccak256(data: Uint8Array): Uint8Array {
  const rate = 136;
  const paddedLength = Math.ceil((data.length + 1) / rate) * rate;
  const msg = new Uint8Array(paddedLength);
  msg.set(data);
  msg[data.length] = 0x01;
  msg[paddedLength - 1] = (msg[paddedLength - 1] as number) | 0x80;
  let s: bigint[] = new Array<bigint>(25).fill(0n);
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let j = 7; j >= 0; j--) {
        lane = (lane << 8n) | BigInt(msg[off + 8 * i + j] as number);
      }
      s[i] = (s[i] as bigint) ^ lane;
    }
    s = keccakF1600(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = s[i] as bigint;
    for (let j = 0; j < 8; j++) {
      out[8 * i + j] = Number(lane & 0xffn);
      lane >>= 8n;
    }
  }
  return out;
}

/** keccak256 of UTF-8 text or raw bytes, as a 0x hex string. */
export function keccak256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? utf8Bytes(data) : data;
  return "0x" + bytesToHex(keccak256(bytes));
}

if (
  keccak256Hex(new Uint8Array(0)) !==
  "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
) {
  throw new Error("keccak256 self-test failed");
}
