---
title: Enable Row Level Security for Multi-Tenant Data
impact: CRITICAL
impactDescription: Database-enforced tenant isolation, prevent data leaks
tags: rls, row-level-security, multi-tenant, security
---

## Enable Row Level Security for Multi-Tenant Data

Row Level Security (RLS) enforces data access at the database level, ensuring users only see their own data.

**Incorrect (application-level filtering only):**

```sql
-- Relying only on application to filter
select * from orders where user_id = $current_user_id;

-- Bug or bypass means all data is exposed!
select * from orders;  -- Returns ALL orders
```

**Correct (database-enforced RLS):**

```sql
create table public.orders (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id)
);

grant select, update on public.orders to authenticated;

-- Enable RLS on the table
alter table public.orders enable row level security;

-- Create policy for users to see only their orders
create policy orders_user_policy on public.orders
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Force RLS even for table owners
alter table public.orders force row level security;
```

Alternative policy definition (use instead of the preceding policy, not in
addition to it):

```sql
drop policy if exists orders_user_policy on public.orders;
create policy orders_user_policy on public.orders for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
```

Reference: [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
