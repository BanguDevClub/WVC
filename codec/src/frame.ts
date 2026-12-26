/**
 * Frame packing helpers. The GPU stores each plane as packed little-endian
 * bytes in a word array (four 8-bit samples per u32) so uploads, downloads and
 * reference frames span the minimum 1.5 bytes per pixel instead of 6.
 */

import { createYuvFrame, type YuvFrame } from "./types.ts";

export interface CodedDimensions {
  codedWidth: number;
  codedHeight: number;
  chromaWidth: number;
  chromaHeight: number;
}

export function codedDimensions(width: number, height: number): CodedDimensions {
  const codedWidth = Math.ceil(width / 16) * 16;
  const codedHeight = Math.ceil(height / 16) * 16;
  return {
    codedWidth,
    codedHeight,
    chromaWidth: codedWidth >> 1,
    chromaHeight: codedHeight >> 1,
  };
}

/** Edge-replicate a visible frame to macroblock-aligned dimensions (CPU path). */
export function padFrame(frame: YuvFrame): YuvFrame {
  const { codedWidth, codedHeight, chromaWidth, chromaHeight } = codedDimensions(
    frame.width,
    frame.height,
  );
  if (codedWidth === frame.width && codedHeight === frame.height) return frame;
  const out = createYuvFrame(codedWidth, codedHeight);
  const cw = frame.width >> 1;
  const ch = frame.height >> 1;
  for (let y = 0; y < codedHeight; y++) {
    const sy = Math.min(y, frame.height - 1);
    for (let x = 0; x < codedWidth; x++) {
      const sx = Math.min(x, frame.width - 1);
      out.y[y * codedWidth + x] = frame.y[sy * frame.width + sx];
    }
  }
  for (let y = 0; y < chromaHeight; y++) {
    const sy = Math.min(y, ch - 1);
    for (let x = 0; x < chromaWidth; x++) {
      const sx = Math.min(x, cw - 1);
      out.u[y * chromaWidth + x] = frame.u[sy * cw + sx];
      out.v[y * chromaWidth + x] = frame.v[sy * cw + sx];
    }
  }
  return out;
}

export interface PackedLayout {
  yWords: number;
  cWords: number;
  uWordOffset: number;
  vWordOffset: number;
  yStrideWords: number;
  cStrideWords: number;
  totalWords: number;
}

export function packedLayout(codedWidth: number, codedHeight: number): PackedLayout {
  const yWords = (codedWidth * codedHeight) >> 2;
  const cWords = ((codedWidth >> 1) * (codedHeight >> 1)) >> 2;
  return {
    yWords,
    cWords,
    uWordOffset: yWords,
    vWordOffset: yWords + cWords,
    yStrideWords: codedWidth >> 2,
    cStrideWords: codedWidth >> 3,
    totalWords: yWords + 2 * cWords,
  };
}

/**
 * Pack a visible I420 frame into the GPU's aligned word layout, replicating
 * edge samples into the macroblock padding region.
 */
export function packFrameVisible(frame: YuvFrame): Uint32Array {
  const { codedWidth, codedHeight, chromaWidth, chromaHeight } = codedDimensions(
    frame.width,
    frame.height,
  );
  const layout = packedLayout(codedWidth, codedHeight);
  const words = new Uint32Array(layout.totalWords);
  const { y, u, v, width, height } = frame;
  const { yStrideWords, cStrideWords, uWordOffset, vWordOffset } = layout;

  // Fast path for macroblock-aligned widths: visible rows are already packed
  // four bytes per word, so whole planes can be copied with typed-array set().
  // Only bottom padding rows (e.g. 1080 -> 1088) need replication.
  const canFastCopy =
    codedWidth === width &&
    (y.byteOffset & 3) === 0 &&
    (u.byteOffset & 3) === 0 &&
    (v.byteOffset & 3) === 0 &&
    (y.byteLength & 3) === 0 &&
    (u.byteLength & 3) === 0 &&
    (v.byteLength & 3) === 0;
  if (canFastCopy) {
    const srcY = new Uint32Array(y.buffer, y.byteOffset, y.byteLength >> 2);
    const srcU = new Uint32Array(u.buffer, u.byteOffset, u.byteLength >> 2);
    const srcV = new Uint32Array(v.buffer, v.byteOffset, v.byteLength >> 2);
    const yVisibleWords = yStrideWords * height;
    const rowsC = height >> 1;
    const cVisibleWords = cStrideWords * rowsC;
    words.set(srcY.subarray(0, yVisibleWords), 0);
    for (let py = height; py < codedHeight; py++) {
      words.set(srcY.subarray(yVisibleWords - yStrideWords, yVisibleWords), py * yStrideWords);
    }
    words.set(srcU.subarray(0, cVisibleWords), uWordOffset);
    words.set(srcV.subarray(0, cVisibleWords), vWordOffset);
    for (let py = rowsC; py < chromaHeight; py++) {
      const srcLast = cVisibleWords - cStrideWords;
      words.set(srcU.subarray(srcLast, cVisibleWords), uWordOffset + py * cStrideWords);
      words.set(srcV.subarray(srcLast, cVisibleWords), vWordOffset + py * cStrideWords);
    }
    return words;
  }
  for (let py = 0; py < codedHeight; py++) {
    const sy = Math.min(py, height - 1);
    const srcRow = sy * width;
    const dstRow = py * yStrideWords;
    for (let xw = 0; xw < yStrideWords; xw++) {
      const x0 = xw << 2;
      let word = 0;
      for (let j = 0; j < 4; j++) {
        const sx = Math.min(x0 + j, width - 1);
        word |= y[srcRow + sx] << (j * 8);
      }
      words[dstRow + xw] = word >>> 0;
    }
  }
  const cw = width >> 1;
  const ch = height >> 1;
  for (let py = 0; py < chromaHeight; py++) {
    const sy = Math.min(py, ch - 1);
    const srcRow = sy * cw;
    const dstRow = py * cStrideWords;
    for (let xw = 0; xw < cStrideWords; xw++) {
      const x0 = xw << 2;
      let wu = 0;
      let wv = 0;
      for (let j = 0; j < 4; j++) {
        const sx = Math.min(x0 + j, cw - 1);
        wu |= u[srcRow + sx] << (j * 8);
        wv |= v[srcRow + sx] << (j * 8);
      }
      words[uWordOffset + dstRow + xw] = wu >>> 0;
      words[vWordOffset + dstRow + xw] = wv >>> 0;
    }
  }
  return words;
}

/** Extract the visible crop from a packed aligned frame (GPU readback). */
export function unpackPackedFrame(
  packed: Uint8Array | Uint32Array,
  codedWidth: number,
  codedHeight: number,
  width: number,
  height: number,
): YuvFrame {
  const out = createYuvFrame(width, height);
  const bytes =
    packed instanceof Uint32Array
      ? new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength)
      : packed;
  const yBytes = codedWidth * codedHeight;
  const cBytes = (codedWidth >> 1) * (codedHeight >> 1);
  const cw = width >> 1;
  const ch = height >> 1;
  for (let y = 0; y < height; y++) {
    const src = y * codedWidth;
    out.y.set(bytes.subarray(src, src + width), y * width);
  }
  for (let y = 0; y < ch; y++) {
    const srcU = yBytes + y * (codedWidth >> 1);
    const srcV = yBytes + cBytes + y * (codedWidth >> 1);
    out.u.set(bytes.subarray(srcU, srcU + cw), y * cw);
    out.v.set(bytes.subarray(srcV, srcV + cw), y * cw);
  }
  return out;
}

/** Extract a visible frame from a CPU-side padded (coded) YUV frame. */
export function cropPaddedFrame(padded: YuvFrame, width: number, height: number): YuvFrame {
  if (padded.width === width && padded.height === height) {
    return {
      width,
      height,
      y: padded.y.slice(),
      u: padded.u.slice(),
      v: padded.v.slice(),
    };
  }
  const out = createYuvFrame(width, height);
  const cw = width >> 1;
  const ch = height >> 1;
  const pcw = padded.width >> 1;
  for (let y = 0; y < height; y++) {
    const src = y * padded.width;
    out.y.set(padded.y.subarray(src, src + width), y * width);
  }
  for (let y = 0; y < ch; y++) {
    const src = y * pcw;
    const dst = y * cw;
    out.u.set(padded.u.subarray(src, src + cw), dst);
    out.v.set(padded.v.subarray(src, src + cw), dst);
  }
  return out;
}
