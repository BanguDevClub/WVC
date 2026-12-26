import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Run from the repository root with: deno run -A npm:vite --config paper/vite.config.ts
export default defineConfig({
  root: "paper",
  plugins: [react()],
  server: {
    port: 5173,
    fs: { allow: [".."] },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
