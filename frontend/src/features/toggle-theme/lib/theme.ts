export type ThemeMode = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "theme";

const MODES: readonly ThemeMode[] = ["system", "light", "dark"];

export const isThemeMode = (value: unknown): value is ThemeMode =>
  typeof value === "string" && (MODES as readonly string[]).includes(value);

export function readThemeMode(storage: Storage = localStorage): ThemeMode {
  try {
    const value = storage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(value) ? value : "system";
  } catch {
    return "system";
  }
}

/**
 * Тема ставится атрибутом на корень: `data-theme="dark"` включает тёмные токены,
 * `light` — принудительно светлые, `system` — отдаёт решение медиазапросу.
 */
export function applyThemeMode(
  mode: ThemeMode,
  root: HTMLElement = document.documentElement,
): void {
  if (mode === "system") {
    delete root.dataset.theme;
    return;
  }
  root.dataset.theme = mode;
}

export function saveThemeMode(mode: ThemeMode, storage: Storage = localStorage): void {
  try {
    if (mode === "system") storage.removeItem(THEME_STORAGE_KEY);
    else storage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Приватный режим: тема просто не запомнится.
  }
}

export function applyAndSaveTheme(mode: ThemeMode): void {
  applyThemeMode(mode);
  saveThemeMode(mode);
}
