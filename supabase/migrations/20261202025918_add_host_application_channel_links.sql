alter table public.host_applications
  add column youtube_url text not null default ''
    check (
      char_length(youtube_url) <= 2048
      and (
        youtube_url = ''
        or youtube_url ~* '^https://(www\.)?(youtube\.com|youtu\.be)/[^[:space:]]+$'
      )
    ),
  add column instagram_url text not null default ''
    check (
      char_length(instagram_url) <= 2048
      and (
        instagram_url = ''
        or instagram_url ~* '^https://(www\.)?instagram\.com/[^[:space:]]+$'
      )
    );