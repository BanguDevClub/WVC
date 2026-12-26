#!/usr/bin/env -S deno run -A --unstable-webgpu
/** Small end-to-end WVC demo: encode/decode a few synthetic frames and verify GPU/CPU parity. */

import {
  computeQualityMetrics,
  createDecoder,
  createEncoder,
  createYuvFrame,
  type YuvFrame,
} from "../codec/mod.ts";

const width = 320;
const height = 180;
const frames: YuvFrame[] = [];
for (let t = 0; t < 4; t++) {
  const frame = createYuvFrame(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = (x + t * 2) % width;
      let value = 70 + ((sx * 2 + y) & 63);
      if (x > 40 + t * 4 && x < 100 + t * 4 && y > 30 && y < 110) value += 45;
      frame.y[y * width + x] = Math.max(0, Math.min(255, value));
    }
  }
  for (let y = 0; y < height / 2; y++) {
    for (let x = 0; x < width / 2; x++) {
      frame.u[y * (width / 2) + x] = 100 + ((x + t) % 40);
      frame.v[y * (width / 2) + x] = 140 - ((y + t) % 30);
    }
  }
  frames.push(frame);
}

const options = { width, height, qp: 26, gopSize: 2, searchRadius: 4, backend: "auto" as const };
const t0 = performance.now();
const encoder = await createEncoder(options);
const chunks = await encoder.encodeBatch(frames);
const encodeMs = performance.now() - t0;
const decoder = await createDecoder({ backend: encoder.backend });
const t1 = performance.now();
const decoded: YuvFrame[] = [];
for (const chunk of chunks) decoded.push(...(await decoder.decode(chunk.data)));
const decodeMs = performance.now() - t1;

let totalPsnr = 0;
for (let i = 0; i < frames.length; i++)
  totalPsnr += computeQualityMetrics(frames[i], decoded[i]).psnrYuv;

console.log(`WVC demo · ${width}x${height} · QP 26 · backend ${encoder.backend}`);
console.log(
  `encoded ${frames.length} frames in ${encodeMs.toFixed(1)} ms (${(frames.length / (encodeMs / 1000)).toFixed(1)} fps), ` +
    `${chunks.reduce((n, c) => n + c.byteLength, 0)} bytes`,
);
console.log(
  `decoded in ${decodeMs.toFixed(1)} ms (${(frames.length / (decodeMs / 1000)).toFixed(1)} fps), ` +
    `mean PSNR-YUV ${(totalPsnr / frames.length).toFixed(2)} dB`,
);

if (encoder.backend === "gpu") {
  const cpuEncoder = await createEncoder({ ...options, backend: "cpu" });
  const cpuChunks = await cpuEncoder.encodeBatch(frames);
  const identical =
    cpuChunks.length === chunks.length &&
    cpuChunks.every(
      (chunk, i) =>
        chunk.byteLength === chunks[i].byteLength &&
        chunk.data.every((byte, j) => byte === chunks[i].data[j]),
    );
  console.log(`CPU/GPU bitstream parity: ${identical ? "byte-identical" : "MISMATCH"}`);
  cpuEncoder.close();
  if (!identical) Deno.exit(1);
}
encoder.close();
decoder.close();
