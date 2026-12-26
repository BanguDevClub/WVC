#!/usr/bin/env -S deno run -A
/** Start the Vite development server for the interactive paper. */

import { existsSync } from "node:fs";
import { rootPath, run } from "./_shared.ts";

if (!existsSync(rootPath("node_modules", ".bin", "vite"))) {
  console.error("Dependencies are missing. Run `deno task reinstall` first.");
  Deno.exit(1);
}

await run("deno", [
  "run",
  "-A",
  "npm:vite",
  "--config",
  "paper/vite.config.ts",
  "--host",
  "127.0.0.1",
  "--port",
  "5173",
  ...Deno.args,
]);
