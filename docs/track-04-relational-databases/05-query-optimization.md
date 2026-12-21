---
title: "Query Planning & Optimization"
description: "Cost-based query planning, join algorithms, scan types, N+1 elimination, keyset pagination, pg_stat_statements, and SQL rewrite patterns."
---

# Query Planning & Optimization

> SQL holo declarative language — apni database ke bolen "ki data chai", kintu "kivabe anbe" sheta decide kore Query Planner. Ei module e amra dekhbo kivabe planner plan banay, keno query slow hoy, ar production e 100x speedup kivabe ante hoy.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta B2B SaaS platform ache, jekhane merchant ra tader order history filter kore ar paginate kore dekhe. Launch er prothom 3 mash e `orders` table e chilo 50,000 row, ar API endpoint tar p99 latency chilo 18ms. Kono engineer ek line SQL o change kore nai. Kintu 9 mash por table e 25 million row hoye jawar shathe shathe ek shokale alert ashlo:

- Dashboard endpoint er p99 latency 18ms theke 4.6 second e jump koreche.
- Database er CPU 98% e atke ache, ar read latency baray app server er connection pool full hoye 503 error dicche.
- Ekta "Page 500" export query 14 second dhore 2 GB temporary disk spill korche, jeta baki shob innocent query ke slow kore dicche.
- Protiti order list page render korte ORM ekta main query ar 50 ta extra child query chalacche — peak traffic e database e 15,000 QPS er unnecessary jhor uthche.

Ek line code na bodlao system bhenge porlo keno? Karon SQL e apni shudhu **result er shape** describe koren ("ei customer er last 20 ta paid order dao"), kintu database engine ke nije theke **execution plan** thik korte hoy: kon table age porbe, index use korbe naki full table scan korbe, duita table join korte Nested Loop nibe naki Hash Join nibe.

Ekta real-world analogy bhabun: **Google Maps navigation**. Apni bolen "Gulshan theke Airport jabo" (declarative SQL). Google Maps live traffic statistics dekhe rasta thik kore — flyover nibe naki main road. Kintu jodi traffic data 6 ghonta purono hoy (stale table statistics), ba rasta-y construction er khobor na thake (missing index), tahole Maps apnar 10-ton truck ke chikon goli te dhukiye debe (Sequential Scan ba bad Nested Loop), ar 20 minute er journey 2 ghonta hoye jabe.

Production system e **Query Planning & Optimization** shob jaygay critical: e-commerce catalog filtering, social media infinite scroll, fintech ledger reconciliation, multi-tenant SaaS dashboard, ar ORM-backed microservice. Hardware double kore (vertical scaling) samoyik relief pawa jay, kintu ekta kharap execution plan 64-core machine keo mati te namai dite pare — ar ekta shothik rewrite ba statistics fix 0 taka extra hardware khoroch e query ke 50x–500x fast kore dey.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay PostgreSQL 16 e ekta SQL string client theke eshe kivabe parsed, rewritten, cost-estimated, executed, ar observed hoy:

```mermaid
flowchart LR
  APP["Application / ORM"] --> PARSE["Parser (SQL to AST)"]
  PARSE --> REWRITE["Rewriter (Views and Rules)"]
  REWRITE --> PLANNER["Cost-Based Planner (CBO)"]
  STATS[("pg_statistic (MCV, Histograms)")] --> PLANNER
  CATALOG[("System Catalog (Indexes, Costs)")] --> PLANNER
  PLANNER -->|"Lowest-Cost Plan Tree"| EXEC["Volcano Executor"]
  EXEC <-->|"8KB Pages"| BUF[("Shared Buffers / Disk")]
  EXEC <-->|"Sorts and Hash Tables"| WMEM["work_mem / Temp Files"]
  EXEC --> APP
  EXEC -. "Aggregated Metrics" .-> PGSS["pg_stat_statements"]
  EXEC -. "Slow Plan Trees" .-> AEXP["auto_explain / Slow Log"]
```

**Diagram walkthrough:**

- **Parser:** SQL string er syntax check kore ekta internal parse tree (AST) banay ar table/column name resolve kore.
- **Rewriter:** SQL er bhitore kono `VIEW` ba rule thakle shetake underlying query tree te expand kore.
- **Cost-Based Planner (CBO):** Eta holo database er brain. Eta `pg_statistic` (table size, distinct count, histogram, correlation) ar system catalog (available indexes, cost constants) pore shombhabbo execution path (scan type + join algorithm + join order) generate kore. Protiti candidate plan er estimated cost ber kore shobcheye kom cost er **Plan Tree** select kore.
- **Volcano Executor:** Pull-based iterator model e plan tree execute kore — top node niche theke row "pull" kore. Data page `Shared Buffers` (RAM) ba disk theke ashe; sorting ar hash join er intermediate state `work_mem` e thake, ar memory beshi lagle temp file e disk spill hoy.
- **Observability Loop:** Execution er por `pg_stat_statements` protiti normalized query er total CPU time, call count, buffer read, ar temp spill record kore, ar `auto_explain` slow outlier gulor exact execution plan log kore — ei feedback diyei engineer ra query tune kore.

## 3. Deep Dive & Working Mechanism

### 3.1 The Cost-Based Planner & Statistics

Modern relational database (PostgreSQL, MySQL 8+, Oracle, SQL Server) shobai **Cost-Based Optimizer (CBO)** use kore. Planner er cost kono real millisecond na — eta ekta dimensionless unit, jekhane 1.0 mane "ekta 8 KB page sequentially disk theke porar khoroch".

PostgreSQL er default cost parameters:

- `seq_page_cost = 1.0`: ekta sequential 8 KB page read.
- `random_page_cost = 4.0`: ekta random 8 KB page read (spinning HDD era er default; modern NVMe SSD te eta `1.1` e set kora standard, noile planner index scan avoid kore Seq Scan prefer kore).
- `cpu_tuple_cost = 0.01`: ekta row process korar CPU cost.
- `cpu_index_tuple_cost = 0.005`: ekta index entry process korar cost.
- `cpu_operator_cost = 0.0025`: ekta `WHERE` operator (`=`, `<`, `+`) evaluate korar cost.
- `effective_cache_size`: OS page cache + `shared_buffers` miliye koto RAM cache hisebe pawa jabe tar hint (usually total RAM er 50%–75%). Eta memory allocate kore na, shudhu planner ke bole index page RAM e thakar chance koto beshi.

Protiti plan node e duita cost thake: **`startup_cost..total_cost`** (jemon `0.43..128.90`).
- **Startup cost** holo prothom row ber korar age koto kaaj korte hobe. Ekta `Sort` ba `Hash Join` er startup cost beshi, karon puro input age sort ba hash korte hoy.
- **Total cost** holo shob matching row ber korar total khoroch.
- Jokhon query te `LIMIT 20` thake, planner low startup cost er plan (jemon Index Scan) prefer kore, jodio puro table return korle Hash Join sosta hoto.

Planner er shob estimate nirbhor kore **`pg_statistic`** (human-readable view: `pg_stats`) er upor, jeta `ANALYZE` command ba autovacuum background worker populate kore:

1. **`reltuples` & `relpages`:** table e koto row ar koto 8 KB page ache.
2. **`n_distinct`:** column e unique value koyta (positive number = exact estimate; negative number like `-0.5` = fraction of rows).
3. **`most_common_vals` (MCV) & `most_common_freqs` (MCF):** shobcheye beshi dekha jawa value gulo ar tader exact percentage (jemon `status = 'completed'` 92% row te, `status = 'pending'` 0.3% row te).
4. **`histogram_bounds`:** MCV er baire baki value gulo ke equal-frequency bucket e bhag kore (default `default_statistics_target = 100` bucket) range selectivity (`created_at > ...`) estimate korar jonno.
5. **`correlation` (-1.0 to +1.0):** column er logical sort order ar disk e physical row order koto ta mile. Append-only `created_at` ba `id` er correlation `+0.99` er kachakachi — mane range scan korle disk read almost sequential hoy! Random UUID er correlation `~0.0`, tai range scan e random I/O onek beshi.
6. **`null_frac`:** column er koto fraction `NULL`.

**Autovacuum analyze formula:** Table e jokhon `50 + 0.1 * reltuples` row insert/update/delete hoy, tokhon autovacuum `ANALYZE` chalay. Ekta 100M row er table e 10% mane **10 million row** change howar age stats refresh hobe na! Tai boro table e per-table `autovacuum_analyze_scale_factor = 0.01` ba `0.005` set korte hoy.

**Multivariate statistics (`CREATE STATISTICS`):** By default planner dhore ney `WHERE` clause er column gulo independent. Dhorun `country = 'BD'` (10% rows) ar `city = 'Dhaka'` (8% rows). Planner multiply kore estimate korbe `0.10 * 0.08 = 0.008` (0.8% rows) — kintu reality te Dhaka 100% Bangladesh ei, tai actual match 8% (10x underestimation!). Ei 10x–1000x bhul er karone planner Hash Join er jaygay Nested Loop pick kore query mara felte pare. Solution: `CREATE STATISTICS` diye `dependencies` ar `ndistinct` collect kora.

**Generic vs Custom Plan (Prepared Statements):** ORM ar database driver parameterized query (`$1, $2`) chalay. PostgreSQL prothom **5 bar** parameter value dekhe **custom plan** banay. 6th execution e planner ekta parameter-independent **generic plan** er cost calculate kore; jodi generic plan er average cost custom plan gulor average cost er cheye kom ba shoman hoy, tahole PostgreSQL generic plan cache kore ney. Problem hoy **skewed data** te: jodi ekta tenant er 10 million row thake ar onno 999 ta tenant er 50 row thake, generic plan boro tenant er jonno bhul Index/Nested Loop choose kore disaster ghatate pare.

### 3.2 Scan Types: Sequential, Index, Index-Only & Bitmap

`EXPLAIN (ANALYZE, BUFFERS)` porar basic syntax [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) module e dewa ache. Ekhane amra dekhbo planner **keno** kon scan select kore:

```mermaid
flowchart TD
  Q["Filter Predicate on Table"] --> IDX{"Usable Index Exists?"}
  IDX -->|"No"| SEQ["Sequential Scan (Read all pages)"]
  IDX -->|"Yes"| SEL{"Estimated Selectivity"}
  SEL -->|"High (> 15-25% rows)"| SEQ
  SEL -->|"Very Low (< 1-5% rows)"| COV{"All Needed Columns in Index?"}
  COV -->|"Yes + Clean Visibility Map"| IOS["Index-Only Scan (Zero Heap Fetch)"]
  COV -->|"No"| IS["Index Scan (B-Tree -> Heap Lookup)"]
  SEL -->|"Medium (1-20% rows) or Multiple Indexes"| BIT["Bitmap Index Scan -> Bitmap Heap Scan"]
```

1. **Sequential Scan (Seq Scan):** Table er shob 8 KB page 0 theke shesh porjonto serially pore. Chhoto table (< 1,000 row) ba jokhon query 15%–25% er beshi row return korbe, tokhon Seq Scan fastest — karon sequential disk I/O + Linux OS read-ahead random I/O er cheye 10x–40x fast, ar kono B-tree traverse korar overhead nai.
2. **Index Scan:** B-tree traverse kore matching tuple ID (`ctid` = page number + offset) ber kore, tarpor protiti row er jonno heap page e giye full row fetch kore ar MVCC visibility (`xmin`/`xmax` — details in [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)) check kore. Very selective lookup (< 1%–5% rows) ba `ORDER BY indexed_col LIMIT 20` er jonno ideal.
3. **Index-Only Scan:** Jodi query er `SELECT` ar `WHERE` er shob column index (ba `INCLUDE` covering column) ei thake, PostgreSQL heap page touch na korei index theke answer dite pare. Tobe MVCC visibility confirm korte **Visibility Map (VM)** check korte hoy — ekta compact bitmap jeta bole oi heap page er shob row shob transaction er jonno visible kina. Jodi `EXPLAIN ANALYZE` e `Heap Fetches: 45000` dekhen, tar mane `VACUUM` recent na howay VM bit set hoy nai, ar Index-Only Scan secretly Index Scan e degrade hoyeche.
4. **Bitmap Index Scan + Bitmap Heap Scan:** Eta holo Index Scan ar Seq Scan er middle ground (roughly 1%–20% selectivity). Dui phase e kaaj kore:
   - *Phase 1 (Bitmap Index Scan):* Index pore matching row gulo ke memory te ekta bitmap e mark kore (ekta page e ekadhik matching row thakleo oi page ta **ekbar-i** pora hobe!). Multiple index thakle `BitmapAnd` ba `BitmapOr` diye combine korte pare.
   - *Phase 2 (Bitmap Heap Scan):* Bitmap er marked page gulo ke **ascending physical page order** e pore — random I/O ke almost sequential I/O te convert kore dey.
   - *Memory cliff:* Bitmap jodi `work_mem` exceed kore, PostgreSQL exact row-level bitmap theke **lossy page-level bitmap** e switch kore (shudhu page number rakhe) ar heap theke page porar por `Recheck Cond` chaliye extra row filter kore.

### 3.3 Join Algorithms: Nested Loop, Hash Join & Merge Join

Duita relation `R` (N rows) ar `S` (M rows) join korar jonno PostgreSQL tin dhoroner physical join algorithm use kore:

1. **Nested Loop Join:**
   - Outer relation er protiti row er jonno inner relation scan kore match khuja.
   - Inner join key te index thakle (Indexed Nested Loop) complexity `O(N * log M)`. Index na thakle `O(N * M)` — 100k × 100k = 10 billion comparison, database hang!
   - **Strengths:** Startup cost near zero (great for `LIMIT 20`), memory usage tiny, ar non-equality join (`<`, `>`, `BETWEEN`, geospatial `ST_DWithin`) support kore.
   - **Best when:** Outer input filter howar por chhoto (10–2,000 rows) ar inner table e join key indexed.

2. **Hash Join:**
   - *Build phase:* Planner chhoto input ta read kore join key er hash table banay `work_mem` er bhitore.
   - *Probe phase:* Boro input ta ekbar stream kore, protiti row er join key hash kore O(1) e hash table lookup kore.
   - Complexity: `O(N + M)` jokhon hash table RAM e fit hoy.
   - **Disk spill danger:** Hash table jodi `work_mem * hash_mem_multiplier` (default multiplier `2.0` in PG 16) exceed kore, PostgreSQL hash table ke multiple **batches** e bhag kore temp disk file e spill kore (`Batches: 8`, `Disk: 180MB`), jar fole latency 5x–20x bere jay.
   - **Limitations:** Shudhu equality (`=`) join support kore; high startup cost (puro build table hash na howa porjonto prothom row ber hoy na); output er kono sort order thake na.

3. **Merge Join (Sort-Merge Join):**
   - Dui input-i join key er upor sorted thakte hoy (either B-tree Index Scan diye already sorted, or explicit `Sort` node diye).
   - Tarpor dui pointer diye zipper er moto single linear pass e match ber kore: `O(N + M)` if pre-sorted, `O(N log N + M log M)` if sort needed.
   - **Strengths:** Massive dataset join korte pare even tight memory te (external merge sort predictable); output already join key er upor sorted thake (downstream `ORDER BY` ba `GROUP BY` free te pawa jay).

**Join Order Enumeration:** 5 ta table join korle `5! = 120` ta join order possible; 12 ta table e 479 million! PostgreSQL `join_collapse_limit` (default 8) porjonto exact dynamic programming kore best join order ber kore; `geqo_threshold` (default 12) cross korle **Genetic Query Optimizer (GEQO)** use kore probabilistic best plan khuje, jekhane same query te occasionally different plan ashte pare.

### 3.4 N+1 Queries from ORMs

ORM (Prisma, TypeORM, Hibernate, Django ORM, SQLAlchemy) developer productivity baray, kintu tader shobcheye boro performance trap holo **N+1 query problem**.

Kivabe ghote? Dhorun apni ekta merchant er last 50 ta order dekhaben, ar protiti order er shathe tar line items dekhaben:
1. Query 1: `SELECT id, total_cents FROM orders WHERE merchant_id = $1 ORDER BY id DESC LIMIT 50;` (returns 50 rows).
2. Loop over 50 orders in app code (or lazy-loaded getter `order.items`), ar protiti order er jonno ORM chalay: `SELECT * FROM order_items WHERE order_id = $1;` — **50 ta alada query!**

Total = **1 + 50 = 51 database round trips** ekta single HTTP request er jonno.

Real-world latency math: ekta internal VPC network round-trip + Postgres parse/bind/execute overhead dhorun `0.8ms`.
- 1 ta batched query: `~2.5ms`.
- 51 ta sequential query: `51 * 0.8ms ≈ 41ms` (plus app event-loop jitter).
- Page size 500 hole (export endpoint): `501 * 0.8ms = 400ms+`, ar 200 concurrent user thakle database e **100,000 QPS** er storm! Connection pool starve hoye jay ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)). GraphQL nested resolver eo exact ei same problem ghote, jekhane **DataLoader** diye batching kora hoy ([GraphQL](/track-03-api-design/02-graphql)).

**Tin ta proven fix:**
1. **Batched `IN` / `ANY` query (recommended default):** Age 50 ta order fetch korun, tarpor 1 ta second query te shob child ekshathe anun: `WHERE order_id = ANY($1::bigint[])`. Total **2 queries**, constant regardless of `N`, ar kono duplicate parent data transfer hoy na.
2. **Eager `LEFT JOIN`:** Ekta single query te parent + child ana. Bhalo 1-to-1 relation er jonno, kintu ekadhik 1-to-many table join korle **Cartesian row multiplication** hoy (10 items × 10 shipments = 100 rows per order!).
3. **`LATERAL` join + `json_agg`:** Jokhon protiti parent er shudhu **top-K** child (jemon latest 3 items) ek round trip e lagbe.

### 3.5 Keyset (Cursor) Pagination vs OFFSET

Prai shob junior developer pagination likhe evabe:

```sql
SELECT id, created_at, total_cents
FROM orders
WHERE merchant_id = $1
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 100000;
```

**Keno `OFFSET` production e fail kore:**
1. **Linear O(offset + limit) cost:** Database kono shortcut mare na — shey 100,020 ta row index/heap theke pore, MVCC visibility check kore, prothom 100,000 ta row **fele dey**, ar shesher 20 ta return kore. Page 1 e latency `1.5ms` hole, Page 5,000 e sheta `650ms–1,400ms` e pouchay!
2. **Data drift (duplicate or skipped rows):** User Page 1 dekhar por jodi 3 ta notun order insert hoy, tahole Page 2 (`OFFSET 20`) fetch korar shomoy ager page er shesher 3 ta order abar duplicate hoye dekhabe. Row delete hole 3 ta order skip hoye jabe.

**Keyset (Seek) Pagination solution:**
Offset number er bodole, previous page er **last row er sort key values** (jemon `created_at` ar deterministic tie-breaker `id`) ekta opaque Base64 cursor hisebe client ke pathan. Next page request e PostgreSQL er row-value comparison use korun:

```sql
SELECT id, created_at, total_cents
FROM orders
WHERE merchant_id = $1
  AND (created_at, id) < ($2, $3)
ORDER BY created_at DESC, id DESC
LIMIT 21; -- fetch page_size + 1 to compute hasNextPage without COUNT(*)
```

Composite index `(merchant_id, created_at DESC, id DESC)` thakle PostgreSQL B-tree er moddhe direct `($2, $3)` position e **seek** kore ar thik porer 21 ta entry pore theme jay. Complexity: **`O(log N + limit)`** — Page 1 hok ba Page 500,000, latency constant **1–3ms**, ar kono duplicate/skip drift nai!

### 3.6 Observability: Slow Query Logs, auto_explain & pg_stat_statements

Query optimize korar prothom niyom: **guess korben na, measure korun** ([Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging)). Production PostgreSQL e duita complementary tool lagbei:

1. **Slow Query Log + `auto_explain` (Tail-latency sniper):**
   - `log_min_duration_statement = 200` (ms) set korle 200ms er beshi shomoy newa protiti individual query log hoy — p99 latency spike debug korar jonno darun ([Latency & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
   - Shudhu SQL log kora enough na, karon production e kon plan cholche sheta dekhte hoy. `auto_explain` extension slow query er actual `EXPLAIN (ANALYZE, BUFFERS)` plan log e dump kore. Production overhead komate `auto_explain.log_timing = off` ba `auto_explain.sample_rate = 0.1` use kora hoy.
   - **Blind spot:** Slow query log **"death by a thousand cuts"** dhorate pare na! Dhorun ekta query matro `3ms` ney, kintu second e 10,000 bar chole. Sheta `3ms * 10,000 = 30 CPU-seconds/sec` (mane **30 ta full CPU core!**) kheye felche, kintu 200ms threshold e kokhonoi slow log e ashbe na.

2. **`pg_stat_statements` (Macro workload profiler):**
   - Shared library (`shared_preload_libraries = 'pg_stat_statements'`), ja protiti query ke normalize kore (`WHERE id = 42` ar `WHERE id = 99` ekshathe `WHERE id = $1`) ar cumulative metrics track kore:
     - `total_exec_time`: shobcheye beshi total DB time kon query khacche (CPU bottleneck rank #1!).
     - `calls` & `mean_exec_time` & `stddev_exec_time`: high-frequency micro-queries ar unpredictable latency variance dhorar jonno.
     - `shared_blks_read` vs `shared_blks_hit`: disk I/O pressure ar cache hit ratio.
     - `temp_blks_written`: kon query `work_mem` exceed kore disk e sort/hash spill korche.
     - `total_plan_time`: jodi planning time execution time er cheye beshi hoy (jemon 15-table join), sheta dhorar jonno.
   - Ei metrics Prometheus e export kore dashboard ar alert banano jay ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

### 3.7 Common SQL Rewrite Patterns

Index thakar poreo SQL lekhar dhoroner karone planner index use korte pare na. Production e shobcheye beshi impact dewa 7 ta rewrite pattern:

1. **Make predicates SARGable (Search ARGument-able):**
   - Indexed column ke function ba arithmetic diye wrap korle B-tree useless hoye jay: `WHERE DATE_TRUNC('day', created_at) = '2026-12-01'` ba `WHERE amount_cents * 100 > 50000`.
   - Rewrite kore column ke raw rakhe range din: `WHERE created_at >= '2026-12-01' AND created_at < '2026-12-02'` ar `WHERE amount_cents > 500`.
2. **Eliminate implicit type casts:**
   - `phone` column `VARCHAR` hole `WHERE phone = 1711000000` (integer) likhle Postgres protiti row cast kore compare kore — index skip hoy! Always parameter er type column er exact type e rakhun.
3. **Rewrite cross-column `OR` into `UNION ALL`:**
   - `WHERE sender_id = $1 OR receiver_id = $1 ORDER BY created_at DESC LIMIT 20` prai-i slow BitmapOr + full sort kore. Duita branch e `UNION ALL` kore protiti branch e `ORDER BY created_at DESC LIMIT 20` dile dutoi lightning-fast Index Scan kore, ar outer query matro 40 ta row sort kore top 20 ney.
4. **Replace `NOT IN` with `NOT EXISTS` (Anti-Join):**
   - `WHERE user_id NOT IN (SELECT user_id FROM blocked_users)` e duita bug: (a) `blocked_users.user_id` e ekta `NULL` thakleo SQL 3-valued logic puro query er result **empty** kore dey! (b) Planner efficient Hash Anti-Join plan korte pare na. `NOT EXISTS` NULL-safe ar direct Anti-Join use kore.
5. **Avoid leading wildcard `LIKE '%term%'`:**
   - B-tree shudhu prefix match (`LIKE 'term%'`) support kore. Substring search er jonno `pg_trgm` GIN index ba full-text `tsvector` use korun; heavy search ranking lagle dedicated search engine e jan ([Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)).
6. **Understand CTE Materialization (`MATERIALIZED` vs `NOT MATERIALIZED`):**
   - PostgreSQL 12+ e non-recursive CTE jodi 1 bar reference hoy, planner shetake **inline** kore (predicate pushdown hoy). Kintu CTE 2+ bar reference hole ba `AS MATERIALIZED` dile eta optimization fence hoye jay — puro CTE age disk/RAM e compute hoy. Force inline korte `AS NOT MATERIALIZED` use kora jay, abar expensive calculation bar bar repeat na korte `AS MATERIALIZED` helpful.
7. **Replace `SELECT *` & exact `COUNT(*)` on huge tables:**
   - `SELECT *` Index-Only Scan block kore ar wide TOASTed `TEXT`/`JSONB` column disk theke tene ane.
   - 50M row table e protiti page load e `SELECT COUNT(*)` chalale seconds lagte pare — keyset pagination e `LIMIT N + 1` diye `hasNext` dekhan, ar rough total lagle `pg_class.reltuples` ba cached summary counter use korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Diagnostics: Tuning Config & `pg_stat_statements` Triage

Nicher `postgresql.conf` snippet ta modern NVMe SSD production database er jonno planner cost tuning ar query observability setup kore, ar tar nicher SQL queries gulo on-call incident e top bottleneck identify kore.

```ini
# postgresql.conf — Planner cost model (NVMe SSD) & Query Observability
# Requires PostgreSQL restart for shared_preload_libraries; others support reload.

shared_preload_libraries = 'pg_stat_statements,auto_explain'

# Cost model tuned for SSD storage with 64 GB host RAM
random_page_cost = 1.1                 # Default 4.0 assumes spinning HDD
effective_cache_size = '48GB'          # ~75% of total RAM (hint only, not allocated)
work_mem = '32MB'                      # Per sort/hash node! Size carefully vs max_connections
hash_mem_multiplier = 2.0              # Allows hash joins up to 64MB before disk spill
default_statistics_target = 200        # Finer histograms for skewed columns (default 100)

# Slow query log for tail-latency outliers
log_min_duration_statement = 200       # Log individual queries taking >= 200ms
log_temp_files = 0                     # Log every sort/hash spill to disk (bytes)

# pg_stat_statements aggregation
pg_stat_statements.max = 10000
pg_stat_statements.track = 'top'       # Track top-level queries (use 'all' for functions)
pg_stat_statements.track_planning = on

# auto_explain for real execution plans of slow outliers
auto_explain.log_min_duration = '500ms'
auto_explain.log_analyze = on
auto_explain.log_buffers = on
auto_explain.log_timing = off          # Keep off in high-QPS prod to avoid clock overhead
auto_explain.sample_rate = 0.1         # Capture 10% of slow queries to limit log volume
```

Ebar production incident e `pg_stat_statements` theke top CPU offender ar temp-file spiller ber korar ar multivariate statistics add korar SQL:

```sql
-- 1. Top 10 queries by total execution time (catches "death by a thousand cuts")
SELECT
  queryid,
  calls,
  ROUND(total_exec_time::numeric, 1) AS total_ms,
  ROUND(mean_exec_time::numeric, 2) AS mean_ms,
  ROUND((100.0 * total_exec_time / NULLIF(SUM(total_exec_time) OVER (), 0))::numeric, 2) AS pct_total_time,
  shared_blks_read AS disk_blocks_read,
  temp_blks_written AS temp_spill_blocks,
  LEFT(query, 120) AS query_sample
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;

-- 2. Inspect column statistics & correlation for a slow table
SELECT
  attname,
  n_distinct,
  null_frac,
  correlation,
  array_length(most_common_vals, 1) AS mcv_count
FROM pg_stats
WHERE schemaname = 'public' AND tablename = 'orders';

-- 3. Fix planner underestimation on correlated columns (merchant_id + status)
CREATE STATISTICS IF NOT EXISTS stats_orders_merchant_status (dependencies, ndistinct, mcv)
ON merchant_id, status
FROM orders;

-- Refresh statistics immediately so the planner picks up the new extended stats
ANALYZE orders;
```

Ekhane duto jinish lokkho korun: (1) `log_temp_files = 0` ar `temp_blks_written` apnake instant bole debe kon query `work_mem` exceed kore disk e spill korche; (2) `CREATE STATISTICS` add korar por `ANALYZE` na chalale extended stats populate hoy na — tai duto eksathe chalate hoy.

### 4.2 Keyset Pagination + Zero N+1 Batching (TypeScript + PostgreSQL)

Nicher Node.js 20+ TypeScript service ta production API te **keyset pagination** ar **batched child loading** (`ANY($1::bigint[])`) eksathe implement kore — zero `OFFSET`, zero `COUNT(*)`, zero N+1 query, ar explicit statement timeout shoho.

```ts
// orders-repository.ts — Keyset pagination + N+1-free batched item loading
import { Pool } from 'pg';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const QUERY_TIMEOUT_MS = 2_000;

export interface OrderItem {
  id: string;
  orderId: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

export interface OrderWithItems {
  id: string;
  merchantId: string;
  status: string;
  totalCents: number;
  createdAt: string;
  items: OrderItem[];
}

export interface CursorPage<T> {
  data: T[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

interface RawCursor {
  createdAt: string; // ISO-8601 timestamp
  id: string;        // BIGINT serialized as string to prevent JS float precision loss
}

function encodeCursor(cursor: RawCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(token: string): RawCursor {
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Partial<RawCursor>;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string' || !/^\d+$/.test(parsed.id)) {
      throw new Error('Invalid cursor structure');
    }
    if (Number.isNaN(Date.parse(parsed.createdAt))) {
      throw new Error('Invalid cursor timestamp');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new Error('Malformed pagination cursor');
  }
}

export async function listMerchantOrders(
  pool: Pool,
  merchantId: string,
  cursorToken?: string,
  requestedLimit = DEFAULT_PAGE_SIZE,
): Promise<CursorPage<OrderWithItems>> {
  const limit = Math.min(Math.max(1, requestedLimit), MAX_PAGE_SIZE);
  const fetchLimit = limit + 1; // Fetch one extra row to determine hasNextPage without COUNT(*)
  const cursor = cursorToken ? decodeCursor(cursorToken) : null;

  // Query 1: Keyset seek using composite index (merchant_id, created_at DESC, id DESC)
  // Explicit column list avoids SELECT * and prevents pulling heavy TOASTed metadata columns
  const ordersSql = cursor
    ? `
      SELECT id::text, merchant_id::text, status, total_cents, created_at
      FROM orders
      WHERE merchant_id = $1
        AND (created_at, id) < ($2::timestamptz, $3::bigint)
      ORDER BY created_at DESC, id DESC
      LIMIT $4
    `
    : `
      SELECT id::text, merchant_id::text, status, total_cents, created_at
      FROM orders
      WHERE merchant_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2
    `;

  const ordersParams = cursor
    ? [merchantId, cursor.createdAt, cursor.id, fetchLimit]
    : [merchantId, fetchLimit];

  const orderResult = await pool.query({
    text: ordersSql,
    values: ordersParams,
    query_timeout: QUERY_TIMEOUT_MS,
  });

  const hasNextPage = orderResult.rows.length > limit;
  const pageRows = hasNextPage ? orderResult.rows.slice(0, limit) : orderResult.rows;

  if (pageRows.length === 0) {
    return { data: [], nextCursor: null, hasNextPage: false };
  }

  // Query 2: Batch-fetch all child items in ONE round-trip (eliminates N+1 completely)
  const orderIds = pageRows.map((row) => row.id as string);
  const itemsResult = await pool.query({
    text: `
      SELECT id::text, order_id::text, sku, quantity, unit_price_cents
      FROM order_items
      WHERE order_id = ANY($1::bigint[])
      ORDER BY order_id, id
    `,
    values: [orderIds],
    query_timeout: QUERY_TIMEOUT_MS,
  });

  // Group child rows in memory in O(K) time
  const itemsByOrderId = new Map<string, OrderItem[]>();
  for (const row of itemsResult.rows) {
    const orderId = row.order_id as string;
    const list = itemsByOrderId.get(orderId) ?? [];
    list.push({
      id: row.id as string,
      orderId,
      sku: row.sku as string,
      quantity: row.quantity as number,
      unitPriceCents: row.unit_price_cents as number,
    });
    itemsByOrderId.set(orderId, list);
  }

  const data: OrderWithItems[] = pageRows.map((row) => ({
    id: row.id as string,
    merchantId: row.merchant_id as string,
    status: row.status as string,
    totalCents: row.total_cents as number,
    createdAt: (row.created_at as Date).toISOString(),
    items: itemsByOrderId.get(row.id as string) ?? [],
  }));

  const lastRow = data[data.length - 1];
  const nextCursor = hasNextPage
    ? encodeCursor({ createdAt: lastRow.createdAt, id: lastRow.id })
    : null;

  return { data, nextCursor, hasNextPage };
}
```

Ei pattern tar beauty dekhen: page size 20 hok ba 100, ar table e 50 million row thakuk — **always exactly 2 fast index queries**, constant ~2–5ms database time, kono `OFFSET` waste nai, kono `COUNT(*)` scan nai, ar JavaScript er `Number` precision loss bachate `BIGINT` ke string hisebe serialize kora hoyeche.

### 4.3 Production SQL Rewrite Patterns (Before vs After)

Nicher SQL block e 4 ta real-world slow query ar tader optimizer-friendly rewrite dekhano holo, jar protiti production e 10x–200x latency komay.

```sql
-- ============================================================================
-- Pattern 1: Non-SARGable function wrapper -> Index-friendly range predicate
-- ============================================================================
-- BAD: Forces Seq Scan because DATE_TRUNC hides created_at from the B-tree index
SELECT id, total_cents
FROM orders
WHERE DATE_TRUNC('day', created_at) = TIMESTAMPTZ '2026-12-19 00:00:00+00';

-- GOOD: Uses Index Scan / Index-Only Scan on (created_at)
SELECT id, total_cents
FROM orders
WHERE created_at >= TIMESTAMPTZ '2026-12-19 00:00:00+00'
  AND created_at <  TIMESTAMPTZ '2026-12-20 00:00:00+00';


-- ============================================================================
-- Pattern 2: NOT IN (NULL trap + slow SubPlan) -> NOT EXISTS (Hash Anti-Join)
-- ============================================================================
-- BAD: Returns 0 rows if blocked_accounts.user_id contains ANY NULL; blocks Anti-Join
SELECT u.id, u.email
FROM users u
WHERE u.id NOT IN (SELECT b.user_id FROM blocked_accounts b);

-- GOOD: NULL-safe and enables fast Hash Anti-Join or Merge Anti-Join
SELECT u.id, u.email
FROM users u
WHERE NOT EXISTS (
  SELECT 1
  FROM blocked_accounts b
  WHERE b.user_id = u.id
);


-- ============================================================================
-- Pattern 3: Cross-column OR + ORDER BY LIMIT -> UNION ALL of indexed branches
-- ============================================================================
-- Required indexes: (sender_id, created_at DESC) and (receiver_id, created_at DESC)
-- BAD: Planner often falls back to BitmapOr + full Sort across all matching messages
SELECT id, sender_id, receiver_id, body, created_at
FROM messages
WHERE sender_id = $1 OR receiver_id = $1
ORDER BY created_at DESC
LIMIT 20;

-- GOOD: Each branch reads at most 20 rows via Index Scan; outer query sorts <= 40 rows
-- Use UNION (not UNION ALL) only if a user can message themselves (sender_id = receiver_id)
SELECT id, sender_id, receiver_id, body, created_at
FROM (
  (
    SELECT id, sender_id, receiver_id, body, created_at
    FROM messages
    WHERE sender_id = $1
    ORDER BY created_at DESC
    LIMIT 20
  )
  UNION ALL
  (
    SELECT id, sender_id, receiver_id, body, created_at
    FROM messages
    WHERE receiver_id = $1 AND sender_id <> $1
    ORDER BY created_at DESC
    LIMIT 20
  )
) AS combined
ORDER BY created_at DESC
LIMIT 20;


-- ============================================================================
-- Pattern 4: Top-N per group -> CROSS JOIN LATERAL (avoids full-table window sort)
-- ============================================================================
-- BAD: Scans and sorts ALL orders for all active merchants before filtering rn <= 3
WITH ranked AS (
  SELECT o.*, ROW_NUMBER() OVER (PARTITION BY o.merchant_id ORDER BY o.created_at DESC) AS rn
  FROM orders o
  JOIN merchants m ON m.id = o.merchant_id
  WHERE m.tier = 'enterprise'
)
SELECT merchant_id, id, total_cents, created_at
FROM ranked
WHERE rn <= 3;

-- GOOD: Uses index (merchant_id, created_at DESC) to fetch exactly 3 rows per enterprise merchant
SELECT m.id AS merchant_id, latest.id, latest.total_cents, latest.created_at
FROM merchants m
CROSS JOIN LATERAL (
  SELECT o.id, o.total_cents, o.created_at
  FROM orders o
  WHERE o.merchant_id = m.id
  ORDER BY o.created_at DESC
  LIMIT 3
) AS latest
WHERE m.tier = 'enterprise';
```

Pattern 3 e `AND sender_id <> $1` filter ta lokkho korun: eta self-message duplicate atkay `UNION` er expensive deduplication sort chharai! Ar Pattern 4 e jodi 50 ta enterprise merchant thake ar `orders` table e 30 million row thake, `ROW_NUMBER()` million row sort kore 2.5 second nibe, kintu `LATERAL` join matro `50 * 3 = 150` ta index entry pore **4ms** e shesh korbe.

## 5. System Designer's Trade-offs

Query optimization e kono single "best" algorithm ba pattern nai — data volume, memory budget, ar access pattern er upor base kore choice change hoy:

| Decision / Mechanism | Complexity / Cost Profile | Startup Latency | Memory Footprint | Best Use Case | Primary Limitation |
|---|---|---|---|---|---|
| Sequential Scan | `O(N)` sequential I/O | Very low | Minimal | Small tables or returning over 15–25% of rows | Reads entire table even if only 5 rows match |
| Index Scan | `O(log N + K)` random I/O | Very low | Minimal | High selectivity (under 1–5% rows) or `ORDER BY ... LIMIT` | Random heap fetches degrade fast at medium selectivity |
| Bitmap Scan | `O(log N + pages)` sorted I/O | Medium (builds bitmap) | Up to `work_mem` | Medium selectivity (1–20%) or combining multiple indexes | Loses sort order; degrades to lossy recheck past `work_mem` |
| Nested Loop Join | `O(N * log M)` with index | Very low | Minimal | Small outer input + indexed inner join key; non-equi joins | Catastrophic `O(N * M)` if outer row estimate is way too low |
| Hash Join | `O(N + M)` in memory | High (build phase) | Up to `work_mem * 2` | Unsorted medium/large equality joins | Spills to temp disk if build side exceeds memory; `=` only |
| Merge Join | `O(N + M)` pre-sorted | Low if indexed, high if Sort | Low–Medium | Very large tables already ordered by index or needing sorted output | Requires explicit sort if join keys are not indexed |
| Keyset Pagination | `O(log N + limit)` | Very low | Minimal | Infinite scroll, feeds, high-volume APIs, cursor exports | Cannot jump directly to arbitrary "Page 47" |
| OFFSET Pagination | `O(offset + limit)` | Grows linearly | Minimal | Small admin tables (under 5,000 rows) needing page numbers | Slow at deep pages; duplicate/missing rows under concurrent writes |

### When to use deep query optimization

- Query ta hot path e ache (high QPS, customer-facing API, checkout, feed) ar `pg_stat_statements` e top 10 total execution time ba disk read er moddhe pore.
- Data volume next 12 mash e 5x–10x barar projection ache — ajker 40ms query 6 mash por 4 second hoye outage ghatabe.
- Database CPU, IOPS, ba connection pool saturation e pouchacche, ar hardware upgrade er cost onek beshi.

### When NOT to use heavy query optimization

- Internal admin report ba weekly batch job ja dine 2 bar chole ar 800ms ney — ekhane unreadable SQL trick likhe maintainability nosto korar kono mane nai.
- Table e permanent bhabe kom row thakbe (jemon `countries` table e 200 row) — ekhane Seq Scan 0.05ms e shesh hoy, index add korle ulta write overhead barabe.
- Problem ta query plan na hoye lock contention ba vacuum bloat hole — age [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking) check korun.

### Pros of systematic query optimization

- **Massive ROI:** Zero infrastructure cost e 10x–500x latency improvement ar 50%–80% DB CPU reduction pawa jay.
- **Predictable tail latency:** Plan stability ar keyset pagination p99 spikes eliminate kore.
- **Longer runway on single primary:** Sharding ba complex distributed architecture e jawar age single PostgreSQL node onek bochor scale kore.

### Cons / risks

- **Over-indexing write penalty:** Protiti query er jonno alada index banaile `INSERT`/`UPDATE` slow hoy, WAL volume bare, ar HOT updates break hoy ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).
- **Brittle SQL complexity:** Excessive query rewrite ba CTE fencing pore onno developer er jonno bujha kothin kore tole.
- **Misconfigured `work_mem` OOM risk:** `work_mem` blind bhabe 512MB set korle 200 concurrent complex query (protiti te 3 ta sort/hash node) `200 * 3 * 512MB = 300 GB` RAM cheye server OOM-kill kore dite pare!

### Alternatives when single-node SQL optimization hits its ceiling

- **Application / Redis Caching:** Same hot read query second e 50,000 bar cholle SQL optimize koreo limit ache — Redis e cache korun ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).
- **Read Replicas:** Read-heavy analytics ar search query primary theke read replica te offload korun ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Materialized Views / Pre-aggregated Rollups:** Expensive multi-table dashboard aggregation periodically pre-compute kore rakhun.
- **Table Partitioning & Sharding:** Single table 100GB–1TB+ cross korle time/tenant partitioning ba horizontal sharding e jan ([Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations), [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
- **OLAP Warehouse / Search Engine:** Heavy analytical scan (ClickHouse, BigQuery) ba full-text fuzzy search (Elasticsearch) OLTP PostgreSQL er baire niye jan ([Columnar OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Stale statistics & correlated column blindness flipping plans overnight.**
  *Symptom:* Kal porjonto 15ms e chola query hothat aj 8 second nicche; `EXPLAIN ANALYZE` e `rows=12` estimate dekhay kintu `actual rows=480000`.
  *Root cause:* Bulk import er por `ANALYZE` chalano hoy nai, othoba duita correlated column (`tenant_id` + `region`) er karone planner independence assume kore row count 10,000x underestimate koreche ar Hash Join er bodole Nested Loop pick koreche.
  *Fix:* Bulk load er por explicit `ANALYZE` chalun, boro table e `autovacuum_analyze_scale_factor = 0.01` set korun, ar correlated filter column e `CREATE STATISTICS` add korun.

- **Leaving `random_page_cost = 4.0` on cloud NVMe SSDs.**
  *Symptom:* Perfect index thakar poreo planner bar bar Sequential Scan choose kore, ar developer ra bhabche "Postgres amar index ignore korche".
  *Root cause:* PostgreSQL er default `random_page_cost = 4.0` 1990s er spinning hard disk er jonno tuned; SSD te random read almost sequential read er shoman fast.
  *Fix:* SSD / AWS gp3 / NVMe instance e `random_page_cost = 1.1` ar realistic `effective_cache_size` (50%–75% of RAM) set korun.

- **Silent `work_mem` disk spills — or OOM crash from setting it too high.**
  *Symptom:* Query memory te sort/hash korte na pere `External Merge Disk: 45000kB` ba `Batches: 16` dekhay ar IOPS spike kore; onnodike global `work_mem = '512MB'` set korar por peak traffic e Postgres OOM-killed hoy.
  *Root cause:* `work_mem` per-connection na, eta **per-sort/hash-operator per-query** limit! Ekta query te 4 ta hash/sort node thakle sheta `4 * work_mem` use korte pare.
  *Fix:* Global `work_mem` conservative rakhun (e.g. `16MB`–`64MB`), `log_temp_files = 0` diye spill monitor korun, ar heavy reporting session e per-transaction `SET LOCAL work_mem = '256MB'` use korun.

- **Prepared statement generic plan regression on skewed multi-tenant data.**
  *Symptom:* Ekta query prothom 5 bar 5ms e chole, kintu 6th call theke boro tenant er jonno hothat 3 second ney.
  *Root cause:* 6th execution e PostgreSQL custom plan chhere cached generic plan e switch koreche, jeta average chhoto tenant er jonno bhalo kintu 10M-row enterprise tenant er jonno terrible.
  *Fix:* Skewed query te `plan_cache_mode = force_custom_plan` set korun, ba multi-tenant query te tenant-specific partitioning use korun.

- **Hidden ORM N+1 storms passing staging and melting production.**
  *Symptom:* Local ar staging e endpoint 25ms e pass kore, kintu production e 100ms–2s latency ar database CPU 100% with thousands of identical `SELECT ... WHERE order_id = $1` queries.
  *Root cause:* Staging database e shudhu 3–5 ta test row chilo, ar local network latency 0.1ms — tai 5 ta extra query chokhe pore nai.
  *Fix:* Integration test e query-count assertion (e.g. max 3 queries per endpoint) enforce korun, `pg_stat_statements` e high-`calls` queries audit korun, ar eager batching (`ANY($1)` / DataLoader) default banan.

- **Shipping `OFFSET` pagination & live `COUNT(*)` to public APIs.**
  *Symptom:* User ba scraper deep page (`?page=4000`) hit korlei DB CPU spike kore, ar mobile infinite scroll e user ra same item dui bar dekhe.
  *Root cause:* `OFFSET` linear scan kore row discard kore, ar `COUNT(*)` protiti request e millions of index/heap entries count kore.
  *Fix:* Public API ar feed e keyset (cursor) pagination + `LIMIT N + 1` use korun; jodi `OFFSET` unavoidable hoy (internal admin UI), maximum offset hard-cap korun (e.g. max 10,000 rows).

### 1-Minute Cheat Sheet

- **Planner = Statistics + Cost Model:** Stale stats mane bhul row estimate, ar bhul row estimate mane bhul join/scan plan (`ANALYZE` + `CREATE STATISTICS` + SSD `random_page_cost = 1.1`).
- **Scan selection rule:** Under 1–5% rows → Index / Index-Only Scan; 1–20% rows or multi-index → Bitmap Scan; over 15–25% rows or tiny table → Sequential Scan.
- **Join algorithms:** Small outer + indexed inner → **Nested Loop**; unsorted medium/large `=` join → **Hash Join** (watch `work_mem` batches); huge pre-sorted or sorted-output join → **Merge Join**.
- **Check `EXPLAIN (ANALYZE, BUFFERS)`:** Estimated rows vs Actual rows 10x+ mismatch mane stats problem; high `shared read` mane disk I/O; `temp written` mane `work_mem` spill; high `Heap Fetches` on Index-Only Scan mane `VACUUM` lagbe.
- **Kill N+1 queries:** Never run queries inside a loop; batch with `WHERE parent_id = ANY($1::bigint[])` (2 queries total) or use `LATERAL` / DataLoader.
- **Keyset pagination over `OFFSET`:** `(created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT N + 1` gives constant `O(log N)` latency at any depth with zero page drift.
- **Observe both tails and totals:** Slow query log + `auto_explain` catches p99 outliers; `pg_stat_statements` (`total_exec_time`, `temp_blks_written`) catches high-QPS "death by a thousand cuts".
- **SARGable predicates:** Never wrap indexed columns in functions (`DATE_TRUNC`, `LOWER`) or mismatched types — transform the parameter into a range instead.
- **High-impact rewrites:** `NOT IN` → `NOT EXISTS` (NULL-safe Anti-Join); cross-column `OR` + `LIMIT` → `UNION ALL`; Top-N per group → `CROSS JOIN LATERAL`; drop `SELECT *` and live `COUNT(*)`.
- **Tune `work_mem` safely:** It applies per sort/hash node, not per connection — keep global conservative and raise locally with `SET LOCAL work_mem` for analytics.
