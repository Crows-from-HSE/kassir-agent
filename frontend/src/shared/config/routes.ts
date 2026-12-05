/**
 * Маршруты — один источник правды. Строки не дублируются по компонентам:
 * `<Link to={routes.split(token)}>`.
 *
 * Публичные страницы (split, payment-return) не требуют токена гостя.
 */
export const routes = {
  landing: "/",
  chat: (merchantId: string) => `/chat/${encodeURIComponent(merchantId)}`,
  split: (publicToken: string) => `/s/${encodeURIComponent(publicToken)}`,
  paymentReturn: "/payment/return",
  orders: "/orders",
} as const;

export type RouteBuilder = typeof routes;
