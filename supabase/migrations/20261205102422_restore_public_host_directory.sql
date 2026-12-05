alter table public.host_public_profiles
  add column if not exists host_name text not null default ''
    check (char_length(host_name) <= 50),
  add column if not exists host_logo_path text not null default ''
    check (char_length(host_logo_path) <= 500),
  add column if not exists host_about text not null default ''
    check (char_length(host_about) <= 1000);

create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

create or replace function app_private.sync_public_host_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role in ('host', 'admin', 'owner') then
    insert into public.host_public_profiles (
      host_id,
      host_name,
      host_logo_path,
      host_about
    )
    values (
      new.id,
      coalesce(nullif(trim(new.host_name), ''), nullif(trim(new.display_name), ''), 'Community host'),
      coalesce(new.host_logo_path, ''),
      coalesce(new.host_about, '')
    )
    on conflict (host_id) do update
      set host_name = excluded.host_name,
          host_logo_path = excluded.host_logo_path,
          host_about = excluded.host_about;
  else
    delete from public.host_public_profiles where host_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function app_private.sync_public_host_profile() from public, anon, authenticated;

drop trigger if exists sync_public_host_profile on public.profiles;
create trigger sync_public_host_profile
  after insert or update
  on public.profiles
  for each row execute function app_private.sync_public_host_profile();

delete from public.host_public_profiles as public_profile
where not exists (
  select 1
  from public.profiles as profile
  where profile.id = public_profile.host_id
    and profile.role in ('host', 'admin', 'owner')
);

insert into public.host_public_profiles (
  host_id,
  host_name,
  host_logo_path,
  host_about
)
select
  profile.id,
  coalesce(nullif(trim(profile.host_name), ''), nullif(trim(profile.display_name), ''), 'Community host'),
  coalesce(profile.host_logo_path, ''),
  coalesce(profile.host_about, '')
from public.profiles as profile
where profile.role in ('host', 'admin', 'owner')
on conflict (host_id) do update
  set host_name = excluded.host_name,
      host_logo_path = excluded.host_logo_path,
      host_about = excluded.host_about;

notify pgrst, 'reload schema';
