import { useCallback, useEffect, useRef, useState } from "react";
import {
  computeQualityMetrics,
  createDecoder,
  createEncoder,
  createYuvFrame,
  type WvcDecoder,
  type WvcEncoder,
  type YuvFrame,
} from "../../../codec/mod.ts";

const RESOLUTION_OPTIONS = [
  { label: "256 × 144", width: 256, height: 144 },
  { label: "320 × 180", width: 320, height: 180 },
  { label: "480 × 270", width: 480, height: 270 },
];

const QP_OPTIONS = [
  { value: 22, label: "QP 22 · high quality" },
  { value: 26, label: "QP 26 · benchmark quality" },
  { value: 34, label: "QP 34 · compact" },
  { value: 40, label: "QP 40 · low bitrate" },
];

interface LiveStats {
  fps: number;
  encodeMs: number;
  decodeMs: number;
  bitrateMbps: number;
  psnrYuv: number;
  ssimY: number;
  frame: number;
  bytes: number;
  lastHex: string;
}

const EMPTY_STATS: LiveStats = {
  fps: 0,
  encodeMs: 0,
  decodeMs: 0,
  bitrateMbps: 0,
  psnrYuv: 0,
  ssimY: 0,
  frame: 0,
  bytes: 0,
  lastHex: "",
};

const clamp8 = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value | 0);

/** Procedural I420 scene: panning textured background + two moving coloured objects. */
function fillLiveScene(frame: YuvFrame, t: number): void {
  const { width: w, height: h, y, u, v } = frame;
  const cw = w >> 1;
  const ch = h >> 1;
  const pan = (t * 2) % w;
  const cpan = t % cw;
  const boxW = Math.max(16, w >> 4);
  const boxH = Math.max(24, h >> 2);
  const boxX = ((t * 4) % (w + boxW)) - boxW;
  const boxY = Math.max(0, Math.round((h * 0.2) / 2) * 2);
  const box2W = Math.max(16, w >> 4);
  const box2H = Math.max(12, h >> 4);
  const box2X = w - 24 - ((t * 3) % (w + box2W));
  const box2Y = h - box2H - Math.max(8, Math.round((h * 0.18) / 2) * 2);

  for (let py = 0; py < h; py++) {
    const row = py * w;
    const py3 = py * 3;
    for (let px = 0; px < w; px++) {
      let sx = px + pan;
      if (sx >= w) sx -= w;
      let val = 74 + ((sx * 2 + py) & 63) + ((py3 - px) & 15);
      if (px >= boxX && px < boxX + boxW && py >= boxY && py < boxY + boxH) {
        val += 48;
      } else if (px >= box2X && px < box2X + box2W && py >= box2Y && py < box2Y + box2H) {
        val -= 34;
      }
      y[row + px] = clamp8(val);
    }
  }

  const cboxX = boxX >> 1;
  const cboxY = boxY >> 1;
  const cboxW = boxW >> 1;
  const cboxH = boxH >> 1;
  const cbox2X = box2X >> 1;
  const cbox2Y = box2Y >> 1;
  const cbox2W = box2W >> 1;
  const cbox2H = box2H >> 1;
  for (let py = 0; py < ch; py++) {
    const row = py * cw;
    for (let px = 0; px < cw; px++) {
      let sx = px + cpan;
      if (sx >= cw) sx -= cw;
      let uu = 108 + ((sx * 3 + py * 2) & 31);
      let vv = 132 + ((py * 5 - sx) & 23);
      if (px >= cboxX && px < cboxX + cboxW && py >= cboxY && py < cboxY + cboxH) {
        uu += 26;
        vv -= 18;
      } else if (px >= cbox2X && px < cbox2X + cbox2W && py >= cbox2Y && py < cbox2Y + cbox2H) {
        uu -= 24;
        vv += 24;
      }
      u[row + px] = clamp8(uu);
      v[row + px] = clamp8(vv);
    }
  }
}

/** BT.601 limited-range YUV420 to RGBA conversion and canvas paint. */
function drawFrame(canvas: HTMLCanvasElement | null, frame: YuvFrame): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h, y, u, v } = frame;
  const cw = w >> 1;
  const image = ctx.createImageData(w, h);
  const rgba = image.data;
  let o = 0;
  for (let py = 0; py < h; py++) {
    const yRow = py * w;
    const cRow = (py >> 1) * cw;
    for (let px = 0; px < w; px++) {
      const c = y[yRow + px] - 16;
      const d = u[cRow + (px >> 1)] - 128;
      const e = v[cRow + (px >> 1)] - 128;
      rgba[o] = clamp8((298 * c + 409 * e + 128) >> 8);
      rgba[o + 1] = clamp8((298 * c - 100 * d - 208 * e + 128) >> 8);
      rgba[o + 2] = clamp8((298 * c + 516 * d + 128) >> 8);
      rgba[o + 3] = 255;
      o += 4;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/**
 * Realtime in-browser WVC loop: synthesise an I420 frame, encode it with the
 * selected backend, decode the Annex B chunk, and paint both sides on canvas.
 */
export function LiveEncoder() {
  const [resolutionIndex, setResolutionIndex] = useState(0);
  const [qp, setQp] = useState(26);
  const [backendMode, setBackendMode] = useState<"auto" | "cpu">("auto");
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [backendUsed, setBackendUsed] = useState<string>("—");
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<LiveStats>(EMPTY_STATS);

  const resolution = RESOLUTION_OPTIONS[resolutionIndex];
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const decodedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<YuvFrame>(createYuvFrame(resolution.width, resolution.height));
  const encoderRef = useRef<WvcEncoder | null>(null);
  const decoderRef = useRef<WvcDecoder | null>(null);
  const runRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const sessionRef = useRef(0);
  const frameIndexRef = useRef(0);
  const startTimeRef = useRef(0);
  const lastFrameTimeRef = useRef(0);
  const emaFpsRef = useRef(0);
  const totalBytesRef = useRef(0);

  const halt = useCallback(() => {
    sessionRef.current++;
    runRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    encoderRef.current?.close();
    decoderRef.current?.close();
    encoderRef.current = null;
    decoderRef.current = null;
  }, []);

  // Draw a preview frame whenever the resolution changes (while paused).
  useEffect(() => {
    if (running || starting) return;
    const frame = createYuvFrame(resolution.width, resolution.height);
    frameRef.current = frame;
    fillLiveScene(frame, 0);
    drawFrame(sourceCanvasRef.current, frame);
    drawFrame(decodedCanvasRef.current, frame);
  }, [resolution.width, resolution.height, running, starting]);

  useEffect(() => () => halt(), [halt]);

  const tick = useCallback(async () => {
    const encoder = encoderRef.current;
    const decoder = decoderRef.current;
    if (!runRef.current || !encoder || !decoder) return;
    const session = sessionRef.current;
    const frame = frameRef.current;
    const index = frameIndexRef.current;
    fillLiveScene(frame, index);
    const encodeStart = performance.now();
    try {
      const encoded = await encoder.encode(frame);
      const encodeMs = performance.now() - encodeStart;
      totalBytesRef.current += encoded.byteLength;
      const decodedFrames = await decoder.decode(encoded.data);
      const decodeMs = performance.now() - encodeMs - encodeStart;
      if (session !== sessionRef.current || !runRef.current) return;
      const decoded = decodedFrames[0] ?? frame;
      drawFrame(sourceCanvasRef.current, frame);
      drawFrame(decodedCanvasRef.current, decoded);
      const quality = computeQualityMetrics(frame, decoded);
      const now = performance.now();
      const delta = now - lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;
      const instantFps = delta > 0 ? 1000 / delta : 0;
      emaFpsRef.current =
        emaFpsRef.current === 0 ? instantFps : emaFpsRef.current * 0.85 + instantFps * 0.15;
      const elapsedSeconds = Math.max(1, now - startTimeRef.current) / 1000;
      const hex = Array.from(encoded.data.slice(0, 24))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(" ");
      frameIndexRef.current = index + 1;
      setStats({
        fps: emaFpsRef.current,
        encodeMs,
        decodeMs: Math.max(0, decodeMs),
        bitrateMbps: (totalBytesRef.current * 8) / elapsedSeconds / 1e6,
        psnrYuv: quality.psnrYuv,
        ssimY: quality.ssimY,
        frame: index + 1,
        bytes: totalBytesRef.current,
        lastHex: hex,
      });
    } catch (caught) {
      if (session === sessionRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
        halt();
        setRunning(false);
        setStarting(false);
      }
      return;
    }
    if (runRef.current && session === sessionRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        void tick();
      });
    }
  }, [halt]);

  const handleStart = useCallback(async () => {
    halt();
    const session = sessionRef.current;
    setError(null);
    setStarting(true);
    setStats(EMPTY_STATS);
    try {
      const encoder = await createEncoder({
        width: resolution.width,
        height: resolution.height,
        qp,
        gopSize: 15,
        searchRadius: 4,
        backend: backendMode === "cpu" ? "cpu" : "auto",
      });
      const decoder = await createDecoder({ backend: encoder.backend });
      if (session !== sessionRef.current) {
        encoder.close();
        decoder.close();
        return;
      }
      encoderRef.current = encoder;
      decoderRef.current = decoder;
      setBackendUsed(encoder.backend === "gpu" ? "WebGPU / WGSL" : "CPU fallback");
      frameIndexRef.current = 0;
      totalBytesRef.current = 0;
      emaFpsRef.current = 0;
      const now = performance.now();
      startTimeRef.current = now;
      lastFrameTimeRef.current = now;
      runRef.current = true;
      setStarting(false);
      setRunning(true);
      void tick();
    } catch (caught) {
      if (session !== sessionRef.current) return;
      setError(caught instanceof Error ? caught.message : String(caught));
      setStarting(false);
      setRunning(false);
    }
  }, [backendMode, halt, qp, resolution.height, resolution.width, tick]);

  const handlePause = useCallback(() => {
    halt();
    setRunning(false);
    setStarting(false);
  }, [halt]);

  const locked = running || starting;
  const started = stats.frame > 0;

  return (
    <div className="live-panel">
      <div className="live-controls">
        <label className="select-field">
          <span>Resolution</span>
          <select
            value={resolutionIndex}
            disabled={locked}
            onChange={(event) => setResolutionIndex(Number(event.target.value))}
          >
            {RESOLUTION_OPTIONS.map((option, index) => (
              <option key={option.label} value={index}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="select-field">
          <span>Quantizer</span>
          <select
            value={qp}
            disabled={locked}
            onChange={(event) => setQp(Number(event.target.value))}
          >
            {QP_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="select-field">
          <span>Backend</span>
          <select
            value={backendMode}
            disabled={locked}
            onChange={(event) => setBackendMode(event.target.value as "auto" | "cpu")}
          >
            <option value="auto">Auto · WebGPU preferred</option>
            <option value="cpu">CPU reference (TypeScript)</option>
          </select>
        </label>
        <div className="live-buttons">
          {running ? (
            <button type="button" className="button button--dark" onClick={handlePause}>
              Pause
            </button>
          ) : (
            <button
              type="button"
              className="button button--primary"
              onClick={() => void handleStart()}
              disabled={starting}
            >
              {starting
                ? "Starting encoder…"
                : started
                  ? "Restart live encode"
                  : "Start live encode"}
            </button>
          )}
          <output className={`live-status${running ? " is-running" : ""}`}>
            <span className="status-dot" aria-hidden="true" />
            {running ? "Encoding live" : started ? "Paused" : "Idle"}
            {backendUsed !== "—" ? ` · ${backendUsed}` : ""}
          </output>
        </div>
      </div>

      {error && (
        <div className="live-error" role="alert">
          <strong>Live encoder error:</strong> {error}
        </div>
      )}

      <div className="canvas-grid">
        <figure className="canvas-card">
          <div className="canvas-frame">
            <canvas
              ref={sourceCanvasRef}
              width={resolution.width}
              height={resolution.height}
              aria-label="Synthetic source video frame"
            />
          </div>
          <figcaption>
            <span>Source · I420 procedural scene</span>
            <span className="canvas-size">
              {resolution.width}×{resolution.height} · frame {stats.frame}
            </span>
          </figcaption>
        </figure>
        <figure className="canvas-card">
          <div className="canvas-frame">
            <canvas
              ref={decodedCanvasRef}
              width={resolution.width}
              height={resolution.height}
              aria-label="WVC decoded video frame"
            />
          </div>
          <figcaption>
            <span>Decoded · WVC {backendUsed === "—" ? "" : backendUsed}</span>
            <span className="canvas-size">
              PSNR {stats.psnrYuv > 0 ? stats.psnrYuv.toFixed(2) : "—"} dB · SSIM{" "}
              {stats.ssimY > 0 ? stats.ssimY.toFixed(4) : "—"}
            </span>
          </figcaption>
        </figure>
      </div>

      <dl className="stats-grid" aria-live="polite">
        <div className="stat-card">
          <dt>Pipeline FPS</dt>
          <dd>{stats.fps > 0 ? stats.fps.toFixed(1) : "—"}</dd>
        </div>
        <div className="stat-card">
          <dt>Encode (last)</dt>
          <dd>{stats.fps > 0 ? `${stats.encodeMs.toFixed(1)} ms` : "—"}</dd>
        </div>
        <div className="stat-card">
          <dt>Decode (last)</dt>
          <dd>{stats.fps > 0 ? `${stats.decodeMs.toFixed(1)} ms` : "—"}</dd>
        </div>
        <div className="stat-card">
          <dt>Bitrate</dt>
          <dd>{stats.bitrateMbps > 0 ? `${stats.bitrateMbps.toFixed(2)} Mbps` : "—"}</dd>
        </div>
        <div className="stat-card">
          <dt>PSNR-YUV</dt>
          <dd>{stats.psnrYuv > 0 ? `${stats.psnrYuv.toFixed(2)} dB` : "—"}</dd>
        </div>
        <div className="stat-card">
          <dt>SSIM-Y</dt>
          <dd>{stats.ssimY > 0 ? stats.ssimY.toFixed(4) : "—"}</dd>
        </div>
      </dl>

      <div className="bitstream-preview">
        <span className="bitstream-label">Last chunk · Annex B head</span>
        <code>
          {stats.lastHex
            ? `${stats.lastHex} …`
            : "Start the encoder to inspect real WVC NAL units."}
        </code>
      </div>
      <p className="live-footnote">
        The loop runs entirely in this tab. Pixel work uses WebGPU compute shaders when available;
        CAVLC entropy coding runs on the CPU. Pipeline FPS includes procedural scene generation,
        encode, WVC decode, quality measurement and canvas painting. Every WebGPU frame maps a small
        readback buffer to the CPU, so a browser&apos;s realtime loop is typically slower than the
        batched benchmark throughput in Section 7.
      </p>
    </div>
  );
}
