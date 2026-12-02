BEGIN;
SELECT plan(33);

insert into auth.users (id, email)
values
  ('10000000-0000-0000-0000-000000000001', 'host@example.test'),
  ('10000000-0000-0000-0000-000000000002', 'player@example.test'),
  ('10000000-0000-0000-0000-000000000003', 'stranger@example.test');

update public.profiles
set role = 'host', host_name = 'Arena Host'
where id = '10000000-0000-0000-0000-000000000001';

insert into public.tournaments (
  id, title, event_type, game, mode, map, entry_fee, prize_pool,
  max_teams, booked_teams, players_per_team, start_at, rules, host_id,
  host_name, status
)
values (
  '20000000-0000-0000-0000-000000000001', 'Past Scrim', 'scrim',
  'PUBG Mobile', 'Squad TPP', 'Erangel', 0, 0,
  10, 1, 4, now() - interval '1 day', '', '10000000-0000-0000-0000-000000000001',
  'Arena Host', 'closed'
);

insert into public.bookings (
  id, tournament_id, tournament_title, host_id, player_id, player_email,
  team_name, game_id, status, entry_fee, slot_number, booker_name
)
values (
  '30000000-0000-0000-0000-000000000001',
  '20000000-0000-0000-0000-000000000001', 'Past Scrim',
  '10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000002',
  'player@example.test', 'Test Team', 'player-1', 'confirmed', 0, 1, 'Player'
);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.host_public_profiles'::regclass),
  'RLS is enabled on public host profiles'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.host_ratings'::regclass),
  'RLS is enabled on host ratings'
);
select ok(
  has_table_privilege('anon', 'public.host_public_profiles', 'select'),
  'anonymous users can read public host profiles'
);
select ok(
  not has_table_privilege('anon', 'public.host_public_profiles', 'insert,update,delete'),
  'anonymous users cannot write public host profiles'
);
select ok(
  has_column_privilege('authenticated', 'public.host_public_profiles', 'host_id', 'insert')
    and has_column_privilege('authenticated', 'public.host_public_profiles', 'host_id', 'update')
    and has_column_privilege('authenticated', 'public.host_public_profiles', 'instagram_url', 'update'),
  'authenticated users have the grants needed to manage host links'
);
select ok(
  not has_table_privilege('authenticated', 'public.host_public_profiles', 'delete'),
  'hosts cannot delete public profile rows'
);
select ok(
  has_column_privilege('anon', 'public.host_ratings', 'host_id', 'select'),
  'anonymous users can read rating host IDs'
);
select ok(
  has_column_privilege('anon', 'public.host_ratings', 'rating', 'select'),
  'anonymous users can read rating values'
);
select ok(
  not has_column_privilege('anon', 'public.host_ratings', 'player_id', 'select'),
  'anonymous users cannot read reviewer identities'
);
select ok(
  not has_table_privilege('authenticated', 'public.host_ratings', 'insert,update,delete'),
  'ratings can only be written through the validation function'
);
select ok(
  not has_table_privilege('anon', 'public.host_ratings', 'insert,update,delete'),
  'anonymous users cannot write ratings'
);
select ok(
  has_table_privilege('anon', 'public.host_rating_summaries', 'select'),
  'anonymous users can read rating summaries'
);
select ok(
  has_function_privilege('authenticated', 'public.get_host_rating_status(uuid)', 'execute'),
  'authenticated users can check their rating eligibility'
);
select ok(
  not has_function_privilege('anon', 'public.get_host_rating_status(uuid)', 'execute'),
  'anonymous users cannot inspect rating eligibility'
);
select ok(
  has_function_privilege('authenticated', 'public.submit_host_rating(uuid,smallint)', 'execute'),
  'authenticated users can submit ratings through the function'
);
select ok(
  not has_function_privilege('anon', 'public.submit_host_rating(uuid,smallint)', 'execute'),
  'anonymous users cannot submit ratings'
);

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
select results_eq(
  $$insert into public.host_public_profiles (host_id, youtube_url, instagram_url)
    values (
      '10000000-0000-0000-0000-000000000001',
      'https://youtube.com/@arena',
      ''
    )
    returning youtube_url$$,
  array['https://youtube.com/@arena'],
  'an approved host can create their public links'
);
select results_eq(
  $$update public.host_public_profiles
    set instagram_url = 'https://instagram.com/arena'
    where host_id = '10000000-0000-0000-0000-000000000001'
    returning instagram_url$$,
  array['https://instagram.com/arena'],
  'an approved host can update their public links'
);
select throws_ok(
  $$update public.host_public_profiles
    set youtube_url = 'https://example.com/arena'
    where host_id = '10000000-0000-0000-0000-000000000001'$$,
  '23514',
  null,
  'public links are restricted to the supported HTTPS providers'
);
select throws_ok(
  $$insert into public.host_public_profiles (host_id, youtube_url, instagram_url)
    values (
      '10000000-0000-0000-0000-000000000003',
      'https://youtube.com/@stranger',
      ''
    )$$,
  '42501',
  null,
  'a host cannot create public links for another account'
);

set local role anon;
select is(
  (select youtube_url from public.host_public_profiles
   where host_id = '10000000-0000-0000-0000-000000000001'),
  'https://youtube.com/@arena',
  'anonymous users can read explicitly public host links'
);
select ok(
  (select rating_count from public.host_rating_summaries
   where host_id = '10000000-0000-0000-0000-000000000001') is null,
  'hosts without ratings have no published summary row'
);

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000003';
select is_empty(
  $$update public.host_public_profiles
    set instagram_url = ''
    where host_id = '10000000-0000-0000-0000-000000000001'
    returning host_id$$,
  'another authenticated user cannot update a host profile'
);
select is(
  (select instagram_url from public.host_public_profiles
   where host_id = '10000000-0000-0000-0000-000000000001'),
  'https://instagram.com/arena',
  'a denied update leaves the host links unchanged'
);
select is(
  (select can_rate from public.get_host_rating_status(
    '10000000-0000-0000-0000-000000000001'
  )),
  false,
  'a player without a past booking cannot rate a host'
);
select throws_ok(
  $$select public.submit_host_rating(
      '10000000-0000-0000-0000-000000000001',
      4::smallint
    )$$,
  'P0001',
  'A booking for a past, non-cancelled event is required to rate this host.',
  'a player without an eligible booking cannot submit a rating'
);

set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000002';
select is(
  (select can_rate from public.get_host_rating_status(
    '10000000-0000-0000-0000-000000000001'
  )),
  true,
  'a player with a past booking can rate the host'
);
select lives_ok(
  $$select public.submit_host_rating(
      '10000000-0000-0000-0000-000000000001',
      5::smallint
    )$$,
  'a verified player can submit a rating'
);
set local role anon;
select is(
  (select rating_count from public.host_rating_summaries
   where host_id = '10000000-0000-0000-0000-000000000001'),
  1,
  'the published summary counts verified ratings'
);
select is(
  (select average_rating from public.host_rating_summaries
   where host_id = '10000000-0000-0000-0000-000000000001'),
  5.0::numeric,
  'the published summary averages verified ratings'
);
set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000002';
select is(
  (select has_rated from public.get_host_rating_status(
    '10000000-0000-0000-0000-000000000001'
  )),
  true,
  'the player can see that their rating was recorded'
);
select throws_ok(
  $$select public.submit_host_rating(
      '10000000-0000-0000-0000-000000000001',
      4::smallint
    )$$,
  'P0001',
  'You have already rated this host.',
  'each player can rate a host only once'
);

set local request.jwt.claim.sub = '10000000-0000-0000-0000-000000000001';
select is(
  (select can_rate from public.get_host_rating_status(
    '10000000-0000-0000-0000-000000000001'
  )),
  false,
  'hosts cannot rate their own profile'
);

SELECT * FROM finish();
ROLLBACK;
