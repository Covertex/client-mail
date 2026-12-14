import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { viteSingleFile } from "vite-plugin-singlefile";
import type { Plugin } from "vite";

// Each build gets its own id. The page knows the id it was built with (__BUILD_ID__);
// the server's current id is in /version.json. When they differ, the top bar shows
// "Actualizează" so colleagues load the new version without Ctrl+F5.
const BUILD_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const versionFile = (): Plugin => ({
  name: "version-file",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
  },
});

export default defineConfig(({ mode }) => ({
  plugins: mode === "demo"
    // Clickable demo: one self-contained HTML file, fake data, no service worker.
    ? [react(), viteSingleFile()]
    : [
        react(),
        versionFile(),
        VitePWA({
          registerType: "autoUpdate",
          manifest: {
            name: "Mail echipă",
            short_name: "Mail",
            lang: "ro",
            theme_color: "#0f6cbd",
            background_color: "#ffffff",
            display: "standalone",
            icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml" }],
          },
          workbox: { navigateFallback: "/index.html", navigateFallbackDenylist: [/^\/api\//], importScripts: ["push-sw.js"] },
        }),
      ],
  define: { __BUILD_ID__: JSON.stringify(mode === "demo" ? "demo" : BUILD_ID) },
  build: mode === "demo" ? { outDir: "dist-demo" } : {},
  server: { proxy: { "/api": "http://localhost:3000" } },
}));
