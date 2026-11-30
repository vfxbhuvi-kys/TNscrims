---
title: Set Appropriate Connection Limits
impact: CRITICAL
impactDescription: Prevent database crashes and memory exhaustion
tags: connections, max-connections, limits, stability
---

## Set Appropriate Connection Limits

Too many connections exhaust memory and degrade performance. Set limits based on available resources.

**Incorrect (unlimited or excessive connections):**

```sql
-- Default max_connections = 100, but often increased blindly
show max_connections;  -- 500 (way too high for 4GB RAM)

-- Each connection uses 1-3MB RAM
-- 500 connections * 2MB = 1GB just for connections!
-- Out of memory errors under load
```

**Correct (calculate based on resources):**

```sql
-- Formula: max_connections = (RAM in MB / 5MB per connection) - reserved
-- For 4GB RAM: (4096 / 5) - 10 = ~800 theoretical max
-- But practically, 100-200 is better for query performance

-- Recommended settings for 4GB RAM
alter system set max_connections = 100;
-- max_connections is a postmaster setting: restart PostgreSQL, then verify it
show max_connections;

-- Size work_mem from measured workload and total memory budget, not only
-- max_connections: each session can run multiple sorts or hashes, and parallel
-- workers multiply this usage. Leave memory for shared buffers and the OS.
alter system set work_mem = '8MB';
```

`work_mem` is a per-operation limit, so several active operations in one query
can each use that amount. Estimate concurrent sorts and hashes, parallel
workers, and other database memory use before changing it; the product of
`work_mem` and connection count is not a reliable upper bound.

Monitor connection usage:

```sql
select count(*), state from pg_stat_activity group by state;
```

Reference: [Database Connections](https://supabase.com/docs/guides/platform/performance#connection-management)
