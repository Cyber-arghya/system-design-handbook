---
title: "Wide-Column Stores & Cassandra"
description: "Leaderless ring architecture, partition and clustering keys, query-first modeling, tunable consistency, tombstones, compaction, LWTs, and ScyllaDB."
---

# Wide-Column Stores & Cassandra

> Jokhon apnar system e protiti second e lakh lakh write ashe, multi-region active-active uptime lage, ar kono single primary node er bottleneck cholbe na — tokhon wide-column stores (Apache Cassandra ar ScyllaDB) game changer hoye daray. Ei module e amra eder internals, query-first modeling, ar production trap gulo deep dive korbo.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta global messaging app (Discord ba WhatsApp er moto) athoba ekta IoT telemetry platform banacchen jekhane 50 million device protiti 5 second e sensor reading pathay. Hisab korun: eta mane **10 million writes per second** — 24/7, 365 din. Ekhon apni jodi ekta traditional primary-replica relational database (jemon single-primary PostgreSQL) diye shuru koren, tahole 3 ta jaygay deyal e dhakka khaben:

- **Single writer bottleneck:** Shob write ekta primary node er upor diye jete hoy. Vertical scaling (boro CPU, faster NVMe) ekta limit e giye theme jay — ar random B-Tree page updates disk I/O ke saturate kore fele.
- **Failover downtime:** Primary node crash korle replica promote korte 10–60 second lagte pare. Multi-region deployment e ek region er user ke onno continent er primary te write pathate 120ms+ RTT dite hoy.
- **Painful manual resharding:** Data 20 TB paar hoye gele application-level sharding likhte hoy, cross-shard rebalancing korte giye sleep harate hoy.

**Apache Cassandra** (ar tar modern C++ counterpart **ScyllaDB**) ei thik ei problem gulo solve korar jonno toiri hoyeche. Cassandra dui ta classic distributed systems paper er hybrid: Amazon er **Dynamo** (leaderless peer-to-peer ring, consistent hashing, tunable quorums) ar Google er **Bigtable** (wide-column data model, LSM-tree storage engine).

Ekta shoja analogy bhabun: ekta giant circular library chinta korun jekhane kono "head librarian" nai. Gol table er charpashe 12 jon librarian (nodes) boshe ache, ar protiti librarian er kache kichu specific labeled shelf bin (**partitions**) ache. Apni jekono librarian er kache giye bolte paren, "Channel 42 er October masher last 50 ta message dao." Librarian ta tar map dekhe ek muhurte bujhe jay kon 3 jon librarian er kache oi bin ta ache, ar bin er bhitore message gulo age thekei somoy onujayi shajano (**clustering key**) thake — kono khujakhujir dorkar nai. Ekjon librarian chuti te thakleo baki duijon seamlessly kaaj chalay.

Ekta common misconception ekhane clear kore nei: **"Wide-column store" mane "Columnar OLAP store" na.** ClickHouse, BigQuery, ba Parquet holo analytical columnar storage jekhane ekta column er shob row pasapashi rakha hoy aggregation er jonno ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)). Wide-column store (Cassandra, ScyllaDB, HBase) holo **OLTP-oriented partitioned row store** — ekta partition key er under e hazar hazar sorted row thake, ar protiti row er column set sparse ba dynamic hote pare.

Real world e wide-column store bishal scale e chole: **Discord** trillions of chat messages store kore (Cassandra theke ScyllaDB te migrate kore p99 latency drastic komiyeche), **Apple** iCloud e 100,000+ Cassandra node chalay, **Netflix** global viewing history ar playback telemetry store kore, ar **Uber** driver location history ar trip logs e use kore.

## 2. Architecture & Visual Diagram

Cassandra ekta **masterless (peer-to-peer) ring architecture** follow kore. Protiti node functionally identical — kono primary, secondary, ba dedicated master node nai. Client jekono node e connect korte pare; shei node oi request er jonno **Coordinator** hisebe kaaj kore.

```mermaid
flowchart TB
  Client["Client App (Token-Aware Driver)"] -->|"CQL Write / Read"| N1

  subgraph Ring["Cassandra Token Ring (RF = 3, 3 AZs)"]
    direction LR
    N1["Node 1 - AZ-A (Coordinator)"]
    N2["Node 2 - AZ-B (Replica 1)"]
    N3["Node 3 - AZ-C (Replica 2)"]
    N4["Node 4 - AZ-A (Replica 3)"]
    N5["Node 5 - AZ-B"]
    N6["Node 6 - AZ-C"]
    N1 --- N2 --- N3 --- N4 --- N5 --- N6 --- N1
  end

  N1 -.->|"Murmur3 Hash -> Replicate"| N2
  N1 -.->|"Murmur3 Hash -> Replicate"| N3
  N1 -.->|"Murmur3 Hash -> Replicate"| N4

  subgraph NodeInternals["Inside Replica Node (LSM Write Path)"]
    direction TB
    CL["1. Append to CommitLog (Disk)"]
    MT["2. Insert into Memtable (RAM)"]
    SS["3. Flush to Immutable SSTables (Disk)"]
    COMP["4. Background Compaction"]
    CL --> MT --> SS --> COMP
  end

  N2 --> CL
```

**Diagram walkthrough:**

- **Token-Aware Client:** Client driver cluster er token ring topology age thekei jaane, tai she directly oi node e request pathay je partition tar owner (extra network hop bachay). Jodi onno node eo pathay, oi node **Coordinator** hoye baki kaaj kore.
- **Token Ring (RF = 3):** Partition key ke **Murmur3** hash function diye ekta 64-bit integer token e convert kora hoy. Ring e clockwise ghurte ghurte prothom 3 ta distinct availability zone (rack) er node e replica rakha hoy — ekhane Node 2 (AZ-B), Node 3 (AZ-C), ar Node 4 (AZ-A).
- **Leaderless Replication:** Coordinator parallel e 3 ta replica node ei write pathay. Kono leader election wait korte hoy na — ekta node down thakleo baki 2 ta node diye `LOCAL_QUORUM` write succeed kore.
- **LSM-Tree Node Internals:** Protiti replica node er bhitore write prothom e sequential disk file **CommitLog** e append hoy (durability er jonno), tarpor in-memory sorted structure **Memtable** e jay. Memtable full hole sheta disk e immutable **SSTable** file hisebe flush hoy, ar background **Compaction** purono SSTable gulo merge kore. Storage engine internals er full breakdown [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) module e ache.

## 3. Deep Dive & Working Mechanism

### 3.1 Ring Architecture, Vnodes, Gossip & Multi-DC Replication

Cassandra cluster er sob node ekta logical hash ring e thake. Default partitioner **Murmur3Partitioner** protiti partition key ke `-2^63` theke `+2^63 - 1` range er ekta 64-bit signed token e map kore.

Purono Cassandra te protiti physical machine er jonno shudhu 1 ta token thakto. Problem chilo: notun node add korle manual token calculation korte hoto, ar ekta node mara gele tar paser 1 ta node er upor puro recovery load porto. Ejonno **Virtual Nodes (vnodes)** ashlo ([Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)):

- Protiti physical node ring e ekta na, borong `num_tokens` shongkhok chhoto token range own kore.
- Legacy default chilo `num_tokens: 256`, kintu modern production best practice (Cassandra 4.0+/5.0) holo **`num_tokens: 16`** (with `allocate_tokens_for_local_replication_factor: 3`). Keno? 256 vnodes thakle 100-node cluster e streaming metadata massive hoye jay, ar duita node eksathe mara gele data loss er blast radius probability onek bere jay. `16` vnodes good balance dey — even data distribution plus faster repair ar bootstrap.

Node gulo eke oporer health ar topology kivabe jaane? Kono ZooKeeper ba etcd chhara-i **Gossip protocol** diye! Protiti 1 second e ekta node randomly 1–3 ta peer node er sathe cluster state exchange kore. Node dead kina bujhar jonno Cassandra fixed heartbeat timeout use kore na, borong **Phi Accrual Failure Detector** use kore — eta network jitter er history dekhe ekta continuous suspicion score (`phi`) calculate kore. Gossip ar failure detection er math [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection) module e bistarito ache.

**Multi-DC ar Rack-Aware Placement:**
Production e shobshomoy `NetworkTopologyStrategy` use korte hoy (`SimpleStrategy` shudhu local laptop test er jonno). Dhorun apnar US-East e 3 ta AZ ar EU-West e 3 ta AZ ache (`us_east: 3, eu_west: 3`). Jokhon US-East er ekta client write kore:

1. US-East coordinator locally 3 ta distinct AZ er replica te write pathay.
2. Coordinator **ekta** compressed message EU-West er ekta remote coordinator e pathay (cross-region WAN bandwidth 3x bachay), ar shei remote coordinator EU-West er 3 ta local replica te fan-out kore.
3. Client jodi `LOCAL_QUORUM` use kore, tahole US-East er 2 ta replica ack dilei client response peye jay (~2–5ms) — EU-West er 90ms WAN latency er jonno wait korte hoy na!

Jodi kono replica temporarily down thake, coordinator tar jonno **Hinted Handoff** (local disk e temporary hint file, default max 3 ghonta) store kore rakhe. Node abar up hole coordinator hint replay kore dey. Tarporo long outage (3 ghontar beshi) ba silent bit-rot fix korar jonno **Anti-Entropy Repair** (`nodetool repair`) chalate hoy, ja replica gulor moddhe **Merkle Trees** compare kore shudhu mismatched range sync kore.

### 3.2 Wide-Column Anatomy: Partition Keys vs Clustering Keys

Cassandra te data modeling bujhte hole physical storage layout ta mathay chobir moto clear thakte hobe. Ekta Cassandra table ke apni nested sorted map hisebe dekhte paren:

```text
Map<PartitionKey, SortedMap<ClusteringKey, Map<ColumnName, (Value, Timestamp, TTL)>>>
```

Table er `PRIMARY KEY` dui bhaage bibhokto:

```text
PRIMARY KEY ((partition_col_1, partition_col_2), clustering_col_1, clustering_col_2)
              \______________________________/  \________________________________/
                    Composite Partition Key              Clustering Columns
```

1. **Partition Key (Kothay data thakbe):** Inner parentheses er column gulo mile partition key banay (ekta column hole extra parentheses lage na). Er Murmur3 hash decide kore ring er kon node gulote ei partition store hobe. **Partition key chhara query korle Cassandra jane na kon node e jete hobe** — full cluster scan korte hoy.
2. **Clustering Columns (Partition er bhitore kivabe shajano thakbe):** Partition er bhitore protiti row clustering column onujayi disk e physically sorted thake (default `ASC`, `CLUSTERING ORDER BY` diye `DESC` kora jay). Er fole ekta partition er moddhe range query (`WHERE created_at >= '2026-10-01' LIMIT 50`) shudhu ekta contiguous disk slice read kore — memory te kono `ORDER BY` sorting lage na!
3. **Cells & Timestamps:** Protiti non-key column value er sathe ekta 64-bit microsecond **write timestamp** (ar optional **TTL**) store hoy. Row level e na, borong **cell level** e merge hoy.

**Golden Partition Size Rule:**
Cassandra te ekta single partition purotai ekta node e thake (ekta partition multiple node e split hoy na). Tai partition khub boro hoye gele shomoshya:
- **Target size:** 1 MB – 50 MB (hard safety ceiling **100 MB**).
- **Target row count:** 100,000 rows er niche.
- Jodi apni `PRIMARY KEY (channel_id, message_id)` den ar ekta active channel e 5 bochore 50 million message jome, tahole oi ekta partition 20 GB hoye jabe — compaction stall hobe, node OOM khabe, ar hot partition cluster er ekta slice ke slow kore debe. Solution holo **composite partition key diye time bucketing**: `PRIMARY KEY ((channel_id, bucket_month), message_id)`.

### 3.3 Query-First Data Modeling (Chebotko Method)

Relational database e amra **Entity-First** model kori: tables normalize kori (3NF), tarpor je query lagbe sheta `JOIN` ar secondary index diye chalai ([The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization)).

Cassandra te **JOIN nai, foreign key nai, ad-hoc GROUP BY nai**. Ar `ALLOW FILTERING` clause use kora mane cluster ke bola "shob node er shob SSTable scan kore filter koro" — production traffic e eta instant latency catastrophe.

Tai Cassandra te **Query-First Modeling** (Chebotko methodology) follow korte hoy:

1. **Application er shob query age list korun** (exact `WHERE`, `ORDER BY`, ar `LIMIT` shoho).
2. **Protiti unique access pattern er jonno alada table banan.** Dhorun chat app e 2 ta query ache:
   - Q1: "Get latest 50 messages in a channel" → `messages_by_channel_bucket` with `PRIMARY KEY ((channel_id, bucket_month), message_id)` and `CLUSTERING ORDER BY (message_id DESC)`.
   - Q2: "Get all channels a user belongs to, sorted by last activity" → `channels_by_user` with `PRIMARY KEY (user_id, last_active_at, channel_id)`.
   - Q3: "Look up a single message by message_id for moderation" → `messages_by_id` with `PRIMARY KEY (message_id)`.
3. **Denormalization ke bhoy paben na.** Disk sosta ar LSM-tree sequential write super fast. Same data 2–3 ta query table e duplicate kore rakha normal practice. Data sync rakhar jonno application layer e idempotent writes ba Cassandra logged batches (shudhu atomic cross-table sync er jonno, bulk loading er jonno na!) athoba [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) use kora hoy.

**Secondary Indexes & Materialized Views er shotti obostha:**
- **Legacy Secondary Index (2i):** Distributed scatter-gather query chalay (shob node ke jiggesh kore). High-cardinality column (jemon `email` ba `user_id`) e 2i dile latency explode kore.
- **Storage-Attached Indexes (SAI — Cassandra 5.0):** Modern replacement! SSTable er sathei lifecycle tied thake, low memory footprint, numeric range ar vector search support kore. Kintu ekhono **partition-scoped** query (`WHERE partition_key = ? AND indexed_col = ?`) er jonno best; cluster-wide scatter-gather avoid kora uchit.
- **Materialized Views (MV):** Cassandra er built-in MVs experimental mark kora hoyechilo karon base table ar view out-of-sync hoye jete pare without easy repair. Production e application-managed denormalized table onek beshi safe.

### 3.4 Tunable Consistency, Write Path & Read Path

Relational database e consistency generally fixed. Cassandra te apni **per-query** consistency level (CL) choose korte paren — ek-i table e user profile update `LOCAL_QUORUM` e ar analytics click counter `LOCAL_ONE` e chalate paren!

Strong consistency (read-after-write guarantee for a single partition) pabar formula:

```text
R + W > RF
```

Jekhane `RF` = Replication Factor, `W` = Write Consistency Level (koyta replica write ack korbe), ar `R` = Read Consistency Level (koyta replica read e respond korbe).

Dhorun `RF = 3`. Tahole `QUORUM = floor(3 / 2) + 1 = 2`.
- `W = QUORUM (2)` + `R = QUORUM (2)` → `2 + 2 = 4 > 3`. Pigeonhole principle onujayi, read set ar write set er moddhe **kompokkhe 1 ta replica common thakbei**, jar kache latest timestamp wala data ache!
- `W = ONE (1)` + `R = ONE (1)` → `1 + 1 = 2 <= 3`. Eventual consistency: ultra-low latency, 2 ta node down holeo kaaj chole, kintu stale data ashte pare.

| Consistency Level | Replicas Needed (RF=3) | Scope | Use Case & Trade-off |
|---|---|---|---|
| `ANY` | 1 (even a Hint) | Local | Writes only. Highest availability, kintu hint harale data lost — rarely recommended. |
| `ONE` / `LOCAL_ONE` | 1 | Global / Local DC | Telemetry, view counts, caching layer. Lowest latency, eventual consistency. |
| `QUORUM` | `floor(RF_total/2) + 1` | All DCs | Single-DC strong consistency. Multi-DC te cross-WAN latency add kore — avoid in multi-DC! |
| `LOCAL_QUORUM` | `floor(RF_local/2) + 1` (2) | Local DC | **Production default.** Strong consistency within local DC, 1 node failure tolerant, no WAN wait. |
| `EACH_QUORUM` | Local quorum in every DC | All DCs | Writes only. Multi-region strong durability chaile, kintu ekta DC down hole write fail kore. |
| `ALL` | Every replica (3) | All DCs | Zero fault tolerance (1 node down = outage). Almost never used in production OLTP. |
| `LOCAL_SERIAL` | Paxos quorum in local DC | Local DC | Lightweight Transactions (CAS) er consensus phase er jonno. |

Nicher sequence diagram ta dekhi kivabe `LOCAL_QUORUM` read execute hoy ar mismatch hole **Read Repair** kaaj kore:

```mermaid
sequenceDiagram
  participant App as Client App
  participant Coord as Coordinator Node
  participant R1 as Replica 1 (Fastest)
  participant R2 as Replica 2
  participant R3 as Replica 3

  App->>Coord: SELECT msg WHERE pk = X (CL = LOCAL_QUORUM)
  Coord->>R1: Direct Data Request (full row)
  Coord->>R2: Digest Request (hash of row)
  R1-->>Coord: Row Data (ts = 1700000200)
  R2-->>Coord: Digest Hash (mismatch!)
  Note over Coord: Digest mismatch detected -> Read Repair triggered
  Coord->>R2: Direct Data Request (full row)
  R2-->>Coord: Row Data (ts = 1700000100, stale)
  Note over Coord: Resolve conflict via Last-Write-Wins (ts 200 > ts 100)
  Coord-->>App: Return Latest Row (ts = 1700000200)
  Coord->>R2: Async Read Repair Write (ts = 1700000200)
```

**Read Path under the hood (ekta single node e):**
Write path super fast (CommitLog + Memtable = pure sequential I/O), kintu read path e multiple SSTable check korte hote pare. Fast rakhar jonno protiti node 5 ta step follow kore:
1. **Memtable** check kore (in-memory latest writes).
2. **Row Cache** (optional, hot partitions er jonno) check kore.
3. Protiti SSTable er **Bloom Filter** check kore ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)) — Bloom filter "NO" bolle oi SSTable disk theke porai lage na (99% unnecessary disk reads skip hoy).
4. **Key Cache** ba **Partition Summary + Partition Index** dekhe exact byte offset ber kore.
5. Matching SSTables + Memtable er cell gulo timestamp onujayi merge kore highest timestamp (**Last-Write-Wins**) pick kore.

**LWW & Clock Skew Warning:** Cell timestamp default e client ba coordinator er wall clock theke ashe. Dui node er clock 50ms out-of-sync hole notun write er timestamp purono write er cheye chhoto hoye silent data overwrite hoye jete pare! Tai NTP/Chrony tight clock sync mandatory ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).

### 3.5 Tombstones, Garbage Collection & Compaction Strategies

Cassandra production incident gulor moddhe top 1–2 number karon holo **Tombstones**.

Jehetu SSTables **immutable** (disk e lekhar por edit kora jay na), apni jokhon `DELETE FROM messages WHERE ...` chalan, Cassandra disk theke bytes erase kore na. Borong she ekta special marker row/cell write kore jake bole **Tombstone** (jar value = "deleted" ar sathe deletion timestamp thake).

Tombstone shudhu explicit `DELETE` theke ashe na! 4 ta hidden source ache:
1. **Explicit `DELETE`** (row delete, range delete, ba single column delete).
2. **Inserting `NULL` values:** Apni jodi `INSERT INTO users (id, name, phone) VALUES (?, 'Rafiq', NULL)` chalan, Cassandra `phone` column er jonno ekta **cell tombstone** write kore! Fix: `NULL` column bind na kore `UNSET` pathan.
3. **TTL expiration:** `USING TTL 86400` diye lekha data expire hole tombstone e convert hoy.
4. **Overwriting non-frozen collections:** `UPDATE users SET tags = {'a', 'b'}` (non-frozen `SET`/`LIST`/`MAP`) purono collection clear korar jonno prothom e ekta collection tombstone write kore, tarpor notun item insert kore!

**Tombstone keno cluster mere fele?**
Read query jokhon ekta partition scan kore, takhon live rows er pasapashi shob **tombstone** o memory te load kore merge korte hoy jate purono SSTable er deleted value abar fire na ashe.
- `tombstone_warn_threshold` (default **1,000**): ekta query 1,000+ tombstone scan korle log e warning mare ar p99 latency jump kore.
- `tombstone_failure_threshold` (default **100,000**): 100,000 tombstone cross korle query crash kore (`TombstoneOverwhelmingException`) node ke OOM theke bachanor jonno!

**`gc_grace_seconds` ar Zombie Data Resurrection:**
Tombstone kobe disk theke permanently muche jay? Dui ta condition meet korle:
1. Tombstone er boyosh **`gc_grace_seconds`** (default **864,000 seconds = 10 days**) paar hoyeche.
2. **Compaction** oi tombstone wala SSTable ar original data wala SSTable ke eksathe merge koreche.

10 din wait korar karon ki? Dhorun Node 3 5 din down chilo. Day 2 te ekta row delete holo (Node 1 ar Node 2 tombstone pelo). Jodi Node 1 ar Node 2 Day 3 tei tombstone muche felto, tahole Day 5 e Node 3 up hoye purono row ta repair/read-repair er madhyome Node 1 ar 2 te abar copy kore dito — **deleted data bhoot hoye fire ashto (Zombie Data)**! Tai **rule:** protiti `gc_grace_seconds` window er moddhe (e.g., weekly) `nodetool repair` chalano mandatory.

**Compaction Strategies — Workload Onujayi Choice:**

| Strategy | Mechanism | Space Overhead | Best Workload | Key Trade-off |
|---|---|---|---|---|
| **STCS** (Size-Tiered) | Similar-size SSTables group kore boro SSTable e merge kore | Up to **50%** free disk lagbe | Write-heavy, general purpose | Boro SSTable rare compact hoy; tombstones long time atke thakte pare. |
| **LCS** (Leveled) | Fixed-size SSTables (default 160 MB) non-overlapping levels (L0, L1, L2...) e rakhe | ~**10%** | Read-heavy (~90% reads hit 1 SSTable), frequent updates | High write/compaction I/O amplification (NVMe SSD strongly recommended). |
| **TWCS** (Time-Window) | Time bucket (e.g., 1 day) onujayi SSTable group kore; old bucket ar compact kore na | ~**10–20%** | Time-series, logs, IoT, uniform-TTL ephemeral data | Shob row uniform TTL e expire hole puro SSTable file ekbare drop hoy (zero tombstone scan!). |
| **UCS** (Unified — Cassandra 5.0) | Density-based sharding unifying STCS & LCS behavior | Configurable (~15–25%) | Mixed OLTP workloads on modern Cassandra 5.0 | Reduces manual compaction tuning; replaces STCS/LCS in new deployments. |

### 3.6 Lightweight Transactions (LWT) & Paxos

Standard Cassandra writes blind upsert (LWW) — kono read-before-write check nai. Kintu majhe majhe apnar **Compare-And-Set (CAS)** lage:
- User registration: `INSERT INTO users_by_email (email, user_id) VALUES (?, ?) IF NOT EXISTS`
- State machine transition: `UPDATE orders SET status = 'PAID' WHERE order_id = ? IF status = 'PENDING'`

Cassandra eta support kore **Lightweight Transactions (LWT)** diye, jar bhitore **Paxos consensus protocol** chole ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)).

Classic Cassandra LWT e **4 ta network round-trip** (4 RTT) lage:
1. **Prepare / Promise:** Coordinator ekta unique ballot (time-UUID) niye replica quorum er kache permission chay ("amar theke boro ballot keu accept korbe na").
2. **Read / Results:** Coordinator current row read kore check kore `IF` condition true kina. False hole ekhanei `[applied] = false` ar current values return kore dey.
3. **Propose / Accept:** Condition true hole coordinator notun value propose kore; quorum accept korle consensus lock hoy.
4. **Commit / Acknowledge:** Final accepted mutation normal write path (CommitLog + Memtable) e apply hoy.

*(Note: Cassandra 4.1+ e **Paxos v2** enable korle common case e eta 4 RTT theke **2 RTT** te neme ashe, ar Cassandra 5.0 er upcoming **Accord** protocol multi-partition ACID transactions 1 RTT te anar dike egocche.)*

**LWT er cost ar rules:**
- Normal `LOCAL_QUORUM` write er cheye **~4x beshi latency** ar dramatically lower throughput.
- Consistency level duita set korte hoy: **Serial Consistency** (`LOCAL_SERIAL` recommended) Paxos phase er jonno, ar normal consistency (`LOCAL_QUORUM`) commit phase er jonno.
- **Cardinal Rule:** Ek-i partition e kokhono LWT ar non-LWT write mix korben na! Non-LWT write Paxos ballot bypass kore direct SSTable e likhe dey, jar fole linearizability bhenge jay.

### 3.7 ScyllaDB: Shard-Per-Core Architecture

Apache Cassandra Java (JVM) te lekha. Huge scale e Cassandra chalate giye engineering team gulo 3 ta boro betha pay:
1. **JVM Garbage Collection (GC) pauses:** 32 GB heap e stop-the-world GC pause hole ekta node 200ms–2s freeze hoye jay — p99 latency spike kore.
2. **OS Page Cache vs JVM Heap inefficiency:** Data OS page cache theke JVM heap e copy hoy, cross-thread lock contention high-core CPU (64–128 cores) ke under-utilize kore.
3. **Compaction I/O storm:** Heavy compaction cholle query latency degrade hoy.

**ScyllaDB** holo Apache Cassandra er wire-protocol ar CQL-compatible **C++ rewrite**, ja **Seastar** asynchronous framework er upor built. Er core innovation gulo:

```mermaid
flowchart LR
  subgraph Cass["Apache Cassandra (JVM Thread Pool)"]
    direction TB
    CT["Shared Thread Pool (Locks & Context Switches)"]
    HEAP["Shared JVM Heap (GC Pauses)"]
    OSPC["OS Page Cache (Double Buffering)"]
    CT --> HEAP --> OSPC
  end

  subgraph Scylla["ScyllaDB (Shared-Nothing Shard-Per-Core)"]
    direction TB
    C0["Core 0: Own RAM + Row Cache + I/O Queue"]
    C1["Core 1: Own RAM + Row Cache + I/O Queue"]
    C2["Core 2: Own RAM + Row Cache + I/O Queue"]
    MSG["Lock-Free Message Passing (Only if cross-shard)"]
    C0 -.-> MSG
    C1 -.-> MSG
    C2 -.-> MSG
  end
```

- **Shard-Per-Core (Shared-Nothing):** Ekta 32-core server e ScyllaDB 32 ta isolated **shard** chalay — protiti CPU core e 1 ta pinned thread, jar nijer dedicated RAM slice, nijer row cache, ar nijer NVMe disk I/O queue ache. Kono mutex lock nai, kono context switch nai, ar C++ howay **zero JVM GC pause**!
- **Userspace I/O Scheduler:** ScyllaDB OS page cache bypass kore direct async I/O (`io_uring` / `O_DIRECT`) kore, ar nijer I/O scheduler diye user query ar background compaction er disk bandwidth dynamically isolate kore. Compaction cholleo query p99 flat thake.
- **Modern ScyllaDB Enhancements (2024–2026):** ScyllaDB topology ar schema management ke Gossip theke **Raft** e niye esheche (zero schema disagreement during concurrent `ALTER TABLE`), static vnodes er jaygay dynamic **Tablets** introduce koreche (minute er moddhe elastic scale-out), ar built-in **Alternator** API diye DynamoDB-compatible workload o run korte pare.
- **Real-world benchmark:** **Discord** 2023 e tader trillions of messages cluster **177 Cassandra nodes theke matro 72 ScyllaDB nodes** e migrate kore — historical message read p99 latency **40–125 ms theke 15 ms** e neme ashe ar daily GC pause incident zero te chole jay.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Query-First CQL Schema Design (Chat System with Bucketing & TWCS)

Nicher CQL schema ta ekta production messaging system er jonno query-first modeling dekhay. Lokkho korun kivabe `bucket_month` diye partition size bound kora hoyeche, `CLUSTERING ORDER BY` diye latest messages age shajano hoyeche, ar ephemeral audit/telemetry table e `TWCS` use kora hoyeche.

```sql
-- 1. Keyspace with rack/AZ-aware replication across two data centers
CREATE KEYSPACE IF NOT EXISTS chat_prod
WITH replication = {
  'class': 'NetworkTopologyStrategy',
  'us_east': 3,
  'eu_west': 3
}
AND durable_writes = true;

-- 2. Query Q1: Fetch latest N messages in a channel (paginated by month bucket)
-- Partition key = (channel_id, bucket_month) prevents unbounded wide partitions.
-- Clustering key = message_id (TimeUUID) sorted DESC for zero-sort timeline reads.
CREATE TABLE IF NOT EXISTS chat_prod.messages_by_channel_bucket (
  channel_id   uuid,
  bucket_month text,       -- Format: 'YYYY-MM', e.g. '2026-12'
  message_id   timeuuid,   -- Globally unique + monotonically sortable by creation time
  sender_id    uuid,
  body         text,
  attachments  frozen<list<text>>, -- Frozen avoids collection tombstone storms on update
  edited_at    timestamp,
  PRIMARY KEY ((channel_id, bucket_month), message_id)
) WITH CLUSTERING ORDER BY (message_id DESC)
  AND compaction = {
    'class': 'TimeWindowCompactionStrategy',
    'compaction_window_unit': 'DAYS',
    'compaction_window_size': '7'
  }
  AND gc_grace_seconds = 864000 -- 10 days; run weekly nodetool repair
  AND compression = {
    'class': 'LZ4Compressor',
    'chunk_length_in_kb': '16'  -- Smaller chunks lower read amplification for point lookups
  };

-- 3. Query Q2: List a user's joined channels (separate denormalized table)
CREATE TABLE IF NOT EXISTS chat_prod.channels_by_user (
  user_id      uuid,
  channel_id   uuid,
  channel_name text,
  role         text,
  joined_at    timestamp,
  PRIMARY KEY ((user_id), channel_id)
) WITH compaction = {
    'class': 'LeveledCompactionStrategy', -- Read-heavy, frequently updated membership table
    'sstable_size_in_mb': '160'
  };

-- 4. Unique channel handle reservation using Lightweight Transaction (Paxos CAS)
CREATE TABLE IF NOT EXISTS chat_prod.channel_handles (
  handle       text PRIMARY KEY,
  channel_id   uuid,
  created_by   uuid,
  created_at   timestamp
);

-- Atomic uniqueness check: succeeds ONLY if handle does not already exist
-- Execute with Serial Consistency = LOCAL_SERIAL and Consistency = LOCAL_QUORUM
INSERT INTO chat_prod.channel_handles (handle, channel_id, created_by, created_at)
VALUES ('engineering-general', 550e8400-e29b-41d4-a716-446655440000, 123e4567-e89b-12d3-a456-426614174000, toTimestamp(now()))
IF NOT EXISTS;
```

Ekhane 3 ta production detail khub important: prothomoto, `attachments` ke `frozen<list<text>>` kora hoyeche jate puro list ekta single cell hisebe store hoy ar update korle hidden collection tombstone create na hoy. Ditiyoto, `messages_by_channel_bucket` e `TimeWindowCompactionStrategy` use kora hoyeche (append-only time-ordered data), kintu `channels_by_user` e `LeveledCompactionStrategy` (read-heavy updates). Tritiyoto, `LZ4Compressor` e `chunk_length_in_kb: 16` dile chhoto read e disk theke kom extra data decompress korte hoy.

### 4.2 Production TypeScript Client with Token-Aware Routing & Tunable Consistency

Nicher TypeScript module ta `cassandra-driver` diye production-grade client configuration, prepared statements, `LOCAL_QUORUM` read/write, ar `LOCAL_SERIAL` LWT handling dekhay.

```ts
// chat-store.ts — Production Cassandra / ScyllaDB repository (Node.js 20+)
import { Client, auth, policies, types } from 'cassandra-driver';

const LOCAL_DC = process.env.CASSANDRA_LOCAL_DC ?? 'us_east';
const CONTACT_POINTS = (process.env.CASSANDRA_HOSTS ?? '10.0.1.10,10.0.1.11').split(',');
const KEYSPACE = 'chat_prod';
const QUERY_TIMEOUT_MS = 2_000;
const MAX_PAGE_SIZE = 50;

export interface ChatMessage {
  channelId: string;
  bucketMonth: string;
  messageId: string;
  senderId: string;
  body: string;
  attachments: readonly string[];
}

export function createCassandraClient(): Client {
  // TokenAwarePolicy routes directly to a replica owning the partition key,
  // avoiding an extra coordinator hop inside the cluster.
  const loadBalancing = new policies.loadBalancing.TokenAwarePolicy(
    new policies.loadBalancing.DCAwareRoundRobinPolicy(LOCAL_DC),
  );

  // Speculative execution retries a slow read on another replica after p99 threshold
  // ONLY for idempotent queries (never for non-idempotent writes or LWTs).
  const speculativeExecution =
    new policies.speculativeExecution.ConstantSpeculativeExecutionPolicy(150, 2);

  return new Client({
    contactPoints: CONTACT_POINTS,
    localDataCenter: LOCAL_DC,
    keyspace: KEYSPACE,
    authProvider: new auth.PlainTextAuthProvider(
      process.env.CASSANDRA_USER ?? 'app_user',
      process.env.CASSANDRA_PASSWORD ?? '',
    ),
    policies: {
      loadBalancing,
      speculativeExecution,
      retry: new policies.retry.RetryPolicy(),
    },
    socketOptions: {
      connectTimeout: 5_000,
      readTimeout: QUERY_TIMEOUT_MS,
    },
    queryOptions: {
      prepare: true, // Always use prepared statements to avoid CQL re-parsing
      consistency: types.consistencies.localQuorum,
    },
  });
}

function getBucketMonth(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export async function insertMessage(
  client: Client,
  channelId: string,
  senderId: string,
  body: string,
  attachments?: readonly string[],
): Promise<string> {
  if (!body.trim()) {
    throw new Error('Message body cannot be empty');
  }

  const now = new Date();
  const bucketMonth = getBucketMonth(now);
  const messageId = types.TimeUuid.fromDate(now);

  // Use types.unset instead of null when optional fields are absent
  // so Cassandra does NOT write unnecessary cell tombstones.
  const attachmentsParam = attachments && attachments.length > 0 ? [...attachments] : types.unset;

  const query = `
    INSERT INTO messages_by_channel_bucket
      (channel_id, bucket_month, message_id, sender_id, body, attachments)
    VALUES (?, ?, ?, ?, ?, ?)
  `;

  await client.execute(
    query,
    [channelId, bucketMonth, messageId, senderId, body, attachmentsParam],
    {
      prepare: true,
      consistency: types.consistencies.localQuorum,
      isIdempotent: true, // Safe to retry on transient network timeout
    },
  );

  return messageId.toString();
}

export async function fetchRecentMessages(
  client: Client,
  channelId: string,
  bucketMonth: string,
  limit: number = MAX_PAGE_SIZE,
): Promise<ChatMessage[]> {
  const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
  const query = `
    SELECT channel_id, bucket_month, message_id, sender_id, body, attachments
    FROM messages_by_channel_bucket
    WHERE channel_id = ? AND bucket_month = ?
    LIMIT ?
  `;

  const result = await client.execute(query, [channelId, bucketMonth, safeLimit], {
    prepare: true,
    consistency: types.consistencies.localQuorum,
    isIdempotent: true,
  });

  return result.rows.map((row) => ({
    channelId: String(row.get('channel_id')),
    bucketMonth: String(row.get('bucket_month')),
    messageId: String(row.get('message_id')),
    senderId: String(row.get('sender_id')),
    body: String(row.get('body')),
    attachments: (row.get('attachments') as string[] | null) ?? [],
  }));
}

export async function reserveChannelHandle(
  client: Client,
  handle: string,
  channelId: string,
  createdBy: string,
): Promise<{ reserved: boolean; existingChannelId?: string }> {
  const normalized = handle.trim().toLowerCase();
  const query = `
    INSERT INTO channel_handles (handle, channel_id, created_by, created_at)
    VALUES (?, ?, ?, toTimestamp(now()))
    IF NOT EXISTS
  `;

  // LWT requires explicit serialConsistency (LOCAL_SERIAL) and is NOT idempotent
  // for blind retries because an ambiguous timeout may have already applied.
  const result = await client.execute(query, [normalized, channelId, createdBy], {
    prepare: true,
    consistency: types.consistencies.localQuorum,
    serialConsistency: types.consistencies.localSerial,
    isIdempotent: false,
  });

  const firstRow = result.first();
  const applied = Boolean(firstRow?.get('[applied]'));
  if (!applied) {
    return {
      reserved: false,
      existingChannelId: firstRow ? String(firstRow.get('channel_id')) : undefined,
    };
  }

  return { reserved: true };
}
```

Ei code e 4 ta senior-level engineering habit dekha jacche:
1. **`types.unset` instead of `null`:** Optional `attachments` khali thakle `null` pathale Cassandra tombstone likhto; `types.unset` pathale oi column untouched thake.
2. **`TokenAwarePolicy` + `prepare: true`:** Driver partition key hash kore direct replica node e pathay (latency 1–2ms komay ar coordinator CPU bachay).
3. **`isIdempotent: false` on LWT:** Paxos CAS timeout hole blind retry korle subtle bug hote pare (age apply hoye thakleo retry `[applied] = false` dekhte pare), tai LWT e speculative execution off rakha hoy.
4. **Hard `safeLimit` cap:** Unbounded `SELECT` diye client jate puro partition memory te pull na kore.

### 4.3 Production Node Configuration (`cassandra.yaml` Essentials)

Cluster deploy korar shomoy default config rekhe dile production e dhora khaben. Nicher `cassandra.yaml` snippet ta shobcheye critical guardrails set kore:

```yaml
# cassandra.yaml — Essential production settings (Cassandra 4.1 / 5.0)
cluster_name: "chat_prod_cluster"

# 16 vnodes with token allocation avoids 256-vnode streaming overhead & blast radius
num_tokens: 16
allocate_tokens_for_local_replication_factor: 3

# Rack & DC awareness (reads cassandra-rackdc.properties per node)
endpoint_snitch: GossipingPropertyFileSnitch

# Tombstone guardrails: surface bad access patterns early before OOM kills a node
tombstone_warn_threshold: 1000
tombstone_failure_threshold: 100000

# Strict timeouts prevent slow queries from piling up threads
read_request_timeout: 5000ms
range_request_timeout: 10000ms
write_request_timeout: 2000ms
cas_contention_timeout: 1000ms

# Hinted handoff buffers writes for temporarily down nodes (max 3 hours)
hinted_handoff_enabled: true
max_hint_window: 3h
hinted_handoff_throttle: 1024KiB

# Keep compaction from starving client read/write I/O on NVMe SSDs
compaction_throughput: 128MiB/s
concurrent_compactors: 4

# Enable Paxos v2 (Cassandra 4.1+) to cut LWT round trips from 4 RTT to 2 RTT
paxos_variant: v2
```

Lokkho korun `paxos_variant: v2` enable koray LWT latency prai ordhek hoye jay, ar `GossipingPropertyFileSnitch` chara `NetworkTopologyStrategy` kon node kon AZ te ache sheta bujhte pare na.

## 5. System Designer's Trade-offs

Wide-column store choose korar age onno database gulor sathe head-to-head comparison dekha khub joruri:

| Dimension | Apache Cassandra | ScyllaDB | Amazon DynamoDB | PostgreSQL | MongoDB |
|---|---|---|---|---|---|
| **Architecture** | Peer-to-peer leaderless ring (JVM) | Peer-to-peer shard-per-core (C++) | Managed partitioned KV + Raft replicas | Single-primary + read replicas | Primary-secondary replica sets + sharding |
| **Write Throughput** | Massive linear horizontal scale | Extreme (2–5x per node vs Cassandra) | Massive (auto-scaled, pay per WCU) | High vertically, harder horizontally | High (sharded), moderate per shard |
| **Query Flexibility** | Low (partition key required, no JOINs) | Low (same CQL model as Cassandra) | Low-Medium (PK/SK + GSIs/LSIs) | Full SQL, JOINs, ad-hoc queries | Rich document queries, aggregation pipeline |
| **Consistency Model** | Tunable per query (eventual to quorum, LWT) | Tunable per query + Raft topology | Eventual or Strong (single-region), ACID tx | Full ACID, Serializable / Snapshot | Tunable write/read concern, multi-doc ACID |
| **p99 Latency Predictability** | Medium (JVM GC & compaction spikes) | Very High (sub-10ms flat p99, no GC) | Very High (single-digit ms SLA) | High (until lock contention or bloat) | High (watch working set vs RAM) |
| **Operational Overhead** | High (compaction, repairs, JVM tuning) | Medium-High (simpler tuning or Cloud) | Near-Zero (fully serverless/managed) | Low-Medium (RDS/Aurora simplifies) | Low-Medium (Atlas simplifies) |
| **Best Fit Workload** | Multi-DC write-heavy logs, messaging, IoT | Ultra-low-latency high-scale CQL / DynamoDB | Serverless AWS apps, predictable KV | Core transactional OLTP, relational data | Evolving JSON schemas, catalogs, CMS |

### When to use Cassandra / ScyllaDB

- **Massive write-heavy workload:** 50,000 to 10,000,000+ writes/sec jekhane single-primary DB vertical limit hit korbe.
- **Active-active multi-region availability:** US, EU, ar Asia — shob region thekei local low-latency write accept korte hobe, ar ekta region puro down holeo baki region cholte thakbe.
- **Predictable, well-known access patterns:** Time-ordered feeds, chat message history, IoT sensor ingestion, user activity timelines, fraud feature stores.
- **Linear horizontal scalability:** Data 10 TB theke 500 TB barle just node add kore scale korte chan without app-level sharding rewrite.

### When NOT to use Cassandra / ScyllaDB

- **Ad-hoc analytics or complex JOINs:** Product team jodi protidin notun filter, `GROUP BY`, ar multi-table `JOIN` chay, tahole Cassandra nightmare hoye jabe.
- **Multi-row ACID transactions:** Banking ledger, inventory decrement across multiple accounts, ba complex relational integrity lagle Cassandra bhul tool.
- **Small scale (< 1 TB data, < 10k QPS):** 3-node minimum cluster + repair + monitoring overhead ekta chhoto product er jonno pure waste.
- **Queue / Job broker workload:** Frequently insert kore instantly delete korle tombstone storm toiri hoy — queue er jonno Kafka ba RabbitMQ use korun.

### Pros

- **Zero single point of failure:** Leaderless design mane kono primary failover downtime nai.
- **Linear scalability:** Node double korle throughput ar storage capacity prai linear bhabe double hoy.
- **Per-query tunable consistency:** Ek-i database e critical flow strong (`LOCAL_QUORUM`) ar non-critical flow ultra-fast (`LOCAL_ONE`) e chalano jay.
- **Multi-DC native replication:** Active-active cross-region writes out of the box built-in.

### Cons

- **Rigid query-first schema:** Notun query pattern ashle notun denormalized table banate hoy ar historical data backfill korte hoy.
- **High operational complexity:** Periodic `nodetool repair`, compaction monitoring, disk headroom management, ar Cassandra te JVM tuning lagbe.
- **Expensive deletes & LWTs:** Tombstones read performance nosto kore; Paxos LWTs latency 4x bariye dey.
- **No multi-partition ACID (in standard CQL):** Cross-table consistency application layer e handle korte hoy.

### Alternatives

- **[Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb):** AWS e thakle ar ops team chhoto hole zero-ops serverless alternative (ScyllaDB Cloud o managed option dey).
- **[NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql):** CockroachDB, TiDB, ba Google Spanner — horizontal scale + multi-region + full SQL ar ACID transactions chaile.
- **[Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases):** TimescaleDB ba InfluxDB — heavy time-series aggregation, downsampling, ar Gorilla compression lagle.
- **[Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses):** ClickHouse ba BigQuery — billions of rows er upor fast analytical `SUM`/`AVG`/`GROUP BY` er jonno.
- **[Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive):** High-throughput append-only event stream ba queue semantics er jonno (Cassandra ke queue hisebe use korben na).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Unbounded partitions (wide partition anti-pattern).**
  *Symptom:* Ekta specific tenant ba channel er query p99 latency 5ms theke 4 second e jump kore, compaction stall hoy, ar ekta specific node bar bar OOM crash kore.
  *Root cause:* Partition key hisebe high-volume entity (`channel_id` ba `sensor_id`) use kora hoyeche kono time bucket chhara — 1 ta partition 500 MB–5 GB hoye gese.
  *Fix:* Composite partition key diye time/synthetic bucketing korun (jemon `(channel_id, bucket_month)`), ar `nodetool tablestats` / Prometheus metrics e `MaxPartitionSize` 100 MB er niche monitor korun.

- **Tombstone storm from `NULL` inserts or queue-like delete patterns.**
  *Symptom:* Read query suddenly `TombstoneOverwhelmingException` diye fail kore, CPU ar GC spike kore, jodio table e live row matro 50 ta!
  *Root cause:* Application delete-heavy queue pattern chalacche, athoba ORM protiti insert e empty fields ke `NULL` bind kore hazar hazar cell tombstone banacche.
  *Fix:* Cassandra ke kokhono queue hisebe use korben na; client code e `NULL` er bodole `UNSET` bind korun; ephemeral data te uniform TTL + `TWCS` use korun; `tombstone_warn_threshold` alert monitor korun.

- **Using `ALLOW FILTERING` or large `IN (...)` queries across partitions.**
  *Symptom:* Staging e 1,000 row te query 3ms e chole, kintu production e 100M row te cluster CPU 100% hoye timeout cascade shuru hoy.
  *Root cause:* `ALLOW FILTERING` full-table scan kore; `WHERE pk IN (id1, id2, ..., id500)` ekta single coordinator ke 500 ta partition er fan-out bottleneck baniye fele.
  *Fix:* Query pattern er jonno dedicated denormalized table banan; multi-partition lookup lagle application theke async concurrent single-partition queries (`Promise.all` with bounded concurrency) pathan jate Token-Aware routing parallel e kaaj kore.

- **Skipping `nodetool repair` beyond `gc_grace_seconds` (Zombie data resurrection).**
  *Symptom:* Mash khanek age delete kora user record ba revoked token hothat production e abar dekha jay!
  *Root cause:* Ekta node down chilo, tombstone expire hoye `gc_grace_seconds` (10 days) er por active nodes theke purge hoye gese, ar regular anti-entropy repair chalano hoy nai.
  *Fix:* Automated incremental repair (jemon Cassandra Reaper ba ScyllaDB Manager) schedule korun jate protiti table every 3–5 days e repair hoy — always well within `gc_grace_seconds`.

- **Overusing Lightweight Transactions (LWT) on hot keys or mixing LWT with normal writes.**
  *Symptom:* Throughput 10x drop kore, `WriteTimeoutException` (`CAS` contention) bere jay, ar rarely stale state overwrite hoye inconsistency dekha jay.
  *Root cause:* Protiti write e Paxos consensus chalano hocche (4 RTT / 2 RTT), athoba ek service LWT (`IF`) ar onno service normal blind `UPDATE` same partition e chalacche.
  *Fix:* LWT shudhu rare, low-contention uniqueness check (sign-up, claim handle) e shima-boddho rakhun; same table/partition e LWT ar non-LWT kokhono mix korben na; high-contention ACID lagle PostgreSQL/NewSQL use korun.

- **Using `QUORUM` instead of `LOCAL_QUORUM` in multi-DC clusters.**
  *Symptom:* Second region add korar shathe shathe shob API endpoint er p50 latency 4ms theke 110ms e jump kore, ar remote region e network glitch hole local region eo outage hoy.
  *Root cause:* `QUORUM` shob DC er total replica count er majority chay, tai protiti request ke cross-ocean WAN round-trip wait korte hoy.
  *Fix:* Multi-DC deployment e always `LOCAL_QUORUM` (ar LWT e `LOCAL_SERIAL`) use korun; cross-region replication asynchronously background e cholbe.

### 1-Minute Cheat Sheet

- **Leaderless Ring:** Peer-to-peer architecture (no SPOF); jekono node **Coordinator** hote pare; Murmur3 hash + **vnodes (`num_tokens: 16`)** ring e data distribute kore.
- **Wide-Column != Columnar OLAP:** Cassandra holo partitioned sorted-row OLTP store, analytical column store (ClickHouse/Parquet) na.
- **Primary Key Anatomy:** `PRIMARY KEY ((partition_keys), clustering_keys)` — partition key bole **kon node**, clustering key bole **partition er bhitore sort order**.
- **Partition Hygiene:** Ekta partition always < 100 MB ar < 100k rows rakhun; time-series ba chat data te composite partition key diye **bucketing** (`(channel_id, YYYY-MM)`) korun.
- **Query-First Modeling:** No JOINs, no `ALLOW FILTERING` — protiti query pattern er jonno alada denormalized table banan.
- **Tunable Consistency:** `R + W > RF` = strong consistency. Production multi-DC default holo **`RF = 3` + `LOCAL_QUORUM` (R=2, W=2)**.
- **Tombstones = Silent Killer:** Immutable SSTables e `DELETE`, TTL expiry, `NULL` bind, ar non-frozen collection overwrite tombstone banay; `NULL` er jaygay `UNSET` pathan.
- **Repair & `gc_grace_seconds`:** Default 10 din; er bhitore periodic `nodetool repair` na chalale **zombie data** fire ashte pare.
- **Compaction Match:** Write-heavy → **STCS** (50% disk headroom), Read-heavy → **LCS** (10% headroom), Uniform-TTL time-series → **TWCS** (clean file drops), Cassandra 5.0 mixed → **UCS**.
- **LWT (Paxos):** CAS (`IF NOT EXISTS`) ~4x slower (2–4 RTT); use `LOCAL_SERIAL`, hot key e avoid korun, ar normal write er sathe mix korben na.
- **ScyllaDB:** C++ + Seastar **shard-per-core** drop-in Cassandra replacement — zero JVM GC pauses, lock-free per-core queues, Raft topology, ar dramatically lower p99 latency.
