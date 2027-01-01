import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Applies the chosen theme before the page is painted, so it is a file of its own and not in the app's script. */
const look: Plugin = {
  name: "look",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "look.js", source: readFileSync(new URL(import.meta.resolve("@wk-j/helium/look.js"))) });
  },
};

export default defineConfig({
  plugins: [react(), look],
  // The page's security policy allows no inline or data: resources.
  build: { assetsInlineLimit: 0, modulePreload: { polyfill: false } },
});
