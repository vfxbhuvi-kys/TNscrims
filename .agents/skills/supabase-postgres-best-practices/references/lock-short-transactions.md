---
title: Keep Transactions Short to Reduce Lock Contention
impact: MEDIUM-HIGH
impactDescription: 3-5x throughput improvement, fewer deadlocks
tags: transactions, locking, contention, performance
---

## Keep Transactions Short to Reduce Lock Contention

Long-running transactions hold locks that block other queries. Keep transactions as short as possible.

**Incorrect (long transaction with external calls):**

```sql
begin;
select * from orders where id = 1 for update;  -- Lock acquired

-- Application makes HTTP call to payment API (2-5 seconds)
-- Other queries on this row are blocked!

update orders set status = 'paid' where id = 1;
commit;  -- Lock held for entire duration
```

**Correct (minimal transaction scope):**

```sql
-- First durably claim one attempt in a short transaction. A unique active
-- constraint on payment_attempts(order_id) (or an atomic conditional order
-- update) prevents two requests from claiming the same pending order. Retries
-- reuse this attempt and its provider idempotency key.
begin;
insert into payment_attempts (order_id, provider_idempotency_key, status)
values ($1, $2, 'claimed')
on conflict (order_id) do nothing
returning id, provider_idempotency_key;
commit;

-- Only the request that claimed the attempt charges, outside a transaction.
-- Reuse the stored provider_idempotency_key for this attempt.
-- Application: await paymentAPI.charge(order, { idempotencyKey })
-- Store definitive provider failures as failed; reconcile ambiguous outcomes
-- by querying the provider with the same idempotency key before retrying.

-- Persist the result in a new short transaction. If the provider succeeds
-- but this write fails, retry/reconcile by the same key; do not make a new
-- charge. A recovery worker should query the provider and repair the attempt.
begin;
update payment_attempts
set status = $1, provider_payment_id = $2, updated_at = now()
where id = $3 and status = 'claimed';
commit;
```

Use `statement_timeout` to limit each statement, not the idle time between
statements in an open transaction. Configure `idle_in_transaction_session_timeout`
separately to bound that idle period.

```sql
-- Abort each statement that runs longer than 30 seconds
set statement_timeout = '30s';

-- SET LOCAL only applies inside the active transaction
begin;
set local statement_timeout = '5s';
select * from orders where id = 1;
commit;
```

Reference: [Transaction Management](https://www.postgresql.org/docs/current/tutorial-transactions.html)
