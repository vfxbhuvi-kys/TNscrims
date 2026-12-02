begin;
select plan(3);

insert into auth.users (id, email)
values
  ('40000000-0000-0000-0000-000000000001', 'poster-host@example.test'),
  ('40000000-0000-0000-0000-000000000002', 'poster-admin@example.test');

update public.profiles set role = 'host', host_name = 'Poster Host'
where id = '40000000-0000-0000-0000-000000000001';
update public.profiles set role = 'admin', host_name = 'Poster Admin'
where id = '40000000-0000-0000-0000-000000000002';

set local role authenticated;
set local request.jwt.claim.sub = '40000000-0000-0000-0000-000000000001';
select throws_ok(
  $$select public.create_event(
      'tournament', 'Host Tournament', 'PUBG Mobile', 'Squad TPP', 'Erangel',
      0, 0, 2, 4, now() + interval '1 day', '', '', '', ''
    )$$,
  'P0001',
  'Only administrators can create tournaments.',
  'hosts cannot create tournaments or upload tournament posters'
);
select is(
  (
    with created as (
      select public.create_event(
        'scrim', 'Host Scrim', 'PUBG Mobile', 'Squad TPP', 'Erangel',
        0, 0, 2, 4, now() + interval '1 day', '', '', '', ''
      ) as event_id
    )
    select host_id from public.tournaments where id = (select event_id from created)
  ),
  '40000000-0000-0000-0000-000000000001'::uuid,
  'hosts can continue publishing scrims as themselves'
);

set local request.jwt.claim.sub = '40000000-0000-0000-0000-000000000002';
select throws_ok(
  $$select public.create_event(
      'tournament', 'Admin Tournament', 'PUBG Mobile', 'Squad TPP', 'Erangel',
      0, 0, 2, 4, now() + interval '1 day', '', '', '', ''
    )$$,
  'P0001',
  'Upload the tournament, invited slots, and rules posters.',
  'admins can create tournaments but must provide all three posters'
);

select * from finish();
rollback;
