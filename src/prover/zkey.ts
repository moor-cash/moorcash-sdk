/** Sizes in bytes. Numbers are little-endian, field elements in Montgomery form, as snarkjs stores them. */
export const G1_BYTES = 96;
export const G2_BYTES = 192;
export const SCALAR_BYTES = 32;
export const COEFFICIENT_BYTES = 44;

/** The point lists of the key, each summed with its own scalars. */
export const QUERIES = ['a', 'b1', 'b2', 'c', 'h'] as const;
export type Query = (typeof QUERIES)[number];
export const pointBytes = (query: Query) => (query === 'b2' ? G2_BYTES : G1_BYTES);

export interface ProvingKey {
  signals: number;
  publicSignals: number;
  /** Rows of the constraint system, rounded up to a power of two. */
  domain: number;
  /** alpha1, beta1, beta2, delta1 and delta2. */
  points: Uint8Array;
  coefficients: Uint8Array;
  queries: Record<Query, Uint8Array>;
}

const SECTION = { groth16: 2, coefficients: 4, a: 5, b1: 6, b2: 7, c: 8, h: 9 };

/** Reads a Groth16 zkey for BLS12-381. Its SHA-256 was checked before, so only its layout is looked at. */
export function readProvingKey(file: Uint8Array): ProvingKey {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const sections = new Map<number, Uint8Array>();
  for (let i = 0, at = 12; i < u32(8); i++) {
    const length = Number(view.getBigUint64(at + 4, true));
    sections.set(u32(at), file.subarray(at + 12, at + 12 + length));
    at += 12 + length;
  }
  const section = (id: number) => {
    const bytes = sections.get(id);
    if (!bytes) throw new Error('the proving key has a part missing');
    return bytes;
  };

  // The two field sizes, each before its modulus: 48 bytes for the curve, 32 for the scalars.
  const header = section(SECTION.groth16);
  const at = header.byteOffset - file.byteOffset;
  if (u32(at) !== 48 || u32(at + 52) !== 32) throw new Error('not a BLS12-381 proving key');
  const [signals, publicSignals, domain] = [u32(at + 88), u32(at + 92), u32(at + 96)];
  const points = header.subarray(100);
  const [g1, g2] = [G1_BYTES, G2_BYTES];
  return {
    signals,
    publicSignals,
    domain,
    points: concat([
      points.subarray(0, 2 * g1 + g2),
      // gamma2 stands between them, which only a verifier needs.
      points.subarray(2 * g1 + 2 * g2, 3 * g1 + 3 * g2),
    ]),
    coefficients: section(SECTION.coefficients).subarray(4),
    queries: {
      a: section(SECTION.a),
      b1: section(SECTION.b1),
      b2: section(SECTION.b2),
      c: section(SECTION.c),
      h: section(SECTION.h),
    },
  };
}

export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}
