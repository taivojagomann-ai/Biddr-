-- =============================================================================
-- 0041: internal notes in support conversations (chatbot contact link).
--
-- A member who asks for the Biddr team from the assistant gets a support conversation.
-- The assistant chat is attached to it as an internal note (support_messages.internal),
-- so the admins have the context. Members must never see those notes: the member read
-- policy from 0040 is replaced with one that excludes them. Admins read through the service
-- role and see everything.
--
-- Idempotent: safe to run more than once. Nothing is dropped except the 0040 member read
-- policy, which is recreated without the internal rows.
-- =============================================================================

alter table public.support_messages add column if not exists internal boolean not null default false;

drop policy if exists "members read their own support messages" on public.support_messages;
create policy "members read their own support messages" on public.support_messages
  for select to authenticated
  using (
    not internal
    and exists (select 1 from public.support_threads t where t.id = thread_id and t.user_id = auth.uid())
  );
