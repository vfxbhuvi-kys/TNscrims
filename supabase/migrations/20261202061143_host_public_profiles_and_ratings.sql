create table public.host_public_profiles (
  host_id uuid primary key references public.profiles (id) on delete cascade,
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

alter table public.host_public_profiles enable row level security;
revoke all on table public.host_public_profiles from public, anon, authenticated;
grant select on table public.host_public_profiles to anon, authenticated;
grant insert (host_id, youtube_url, instagram_url),
  update (host_id, youtube_url, instagram_url)
  on table public.host_public_profiles to authenticated;

create policy "Anyone can read public host links"
  on public.host_public_profiles for select to anon, authenticated
  using (true);

create policy "Approved hosts create their public links"
  on public.host_public_profiles for insert to authenticated
  with check (
    host_id = (select auth.uid())
    and (select public.current_app_role()) in ('host', 'admin', 'owner')
  );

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

create table public.host_ratings (
  host_id uuid not null references public.profiles (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (host_id, player_id),
  constraint host_ratings_no_self_rating check (host_id <> player_id)
);

alter table public.host_ratings enable row level security;
revoke all on table public.host_ratings from public, anon, authenticated;
grant select (host_id, rating) on table public.host_ratings to anon, authenticated;

create policy "Anyone can read public host ratings"
  on public.host_ratings for select to anon, authenticated
  using (true);

create view public.host_rating_summaries
with (security_invoker = true)
as
select
  host_id,
  round(avg(rating)::numeric, 1) as average_rating,
  count(*)::integer as rating_count
from public.host_ratings
group by host_id;

revoke all on table public.host_rating_summaries from public, anon, authenticated;
grant select on table public.host_rating_summaries to anon, authenticated;

create function public.get_host_rating_status(p_host_id uuid)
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

create function public.submit_host_rating(p_host_id uuid, p_rating smallint)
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

revoke all on function public.get_host_rating_status(uuid) from public, anon, authenticated;
revoke all on function public.submit_host_rating(uuid, smallint) from public, anon, authenticated;
grant execute on function public.get_host_rating_status(uuid) to authenticated;
grant execute on function public.submit_host_rating(uuid, smallint) to authenticated;