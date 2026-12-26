/**
 * Shared WGSL snippets: integer transforms, quantization, chroma QP mapping
 * and block layout helpers. All arithmetic is i32/u32 so WGSL results match
 * the TypeScript CPU backend bit-for-bit.
 */

export const COMMON_WGSL = /* wgsl */ `
const MAX_CAVLC_LEVEL: i32 = 2000;

// Forward quantizer multipliers, indexed qp%6*3 + positionClass.
const QUANT_MF = array<u32, 18>(
  13107u, 5243u, 8066u,
  11916u, 4660u, 7490u,
  10082u, 4194u, 6554u,
  9362u, 3647u, 5825u,
  8192u, 3355u, 5243u,
  7282u, 2893u, 4559u
);

// Dequantization scaling factors (Table 8-15), indexed qp%6*3 + class.
const LEVEL_SCALE = array<u32, 18>(
  10u, 13u, 16u,
  11u, 14u, 18u,
  13u, 16u, 20u,
  14u, 18u, 23u,
  16u, 20u, 25u,
  18u, 23u, 29u
);

const CHROMA_QP_MAP = array<u32, 22>(
  29u, 30u, 31u, 32u, 32u, 33u, 34u, 34u, 35u, 35u, 36u,
  36u, 37u, 37u, 37u, 38u, 38u, 38u, 39u, 39u, 39u, 39u
);

// Luma 4x4 block scan order: BLOCK_ROW[b], BLOCK_COL[b] in a 4x4 block grid.
const BLOCK_ROW = array<u32, 16>(
  0u, 0u, 1u, 1u, 0u, 0u, 1u, 1u, 2u, 2u, 3u, 3u, 2u, 2u, 3u, 3u
);
const BLOCK_COL = array<u32, 16>(
  0u, 1u, 0u, 1u, 2u, 3u, 2u, 3u, 0u, 1u, 0u, 1u, 2u, 3u, 2u, 3u
);
// BLOCK_INDEX_AT[r*4+c] maps a raster 4x4 grid position back to block order.
const BLOCK_INDEX_AT = array<u32, 16>(
  0u, 1u, 4u, 5u,
  2u, 3u, 6u, 7u,
  8u, 9u, 12u, 13u,
  10u, 11u, 14u, 15u
);

fn clip8(v: i32) -> i32 {
  return clamp(v, 0, 255);
}

fn qclass(k: u32) -> u32 {
  let r = k >> 2u;
  let c = k & 3u;
  if ((r & 1u) == 0u && (c & 1u) == 0u) {
    return 0u;
  }
  if ((r & 1u) == 1u && (c & 1u) == 1u) {
    return 2u;
  }
  return 1u;
}

fn chromaQp(qp: u32) -> u32 {
  if (qp < 30u) {
    return qp;
  }
  return CHROMA_QP_MAP[min(qp, 51u) - 30u];
}

fn fwd1d(v: vec4<i32>) -> vec4<i32> {
  let s0 = v.x + v.w;
  let s1 = v.y + v.z;
  let s2 = v.y - v.z;
  let s3 = v.x - v.w;
  return vec4<i32>(s0 + s1, 2 * s3 + s2, s0 - s1, s3 - 2 * s2);
}

fn inv1d(v: vec4<i32>) -> vec4<i32> {
  let z0 = v.x + v.z;
  let z1 = v.x - v.z;
  let z2 = (v.y >> 1u) - v.w;
  let z3 = v.y + (v.w >> 1u);
  return vec4<i32>(z0 + z3, z1 + z2, z1 - z2, z0 - z3);
}

fn fwd4x4(x: array<i32, 16>) -> array<i32, 16> {
  var a: array<i32, 16>;
  let r0 = fwd1d(vec4<i32>(x[0], x[1], x[2], x[3]));
  let r1 = fwd1d(vec4<i32>(x[4], x[5], x[6], x[7]));
  let r2 = fwd1d(vec4<i32>(x[8], x[9], x[10], x[11]));
  let r3 = fwd1d(vec4<i32>(x[12], x[13], x[14], x[15]));
  let c0 = fwd1d(vec4<i32>(r0.x, r1.x, r2.x, r3.x));
  let c1 = fwd1d(vec4<i32>(r0.y, r1.y, r2.y, r3.y));
  let c2 = fwd1d(vec4<i32>(r0.z, r1.z, r2.z, r3.z));
  let c3 = fwd1d(vec4<i32>(r0.w, r1.w, r2.w, r3.w));
  a[0] = c0.x; a[1] = c1.x; a[2] = c2.x; a[3] = c3.x;
  a[4] = c0.y; a[5] = c1.y; a[6] = c2.y; a[7] = c3.y;
  a[8] = c0.z; a[9] = c1.z; a[10] = c2.z; a[11] = c3.z;
  a[12] = c0.w; a[13] = c1.w; a[14] = c2.w; a[15] = c3.w;
  return a;
}

fn inv4x4(x: array<i32, 16>) -> array<i32, 16> {
  var t: array<i32, 16> = x;
  t[0] = t[0] + 32;
  let r0 = inv1d(vec4<i32>(t[0], t[1], t[2], t[3]));
  let r1 = inv1d(vec4<i32>(t[4], t[5], t[6], t[7]));
  let r2 = inv1d(vec4<i32>(t[8], t[9], t[10], t[11]));
  let r3 = inv1d(vec4<i32>(t[12], t[13], t[14], t[15]));
  let c0 = inv1d(vec4<i32>(r0.x, r1.x, r2.x, r3.x));
  let c1 = inv1d(vec4<i32>(r0.y, r1.y, r2.y, r3.y));
  let c2 = inv1d(vec4<i32>(r0.z, r1.z, r2.z, r3.z));
  let c3 = inv1d(vec4<i32>(r0.w, r1.w, r2.w, r3.w));
  var a: array<i32, 16>;
  a[0] = c0.x >> 6u; a[1] = c1.x >> 6u; a[2] = c2.x >> 6u; a[3] = c3.x >> 6u;
  a[4] = c0.y >> 6u; a[5] = c1.y >> 6u; a[6] = c2.y >> 6u; a[7] = c3.y >> 6u;
  a[8] = c0.z >> 6u; a[9] = c1.z >> 6u; a[10] = c2.z >> 6u; a[11] = c3.z >> 6u;
  a[12] = c0.w >> 6u; a[13] = c1.w >> 6u; a[14] = c2.w >> 6u; a[15] = c3.w >> 6u;
  return a;
}

fn h4(v: vec4<i32>) -> vec4<i32> {
  return vec4<i32>(
    v.x + v.y + v.z + v.w,
    v.x + v.y - v.z - v.w,
    v.x - v.y - v.z + v.w,
    v.x - v.y + v.z - v.w
  );
}

fn had4(x: array<i32, 16>) -> array<i32, 16> {
  let r0 = h4(vec4<i32>(x[0], x[1], x[2], x[3]));
  let r1 = h4(vec4<i32>(x[4], x[5], x[6], x[7]));
  let r2 = h4(vec4<i32>(x[8], x[9], x[10], x[11]));
  let r3 = h4(vec4<i32>(x[12], x[13], x[14], x[15]));
  let c0 = h4(vec4<i32>(r0.x, r1.x, r2.x, r3.x));
  let c1 = h4(vec4<i32>(r0.y, r1.y, r2.y, r3.y));
  let c2 = h4(vec4<i32>(r0.z, r1.z, r2.z, r3.z));
  let c3 = h4(vec4<i32>(r0.w, r1.w, r2.w, r3.w));
  var a: array<i32, 16>;
  a[0] = c0.x; a[1] = c1.x; a[2] = c2.x; a[3] = c3.x;
  a[4] = c0.y; a[5] = c1.y; a[6] = c2.y; a[7] = c3.y;
  a[8] = c0.z; a[9] = c1.z; a[10] = c2.z; a[11] = c3.z;
  a[12] = c0.w; a[13] = c1.w; a[14] = c2.w; a[15] = c3.w;
  return a;
}

fn had2(a: i32, b: i32, c: i32, d: i32) -> vec4<i32> {
  return vec4<i32>(a + b + c + d, a - b + c - d, a + b - c - d, a - b - c + d);
}

fn quantCoeff(w: i32, qp: u32, cls: u32) -> i32 {
  let per = qp / 6u;
  let rem = qp % 6u;
  let qbits = 15u + per;
  let mf = i32(QUANT_MF[rem * 3u + cls]);
  let a = abs(w);
  let z = min((a * mf + (1i << (qbits - 1u))) >> qbits, MAX_CAVLC_LEVEL);
  return select(-z, z, w >= 0);
}

fn dequantCoeff(z: i32, qp: u32, cls: u32) -> i32 {
  let per = qp / 6u;
  let rem = qp % 6u;
  let ls = i32(LEVEL_SCALE[rem * 3u + cls]) * 16;
  if (per >= 4u) {
    return (z * ls) << (per - 4u);
  }
  return (z * ls + (1i << (3u - per))) >> (4u - per);
}

fn quantLumaDc(h: i32, qp: u32) -> i32 {
  let denom = i32(LEVEL_SCALE[(qp % 6u) * 3u] << (qp / 6u));
  let a = abs(h);
  let z = min((a + (denom >> 1u)) / denom, MAX_CAVLC_LEVEL);
  return select(-z, z, h >= 0);
}

fn dequantLumaDcVal(z: i32, qp: u32) -> i32 {
  let per = qp / 6u;
  let rem = qp % 6u;
  let ls = i32(LEVEL_SCALE[rem * 3u]) * 16;
  if (per >= 6u) {
    return (z * ls) << (per - 6u);
  }
  return (z * ls + (1i << (5u - per))) >> (6u - per);
}

fn quantChromaDc(h: i32, qp: u32) -> i32 {
  let denom = i32(LEVEL_SCALE[(qp % 6u) * 3u] << (qp / 6u));
  let a = abs(h);
  let z = min((2 * a + (denom >> 1u)) / denom, MAX_CAVLC_LEVEL);
  return select(-z, z, h >= 0);
}

fn dequantChromaDcVal(z: i32, qp: u32) -> i32 {
  let per = qp / 6u;
  let rem = qp % 6u;
  let ls = i32(LEVEL_SCALE[rem * 3u]) * 16;
  if (per >= 5u) {
    return (z * ls) << (per - 5u);
  }
  return (z * ls) >> (5u - per);
}
`;
