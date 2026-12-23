-- =============================================================================
-- STAGING ONLY. NEVER RUN THIS ON THE PRODUCTION DATABASE.
-- Test data for the staging site (DECISIONS.md point 33): gives the test user "jaak" one live auction sold as a
-- business. Run it yourself in the staging Supabase project's SQL Editor (the whole file), after the migrations.
-- No app code is changed. The demo auctions themselves are made by the admin's "Demo data" panel (staging only),
-- because they need real sign-in users and photo files that plain SQL can't create.
--
-- * Uses jaak's business profile if he has one (as it is); otherwise creates a clearly fictional one
--   ("Jaak Restorations OÜ (test)", registry code 00000000). Either way it is set to "Checked by Biddr"
--   (by the first admin) and logged in admin_actions with the reason "Test data".
-- * Does not touch jaak's identity verification (the last select shows it).
-- * One listing, found by its fixed test VIN, so running the script twice updates the same listing instead of
--   creating a second one. A listing that already has bids keeps its schedule, status and bids.
-- * Photos are not uploaded: the listing reuses the photo URLs of existing demo auctions (Admin -> Demo data).
--   If the demo data is reset later, its photos are deleted and this listing's photos break; run this script
--   again after loading demo data again.
-- * Undo: the block at the bottom of this file (commented out; copy it into the SQL Editor on its own).
-- =============================================================================

-- Safety guard: stops if this database's scheduled jobs point at the live site.
do $$
declare v_url text;
begin
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'biddr_site_url' limit 1;
  exception when others then
    v_url := null;
  end;
  if v_url is not null and rtrim(lower(v_url), '/') in ('https://biddr.org', 'https://www.biddr.org') then
    raise exception 'This looks like the PRODUCTION database (biddr_site_url is %). seed-staging.sql is for staging only.', v_url;
  end if;
end $$;

do $$
declare
  c_vin        constant text := 'WP0ZZZ98ZHS900001';
  c_company    constant text := 'Jaak Restorations OÜ (test)';
  c_registry   constant text := '00000000';
  v_user       uuid;
  v_username   text;
  v_country    text;
  v_phone      text;
  v_email      text;
  v_admin      uuid;
  v_bp         public.business_profiles%rowtype;
  v_bp_created boolean := false;
  v_city       text;
  v_auction    uuid;
  v_run        uuid := gen_random_uuid();
  v_ends       timestamptz;
  v_exterior   jsonb;
  v_interior   jsonb;
  v_mech       jsonb;
  v_before     jsonb;
  v_demo       record;
begin
  -- 1. The user -------------------------------------------------------------
  select p.id, p.username, p.country::text, nullif(btrim(p.phone), '')
    into v_user, v_username, v_country, v_phone
    from public.profiles p
   where lower(p.username) = 'jaak'
   limit 1;
  if v_user is null then
    raise exception 'User "jaak" not found: no profile has the username jaak (case-insensitive). Nothing was changed.';
  end if;
  select u.email into v_email from auth.users u where u.id = v_user;

  select id into v_admin from public.profiles where role = 'admin' order by created_at limit 1;
  if v_admin is null then
    raise exception 'No admin user found (profiles.role = ''admin''): needed as the one who "checked" the business profile. Nothing was changed.';
  end if;

  if v_country is null then
    v_country := 'EE';
    raise notice 'jaak has no country in his profile: using EE (Tallinn).';
  end if;
  v_city := case v_country when 'LV' then 'Riga' when 'LT' then 'Vilnius' else 'Tallinn' end;

  -- 2. Photos: reuse existing demo photo URLs (no uploads) -------------------
  select a.gallery_urls into v_demo
    from public.auctions a
   where a.is_demo and jsonb_array_length(coalesce(a.gallery_urls -> 'exterior', '[]'::jsonb)) > 0
   order by (a.make = 'Porsche') desc, a.created_at
   limit 1;
  if v_demo.gallery_urls is null then
    raise exception 'No demo auction with photos found. Load the demo data first (Admin -> Demo data), then run this script again. Nothing was changed.';
  end if;
  v_exterior := v_demo.gallery_urls -> 'exterior';
  v_interior := coalesce(v_demo.gallery_urls -> 'interior', '[]'::jsonb);
  v_mech     := coalesce(v_demo.gallery_urls -> 'mechanical', '[]'::jsonb);
  select a.before_photos_urls into v_before
    from public.auctions a
   where a.is_demo and jsonb_array_length(a.before_photos_urls) >= 2
   order by a.created_at
   limit 1;
  if v_before is null then
    raise exception 'No demo auction with "before repair" photos found (an accident-repaired listing needs them). Load the demo data first (Admin -> Demo data). Nothing was changed.';
  end if;

  -- 3. Business profile ------------------------------------------------------
  select * into v_bp from public.business_profiles where user_id = v_user;
  if not found then
    insert into public.business_profiles (
      user_id, company_name, registry_code, country, address, email, phone,
      eu_law_confirmed_at, consumer_notice_confirmed_at, status
    ) values (
      v_user, c_company, c_registry, v_country, 'Test address',
      coalesce(v_email, 'jaak@example.com'),
      coalesce(v_phone, '+37250000000'),
      now(), now(), 'not_checked'
    )
    returning * into v_bp;
    v_bp_created := true;
    if v_email is null then raise notice 'jaak has no account email: used jaak@example.com.'; end if;
    if v_phone is null then raise notice 'jaak has no phone in his profile: used +37250000000.'; end if;
  end if;

  if v_bp.status <> 'checked' then
    update public.business_profiles
       set status = 'checked', status_reason = null, checked_at = now(), checked_by = v_admin,
           checklist = '{"exists": true, "authorised": true}'::jsonb, updated_at = now()
     where user_id = v_user
    returning * into v_bp;
    insert into public.admin_actions (admin_id, auction_id, action, details)
    values (v_admin, null, 'business.checked',
            jsonb_build_object('user_id', v_user, 'company_name', v_bp.company_name, 'reason', 'Test data'));
  end if;

  -- 4. The auction (found by the fixed test VIN) -----------------------------
  -- Ends in 5 days at 20:00 Tallinn time.
  v_ends := (((now() at time zone 'Europe/Tallinn')::date + 5) + time '20:00') at time zone 'Europe/Tallinn';

  select id into v_auction from public.auctions where vin = c_vin limit 1;
  if v_auction is null then
    v_auction := gen_random_uuid();
    insert into public.auctions (
      id, seller_id, title, make, model, variant, year, vin, mileage_km, engine, transmission, drivetrain,
      exterior_color, interior_color, body_style, location_city, location_country,
      condition_type, damage_history_summary,
      seller_type, dealer_name, dealer_registry_code, vat_treatment,
      registration_country, is_registered, owner_count,
      highlights, equipment, modifications, no_modifications, known_flaws, no_known_flaws,
      service_history, items_included, seller_notes,
      gallery_urls, before_photos_urls,
      starting_bid, min_bid_increment, has_reserve, reserve_met, current_bid, bid_count,
      starts_at, ends_at, status, is_demo
    ) values (
      v_auction, v_user, '2017 Porsche 718 Cayman S', 'Porsche', '718 Cayman', 'S', 2017, c_vin, 58400,
      '2.5 flat-4 turbo, 350 hp', '7-speed PDK', 'RWD',
      'GT Silver Metallic', 'Black leather', 'coupe', v_city, v_country::public.baltic_country,
      'restored_accident',
      'Front-left impact in 2022 at low speed. Left front wing, bumper cover and headlight replaced, the left front corner repainted and the front crash bar checked at our workshop. No structural damage; the frame was measured before and after the repair and was within tolerance. Airbags did not deploy.',
      'dealer', v_bp.company_name, v_bp.registry_code, 'margin_scheme',
      v_country, true, 3,
      '["Sport Chrono package and sports exhaust", "PDK serviced in 2024", "Full repair documentation with before and after photos", "Frame measured before and after the repair", "Two new front Michelin Pilot Sport 4S"]'::jsonb,
      '["Sport Chrono package", "PASM sport suspension", "Sports exhaust", "19-inch Carrera S wheels", "Porsche Communication Management with navigation", "Bi-xenon headlights with PDLS", "Heated sports seats", "Park assist, front and rear"]'::jsonb,
      '[]'::jsonb, true,
      '["Light orange peel on the repainted left front wing", "Small stone chips on the front bumper cover", "Driver seat bolster shows normal wear"]'::jsonb, false,
      '[{"date":"2018-06","mileage_km":11800,"description":"Oil service and inspection","workshop":"Porsche Centre Tallinn"},{"date":"2019-07","mileage_km":22600,"description":"Oil service, brake fluid, cabin filter","workshop":"Porsche Centre Tallinn"},{"date":"2021-05","mileage_km":36900,"description":"Oil service and inspection","workshop":"Porsche Centre Tallinn"},{"date":"2022-09","mileage_km":44100,"description":"Accident repair: left front corner, wing, bumper cover and headlight, frame measured","workshop":"Jaak Restorations"},{"date":"2024-04","mileage_km":53200,"description":"PDK fluid and filter change, oil service","workshop":"Jaak Restorations"},{"date":"2025-10","mileage_km":57800,"description":"Oil service, brake fluid","workshop":"Jaak Restorations"}]'::jsonb,
      '["Two keys", "Service book and repair documentation", "Porsche car cover", "Original Porsche floor mats"]'::jsonb,
      'Restored and sold by our workshop. The repair file with before and after photos and the frame measurement printouts goes with the car. Viewing in ' || v_city || ' by appointment before the auction ends. Test listing.',
      jsonb_build_object('exterior', v_exterior, 'interior', v_interior, 'mechanical', v_mech), v_before,
      38000, 250, true, false, null, 0,
      now(), v_ends, 'live', false
    );
  else
    -- Update the same listing; keep schedule, status and bids once it has bids.
    update public.auctions a set
      seller_id = v_user, title = '2017 Porsche 718 Cayman S', make = 'Porsche', model = '718 Cayman', variant = 'S', year = 2017,
      mileage_km = 58400, engine = '2.5 flat-4 turbo, 350 hp', transmission = '7-speed PDK', drivetrain = 'RWD',
      exterior_color = 'GT Silver Metallic', interior_color = 'Black leather', body_style = 'coupe',
      location_city = v_city, location_country = v_country::public.baltic_country,
      condition_type = 'restored_accident',
      damage_history_summary = 'Front-left impact in 2022 at low speed. Left front wing, bumper cover and headlight replaced, the left front corner repainted and the front crash bar checked at our workshop. No structural damage; the frame was measured before and after the repair and was within tolerance. Airbags did not deploy.',
      seller_type = 'dealer', dealer_name = v_bp.company_name, dealer_registry_code = v_bp.registry_code, vat_treatment = 'margin_scheme',
      registration_country = v_country, is_registered = true, owner_count = 3,
      highlights = '["Sport Chrono package and sports exhaust", "PDK serviced in 2024", "Full repair documentation with before and after photos", "Frame measured before and after the repair", "Two new front Michelin Pilot Sport 4S"]'::jsonb,
      equipment = '["Sport Chrono package", "PASM sport suspension", "Sports exhaust", "19-inch Carrera S wheels", "Porsche Communication Management with navigation", "Bi-xenon headlights with PDLS", "Heated sports seats", "Park assist, front and rear"]'::jsonb,
      modifications = '[]'::jsonb, no_modifications = true,
      known_flaws = '["Light orange peel on the repainted left front wing", "Small stone chips on the front bumper cover", "Driver seat bolster shows normal wear"]'::jsonb, no_known_flaws = false,
      service_history = '[{"date":"2018-06","mileage_km":11800,"description":"Oil service and inspection","workshop":"Porsche Centre Tallinn"},{"date":"2019-07","mileage_km":22600,"description":"Oil service, brake fluid, cabin filter","workshop":"Porsche Centre Tallinn"},{"date":"2021-05","mileage_km":36900,"description":"Oil service and inspection","workshop":"Porsche Centre Tallinn"},{"date":"2022-09","mileage_km":44100,"description":"Accident repair: left front corner, wing, bumper cover and headlight, frame measured","workshop":"Jaak Restorations"},{"date":"2024-04","mileage_km":53200,"description":"PDK fluid and filter change, oil service","workshop":"Jaak Restorations"},{"date":"2025-10","mileage_km":57800,"description":"Oil service, brake fluid","workshop":"Jaak Restorations"}]'::jsonb,
      items_included = '["Two keys", "Service book and repair documentation", "Porsche car cover", "Original Porsche floor mats"]'::jsonb,
      seller_notes = 'Restored and sold by our workshop. The repair file with before and after photos and the frame measurement printouts goes with the car. Viewing in ' || v_city || ' by appointment before the auction ends. Test listing.',
      gallery_urls = jsonb_build_object('exterior', v_exterior, 'interior', v_interior, 'mechanical', v_mech),
      before_photos_urls = v_before,
      starting_bid = 38000, min_bid_increment = 250, has_reserve = true,
      is_demo = false,
      starts_at = case when a.bid_count = 0 then now() else a.starts_at end,
      ends_at   = case when a.bid_count = 0 then v_ends else a.ends_at end,
      status    = case when a.bid_count = 0 then 'live'::public.auction_status else a.status end
    where a.id = v_auction;
  end if;

  -- Private data: the reserve and the admin note.
  insert into public.auction_private (auction_id, reserve_price, requested_reserve, admin_notes, dealer_inspection_provided)
  values (v_auction, 44000, 44000, 'Test data', false)
  on conflict (auction_id) do update
    set reserve_price = excluded.reserve_price, requested_reserve = excluded.requested_reserve,
        admin_notes = excluded.admin_notes, dealer_inspection_provided = false;

  -- 5. Listing checks: passed, with an admin note "Test data" ----------------
  insert into public.listing_verifications (
    auction_id, seller_id, outcome, outcome_reasons, checked_at, run_count, red_count,
    on_hold, needs_admin, waiting_for_identity, content_approved_at, content_approved_by
  ) values (v_auction, v_user, 'green', '{}', now(), 1, 0, false, false, false, now(), v_admin)
  on conflict (auction_id) do update
    set outcome = 'green', outcome_reasons = '{}', checked_at = now(), run_count = greatest(public.listing_verifications.run_count, 1),
        red_count = 0, on_hold = false, needs_admin = false, waiting_for_identity = false,
        content_approved_at = now(), content_approved_by = v_admin;

  delete from public.listing_checks where auction_id = v_auction;
  insert into public.listing_checks (auction_id, run_id, check_name, status, hard, confidence, reason)
  select v_auction, v_run, n, 'pass', false, 'high', 'Test data'
    from unnest(array['code', 'vin', 'mileage', 'owner', 'appearance', 'images']) as n;

  raise notice 'Done: auction % (%).', v_auction, '/auctions/' || v_auction;
end $$;

-- Result ---------------------------------------------------------------------
select p.username                                  as jaak_username,
       p.identity_status                           as jaak_identity_status,
       b.status                                    as business_profile_status,
       b.company_name                              as company,
       a.id                                        as auction_id,
       a.title                                     as title,
       a.status                                    as auction_status,
       a.ends_at                                   as ends_at,
       '/auctions/' || a.id                        as url_path
  from public.auctions a
  join public.profiles p on p.id = a.seller_id
  left join public.business_profiles b on b.user_id = a.seller_id
 where a.vin = 'WP0ZZZ98ZHS900001';


-- =============================================================================
-- UNDO (not run with the file: select the lines below, remove the leading "-- " and run them on their own)
-- =============================================================================
-- -- Undo for jaak-business-listing.sql: deletes the test auction (its private data, checks
-- -- and verification go with it) and, only if it is still the fictional test profile the
-- -- script creates (company "Jaak Restorations OÜ (test)", registry code 00000000), jaak's
-- -- business profile. A business profile jaak had before is never touched. The audit rows
-- -- in admin_actions stay. Photos were reused from demo auctions and are not deleted.
-- delete from public.auctions where vin = 'WP0ZZZ98ZHS900001' and is_demo = false;
--
-- delete from public.business_profiles b
--  using public.profiles p
--  where p.id = b.user_id
--    and lower(p.username) = 'jaak'
--    and b.company_name = 'Jaak Restorations OÜ (test)'
--    and b.registry_code = '00000000';
--
-- select (select count(*) from public.auctions where vin = 'WP0ZZZ98ZHS900001') as test_auctions_left;
