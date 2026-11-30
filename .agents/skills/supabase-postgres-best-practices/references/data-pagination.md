---
title: Use Cursor-Based Pagination Instead of OFFSET
impact: MEDIUM-HIGH
impactDescription: Avoids scanning skipped rows when a matching index is available
tags: pagination, cursor, keyset, offset, performance
---

## Use Cursor-Based Pagination Instead of OFFSET

OFFSET-based pagination scans all skipped rows, getting slower on deeper pages.
Keyset pagination seeks efficiently only when an index matches the query's
filters and ordering; it is not O(1) without that index.

**Incorrect (OFFSET pagination):**

```sql
-- Page 1: scans 20 rows
select * from products order by id limit 20 offset 0;

-- Page 100: scans 2000 rows to skip 1980
select * from products order by id limit 20 offset 1980;

-- Page 10000: scans 200,000 rows!
select * from products order by id limit 20 offset 199980;
```

**Correct (cursor/keyset pagination):**

```sql
-- Page 1: get first 20
select * from products order by id limit 20;
-- Application stores last_id = 20

-- Page 2: start after last ID
-- The primary-key index supports this cursor and ordering.
select * from products where id > 20 order by id limit 20;
-- With the index, avoids scanning rows skipped by earlier pages.

-- Page 10000: work remains tied to the index seek and returned rows
select * from products where id > 199980 order by id limit 20;
```

For multi-column sorting:

```sql
-- Both sort columns must be NOT NULL, and the index must match the ordering.
create index products_created_at_id_idx on products (created_at, id);

select * from products
where (created_at, id) > ('2024-01-15 10:00:00', 12345)
order by created_at, id
limit 20;
```

Tuple comparisons involving a NULL sort value evaluate to unknown and can stop
pagination from advancing. Declare cursor columns `NOT NULL`, as assumed above,
or write explicit null-aware predicates that include NULL rows and advance from
a cursor whose sort value is NULL.

Reference: [Pagination](https://supabase.com/docs/guides/database/pagination)
