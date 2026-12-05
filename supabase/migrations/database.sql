-- ScrimBook consolidated Supabase database schema, RLS policies, RPC functions, and storage buckets.
-- Safe to run on a fresh database or re-run idempotently in the Supabase SQL Editor.

do $$ begin
  create type public.user_role as enum ('player', 'host', 'admin', 'owner');
exception
  when duplicate_object then null;
end $$;

do $$ begin
  create type public.game_name as enum ('PUBG Mobile', 'Free Fire');
exception
  when duplicate_object then null;
end $$;

do $$ begin
  create type public.tournament_status as enum ('open', 'full', 'closed', 'cancelled');
exception
  when duplicate_object then null;
end $$;

do $$ begin
  create type public.host_application_status as enum ('pending', 'approved', 'rejected');
exception
  when duplicate_object then null;
end $$;

do $$ begin
  create type public.event_type as enum ('scrim', 'tournament');
exception
  when duplicate_object then null;
end $$;

-- Tables ---------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  display_name text not null default 'Player',
  role public.user_role not null default 'player',
  host_name text,
  host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  host_about text not null default ''
    check (char_length(host_about) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists host_logo_path text not null default '',
  add column if not exists host_about text not null default '';

create table if not exists public.host_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  email text not null,
  host_name text not null check (char_length(host_name) between 1 and 50),
  phone text not null check (char_length(phone) between 1 and 20),
  about text not null check (char_length(about) between 1 and 1000),
  youtube_url text not null default ''
    check (
      char_length(youtube_url) <= 2048
      and (
        youtube_url = ''
        or youtube_url ~* '^https://(www\.)?(youtube\.com|youtu\.be)/[^[:space:]]+$'
      )
    ),
  instagram_url text not null default ''
    check (
      char_length(instagram_url) <= 2048
      and (
        instagram_url = ''
        or instagram_url ~* '^https://(www\.)?instagram\.com/[^[:space:]]+$'
      )
    ),
  status public.host_application_status not null default 'pending',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.host_applications
  add column if not exists youtube_url text not null default '',
  add column if not exists instagram_url text not null default '';

create unique index if not exists host_applications_one_pending_per_user
  on public.host_applications (user_id)
  where status = 'pending';

create index if not exists host_applications_review_queue
  on public.host_applications (status, created_at);

create table if not exists public.host_public_profiles (
  host_id uuid primary key references public.profiles (id) on delete cascade,
  host_name text not null default '' check (char_length(host_name) <= 50),
  host_logo_path text not null default '' check (char_length(host_logo_path) <= 500),
  host_about text not null default '' check (char_length(host_about) <= 1000),
  youtube_url text not null default ''
    check (
      char_length(youtube_url) <= 2048
      and (
        youtube_url = ''
        or youtube_url ~* '^https://(www\.)?(youtube\.com|youtu\.be)/[^[:space:]]+$'
      )
    ),
  instagram_url text not null default ''
    check (
      char_length(instagram_url) <= 2048
      and (
        instagram_url = ''
        or instagram_url ~* '^https://(www\.)?instagram\.com/[^[:space:]]+$'
      )
    )
);

alter table public.host_public_profiles
  add column if not exists host_name text not null default ''
    check (char_length(host_name) <= 50),
  add column if not exists host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  add column if not exists host_about text not null default ''
    check (char_length(host_about) <= 1000);

create table if not exists public.host_ratings (
  host_id uuid not null references public.profiles (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (host_id, player_id),
  constraint host_ratings_no_self_rating check (host_id <> player_id)
);

create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  event_type public.event_type not null default 'scrim',
  title text not null check (char_length(title) between 1 and 70),
  game public.game_name not null,
  mode text not null check (char_length(mode) between 1 and 40),
  map text not null check (char_length(map) between 1 and 60),
  entry_fee integer not null check (entry_fee between 0 and 100000),
  prize_pool integer not null check (prize_pool between 0 and 10000000),
  max_teams integer not null check (max_teams between 2 and 100),
  booked_teams integer not null default 0 check (booked_teams between 0 and max_teams),
  players_per_team integer not null check (players_per_team in (1, 2, 4)),
  start_at timestamptz not null,
  rules text not null default '' check (char_length(rules) <= 2000),
  host_id uuid not null references public.profiles (id) on delete cascade,
  host_name text not null,
  host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  host_about text not null default ''
    check (char_length(host_about) <= 1000),
  event_poster_path text not null default ''
    check (char_length(event_poster_path) <= 500),
  invited_slots_poster_path text not null default ''
    check (char_length(invited_slots_poster_path) <= 500),
  rules_poster_path text not null default ''
    check (char_length(rules_poster_path) <= 500),
  status public.tournament_status not null default 'open',
  created_at timestamptz not null default now()
);

alter table public.tournaments
  add column if not exists event_type public.event_type not null default 'scrim',
  add column if not exists host_logo_path text not null default '',
  add column if not exists host_about text not null default '',
  add column if not exists event_poster_path text not null default '',
  add column if not exists invited_slots_poster_path text not null default '',
  add column if not exists rules_poster_path text not null default '';

drop index if exists public.tournaments_public_host_schedule;

create index if not exists tournaments_public_listing
  on public.tournaments (status, start_at);

create index if not exists tournaments_host_id
  on public.tournaments (host_id);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  tournament_title text not null,
  host_id uuid not null references public.profiles (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  player_email text not null,
  team_name text not null check (char_length(team_name) between 1 and 50),
  game_id text not null check (char_length(game_id) between 1 and 40),
  status text not null default 'confirmed' check (status = 'confirmed'),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid', 'paid')),
  phone_number text not null default '',
  payment_proof_path text not null default '',
  payment_proof_submitted_at timestamptz,
  entry_fee integer not null check (entry_fee >= 0),
  slot_number smallint not null check (slot_number between 1 and 100),
  booker_name text not null default 'Player',
  created_at timestamptz not null default now(),
  unique (tournament_id, player_id)
);

alter table public.bookings
  add column if not exists payment_status text not null default 'unpaid',
  add column if not exists phone_number text not null default '',
  add column if not exists payment_proof_path text not null default '',
  add column if not exists payment_proof_submitted_at timestamptz,
  add column if not exists slot_number smallint,
  add column if not exists booker_name text not null default 'Player';

create index if not exists bookings_player_history
  on public.bookings (player_id, created_at desc);

create unique index if not exists bookings_tournament_slot
  on public.bookings (tournament_id, slot_number);

create index if not exists bookings_payment_review
  on public.bookings (tournament_id, payment_status, created_at desc)
  where entry_fee > 0;

create table if not exists public.tournament_operations (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  payment_url text not null default '',
  payment_instructions text not null default '',
  payment_qr_path text not null default ''
    check (char_length(payment_qr_path) <= 200),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.tournament_operations
  add column if not exists payment_qr_path text not null default '';

create table if not exists public.tournament_room_details (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  room_id text not null default '' check (char_length(room_id) <= 100),
  room_password text not null default '' check (char_length(room_password) <= 100),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace view public.host_rating_summaries
with (security_invoker = true)
as
select
  host_id,
  round(avg(rating)::numeric, 1) as average_rating,
  count(*)::integer as rating_count
from public.host_ratings
group by host_id;

-- Triggers & core helpers ----------------------------------------------------

create or replace function public.reconcile_tournament_capacity_after_booking_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.tournaments
    set booked_teams = greatest(booked_teams - 1, 0),
        status = case
          when status = 'full' and greatest(booked_teams - 1, 0) < max_teams
            then 'open'::public.tournament_status
          else status
        end
    where id = old.tournament_id;
  return old;
end;
$$;

drop trigger if exists bookings_reconcile_tournament_capacity on public.bookings;
create trigger bookings_reconcile_tournament_capacity
  after delete on public.bookings
  for each row execute function public.reconcile_tournament_capacity_after_booking_delete();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 'Player')
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.current_app_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = (select auth.uid())
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_app_role() in ('admin', 'owner'), false)
$$;

-- RLS & Table Grants ---------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.host_applications enable row level security;
alter table public.host_public_profiles enable row level security;
alter table public.host_ratings enable row level security;
alter table public.tournaments enable row level security;
alter table public.bookings enable row level security;
alter table public.tournament_operations enable row level security;
alter table public.tournament_room_details enable row level security;

grant select on public.profiles to authenticated;
revoke update on public.profiles from public, anon, authenticated;
grant update (display_name, updated_at) on public.profiles to authenticated;

grant select, insert on public.host_applications to authenticated;

revoke all on table public.host_public_profiles from public, anon, authenticated;
grant select on table public.host_public_profiles to anon, authenticated;
grant insert (host_id, youtube_url, instagram_url),
  update (host_id, youtube_url, instagram_url)
  on table public.host_public_profiles to authenticated;

revoke all on table public.host_ratings from public, anon, authenticated;
grant select (host_id, rating) on table public.host_ratings to anon, authenticated;

revoke all on table public.host_rating_summaries from public, anon, authenticated;
grant select on table public.host_rating_summaries to anon, authenticated;

grant select on public.tournaments to anon, authenticated;

revoke select on public.bookings from anon;
grant select on public.bookings to authenticated;

revoke select on public.tournament_operations from authenticated;
grant select (
  tournament_id,
  payment_instructions,
  payment_qr_path,
  updated_by,
  updated_at
) on public.tournament_operations to authenticated;

grant select on public.tournament_room_details to authenticated;

drop policy if exists "Users read own profile and owner reads profiles" on public.profiles;
create policy "Users read own profile and owner reads profiles"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.current_app_role() = 'owner');

drop policy if exists "Users update own display name" on public.profiles;
create policy "Users update own display name"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "Users create their own pending host application" on public.host_applications;
create policy "Users create their own pending host application"
  on public.host_applications for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and email = (select auth.jwt() ->> 'email')
    and status = 'pending'
  );

drop policy if exists "Applicants and staff read host applications" on public.host_applications;
drop policy if exists "Applicants and owner read host applications" on public.host_applications;
create policy "Applicants and owner read host applications"
  on public.host_applications for select to authenticated
  using (user_id = (select auth.uid()) or public.current_app_role() = 'owner');

drop policy if exists "Anyone can read public host links" on public.host_public_profiles;
create policy "Anyone can read public host links"
  on public.host_public_profiles for select to anon, authenticated
  using (true);

drop policy if exists "Approved hosts create their public links" on public.host_public_profiles;
create policy "Approved hosts create their public links"
  on public.host_public_profiles for insert to authenticated
  with check (
    host_id = (select auth.uid())
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  );

drop policy if exists "Approved hosts update their public links" on public.host_public_profiles;
create policy "Approved hosts update their public links"
  on public.host_public_profiles for update to authenticated
  using (
    host_id = (select auth.uid())
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  )
  with check (
    host_id = (select auth.uid())
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  );

drop policy if exists "Anyone can read public host ratings" on public.host_ratings;
create policy "Anyone can read public host ratings"
  on public.host_ratings for select to anon, authenticated
  using (true);

drop policy if exists "Public reads open tournaments" on public.tournaments;
create policy "Public reads open tournaments"
  on public.tournaments for select to anon, authenticated
  using (status in ('open', 'full'));

drop policy if exists "Staff read all tournaments" on public.tournaments;
create policy "Staff read all tournaments"
  on public.tournaments for select to authenticated
  using ((select public.is_staff()));

drop policy if exists "Bookers read their tournaments" on public.tournaments;
create policy "Bookers read their tournaments"
  on public.tournaments for select to authenticated
  using (
    exists (
      select 1
      from public.bookings
      where bookings.tournament_id = tournaments.id
        and bookings.player_id = (select auth.uid())
        and bookings.status = 'confirmed'
    )
  );

drop policy if exists "Players and staff read bookings" on public.bookings;
create policy "Players and staff read bookings"
  on public.bookings for select to authenticated
  using (player_id = (select auth.uid()) or public.is_staff());

drop policy if exists "Staff and tournament bookers read tournament operations"
  on public.tournament_operations;
drop policy if exists "Staff and paid tournament bookers read payment details"
  on public.tournament_operations;
drop policy if exists "Staff and authenticated players read paid event payment details"
  on public.tournament_operations;
create policy "Staff and authenticated players read paid event payment details"
  on public.tournament_operations for select to authenticated
  using (
    (select public.is_staff())
    or exists (
      select 1
      from public.tournaments
      where tournaments.id = tournament_operations.tournament_id
        and tournaments.entry_fee > 0
        and (
          tournaments.status in ('open', 'full')
          or exists (
            select 1
            from public.bookings
            where bookings.tournament_id = tournaments.id
              and bookings.player_id = (select auth.uid())
              and bookings.status = 'confirmed'
          )
        )
    )
  );

drop policy if exists "Staff and eligible players read released room details"
  on public.tournament_room_details;
create policy "Staff and eligible players read released room details"
  on public.tournament_room_details for select to authenticated
  using (
    (select public.is_staff())
    or exists (
      select 1
      from public.bookings
      join public.tournaments on tournaments.id = bookings.tournament_id
      where bookings.tournament_id = tournament_room_details.tournament_id
        and bookings.player_id = (select auth.uid())
        and bookings.status = 'confirmed'
        and (bookings.entry_fee = 0 or bookings.payment_status = 'paid')
        and tournaments.start_at <= now() + interval '10 minutes'
    )
  );

-- Public host directory sync -------------------------------------------------

create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

create or replace function app_private.sync_public_host_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role in ('host', 'admin', 'owner') then
    insert into public.host_public_profiles (
      host_id,
      host_name,
      host_logo_path,
      host_about
    )
    values (
      new.id,
      coalesce(nullif(trim(new.host_name), ''), nullif(trim(new.display_name), ''), 'Community host'),
      coalesce(new.host_logo_path, ''),
      coalesce(new.host_about, '')
    )
    on conflict (host_id) do update
      set host_name = excluded.host_name,
          host_logo_path = excluded.host_logo_path,
          host_about = excluded.host_about;
  else
    delete from public.host_public_profiles where host_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function app_private.sync_public_host_profile() from public, anon, authenticated;

drop trigger if exists sync_public_host_profile on public.profiles;
create trigger sync_public_host_profile
  after insert or update
  on public.profiles
  for each row execute function app_private.sync_public_host_profile();

delete from public.host_public_profiles as public_profile
where not exists (
  select 1
  from public.profiles as profile
  where profile.id = public_profile.host_id
    and profile.role in ('host', 'admin', 'owner')
);

insert into public.host_public_profiles (
  host_id,
  host_name,
  host_logo_path,
  host_about
)
select
  profile.id,
  coalesce(nullif(trim(profile.host_name), ''), nullif(trim(profile.display_name), ''), 'Community host'),
  coalesce(profile.host_logo_path, ''),
  coalesce(profile.host_about, '')
from public.profiles as profile
where profile.role in ('host', 'admin', 'owner')
on conflict (host_id) do update
  set host_name = excluded.host_name,
      host_logo_path = excluded.host_logo_path,
      host_about = excluded.host_about;

notify pgrst, 'reload schema';

-- RPC Functions --------------------------------------------------------------

drop function if exists public.book_tournament_slot(uuid, smallint, text, text);
drop function if exists public.book_tournament_slot(uuid, smallint, text, text, text, text);

create function public.book_tournament_slot(
  p_tournament_id uuid,
  p_slot_number smallint,
  p_team_name text,
  p_game_id text,
  p_phone_number text default '',
  p_payment_proof_path text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_booker_name text;
  v_tournament public.tournaments%rowtype;
  v_booking_id uuid;
  v_phone text := regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g');
  v_proof_path text := trim(coalesce(p_payment_proof_path, ''));
begin
  if v_user_id is null then
    raise exception 'Sign in to book a tournament slot.';
  end if;
  if p_slot_number is null or p_slot_number < 1 then
    raise exception 'Choose a valid slot.';
  end if;
  if nullif(trim(p_team_name), '') is null or char_length(trim(p_team_name)) > 50 then
    raise exception 'Enter a team name of 1 to 50 characters.';
  end if;
  if nullif(trim(p_game_id), '') is null or char_length(trim(p_game_id)) > 40 then
    raise exception 'Enter a valid in-game ID of 1 to 40 characters.';
  end if;
  if char_length(v_phone) not between 8 and 15 then
    raise exception 'Enter a valid phone number including country code if needed.';
  end if;

  select email, coalesce(nullif(trim(display_name), ''), 'Player')
    into v_email, v_booker_name
    from public.profiles
    where id = v_user_id;
  if not found then
    raise exception 'Player profile not found.';
  end if;

  select * into v_tournament
    from public.tournaments
    where id = p_tournament_id
    for update;
  if not found then
    raise exception 'Tournament not found.';
  end if;
  if v_tournament.status <> 'open' then
    raise exception 'This event is not accepting bookings.';
  end if;
  if v_tournament.start_at <= now() then
    raise exception 'This event has already started.';
  end if;
  if p_slot_number > v_tournament.max_teams then
    raise exception 'That slot does not exist.';
  end if;
  if exists (
    select 1
    from public.bookings
    where tournament_id = v_tournament.id
      and slot_number = p_slot_number
  ) then
    raise exception 'That slot has already been booked. Choose another slot.';
  end if;
  if exists (
    select 1
    from public.bookings
    where tournament_id = v_tournament.id
      and player_id = v_user_id
  ) then
    raise exception 'Your account already has a booking for this event.';
  end if;

  if v_tournament.entry_fee > 0 then
    if not exists (
      select 1
      from public.tournament_operations as operations
      where operations.tournament_id = v_tournament.id
        and nullif(trim(operations.payment_qr_path), '') is not null
    ) then
      raise exception 'The payment QR is not available for this event yet.';
    end if;
    if not exists (
      select 1
      from public.tournament_operations as operations
      join storage.objects as qr
        on qr.bucket_id = 'payment-qr'
        and qr.name = operations.payment_qr_path
      where operations.tournament_id = v_tournament.id
    ) then
      raise exception 'The payment QR image is unavailable. Please contact the event admin.';
    end if;
    if v_proof_path = ''
      or v_proof_path !~* (
        '^' || v_user_id::text || '/' || v_tournament.id::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](png|jpe?g|webp)$'
      ) then
      raise exception 'Upload a valid payment proof screenshot.';
    end if;
    if not exists (
      select 1 from storage.objects
      where bucket_id = 'payment-proofs' and name = v_proof_path
    ) then
      raise exception 'Upload the payment proof image before confirming your booking.';
    end if;
  else
    v_proof_path := '';
  end if;

  insert into public.bookings (
    tournament_id,
    tournament_title,
    host_id,
    player_id,
    player_email,
    team_name,
    game_id,
    status,
    entry_fee,
    slot_number,
    booker_name,
    phone_number,
    payment_proof_path,
    payment_proof_submitted_at
  )
  values (
    v_tournament.id,
    v_tournament.title,
    v_tournament.host_id,
    v_user_id,
    v_email,
    trim(p_team_name),
    trim(p_game_id),
    'confirmed',
    v_tournament.entry_fee,
    p_slot_number,
    v_booker_name,
    v_phone,
    v_proof_path,
    case when v_tournament.entry_fee > 0 then now() else null end
  )
  returning id into v_booking_id;

  update public.tournaments
    set booked_teams = booked_teams + 1,
        status = case when booked_teams + 1 = max_teams then 'full' else status end
    where id = v_tournament.id;

  return v_booking_id;
end;
$$;

create or replace function public.create_booking(
  p_tournament_id uuid,
  p_team_name text,
  p_game_id text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tournament public.tournaments%rowtype;
  v_slot_number smallint;
begin
  select * into v_tournament
    from public.tournaments
    where id = p_tournament_id
    for update;
  if not found then
    raise exception 'Tournament not found.';
  end if;

  select slots.slot_number::smallint into v_slot_number
    from pg_catalog.generate_series(1, v_tournament.max_teams) as slots(slot_number)
    where not exists (
      select 1
      from public.bookings
      where tournament_id = v_tournament.id
        and slot_number = slots.slot_number
    )
    order by slots.slot_number
    limit 1;
  if v_slot_number is null then
    raise exception 'This tournament is full.';
  end if;

  return public.book_tournament_slot(
    p_tournament_id,
    v_slot_number,
    p_team_name,
    p_game_id
  );
end;
$$;

create or replace function public.create_event(
  p_event_type public.event_type,
  p_title text,
  p_game public.game_name,
  p_mode text,
  p_map text,
  p_entry_fee integer,
  p_prize_pool integer,
  p_max_teams integer,
  p_players_per_team integer,
  p_start_at timestamptz,
  p_rules text,
  p_event_poster_path text,
  p_invited_slots_poster_path text,
  p_rules_poster_path text,
  p_event_id uuid,
  p_payment_qr_path text,
  p_payment_instructions text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_host_name text;
  v_host_logo_path text;
  v_host_about text;
  v_tournament_id uuid;
  v_payment_qr_path text := trim(coalesce(p_payment_qr_path, ''));
  v_payment_instructions text := trim(coalesce(p_payment_instructions, ''));
begin
  if v_user_id is null
    or coalesce(public.current_app_role() not in ('host', 'admin', 'owner'), true) then
    raise exception 'Approved host access is required.';
  end if;
  if p_event_type = 'tournament'
    and coalesce(public.current_app_role() not in ('admin', 'owner'), true) then
    raise exception 'Only administrators can create tournaments.';
  end if;
  if p_start_at is null or p_start_at <= now() then
    raise exception 'Choose a future start time.';
  end if;
  if p_entry_fee is null or p_entry_fee not between 0 and 100000 then
    raise exception 'Entry fee must be between ₹0 and ₹100,000.';
  end if;
  if char_length(v_payment_instructions) > 2000 then
    raise exception 'Payment instructions must be 2000 characters or fewer.';
  end if;
  if p_event_id is not null and not public.is_staff() then
    raise exception 'Only administrators can attach payment details when creating an event.';
  end if;
  if p_event_id is not null and p_entry_fee > 0 and v_payment_qr_path = '' then
    raise exception 'Upload a payment QR before publishing a paid event.';
  end if;
  if p_event_id is not null and p_entry_fee = 0 and v_payment_qr_path <> '' then
    raise exception 'Free events cannot have a payment QR.';
  end if;
  if v_payment_qr_path <> ''
    and v_payment_qr_path !~* (
      '^' || coalesce(p_event_id::text, '') || '/[a-z0-9][a-z0-9_-]{0,150}[.](png|jpe?g|webp)$'
    ) then
    raise exception 'Payment QR images must use a supported file path for this event.';
  end if;
  if v_payment_qr_path <> '' and not exists (
    select 1 from storage.objects
    where bucket_id = 'payment-qr' and name = v_payment_qr_path
  ) then
    raise exception 'Upload the payment QR image before publishing.';
  end if;
  if p_max_teams is null or p_max_teams not between 2 and 100 then
    raise exception 'Choose between 2 and 100 team slots.';
  end if;
  if p_event_type = 'tournament'
    and (
      nullif(trim(p_event_poster_path), '') is null
      or nullif(trim(p_invited_slots_poster_path), '') is null
      or nullif(trim(p_rules_poster_path), '') is null
    ) then
    raise exception 'Upload the tournament, invited slots, and rules posters.';
  end if;

  if nullif(trim(p_event_poster_path), '') is not null
    and trim(p_event_poster_path) !~* (
      '^' || v_user_id::text
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/poster[.](png|jpe?g|webp)$'
    ) then
    raise exception 'The tournament poster must be uploaded to your event media folder.';
  end if;
  if nullif(trim(p_invited_slots_poster_path), '') is not null
    and trim(p_invited_slots_poster_path) !~* (
      '^' || v_user_id::text
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/invited-slots[.](png|jpe?g|webp)$'
    ) then
    raise exception 'The invited slots poster must be uploaded to your event media folder.';
  end if;
  if nullif(trim(p_rules_poster_path), '') is not null
    and trim(p_rules_poster_path) !~* (
      '^' || v_user_id::text
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/rules[.](png|jpe?g|webp)$'
    ) then
    raise exception 'The rules poster must be uploaded to your event media folder.';
  end if;
  if p_event_type = 'tournament'
    and (
      not exists (
        select 1 from storage.objects
        where bucket_id = 'event-media' and name = trim(p_event_poster_path)
      )
      or not exists (
        select 1 from storage.objects
        where bucket_id = 'event-media' and name = trim(p_invited_slots_poster_path)
      )
      or not exists (
        select 1 from storage.objects
        where bucket_id = 'event-media' and name = trim(p_rules_poster_path)
      )
    ) then
    raise exception 'Upload all three tournament posters before publishing.';
  end if;

  select
    coalesce(nullif(trim(profiles.host_name), ''), profiles.display_name),
    profiles.host_logo_path,
    profiles.host_about
  into v_host_name, v_host_logo_path, v_host_about
  from public.profiles as profiles
  where profiles.id = v_user_id;
  if not found then
    raise exception 'Host profile not found.';
  end if;

  v_tournament_id := coalesce(p_event_id, gen_random_uuid());

  insert into public.tournaments (
    id,
    event_type,
    title,
    game,
    mode,
    map,
    entry_fee,
    prize_pool,
    max_teams,
    players_per_team,
    start_at,
    rules,
    host_id,
    host_name,
    host_logo_path,
    host_about,
    event_poster_path,
    invited_slots_poster_path,
    rules_poster_path
  )
  values (
    v_tournament_id,
    p_event_type,
    trim(p_title),
    p_game,
    trim(p_mode),
    trim(p_map),
    p_entry_fee,
    p_prize_pool,
    p_max_teams,
    p_players_per_team,
    p_start_at,
    coalesce(trim(p_rules), ''),
    v_user_id,
    v_host_name,
    v_host_logo_path,
    v_host_about,
    coalesce(trim(p_event_poster_path), ''),
    coalesce(trim(p_invited_slots_poster_path), ''),
    coalesce(trim(p_rules_poster_path), '')
  )
  returning id into v_tournament_id;

  if v_payment_qr_path <> '' then
    insert into public.tournament_operations (
      tournament_id,
      payment_url,
      payment_instructions,
      payment_qr_path,
      updated_by,
      updated_at
    )
    values (
      v_tournament_id,
      '',
      v_payment_instructions,
      v_payment_qr_path,
      v_user_id,
      now()
    );
  end if;

  return v_tournament_id;
end;
$$;

create or replace function public.create_event(
  p_event_type public.event_type,
  p_title text,
  p_game public.game_name,
  p_mode text,
  p_map text,
  p_entry_fee integer,
  p_prize_pool integer,
  p_max_teams integer,
  p_players_per_team integer,
  p_start_at timestamptz,
  p_rules text,
  p_event_poster_path text,
  p_invited_slots_poster_path text,
  p_rules_poster_path text
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select public.create_event(
    p_event_type,
    p_title,
    p_game,
    p_mode,
    p_map,
    p_entry_fee,
    p_prize_pool,
    p_max_teams,
    p_players_per_team,
    p_start_at,
    p_rules,
    p_event_poster_path,
    p_invited_slots_poster_path,
    p_rules_poster_path,
    null::uuid,
    ''::text,
    ''::text
  );
$$;

create or replace function public.create_tournament(
  p_title text,
  p_game public.game_name,
  p_mode text,
  p_map text,
  p_entry_fee integer,
  p_prize_pool integer,
  p_max_teams integer,
  p_players_per_team integer,
  p_start_at timestamptz,
  p_rules text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.create_event(
    'scrim',
    p_title,
    p_game,
    p_mode,
    p_map,
    p_entry_fee,
    p_prize_pool,
    p_max_teams,
    p_players_per_team,
    p_start_at,
    p_rules,
    '',
    '',
    ''
  );
end;
$$;

create or replace function public.set_host_profile(
  p_host_about text,
  p_host_logo_path text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_host_name text;
  v_host_about text := trim(coalesce(p_host_about, ''));
  v_host_logo_path text := trim(coalesce(p_host_logo_path, ''));
begin
  if v_user_id is null
    or coalesce(public.current_app_role() not in ('host', 'admin', 'owner'), true) then
    raise exception 'Approved host access is required.';
  end if;
  if char_length(v_host_about) > 1000 then
    raise exception 'Host information must be 1000 characters or fewer.';
  end if;
  if v_host_logo_path <> ''
    and v_host_logo_path !~* (
      '^' || v_user_id::text
      || '/hosts/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|webp)$'
    ) then
    raise exception 'The host logo must be uploaded to your host media folder.';
  end if;
  if v_host_logo_path <> ''
    and not exists (
      select 1 from storage.objects
      where bucket_id = 'event-media' and name = v_host_logo_path
    ) then
    raise exception 'Upload the host logo before saving the host profile.';
  end if;

  update public.profiles
    set host_about = v_host_about,
        host_logo_path = v_host_logo_path,
        updated_at = now()
    where id = v_user_id
    returning coalesce(nullif(trim(host_name), ''), display_name) into v_host_name;
  if not found then
    raise exception 'Host profile not found.';
  end if;

  update public.tournaments
    set host_name = v_host_name,
        host_about = v_host_about,
        host_logo_path = v_host_logo_path
    where host_id = v_user_id
      and status in ('open', 'full')
      and start_at > now();
end;
$$;

create or replace function public.get_event_slots(p_tournament_id uuid)
returns table (
  slot_number smallint,
  is_booked boolean,
  booker_name text,
  team_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    slots.slot_number::smallint,
    bookings.id is not null,
    bookings.booker_name,
    bookings.team_name
  from public.tournaments as tournaments
  cross join lateral pg_catalog.generate_series(1, tournaments.max_teams) as slots(slot_number)
  left join public.bookings as bookings
    on bookings.tournament_id = tournaments.id
    and bookings.slot_number = slots.slot_number
  where tournaments.id = p_tournament_id
    and tournaments.status in ('open', 'full')
    and tournaments.start_at >= now()
  order by slots.slot_number;
$$;

create or replace function public.review_host_application(
  p_application_id uuid,
  p_status public.host_application_status
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_application public.host_applications%rowtype;
begin
  if public.current_app_role() is distinct from 'owner' then
    raise exception 'Only the owner can review host applications.';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'Invalid host application decision.';
  end if;

  update public.host_applications
    set status = p_status, reviewed_at = now()
    where id = p_application_id and status = 'pending'
    returning * into v_application;
  if not found then
    raise exception 'Pending host application not found.';
  end if;

  if p_status = 'approved' then
    update public.profiles
      set role = case when role = 'player' then 'host'::public.user_role else role end,
          host_name = v_application.host_name,
          updated_at = now()
      where id = v_application.user_id;
  end if;
end;
$$;

create or replace function public.set_admin_access(
  p_target_user_id uuid,
  p_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_app_role() is distinct from 'owner' then
    raise exception 'Only the owner can manage admin access.';
  end if;
  update public.profiles
    set role = case
          when p_enabled then 'admin'::public.user_role
          when host_name is not null then 'host'::public.user_role
          else 'player'::public.user_role
        end,
        updated_at = now()
    where id = p_target_user_id and role <> 'owner'
      and (p_enabled or role = 'admin');
  if not found then
    raise exception 'Eligible account not found.';
  end if;
end;
$$;

create or replace function public.set_tournament_status(
  p_tournament_id uuid,
  p_status public.tournament_status
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_staff() then
    raise exception 'Administrator access is required.';
  end if;
  if p_status not in ('open', 'closed', 'cancelled') then
    raise exception 'Invalid tournament status.';
  end if;
  update public.tournaments
    set status = p_status
    where id = p_tournament_id
      and (p_status <> 'open' or booked_teams < max_teams);
  if not found then
    raise exception 'Tournament not found or has no available slots.';
  end if;
end;
$$;

drop function if exists public.set_tournament_operations(uuid, text, text, text, text);
create function public.set_tournament_operations(
  p_tournament_id uuid,
  p_payment_instructions text,
  p_payment_qr_path text,
  p_room_id text,
  p_room_password text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry_fee integer;
  v_payment_qr_path text := trim(coalesce(p_payment_qr_path, ''));
begin
  if not public.is_staff() then
    raise exception 'Administrator access is required.';
  end if;
  if p_tournament_id is null then
    raise exception 'Tournament is required.';
  end if;
  select entry_fee into v_entry_fee
    from public.tournaments
    where id = p_tournament_id;
  if not found then
    raise exception 'Tournament not found.';
  end if;
  if char_length(coalesce(p_payment_instructions, '')) > 2000
    or char_length(v_payment_qr_path) > 200
    or char_length(coalesce(p_room_id, '')) > 100
    or char_length(coalesce(p_room_password, '')) > 100 then
    raise exception 'Tournament details exceed the allowed length.';
  end if;
  if v_entry_fee > 0 and v_payment_qr_path = '' then
    raise exception 'Paid events must have a payment QR image.';
  end if;
  if v_entry_fee = 0 and v_payment_qr_path <> '' then
    raise exception 'Free events cannot have a payment QR image.';
  end if;
  if v_payment_qr_path <> ''
    and v_payment_qr_path !~* (
      '^' || p_tournament_id::text
      || '/[a-z0-9][a-z0-9_-]{0,150}[.](png|jpe?g|webp)$'
    ) then
    raise exception 'Payment QR images must use a supported file path for this tournament.';
  end if;
  if v_payment_qr_path <> '' and not exists (
    select 1 from storage.objects
    where bucket_id = 'payment-qr' and name = v_payment_qr_path
  ) then
    raise exception 'Upload the payment QR image before saving event details.';
  end if;

  insert into public.tournament_operations (
    tournament_id, payment_url, payment_instructions, payment_qr_path, updated_by, updated_at
  )
  values (
    p_tournament_id, '', coalesce(trim(p_payment_instructions), ''),
    v_payment_qr_path, auth.uid(), now()
  )
  on conflict (tournament_id) do update
    set payment_instructions = excluded.payment_instructions,
        payment_qr_path = excluded.payment_qr_path,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;

  insert into public.tournament_room_details (
    tournament_id, room_id, room_password, updated_by, updated_at
  )
  values (
    p_tournament_id, coalesce(trim(p_room_id), ''), coalesce(p_room_password, ''),
    auth.uid(), now()
  )
  on conflict (tournament_id) do update
    set room_id = excluded.room_id,
        room_password = excluded.room_password,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;
end;
$$;

create or replace function public.submit_booking_payment_proof(
  p_booking_id uuid,
  p_phone_number text,
  p_payment_proof_path text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_phone text := regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g');
begin
  if v_user_id is null then
    raise exception 'Sign in to submit payment proof.';
  end if;
  if char_length(v_phone) not between 8 and 15 then
    raise exception 'Enter a valid phone number including country code if needed.';
  end if;
  if p_payment_proof_path is null
    or p_payment_proof_path !~* (
      '^' || v_user_id::text || '/' || p_booking_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](png|jpe?g|webp)$'
    ) then
    raise exception 'Invalid payment proof file path.';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'payment-proofs' and name = p_payment_proof_path
  ) then
    raise exception 'Upload the payment proof image before submitting.';
  end if;

  update public.bookings
    set phone_number = v_phone,
        payment_proof_path = p_payment_proof_path,
        payment_proof_submitted_at = now()
    where id = p_booking_id
      and player_id = v_user_id
      and entry_fee > 0
      and payment_status = 'unpaid';

  if not found then
    raise exception 'This booking cannot accept payment proof. It may already be confirmed as paid.';
  end if;
end;
$$;

create or replace function public.set_booking_payment_status(
  p_booking_id uuid,
  p_payment_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_staff() then
    raise exception 'Administrator access is required.';
  end if;
  if p_payment_status is null or p_payment_status not in ('paid', 'unpaid') then
    raise exception 'Invalid payment status.';
  end if;
  if not exists (select 1 from public.bookings where id = p_booking_id) then
    raise exception 'Booking not found.';
  end if;
  if exists (
    select 1 from public.bookings
    where id = p_booking_id and entry_fee = 0
  ) then
    raise exception 'Free bookings do not require payment.';
  end if;
  if p_payment_status = 'paid' and not exists (
    select 1 from public.bookings
    where id = p_booking_id
      and nullif(payment_proof_path, '') is not null
      and payment_proof_submitted_at is not null
  ) then
    raise exception 'The player must upload payment proof before payment can be confirmed.';
  end if;

  update public.bookings
    set payment_status = p_payment_status
    where id = p_booking_id;
end;
$$;

create or replace function public.get_host_rating_status(p_host_id uuid)
returns table (has_rated boolean, can_rate boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.host_ratings as ratings
      where ratings.host_id = p_host_id
        and ratings.player_id = (select auth.uid())
    ) as has_rated,
    (select auth.uid()) is not null
      and (select auth.uid()) <> p_host_id
      and not exists (
        select 1
        from public.host_ratings as ratings
        where ratings.host_id = p_host_id
          and ratings.player_id = (select auth.uid())
      )
      and exists (
        select 1
        from public.profiles as host_profile
        where host_profile.id = p_host_id
          and host_profile.role in ('host', 'admin', 'owner')
      )
      and exists (
        select 1
        from public.bookings as bookings
        join public.tournaments as tournaments
          on tournaments.id = bookings.tournament_id
        where bookings.host_id = p_host_id
          and bookings.player_id = (select auth.uid())
          and tournaments.start_at <= now()
          and tournaments.status <> 'cancelled'
      ) as can_rate;
$$;

create or replace function public.submit_host_rating(p_host_id uuid, p_rating smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player_id uuid := auth.uid();
begin
  if v_player_id is null then
    raise exception 'Sign in to rate a host.';
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'Choose a rating from 1 to 5 stars.';
  end if;
  if v_player_id = p_host_id then
    raise exception 'You cannot rate your own host profile.';
  end if;
  if not exists (
    select 1
    from public.profiles as host_profile
    where host_profile.id = p_host_id
      and host_profile.role in ('host', 'admin', 'owner')
  ) then
    raise exception 'Host profile not found.';
  end if;
  if not exists (
    select 1
    from public.bookings as bookings
    join public.tournaments as tournaments
      on tournaments.id = bookings.tournament_id
    where bookings.host_id = p_host_id
      and bookings.player_id = v_player_id
      and tournaments.start_at <= now()
      and tournaments.status <> 'cancelled'
  ) then
    raise exception 'A booking for a past, non-cancelled event is required to rate this host.';
  end if;

  insert into public.host_ratings (host_id, player_id, rating)
  values (p_host_id, v_player_id, p_rating);
exception
  when unique_violation then
    raise exception 'You have already rated this host.';
end;
$$;

-- Function Grants & Revokes --------------------------------------------------

revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.reconcile_tournament_capacity_after_booking_delete() from public, anon, authenticated;
revoke all on function public.current_app_role() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.book_tournament_slot(uuid, smallint, text, text, text, text) from public, anon;
revoke all on function public.create_booking(uuid, text, text) from public, anon;
revoke all on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) from public, anon;
revoke all on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text, uuid, text, text
) from public, anon;
revoke all on function public.create_tournament(
  text, public.game_name, text, text, integer, integer, integer, integer, timestamptz, text
) from public, anon;
revoke all on function public.set_host_profile(text, text) from public, anon;
revoke all on function public.get_event_slots(uuid) from public, anon, authenticated;
revoke all on function public.review_host_application(uuid, public.host_application_status) from public, anon;
revoke all on function public.set_admin_access(uuid, boolean) from public, anon;
revoke all on function public.set_tournament_status(uuid, public.tournament_status) from public, anon;
revoke all on function public.set_tournament_operations(uuid, text, text, text, text) from public, anon;
revoke all on function public.submit_booking_payment_proof(uuid, text, text) from public, anon;
revoke all on function public.set_booking_payment_status(uuid, text) from public, anon;
revoke all on function public.get_host_rating_status(uuid) from public, anon, authenticated;
revoke all on function public.submit_host_rating(uuid, smallint) from public, anon, authenticated;

grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.book_tournament_slot(uuid, smallint, text, text, text, text) to authenticated;
grant execute on function public.create_booking(uuid, text, text) to authenticated;
grant execute on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) to authenticated;
grant execute on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text, uuid, text, text
) to authenticated;
grant usage on type public.event_type to authenticated;
grant execute on function public.create_tournament(
  text, public.game_name, text, text, integer, integer, integer, integer, timestamptz, text
) to authenticated;
grant execute on function public.set_host_profile(text, text) to authenticated;
grant execute on function public.get_event_slots(uuid) to anon, authenticated;
grant execute on function public.review_host_application(uuid, public.host_application_status) to authenticated;
grant execute on function public.set_admin_access(uuid, boolean) to authenticated;
grant execute on function public.set_tournament_status(uuid, public.tournament_status) to authenticated;
grant execute on function public.set_tournament_operations(uuid, text, text, text, text) to authenticated;
grant execute on function public.submit_booking_payment_proof(uuid, text, text) to authenticated;
grant execute on function public.set_booking_payment_status(uuid, text) to authenticated;
grant execute on function public.get_host_rating_status(uuid) to authenticated;
grant execute on function public.submit_host_rating(uuid, smallint) to authenticated;

do $$ begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rls_auto_enable'
  ) then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;

-- Storage Buckets & Policies -------------------------------------------------

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
values
  (
    'event-media',
    'event-media',
    true,
    5242880,
    array['image/png', 'image/jpeg', 'image/webp']
  ),
  (
    'payment-qr',
    'payment-qr',
    false,
    5242880,
    array['image/png', 'image/jpeg', 'image/webp']
  ),
  (
    'payment-proofs',
    'payment-proofs',
    false,
    5242880,
    array['image/png', 'image/jpeg', 'image/webp']
  )
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Approved hosts upload their event media" on storage.objects;
drop policy if exists "Hosts upload logos and administrators upload event media" on storage.objects;
create policy "Hosts upload logos and administrators upload event media"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'event-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (
      (select public.current_app_role()) in ('admin', 'owner')
      or (
        (select public.current_app_role()) = 'host'
        and (storage.foldername(name))[2] = 'hosts'
        and array_length(storage.foldername(name), 1) = 2
      )
    )
  );

drop policy if exists "Hosts delete their own event media" on storage.objects;
drop policy if exists "Hosts delete logos and administrators delete event media" on storage.objects;
create policy "Hosts delete logos and administrators delete event media"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'event-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (
      (select public.current_app_role()) in ('admin', 'owner')
      or (
        (select public.current_app_role()) = 'host'
        and (storage.foldername(name))[2] = 'hosts'
        and array_length(storage.foldername(name), 1) = 2
      )
    )
  );

drop policy if exists "Staff and paid tournament bookers read payment QR images" on storage.objects;
drop policy if exists "Staff and authenticated players read payment QR images" on storage.objects;
create policy "Staff and authenticated players read payment QR images"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-qr'
    and (
      (select public.is_staff())
      or exists (
        select 1
        from public.tournament_operations
        join public.tournaments
          on tournaments.id = tournament_operations.tournament_id
        where tournament_operations.payment_qr_path = storage.objects.name
          and tournaments.id::text = (storage.foldername(storage.objects.name))[1]
          and tournaments.entry_fee > 0
          and (
            tournaments.status in ('open', 'full')
            or exists (
              select 1
              from public.bookings
              where bookings.tournament_id = tournaments.id
                and bookings.player_id = (select auth.uid())
                and bookings.status = 'confirmed'
            )
          )
      )
    )
  );

drop policy if exists "Staff upload payment QR images" on storage.objects;
create policy "Staff upload payment QR images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  );

drop policy if exists "Staff update payment QR images" on storage.objects;
create policy "Staff update payment QR images"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  )
  with check (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  );

drop policy if exists "Staff delete payment QR images" on storage.objects;
create policy "Staff delete payment QR images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  );

drop policy if exists "Players upload their own payment proofs" on storage.objects;
create policy "Players upload their own payment proofs"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-proofs'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (
      exists (
        select 1
        from public.tournaments
        where tournaments.id::text = (storage.foldername(name))[2]
          and tournaments.entry_fee > 0
          and tournaments.status = 'open'
      )
      or exists (
        select 1
        from public.bookings
        where bookings.id::text = (storage.foldername(name))[2]
          and bookings.player_id = (select auth.uid())
          and bookings.entry_fee > 0
          and bookings.payment_status = 'unpaid'
      )
    )
  );

drop policy if exists "Players and staff read payment proofs" on storage.objects;
create policy "Players and staff read payment proofs"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-proofs'
    and (
      (select public.is_staff())
      or exists (
        select 1
        from public.bookings
        where bookings.payment_proof_path = storage.objects.name
          and bookings.player_id = (select auth.uid())
      )
    )
  );

drop policy if exists "Players delete unsubmitted payment proofs" on storage.objects;
create policy "Players delete unsubmitted payment proofs"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'payment-proofs'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and not exists (
      select 1
      from public.bookings
      where bookings.payment_proof_path = storage.objects.name
    )
  );
