alter table public.bookings
  add column payment_status text not null default 'unpaid'
  check (payment_status in ('unpaid', 'paid'));

create table public.tournament_operations (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  payment_url text not null default '',
  payment_instructions text not null default '',
  room_id text not null default '',
  room_password text not null default '',
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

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

drop policy "Applicants and staff read host applications" on public.host_applications;
create policy "Applicants and owner read host applications"
  on public.host_applications for select to authenticated
  using (user_id = (select auth.uid()) or public.current_app_role() = 'owner');

alter table public.tournament_operations enable row level security;
grant select on public.tournament_operations to authenticated;

create policy "Staff and tournament bookers read tournament operations"
  on public.tournament_operations for select to authenticated
  using (
    public.is_staff()
    or exists (
      select 1 from public.bookings
      where bookings.tournament_id = tournament_operations.tournament_id
        and bookings.player_id = (select auth.uid())
        and bookings.status = 'confirmed'
    )
  );

create function public.set_tournament_operations(
  p_tournament_id uuid,
  p_payment_url text,
  p_payment_instructions text,
  p_room_id text,
  p_room_password text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(public.current_app_role() not in ('admin', 'owner'), true) then
    raise exception 'Administrator access is required.';
  end if;
  if char_length(coalesce(p_payment_url, '')) > 2048
    or char_length(coalesce(p_payment_instructions, '')) > 2000
    or char_length(coalesce(p_room_id, '')) > 100
    or char_length(coalesce(p_room_password, '')) > 100 then
    raise exception 'Tournament details exceed the allowed length.';
  end if;
  if nullif(trim(p_payment_url), '') is not null
    and trim(p_payment_url) !~* '^(https?://|upi://)' then
    raise exception 'Payment links must use https://, http://, or upi://.';
  end if;

  insert into public.tournament_operations (
    tournament_id, payment_url, payment_instructions, room_id, room_password, updated_by, updated_at
  )
  values (
    p_tournament_id, coalesce(p_payment_url, ''), coalesce(p_payment_instructions, ''),
    coalesce(p_room_id, ''), coalesce(p_room_password, ''), auth.uid(), now()
  )
  on conflict (tournament_id) do update
    set payment_url = excluded.payment_url,
        payment_instructions = excluded.payment_instructions,
        room_id = excluded.room_id,
        room_password = excluded.room_password,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;
end;
$$;

create function public.set_booking_payment_status(
  p_booking_id uuid,
  p_payment_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(public.current_app_role() not in ('admin', 'owner'), true) then
    raise exception 'Administrator access is required.';
  end if;
  if p_payment_status not in ('paid', 'unpaid') then
    raise exception 'Invalid payment status.';
  end if;

  update public.bookings
    set payment_status = p_payment_status
    where id = p_booking_id;
  if not found then
    raise exception 'Booking not found.';
  end if;
end;
$$;

revoke all on function public.set_tournament_operations(uuid, text, text, text, text) from public, anon;
revoke all on function public.set_booking_payment_status(uuid, text) from public, anon;
grant execute on function public.set_tournament_operations(uuid, text, text, text, text) to authenticated;
grant execute on function public.set_booking_payment_status(uuid, text) to authenticated;
