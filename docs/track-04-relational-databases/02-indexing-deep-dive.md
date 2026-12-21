---
title: "Indexing Deep Dive"
description: "B+tree internals, Hash, GIN, GiST, and BRIN indexes, composite column order, covering and partial indexes, write cost, and reading EXPLAIN ANALYZE."
---

# Indexing Deep Dive

> Index chara relational database mane 10 million row er moddhe ekta ekta kore khuje berano — p99 latency 4ms theke 2.8s e jump kore. Ei module e amra B+tree er bhitore dhukbo, specialized index gulo chiniye nibo, ar `EXPLAIN ANALYZE` pore query er ashol bottleneck dhorte shikhbo.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform er `orders` table e 25 million row ache. Protiti row average 320 bytes, mane puro table ta disk e prai **8 GB** (PostgreSQL er 8 KB page hisebe prai 1,000,000 page). Ekhon ekjon customer app khule tar recent order dekhte chailo:

```sql
SELECT id, status, total_cents, created_at
FROM orders
WHERE customer_id = 481920
ORDER BY created_at DESC
LIMIT 20;
```

Database e jodi kono **index** na thake, tahole PostgreSQL ke **Sequential Scan** korte hobe — mane prothom page theke shesh page porjonto shob 1,000,000 ta page (8 GB data) pore dekhte hobe kon row gulo te `customer_id = 481920`. NVMe SSD 2 GB/s e porleo ei ekta query te 4 second lagbe, CPU 100% e jabe, ar memory cache (`shared_buffers`) ekdom flush hoye jabe. Peak hour e 200 jon user ekshathe order history khulle puro database lock-up hoye jabe.

Ekhon bhabun ekta 1,200 page er thick textbook er kotha. Apni jodi "MVCC" topic ta khujte chan, apni page 1 theke line-by-line porben na. Apni boi er sheshe **Index** section e giye alphabetically `M` → `MVCC` khujben, dekhen lekha `page 412, 415`, tarpor direct oi duita page e jump korben. Database index thik same kaaj ta kore: eta ekta separate, sorted (ba hashed/inverted) auxiliary data structure ja key value theke row er exact physical location (**heap page + offset**, PostgreSQL e jar naam `ctid`) e point kore.

Ekhon same query ta `(customer_id, created_at DESC)` er upor ekta **B+tree composite index** thakle ki hoy?

- 25 million row er B+tree er height matro **4 level** (Root → Branch → Branch → Leaf).
- Database matro **4 ta index page** traverse kore direct `customer_id = 481920` er shobcheye recent 20 ta row peye jay.
- Disk/cache read: 1,000,000 page (8 GB) theke neme eshe **~15–24 page (~160 KB)**!
- Query latency: **4,000 ms theke 0.8 ms** — prai **5,000x faster**.

Kintu index kono free lunch na. Protiti extra index mane:

1. **Write amplification:** protiti `INSERT`, `DELETE`, ar onek `UPDATE` e table er heap page charao shob affected index page update korte hoy.
2. **Disk o RAM pressure:** hot index working set jodi `shared_buffers` e na dhore, tahole index lookup eo random disk I/O hoye latency kharap hoye jay.
3. **Maintenance overhead:** `VACUUM`, checkpoint, ar WAL (Write-Ahead Log) volume bere jay.

Real-world production system e — Stripe er payment ledger, Uber er trip history, GitHub er issue search, ba kono SaaS multi-tenant dashboard — database performance er 80% problem-i hoy missing index, bhul column order, ba over-indexing er karone. Tai ekjon backend ba system engineer er jonno index er internals bojha non-negotiable.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay PostgreSQL er ekta **B+tree Index Scan** kivabe kaj kore — Root page theke Branch ar Leaf page hoye kivabe **Heap Table** er exact page (`ctid`) theke full row fetch kore, ar **Index-Only Scan** kokhon Heap touch na korei **Visibility Map** check kore result ferot dey.

```mermaid
flowchart TD
  Q["SQL Query: WHERE customer_id = 481920 AND created_at > X"] --> PLAN["Query Planner"]
  PLAN --> ROOT["B+tree Root Page (8 KB)"]
  ROOT --> B1["Branch Page (keys 1..500000)"]
  ROOT --> B2["Branch Page (keys 500001..999999)"]
  B1 --> L1["Leaf Page (key + ctid + INCLUDE cols)"]
  B1 --> L2["Next Leaf Page (doubly linked)"]
  L1 <--> L2
  L1 --> DEC{"Covering index + all-visible?"}
  DEC -- "Yes: check Visibility Map" --> VM["Visibility Map (2 bits per heap page)"]
  VM --> IOS["Index-Only Scan Result (0 heap fetches)"]
  DEC -- "No: fetch full row / check MVCC" --> HEAP[("Heap Table Pages (8 KB blocks)")]
  HEAP --> IS["Index Scan Result (ctid lookup)"]
```

**Diagram walkthrough:**

- **Query Planner** table statistics (`pg_stats`) dekhe decide kore kon index use korbe, naki direct Sequential Scan sosta hobe ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)).
- **Root → Branch → Leaf** traversal hocche B+tree lookup path. Protiti page PostgreSQL e fixed **8 KB** size er hoy, ar ekta internal page e shadharonoto 200 theke 500 ta child pointer dhore. Tai 100 million row er table eo tree er depth 3 theke 4 level er beshi hoy na.
- **Doubly linked Leaf Pages** mane ekbar range er prothom matching key khuje pele ar root e ferot jete hoy na — leaf page gulo pashapashi forward ba backward scan korlei range query ar `ORDER BY` solve hoye jay.
- **Heap Table** hocche ashol row data (unordered 8 KB page er collection). PostgreSQL e shob secondary index (even primary key) non-clustered: leaf entry te thake `(key_value, ctid)`, jekhane `ctid` holo `(page_number, tuple_offset)`.
- **Visibility Map (VM)** track kore kon heap page er shob row shob active transaction er jonno visible. Jodi index e query er shob column thake (**covering index**) ar VM bit set thake, PostgreSQL heap page e na giyei **Index-Only Scan** diye result return kore.

## 3. Deep Dive & Working Mechanism

### 3.1 B+tree Structure & Internals

Relational database (PostgreSQL, MySQL InnoDB, Oracle, SQL Server) er default index holo **B+tree** (Balanced Plus Tree). Storage engine level e B-tree ar LSM-tree er comparison amra [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) module e detail e dekhi; ekhane amra query indexing er drishtikon theke B+tree er mechanics bujhbo.

B+tree er 4 ta critical structural property ache:

1. **Always balanced:** Root theke jekono leaf page er distance shobshomoy equal. Worst-case lookup complexity shobshomoy `O(log_B N)`, jekhane `B` holo branching factor (fan-out).
2. **High fan-out (`B`):** 8 KB page e jodi protiti index tuple (key + 6-byte child pointer + header) ~24 bytes hoy, tahole ekta internal page e prai `8192 / 24 ≈ 340` ta child pointer dhore.
   - Level 1 (Root): 1 page → 340 branches
   - Level 2 (Branch): 340 pages → 115,600 branches
   - Level 3 (Branch): 115,600 pages → ~39,300,000 leaf pages
   - Protiti leaf page e 200 entry thakle 4 level ei **~7.8 billion rows** index kora shombhob!
3. **Data pointers only at leaves:** B-tree er moton internal node e row pointer rakha hoy na; shudhu separator key ar child page pointer thake. Ete internal node e aro beshi key dhore, fan-out bare, ar tree height kom thake. Root ar top branch page gulo prai shobshomoy RAM (`shared_buffers`) e pinned thake, tai practical disk I/O hoy 1–2 ta leaf page read.
4. **Linked leaf pages:** Protiti leaf page e `prev` ar `next` sibling pointer thake. Ejonno `BETWEEN`, `>`, `<`, `LIKE 'abc%'`, ar `ORDER BY` range scan khub fast hoy.

**PostgreSQL (Heap + Secondary Indexes) vs MySQL InnoDB (Clustered Index):**

- **PostgreSQL:** Primary key kono special clustered table na — eta arekta regular B+tree index jar leaf e `ctid` (physical page + slot) thake. Shob secondary index direct `ctid` e point kore (1 hop to heap). Trade-off: row physically move hole (e.g., non-HOT `UPDATE`), shob index update korte hoy.
- **MySQL InnoDB:** Primary key holo **Clustered Index** — leaf page er moddhei full row stored thake. Secondary index er leaf e physical address er bodole **primary key value** thake. Tai secondary index lookup e duita B+tree search lage (secondary tree → primary key tree). Ejonno InnoDB te primary key chhoto (`BIGINT`) rakha critical, karon boro primary key (e.g., `UUID` string) protiti secondary index er size baray dey.

**Page Splits & Random Keys (`UUIDv4` vs `BIGINT` / `UUIDv7`):**

Jokhon ekta leaf page 100% bhorti hoye jay ar notun key shei page er majhe insert hoy, tokhon **page split** ghote: 1 ta page bhenge 2 ta ~50% full page hoy, ar parent branch page e notun separator key add hoy. Sequential key (`BIGINT`, `UUIDv7`, `ULID`) shobshomoy rightmost leaf page e insert hoy — PostgreSQL ekhane **90/10 rightmost split** kore, fole index ~90% dense thake. Kintu random `UUIDv4` puro key-space jure randomly page split ghotay, index ~65–70% full thake (30% bloat), ar random leaf page gulo cache thrash kore.

### 3.2 Specialized Index Types: Hash, GIN, GiST, BRIN

B+tree 85% relational workload cover kore, kintu shob data type ar operator er jonno B+tree optimal na. PostgreSQL e aro 4 ta battle-tested index access method ache:

#### Hash Index

- **Mechanism:** Key er upor 32-bit hash function chaliye hash bucket e `(hash_code, ctid)` store kore.
- **Operators:** Shudhu exact equality (`=`). Range (`<`, `>`), sorting (`ORDER BY`), `LIKE`, ba multi-column composite lookup support kore na.
- **Numbers & Reality:** PostgreSQL 10 theke Hash index WAL-logged ar crash-safe (age unsafe chilo). Jodi column ta boro string hoy — jemon 200-byte URL, SHA-256 token, ba long idempotency key — tokhon B+tree puro 200-byte key ta internal ar leaf page e store kore, kintu Hash index shudhu 4-byte hash code store kore. Fole Hash index 3x–5x chhoto hoy ar point lookup e 1–2 page read ei result dey.
- **Limitation:** Unique constraint enforce korte pare na; duplicate key beshi hole overflow bucket chain boro hoye performance degrade hoy.

#### GIN (Generalized Inverted Index)

- **Mechanism:** B+tree protiti row er jonno 1 ta entry rakhe. **GIN** ulto kaaj kore — eta ekta **composite value** (jemon JSONB document, `TEXT[]` array, ba full-text `tsvector`) ke element/token e bhange ar ekta B+tree map banay: `token → posting list (ba posting tree) of ctid`.
- **Operators:** `JSONB` (`@>`, `?`, `?&`, `?|`), `ARRAY` (`&&`, `@>`, `<@`), full-text search (`@@`), ar `pg_trgm` substring match (`ILIKE '%shirt%'`).
- **Write Cost & `fastupdate`:** Ekta single JSONB document e 50 ta key thakle ekta `INSERT` e GIN index e 50 ta posting list update korte hoy — eta 10x–20x slower than B+tree! Eita mitigate korte PostgreSQL default `fastupdate = on` rakhe: notun entry gulo ekta unordered **pending list** (default `gin_pending_list_limit = 4MB`) e append hoy. Pending list 4 MB cross korle je unlucky transaction ta tokhon write korche, shei transaction ke puro list ta main tree te flush korte hoy — jar fole unexpected **latency spike** (p99 10ms theke 600ms!) dekha jay. High-throughput production system e onek shomoy `fastupdate = off` kore consistent latency rakha hoy, ba `gin_pending_list_limit` chhoto (e.g., `1MB`) rekhe frequent `VACUUM` chalano hoy.
- **Tip for JSONB:** Default `jsonb_ops` protiti key ar value alada kore index kore. Jodi apni shudhu `@>` containment query chalan, `jsonb_path_ops` use korun — eta index size **60–75% komay** ar query 2x–3x fast kore. Large-scale full-text search ba relevance ranking lagle dedicated search engine e jaben ([Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)).

#### GiST (Generalized Search Tree)

- **Mechanism:** GiST ekta balanced tree framework jekhane protiti internal node tar child node gulor **bounding predicate** (jemon 2D bounding box, time interval envelope, ba signature bitmap) store kore. Search er shomoy je branch er bounding box query er shathe overlap kore na, puro subtree ta prune hoye jay.
- **Operators & Use Cases:**
  - **Geospatial (PostGIS):** nearby driver, polygon containment, K-Nearest Neighbor (`ORDER BY location <-> point LIMIT 10`). Details in [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing).
  - **Range types (`tstzrange`, `daterange`):** hotel booking overlap check (`&&`) ar **Exclusion Constraints** (`EXCLUDE USING gist (room_id WITH =, during WITH &&)`) ja database level ei double-booking impossible kore dey.
  - **Trigram fuzzy search (`pg_trgm`):** `ILIKE '%query%'` ba similarity (`<->`).
- **Lossy Nature:** GiST er signature onek shomoy lossy (false positive thakte pare), tai PostgreSQL heap theke row ene **recheck** kore. Write speed GIN er cheye fast, kintu lookup speed exact token match e GIN er cheye slow.

#### BRIN (Block Range Index)

- **Mechanism:** B+tree protiti row er location rakhe; **BRIN** protiti contiguous range of heap pages (default `pages_per_range = 128` pages = 1 MB) er shudhu **metadata summary** (`min`, `max`, `has_nulls`) store kore.
- **Mind-blowing size ratio:** 100 GB er ekta append-only `events` table (12.8 million pages) er `created_at` column e:
  - B+tree index size: **~25 GB**
  - BRIN index size (`pages_per_range = 128`): **~4 MB** — **6,000x chhoto!**
- **Strict Condition:** BRIN shudhu tokhon-i kaj kore jokhon column er logical value ar heap er physical storage order er **correlation** 1.0 ba -1.0 er kachakachi thake (check `SELECT correlation FROM pg_stats WHERE tablename = 'events' AND attname = 'created_at'`). Append-only timestamp, auto-increment `BIGINT` ID, ba immutable audit log ideal. Jodi table e random `UPDATE`/`DELETE` kore old space reuse hoy, correlation bhenge jay ar protiti block range er `[min, max]` overlap kore — tokhon BRIN useless hoye jay.
- **PostgreSQL 14+ Upgrade:** `minmax_multi_ops` (stores multiple small ranges per block) ar `bloom_ops` (for equality on low-correlation append-only columns) BRIN ke aro flexible koreche. Time-series workload onek boro hole partitioning ba specialized TSDB o dekhte paren ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)).

### 3.3 Composite Indexes & Column Order (The ESR Rule)

Multi-column index (`CREATE INDEX ON orders (tenant_id, status, created_at)`) B+tree te lexicographically sorted thake: prothome `tenant_id` diye sort, same `tenant_id` er bhitore `status` diye sort, tar bhitore `created_at` diye sort.

```mermaid
flowchart LR
  subgraph Composite["B+tree Leaf Order: (tenant_id, status, created_at)"]
    direction TB
    R1["(10, 'paid', 2026-12-01)"]
    R2["(10, 'paid', 2026-12-05)"]
    R3["(10, 'paid', 2026-12-09)"]
    R4["(10, 'pending', 2026-12-02)"]
    R5["(10, 'pending', 2026-12-08)"]
    R6["(11, 'paid', 2026-12-01)"]
  end
  Q1["WHERE tenant_id = 10 AND status = 'paid' AND created_at >= '2026-12-04'"] --> R2
  R2 --> R3
```

**Leftmost Prefix Rule:**

`(a, b, c)` er upor index thakle sheta natively serve korte pare:

- `WHERE a = ?` (yes)
- `WHERE a = ? AND b = ?` (yes)
- `WHERE a = ? AND b = ? AND c = ?` (yes)
- `WHERE a = ? AND c = ?` (partially — `a` diye jump korbe, kintu `c` er jonno `a` er shob leaf entry scan korbe)
- `WHERE b = ?` or `WHERE c = ?` (cannot use index efficiently — full index scan or seq scan!)

**Column Ordering Rule — Equality → Sort → Range (ESR):**

1. **Equality (`=`, `IN`) columns age din:** Equality predicate tree ke ekta single exact slice e narrow kore dey.
2. **Sort (`ORDER BY`) column tarpor (jodi range na thake) ba Range (`>`, `<`, `BETWEEN`) column sheshe din:** Ekbar kono column e **range** condition dile, tar porer column er sorting ar contiguous thake na!
   - *Wrong order:* `(created_at, tenant_id)` for `WHERE tenant_id = 10 AND created_at >= '2026-12-01'`. Ekhane `created_at >= '2026-12-01'` e shob tenant er row mix thake, tai database ke lakh lakh entry pore `tenant_id = 10` filter korte hoy.
   - *Right order:* `(tenant_id, created_at)` — direct `tenant_id = 10` er contiguous block e jump kore, tarpor `created_at >= '2026-12-01'` slice scan kore, ar result age thekei `created_at` e sorted thake (zero extra `Sort` node in plan!).
3. **Multiple Equality Columns er Moddhe Kon Ta Age?**
   - Jodi shob query te `tenant_id = ? AND status = ?` eksathe thake, tahole **most reusable prefix** (je column onno query teo eka use hoy, e.g., `tenant_id`) age rakhun.
   - Reusability same hole **higher cardinality / selectivity** age rakhle tree pruning better hoy, ar PostgreSQL er B-tree deduplication (PG 13+) duplicate leading keys compress kore.
4. **Sort Direction Mix:** Jodi query bole `ORDER BY a ASC, b DESC`, tahole index `(a, b)` backward scan korle `a DESC, b DESC` dey — `a ASC, b DESC` dey na! Ejonno mixed direction lagle index eo explicit `CREATE INDEX ON t (a ASC, b DESC)` dite hoy.

### 3.4 Covering Indexes (`INCLUDE`) & Index-Only Scans

Index Scan e duita phase thake: (1) B+tree traverse kore matching `ctid` ber kora, (2) protiti `ctid` er jonno **Heap Page** e random lookup kore baki column gulo (`total_cents`, `status`) pora. Jodi query 5,000 row match kore, tahole 5,000 ta scattered heap page read korte 150ms lege jete pare.

**Covering Index** mane query er `SELECT`, `WHERE`, ar `ORDER BY` e joto column lage, shob index ei available. PostgreSQL 11+ e `INCLUDE` clause diye non-key payload column add kora jay:

```sql
CREATE INDEX idx_orders_customer_recent
ON orders (customer_id, created_at DESC)
INCLUDE (status, total_cents);
```

**Keno `INCLUDE` bhalo, `(customer_id, created_at DESC, status, total_cents)` er cheye?**

1. **Higher internal fan-out:** `INCLUDE` column gulo shudhu **leaf page** e store hoy, internal branch page e na. Tai branch page chhoto thake ar tree depth kom thake.
2. **Preserves `UNIQUE` semantics:** Apni likhte paren `CREATE UNIQUE INDEX ON users (email) INCLUDE (id, password_hash)` — uniqueness shudhu `email` e enforce hobe, kintu login query `Index Only Scan` pabe!
3. **Non-B-tree types supported:** `INCLUDE` e emon data type rakha jay jar B-tree comparison operator nai (jemon `JSONB` summary ba `bytea`).

**The Visibility Map Catch (MVCC Interaction):**

PostgreSQL e index entry te transaction visibility (`xmin`/`xmax`) store thake na ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). Tahole Index-Only Scan kivabe jane ekta row committed o visible kina? **Visibility Map (VM)** diye! Protiti heap page er jonno VM e 2 bit thake (`all-visible`, `all-frozen`). Jodi VM bit `1` hoy, PostgreSQL heap page touch kore na (`Heap Fetches: 0`). Kintu table e heavy write cholle ar `autovacuum` pichiye thakle VM bit `0` thake — tokhon "Index Only Scan" holeo `Heap Fetches: 4820` hoye normal Index Scan er moton slow hoye jay!

### 3.5 Partial & Expression Indexes

#### Partial Indexes

Shob row ke index korar dorkar ki, jodi apnar query shudhu table er 2% row niye kaaj kore?

Dhorun `jobs` queue table e 50 million completed job ache, ar shudhu 15,000 ta `status = 'pending'` job ache. Full index on `(status, run_at)` hobe ~1.5 GB. Ebar partial index dekhun:

```sql
CREATE INDEX idx_jobs_pending_run_at
ON jobs (run_at)
WHERE status = 'pending';
```

- **Size:** 1.5 GB theke neme **~600 KB** (2,500x smaller — puro index RAM e permanently resident!).
- **Write savings:** Job jokhon `completed` e update hoy, PostgreSQL oi row er entry partial index theke remove kore (ar future update e index touch-i kore na).
- **Conditional Uniqueness:** Soft-delete table e active user er email unique rakhte: `CREATE UNIQUE INDEX idx_users_active_email ON users (email) WHERE deleted_at IS NULL;` ([Schema Design Patterns](/track-04-relational-databases/06-schema-design-and-migrations)).
- **Rule:** Query er `WHERE` clause mathematically index er `WHERE` predicate ke **imply** korte hobe. Index e `WHERE status = 'pending'` thakle query te `WHERE status IN ('pending', 'queued')` likhle planner oi partial index use korbe na.

#### Expression (Functional) Indexes

Production e ekta classic mistake holo indexed column ke function diye wrap kora:

```sql
-- Breaks a plain B+tree index on (email)!
SELECT id FROM users WHERE LOWER(email) = 'alice@example.com';
```

B+tree te raw `email` (`'Alice@Example.com'`) sorted thake, `LOWER(email)` na — tai planner **Seq Scan** e fallback kore. Solution holo expression er upor index banano:

```sql
CREATE UNIQUE INDEX idx_users_lower_email ON users (LOWER(email));
```

- Expression ta oboshshoi `IMMUTABLE` hote hobe. Ejonno `date_trunc('day', created_at)` jodi `created_at` `TIMESTAMPTZ` hoy, PostgreSQL error dey (karon session timezone change hole result change hoy). Fix: `date_trunc('day', created_at AT TIME ZONE 'UTC')`.
- PostgreSQL expression index er jonno separate statistics collect kore (next `ANALYZE` er por), tai query planner accurate row estimate pay.

### 3.6 Selectivity, Cardinality & Planner Cost Threshold

Onek engineer bhabe: "Column e index banai dilam, tahole database shobshomoy index use korbe." **Bhul!**

- **Cardinality:** Ekta column e koyta unique value ache (`n_distinct`). `email` er cardinality high (~N); `is_deleted` boolean er cardinality low (2).
- **Selectivity:** Query er filter koto fraction row return korche (`matching_rows / total_rows`). Lower selectivity number = more selective (bhalo).
  - `email = 'a@b.com'` → selectivity `0.0000001` (highly selective → Index Scan wins by 10,000x).
  - `status = 'completed'` (95% of rows) → selectivity `0.95` (poor selectivity → Sequential Scan wins!).

**Keno 20% row match korlei PostgreSQL Seq Scan choose kore?**

Sequential I/O (ekta continuous disk read, OS read-ahead cache friendly) random I/O (index page → scattered heap page jump) er cheye per-page onek sosta. PostgreSQL cost model e default:

- `seq_page_cost = 1.0`
- `random_page_cost = 4.0` (HDD era default; NVMe SSD te production e `1.1`–`1.5` tune kora hoy)

Dhorun 100,000 page er table e protiti page e 50 ta row ache (5 million rows). Jodi apnar query randomly scattered 10% row (500,000 rows) match kore, probabilistically prai **99% heap page** (99,000+ pages) touch korte hobe! Tahole Index Scan mane index pora + prai shob heap page randomly pora — eta Sequential Scan er cheye 3x–4x slow! Ejonno PostgreSQL 3 ta scan strategy choose kore:

1. **Selectivity < ~1–5%:** Direct **Index Scan** (or Index-Only Scan).
2. **Selectivity ~5–25%:** **Bitmap Index Scan + Bitmap Heap Scan** — age shob matching `ctid` memory te bitmap e collect kore, page number onujayi sort kore, tarpor heap page gulo **sequential order** e ekbar kore pore!
3. **Selectivity > ~25–30%:** Direct **Seq Scan** (index ignore kore).

### 3.7 Write Cost of Indexes & PostgreSQL HOT Updates

Read speedup er ulto pithe ache **write cost**. Ekta table e jodi 10 ta B+tree index thake:

- 1 ta `INSERT` = 1 heap page write + **10 ta index leaf page writes** (+ occasional branch splits) + **11x WAL records** + 10x buffer dirtying.
- High-write benchmark e 0 index theke 8 index e gele `INSERT` throughput **60–80% drop** kore (e.g., 45,000 TPS theke 11,000 TPS).

**HOT (Heap-Only Tuple) Updates — PostgreSQL er Secret Weapon:**

PostgreSQL MVCC te protiti `UPDATE` notun row version create kore. Normal case e notun row er notun `ctid` thake, tai table er **shob index** (even je column change hoy nai!) update korte hoy. Eita bishal write amplification.

Kintu **HOT update** trigger hoy jokhon 2 ta shorto mile:

1. `UPDATE` statement **kono indexed column modify kore na** (shudhu non-indexed column jemon `last_seen_at`, `login_count`, `retry_count` change hoy).
2. Same 8 KB heap page e notun tuple boshanor **free space** ache.

HOT trigger hole PostgreSQL purono tuple theke notun tuple e same page er bhitore pointer chain banay — **ekta index eo kono write hoy na!** Ejonno heavy-update table e `ALTER TABLE sessions SET (fillfactor = 80);` set korle protiti heap page e 20% khali jayga thake, HOT update ratio 10% theke 90%+ e uthe jay, ar index bloat dramatically kome.

> **Production rule:** `CREATE INDEX` default e table e `SHARE` lock ney (shob `INSERT`/`UPDATE`/`DELETE` block kore dey!). Production e shobshomoy **`CREATE INDEX CONCURRENTLY`** ar **`DROP INDEX CONCURRENTLY`** use korben. Eta 2x shomoy ney, kintu kono read/write block kore na.

### 3.8 Reading `EXPLAIN ANALYZE` Like a Senior Engineer

Tuning korar age shobshomoy measure korun. Always run:

```sql
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT ...;
```

- `EXPLAIN` (without `ANALYZE`) shudhu planner er **estimate** dekhay — query run kore na.
- `ANALYZE` query ta **actually execute kore** (write query hole `BEGIN; EXPLAIN ANALYZE ...; ROLLBACK;` er moddhe chalaben!).
- `BUFFERS` dekhay koyta 8 KB page RAM cache theke hit holo (`shared hit`) ar koyta disk theke porte holo (`shared read`). Wall-clock ms cache state er upor depend kore, kintu **buffer count deterministic** — query optimization er true north holo total buffers komano.

**Execution Plan er 6 ta Key Signal:**

1. **Read bottom-up / inner-to-outer:** Deepest indented node age data produce kore ar parent node e stream kore.
2. **Estimated vs Actual Rows:** `(cost=0.43..85.20 rows=12 width=64) (actual time=0.05..14.20 rows=18500 loops=1)`. Estimated `12`, actual `18500` (1,500x off!) mane table stats stale (`ANALYZE` lagbe) ba correlated columns er jonno `CREATE STATISTICS` lagbe.
3. **Multiply by `loops`:** `actual time` ar `rows` holo **per-loop average**! Jodi dekhen `actual time=0.04..0.05 rows=1 loops=50000`, tahole total time `0.05 * 50,000 = 2,500 ms`!
4. **`Rows Removed by Filter`:** Jodi `Index Scan` e `Rows Removed by Filter: 98400` ar final `rows=12` dekhen, tahole index er column order bhul ba ekta missing filter column ache — index 98,412 ta row ene 98,400 ta fele dicche.
5. **`Heap Fetches` on Index-Only Scan:** `Heap Fetches: 0` holo ideal. High `Heap Fetches` mane table er `autovacuum` aggressively run hocche na, VM stale.
6. **Bitmap Heap Scan `exact` vs `lossy`:** `Heap Blocks: exact=412` bhalo. `lossy=8200` mane `work_mem` kom pore geche — bitmap per-row track na kore puro page mark koreche, fole extra CPU `Recheck Cond` cholche.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Indexing Strategy for an E-Commerce `orders` Table (PostgreSQL 16)

Ei SQL script ta dekhaiche kivabe ekta real multi-tenant e-commerce schema te composite ESR index, covering `INCLUDE` index, partial queue index, expression index, JSONB GIN index, ar append-only BRIN index design kora hoy — ar production-safe `CONCURRENTLY` build use kora hoy.

```sql
-- schema-and-indexes.sql — PostgreSQL 16 production indexing patterns

CREATE TABLE orders (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      BIGINT NOT NULL,
  customer_id    BIGINT NOT NULL,
  customer_email TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  total_cents    INTEGER NOT NULL CHECK (total_cents >= 0),
  metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
) WITH (fillfactor = 85); -- reserve 15% free space per 8KB page for HOT updates

-- 1. Composite (ESR) + Covering (INCLUDE) index:
-- Serves: WHERE tenant_id = $1 AND customer_id = $2 ORDER BY created_at DESC LIMIT 20
-- Returns status & total_cents via Index-Only Scan without touching heap pages.
CREATE INDEX CONCURRENTLY idx_orders_tenant_customer_recent
  ON orders (tenant_id, customer_id, created_at DESC)
  INCLUDE (status, total_cents);

-- 2. Partial index for background fulfillment worker:
-- Only ~1% of orders are 'pending'; keeps index tiny (~few MB) and resident in RAM.
CREATE INDEX CONCURRENTLY idx_orders_pending_queue
  ON orders (tenant_id, created_at ASC)
  WHERE status = 'pending';

-- 3. Expression index for case-insensitive support lookup:
-- Supports: WHERE tenant_id = $1 AND LOWER(customer_email) = LOWER($2)
CREATE INDEX CONCURRENTLY idx_orders_tenant_lower_email
  ON orders (tenant_id, LOWER(customer_email));

-- 4. GIN index with jsonb_path_ops for fast '@>' containment queries:
-- Example: WHERE metadata @> '{"channel": "mobile", "coupon": "EID26"}'
CREATE INDEX CONCURRENTLY idx_orders_metadata_gin
  ON orders USING gin (metadata jsonb_path_ops)
  WITH (fastupdate = off); -- avoid sudden p99 spikes from 4MB pending-list flushes

-- 5. Append-only audit log using BRIN (tiny footprint on correlated timestamps):
CREATE TABLE order_audit_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY,
  order_id    BIGINT NOT NULL,
  event_type  TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX CONCURRENTLY idx_audit_occurred_brin
  ON order_audit_events USING brin (occurred_at)
  WITH (pages_per_range = 64); -- 512 KB per summarized range; ~2000x smaller than B+tree
```

**Explanation:** Prothom `orders` table e `fillfactor = 85` dewa hoyeche jate `updated_at` ba `metadata` (jodi non-indexed hoto) update hole HOT update shombhob hoy. `idx_orders_tenant_customer_recent` e equality column (`tenant_id, customer_id`) age, tarpor sort column (`created_at DESC`), ar `SELECT` list er payload (`status, total_cents`) `INCLUDE` e rakha hoyeche. `idx_orders_pending_queue` shudhu `pending` row index kore, tai completed 99% order ei index er size ba write cost baray na. Ar `order_audit_events` strictly append-only bole `BRIN` diye gigabytes of RAM save hoyeche.

### 4.2 Reading `EXPLAIN (ANALYZE, BUFFERS)`: Before vs After Optimization

Dhorun 10 million row er `orders` table e customer er recent 20 ta order fetch kora hocche. Nicher `EXPLAIN` output ta dekhay kivabe ekta wrong composite index theke right covering index e gele buffer reads ar latency collapse kore.

```text
-- BEFORE: Index existed only on (created_at DESC), missing tenant_id and customer_id
Limit  (cost=0.56..412.88 rows=20 width=36) (actual time=842.110..1915.442 rows=20 loops=1)
  Buffers: shared hit=12480 read=48910
  ->  Index Scan using idx_orders_created_at on orders  (cost=0.56..398412.00 rows=19320 width=36) (actual time=842.108..1915.410 rows=20 loops=1)
        Filter: ((tenant_id = 42) AND (customer_id = 481920))
        Rows Removed by Filter: 1482910
        Buffers: shared hit=12480 read=48910
Planning Time: 0.241 ms
Execution Time: 1915.512 ms

-- AFTER: Covering ESR index (tenant_id, customer_id, created_at DESC) INCLUDE (status, total_cents)
Limit  (cost=0.56..14.82 rows=20 width=36) (actual time=0.068..0.094 rows=20 loops=1)
  Buffers: shared hit=6
  ->  Index Only Scan using idx_orders_tenant_customer_recent on orders  (cost=0.56..86.44 rows=120 width=36) (actual time=0.066..0.090 rows=20 loops=1)
        Index Cond: ((tenant_id = 42) AND (customer_id = 481920))
        Heap Fetches: 0
        Buffers: shared hit=6
Planning Time: 0.195 ms
Execution Time: 0.128 ms
```

**Explanation:** "BEFORE" plan e dekhen `Index Scan` choltese — onek junior engineer "Index Scan" dekhei khushi hoye jay! Kintu nicher dui line e ashol disaster: `Rows Removed by Filter: 1482910` ar `Buffers: shared hit=12480 read=48910` (61,390 pages = **491 MB read** matro 20 ta row ber korte!). Karon `idx_orders_created_at` latest row theke backward scan kore prai 1.5 million row heap theke tule filter koreche. "AFTER" plan e `Index Only Scan` + `Heap Fetches: 0` + `Buffers: shared hit=6` (matro **48 KB**). Execution time **1,915 ms → 0.128 ms** (**14,960x faster**).

### 4.3 Automated Production Index Health Auditor (TypeScript + PostgreSQL)

Production e index gulo silently accumulate hoy: old feature delete hoyeche kintu tar 4 GB index ekhono write slow korche, ba ekta failed `CREATE INDEX CONCURRENTLY` ekta `INVALID` index rekhe geche. Nicher TypeScript script ta CI ba weekly SRE cron job e chaliye unused, invalid, ar duplicate-prefix index detect kore.

```ts
// index-auditor.ts — Detects invalid, unused, and redundant-prefix indexes in PostgreSQL 16
// Run: DATABASE_URL=postgres://... npx tsx index-auditor.ts

import { Pool, type PoolConfig } from 'pg';

const STATEMENT_TIMEOUT_MS = 10_000;
const MIN_UNUSED_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB threshold
const MIN_UPTIME_DAYS = 14; // avoid false positives right after stats reset or restart

interface InvalidIndexRow {
  schema_name: string;
  table_name: string;
  index_name: string;
  size_pretty: string;
}

interface UnusedIndexRow {
  schema_name: string;
  table_name: string;
  index_name: string;
  idx_scan: string;
  size_bytes: string;
  size_pretty: string;
}

interface DuplicatePrefixRow {
  table_name: string;
  redundant_index: string;
  covering_index: string;
  redundant_cols: string;
  covering_cols: string;
}

async function runAudit(connectionString: string): Promise<void> {
  const config: PoolConfig = {
    connectionString,
    max: 2,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    options: `-c statement_timeout=${STATEMENT_TIMEOUT_MS}`,
  };

  const pool = new Pool(config);

  try {
    // 0. Guard against fresh stats reset (unused check is meaningless right after restart)
    const uptimeResult = await pool.query<{ days_since_reset: number }>(`
      SELECT EXTRACT(EPOCH FROM (now() - stats_reset)) / 86400.0 AS days_since_reset
      FROM pg_stat_database
      WHERE datname = current_database();
    `);
    const daysSinceReset = Number(uptimeResult.rows[0]?.days_since_reset ?? 0);

    // 1. Check for INVALID indexes left behind by failed CREATE INDEX CONCURRENTLY
    const invalidResult = await pool.query<InvalidIndexRow>(`
      SELECT
        n.nspname AS schema_name,
        t.relname AS table_name,
        i.relname AS index_name,
        pg_size_pretty(pg_relation_size(i.oid)) AS size_pretty
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE NOT x.indisvalid
        AND n.nspname NOT IN ('pg_catalog', 'information_schema');
    `);

    // 2. Check for large, non-unique, zero-scan indexes (safe drop candidates)
    const unusedResult = await pool.query<UnusedIndexRow>(
      `
      SELECT
        s.schemaname AS schema_name,
        s.relname AS table_name,
        s.indexrelname AS index_name,
        s.idx_scan::text AS idx_scan,
        pg_relation_size(s.indexrelid)::text AS size_bytes,
        pg_size_pretty(pg_relation_size(s.indexrelid)) AS size_pretty
      FROM pg_stat_user_indexes s
      JOIN pg_index x ON x.indexrelid = s.indexrelid
      WHERE s.idx_scan = 0
        AND NOT x.indisunique
        AND NOT x.indisprimary
        AND pg_relation_size(s.indexrelid) >= $1
      ORDER BY pg_relation_size(s.indexrelid) DESC;
      `,
      [MIN_UNUSED_SIZE_BYTES],
    );

    // 3. Detect redundant left-prefix B-tree indexes (e.g. (a) shadowed by (a, b))
    const duplicateResult = await pool.query<DuplicatePrefixRow>(`
      WITH idx_cols AS (
        SELECT
          x.indrelid,
          t.relname AS table_name,
          i.relname AS index_name,
          x.indisunique,
          x.indpred IS NOT NULL AS is_partial,
          array_to_string(ARRAY(
            SELECT a.attname
            FROM unnest(x.indkey[0:x.indnkeyatts - 1]) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.attnum
            ORDER BY k.ord
          ), ',') AS key_cols
        FROM pg_index x
        JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_class t ON t.oid = x.indrelid
        JOIN pg_am am ON am.oid = i.relam
        WHERE am.amname = 'btree' AND x.indisvalid
      )
      SELECT
        a.table_name,
        a.index_name AS redundant_index,
        b.index_name AS covering_index,
        a.key_cols AS redundant_cols,
        b.key_cols AS covering_cols
      FROM idx_cols a
      JOIN idx_cols b
        ON a.indrelid = b.indrelid
       AND a.index_name <> b.index_name
       AND NOT a.indisunique
       AND NOT a.is_partial
       AND NOT b.is_partial
       AND b.key_cols LIKE a.key_cols || ',%';
    `);

    console.log(`=== PostgreSQL Index Health Report (stats age: ${daysSinceReset.toFixed(1)}d) ===`);
    console.log(`Invalid indexes: ${invalidResult.rowCount ?? 0}`);
    for (const row of invalidResult.rows) {
      console.log(`  [INVALID] ${row.schema_name}.${row.table_name} -> ${row.index_name} (${row.size_pretty})`);
    }

    if (daysSinceReset < MIN_UPTIME_DAYS) {
      console.log(`Skipping unused-index verdict: stats age < ${MIN_UPTIME_DAYS} days.`);
    } else {
      console.log(`Unused indexes (>= 50 MB): ${unusedResult.rowCount ?? 0}`);
      for (const row of unusedResult.rows) {
        console.log(`  [UNUSED]  ${row.schema_name}.${row.table_name} -> ${row.index_name} (${row.size_pretty})`);
      }
    }

    console.log(`Redundant prefix indexes: ${duplicateResult.rowCount ?? 0}`);
    for (const row of duplicateResult.rows) {
      console.log(
        `  [SHADOWED] ${row.table_name}: ${row.redundant_index}(${row.redundant_cols}) shadowed by ${row.covering_index}(${row.covering_cols})`,
      );
    }
  } finally {
    await pool.end();
  }
}

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('Missing required environment variable: DATABASE_URL');
  process.exit(1);
}

runAudit(dbUrl).catch((err: unknown) => {
  console.error('Index audit failed:', err);
  process.exit(1);
});
```

**Explanation:** Ei auditor script ta tin ta silent production killer dhore: (1) `INVALID` index — ja query planner use kore na kintu protiti write e disk ar CPU khay; (2) zero-scan unused index (unique constraint exclude kore ar stats reset age check kore, jate monthly report er index bhul kore drop na hoy); ar (3) shadowed prefix index — jemon `(tenant_id)` index jekhane already `(tenant_id, created_at)` ache. Note: read replica te alada query cholte pare, tai drop korar age primary + shob read replica er `pg_stat_user_indexes` check korte hobe!

## 5. System Designer's Trade-offs

Kon index type kokhon choose korben tar complete side-by-side comparison:

| Index Type | Internal Structure | Best Query Patterns | Relative Size | Write Cost | Key Limitation |
|---|---|---|---|---|---|
| **B+tree** (default) | Balanced multi-way tree, linked leaves | `=`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `ORDER BY`, `LIKE 'abc%'` | Medium (~20–35% of table) | Low–Medium | Poor for JSONB keys, array containment, `%substr%` |
| **Hash** | Bucketed 32-bit hash table | Exact equality (`=`) on long strings/hashes | Small (~10–20% of table) | Low | No range, no sorting, no multi-column, no `UNIQUE` |
| **GIN** | Inverted index (token → posting tree) | `JSONB @>`, `ARRAY &&`, full-text `@@`, `ILIKE '%x%'` | Large (~40–80% of column) | High (mitigated by `fastupdate`) | Slow writes; pending-list flush causes p99 spikes |
| **GiST** | Bounding-box balanced tree (R-tree family) | Geospatial (PostGIS), `tstzrange &&`, KNN `<->`, exclusions | Medium–Large | Medium | Lossy signatures require heap recheck; slower exact match than GIN |
| **BRIN** | Min/max summary per block range (e.g., 1 MB) | Range scans on append-only correlated columns (`created_at`) | Tiny (< 0.05% of table) | Negligible | Useless if physical correlation drops (updates/deletes) |
| **Covering (`INCLUDE`)** | B+tree + extra payload in leaf pages only | Hot read queries needing Index-Only Scan | Medium–Large | Medium (breaks HOT on included cols) | Needs healthy `autovacuum` (Visibility Map) to avoid heap fetches |
| **Partial (`WHERE ...`)** | Filtered B+tree (or GIN/GiST) over subset | Hot subsets (`status = 'pending'`), soft-delete uniqueness | Very Small (1–10% of full) | Very Low | Query predicate must logically imply index predicate |

### When to use

- **B+tree composite (ESR)** use korun 90% OLTP access pattern er jonno — primary keys, foreign keys (PostgreSQL foreign key e automatic index banay na!), pagination, ar tenant-scoped queries.
- **Covering (`INCLUDE`)** use korun high-QPS read endpoint e jekhane table wide (25+ columns) kintu query shudhu 2–3 ta column read kore.
- **Partial index** use korun queue table, active-only records, ba soft-delete unique constraints e.
- **GIN** use korun moderate-write JSONB filtering (`jsonb_path_ops`) ba small/medium full-text search e.
- **GiST** use korun geospatial distance/overlap queries ar calendar/booking double-booking exclusion constraints e.
- **BRIN** use korun 50 GB+ append-only event, log, ba time-series table e jekhane B+tree RAM e dhore na.

### When NOT to use

- **Small tables (< 1,000 rows / < 10 pages):** Sequential scan RAM e sub-millisecond e shesh hoy; extra index shudhu write overhead baray.
- **Low-selectivity standalone columns** (jemon `is_active`, `gender`, `country` jekhane 1 ta value 40% row match kore): standalone B+tree planner ignore korbe. Dorkar hole partial index banan rare value er upor (`WHERE is_active = false`).
- **Write-heavy append/telemetry tables with ad-hoc queries:** 8–10 ta secondary index dile ingestion throughput crash korbe; ekhane BRIN + table partitioning ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)) ba OLAP warehouse bhalo.
- **Heavy-update columns inside `INCLUDE`:** Jodi ekta column proti second e update hoy (e.g., `retry_count`, `heartbeat_at`), take `INCLUDE` e dile HOT update bhenge jabe ar bloat create hobe.

### Pros

- Read latency orders of magnitude (100x–10,000x) komay — `O(N)` full scan ke `O(log N)` ba `O(1)` e niye ashe.
- Database level e data integrity enforce kore (`UNIQUE`, partial `UNIQUE`, GiST `EXCLUDE` constraints).
- Sorting (`ORDER BY`) ar `MIN`/`MAX` aggregation zero extra memory (`Sort` node) charai solve kore.

### Cons

- Protiti index `INSERT`/`DELETE` ar non-HOT `UPDATE` er write amplification, WAL volume, ar checkpoint I/O baray.
- Index bloat ar unused index silently RAM (`shared_buffers`) ar disk space khay, fole hot working set cache theke evict hoye jay.
- Non-concurrent index creation production write lock kore outage ghotate pare.

### Alternatives

- **Application / Redis Caching:** Ultra-hot read keys (100k+ QPS) er jonno database index er bodole cache layer use korun ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).
- **Table Partitioning:** 500 GB+ time-series table e B+tree RAM e na dhorle monthly/daily partition korun — protiti hot partition er index chhoto thake ar purono partition instant `DROP TABLE` kora jay ([Schema Design Patterns](/track-04-relational-databases/06-schema-design-and-migrations)).
- **Dedicated Search / OLAP Engine:** Complex multi-facet full-text ranking er jonno Elasticsearch/OpenSearch, ar billion-row analytical aggregation er jonno columnar store (ClickHouse, BigQuery) use korun.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Production e `CONCURRENTLY` chhara `CREATE INDEX` chalano.**
  *Symptom:* Deploy er shomoy 50M row er table e migration cholte thake ar 4 minute er jonno shob checkout/write API timeout hoye 503 dey.
  *Root cause:* Plain `CREATE INDEX` table e `SHARE` lock acquire kore, ja shob `INSERT`, `UPDATE`, `DELETE` block kore dey.
  *Fix:* Production migration e shobshomoy `CREATE INDEX CONCURRENTLY` use korun (note: transaction block `BEGIN...COMMIT` er baire chalate hoy), ar failure hole `pg_index.indisvalid = false` check kore `INVALID` index drop kore retry korun.

- **Foreign key column e index na dewa (PostgreSQL trap).**
  *Symptom:* Parent table (`users` ba `organizations`) theke ekta row `DELETE` korle 8 second lage ar child table lock contention hoy.
  *Root cause:* MySQL InnoDB foreign key te auto-index banay, kintu **PostgreSQL foreign key column e automatically index banay na**! Parent row delete korle child table e referential integrity check korte full **Seq Scan** hoy.
  *Fix:* Protiti `FOREIGN KEY` referencing column e explicitly index add korun (ba composite index er leftmost column hisebe rakhun).

- **Indexed column ke function ba implicit type cast diye wrap kora.**
  *Symptom:* `users(phone)` e index thakar poreo `WHERE phone = 8801712345678` (integer) ba `WHERE LOWER(email) = ...` Seq Scan korche.
  *Root cause:* `phone` jodi `TEXT` hoy ar app integer pathay, PostgreSQL `phone::bigint = ...` implicit cast kore, jar fole B+tree key order match kore na. Same issue `DATE(created_at) = '2026-12-19'` e.
  *Fix:* Parameter type exact match korun, range rewrite korun (`created_at >= '2026-12-19' AND created_at < '2026-12-20'`), ba `IMMUTABLE` expression index banan.

- **Covering Index banano kintu `autovacuum` tune na kora.**
  *Symptom:* `EXPLAIN ANALYZE` e `Index Only Scan` dekhacche, kintu latency ekhono 45ms ar `Heap Fetches: 12400`.
  *Root cause:* Frequent update/delete er karone Visibility Map bit clear hoye ache; default `autovacuum_vacuum_scale_factor = 0.2` (20% table change) reach howar age `VACUUM` run hocche na.
  *Fix:* High-churn table e per-table autovacuum aggressive korun (`autovacuum_vacuum_scale_factor = 0.02`, `autovacuum_vacuum_insert_scale_factor = 0.05`) jate Visibility Map fresh thake.

- **Over-indexing & "Index on Every Column" anti-pattern.**
  *Symptom:* Write latency dhire dhire 5ms theke 60ms hoye gese, disk IOPS ceiling hit korche, ar `pg_stat_user_tables.n_tup_hot_upd` prai 0%.
  *Root cause:* Developer ra protiti column e alada single-column index baniyeche (14 ta index on 1 table) — fole shob `UPDATE` non-HOT hoye 14 ta index e write korche ar WAL 8x bere gese.
  *Fix:* Single-column index gulo consolidate kore 2–4 ta intentional composite index e anun, `fillfactor = 80–90` set korun heavy-update table e, ar quarterly unused index audit chalan (primary + replicas!).

- **GIN `fastupdate` pending list spike.**
  *Symptom:* Average API latency 8ms, kintu proti 2–3 minute e hothat ekta random `INSERT` 800ms–2s e spike kore.
  *Root cause:* GIN index er `fastupdate` pending list default `4MB` full howa matro unlucky writer transaction ke synchronously shob pending entry main tree te merge korte hoy.
  *Fix:* Latency-sensitive OLTP table e `WITH (fastupdate = off)` use korun (predictable slightly higher per-write cost, zero spikes), othoba `gin_pending_list_limit = '512kB'` set kore frequent `VACUUM` chalaben.

- **Read replica check na kore "unused" index drop kora.**
  *Symptom:* Primary te `idx_scan = 0` dekhe ekta index drop korlen; 5 minute por analytics dashboard ar reporting service crash korlo.
  *Root cause:* `pg_stat_user_indexes` node-local! Primary te shudhu writes hoy ar heavy read queries read replica te route hoy — tai primary te `idx_scan = 0` holeo replica te shei index 50,000 bar scan hocchilo.
  *Fix:* Kono index drop korar age primary + **shob read replica** theke `idx_scan` aggregate korun, ar stats reset age >= 14–30 days confirm korun (monthly billing jobs er kotha mone rakhun).

### 1-Minute Cheat Sheet

- **B+tree math:** 8 KB page + ~300 fan-out mane 100M+ row er tree height matro **3–4 level**; root ar branch pages RAM e thake.
- **PostgreSQL vs InnoDB:** Postgres e shob index non-clustered (`key → ctid`); InnoDB te primary key clustered ar secondary index `key → pk` store kore.
- **Composite ESR rule:** **Equality** column age, tarpor **Sort** / **Range** column. Ekbar range dile porer column er sort order ar contiguous thake na.
- **Covering index (`INCLUDE`):** Extra `SELECT` columns shudhu leaf page e rakhe → **Index-Only Scan** (`Heap Fetches: 0` requires fresh Visibility Map via `VACUUM`).
- **Partial index:** `WHERE status = 'pending'` diye 99% irrelevant row bad din — 100x chhoto index, faster writes, ar conditional `UNIQUE` constraints.
- **Expression index:** Function wrap korle (`LOWER(email)`) plain index bhenge jay; `IMMUTABLE` expression er upor index banan ba range predicate e rewrite korun.
- **Choose the right index type:** Default **B+tree**; long exact-equality **Hash**; JSONB/array/FTS **GIN** (`jsonb_path_ops`); geo/range/exclusion **GiST**; 50 GB+ append-only correlated timestamps **BRIN**.
- **Selectivity rule:** Query > 20–25% row match korle PostgreSQL index ignore kore **Seq Scan** ba **Bitmap Scan** choose korbe — low-cardinality boolean e standalone B+tree banaben na.
- **HOT updates:** Non-indexed column update + page e free space (`fillfactor < 100`) = zero index writes!
- **Always `CONCURRENTLY`:** Production e plain `CREATE INDEX` writes block kore; `CONCURRENTLY` use korun ar failed hole `INVALID` index clean up korun.
- **Read `EXPLAIN (ANALYZE, BUFFERS)`:** Wall-clock time er cheye `Buffers (hit + read)`, `Rows Removed by Filter`, `Heap Fetches`, ar `actual rows × loops` dekhun.
