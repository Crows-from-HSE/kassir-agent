export type ThemeMode = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "theme";

/**
 * Событие «тема сменилась». Нужно виджету в Shadow DOM (§5.2): он живёт
 * в отдельном дереве и не перерисовывается вместе с сайтом.
 */
export const THEME_CHANGE_EVENT = "kassir:theme-change";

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
 *
 * `root` — носитель темы: `document.documentElement` для сайта или host
 * виджета, чтобы переключение на сайте подхватывало и Shadow DOM.
 */
export function applyThemeMode(
  mode: ThemeMode,
  root: HTMLElement = document.documentElement,
): void {
  if (mode === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = mode;
  }

  // Подписчики (виджет) узнают о смене сразу, без рендера и без таймеров.
  if (root === document.documentElement) {
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }
}

/**
 * Подписка на активную тему: свой выбор в этой вкладке (`applyThemeMode`),
 * выбор в другой вкладке (`storage`) и системная настройка (медиазапрос сам
 * обрабатывается CSS-токенами). Возвращает функцию отписки.
 */
export function subscribeThemeMode(listener: (mode: ThemeMode) => void): () => void {
  const notify = (): void => listener(readThemeMode());
  const onStorage = (event: StorageEvent): void => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) notify();
  };

  window.addEventListener(THEME_CHANGE_EVENT, notify);
  window.addEventListener("storage", onStorage);

  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, notify);
    window.removeEventListener("storage", onStorage);
  };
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
