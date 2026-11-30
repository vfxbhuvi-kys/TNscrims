---
title: Optimize RLS Policies for Performance
impact: HIGH
impactDescription: 5-10x faster RLS queries with proper patterns
tags: rls, performance, security, optimization
---

## Optimize RLS Policies for Performance

Poorly written RLS policies can cause severe performance issues. Use subqueries and indexes strategically.

**Incorrect (function called for every row):**

```sql
create policy orders_policy on orders
  using (auth.uid() = user_id);  -- auth.uid() called per row!

-- With 1M rows, auth.uid() is called 1M times
```

**Correct (wrap functions in SELECT):**

```sql
create policy orders_policy on orders
  using ((select auth.uid()) = user_id);  -- Called once, cached

-- 100x+ faster on large tables
```

Use security definer functions for complex checks:

`SECURITY DEFINER` functions run with the function owner's privileges, but do
not inherently bypass RLS. RLS still applies when the owner neither owns the
referenced table nor has `BYPASSRLS`; a table owner normally bypasses RLS unless
`FORCE ROW LEVEL SECURITY` is enabled, while a role with `BYPASSRLS` bypasses
it. Use this privilege only when needed, keep the function in a non-exposed
schema, and explicitly authorize every caller.

```sql
-- Create helper function in a private schema
create schema if not exists private;

create or replace function private.is_team_member(team_id bigint)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_members
    -- always check the calling user's identity inside the function
    where team_id = $1 and user_id = (select auth.uid())
  );
$$;

-- The policy's authenticated callers need schema usage and function execution.
revoke execute on function private.is_team_member(bigint)
  from PUBLIC, anon, authenticated, service_role;
grant usage on schema private to authenticated;
grant execute on function private.is_team_member(bigint) to authenticated;

create index team_members_team_id_user_id_idx
  on public.team_members (team_id, user_id);

-- The argument depends on each candidate orders row, so this is correlated
-- and may call the function per row; the scalar subquery does not cache it
-- once for the whole query. The index supports each membership lookup.
create policy team_orders_policy on orders
  using ((select private.is_team_member(orders.team_id)));
```

Always add indexes on columns used in RLS policies:

```sql
create index orders_user_id_idx on orders (user_id);
```

Reference: [RLS Performance](https://supabase.com/docs/guides/database/postgres/row-level-security#rls-performance-recommendations)
