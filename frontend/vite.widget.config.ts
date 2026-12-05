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
    /**
     * Страховка на будущее: CSS виджета инлайнится в Shadow DOM, поэтому
     * относительный `assets/*.woff2` на сайте продавца превратился бы в
     * запрос `<домен продавца>/assets/...` (404). Сейчас шрифта в виджете нет
     * (системный fallback), но если появится — он уйдёт в CSS как data-URI.
     */
    assetsInlineLimit: (filePath: string) => (filePath.endsWith(".woff2") ? true : undefined),
    lib: {
      entry: fileURLToPath(new URL("./src/app/entries/widget.tsx", import.meta.url)),
      name: "KassirWidget",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
  },
});
