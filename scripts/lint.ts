#!/usr/bin/env -S deno run -A
/** Lint TypeScript/TSX/JSON with Biome. */

import { existsSync } from "node:fs";
import { biomeBin, ROOT, run } from "./_shared.ts";

if (!existsSync(biomeBin())) {
  console.error("Biome is not installed. Run `deno task reinstall` first.");
  Deno.exit(1);
}
await run(biomeBin(), ["lint", ".", ...Deno.args], { cwd: ROOT });
