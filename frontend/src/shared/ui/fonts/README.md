# Шрифты

Здесь лежит единственный сторонний шрифт проекта — **Inter** под
[SIL Open Font License 1.1](https://openfontlicense.org/) (текст лицензии — `OFL.txt`).

| Файл                              | Подмножество | Вес | Размер |
| --------------------------------- | ------------ | --- | ------ |
| `inter-cyrillic-400-normal.woff2` | cyrillic     | 400 | ~7 КБ  |
| `inter-latin-400-normal.woff2`    | latin        | 400 | ~21 КБ |
| `inter-cyrillic-600-normal.woff2` | cyrillic     | 600 | ~7 КБ  |
| `inter-latin-600-normal.woff2`    | latin        | 600 | ~22 КБ |

Источник: `@fontsource/inter@5.0.18` (зеркало `rsms/inter`), подмножества
`latin` + `cyrillic` — других алфавитов в UI нет.

## Почему локально

- **Приватность.** Запрос на CDN отдаёт IP гостя третьей стороне.
- **Лицензия.** OFL разрешает встраивание и перераспространение, но требует
  хранить текст лицензии рядом с файлами — он здесь.
- **Только 2 подмножества и 2 веса.** `unicode-range` в `../styles/fonts.css`
  не даёт браузеру качать оба подмножества на любой текст.
- **Виджет.** В сборке виджета `.woff2` инлайнятся в CSS как data-URI
  (`vite.widget.config.ts`), поэтому в Shadow DOM на сайте продавца
  не возникает запроса `<домен продавца>/assets/inter-*.woff2`.

## Как обновить или заменить

1. Положите `.woff2` сюда, рядом — текст лицензии (`OFL.txt` / `LICENSE-*.txt`).
2. Обновите `@font-face` в `src/shared/ui/styles/fonts.css` (вес, `unicode-range`).
3. Проверьте `--k-font-sans` в `tokens.css` (первым должен идти локальный шрифт,
   вторым — `system-ui`).
4. `bun test tests/architecture/check-branding.test.ts` — тест падает, если
   шрифт без лицензии, без `unicode-range`, без `font-display: swap` или
   если его источник — внешний домен.
