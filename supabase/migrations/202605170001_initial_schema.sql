create type public.user_role as enum ('player', 'host', 'admin', 'owner');
create type public.game_name as enum ('PUBG Mobile', 'Free Fire');
create type public.tournament_status as enum ('open', 'full', 'closed', 'cancelled');
create type public.host_application_status as enum ('pending', 'approved', 'rejected');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  display_name text not null default 'Player',
  role public.user_role not null default 'player',
  host_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.host_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  email text not null,
  host_name text not null check (char_length(host_name) between 1 and 50),
  phone text not null check (char_length(phone) between 1 and 20),
  about text not null check (char_length(about) between 1 and 1000),
  status public.host_application_status not null default 'pending',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create unique index host_applications_one_pending_per_user
  on public.host_applications (user_id)
  where status = 'pending';

create index host_applications_review_queue
  on public.host_applications (status, created_at);

create table public.tournaments (
  id uuid primary key default gen_random_uuid(),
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
  status public.tournament_status not null default 'open',
  created_at timestamptz not null default now()
);

create index tournaments_public_listing on public.tournaments (status, start_at);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  tournament_title text not null,
  host_id uuid not null references public.profiles (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  player_email text not null,
  team_name text not null check (char_length(team_name) between 1 and 50),
  game_id text not null check (char_length(game_id) between 1 and 40),
  status text not null default 'confirmed' check (status = 'confirmed'),
  entry_fee integer not null check (entry_fee >= 0),
  created_at timestamptz not null default now(),
  unique (tournament_id, player_id)
);

create index bookings_player_history
  on public.bookings (player_id, created_at desc);

create function public.reconcile_tournament_capacity_after_booking_delete()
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

create trigger bookings_reconcile_tournament_capacity
  after delete on public.bookings
  for each row execute function public.reconcile_tournament_capacity_after_booking_delete();

create function public.handle_new_user()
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

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.current_app_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = (select auth.uid())
$$;

create function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_app_role() in ('admin', 'owner'), false)
$$;

alter table public.profiles enable row level security;
alter table public.host_applications enable row level security;
alter table public.tournaments enable row level security;
alter table public.bookings enable row level security;

grant select on public.profiles to authenticated;
revoke update on public.profiles from public, anon, authenticated;
grant update (display_name, updated_at) on public.profiles to authenticated;
grant select, insert on public.host_applications to authenticated;
grant select on public.tournaments to anon, authenticated;
grant select on public.bookings to authenticated;

create policy "Users read own profile and owner reads profiles"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.current_app_role() = 'owner');

create policy "Users update own display name"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "Users create their own pending host application"
  on public.host_applications for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and email = (select auth.jwt() ->> 'email')
    and status = 'pending'
  );

create policy "Applicants and staff read host applications"
  on public.host_applications for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

create policy "Public reads open tournaments"
  on public.tournaments for select to anon, authenticated
  using (status in ('open', 'full') or public.is_staff());

create policy "Players and staff read bookings"
  on public.bookings for select to authenticated
  using (player_id = (select auth.uid()) or public.is_staff());

create function public.create_booking(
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
  v_user_id uuid := auth.uid();
  v_email text;
  v_tournament public.tournaments%rowtype;
  v_booking_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to book a tournament.';
  end if;
  if nullif(trim(p_team_name), '') is null or char_length(trim(p_team_name)) > 50 then
    raise exception 'Enter a team name of 1 to 50 characters.';
  end if;
  if nullif(trim(p_game_id), '') is null or char_length(trim(p_game_id)) > 40 then
    raise exception 'Enter a valid in-game ID of 1 to 40 characters.';
  end if;

  select email into v_email from public.profiles where id = v_user_id;
  select * into v_tournament
    from public.tournaments
    where id = p_tournament_id
    for update;
  if not found then
    raise exception 'Tournament not found.';
  end if;
  if v_tournament.status <> 'open' then
    raise exception 'This tournament is not accepting bookings.';
  end if;
  if v_tournament.booked_teams >= v_tournament.max_teams then
    raise exception 'This tournament is full.';
  end if;
  if exists (
    select 1 from public.bookings
    where tournament_id = v_tournament.id and player_id = v_user_id
  ) then
    raise exception 'Your account already has a booking for this tournament.';
  end if;

  insert into public.bookings (
    tournament_id, tournament_title, host_id, player_id, player_email,
    team_name, game_id, entry_fee
  )
  values (
    v_tournament.id, v_tournament.title, v_tournament.host_id, v_user_id, v_email,
    trim(p_team_name), trim(p_game_id), v_tournament.entry_fee
  )
  returning id into v_booking_id;

  update public.tournaments
    set booked_teams = booked_teams + 1,
        status = case when booked_teams + 1 = max_teams then 'full' else status end
    where id = v_tournament.id;

  return v_booking_id;
end;
$$;

create function public.create_tournament(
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
declare
  v_user_id uuid := auth.uid();
  v_host_name text;
  v_tournament_id uuid;
begin
  if v_user_id is null or public.current_app_role() not in ('host', 'admin', 'owner') then
    raise exception 'Approved host access is required.';
  end if;
  if p_start_at <= now() then
    raise exception 'Choose a future start time.';
  end if;

  select coalesce(nullif(host_name, ''), display_name) into v_host_name
    from public.profiles where id = v_user_id;
  insert into public.tournaments (
    title, game, mode, map, entry_fee, prize_pool, max_teams,
    players_per_team, start_at, rules, host_id, host_name
  )
  values (
    trim(p_title), p_game, trim(p_mode), trim(p_map), p_entry_fee, p_prize_pool,
    p_max_teams, p_players_per_team, p_start_at, coalesce(p_rules, ''),
    v_user_id, v_host_name
  )
  returning id into v_tournament_id;
  return v_tournament_id;
end;
$$;

create function public.review_host_application(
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
  if not public.is_staff() then
    raise exception 'Administrator access is required.';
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

create function public.set_admin_access(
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

create function public.set_tournament_status(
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

revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.current_app_role() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.create_booking(uuid, text, text) from public, anon;
revoke all on function public.create_tournament(text, public.game_name, text, text, integer, integer, integer, integer, timestamptz, text) from public, anon;
revoke all on function public.review_host_application(uuid, public.host_application_status) from public, anon;
revoke all on function public.set_admin_access(uuid, boolean) from public, anon;
revoke all on function public.set_tournament_status(uuid, public.tournament_status) from public, anon;
revoke all on function public.reconcile_tournament_capacity_after_booking_delete() from public, anon, authenticated;

grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_staff() to anon, authenticated;
grant execute on function public.create_booking(uuid, text, text) to authenticated;
grant execute on function public.create_tournament(text, public.game_name, text, text, integer, integer, integer, integer, timestamptz, text) to authenticated;
grant execute on function public.review_host_application(uuid, public.host_application_status) to authenticated;
grant execute on function public.set_admin_access(uuid, boolean) to authenticated;
grant execute on function public.set_tournament_status(uuid, public.tournament_status) to authenticated;
