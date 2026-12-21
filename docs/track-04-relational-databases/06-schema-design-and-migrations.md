---
title: "Schema Design Patterns & Zero-Downtime Migrations"
description: "SQL schema patterns (soft deletes, audit logs, JSONB, partitioning) and zero-downtime expand/contract migrations, safe backfills, and DDL."
---

# Schema Design Patterns & Zero-Downtime Migrations

> Production e schema change kora mane cholonto airplane er engine replace kora — ekta bhul `ALTER TABLE` 50M-row table ke 12 minute lock kore puro checkout flow down kore dite pare. Ei module e amra production-grade SQL schema pattern ar zero-downtime migration engineering shikhbo.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e `orders` table e 80 million row ache, ar peak hour e 4,500 requests per second (RPS) cholche. Product team duita notun requirement dilo: ek, user order delete korleo accounting er jonno history rakhte hobe; dui, `total_amount` column ta `NUMERIC(10,2)` theke `BIGINT` (`total_cents`) e migrate korte hobe. Ekjon engineer raat 11 tay direct ekta `ALTER TABLE orders ALTER COLUMN total_amount TYPE BIGINT` chalalo. 10 second er moddhe ki holo?

- PostgreSQL table rewrite shuru korlo ar `ACCESS EXCLUSIVE` lock dhore rakhlo — puro table e shob read ar write freeze hoye gelo.
- Connection pool er shob 200 connection lock queue te atke gelo; checkout API p99 latency 45ms theke 30s timeout e jump korlo.
- Deploy rollback korar cheshta korleo parlo na, karon purono app v1 ar notun app v2 ekshathe same database e hit korchilo ar schema mismatch e 500 error throw korchilo.

Ei problem ta shudhu migration er na — bad schema pattern o ekibhabe production ke dhire dhire paralyze kore. Shurute `deleted_at` diye soft delete boshale 6 mash por dekha jay unique email constraint broken, index size double hoye gese, ar keu `WHERE deleted_at IS NULL` bhule gele deleted user login korte parche. Polymorphic `commentable_type` + `commentable_id` boshale database foreign key enforce korte pare na, fole lakh lakh orphan row jome jay.

Ekta real-world analogy bhabun: ekta busy highway bridge er purono deck replace korte hole apni bridge bhenge 6 mash traffic bondho rakhen na. Age pashe notun lane banan (**expand**), traffic dhire dhire notun lane e shift koren (**migrate**), purono lane khali hole bhenge felen (**contract**). Database schema evolution o exactly ei philosophy te chole — backward-compatible additive change age, tarpor dual-write ar batched backfill, shobsheshe cleanup.

Real systems e Stripe, Shopify, GitHub, ar Uber er moto company gulo protidin shoto shoto schema migration deploy kore ek second o downtime chhara. Interview teo senior backend engineer der kache shudhu "ER diagram anko" bola hoy na — ask kora hoy: *"500M row er table e notun `NOT NULL` column kivabe add korbe ar purono data backfill korbe lock chhara?"* Ei module e amra sei dui dik-i — **battle-tested schema patterns** ar **zero-downtime migration mechanics** — step by step dissect korbo.

## 2. Architecture & Visual Diagram

Zero-downtime migration er core holo **Expand/Contract** (Parallel Change) pattern, jekhane rolling deployment er shomoy purono application version (App v1) ar notun version (App v2) ekshathe kono error chhara same database use korte pare ([Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)).

```mermaid
flowchart LR
  subgraph P1["Phase 1: Expand"]
    E1["Additive DDL (nullable col / new table)"]
    E2["App v1 keeps running safely"]
    E1 --> E2
  end

  subgraph P2["Phase 2: Dual-Write & Backfill"]
    M1["Deploy App v2 (writes old + new)"]
    M2["Batched Backfill Worker (keyset chunks)"]
    M3["Throttle on Replication Lag"]
    M1 --> M2
    M2 --> M3
  end

  subgraph P3["Phase 3: Switch & Validate"]
    S1["Verify Data Parity (0 diffs)"]
    S2["Deploy App v3 (reads new, stops old write)"]
    S3["Add NOT VALID Constraint + VALIDATE"]
    S1 --> S2 --> S3
  end

  subgraph P4["Phase 4: Contract"]
    C1["Confirm Zero Traffic on Old Col"]
    C2["Drop Old Column / Table"]
    C1 --> C2
  end

  P1 --> P2 --> P3 --> P4
```

**Diagram walkthrough:**

- **Phase 1 (Expand):** Shudhu backward-compatible DDL run hoy (nullable column, notun table, ba `CREATE INDEX CONCURRENTLY`). App v1 ei notun column ke ignore kore, tai zero breakage.
- **Phase 2 (Dual-Write & Backfill):** App v2 deploy hoy ja protiti notun write e purono ar notun dui jaygay-i data lekhe (ba database trigger diye sync kore). Parallel e ekta throttled background worker purono historical row gulo 1,000–5,000 row er batch e backfill kore, jate primary database CPU ba replica lag spike na kore.
- **Phase 3 (Switch & Validate):** Parity checker confirm kore purono ar notun data 100% match kore. Tarpor App v3 deploy hoy ja notun column theke read kore ar purono column e write bondho kore. `NOT NULL` ba `CHECK` constraint `NOT VALID` mode e add kore pore `VALIDATE CONSTRAINT` chalano hoy — jate table lock na hoy.
- **Phase 4 (Contract):** Monitoring e confirm hole je kono pod ba analytics query purono column use korche na, tokhon separate release e purono column drop kora hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Soft Deletes vs Archival Patterns

Soft delete mane `DELETE FROM users WHERE id = 42` na chaliye row te `deleted_at TIMESTAMPTZ NULL` (ba `is_deleted BOOLEAN`) set kora. Sunte simple lagleo production e etar 5 ta serious engineering cost ache:

1. **Unique constraints break kore:** `UNIQUE(email)` thakle user account delete korar por same email diye abar sign up korte parbe na. Fix holo **partial unique index**: `CREATE UNIQUE INDEX idx_users_active_email ON users (email) WHERE deleted_at IS NULL;` ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)). Note: PostgreSQL 15+ e `UNIQUE NULLS NOT DISTINCT` thakleo sheta active row der jonno kaj kore na karon multiple active user er `deleted_at` holo `NULL`.
2. **Foreign key cascades ar integrity haray:** Parent row soft-delete korle `ON DELETE CASCADE` fire hoy na. Child row gulo "active" theke jay, fole orphan order ba invoice dekha jay.
3. **Every query te filter leak:** Kono developer jodi ekta report query te `AND deleted_at IS NULL` bhule jay, tahole deleted data user er dashboard e chole ashe. PostgreSQL Row-Level Security (RLS) ba database view diye eta mitigate kora jay, kintu query planner er jonno index design aro complex hoy.
4. **Table bloat ar cache pollution:** 3 bochor por table er 60% row jodi deleted hoy, tahole sequential scan ar B-tree index er majority hissa dead business data dhore rakhe, ja `shared_buffers` hit ratio 99% theke 85% e namiye ante pare.
5. **GDPR / compliance conflict:** EU GDPR "Right to Erasure" chaile PII (name, email, phone) sachha-i delete ba irreversibly anonymize korte hoy; shudhu `deleted_at` set korle compliance audit fail hoy.

**Better alternative:** High-churn table e **Archive Table** (`orders_archive`) ba CDC stream diye cold storage (S3/Parquet) e pathiye primary table theke hard-delete korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)). Soft delete shudhu tokhon-i rakhun jokhon user-facing "Undo / Trash Bin (30 days)" feature dorkar, ar ekta scheduled job 30 din por expired row gulo archive kore hard-delete kore.

### 3.2 Audit & History Tables

Financial, healthcare, ba multi-tenant SaaS app e proshno ashe: *"Ke, kokhon, kon field er value ki theke ki change korlo?"* Etar tin ta standard pattern ache:

1. **Append-only Trigger Audit Log (`audit_logs`):** Protiti `INSERT`/`UPDATE`/`DELETE` e ekta PostgreSQL `AFTER` trigger `OLD` ar `NEW` row ke `JSONB` hisebe ekta immutable `audit_logs` table e lekhe, shathe `txid_current()`, `changed_at`, ar session setting (`current_setting('app.actor_id', true)`) theke actor identity capture kore. Advantage: kono admin SQL script ba background job database change korleo audit miss hoy na.
2. **Temporal / SCD Type 2 History Table (`prices_history`):** Jokhon point-in-time SQL query lagbe (*"2026-01-15 tarikh e product #99 er price koto chilo?"*), tokhon protiti version e `valid_range TSTZRANGE` column rakha hoy ar PostgreSQL `EXCLUDE USING gist (product_id WITH =, valid_range WITH &&)` constraint diye overlapping time window database level e impossible kora hoy.
3. **Application-level Domain Audit Events:** Business intent capture kore (e.g., `INVOICE_VOIDED_BY_MANAGER` with `reason` string ar `ip_address`), ja database trigger e direct thake na.

**Performance math:** Trigger audit log protiti write e ekta extra `INSERT` jog kore, mane write IOPS ar WAL volume prai **1.8x–2.2x** bere jay. Tai `audit_logs` table ke oboshshoi **monthly RANGE partition** korte hoy, minimal index rakhte hoy (shudhu `(entity_type, entity_id, changed_at)`), ar 12–24 mash por purono partition detach kore cold storage e archive korte hoy.

### 3.3 Polymorphic Associations

E-commerce ba social platform e ekta `comments` table multiple parent table (`posts`, `videos`, `products`) er shathe link hote pare. ORM gulo (Rails, Laravel, Prisma) ekta shortcut promote kore:

```text
comments(id, body, commentable_type TEXT, commentable_id BIGINT)
```

**Keno eta relational anti-pattern?** Database `commentable_id` er upor kono `FOREIGN KEY` constraint boshate pare na, karon target table runtime value (`commentable_type`) er upor depend kore. Result: parent delete hole orphan comment jome, typo (`'Post'` vs `'post'`) data corrupt kore, ar SQL join korte `LEFT JOIN` chain ba `UNION ALL` likhte hoy ja query planner er jonno baje plan banay.

**Tin ta clean relational solution:**

| Pattern | Schema Structure | Foreign Key Integrity | Best Fit |
|---|---|---|---|
| **Exclusive Arcs** | `post_id BIGINT REFERENCES posts`, `video_id BIGINT REFERENCES videos` + `CHECK` ensuring exactly 1 is non-null | 100% enforced | 2–5 ta stable parent type thakle |
| **Reverse Join Tables** | `post_comments(post_id, comment_id)`, `video_comments(video_id, comment_id)` | 100% enforced | Parent type onek (5–20+) ba future e barle |
| **Shared Supertype Table** | `commentables(id, entity_type)` parent table; `posts.commentable_id` ar `comments.commentable_id` dui-i etake reference kore | 100% enforced | Shared behavior/metadata (owner, visibility) shob type e common hole |

### 3.4 JSONB vs Structured Columns

PostgreSQL e `JSON` holo plain text (whitespace preserve kore, protiti read e re-parse hoy), ar `JSONB` holo binary decomposed format (duplicate key remove kore, slightly slower insert, onek faster read, ar GIN indexing support kore).

**Under the hood limits of JSONB:**

- **No per-key planner statistics:** PostgreSQL `ANALYZE` normal column er jonno `pg_stats` e histogram ar Most Common Values (MCV) rakhe, kintu `JSONB` er bhitore specific key er value distribution track kore na ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)). Tai `WHERE metadata->>'country' = 'BD'` er jonno planner hardcoded default selectivity (~0.5%–1%) guess kore, ja 50M row table e disastrous Nested Loop join choose korte pare.
- **TOAST overhead & full-blob rewrite:** Ekta JSONB value ~2 KB cross korle PostgreSQL shetake out-of-line **TOAST** table e compress kore rakhe. Protiti update e ekta chhoto boolean flip korleo puro JSONB blob decompress, modify, re-compress hoye notun tuple version likhe — WAL bloat ar CPU spike hoy.
- **GIN Index cost:** `CREATE INDEX ON events USING gin (payload jsonb_path_ops)` `@>` containment query te 10x–50x fast, kintu GIN index write amplification onek beshi ar `fastupdate` pending list flush howar shomoy periodic latency spike dey.

**Rule of thumb (The Hybrid Pattern):** Core domain field (IDs, timestamps, status, foreign keys, money, filter/sort columns) **always** typed SQL column e rakhun. Truly variable, sparse, ba third-party payload (Stripe webhook JSON, user UI preferences, custom form answers) `JSONB` e rakhun. Kono JSONB key jodi pore hot query predicate hoye jay, shetake **Generated Stored Column** (`status TEXT GENERATED ALWAYS AS (payload->>'status') STORED`) e promote kore normal B-tree index din — planner statistics o paben, schema flexibility o thakbe.

### 3.5 Enums vs Lookup Tables

Fixed set of values (order status, currency, plan tier) store korar tin ta upay ache:

1. **PostgreSQL Native `ENUM` (`CREATE TYPE order_status AS ENUM (...)`):** Disk e shudhu **4 bytes** (OID integer) ney, memory-efficient ar type-safe. Kintu evolution painful: value delete kora direct possible na (full type recreate ar table rewrite lage), value rename korle app deploy er shathe strict coordination lage, ar extra attribute (like `is_terminal BOOLEAN`, `display_label TEXT`) attach kora jay na.
2. **Lookup (Reference) Table (`order_statuses(code TEXT PRIMARY KEY, label TEXT, is_terminal BOOLEAN)` + FK):** Runtime e `INSERT` diye notun status add kora jay zero DDL lock e, rich metadata rakha jay, ar business analyst direct query korte pare. Trade-off: protiti insert e ekta lightweight FK index lookup lage ar human-readable label pete join lage (though natural short code like `'PAID'` use korle most query te join lage na).
3. **`TEXT` + `CHECK` Constraint:** `status TEXT NOT NULL CHECK (status IN ('PENDING', 'PAID', 'SHIPPED'))`. Notun status add korte notun `CHECK` constraint `NOT VALID` kore add, `VALIDATE CONSTRAINT`, tarpor purono constraint drop — 100% zero-downtime ar lookup table er extra join chhara.

**Production verdict:** Static, rarely-changing technical enum (like `http_method`, `currency_code`) hole `TEXT` + `CHECK` ba native `ENUM` fine. Product/business workflow state (like `order_status`, `subscription_tier`) hole **Lookup Table** ba `TEXT` + `CHECK` choose korun.

### 3.6 Time-Series Data in SQL & Table Partitioning

IoT telemetry, clickstream, audit logs, ba payment ledger er moto append-only time-series table gulo 10M–100M row/day grow kore. Plain single table 200 GB cross korle tinti crisis dekha dey:

- B-tree index size RAM (`shared_buffers`) er cheye boro hoye jay, fole protiti insert random disk I/O trigger kore ar write throughput 80% pore jay.
- Retention cleanup (`DELETE FROM events WHERE created_at < NOW() - INTERVAL '90 days'`) millions of dead tuple toiri kore; `AUTOVACUUM` hours dhore disk IOPS kheye fele ar space OS e return kore na ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
- Full table maintenance (`VACUUM`, `ANALYZE`, index rebuild) ghontar por ghonta chole.

**Declarative Table Partitioning (PostgreSQL 16)** ekta logical table ke physical child table e bhag kore (single-node partitioning; multi-node horizontal distribution er jonno dekhun [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)):

- **RANGE partitioning:** Time-series er gold standard (`PARTITION BY RANGE (created_at)` — daily ba monthly child table).
- **LIST partitioning:** Discrete tenant region (`'us-east'`, `'eu-west'`) ba status bucket er jonno.
- **HASH partitioning:** Uniform bucket distribution er jonno (`MODULUS 16, REMAINDER 0..15`), jokhon kono natural range key nai.

**Partitioning er 3 ta superpower ar 2 ta hard constraint:**

1. **Instant Retention (O(1) Drop):** 90 din purono data delete korte `DELETE` chalate hoy na — `ALTER TABLE events DETACH PARTITION events_2025_10 CONCURRENTLY;` followed by `DROP TABLE events_2025_10;` millisecond e 50 GB space free kore, zero dead tuple ar zero VACUUM storm.
2. **Partition Pruning + Hot Working Set:** `WHERE created_at >= '2026-12-01'` query shudhu December er partition ar tar chhoto B-tree index scan kore — oi hot index ta purotai RAM e fit hoy.
3. **BRIN Indexes for Time-Series:** Append-only timestamp column e B-tree index 500 MB hole, **BRIN** (Block Range Index) shudhu protiti 128-page block er `(min, max)` store kore — size matro **48 KB** (10,000x smaller!).
4. **Constraint #1 — Partition key in PK/Unique:** PostgreSQL e global cross-partition unique index nai; tai protiti `PRIMARY KEY` ar `UNIQUE` constraint e partition key oboshshoi include korte hobe (e.g., `PRIMARY KEY (id, created_at)`).
5. **Constraint #2 — Partition count ceiling:** Query planner planning phase e matching partition examine kore. 50–300 active partition super fast, kintu 5,000+ partition thakle `SELECT` planning time 1ms theke 40ms+ e jump kore. Daily partition 10 bochor rakhar bodole monthly partition rakhun, ba 100M+ points/minute scale e dedicated TSDB ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)) ba TimescaleDB hypertables + columnar compression use korun.

### 3.7 Lock Mechanics & Why Naive DDL Causes Outages

PostgreSQL e beshirbhag engineer bhaben: *"Amar `ALTER TABLE` to matro 5ms ney, problem kothay?"* Problem ta DDL execution time na — problem holo **The Lock Queue Pileup**.

```mermaid
sequenceDiagram
  participant Analytics as Long Analytics Query (45s)
  participant DDL as ALTER TABLE (ACCESS EXCLUSIVE)
  participant App1 as Checkout SELECT (App Pod 1)
  participant App2 as Order INSERT (App Pod 2)

  Analytics->>Analytics: Holds ACCESS SHARE lock (running 45s)
  DDL->>Analytics: Requests ACCESS EXCLUSIVE (blocked in queue)
  App1->>DDL: Requests ACCESS SHARE (queued BEHIND DDL)
  App2->>DDL: Requests ROW EXCLUSIVE (queued BEHIND DDL)
  Note over App1,App2: Entire table frozen for 45s while DDL waits!
```

**Step-by-step ki ghotlo:**

1. Ekta slow report query `orders` table e `ACCESS SHARE` lock dhore 45 second dhore cholche.
2. Apnar migration `ALTER TABLE orders ADD COLUMN coupon_code TEXT` run korlo. Eta metadata-only 2ms er operation holeo er jonno `ACCESS EXCLUSIVE` lock lage, ja `ACCESS SHARE` er shathe conflict kore — tai migration wait queue te boshe porlo.
3. **The lethal trap:** PostgreSQL lock queue strict FIFO (fairness maintain kore jate DDL starve na hoy). Fole oi migration queue te boshar sathe sathe **notun shob normal `SELECT`, `INSERT`, `UPDATE` migration er pichone line e atke jay**. 45 second porjonto puro app outage!

**PostgreSQL 16 Safe vs Dangerous DDL Matrix:**

| Operation | Lock Acquired | Full Table Rewrite? | Zero-Downtime Technique |
|---|---|---|---|
| `ADD COLUMN col TEXT` (nullable) | `ACCESS EXCLUSIVE` (ms) | No | Set `lock_timeout = '2s'` + retry loop |
| `ADD COLUMN col INT DEFAULT 0` (PG 11+ constant) | `ACCESS EXCLUSIVE` (ms) | No (stored in `pg_attribute`) | Safe with `lock_timeout`; **avoid** volatile defaults like `random()` |
| `ADD COLUMN col UUID DEFAULT gen_random_uuid()` | `ACCESS EXCLUSIVE` (minutes!) | **Yes** (volatile default) | Add nullable first, set default, then batched backfill |
| `CREATE INDEX` (without `CONCURRENTLY`) | `SHARE` (blocks all writes!) | No | Always use `CREATE INDEX CONCURRENTLY` (cannot run in tx block) |
| `ALTER COLUMN col SET NOT NULL` (PG 12+) | `ACCESS EXCLUSIVE` (scans table!) | No, unless verified by CHECK | Add `CHECK (col IS NOT NULL) NOT VALID`, then `VALIDATE CONSTRAINT` (`SHARE UPDATE EXCLUSIVE`), then `SET NOT NULL` (instant!) |
| `ALTER COLUMN col TYPE BIGINT` (from `INT`) | `ACCESS EXCLUSIVE` (minutes!) | **Yes** (binary width change) | Full Expand/Contract (add `col_v2 BIGINT`, dual-write, backfill, swap) |
| `ALTER COLUMN col TYPE VARCHAR(200)` (from `VARCHAR(50)`) | `ACCESS EXCLUSIVE` (ms) | No (PG text/varchar widening is metadata-only) | Safe with `lock_timeout` |
| `ADD FOREIGN KEY` | `SHARE ROW EXCLUSIVE` on both tables | No, but validates all rows | Add `NOT VALID`, then `VALIDATE CONSTRAINT` separately |

### 3.8 Safe, Lock-Free Backfills at Scale

Expand phase er por 100M purono row backfill korte `UPDATE orders SET total_cents = ROUND(total_amount * 100)` chalale disaster guaranteed: single transaction 100M row lock kore, 50 GB+ WAL generate kore, replica lag 20 minute hoye jay ([Replication](/track-05-database-internals-scaling/02-replication)), ar table size 2x bloat hoy karon MVCC purono tuple delete kore na transaction commit na howa porjonto.

**Production backfill protocol (6 non-negotiable rules):**

1. **Keyset pagination over `OFFSET`:** `WHERE id > $last_id ORDER BY id ASC LIMIT 2000`. `OFFSET` `O(N)` scan kore; keyset constant `O(log N)` index seek kore ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)).
2. **Idempotent predicate:** `AND total_cents IS NULL` add korun, jate worker crash kore restart hole ba dual-write already row update kore felle redundant write na hoy (extra dead tuple avoid hoy).
3. **Small transactions + short timeouts:** Protiti batch 1,000–5,000 row, target execution time 50–150ms, `SET LOCAL statement_timeout = '5s'`.
4. **Replication lag & IOPS throttling:** Protiti batch er por `pg_stat_replication` theke max replica lag bytes/seconds check korun. Lag 50 MB ba 2 second cross korle worker dynamically sleep baray (backpressure).
5. **Periodic `VACUUM` breathing room:** Batch gulo chhoto hole `AUTOVACUUM` parallel e dead tuple clean korte pare; massive table e protiti 5M row update er por dead-tuple ratio monitor korun.
6. **Resumable checkpoint:** `last_processed_id` ekta `backfill_checkpoints` table e save korun jate pod restart hole 0 theke na, exact last batch theke resume hoy.

### 3.9 Online Schema Change Tools (MySQL vs PostgreSQL)

Different database engine er DDL locking behavior alada, tai ecosystem e specialized online schema change tool ache:

- **MySQL (`gh-ost` & `pt-online-schema-change`):** MySQL InnoDB te onek DDL (`ALGORITHM=INSTANT` ba `INPLACE` na hole) table rebuild kore ar lock/lag spike toiri kore.
  - **Percona `pt-online-schema-change`:** Notun shadow table (`_orders_new`) banay, original table e `INSERT`/`UPDATE`/`DELETE` trigger lagay, chunk e data copy kore, sheshe atomic `RENAME TABLE orders TO _orders_old, _orders_new TO orders` kore. Trigger overhead write-heavy table e contention barate pare.
  - **GitHub `gh-ost` (Triggerless):** Trigger er bodole MySQL **binlog** stream (CDC) read kore shadow table e delta apply kore, chunk copy throttled rakhe (replica lag, CPU, active threads dekhe auto-pause kore), ar cutover er aage testable/auditable state rakhe. High-throughput MySQL e industry standard.
- **PostgreSQL (`pgroll`, `pg_repack`, & Migration Linters):**
  - **`pgroll`:** Expand/contract workflow automate kore. Protiti migration er jonno PostgreSQL schema-level **versioned views** (`public_v1`, `public_v2`) create kore, trigger diye dual-write handle kore, ar batch backfill chalay — App v1 `search_path=public_v1` ar App v2 `search_path=public_v2` diye parallel e run kore.
  - **`pg_repack`:** `VACUUM FULL` ba `CLUSTER` online replace kore — shadow table banay, trigger log replay kore, ar shobsheshe millisecond er `ACCESS EXCLUSIVE` lock niye table file swap kore bloat reclaim kore.
  - **CI Static Linters (`squawk`, `strong_migrations`, `Atlas`):** PR merge howar aagei SQL migration file parse kore unsafe DDL (`CREATE INDEX` without `CONCURRENTLY`, missing `lock_timeout`, `SET NOT NULL` without `NOT VALID`, volatile `DEFAULT`) CI te block kore dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Schema Blueprint (PostgreSQL 16)

Nicher SQL schema ta 5 ta pattern ekshathe production-ready bhabe dekhay: soft delete with partial unique index, exclusive-arc polymorphic comments, hybrid JSONB + generated stored column, monthly RANGE-partitioned time-series table with BRIN index, ar immutable trigger-based audit log.

```sql
-- schema-blueprint.sql — PostgreSQL 16 production schema patterns
-- Combines soft deletes, exclusive-arc polymorphism, hybrid JSONB, partitioning, and audit logging.

-- 1. Soft deletes with a partial unique index so deleted emails can re-register
CREATE TABLE users (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email       TEXT NOT NULL,
  -- Hybrid JSONB: flexible preferences, hot key promoted to a stored generated column
  profile     JSONB NOT NULL DEFAULT '{}'::jsonb,
  country_code TEXT GENERATED ALWAYS AS (profile->>'country') STORED,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX idx_users_active_email
  ON users (LOWER(email))
  WHERE deleted_at IS NULL;

CREATE INDEX idx_users_country_active
  ON users (country_code)
  WHERE deleted_at IS NULL;

-- 2. Exclusive-arc polymorphic association (100% FK integrity, zero orphan rows)
-- Assumes parent tables posts(id) and videos(id) already exist.
CREATE TABLE comments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  author_id  BIGINT NOT NULL REFERENCES users(id),
  post_id    BIGINT NULL REFERENCES posts(id) ON DELETE CASCADE,
  video_id   BIGINT NULL REFERENCES videos(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_comments_single_parent CHECK (
    ((post_id IS NOT NULL)::int + (video_id IS NOT NULL)::int) = 1
  )
);

CREATE INDEX idx_comments_post_id  ON comments (post_id)  WHERE post_id IS NOT NULL;
CREATE INDEX idx_comments_video_id ON comments (video_id) WHERE video_id IS NOT NULL;

-- 3. Monthly RANGE-partitioned time-series table with compact BRIN index
CREATE TABLE order_events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY,
  order_id   BIGINT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('CREATED', 'PAID', 'SHIPPED', 'REFUNDED')),
  payload    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, created_at) -- partition key must be part of the primary key
) PARTITION BY RANGE (created_at);

CREATE TABLE order_events_2026_12 PARTITION OF order_events
  FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

CREATE TABLE order_events_2027_01 PARTITION OF order_events
  FOR VALUES FROM ('2027-01-01 00:00:00+00') TO ('2027-02-01 00:00:00+00');

-- BRIN index stays tiny (~48 KB per 100M append-only rows)
CREATE INDEX idx_order_events_created_brin
  ON order_events USING brin (created_at) WITH (pages_per_range = 64);

-- 4. Immutable trigger-driven audit log capturing session actor and JSONB row diff
-- In high-write production systems, RANGE-partition this table monthly by changed_at.
CREATE TABLE audit_logs (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name  TEXT NOT NULL,
  operation   TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  actor_id    TEXT NOT NULL,
  tx_id       BIGINT NOT NULL DEFAULT txid_current(),
  old_data    JSONB NULL,
  new_data    JSONB NULL,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION fn_write_audit_log() RETURNS TRIGGER AS $$
DECLARE
  v_actor TEXT := COALESCE(NULLIF(current_setting('app.actor_id', true), ''), current_user);
BEGIN
  INSERT INTO audit_logs (table_name, operation, actor_id, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    TG_OP,
    v_actor,
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) ELSE NULL END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) ELSE NULL END
  );
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_audit
  AFTER INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION fn_write_audit_log();
```

**Banglish walkthrough:**

- `idx_users_active_email` e `WHERE deleted_at IS NULL` thakay deleted user abar register korte pare, ar `LOWER(email)` case-insensitive duplicate atkay.
- `comments` table e `CHECK (((post_id IS NOT NULL)::int + (video_id IS NOT NULL)::int) = 1)` guarantee kore je protiti comment exact ekta valid parent er shathe linked, ar partial index gulo `NULL` entry store na kore index chhoto rakhe.
- `order_events` e `PRIMARY KEY (id, created_at)` partitioning constraint satisfy kore, ar `BRIN` index massive time-range scan ke fraction of the storage cost e fast kore.
- `fn_write_audit_log()` application theke set kora `SET LOCAL app.actor_id = 'user_123'` read kore; keu direct `psql` diye manual hotfix korleo fallback `current_user` record hoy.

### 4.2 Zero-Downtime Expand/Contract Migration (PostgreSQL 16)

Dhorun `orders` table (80M rows) e `total_amount NUMERIC(10,2)` ke `total_cents BIGINT NOT NULL` e migrate korte hobe zero downtime e. Nicher SQL step gulo separate deployment release e run hoy.

```sql
-- ============================================================================
-- RELEASE 1 (EXPAND): Additive, metadata-only DDL with strict lock_timeout
-- ============================================================================
SET lock_timeout = '2s';       -- Fail fast instead of piling up app queries
SET statement_timeout = '5s';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_cents BIGINT NULL;

-- Temporary dual-write trigger so App v1 writes automatically populate total_cents
CREATE OR REPLACE FUNCTION fn_sync_orders_total_cents() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.total_cents IS NULL AND NEW.total_amount IS NOT NULL THEN
    NEW.total_cents := ROUND(NEW.total_amount * 100)::BIGINT;
  ELSIF NEW.total_amount IS NULL AND NEW.total_cents IS NOT NULL THEN
    NEW.total_amount := (NEW.total_cents::NUMERIC / 100.0);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_orders_total_cents ON orders;
CREATE TRIGGER trg_sync_orders_total_cents
  BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION fn_sync_orders_total_cents();

-- ============================================================================
-- RELEASE 2 (INDEX + BACKFILL): Build index online, then run batched worker
-- NOTE: CREATE INDEX CONCURRENTLY must run OUTSIDE a transaction block.
-- ============================================================================
SET lock_timeout = '0'; -- CONCURRENTLY uses SHARE UPDATE EXCLUSIVE (safe for reads/writes)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_total_cents
  ON orders (total_cents)
  WHERE total_cents IS NOT NULL;

-- (Batched backfill worker from Example 4.3 runs here until 0 NULL rows remain)

-- ============================================================================
-- RELEASE 3 (SWITCH & VALIDATE): Enforce NOT NULL without scanning under lock
-- ============================================================================
SET lock_timeout = '2s';

-- Step 3a: Add NOT VALID constraint (instant metadata lock; enforces new writes immediately)
ALTER TABLE orders
  ADD CONSTRAINT chk_orders_total_cents_not_null
  CHECK (total_cents IS NOT NULL) NOT VALID;

-- Step 3b: Validate existing 80M rows under SHARE UPDATE EXCLUSIVE (reads & writes stay online)
SET lock_timeout = '0';
ALTER TABLE orders VALIDATE CONSTRAINT chk_orders_total_cents_not_null;

-- Step 3c: PostgreSQL 12+ proves NOT NULL from the validated CHECK constraint — instant!
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN total_cents SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT chk_orders_total_cents_not_null;

-- ============================================================================
-- RELEASE 4 (CONTRACT): After App v3 stops referencing total_amount
-- ============================================================================
SET lock_timeout = '2s';
DROP TRIGGER IF EXISTS trg_sync_orders_total_cents ON orders;
DROP FUNCTION IF EXISTS fn_sync_orders_total_cents();
ALTER TABLE orders DROP COLUMN IF EXISTS total_amount;
```

**Banglish walkthrough:**

- Release 1 e `SET lock_timeout = '2s'` lock queue pileup atkay: jodi kono slow analytics query table dhore rakhe, migration 2 second por fail korbe (app down korbe na), ar CI/runner 5 second pore retry korbe.
- Release 3 er `NOT VALID` -> `VALIDATE CONSTRAINT` -> `SET NOT NULL` trick ta PostgreSQL 12+ er shobcheye important zero-downtime pattern. Direct `SET NOT NULL` dile `ACCESS EXCLUSIVE` lock dhore puro 80M row scan korto (minutes of outage); kintu validated `CHECK (total_cents IS NOT NULL)` thakle PostgreSQL planner bujhe jay kono `NULL` nai ar `SET NOT NULL` 1ms e finish hoy.

### 4.3 Lock-Free, Replication-Lag-Aware Backfill Worker (TypeScript)

Release 2 te 80M historical row backfill korar jonno ekta resumable, throttled Node.js 20+ TypeScript worker — ja keyset pagination use kore, protiti batch e `statement_timeout` bosay, ar replica lag bere gele automatically pause kore.

```ts
// backfill-orders-cents.ts — Resumable, lag-throttled keyset backfill worker
// Run: npx tsx backfill-orders-cents.ts
import { Pool } from 'pg';

const BATCH_SIZE = 2_000;
const BASE_SLEEP_MS = 50;
const THROTTLE_SLEEP_MS = 1_500;
const MAX_REPLICA_LAG_BYTES = 50 * 1024 * 1024; // 50 MB WAL lag ceiling
const STATEMENT_TIMEOUT_MS = 5_000;
const JOB_NAME = 'orders_total_cents_v1';

interface BatchResult {
  lastId: string;
  updatedRows: number;
  scannedRows: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function getMaxReplicaLagBytes(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ max_lag_bytes: string | null }>(`
    SELECT MAX(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn))::TEXT AS max_lag_bytes
    FROM pg_stat_replication
  `);
  return rows[0]?.max_lag_bytes ? Number(rows[0].max_lag_bytes) : 0;
}

async function loadCheckpoint(pool: Pool): Promise<string> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS backfill_checkpoints (
      job_name TEXT PRIMARY KEY,
      last_id  BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(
    `INSERT INTO backfill_checkpoints (job_name, last_id) VALUES ($1, 0) ON CONFLICT DO NOTHING`,
    [JOB_NAME],
  );
  const { rows } = await pool.query<{ last_id: string }>(
    `SELECT last_id::TEXT FROM backfill_checkpoints WHERE job_name = $1`,
    [JOB_NAME],
  );
  return rows[0]?.last_id ?? '0';
}

async function processBatch(pool: Pool, cursorId: string): Promise<BatchResult | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);

    // Keyset chunk scan + idempotent update + checkpoint commit in one tiny tx
    const { rows } = await client.query<{ max_id: string | null; updated_count: string; scanned_count: string }>(
      `
      WITH batch AS (
        SELECT id, total_amount, total_cents
        FROM orders
        WHERE id > $1::BIGINT
        ORDER BY id ASC
        LIMIT $2
      ),
      updated AS (
        UPDATE orders o
        SET total_cents = ROUND(b.total_amount * 100)::BIGINT
        FROM batch b
        WHERE o.id = b.id
          AND o.total_cents IS NULL
          AND b.total_amount IS NOT NULL
        RETURNING o.id
      )
      SELECT
        (SELECT MAX(id)::TEXT FROM batch) AS max_id,
        (SELECT COUNT(*)::TEXT FROM batch) AS scanned_count,
        (SELECT COUNT(*)::TEXT FROM updated) AS updated_count
      `,
      [cursorId, BATCH_SIZE],
    );

    const row = rows[0];
    if (!row?.max_id || Number(row.scanned_count) === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    await client.query(
      `UPDATE backfill_checkpoints SET last_id = $1::BIGINT, updated_at = NOW() WHERE job_name = $2`,
      [row.max_id, JOB_NAME],
    );
    await client.query('COMMIT');

    return {
      lastId: row.max_id,
      scannedRows: Number(row.scanned_count),
      updatedRows: Number(row.updated_count),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function runBackfill(): Promise<void> {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2, // Keep backfill connection footprint minimal
    application_name: JOB_NAME,
  });

  try {
    let cursorId = await loadCheckpoint(pool);
    let totalUpdated = 0;

    while (true) {
      const lagBytes = await getMaxReplicaLagBytes(pool);
      if (lagBytes > MAX_REPLICA_LAG_BYTES) {
        console.warn(`Throttling: replica lag ${(lagBytes / 1024 / 1024).toFixed(1)} MB > limit`);
        await sleep(THROTTLE_SLEEP_MS);
        continue;
      }

      const result = await processBatch(pool, cursorId);
      if (!result) {
        console.info(`Backfill complete. Total rows updated: ${totalUpdated}`);
        break;
      }

      cursorId = result.lastId;
      totalUpdated += result.updatedRows;
      await sleep(BASE_SLEEP_MS);
    }
  } finally {
    await pool.end();
  }
}

runBackfill().catch((err: unknown) => {
  console.error('Backfill failed:', err);
  process.exitCode = 1;
});
```

**Banglish walkthrough:**

- `max: 2` connection pool rakha hoyeche jate backfill worker kokhono production app er connection pool starve na kore ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
- Protiti batch er age `pg_stat_replication` check kore: jodi read replica 50 MB er beshi pichiye pore, worker 1.5s pause kore WAL catch up korte dey.
- `WHERE o.total_cents IS NULL` thakay dual-write diye already updated row gulo skip hoy, ar checkpoint same transaction e commit howay worker kill kore restart korleo exact ager `last_id` theke resume hoy.

## 5. System Designer's Trade-offs

Schema pattern ar migration strategy kono ta-i silver bullet na — protiti decision read/write amplification, integrity, ar operational complexity er moddhe trade-off kore.

| Decision Area | Option A | Option B | Operational & Perf Impact | Best Choice When |
|---|---|---|---|---|
| **Deletion** | Soft delete (`deleted_at`) | Archive table + hard delete | Soft delete doubles index/table size and complicates unique constraints | Soft delete for 30-day UI undo; archive table for compliance/high-churn tables |
| **Audit Trail** | DB `AFTER` trigger to `audit_logs` | App-level event / CDC stream | Trigger guarantees 100% coverage but adds ~2x write WAL/IOPS | Trigger for strict financial compliance; CDC/Outbox for high-throughput (>5k WPS) |
| **Polymorphism** | `type` + `id` columns (ORM default) | Exclusive arcs / reverse join tables | ORM pattern loses FK constraints and breeds orphan rows | Always prefer Exclusive Arcs (<= 5 parents) or Reverse Join Tables (> 5 parents) |
| **Semi-structured Data** | `JSONB` blob | Typed columns (+ generated cols) | JSONB lacks per-key planner stats and incurs TOAST rewrite overhead | JSONB for sparse metadata/webhooks; typed columns for filtered/sorted domain fields |
| **Fixed Value Sets** | PostgreSQL native `ENUM` | Lookup table or `TEXT` + `CHECK` | Native ENUM is 4 bytes but painful to delete/evolve in zero-downtime deploys | Native ENUM for static technical sets; Lookup table / `CHECK` for product states |
| **Time-Series Growth** | Single table + `DELETE` cron | RANGE partitioning + BRIN + `DROP` | `DELETE` triggers VACUUM storms; `DROP PARTITION` frees 50 GB in milliseconds | Partition once table > 50–100 GB or retention purge runs regularly |
| **Breaking DDL** | Direct `ALTER TABLE` | Expand / Contract (4 phases) | Direct `ALTER` risks `ACCESS EXCLUSIVE` outage; Expand/Contract takes multiple deploys | Expand/Contract for all 24/7 production tables > 1M rows or hot paths |
| **Online Table Rebuild** | Native `VACUUM FULL` / `ALTER TYPE` | `pg_repack` / `gh-ost` / `pgroll` | Native locks table for minutes; online tools use 2x temporary disk space | Online tools whenever table > 5 GB and uptime SLO >= 99.9% |

### When to use these patterns & zero-downtime workflows

- Production database 24/7 traffic serve korche (uptime SLO >= 99.9%) ar rolling deploy e multiple app version concurrently run hoy.
- Table size 10M+ row ba 50+ GB cross korche, jekhane single-query backfill ba naive `ALTER TABLE` measurable lock/lag impact fele.
- Financial, healthcare, ba multi-tenant B2B system jekhane data integrity (FK, auditability, zero data loss) business-critical.

### When NOT to use heavy zero-downtime machinery

- Pre-launch prototype ba internal tool jekhane planned 5-minute maintenance window completely acceptable.
- Chhoto table (< 100k rows, < 50 MB) jekhane `ALTER TABLE` with `lock_timeout = '2s'` 20ms e shesh hoy — ekhane 4-release expand/contract unnecessary ceremony.
- Shudhu 200k row er table e partitioning boshano — partitioning overhead ar PK constraint complexity kono performance gain dey na.

### Pros

- **Zero customer-facing outages:** Rolling deploys ar schema evolution decoupled thake ([Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)).
- **Predictable storage & latency:** Partition pruning, BRIN indexes, ar archive tables working set RAM e rakhe.
- **Database-enforced correctness:** Exclusive arcs, partial unique indexes, ar validated `CHECK` constraints bug ke application code e leak howar aagei atkay.

### Cons

- **Slower delivery velocity:** Ekta breaking column rename 1 PR er bodole 3–4 sequential PR/release ar coordination ney.
- **Temporary complexity:** Dual-write code, sync triggers, ar backfill scripts short-term code clutter toiri kore; contract phase skip korle tech debt jome.
- **Disk & WAL headroom needed:** Online tools (`pg_repack`, `gh-ost`) ar large backfills temporarily 2x table disk space ar extra WAL IOPS demand kore.

### Alternatives

- **Planned Maintenance Window:** Low-traffic B2B/regional apps e raat 3 tay 10-minute read-only mode chaliye simple migration kora cost-effective.
- **Blue/Green Database Upgrade (Logical Replication):** Major schema overhaul ba massive engine upgrade e logical replication diye notun database cluster sync kore DNS/proxy switchover kora.
- **Schema-flexible / Specialized Stores:** Truly unstructured document workload hole [Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb) ar extreme metric ingestion hole [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases) consider korun.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **The Lock Queue Pileup from "Fast" DDL.**
  *Symptom:* Ekta simple `ALTER TABLE users ADD COLUMN bio TEXT` (ja local e 1ms ney) production e 2-minute total outage korlo; dashboard e shob API request DB connection wait e timeout.
  *Root cause:* Ekta 2-minute slow BI query `users` table e `ACCESS SHARE` dhore chilo. `ALTER TABLE` er `ACCESS EXCLUSIVE` lock queue te wait korar shomoy tar pichone shob notun `SELECT`/`INSERT` block hoye gelo.
  *Fix:* Protiti migration script er shurute mandatory `SET lock_timeout = '2s'` boshan ar retry wrapper e run korun; CI te `squawk` linter diye missing `lock_timeout` block korun.

- **Forgetting `WHERE deleted_at IS NULL` & Broken Uniqueness.**
  *Symptom:* Deleted user abar sign up korte giye `23505 unique_violation` pay, ba marketing email job deleted user der spam pathiye dey.
  *Root cause:* Plain `UNIQUE(email)` deleted row ke include kore, ar ekta notun microservice soft-delete convention na jene plain `SELECT * FROM users` likheche.
  *Fix:* Partial unique index (`WHERE deleted_at IS NULL`) use korun, ar high-churn entity te soft delete er bodole archive table + hard delete pattern follow korun.

- **Single-Transaction Backfill Killing Read Replicas.**
  *Symptom:* 40M row e `UPDATE` chalano er 3 minute por read replica lag 15 minute hoye gelo, disk space 95% alert bajlo, ar user checkout slow hoye porlo.
  *Root cause:* Monolithic `UPDATE` 30 GB WAL generate korlo, row lock dhore rakhlo, ar MVCC dead tuple vacuum hote parlo na.
  *Fix:* Keyset-paginated worker (1k–5k rows/tx) diye backfill korun, protiti batch e `pg_stat_replication` lag check kore throttle korun, ar `AND target_col IS NULL` diye idempotent rakhun.

- **`CREATE INDEX` Without `CONCURRENTLY` (or Leaving `INVALID` Indexes Behind).**
  *Symptom:* Production e notun index add korar shomoy 4 minute dhore shob write (`INSERT`/`UPDATE`) fail korlo; ba `CONCURRENTLY` fail howar por query slow-i theke gelo.
  *Root cause:* Normal `CREATE INDEX` `SHARE` lock ney ja shob write block kore. Onnodike `CREATE INDEX CONCURRENTLY` deadlock/unique violation e fail hole PostgreSQL index ta `INVALID` state e rekhe dey — ja write cost baray kintu read e use hoy na!
  *Fix:* Shobshomoy transaction block er baire `CREATE INDEX CONCURRENTLY` chalan, ar run er por `pg_index.indisvalid = false` check kore invalid index thakle `DROP INDEX CONCURRENTLY` kore retry korun.

- **Over-Partitioning & Missing Partition Creation.**
  *Symptom:* Month er 1 tarikhe raat 12:00 tay shob `INSERT` `no partition of relation found for row` error e crash korlo; ba 4,000 daily partition bananor por simple primary-key lookup latency 2ms theke 35ms e gelo.
  *Root cause:* Future partition pre-create korar automation chilo na (ar kono default partition/alert chilo na), othoba granularity beshi fine (daily for 10 years) howay planner overhead explode koreche.
  *Fix:* `pg_partman` ba scheduled cron diye 3 mash aagei future partition create korun, partition missing monitor alert rakhun, ar active partition count low hundreds (50–300) er bhitore rakhun.

- **Skipping the Contract Phase (Permanent Dual-Write Rot).**
  *Symptom:* 1 bochor por ekta table e `price`, `price_v2`, `amount_cents` tintai column ache, 3 ta purono trigger background e cholche, ar keu jane na konta source of truth.
  *Root cause:* Feature ship howar por team next sprint e chole gese ar Phase 4 (Contract) cleanup ticket backlog e more gese.
  *Fix:* Contract PR ta Expand PR er shathei draft kore Jira/Linear e strict 2-week SLA diye track korun; unused column monitoring diye verify kore drop korun.

### 1-Minute Cheat Sheet

- **Expand → Dual-Write & Backfill → Switch & Validate → Contract** — zero-downtime breaking schema change er universal 4-step rule.
- **Never run DDL without `SET lock_timeout = '2s'`** — short DDL o slow query er pichone lock queue pileup kore puro table freeze korte pare.
- **Zero-lock `NOT NULL` (PG 12+):** `ADD CONSTRAINT ... CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE CONSTRAINT` → `SET NOT NULL` → drop redundant check.
- **Indexes in prod:** Always `CREATE INDEX CONCURRENTLY` outside a transaction block, and verify `indisvalid = true` afterward.
- **Backfills:** Keyset pagination (`WHERE id > $last_id LIMIT 2000`), idempotent `WHERE new_col IS NULL`, `statement_timeout`, and auto-throttle on `pg_stat_replication` lag.
- **Soft deletes:** Use partial unique indexes (`WHERE deleted_at IS NULL`), watch for bloat/GDPR conflicts, and prefer archive tables for high-churn data.
- **Polymorphism:** Ditch ORM `(type, id)` anti-pattern; use Exclusive Arcs + `CHECK` (<= 5 parents) or Reverse Join Tables (> 5 parents) to keep real Foreign Keys.
- **JSONB vs Columns:** Core query/filter/FK fields belong in typed columns (JSONB has no per-key planner histograms); promote hot JSONB keys via `GENERATED ALWAYS ... STORED` columns.
- **Enums vs Lookup Tables:** Avoid native Postgres `ENUM` for fast-changing business workflows; prefer lookup tables or `TEXT` + `CHECK` constraints.
- **Time-Series & Partitioning:** Partition large append-only tables (> 50–100 GB) by time `RANGE`, pair with tiny `BRIN` indexes, keep active partitions < 300, and drop old partitions in O(1) instead of `DELETE`.
- **Online DDL tools:** `gh-ost` (triggerless binlog) for MySQL; `pgroll` (versioned views), `pg_repack` (online bloat removal), and `squawk` (CI migration linter) for PostgreSQL.
