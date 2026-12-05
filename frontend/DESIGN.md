# Дизайн-система: токены Т-Банка

Источник — [tbank-online.com](https://www.tbank-online.com/) (T-Bank UI, `data-tui-theme`).
Значения сняты с публичных CSS-переменных и компонентных стилей:

| Что                       | Откуда                                                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Палитра, light/dark       | `cdn.tbank-online.com/tui-css-variables/variables/latest/desktop.min.css` → `--tui-*` (`base`, `data-ib-layout-theme="dark"`) |
| Радиусы, тени, шрифты     | там же: `--border-radius-*`, `--tui-shadow-*`, `--tui-typography-*`                                                           |
| Радиусы кнопок и карточек | компонентные CSS: `--tui-button-border-radius`, `border-radius: 20px/24px` у карточек                                         |

Правило проекта: **переопределять цвета можно только в `src/shared/ui/styles/tokens.css`.**
Компоненты используют семантику (`bg-surface`, `text-ink`, `rounded-card`) — проверяет
`bun run lint:tokens`. Палитра — Т-Банк, своих оттенков не добавляем.

## 1. Палитра (primitives)

Все значения — из `--tui-*`. Полный список в `tokens.css`, здесь ключевые.

| Роль                     | Токен                                   | Light                     | Dark                      |
| ------------------------ | --------------------------------------- | ------------------------- | ------------------------- |
| Бренд                    | `--k-color-brand`                       | `#FFDD2D`                 | `#FFDD2D`                 |
| Бренд hover              | `--k-color-brand-hover`                 | `#FFCD33`                 | `#FFCD33`                 |
| Бренд pressed            | `--tbank-yellow-pressed`                | `#FAB619`                 | `#FAB619`                 |
| Текст на бренде          | `--k-color-on-brand`                    | `#333333`                 | `#333333`                 |
| Канвас                   | `--k-bg-canvas`                         | `#FFFFFF`                 | `#202020`                 |
| Поверхность              | `--k-bg-surface`                        | `#FFFFFF`                 | `#292929`                 |
| Приглушённая поверхность | `--k-bg-surface-muted`                  | `#F6F7F8`                 | `#333333`                 |
| Текст основной           | `--k-text-primary`                      | `#000000CC`               | `#FFFFFF`                 |
| Текст вторичный          | `--k-text-secondary`                    | `#000000B3`               | `#FFFFFFE6`               |
| Текст приглушённый       | `--k-text-muted`                        | `#0000008A`               | `#FFFFFFB3`               |
| Ссылка / действие        | `--k-text-link`                         | `#156ED4`                 | `#66A3FF`                 |
| Ошибка                   | `--k-text-danger`                       | `#CD2324`                 | `#FF6666`                 |
| Граница                  | `--k-border-subtle`                     | `#0010241F`               | `#FFFFFF26`               |
| Граница сильная          | `--k-border-strong`                     | `#00102452`               | `#FFFFFF66`               |
| Фокус                    | `--k-border-focus`                      | `#0010248F`               | `#FFFFFF`                 |
| Выделение текста         | `--k-selection-bg` / `--k-selection-fg` | `#428BF93D` / `#000000CC` | `#428BF93D` / `#FFFFFFE6` |
| Оверлей                  | `--k-bg-overlay`                        | `#000000B3`               | `#202020CC`               |

### Статусы

Т-Банк рисует статус **pale-фоном** (`--tui-background-*` / `--tui-status-*-pale`),
а текст оставляет чернилами. Мы делаем так же — это единственный вариант,
где палитра Т-Банка проходит WCAG AA для мелкого текста.

| Тон     | Фон                       | Текст                     | Контраст    |
| ------- | ------------------------- | ------------------------- | ----------- |
| success | `#00B92D29` / `#00B92D52` | `#000000CC` / `#FFFFFFE6` | 11.3 / 8.0  |
| warning | `#FFDD2D4D` / `#FFDD2D3D` | `#000000CC` / `#FFFFFFE6` | 11.8 / 7.3  |
| danger  | `#F5222224` / `#F5222252` | `#000000CC` / `#FFFFFFE6` | 10.9 / 9.9  |
| info    | `#428BF929` / `#428BF952` | `#000000CC` / `#FFFFFFE6` | 11.3 / 8.6  |
| neutral | `#00102414` / `#FFFFFF1A` | `#000000CC` / `#FFFFFFE6` | 11.3 / 10.1 |

Цветные тексты Т-Банка (`#00A328`, `#EF8007`, `#428BF9`) на pale-фонах дают 2.5–3.3:1
и AA не проходят, поэтому в бейджах не используются — только в иконках/акцентах.

## 2. Радиусы

| Наш токен         | Утилита        | Значение | Откуда                                    |
| ----------------- | -------------- | -------- | ----------------------------------------- |
| `--k-radius-sm`   | `rounded-sm`   | `4px`    | `--border-radius-s`                       |
| `--k-radius-md`   | `rounded-md`   | `8px`    | `--tui-button-border-radius: 8px`         |
| `--k-radius-lg`   | `rounded-lg`   | `12px`   | `--tui-button-border-radius: 12px`        |
| `--k-radius-card` | `rounded-card` | `20px`   | карточки на сайте (`border-radius: 20px`) |
| `--k-radius-pill` | `rounded-pill` | `100px`  | `--tui-button-border-radius: 100px`       |

Кнопки — пилюли (`100px`), карточки — `20px`, поля и мелкие кнопки — `8–12px`, чипы — `4px`.
Полных скруглений «в круг» (`50%`) в интерфейсе нет.

## 3. Тени

| Наш токен            | Значение                         | Откуда               |
| -------------------- | -------------------------------- | -------------------- |
| `--k-shadow-card`    | `0 5px 20px 0 rgba(0,0,0,.102)`  | `--tui-shadow-small` |
| `--k-shadow-overlay` | `0 8px 28px 0 rgba(0,0,0,.161)`  | `--tui-shadow-popup` |
| `--k-shadow-modal`   | `0 18px 30px rgba(51,51,51,.52)` | `--shadow-modal`     |

Тени мягкие и низкоконтрастные: границу карточки держит `--k-border-subtle`, а не тень.

## 4. Типографика

| Наш токен          | Значение                                     | Откуда                                 |
| ------------------ | -------------------------------------------- | -------------------------------------- |
| `--k-font-sans`    | `"Neue Haas Unica W1G", "Inter", system-ui`  | `--tui-typography-font-family-text`    |
| `--k-font-display` | `"T-Sans", "Neue Haas Unica W1G", system-ui` | `--tui-typography-font-family-display` |
| `--k-font-mono`    | `"JetBrains Mono", ui-monospace`             | `--tui-typography-font-family-code`    |
| `--k-text-xs…2xl`  | `11 / 13 / 15 / 17 / 24 / 36px`              | `--tui-typography-ui-*`, `-heading-*`  |
| `--k-leading-*`    | `1.12 / 1.3 / 1.6`                           | `--tui-typography-*-line-height-ratio` |
| `--k-weight-*`     | `400 / 500 / 700`                            | TUI: regular/medium/bold               |

Шрифты T-Sans и Neue Haas Unica — проприетарные, в репозиторий не кладём.
Стек написан так, что при появлении лицензированных файлов в `public/fonts`
они подхватятся по имени без правок кода; до этого работает `system-ui`.

## 5. Пространство и слои

- Шкала: `2 / 4 / 8 / 12 / 16 / 20 / 24 / 32 / 48 / 64` (`--tui-spacing-*` и `--k-space-*`).
- Слои: `1 / 200 / 300 / 400` (`--tui-layer-normal/popover/overlay/alerts`).
- Движение: `120ms` / `200ms`, `cubic-bezier(.4, 0, .2, 1)`.

## 6. Контраст и бренд продавца

- Все пары проверяются `bun run test:a11y` (light + dark, 84 проверки).
- `merchant.widget.primary_color` из API применяется только если даёт ≥ 4.5:1
  с одним из двух токенов Т-Банка — белым или чернилами `#333333`.
  Иначе цвет отклоняется и остаётся жёлтый бренд.
- Тёмная тема — не инверсия: это отдельные значения `--tui-*`
  (`#202020 / #292929 / #333333`), с пересчётом всех пар.
