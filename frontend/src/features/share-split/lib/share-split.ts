export interface ShareDeps {
  readonly nav?: Pick<Navigator, "share" | "clipboard">;
}

export type ShareResult = "shared" | "copied" | "unavailable";

/**
 * «Поделиться ссылкой на сбор». Web Share на телефоне, clipboard на десктопе.
 * Зависимости инжектируются — тестируется без браузера.
 */
export async function shareSplitLink(
  url: string,
  title: string,
  deps: ShareDeps = {},
): Promise<ShareResult> {
  const nav = deps.nav ?? navigator;

  if (typeof nav.share === "function") {
    try {
      await nav.share({ url, title });
      return "shared";
    } catch {
      // Пользователь отменил — пробуем буфер обмена.
    }
  }

  if (nav.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(url);
      return "copied";
    } catch {
      return "unavailable";
    }
  }

  return "unavailable";
}
