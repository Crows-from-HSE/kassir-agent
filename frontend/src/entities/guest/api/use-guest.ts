import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/shared/api";
import type { UpdateGuestRequest } from "../model/types";
import { guestKeys } from "./query-keys";

/** Профиль анонимного гостя: имя, телефон, комната, предпочтения. */
export function useGuestProfileQuery() {
  const api = useApi();

  return useQuery({
    queryKey: guestKeys.me(),
    queryFn: () => api.request((client) => client.GET("/me")),
  });
}

/**
 * Частичное обновление профиля: бэкенд трогает только переданные поля
 * и возвращает профиль целиком — им же обновляем кеш, без лишнего GET.
 */
export function useUpdateGuestProfileMutation() {
  const api = useApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: UpdateGuestRequest) =>
      api.request((client) => client.PATCH("/me", { body })),
    onSuccess: (guest) => {
      queryClient.setQueryData(guestKeys.me(), guest);
    },
  });
}
