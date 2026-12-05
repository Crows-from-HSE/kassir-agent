import { BrowserRouter } from "react-router";
import { ApiProviderRoot } from "./providers/api-provider";
import { QueryProvider } from "./providers/query-provider";
import { AppRoutes } from "./router/routes";

/** Корень SPA. Провайдеры — сверху вниз: данные → роутинг → экраны. */
export function App() {
  return (
    <ApiProviderRoot>
      <QueryProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </QueryProvider>
    </ApiProviderRoot>
  );
}
