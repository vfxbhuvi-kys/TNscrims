# TNscrims

A responsive esports scrim and tournament booking site for PUBG Mobile and Free Fire. The website uses Supabase Authentication, Postgres, and private and public Supabase Storage buckets; database and file access are protected with Row Level Security and narrowly scoped RPC functions.

## Features

- Email/password registration and login with persistent Supabase sessions.
- Supabase sessions persist across page reloads, with a top-right profile menu for account details, bookings, host dashboard, and sign out.
- Host and event discovery, numbered slot booking, and account booking history.
- Host applications and owner review. Applicants can optionally include WhatsApp, YouTube, and Instagram contact details; channel links remain private to the applicant and owner.
- Approved hosts can publish scrims and tournaments, set each event's slot capacity, and add a public host logo and organization description.
- Tournament listings include the main, invited-slots, and rules posters. Booked public slots show the booker's display name and team name, never their email address.
- Admins upload payment QR images for paid scrims and tournaments; confirmed players can see them in My Bookings. Players submit a contact phone number and payment-proof screenshot for paid bookings; admins can review the private proof image and manually confirm payment. Free events hide payment details, and room codes appear only when the booking is eligible and within 10 minutes of the start.
- Tournament rules are shown before booking, and players must acknowledge them when rules are present.
- Owners have a separate dashboard to create admin accounts and grant or remove admin access.
- Booking RPC serializes reservations and prevents duplicate bookings and overbooking.

No payment gateway is connected. Payment status is updated manually by admins; bookings do not collect or verify money.

## Supabase setup

The browser client is configured at build time with `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Use a separate nonproduction Supabase project for local and staging builds, and the production project only for production builds. Publishable keys are intended for browser use; never put a `service_role` key in the website or commit one to source control.

1. In the Supabase Dashboard, keep **Authentication → Providers → Email → Confirm email** enabled so users must verify their email address. Configure custom SMTP for production confirmation and password-reset emails. Under **Authentication → URL Configuration**, set the Site URL to your deployed site and add its URL to the redirect allow list.
2. Open **SQL Editor** and run the SQL files in `supabase/migrations` in filename order. This creates the tables, signup profile trigger, RLS policies, and secure database functions. The host-application channel fields are added by `20261202025918_add_host_application_channel_links.sql`. Public host social links and booking-based ratings are added by `20261202061143_host_public_profiles_and_ratings.sql`; apply migrations before deploying a frontend that depends on the new fields or functions.
3. Register the account that should own the site, then promote that account from the SQL Editor. Replace the email with the exact owner email:

   ```sql
   update public.profiles
   set role = 'owner', updated_at = now()
   where email = 'owner@example.com';
   ```

4. Deploy the `create-admin` Supabase Edge Function. Configure its server-side environment with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` using Supabase Function Secrets; never put the service-role key in the frontend or source control. The function verifies the signed-in owner's role before creating an admin account.

   ```powershell
   supabase functions deploy create-admin
   ```

5. Install and build the frontend for the intended environment:

   ```powershell
   npm install
   $env:SUPABASE_URL = 'https://<project-ref>.supabase.co'
   $env:SUPABASE_PUBLISHABLE_KEY = '<publishable-key>'
   npm run build
   ```

6. If deploying with Vercel, add `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` under **Project Settings → Environment Variables** for the Production environment (and Preview/Development when needed). Vercel applies environment-variable changes only to new deployments, so redeploy after adding or changing them. The build now fails explicitly if either variable is missing instead of publishing a frontend that cannot connect to Supabase.
7. Publish the contents of `public/` to your static web host. The build creates `public/js/app.js`; apply the Supabase migrations and deploy the `create-admin` Edge Function before publishing a frontend that depends on those changes. Serve the site over HTTP(S), not `file://`.

Users must register in Supabase. Existing Firebase accounts, passwords, and bookings are not imported or linked; bookings are tied to their Supabase user IDs.

## Database

- `profiles` — account display name, role, and host branding, created by an Auth trigger.
- `host_applications` — player host applications and review status, including private WhatsApp and optional YouTube/Instagram contact links visible only to the applicant and owner.
- `host_public_profiles` — optional YouTube and Instagram links that approved hosts explicitly choose to make public; application links are not copied into this table.
- `host_ratings` and `host_rating_summaries` — one public star rating per player per host, allowed after a confirmed booking for a past, non-cancelled event; reviewer identities are not publicly readable.
- `tournaments` — scrim/tournament details, host branding snapshots, poster paths, status, and capacity.
- `bookings` — confirmed reservations with numbered slots and private player details.
- `tournament_operations` — private payment instructions and QR image paths, readable by staff and bookers of paid tournaments.
- `tournament_room_details` — room IDs and passwords, readable by staff and eligible bookers only from 10 minutes before a scrim starts.
- `event-media` Storage bucket — public event and host images; only approved hosts may upload within their own media folder, with image type and size limits.

Public users can read open/full event listings and a safe slot-availability view; the view exposes only slot number, public display name, and team name. Authenticated users can read their own profile and bookings. Owner-created admin accounts, role changes, host approvals, event creation, host profile changes, race-safe slot booking, payment status, private payment QR uploads, and room credentials are protected by database functions, the owner-verified Edge Function, and RLS. Paid room credentials appear in My Bookings after an admin confirms payment; free bookings receive them at the same 10-minute release time.

## Current limitations

- Payments are not processed or verified automatically. Players upload proof screenshots; admins must verify payment externally and confirm it in the dashboard before room credentials are released.
- Apply the new `20261204190000_booking_payment_proofs.sql` migration before deploying the payment-proof frontend. It creates the private payment-proof storage bucket, player-owned upload access, admin review access, phone/proof fields, and a server-checked payment confirmation requirement.
- Host ratings verify a booking for an event whose start time has passed, but the app does not track attendance.
- Configure rate limits and abuse protection in Supabase before public launch.
- Test account roles, RLS, and concurrent booking behavior before accepting real users or payments.
