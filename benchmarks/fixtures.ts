/**
 * Deterministic procedural I420 fixtures for the WVC benchmark.
 *
 * The scene combines a panning textured background (global 2 px/frame motion)
 * with three independently moving coloured objects (local motion, edges and
 * chroma changes). Every resolution/frame-count pair is cached as raw yuv420p
 * under benchmarks/.cache so external encoders and WVC consume identical data.
 */

import { join } from "node:path";

const hereDir = (): string => import.meta.dirname ?? ".";

export interface ResolutionSpec {
  name: string;
  width: number;
  height: number;
  /** Default measured frame count for this resolution. */
  frames: number;
}

export const RESOLUTIONS: ResolutionSpec[] = [
  { name: "720p", width: 1280, height: 720, frames: 24 },
  { name: "1080p", width: 1920, height: 1080, frames: 16 },
  { name: "1440p", width: 2560, height: 1440, frames: 12 },
  { name: "2160p", width: 3840, height: 2160, frames: 8 },
];

export const BENCHMARK_FPS = 30;
export const BENCHMARK_QP = 26;
export const BENCHMARK_GOP = 30;

export interface FixtureInfo {
  name: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  frameSize: number;
  path: string;
  bytes: number;
  generated: boolean;
}

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

/** A small deterministic integer hash for high-frequency texture. */
function hash2(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

interface BaseScene {
  y: Uint8Array;
  u: Uint8Array;
  v: Uint8Array;
  cw: number;
  ch: number;
}

function buildBaseScene(width: number, height: number): BaseScene {
  const cw = width >> 1;
  const ch = height >> 1;
  const y = new Uint8Array(width * height);
  const u = new Uint8Array(cw * ch);
  const v = new Uint8Array(cw * ch);
  const sx = (2 * Math.PI) / width;
  const sy = (2 * Math.PI) / height;

  for (let py = 0; py < height; py++) {
    const row = py * width;
    const cy = py * sy;
    const ty = Math.cos(cy * 2.0 + 0.6);
    for (let px = 0; px < width; px++) {
      const cx = px * sx;
      // Layered smooth gradients + oriented texture + deterministic fine grain.
      const broad = 112 + 52 * Math.sin(cx * 1.3 + 0.2) + 34 * ty;
      const waves = 22 * Math.sin((cx * 4 + cy * 3) * 1.7) + 14 * Math.cos(cx * 9 - cy * 5);
      const grain = (hash2(px >> 2, py >> 2) & 15) - 7;
      // A diagonal soft-edged band gives strong, compressible edges.
      const band = Math.abs(px * 0.9 - py * 1.6 - width * 0.4) < height * 0.055 ? 36 : 0;
      y[row + px] = clamp8(broad + waves + grain + band);
    }
  }
  const csx = (2 * Math.PI) / cw;
  const csy = (2 * Math.PI) / ch;
  for (let py = 0; py < ch; py++) {
    const row = py * cw;
    const cy = py * csy;
    for (let px = 0; px < cw; px++) {
      const cx = px * csx;
      u[row + px] = clamp8(112 + 34 * Math.sin(cx * 1.1 + cy * 0.8));
      v[row + px] = clamp8(132 + 30 * Math.cos(cx * 0.7 - cy * 1.2 + 0.4));
    }
  }
  return { y, u, v, cw, ch };
}

interface Mover {
  fx: number;
  fy: number;
  fw: number;
  fh: number;
  vx: number;
  vy: number;
  dy: number;
  du: number;
  dv: number;
  kind: "flat" | "checker" | "bars";
}

function moversFor(width: number, height: number): Mover[] {
  return [
    {
      fx: 0.12,
      fy: 0.18,
      fw: 0.17,
      fh: 0.24,
      vx: 7,
      vy: 1,
      dy: 46,
      du: 22,
      dv: -16,
      kind: "flat",
    },
    {
      fx: 0.62,
      fy: 0.12,
      fw: 0.12,
      fh: 0.34,
      vx: -5,
      vy: 4,
      dy: -38,
      du: -24,
      dv: 26,
      kind: "checker",
    },
    {
      fx: 0.3,
      fy: 0.68,
      fw: 0.28,
      fh: 0.11,
      vx: 9,
      vy: -2,
      dy: 30,
      du: 10,
      dv: 30,
      kind: "bars",
    },
  ];
}

function drawMover(
  frame: Uint8Array,
  frameSize: number,
  width: number,
  height: number,
  mover: Mover,
  t: number,
): void {
  const cw = width >> 1;
  const ch = height >> 1;
  const yOffset = 0;
  const uOffset = width * height;
  const vOffset = uOffset + cw * ch;
  const bw = Math.max(2, Math.round(mover.fw * width));
  const bh = Math.max(2, Math.round(mover.fh * height));
  const wrap = (v: number, m: number): number => ((v % m) + m) % m;
  const x0 = wrap(Math.round(mover.fx * width) + mover.vx * t, width + bw) - bw;
  const y0 = wrap(Math.round(mover.fy * height) + mover.vy * t, height + bh) - bh;

  // Luma object.
  for (let oy = 0; oy < bh; oy++) {
    const py = y0 + oy;
    if (py < 0 || py >= height) continue;
    const row = py * width;
    for (let ox = 0; ox < bw; ox++) {
      const px = x0 + ox;
      if (px < 0 || px >= width) continue;
      let delta = mover.dy;
      if (mover.kind === "checker") {
        delta = (((ox >> 4) + (oy >> 4)) & 1) === 0 ? mover.dy : -mover.dy;
      } else if (mover.kind === "bars") {
        delta = ((ox >> 3) & 1) === 0 ? mover.dy : Math.round(mover.dy / 3);
      }
      frame[yOffset + row + px] = clamp8(frame[yOffset + row + px] + delta);
    }
  }
  // Chroma object (half resolution, aligned to even luma coordinates).
  const cbx = x0 >> 1;
  const cby = y0 >> 1;
  const cbw = bw >> 1;
  const cbh = bh >> 1;
  const uC = Math.round(mover.du);
  const vC = Math.round(mover.dv);
  for (let oy = 0; oy < cbh; oy++) {
    const py = cby + oy;
    if (py < 0 || py >= ch) continue;
    for (let ox = 0; ox < cbw; ox++) {
      const px = cbx + ox;
      if (px < 0 || px >= cw) continue;
      let deltaU = uC;
      let deltaV = vC;
      if (mover.kind === "checker") {
        const sign = (((ox >> 3) + (oy >> 3)) & 1) === 0 ? 1 : -1;
        deltaU *= sign;
        deltaV *= sign;
      }
      const idx = py * cw + px;
      frame[uOffset + idx] = clamp8(frame[uOffset + idx] + deltaU);
      frame[vOffset + idx] = clamp8(frame[vOffset + idx] + deltaV);
    }
  }
  void frameSize;
}

/** Generate a fixture file deterministically, frame by frame. */
export async function ensureFixture(
  spec: ResolutionSpec,
  options: { regenerate?: boolean; fps?: number } = {},
): Promise<FixtureInfo> {
  const fps = options.fps ?? BENCHMARK_FPS;
  const cacheDir = join(hereDir(), ".cache");
  await Deno.mkdir(cacheDir, { recursive: true });
  const stem = `${spec.name}_${spec.width}x${spec.height}_${spec.frames}f_${fps}fps`;
  const path = join(cacheDir, `${stem}.yuv`);
  const metaPath = join(cacheDir, `${stem}.json`);
  const frameSize = spec.width * spec.height * 1.5;
  const bytes = frameSize * spec.frames;

  if (!options.regenerate) {
    try {
      const stat = await Deno.stat(path);
      const meta = JSON.parse(await Deno.readTextFile(metaPath)) as FixtureInfo;
      if (
        stat.size === bytes &&
        meta.width === spec.width &&
        meta.height === spec.height &&
        meta.frames === spec.frames &&
        meta.fps === fps
      ) {
        return { ...meta, path, generated: false };
      }
    } catch {
      // regenerate below
    }
  }

  const { width, height, frames } = spec;
  const cw = width >> 1;
  const ch = height >> 1;
  const base = buildBaseScene(width, height);
  const movers = moversFor(width, height);
  const frame = new Uint8Array(frameSize);
  const yPlane = frame.subarray(0, width * height);
  const uPlane = frame.subarray(width * height, width * height + cw * ch);
  const vPlane = frame.subarray(width * height + cw * ch);

  const file = await Deno.open(path, { write: true, create: true, truncate: true });
  try {
    for (let t = 0; t < frames; t++) {
      // Global pan: 2 luma pixels per frame horizontally.
      const shift = (t * 2) % width;
      for (let y = 0; y < height; y++) {
        const src = y * width;
        const dst = y * width;
        yPlane.set(base.y.subarray(src + shift, src + width), dst);
        if (shift > 0) yPlane.set(base.y.subarray(src, src + shift), dst + width - shift);
      }
      // Chroma pan: 1 chroma sample per frame.
      const cshift = (t * 1) % cw;
      for (let y = 0; y < ch; y++) {
        const src = y * cw;
        uPlane.set(base.u.subarray(src + cshift, src + cw), src);
        vPlane.set(base.v.subarray(src + cshift, src + cw), src);
        if (cshift > 0) {
          uPlane.set(base.u.subarray(src, src + cshift), src + cw - cshift);
          vPlane.set(base.v.subarray(src, src + cshift), src + cw - cshift);
        }
      }
      for (const mover of movers) drawMover(frame, frameSize, width, height, mover, t);
      let written = 0;
      while (written < frame.length) written += await file.write(frame.subarray(written));
    }
  } finally {
    file.close();
  }

  const info: FixtureInfo = {
    name: spec.name,
    width,
    height,
    frames,
    fps,
    frameSize,
    path,
    bytes,
    generated: true,
  };
  await Deno.writeTextFile(metaPath, JSON.stringify(info, null, 2));
  return info;
}
