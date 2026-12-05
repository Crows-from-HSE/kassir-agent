import { createContext, useContext, type ReactNode } from "react";
import type { ApiClient } from "./client";

const ApiContext = createContext<ApiClient | null>(null);

export interface ApiProviderProps {
  client: ApiClient;
  /** Необязателен: в .ts-тестах провайдер собирают через `createElement`. */
  children?: ReactNode;
}

/** Один клиент API на дерево: и сайт, и виджет собирают его в своей точке входа. */
export function ApiProvider({ client, children }: ApiProviderProps) {
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) {
    throw new Error("useApi: оберните дерево в <ApiProvider>");
  }
  return client;
}
