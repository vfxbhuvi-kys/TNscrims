create type public.event_type as enum ('scrim', 'tournament');

alter table public.profiles
  add column host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  add column host_about text not null default ''
    check (char_length(host_about) <= 1000);

alter table public.tournaments
  add column event_type public.event_type not null default 'tournament',
  add column host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  add column host_about text not null default ''
    check (char_length(host_about) <= 1000),
  add column event_poster_path text not null default ''
    check (char_length(event_poster_path) <= 500),
  add column invited_slots_poster_path text not null default ''
    check (char_length(invited_slots_poster_path) <= 500),
  add column rules_poster_path text not null default ''
    check (char_length(rules_poster_path) <= 500);

alter table public.tournaments
  alter column event_type set default 'scrim';

update public.tournaments as tournaments
set host_logo_path = profiles.host_logo_path,
    host_about = profiles.host_about
from public.profiles as profiles
where profiles.id = tournaments.host_id;

alter table public.bookings
  add column slot_number smallint,
  add column booker_name text not null default 'Player';

with numbered_bookings as (
  select
    id,
    row_number() over (
      partition by tournament_id
      order by created_at, id
    )::smallint as slot_number
  from public.bookings
)
update public.bookings as bookings
set slot_number = numbered_bookings.slot_number
from numbered_bookings
where bookings.id = numbered_bookings.id;

update public.bookings as bookings
set booker_name = coalesce(nullif(trim(profiles.display_name), ''), 'Player')
from public.profiles as profiles
where profiles.id = bookings.player_id;

alter table public.bookings
  alter column slot_number set not null,
  add constraint bookings_slot_number_range
    check (slot_number between 1 and 100);

create unique index bookings_tournament_slot
  on public.bookings (tournament_id, slot_number);

create index tournaments_public_host_schedule
  on public.tournaments (host_id, start_at)
  where status in ('open', 'full');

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

create function public.create_event(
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
begin
  if v_user_id is null
    or coalesce(public.current_app_role() not in ('host', 'admin', 'owner'), true) then
    raise exception 'Approved host access is required.';
  end if;
  if p_start_at is null or p_start_at <= now() then
    raise exception 'Choose a future start time.';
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
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/poster\.(png|jpe?g|webp)$'
    ) then
    raise exception 'The tournament poster must be uploaded to your event media folder.';
  end if;
  if nullif(trim(p_invited_slots_poster_path), '') is not null
    and trim(p_invited_slots_poster_path) !~* (
      '^' || v_user_id::text
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/invited-slots\.(png|jpe?g|webp)$'
    ) then
    raise exception 'The invited slots poster must be uploaded to your event media folder.';
  end if;
  if nullif(trim(p_rules_poster_path), '') is not null
    and trim(p_rules_poster_path) !~* (
      '^' || v_user_id::text
      || '/events/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/rules\.(png|jpe?g|webp)$'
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

  insert into public.tournaments (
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

  return v_tournament_id;
end;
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

create function public.set_host_profile(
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

create function public.book_tournament_slot(
  p_tournament_id uuid,
  p_slot_number smallint,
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
  v_booker_name text;
  v_tournament public.tournaments%rowtype;
  v_booking_id uuid;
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
    booker_name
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
    v_booker_name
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

create function public.get_event_slots(p_tournament_id uuid)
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

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'event-media',
  'event-media',
  true,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Approved hosts upload their event media"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'event-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  );

create policy "Hosts delete their own event media"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'event-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  );

revoke all on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) from public, anon;
revoke all on function public.set_host_profile(text, text) from public, anon;
revoke all on function public.book_tournament_slot(uuid, smallint, text, text) from public, anon;
revoke all on function public.get_event_slots(uuid) from public, anon, authenticated;

grant execute on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) to authenticated;
grant usage on type public.event_type to authenticated;
grant execute on function public.set_host_profile(text, text) to authenticated;
grant execute on function public.book_tournament_slot(uuid, smallint, text, text) to authenticated;
grant execute on function public.get_event_slots(uuid) to anon, authenticated;