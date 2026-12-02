/**
 * Builds the DJ page (rave.html) by itself into dist-rave/, for hosting as a static site:
 *
 *   npm run build:dj -- --base=/ascii-animals/     (the base is the path it's served under)
 *
 * public/ is copied in whole, which includes the hand-tracking files the page needs. It would also
 * include the local demo track, a commercial release that must not be published: delete
 * dist-rave/rave/*.mp3 before deploying.
 */
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: "dist-rave",
    emptyOutDir: true,
    rollupOptions: { input: "rave.html" },
  },
});
