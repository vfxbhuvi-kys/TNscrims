begin;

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

create or replace function public.book_tournament_slot(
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

create or replace function public.set_tournament_operations(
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

revoke all on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) from public, anon;
revoke all on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text, uuid, text, text
) from public, anon;
grant execute on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text
) to authenticated;
grant execute on function public.create_event(
  public.event_type, text, public.game_name, text, text, integer, integer,
  integer, integer, timestamptz, text, text, text, text, uuid, text, text
) to authenticated;

notify pgrst, 'reload schema';

commit;