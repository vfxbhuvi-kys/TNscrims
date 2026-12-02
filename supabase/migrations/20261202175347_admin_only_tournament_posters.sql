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
  if p_event_type = 'tournament'
    and coalesce(public.current_app_role() not in ('admin', 'owner'), true) then
    raise exception 'Only administrators can create tournaments.';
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

drop policy "Approved hosts upload their event media" on storage.objects;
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

drop policy "Hosts delete their own event media" on storage.objects;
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