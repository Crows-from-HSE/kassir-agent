export type ClassValue = string | false | null | undefined | readonly ClassValue[];

/** Склейка классов без зависимостей: cn("a", cond && "b"). */
export function cn(...values: ClassValue[]): string {
  const out: string[] = [];
  const walk = (value: ClassValue): void => {
    if (!value) return;
    if (typeof value === "string") {
      out.push(value);
      return;
    }
    value.forEach(walk);
  };
  values.forEach(walk);
  return out.join(" ");
}
