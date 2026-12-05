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
begin
  if not public.is_staff() then
    raise exception 'Administrator access is required.';
  end if;
  if p_tournament_id is null then
    raise exception 'Tournament is required.';
  end if;
  if char_length(coalesce(p_payment_instructions, '')) > 2000
    or char_length(coalesce(p_payment_qr_path, '')) > 200
    or char_length(coalesce(p_room_id, '')) > 100
    or char_length(coalesce(p_room_password, '')) > 100 then
    raise exception 'Tournament details exceed the allowed length.';
  end if;
  if nullif(trim(p_payment_qr_path), '') is not null
    and trim(p_payment_qr_path) !~* (
      '^' || p_tournament_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](png|jpe?g|webp)$'
    ) then
    raise exception 'Payment QR images must use a supported file path for this tournament.';
  end if;

  insert into public.tournament_operations (
    tournament_id, payment_url, payment_instructions, payment_qr_path, updated_by, updated_at
  )
  values (
    p_tournament_id, '', coalesce(trim(p_payment_instructions), ''),
    coalesce(trim(p_payment_qr_path), ''), auth.uid(), now()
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

notify pgrst, 'reload schema';
