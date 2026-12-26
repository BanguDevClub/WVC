#!/usr/bin/env -S deno run -A
/** Format the repository with Biome. `--check` verifies without writing. */

import { existsSync } from "node:fs";
import { biomeBin, ROOT, run } from "./_shared.ts";

if (!existsSync(biomeBin())) {
  console.error("Biome is not installed. Run `deno task reinstall` first.");
  Deno.exit(1);
}
const check = Deno.args.includes("--check");
const extra = Deno.args.filter((arg) => arg !== "--check");
await run(biomeBin(), ["format", check ? "." : "--write", ".", ...extra], { cwd: ROOT });
