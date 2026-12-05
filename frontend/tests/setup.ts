import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * DOM для компонентных тестов. Регистрируется один раз на процесс bun test.
 * URL нужен, чтобы `localStorage`/`location` вели себя как на сайте.
 */
GlobalRegistrator.register({ url: "http://localhost:5173/" });
