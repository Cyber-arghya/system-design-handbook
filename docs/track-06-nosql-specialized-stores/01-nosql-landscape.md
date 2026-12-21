---
title: "The NoSQL Landscape & Choosing a Database"
description: "Data model taxonomy, BASE vs ACID, access-pattern-first modeling, polyglot persistence, and a practical database selection framework."
---

# The NoSQL Landscape & Choosing a Database

> Shob problem er jonno ekta relational database use kora jemon bhul, temni hype dekhe NoSQL newa aro boro bhul — ei module e amra pura NoSQL landscape, access-pattern-first modeling, ar polyglot persistence diye shothik database choose korar engineering framework shikhbo.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce marketplace banacchen. Day one e PostgreSQL nilen — user, order, ar payment smoothly chole, ACID er karone kono double-charge ba lost order nai. Kintu 18 mash por business 50x boro holo, ar 5 ta notun requirement eshe porlo:

1. **Multi-category catalog:** 10M product — phone e RAM/5G band, shirt e size/fabric, boi e ISBN/author. EAV table diye handle korte giye protiti product page e 7 ta `JOIN` lage, p99 latency 900ms.
2. **Instant product search:** User typo shoho likhlo `"samung galxy 5g under 40000"`. SQL `ILIKE '%samung%'` full table scan kore DB CPU 100% kore dey, ar typo thakle zero result.
3. **Clickstream & IoT telemetry:** 150,000 append-only events/sec — single B-tree primary er random page write ar WAL IOPS saturate hoye jay.
4. **Fraud ring detection:** "Ei card ta 4-hop dure kono banned device er sathe connected kina?" 4-level SQL self-join 10M row e 25s e timeout hoy.
5. **High-throughput shopping cart:** Flash sale e 120,000 ops/sec, p99 10ms er niche lagbe — primary DB er lock contention burst e bhenge pore.

Ekta simple analogy: ekta kitchen e bhalo chef's knife diye 80% kaaj chole — eta apnar **PostgreSQL**. Kintu bread katar jonno serrated knife, har bhangar jonno cleaver, ar fish fillet korar jonno fillet knife lage. Shudhu ekta chhuri diye 5-star kitchen chalano jay na, abar ekta dim bhajar jonno 12 ta gadget kine kitchen bhorano o bokaami.

**NoSQL** mane "No SQL" na — er ortho **"Not Only SQL"**. Google Bigtable (2006) ar Amazon Dynamo (2007) web-scale vertical ceiling ar specialized query shape solve korte ei paradigm ta popular kore. Real world e Amazon chalay Aurora + DynamoDB + OpenSearch + S3; Netflix chalay Cassandra + CockroachDB + Elasticsearch + EVCache. System designer hisebe apnar kaaj "SQL vs NoSQL" torko na — **access pattern, consistency need, ar scale number** dekhe right tool pick kora.

## 2. Architecture & Visual Diagram

Database choose korar jonno guesswork na kore nicher decision flowchart ta follow korun. Eta workload class, query shape, consistency requirement, ar write throughput er upor bhitti kore shothik store e route kore.

```mermaid
flowchart TD
  START["New Data Workload"] --> Q1{"Primary workload type?"}

  Q1 -- "Analytical / BI scans" --> OLAP["Columnar OLAP (ClickHouse / BigQuery)"]
  Q1 -- "Large binary / media" --> BLOB["Object Storage (S3 / GCS)"]
  Q1 -- "Full-text / fuzzy search" --> SEARCH["Search Engine (Elasticsearch / OpenSearch)"]
  Q1 -- "AI embeddings / similarity" --> VEC["Vector Store (pgvector / Qdrant)"]
  Q1 -- "Operational OLTP" --> Q2{"Append-only time-stamped metrics?"}

  Q2 -- "Yes" --> TSDB["Time-Series DB (TimescaleDB / Prometheus)"]
  Q2 -- "No" --> Q3{"Deep 3+ hop relationship traversals?"}

  Q3 -- "Yes" --> GRAPH["Graph DB (Neo4j / Neptune)"]
  Q3 -- "No" --> Q4{"Need multi-row ACID + ad-hoc joins?"}

  Q4 -- "Yes" --> Q5{"Writes over 50k QPS or global multi-region?"}
  Q5 -- "No (90% of apps)" --> RDBMS["Relational DB (PostgreSQL / MySQL)"]
  Q5 -- "Yes" --> NEWSQL["Distributed SQL (CockroachDB / Spanner)"]

  Q4 -- "No (Known access patterns)" --> Q6{"Primary access shape?"}
  Q6 -- "Key lookup, sub-10ms" --> KV["Key-Value Store (DynamoDB / Redis)"]
  Q6 -- "Nested evolving aggregates" --> DOC["Document DB (MongoDB / Firestore)"]
  Q6 -- "100k+ writes/s, range scans" --> WC["Wide-Column Store (Cassandra / ScyllaDB)"]
```

**Diagram walkthrough:**

- **Prothome workload class separate korun:** OLAP analytics, binary blobs, full-text search, ar vector similarity ke OLTP path theke alada korun — ek-i engine e mix korle live user latency spike kore.
- **Specialized OLTP shape check:** Chronological metrics (Time-Series) ba 3+ hop graph traversal (Graph) hole dedicated engine 10x–100x faster.
- **Default winner — PostgreSQL:** Multi-row ACID ar ad-hoc join lagle, ar write rate 50k QPS er niche hole PostgreSQL default choice. Global multi-region ACID write lagle [NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql) niben.
- **NoSQL branch:** Query pattern age thekei fixed thakle ar horizontal write scale, schema flexibility, ba sub-10ms latency lagle Key-Value, Document, ba Wide-Column pick korun.

## 3. Deep Dive & Working Mechanism

### 3.1 The NoSQL & Specialized Data Model Taxonomy

Protiti NoSQL category ekta specific storage layout ar query shape optimize kore. Core 6 ta model ar tader internal mechanics:

#### 1. Key-Value Stores (DynamoDB, Redis, RocksDB, Etcd)

- **Model:** Unique key maps to an opaque value or typed attributes; DynamoDB adds a composite key (`Partition Key + Sort Key`) for sorted range scans inside one partition.
- **Internals:** Coordinator key hash kore ([Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)) direct target shard e route kore — O(1) lookup, zero server-side join.
- **Numbers:** In-memory Redis serves 100k–500k ops/s per core at sub-millisecond p99; DynamoDB scales to millions of RPS at 3–8ms p99.
- **Best fit:** Sessions, shopping carts, feature flags, rate limiters, leaderboards. Deep dive: [Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive).

#### 2. Document Databases (MongoDB, Couchbase, Firestore)

- **Model:** Self-describing JSON/BSON documents grouped in collections. Nested objects ar arrays ekta aggregate unit hisebe store hoy (e.g., Order + Line Items).
- **Internals:** WiredTiger B-tree indexes nested fields (`items.sku`, `shipping.city`). Schema-on-read flexibility thake, tobe prod e JSON Schema validation enforce kora bhalo.
- **Limits:** MongoDB hard limit **16 MB per document**. Unbounded array (500k comments inside 1 post) write amplification ar size-limit error toiri kore.
- **Best fit:** Product catalogs, CMS, user profiles, mobile backends. Deep dive: [Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb).

#### 3. Wide-Column Stores (Apache Cassandra, ScyllaDB, HBase, Bigtable)

- **Model:** Sparse multi-dimensional sorted map: `Partition Key -> Sorted Clustering Keys -> Columns`. (OLAP columnar storage er sathe gulaben na — duita alada!)
- **Internals:** Masterless peer-to-peer ring + [LSM-Tree](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) storage engine. Writes sequential Commit Log + MemTable e append hoy, pore immutable SSTable e flush hoy — zero random disk seek, linear horizontal write scale.
- **Numbers:** 12-node Cassandra cluster easily sustains 200k+ writes/s; C++ ScyllaDB hits 1M+ ops/s on a handful of NVMe nodes at under 5ms p99.
- **Best fit:** Chat history, IoT ingestion, activity feeds, audit logs. Deep dive: [Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra).

#### 4. Graph Databases (Neo4j, Amazon Neptune, TigerGraph)

- **Model:** Labeled Property Graph — **Nodes** (`User`, `Card`, `Device`), directed typed **Edges** (`PAID_WITH`, `FOLLOWS`), ar properties on both.
- **Internals:** **Index-free adjacency** — protiti node tar neighbor er direct memory/disk pointer rakhe. SQL multi-hop join protiti hop e `O(k * log N)` B-tree lookup kore; graph engine O(1) pointer chase kore.
- **Numbers:** 10M-user graph e 4-hop fraud query: 10–25ms in Neo4j vs 5–30 seconds in SQL self-joins.
- **Best fit:** Fraud rings, social graphs, ReBAC authorization, recommendations. Deep dive: [Graph Databases](/track-06-nosql-specialized-stores/07-graph-databases).

#### 5. Search Engines (Elasticsearch, OpenSearch, Meilisearch)

- **Model:** JSON documents indexed into **inverted indexes** (term -> posting list of doc IDs + positions) on immutable Apache Lucene segments.
- **Internals:** Text analyzer pipeline (character filter -> tokenizer -> lowercase/stemming/synonyms), BM25 relevance scoring, fuzzy matching, faceted aggregations.
- **Limits:** Near-real-time (NRT) default **1s refresh interval**; weaker durability than RDBMS. **Kokhono primary System of Record hisebe use korben na.**
- **Best fit:** Full-text search, autocomplete, log analytics. Deep dive: [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch).

#### 6. Time-Series Databases (TimescaleDB, InfluxDB, Prometheus TSDB)

- **Model:** Append-only immutable points `(metric_name, tags, timestamp, value)`.
- **Internals:** Time-chunk partitioning + **delta-of-delta** timestamp encoding + **Gorilla XOR** float compression (10x–20x reduction: 16 bytes -> ~1.37 bytes/point). Retention expiry O(1) e pura chunk unlink kore, expensive `DELETE` scan chhara.
- **Best fit:** Infrastructure/APM metrics, IoT sensors, financial ticks. Deep dive: [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases).

#### Complement Specialized Stores

Ei 6 tar baireo modern stack e aro 4 ta specialized store regularly lage: [Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) (11-nines media), [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) (ClickHouse/BigQuery analytics), [Vector Databases & Semantic Search](/track-06-nosql-specialized-stores/10-vector-databases) (HNSW AI embeddings), ar [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing) (PostGIS/H3 proximity).

### 3.2 BASE vs ACID — And the Modern Spectrum

Relational databases enforce **ACID** ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)). Distributed cluster e strict ACID mane cross-node synchronous consensus (Raft/Paxos/2PC), ja latency baray ar network partition hole availability komay ([CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)).

Early NoSQL systems ei coordination tax erate **BASE** embrace korlo:

1. **Basically Available:** Partial node failure ba network partition holeo system error na diye available replica theke response dey (possibly stale).
2. **Soft State:** External write na thakleo background anti-entropy (gossip, read repair, hinted handoff) replica reconcile kore state change kore.
3. **Eventual Consistency:** Notun write thamle ekta bounded window por (healthy LAN e 5–200ms, cross-region e 1–5s) shob replica ek-i value te converge kore ([Consistency Models](/track-09-distributed-systems/03-consistency-models)).

**PACELC lens:** Partition rare; normal obosthay (Else) core trade-off holo **Latency vs Consistency**. Cross-region Raft quorum write ney 60–120ms (zero stale read); local replica async write ney 2–5ms (bounded staleness).

**2025+ Reality Check:** "SQL = ACID, NoSQL = BASE" myth ta outdated:
- DynamoDB supports `TransactWriteItems` (ACID up to 100 items) + strongly consistent reads; MongoDB supports multi-document ACID transactions; Cassandra supports quorum consistency (`R + W > N`) + Paxos LWT.
- PostgreSQL async read replicas give **eventual consistency**, ar `JSONB`, `pgvector`, `PostGIS`, `TimescaleDB` diye multi-model workload handle kore.

Tai binary "SQL vs NoSQL" bhabben na — **storage engine + coordination latency + query engine** evaluate korun.

### 3.3 Access-Pattern-First Modeling (The Mental Shift)

Relational theke NoSQL e shift korar ashol challenge syntax na — **data modeling direction**:

- **Relational (Entity-First):** Entities identify -> 3NF normalize (zero duplication) -> ad-hoc SQL `JOIN` pore jekono query solve kore.
- **NoSQL (Access-Pattern-First):** Protiti hot query, QPS, sort order, ar latency budget **age** list -> table/key design korun jate hot read **1 ta partition e 1 ta network hop e** shesh hoy -> intentionally **denormalize** to kill distributed joins.

**Keno distributed join eto costly?** 10-shard cluster e protiti shard er 95% request 10ms e shesh hoy ar 5% request 80ms ney (GC/compaction).
- Single-partition read: slow howar chance shudhu **5%**.
- 10-shard scatter-gather join: at least 1 ta shard slow howar chance `1 - 0.95^10 = 40.1%`! Tail latency dhosh name.

#### 5-Step Access-Pattern-First Checklist

1. **Enumerate Access Patterns:** List Pattern ID, Read/Write, Filter/Sort, Peak QPS, Consistency, p99 SLO.
2. **Choose High-Cardinality Partition Key:** Use `user_id` or `order_id`, never `status`, `country`, or `today_date` (avoids hot partitions).
3. **Choose Sort / Clustering Key for Ranges:** "Last 20 orders of user" -> `PK = user_id`, `SK = created_at#order_id` descending -> single contiguous disk scan.
4. **Embed vs Reference (Write Fan-Out Check):**
   - **Embed / Denormalize** immutable or rare-update fields (e.g., `title_snapshot`, `unit_price` inside an order receipt).
   - **Reference / Separate** high-churn shared fields (e.g., celebrity `follower_count` or `avatar_url` — duplicating across 10M posts causes a 10M write storm on one profile edit).
5. **Plan Async Propagation:** Mutable copies (e.g., store name in search index) must sync asynchronously via CDC or event queues, never in the synchronous API path.

### 3.4 Polyglot Persistence Architecture

**Polyglot persistence** mane ekta system e multiple specialized data stores use kora, jekhane protiti bounded context tar workload-optimal engine pay. Nicher diagram ta amader e-commerce marketplace er polyglot architecture dekhay:

```mermaid
flowchart LR
  CLIENT["Web / Mobile Clients"] --> GW["API Gateway"]

  GW --> ORD["Order Service"]
  GW --> CAT["Catalog & Search Service"]
  GW --> CART["Cart & Session Service"]
  GW --> FRAUD["Fraud Service"]

  ORD --> PG[("PostgreSQL (Orders SoR)")]
  CAT --> MONGO[("MongoDB (Catalog SoR)")]
  CAT --> ES[("Elasticsearch (Full-Text Index)")]
  CART --> KV[("DynamoDB / Redis (Cart KV)")]
  FRAUD --> NEO[("Neo4j (Risk Graph)")]

  PG -. "CDC (Debezium)" .-> KAFKA["Apache Kafka"]
  MONGO -. "Change Stream" .-> KAFKA
  KAFKA -. "async index" .-> ES
  KAFKA -. "async ingest" .-> OLAP[("ClickHouse (OLAP)")]
  KAFKA -. "async edges" .-> NEO
```

**3 Golden Rules of Polyglot Persistence:**

1. **Single System of Record (SoR) per Entity:** Protiti business entity er thik ekta authoritative DB thakbe (Orders -> PostgreSQL; Catalog -> MongoDB). Elasticsearch, ClickHouse, ar Neo4j holo **derived read models** — corrupt hole event log/SoR theke 100% rebuildable ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).
2. **Zero Application-Level Dual Writes:** Handler e direct DB + Elasticsearch write korle partial failure e silent drift hoy. Always use **CDC** or **Transactional Outbox** ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
3. **Earn Every Extra Store:** Protiti notun DB engine backup, PITR, patching, alerting, ar on-call expertise tax add kore. **PostgreSQL + Redis + S3** 90% company ke millions of users porjonto carry kore — 4th store add korun shudhu measured bottleneck proman hole.

## 4. Practical Examples (Code / SQL / Config)

<DatabasePickerWizard />

### 4.1 Workload-Driven Database Selector (TypeScript)

Design review te gut feeling bad diye concrete NFR threshold evaluate korar ekta typed TypeScript selector. Eta QPS, latency SLO, consistency, relationship depth, ar team size check kore recommendation + over-engineering warning dey.

```ts
// db-selector.ts — deterministic database recommendation from concrete workload metrics.
// Run: npx tsx db-selector.ts

type WorkloadKind = 'oltp' | 'olap' | 'search' | 'blob' | 'vector';
type ConsistencyNeed = 'strong_acid' | 'tunable_quorum' | 'eventual';

interface WorkloadProfile {
  serviceName: string;
  kind: WorkloadKind;
  peakWriteQps: number;
  peakReadQps: number;
  p99ReadLatencyMs: number;
  consistency: ConsistencyNeed;
  needsAdHocJoins: boolean;
  maxHops: number;
  isTimeSeries: boolean;
  isPolymorphicSchema: boolean;
  multiRegionActiveActive: boolean;
  teamSize: number;
}

interface Recommendation {
  primaryStore: string;
  companions: string[];
  reason: string;
  warnings: string[];
}

const PG_SINGLE_PRIMARY_WRITE_CEILING = 30_000;
const WIDE_COLUMN_WRITE_THRESHOLD = 100_000;

function recommendDatabase(p: WorkloadProfile): Recommendation {
  if (p.peakWriteQps < 0 || p.peakReadQps < 0) {
    throw new Error(`Negative QPS is invalid for ${p.serviceName}`);
  }

  const companions: string[] = [];
  const warnings: string[] = [];

  // 1. Non-OLTP workloads map directly to specialized storage engines
  const specializedMap: Record<Exclude<WorkloadKind, 'oltp'>, Recommendation> = {
    olap: {
      primaryStore: 'Columnar OLAP (ClickHouse / BigQuery)',
      companions: ['Object Storage (S3 Parquet)'],
      reason: 'Columnar compression and vectorized scans outperform row stores on BI aggregations.',
      warnings: ['Ingest via async CDC/Kafka; keep analytical scans off the OLTP primary.'],
    },
    search: {
      primaryStore: 'Search Engine (Elasticsearch / OpenSearch)',
      companions: ['PostgreSQL (Authoritative SoR)'],
      reason: 'Inverted index with BM25 supports typo tolerance, stemming, and faceted filters.',
      warnings: ['Never use as primary SoR; sync asynchronously via CDC.'],
    },
    blob: {
      primaryStore: 'Object Storage (Amazon S3 / GCS)',
      companions: ['CDN', 'PostgreSQL (metadata pointer)'],
      reason: 'Cheap, 11-nines durable storage for large immutable binary media.',
      warnings: ['Use presigned URLs so uploads bypass API server memory.'],
    },
    vector: {
      primaryStore: p.peakReadQps < 2_000 ? 'PostgreSQL + pgvector' : 'Dedicated Vector DB (Qdrant)',
      companions: ['PostgreSQL (document metadata)'],
      reason: 'HNSW approximate nearest neighbor index avoids full-table vector distance scans.',
      warnings: ['Keep vectors in pgvector under ~5M embeddings before introducing new infra.'],
    },
  };
  if (p.kind !== 'oltp') return specializedMap[p.kind];

  // 2. Specialized OLTP shapes
  if (p.isTimeSeries) {
    return {
      primaryStore: 'Time-Series DB (TimescaleDB / Prometheus TSDB)',
      companions: ['Object Storage (downsampled archive)'],
      reason: 'Time-chunk partitioning and Gorilla compression cut metric storage 10x-20x.',
      warnings: ['Bound tag cardinality (never put user_id or request_id in metric labels).'],
    };
  }
  if (p.maxHops >= 3) {
    return {
      primaryStore: 'Graph DB (Neo4j / Amazon Neptune)',
      companions: ['PostgreSQL (Transactional SoR)'],
      reason: `${p.maxHops}-hop traversals need index-free adjacency to avoid SQL self-join blowups.`,
      warnings: ['Project edges asynchronously via CDC rather than dual-writing from API handlers.'],
    };
  }

  // 3. Relational / ACID branch
  if (p.consistency === 'strong_acid' || p.needsAdHocJoins) {
    if (p.peakWriteQps > PG_SINGLE_PRIMARY_WRITE_CEILING || p.multiRegionActiveActive) {
      return {
        primaryStore: 'Distributed SQL (CockroachDB / Spanner)',
        companions: ['Redis (hot cache)'],
        reason: 'Horizontal ACID writes or active-active multi-region exceed a single primary.',
        warnings: ['Budget 20-80ms write latency for cross-AZ/region Raft consensus.'],
      };
    }
    if (p.peakReadQps > 15_000 || p.p99ReadLatencyMs <= 10) companions.push('Redis (read cache)');
    return {
      primaryStore: 'Relational DB (PostgreSQL 16)',
      companions,
      reason: p.isPolymorphicSchema
        ? 'PostgreSQL handles ACID + joins; use JSONB with GIN index for polymorphic attributes.'
        : 'PostgreSQL handles strong ACID, ad-hoc joins, and up to ~30k write QPS cleanly.',
      warnings,
    };
  }

  // 4. Known access-pattern NoSQL OLTP branch
  if (p.peakWriteQps >= WIDE_COLUMN_WRITE_THRESHOLD) {
    if (p.teamSize < 6) warnings.push('Small team: prefer managed DynamoDB or ScyllaDB Cloud over self-hosted Cassandra.');
    return {
      primaryStore: 'Wide-Column Store (Cassandra / ScyllaDB)',
      companions,
      reason: `${p.peakWriteQps} write QPS suits LSM-tree masterless linear write scaling.`,
      warnings,
    };
  }
  if (p.isPolymorphicSchema) {
    return {
      primaryStore: 'Document DB (MongoDB)',
      companions: ['OpenSearch (if full-text needed)'],
      reason: 'Evolving nested aggregates map naturally to validated JSON/BSON documents.',
      warnings: ['Prevent unbounded embedded arrays to stay well below the 16 MB document cap.'],
    };
  }
  return {
    primaryStore: 'Key-Value Store (DynamoDB / Redis)',
    companions,
    reason: 'Fixed key-lookup access patterns with sub-10ms latency fit partitioned KV stores.',
    warnings: ['Verify high partition-key cardinality to prevent hot partition throttling.'],
  };
}

console.log(recommendDatabase({
  serviceName: 'checkout-orders', kind: 'oltp', peakWriteQps: 4_500, peakReadQps: 22_000,
  p99ReadLatencyMs: 20, consistency: 'strong_acid', needsAdHocJoins: true, maxHops: 2,
  isTimeSeries: false, isPolymorphicSchema: true, multiRegionActiveActive: false, teamSize: 6,
}));
// => primaryStore: 'Relational DB (PostgreSQL 16)', companions: ['Redis (read cache)']
```

Lokkho korun: `checkout-orders` e polymorphic schema thaka shotteo 4,500 write QPS ar strong ACID er karone engine ta PostgreSQL + `JSONB` + Redis recommend korlo — day-one e unnecessary MongoDB avoid holo.

### 4.2 Entity-First (PostgreSQL Hybrid) vs Access-Pattern-First (NoSQL Item)

Ek-i e-commerce order data dui model e kivabe thake dekhi. Prothome PostgreSQL 16 normalized schema + `JSONB` hybrid product attributes:

```sql
-- postgres-hybrid-schema.sql — Relational integrity + JSONB for category-specific attributes
CREATE TABLE products (
  product_id  UUID PRIMARY KEY,
  sku         TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  attributes  JSONB NOT NULL DEFAULT '{}'::jsonb, -- RAM/5G for phones, size/fabric for shirts
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- GIN index accelerates containment queries: WHERE attributes @> '{"brand":"Samsung","ram_gb":12}'
CREATE INDEX idx_products_attrs_gin ON products USING GIN (attributes jsonb_path_ops);

CREATE TABLE orders (
  order_id    UUID PRIMARY KEY,
  user_id     UUID NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('PENDING', 'PAID', 'SHIPPED', 'CANCELLED')),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_items (
  order_id         UUID NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  product_id       UUID NOT NULL REFERENCES products(product_id),
  title_snapshot   TEXT NOT NULL, -- Immutable purchase-time snapshot
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  quantity         INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

-- Serves hot query: "User's 20 most recent orders"
CREATE INDEX idx_orders_user_recent ON orders (user_id, created_at DESC);
```

Ebar dekhi **Access-Pattern-First NoSQL model** (DynamoDB / Document item) jekhane hot pattern `AP-1` holo: "Fetch user's 20 most recent orders with line items in ONE single-partition read, p99 under 8ms":

```json
{
  "PK": "USER#9f31c2e0-7c1b-4c3f-a8c1-112233445566",
  "SK": "ORDER#2026-12-19T10:15:30Z#ord_01JFX9K2M",
  "orderId": "ord_01JFX9K2M",
  "status": "PAID",
  "totalCents": 45900,
  "currency": "BDT",
  "items": [
    {
      "productId": "prod_8812",
      "titleSnapshot": "Mechanical Keyboard 75%",
      "unitPriceCents": 35900,
      "quantity": 1
    },
    {
      "productId": "prod_4409",
      "titleSnapshot": "USB-C Braided Cable 2m",
      "unitPriceCents": 5000,
      "quantity": 2
    }
  ],
  "schemaVersion": 2
}
```

**Trade-off ta clear:** PostgreSQL model e finance team ad-hoc SQL `JOIN` diye jekono quarterly category report 5 minute e ber korte parbe, ar `JSONB + GIN` polymorphic product attribute solve kore diyeche. Onno dike NoSQL pre-joined item ta `Query(PK = USER#..., Limit = 20)` diye **1 ta shard read e 5ms er niche** pura Order History page dey — kintu ad-hoc analytics er jonno stream kore OLAP warehouse e pathate hobe.

### 4.3 CDC-Ready Polyglot Core Stack (Docker Compose)

Local development e polyglot persistence test korar jonno ekta clean 3-store Compose stack: PostgreSQL (`wal_level=logical` enabled for Debezium CDC), Redis KV (memory-capped), ar OpenSearch (JVM heap-capped).

```yaml
# docker-compose.polyglot.yml — PostgreSQL (SoR) + Redis (Cart KV) + OpenSearch (Search Index)
services:
  postgres-sor:
    image: postgres:16-alpine
    command:
      - "postgres"
      - "-c"
      - "wal_level=logical"       # Enables CDC streaming to search/OLAP without dual writes
      - "-c"
      - "max_replication_slots=4"
    environment:
      POSTGRES_USER: commerce
      POSTGRES_PASSWORD: local_dev_only
      POSTGRES_DB: commerce_sor
    ports:
      - "127.0.0.1:5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U commerce -d commerce_sor"]
      interval: 5s
      retries: 10
    volumes:
      - pg_sor_data:/var/lib/postgresql/data

  redis-cart-kv:
    image: redis:7.4-alpine
    command: ["redis-server", "--maxmemory", "512mb", "--maxmemory-policy", "volatile-lru", "--appendonly", "yes"]
    ports:
      - "127.0.0.1:6379:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      retries: 10

  opensearch-index:
    image: opensearchproject/opensearch:2.17.1
    environment:
      - discovery.type=single-node
      - DISABLE_SECURITY_PLUGIN=true # Local only; enable TLS + RBAC in production
      - OPENSEARCH_JAVA_OPTS=-Xms512m -Xmx512m
    ports:
      - "127.0.0.1:9200:9200"
    healthcheck:
      test: ["CMD-SHELL", "curl -sf http://localhost:9200/_cluster/health || exit 1"]
      interval: 10s
      retries: 12

volumes:
  pg_sor_data:
```

Ekhane 3 ta production habit embedded ache: `wal_level=logical` CDC pipeline ready rakhe, shob port `127.0.0.1` e bound, ar Redis/OpenSearch er memory explicitly capped jate ekta store OOM hoye baki host ke down na kore.

## 5. System Designer's Trade-offs

Database choice ekta "one-way door" decision — migration expensive ar risky. Sob major category er side-by-side matrix:

| Category | Data Model | Scaling Pattern | Consistency Default | Query Flexibility | Typical p99 | Representative Engines |
|---|---|---|---|---|---|---|
| Relational (RDBMS) | Normalized tables + rows | Vertical, read replicas, manual sharding | Strong ACID | Very high (ad-hoc SQL joins) | 2–20ms | PostgreSQL, MySQL |
| Distributed SQL | Relational over distributed KV | Horizontal (auto-sharded Raft) | Strong ACID (serializable/snapshot) | High (higher cross-shard join cost) | 15–80ms | CockroachDB, TiDB, Spanner |
| Key-Value | Key to value / composite key | Horizontal (hash partitioning) | Tunable (eventual or strong per key) | Low (key + sort range only) | 0.5–8ms | DynamoDB, Redis, RocksDB |
| Document | Nested JSON / BSON aggregates | Horizontal (sharded collections) | Single-doc atomic, optional multi-doc ACID | Medium-High (nested indexes, pipelines) | 3–25ms | MongoDB, Couchbase, Firestore |
| Wide-Column | Partition key + sorted columns | Horizontal linear (masterless LSM) | Tunable quorum (`ONE`, `QUORUM`, `ALL`) | Low-Medium (partition-first only) | 2–15ms | Cassandra, ScyllaDB, Bigtable |
| Graph | Nodes, typed edges, properties | Vertical + read replicas | Strong ACID (single-leader typical) | High for multi-hop, weak for bulk scans | 5–40ms | Neo4j, Amazon Neptune |
| Search Engine | Inverted index (Lucene) | Horizontal (shards + replicas) | Eventually consistent (NRT ~1s) | Very high for text/fuzzy/facets | 10–80ms | Elasticsearch, OpenSearch |
| Time-Series | `(metric, tags, ts, value)` | Time-chunk partitioning | Append-only / eventual | High for time windows & rollups | 5–50ms | TimescaleDB, InfluxDB, Prometheus |

### When to use NoSQL & Specialized Stores

- **Proven write or storage ceiling:** Sustained writes 30k–50k QPS cross koreche ba multi-TB dataset vertical hardware budget chhariye jacche.
- **Predictable sub-10ms latency at massive scale:** Carts, sessions, rate limiters, feature flags with fixed key lookups.
- **Query shapes B-trees cannot serve efficiently:** Fuzzy full-text search (Elasticsearch), 3+ hop fraud/social traversals (Neo4j), 10x–20x compressed metrics (TSDB), HNSW AI embeddings (Vector DB).
- **Polymorphic aggregate entities:** Catalogs, CMS blocks, or webhook payloads read and written as self-contained nested trees.

### When NOT to use NoSQL (Stick to Relational / PostgreSQL)

- **Financial ledgers, billing, inventory locking:** Multi-row ACID invariants ar foreign keys mandatory hole.
- **Unknown or evolving query patterns:** Early-stage product jekhane stakeholder proti shoptaho notun filter/join chay — NoSQL e access pattern change hole table backfill korte hoy.
- **Low-to-moderate scale (under 20k write QPS, under 2 TB):** Single NVMe PostgreSQL + read replica + Redis khub kom complexity te eta handle kore.
- **Small team without specialized ops expertise:** Self-hosted Cassandra/sharded MongoDB er operational burden product delivery slow kore dey.

### Pros of NoSQL & Polyglot Persistence

- **Workload-matched speed:** Protiti query ideal storage engine (LSM, inverted index, pointer graph, Gorilla compression) peye 10x–100x faster hoy.
- **Linear horizontal write scaling:** Partition-key-driven stores node add korlei throughput scale kore.
- **Fault isolation:** Search cluster ba OLAP warehouse slow holeo checkout primary DB unaffected thake.

### Cons & Operational Costs

- **Polyglot operational tax:** Protiti notun engine mane alada backup, PITR drill, upgrade cycle, IAM policy, monitoring, ar specialist on-call skill.
- **Sync pipeline fragility:** CDC (Debezium), Kafka, schema evolution, ar drift reconciliation maintain korte hoy.
- **Rigid query evolution:** Key-value ar wide-column store e notun query shape mane notun table/GSI ar multi-TB backfill.

### Alternatives

- **PostgreSQL Multi-Model Extensions:** `JSONB` (document), `tsvector`/`pg_trgm` (basic search), `TimescaleDB` (time-series), `pgvector` (vectors up to ~5M), `PostGIS` (geo) — ekta cluster ei 5 ta workload cover hoy.
- **The Boring Trio (PostgreSQL + Redis + S3):** Proven up to millions of DAU with minimal operational surface.
- **Distributed SQL / NewSQL:** Horizontal write scale with SQL joins and ACID intact ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Dual-write drift across polyglot stores.**
  *Symptom:* Checkout e notun product price dekhay kintu search page e purono price — 3 mash por 4% catalog permanently out of sync.
  *Root cause:* API handler e direct `db.update()` er por `elastic.index()` call kora; partial failure ba retry race e duita store diverge koreche.
  *Fix:* Application dual-write bad din. Transactional Outbox ba CDC (Debezium -> Kafka -> Search consumer) use korun ar weekly drift reconciliation chalan ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

- **Modeling NoSQL like a 3NF relational schema.**
  *Symptom:* MongoDB/DynamoDB te migrate korar por API p99 25ms theke 650ms e jump koreche ar read bill 5x bere geche.
  *Root cause:* Normalized tables baniye application code e N+1 loop diye manual join kora hocche.
  *Fix:* Access-pattern-first modeling apply korun — hot read er jonno related attributes embed/co-locate korun jate 1 ta partition read e response ashe.

- **Resume-driven database sprawl (premature polyglot).**
  *Symptom:* 6 jon er team e 5 ta DB engine (Postgres, Mongo, Cassandra, Neo4j, Elasticsearch); 45% infra bill idle cluster e jay ar incident debug korte ghonta par hoy.
  *Root cause:* Actual QPS estimation chharai big-tech architecture copy kora.
  *Fix:* PostgreSQL + Redis + S3 default baseline rakhun; notun store introduce korar age measured bottleneck + managed-service TCO shoho ADR likhun.

- **Using a search engine or cache as the primary System of Record.**
  *Symptom:* Elasticsearch upgrade e shard corrupt holo ba Redis memory pressure e key evict korlo — permanent customer data harie gelo.
  *Root cause:* Derived read index ba cache e primary write persist kora hoyeche durable SoR chhara.
  *Fix:* Protiti entity er jonno thik ekta durable SoR declare korun; search ar cache ke disposable, rebuildable projection hisebe treat korun.

- **Hot partitions from low-cardinality partition keys.**
  *Symptom:* DynamoDB/Cassandra cluster average CPU 18%, kintu checkout API throttling error dicche ar p99 2s e spike korche.
  *Root cause:* `order_date` (`2026-12-19`) ba `country` partition key neyate aajker 100% write 1 ta shard e poreche.
  *Fix:* High-cardinality partition key (`order_id`, `user_id`) use korun, ba time bucket e bounded write-sharding suffix (`#0`–`#15`) add korun.

- **Unbounded denormalization causing write storms or 16 MB errors.**
  *Symptom:* Popular creator er name change e DB 4 minute freeze, ba 20,000th comment save e MongoDB 16 MB limit error.
  *Root cause:* High-churn field millions of docs e duplicate kora, ba unbounded 1-to-many list parent document e embed kora.
  *Fix:* Shudhu immutable/low-churn snapshot embed korun; unbounded child list alada partition/collection e rakhun.

### 1-Minute Cheat Sheet

- **NoSQL = "Not Only SQL":** Workload shape, access pattern, consistency, ar real QPS number dekhe pick korun — hype dekhe na.
- **Default baseline:** **PostgreSQL + Redis + S3** 90% system ke ~30k write QPS ar millions of users porjonto carry kore.
- **Core 6 taxonomy:** **Key-Value** (O(1) sub-10ms), **Document** (nested evolving aggregates), **Wide-Column** (LSM linear massive writes), **Graph** (index-free 3+ hop traversals), **Search** (inverted index + BM25), **Time-Series** (time-chunked Gorilla compression).
- **ACID vs BASE is a spectrum:** Modern NoSQL (DynamoDB, MongoDB) offers ACID transactions; PostgreSQL read replicas are eventually consistent; PACELC highlights the daily **Latency vs Consistency** trade-off.
- **Relational = Entity-First (normalize, join later); NoSQL = Access-Pattern-First (list queries first, denormalize for 1-hop reads).**
- **Embed vs Reference:** Embed immutable/low-churn data; separate high-churn or unbounded 1-to-many lists to avoid write storms and document caps.
- **Single System of Record (SoR):** Polyglot setup e protiti entity er 1 ta authoritative DB thakbe; search, cache, graph, OLAP shob rebuildable projections.
- **Sync via CDC or Transactional Outbox:** Never dual-write directly to two stores in an API handler.
- **Partition key hygiene:** High-cardinality keys distribute load evenly; low-cardinality keys (`date`, `status`) trigger hot-partition throttling.
- **Respect the Polyglot Tax:** Every extra DB engine adds backup, upgrade, security, monitoring, and on-call overhead — earn it with metrics.
