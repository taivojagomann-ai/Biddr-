// Support assistant settings (DECISIONS.md point 19). Shared by the server and the browser:
// only constants and pure functions, no secrets.

/** Signed-out visitors: messages per hour per IP address. */
export const CHAT_LIMIT_SIGNED_OUT = 20;
/** Signed-in members: messages per hour per member. */
export const CHAT_LIMIT_SIGNED_IN = 60;
/** Characters per message. */
export const CHAT_MAX_CHARS = 1000;
/** User messages per conversation; then the handover or email is suggested. */
export const CHAT_MAX_TURNS = 20;
/** At this share of the monthly budget the admins are told. */
export const CHAT_BUDGET_WARN = 0.8;
/** Conversations with the assistant are deleted after this many days. */
export const CHAT_KEEP_DAYS = 90;

export const CHAT_TITLE = "Biddr assistant";
export const CHAT_NOTICE = "AI assistant. It can make mistakes; check important details on the linked pages.";
export const CHAT_UNAVAILABLE = "The assistant is unavailable right now";
export const CHAT_HANDOVER_DONE = "We've passed this to the team. You'll find the reply in Messages.";
export const CHAT_STARTERS = ["How does bidding work?", "What does it cost to buy?", "How do I sell my car?"] as const;

/** What the browser receives, one JSON object per line. */
export type ChatEvent =
  | { type: "start"; chatId: string }
  | { type: "delta"; text: string }
  | { type: "done"; turnsLeft: number }
  | { type: "error"; code: ChatErrorCode; message: string };

export type ChatErrorCode = "rate_limited" | "too_long" | "empty" | "turn_limit" | "unavailable" | "failed" | "not_found";

export const CHAT_ERRORS: Record<ChatErrorCode, string> = {
  rate_limited: "You've sent a lot of messages in the last hour. Please try again later.",
  too_long: `Please keep your message under ${CHAT_MAX_CHARS.toLocaleString("en-IE")} characters.`,
  empty: "Type a question first.",
  turn_limit: "This conversation has reached its limit. For more help, contact the Biddr team.",
  unavailable: `${CHAT_UNAVAILABLE}.`,
  failed: "Sorry, I couldn't answer that. Please try again, or contact the Biddr team.",
  not_found: "This conversation has ended. Start a new one.",
};
