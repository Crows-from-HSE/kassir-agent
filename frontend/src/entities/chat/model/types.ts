import type { components } from "@/shared/api";

/** Контракт сообщений — общий для сайта, виджета и будущего Telegram. */
export type Chat = components["schemas"]["Chat"];
export type ChatWithMessages = components["schemas"]["ChatWithMessages"];
export type ChatList = components["schemas"]["ChatList"];
export type Message = components["schemas"]["Message"];
export type MessageList = components["schemas"]["MessageList"];
export type MessageBlock = components["schemas"]["MessageBlock"];
export type MessageRole = Message["role"];
export type MessageAuthor = Message["author"];

export type BlockType = MessageBlock["type"];

export type OptionsBlock = components["schemas"]["OptionsBlock"];
export type Option = components["schemas"]["Option"];
export type ProductsBlock = components["schemas"]["ProductsBlock"];
export type ProductCard = components["schemas"]["ProductCard"];
export type ConfirmationBlock = components["schemas"]["ConfirmationBlock"];
export type PaymentLinkBlock = components["schemas"]["PaymentLinkBlock"];
export type PaymentStatusBlock = components["schemas"]["PaymentStatusBlock"];
export type OrderBlock = components["schemas"]["OrderBlock"];
export type SplitBlock = components["schemas"]["SplitBlock"];

export type Confirmation = components["schemas"]["Confirmation"];
export type ConfirmationAction = components["schemas"]["ConfirmationAction"];
export type ConfirmationDecision = components["schemas"]["ConfirmationDecision"];
export type ConfirmationResult = components["schemas"]["ConfirmationResult"];
export type ConfirmationStatus = Confirmation["status"];
export type EscalateRequest = components["schemas"]["EscalateRequest"];
