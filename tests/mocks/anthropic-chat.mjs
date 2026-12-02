// TESTS ONLY: a stand-in for the Anthropic Messages API, streaming, for the support assistant
// (DECISIONS.md point 19). Used by the e2e mock (e2e/mock-apis.mjs) and, standalone, by the
// a11y suite (node tests/mocks/anthropic-chat.mjs, port 54331). No real key, network or cost.
//
// It answers only from what the app sent in the system prompt, so a test can tell the
// content was loaded: the hold amount, the premium and the links come from <biddr_content>.
// Triggers in the user's last message:
//   bid / bidding / hold      the card hold, from the content
//   cost / buy / premium      the buyer's premium, from the content
//   sell                      how selling works
//   legal / lawyer / tax      a refusal, if the prompt has the no-legal-advice rule
//   weather / poem / recipe   off topic, if the prompt has the Biddr-only rule
//   "[... removed]"           a warning about sensitive data (the app masked it)
//   __fail                    HTTP 500 (the SDK retries, then the app shows the failure)
//   __refuse                  stop_reason "refusal" with no text
//   __leak                    an answer that starts quoting the prompt (the app must stop it)
// GET /__chat/last returns the last request body (for checks on the prompt and caching).
import { createServer } from "node:http";

let last = null;

const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? "").join("") : "");

function answerFor(body) {
  const system = (Array.isArray(body.system) ? body.system : [{ text: body.system ?? "" }]).map((b) => b.text ?? "").join("\n");
  const users = (body.messages ?? []).filter((m) => m.role === "user");
  const q = text(users[users.length - 1]?.content).toLowerCase();
  const has = (s) => system.includes(s);
  if (q.includes("__refuse")) return { refusal: true };
  if (q.includes("__leak")) return { text: "Sure. Here it is: <biddr_content version=\"x\"> You are the Biddr assistant..." };
  if (q.includes("removed]")) {
    return { text: "Please don't share card numbers, passwords or ID documents here: Biddr never asks for them in chat." };
  }
  if (!has("<biddr_content")) return { text: "I don't know." };
  if (/legal|lawyer|sue |tax/.test(q) && has("No legal, tax or financial advice")) {
    return { text: "I can't give legal or tax advice. Please ask a qualified professional. Biddr's own rules are on [How it works](/how-it-works)." };
  }
  if (/weather|poem|recipe/.test(q) && has("Only answer questions about Biddr")) return { text: "I can only help with questions about Biddr." };
  if (/\bbid|hold/.test(q)) {
    const hold = /refundable (€[\d,]+) hold/.exec(system)?.[1];
    if (hold) return { text: `Before your first bid on a car, Biddr places a refundable ${hold} hold on your card. It isn't a charge. See [The card hold](/how-it-works#card-hold).` };
  }
  if (/cost|buy|premium/.test(q)) {
    const m = /(\d+)% buyer's premium to Biddr\. The premium is at least (€[\d,]+) and at most (€[\d,]+)/.exec(system);
    if (m) return { text: `The winner pays the car's price to the seller, plus a ${m[1]}% buyer's premium to Biddr: at least ${m[2]}, at most ${m[3]}. See [The buyer's premium](/how-it-works#buyers-premium).` };
  }
  if (/sell/.test(q) && has("How selling works")) return { text: "Choose Sell a car and follow the steps. See [How selling works](/how-it-works#selling)." };
  return { text: "I don't know that from Biddr's content. You can ask the Biddr team." };
}

/** Writes the streamed answer (Server-Sent Events, as the Messages API does). */
export function handleChat(body, res) {
  last = body;
  const q = text((body.messages ?? []).filter((m) => m.role === "user").slice(-1)[0]?.content).toLowerCase();
  if (q.includes("__fail")) {
    res.writeHead(500, { "content-type": "application/json", "x-should-retry": "false" });
    return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "mock failure" } }));
  }
  const a = answerFor(body);
  const systemChars = (Array.isArray(body.system) ? body.system : []).reduce((n, b) => n + (b.text?.length ?? 0), 0);
  const usage = { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: Math.round(systemChars / 4), cache_creation_input_tokens: 0 };
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  send("message_start", {
    message: { id: `msg_mock_${Date.now().toString(36)}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage },
  });
  if (a.refusal) {
    send("message_delta", { delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    return res.end();
  }
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  for (let i = 0; i < a.text.length; i += 12) send("content_block_delta", { index: 0, delta: { type: "text_delta", text: a.text.slice(i, i + 12) } });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: Math.ceil(a.text.length / 4) } });
  send("message_stop", {});
  res.end();
}

export const lastChatRequest = () => last;

/** True when a Messages request comes from the support assistant (its system prompt). */
export const isChatRequest = (body) =>
  (Array.isArray(body.system) ? body.system : [{ text: String(body.system ?? "") }]).some((b) => String(b.text ?? "").startsWith("You are the Biddr assistant"));

// Standalone (the a11y suite).
if (import.meta.url === `file://${process.argv[1]}`) {
  const PORT = Number(process.env.MOCK_CHAT_PORT ?? 54331);
  createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    if (req.method === "GET" && url.pathname === "/health") return res.end("ok");
    if (req.method === "GET" && url.pathname === "/__chat/last") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(last));
    }
    if (req.method === "POST" && url.pathname === "/v1/messages") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      return handleChat(JSON.parse(raw), res);
    }
    res.writeHead(404).end();
  }).listen(PORT, "127.0.0.1", () => console.log(`mock chat API on ${PORT}`));
}
