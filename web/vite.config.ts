import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The page's security policy allows no inline or data: resources.
  build: { assetsInlineLimit: 0, modulePreload: { polyfill: false } },
});
