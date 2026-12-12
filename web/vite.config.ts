import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig(({ mode }) => ({
  plugins: mode === "demo"
    // Clickable demo: one self-contained HTML file, fake data, no service worker.
    ? [react(), viteSingleFile()]
    : [
        react(),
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
  build: mode === "demo" ? { outDir: "dist-demo" } : {},
  server: { proxy: { "/api": "http://localhost:3000" } },
}));
