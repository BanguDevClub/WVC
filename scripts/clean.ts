#!/usr/bin/env -S deno run -A
/** Remove build outputs and caches (keeps installed dependencies). */

import { removePath, rootPath } from "./_shared.ts";

for (const target of [
  rootPath("paper", "dist"),
  rootPath("benchmarks", ".cache"),
  rootPath("coverage"),
  rootPath("node_modules", ".vite"),
  rootPath("node_modules", ".cache"),
  rootPath(".tmp"),
]) {
  await removePath(target);
}
console.log("\nClean complete.");
