/** CAVLC block round-trip tests (encoder tables vs decoder tables). */

import {
  rasterToScan16,
  rasterToScanAC15,
  readResidualBlock,
  writeResidualBlock,
} from "../src/cavlc.ts";
import { BitReader, BitWriter } from "../src/format.ts";
import { assert } from "./assert.ts";

function roundTrip(scan: Int32Array, maxCoeff: number, nC: number, chromaDc = false): void {
  const w = new BitWriter();
  writeResidualBlock(w, scan, maxCoeff, nC, chromaDc);
  const r = new BitReader(w.finish());
  const decoded = readResidualBlock(r, maxCoeff, nC, chromaDc);
  for (let i = 0; i < maxCoeff; i++) {
    assert(
      decoded.coeffs[i] === scan[i],
      `CAVLC mismatch at ${i}: expected ${scan[i]}, got ${decoded.coeffs[i]}`,
    );
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

Deno.test("CAVLC: empty and single-coefficient edge blocks", () => {
  const cases: { scan: number[]; max: number; nC: number; chromaDc?: boolean }[] = [
    { scan: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 0 },
    { scan: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 0 },
    { scan: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1], max: 16, nC: 3 },
    { scan: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 8 },
    { scan: [-2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 8 },
    { scan: [2000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 0 },
    { scan: [-2000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 16, nC: 0 },
    { scan: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], max: 4, nC: -1, chromaDc: true },
    { scan: [1, -1, 1, 3], max: 4, nC: -1, chromaDc: true },
    { scan: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], max: 15, nC: 2 },
  ];
  for (const c of cases) roundTrip(Int32Array.from(c.scan), c.max, c.nC, c.chromaDc ?? false);
});

Deno.test("CAVLC: randomized block round-trips cover every nC and block size", () => {
  const rnd = mulberry32(0x5eed);
  for (let iter = 0; iter < 1500; iter++) {
    const kind = iter % 3;
    const maxCoeff = kind === 0 ? 16 : kind === 1 ? 15 : 4;
    const chromaDc = kind === 2;
    const nC = chromaDc ? -1 : 1 + Math.floor(rnd() * 18);
    const scan = new Int32Array(maxCoeff);
    const density = 0.05 + rnd() * 0.5;
    for (let i = 0; i < maxCoeff; i++) {
      if (rnd() > density) continue;
      const magnitude = 1 + Math.floor(rnd() * rnd() * 60);
      scan[i] = rnd() < 0.5 ? magnitude : -magnitude;
    }
    roundTrip(scan, maxCoeff, nC, chromaDc);
  }
});

Deno.test("CAVLC: scan gather helpers invert zig-zag order", () => {
  const raster = new Int32Array(16);
  for (let i = 0; i < 16; i++) raster[i] = i - 8;
  const full = rasterToScan16(raster);
  const ac = rasterToScanAC15(raster);
  assert(full[0] === raster[0], "DC must be first in scan order");
  // raster index 1 (first adjacent diagonal) is scan index 1
  assert(full[1] === raster[1], "scan[1] should map to raster[1]");
  // raster index 4 is scan index 2
  assert(full[2] === raster[4], "scan[2] should map to raster[4]");
  for (let k = 0; k < 15; k++) assert(ac[k] === full[k + 1], "AC scan must skip DC");
});
