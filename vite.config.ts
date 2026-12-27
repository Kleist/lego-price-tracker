import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  publicDir: "data",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
