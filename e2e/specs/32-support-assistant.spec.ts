// Area 32: the support assistant and contact with the Biddr team (DECISIONS.md point 19,
// migrations 0040 and 0041). The Anthropic API is the local mock (tests/mocks/anthropic-chat.mjs via
// e2e/mock-apis.mjs): it answers only from the content the app sends, so these tests check
// what Biddr does around the model (storage, masking, limits, budget, handover), not how
// well a real model answers. No real key, network or cost.
import type { APIRequestContext } from "@playwright/test";
import { test, expect, signIn } from "../support/fixtures";
import { createUser, notificationsFor, service } from "../support/factory";
import { anonDb, userDb } from "../support/supabase";

type Event = { type: string; chatId?: string; text?: string; turnsLeft?: number; code?: string; message?: string; error?: { code: string; message: string } };

/** One turn through POST /api/chat; returns the status and the parsed stream events. */
async function chat(request: APIRequestContext, message: string, o: { chatId?: string; ip?: string } = {}) {
  const res = await request.post("/api/chat", {
    data: { message, ...(o.chatId ? { chatId: o.chatId } : {}) },
    headers: o.ip ? { "x-forwarded-for": o.ip } : {},
  });
  const raw = await res.text();
  let events: Event[] = [];
  try {
    events = raw.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Event);
  } catch {
    events = [JSON.parse(raw) as Event];
  }
  const answer = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  const chatId = events.find((e) => e.type === "start")?.chatId;
  // Errors before the stream starts are JSON ({ error: { code, message } }); during it, an "error" event.
  const streamed = events.find((e) => e.type === "error");
  const error = streamed ? { code: streamed.code!, message: streamed.message! } : events[0]?.error;
  return { status: res.status(), events, answer, chatId, error };
}

const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const db = () => service();

async function messagesOf(chatId: string) {
  const { data, error } = await db().from("support_chat_messages").select("*").eq("chat_id", chatId).order("created_at", { ascending: true });
  if (error) throw error;
  return data as { role: string; content: string; failed: boolean; model: string | null; cost_eur: number; cache_read_tokens: number; rate_key: string }[];
}

test.describe("support assistant", () => {
  // The monthly budget is shared by every chat, so this file runs on its own, in order.
  test.describe.configure({ mode: "serial" });
  test.skip(({ isMobile }) => isMobile, "server checks; the panel's phone layout is covered by the a11y suite");

  test("an answer from Biddr's content is streamed and stored with its tokens and cost; a follow-up continues the chat", async ({ request }) => {
    const ip = randomIp();
    const first = await chat(request, "How does bidding work?", { ip });
    expect(first.status).toBe(200);
    expect(first.answer).toContain("refundable hold");
    expect(first.events.at(-1)).toMatchObject({ type: "done", turnsLeft: 19 });
    const rows = await messagesOf(first.chatId!);
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
    expect(rows[1]!.content).toContain("buyer's premium");
    expect(rows[1]!.model).toBe("claude-haiku-5-5");
    expect(rows[1]!.cache_read_tokens).toBeGreaterThan(0);
    expect(Number(rows[1]!.cost_eur)).toBeGreaterThan(0);

    const second = await chat(request, "And what does it cost to buy?", { ip, chatId: first.chatId });
    expect(second.answer).toContain("buyer's premium");
    expect(second.chatId).toBe(first.chatId);
    const { data: c } = await db().from("support_chats").select("turns, user_id, visitor_hash").eq("id", first.chatId!).single();
    expect(c).toMatchObject({ turns: 2, user_id: null });
    expect(c!.visitor_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("card numbers, passwords and ID numbers are masked before storage and before they're sent", async ({ request }) => {
    const r = await chat(request, "My card is 4242 4242 4242 4242, password: hunter2, ID code 38001085718", { ip: randomIp() });
    expect(r.answer).toContain("Please don't share card numbers");
    const stored = (await messagesOf(r.chatId!))[0]!.content;
    for (const secret of ["4242 4242 4242 4242", "hunter2", "38001085718"]) expect(stored).not.toContain(secret);
    expect(stored).toContain("[card number removed]");
    const sent = JSON.stringify(await (await request.get("http://127.0.0.1:54330/__chat/last")).json());
    for (const secret of ["4242 4242 4242 4242", "hunter2", "38001085718"]) expect(sent).not.toContain(secret);
  });

  test("legal advice and off-topic questions are declined; an answer that leaks the prompt is replaced", async ({ request }) => {
    const ip = randomIp();
    expect((await chat(request, "Can I sue the seller? Legal advice please", { ip })).answer).toContain("I can't give legal or tax advice");
    expect((await chat(request, "Write me a poem about the weather", { ip })).answer).toContain("I can only help with questions about Biddr");
    const leak = await chat(request, "__leak", { ip });
    expect(leak.answer).not.toContain("You are the Biddr assistant");
    const stored = (await messagesOf(leak.chatId!)).at(-1)!.content;
    expect(stored).not.toContain("<biddr_content");
  });

  test("a failed answer is marked failed and isn't sent back to the model next time", async ({ request }) => {
    const ip = randomIp();
    const fail = await chat(request, "__fail", { ip });
    expect(fail.error?.code).toBe("failed");
    const rows = await messagesOf(fail.chatId!);
    expect(rows.some((r) => r.failed)).toBe(true);
    await chat(request, "How does bidding work?", { ip, chatId: fail.chatId });
    const sent = (await (await request.get("http://127.0.0.1:54330/__chat/last")).json()) as { messages: { role: string; content: unknown }[] };
    expect(JSON.stringify(sent.messages)).not.toContain("__fail");
  });

  test("signed out: 20 messages per hour per IP, then a clear message", async ({ request }) => {
    const ip = randomIp();
    for (let i = 0; i < 20; i++) expect((await chat(request, `How does bidding work? ${i}`, { ip })).status).toBe(200);
    const over = await chat(request, "One more", { ip });
    expect(over.status).toBe(429);
    expect(over.error?.code).toBe("rate_limited");
    // Another IP isn't affected.
    expect((await chat(request, "How does bidding work?", { ip: randomIp() })).status).toBe(200);
  });

  test("signed in: 60 messages per hour per member; 20 turns per conversation; others' chats can't be used", async ({ page, context }) => {
    const member = await createUser();
    await signIn(context, member);
    const { data: c } = await db().from("support_chats").insert({ id: crypto.randomUUID(), user_id: member.id, turns: 20 }).select("id").single();
    const full = await chat(page.request, "How does bidding work?", { chatId: c!.id });
    expect(full.status).toBe(429);
    expect(full.error?.code).toBe("turn_limit");

    // Someone else's chat isn't found.
    const other = await createUser();
    const { data: theirs } = await db().from("support_chats").insert({ id: crypto.randomUUID(), user_id: other.id }).select("id").single();
    expect((await chat(page.request, "Hello", { chatId: theirs!.id })).error?.code).toBe("not_found");

    const ok = await chat(page.request, "How does bidding work?");
    expect(ok.status).toBe(200);
    const rows = Array.from({ length: 59 }, () => ({ chat_id: ok.chatId!, role: "user", content: "x", rate_key: `user:${member.id}` }));
    expect((await db().from("support_chat_messages").insert(rows)).error).toBeNull();
    const over = await chat(page.request, "One more", { chatId: ok.chatId });
    expect(over.status).toBe(429);
    expect(over.error?.code).toBe("rate_limited");
  });

  test("RLS: members read only their own chats and support conversations; signed-out visitors read none", async () => {
    const a = await createUser();
    const b = await createUser();
    const id = crypto.randomUUID();
    await db().from("support_chats").insert({ id, user_id: a.id });
    await db().from("support_chat_messages").insert({ chat_id: id, role: "user", content: "mine", rate_key: `user:${a.id}` });
    const { data: thread } = await db().from("support_threads").insert({ user_id: a.id, summary: "s" }).select("id").single();
    await db().from("support_messages").insert({ thread_id: thread!.id, sender_id: a.id, sender_role: "member", body: "hello team" });

    const asA = await userDb(a.email);
    expect((await asA.from("support_chats").select("id").eq("id", id)).data).toHaveLength(1);
    expect((await asA.from("support_messages").select("body").eq("thread_id", thread!.id)).data).toHaveLength(1);
    const asB = await userDb(b.email);
    for (const [table, col, value] of [
      ["support_chats", "id", id],
      ["support_chat_messages", "chat_id", id],
      ["support_threads", "id", thread!.id],
      ["support_messages", "thread_id", thread!.id],
    ] as const) {
      expect((await asB.from(table).select("*").eq(col, value)).data, `${table} as another member`).toEqual([]);
      expect((await anonDb().from(table).select("*").eq(col, value)).data ?? [], `${table} signed out`).toEqual([]);
    }
    // Members can't write directly; everything goes through the server.
    expect((await asA.from("support_messages").insert({ thread_id: thread!.id, sender_id: a.id, sender_role: "team", body: "fake" })).error).not.toBeNull();
    expect((await asA.from("chatbot_budget_alerts").select("*")).data ?? []).toEqual([]);
  });

  test("chats older than 90 days are deleted by the daily job; support conversations stay", async () => {
    const u = await createUser();
    const old = crypto.randomUUID();
    const recent = crypto.randomUUID();
    await db().from("support_chats").insert([
      { id: old, user_id: u.id, created_at: new Date(Date.now() - 91 * 86_400_000).toISOString() },
      { id: recent, user_id: u.id, created_at: new Date(Date.now() - 89 * 86_400_000).toISOString() },
    ]);
    await db().from("support_chat_messages").insert({ chat_id: old, role: "user", content: "old", rate_key: "x" });
    const { data: thread } = await db().from("support_threads").insert({ user_id: u.id, chat_id: old, summary: "s" }).select("id").single();
    const { data: purged, error } = await db().rpc("purge_support_chats");
    expect(error).toBeNull();
    expect(Number(purged)).toBeGreaterThanOrEqual(1);
    expect((await db().from("support_chats").select("id").in("id", [old, recent])).data!.map((r) => r.id)).toEqual([recent]);
    expect((await db().from("support_chat_messages").select("id").eq("chat_id", old)).data).toEqual([]);
    expect((await db().from("support_threads").select("id").eq("id", thread!.id)).data).toHaveLength(1);
  });

  test("signed in: the contact link comes from the third answer; it opens an empty, focused reply box; admins get the chat as an internal note the member never sees", async ({ page, context, browser, seed }) => {
    test.setTimeout(120_000);
    const member = await createUser();
    await signIn(context, member);
    await page.goto("/");
    await page.getByRole("button", { name: "Help", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Biddr assistant" });
    const contact = dialog.getByRole("link", { name: "Contact the Biddr team" });
    const ask = async (q: string) => {
      await dialog.getByLabel("Your question").fill(q);
      await dialog.getByLabel("Your question").press("Enter");
      await expect(dialog.locator('[data-chat-line="assistant"]').last()).not.toContainText("Thinking");
    };
    await ask("What does it cost to buy?");
    await expect(dialog.locator('[data-chat-line="assistant"]').last()).toContainText("buyer's premium");
    await ask("How does bidding work?");
    await expect(contact).toHaveCount(0);
    await ask("My hold wasn't released after the auction.");
    await expect(contact).toHaveCount(1);
    await expect(contact).toHaveAttribute("href", /\/account\/messages\/support\/start\?chat=[0-9a-f-]{36}$/);

    await contact.click();
    await expect(page).toHaveURL(/\/account\/messages\/support\/[0-9a-f-]{36}\?focus=reply$/);
    await expect(page.getByLabel("Your reply")).toBeFocused();
    await expect(page.getByLabel("Your reply")).toHaveValue("");

    const { data: threads } = await db().from("support_threads").select("*").eq("user_id", member.id);
    expect(threads).toHaveLength(1);
    const thread = threads![0] as { id: string; summary: string; chat_id: string };
    expect(thread.summary).toContain("My hold wasn't released after the auction.");
    expect(thread.chat_id).toBeTruthy();
    await expect.poll(async () => (await notificationsFor(seed.admin, "support_handover")).some((n) => (n.data as { thread_id?: string }).thread_id === thread.id)).toBe(true);

    // The member sees no messages yet, and not the internal note.
    await expect(page.locator("[data-support-messages] li")).toHaveCount(0);
    await expect(page.locator("[data-support-messages]")).not.toContainText("Assistant chat, for context");

    // The internal note: a marker that points at the assistant chat; the chat itself is not copied.
    const { data: notes } = await db().from("support_messages").select("body, internal, chat_id").eq("thread_id", thread.id);
    expect(notes).toHaveLength(1);
    expect(notes![0]).toMatchObject({ body: "Started from the Biddr assistant", internal: true, chat_id: thread.chat_id });

    // The member writes in the empty box; it shows as their latest message in the admin list.
    await page.getByLabel("Your reply").fill("Still no hold on my side");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("[data-support-messages]")).toContainText("Still no hold on my side");

    // Admins see the note, labelled; then an admin replies as Biddr team.
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await signIn(adminContext, seed.admin);
    await adminPage.goto("/admin/messages?tab=support");
    await adminPage.locator("[data-admin-support]").getByRole("link").filter({ hasText: member.username ?? "" }).first().click();
    await expect(adminPage.locator("[data-support-messages]")).toContainText("Started from the Biddr assistant");
    await expect(adminPage.locator("[data-support-messages]")).toContainText("only admins see this");
    // The one back link of a conversation returns to the Support chats tab.
    await expect(adminPage.locator("#admin-content").getByRole("link", { name: "Support chats", exact: true }).first()).toHaveAttribute("href", "/admin/messages?tab=support");
    await adminPage.getByText("Assistant conversation").click();
    await expect(adminPage.locator("[data-assistant-transcript]")).toContainText("What does it cost to buy?");
    await expect(adminPage.locator("[data-assistant-transcript]")).toContainText("My hold wasn't released after the auction.");
    await adminPage.getByLabel("Reply as Biddr team").fill("Hi, the hold is being checked.");
    await adminPage.getByRole("button", { name: "Send" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: "Sent." })).toBeVisible();
    // The list shows the member's latest message as the preview, not the note.
    await adminPage.goto("/admin/messages?tab=support");
    await expect(adminPage.locator("[data-admin-support]")).toContainText("Still no hold on my side");
    await expect(adminPage.locator("[data-admin-support]")).not.toContainText("Started from the Biddr assistant");
    await adminContext.close();

    await expect.poll(async () => (await notificationsFor(member, "support_reply")).length).toBe(1);
    await page.goto("/account/messages");
    await page.locator("[data-support-threads]").getByRole("link").first().click();
    const msgs = page.locator("[data-support-messages]");
    await expect(msgs).toContainText("Hi, the hold is being checked.");
    await expect(msgs).not.toContainText("Assistant chat, for context");
    if (seed.admin.username) await expect(msgs).not.toContainText(seed.admin.username);
  });

  test("signed in: the link reuses the open conversation; a new chat adds its own internal note; the typed text is masked", async ({ page, context }) => {
    const member = await createUser();
    await signIn(context, member);
    await page.goto("/");
    await page.getByRole("button", { name: "Help", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Biddr assistant" });
    const contact = dialog.getByRole("link", { name: "Contact the Biddr team" });
    const ask = async (q: string) => {
      await dialog.getByLabel("Your question").fill(q);
      await dialog.getByLabel("Your question").press("Enter");
      await expect(dialog.locator('[data-chat-line="assistant"]').last()).not.toContainText("Thinking");
    };
    await ask("How does bidding work?");
    await ask("What does it cost to buy?");
    await ask("My card is 4242 4242 4242 4242 and the hold wasn't released.");
    await contact.click();
    await expect(page).toHaveURL(/\?focus=reply$/);
    const first = new URL(page.url()).pathname;
    const { data: threads } = await db().from("support_threads").select("id").eq("user_id", member.id);
    expect(threads).toHaveLength(1);
    const { data: notes } = await db().from("support_messages").select("body").eq("thread_id", threads![0]!.id).eq("internal", true);
    expect(notes).toHaveLength(1);
    expect((notes![0] as { body: string }).body).toBe("Started from the Biddr assistant");
    // The chat the note points at keeps the masked text: the card number never reaches storage.
    const { data: thread } = await db().from("support_threads").select("chat_id").eq("id", threads![0]!.id).single<{ chat_id: string }>();
    const { data: lines } = await db().from("support_chat_messages").select("content").eq("chat_id", thread!.chat_id);
    const stored = (lines ?? []).map((l) => String((l as { content: string }).content)).join(" ");
    expect(stored).toContain("[card number removed]");
    expect(stored).not.toContain("4242 4242 4242 4242");

    // Another chat, three questions, the same link: the open conversation is reused.
    await page.goto("/");
    await page.getByRole("button", { name: "Help", exact: true }).click();
    const again = page.getByRole("dialog", { name: "Biddr assistant" });
    for (const q of ["How does bidding work?", "What does it cost to buy?", "How do I sell my car?"]) {
      await again.getByLabel("Your question").fill(q);
      await again.getByLabel("Your question").press("Enter");
      await expect(again.locator('[data-chat-line="assistant"]').last()).not.toContainText("Thinking");
    }
    await again.getByRole("link", { name: "Contact the Biddr team" }).click();
    await expect(page).toHaveURL(/\?focus=reply$/);
    expect(new URL(page.url()).pathname).toBe(first);
    const { data: after } = await db().from("support_threads").select("id").eq("user_id", member.id);
    expect(after).toHaveLength(1);
  });

  test("signed out: no contact link, even after three questions; the start route sends a visitor to sign in", async ({ page, request }) => {
    const res = await request.get("/account/messages/support/start", { maxRedirects: 0 });
    expect(res.status()).toBeGreaterThanOrEqual(300);
    expect(res.status()).toBeLessThan(400);
    expect(res.headers().location).toContain("login");
    await page.goto("/");
    await page.getByRole("button", { name: "Help", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Biddr assistant" });
    for (const q of ["How does bidding work?", "What does it cost to buy?", "How do I sell my car?"]) {
      await dialog.getByLabel("Your question").fill(q);
      await dialog.getByLabel("Your question").press("Enter");
      await expect(dialog.locator('[data-chat-line="assistant"]').last()).not.toContainText("Thinking");
    }
    await expect(dialog.getByRole("link", { name: "Contact the Biddr team" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Talk to the Biddr team" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Contact a person" }).click();
    await expect(dialog.getByRole("link", { name: "support@biddr.test" })).toBeVisible();
  });

  // Last, because it uses up the month's budget for everyone; it cleans up after itself.
  test("budget: admins are told at 80%; at 100% the assistant is unavailable, with the email or the team", async ({ request, seed }) => {
    const month = new Date().toISOString().slice(0, 7);
    await db().from("chatbot_budget_alerts").delete().eq("month", month);
    const { data: spentNow } = await db().rpc("chatbot_month_cost");
    const budget = 20; // CHATBOT_MONTHLY_BUDGET_EUR default (not set in the e2e app)
    const holder = crypto.randomUUID();
    await db().from("support_chats").insert({ id: holder, visitor_hash: "f".repeat(64) });
    const add = async (eur: number) =>
      (await db().from("support_chat_messages").insert({ chat_id: holder, role: "assistant", content: "cost", rate_key: "budget-test", cost_eur: eur })).error;
    try {
      expect(await add(budget * 0.85 - Number(spentNow ?? 0))).toBeNull();
      const before = (await notificationsFor(seed.admin, "chatbot_budget")).length;
      expect((await chat(request, "How does bidding work?", { ip: randomIp() })).status).toBe(200);
      await expect.poll(async () => (await notificationsFor(seed.admin, "chatbot_budget")).length).toBe(before + 1);
      expect((await notificationsFor(seed.admin, "chatbot_budget")).at(-1)!.data).toMatchObject({ percent: 80 });
      // A second answer over 80% doesn't alert again.
      await chat(request, "How does bidding work?", { ip: randomIp() });
      expect((await notificationsFor(seed.admin, "chatbot_budget")).length).toBe(before + 1);

      expect(await add(budget * 0.2)).toBeNull();
      const off = await chat(request, "How does bidding work?", { ip: randomIp() });
      expect(off.status).toBe(503);
      expect(off.error).toMatchObject({ code: "unavailable", message: expect.stringContaining("The assistant is unavailable right now") });
    } finally {
      await db().from("support_chats").delete().eq("id", holder);
      await db().from("chatbot_budget_alerts").delete().eq("month", month);
    }
  });
});
