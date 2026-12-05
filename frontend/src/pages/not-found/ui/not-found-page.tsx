import { useNavigate } from "react-router";
import { routes } from "@/shared/config";
import { Button, Page } from "@/shared/ui";

export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <Page width="reading">
      <h1 className="text-2xl font-semibold text-ink">Страница не найдена</h1>
      <p className="mt-2 text-sm text-secondary">
        Возможно, ссылка устарела. Вернитесь на главную и начните заново.
      </p>
      <Button className="mt-6" variant="secondary" onClick={() => navigate(routes.landing)}>
        На главную
      </Button>
    </Page>
  );
}
