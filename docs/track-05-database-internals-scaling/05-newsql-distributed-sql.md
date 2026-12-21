---
title: "NewSQL & Distributed SQL"
description: "Spanner and TrueTime, CockroachDB/YugabyteDB/TiDB internals, Multi-Raft range sharding, distributed transaction latency, and when sharded Postgres wins."
---

# NewSQL & Distributed SQL

> Horizontal scaling chachhen kintu ACID transactions ar SQL chharte parchen na? Distributed SQL thik ei duita duniya ke ek shathe jora dey — kintu tar latency ar complexity price tao kom na. Ei module e amra Spanner, CockroachDB, YugabyteDB, ar TiDB er bhitore dhuke dekhbo egulo kivabe kaaj kore ar kokhon plain Postgres ba sharded Postgres-i bhalo choice.

**Prerequisites:** [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Replication](/track-05-database-internals-scaling/02-replication) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)

## 1. Core Intuition & Problem Statement

Dhorun apnar fintech payment platform ta Bangladesh, Singapore, ar Europe e expand korche. Shurute ekta boro PostgreSQL primary server ar duita read replica diye shob smoothly cholchilo. Kintu 2 bochor por teen ta barrier apnar shamne eshe daralo:

1. **Single-writer ceiling:** Apnar peak write traffic 25,000 TPS (transactions per second) chharai gese. Read replica diye read scale kora jay, kintu shob write ekta primary node ei jete hoy. Hardware upgrade kore 128 vCPU te utheo disk WAL fsync ar lock contention e CPU 95% e aatke ache.
2. **Manual sharding er nightmare:** Apni bhablen PostgreSQL ke 16 ta shard e bhag korben ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)). Kintu User A (Shard 3) theke User B (Shard 11) e taka transfer korte gele atomic ACID transaction ar kaj kore na — apnake application code e Two-Phase Commit ba Saga likhte hocche. Tar upor Shard 3 bhorti hoye gele live traffic er majhe resharding kora mane high-risk surgery.
3. **Regional outage ar zero data loss:** Asynchronous cross-region replica te Singapore region down hole last 500ms er committed payment harai jete pare (non-zero RPO). Ar synchronous cross-region single-leader Postgres e primary down hole manual failover e 30–90 second downtime pore.

Ek dekhaay mone hote pare: "Tahole NoSQL (Cassandra ba DynamoDB) niye nei!" Kintu NoSQL e apni horizontal scaling ar multi-region availability paben thik-i, kintu badle apnake chharte hobe arbitrary multi-row ACID transactions, foreign keys, secondary indexes with strong consistency, ar ad-hoc SQL joins ([The NoSQL Landscape](/track-06-nosql-specialized-stores/01-nosql-landscape)). Ledger system e eventual consistency mane double-spend bug ar accounting mismatch.

Ei "SQL + ACID vs Horizontal Scale + Survivability" dilemma solve korar jonno-i **NewSQL** (ajker dine ja beshi porichito **Distributed SQL** name) er jonmo.

Ekta simple analogy bhabun:

- **Single-node PostgreSQL** holo ekta central bank er ekmatro main branch. Shob hisab 100% accurate ar super fast, kintu ekta building e 1 lakh customer ek shathe dhukte pare na, ar oi building e agun lagle puro bank bondho.
- **Eventually Consistent NoSQL** holo shara deshe 100 ta branch khola jekhane protiti branch nijer khata te taka likhe rakhe ar raate phone kore hisab melay. Speed bishal, kintu same customer dui branch theke ek shathe balance er cheye beshi taka tule nite pare.
- **Distributed SQL** holo 100 ta branch er ekta network jekhane protiti ledger entry real-time consensus (voting) kore commit hoy. Kono ekta branch ba puro ekta shohor offline holeo onno branch gulo zero data loss e kaaj chalay, ar client dekhe jeno shob ekta single giant PostgreSQL database!

Real world e Google er global ad-serving ar Cloud infrastructure (Google Spanner), DoorDash, Netflix, Shopify er critical metadata, ar global fintech ledger system gulo Distributed SQL use kore. Kintu ekta kotha agei mone rakhun: Distributed SQL kono magic bullet na — speed of light (network RTT) kono algorithm break korte pare na.

## 2. Architecture & Visual Diagram

Distributed SQL database gulor design e ekta common layered blueprint dekha jay. Client kono specific shard chine na; shey jekono node e standard SQL query pathay, ar database er bhitore distributed layers automatically routing, consensus, ar storage handle kore.

```mermaid
flowchart TB
  CLIENT["App Servers (Standard SQL Driver)"] --> LB["L4 Load Balancer"]
  LB --> SQL1["Node 1: SQL Gateway"]
  LB --> SQL2["Node 2: SQL Gateway"]
  LB --> SQL3["Node 3: SQL Gateway"]

  subgraph N1["AZ-1 (Node 1)"]
    SQL1 --> TX1["Transaction & Routing Layer"]
    TX1 --> R1A["Range 1 (Raft Leader / Leaseholder)"]
    TX1 --> R2A["Range 2 (Raft Follower)"]
    R1A --> LSM1[("LSM Storage Engine (Pebble / RocksDB)")]
    R2A --> LSM1
  end

  subgraph N2["AZ-2 (Node 2)"]
    SQL2 --> TX2["Transaction & Routing Layer"]
    TX2 --> R1B["Range 1 (Raft Follower)"]
    TX2 --> R2B["Range 2 (Raft Leader / Leaseholder)"]
    R1B --> LSM2[("LSM Storage Engine (Pebble / RocksDB)")]
    R2B --> LSM2
  end

  subgraph N3["AZ-3 (Node 3)"]
    SQL3 --> TX3["Transaction & Routing Layer"]
    TX3 --> R1C["Range 1 (Raft Follower)"]
    TX3 --> R2C["Range 2 (Raft Follower)"]
    R1C --> LSM3[("LSM Storage Engine (Pebble / RocksDB)")]
    R2C --> LSM3
  end

  R1A -. "Raft AppendEntries" .-> R1B
  R1A -. "Raft AppendEntries" .-> R1C
  R2B -. "Raft AppendEntries" .-> R2A
  R2B -. "Raft AppendEntries" .-> R2C
```

**Diagram walkthrough:**

- **Stateless SQL Gateway:** Client jekono node er sathe connect korte pare (shared-nothing symmetric architecture, jemon CockroachDB ba YugabyteDB). SQL layer query parse kore, plan banay, ar relational table operations ke sorted key-value operations e translate kore.
- **Transaction & Routing Layer:** Ei layer metadata cache dekhe bujhe kon key kon Range (ba Tablet) e ache, distributed transaction coordinate kore, ar multi-range writes er atomicity ensure kore.
- **Multi-Raft Replication Layer:** Puro database er data chhoto chhoto contiguous range e bhag kora (Range 1, Range 2). Protiti range er nijer ekta independent Raft group ache — ekhane Replication Factor = 3, tai 3 ta alada Availability Zone e 3 ta replica thake. Range 1 er Leader Node 1 e, abar Range 2 er Leader Node 2 e — mane shob node-i parallel e writes serve korte pare.
- **Local LSM Storage Engine:** Raft quorum confirm hole protiti replica data ta local disk e ekta LSM-tree engine (RocksDB ba Pebble) e MVCC timestamp shoho write kore ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

## 3. Deep Dive & Working Mechanism

### 3.1 Google Spanner and TrueTime

2012 shale Google er Spanner paper database engineering er itihash bodle dey. Tar age shobai bhabto globally distributed database e **external consistency** (strict serializability — mane real-world wall-clock order e transactions serialize howa) shombhob na, karon distributed server gulor clock kokhono 100% synchronized thake na ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).

NTP (Network Time Protocol) diye clock sync korle network jitter er karone dui server er clock er moddhe 100ms–250ms porjonto drift thakte pare. Jodi Transaction `T1` US-East e 12:00:00.100 e commit kore, ar tar 20ms por Transaction `T2` Europe e shuru hoy kintu Europe er clock 80ms pichone thakar karone `T2` er timestamp hoy 12:00:00.040 — tahole database bhabbe `T2` age ghoteche! Ete causal order bhenge jay.

Spanner ei problem solve korlo **TrueTime** diye:

1. **Specialized Hardware:** Google protiti datacenter e **GPS receivers** ar **atomic clocks** (rubidium/cesium oscillators) install koreche. Dui dhoroner clock er failure mode alada (GPS antenna jam hote pare, atomic clock dhire dhire drift kore), tai duita cross-check kore tight bound rakha jay.
2. **Bounded Uncertainty API:** TrueTime ekta exact timestamp dey na — ekta interval dey:
   - `TT.now()` returns `[earliest, latest]`, jekhane true physical time guaranteed ei range er bhitore ache.
   - Uncertainty half-width holo `ε = (latest - earliest) / 2`. Google er production datacenters e `ε` typically **1ms theke 7ms** (average ~4ms).
3. **Commit Wait Protocol:**
   - Jokhon transaction `T1` commit korte chay, coordinator ekta commit timestamp choose kore: `s = TT.now().latest`.
   - Coordinator `T1` er Paxos quorum write complete kore, **kintu client ke success return korar age wait kore** jotokkhon na `TT.after(s)` true hoy (mane `TT.now().earliest > s`).
   - Ei wait time maximum `2ε` (average ~7–8ms).
   - **Result:** Jokhon `T1` client ke "Committed" return kore, tokhon physical time guaranteed `s` chharai gese. Tai er pore prithibir jekono prante jodi `T2` shuru hoy, `T2` er `TT.now().latest` guaranteed `s` er cheye boro hobe (`s2 > s1`).

Ei Commit Wait er magic bonus holo **Lock-Free Consistent Reads**: jekono replica te kono lock chharai ar Paxos leader ke jiggesh na korei apni past timestamp e (ba safe-time check kore current timestamp e) 100% globally consistent snapshot read korte parben!

### 3.2 CockroachDB vs YugabyteDB vs TiDB Architecture

Google Spanner proprietary (Google Cloud Spanner hisebe available, kintu open-source na ar TrueTime hardware shobar kache nai). Tai open-source ecosystem e teen ta major Distributed SQL architecture toiri hoyeche — protiti alada engineering trade-off niye:

#### 1. CockroachDB (Symmetric Shared-Nothing + HLC)
- **Single Go Binary:** Shob node identical. Kono separate metadata server ba coordinator cluster nai — deployment ar operations khub clean.
- **Storage & Sharding:** Sorted monolithic KV space, **Pebble** (Go-based LSM-tree) er upor built. Data **512MB ranges** e split hoy, Multi-Raft diye replicated.
- **SQL Layer:** PostgreSQL wire protocol compatible (`pg` driver, Prisma, Hibernate cholbe), kintu SQL parser ar optimizer Go te scratch theke likha — tai Postgres er sob extension (jemon PostGIS er kichu part, PL/pgSQL stored procedures, triggers) full parity dey na.
- **Time Ordering (HLC without Atomic Clocks):** TrueTime charai CockroachDB **Hybrid Logical Clocks (HLC)** use kore standard NTP/PTP er upor (default max clock offset `500ms`, production e `250ms` recommended). Commit wait korar bodole CockroachDB **uncertainty restart** use kore: kono read transaction jodi tar `[read_ts, read_ts + max_offset]` window er bhitore onno kono newer value dekhe, shey timestamp bump kore transaction retry kore (read refresh). Default isolation holo **Serializable**.

#### 2. YugabyteDB (PostgreSQL Query Layer + DocDB)
- **Two-Layer Design:**
  - **YSQL (Upper Layer):** YugabyteDB ashol **PostgreSQL C codebase** ke fork kore query parser, planner, ar executor hisebe reuse koreche. Er fole PostgreSQL compatibility onno shobar cheye beshi — triggers, stored procedures, foreign keys, views, partial indexes, ar row-level security natively kaaj kore.
  - **DocDB (Lower Layer):** C++ e likha distributed transactional document/KV store, RocksDB + Raft er upor built.
- **Sharding:** Default e **hash sharding** (tablets) use kore jate sequential primary keys hotspot na banay; range sharding opt-in hisebe available.
- **Isolation & Concurrency:** Serializable, Snapshot (Repeatable Read), ar PostgreSQL-style **Read Committed** support kore. YugabyteDB er **Wait-on-Conflict** mechanism conflicting transactions ke abort na kore queue e wait koray — ete contention e `40001` retry storm onek kome.

#### 3. TiDB (Disaggregated Compute, Storage & TSO)
- **Three-Tier Disaggregated Architecture:**
  - **TiDB Server (Compute):** Stateless MySQL 8.0-compatible SQL layer (Go te likha). Compute bottleneck hole storage touch na korei shudhu TiDB nodes scale out kora jay.
  - **TiKV (Row Storage):** Rust e likha distributed transactional KV store (RocksDB + Multi-Raft, **96MB Regions**).
  - **PD — Placement Driver (Brain & Clock):** 3-node Raft-backed control plane. PD shudhu Region placement manage kore na — eta **TSO (Timestamp Oracle)** hisebe kaaj kore. Protiti transaction start ar commit e TiDB PD theke ekta globally monotonic timestamp batch fetch kore (single datacenter e ~0.5ms).
- **HTAP with TiFlash:** TiKV er Raft group e **TiFlash** (columnar storage engine) ke Raft Learner hisebe add kora jay. OLTP writes real-time TiFlash e replicate hoy, tai complex analytical queries TiFlash e chole OLTP latency disturb na korei ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).
- **Trade-off:** TSO single-region e clock-skew uncertainty problem puro puri eliminate kore, kintu multi-region active-active write deployment e PD TSO ekta cross-region latency bottleneck hote pare (jodio TiDB Global/Local TSO diye mitigate kore).

### 3.3 Range-Based Sharding with Multi-Raft

Single Raft group e ekta cluster chalale pura database er shob write ekta leader node diye jabe — tahole horizontal write scaling hobena. Tai Distributed SQL **Multi-Raft** use kore:

1. **Logical-to-KV Mapping:** Protiti SQL table ar index ke sorted byte-array keys e convert kora hoy:
   - Row key: `/TableID/PrimaryIndexID/PrimaryKeyValue/ColumnFamily -> EncodedValues @ MVCC_Timestamp`
   - Secondary index key: `/TableID/SecondaryIndexID/IndexedValue/PrimaryKeyValue -> NULL @ MVCC_Timestamp`
   - Ei MVCC suffix er karone old versions overwrite hoy na; read transactions lock chharai purono snapshot porte pare ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
2. **Dynamic Splitting & Merging:**
   - Notun table ekta single range diye shuru hoy. Data barte barte range ta 512MB (CockroachDB) ba 96MB (TiKV) cross korle database background e range ta duita contiguous half e split kore dey — application er zero awareness lagbe.
   - **Load-based splitting:** Range ta 512MB na holeo jodi tar QPS threshold (jemon 2,500 QPS) cross kore, modern Distributed SQL automatically hot range ta split kore alada node e shift kore dey.
3. **Leaseholder & Quorum Writes:**
   - Protiti range er ekta **Raft Leader** (CockroachDB e **Range Leaseholder**) thake.
   - **Reads:** Leaseholder er kache time-bounded lease (typically 9 seconds, heartbeat e renewed) thake. Tai strongly consistent read serve korte leaseholder ke Raft followers der jiggesh korte hoy na — local LSM engine theke direct read kore (~1ms).
   - **Writes:** Write always leaseholder e jay. Leaseholder Raft log entry local disk e likhe ar followers der kache `AppendEntries` pathay. Majority (`N/2 + 1`, mane RF=3 e 2 jon, RF=5 e 3 jon) `fsync` confirm korlei write committed!
4. **Automatic Self-Healing:** Kono ekta node (ba puro ekta AZ) mara gele, 5 minute (configurable) por cluster bujhe node ta down. Automatically surviving nodes e lost replicas er snapshot copy kore RF=3 restore kore ney — DBA ke raat 3 tay uthe failover korte hoy na.

### 3.4 Distributed Transactions & Latency Costs

Single range er bhitore write kora shohoj — ekta Raft round-trip ei atomic. Kintu jokhon ekta SQL transaction duita alada range modify kore (jemon `accounts` table e User A er row Range 1 e ar User B er row Range 2 e), tokhon **Distributed Atomic Commit** dorkar hoy ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

Classic **Two-Phase Commit (2PC)** e 2 ta sequential consensus round-trip lage:
1. Phase 1 (Prepare): Coordinator Range 1 ar Range 2 e provisional **Write Intents** (locked uncommitted rows) Raft quorum e commit kore.
2. Phase 2 (Commit): Shob intent succeed hole Coordinator ekta dedicated **Transaction Record** ke `COMMITTED` state e Raft quorum e commit kore, tarpor client ke ACK dey, ar background e intents gulo clean up kore.

**CockroachDB er Parallel Commits Optimization:**
2 ta sequential consensus RTT multi-region deployment e fatal (e.g., 2 × 40ms = 80ms per commit). Tai CockroachDB **Parallel Commits** invent koreche: Coordinator write intents pathanor **same moment e** Transaction Record ta `STAGING` state e likhe (shob intent key er list shoho). Duita operation parallel e ekta consensus RTT te complete holei Coordinator client ke immediately "Committed" bole dey! Pore background e `STAGING` record ke `COMMITTED` e flip kore. Jodi crash hoy, recovery process `STAGING` record dekhe shob intent exist kore kina check kore decide kore transaction ta committed naki aborted.

```mermaid
sequenceDiagram
  participant App as App Server
  participant Coord as Gateway / Txn Coordinator
  participant R1 as Range 1 Leaseholder (User A)
  participant R2 as Range 2 Leaseholder (User B)
  participant TxnRec as Txn Record Range

  App->>Coord: BEGIN and UPDATE A and UPDATE B and COMMIT
  par Write Intents and Stage Txn Record (1 Consensus RTT)
    Coord->>R1: Write Intent (-1000 BDT) + Raft Quorum
    Coord->>R2: Write Intent (+1000 BDT) + Raft Quorum
    Coord->>TxnRec: Write STAGING Record (intent keys) + Raft Quorum
  end
  R1-->>Coord: Intent Persisted
  R2-->>Coord: Intent Persisted
  TxnRec-->>Coord: STAGING Persisted
  Coord-->>App: COMMIT OK (Client Unblocked)
  Coord--)TxnRec: Async Mark COMMITTED
  Coord--)R1: Async Resolve Intent
  Coord--)R2: Async Resolve Intent
```

**Latency Math — Speed of Light er Reality:**

Fiber optic cable e light er speed vacuum er cheye ~31% kom (~200 km per millisecond, mane round-trip e ~100 km/ms + router switching overhead). Ei physics er jonno commit latency topology onujayi drastically change hoy:

| Deployment Topology | Inter-Replica RTT | Consensus Writes (Parallel Commit) | 3-Statement Interactive Txn |
|---|---|---|---|
| Single PostgreSQL (local NVMe WAL) | 0 ms (local) | 0.3–1 ms | 1–3 ms |
| Distributed SQL — Single Region, 3 AZs | 1–2 ms | 3–8 ms | 10–25 ms |
| Distributed SQL — Regional (e.g., Singapore + Jakarta + Mumbai) | 35–65 ms | 40–75 ms | 150–300 ms |
| Distributed SQL — Global (US-East + EU-West + AP-South) | 80–160 ms | 90–180 ms | 350–700 ms |

Dekhen last row ta: ekta global Raft quorum commit e minimum 90–180ms lagbei — kono hardware upgrade kore eta 5ms banano jabe na! Ei karonei production multi-region Distributed SQL e dui ta pattern mandatory:

1. **Data Domiciling / Regional-by-Row:** User er home region e tar row er leaseholder ar voting replicas pin kore rakha (jemon EU user er Raft quorum shudhu Frankfurt er 3 ta AZ te), jate 95% writes local region ei 5ms e commit hoy, ar cross-region quorum shudhu truly global tables er jonno thake.
2. **Bounded Stale / Follower Reads:** Read-heavy queries (jemon product catalog, user profile) jekhane 5 second er staleness acceptable, shekhane `AS OF SYSTEM TIME follower_read_timestamp()` use kore nearest non-voting replica theke 1–2ms e read kora.

### 3.5 When PostgreSQL + Sharding Is Still Better

Distributed SQL er marketing pitch shune onek engineering team prematurely CockroachDB ba YugabyteDB te migrate kore, ar 6 mash por latency ar cloud bill dekhe pichone fire ashe. Senior architect hisebe apnake brutally honest thakte hobe:

- **95% workload single PostgreSQL primary tei fit kore:** Modern cloud VM (`r7i.16xlarge` ba `m7i.24xlarge`, 64–96 vCPU, 512GB RAM, provisioned NVMe IOPS) e properly tuned PostgreSQL + PgBouncer ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)) + Read Replicas + declarative table partitioning effortlessly **50,000+ reads/sec, 10,000–20,000 writes/sec, ar 5–15 TB data** handle korte pare — sub-millisecond local commit latency te!
- **Natural Tenant Isolation thakle Sharded Postgres (Citus / App Sharding) jite:** B2B SaaS app e 99% queries ekta single `tenant_id` er bhitore thake (cross-tenant ACID join lage na). Ekhane Citus ba application-level sharded PostgreSQL dile protiti shard er write latency 1ms er niche thake (kono Raft network round-trip nai), ar apni 100% native PostgreSQL extensions (`pgvector`, `PostGIS`, `pg_trgm`) paben.
- **Storage & Compute Tax:** Distributed SQL e RF=3 mane protiti byte 3 bar store hoy + Raft heartbeat CPU + LSM compaction I/O + distributed query serialization overhead. Same throughput serve korte Distributed SQL cluster e typically **2x–3.5x beshi compute ar storage cost** pore single/sharded Postgres er tulonay.
- **Query Optimizer Maturity:** 6–10 table complex relational join, correlated subqueries, ar CTEs PostgreSQL er 35-bochor mature cost-based optimizer e 10ms e chole; Distributed SQL e range-to-range data shuffle hoye same query 400ms nite pare.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Multi-Region Geo-Partitioned Schema & Stale Follower Reads (SQL)

Nicher SQL ta CockroachDB (PostgreSQL-compatible syntax) er jonno production-ready multi-region payment ledger schema. Lokkho korun kivabe `UUID` primary key hotspot prevent kore, `REGIONAL BY ROW` user er local region e write latency 150ms theke 6ms e namiye ane, ar hash-sharded secondary index monotonically increasing `created_at` column ke hot range howa theke bachay.

```sql
-- Configure multi-region database with regional survivability
-- Survives an entire cloud region outage with RPO = 0
CREATE DATABASE fintech_ledger
  PRIMARY REGION "ap-southeast-1"
  REGIONS "ap-southeast-1", "eu-central-1", "us-east-1"
  SURVIVE REGION FAILURE;

USE fintech_ledger;

-- Use REGIONAL BY ROW so each customer's account lives in their home region.
-- Writes for a Singapore user stay within ap-southeast-1 (~5ms) instead of global RTT.
CREATE TABLE accounts (
  account_id UUID NOT NULL DEFAULT gen_random_uuid(),
  region crdb_internal_region NOT NULL,
  user_id UUID NOT NULL,
  currency CHAR(3) NOT NULL,
  balance_minor BIGINT NOT NULL CHECK (balance_minor >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (region, account_id)
) LOCALITY REGIONAL BY ROW AS region;

-- Hash-sharded index prevents write hotspots on monotonically increasing timestamps.
-- Without USING HASH, all new ledger entries hit the single rightmost Raft range.
CREATE TABLE ledger_entries (
  entry_id UUID NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key STRING(128) NOT NULL,
  account_id UUID NOT NULL,
  amount_minor BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id),
  UNIQUE INDEX idx_ledger_idempotency (idempotency_key),
  INDEX idx_ledger_created_sharded (created_at DESC)
    USING HASH WITH (bucket_count = 16)
);

-- Read-only dashboard query: accept ~4.8s staleness to read from the nearest
-- local follower replica (~1-2ms) instead of crossing oceans to the leaseholder.
SELECT account_id, currency, balance_minor, updated_at
FROM accounts
AS OF SYSTEM TIME follower_read_timestamp()
WHERE region = 'ap-southeast-1'
  AND account_id = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
```

**Explanation:**
- `PRIMARY KEY (region, account_id)` ar `LOCALITY REGIONAL BY ROW` er karone CockroachDB automatically `ap-southeast-1` row gulor Raft leaseholder Singapore e rakhe ar `eu-central-1` row gulor leaseholder Frankfurt e rakhe.
- `USING HASH WITH (bucket_count = 16)` index key er age ekta virtual hash prefix (0–15) jog kore, tai `created_at` timestamp sequential holeo writes 16 ta alada Raft range e shoman bhabe spread hoy.
- `AS OF SYSTEM TIME follower_read_timestamp()` read latency 80ms theke 2ms e namiye ane — read-heavy analytics ba profile screens er jonno eta game changer.

### 4.2 Production Serializable Transaction Retry Loop (TypeScript)

CockroachDB (ar Serializable mode e YugabyteDB/Spanner) jokhon optimistic contention ba HLC uncertainty detect kore, tokhon SQLSTATE **`40001`** (`serialization_failure`) error throw kore. Eta kono bug na — eta expected protocol! Application code e proper retry loop na thakle production e peak traffic e user 500 error dekhbe. Nicher TypeScript helper ta production-grade retry loop, exponential backoff with jitter, query timeout, ar idempotency guard implement kore.

```ts
// distributed-tx.ts — Serializable transaction runner with SQLSTATE 40001 retries.
import { Pool, PoolClient, DatabaseError } from 'pg';

const SERIALIZATION_FAILURE_CODE = '40001';
const MAX_RETRY_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 25;
const MAX_BACKOFF_MS = 500;
const STATEMENT_TIMEOUT_MS = 3000;

interface TransferRequest {
  readonly idempotencyKey: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amountMinor: number;
}

interface TransferResult {
  readonly status: 'COMMITTED' | 'DUPLICATE_IGNORED';
  readonly attempts: number;
}

function isRetryableError(err: unknown): boolean {
  if (!(err instanceof DatabaseError)) {
    return false;
  }
  // 40001 = serialization_failure (contention / HLC uncertainty restart)
  return err.code === SERIALIZATION_FAILURE_CODE;
}

function computeJitteredBackoffMs(attempt: number): number {
  const exponential = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt - 1));
  // Full jitter prevents synchronized retry storms across concurrent app instances
  return Math.floor(Math.random() * exponential);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runSerializableTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<{ result: T; attempts: number }> {
  let attempt = 0;

  while (attempt < MAX_RETRY_ATTEMPTS) {
    attempt += 1;
    const client = await pool.connect();

    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);

      const result = await fn(client);
      await client.query('COMMIT');
      return { result, attempts: attempt };
    } catch (err: unknown) {
      await client.query('ROLLBACK').catch(() => {
        // Ignore rollback failure on broken connections; pool will discard client
      });

      if (!isRetryableError(err) || attempt >= MAX_RETRY_ATTEMPTS) {
        throw err;
      }

      await sleep(computeJitteredBackoffMs(attempt));
    } finally {
      client.release();
    }
  }

  throw new Error('Unreachable: retry loop exited without returning or throwing');
}

export async function transferFunds(
  pool: Pool,
  req: TransferRequest
): Promise<TransferResult> {
  if (req.amountMinor <= 0) {
    throw new Error(`Invalid transfer amount: ${req.amountMinor}`);
  }
  if (req.fromAccountId === req.toAccountId) {
    throw new Error('Source and destination accounts must differ');
  }

  const { result, attempts } = await runSerializableTx(pool, async (client) => {
    // Guard against duplicate execution on ambiguous network timeout retries
    const dupCheck = await client.query<{ entry_id: string }>(
      `INSERT INTO ledger_entries (idempotency_key, account_id, amount_minor)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING entry_id`,
      [req.idempotencyKey, req.fromAccountId, -req.amountMinor]
    );

    if (dupCheck.rowCount === 0) {
      return 'DUPLICATE_IGNORED' as const;
    }

    // Lock-free atomic debit + credit in a single round-trip CTE to minimize RTTs
    const debit = await client.query<{ balance_minor: string }>(
      `UPDATE accounts
       SET balance_minor = balance_minor - $1, updated_at = now()
       WHERE account_id = $2 AND balance_minor >= $1
       RETURNING balance_minor`,
      [req.amountMinor, req.fromAccountId]
    );

    if (debit.rowCount === 0) {
      throw new Error(`Insufficient balance or missing account: ${req.fromAccountId}`);
    }

    await client.query(
      `UPDATE accounts
       SET balance_minor = balance_minor + $1, updated_at = now()
       WHERE account_id = $2`,
      [req.amountMinor, req.toAccountId]
    );

    return 'COMMITTED' as const;
  });

  return { status: result, attempts };
}
```

**Explanation:**
- Distributed SQL e retry logic ke **always idempotent** hote hoy ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)). Jodi `COMMIT` response network e drop hoy ar app retry kore, `ON CONFLICT (idempotency_key) DO NOTHING` double debit atkay.
- `computeJitteredBackoffMs` full jitter use kore jate 50 ta concurrent colliding transaction ek-i millisecond e abar collide na kore (thundering herd prevention).
- `SET LOCAL statement_timeout = '3000ms'` ensure kore kono hung distributed transaction connection pool hold kore na rakhe.

### 4.3 Multi-AZ Distributed SQL Cluster Topology (Docker Compose YAML)

Local dev ba staging e multi-AZ Raft consensus, locality tags, clock offset limits, ar memory budgeting test korar jonno nicher 3-node CockroachDB cluster config ta use kora jay. Production Kubernetes deployment e same flags (`--locality`, `--max-offset`, `--cache`, `--max-sql-memory`) StatefulSet pod spec e dewa hoy.

```yaml
# docker-compose.distributed-sql.yml
# 3-node Multi-AZ CockroachDB cluster simulating 3 availability zones (RF=3)
services:
  crdb-az1:
    image: cockroachdb/cockroach:v24.1.4
    container_name: crdb-az1
    hostname: crdb-az1
    command: >
      start
      --insecure
      --locality=region=ap-southeast-1,zone=az1
      --advertise-addr=crdb-az1:26257
      --join=crdb-az1:26257,crdb-az2:26257,crdb-az3:26257
      --max-offset=250ms
      --cache=25%
      --max-sql-memory=25%
    ports:
      - "26257:26257" # SQL client port
      - "8080:8080"   # Admin & Raft range visualization UI
    volumes:
      - crdb-az1-data:/cockroach/cockroach-data
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/health?ready=1"]
      interval: 5s
      timeout: 3s
      retries: 10

  crdb-az2:
    image: cockroachdb/cockroach:v24.1.4
    container_name: crdb-az2
    hostname: crdb-az2
    command: >
      start
      --insecure
      --locality=region=ap-southeast-1,zone=az2
      --advertise-addr=crdb-az2:26257
      --join=crdb-az1:26257,crdb-az2:26257,crdb-az3:26257
      --max-offset=250ms
      --cache=25%
      --max-sql-memory=25%
    volumes:
      - crdb-az2-data:/cockroach/cockroach-data
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/health?ready=1"]
      interval: 5s
      timeout: 3s
      retries: 10

  crdb-az3:
    image: cockroachdb/cockroach:v24.1.4
    container_name: crdb-az3
    hostname: crdb-az3
    command: >
      start
      --insecure
      --locality=region=ap-southeast-1,zone=az3
      --advertise-addr=crdb-az3:26257
      --join=crdb-az1:26257,crdb-az2:26257,crdb-az3:26257
      --max-offset=250ms
      --cache=25%
      --max-sql-memory=25%
    volumes:
      - crdb-az3-data:/cockroach/cockroach-data
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/health?ready=1"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  crdb-az1-data:
  crdb-az2-data:
  crdb-az3-data:
```

**Explanation:**
- `--locality=region=ap-southeast-1,zone=az1` Raft placement driver ke bole dey kon node kon failure domain e ache. Ete protiti range er 3 ta replica 3 ta alada zone e place hoy — ekta zone down holeo quorum (2/3) intact thake.
- `--max-offset=250ms` HLC clock-skew ceiling tighten kore (default 500ms theke komiye 250ms), jate transaction uncertainty window chhoto thake. Production e Linux host e Chrony / AWS Time Sync Service (PTP) chalate hoy jate skew 5ms er niche thake.
- `--cache=25%` ar `--max-sql-memory=25%` memory explicit cap kore jate OOM killer pod/container crash na koray. (Production e `--insecure` er bodole `--certs-dir` diye mTLS mandatory.)

## 5. System Designer's Trade-offs

Distributed SQL choose korar age protiti major option er architectural trade-off side-by-side compare kora jaruri:

| Database / Architecture | Ordering & Clock Mechanism | Default Isolation | SQL Compatibility | Typical Write Latency (3-AZ / Multi-Region) | Horizontal Write Scaling | Best-Fit Workload |
|---|---|---|---|---|---|---|
| **Single PostgreSQL + Replicas** | Local monotonic clock | Read Committed | 100% Native Postgres | 0.5–1.5 ms / N/A (async DR) | Vertical only (single writer) | 95% of OLTP apps up to ~15 TB & ~15k TPS |
| **Sharded Postgres (Citus / App)** | Per-shard local clock | Read Committed | 95–100% Postgres | 1–3 ms / N/A | Manual / tenant-key based | Multi-tenant B2B SaaS with strong tenant locality |
| **Google Cloud Spanner** | TrueTime (GPS + atomic clocks) | External Consistency (Strict Serializable) | GoogleSQL + PG Interface | 5–10 ms / 40–100 ms | Automatic (splits) | Global mission-critical ledgers, massive scale on GCP |
| **CockroachDB** | Hybrid Logical Clocks (HLC) | Serializable | Postgres wire (~85% features) | 4–10 ms / 40–120 ms | Automatic (Multi-Raft 512MB) | Multi-region cloud-agnostic OLTP, geo-partitioned compliance |
| **YugabyteDB** | HLC (NTP/PTP sync) | Snapshot / Read Committed | High Postgres (~95%, forked PG) | 4–10 ms / 40–120 ms | Automatic (Tablets + Raft) | Lifting existing Postgres apps needing HA + scale |
| **TiDB (TiKV + PD)** | Centralized PD TSO | Repeatable Read (SI) | High MySQL 8.0 (~95%) | 5–12 ms / 50–150 ms | Automatic (96MB Regions) | MySQL migrations, HTAP (OLTP + real-time analytics) |

### When to Use Distributed SQL

- **Zero-RPO Regional Survivability:** Apnar compliance ba SLA demand kore pura ekta cloud region down holeo 0 bytes data lose hobe na ar failover 10 second er moddhe automatic hobe ([High Availability & Disaster Recovery](/track-14-reliability-sre/04-high-availability-disaster-recovery)).
- **True Multi-Region Active-Active Writes + Data Residency:** GDPR/local banking laws bole EU data EU tei thakte hobe, Bangladesh/APAC data APAC ei thakte hobe, kintu global unified SQL schema ar cross-region ACID transfers dorkar ([Design a Payment System](/track-15-case-studies/10-payment-system)).
- **Outgrown Single-Writer Ceiling with Cross-Shard ACID:** Write volume 25,000+ TPS ar multi-entity transactions (e.g., global inventory, double-entry ledger, ride-matching state) shohoje single shard key te isolate kora jay na.

### When NOT to Use Distributed SQL (When Postgres + Sharding Is Still Better)

- **Early-Stage or Moderate Scale:** Traffic 10,000 TPS er niche ar data 10 TB er niche hole Distributed SQL over-engineering — managed PostgreSQL (RDS / Cloud SQL / Neon / Aurora) 3x sosta, 5x faster per query, ar operate kora 10x shohoj.
- **Sub-2ms Write Latency SLA:** High-frequency trading, real-time bidding, ba ultra-low-latency gaming state jekhane Raft network round-trip unacceptable.
- **Cleanly Shardable Multi-Tenant SaaS:** Protiti customer/tenant er data independent hole Citus ba Vitess (MySQL) ba application-level Postgres sharding Raft tax charai linear horizontal scale dey.
- **Heavy Postgres Extension Dependency:** Apnar core product jodi `PostGIS`, `pgvector`, `TimescaleDB`, ba complex `PL/pgSQL` trigger ecosystem er upor depend kore, native PostgreSQL chara migration pain bishal hobe.

### Pros

- **Transparent horizontal write scaling:** Range splitting, rebalancing, ar adding/removing nodes zero downtime e automatic hoy.
- **Strong distributed ACID:** Cross-shard transactions ar secondary indexes natively atomic — application code e fragile Saga ba manual 2PC likhte hoy na.
- **Built-in High Availability:** Multi-Raft consensus automatically split-brain prevent kore ar single-node ba AZ failure e seconds er bhitore self-heal kore ([CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)).
- **Geo-partitioning control:** SQL DDL diye row-level data residency enforce kora jay.

### Cons

- **Physics-bound write latency:** Protiti write e Raft consensus network round-trip + fsync lage (local Postgres er cheye 5x–50x higher commit latency).
- **2x–3.5x infrastructure cost:** RF=3 storage amplification, Raft gossip/heartbeat CPU, ar LSM compaction overhead cloud bill baray.
- **Serializable retry complexity:** Application layer e `40001` retry loops, short transactions, ar careful index design mandatory.
- **Weaker complex query performance:** Large distributed joins ar unindexed scans cluster-wide network traffic explode kore.

### Alternatives

- **Managed PostgreSQL + Read Replicas + Partitioning:** Default starting point for 95% of systems.
- **Citus (PostgreSQL) / Vitess (MySQL):** Best alternative when you have a clear tenant/user shard key and rarely need cross-shard ACID transactions.
- **Amazon Aurora / AlloyDB:** Decoupled distributed storage with single-writer PostgreSQL compute — gives instant failover and 128 TB storage without Multi-Raft write latency tax (though still single-writer unless using Aurora Limitless).
- **DynamoDB / Cassandra + Application Sagas:** Better when you need predictable single-digit millisecond writes at massive scale and can live without relational joins ([Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb), [Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Sequential `SERIAL` / Auto-Increment Primary Key Range Hotspot
- **Symptom:** Apni 12-node CockroachDB ba TiDB cluster spin up korlen, kintu load test e 11 ta node er CPU 5% e idle boshe ache ar shudhu 1 ta node 100% CPU te choke korche; write throughput 2,000 TPS e flatline hoye gese.
- **Root Cause:** Range-based sharding keys ke sorted order e rakhe. Sequential ID (`1, 2, 3, ...`) ba `created_at` primary key/index use korle protiti notun `INSERT` ekdom shesh (rightmost) range e giye pore — pura cluster er write traffic ekta single Raft leaseholder e concentrate hoy.
- **Fix:** Primary key hisebe random `UUIDv4` (`gen_random_uuid()`) use korun, ar sequential secondary indexes (`created_at`, `order_number`) e **hash-sharded indexes** (`USING HASH`) ba YugabyteDB er default hash sharding enable korun ([Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation)).

### Pitfall 2: Missing `40001` Serialization Retry Loop Under Contention
- **Symptom:** Load test ba flash sale er shomoy application logs e `ERROR: restart transaction: TransactionRetryWithProtoRefreshError (SQLSTATE 40001)` bhorti hoye jay, ar 8–15% user checkout e HTTP 500 error pay.
- **Root Cause:** Serializable Distributed SQL databases optimistic concurrency ar HLC uncertainty checks use kore. Dui concurrent transaction same hot row (jemon merchant wallet ba flash-sale inventory counter) touch korle ekta transaction intentionally abort hoy jate serializability intact thake.
- **Fix:** Shob write transaction ke application-level idempotent retry wrapper (exponential backoff + full jitter) e wrap korun. Hot counter rows ke sharded sub-buckets e bhag korun (e.g., 16 sub-balances summed on read), ba YugabyteDB/CockroachDB e jekhane serializability lagbe na shekhane `READ COMMITTED` evaluate korun.

### Pitfall 3: Chatty Multi-Statement Interactive Transactions Across Regions
- **Symptom:** Single-statement write latency 15ms, kintu checkout API er p99 latency 650ms chharai gese — jodio database CPU matro 20%.
- **Root Cause:** ORM (Prisma, Hibernate, TypeORM) ekta transaction er bhitore `BEGIN`, tarpor 6 ta sequential `SELECT` / `UPDATE`, tarpor `COMMIT` pathay. App server jodi leaseholder theke 40ms dure thake, tahole 8 ta sequential round-trip = 8 × 40ms = 320ms shudhu network wait, plus write locks hold hoye thakay onno transactions block hoy!
- **Fix:** Chatty queries ke **single-statement CTEs** (`WITH ... UPDATE ... INSERT ...`) ba batched statements e combine korun, transaction er bhitore kokhono external HTTP call (Stripe, email API) korben na, ar app servers ke same region e deploy korun jekhane user er data leaseholder thake.

### Pitfall 4: Clock Skew Exceeding `--max-offset` Triggers Mass Node Crash
- **Symptom:** NTP daemon misconfiguration ba VM live-migration pause er por 2 ta database node ek shathe crash kore exit hoye jay (`clock offset exceeds max-offset`), cluster quorum harai unavailable hoye pore.
- **Root Cause:** HLC-based Distributed SQL (CockroachDB, YugabyteDB) er correctness guarantee depend kore node gulor clock offset configured bound (`max-offset`, typically 250ms–500ms) er bhitore thakar upor. Kono node er clock bound exceed korle data corruption/causality violation thekate node ta **intentionally self-terminate** kore.
- **Fix:** Protiti node e redundant time sync (**Chrony** with cloud-local PTP hardware clock, jemon AWS Time Sync `169.254.169.123` ba Google Cloud metadata NTP) configure korun, ar Prometheus alert boshan jodi clock offset `50ms` cross kore (crash threshold er onek agei).

### Pitfall 5: Unindexed Scans & Multi-Range Analytical Joins on OLTP Cluster
- **Symptom:** Ekjon analyst admin dashboard e 30 diner order report open korlo, ar sathe sathe live payment API er p99 latency 12ms theke 1.8s e spike korlo.
- **Root Cause:** Distributed SQL e full-table scan ba 5-table join mane protiti node theke gigabytes of data network diye gateway node e shuffle kore memory te join kora. Ete network NIC ar LSM block cache saturate hoye OLTP traffic starve kore.
- **Fix:** Heavy reporting ar BI queries OLTP cluster e chalaben na — CDC (Change Data Capture) diye ClickHouse/BigQuery/Snowflake e stream korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)), othoba TiDB er khetre isolated **TiFlash** columnar learners use korun. Covering indexes (`STORING` / `INCLUDE`) diye index-only scans enforce korun ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).

### 1-Minute Cheat Sheet

- **Why Distributed SQL:** Gives you horizontal write scaling, automatic sharding/rebalancing, and zero-RPO regional failover **without** giving up SQL or cross-shard ACID transactions.
- **Google Spanner + TrueTime:** Uses GPS + atomic clocks to bound clock uncertainty `ε` (~1–7ms), then applies a **Commit Wait** (`2ε`) to guarantee **External Consistency (Strict Serializability)** globally.
- **Three Major Open-Source Architectures:** **CockroachDB** (symmetric Go binary + Pebble + HLC + Serializable), **YugabyteDB** (forked PostgreSQL query layer + C++ DocDB/RocksDB + HLC), **TiDB** (disaggregated MySQL compute + Rust TiKV + centralized PD TSO + TiFlash HTAP).
- **Multi-Raft Sharding:** Maps SQL tables/indexes into a sorted KV space split into ranges (96MB–512MB); each range is an independent Raft group (RF=3 or 5) with a **Leaseholder** serving fast local reads.
- **Parallel Commits:** Pipelines writing transaction intents and staging the transaction record in parallel, cutting distributed commit latency from **2 consensus RTTs down to 1 consensus RTT**.
- **Latency Reality:** Local Postgres commit ≈ 0.5–1ms; 3-AZ Distributed SQL ≈ 4–10ms; Multi-region quorum ≈ 40–150ms. Speed of light cannot be cheated.
- **Multi-Region Speedups:** Pin rows to users' home regions (`REGIONAL BY ROW`) for local writes, and use bounded stale **Follower Reads** (`AS OF SYSTEM TIME`) for local 1–2ms reads.
- **Avoid Hot Ranges:** Never use sequential `SERIAL` / auto-increment primary keys; use `UUIDv4` or hash-sharded indexes so writes spread evenly across Raft ranges.
- **Mandatory App Pattern:** Wrap all Serializable write transactions in an idempotent retry loop handling SQLSTATE `40001` with exponential backoff + full jitter, and keep transactions short (avoid chatty round-trips).
- **When Postgres Wins:** If your workload fits under ~15 TB and ~15k write TPS, requires sub-2ms writes, relies heavily on Postgres extensions, or shards cleanly by `tenant_id`, stick with Single Postgres or Sharded Postgres (Citus) — Distributed SQL adds 2x–3.5x cost and Raft latency tax.
