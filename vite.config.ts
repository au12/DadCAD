import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000, assetsInlineLimit: 0 },
  server: { host: true, proxy: { "/api": "http://localhost:3000" } },
  optimizeDeps: { exclude: ["replicad-opencascadejs", "wasmlib"] },
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["icons/*.png"],
      manifest: {
        name: "DadCAD",
        short_name: "DadCAD",
        description: "Quick, touch-first parametric CAD for 3D printing.",
        theme_color: "#1f2933",
        background_color: "#1f2933",
        display: "standalone",
        orientation: "any",
        start_url: "./",
        scope: "./",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        file_handlers: [{ action: "./", accept: { "application/json": [".dadcad"] } }],
      } as any,
      workbox: {
        // the geometry kernel (WASMLib, 7 MB of WebAssembly) and OpenCascade (23 MB, loaded only for STEP and mesh
        // imports): cached so everything works offline
        maximumFileSizeToCacheInBytes: 40 * 1024 * 1024,
        globPatterns: ["**/*.{js,css,html,wasm,woff,woff2,ttf,png,svg,webmanifest}"],
        navigateFallbackDenylist: [/^\/api\//, /\/api\//],
        runtimeCaching: [],
      },
    }),
  ],
});
