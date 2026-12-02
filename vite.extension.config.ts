/**
 * Builds the Chrome extension (a new-tab page) into dist-extension/, ready for
 * chrome://extensions → Load unpacked. The website build (`npm run build`) is untouched.
 */
import { defineConfig } from "vite";

export default defineConfig({
  // Extension pages load from chrome-extension://<id>/, so every path has to be relative.
  base: "./",
  // The manifest and icons; not the website's public/ (no Dia logo in the extension).
  publicDir: "extension/public",
  build: {
    outDir: "dist-extension",
    emptyOutDir: true,
    rollupOptions: { input: "newtab.html" },
  },
});
