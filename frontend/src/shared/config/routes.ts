/**
 * Маршруты — один источник правды. Строки не дублируются по компонентам:
 * `<Link to={routes.split(token)}>`.
 *
 * Публичные страницы (split, payment-return) не требуют токена гостя.
 * Кабинет продавца (`staff`) закрыт токеном сотрудника и не линкуется с публичных экранов.
 */
export const routes = {
  landing: "/",
  chat: (merchantId: string) => `/chat/${encodeURIComponent(merchantId)}`,
  split: (publicToken: string) => `/s/${encodeURIComponent(publicToken)}`,
  paymentReturn: "/payment/return",
  orders: "/orders",
  staff: (merchantId: string) => `/staff/${encodeURIComponent(merchantId)}`,
} as const;

export type RouteBuilder = typeof routes;
