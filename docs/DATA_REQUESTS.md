# Data requests (Privacy Policy section 8)

Members can ask for a copy of their data, a correction or a deletion. Deletion is self-service (Profile → Close your account). Everything else arrives at privacy@biddr.org and is answered by hand within **one month**.

## Copy of data (access and portability)

1. **Verify identity.** Reply only to the email address registered on the account (the address the member signs in with). If the request comes from another address, ask them to send it from the registered one. Never send data to a new address.
2. **Collect the data.** In the Supabase SQL editor (service role), replace `:uid` with the member's profile id:

| Data | Query |
|---|---|
| Profile | `select id, full_name, username, country, phone, created_at, identity_status, identity_verified_name from profiles where id = :uid;` |
| Business profile | `select * from business_profiles where user_id = :uid;` |
| Listings | `select * from auctions where seller_id = :uid;` |
| Bids | `select auction_id, amount, created_at from bids where bidder_id = :uid;` and `select * from voided_bids where bidder_id = :uid;` |
| Buyer-fee payments | `select * from buyer_payments where winner_id = :uid or seller_id = :uid;` |
| Invoices and receipts | `select * from invoices where buyer_id = :uid;` (also `seller_id` if the table has it), and the receipts of their payments: `select * from receipts where buyer_payment_id in (select id from buyer_payments where winner_id = :uid or seller_id = :uid);` |
| Cancellation cases | `select * from cancellation_cases where seller_id = :uid;` |
| Messages | `select m.* from messages m join conversations c on c.id = m.conversation_id where c.buyer_id = :uid or c.seller_id = :uid;` |
| Watchlist | `select * from watchlist where user_id = :uid;` |
| Notifications | `select * from notifications where user_id = :uid;` |
| Support chats | `select * from support_chats where user_id = :uid;` and `select * from support_threads where user_id = :uid;` |
| Legal acceptances | `select * from legal_acceptances where user_id = :uid;` |
| Listing reports they made | `select * from listing_reports where reporter_id = :uid;` |

   Files (photos, reports, verification uploads) are in the storage buckets under `<user id>/`. Leave out other people's personal data (the other party's name and phone in messages and payments).
3. **Send** the result as a file attachment (JSON or CSV) to the registered address.
4. **Log** the request: date received, date answered, who handled it, what was sent. Keep the log without the data itself.

## Correction

Name, country, phone and username are editable by the member on Profile. Anything else: change it by hand after verifying identity, and log it.

## Deletion

Self-service: Profile → Close your account (`DECISIONS.md` 27). If the member can't close it because of an open obligation, tell them which one and when it ends. For other deletion requests, answer within the month with what is kept and why (invoices and receipts 7 years, cancellation cases, bids and ended listings anonymously, listings rejected for suspected fraud 12 months).
