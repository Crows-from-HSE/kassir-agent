import {
  applyThemeMode,
  isThemeMode,
  readThemeMode,
  subscribeThemeMode,
  type ThemeMode,
} from "@/features/toggle-theme";

/**
 * Кегль, на который рассчитана вёрстка сайта (`index.css`:
 * `html { font-size: 110% }` от 16 px). Внутри Shadow DOM `rem` резолвится
 * от `<html>` ПАРТНЁРА, поэтому масштаб приходится фиксировать (§5.2).
 */
const DESIGN_ROOT_FONT_PX = 17.6;

/**
 * Токены, значения которых в `tokens.css` заданы в `rem`:
 * типографическая шкала и база шкалы отступов Tailwind (`--spacing`).
 * Всё остальное (радиусы, тени, цвета) уже в `px`/HEX и в пересчёте не нуждается.
 */
const REM_TOKENS: readonly string[] = [
  "--k-text-xs",
  "--k-text-sm",
  "--k-text-md",
  "--k-text-lg",
  "--k-text-xl",
  "--k-text-2xl",
  "--spacing",
];

/**
 * `:host` объявляет токены внутри shadow root, поэтому читаем их
 * через computed style самого host: значение в `rem` пересчитываем в `px`
 * и ставим инлайном на корень виджета.
 */
function freezeRemTokens(host: HTMLElement, root: HTMLElement): void {
  const computed = getComputedStyle(host);

  for (const token of REM_TOKENS) {
    const value = computed.getPropertyValue(token).trim();
    const rem = /^([\d.]+)rem$/.exec(value)?.[1];
    if (!rem) continue;
    root.style.setProperty(token, `${Number.parseFloat(rem) * DESIGN_ROOT_FONT_PX}px`);
  }
}

/**
 * Изоляция виджета от страницы продавца (§5.2, §5.8):
 * направление текста, выравнивание, трекинг и базовый кегль наследуются
 * из чужого документа. `lang="ru"` обязателен: иначе скринридер читает
 * русский текст с произношением страницы (`lang="en"`/`"de"`).
 */
export function isolateFromPartnerStyles(host: HTMLElement, root: HTMLElement): void {
  root.lang = "ru";
  root.dir = "ltr";

  const { style } = root;
  style.direction = "ltr";
  style.textAlign = "left";
  style.letterSpacing = "normal";
  style.wordSpacing = "normal";
  style.textTransform = "none";
  style.lineHeight = "normal";
  style.visibility = "visible";
  // Продавец мог поставить `zoom` на контейнер/`html` — гасим.
  style.setProperty("zoom", "1");
  style.fontSize = `${DESIGN_ROOT_FONT_PX}px`;

  freezeRemTokens(host, root);
}

/** Тема, которую видит посетитель страницы продавца. */
export function currentThemeMode(): ThemeMode {
  const fromSite = document.documentElement.dataset.theme;
  return isThemeMode(fromSite) ? fromSite : readThemeMode();
}

/**
 * Переносит активную тему на host виджета и держит её в синхроне (§5.2):
 *  1. `data-theme` на `<html>` сайта (`applyThemeMode` / переключатель темы);
 *  2. выбор темы в нашем хранилище (в т.ч. из другой вкладки);
 *  3. отсутствие атрибута — системная тема, её отрабатывает медиазапрос в токенах.
 *
 * Возвращает функцию отписки: вызывается при `unmount`, иначе наблюдатели
 * продолжают жить после удаления виджета со страницы.
 */
export function syncHostTheme(host: HTMLElement): () => void {
  const apply = (): void => applyThemeMode(currentThemeMode(), host);
  apply();

  const unsubscribeStore = subscribeThemeMode(apply);

  // Сайт может менять тему напрямую атрибутом — подписываемся и на это.
  const observer = new MutationObserver(apply);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  return () => {
    unsubscribeStore();
    observer.disconnect();
  };
}
