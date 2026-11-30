alter table public.tournament_operations
  add column payment_qr_path text not null default ''
  check (char_length(payment_qr_path) <= 200);

create table public.tournament_room_details (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  room_id text not null default '' check (char_length(room_id) <= 100),
  room_password text not null default '' check (char_length(room_password) <= 100),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.tournament_room_details (
  tournament_id, room_id, room_password, updated_by, updated_at
)
select tournament_id, room_id, room_password, updated_by, updated_at
from public.tournament_operations
where room_id <> '' or room_password <> '';

drop function public.set_tournament_operations(uuid, text, text, text, text);

alter table public.tournament_operations
  drop column room_id,
  drop column room_password;

alter table public.tournament_room_details enable row level security;
grant select on public.tournament_room_details to authenticated;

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

drop policy "Staff and tournament bookers read tournament operations"
  on public.tournament_operations;
create policy "Staff and paid tournament bookers read payment details"
  on public.tournament_operations for select to authenticated
  using (
    (select public.is_staff())
    or exists (
      select 1
      from public.bookings
      where bookings.tournament_id = tournament_operations.tournament_id
        and bookings.player_id = (select auth.uid())
        and bookings.status = 'confirmed'
        and bookings.entry_fee > 0
    )
  );

revoke select on public.tournament_operations from authenticated;
grant select (
  tournament_id,
  payment_instructions,
  payment_qr_path,
  updated_by,
  updated_at
) on public.tournament_operations to authenticated;

drop policy "Public reads open tournaments" on public.tournaments;
create policy "Public reads open tournaments"
  on public.tournaments for select to anon, authenticated
  using (status in ('open', 'full'));

create policy "Staff read all tournaments"
  on public.tournaments for select to authenticated
  using ((select public.is_staff()));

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

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
values (
  'payment-qr',
  'payment-qr',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Staff and paid tournament bookers read payment QR images"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-qr'
    and (
      (select public.is_staff())
      or exists (
        select 1
        from public.bookings
        join public.tournament_operations
          on tournament_operations.tournament_id = bookings.tournament_id
          and tournament_operations.payment_qr_path = storage.objects.name
        where bookings.tournament_id::text = (storage.foldername(storage.objects.name))[1]
          and bookings.player_id = (select auth.uid())
          and bookings.status = 'confirmed'
          and bookings.entry_fee > 0
      )
    )
  );

create policy "Staff upload payment QR images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  );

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

create policy "Staff delete payment QR images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'payment-qr'
    and (select public.is_staff())
  );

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
      || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpe?g|webp)$'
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

revoke all on function public.set_tournament_operations(uuid, text, text, text, text)
  from public, anon;
grant execute on function public.set_tournament_operations(uuid, text, text, text, text)
  to authenticated;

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

  update public.bookings
    set payment_status = p_payment_status
    where id = p_booking_id;
end;
$$;

revoke all on function public.set_booking_payment_status(uuid, text) from public, anon;
grant execute on function public.set_booking_payment_status(uuid, text) to authenticated;