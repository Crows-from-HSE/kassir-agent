import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { routes } from "@/shared/config";

/**
 * Границы код-сплиттинга: каждая страница — отдельный чанк.
 * Роуты описаны данными, чтобы позже добавить lazy-загрузку по feature-флагам.
 */
const LandingPage = lazy(() =>
  import("@/pages/landing").then((module) => ({ default: module.LandingPage })),
);
const ChatPage = lazy(() =>
  import("@/pages/chat").then((module) => ({ default: module.ChatPage })),
);
const SplitPage = lazy(() =>
  import("@/pages/split").then((module) => ({ default: module.SplitPage })),
);
const PaymentReturnPage = lazy(() =>
  import("@/pages/payment-return").then((module) => ({ default: module.PaymentReturnPage })),
);
const OrdersPage = lazy(() =>
  import("@/pages/orders").then((module) => ({ default: module.OrdersPage })),
);
const NotFoundPage = lazy(() =>
  import("@/pages/not-found").then((module) => ({ default: module.NotFoundPage })),
);

function RouteFallback() {
  return (
    <div
      className="flex min-h-60 items-center justify-center text-sm text-muted"
      aria-live="polite"
    >
      Загружаем экран…
    </div>
  );
}

export function AppRoutes() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path={routes.landing} element={<LandingPage />} />
        <Route path="/chat/:merchantId" element={<ChatPage />} />
        <Route path="/s/:publicToken" element={<SplitPage />} />
        <Route path={routes.paymentReturn} element={<PaymentReturnPage />} />
        <Route path={routes.orders} element={<OrdersPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
