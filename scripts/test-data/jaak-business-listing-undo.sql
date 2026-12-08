-- Undo for jaak-business-listing.sql: deletes the test auction (its private data, checks
-- and verification go with it) and, only if it is still the fictional test profile the
-- script creates (company "Jaak Restorations OÜ (test)", registry code 00000000), jaak's
-- business profile. A business profile jaak had before is never touched. The audit rows
-- in admin_actions stay. Photos were reused from demo auctions and are not deleted.
delete from public.auctions where vin = 'WP0ZZZ98ZHS900001' and is_demo = false;

delete from public.business_profiles b
 using public.profiles p
 where p.id = b.user_id
   and lower(p.username) = 'jaak'
   and b.company_name = 'Jaak Restorations OÜ (test)'
   and b.registry_code = '00000000';

select (select count(*) from public.auctions where vin = 'WP0ZZZ98ZHS900001') as test_auctions_left;
