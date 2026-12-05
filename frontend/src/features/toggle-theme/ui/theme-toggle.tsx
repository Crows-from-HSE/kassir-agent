import { useState } from "react";
import { Button } from "@/shared/ui";
import { applyAndSaveTheme, readThemeMode, type ThemeMode } from "../lib/theme";

const OPTIONS: readonly { mode: ThemeMode; label: string }[] = [
  { mode: "system", label: "Системная" },
  { mode: "light", label: "Светлая" },
  { mode: "dark", label: "Тёмная" },
];

/** Переключатель темы: три состояния, выбор запоминается. */
export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(() => readThemeMode());

  const select = (next: ThemeMode): void => {
    applyAndSaveTheme(next);
    setMode(next);
  };

  return (
    <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
      <legend className="sr-only">Тема оформления</legend>
      {OPTIONS.map((option) => (
        <Button
          key={option.mode}
          size="sm"
          variant={mode === option.mode ? "primary" : "secondary"}
          aria-pressed={mode === option.mode}
          onClick={() => select(option.mode)}
        >
          {option.label}
        </Button>
      ))}
    </fieldset>
  );
}
