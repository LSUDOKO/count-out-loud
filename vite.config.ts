import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  publicDir: "../public",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsInlineLimit: 0, // The worklet and icons must be real files.
    rolldownOptions: { input: ["web/index.html", "web/practice.html"] },
  },
});
