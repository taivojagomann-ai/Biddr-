-- 0059: an optional second listing video, "Repair video" (YouTube or Vimeo link, validated in the app like video_url).
-- Shown with the cold start video in the gallery's Video tab. Public, like video_url; written by the server with the
-- other listing columns. Idempotent; nothing is dropped.

alter table public.auctions add column if not exists repair_video_url text;

-- The sell form inserts with the member's own session (column grants apply), so the new column needs the same grants as
-- video_url (0001). The seller's edit while the listing is in review goes through the same grant.
grant insert (repair_video_url) on public.auctions to authenticated;
grant update (repair_video_url) on public.auctions to authenticated;
