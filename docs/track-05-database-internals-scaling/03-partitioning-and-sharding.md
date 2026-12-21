---
title: "Partitioning & Sharding"
description: "Scale databases beyond one machine: vertical vs horizontal partitioning, shard keys, hotspots, cross-shard queries, resharding, Citus, and Vitess."
---

# Partitioning & Sharding

> Read replica add kore read scale kora jay, kintu write throughput ar multi-terabyte data jokhon single database node er physical limit chhariye jay, tokhon data ke bhenge multiple machine e spread korte hoy. Ei module e amra partitioning ar sharding er puro architecture, trade-offs, ar production mechanics shikhbo.

**Prerequisites:** [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Replication](/track-05-database-internals-scaling/02-replication) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta fast-growing e-commerce ba fintech platform ache. Prothom dui bochor single PostgreSQL primary plus 3 ta read replica diye smooth cholchilo. Ekhon platform e 40 million user ar 15 billion order row — database size 16 TB, ar peak hour e 25,000 writes/sec hocche. Hothat kore system e char dik theke problem shuru holo:

- **Write ceiling:** Read replica shudhu read share kore; shob 25,000 writes/sec ekta primary node er WAL ar disk IOPS e dhakka dichche. p99 write latency 9ms theke 720ms e jump koreche.
- **Working set RAM e fit kore na:** B-Tree index gulo ekhon 2.4 TB, kintu server e RAM ache 512 GB. Buffer pool thrashing hocche — protiti query memory miss kore random disk I/O korche.
- **Operational paralysis:** Ekta `VACUUM`, index rebuild, ba physical backup nite 14 ghonta lagche. Schema migration korle lock contention e checkout freeze hoye jay.
- **Hardware wall & blast radius:** Vertical scaling (128 vCPU, 1 TB RAM) er cost exponential, tarpor ar boro VM nai — ar ei ekta primary mara gele 100% user er write bondho.

Ekta simple analogy bhabun: ekta shohorer 50 lakh boi jodi ekta central library hall e rakhen, tahole ekta checkout counter e line 2 kilometer lombo hobe ar book-shelf khujte ghonta lagbe. Kintu boi gulo ke jodi 16 ta neighborhood branch e bhag kore den (for example, ISBN er hash onujayi), tahole protiti branch chhoto, fast, ar 16 ta counter parallel e serve korte parbe. Ekta branch bondho holeo baki 15 ta branch chalu thakbe.

Database engineering e ei "divide and conquer" technique tai **partitioning** ar **sharding**:

- **Partitioning** holo broader term: ekta boro table ba dataset ke chhoto logical ba physical piece (partition) e bhag kora. Eta single database server er bhitoreo hote pare (jemon PostgreSQL declarative partitioning).
- **Sharding** holo shared-nothing **horizontal partitioning across multiple independent database nodes**. Protiti shard nijer CPU, RAM, disk, WAL, ar replication group niye independent bhabe kaaj kore.

Real world e massive write-heavy systems shobai sharding use kore: **Discord** trillion-plus chat message shard kore `channel_id` + time bucket diye, **Shopify** merchant pod e database shard kore, **Slack** MySQL shard kore Vitess diye, ar **Instagram** launch er por thekei logical PostgreSQL shards run koreche.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta production-grade sharded database architecture dekhay — jekhane routing layer, metadata store, targeted single-shard routing, scatter-gather fan-out, ar per-shard replication ekshathe kaaj kore.

```mermaid
flowchart TB
  APP1["App Service Instance 1"] --> ROUTER["Shard Router / Proxy (VTGate / Citus Coordinator)"]
  APP2["App Service Instance 2"] --> ROUTER
  META[("Topology & Shard Map (etcd / Catalog)")] -. "cached shard map" .-> ROUTER

  ROUTER -- "tenant_id = 42 (single-shard query)" --> S1P[("Shard 1 Primary (Buckets 0-340)")]
  ROUTER -. "scatter-gather (no shard key)" .-> S1P
  ROUTER -. "scatter-gather (no shard key)" .-> S2P[("Shard 2 Primary (Buckets 341-681)")]
  ROUTER -. "scatter-gather (no shard key)" .-> S3P[("Shard 3 Primary (Buckets 682-1023)")]

  S1P -. "streaming replication" .-> S1R[("Shard 1 Replica")]
  S2P -. "streaming replication" .-> S2R[("Shard 2 Replica")]
  S3P -. "streaming replication" .-> S3R[("Shard 3 Replica")]
```

**Diagram walkthrough:**

- **App Services** shorasori kono physical shard er IP jaane na; tara query pathay ekta **Shard Router / Proxy** te (ba app er bhitore embedded routing library te).
- **Topology & Shard Map** (`etcd`, ZooKeeper, ba Citus catalog) store kore kon logical bucket (or key range) kon physical shard e ache. Router ei map memory te cache kore rakhe, jate protiti query te network hop na lage.
- **Single-shard routing (solid arrow):** Query te jokhon shard key thake (`WHERE tenant_id = 42`), router hash/lookup kore thik ekta shard (`Shard 1`) e query pathay. Latency minimal, throughput linear.
- **Scatter-gather (dotted arrows):** Query te shard key na thakle (`WHERE status = 'PENDING'`), router shob shard e query fan-out kore, result merge ar sort kore client ke return kore — eta expensive.
- **Per-shard Replication:** Sharding ar [Replication](/track-05-database-internals-scaling/02-replication) complementary, alternative na. Protiti shard er nijer primary + replica thake high availability ar read scaling er jonno.

## 3. Deep Dive & Working Mechanism

### 3.1 Vertical vs Horizontal Partitioning

Data ke bhag korar duita fundamental axis ache: **column/domain borabor (vertical)** ar **row borabor (horizontal)**.

**Vertical Partitioning (Split by Columns or Tables)**

1. **Table-level (functional) split:** Ekta monolithic database theke unrelated table group alada database e sorano — jemon `users` ekta DB te, `orders` ar `payments` alada DB te, `analytics_events` arekta DB te. Eta [Monoliths vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) er database boundary te common.
2. **Column-level split:** Ekta wide table e kichu column hot (protiti request e read hoy: `user_id`, `email`, `plan`), ar kichu column heavy/cold (`profile_bio`, `kyc_document_json`, `avatar_metadata`). Heavy column gulo alada table e sorale main table er protiti 8 KB PostgreSQL page e 5x beshi row fit kore — buffer pool hit ratio dramatically bare.

*Limit:* Vertical partitioning shohoj ar low-risk, kintu jokhon ekta single table (jemon `messages` ba `ledger_entries`) nijei 10 TB ar 30,000 writes/sec e pouchay, tokhon vertical split ar kaaj kore na. Tokhon horizontal partitioning lage.

**Horizontal Partitioning: Single-Node vs Multi-Node Sharding**

Horizontal partitioning ekta table er **row gulo** ke multiple partition e bhag kore (same schema, subset of rows).

- **Single-Node Declarative Partitioning:** PostgreSQL 16 ba MySQL e ekta table ke `PARTITION BY RANGE (created_at)` diye monthly child table e bhag kora jay. Labh ki?
  - **Partition pruning:** Query planner `WHERE created_at >= '2026-12-01'` dekhle shudhu December er partition scan kore, baki 35 ta month touch kore na.
  - **Smaller B-Trees:** Active month er index RAM e fit kore.
  - **Instant retention cleanup:** 2 bochor purono data delete korte expensive `DELETE` + `VACUUM` er bodole `DROP TABLE events_2024_11` — millisecond e sesh, kono bloat nai.
  - *Ceiling:* Shob partition ek-i machine e thake, tai CPU, RAM, ar WAL write throughput still single-node bounded.
- **Horizontal Sharding (Multi-Node):** Row gulo physically separate database server e thake. 8 ta shard mane 8x RAM, 8x disk IOPS, ar ~8x write throughput (jodi routing clean hoy).

### 3.2 Sharding Strategies: Range, Hash, and Directory-Based

Row kon shard e jabe, sheta thik korar tin-ta main algorithm ache:

#### 1. Range-Based Sharding
Shard key er continuous range onujayi shard assign kora hoy — jemon `user_id` 1–10M → Shard 1, 10M–20M → Shard 2, ba `created_at` Q1 → Shard 1, Q2 → Shard 2.

- **Under the hood:** Router ekta sorted range map (binary search in memory, O(log S) where S = shard count) check kore target shard ber kore.
- **Strength:** Range queries (`WHERE created_at BETWEEN '2026-11-01' AND '2026-11-15'`) shudhu 1–2 ta shard hit kore.
- **Weakness:** Sequential write pattern e **hot shard** toiri hoy. Timestamp diye range shard korle aajker 100% write ekta matro shard e porbe, baki 15 ta shard idle boshe thakbe!

#### 2. Hash-Based Sharding
Shard key ke deterministic hash function (jemon `xxHash64`, `MurmurHash3`, ba `SHA-256`) diye map kore shard select kora hoy: `bucket = hash(shard_key) % B`.

- **Under the hood:** Hash function sequential input (`user_1001`, `user_1002`, `user_1003`) ke uniformly random output space e chhoriye dey. Tai adjacent ID gulo different shard e jay.
- **Strength:** Write ar storage distribution khub even hoy; sequential hotspot eliminate hoy.
- **Weakness:** Range query (`WHERE user_id BETWEEN 1000 AND 2000`) ar ekta shard e thake na — scatter-gather kore shob shard query korte hoy. Note: Naive `hash(key) % N` (where `N` is physical node count) resharding e disaster create kore; tai production e virtual buckets ba [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) use kora hoy (Section 3.6 e details).

#### 3. Directory / Lookup-Based Sharding
Ekta dedicated lookup service ba metadata table (`entity_id -> shard_id`) maintain kora hoy.

- **Under the hood:** Request ashle router age local LRU cache check kore (`tenant_id -> shard_id`), cache miss hole lookup DB/Redis theke fetch kore target shard e route kore.
- **Strength:** Maximum flexibility. Ekta small tenant 500 jon er sathe Shard 1 e thakte pare, ar ekta giant enterprise client (je 20% traffic generate kore) ke dedicated Shard 9 e move kora jay shudhu ekta lookup row update kore! Heterogeneous hardware (chhoto VM + boro VM) o mix kora jay.
- **Weakness:** Lookup table nijei ekta critical dependency. Eta scale korte aggressive caching, high-availability replication, ar cache invalidation strategy lage.

### 3.3 Choosing a Shard Key

System design e shard key selection holo ekta **one-way door decision** — bhul key choose korle production e change korte masher por mash migration lage. Bhalo shard key er 4 ta mandatory property ache:

1. **Query Locality (Access Pattern Alignment):** Apnar top 90%+ latency-sensitive queries e shard key `WHERE` clause e thakte hobe.
   - *Example:* Ekta B2B SaaS CRM (like HubSpot) e user ra shobshomoy nijer company'r data dekhe (`WHERE tenant_id = ?`). Tai `tenant_id` ideal shard key — protiti dashboard query single shard e resolve hoy.
   - *Counter-example:* E-commerce e jodi `order_id` diye shard koren, tahole `GET /orders/{order_id}` single-shard hobe, kintu "My Orders" page (`WHERE customer_id = ? ORDER BY created_at DESC`) shob shard e scatter-gather korbe! Tai `customer_id` diye shard kore `order_id` er bhitore `customer_id` ba shard ID embed kore rakha onek smarter.
2. **High Cardinality:** Shard key er unique value onek beshi thakte hobe (thousands to millions). `country_code` (200 values) ba `subscription_tier` (3 values) diye shard korle maximum shard count cap hoye jabe ar traffic horribly uneven hobe.
3. **Uniform Distribution (Low Skew):** Key space e kono ekta value jeno total traffic er 30% na ney. Jodi data natural bhabe power-law follow kore (jemon social media celebrity), tahole compound key ba directory routing plan korte hobe.
4. **Immutability:** Shard key ekbar set hole change howa uchit na. Jodi `email` diye shard koren ar user email change kore, tahole row ke Shard 2 theke delete kore Shard 7 e insert korte hobe — ekta distributed transaction, jekhane partial failure hole data duplicate ba lost hoye jete pare. Immutable UUID ba Snowflake ID ([Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation)) use korun.

### 3.4 Hotspots and the Celebrity Problem

Hash sharding use korleo skew theke mukti nai — karon hash function key gulo ke uniformly distribute kore, **kintu ek-i key e 100,000 requests/sec ashle hash function kichu korte pare na**. Eta-i **hot key / celebrity problem**.

Real-world scenario dui dhoroner:

- **Celebrity entity:** Ekta social app e Cristiano Ronaldo ekta post dilen; 2 minute e 8 million like ar comment ek-i `post_id` te hit korche. Hash(post_id) shobshomoy Shard 4 e point korbe — Shard 4 er CPU 100%, baki 31 ta shard 5% CPU te boshe ache!
- **Whale tenant (Noisy Neighbor):** B2B SaaS e 9,999 ta tenant daily 1,000 row likhe, kintu 1 ta enterprise tenant daily 40 million row likhe. Same shard e thaka onno 600 ta tenant er latency destroy hoye jabe.

Production e hotspot handle korar 4 ta battle-tested technique:

1. **Key Salting (Write Splitting):** Hot key er shathe ekta bounded random integer suffix (`0` to `K-1`) add kora — jemon `post_991#0`, `post_991#1`, ..., `post_991#15`. Ete write traffic 16 ta shard e spread hoye jay.
   - *Trade-off:* Read korar shomoy oi 16 ta salted key theke data fetch kore merge korte hoy.
   - *Best practice:* Shob key salt korben na! Shudhu known hot keys (celebrity flag ba real-time QPS detector) er jonno **adaptive salting** apply korun; normal user 1 shard ei thakbe.
2. **Dedicated Shard Pinning (Directory Routing):** Whale tenant detect hole take directory map er madhyome ekta isolated physical shard e migrate korun ([Multi-Tenancy & SaaS Architecture](/track-10-architecture-patterns/08-multi-tenancy-saas)).
3. **Read Caching + Request Coalescing:** Celebrity read traffic database e pouchatei dewa uchit na. Redis cache + app-level singleflight/coalescing diye 99.9% hot reads absorb korun ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).
4. **Async Write Buffering / Aggregation:** High-frequency counter (`likes`, `views`) direct sharded DB row te `UPDATE ... SET likes = likes + 1` na kore Kafka ba Redis increment e buffer kore protiti 5 second e batched update flush korun ([Design a News Feed](/track-15-case-studies/02-news-feed)).

### 3.5 Cross-Shard Queries, Joins, and Secondary Indexes

Single-shard query fast (2–5ms). Kintu sharding er ashol cost ber hoy jokhon query multiple shard touch kore.

#### Scatter-Gather & Tail Latency Amplification
Dhorun apnar 32 ta shard ache, ar ekta query shard key chhara run holo (`SELECT * FROM orders WHERE coupon_code = 'EID50' ORDER BY created_at DESC LIMIT 20`). Router ki kore?

1. Shob 32 ta shard e parallel e `LIMIT 20` query pathay.
2. Protiti shard theke up to 20 ta row (total 640 rows) router er memory te ashe.
3. Router k-way merge sort kore top 20 return kore.

Ekhane hidden math ta bhoyonkor: dhorun protiti shard er 99% request 10ms e finish hoy ar 1% request 250ms ney (GC pause, checkpoint, ba noisy query). Single-shard p99 = 10ms. Kintu 32 ta shard er scatter-gather e **shob** shard finish na howa porjonto response jabe na. At least ekta shard slow howar probability:

`1 - (0.99)^32 ≈ 27.5%`

Mane apnar 27.5% request ekhon 250ms lagbe — tail latency explode kore ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput))!

#### Cross-Shard Joins & Co-location
Two tables different shard key te thakle join korte router ke network diye millions of rows shuffle korte hoy. Solution tin-ta:

- **Table Co-location:** Parent ar child tables (`tenants`, `orders`, `order_items`) shob same shard key (`tenant_id`) ar same hash function diye shard korun. Tahole `orders JOIN order_items ON orders.tenant_id = order_items.tenant_id AND orders.id = order_items.order_id` ekta shard er bhitorei **local join** hisebe execute hoy — zero network shuffle!
- **Reference (Broadcast) Tables:** Chhoto lookup tables (`currencies`, `countries`, `tax_rates` — a few MB) protiti shard e full copy replicate kore rakhun. Je kono shard locally join korte parbe.
- **Denormalization:** Frequently needed fields (jemon `order` row te `customer_name` snapshot) duplicate kore rakhun jate read path e cross-shard join dorkar na hoy.

#### Secondary Indexes: Local vs Global
Dhorun `users` table `user_id` diye sharded, kintu login e query ashe `WHERE email = 'a@b.com'`.

| Index Type | How It Works | Write Path | Read Path |
|---|---|---|---|
| **Local Secondary Index** (Document-Partitioned) | Protiti shard shudhu nijer rows er `email` index rakhe | Fast — 1 shard local transaction | Slow — scatter-gather across all `N` shards |
| **Global Secondary Index** (Term-Partitioned) | Index nijei alada table/keyspace, `hash(email)` diye sharded (`email -> user_id`) | Slower — 2 shards update (usually async via CDC/Outbox to avoid 2PC) | Fast — 1 lookup shard + 1 data shard (2 hops, O(1)) |

Production e login/lookup er jonno **Global Secondary Index** (Vitess e Lookup Vindex, ba separate indexed lookup table) standard, ar write path eventual consistency (via [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) use kore jate write latency spike na hoy.

#### Cross-Shard Transactions
Ekta shard er bhitore full ACID transaction standard Postgres/MySQL er motoi kaaj kore ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)). Kintu duita different shard e atomic commit korte **Two-Phase Commit (2PC)** lage — coordinator crash hole participant locks hold kore boshe thake ar latency 2–3x bare. Tai senior engineers shard boundary emon bhabe design koren jate 99% transaction single-shard hoy; unavoidable cross-shard workflow e **Saga pattern** + idempotent compensating actions use kora hoy ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

### 3.6 Resharding Strategies (Zero-Downtime Data Movement)

Dhorun apni 4 ta physical shard diye shuru korlen, 18 mash por disk 75% full — ekhon 8 ta shard lagbe. Jodi apni naive `hash(key) % N` use koren:

- `N = 4` theke `N = 8` (or `5`) korle **50% to 80% rows** er target shard change hoye jabe! Terabytes of data ekshathe move korte hobe, cache hit rate 0% e nambe, ar live traffic e consistency rakha nightmare hobe.

#### Strategy 1: Logical Shards (Virtual Buckets)
Production er golden rule: **decouple logical shards from physical machines from day one.**

1. Shuru tei fixed number of logical shards (virtual buckets) create korun — jemon **1,024** ba **4,096** logical shards (`bucket = xxhash64(key) % 1024`).
2. Day 1 e apnar physical server matro 4 ta: Node 1 owns buckets `0–255`, Node 2 owns `256–511`, Node 3 owns `512–767`, Node 4 owns `768–1023`.
3. Jokhon scale korte hobe, Node 5–8 add korun ar Node 1 er buckets `128–255` move korun Node 5 e. Baki buckets `0–127` ekdom touch korte holo na! Shudhu exact 50% data cleanly move hoy, ar kono key er bucket ID kokhono change hoy na.
4. Alternative hisebe **Consistent Hashing with Virtual Nodes** (Cassandra, DynamoDB) same minimal-movement property dey ([Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)).

#### Strategy 2: Online Zero-Downtime Shard Split (CDC + Atomic Cutover)
Live production e downtime chhara ekta shard split (e.g., `Shard 1` -> `Shard 1A` + `Shard 1B`) kivabe hoy? Nicher sequence diagram ta exact 5-step flow dekhay:

```mermaid
sequenceDiagram
  participant App as App / Router
  participant Meta as Topology Store
  participant Old as Old Shard (Buckets 0-255)
  participant New as New Shard (Buckets 128-255)
  participant Replicator as Backfill & CDC Worker

  Note over Old,New: Step 1-2: Start CDC stream + throttled historical backfill
  Replicator->>Old: Read snapshot chunks (rate-limited) + tail WAL / binlog
  Replicator->>New: Apply rows for Buckets 128-255 (idempotent upserts)
  App->>Old: Live reads & writes continue normally

  Note over Old,New: Step 3: Verify checksums until lag < 50ms
  Replicator->>Old: Compare row counts & checksums
  Replicator->>New: Confirm 0 diff

  Note over App,New: Step 4-5: Brief write pause (200ms) + atomic route flip
  App->>Meta: Pause writes for Buckets 128-255
  Replicator->>New: Drain final WAL / binlog events
  Meta-->>App: Flip Buckets 128-255 -> New Shard
  App->>New: Resume live reads & writes on New Shard
  New-->>Old: Reverse CDC stream (safety net for fast rollback)
```

Ei pattern ta battle-tested: backfill throttling (jemon max 5,000 rows/sec) ensure kore source shard er CPU saturate na hoy; continuous checksum verification silent data corruption dhore; ar reverse replication thakle cutover er por bug dekhle 30 second e old shard e rollback kora jay.

### 3.7 Citus and Vitess Overview

Nijer hate custom shard router, distributed query planner, ar online resharder banano extremely bug-prone. Real-world team gulo duita proven open-source engine er ekta choose kore:

#### Citus (Distributed PostgreSQL)
Citus holo ekta native PostgreSQL extension (not a fork — runs inside standard Postgres 16) ja Postgres ke horizontally sharded cluster e convert kore.

- **Architecture:** Ekta **Coordinator node** (stores shard metadata, parses SQL, routes single-shard queries, parallelizes multi-shard aggregates) + multiple **Worker nodes** (standard Postgres servers holding logical shards — default 32 shards per distributed table). Citus 11+ e any worker node o query route korte pare (metadata synced across nodes), so coordinator single bottleneck hoy na.
- **Core features:**
  - **Distributed tables:** `create_distributed_table('orders', 'tenant_id')` hash-shards the table across workers.
  - **Co-location groups:** Same shard count ar same distribution column thakle Citus automatically matching shards ke same worker e rakhe — local joins ar single-shard ACID transactions work transparently.
  - **Reference tables:** `create_reference_table('currencies')` replicates small lookup tables to every worker.
  - **Online Rebalancer:** `citus_rebalance_start()` uses PostgreSQL logical replication to move shards to newly added worker nodes with near-zero write pause.
- **Sweet spot:** Multi-tenant B2B SaaS on PostgreSQL, real-time customer-facing analytics, teams wanting standard Postgres features (JSONB, PostGIS, full SQL) at scale.

#### Vitess (Distributed MySQL — CNCF Graduated)
Vitess originally YouTube e build kora hoyechilo; ekhon Slack, GitHub, Square, ar PlanetScale er core engine.

- **Architecture:**
  - **VTGate:** Stateless proxy fleet speaking the MySQL wire protocol. App er kache puro cluster ekta single MySQL server er moto mone hoy. VTGate query parse kore, **VSchema** dekhe shard route kore, ar scatter-gather merge kore.
  - **VTTablet:** Protiti `mysqld` instance er samne ekta sidecar process. Eta connection pooling (thousands of app connections multiplexed onto ~50 MySQL connections), query timeouts, row limits, ar replication health enforce kore.
  - **Topology Service:** `etcd` / ZooKeeper / Consul cluster state ar shard keyrange (`-80`, `80-`) store kore.
  - **VSchema & Vindexes:** JSON config bole kon column primary shard key (Primary Vindex) ar kon secondary column er jonno automatic lookup table maintain hobe (Lookup Vindex).
- **Killer feature — VReplication:** Built-in `Reshard` ar `MoveTables` workflow binlog stream + throttled copy + checksum (`VDiff`) + atomic traffic switch (`SwitchTraffic`) + reverse replication out of the box dey.
- **Sweet spot:** Massive OLTP MySQL workloads (100k+ QPS, tens of terabytes) jekhane transparent connection pooling ar zero-downtime live resharding critical.

*(Note: Jodi apnar manual shard key modeling ba Vitess/Citus manage korar iccha na thake ar strongly consistent automatic Raft-based range splitting lagbe, tahole next track module [NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql) — CockroachDB, TiDB, Spanner — dekhen.)*

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Partitioning & Citus Multi-Tenant Sharding (SQL)

Prothome single-node PostgreSQL 16 declarative range partitioning (sharding er age first line of defense), ar tarpor Citus diye multi-node co-located sharding setup:

```sql
-- ============================================================================
-- Part A: Single-Node PostgreSQL 16 Declarative Time-Range Partitioning
-- Great for append-heavy tables (events, audit logs) before multi-node sharding
-- ============================================================================
CREATE TABLE audit_events (
    event_id      BIGINT NOT NULL,
    tenant_id     BIGINT NOT NULL,
    action        TEXT NOT NULL,
    payload       JSONB NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL,
    -- Partition key MUST be part of PRIMARY KEY / UNIQUE constraints in Postgres
    PRIMARY KEY (tenant_id, created_at, event_id)
) PARTITION BY RANGE (created_at);

-- Create monthly child partitions (usually automated via pg_partman)
CREATE TABLE audit_events_2026_11 PARTITION OF audit_events
    FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');

CREATE TABLE audit_events_2026_12 PARTITION OF audit_events
    FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');

-- Retention cleanup in milliseconds (zero VACUUM bloat vs DELETE)
-- DETACH CONCURRENTLY avoids blocking active queries on parent table
ALTER TABLE audit_events DETACH PARTITION audit_events_2026_11 CONCURRENTLY;
DROP TABLE audit_events_2026_11;

-- ============================================================================
-- Part B: Multi-Node Sharding with Citus (Co-located Multi-Tenant SaaS)
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS citus;

CREATE TABLE currencies (
    code          CHAR(3) PRIMARY KEY,
    symbol        TEXT NOT NULL,
    decimal_scale SMALLINT NOT NULL DEFAULT 2
);

CREATE TABLE orders (
    tenant_id     BIGINT NOT NULL,
    order_id      BIGINT NOT NULL,
    currency_code CHAR(3) NOT NULL REFERENCES currencies(code),
    total_cents   BIGINT NOT NULL CHECK (total_cents >= 0),
    status        TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, order_id)
);

CREATE TABLE order_items (
    tenant_id     BIGINT NOT NULL,
    order_id      BIGINT NOT NULL,
    item_id       BIGINT NOT NULL,
    sku           TEXT NOT NULL,
    qty           INT NOT NULL CHECK (qty > 0),
    PRIMARY KEY (tenant_id, order_id, item_id),
    -- Co-located foreign key works locally within each shard
    FOREIGN KEY (tenant_id, order_id) REFERENCES orders(tenant_id, order_id)
);

-- 1. Replicate small lookup table to every worker node for local joins
SELECT create_reference_table('currencies');

-- 2. Distribute orders by tenant_id across 64 logical shards (default is 32)
SET citus.shard_count = 64;
SELECT create_distributed_table('orders', 'tenant_id');

-- 3. Explicitly co-locate order_items with orders on tenant_id
SELECT create_distributed_table('order_items', 'tenant_id', colocate_with => 'orders');

-- Single-shard local join (hits exactly 1 worker, zero network shuffle)
SELECT o.order_id, o.total_cents, c.symbol, COUNT(i.item_id) AS line_items
FROM orders o
JOIN order_items i ON i.tenant_id = o.tenant_id AND i.order_id = o.order_id
JOIN currencies c ON c.code = o.currency_code
WHERE o.tenant_id = 42001 AND o.status = 'PAID'
GROUP BY o.order_id, o.total_cents, c.symbol;

-- Online shard rebalance after adding new worker nodes (non-blocking)
SELECT citus_rebalance_start();
```

Ekhane duto critical detail lokkho korun: (1) PostgreSQL declarative partitioning e `PRIMARY KEY` te partition key (`created_at`) include kora mandatory, ar purono data drop korte `DETACH PARTITION ... CONCURRENTLY` use korle active queries block hoy na. (2) Citus e `orders` ar `order_items` ke same `tenant_id` te co-locate koray foreign key constraint ar `JOIN` duitai **single worker node** e locally execute hoy, ar `currencies` reference table howay shetao network hop chharai join hoy.

### 4.2 Vitess VSchema with Co-Location & Global Lookup Vindex (JSON)

Vitess e sharding rules app code e na likhe declarative `vschema.json` e define kora hoy. Nicher config ta `commerce` keyspace e `tenant_id` diye `orders` ar `order_items` co-locate kore, ar `order_id` diye fast global secondary lookup er jonno ekta `consistent_lookup_unique` Vindex add kore:

```json
{
  "sharded": true,
  "vindexes": {
    "xxhash": {
      "type": "xxhash"
    },
    "order_id_to_tenant_lookup": {
      "type": "consistent_lookup_unique",
      "params": {
        "table": "commerce_lookup.order_id_lookup",
        "from": "order_id",
        "to": "tenant_id"
      },
      "owner": "orders"
    }
  },
  "tables": {
    "orders": {
      "column_vindexes": [
        {
          "column": "tenant_id",
          "name": "xxhash"
        },
        {
          "column": "order_id",
          "name": "order_id_to_tenant_lookup"
        }
      ]
    },
    "order_items": {
      "column_vindexes": [
        {
          "column": "tenant_id",
          "name": "xxhash"
        }
      ]
    }
  }
}
```

Ei VSchema er magic holo: jokhon app `SELECT * FROM orders WHERE order_id = 987654` pathay (mane `tenant_id` charai query kore), tokhon VTGate shob shard e scatter-gather na kore age `order_id_lookup` table theke `tenant_id` ber kore, tarpor direct exact shard e query pathay. Ar `"owner": "orders"` deway notun order insert hole Vitess automatically lookup table update kore rakhe.

### 4.3 Virtual-Bucket Shard Router with Adaptive Celebrity Salting (TypeScript)

Jodi app-layer routing build korte hoy (for example, Redis clusters ba custom Postgres shards), tahole kokhono `hash(k) % physicalNodes` likhben na. Nicher production-style TypeScript router ta fixed 1,024 virtual buckets + adaptive hot-key salting + bounded scatter-gather timeout implement kore:

```ts
// shard-router.ts — Virtual-bucket shard router with adaptive celebrity salting
// Runtime: Node.js 20+ (strict TypeScript)

import { createHash } from 'node:crypto';

const TOTAL_VIRTUAL_BUCKETS = 1024;
const DEFAULT_QUERY_TIMEOUT_MS = 1_500;
const MAX_SALT_FACTOR = 16;

export interface PhysicalShard {
  readonly id: string;
  readonly dsn: string;
  readonly readOnly: boolean;
}

export interface BucketRange {
  readonly startBucket: number; // inclusive
  readonly endBucket: number;   // inclusive
  readonly shardId: string;
}

export class VirtualBucketRouter {
  private readonly bucketToShard = new Array<string>(TOTAL_VIRTUAL_BUCKETS);
  private readonly shards = new Map<string, PhysicalShard>();
  private readonly hotKeySaltFactor = new Map<string, number>();

  constructor(shards: readonly PhysicalShard[], ranges: readonly BucketRange[]) {
    if (shards.length === 0) {
      throw new Error('At least one physical shard is required');
    }

    for (const shard of shards) {
      this.shards.set(shard.id, shard);
    }

    for (const range of ranges) {
      if (!this.shards.has(range.shardId)) {
        throw new Error(`Unknown shardId in bucket range: ${range.shardId}`);
      }
      if (range.startBucket < 0 || range.endBucket >= TOTAL_VIRTUAL_BUCKETS || range.startBucket > range.endBucket) {
        throw new Error(`Invalid bucket range [${range.startBucket}, ${range.endBucket}]`);
      }
      for (let b = range.startBucket; b <= range.endBucket; b++) {
        this.bucketToShard[b] = range.shardId;
      }
    }

    // Verify 100% bucket coverage so no key can ever fail routing
    const unassigned = this.bucketToShard.findIndex((s) => s === undefined);
    if (unassigned !== -1) {
      throw new Error(`Bucket ${unassigned} has no assigned physical shard`);
    }
  }

  /** Enable adaptive write salting for a known celebrity/hot key (e.g. saltFactor = 8). */
  registerHotKey(rawKey: string, saltFactor: number): void {
    if (!Number.isInteger(saltFactor) || saltFactor < 2 || saltFactor > MAX_SALT_FACTOR) {
      throw new Error(`saltFactor must be an integer between 2 and ${MAX_SALT_FACTOR}`);
    }
    this.hotKeySaltFactor.set(rawKey, saltFactor);
  }

  /** Deterministic SHA-256 based mapping from routing key -> virtual bucket [0..1023]. */
  computeBucket(routingKey: string): number {
    if (routingKey.length === 0) {
      throw new Error('routingKey must be non-empty');
    }
    const digest = createHash('sha256').update(routingKey).digest();
    // Read unsigned 32-bit integer from first 4 bytes to avoid JS float precision loss
    return digest.readUInt32BE(0) % TOTAL_VIRTUAL_BUCKETS;
  }

  /** Route a write. Hot keys get a random salt suffix to spread write load across shards. */
  routeWrite(rawKey: string): { routingKey: string; bucket: number; shard: PhysicalShard } {
    const saltFactor = this.hotKeySaltFactor.get(rawKey) ?? 1;
    const routingKey = saltFactor > 1
      ? `${rawKey}#${Math.floor(Math.random() * saltFactor)}`
      : rawKey;

    const bucket = this.computeBucket(routingKey);
    const shard = this.shards.get(this.bucketToShard[bucket])!;
    if (shard.readOnly) {
      throw new Error(`Target shard ${shard.id} is read-only (resharding cutover in progress)`);
    }
    return { routingKey, bucket, shard };
  }

  /** Route a read. Normal keys hit 1 shard; hot keys fan out only to their salted keys. */
  routeRead(rawKey: string): Array<{ routingKey: string; shard: PhysicalShard }> {
    const saltFactor = this.hotKeySaltFactor.get(rawKey) ?? 1;
    if (saltFactor === 1) {
      const bucket = this.computeBucket(rawKey);
      return [{ routingKey: rawKey, shard: this.shards.get(this.bucketToShard[bucket])! }];
    }

    const targets: Array<{ routingKey: string; shard: PhysicalShard }> = [];
    for (let suffix = 0; suffix < saltFactor; suffix++) {
      const saltedKey = `${rawKey}#${suffix}`;
      const bucket = this.computeBucket(saltedKey);
      targets.push({ routingKey: saltedKey, shard: this.shards.get(this.bucketToShard[bucket])! });
    }
    return targets;
  }

  /** Execute a bounded scatter-gather read with AbortSignal timeout protection. */
  async executeRead<T>(
    rawKey: string,
    queryFn: (shard: PhysicalShard, routingKey: string, signal: AbortSignal) => Promise<T[]>,
    timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS,
  ): Promise<T[]> {
    const targets = this.routeRead(rawKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const results = await Promise.all(
        targets.map((t) => queryFn(t.shard, t.routingKey, controller.signal)),
      );
      return results.flat();
    } finally {
      clearTimeout(timer);
    }
  }
}

// Example topology: 4 physical shards owning 256 virtual buckets each
const router = new VirtualBucketRouter(
  [
    { id: 'shard-01', dsn: 'postgres://app@db-s1:5432/orders', readOnly: false },
    { id: 'shard-02', dsn: 'postgres://app@db-s2:5432/orders', readOnly: false },
    { id: 'shard-03', dsn: 'postgres://app@db-s3:5432/orders', readOnly: false },
    { id: 'shard-04', dsn: 'postgres://app@db-s4:5432/orders', readOnly: false },
  ],
  [
    { startBucket: 0, endBucket: 255, shardId: 'shard-01' },
    { startBucket: 256, endBucket: 511, shardId: 'shard-02' },
    { startBucket: 512, endBucket: 767, shardId: 'shard-03' },
    { startBucket: 768, endBucket: 1023, shardId: 'shard-04' },
  ],
);

// Normal user -> single shard; celebrity account -> salted across 8 shards
router.registerHotKey('author:celebrity_99', 8);
console.log(router.routeWrite('author:regular_42').shard.id);
console.log(router.routeRead('author:celebrity_99').length); // 8 bounded targets
```

Ei implementation e tin-ta production detail ache: (1) Constructor verify kore 100% of 1,024 buckets mapped kina — startup ei config bug dhora pore; (2) `readOnly` flag resharding cutover er brief pause period support kore; ar (3) `AbortController` timeout ensure kore ekta slow shard scatter-gather ke forever hang na kore.

## 5. System Designer's Trade-offs

Kon partitioning ba sharding strategy choose korben, ta directly apnar query pattern, write throughput, ar team bandwidth er upor nirbhor kore:

| Strategy | Write Distribution | Range Queries | Resharding Complexity | Operational Overhead | Best Use Case |
|---|---|---|---|---|---|
| **Vertical Partitioning** | Bounded by heaviest table/service | Full native support per DB | Low (move tables) | Low | Separating unrelated domains or wide cold columns |
| **Single-Node Partitioning** | Bounded by 1 primary node | Excellent (partition pruning) | N/A (single node) | Very low | Time-series/audit tables under ~5 TB, fast retention drop |
| **Range-Based Sharding** | Poor for monotonic keys (hotspots) | Excellent (hits 1–2 shards) | Medium (range split) | High | Time-ordered logs with non-sequential prefix, analytical scans |
| **Hash Sharding (Virtual Buckets)** | Excellent (uniform across shards) | Poor (scatter-gather) | Medium (move virtual buckets) | High | High-QPS OLTP point lookups (`user_id`, `tenant_id`) |
| **Directory / Lookup Sharding** | Tunable (isolate whale tenants) | Depends on key grouping | Low–Medium (update lookup map) | High (lookup SPOF risk) | Multi-tenant SaaS with extreme tenant size skew |
| **Middleware (Citus / Vitess)** | Excellent (automated routing) | Good for co-located queries | Low (built-in online rebalancer) | Medium–High (proxy/catalog ops) | Teams scaling Postgres/MySQL past single-node limits without rewriting SQL |

### When to use sharding

- Single primary node er **write throughput** vertical scaling ar query/index tuning er poreo saturate hoye geche (typically > 15k–30k sustained OLTP writes/sec, workload-dependent).
- **Dataset size** ar working set RAM/disk limit chhariye geche (typically > 4–8 TB active OLTP data) ebong backup, `VACUUM`, ba failover time SLO break korche.
- **Tenant isolation / data residency** dorkar — jemon EU customer er data strictly EU shard e ar US customer er data US shard e rakhte hobe (GDPR compliance).
- **Blast radius reduction** critical — ekta shard down hole shudhu 1/N user affected hobe, puro platform na.

### When NOT to use sharding

- **Data size < 1–2 TB ar write load single primary handle korte pare:** Vertical scaling (64 vCPU, 256 GB RAM, NVMe SSD), proper indexing, ar connection pooling diyei 95% startup 3–5 bochor comfortably chole.
- **Read-heavy bottleneck only:** Read replica + Redis caching add korun; write scale dorkar na hole sharding overkill.
- **Heavy ad-hoc cross-table joins ar complex multi-entity ACID transactions:** Financial reporting ba ERP jekhane arbitrary joins daily chole — sharding shekhane latency ar complexity 10x bariye debe.
- **Chhoto team without dedicated infra/DBA bandwidth:** Sharding mane backup coordination, cross-shard schema migration, ar resharding runbook — chhoto team er product velocity kill kore.

### Pros

- **Near-linear write and storage scalability:** Notun shard add kore CPU, RAM, IOPS, ar disk capacity horizontally barano jay.
- **Smaller working set per node:** Protiti shard er B-Tree index RAM e fit kore, tai single-shard p99 latency onek kom thake.
- **Reduced blast radius:** Ekta shard er hardware failure ba bad query shudhu oi shard er user ke affect kore.
- **Faster maintenance:** Backup, restore, index build, ar `VACUUM` parallel e chhoto dataset er upor druto sesh hoy.

### Cons

- **Loss of cross-shard SQL convenience:** Arbitrary joins, global `UNIQUE` constraints, global foreign keys, ar multi-shard ACID transactions hard ba impossible hoye jay.
- **Operational complexity:** Distributed schema migrations, coordinated point-in-time recovery ([Backup, Recovery & Point-in-Time Restore](/track-05-database-internals-scaling/04-backup-recovery-pitr)), monitoring N clusters, ar resharding pipelines maintain korte hoy.
- **Rebalancing and hotspot management:** Traffic pattern change hole skew monitor kore live data move korte hoy.
- **Application / middleware coupling:** Shard key shob query te thread kore pass korte hoy.

### Alternatives

- **Vertical Scaling + Read Replicas + Caching:** Shobcheye sosta ar fastest path — modern cloud DB instances (e.g., AWS RDS `r8g.24xlarge`) 96 vCPU, 768 GB RAM, ar 250k+ IOPS dite pare.
- **Single-Node Partitioning + Cold Archiving:** Hot 90 days Postgres e rakhun, purono data Parquet format e [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) ba [OLAP Warehouse](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) e offload korun.
- **NewSQL / Distributed SQL:** CockroachDB, TiDB, YugabyteDB, ba Google Spanner automatically Raft-backed range sharding ar distributed ACID transactions manage kore ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).
- **Managed Sharded NoSQL:** Jodi relational joins dorkar na hoy, [DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) ba [Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra) built-in auto-partitioning dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Premature sharding (sharding before exhausting simple wins).**
  *Symptom:* 80 GB database 8 ta shard e bhag kora, kintu protiti notun feature ship korte 3x shomoy lagche karon cross-shard join ar migration complex.
  *Root cause:* "Future scale" er bhoye day one e sharding korse, indexing, caching, ar vertical scaling try na korei.
  *Fix:* Sharding holo last resort. Age slow query optimize korun, read replica + Redis add korun, single-node partitioning use korun; proven write/storage ceiling hit korle tobe shard korun.

- **Choosing a monotonic or low-cardinality shard key (`created_at` or `country`).**
  *Symptom:* 16 ta shard cluster e Shard 16 er CPU 98%, ar Shard 1–15 er CPU 4%. Latency SLA broken despite huge hardware bill.
  *Root cause:* Timestamp range sharding e shob current write ekta shard e pore; ba `country` te 75% user ek-i desher.
  *Fix:* High-cardinality, uniform, immutable key (`tenant_id`, `user_id`) + hash/virtual-bucket routing use korun. Time-based queries er jonno compound key (`tenant_id` for sharding + `created_at` for local single-node partitioning inside each shard) best.

- **Unbounded scatter-gather queries destroying p99 latency.**
  *Symptom:* Normal API 12ms, kintu admin dashboard ba search filter open korlei p99 2.5s e jump kore ar database CPU spike kore.
  *Root cause:* Shard key chhara `ORDER BY ... OFFSET 5000 LIMIT 50` query shob 32 ta shard e fan-out kore millions of rows router memory te tene anche.
  *Fix:* OLTP API te shard key mandatory korun (linter/proxy rule diye reject korun); global search ar cross-tenant analytics offload korun [Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) ba OLAP warehouse e.

- **Naive `hash(key) % physical_node_count` in routing code.**
  *Symptom:* 4 ta shard theke 5 ta shard e scale korte giye 80% data move korte hocche ar cache hit rate crash koreche.
  *Root cause:* Hash modulo directly physical node count er shathe tied chilo.
  *Fix:* Day one thekei fixed virtual buckets (1,024 or 4,096) ba consistent hashing + lookup map use korun, jate node add korle shudhu minimal bucket subset move hoy.

- **Connection pool explosion across shards.**
  *Symptom:* 120 ta microservice pod × 16 ta shard × 15 connections per pool = 28,800 open database connections — Postgres RAM exhaust hoye `FATAL: sorry, too many clients already`.
  *Root cause:* Protiti app instance protiti shard er sathe independent persistent connection pool khuleche.
  *Fix:* Protiti shard er samne transaction-mode connection pooler (PgBouncer for Postgres, VTTablet for MySQL) deploy korun ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

- **Auto-increment ID collisions and cross-shard schema drift.**
  *Symptom:* Shard 1 ar Shard 2 duitai `order_id = 100045` generate koreche — analytics pipeline e merge korar shomoy primary key collision; abar ekta shard e column migration fail hoye half cluster crash.
  *Root cause:* Local `SERIAL` / `AUTO_INCREMENT` sequences independent, ar manual DDL scripts partial failure handle kore nai.
  *Fix:* Globally unique IDs (UUIDv7, ULID, or Snowflake — [Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation)) use korun, ar schema migrations idempotent orchestrator (Vitess online DDL, Citus coordinator DDL, or automated migration pipeline) diye run korun.

### 1-Minute Cheat Sheet

- **Partitioning vs Sharding:** Partitioning divides data (even inside 1 node); sharding distributes horizontal partitions across independent shared-nothing nodes.
- **Delay sharding:** Always exhaust indexing, caching, read replicas, vertical scaling, and single-node partitioning first — sharding multiplies operational complexity.
- **Vertical vs Horizontal:** Vertical splits columns/domains (easy, bounded by largest table); horizontal splits rows across nodes (scales writes and storage linearly).
- **Three core strategies:** Range (great range scans, hotspot risk), Hash (even writes, no range scans), Directory (flexible whale-tenant isolation, lookup dependency).
- **Golden shard key rules:** Must match 90%+ hot query `WHERE` clauses, have high cardinality, even write distribution, and remain immutable.
- **Hotspots & celebrities:** Mitigate with adaptive key salting (hot keys only), dedicated shards for whale tenants, aggressive read caching, and async write buffering.
- **Avoid cross-shard pain:** Co-locate parent/child tables on the same shard key, replicate small reference tables to every shard, and use global lookup indexes (async) instead of scatter-gather.
- **Never use `hash(k) % physical_nodes`:** Always map keys to fixed virtual buckets (1,024–4,096) or consistent hashing so resharding moves minimal data.
- **Zero-downtime resharding:** Stream CDC + throttled backfill + checksum verification + brief write pause + atomic route flip + reverse CDC rollback safety net.
- **Don't roll your own if avoidable:** Use **Citus** for distributed PostgreSQL (co-located SaaS + analytics) and **Vitess** for massive sharded MySQL (VTGate + VTTablet + VReplication).
