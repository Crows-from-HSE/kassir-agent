import { useId, useState, type FormEvent } from "react";
import { Button, Card } from "@/shared/ui";

/**
 * Форма входа в кабинет продавца: принимает токен сотрудника (`STAFF_TOKEN_*`).
 * Ширину не задаёт — её владелец `Page` (`width="reading"`).
 */
export function StaffLogin({
  merchantId,
  onLogin,
}: {
  merchantId: string;
  onLogin: (token: string) => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!value.trim()) {
      setError("Вставьте токен сотрудника продавца.");
      return;
    }
    setError(null);
    onLogin(value);
  };

  return (
    <Card className="space-y-4 p-6">
      <p className="text-sm text-secondary">
        Токен сотрудника выдаёт администратор продавца (переменная окружения{" "}
        <code className="font-mono text-xs">STAFF_TOKEN_*</code>). Он даёт доступ к переписке
        гостей, поэтому хранится только в этой вкладке и забывается при её закрытии.
      </p>

      <form onSubmit={submit} className="space-y-3" noValidate>
        <div className="space-y-1">
          <label htmlFor={id} className="block text-xs font-medium text-secondary">
            Токен сотрудника
          </label>
          <input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            aria-invalid={error ? "true" : "false"}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError(null);
            }}
            className="min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-base text-ink"
          />
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <Button type="submit" size="sm" className="min-h-11 px-5" disabled={!merchantId}>
          Войти
        </Button>
        {!merchantId ? (
          <p className="text-xs text-danger">В адресе нет продавца: нужен `/staff/:merchantId`.</p>
        ) : null}
      </form>
    </Card>
  );
}
