#!/usr/bin/env -S deno run -A
/**
 * Serve the production paper bundle (paper/dist) with Deno.serve.
 * Usage: deno run -A scripts/start.ts [--port 4173] [--host 127.0.0.1]
 */

import { extname, join, normalize } from "node:path";
import { existsSync } from "node:fs";
import { rootPath, run } from "./_shared.ts";

const args = Deno.args;
let port = Number(Deno.env.get("PORT") ?? "4173");
let host = Deno.env.get("HOST") ?? "127.0.0.1";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port" && args[i + 1]) port = Number(args[++i]);
  else if (args[i].startsWith("--port=")) port = Number(args[i].slice("--port=".length));
  else if (args[i] === "--host" && args[i + 1]) host = args[++i];
  else if (args[i].startsWith("--host=")) host = args[i].slice("--host=".length);
}

const distDir = rootPath("paper", "dist");
if (!existsSync(join(distDir, "index.html"))) {
  console.log("paper/dist is missing; building the paper first...");
  await run("deno", ["run", "-A", "scripts/build.ts"]);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

console.log(`WVC paper server: http://${host}:${port}/ (serving ${distDir})`);
Deno.serve({ hostname: host, port }, async (request) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const relative = normalize(pathname).replace(/^([/\\])+/, "");
  if (relative.startsWith("..")) return new Response("Forbidden", { status: 403 });
  let filePath = join(distDir, relative === "" ? "index.html" : relative);
  if (!filePath.startsWith(distDir)) return new Response("Forbidden", { status: 403 });
  if (!existsSync(filePath)) {
    // Single-page app fallback for extension-less routes.
    if (extname(filePath) === "") filePath = join(distDir, "index.html");
    else return new Response("Not found", { status: 404 });
  }
  try {
    const stat = await Deno.stat(filePath);
    if (stat.isDirectory) filePath = join(filePath, "index.html");
    const file = await Deno.readFile(filePath);
    const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
    const cache = filePath.includes(`${join("dist", "assets")}`)
      ? "public, max-age=31536000, immutable"
      : "no-cache";
    return new Response(request.method === "HEAD" ? null : file, {
      headers: { "content-type": type, "cache-control": cache },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
});
