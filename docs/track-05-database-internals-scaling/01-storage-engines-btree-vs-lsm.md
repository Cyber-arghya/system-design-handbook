---
title: "Storage Engines: B-Trees vs LSM-Trees"
description: "How databases store bytes on disk: pages, buffer pools, WAL, B-Tree in-place updates, LSM-Trees, compaction, Bloom filters, and amplification trade-offs."
---

# Storage Engines: B-Trees vs LSM-Trees

> Database er query slow naki fast, write throughput 10k/s naki 200k/s, disk wear koto beshi — shob kichur mul uttor lukiye thake storage engine er bhitore. Ei module e amra dekhbo B-Tree ar LSM-Tree kivabe disk e byte lekhe ar pore, ar keno ekta engine sob workload e jit-te pare na.

**Prerequisites:** [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta IoT telemetry platform ache jekhane 500,000 device proti second e GPS ar temperature event pathacche — mane roughly **150,000 writes/sec**. Apni standard PostgreSQL ba MySQL InnoDB table e UUID primary key diye row insert kora shuru korlen. Prothom 2 din shob bhalo chollo. Tritiyo din, jokhon table 300 GB cross korlo ar index ar RAM e fit holo na, tokhon hothat write latency p99 8ms theke **450ms** e jump korlo, ar SSD er IOPS 100% saturate hoye gelo.

Ulto scenario bhabun: apnar ekta e-commerce order ledger ache jekhane 90% traffic holo point lookup (`WHERE order_id = ?`) ar short range scan (`WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`). Apni write-heavy benchmark dekhe ekta LSM-based key-value store choose korlen, kintu compaction cholar shomoy read p99 latency 4ms theke **180ms** e spike korche, ar range scan er CPU usage double hoye geche.

Dui ta problem er mul karon ek-i: **disk I/O er physics**.

RAM e random byte access korte lage ~100 nanosecond. NVMe SSD te 4 KB random read e lage ~50–100 microsecond (praye 1,000x slower), ar spinning HDD te 5–10 millisecond (100,000x slower). Echaro ekta critical sottyo ache: **sequential disk I/O random disk I/O er cheye orders of magnitude faster ar SSD er flash block er jonno onek beshi friendly** (SSD te chhoto random overwrite korle internal garbage collection ar write amplification bere jay).

Ekta simple library analogy diye bujhi:

- **B-Tree (Update-in-Place):** Bhaben ekta encyclopedia jar protiti volume alphabetically sorted. Notun ekta entry ("Dhaka") add korte hole apnake thik `D` volume er thik page ta khuje ber korte hobe, okhane jayga thakle likhte hobe, ar page bhore gele page ta duibhage bhag (split) kore index update korte hobe. Pora khub fast — apni direct volume ar page e chole jete paren. Kintu bar bar majhkhane likhte gele onek page ultate hoy (random writes).
- **LSM-Tree (Log-Structured Merge-Tree):** Bhaben ekta notebook jekhane apni protiti notun note khali shesh page e sequential bhabe likhe jan — kono page khujte hoy na, likha lightning fast. Jokhon notebook bhore jay, apni sheta alphabetically sort kore ekta immutable file baniye shelf e rekhe den. Pora ektu kothin — karon latest value ta current notebook e thakte pare, ba shelf er koyekta purono sorted file er kono ektate thakte pare. Tai majhe majhe apni purono file gulo merge (compact) kore duplicate muche felen.

Ei duita design philosophy — **update-in-place B-Tree** vs **append-only LSM-Tree** — modern database duniya ke duibhage bhag koreche:

- **B-Tree family:** PostgreSQL, MySQL (InnoDB), SQLite, Oracle, SQL Server, MongoDB (WiredTiger default).
- **LSM-Tree family:** RocksDB, LevelDB, Apache Cassandra, ScyllaDB, CockroachDB (Pebble), TiKV, HBase, InfluxDB (TSM).

Storage engine na bujhle apni bujhben na keno UUIDv4 primary key InnoDB ke slow kore, keno RocksDB te compaction stall hoy, keno PostgreSQL e `VACUUM` ar `full_page_writes` lagbe, ar keno ekta database write-heavy workload e 5x kom hardware e chole.

## 2. Architecture & Visual Diagram

<StorageEngineSimulator />

Nicher diagram ta B-Tree storage engine ar LSM-Tree storage engine er read ebong write path pashapashi dekhacche. Protiti write proyojonio durability er jonno age sequential **Write-Ahead Log (WAL)** e jay — tarpor duita engine er rasta alada hoye jay.

```mermaid
flowchart TB
  CLIENT["Client Query (Read / Write)"]

  subgraph BTREE["B-Tree Engine (e.g., InnoDB / Postgres)"]
    direction TB
    BWAL["Write-Ahead Log (Sequential Append)"]
    BPOOL["Buffer Pool (Dirty & Clean Pages in RAM)"]
    BTREE_DISK[("Fixed-Size Pages on Disk (8KB / 16KB B+Tree)")]
    BCHECK["Checkpointer / Background Flusher"]
    BWAL -. "crash recovery" .-> BTREE_DISK
    BPOOL --> BCHECK
    BCHECK -- "random in-place page writes" --> BTREE_DISK
    BTREE_DISK -- "page read on cache miss" --> BPOOL
  end

  subgraph LSM["LSM-Tree Engine (e.g., RocksDB / Cassandra)"]
    direction TB
    LWAL["Commit Log / WAL (Sequential Append)"]
    MEM["Active MemTable (Sorted SkipList in RAM)"]
    IMM["Immutable MemTable (Flushing)"]
    BCACHE["Block Cache + Bloom Filters (RAM)"]
    L0[("L0 SSTables (Overlapping Key Ranges)")]
    L1[("L1 SSTables (Sorted, Non-Overlapping)")]
    L2[("L2..Ln SSTables (10x Larger per Level)")]
    COMP["Background Compaction Workers"]

    LWAL -. "crash recovery" .-> MEM
    MEM -- "freeze when full (e.g., 64MB)" --> IMM
    IMM -- "sequential flush" --> L0
    L0 --> COMP
    L1 --> COMP
    COMP -- "merge-sort & drop tombstones" --> L1
    COMP -- "merge-sort" --> L2
    L0 -. "point / range read" .-> BCACHE
    L1 -. "point / range read" .-> BCACHE
    L2 -. "point / range read" .-> BCACHE
  end

  CLIENT -- "B-Tree Write" --> BWAL
  CLIENT -- "B-Tree Read / Update" --> BPOOL
  CLIENT -- "LSM Write" --> LWAL
  CLIENT -- "LSM Write" --> MEM
  CLIENT -- "LSM Read" --> MEM
  CLIENT -- "LSM Read (if miss)" --> BCACHE
```

**Diagram walkthrough:**

- **B-Tree path:** Write ashar por age **WAL** e sequential append ar `fsync` hoy, tarpor target **8 KB / 16 KB page** ta **Buffer Pool** e load kore in-place modify kora hoy (page ta "dirty" mark hoy). Background **Checkpointer** pore dirty page gulo ke disk er original location e random I/O diye flush kore. Read er shomoy engine B+Tree er root → internal → leaf node traverse kore (3–4 hop) ebong exact page ta Buffer Pool theke ba disk theke dey.
- **LSM-Tree path:** Write age **WAL** e append hoy, tarpor memory te thaka sorted **MemTable** e insert hoy — kono random disk seek nai. MemTable full hole (e.g. 64 MB) sheta **Immutable MemTable** hoye sequential write diye **L0 SSTable** hisebe disk e flush hoy. Background **Compaction** worker gulo purono SSTable merge-sort kore L1, L2, L3 e pathay ar deleted/overwritten key fele dey. Read er shomoy engine age MemTable check kore, na pele **Bloom Filter** diye irrelevant SSTable skip kore shudhu candidate SSTable theke block pore.

## 3. Deep Dive & Working Mechanism

### 3.1 Pages and the Buffer Pool

Database kokhono single row ba single byte disk theke pore na. Disk ar OS filesystem fixed-size block e kaaj kore, tai storage engine o shob data ke fixed-size **page** (ba block) e bhag kore:

- **PostgreSQL:** default `8 KB` page.
- **MySQL InnoDB:** default `16 KB` page.
- **SQLite / WiredTiger:** typically `4 KB` to `32 KB`.
- **RocksDB SSTable data block:** typically `4 KB` to `16 KB` (compressed on disk).

Ekta typical slotted page er structure erokom:

```text
+------------------------------------------------------------------+
| Page Header (LSN, checksum, free space pointers, slot count)     |
+------------------------------------------------------------------+
| Line Pointers / Slot Array [offset_0, offset_1, offset_2, ...] ->|
|                                                                  |
|                    <--- Free Space --->                          |
|                                                                  |
|<- [Tuple 2 bytes] [Tuple 1 bytes] [Tuple 0 bytes]                |
+------------------------------------------------------------------+
```

**Slotted page** er beauty holo: line pointer gulo header theke samner dike bare, ar actual tuple/row bytes page er shesh theke pichoner dike bare. Row er size change hole ba row delete hole bhitore compact kora jay external pointer (index → `(page_id, slot_id)`) na bhengei.

Jehetu disk slow, storage engine RAM er ekta boro ongsho reserve kore **Buffer Pool** (Postgres e `shared_buffers`, InnoDB te `innodb_buffer_pool_size`, RocksDB te Block Cache) hisebe:

1. **Page Lookup:** Engine hash table (page table) e `(file_id, page_id)` check kore. Hit hole ~100ns e memory theke serve hoy.
2. **Pinning & Latching:** Kono query page ta use korle page ta **pinned** thake jate evictor shetake ber korte na pare. Concurrent thread er jonno lightweight **page latch** (mutex/rwlock) neya hoy — eta transaction-level row lock theke alada.
3. **Dirty Pages:** Page modify hole shathe shathe disk e lekha hoy na; page e `dirty = true` flag set hoy. Ete ek-i hot page e 1,000 ta update eksathe coalesce hoye pore 1 bar disk e flush hoy.
4. **Eviction Policy:** Buffer pool bhore gele cold page evict korte hoy. Plain LRU ekta boro full-table scan e puro cache wipe kore dite pare ("sequential flooding"), tai production engine gulo smart variant use kore:
   - **PostgreSQL:** Clock-Sweep algorithm + ring buffer (bulk scan er jonno small ring use kore jate hot working set evict na hoy).
   - **InnoDB:** Midpoint-insertion LRU (notun page list er 3/8 depth e dhoke; second access holei hot head e promote hoy).
   - **RocksDB:** HyperClockCache / LRU with strict capacity limits ar index/filter block pinning.

Ekta subtle Linux detail ([Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)): InnoDB ar RocksDB normally `O_DIRECT` use kore Linux OS Page Cache bypass kore jate double-buffering na hoy (tai InnoDB te RAM er 70–80% buffer pool e deya jay). PostgreSQL buffered I/O use kore, tai RAM er ~25% `shared_buffers` e diye baki ta OS Page Cache er jonno chhere deya hoy.

### 3.2 Write-Ahead Log (WAL) and Crash Recovery

Buffer Pool e dirty page RAM e thake. Jodi power chole jay ba kernel crash kore, RAM er shob dirty page harabe. Durability guarantee ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)) rakhte hole protiti modification age **Write-Ahead Log (WAL)** (InnoDB te Redo Log, Cassandra te CommitLog) e lekha mandatory.

**WAL Golden Rule:** Kono dirty data page disk e flush howar age, shei modification er log record oboshshoi non-volatile storage e `fsync()` hote hobe; ebong kono transaction `COMMIT` return korar age tar commit log record `fsync()` hote hobe.

Keno WAL fast? Karon data page update random I/O holeo, WAL holo **100% append-only sequential I/O**. Group commit optimization diye database 1 millisecond er bhitore asha 50 ta concurrent transaction er WAL record ekta single `fsync()` e batch kore — ete throughput 10x–30x bere jay.

#### Checkpointing & LSN (Log Sequence Number)

WAL jodi infinitely barte thake, disk bhore jabe ar crash recovery te ghonta lagbe. Tai periodic **Checkpoint** chole:

1. Protiti WAL record ekta monotonically increasing **LSN (Log Sequence Number)** pay.
2. Protiti data page er header e tar last-applied `pageLSN` lekha thake.
3. Checkpointer shob dirty page (checkpoint LSN er ager) ke disk e flush kore ar control file e `checkpoint_lsn` update kore.
4. Crash er por recovery (ARIES-style: **Analysis → Redo → Undo**) shudhu last `checkpoint_lsn` theke WAL replay kore. Jodi disk er page e `pageLSN >= record.LSN` hoy, sheta already applied — skip kora hoy (idempotent recovery).

#### Torn Pages (Partial Page Writes)

Linux filesystem ar SSD normally `4 KB` atomic sector e lekhe, kintu Postgres er page `8 KB` ar InnoDB er page `16 KB`. Flush cholar majhe power gele ekta 16 KB page er prothom 4 KB notun ar baki 12 KB purono thakte pare — etake **torn page** bole. Normal physical WAL delta (e.g. "offset 200 e 4 byte change koro") torn page repair korte pare na.

Solution engine bhede duirokom:
- **PostgreSQL (`full_page_writes = on`):** Checkpoint er por kono page prothombar modify hole puro 8 KB page image WAL e likhe dey. Ete WAL size temporary bare (FPW write spike), kintu torn page theke 100% safe thake.
- **MySQL InnoDB (Doublewrite Buffer):** Dirty page gulo original location e lekhar age ekta contiguous sequential **doublewrite buffer** area te lekhe ar `fsync()` kore, tarpor actual tablespace e lekhe. Crash hole doublewrite buffer theke intact page copy kore ney.

WAL shudhu crash recovery er jonnoi na — etai [Replication](/track-05-database-internals-scaling/02-replication) er physical streaming backbone ebong [Backup, Recovery & Point-in-Time Restore](/track-05-database-internals-scaling/04-backup-recovery-pitr) er foundation.

### 3.3 B-Tree (B+Tree) Updates in Place

Relational database e amra jaake "B-Tree" boli, practical implementation e sheta almost always **B+Tree** (exact index querying behavior er jonno dekhun [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)). Storage engine level e B+Tree er mechanics erokom:

- **Internal nodes:** Shudhu routing key ar child `page_id` pointer rakhe (row data rakhe na). Ekta 16 KB internal page e ~1,000+ child pointer dhore (high branching factor / fanout $B \approx 500\text{--}1000$).
- **Leaf nodes:** Actual row data (clustered index) ba heap row pointer (non-clustered index) rakhe, ar sibling leaf page gulo doubly-linked list e jukto thake fast range scan er jonno.
- **Depth math:** Fanout 500 hole 3 level tree te $500^3 = 125\text{ million}$ leaf pointer, ar 4 level tree te $500^4 = 62.5\text{ billion}$ key thakte pare. Root ar Level-1 internal page gulo prai shob shomoy Buffer Pool e pinned thake, tai ekta billion-row point lookup e **matro 1–2 ta disk read** lage!

#### Step-by-Step In-Place Update & Page Split

Dhorun apni ekta key `K = 4205` insert ba update korchen:

1. **Traverse:** Root page theke latch-crabbing (parent latch dhore child latch neya, safe hole parent release kora) kore leaf page `P_leaf` e pouchhan.
2. **WAL Append:** Modification record WAL buffer e lekha hoy.
3. **In-Place Modify (Space Available):** Jodi `P_leaf` e free space thake, slotted page er bhitore exact byte range overwrite ba insert kore page ke `dirty` mark kora hoy.
4. **Page Split (Page Full):** Jodi `P_leaf` bhore jay:
   - Engine ekta notun page `P_new` allocate kore.
   - Purono page er upper half (~50% keys) `P_new` te copy kore, sibling pointer update kore.
   - Parent internal node e `P_new` er split separator key insert kore (parent o bhore gele split root porjonto propagate hote pare — root split hole tree height +1 bare).
   - Ektu chinta korun: **ekta 100-byte row insert korte giye 2–3 ta 16 KB page (32–48 KB) rewrite + WAL logging** korte holo!

#### Random Keys vs Sequential Keys & Fragmentation

- **Sequential keys** (auto-increment `BIGINT`, ULID, UUIDv7): Notun key shob shomoy rightmost leaf page e add hoy. Engine rightmost page ta 90–95% fill kore notun page khole — high space efficiency ar hot working set tiny (shudhu rightmost edge Buffer Pool e thaklei chole).
- **Random keys** (UUIDv4): Protiti insert random ekta leaf page e pore. Working set hoye jay **puro index**, cache miss rate skyrocket kore, ar protiti split page gulo ke ~50% empty rekhe jay (average fill factor ~69% — ~30% disk ar RAM waste).

### 3.4 LSM-Tree Internals: MemTable, SSTables, and Compaction

LSM-Tree (Log-Structured Merge-Tree, O'Neil et al. 1996) random in-place disk write ke **completely eliminate** kore. Shob disk file holo **immutable** (once written, never modified in place).

#### Write Path (Step by Step)

1. **WAL Append:** Incoming `(key, value)` (or delete **tombstone** marker) sequential WAL e append hoy.
2. **MemTable Insert:** Memory te ekta sorted in-memory structure — commonly a **lock-free SkipList** (RocksDB, LevelDB, Pebble) ba Red-Black tree — e insert hoy in $O(\log N)$ time.
3. **Flush to L0 SSTable:** MemTable threshold cross korle (e.g. `64 MB`):
   - Active MemTable ke read-only **Immutable MemTable** banano hoy ar notun active MemTable create hoy (zero write pause, jotokkhon immutable queue overflow na kore).
   - Background flush thread immutable MemTable ke sorted order e sequential write diye disk e ekta **SSTable (Sorted String Table)** file hisebe flush kore (Level 0).
   - Flush complete hole corresponding WAL file delete/recycle kora jay.

#### Anatomy of an SSTable File

Ekta SSTable file nijei chhoto sorted mini-database:

```text
+---------------------------------------------------------------+
| Data Block 0 (4KB-16KB, sorted keys, LZ4/Zstd compressed)     |
| Data Block 1 (4KB-16KB, sorted keys, LZ4/Zstd compressed)     |
| ...                                                           |
| Data Block N                                                  |
+---------------------------------------------------------------+
| Filter Block (Bloom Filter bits for every key in this file)   |
+---------------------------------------------------------------+
| Index Block (Sparse Index: last_key_of_block -> file_offset)  |
+---------------------------------------------------------------+
| Footer (Fixed 48B: offsets to Filter & Index blocks + magic)  |
+---------------------------------------------------------------+
```

Jehetu SSTable er key gulo sorted, sparse Index Block e protiti 4 KB–16 KB data block er shudhu boundary key ar offset rakhlei chole (full per-key index lage na). Compression (LZ4 ba Zstd) immutable block e darun kaaj kore — B-Tree page er cheye LSM SSTable on disk **2x–4x chhoto** hoy.

#### Deletes and Updates via Tombstones

Immutable file e kono key muche fela jay na. Update mane same key er notun version (higher sequence number) MemTable e lekha. Delete mane ekta special **tombstone** record `(key, TOMBSTONE, seq_num)` lekha. Read korar shomoy newest-to-oldest order e search hoy — prothom match (jodi tombstone hoy, return `NOT_FOUND`) winner. Actual disk space shudhu tokhon-i reclaim hoy jokhon compaction shei tombstone ke bottom-most level porjonto merge kore fele.

#### Compaction Strategies: Size-Tiered vs Leveled

Background **Compaction** chhara SSTable er shonkha bar-te thakbe, read slow hobe, ar deleted/updated data disk bhore felbe. Dui ta primary compaction strategy ache:

```mermaid
flowchart LR
  subgraph STCS["Size-Tiered Compaction (STCS)"]
    direction TB
    S1["4x 64MB SSTables (Tier 0)"] -- "merge into 1" --> S2["1x 256MB SSTable (Tier 1)"]
    S2 -- "collect 4x 256MB" --> S3["1x 1GB SSTable (Tier 2)"]
    S3 -- "collect 4x 1GB" --> S4["1x 4GB SSTable (Tier 3)"]
  end

  subgraph LCS["Leveled Compaction (LCS)"]
    direction TB
    C0["L0: 4x 64MB (Overlapping Keys)"] -- "merge into L1" --> C1["L1: 256MB (Non-Overlapping Runs)"]
    C1 -- "pick 1 file & merge overlapping" --> C2["L2: 2.5GB (10x L1, Non-Overlapping)"]
    C2 -- "pick 1 file & merge overlapping" --> C3["L3: 25GB (10x L2, Non-Overlapping)"]
  end
```

1. **Size-Tiered Compaction (STCS)** — Cassandra default (historically), HBase, RocksDB Universal Compaction:
   - Ek-i size er `K` ta (usually 4) SSTable joma hole tader merge-sort kore ekta `K`-times boro SSTable banay.
   - **Pro:** Lowest **Write Amplification** (protiti byte khub kom bar rewrite hoy — ~4x–10x). Heavy write ingestion er raja.
   - **Con:** Ek-i key multiple tier e ar ek-i tier er multiple file e thakte pare (overlapping ranges), tai **Read Amplification** beshi. Aro boro problem: **Space Amplification** — boro tier compact korar shomoy temporary **50% extra free disk space** lage (100 GB merge korte 100 GB free space dorkar).
2. **Leveled Compaction (LCS)** — RocksDB default, LevelDB, CockroachDB Pebble, ScyllaDB/Cassandra option:
   - Disk ke level e bhag kora hoy ($L_0, L_1, L_2, \dots, L_n$), jekhane protiti level ager level er **10x** boro ($L_1 = 256\text{ MB}, L_2 = 2.56\text{ GB}, L_3 = 25.6\text{ GB}, L_4 = 256\text{ GB}$).
   - **Critical Invariant:** $L_0$ chhara baki protiti level ($L_1$ to $L_n$) er bhitore SSTable file gulo **strictly non-overlapping key ranges** hold kore. Mane ekta specific key $L_2$ er shob file milie **shorbochho 1 ta file** e thakte pare!
   - $L_i$ target size cross korle ekta file pick kore $L_{i+1}$ er shudhu overlapping file gulor sathe merge-sort kore notun file lekhe.
   - **Pro:** Very low **Space Amplification** (~1.11x, karon 90% data bottom-most level e thake, ar temporary compaction space matro koyekta 64 MB file). Predictable **Read Amplification** (binary search kore protiti level e max 1 ta file check).
   - **Con:** Higher **Write Amplification** (~10x–30x), karon $L_i$ theke 1 ta file $L_{i+1}$ e merge korar shomoy on average 10 ta $L_{i+1}$ file rewrite hote pare.

### 3.5 Read, Write, and Space Amplification (The RUM Conjecture)

Storage engine compare korar shobcheye rigorous framework holo **three amplification metrics** (Harvard DASlab er **RUM Conjecture** bole: apni Read, Update/Write, ar Memory/Space overhead — ei tintar moddhe shorbochho **duita** optimize korte parben, tintai eksathe optimal kora mathematically impossible):

1. **Write Amplification (WA):** Logical user bytes er tulonay disk e physically koto gun beshi byte lekha hocche:
   $$\text{WA} = \frac{\text{Bytes physically written to storage}}{\text{Bytes logically written by application}}$$
   - **B-Tree:** Ekta 100-byte row update korle WAL + puro 16 KB dirty page (+ InnoDB doublewrite buffer ba Postgres FPW) lekha hoy. Random update heavy workload e WA shohojei **20x–100x** hoye jay (SSD flash erase block hisab korle aro beshi).
   - **STCS LSM:** Sequential write + rare merge → **WA ≈ 4x–10x**.
   - **Leveled LSM:** Sequential write + multi-level merge (fanout 10 across 4–5 levels) → **WA ≈ 10x–30x** (kintu shob sequential I/O, random na!).
2. **Read Amplification (RA):** Ekta logical point lookup complete korte koyta physical disk page/block porte hocche:
   - **B-Tree:** Depth 3–4, upper levels cached → **1–2 I/Os** (point read e winner).
   - **Leveled LSM:** MemTable + all $L_0$ files (overlapping, e.g. 4–8 files) + 1 file per level $L_1 \dots L_5$ → Bloom filter chhara **10–15 I/Os**; Bloom filter shoho **~1.1 I/Os**!
   - **STCS LSM:** Multiple overlapping SSTables across tiers → Bloom filter chhara **20–50 I/Os**; range scan e sob overlapping file merge-iterator diye porte hoy.
3. **Space Amplification (SA):** Logical live dataset size er tulonay disk e koto gun space occupy hocche:
   $$\text{SA} = \frac{\text{Total bytes used on disk}}{\text{Logical size of live data}}$$
   - **B-Tree:** Page split fragmentation (~69% average occupancy) + Postgres MVCC dead tuples → **SA ≈ 1.3x–2.0x**.
   - **Leveled LSM:** 90% data last level e, compact sorted blocks + compression → **SA ≈ 1.11x** (compression shoho logical size er cheyeo chhoto, e.g. 0.4x–0.7x!).
   - **STCS LSM:** Duplicate keys across tiers + 50% compaction headroom → **SA ≈ 2.0x+**.

### 3.6 Bloom Filters in LSM Reads

LSM-Tree te ekta non-existent key (`GET user:99999999`) search korle Bloom filter chhara engine ke $L_0$ er shob file ar $L_1 \dots L_5$ er protiti level e disk read kore confirm korte hoto je key ta nai — ete point read disaster hoye jeto.

**Bloom Filter** (detailed math ar hashing mechanics er jonno dekhun [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)) protiti SSTable er sathe attached ekta compact bit array:

- **Guarantee:** Bloom filter jodi bole *"NO, ei key ei SSTable e nai"*, ta **100% guaranteed sottyo** — engine oi SSTable er disk I/O completely skip kore.
- **False Positive:** Jodi bole *"MAYBE ache"*, tokhon-i shudhu SSTable er index ar data block pora hoy.
- **Real numbers (RocksDB standard):** **10 bits per key** (7 hash functions) dile false positive rate hoy matro **~0.82% (~1%)**. 1 billion key er jonno 10 bits/key mane matro **1.25 GB RAM** — kintu sheta **99% unnecessary disk reads eliminate kore dey**!
- **Prefix Bloom Filters:** Plain Bloom filter shudhu exact key lookup (`key = X`) e kaaj kore, range scan (`key >= X AND key <= Y`) e kaaj kore na. Kintu key jodi structured hoy (e.g. `tenant_id:timestamp`), RocksDB te **Prefix Bloom Filter** use kore `tenant_id` prefix er upor range scan eo empty SSTable skip kora jay.
- **Ribbon Filters (RocksDB modern default for bottom levels):** Standard Bloom filter er cheye ~30% kom RAM use kore same 1% false positive rate er jonno, slightly higher CPU cost on creation (compaction time e ok).

### 3.7 Real-World Storage Engines: RocksDB, InnoDB, and PostgreSQL Heap

Theory theke real production engine e ashi — tin-ta engine er design choice gulo dekhle apnar mental model complete hobe:

#### 1. MySQL InnoDB (Clustered B+Tree)

- **Clustered Primary Key:** InnoDB te table er actual row gulo **primary key B+Tree er leaf page ei** store thake (Index-Organized Table). Tai primary key lookup ekta single B+Tree traversal ei shob column peye jay.
- **Secondary Index Penalty:** Secondary index er leaf e row er disk address na, borong **primary key value** thake. Tai secondary index lookup e duibar B+Tree traverse korte hoy (secondary index → PK → primary clustered tree). Ar PK jodi boro hoy (e.g. 36-byte string UUID), protiti secondary index huge hoye jay!
- **Update & Crash Internals:** In-place update on 16 KB pages + Redo Log (WAL) + **Undo Log** (MVCC purono version rakhar jonno alada tablespace e, tai table nije dead tuple diye bloat hoy na) + **Doublewrite Buffer** + **Change Buffer** (secondary index random writes memory te buffer kore pore merge kore).

#### 2. PostgreSQL (Heap File + Non-Clustered B-Tree)

- **Heap Table (Unordered):** PostgreSQL e table row gulo primary key order e thake na; shegulo **Heap file** namok unordered 8 KB page collection e jekhane free space pawa jay shekhanei store hoy. Protiti row er physical address holo `ctid` = `(block_number, offset_index)`.
- **All Indexes Are Secondary:** Primary key shoho shob B-Tree index er leaf e `ctid` pointer thake. Ete UUID primary key secondary index ke bloat kore na (shob index shudhu 6-byte `ctid` rakhe), kintu primary key lookup eo B-Tree → Heap extra hop lage (unless Index-Only Scan with Visibility Map).
- **MVCC Write Amplification & VACUUM:** Postgres in-place row overwrite kore na — protiti `UPDATE` heap e ekta **notun row version** likhe ar purono version ke dead mark kore ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). Kintu problem holo: row er `ctid` change hole table er **shob index update korte hoy**!
- **HOT (Heap-Only Tuple) Optimization:** Jodi update kora column ta kono index e na thake ebong same 8 KB heap page e free space thake, Postgres same page ei notun version rekhe internal pointer chain kore — kono index update lage na! Etai keno update-heavy Postgres table e `FILLFACTOR = 70–85` set korle performance dramatically bare. Dead tuple clean korte background `autovacuum` cholte hoy.

#### 3. RocksDB (Embedded LSM-Tree)

- **Architecture:** C++ embedded key-value LSM engine (Meta/Facebook er LevelDB fork). CockroachDB (Pebble — Go clone), TiKV, MyRocks (MySQL with LSM!), YugabyteDB, Kafka Streams state store — shobai RocksDB ba tar variant use kore ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).
- **Column Families:** Ek-i RocksDB instance er bhitore multiple logical keyspace (alada MemTable ar SSTable, kintu shared WAL for atomic cross-family writes).
- **MANIFEST File:** Transactionally tracks kon level e kon kon SSTable file currently active ache (crash-safe metadata log).
- **Dynamic Leveled Compaction:** Target size of $L_1 \dots L_{n-1}$ automatically bottom-most level er actual size onujayi adjust hoy, jate space amplification strictly ≤ 1.11x thake even when data shrinks.
- **Rate Limiter:** Compaction I/O ke cap kore (e.g. `100 MB/s`) jate compaction spike user read/write latency na baray.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Storage Tuning & Buffer Pool / WAL Diagnostics

Production PostgreSQL e storage engine kivabe behave korche — buffer pool hit ratio koto, checkpoint ki frequent hoye WAL bloat korche, ar HOT update hocche kina — ta direct SQL ar config diye control kora jay.

```sql
-- 1. Create an update-heavy table with FILLFACTOR=80 to leave 20% free space
--    per 8KB heap page so PostgreSQL can perform Heap-Only Tuple (HOT) updates
--    without rewriting B-Tree indexes on every status/counter mutation.
CREATE TABLE device_state (
  device_id     BIGINT PRIMARY KEY,
  firmware_ver  TEXT NOT NULL,
  battery_pct   SMALLINT NOT NULL,
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
) WITH (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.05, -- vacuum when 5% tuples are dead (default 20%)
  autovacuum_vacuum_cost_limit = 1000
);

-- 2. Inspect Buffer Pool Hit Ratio (target > 99% for OLTP workloads)
SELECT
  datname,
  blks_hit,
  blks_read,
  ROUND(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS buffer_hit_pct
FROM pg_stat_database
WHERE datname = current_database();

-- 3. Verify HOT updates vs regular updates and dead tuple bloat
SELECT
  relname,
  n_tup_upd,
  n_tup_hot_upd,
  ROUND(100.0 * n_tup_hot_upd / NULLIF(n_tup_upd, 0), 2) AS hot_update_pct,
  n_live_tup,
  n_dead_tup
FROM pg_stat_user_tables
WHERE relname = 'device_state';

-- 4. Inspect WAL generation and Full-Page Write (FPW) overhead (PostgreSQL 14+)
SELECT
  wal_records,
  wal_fpi AS full_page_images,
  pg_size_pretty(wal_bytes) AS total_wal_generated,
  stats_reset
FROM pg_stat_wal;
```

Ar ei metrics gulor upor base kore production `postgresql.conf` (32 GB RAM, NVMe SSD server er jonno):

```ini
# postgresql.conf — Storage Engine, Buffer Pool & WAL tuning (32GB RAM NVMe host)

# Buffer Pool: 25% of total RAM; OS page cache gets the rest to avoid double buffering
shared_buffers = 8GB
effective_cache_size = 24GB

# WAL & Checkpoints: stretch checkpoints to avoid I/O storms and reduce FPW amplification
wal_level = replica
wal_compression = zstd                 # shrinks Full-Page Images by 2x-4x on WAL disk
full_page_writes = on                  # mandatory to prevent torn 8KB pages on crash
max_wal_size = 16GB                    # larger window -> fewer checkpoints -> fewer FPWs
min_wal_size = 4GB
checkpoint_timeout = 15min
checkpoint_completion_target = 0.9     # spread dirty page flush over 90% of interval

# SSD-aware planner & background writer tuning
random_page_cost = 1.1                 # default 4.0 assumes spinning HDD
effective_io_concurrency = 200         # NVMe queue depth for parallel prefetch
bgwriter_lru_maxpages = 400            # proactively clean dirty pages between checkpoints
```

Ekhane duita critical insight ache: prothomoto, `FILLFACTOR = 80` ar `hot_update_pct` monitor korle apni heap-update write amplification drastically komate paren; dwitiyoto, `max_wal_size` khub chhoto rakhle (default 1 GB) proti 30 second e forced checkpoint hoye `wal_fpi` (full-page image) diye WAL disk saturate hoye jay. `max_wal_size = 16GB` + `wal_compression = zstd` ei I/O storm bondho kore.

### 4.2 A Working Mini LSM-Tree Engine with WAL, SSTables & Bloom Filter (TypeScript)

LSM-Tree er core mechanics — WAL durability, MemTable sort, SSTable flush, Tombstone delete, ar Bloom Filter negative-lookup bypass — ekta 100% runnable Node.js 20+ TypeScript module e dekha jak.

```ts
// mini-lsm.ts — Minimal LSM-Tree engine: WAL + MemTable + Immutable SSTables + Bloom Filter.
// Run with Node 20+: npx tsx mini-lsm.ts

import { openSync, writeSync, fsyncSync, closeSync, readFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const TOMBSTONE = '__LSM_TOMBSTONE__';
const MEMTABLE_MAX_ENTRIES = 4; // small threshold to trigger flushes during demo
const BLOOM_BITS = 256;
const BLOOM_HASHES = 4;

class BloomFilter {
  private readonly bits: Uint8Array;

  constructor(existingBits?: Uint8Array) {
    this.bits = existingBits ?? new Uint8Array(BLOOM_BITS);
  }

  private hashPositions(key: string): number[] {
    const digest = createHash('sha256').update(key).digest();
    const positions: number[] = [];
    for (let i = 0; i < BLOOM_HASHES; i++) {
      // Derive independent 32-bit positions from the SHA-256 digest
      const h = digest.readUInt32BE(i * 4);
      positions.push(h % BLOOM_BITS);
    }
    return positions;
  }

  add(key: string): void {
    for (const pos of this.hashPositions(key)) {
      this.bits[pos] = 1;
    }
  }

  mightContain(key: string): boolean {
    return this.hashPositions(key).every((pos) => this.bits[pos] === 1);
  }
}

interface SSTableMeta {
  id: number;
  filePath: string;
  bloom: BloomFilter;
  minKey: string;
  maxKey: string;
}

export class MiniLsmEngine {
  private readonly dataDir: string;
  private readonly walPath: string;
  private memTable = new Map<string, string>();
  private readonly sstables: SSTableMeta[] = []; // newest at index 0
  private nextSstId = 1;
  public diskReads = 0;
  public bloomSkips = 0;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.walPath = join(dataDir, 'active.wal');
    mkdirSync(this.dataDir, { recursive: true });
    this.recoverFromWal();
  }

  private appendWal(key: string, value: string): void {
    const line = JSON.stringify({ key, value }) + '\n';
    const fd = openSync(this.walPath, 'a');
    try {
      writeSync(fd, line, undefined, 'utf8');
      fsyncSync(fd); // Durability: force WAL bytes to disk before acknowledging write
    } finally {
      closeSync(fd);
    }
  }

  private recoverFromWal(): void {
    if (!existsSync(this.walPath)) return;
    const raw = readFileSync(this.walPath, 'utf8').trim();
    if (!raw) return;
    for (const line of raw.split('\n')) {
      const entry = JSON.parse(line) as { key: string; value: string };
      this.memTable.set(entry.key, entry.value);
    }
  }

  put(key: string, value: string): void {
    if (!key) throw new Error('Key must be non-empty');
    this.appendWal(key, value);
    this.memTable.set(key, value);
    if (this.memTable.size >= MEMTABLE_MAX_ENTRIES) {
      this.flushMemTableToSSTable();
    }
  }

  delete(key: string): void {
    // Deletes never modify existing SSTables; they append a tombstone
    this.put(key, TOMBSTONE);
  }

  private flushMemTableToSSTable(): void {
    const sortedEntries = [...this.memTable.entries()].sort(([a], [b]) => a.localeCompare(b));
    if (sortedEntries.length === 0) return;

    const id = this.nextSstId++;
    const filePath = join(this.dataDir, `sst-${String(id).padStart(6, '0')}.jsonl`);
    const bloom = new BloomFilter();

    const payload = sortedEntries
      .map(([k, v]) => {
        bloom.add(k);
        return JSON.stringify([k, v]);
      })
      .join('\n') + '\n';

    const fd = openSync(filePath, 'w');
    try {
      writeSync(fd, payload, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    this.sstables.unshift({
      id,
      filePath,
      bloom,
      minKey: sortedEntries[0][0],
      maxKey: sortedEntries[sortedEntries.length - 1][0],
    });

    // Safe to reset MemTable and truncate WAL after SSTable fsync succeeds
    this.memTable.clear();
    if (existsSync(this.walPath)) unlinkSync(this.walPath);
  }

  get(key: string): string | null {
    // 1. Always check active MemTable first (newest writes)
    if (this.memTable.has(key)) {
      const val = this.memTable.get(key)!;
      return val === TOMBSTONE ? null : val;
    }

    // 2. Search SSTables from newest to oldest, skipping via range + Bloom filter
    for (const sst of this.sstables) {
      if (key < sst.minKey || key > sst.maxKey || !sst.bloom.mightContain(key)) {
        this.bloomSkips++;
        continue;
      }
      this.diskReads++;
      const lines = readFileSync(sst.filePath, 'utf8').trim().split('\n');
      for (const line of lines) {
        const [k, v] = JSON.parse(line) as [string, string];
        if (k === key) return v === TOMBSTONE ? null : v;
      }
    }
    return null;
  }
}

// Quick verification run
const engine = new MiniLsmEngine('./tmp-lsm-demo');
engine.put('user:101', 'alice');
engine.put('user:102', 'bob');
engine.put('user:103', 'charlie');
engine.put('user:104', 'dina'); // triggers SSTable 1 flush
engine.put('user:102', 'bob-updated');
engine.delete('user:103');

console.log('user:102 =', engine.get('user:102'));       // bob-updated (from MemTable)
console.log('user:103 =', engine.get('user:103'));       // null (tombstone shadows SSTable 1)
console.log('user:999 =', engine.get('user:999'));       // null (skipped by Bloom/range!)
console.log({ diskReads: engine.diskReads, bloomSkips: engine.bloomSkips });
```

Lokkho korun: `user:103` purono SSTable 1 e thakar poreo `delete('user:103')` MemTable e ekta `TOMBSTONE` rekhe shetake shadow kore feleche, ar `user:999` khujte giye `diskReads` ekbaro bare nai — Bloom filter ar min/max range check RAM ei negative lookup resolve kore diyeche. Real RocksDB te binary search over sparse index block ar background compaction thread jog hoy, kintu fundamental data path exactly etai.

### 4.3 Production RocksDB Configuration (Leveled Compaction + Bloom Filters)

Apni jodi RocksDB directly use koren (ba MyRocks, TiKV, Kafka Streams er RocksDB config tune koren), nicher options file ta dekhacche kivabe write buffer, leveled compaction, Bloom filter, ar compaction rate limiting balance korte hoy.

```ini
# rocksdb.options — Production Leveled Compaction config for mixed read/write OLTP on NVMe

[DBOptions]
max_background_jobs = 8                # parallel flush + compaction threads (matches CPU cores)
bytes_per_sync = 1048576               # incremental 1MB OS sync to prevent write stalls
wal_bytes_per_sync = 1048576
# Cap compaction disk bandwidth (e.g., via RateLimiter in code: 150 MB/s) so user p99 stays flat

[CFOptions "default"]
# MemTable sizing: 64MB active + up to 4 immutable buffers before write stall triggers
write_buffer_size = 67108864
max_write_buffer_number = 4
min_write_buffer_number_to_merge = 1

# Leveled Compaction with dynamic level sizes (keeps space amplification <= 1.11x)
compaction_style = kCompactionStyleLevel
level_compaction_dynamic_level_bytes = true
level0_file_num_compaction_trigger = 4
level0_slowdown_writes_trigger = 20    # begin throttling writes if L0 piles up
level0_stop_writes_trigger = 36        # hard write stall to protect read latency
max_bytes_for_level_base = 268435456   # L1 = 256MB
max_bytes_for_level_multiplier = 10    # L2 = 2.56GB, L3 = 25.6GB, L4 = 256GB

# Compression: fast LZ4 on upper hot levels, high-ratio Zstd on bottom-most cold level
compression = kLZ4Compression
bottommost_compression = kZSTD

[TableOptions/BlockBasedTable "default"]
block_size = 16384                     # 16KB uncompressed data blocks
# 10 bits/key Bloom filter (~1% false positive rate); keep index & filter pinned in cache
filter_policy = rocksdb.BuiltinBloomFilter:10:false
cache_index_and_filter_blocks = true
pin_l0_filter_and_index_blocks_in_cache = true
format_version = 5
```

Ei config er tinti critical knob kheyal korun:
1. `level0_slowdown_writes_trigger = 20` ar `level0_stop_writes_trigger = 36` — L0 compaction jodi write speed er sathe tal milate na pare, RocksDB automatically client write throttle kore (backpressure) jate L0 file 500 ta hoye read latency destroy na kore.
2. `bottommost_compression = kZSTD` — jehetu Leveled Compaction e ~90% data bottom level e thake, shudhu bottom level e Zstd dile CPU khub kom khoroch hoy kintu disk space 50–70% save hoy.
3. `pin_l0_filter_and_index_blocks_in_cache = true` — Bloom filter block jodi Block Cache theke evict hoye jay, tahole filter porte giyei extra disk read lagbe. Hot level er filter pinned rakha mandatory.

## 5. System Designer's Trade-offs

Kon storage engine choose korben ta depend kore apnar **read/write ratio, key distribution, latency SLO, ar storage budget** er upor. Nicher matrix ta B-Tree, Size-Tiered LSM, ebong Leveled LSM er concrete comparison dicche:

| Dimension | B-Tree (InnoDB / Postgres) | LSM-Tree — Size-Tiered (STCS) | LSM-Tree — Leveled (RocksDB / Pebble) |
|---|---|---|---|
| Write Pattern on Disk | Random in-place page writes (+ seq WAL) | Sequential append + bulk merge | Sequential append + level-by-level merge |
| Sustained Write Throughput | Moderate (bottlenecked by random IOPS & splits) | Highest (best for heavy ingestion) | High (higher than B-Tree, lower than STCS) |
| Point Read Latency (p50 / p99) | Fastest & most predictable (1–2 I/Os) | Slowest (many overlapping tiers; needs Bloom) | Fast with Bloom filters (~1.1 I/Os; occasional L0 spike) |
| Range Scan Performance | Excellent (contiguous doubly-linked leaf pages) | Poor (must merge-iterate many SSTables) | Good (non-overlapping L1..Ln, but L0 overlaps) |
| Write Amplification (WA) | High on small random updates (20x–100x) | Lowest (~4x–10x, sequential) | Moderate (~10x–30x, sequential) |
| Read Amplification (RA) | Lowest (1–2 disk reads) | High without Bloom; moderate with Bloom | Low with Bloom filters; higher for range scans |
| Space Amplification (SA) | Moderate (~1.3x–2.0x due to splits / MVCC) | High (~2.0x+; needs 50% free disk headroom) | Lowest (~1.11x; often < 1.0x after Zstd) |
| Tail Latency Stability | Stable except checkpoint storms | Compaction I/O spikes can hurt p99 | Compaction stalls if L0 backs up |
| Compression Efficiency | Lower (fixed pages leave internal slack) | High (immutable packed blocks) | Highest (LZ4 upper + Zstd bottommost) |
| Transaction / Locking Support | Mature row locks, gap locks, MVCC | Harder (often paired with MVCC layer above) | Strong when layered (CockroachDB, MyRocks, TiKV) |

### When to use B-Tree Storage Engines

- **Read-heavy OLTP workload** (e.g. 80%+ reads, e-commerce catalog, banking ledger, SaaS CRM) jekhane predictable sub-5ms p99 point lookup ar range scan critical.
- **Complex relational queries, secondary indexes, ar strict ACID transactions** dorkar (PostgreSQL, MySQL InnoDB).
- **Predictable tail latency** matter kore ar apni background compaction stall deal korte chan na ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
- **Working set RAM e fit kore** (Buffer Pool hit ratio > 99%) — tokhon B-Tree er random I/O penalty prai disappear hoye jay.

### When to use LSM-Tree Storage Engines

- **Write-heavy ingestion workload** (IoT telemetry, metrics, clickstream, chat message history, audit logs) jekhane write throughput 50k–500k+ ops/sec per node dorkar ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases), [Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)).
- **Dataset RAM er cheye 10x–100x boro** ebong random keys insert hocche (UUIDv4, hashed partition keys) — B-Tree ekhane random page read-modify-write e choke korbe.
- **Storage cost ar SSD endurance critical** — Leveled LSM + Zstd compression 2x–4x kom disk space ney (e.g. Meta MySQL InnoDB theke MyRocks e migrate kore ~50% storage space save korechilo).
- **Distributed KV / NewSQL storage layer** — Raft log replay ar range splitting immutable SSTable er upor clean bhabe build kora jay.

### When NOT to use Each Engine

- **B-Tree avoid korun** jokhon high-rate random key inserts RAM er baire chole jay ebong SSD random write IOPS saturate hoye jay; ba jokhon massive append-only time-series data kom storage cost e rakhte hoy.
- **LSM-Tree avoid korun** jokhon workload e frequent heavy range scan + frequent deletes (tombstone accumulation) chole, ba jokhon apnar ops team compaction tuning, write stall, ar disk headroom monitor korar capacity rakhe na.

### Pros & Cons Summary

- **B-Tree Pros:** Best-in-class point/range reads, zero compaction storms, battle-tested ACID + secondary indexes, easy operational mental model.
- **B-Tree Cons:** High random write I/O, page split fragmentation, lower compression ratio, heavy SSD wear under random updates.
- **LSM-Tree Pros:** Blazing sequential write throughput, compact disk footprint with strong compression, SSD-friendly sequential writes, clean immutable files for backups/snapshots.
- **LSM-Tree Cons:** Background compaction steals CPU & disk I/O (tail latency jitter), write stalls under sustained overload, tombstone read degradation, Bloom filter RAM overhead.

### Alternatives & Hybrid Storage Engines

- **Copy-on-Write (CoW) B-Tree (LMDB, BoltDB, Btrfs):** Page in-place overwrite na kore notun page likhe root pointer atomically swap kore — crash recovery instant (WAL lage na), zero read locking, kintu single-writer concurrency ar high write amplification.
- **Bw-Tree / Fractal Tree (TokuDB):** B-Tree node e small in-memory/on-disk delta buffer rakhe jate random writes batch hoye niche propagate hoy — B-Tree ar LSM er majhamajhi design, kintu implementation complexity onek beshi.
- **Columnar Storage (Parquet, ClickHouse MergeTree, DuckDB):** Analytical (OLAP) scan er jonno row er bodole column wise immutable sorted block (often LSM-inspired MergeTree!) store kore — detail dekhun [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses).
- **Bitcask (Hash Index + Append-Only Log):** Shob key RAM er hash table e rakhe ar value disk er append-only log e lekhe. 1 disk seek e read + sequential write, kintu **shob key RAM e fit hote hobe** ebong kono range query support nai.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **UUIDv4 Primary Key in Clustered B-Tree (InnoDB) or Large Indexes.**
  *Symptom:* Table 50–100 GB cross korar por insert throughput 80% drop kore, Buffer Pool hit ratio 99% theke 75% e neme jay, ar disk IOPS 100% peg hoye thake.
  *Root cause:* Random UUIDv4 protiti insert e random leaf page load korte badhyo kore, continuous 50/50 page split ghote, ar InnoDB te 36-byte PK protiti secondary index ke bloat kore.
  *Fix:* Time-ordered sortable ID use korun — `BIGINT` sequence, **UUIDv7** (RFC 9562), ba **ULID** — jate insert shob shomoy rightmost leaf page e append hoy.

- **LSM-Tree Write Stall & Compaction Backlog.**
  *Symptom:* Traffic steady thakar poreo hothat 5–15 second er jonno shob write timeout hoye jay (`WriteStall`), p99 latency 10ms theke 4,000ms e jump kore.
  *Root cause:* MemTable flush rate compaction speed ke exceed koreche; L0 SSTable count `level0_stop_writes_trigger` (e.g. 36) hit koray engine deliberately incoming writes block kore diyeche.
  *Fix:* `max_background_jobs` baran, compaction I/O er jonno dedicated NVMe bandwidth reserve korun (rate limiter shoho), `write_buffer_size` baran jate kom L0 file create hoy, ar L0 file count er upor proactive alert set korun (e.g. alert at L0 > 12).

- **Tombstone Accumulation Destroying LSM Range Scans.**
  *Symptom:* Cassandra ba RocksDB te ekta queue-style table (bar bar insert + delete) e `SELECT ... LIMIT 100` query 2ms theke 800ms hoye jay, even though table e matro 500 ta live row ache!
  *Root cause:* Delete korle disk theke row muche na — tombstone append hoy. Compaction bottom level e na pouchhano porjonto range scan ke lakho lakho tombstone scan kore skip korte hoy.
  *Fix:* Queue/ephemeral workload LSM-Tree te rakhben na (dedicated queue use korun); delete-heavy LSM table e time-partitioned tables (TTL + drop whole SSTable/partition) ba RocksDB `DeleteRange` + periodic manual compaction use korun.

- **PostgreSQL Checkpoint I/O Storm & Full-Page Write Explosion.**
  *Symptom:* Protiti 2–5 minute por por 20 second er jonno database latency spike kore ar WAL disk throughput 5x bere jay.
  *Root cause:* `max_wal_size` khub chhoto (default 1 GB) ba `checkpoint_completion_target` low rakhar karone frequent forced checkpoint hocche, ar protiti checkpoint er por first page touch e 8 KB `full_page_writes` WAL e flood korche.
  *Fix:* `max_wal_size` 8 GB–32 GB te baran, `checkpoint_timeout = 15min`, `checkpoint_completion_target = 0.9`, ebong `wal_compression = zstd` enable korun.

- **Size-Tiered Compaction Running Out of Disk Space at 55% Utilization.**
  *Symptom:* Monitoring dekhacche disk 58% full, kintu compaction fail hoye node read-only ba crash hoye geche ("No space left on device").
  *Root cause:* Size-Tiered Compaction e boro SSTable tier (e.g. 400 GB) merge korar shomoy notun compacted file lekha shesh na howa porjonto purono file delete kora jay na — temporary 2x space lage.
  *Fix:* STCS use korle disk utilization 50% er niche rakhar capacity alert set korun, othoba predictable ~1.11x space overhead er jonno **Leveled Compaction** e switch korun.

- **Double Buffering & OOM Kills from Misconfigured Buffer Pool.**
  *Symptom:* Linux OOM Killer database process mere feleche, othoba memory plenty thakar poreo disk read beshi.
  *Root cause:* PostgreSQL e `shared_buffers` 80% RAM e set kora hoyeche (buffered I/O + connection `work_mem` mile RAM exceed koreche), ba InnoDB te `O_DIRECT` off thakay OS page cache ar InnoDB buffer pool duijonei same page copy kore rakhche.
  *Fix:* PostgreSQL e `shared_buffers ≈ 25% RAM` rakhun; InnoDB te `innodb_flush_method = O_DIRECT` diye `innodb_buffer_pool_size ≈ 70–75% RAM` set korun; RocksDB te Block Cache + MemTable + Bloom filter total memory budget explicitly cap korun.

### 1-Minute Cheat Sheet

- **Storage engine choice = disk I/O physics:** sequential disk I/O random disk I/O er cheye orders of magnitude faster ar SSD-friendly.
- **Pages & Buffer Pool:** Databases fixed-size page (8 KB Postgres, 16 KB InnoDB) e disk read/write kore; Buffer Pool dirty page RAM e coalesce kore random I/O komay.
- **WAL (Write-Ahead Log):** Sequential append + `fsync` crash durability guarantee kore; torn page thekate Postgres `full_page_writes` ar InnoDB **Doublewrite Buffer** use kore.
- **B+Tree:** High fanout (depth 3–4 for billions of rows), in-place page updates, fastest point & range reads — kintu random keys (UUIDv4) page splits ar heavy write amplification ghote.
- **LSM-Tree:** Writes go to WAL + sorted RAM **MemTable** → flushed sequentially as immutable **SSTables** → merged in background by **Compaction**; deletes are **tombstones**.
- **STCS vs Leveled Compaction:** **Size-Tiered (STCS)** wins on write amplification (~4–10x) but needs 50% free disk space; **Leveled (LCS)** wins on reads & space (~1.11x) at higher write amplification (~10–30x).
- **RUM Conjecture:** Read, Write, ar Space amplification — shorbochho duita optimize kora jay, tintai eksathe impossible.
- **Bloom Filters:** ~10 bits/key (~1% false positive rate) eliminates 99% of wasted SSTable disk reads on negative lookups; range scans need Prefix Bloom Filters.
- **Engine internals:** **InnoDB** = clustered PK B+Tree + Undo log (keep PK small & sequential); **Postgres** = unordered Heap + CTID indexes + MVCC (`FILLFACTOR` enables HOT updates); **RocksDB** = Leveled LSM + LZ4/Zstd + Block Cache + Rate Limiter.
- **Default rule of thumb:** Read-heavy / ACID / predictable p99 → **B-Tree**; massive write ingestion / huge random-key dataset / tight disk budget → **LSM-Tree**.
