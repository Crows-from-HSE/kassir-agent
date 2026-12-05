import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const proxyTarget = process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8000";
const isPrismMock = proxyTarget.includes(":4010");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // В dev-режиме прокси спасает от CORS:
    // - для живого бэкенда (:8000) /api/* -> /api/v1/*
    // - для Prism-мока (:4010) /api/* -> /*
    proxy: {
      "/api": {
        target: proxyTarget,
        changeOrigin: true,
        rewrite: (path) =>
          isPrismMock ? path.replace(/^\/api/, "") : path.replace(/^\/api/, "/api/v1"),
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
