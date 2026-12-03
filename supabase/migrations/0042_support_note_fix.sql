-- =============================================================================
-- 0042: the admin note on conversations started from the assistant (after 0041).
--
-- - support_messages.chat_id: the assistant chat an internal note came from. Admins read the
--   chat's questions and answers from it (kept 90 days, then purged with the chat: the link
--   is then set to null and the note says the conversation is no longer available).
-- - The note's text is "Started from the Biddr assistant". Earlier notes held a copy of the
--   chat or "The member asked to talk to the Biddr team…": they're rewritten to the new text,
--   and an earlier note gets the chat of its conversation when that conversation has one.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.support_messages add column if not exists chat_id uuid references public.support_chats (id) on delete set null;

update public.support_messages
set body = 'Started from the Biddr assistant'
where internal
  and (
    body like 'Assistant chat, for context%'
    or body like 'The member asked to talk to the Biddr team from the assistant%'
    or body like 'The member asked for the Biddr team from the assistant%'
  )
  and body <> 'Started from the Biddr assistant';

update public.support_messages m
set chat_id = t.chat_id
from public.support_threads t
where m.thread_id = t.id
  and m.internal
  and m.chat_id is null
  and t.chat_id is not null;
