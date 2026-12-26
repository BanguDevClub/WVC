#!/usr/bin/env -S deno run -A
/** Check runtime, native tools, dependencies and WebGPU availability. */

import { existsSync } from "node:fs";
import { biomeBin, rootPath } from "./_shared.ts";

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

async function probe(command: string, args: string[]): Promise<{ ok: boolean; text: string }> {
  try {
    const result = await new Deno.Command(command, {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text =
      `${new TextDecoder().decode(result.stdout)}${new TextDecoder().decode(result.stderr)}`
        .split("\n")[0]
        .trim();
    return { ok: result.success, text };
  } catch {
    return { ok: false, text: "not found" };
  }
}

const checks: CheckResult[] = [];
checks.push({ name: "Deno", ok: true, detail: Deno.version.deno });
const ffmpeg = await probe("ffmpeg", ["-version"]);
checks.push({ name: "FFmpeg", ok: ffmpeg.ok, detail: ffmpeg.text });
const x264 = await probe("x264", ["--version"]);
checks.push({ name: "x264", ok: x264.ok, detail: x264.text });
const h264Ok = await probe("h264enc", ["-h"]);
checks.push({
  name: "Cisco OpenH264 (h264enc)",
  ok: h264Ok.ok,
  detail: h264Ok.ok ? "available" : h264Ok.text,
});
const ffprobe = await probe("ffprobe", ["-version"]);
checks.push({ name: "ffprobe", ok: ffprobe.ok, detail: ffprobe.text });
checks.push({
  name: "npm dependencies (Biome, Vite, React)",
  ok: existsSync(biomeBin()) && existsSync(rootPath("node_modules", ".bin", "vite")),
  detail: existsSync(biomeBin()) ? "installed" : "run `deno task reinstall`",
});

let gpuDetail = "navigator.gpu unavailable (pass --unstable-webgpu)";
let gpuOk = false;
try {
  const adapter = await navigator.gpu?.requestAdapter();
  if (adapter) {
    gpuOk = true;
    const info = adapter.info;
    gpuDetail =
      [info?.vendor, info?.architecture, info?.device, info?.description]
        .filter(Boolean)
        .join(" ") || "WebGPU adapter available";
  } else if (navigator.gpu) {
    gpuDetail = "no WebGPU adapter returned";
  }
} catch (error) {
  gpuDetail = String(error);
}
checks.push({ name: "WebGPU adapter", ok: gpuOk, detail: gpuDetail });

console.log("\nWVC doctor\n==========");
for (const check of checks) {
  console.log(`${check.ok ? "[ ok ]" : "[miss]"} ${check.name.padEnd(36)} ${check.detail}`);
}
const required = checks.filter((check) => check.name !== "WebGPU adapter");
if (required.some((check) => !check.ok)) {
  console.error("\nRequired tooling is missing. Install it or run `deno task reinstall`.");
  Deno.exit(1);
}
if (!gpuOk) {
  console.warn("\nWebGPU is unavailable in this invocation; GPU tests/benchmarks will fail.");
  console.warn(
    "Run with `deno run -A --unstable-webgpu scripts/doctor.ts` on a WebGPU-capable machine.",
  );
}
