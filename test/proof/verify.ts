import { bls12_381 } from '@noble/curves/bls12-381';
import type { Prover } from '@moorcash/sdk';

type Proof = Awaited<ReturnType<Prover['prove']>>['proof'];

const { fields, G1, G2, pairing } = bls12_381;
const P = fields.Fp.ORDER;
/** Undoes the Montgomery form in which the zkey stores numbers. */
const FROM_MONTGOMERY = fields.Fp.inv((1n << 384n) % P);

/** A Groth16 verifier written against another library than the prover, with the key taken from the zkey itself. */
export function verifier(zkey: Buffer) {
  const section = (id: number) => {
    for (let at = 12; ; at += 12 + Number(zkey.readBigUInt64LE(at + 4))) {
      if (zkey.readUInt32LE(at) === id) return zkey.subarray(at + 12);
    }
  };
  const number = (bytes: Buffer, index: number) => {
    const digits = Buffer.from(bytes.subarray(48 * index, 48 * (index + 1))).reverse();
    return (BigInt(`0x${digits.toString('hex')}`) * FROM_MONTGOMERY) % P;
  };
  const g1 = (bytes: Buffer, at: number) =>
    G1.ProjectivePoint.fromAffine({ x: number(bytes, at), y: number(bytes, at + 1) });
  const g2 = (bytes: Buffer, at: number) =>
    G2.ProjectivePoint.fromAffine({
      x: { c0: number(bytes, at), c1: number(bytes, at + 1) },
      y: { c0: number(bytes, at + 2), c1: number(bytes, at + 3) },
    });
  const points = section(2).subarray(100);
  const [alpha, beta, gamma, delta] = [g1(points, 0), g2(points, 4), g2(points, 8), g2(points, 14)];
  const inputs = section(3);

  return ({ pi_a, pi_b, pi_c }: Proof, publicSignals: readonly bigint[]): boolean => {
    const [a, c] = [pi_a, pi_c].map(([x, y]) =>
      G1.ProjectivePoint.fromAffine({ x: BigInt(x!), y: BigInt(y!) }),
    );
    const [[x0, x1], [y0, y1]] = pi_b.map((pair) => pair.map(BigInt)) as [bigint[], bigint[]];
    const b = G2.ProjectivePoint.fromAffine({
      x: { c0: x0!, c1: x1! },
      y: { c0: y0!, c1: y1! },
    });
    [a!, b, c!].forEach((point) => point.assertValidity());
    const input = publicSignals.reduce(
      (sum, signal, i) => (signal ? sum.add(g1(inputs, 2 * (i + 1)).multiply(signal)) : sum),
      g1(inputs, 0),
    );
    const { Fp12 } = fields;
    const right = [pairing(alpha, beta), pairing(input, gamma), pairing(c!, delta)];
    return Fp12.eql(
      pairing(a!, b),
      right.reduce((x, y) => Fp12.mul(x, y)),
    );
  };
}
