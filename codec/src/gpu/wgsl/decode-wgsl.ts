/**
 * WGSL compute shaders for the WVC decoder.
 *
 *  - decode_p : one 32-thread workgroup per macroblock. Reads parsed
 *               coefficients + final MVs, predicts from the reference frame,
 *               inverse-transforms and writes the reconstructed frame.
 *  - decode_i : one 32-thread workgroup per macroblock on an anti-diagonal.
 *               The host dispatches one compute pass per diagonal so
 *               neighbour samples from the previous diagonal are visible.
 */

import { COMMON_WGSL } from "./common.ts";

export const DECODE_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  mbW: u32,
  mbH: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
  pad3: u32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> levels: array<i32>;
@group(0) @binding(2) var<storage, read> metaBuf: array<i32>;
@group(0) @binding(3) var<storage, read_write> refF: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> recF: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> diag: array<u32>;

${COMMON_WGSL}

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

var<workgroup> sTop: array<i32, 16>;
var<workgroup> sLeft: array<i32, 16>;
var<workgroup> sTopC: array<i32, 16>;
var<workgroup> sLeftC: array<i32, 16>;
var<workgroup> sTopLeft: i32;
var<workgroup> sTopLeftC: array<i32, 2>;
var<workgroup> sAvail: array<u32, 2>;
var<workgroup> sDc: array<i32, 16>;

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

// --- P-frame reconstruction: one workgroup per macroblock -------------------

@compute @workgroup_size(32)
fn decode_p(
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
  let mbase = mb * 8u;
  let cbp = u32(metaBuf[mbase + 3u]);
  let mvX = metaBuf[mbase + 4u];
  let mvY = metaBuf[mbase + 5u];
  let qp = u32(metaBuf[mbase + 6u]);
  let qpc = chromaQp(qp);
  let dx = mvX >> 2u;
  let dy = mvY >> 2u;
  let dxC = mvX >> 3u;
  let dyC = mvY >> 3u;

  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var d: array<i32, 16>;
    if ((cbp & (1u << (b >> 2u))) != 0u) {
      for (var k = 0u; k < 16u; k = k + 1u) {
        d[k] = dequantCoeff(levels[base + b * 16u + k], qp, qclass(k));
      }
    } else {
      for (var k = 0u; k < 16u; k = k + 1u) {
        d[k] = 0;
      }
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        let mx = bc * 4u + px;
        let my = br * 4u + py;
        let pred = loadRefLuma(x0 + i32(mx) + dx, y0 + i32(my) + dy);
        storeRecLuma(x0 + i32(mx), y0 + i32(my), pred + rc[py * 4u + px]);
      }
    }
  }

  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    let chromaCbp = (cbp >> 4u) & 3u;
    let compBase = base + select(320u, 256u, comp == 0u);
    let off = compBase + blk * 16u;
    var d: array<i32, 16>;
    if (chromaCbp == 0u) {
      for (var k = 0u; k < 16u; k = k + 1u) {
        d[k] = 0;
      }
    } else {
      var ddc: array<i32, 4>;
      for (var b = 0u; b < 4u; b = b + 1u) {
        ddc[b] = dequantChromaDcVal(levels[compBase + b * 16u], qpc);
      }
      let rdc = had2(ddc[0], ddc[1], ddc[2], ddc[3]);
      var dcr: array<i32, 4>;
      dcr[0] = rdc.x;
      dcr[1] = rdc.y;
      dcr[2] = rdc.z;
      dcr[3] = rdc.w;
      d[0] = dcr[blk];
      if (chromaCbp == 2u) {
        for (var k = 1u; k < 16u; k = k + 1u) {
          d[k] = dequantCoeff(levels[off + k], qpc, qclass(k));
        }
      } else {
        for (var k = 1u; k < 16u; k = k + 1u) {
          d[k] = 0;
        }
      }
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        let cx = bx + px;
        let cy = by + py;
        let pred = loadRefChroma(comp, xc0 + i32(cx) + dxC, yc0 + i32(cy) + dyC);
        storeRecChroma(comp, xc0 + i32(cx), yc0 + i32(cy), pred + rc[py * 4u + px]);
      }
    }
  }
}

// --- I-frame reconstruction: one workgroup per wavefront diagonal MB --------

@compute @workgroup_size(32)
fn decode_i(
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
  let mbase = mb * 8u;
  let predMode = u32(metaBuf[mbase + 1u]);
  let chromaMode = u32(metaBuf[mbase + 2u]);
  let cbp = u32(metaBuf[mbase + 3u]);
  let qp = u32(metaBuf[mbase + 6u]);
  let qpc = chromaQp(qp);
  let topAvail = mby > 0u;
  let leftAvail = mbx > 0u;
  let both = topAvail && leftAvail;

  if (lid.x == 0u) {
    sAvail[0] = select(0u, 1u, topAvail);
    sAvail[1] = select(0u, 1u, leftAvail);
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

  // Luma DC: inverse quantize + inverse Hadamard into per-block DC values.
  if (lid.x == 0u) {
    var dq: array<i32, 16>;
    for (var k = 0u; k < 16u; k = k + 1u) {
      dq[k] = dequantLumaDcVal(levels[base + 384u + k], qp);
    }
    let recon = had4(dq);
    for (var r = 0u; r < 4u; r = r + 1u) {
      for (var c = 0u; c < 4u; c = c + 1u) {
        sDc[BLOCK_INDEX_AT[r * 4u + c]] = recon[r * 4u + c];
      }
    }
  }
  workgroupBarrier();

  if (lid.x < 16u) {
    let b = lid.x;
    let br = BLOCK_ROW[b];
    let bc = BLOCK_COL[b];
    var d: array<i32, 16>;
    d[0] = sDc[b];
    if ((cbp & 15u) != 0u) {
      for (var k = 1u; k < 16u; k = k + 1u) {
        d[k] = dequantCoeff(levels[base + b * 16u + k], qp, qclass(k));
      }
    } else {
      for (var k = 1u; k < 16u; k = k + 1u) {
        d[k] = 0;
      }
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        let mx = bc * 4u + px;
        let my = br * 4u + py;
        let pred = lumaPred(predMode, i32(mx), i32(my));
        storeRecLuma(x0 + i32(mx), y0 + i32(my), pred + rc[py * 4u + px]);
      }
    }
  }

  if (lid.x >= 16u && lid.x < 24u) {
    let c = lid.x - 16u;
    let comp = c >> 2u;
    let blk = c & 3u;
    let bx = (blk & 1u) * 4u;
    let by = (blk >> 1u) * 4u;
    let chromaCbp = (cbp >> 4u) & 3u;
    let compBase = base + select(320u, 256u, comp == 0u);
    let off = compBase + blk * 16u;
    var d: array<i32, 16>;
    if (chromaCbp == 0u) {
      for (var k = 0u; k < 16u; k = k + 1u) {
        d[k] = 0;
      }
    } else {
      var ddc: array<i32, 4>;
      for (var b = 0u; b < 4u; b = b + 1u) {
        ddc[b] = dequantChromaDcVal(levels[compBase + b * 16u], qpc);
      }
      let rdc = had2(ddc[0], ddc[1], ddc[2], ddc[3]);
      var dcr: array<i32, 4>;
      dcr[0] = rdc.x;
      dcr[1] = rdc.y;
      dcr[2] = rdc.z;
      dcr[3] = rdc.w;
      d[0] = dcr[blk];
      if (chromaCbp == 2u) {
        for (var k = 1u; k < 16u; k = k + 1u) {
          d[k] = dequantCoeff(levels[off + k], qpc, qclass(k));
        }
      } else {
        for (var k = 1u; k < 16u; k = k + 1u) {
          d[k] = 0;
        }
      }
    }
    let rc = inv4x4(d);
    for (var py = 0u; py < 4u; py = py + 1u) {
      for (var px = 0u; px < 4u; px = px + 1u) {
        let cx = bx + px;
        let cy = by + py;
        let pred = chromaPred(chromaMode, comp, i32(cx), i32(cy));
        storeRecChroma(comp, xc0 + i32(cx), yc0 + i32(cy), pred + rc[py * 4u + px]);
      }
    }
  }
}
`;
