import { resolve } from "path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The shared core ships as TypeScript source, so it is bundled, not required.
const bundleCore = { externalizeDeps: { exclude: ["@rescore/core"] } };

export default defineConfig({
  main: { build: bundleCore },
  preload: { build: bundleCore },
  renderer: {
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src"),
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
