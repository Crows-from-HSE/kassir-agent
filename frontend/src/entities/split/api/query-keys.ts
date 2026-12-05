export const splitKeys = {
  all: ["split"] as const,
  detail: (splitId: string) => [...splitKeys.all, "detail", splitId] as const,
  public: (publicToken: string) => [...splitKeys.all, "public", publicToken] as const,
};
