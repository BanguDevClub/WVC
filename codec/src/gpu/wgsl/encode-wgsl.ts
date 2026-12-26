/**
 * WGSL compute shaders for the WVC encoder.
 *
 * Parallel structure:
 *  - me       : one 128-thread workgroup per macroblock evaluates the full
 *               even-pixel search space in parallel (tiled candidate search).
 *  - encode_p : one 256-thread workgroup per macroblock; pixels are predicted
 *               and reconstructed in parallel, while 24 threads transform and
 *               quantize the 4x4 blocks.
 *  - encode_i : one 256-thread workgroup per macroblock on an anti-diagonal.
 *               The host dispatches diagonals in order (wavefront), so every
 *               top/left intra reference was reconstructed by an earlier
 *               dispatch. Mode search, Hadamard DC, transforms and
 *               quantization all stay on the GPU.
 */

import { COMMON_WGSL } from "./common.ts";

export const ENCODE_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  mbW: u32,
  mbH: u32,
  qp: u32,
  searchRadius: u32,
  candidateSide: u32,
  frameType: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
  pad3: u32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> refF: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> recF: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> levels: array<i32>;
@group(0) @binding(5) var<storage, read_write> metaBuf: array<i32>;
@group(0) @binding(6) var<storage, read> diag: array<u32>;

${COMMON_WGSL}

// --- Packed byte-plane frame access (4 samples per u32, little-endian) -----

fn yWords() -> u32 {
  return (P.width * P.height) >> 2u;
}

fn cWords() -> u32 {
  return ((P.width >> 1u) * (P.height >> 1u)) >> 2u;
}

fn yStrideWords() -> u32 {
  return P.width >> 2u;
}

fn cStrideWords() -> u32 {
  return P.width >> 3u;
}

fn chromaBase(comp: u32) -> u32 {
  if (comp == 0u) {
    return yWords();
  }
  return yWords() + cWords();
}

fn loadSrcLuma(x: i32, y: i32) -> i32 {
  let idx = u32(y) * yStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((src[idx] >> shift) & 255u);
}

fn loadSrcChroma(comp: u32, x: i32, y: i32) -> i32 {
  let idx = chromaBase(comp) + u32(y) * cStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((src[idx] >> shift) & 255u);
}

fn loadRefLuma(x: i32, y: i32) -> i32 {
  let idx = u32(y) * yStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((atomicLoad(&refF[idx]) >> shift) & 255u);
}

fn loadRefChroma(comp: u32, x: i32, y: i32) -> i32 {
  let idx = chromaBase(comp) + u32(y) * cStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((atomicLoad(&refF[idx]) >> shift) & 255u);
}

// Intra prediction reads the current frame's partially reconstructed image
// (neighbouring wavefront diagonals), not the previous reference frame.
fn loadCurLuma(x: i32, y: i32) -> i32 {
  let idx = u32(y) * yStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((atomicLoad(&recF[idx]) >> shift) & 255u);
}

fn loadCurChroma(comp: u32, x: i32, y: i32) -> i32 {
  let idx = chromaBase(comp) + u32(y) * cStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  return i32((atomicLoad(&recF[idx]) >> shift) & 255u);
}

fn storeRecLuma(x: i32, y: i32, value: i32) {
  let idx = u32(y) * yStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  let v = u32(clip8(value)) & 255u;
  atomicAnd(&recF[idx], ~(255u << shift));
  atomicOr(&recF[idx], v << shift);
}

fn storeRecChroma(comp: u32, x: i32, y: i32, value: i32) {
  let idx = chromaBase(comp) + u32(y) * cStrideWords() + (u32(x) >> 2u);
  let shift = (u32(x) & 3u) * 8u;
  let v = u32(clip8(value)) & 255u;
  atomicAnd(&recF[idx], ~(255u << shift));
  atomicOr(&recF[idx], v << shift);
}

// --- Workgroup scratch memory ----------------------------------------------

var<workgroup> sTop: array<i32, 16>;
var<workgroup> sLeft: array<i32, 16>;
var<workgroup> sTopC: array<i32, 16>;   // [0..7] U, [8..15] V
var<workgroup> sLeftC: array<i32, 16>;
var<workgroup> sTopLeft: i32;
var<workgroup> sTopLeftC: array<i32, 2>;
var<workgroup> sAvail: array<u32, 2>;   // [0] top, [1] left
var<workgroup> sRes: array<i32, 256>;
var<workgroup> sResC: array<i32, 128>;
var<workgroup> sDc: array<i32, 16>;
var<workgroup> sDcC: array<i32, 8>;
var<workgroup> sDcZ: array<i32, 8>;
var<workgroup> sModeSse: array<u32, 4>;
var<workgroup> sSse: array<u32, 256>;
var<workgroup> sChosen: array<u32, 2>;
var<workgroup> sCbp: atomic<u32>;
var<workgroup> sSad: array<u32, 128>;
var<workgroup> sIdx: array<u32, 128>;
var<workgroup> sSearch: array<i32, 2>;

// --- Intra prediction -------------------------------------------------------

fn lumaDcValue() -> i32 {
  var sum = 0;
  if (sAvail[0] == 1u) {
    for (var i = 0u; i < 16u; i = i + 1u) {
      sum = sum + sTop[i];
    }
  }
  if (sAvail[1] == 1u) {
    for (var i = 0u; i < 16u; i = i + 1u) {
      sum = sum + sLeft[i];
    }
  }
  if (sAvail[0] == 1u && sAvail[1] == 1u) {
    return (sum + 16) >> 5;
  }
  if (sAvail[0] == 1u || sAvail[1] == 1u) {
    return (sum + 8) >> 4;
  }
  return 128;
}

// mode: 0 vertical, 1 horizontal, 2 DC, 3 plane (x,y are 0..15 in the MB).
fn lumaPred(mode: u32, x: i32, y: i32) -> i32 {
  if (mode == 0u) {
    return sTop[u32(x)];
  }
  if (mode == 1u) {
    return sLeft[u32(y)];
  }
  if (mode == 2u) {
    return lumaDcValue();
  }
  var iH = 0;
  var iV = 0;
  for (var i = 0u; i < 8u; i = i + 1u) {
    var topRef = sTopLeft;
    var leftRef = sTopLeft;
    if (i < 7u) {
      topRef = sTop[6u - i];
      leftRef = sLeft[6u - i];
    }
    let w = i32(i) + 1;
    iH = iH + w * (sTop[8u + i] - topRef);
    iV = iV + w * (sLeft[8u + i] - leftRef);
  }
  let a = 16 * (sTop[15] + sLeft[15]);
  let b = (5 * iH + 32) >> 6;
  let c = (5 * iV + 32) >> 6;
  return clip8((a + b * (x - 7) + c * (y - 7) + 16) >> 5);
}

fn chromaDcSubblock(comp: u32, blockX: u32, blockY: u32) -> i32 {
  let hasTop = sAvail[0] == 1u;
  let hasLeft = sAvail[1] == 1u;
  var useTop = false;
  var useLeft = false;
  if (blockX == 0u && blockY == 0u) {
    useTop = hasTop;
    useLeft = hasLeft;
  } else if (blockY == 0u) {
    if (hasTop) {
      useTop = true;
    } else if (hasLeft) {
      useLeft = true;
    }
  } else if (blockX == 0u) {
    if (hasLeft) {
      useLeft = true;
    } else if (hasTop) {
      useTop = true;
    }
  } else {
    useTop = hasTop;
    useLeft = hasLeft;
  }
  let base = comp * 8u;
  let x0 = blockX * 4u;
  let y0 = blockY * 4u;
  var sum = 0;
  var count = 0;
  if (useTop) {
    for (var i = 0u; i < 4u; i = i + 1u) {
      sum = sum + sTopC[base + x0 + i];
      count = count + 1;
    }
  }
  if (useLeft) {
    for (var i = 0u; i < 4u; i = i + 1u) {
      sum = sum + sLeftC[base + y0 + i];
      count = count + 1;
    }
  }
  if (count == 0) {
    return 128;
  }
  return (sum + (count >> 1)) / count;
}

// mode: 0 DC, 1 horizontal, 2 vertical, 3 plane (x,y are 0..7 in the MB).
fn chromaPred(mode: u32, comp: u32, x: i32, y: i32) -> i32 {
  let base = comp * 8u;
  if (mode == 0u) {
    return chromaDcSubblock(comp, u32(x) >> 2u, u32(y) >> 2u);
  }
  if (mode == 1u) {
    return sLeftC[base + u32(y)];
  }
  if (mode == 2u) {
    return sTopC[base + u32(x)];
  }
  var iH = 0;
  var iV = 0;
  for (var i = 0u; i < 4u; i = i + 1u) {
    var topRef = sTopLeftC[comp];
    var leftRef = sTopLeftC[comp];
    if (i < 3u) {
      topRef = sTopC[base + 2u - i];
      leftRef = sLeftC[base + 2u - i];
    }
    let w = i32(i) + 1;
    iH = iH + w * (sTopC[base + 4u + i] - topRef);
    iV = iV + w * (sLeftC[base + 4u + i] - leftRef);
  }
  let a = 16 * (sTopC[base + 7u] + sLeftC[base + 7u]);
  let b = (34 * iH + 32) >> 6;
  let c = (34 * iV + 32) >> 6;
  return clip8((a + b * (x - 3) + c * (y - 3) + 16) >> 5);
}

fn blockIndexAt(r: u32, c: u32) -> u32 {
  return BLOCK_INDEX_AT[r * 4u + c];
}

// --- Motion estimation (one workgroup per macroblock) -----------------------
// Two-stage search shared with the CPU backend:
//   1) coarse 4-pixel grid over [-coarseRadius, +coarseRadius], scored with an
//      8x8 subsampled SAD (64 samples per candidate);
//   2) 3x3 refinement at 2-pixel spacing around the coarse winner, scored with
//      the full 16x16 SAD.
// Candidate order and strict-improvement tie-breaking match the CPU kernel.

@compute @workgroup_size(128)
fn me(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let mb = wid.x;
  let mbx = mb % P.mbW;
  let mby = mb / P.mbW;
  let x0 = i32(mbx * 16u);
  let y0 = i32(mby * 16u);
  let radius = i32(P.searchRadius);
  let coarseRadius = (radius / 4) * 4;
  let side = u32(coarseRadius / 2 + 1);
  let total = side * side;
  let width = i32(P.width);
  let height = i32(P.height);

  // Stage 1: coarse grid with subsampled SAD.
  var bestSad = 0xFFFFFFFFu;
  var bestCi = 0xFFFFFFFFu;
  var ci = lid.x;
  loop {
    if (ci >= total) {
      break;
    }
    let cx = ci % side;
    let cy = ci / side;
    let dx = i32(cx * 4u) - coarseRadius;
    let dy = i32(cy * 4u) - coarseRadius;
    var sad = 0xFFFFFFFFu;
    if (x0 + dx >= 0 && y0 + dy >= 0 && x0 + dx + 16 <= width && y0 + dy + 16 <= height) {
      var sum = 0u;
      for (var sy = 0u; sy < 8u; sy = sy + 1u) {
        let py = sy * 2u;
        for (var sx = 0u; sx < 8u; sx = sx + 1u) {
          let px = sx * 2u;
          let sv = loadSrcLuma(x0 + i32(px), y0 + i32(py));
          let rv = loadRefLuma(x0 + dx + i32(px), y0 + dy + i32(py));
          sum = sum + u32(abs(sv - rv));
        }
      }
      sad = sum;
    }
    if (sad < bestSad || (sad == bestSad && ci < bestCi)) {
      bestSad = sad;
      bestCi = ci;
    }
    ci = ci + 128u;
  }
  sSad[lid.x] = bestSad;
  sIdx[lid.x] = bestCi;
  workgroupBarrier();
  if (lid.x == 0u) {
    var gSad = 0xFFFFFFFFu;
    var gCi = 0xFFFFFFFFu;
    for (var t = 0u; t < 128u; t = t + 1u) {
      let sv = sSad[t];
      let cv = sIdx[t];
      if (sv < gSad || (sv == gSad && cv < gCi)) {
        gSad = sv;
        gCi = cv;
      }
    }
    let cx = gCi % side;
    let cy = gCi / side;
    sSearch[0] = i32(cx * 4u) - coarseRadius;
    sSearch[1] = i32(cy * 4u) - coarseRadius;
  }
  workgroupBarrier();

  // Stage 2: 3x3 even-pixel refinement around the coarse winner with full SAD.
  var sad2 = 0xFFFFFFFFu;
  var idx2 = 0xFFFFFFFFu;
  if (lid.x < 9u) {
    let rx = i32(lid.x % 3u) - 1;
    let ry = i32(lid.x / 3u) - 1;
    let dx = sSearch[0] + rx * 2;
    let dy = sSearch[1] + ry * 2;
    if (dx >= -radius && dx <= radius && dy >= -radius && dy <= radius) {
      if (x0 + dx >= 0 && y0 + dy >= 0 && x0 + dx + 16 <= width && y0 + dy + 16 <= height) {
        var sum = 0u;
        for (var py = 0u; py < 16u; py = py + 1u) {
          for (var px = 0u; px < 16u; px = px + 1u) {
            let sv = loadSrcLuma(x0 + i32(px), y0 + i32(py));
            let rv = loadRefLuma(x0 + dx + i32(px), y0 + dy + i32(py));
            sum = sum + u32(abs(sv - rv));
          }
        }
        sad2 = sum;
        idx2 = lid.x;
      }
    }
  }
  sSad[lid.x] = sad2;
  sIdx[lid.x] = idx2;
  workgroupBarrier();
  if (lid.x == 0u) {
    var gSad = 0xFFFFFFFFu;
    var gRi = 0xFFFFFFFFu;
    for (var t = 0u; t < 9u; t = t + 1u) {
      let sv = sSad[t];
      let ri = sIdx[t];
      if (sv < gSad || (sv == gSad && ri < gRi)) {
        gSad = sv;
        gRi = ri;
      }
    }
    let rx = i32(gRi % 3u) - 1;
    let ry = i32(gRi / 3u) - 1;
    let dx = sSearch[0] + rx * 2;
    let dy = sSearch[1] + ry * 2;
    // Store H.264 quarter-pel motion vectors.
    metaBuf[mb * 8u + 4u] = dx * 4;
    metaBuf[mb * 8u + 5u] = dy * 4;
  }
}

// --- P-frame encode (one workgroup per macroblock) --------------------------

@compute @workgroup_size(256)
fn encode_p(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let mb = wid.x;
  let mbx = mb % P.mbW;
  let mby = mb / P.mbW;
  let x0 = i32(mbx * 16u);
  let y0 = i32(mby * 16u);
  let xc0 = i32(mbx * 8u);
  let yc0 = i32(mby * 8u);
  let base = mb * 400u;
  let mvX = metaBuf[mb * 8u + 4u];
  let mvY = metaBuf[mb * 8u + 5u];
  let dx = mvX >> 2u;
  let dy = mvY >> 2u;
  let dxC = mvX >> 3u;
  let dyC = mvY >> 3u;

  if (lid.x == 0u) {
    atomicStore(&sCbp, 0u);
  }

  // Pixel residuals against the motion-compensated reference.
  let lx = lid.x & 15u;
  let ly = lid.x >> 4u;
  sRes[lid.x] = loadSrcLuma(x0 + i32(lx), y0 + i32(ly))
    - loadRefLuma(x0 + i32(lx) + dx, y0 + i32(ly) + dy);
  if (lid.x < 128u) {
    let comp = lid.x >> 6u;
    let px = lid.x & 7u;
    let py = (lid.x >> 3u) & 7u;
    sResC[lid.x] = loadSrcChroma(comp, xc0 + i32(px), yc0 + i32(py))
      - loadRefChroma(comp, xc0 + i32(px) + dxC, yc0 + i32(py) + dyC);
  }
  workgroupBarrier();

  // Forward transforms. Luma blocks keep their DC in-block; chroma blocks
  // export DC into sDcC for the 2x2 Hadamard.
  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var block: array<i32, 16>;
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        block[py * 4u + px] = sRes[(br * 4u + py) * 16u + bc * 4u + px];
      }
    }
    let w = fwd4x4(block);
    for (var k = 0u; k < 16u; k = k + 1u) {
      sRes[(br * 4u + (k >> 2u)) * 16u + bc * 4u + (k & 3u)] = w[k];
    }
  }
  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    var block: array<i32, 16>;
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        block[py * 4u + px] = sResC[comp * 64u + (by + py) * 8u + bx + px];
      }
    }
    let w = fwd4x4(block);
    sDcC[c] = w[0];
    for (var k = 0u; k < 16u; k = k + 1u) {
      sResC[comp * 64u + (by + (k >> 2u)) * 8u + bx + (k & 3u)] = w[k];
    }
  }
  workgroupBarrier();

  if (lid.x == 0u) {
    let qpc = chromaQp(P.qp);
    for (var comp = 0u; comp < 2u; comp = comp + 1u) {
      let c0 = comp * 4u;
      let h = had2(sDcC[c0], sDcC[c0 + 1u], sDcC[c0 + 2u], sDcC[c0 + 3u]);
      var z: array<i32, 4>;
      var dq: array<i32, 4>;
      for (var k = 0u; k < 4u; k = k + 1u) {
        z[k] = quantChromaDc(h[k], qpc);
        sDcZ[c0 + k] = z[k];
        dq[k] = dequantChromaDcVal(z[k], qpc);
      }
      let rc = had2(dq[0], dq[1], dq[2], dq[3]);
      for (var k = 0u; k < 4u; k = k + 1u) {
        sDcC[c0 + k] = rc[k];
      }
    }
  }
  workgroupBarrier();

  // Quantize + reconstruct luma blocks (no DC Hadamard for inter blocks).
  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var z: array<i32, 16>;
    var d: array<i32, 16>;
    var any = false;
    for (var k = 0u; k < 16u; k = k + 1u) {
      let wv = sRes[(br * 4u + (k >> 2u)) * 16u + bc * 4u + (k & 3u)];
      let zz = quantCoeff(wv, P.qp, qclass(k));
      z[k] = zz;
      levels[base + b * 16u + k] = zz;
      if (zz != 0) {
        any = true;
      }
      d[k] = dequantCoeff(zz, P.qp, qclass(k));
    }
    if (any) {
      atomicOr(&sCbp, 1u << (b >> 2u));
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        sRes[(br * 4u + py) * 16u + bc * 4u + px] = rc[py * 4u + px];
      }
    }
  }

  // Quantize + reconstruct chroma AC (DC came from the 2x2 Hadamard above).
  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    let qpc = chromaQp(P.qp);
    let off = base + select(320u, 256u, comp == 0u) + blk * 16u;
    levels[off] = sDcZ[c];
    if (sDcZ[c] != 0) {
      atomicOr(&sCbp, 16u);
    }
    var z: array<i32, 16>;
    var d: array<i32, 16>;
    z[0] = sDcZ[c];
    d[0] = sDcC[c];
    for (var k = 1u; k < 16u; k = k + 1u) {
      let wv = sResC[comp * 64u + (by + (k >> 2u)) * 8u + bx + (k & 3u)];
      let zz = quantCoeff(wv, qpc, qclass(k));
      z[k] = zz;
      levels[off + k] = zz;
      if (zz != 0) {
        atomicOr(&sCbp, 32u);
      }
      d[k] = dequantCoeff(zz, qpc, qclass(k));
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        sResC[comp * 64u + (by + py) * 8u + bx + px] = rc[py * 4u + px];
      }
    }
  }
  workgroupBarrier();

  if (lid.x == 0u) {
    let flags = atomicLoad(&sCbp);
    let lumaBits = flags & 15u;
    var chromaCbp = 0u;
    if ((flags & 32u) != 0u) {
      chromaCbp = 2u;
    } else if ((flags & 16u) != 0u) {
      chromaCbp = 1u;
    }
    let mbase = mb * 8u;
    metaBuf[mbase] = 0; // MB_TYPE_INTER16
    metaBuf[mbase + 1u] = 0;
    metaBuf[mbase + 2u] = 0;
    metaBuf[mbase + 3u] = i32(lumaBits | (chromaCbp << 4u));
    metaBuf[mbase + 6u] = i32(P.qp);
    metaBuf[mbase + 7u] = 0;

  }

  // Write reconstructed pixels.
  let predY = loadRefLuma(x0 + i32(lx) + dx, y0 + i32(ly) + dy);
  storeRecLuma(x0 + i32(lx), y0 + i32(ly), predY + sRes[lid.x]);
  if (lid.x < 128u) {
    let comp = lid.x >> 6u;
    let px = lid.x & 7u;
    let py = (lid.x >> 3u) & 7u;
    let predC = loadRefChroma(comp, xc0 + i32(px) + dxC, yc0 + i32(py) + dyC);
    storeRecChroma(comp, xc0 + i32(px), yc0 + i32(py), predC + sResC[lid.x]);
  }
}

// --- I-frame encode (one workgroup per macroblock on a wavefront diagonal) --

@compute @workgroup_size(256)
fn encode_i(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let d = diag[0];
  var startX = 0u;
  if (d >= P.mbH - 1u) {
    startX = d - (P.mbH - 1u);
  }
  let mbx = startX + wid.x;
  let mby = d - mbx;
  let mb = mby * P.mbW + mbx;
  let x0 = i32(mbx * 16u);
  let y0 = i32(mby * 16u);
  let xc0 = i32(mbx * 8u);
  let yc0 = i32(mby * 8u);
  let base = mb * 400u;
  let topAvail = mby > 0u;
  let leftAvail = mbx > 0u;
  let both = topAvail && leftAvail;

  if (lid.x < 4u) {
    sModeSse[lid.x] = 0xFFFFFFFFu;
  }
  if (lid.x == 0u) {
    sAvail[0] = select(0u, 1u, topAvail);
    sAvail[1] = select(0u, 1u, leftAvail);
    atomicStore(&sCbp, 0u);
    if (both) {
      sTopLeft = loadCurLuma(x0 - 1, y0 - 1);
      sTopLeftC[0] = loadCurChroma(0u, xc0 - 1, yc0 - 1);
      sTopLeftC[1] = loadCurChroma(1u, xc0 - 1, yc0 - 1);
    } else {
      sTopLeft = 0;
      sTopLeftC[0] = 0;
      sTopLeftC[1] = 0;
    }
  }
  if (lid.x < 16u) {
    if (topAvail) {
      sTop[lid.x] = loadCurLuma(x0 + i32(lid.x), y0 - 1);
    } else {
      sTop[lid.x] = 0;
    }
    if (leftAvail) {
      sLeft[lid.x] = loadCurLuma(x0 - 1, y0 + i32(lid.x));
    } else {
      sLeft[lid.x] = 0;
    }
  }
  if (lid.x < 8u) {
    if (topAvail) {
      sTopC[lid.x] = loadCurChroma(0u, xc0 + i32(lid.x), yc0 - 1);
      sTopC[8u + lid.x] = loadCurChroma(1u, xc0 + i32(lid.x), yc0 - 1);
    } else {
      sTopC[lid.x] = 0;
      sTopC[8u + lid.x] = 0;
    }
    if (leftAvail) {
      sLeftC[lid.x] = loadCurChroma(0u, xc0 - 1, yc0 + i32(lid.x));
      sLeftC[8u + lid.x] = loadCurChroma(1u, xc0 - 1, yc0 + i32(lid.x));
    } else {
      sLeftC[lid.x] = 0;
      sLeftC[8u + lid.x] = 0;
    }
  }
  workgroupBarrier();

  // Luma mode search: allowed modes are all four inside the picture and only
  // DC (mode 2) on top/left boundaries.
  let lx = lid.x & 15u;
  let ly = lid.x >> 4u;
  let srcY = loadSrcLuma(x0 + i32(lx), y0 + i32(ly));
  for (var mode = 0u; mode < 4u; mode = mode + 1u) {
    if (both || mode == 2u) {
      let diff = srcY - lumaPred(mode, i32(lx), i32(ly));
      sSse[lid.x] = u32(diff * diff);
      workgroupBarrier();
      if (lid.x == 0u) {
        var sum = 0u;
        for (var i = 0u; i < 256u; i = i + 1u) {
          sum = sum + sSse[i];
        }
        sModeSse[mode] = sum;
      }
      workgroupBarrier();
    }
  }
  if (lid.x == 0u) {
    var bestMode = 2u;
    var bestSse = 0xFFFFFFFFu;
    for (var mode = 0u; mode < 4u; mode = mode + 1u) {
      if ((both || mode == 2u) && sModeSse[mode] < bestSse) {
        bestSse = sModeSse[mode];
        bestMode = mode;
      }
    }
    sChosen[0] = bestMode;
  }
  workgroupBarrier();
  sRes[lid.x] = srcY - lumaPred(sChosen[0], i32(lx), i32(ly));
  workgroupBarrier();

  // Chroma mode search (joint U+V SSE; allowed modes all four inside the
  // picture and DC (mode 0) on boundaries).
  for (var mode = 0u; mode < 4u; mode = mode + 1u) {
    if (both || mode == 0u) {
      if (lid.x < 128u) {
        let comp = lid.x >> 6u;
        let px = lid.x & 7u;
        let py = (lid.x >> 3u) & 7u;
        let srcC = loadSrcChroma(comp, xc0 + i32(px), yc0 + i32(py));
        let diff = srcC - chromaPred(mode, comp, i32(px), i32(py));
        sSse[lid.x] = u32(diff * diff);
      } else {
        sSse[lid.x] = 0u;
      }
      workgroupBarrier();
      if (lid.x == 0u) {
        var sum = 0u;
        for (var i = 0u; i < 128u; i = i + 1u) {
          sum = sum + sSse[i];
        }
        sModeSse[mode] = sum;
      }
      workgroupBarrier();
    }
  }
  if (lid.x == 0u) {
    var bestMode = 0u;
    var bestSse = 0xFFFFFFFFu;
    for (var mode = 0u; mode < 4u; mode = mode + 1u) {
      if ((both || mode == 0u) && sModeSse[mode] < bestSse) {
        bestSse = sModeSse[mode];
        bestMode = mode;
      }
    }
    sChosen[1] = bestMode;
  }
  workgroupBarrier();
  if (lid.x < 128u) {
    let comp = lid.x >> 6u;
    let px = lid.x & 7u;
    let py = (lid.x >> 3u) & 7u;
    let srcC = loadSrcChroma(comp, xc0 + i32(px), yc0 + i32(py));
    sResC[lid.x] = srcC - chromaPred(sChosen[1], comp, i32(px), i32(py));
  }
  workgroupBarrier();

  // Forward transforms: luma Intra16 keeps AC in sRes and exports DC to sDc;
  // chroma keeps AC in sResC and exports DC to sDcC.
  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var block: array<i32, 16>;
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        block[py * 4u + px] = sRes[(br * 4u + py) * 16u + bc * 4u + px];
      }
    }
    let w = fwd4x4(block);
    sDc[b] = w[0];
    for (var k = 1u; k < 16u; k = k + 1u) {
      sRes[(br * 4u + (k >> 2u)) * 16u + bc * 4u + (k & 3u)] = w[k];
    }
  }
  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    var block: array<i32, 16>;
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        block[py * 4u + px] = sResC[comp * 64u + (by + py) * 8u + bx + px];
      }
    }
    let w = fwd4x4(block);
    sDcC[c] = w[0];
    for (var k = 1u; k < 16u; k = k + 1u) {
      sResC[comp * 64u + (by + (k >> 2u)) * 8u + bx + (k & 3u)] = w[k];
    }
  }
  workgroupBarrier();

  // Luma DC Hadamard + quant + inverse (thread 0) and chroma 2x2 DC (thread 1).
  if (lid.x == 0u) {
    var dcRaster: array<i32, 16>;
    for (var r = 0u; r < 4u; r = r + 1u) {
      for (var c = 0u; c < 4u; c = c + 1u) {
        dcRaster[r * 4u + c] = sDc[blockIndexAt(r, c)];
      }
    }
    let h = had4(dcRaster);
    var z: array<i32, 16>;
    var dq: array<i32, 16>;
    for (var k = 0u; k < 16u; k = k + 1u) {
      z[k] = quantLumaDc(h[k], P.qp);
      levels[base + 384u + k] = z[k];
      dq[k] = dequantLumaDcVal(z[k], P.qp);
    }
    let recon = had4(dq);
    for (var r = 0u; r < 4u; r = r + 1u) {
      for (var c = 0u; c < 4u; c = c + 1u) {
        sDc[blockIndexAt(r, c)] = recon[r * 4u + c];
      }
    }
  }
  if (lid.x == 1u) {
    let qpc = chromaQp(P.qp);
    for (var comp = 0u; comp < 2u; comp = comp + 1u) {
      let c0 = comp * 4u;
      let h = had2(sDcC[c0], sDcC[c0 + 1u], sDcC[c0 + 2u], sDcC[c0 + 3u]);
      var z: array<i32, 4>;
      var dq: array<i32, 4>;
      for (var k = 0u; k < 4u; k = k + 1u) {
        z[k] = quantChromaDc(h[k], qpc);
        sDcZ[c0 + k] = z[k];
        dq[k] = dequantChromaDcVal(z[k], qpc);
      }
      let rc = had2(dq[0], dq[1], dq[2], dq[3]);
      for (var k = 0u; k < 4u; k = k + 1u) {
        sDcC[c0 + k] = rc[k];
      }
    }
  }
  workgroupBarrier();

  // Quantize + reconstruct luma AC (DC coefficient comes from sDc).
  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var z: array<i32, 16>;
    var d: array<i32, 16>;
    z[0] = 0;
    d[0] = sDc[b];
    levels[base + b * 16u] = 0;
    var any = false;
    for (var k = 1u; k < 16u; k = k + 1u) {
      let wv = sRes[(br * 4u + (k >> 2u)) * 16u + bc * 4u + (k & 3u)];
      let zz = quantCoeff(wv, P.qp, qclass(k));
      z[k] = zz;
      levels[base + b * 16u + k] = zz;
      if (zz != 0) {
        any = true;
      }
      d[k] = dequantCoeff(zz, P.qp, qclass(k));
    }
    if (any) {
      atomicOr(&sCbp, 1u << (b >> 2u));
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        sRes[(br * 4u + py) * 16u + bc * 4u + px] = rc[py * 4u + px];
      }
    }
  }

  // Quantize + reconstruct chroma AC (DC coefficient comes from sDcC).
  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    let qpc = chromaQp(P.qp);
    let off = base + select(320u, 256u, comp == 0u) + blk * 16u;
    levels[off] = sDcZ[c];
    if (sDcZ[c] != 0) {
      atomicOr(&sCbp, 16u);
    }
    var z: array<i32, 16>;
    var d: array<i32, 16>;
    z[0] = sDcZ[c];
    d[0] = sDcC[c];
    for (var k = 1u; k < 16u; k = k + 1u) {
      let wv = sResC[comp * 64u + (by + (k >> 2u)) * 8u + bx + (k & 3u)];
      let zz = quantCoeff(wv, qpc, qclass(k));
      z[k] = zz;
      levels[off + k] = zz;
      if (zz != 0) {
        atomicOr(&sCbp, 32u);
      }
      d[k] = dequantCoeff(zz, qpc, qclass(k));
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        sResC[comp * 64u + (by + py) * 8u + bx + px] = rc[py * 4u + px];
      }
    }
  }
  workgroupBarrier();

  if (lid.x == 0u) {
    let flags = atomicLoad(&sCbp);
    let lumaBits = flags & 15u;
    var chromaCbp = 0u;
    if ((flags & 32u) != 0u) {
      chromaCbp = 2u;
    } else if ((flags & 16u) != 0u) {
      chromaCbp = 1u;
    }
    let mbase = mb * 8u;
    metaBuf[mbase] = 1; // MB_TYPE_INTRA16
    metaBuf[mbase + 1u] = i32(sChosen[0]);
    metaBuf[mbase + 2u] = i32(sChosen[1]);
    metaBuf[mbase + 3u] = i32(lumaBits | (chromaCbp << 4u));
    metaBuf[mbase + 4u] = 0;
    metaBuf[mbase + 5u] = 0;
    metaBuf[mbase + 6u] = i32(P.qp);
    metaBuf[mbase + 7u] = 0;

  }

  // Write reconstructed luma and chroma.
  let predY = lumaPred(sChosen[0], i32(lx), i32(ly));
  storeRecLuma(x0 + i32(lx), y0 + i32(ly), predY + sRes[lid.x]);
  if (lid.x < 128u) {
    let comp = lid.x >> 6u;
    let px = lid.x & 7u;
    let py = (lid.x >> 3u) & 7u;
    let predC = chromaPred(sChosen[1], comp, i32(px), i32(py));
    storeRecChroma(comp, xc0 + i32(px), yc0 + i32(py), predC + sResC[lid.x]);
  }
}
`;
