-- =============================================================================
-- First publication of the Terms and Conditions, Bidding Terms and Privacy Policy
-- (the texts are on the website: content/legal). They apply from now: the site has no
-- real members yet, so no notice period. Idempotent: a document that already has a
-- published row is left alone. Drops nothing.
-- =============================================================================
insert into public.legal_documents (doc, published_at, effective_at)
select d, now(), now()
  from unnest(array['terms', 'bidding', 'privacy']) as d
 where not exists (select 1 from public.legal_documents l where l.doc = d);
