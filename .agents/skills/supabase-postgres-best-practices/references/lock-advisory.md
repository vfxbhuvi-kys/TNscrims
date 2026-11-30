---
title: Use Advisory Locks for Application-Level Locking
impact: MEDIUM
impactDescription: Efficient coordination without row-level lock overhead
tags: advisory-locks, coordination, application-locks
---

## Use Advisory Locks for Application-Level Locking

Advisory locks provide application-level coordination without requiring database rows to lock.

**Incorrect (creating rows just for locking):**

```sql
-- Creating dummy rows to lock on
create table resource_locks (
  resource_name text primary key
);

insert into resource_locks values ('report_generator');

-- Lock by selecting the row
select * from resource_locks where resource_name = 'report_generator' for update;
```

**Correct (advisory locks):**

```sql
-- Transaction-level lock: acquisition, exclusive work, and release stay on
-- the same transaction, including when using transaction-mode pooling.
begin;
select pg_advisory_xact_lock(hashtext('report_generator'));
-- ... do work ...
commit;  -- Lock automatically released

begin;
select pg_advisory_xact_lock(hashtext('daily_report'));
-- ... do work ...
commit;
```

Try-lock for non-blocking operations:

```sql
-- Returns immediately with true/false instead of waiting; keep work in the
-- transaction holding the lock.
begin;
select pg_try_advisory_xact_lock(hashtext('resource_name'));

-- Use in application, then commit or roll back either way.
if (acquired) {
  -- Do work
} else {
  -- Skip or retry later
}
commit;
```

Reference: [Advisory Locks](https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS)
