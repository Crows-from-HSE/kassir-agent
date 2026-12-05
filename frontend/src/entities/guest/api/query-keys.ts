export const guestKeys = {
  all: ["guest"] as const,
  session: () => [...guestKeys.all, "session"] as const,
  me: () => [...guestKeys.all, "me"] as const,
};
