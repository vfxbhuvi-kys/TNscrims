alter table public.bookings
  add column if not exists phone_number text not null default '',
  add column if not exists payment_proof_path text not null default '',
  add column if not exists payment_proof_submitted_at timestamptz;

create index if not exists bookings_payment_review
  on public.bookings (tournament_id, payment_status, created_at desc)
  where entry_fee > 0;

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
values (
  'payment-proofs',
  'payment-proofs',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Players upload their own payment proofs" on storage.objects;
create policy "Players upload their own payment proofs"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-proofs'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and exists (
      select 1
      from public.bookings
      where bookings.id::text = (storage.foldername(name))[2]
        and bookings.player_id = (select auth.uid())
        and bookings.entry_fee > 0
        and bookings.payment_status = 'unpaid'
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
    and exists (
      select 1
      from public.bookings
      where bookings.id::text = (storage.foldername(name))[2]
        and bookings.player_id = (select auth.uid())
        and bookings.entry_fee > 0
        and bookings.payment_status = 'unpaid'
        and bookings.payment_proof_path is distinct from storage.objects.name
    )
  );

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
      || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpe?g|webp)$'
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

revoke all on function public.submit_booking_payment_proof(uuid, text, text)
  from public, anon;
grant execute on function public.submit_booking_payment_proof(uuid, text, text)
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

revoke all on function public.set_booking_payment_status(uuid, text)
  from public, anon;
grant execute on function public.set_booking_payment_status(uuid, text)
  to authenticated;
