import type { components } from "@/shared/api";

/** Типы кабинета продавца. Источник — `docs/api/backend-api.yaml` (`/staff/*`). */
export type Escalation = components["schemas"]["Escalation"];
export type EscalationList = components["schemas"]["EscalationList"];
export type EscalationStatus = Escalation["status"];
export type Operation = components["schemas"]["Operation"];
export type OperationList = components["schemas"]["OperationList"];
export type StaffChat = components["schemas"]["ChatWithMessages"];
export type StaffMessage = components["schemas"]["Message"];
export type StaffSubscription = components["schemas"]["Subscription"];
export type StaffSubscriptionList = components["schemas"]["SubscriptionList"];
