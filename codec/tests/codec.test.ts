/** End-to-end WVC codec tests: CPU/GPU parity, cropping, QP edges, public API. */

import {
  CpuDecoder,
  CpuEncoder,
  createDecoder,
  createEncoder,
  createYuvFrame,
  hasWebGPU,
  computeQualityMetrics,
  type EncodedFrame,
  type YuvFrame,
} from "../mod.ts";
import { assert, assertBytesEqual, assertEqual } from "./assert.ts";

function makeFrame(width: number, height: number, t: number): YuvFrame {
  const f = createYuvFrame(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = (x + t * 2) % width;
      let v = 70 + ((gx * 3 + y * 2) & 63);
      if (x > 20 + t * 2 && x < 44 + t * 2 && y > 8 && y < 30) v += 55;
      if ((x + y + t) % 23 === 0) v -= 25;
      f.y[y * width + x] = Math.max(0, Math.min(255, v));
    }
  }
  const cw = width >> 1;
  const ch = height >> 1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      f.u[y * cw + x] = Math.max(0, Math.min(255, 90 + ((x + t) % 50)));
      f.v[y * cw + x] = Math.max(0, Math.min(255, 150 - ((y + t * 2) % 60)));
    }
  }
  return f;
}

function rawYuv(frame: YuvFrame): Uint8Array {
  const out = new Uint8Array(frame.y.length + frame.u.length + frame.v.length);
  out.set(frame.y, 0);
  out.set(frame.u, frame.y.length);
  out.set(frame.v, frame.y.length + frame.u.length);
  return out;
}

async function decodeFrames(decoder: CpuDecoder, chunks: Uint8Array[]): Promise<YuvFrame[]> {
  const frames: YuvFrame[] = [];
  for (const chunk of chunks) frames.push(...decoder.decode(chunk));
  return frames;
}

const gpuAvailable = await hasWebGPU();

Deno.test("codec: CPU encoder and decoder round-trip I and P frames", async () => {
  const width = 64;
  const height = 48;
  const encoder = new CpuEncoder({ width, height, qp: 26, gopSize: 4, searchRadius: 8 });
  const decoder = new CpuDecoder();
  const chunks: Uint8Array[] = [];
  for (let t = 0; t < 8; t++) {
    const source = makeFrame(width, height, t);
    const encoded = encoder.encode(source);
    assertEqual(encoded.isKeyframe, t % 4 === 0, `frame ${t} keyframe flag`);
    chunks.push(encoded.data);
    const decoded = decoder.decode(encoded.data);
    assertEqual(decoded.length, 1, "one decoded frame per chunk");
    const q = computeQualityMetrics(source, decoded[0]);
    assert(q.psnrYuv > 28, `frame ${t} PSNR ${q.psnrYuv} too low`);
    assert(q.ssimY > 0.8, `frame ${t} SSIM ${q.ssimY} too low`);
  }
  // Re-decoding the complete concatenated stream must produce the same frames.
  const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    joined.set(c, off);
    off += c.length;
  }
  const again = await decodeFrames(new CpuDecoder(), [joined]);
  assertEqual(again.length, 8, "all eight frames decoded from joined stream");
});

Deno.test("codec: cropped 100x60 frames and odd macroblock counts round-trip", async () => {
  const width = 100;
  const height = 60;
  const encoder = new CpuEncoder({ width, height, qp: 30, gopSize: 3, searchRadius: 4 });
  const decoder = new CpuDecoder();
  for (let t = 0; t < 5; t++) {
    const source = makeFrame(width, height, t);
    const encoded = encoder.encode(source);
    const [decoded] = decoder.decode(encoded.data);
    assertEqual(decoded.width, width, "decoded width is cropped");
    assertEqual(decoded.height, height, "decoded height is cropped");
    assertEqual(decoded.y.length, width * height, "luma crop length");
    assertEqual(decoded.u.length, (width >> 1) * (height >> 1), "chroma crop length");
    const q = computeQualityMetrics(source, decoded);
    assert(q.psnrYuv > 26, `cropped frame ${t} PSNR ${q.psnrYuv} too low`);
  }
});

Deno.test("codec: QP extremes produce decodable streams", async () => {
  for (const qp of [0, 12, 40, 51]) {
    const width = 48;
    const height = 32;
    const encoder = new CpuEncoder({ width, height, qp, gopSize: 2, searchRadius: 2 });
    const decoder = new CpuDecoder();
    for (let t = 0; t < 3; t++) {
      const source = makeFrame(width, height, t);
      const encoded = encoder.encode(source);
      const [decoded] = decoder.decode(encoded.data);
      assertEqual(decoded.width, width, `QP ${qp} decoded width`);
      assert(encoded.byteLength > 0, `QP ${qp} produced bytes`);
    }
  }
});

Deno.test({
  name: "codec: WebGPU and CPU backends are bit-identical (encode + decode, cropped dims)",
  ignore: !gpuAvailable,
  fn: async () => {
    for (const cfg of [
      { width: 64, height: 48, qp: 26, gopSize: 4, searchRadius: 8, frames: 8 },
      { width: 100, height: 60, qp: 34, gopSize: 3, searchRadius: 4, frames: 5 },
      { width: 48, height: 32, qp: 16, gopSize: 2, searchRadius: 2, frames: 4 },
    ]) {
      const cpuEnc = await createEncoder({
        width: cfg.width,
        height: cfg.height,
        qp: cfg.qp,
        gopSize: cfg.gopSize,
        searchRadius: cfg.searchRadius,
        backend: "cpu",
      });
      const gpuEnc = await createEncoder({
        width: cfg.width,
        height: cfg.height,
        qp: cfg.qp,
        gopSize: cfg.gopSize,
        searchRadius: cfg.searchRadius,
        backend: "gpu",
      });
      const cpuDec = await createDecoder({ backend: "cpu" });
      const gpuDec = await createDecoder({ backend: "gpu" });
      assertEqual(cpuEnc.backend, "cpu", "CPU encoder backend");
      assertEqual(gpuEnc.backend, "gpu", "GPU encoder backend");
      for (let t = 0; t < cfg.frames; t++) {
        const source = makeFrame(cfg.width, cfg.height, t);
        const cpuChunk: EncodedFrame = await cpuEnc.encode(source);
        const gpuChunk: EncodedFrame = await gpuEnc.encode(source);
        assertEqual(gpuChunk.isKeyframe, cpuChunk.isKeyframe, `frame ${t} keyframe flag`);
        assertBytesEqual(
          gpuChunk.data,
          cpuChunk.data,
          `frame ${t} GPU/CPU bitstreams (${cfg.width}x${cfg.height}, QP ${cfg.qp})`,
        );
        const [cpuFrame] = await cpuDec.decode(cpuChunk.data);
        const [gpuFrame] = await gpuDec.decode(cpuChunk.data);
        assertBytesEqual(rawYuv(gpuFrame), rawYuv(cpuFrame), `frame ${t} GPU/CPU decoded pixels`);
        assertBytesEqual(rawYuv(gpuFrame), rawYuv(cpuFrame), `frame ${t} GPU decoder parity`);
      }
      cpuEnc.close();
      gpuEnc.close();
      cpuDec.close();
      gpuDec.close();
    }
  },
});

Deno.test({
  name: "codec: createEncoder auto selects WebGPU when available",
  ignore: !gpuAvailable,
  fn: async () => {
    const encoder = await createEncoder({ width: 48, height: 32, backend: "auto" });
    assertEqual(encoder.backend, "gpu", "auto backend should prefer WebGPU");
    encoder.close();
    const decoder = await createDecoder({ backend: "auto" });
    assertEqual(decoder.backend, "gpu", "auto decoder should prefer WebGPU");
    decoder.close();
  },
});
