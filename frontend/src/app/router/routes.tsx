import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Route, Routes, useLocation } from "react-router";
import { routes } from "@/shared/config";
import { ErrorBoundary } from "@/shared/ui";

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
const StaffPage = lazy(() =>
  import("@/pages/staff").then((module) => ({ default: module.StaffPage })),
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

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname) window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname]);
  return null;
}

/**
 * Граница на весь маршрут: падение одной карточки (новый статус/блок,
 * сломанный контракт) не должно размонтировать приложение целиком.
 * Смена `pathname` снимает состояние ошибки — навигация всегда работает.
 */
function RouteBoundary({ children }: { readonly children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary
      resetKey={pathname}
      title="Экран не открылся"
      description="Мы уже знаем о сбое. Попробуйте ещё раз или вернитесь на главную."
    >
      {children}
    </ErrorBoundary>
  );
}

export function AppRoutes() {
  return (
    <RouteBoundary>
      <Suspense fallback={<RouteFallback />}>
        <ScrollToTop />
        <Routes>
          <Route path={routes.landing} element={<LandingPage />} />
          <Route path="/chat/:merchantId" element={<ChatPage />} />
          <Route path="/s/:publicToken" element={<SplitPage />} />
          <Route path={routes.paymentReturn} element={<PaymentReturnPage />} />
          <Route path={routes.orders} element={<OrdersPage />} />
          <Route path="/staff/:merchantId" element={<StaffPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </RouteBoundary>
  );
}
