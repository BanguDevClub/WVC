#!/usr/bin/env -S deno run -A
/** Remove dependencies/caches and reinstall npm packages through Deno. */

import { removePath, rootPath, run } from "./_shared.ts";

for (const target of [
  rootPath("node_modules"),
  rootPath("paper", "dist"),
  rootPath("benchmarks", ".cache"),
  rootPath("deno.lock"),
]) {
  await removePath(target);
}
await run("deno", ["install"]);
await run("deno", ["cache", "codec/mod.ts", "paper/src/main.tsx"]);
console.log("\nReinstall complete. Run `deno task validate` to confirm the toolchain.");
