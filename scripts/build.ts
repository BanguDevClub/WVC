#!/usr/bin/env -S deno run -A
/** Build the interactive paper (Vite production bundle into paper/dist). */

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
  "build",
  ...Deno.args,
]);
console.log("\nPaper built to paper/dist. Run `deno task start` to serve it.");
