---
title: Use Lowercase Identifiers for Compatibility
impact: MEDIUM
impactDescription: Avoid case-sensitivity bugs with tools, ORMs, and AI assistants
tags: naming, identifiers, case-sensitivity, schema, conventions
---

## Use Lowercase Identifiers for Compatibility

PostgreSQL folds unquoted identifiers to lowercase. Quoted mixed-case identifiers require quotes forever and cause issues with tools, ORMs, and AI assistants that may not recognize them.

**Incorrect (mixed-case identifiers):**

```sql
-- Quoted identifiers preserve case but require quotes everywhere
CREATE TABLE "Users" (
  "userId" bigint PRIMARY KEY,
  "firstName" text,
  "lastName" text
);

-- Must always quote or queries fail
SELECT "firstName" FROM "Users" WHERE "userId" = 1;

-- This fails - Users becomes users without quotes
SELECT firstName FROM Users;
-- ERROR: relation "users" does not exist
```

**Correct (lowercase snake_case):**

```sql
-- Unquoted lowercase identifiers are portable and tool-friendly
CREATE TABLE users (
  user_id bigint PRIMARY KEY,
  first_name text,
  last_name text
);

-- Works without quotes, recognized by all tools
SELECT first_name FROM users WHERE user_id = 1;
```

Common sources of mixed-case identifiers:

```sql
-- ORMs often generate quoted camelCase - configure them to use snake_case
-- Migrations from other databases may preserve original casing
-- Some GUI tools quote identifiers by default - disable this

-- PostgreSQL 15+: preserve the underlying table's RLS as the view caller.
ALTER TABLE public."Users" ENABLE ROW LEVEL SECURITY;
-- Define policies on public."Users" for the intended API roles before granting
-- access; security_invoker does not replace those policies.
CREATE VIEW public.users WITH (security_invoker = true) AS
  SELECT "userId" AS user_id, "firstName" AS first_name FROM public."Users";
GRANT SELECT ON public."Users" TO authenticated;
GRANT SELECT ON public.users TO authenticated;

-- PostgreSQL 14 and earlier: keep the compatibility view in an unexposed
-- schema, or revoke view access from anon/authenticated. Do not expose a
-- default-owner view that bypasses the underlying table's RLS.
```

For views in an exposed schema, grant access and define RLS policies on the
underlying tables to match the intended access model. On PostgreSQL 15+, a
`security_invoker` view requires the invoking role to have the underlying
table privileges; RLS then determines which rows it can see.

Reference: [Identifiers and Key Words](https://www.postgresql.org/docs/current/sql-syntax-lexical.html#SQL-SYNTAX-IDENTIFIERS)
