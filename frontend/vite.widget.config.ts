import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Отдельная сборка виджета: один IIFE-файл `widget.js`, который продавец
 * вставляет одной строкой. CSS инлайнится в JS (импорт `?inline`) и живёт
 * внутри Shadow DOM, поэтому не конфликтует со стилями сайта продавца.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    cssCodeSplit: false,
    sourcemap: true,
    minify: true,
    lib: {
      entry: fileURLToPath(new URL("./src/app/entries/widget.tsx", import.meta.url)),
      name: "KassirWidget",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
  },
});
