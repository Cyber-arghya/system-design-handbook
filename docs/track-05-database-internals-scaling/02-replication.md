---
title: "Replication"
description: "Single-leader, multi-leader, and leaderless replication, sync vs async, lag anomalies, failover, logical vs physical WAL streaming, and Postgres setup."
---

# Replication

> Ekta database machine kokhono na kokhono crash korbei — disk burn hote pare, rack er power jete pare, ba read traffic 10x bere giye CPU saturate kore dite pare. Replication holo same data ke multiple machine e copy kore rakhar engineering craft, jate system bache thake ar scale kore.

**Prerequisites:** [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e shob product catalog, user profile, ar order data ekta single PostgreSQL server e ache. Normal dine 800 reads/sec ar 80 writes/sec — server ta 30% CPU te aramse chole. Ebar Eid campaign er raate dui ta ghotona ekshathe ghotte pare:

1. **Read storm:** Campaign banner live howar 5 minute er moddhe product listing read traffic 800/sec theke 14,000/sec e jump kore. Single database server er CPU 100% e choke hoy, p99 query latency 25ms theke 4.8s e uthe jay, ar checkout write query gulo connection pool e wait korte korte timeout khay.
2. **Hardware failure:** Server er NVMe SSD ba availability zone (AZ) hothat down hoy. Jodi shob data oi ekta machine ei thake, puro business 30 minute theke 2 ghonta porjonto completely offline thakbe — ar last backup er porer shob order haranor risk toiri hobe.
3. **Geo-latency:** Apnar primary database `ap-southeast-1` (Singapore) e, kintu European user ra protiti page load e 220ms network round-trip pay, karon data tader kachakachi kono server e nai.

Ei tinti problem — **high availability**, **read scalability**, ar **low geographic latency** — solve korar fundamental building block holo **Database Replication**: same dataset er multiple copy (replica) network er maddhome alada alada machine e maintain kora.

Ekta simple analogy bhabun. Dhorun ekta university te ekjon professor whiteboard e lecture likhchen (**Leader / Primary**), ar 3 jon teaching assistant alada alada classroom e live camera dekhe same notes nijer board e copy korchen (**Followers / Replicas**). Student ra jodi shudhu notes porar jonno ashe (reads), tara je kono TA er room e giye porte pare — professor er room e bhir kombe. Kintu kono correction ba notun lecture add korte hole (writes) professor er kachei jete hobe. Jodi professor hothat oshustho hon, ekjon TA tar notebook niye samne giye class chalate parbe (**failover**). Ar jodi kono TA 30 second pichiye thake (**replication lag**), tar room er student ra ektu purono board dekhbe.

Kintu replication shudhu "copy-paste" na. Data jodi static hoto, ekbar copy korlei kaaj shesh hoto. Asol challenge holo **data protiniyoto change hocche** — second e hajar hajar `INSERT`, `UPDATE`, `DELETE` hocche, network packet delay ba drop hocche, ar machine crash korche. Tai database replication er mul proshno tinti:

- **Ke write accept korbe?** (Single-leader, multi-leader, naki leaderless?)
- **Leader koto khon wait korbe replica confirm korar jonno?** (Synchronous, asynchronous, naki semi-sync?)
- **Data change gulo kivabe pathano hobe, ar leader mara gele ki hobe?** (Physical vs logical replication, failover, split-brain prevention.)

Real-world production e prai protiti serious database system replication er upor darano — PostgreSQL streaming replication, MySQL Group Replication, AWS Aurora multi-AZ replicas, MongoDB Replica Sets, Apache Cassandra leaderless quorums, ar CockroachDB Raft groups.

## 2. Architecture & Visual Diagram

<ReplicationFailoverSimulator />

Production e shobcheye common architecture holo **Single-Leader Replication** (jemon PostgreSQL streaming replication), jekhane ekta Primary shob write accept kore, ekta Synchronous Standby durability ensure kore, multiple Async Replicas read traffic serve kore, ar ekta Consensus-backed Coordinator (jemon Patroni + etcd) health monitor ar automatic failover handle kore.

```mermaid
flowchart LR
  APP["Application Servers"] --> ROUTER["DB Router / Pooler (PgBouncer)"]

  ROUTER -- "Writes + Critical Reads" --> PRIMARY[("Primary DB (WAL Writer + Sender)")]
  ROUTER -- "Read-Only Queries" --> R2[("Async Read Replica 1 (Replay)")]
  ROUTER -- "Analytics / Reporting" --> R3[("Async Read Replica 2 (Replay)")]

  PRIMARY -- "Sync WAL Stream (RPO = 0)" --> R1[("Sync Standby (Hot Failover)")]
  PRIMARY -. "Async WAL Stream (5-50ms)" .-> R2
  PRIMARY -. "Async WAL Stream (5-50ms)" .-> R3

  COORD["Coordinator (Patroni + etcd)"] -. "Leader Lease + Health Check" .-> PRIMARY
  COORD -. "Promote on Failure" .-> R1
  COORD -. "Update Routing" .-> ROUTER
```

**Diagram walkthrough:**

- **Application Servers & DB Router:** Application shorasori IP hardcode kore na; ekta connection pooler ba proxy ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)) write ar strong-consistency read ke **Primary** te pathay, ar normal read traffic ke **Async Read Replicas** e distribute kore.
- **Primary (Leader) DB:** Shob mutation (`INSERT`, `UPDATE`, `DELETE`) age primary er Write-Ahead Log (WAL) e lekha hoy ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)). Primary er **WAL Sender** process continuously WAL bytes replica gulo te stream kore.
- **Sync Standby Replica:** Primary kono write transaction client ke `COMMIT OK` bolar age confirm kore je at least ei ekta standby replica WAL receive kore disk e flush koreche. Ete primary crash korleo zero committed data loss (RPO = 0) ensure hoy, ar failover er jonno etai prime candidate.
- **Async Read Replicas:** Primary eder confirm korar jonno wait kore na — tai client er write latency bare na. Eder lag usually 5–50ms thake, ja product catalog, feed, ba reporting query er jonno completely acceptable.
- **Failover Coordinator (Patroni + etcd):** Primary er leader lease continuously renew hoy. Primary network-isolated ba dead hole lease expire hoy, coordinator shobcheye up-to-date standby ke promote kore, ar router ke notun primary er address janay — jate split-brain na hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Replication Topologies: Single-Leader, Multi-Leader & Leaderless

Data replica gulor moddhe write coordination kivabe hobe tar upor bhor kore replication ke tin bhaage bhaag kora hoy.

#### 1. Single-Leader (Primary-Replica / Master-Slave)

Ekta node ke **Leader (Primary)** banano hoy; baki shob node **Followers (Read Replicas)**.

1. Client shob write shudhu Leader e pathay.
2. Leader local storage e write commit kore ar change log (PostgreSQL WAL, MySQL binlog) generate kore.
3. Followers oi change log stream pull/push kore exact same order e apply kore.
4. Client read query Leader ba je kono Follower e pathate pare.

**Used by:** PostgreSQL, MySQL, MariaDB, MongoDB Replica Sets, Redis Replication, AWS RDS / Aurora.

**Key strength:** Konodhoroner write conflict hoy na, karon shob write ekta single serialized point diye jay. ACID transaction ar strict constraints (`UNIQUE`, foreign keys) enforce kora shohoj.

**Key limit:** Write throughput ekta machine er capacity te bounded. Write scale korte hole [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) lagbe.

#### 2. Multi-Leader (Active-Active / Master-Master)

Ekhane **ekadhik node** write accept korte pare. Protiti leader local client er write accept kore ar async bhabe onno leader gulor kache changes replicate kore.

**Kothay use hoy:**
- **Multi-datacenter / multi-region writes:** US user ra US-East leader e write kore (10ms latency), EU user ra EU-Central leader e write kore (10ms latency), ar leader duita background e sync kore.
- **Offline-first apps:** Calendar app, Notion, ba mobile note app jekhane protiti device nijer local DB te leader hisebe kaaj kore ar online hole sync kore.
- **Collaborative editing:** Google Docs ba Figma er moto tool.

**Asol problem — Write Conflicts:** Dhorun US leader e User A ekta doc er title set korlo `"Q4 Roadmap"`, ar thik same millisecond e EU leader e User B same row er title set korlo `"2026 Roadmap"`. Dui leader-i nijer local client ke `200 OK` bole diyeche! Ekhon replication packet ashle kon value ta jitbe?

Conflict handle korar approach gulo:
- **Conflict avoidance (shobcheye bhalo):** Specific user ba tenant er shob write always same home region er leader e route kora.
- **Last-Write-Wins (LWW):** Highest timestamp wala write jitbe — kintu clock skew er karone silent data loss hoy ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).
- **CRDTs / Operational Transformation / Custom merge:** Mathematically convergent data structure use kora ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

**Hidden gotchas:** Auto-increment primary keys collision kore (even/odd step ba UUIDv7/Snowflake lagbe), unique constraints ar triggers multi-leader e silent invariant violation toiri kore. Tai default hisebe multi-leader avoid kora uchit jotokkhon na multi-region write latency ba offline support hard requirement hoy.

#### 3. Leaderless (Dynamo-Style Quorum Replication)

Kono leader nai — client shorasori (ba ekta coordinator node er maddhome) **shob replica te parallel write** pathay, ar read korar shomoy o multiple replica theke parallel read kore.

**Used by:** Amazon DynamoDB (internal storage layer), Apache Cassandra, Riak, ScyllaDB ([Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb), [Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)).

**Quorum Math (`W + R > N`):**
Dhorun replication factor `N = 3` (protiti key 3 ta node e thake).
- **Write Quorum (`W`):** Koto gulo node write confirm korle client success pabe (e.g., `W = 2`).
- **Read Quorum (`R`):** Koto gulo node theke read korle client result accept korbe (e.g., `R = 2`).

Jodi `W + R > N` hoy (jemon `2 + 2 > 3`), tahole write set ar read set er moddhe **at least 1 ta overlapping node** thakbei jar kache latest version ache. Client version number (ba vector clock) compare kore newest value ta choose kore. Detailed quorum math, sloppy quorums, hinted handoff, ar gossip failure detection amra [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection) module e deep dive kori.

**Kivabe stale replica catch up kore?**
1. **Read Repair:** Client `R = 2` node theke read korar shomoy dekhlo Node 1 e version `v7` ar Node 2 e purono `v6` — client background e Node 2 te `v7` write kore dey.
2. **Anti-Entropy Process:** Background daemon continuously Merkle Tree compare kore replica gulor moddhe missing data sync kore.

### 3.2 Synchronous vs Asynchronous vs Semi-Synchronous Replication

Single-leader setup e shobcheye critical knob holo: **Leader client ke `COMMIT OK` bolar age replica er jonno koto tuku wait korbe?**

#### 1. Asynchronous Replication (Default in Postgres & MySQL)

1. Leader transaction WAL disk e flush (`fsync`) kore.
2. Leader **immediately** client ke `COMMIT OK` return kore (latency: ~1–3ms).
3. Background e WAL sender replica gulote changes pathay.

- **Advantage:** Write latency minimal; shob replica down thakleo leader write accept korte pare (high write availability).
- **Risk:** Leader commit korar 10ms por disk burn hoye gele oi committed transaction replica te pouchanor agei hariye jabe (**RPO > 0**). Financial ledger ba payment order e eta dangerous.

#### 2. Fully Synchronous Replication

Leader shob replica (say 3 ta) theke confirmation na pawa porjonto `COMMIT` block kore rakhe.

- **Reality check:** Production e **praysomoy-i unusable**. Karon ekta replica o jodi restart hoy ba network blip khay, puro database er shob write freeze hoye jabe! Availability collapses.

#### 3. Semi-Synchronous Replication (The Production Sweet Spot)

Ekta (ba quorum subset) replica ke **synchronous** rakha hoy, ar baki replica gulo **asynchronous** thake.

- **PostgreSQL `synchronous_standby_names = 'ANY 1 (standby1, standby2)'`:** Leader wait kore je `standby1` ar `standby2` er moddhe **je kono ekjon** (quorum-based, jekhane fastest responder confirm korlei hoy; priority order chaile `FIRST 1` use hoy) WAL confirm koruk. Ekta standby mara gele onno ta automatically sync slot fill kore — tai single standby failure e writes block hoy na, abar primary crash korleo **RPO = 0** thake!
- **PostgreSQL `synchronous_commit` er 5 ta level:**

| `synchronous_commit` | Primary disk flush? | Standby receives WAL? | Standby flushes WAL to disk? | Standby replays WAL (visible to reads)? | Typical extra write latency (same-region AZ) |
|---|---|---|---|---|---|
| `off` | Async (up to 600ms loss) | No | No | No | 0ms (fastest, unsafe for critical data) |
| `local` | Yes | No | No | No | 0ms |
| `remote_write` | Yes | Yes (OS page cache) | No | No | +0.5–1.5ms |
| `on` (default with sync standby) | Yes | Yes | Yes (`fsync`) | No | +1–3ms |
| `remote_apply` | Yes | Yes | Yes (`fsync`) | Yes (readable immediately) | +2–10ms |

- **MySQL Semi-Sync (`rpl_semi_sync_master_wait_point`):**
  - `AFTER_SYNC` (default since MySQL 5.7): Primary storage engine prepare kore, replica ACK paoyar **pore** commit visible kore — jate onno session phantom uncommitted data na dekhe.
  - `AFTER_COMMIT`: Primary age commit kore, tarpor replica ACK er jonno wait kore — crash hole onno client commit dekhe felte pare ja replica te jay nai.

### 3.3 Replication Lag & Its 3 Classic Anomalies

Async (even `synchronous_commit = on` without `remote_apply`) replica te read korle client **eventual consistency** experience kore ([Consistency Models](/track-09-distributed-systems/03-consistency-models)). Normal time e lag 5–30ms holeo, heavy batch migration (`UPDATE orders SET ...` touching 2M rows), checkpoint spike, slow replica disk, ba network congestion e lag hothat **5 second theke 10 minute** porjonto bere jete pare.

Ei lag theke 3 ta user-visible bug toiri hoy:

#### Anomaly 1: Violating Read-Your-Writes (Read-After-Write Consistency)

User profile bio update kore `Save` click korlo (write gelo Primary te). 100ms por page refresh holo, `GET /profile` gelo lagging Read Replica te. User dekhe tar purono bio-i ache — mone kore save hoy nai ar abar submit kore!

```mermaid
sequenceDiagram
  participant U as "User Browser"
  participant API as "API Server"
  participant P as "Primary DB"
  participant R as "Read Replica (Lag 800ms)"

  Note over U,R: Without Read-Your-Writes Guarantee
  U->>API: POST /profile (bio = Senior Eng)
  API->>P: UPDATE users SET bio = Senior Eng
  P-->>API: COMMIT OK (LSN 0/5A00120)
  API-->>U: 200 OK
  U->>API: GET /profile (100ms later)
  API->>R: SELECT bio FROM users WHERE id = 42
  R-->>API: Old bio (Replica only at LSN 0/59F8000)
  API-->>U: Shows stale bio - User thinks save failed

  Note over U,R: With LSN Watermark Tracking
  U->>API: POST /profile (bio = Staff Eng)
  API->>P: UPDATE users ... RETURNING pg_current_wal_lsn()
  P-->>API: COMMIT OK (LSN 0/5A00450)
  API-->>U: 200 OK + Cookie last_lsn=0/5A00450
  U->>API: GET /profile (Cookie last_lsn=0/5A00450)
  API->>R: Check pg_last_wal_replay_lsn() >= 0/5A00450
  R-->>API: False (currently 0/5A00120)
  API->>P: Fallback SELECT bio FROM users WHERE id = 42
  P-->>API: Staff Eng
  API-->>U: Always sees own latest write
```

**Read-Your-Writes guarantee korar 4 ta proven technique:**
1. **Route user-editable reads to Primary:** User er nijer profile/settings always primary theke pora, kintu onno user er public profile replica theke pora.
2. **Time-window sticky primary:** Kono user write korle session/Redis e `last_write_at` rakha. Porer `N` second (e.g. 5–10s) oi user er shob read primary te pathano; erpor abar replica te ferano. (Jodi replica lag > 10s hoy, lag metric check kore fallback korte hobe.)
3. **LSN / GTID Watermark Tracking (shobcheye accurate):** Primary write er por current WAL Log Sequence Number (`pg_current_wal_lsn()` in Postgres, GTID in MySQL) client cookie ba session e save kora. Porer read e router check kore replica er `pg_last_wal_replay_lsn() >= client_lsn` kina — na hole primary te route kore (ba 20–50ms wait kore retry kore).
4. **Cross-device caveat:** User laptop e update kore 2 second por mobile app khulle cookie alada thakbe — shekhetre `user_id -> last_write_lsn` server-side Redis e store korte hoy.

#### Anomaly 2: Violating Monotonic Reads (Moving Backward in Time)

Dhorun 2 ta read replica ache: Replica A er lag 10ms, Replica B er lag 4,000ms.
- User comment thread refresh kore -> Load balancer pathay Replica A te -> User notun comment `"Thanks!"` dekhe.
- 1 second por user abar refresh kore -> Load balancer pathay Replica B te -> Oi comment ta gayeb! User mone kore comment delete hoye gese ba time backward e chole gese.

**Monotonic Reads guarantee korar technique:**
- **Consistent Replica Pinning:** Protiti user/session ke hash (`hash(user_id) % replica_count`) diye ekta specific replica te pin kora. Ekta single replica er WAL apply always forward-only, tai same replica theke porle user kokhono pichone firbe na.
- **Replica failure fallback:** Pinned replica down hole onno replica te shift korar shomoy session er `last_seen_lsn` check korte hobe jate kom-LSN wala replica te na jay.

#### Anomaly 3: Violating Consistent Prefix Reads (Causality Broken)

Sharded database e dhorun Partition 1 e Question lekha holo (`"Is order 99 shipped?"`), ar Partition 2 e Answer lekha holo (`"Yes, delivered!"`). Jodi Partition 2 er replica faster replicate kore ar Partition 1 er replica slow thake, ekjon observer age Answer dekhbe, tarpor Question dekhbe — causality bhenge jabe.

**Fix:** Causally related writes ke same partition/shard e rakha, othoba causal dependency token (Lamport clock / vector timestamp) track kora ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).

### 3.4 Failover, Promotion & Split-Brain Prevention

Primary server hothat mara gele system kivabe recover kore? Ei process ta holo **Failover**, ar er 4 ta exact step ache:

1. **Failure Detection:** Health checker (Patroni, Orchestrator, RDS control plane) protiti 2–5s e primary ke probe kore. Kintu distributed system e **dead node** ar **slow network / GC pause** er moddhe 100% difference bujha impossible. Tai ekta timeout (e.g., 15–30s) set kora hoy — khub chhoto timeout (2s) dile false failover hoye outage baray; khub boro timeout (120s) dile downtime bare.
2. **Leader Election (Choosing the Best Replica):** Shobcheye up-to-date replica — jar WAL LSN shobcheye boro — take promote kora hoy jate data loss minimal (sync standby hole zero) hoy. Consensus store (etcd / Consul / ZooKeeper using Raft) ensure kore je ek shomoye **shudhu ekjon** node leader lock jite ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos), [Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
3. **Promotion & Re-basing Replicas:** Elected replica `pg_ctl promote` run kore, timeline ID increment kore (e.g., Timeline 1 -> Timeline 2), ar read-write mode e ashe. Baki async replica gulo notun leader ke follow kore (`pg_rewind` dorkar hote pare jodi purono primary er timeline diverge kore).
4. **Client Reconfiguration:** Connection pooler (PgBouncer / ProxySQL / HAProxy) ba internal DNS (low TTL, 5s) write traffic notun primary te point kore.

```mermaid
stateDiagram-v2
  [*] --> HealthyPrimary: "Normal Operation (Lease Renewed)"
  HealthyPrimary --> SuspectedDown: "Missed Heartbeats (e.g. 10s)"
  SuspectedDown --> HealthyPrimary: "Heartbeat Recovered Before TTL"
  SuspectedDown --> LeaseExpired: "TTL Expired (e.g. 30s)"
  LeaseExpired --> FencingOldPrimary: "Demote / STONITH Old Primary"
  FencingOldPrimary --> ElectingStandby: "Consensus Vote (Highest LSN)"
  ElectingStandby --> PromotingNewPrimary: "Promote Standby (Timeline + 1)"
  PromotingNewPrimary --> RoutingUpdated: "Proxy & Replicas Point to New Primary"
  RoutingUpdated --> HealthyPrimary: "Steady State Restored"
```

#### Automatic Failover er 3 ta Dangers (Kenona Blindly Trust Kora Jay Na)

1. **Split-Brain (The Worst Nightmare):** Network partition er karone coordinator bhablo Old Primary dead, ar Standby ke promote korlo. Kintu Old Primary ashole bache ache, ar kichu client ekhono tar kache write korche! Ekhon **2 ta Primary** alada alada write accept korche — data permanently diverge o corrupt hoye jay.
   - **Fix:** Strict **Fencing** — Old Primary er lease expire howar agei shey nijekei read-only demote korbe (watchdog / Patroni `loop_wait` < `ttl`), network proxy old primary er port block korbe, ar bare-metal/VM e **STONITH** ("Shoot The Other Node In The Head" — hypervisor/PDU power-off) use hoy.
2. **Discarded Writes & External Side Effects:** Async replication e Old Primary crash korar age 5 ta transaction commit korechilo (IDs `1001–1005`) ja replica te jay nai. New Primary promote hoye abar ID `1001` assign korlo! Kintu purono ID `1001` already Redis cache ba Kafka topic e chole giyechilo — ekhon DB ar Redis er moddhe permanently wrong user er data map hoye jabe.
   - **Fix:** Critical workloads e at least 1 sync standby (`RPO = 0`), ar globally unique non-reusable IDs (UUIDv7 / Snowflake) use kora.
3. **Flapping / Cascading Failover:** Heavy load e primary slow hole health check fail kore -> failover hoy -> cold cache wala notun primary same load e abar slow hoy -> abar failover -> complete meltdown.
   - **Fix:** Failover cooldown window, connection pool throttling, ar kichu ultra-critical financial DB te **human-in-the-loop (manual confirmation)** failover prefer kora.

### 3.5 Physical vs Logical Replication

Replication stream e primary thik **ki pathay**? Ekhane dui ta fundamentally different mechanism ache.

#### Physical (WAL Byte-Shipping) Replication

Primary tar storage engine er raw disk-block changes (PostgreSQL WAL records: "Relation 16384, Page 42, Byte offset 120 e ei 64 bytes write koro") exact byte-for-byte replica te pathay.

- **How it works:** Replica completely identical disk-level clone hoy. DDL (`ALTER TABLE`, `CREATE INDEX`), Vacuum, sequences — shob automatically replicate hoy.
- **Performance:** Extremely fast, low CPU overhead, handles massive write throughput (100k+ TPS).
- **Limitations:**
  - Exact **same major database version** ar CPU architecture (`x86_64` to `x86_64`) lagbe — PostgreSQL 15 theke PostgreSQL 16 e physical replication chole na.
  - Whole cluster replicate korte hoy — shudhu 2 ta table replicate kora jay na.
  - Replica te kono custom local table ba extra index create kora jay na (strictly read-only).

#### Logical Replication (Row-Based Change Streaming)

Database storage-level WAL ke decode kore logical row changes e convert kore (`INSERT INTO orders (id, amount) VALUES (501, 2400)`), ar subscriber DB te SQL/row-level apply kore. PostgreSQL e eta `pgoutput` logical decoding plugin + `PUBLICATION` / `SUBSCRIPTION` diye chole; MySQL e `binlog_format = ROW`.

- **Key Capabilities:**
  - **Zero-downtime major version upgrades:** PostgreSQL 14 primary theke PostgreSQL 16 subscriber e logical replication diye sync kore, cutover 2 second e complete kora jay.
  - **Selective replication:** Shudhu specific tables, specific columns, ba `WHERE` row filter (PostgreSQL 15+) diye subset data replicate kora jay (e.g., analytics warehouse e shudhu `orders` table pathano, PII column bad diye).
  - **Heterogeneous targets & CDC:** Debezium WAL logical slot theke change read kore Kafka, Elasticsearch, ba ClickHouse e stream kore ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
  - **Writable subscriber:** Replica te extra analytical indexes, materialized views, ba multi-source merge table banano jay.
- **Limitations (Know These Before Using!):**
  - **DDL auto-replicate hoy na** (PostgreSQL 16 porjonto): Publisher e `ALTER TABLE ADD COLUMN` korle age subscriber eo manually chalate hoy, na hole replication worker halt hoy.
  - **Sequences auto-replicate hoy na:** Failover korle `nextval()` duplicate key error dibe jodi sequence state manually sync na koren.
  - **Primary key / `REPLICA IDENTITY` required:** `UPDATE` ar `DELETE` er jonno table e primary key ba `REPLICA IDENTITY FULL` thakte hobe.
  - **Higher CPU & network overhead:** Decoding ar row-by-row apply physical WAL replay er cheye slower (usually 2–4x overhead on heavy write workloads).

*(Note: Purono Statement-Based Replication — jekhane raw SQL query `UPDATE ... SET updated_at = NOW()` pathano hoto — nondeterministic function `NOW()`, `RANDOM()`, `UUID()` er karone primary ar replica diverge korato. Modern Postgres ar MySQL 8+ e default ROW/WAL-based replication use hoy.)*

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Physical Streaming Replication Setup (Semi-Sync + Slots)

Production e PostgreSQL 16 physical streaming replication setup korte 4 ta step lage: primary config, replication user + physical slot creation, `pg_basebackup` diye initial replica bootstrap, ar replica lag monitoring. Nicher config ta **1 sync standby + async read replicas** er real-world setup.

```ini
# /etc/postgresql/16/main/postgresql.conf (ON PRIMARY)

# Listen on private VPC interface only — never expose 5432 publicly
listen_addresses = '10.0.1.10'
max_connections = 300

# WAL settings for physical streaming replication
wal_level = replica                # 'logical' if you also need CDC / logical slots
max_wal_senders = 10               # Reserve enough slots for standbys + pg_basebackup
max_replication_slots = 10
wal_keep_size = 2048MB             # Safety buffer even without slots
max_slot_wal_keep_size = 20480MB   # CRITICAL: Cap retained WAL at 20GB so a dead replica never fills primary disk!

# Semi-synchronous replication: wait for ANY 1 healthy standby to fsync WAL
synchronous_commit = on
synchronous_standby_names = 'ANY 1 (standby_az2, standby_az3)'

# Timeouts to detect dead TCP links quickly
wal_sender_timeout = 30s
```

Ebar Primary te dedicated least-privilege replication role ar physical replication slot create korun, ar `pg_hba.conf` e shudhu standby subnet allow korun:

```sql
-- Run on PRIMARY as superuser
-- 1. Create dedicated replication role (never use postgres superuser for replication)
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'replace-via-secret-manager';

-- 2. Create physical replication slots for each standby
SELECT pg_create_physical_replication_slot('standby_az2_slot');
SELECT pg_create_physical_replication_slot('standby_az3_slot');

-- 3. Verify active replication lag in bytes and milliseconds (run periodically / export to Prometheus)
SELECT
  application_name,
  client_addr,
  state,
  sync_state,
  pg_wal_lsn_diff(pg_current_wal_lsn(), sent_lsn)   AS send_lag_bytes,
  pg_wal_lsn_diff(sent_lsn, write_lsn)              AS transit_lag_bytes,
  pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS total_replay_lag_bytes,
  COALESCE(EXTRACT(EPOCH FROM replay_lag) * 1000, 0)::bigint AS replay_lag_ms
FROM pg_stat_replication
ORDER BY application_name;
```

Ebar Standby machine (`10.0.2.10`, AZ-2) e `pg_basebackup` chaliye replica bootstrap korun. `-R` flag automatically `standby.signal` ar `primary_conninfo` likhe dey:

```bash
# Run on STANDBY (10.0.2.10) as postgres user after stopping postgres and emptying PGDATA
# Ensure /etc/postgresql/16/main/pg_hba.conf on PRIMARY has:
# hostssl replication replicator 10.0.2.0/24 scram-sha-256

PGPASSWORD="$REPLICATOR_PASSWORD" pg_basebackup \
  --host=10.0.1.10 \
  --port=5432 \
  --username=replicator \
  --pgdata=/var/lib/postgresql/16/main \
  --slot=standby_az2_slot \
  --wal-method=stream \
  --checkpoint=fast \
  --write-recovery-conf \
  --progress \
  --verbose

# Add application_name to postgresql.auto.conf so synchronous_standby_names matches 'standby_az2'
# primary_conninfo = 'host=10.0.1.10 port=5432 user=replicator sslmode=verify-full application_name=standby_az2'

# On STANDBY postgresql.conf, enable hot standby reads and protect long queries:
# hot_standby = on
# max_standby_streaming_delay = 30s
# hot_standby_feedback = off  # Keep off on analytics replicas to avoid primary table bloat
```

Ekhane 2 ta production-critical detail lokkho korun:
1. **`max_slot_wal_keep_size = 20480MB`:** Replication slot chhara primary purono WAL delete kore dite pare (replica sync break hoy), abar unbounded slot rakhe dile ekta dead replica primary er puro disk fill kore cluster crash koray. `max_slot_wal_keep_size` (PostgreSQL 13+) ei dui risk er majhe hard safety ceiling set kore.
2. **`ANY 1 (standby_az2, standby_az3)`:** Dui standby er je kono ekjon WAL fsync korlei primary commit return kore — tai AZ-2 down holeo writes zero-downtime e cholte thake.

### 4.2 PostgreSQL 16 Logical Replication (Selective Tables + Zero-Downtime Upgrade)

Jokhon apnar shudhu specific table (jemon `orders` ar `order_items`) ekta analytics database ba Postgres 16 target cluster e replicate korte hobe — PII column bad diye — tokhon logical replication use korun (`wal_level = logical` required on publisher):

```sql
-- === ON PUBLISHER (e.g., PostgreSQL 15 Production DB) ===

-- Ensure tables have a Primary Key (required for UPDATE/DELETE replication)
-- Create a filtered publication: exclude sensitive columns and replicate only finalized orders
CREATE PUBLICATION analytics_orders_pub
FOR TABLE
  public.orders (id, user_id, status, total_cents, currency, created_at)
  WHERE (status IN ('paid', 'shipped', 'refunded')),
  public.order_items;

-- Grant read + replication permissions to a dedicated logical replication user
CREATE ROLE logical_rep WITH REPLICATION LOGIN PASSWORD 'replace-via-secret-manager';
GRANT USAGE ON SCHEMA public TO logical_rep;
GRANT SELECT ON public.orders, public.order_items TO logical_rep;

-- === ON SUBSCRIBER (e.g., PostgreSQL 16 Analytics / Upgrade Target DB) ===

-- Pre-create matching table schema (DDL is NOT replicated automatically)
CREATE TABLE public.orders (
  id           BIGINT PRIMARY KEY,
  user_id      BIGINT NOT NULL,
  status       TEXT NOT NULL,
  total_cents  INTEGER NOT NULL,
  currency     CHAR(3) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL
);

-- Subscribe and start initial table snapshot copy + continuous WAL logical streaming
CREATE SUBSCRIPTION analytics_orders_sub
CONNECTION 'host=10.0.1.10 port=5432 dbname=shop user=logical_rep password=replace-via-secret-manager sslmode=verify-full'
PUBLICATION analytics_orders_pub
WITH (
  copy_data = true,
  create_slot = true,
  streaming = 'parallel' -- PG 16: apply large in-progress transactions in parallel workers
);
```

Ekhane `streaming = 'parallel'` PostgreSQL 16 er ekta boro upgrade — age boro batch transaction commit na howa porjonto subscriber memory/disk e spill korto ar serial apply korto, ekhon parallel worker e apply kore lag dramatically komay.

### 4.3 Read-Your-Writes & Monotonic Reads Router in TypeScript

Application code e replica lag bug thakano shobcheye clean upay holo **LSN-aware Read/Write Router**. Write korar shomoy primary er current WAL LSN capture kore user session (e.g. Redis) e rakha hoy, ar porer read e replica oi LSN porjonto replay koreche kina check kore route kora hoy.

```ts
// db-router.ts — LSN-aware PostgreSQL Read-Your-Writes & Monotonic Reads Router
// Runtime: Node.js 20+, pg (node-postgres)

import { Pool, QueryResult, QueryResultRow } from 'pg';

const LSN_CHECK_TIMEOUT_MS = 150;
const QUERY_TIMEOUT_MS = 5_000;
const WATERMARK_TTL_MS = 30_000; // After 30s, most normal writes have replicated

interface WatermarkEntry {
  lsn: string;
  recordedAtMs: number;
}

/**
 * Compares two PostgreSQL WAL LSN strings (format: "HIGH/LOW" in hex, e.g. "0/5A00450").
 * Returns >= 0 if a >= b, negative if a < b.
 */
function comparePgLsn(a: string, b: string): number {
  const toBigInt = (lsn: string): bigint => {
    const [highHex, lowHex] = lsn.split('/');
    if (!highHex || !lowHex) {
      throw new Error(`Invalid PostgreSQL LSN format: ${lsn}`);
    }
    return (BigInt(`0x${highHex}`) << 32n) | BigInt(`0x${lowHex}`);
  };
  const diff = toBigInt(a) - toBigInt(b);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
}

/** Deterministic hash to pin a user to a single replica for Monotonic Reads. */
function hashUserToReplicaIndex(userId: string, replicaCount: number): number {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % replicaCount;
}

export class ReplicationAwareDbRouter {
  private readonly primary: Pool;
  private readonly replicas: readonly Pool[];
  // In multi-instance production deployments, store watermarks in Redis keyed by userId.
  private readonly userWatermarks = new Map<string, WatermarkEntry>();

  constructor(primary: Pool, replicas: readonly Pool[]) {
    this.primary = primary;
    this.replicas = replicas;
  }

  /** Executes a write on Primary and records the post-commit WAL LSN for this user. */
  async executeWrite<T extends QueryResultRow>(
    userId: string,
    sql: string,
    params: readonly unknown[]
  ): Promise<QueryResult<T>> {
    const client = await this.primary.connect();
    try {
      await client.query(`SET LOCAL statement_timeout = ${QUERY_TIMEOUT_MS}`);
      const result = await client.query<T>(sql, [...params]);

      // Fetch exact WAL LSN immediately after the write commits
      const lsnRes = await client.query<{ lsn: string }>('SELECT pg_current_wal_lsn()::text AS lsn');
      const currentLsn = lsnRes.rows[0]?.lsn;
      if (currentLsn) {
        this.userWatermarks.set(userId, { lsn: currentLsn, recordedAtMs: Date.now() });
      }
      return result;
    } finally {
      client.release();
    }
  }

  /**
   * Executes a read query guaranteeing:
   * 1. Monotonic Reads: consistently pins userId to the same replica.
   * 2. Read-Your-Writes: falls back to Primary if pinned replica hasn't replayed user's LSN yet.
   */
  async executeRead<T extends QueryResultRow>(
    userId: string,
    sql: string,
    params: readonly unknown[],
    options: { requireStrongConsistency?: boolean } = {}
  ): Promise<QueryResult<T>> {
    if (options.requireStrongConsistency || this.replicas.length === 0) {
      return this.primary.query<T>(sql, [...params]);
    }

    const replicaIndex = hashUserToReplicaIndex(userId, this.replicas.length);
    const replica = this.replicas[replicaIndex];
    const watermark = this.userWatermarks.get(userId);

    // If user wrote recently, verify pinned replica has caught up to their LSN
    if (watermark && Date.now() - watermark.recordedAtMs < WATERMARK_TTL_MS) {
      const isCaughtUp = await this.hasReplicaReachedLsn(replica, watermark.lsn);
      if (!isCaughtUp) {
        return this.primary.query<T>(sql, [...params]);
      }
    }

    try {
      return await replica.query<T>(sql, [...params]);
    } catch (err) {
      // Replica unavailable or connection error — degrade gracefully to Primary
      console.error(`Replica ${replicaIndex} read failed for user ${userId}; falling back to primary`, err);
      return this.primary.query<T>(sql, [...params]);
    }
  }

  private async hasReplicaReachedLsn(replica: Pool, targetLsn: string): Promise<boolean> {
    const client = await replica.connect();
    try {
      await client.query(`SET LOCAL statement_timeout = ${LSN_CHECK_TIMEOUT_MS}`);
      const res = await client.query<{ replay_lsn: string | null }>(
        'SELECT pg_last_wal_replay_lsn()::text AS replay_lsn'
      );
      const replayLsn = res.rows[0]?.replay_lsn;
      if (!replayLsn) {
        return false;
      }
      return comparePgLsn(replayLsn, targetLsn) >= 0;
    } catch {
      return false;
    } finally {
      client.release();
    }
  }
}
```

**Production optimization note:** High-QPS service e protiti read er age extra `SELECT pg_last_wal_replay_lsn()` query chalale round-trip bare. Real production e ekta background poller protiti 100ms e protiti replica er current `replay_lsn` memory te cache kore — tahole `hasReplicaReachedLsn()` zero extra DB query te 0.01ms e in-memory check kore felte pare!

## 5. System Designer's Trade-offs

Replication strategy choose kora mane **latency, consistency, availability, ar operational complexity** er moddhe conscious balance kora ([CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)).

| Dimension | Single-Leader (Async) | Single-Leader (Semi-Sync) | Multi-Leader | Leaderless (Quorum) |
|---|---|---|---|---|
| **Write Latency** | Lowest (local disk only, 1–3ms) | +1 network RTT (2–6ms same-region) | Low (local region leader) | Moderate (wait for `W` nodes) |
| **Write Throughput** | Bounded by 1 primary | Bounded by 1 primary | Scales across regions/leaders | High (horizontally distributed) |
| **Read Scalability** | High (add read replicas) | High (add async read replicas) | High | High |
| **Data Loss on Crash (RPO)** | Non-zero (seconds/MBs of WAL) | Zero (`RPO = 0` for single-node failure) | Risk of lost/conflicting writes | Zero if `W >= 2` and 1 node dies |
| **Write Conflicts** | None | None | Frequent — needs merge/CRDT/LWW | Concurrent versions — LWW/vector clocks |
| **Failover Complexity** | Medium (Patroni/RDS) | Medium (fast, clean promotion) | Low for availability, high for sync | None (no leader to fail over) |
| **Best Fit** | Read-heavy web apps, SaaS | Payments, orders, core OLTP | Multi-region writes, offline apps | High-write KV, IoT, global carts |

### When to use Replication

- **Read-heavy workloads (80%+ reads):** Single-leader + 2–5 async read replicas diye read throughput linearly scale korun.
- **High availability & zero data loss (HA / DR):** Semi-synchronous standby alada Availability Zone e rakhen (`RPO = 0`, `RTO < 30s`).
- **Reporting / BI isolation:** Dedicated async replica (ba logical replica) te heavy analytical query chalan jate OLTP primary affect na hoy.
- **Zero-downtime upgrades & CDC:** Logical replication use kore major Postgres version upgrade ba Kafka/Elasticsearch sync korun.

### When NOT to use Complex Replication (e.g., Multi-Leader or Cross-Region Sync)

- **Write throughput bottleneck solve korar jonno Single-Leader replicas add kora:** Protiti replica ke same write stream apply korte hoy — replica barale write capacity **bare na**, ulto primary er WAL sender load bare. Write scale korte [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) use korun.
- **Cross-region synchronous replication:** Singapore primary ar US-East sync standby er moddhe RTT ~180–220ms. Protiti `COMMIT` 200ms+ slow hoye throughput crash korbe! Cross-region DR e async replication use korun (ar global ACID lagle [NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql) evaluate korun).
- **Multi-leader for normal SaaS apps:** Conflict resolution, unique constraint breakage, ar auto-increment bugs operational nightmare toiri kore — shudhu true multi-region write latency ba offline-first app e use korun.

### Pros

- **Fault tolerance:** Single machine ba entire AZ failure e system survive kore.
- **Read scaling:** Primary CPU saturate na korei 10x read QPS handle kora jay.
- **Operational flexibility:** Replica te backup (`pg_basebackup`), schema testing, ba heavy reporting query chalano jay production write path slow na kore.

### Cons

- **Eventual consistency bugs:** Lag theke read-your-writes ar monotonic read anomalies ashe, ja application router diye handle korte hoy.
- **Failover hazard:** Bhul configuration e split-brain, discarded writes, ba cascading failover outage ghotate pare.
- **Infrastructure cost:** Protiti replica full storage + compute + cross-AZ network egress bill add kore (AWS e cross-AZ data transfer ~$0.01/GB each way — heavy WAL volume e monthly bill surprisingly boro hoy).

### Alternatives

- **Caching Layer (Redis / CDN):** Jodi read traffic hot keys (top 1% products/profiles) er jonno hoy, 5 ta DB replica er cheye ekta [Redis Cache](/track-07-caching/04-redis-deep-dive) 10x cheaper ar faster.
- **Vertical Scaling + Connection Pooling:** Scale-up + PgBouncer ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)) diye onek workload e replica chharai 10,000+ QPS serve kora jay (HA er jonno 1 standby rekhe).
- **Distributed SQL (CockroachDB / Spanner / YugabyteDB):** Automatic Raft-based multi-region consensus, built-in failover, ar horizontal write scaling — higher write latency (20–60ms) er binimoye ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).
- **Shared-Storage Cloud DB (AWS Aurora / Neon):** Storage layer e quorum replication (6 copies across 3 AZs), tai read replica gulo disk copy na korei shared storage pages read kore — replication lag ~10–20ms e thake ar storage cost multiply hoy na.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Abandoned Replication Slot Fills Primary Disk.**
  *Symptom:* Primary database hothat crash kore `PANIC: could not write to file pg_wal/...: No space left on device` error diye, ar puro production write down hoy.
  *Root cause:* Ekta read replica ba Debezium CDC connector 2 din dhore down chilo, kintu primary te tar physical/logical replication slot active chilo. Primary oi dead consumer er jonno 100GB+ WAL files delete korte pare nai.
  *Fix:* PostgreSQL 13+ e always `max_slot_wal_keep_size` set korun (e.g. disk er 20–30%), ar `pg_replication_slots` e `active = false` ba retained WAL > 5GB hole immediate PagerDuty alert set korun.

- **Long-Running Analytics Query on Replica Causes Primary Bloat or Query Cancellation.**
  *Symptom:* Either replica te 15-minute BI query hothat fail kore `ERROR: canceling statement due to conflict with recovery`, othoba `hot_standby_feedback = on` korar por primary er table size 5x bloated hoye performance drop kore.
  *Root cause:* Primary te `VACUUM` dead row clean korle shei WAL record replica te giye running query er snapshot invalidate kore ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). Ar `hot_standby_feedback = on` korle primary `VACUUM` hold kore rakhe jotokkhon replica query chole, fole primary table bloat hoy.
  *Fix:* OLTP read replicas theke long analytics query separate korun — BI queries er jonno dedicated replica (higher `max_standby_streaming_delay`), logical replica, ba columnar OLAP warehouse use korun.

- **Single Synchronous Standby Blocks All Writes on Restart.**
  *Symptom:* Ekta standby server OS patching er jonno reboot korar shathe shathe primary te shob `INSERT`/`UPDATE` hang hoye jay ar API 504 timeout mare.
  *Root cause:* `synchronous_standby_names = 'standby_1'` (shudhu 1 ta standby configured). Oi ekta standby offline jaway primary forever ACK er jonno wait korche.
  *Fix:* Always minimum 2 ta standby candidate diye `ANY 1 (standby_1, standby_2)` configure korun, othoba Patroni er `synchronous_mode_strict: false` policy bujhe choose korun (availability vs durability decision).

- **Read-After-Write Bug Right After Checkout or Login.**
  *Symptom:* User order place korar por immediately `/orders/9821` redirect hoy ar `404 Order Not Found` dekhe — 2 second por refresh dile order dekha jay.
  *Root cause:* Order `POST` primary te commit hoyeche, kintu redirect `GET` 80ms por async read replica te giyeche jekhane WAL replay tokhono 200ms pichiye.
  *Fix:* Critical post-write flows (checkout confirmation, profile edit, password reset) e LSN-aware routing ba sticky-primary cookie use korun; blind random read-replica load balancing korben na.

- **Split-Brain After Unfenced Manual Failover.**
  *Symptom:* Network outage er shomoy engineer manually standby promote kore dilo; 10 minute por network thik hole purono primary te kichu lingering background workers ekhono write korche — duplicate invoice ar corrupted balance toiri holo.
  *Root cause:* Purono primary ke demote/fence na korei notun primary promote kora hoyechilo, ar worker gulo cached IP/long-lived TCP connection diye old primary te write korchilo.
  *Fix:* Consensus-based automatic failover (Patroni + etcd) use korun jekhane lease expiry te old primary nijekei read-only demote kore, ar connection pooler e `target_session_attrs=read-write` enforce korun.

- **Ignoring Sequence Sync & DDL in Logical Replication Cutover.**
  *Symptom:* PostgreSQL 14 -> 16 logical replication cutover er 10 second por shob `INSERT` fail korche `duplicate key value violates unique constraint "orders_pkey"`.
  *Root cause:* PostgreSQL logical replication table rows replicate kore, kintu `SERIAL`/`IDENTITY` sequence er current value replicate kore na — notun DB te sequence `1` theke shuru hoyeche!
  *Fix:* Cutover runbook e read-only freeze -> `setval()` diye shob sequence sync -> verify row counts -> switch traffic step mandatory korun.

### 1-Minute Cheat Sheet

- **3 core goals of replication:** High availability (survive crash/AZ outage), read scalability (offload reads), low geographic latency (put data closer to users).
- **Replication does NOT scale writes** in single-leader setups — every replica still applies every write; use sharding for write scale.
- **Topologies:** Single-leader (no conflicts, default choice), Multi-leader (multi-region/offline writes, hard conflict resolution), Leaderless (`W + R > N` quorum, high write availability, read repair + anti-entropy).
- **Production durability sweet spot:** Semi-sync (`ANY 1 (standby1, standby2)` with `synchronous_commit = on`) gives `RPO = 0` on primary failure without blocking writes when one standby reboots.
- **Replication lag anomalies & fixes:** Read-your-writes -> LSN watermark tracking or sticky primary window; Monotonic reads -> pin user/session to a single replica; Consistent prefix -> co-locate causal writes.
- **Failover golden rules:** Promote the highest-LSN replica, enforce consensus leases + fencing (STONITH / `target_session_attrs=read-write`) to prevent split-brain, and avoid overly aggressive timeouts that trigger flapping.
- **Physical vs Logical replication:** Physical = byte-for-byte WAL clone (fastest, same major PG version, full cluster, replicates DDL & sequences); Logical = row-level stream (selective tables/columns, cross-version zero-downtime upgrades, CDC, no auto-DDL or sequence sync).
- **Postgres must-have guardrails:** Always configure `max_slot_wal_keep_size` to prevent disk exhaustion, monitor `pg_stat_replication` replay lag in bytes and ms, and keep long analytics queries off OLTP replicas.
