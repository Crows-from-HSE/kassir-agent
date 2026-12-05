import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/shared/ui/styles/index.css";
// Inter (OFL) только в SPA: у виджета системный fallback — см. `styles/index.css`.
import "@/shared/ui/styles/fonts.css";
import { App } from "@/app";
import { applyThemeMode, readThemeMode } from "@/features/toggle-theme";

// Тема применяется до первого рендера: иначе будет вспышка светлой темы.
applyThemeMode(readThemeMode());

const container = document.getElementById("root");

if (!container) {
  throw new Error("Не найден #root: проверьте index.html");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
