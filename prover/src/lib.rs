//! The heavy arithmetic of a Groth16 proof on BLS12-381, for WebAssembly.
//!
//! JavaScript owns the plan (src/prover/): it cuts the proving key in slices, hands one to each worker, and adds up what they
//! return. Everything crosses the border as bytes: field elements and points as the zkey stores them (little-endian Montgomery
//! limbs with the R arkworks uses), scalars as plain little-endian integers. The key is pinned by its SHA-256 before it gets
//! here, so its points are not checked again for being on the curve.

use std::alloc::{alloc, dealloc, Layout};
use std::slice;

use ark_bls12_381::{Fq, Fq2, Fr, G1Affine, G1Projective, G2Affine, G2Projective};
use ark_ec::{AffineRepr, CurveGroup, VariableBaseMSM};
use ark_ff::{BigInt, BigInteger, FftField, Field, Fp, PrimeField, Zero};
use ark_poly::{EvaluationDomain, Radix2EvaluationDomain};

const FR: usize = 32;
const FQ: usize = 48;
const G1: usize = 2 * FQ;
const G2: usize = 4 * FQ;
/// matrix, constraint and signal as u32, then the value.
const COEFFICIENT: usize = 12 + FR;
/// What one worker adds up: the A, B1, B2, C and H points of its slice.
const SUMS: usize = 4 * G1 + G2;

fn layout(size: usize) -> Layout {
    Layout::from_size_align(size.max(1), 16).unwrap()
}

/// Memory for JavaScript to write to.
#[no_mangle]
pub extern "C" fn allocate(size: usize) -> *mut u8 {
    unsafe { alloc(layout(size)) }
}

/// # Safety
/// `ptr` came from `allocate(size)` and is not used again.
#[no_mangle]
pub unsafe extern "C" fn release(ptr: *mut u8, size: usize) {
    dealloc(ptr, layout(size));
}

fn limbs<const N: usize>(bytes: &[u8]) -> BigInt<N> {
    BigInt(std::array::from_fn(|i| u64::from_le_bytes(bytes[8 * i..8 * i + 8].try_into().unwrap())))
}

fn put_limbs(limbs: &[u64], out: &mut [u8]) {
    limbs.iter().zip(out.chunks_exact_mut(8)).for_each(|(l, b)| b.copy_from_slice(&l.to_le_bytes()));
}

fn fr(bytes: &[u8]) -> Fr {
    Fp::new_unchecked(limbs(bytes))
}

fn fq(bytes: &[u8]) -> Fq {
    Fp::new_unchecked(limbs(bytes))
}

fn fq2(bytes: &[u8]) -> Fq2 {
    Fq2::new(fq(bytes), fq(&bytes[FQ..]))
}

fn g1(bytes: &[u8]) -> G1Affine {
    let (x, y) = (fq(bytes), fq(&bytes[FQ..]));
    if x.is_zero() && y.is_zero() {
        G1Affine::zero()
    } else {
        G1Affine::new_unchecked(x, y)
    }
}

fn g2(bytes: &[u8]) -> G2Affine {
    let (x, y) = (fq2(bytes), fq2(&bytes[2 * FQ..]));
    if x.is_zero() && y.is_zero() {
        G2Affine::zero()
    } else {
        G2Affine::new_unchecked(x, y)
    }
}

fn put_g1(p: G1Projective, out: &mut [u8]) {
    let p = p.into_affine();
    let (x, y) = p.xy().unwrap_or_default();
    put_limbs(&x.0 .0, out);
    put_limbs(&y.0 .0, &mut out[FQ..]);
}

fn put_g2(p: G2Projective, out: &mut [u8]) {
    let p = p.into_affine();
    let (x, y) = p.xy().unwrap_or_default();
    for (i, c) in [x.c0, x.c1, y.c0, y.c1].iter().enumerate() {
        put_limbs(&c.0 .0, &mut out[i * FQ..]);
    }
}

fn scalars(bytes: &[u8]) -> Vec<BigInt<4>> {
    bytes.chunks_exact(FR).map(limbs).collect()
}

/// Points of the proving key, read once and kept for as long as the worker lives.
///
/// # Safety
/// `bytes` holds `count` points.
#[no_mangle]
pub unsafe extern "C" fn load_g1(bytes: *const u8, count: usize) -> *mut Vec<G1Affine> {
    Box::into_raw(Box::new(slice::from_raw_parts(bytes, count * G1).chunks_exact(G1).map(g1).collect()))
}

/// # Safety
/// As `load_g1`.
#[no_mangle]
pub unsafe extern "C" fn load_g2(bytes: *const u8, count: usize) -> *mut Vec<G2Affine> {
    Box::into_raw(Box::new(slice::from_raw_parts(bytes, count * G2).chunks_exact(G2).map(g2).collect()))
}

/// The sum of each loaded point times its scalar.
///
/// # Safety
/// `points` came from `load_g1`, `by` holds a scalar for each, and `out` has room for a point.
#[no_mangle]
pub unsafe extern "C" fn sum_g1(points: *const Vec<G1Affine>, by: *const u8, out: *mut u8) {
    let points = &*points;
    let sum = G1Projective::msm_bigint(points, &scalars(slice::from_raw_parts(by, points.len() * FR)));
    put_g1(sum, slice::from_raw_parts_mut(out, G1));
}

/// # Safety
/// As `sum_g1`.
#[no_mangle]
pub unsafe extern "C" fn sum_g2(points: *const Vec<G2Affine>, by: *const u8, out: *mut u8) {
    let points = &*points;
    let sum = G2Projective::msm_bigint(points, &scalars(slice::from_raw_parts(by, points.len() * FR)));
    put_g2(sum, slice::from_raw_parts_mut(out, G2));
}

/// snarkjs, whose zkey this is, takes the 2^s-th root of unity as nqr^t, with nqr the smallest quadratic non-residue (5 on
/// this field). arkworks uses 7, its generator, and the H points are ordered by the former.
fn root(log_size: u32) -> Fr {
    let mut t = Fr::MODULUS;
    t.sub_with_borrow(&BigInt::from(1u64));
    t >>= Fr::TWO_ADICITY;
    let mut root = Fr::from(5u64).pow(t);
    for _ in log_size..Fr::TWO_ADICITY {
        root.square_in_place();
    }
    root
}

/// From values on the domain to values on its odd points in the domain twice the size, where the H points are given.
fn shift_domain(values: &mut Vec<Fr>) {
    let mut domain = Radix2EvaluationDomain::<Fr>::new(values.len()).unwrap();
    domain.group_gen = root(domain.log_size_of_group);
    domain.group_gen_inv = domain.group_gen.inverse().unwrap();
    domain.ifft_in_place(values);
    let shift = root(domain.log_size_of_group + 1);
    Radix2EvaluationDomain::<Fr>::distribute_powers_and_mul_by_const(values, shift, Fr::from(1u64));
    domain.fft_in_place(values);
}

/// The scalars of the H points: A(x)B(x) - C(x) on the shifted domain of `size` points, for the rows in `coefficients`. A
/// coefficient carries R twice, so its product with a plain witness value comes out in Montgomery form.
///
/// # Safety
/// The pointers hold `count` coefficients, `signals` witness values and room for `size` scalars.
#[no_mangle]
pub unsafe extern "C" fn quotient(
    coefficients: *const u8,
    count: usize,
    witness: *const u8,
    signals: usize,
    size: usize,
    out: *mut u8,
) {
    let witness = slice::from_raw_parts(witness, signals * FR);
    let mut rows = [vec![Fr::zero(); size], vec![Fr::zero(); size]];
    let word = |c: &[u8], i: usize| u32::from_le_bytes(c[4 * i..4 * i + 4].try_into().unwrap()) as usize;
    for c in slice::from_raw_parts(coefficients, count * COEFFICIENT).chunks_exact(COEFFICIENT) {
        let (matrix, row, signal) = (word(c, 0), word(c, 1), word(c, 2));
        rows[matrix][row] += fr(&c[12..]) * fr(&witness[signal * FR..]);
    }
    let [mut a, mut b] = rows;
    let mut c: Vec<Fr> = a.iter().zip(&b).map(|(a, b)| *a * b).collect();
    for values in [&mut a, &mut b, &mut c] {
        shift_domain(values);
    }
    let out = slice::from_raw_parts_mut(out, size * FR);
    for (i, out) in out.chunks_exact_mut(FR).enumerate() {
        put_limbs(&(a[i] * b[i] - c[i]).into_bigint().0, out);
    }
}

/// Puts the proof together. `sums` holds the A, B1, B2, C and H sums of each worker, `key` the points alpha1, beta1, beta2,
/// delta1 and delta2, and `random` 64 fresh bytes for each of the two blinding factors, which hide the witness.
/// The proof leaves as plain integers: a, b and c, each x before y.
///
/// # Safety
/// The pointers hold what is said above, and `out` has room for two G1 points and one G2 point.
#[no_mangle]
pub unsafe extern "C" fn finish(sums: *const u8, workers: usize, key: *const u8, random: *const u8, out: *mut u8) {
    let sums = slice::from_raw_parts(sums, workers * SUMS);
    let key = slice::from_raw_parts(key, 3 * G1 + 2 * G2);
    let random = slice::from_raw_parts(random, 128);
    let (alpha1, beta1, beta2) = (g1(key), g1(&key[G1..]), g2(&key[2 * G1..]));
    let (delta1, delta2) = (g1(&key[2 * G1 + G2..]), g2(&key[3 * G1 + G2..]));
    let r = Fr::from_le_bytes_mod_order(&random[..64]);
    let s = Fr::from_le_bytes_mod_order(&random[64..]);

    let mut a = delta1 * r + alpha1;
    let mut b1 = delta1 * s + beta1;
    let mut b2 = delta2 * s + beta2;
    let mut c = G1Projective::zero();
    for sums in sums.chunks_exact(SUMS) {
        a += g1(sums);
        b1 += g1(&sums[G1..]);
        b2 += g2(&sums[2 * G1..]);
        c += g1(&sums[2 * G1 + G2..]);
        c += g1(&sums[3 * G1 + G2..]);
    }
    c += a * s + b1 * r - delta1 * (r * s);

    let (a, b, c) = (a.into_affine(), b2.into_affine(), c.into_affine());
    let out = slice::from_raw_parts_mut(out, 2 * G1 + G2);
    let plain = [a.x, a.y, b.x.c0, b.x.c1, b.y.c0, b.y.c1, c.x, c.y];
    plain.iter().zip(out.chunks_exact_mut(FQ)).for_each(|(f, out)| put_limbs(&f.into_bigint().0, out));
}
