-- Admin search (the search field in the admin top bar): members by username, name or email.
-- The email lives in auth.users, which the service role can read but PostgREST cannot filter,
-- so the match runs here. Service role only; the app calls it after checking the caller is an admin.
create or replace function public.admin_search_users(p_query text, p_limit integer default 6)
returns table (id uuid, username text, full_name text, email text)
language sql
stable
security definer
set search_path = public, auth
as $$
  select p.id, p.username, p.full_name, u.email::text
  from public.profiles p
  join auth.users u on u.id = p.id
  where length(trim(p_query)) >= 2
    and (
      p.username ilike '%' || trim(p_query) || '%'
      or p.full_name ilike '%' || trim(p_query) || '%'
      or u.email ilike '%' || trim(p_query) || '%'
    )
  order by (lower(p.username) = lower(trim(p_query)) or lower(u.email) = lower(trim(p_query))) desc, p.username nulls last
  limit greatest(1, least(coalesce(p_limit, 6), 20));
$$;

revoke all on function public.admin_search_users(text, integer) from public, anon, authenticated;
grant execute on function public.admin_search_users(text, integer) to service_role;
