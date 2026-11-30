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

revoke all on function public.reconcile_tournament_capacity_after_booking_delete()
  from public, anon, authenticated;