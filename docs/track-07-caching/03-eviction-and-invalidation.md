---
title: "Eviction Policies & Cache Invalidation"
description: "Eviction algorithms (LRU, LFU, FIFO, ARC, W-TinyLFU), TTL jitter, versioned keys, CDC invalidation, and DB-cache race conditions."
---

# Eviction Policies & Cache Invalidation

> Cache e data rakha shohoj, kintu **kon data fele diben** (eviction) ar **kokhon purono data shoraben** (invalidation) — ei dui ta decision-i thik kore apnar system 98% hit ratio te urbe naki stale bug ar DB meltdown e dubbe.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [Caching Strategies](/track-07-caching/02-caching-strategies)

## 1. Core Intuition & Problem Statement

Phil Karlton er bikkhato kotha ta shob senior engineer ektu heshe quote kore: *"There are only two hard things in Computer Science: cache invalidation and naming things."* Hashir kotha mone holeo production e giye bujha jay eta keno shotti.

Dhorun apnar ekta e-commerce platform ache jekhane 50 million product catalog ache (total size ~200 GB), kintu apnar Redis cluster er RAM matro **16 GB**. Protidin flash sale chole, price update hoy protiti minute e, ar background analytics job rate ekbar puro catalog scan kore. Ekhane dui ta fundamental problem shamne ashe:

1. **Memory finite (Eviction Problem):** 200 GB data 16 GB RAM e atbe na. RAM 100% full hoye gele notun key dhukanor age kon purono key ta ber kore dite hobe? Jodi bhul key (jemon homepage er top-selling iPhone) ber kore den ar ekbar-dekha obscure product rekhe den, tahole hit ratio 95% theke 45% e neme ashbe — ar database er upor load 11x bere jabe!
2. **Data mutates (Invalidation Problem):** Seller ekta laptop er dam 1,20,000 taka theke update kore 95,000 taka korlo. Database e update hoyeche, kintu Redis e ekhono 1,20,000 taka cached ache. Customer purono dam dekhche, checkout e giye price mismatch error khacche, ba ulta case e dam barar poreo purono kom dam e order hoye company er loss hocche.

Ekta chhoto real-world analogy bhabun: apnar office desk ta holo **cache** (chhoto kintu super fast access), ar almirah ta holo **database** (boro kintu khuje ber korte shomoy lage). Desk e shorboccho 10 ta file rakha jay. 11 number file anle konta shoraben?
- Je file ta shobar age desk e rekhechilen sheta? (**FIFO**)
- Je file ta shobcheye beshi shomoy dhore haat den nai? (**LRU**)
- Je file ta mot shobcheye kom bar dekhechen? (**LFU**)
- Naki ekta smart assistant je bujhe konta hot ar konta shudhu ekbar dekhechilen? (**ARC / W-TinyLFU**)

Ar dhorun almirah te ekta contract file er clause change hoye gese, kintu apnar desk e purono photocopy ta royeche — jotokkhon na shei photocopy ta chire felen (**explicit invalidation**) ba tar "valid for 1 hour" stamp er meyad shesh hoy (**TTL expiry**), totokkhon apni bhul totho niye kaaj korben.

Ei dui ta mechanism thik na thakle real production system e ja bhange:
- **Sequential scan pollution:** Ekta nightly batch job 10 million cold record pore, LRU cache theke shob hot item evict hoye jay, ar shokal bela p99 latency 18ms theke 650ms e jump kore.
- **Synchronized expiry storm:** Shob product key ekshathe 3600s TTL diye warm kora hoyechilo; thik 1 ghonta por 500,000 key ek second e expire hoye DB CPU 100% kore dey.
- **Ghost stale reads:** Concurrent read ar write er race condition er karone purono value abar cache e dhuke permanently atke thake.

Ei karonei eviction policy ar invalidation strategy shob high-throughput system er (CDN, Redis, JVM in-process cache like Caffeine, database buffer pools like PostgreSQL shared buffers, Linux page cache) heart hisebe kaaj kore.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay kivabe ekta production system e **eviction** (capacity control) ar **invalidation** (freshness control) dui ta alada kintu complementary pipeline hisebe kaaj kore — app-level read/write path er pashapashi CDC (Change Data Capture) asynchronous invalidation path shoho.

```mermaid
flowchart LR
  CLIENT["Client Request"] --> API["API Service"]
  API -->|"1. Read (Key + NS Version)"| CACHE["Cache Layer (W-TinyLFU / LRU)"]
  CACHE -. "Capacity Full" .-> EVICT["Eviction Engine (Admission + Victim Select)"]
  CACHE -. "TTL + Jitter Expired" .-> EXPIRE["Lazy / Active Expiry"]
  API -->|"2. Cache Miss / Write"| DB[("PostgreSQL Primary")]
  API -. "3a. Sync DEL or NS INCR" .-> CACHE
  DB -->|"WAL Stream"| DEBEZIUM["Debezium CDC Connector"]
  DEBEZIUM -->|"Change Event"| KAFKA["Kafka Topic (db.changes)"]
  KAFKA --> WORKER["Cache Invalidator Worker"]
  WORKER -->|"3b. Async Idempotent DEL / Versioned SET"| CACHE
```

**Diagram walkthrough:**

- **Read Path & Versioned Key:** API service prothom e cache check kore (often namespace version prefix shoho). Hit hole sub-millisecond response return hoy.
- **Capacity Control (Eviction Engine):** Cache memory limit (`maxmemory`) touch korle eviction engine decide kore notun entry admit hobe kina (W-TinyLFU admission filter) ar kon purono victim entry drop hobe (LRU/LFU/ARC).
- **Time-Based Safety Net (TTL + Jitter):** Protiti cached item er sathe ekta randomized TTL thake. Kono invalidation event miss holeo item ta infinite time stale thake na.
- **Synchronous Invalidation (3a):** Write er por API service direct `DEL` ba namespace version `INCR` korte pare fast local freshness er jonno.
- **CDC Asynchronous Invalidation (3b):** PostgreSQL er Write-Ahead Log (WAL) theke Debezium change capture kore Kafka te pathay, ar ekta dedicated invalidator worker Redis e idempotent `DEL` chalay. Ete dual-write crash holeo ba onno kono microservice DB update korleo cache automatically sync hoy.

## 3. Deep Dive & Working Mechanism

Ei section e amra prothom e 5 ta major eviction algorithm er internal mechanics dekhbo, tarpor TTL jitter, explicit vs expiry invalidation, versioned keys, CDC invalidation, ar shobcheye tricky part — DB update vs cache delete race conditions — step by step dissect korbo.

### 3.1 Eviction Policies Under the Hood

Cache capacity `C` full hoye gele notun item insert korar jonno ekta existing item evict korte hoy. Optimal theoretical algorithm holo **Belady's MIN** (evict the item that will be needed farthest in the future), kintu real system future dekhte pare na — tai past access pattern (recency ar frequency) diye future predict korte hoy.

#### 1. FIFO (First-In, First-Out)

- **Data structure:** Ekta simple queue (ba circular ring buffer) + hash map. Protiti operation `O(1)`.
- **Mechanism:** Je item shobar age cache e dhukeche, shetai shobar age ber hobe — sheta 10,000 bar access holeo matter kore na.
- **Why it breaks:** Hot item (jemon site config ba homepage banner) shobar age load hoy, tai protiti cycle e hot item-i evict hoye jay! Ar FIFO te **Belady's Anomaly** dekha jay — cache size baraleo kichu access pattern e hit ratio ulto kome jete pare.
- **Modern note:** Pure FIFO khub kom use hoy, tobe modern multi-queue variant **S3-FIFO** (3 ta FIFO queue: small, main, ghost) lock contention komanor jonno high-concurrency cache e popular hocche.

#### 2. LRU (Least Recently Used)

- **Data structure:** Hash map (`key -> Node*`) + Doubly Linked List.
  - `GET(key)`: Hash map theke node peye list er head e move kora — `O(1)`.
  - `PUT(key, val)`: Head e insert kora; capacity full hole tail theke node remove kora — `O(1)`.
- **Recency hypothesis:** Je data ekhon use holo, sheta khub shighroi abar use hobe (temporal locality).
- **Fatal weakness (Scan Pollution):** Dhorun apnar cache e 100,000 hot user profile ache. Hothat ekta analytics export script 150,000 cold archive profile ekbar kore pore gelo. Exact LRU shob 100,000 hot profile ke tail e thele evict kore dibe, ar cache ta 100% useless one-hit-wonder data diye bhore jabe!
- **Redis Approximated LRU:** Exact LRU te protiti key er jonno 2 ta 8-byte pointer (16 bytes overhead) ar global linked list lock lage. Redis er bodole **approximated LRU** use kore: protiti `redisObject` e 24-bit idle timestamp rakhe, ar eviction er shomoy random `maxmemory-samples` (default `5`) ta key sample kore tar moddhe shobcheye purono ta evict kore. `samples=10` set korle hit ratio prai true LRU er kachakachi hoy, ar memory overhead prai zero ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).

#### 3. LFU (Least Frequently Used)

- **Data structure:** Key-to-Node hash map + Frequency-to-DoublyLinkedList map + `minFreq` integer pointer (`O(1)` get/put).
- **Frequency hypothesis:** Je item 5,000 bar access hoyeche sheta 2 bar access howa item er cheye beshi valuable — tai ekta one-time sequential scan LFU cache ke pollute korte pare na.
- **Two classic weaknesses:**
  1. **Historical pollution (Stale frequency):** Election day te ekta news article 500,000 bar read holo. 1 mash por keu sheta pore na, kintu tar frequency counter eto boro je notun hot article gulo take kokhono beat korte pare na — cache permanently jam hoye jay.
  2. **Cold-start starvation:** Notun ekta trending item er frequency `1`; cache full thakle sheta bar bar evict hoye jay tar frequency barar agei.
- **How Redis fixes LFU:** Redis exact integer counter rakhe na — **Morris logarithmic probabilistic counter** (8-bit, max value 255) use kore, jekhane frequency barar shathe increment probability kome (`lfu-log-factor`, default 10), ar **time-based decay** (`lfu-decay-time`, default 1 minute) diye purono item er counter dhire dhire komiye dey. Notun item ke initial counter `5` dewa hoy jate cold-start e sathe sathe evict na hoy.

#### 4. ARC (Adaptive Replacement Cache)

IBM research (Megiddo & Modha) theke asha ARC recency ar frequency er moddhe static choice korar jhamela shesh kore — eta workload dekhe **runtime e nijei adapt kore**. (Note: IBM er ARC patent 2023 e expire hoye geche, tai modern open-source system e ekhon freely use kora jay.)

- **Internal structure (4 ta LRU list):**
  - `T1`: Recent items (ekbar dekha hoyeche — recency tier).
  - `T2`: Frequent items (at least 2 bar dekha hoyeche — frequency tier). `|T1| + |T2| <= C`.
  - `B1`: Ghost list (shudhu keys, kono value na) — `T1` theke recently evicted keys.
  - `B2`: Ghost list — `T2` theke recently evicted keys. `|B1| + |B2| <= C`.
- **Self-tuning parameter `p` (target size for `T1`):**
  1. Kono key `B1` (recency ghost) e hit korle mane amra recency bucket ta beshi chhoto rekhechilam — ARC `p` bariye dey (`T1` boro hoy).
  2. Kono key `B2` (frequency ghost) e hit korle mane amra frequency bucket beshi chhoto rekhechilam — ARC `p` komiye dey (`T2` boro hoy).
- **Result:** Sequential scan ashle `T1` e dhuke `T2` ke touch na korei ber hoye jay (scan resistant), abar workload recency-heavy hole automatically `T1` boro hoye jay. ZFS ARC ei algorithm er shobcheye famous production implementation.

#### 5. W-TinyLFU (Window TinyLFU)

Modern in-process caches — Java er **Caffeine**, Go er **Ristretto** ar **Otter** — prai shobai W-TinyLFU use kore. Eta eviction er age **Admission Policy** (ke cache e dhukar joggo?) introduce kore.

```mermaid
flowchart LR
  IN["Incoming Item (X)"] --> WIN["Window Cache (1% LRU)"]
  WIN -->|"Evicted Candidate (X)"| FILTER["TinyLFU Admission Filter (4-bit Count-Min Sketch)"]
  MAIN_P["Main Probation (20% SLRU)"] -->|"Victim (Y)"| FILTER
  FILTER -->|"freq(X) > freq(Y)"| MAIN_P
  FILTER -->|"freq(X) <= freq(Y)"| DROP["Drop Candidate (X)"]
  MAIN_P -->|"Re-accessed (Hit)"| MAIN_PR["Main Protected (80% SLRU)"]
  MAIN_PR -->|"Evicted"| MAIN_P
```

**Kivabe W-TinyLFU kaaj kore (step by step):**

1. **Window Cache (1% of capacity, LRU):** Protiti notun item prothom e chhoto Window LRU te dhuke. Ete bursty/recency traffic (jemon ekta notun viral tweet) cold-start e mara jay na.
2. **TinyLFU Admission Filter:** Window theke jokhon ekta candidate `X` evict hoy, tokhon Main Cache er Probation segment er tail victim `Y` er shathe tar frequency compare kora hoy. Frequency track korte exact map lage na — use hoy ekta compact **4-bit Count-Min Sketch** + **Doorkeeper Bloom Filter** ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)), ja per item matro ~8 bytes memory ney!
3. **Admission Decision:** Jodi `estFreq(X) > estFreq(Y)`, tahole `X` Main Cache e dhuke ar `Y` evict hoy. Na hole `X` directly drop hoy ar `Y` beche jay.
4. **Segmented LRU (SLRU) Main Cache (99% of capacity):**
   - **Probation (20%):** Notun admitted item ekhane thake.
   - **Protected (80%):** Probation e thaka obosthay abar access hole item ta Protected segment e promote hoy. Protected full hole tar tail item Probation e demote hoy (direct drop hoy na).
5. **Periodic Aging (Reset):** Total access count ekta threshold (usually `10 * C`) cross korle Count-Min Sketch er shob counter **right-shift (halve)** kora hoy. Ete purono historical frequency fade hoye jay — LFU er stale-popularity problem completely solve!

Benchmark e Zipfian, database, search, ar mixed workloads e W-TinyLFU prai shob khetre LRU, LFU, ar ARC ke beat kore, ar memory overhead o khub kom.

---

### 3.2 TTL Design, Expiration Mechanics & Jitter

Eviction cache full hole trigger hoy; **TTL (Time-To-Live)** time shesh hole key expire kore — cache khali thakleo.

#### Passive vs Active Expiration (Redis Example)

Cache engine kivabe jaane 10 million key er moddhe konta exact ei millisecond e expire hoyeche? Timer thread 10 million key er jonno chalano impossible. Tai Redis dui ta strategy combine kore:

1. **Passive (Lazy) Expiration:** Client jokhon `GET key` kore, Redis check kore `now > expire_at`. True hole sathe sathe key delete kore `nil` return kore. Problem: je key r keu kokhono read korbe na, sheta RAM e zombie hoye pore thakbe!
2. **Active (Background) Expiration:** Redis protiti 100ms e (10 Hz) TTL-wala key gulo theke random **20 ta key** sample kore. Expired gulo delete kore. Jodi 20 tar moddhe **25% er beshi (>5 ta)** expired pawa jay, tahole sathe sathe abar loop chalay (CPU budget cap 25ms porjonto). Ete zombie key memory jam korte pare na, abar event loop o block hoy na.

#### Designing TTLs & Adding Jitter

Bhalo TTL design korar 3 ta rule:
1. **Staleness tolerance onujayi tiering:**
   - Static config / country list: `1h – 24h`
   - Product catalog / user profile: `5m – 15m` (plus explicit invalidation)
   - Inventory count / pricing during sale: `5s – 30s` (or no cache / read-through with strict invalidation)
2. **Mandatory Jitter (Randomization):** Dhorun apni server startup e ba nightly batch e 200,000 product cache e load korlen exact `TTL = 3600s` diye. Thik 1 ghonta por 200,000 key eksathe expire hobe — shob request ek second e DB te hit korbe (**Cache Avalanche**, details in [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
   - **Fix:** Base TTL er shathe `±10%` to `±20%` uniform random jitter jog korun:
     `effectiveTTL = baseTTL + randomInt(-0.15 * baseTTL, +0.15 * baseTTL)`
   - Ete 3600s er key gulo 3060s theke 4140s er moddhe (18 minute jure) smoothly expire hobe — DB traffic flat thakbe.
3. **Soft TTL vs Hard TTL (Logical vs Physical Expiry):** Value er bhitore ekta `softExpireAt` timestamp rekhe Redis e hard TTL set kora hoy `2x` ba `3x` boro. Soft TTL par hole ekta background goroutine/promise refresh kore, kintu concurrent user ra ekhono fast cached response pay — latency spike zero.

---

### 3.3 Explicit Invalidation vs Expiry (TTL)

| Dimension | TTL-Only (Expiry) | Explicit Invalidation (`DEL` / `SET`) | Hybrid (Explicit + Safety TTL) |
|---|---|---|---|
| Freshness | Bounded staleness (seconds to hours) | Near real-time (milliseconds) | Near real-time + self-healing |
| Write-path coupling | Zero coupling (DB writer cache chine na) | Tight coupling (writer ke shob cache key jante hoy) | Moderate (or decoupled via CDC) |
| Derived / list keys | Automatically expires | Hard to track (pagination, search results) | Versioned keys + TTL |
| Failure mode | Stale data until TTL | Dropped `DEL` = stale forever | Dropped `DEL` heals at TTL |

**Golden rule in production:** Kokhono *shudhu* explicit invalidation use korben na (TTL chhara). Network timeout, Redis failover, ba application crash er karone ekta `DEL` miss hole shei key **bochorer por bochor** stale thakbe. Shobshomoy **Explicit Invalidation + Safety TTL (with jitter)** combine korun.

---

### 3.4 Versioned & Namespaced Keys (O(1) Bulk Invalidation)

Dhorun apnar multi-tenant SaaS app e `tenant:42` er under e 8,000 cached key ache:
- `tenant:42:products:page:1`
- `tenant:42:products:page:2`
- `tenant:42:products:category:electronics:sort:price`

Tenant 42 jokhon bulk price import korlo, apnar ei 8,000 ta key invalidate korte hobe. Kivabe korben?

- **Anti-pattern 1 (`KEYS tenant:42:*`):** Redis single-threaded; 10 million key er moddhe `KEYS` chalale Redis 500ms–3s puro freeze hoye jabe — pura production down!
- **Anti-pattern 2 (`SCAN` + `UNLINK` loop):** Safe, kintu `O(N)` over entire keyspace; 10 million key scan korte minute lege jete pare ar network chattiness bhoyaboho.
- **Anti-pattern 3 (Secondary Index Set):** Protiti key ekta Redis `SET` (`idx:tenant:42`) e track kora. Kaj kore chhoto group (10–200 keys) er jonno, kintu 50,000 key hole `SMEMBERS` + `DEL` memory spike ar race condition toiri kore.

**The Production Solution — Namespace Version Counter (2-Step Key Indirection):**

1. Protiti tenant er jonno ekta chhoto integer counter key rakhun: `ns:tenant:42 -> "14"`.
2. Shob data key ei version number diye prefix/embed korun:
   `tenant:42:v14:products:page:1`
3. **Read flow:**
   - Prothom e `GET ns:tenant:42` kore version (`14`) nin (ba local L1 in-process cache e 1–2s rakhte paren jodi tiny staleness acceptable hoy).
   - Tarpor `GET tenant:42:v14:products:page:1` read korun.
4. **Bulk Invalidation in `O(1)`:**
   - Shudhu ekta atomic command: `INCR ns:tenant:42` -> value hoye gelo `"15"`!
   - Sathe sathe shob reader `tenant:42:v15:...` khujbe. Purono `v14` er 8,000 ta key instant unreachable hoye gelo!
   - Purono `v14` key gulo keu delete korbe na — tader TTL shesh hole ba LRU/LFU eviction e automatically RAM free hoye jabe.

**Bonus Use Case — Schema Version Prefix:** Deploy er shomoy cached JSON/Protobuf struct e notun required field add korle old cached payload deserialize korte giye crash korte pare. Key format e static schema version rakhun: `user:schema_v3:991`. Notun code deploy korle `schema_v4` e shift korun — zero deserialization crash, ar rollback korleo old `schema_v3` keys untouched thake!

---

### 3.5 CDC-Driven Invalidation (Eliminating Dual Writes)

Application code theke `UPDATE db` + `DEL redis` korar boro problem holo **Dual-Write Failure** ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)):

- DB commit hoyeche, kintu next line e Redis `DEL` korar age pod OOM-killed holo ba Redis timeout dilo → DB updated, cache stale.
- Billing service, Admin panel, ar ekta SQL migration script tin-jon-i `products` table update kore, kintu shudhu Catalog service Redis invalidate kore → onno dui source er update cache e reflect hoy na!

**CDC-Driven Architecture kivabe eta solve kore:**

1. **Single Source of Truth = Database Transaction Log:** PostgreSQL er Write-Ahead Log (WAL) ba MySQL er binlog e protiti committed `INSERT`, `UPDATE`, `DELETE` sequentially record hoy.
2. **Capture (Debezium):** Debezium logical replication slot diye WAL stream pore, commit howa row change ke structured JSON/Avro event e convert kore Kafka topic (e.g. `pg.public.products`) e publish kore (keyed by primary key `product_id`, tai same row er ordering preserved thake).
3. **Consume & Invalidate:** Ekta lightweight stateless consumer (Go / Node.js) Kafka topic pore:
   - Event payload theke affected entity ID (`product_id`) ar tenant ID ber kore.
   - Redis e idempotent `DEL product:<id>` (ba `INCR ns:tenant:<tid>`) execute kore.
   - Redis temporarily unreachable hole Kafka offset commit kore na — automatic retry + exponential backoff.
4. **Metrics & Latency:** End-to-end invalidation lag typically **30ms – 300ms** (WAL flush + Debezium poll + Kafka broker + consumer `DEL`).

**Key advantage:** Jei table update koruk na keno (Catalog service, Admin UI, batch SQL job), WAL e commit holei cache guaranteed invalidate hobe. Application write path theke Redis dependency completely shoriye dewa jay — Redis down thakleo writes 100% succeed kore.

---

### 3.6 Race Conditions Between DB Update and Cache Delete

Cache-aside pattern ([Caching Strategies](/track-07-caching/02-caching-strategies)) e concurrent reader ar writer thakle ordering er shomanno bhul e **permanent stale cache** toiri hoy. Cholo shob ordering analyze kori.

#### Ordering 1: Delete Cache First → Then Update DB (BROKEN)

1. Writer A `DEL product:42` kore (cache khali).
2. Writer A DB update korar agei Reader B ashe, cache miss pay, DB theke **old value (v1 = 100)** pore.
3. Writer A DB te **new value (v2 = 200)** commit kore.
4. Reader B tar old value **v1 = 100** cache e `SET` kore dey!
- **Outcome:** DB te `200`, cache e `100` — permanently corrupt until TTL. High probability because DB write takes 5–20ms while concurrent read happens in <1ms.

#### Ordering 2: Update DB First → Then Update Cache with `SET` (BROKEN on Concurrent Writes)

1. Writer A DB te `v1 = 100` commit kore.
2. Writer B DB te `v2 = 200` commit kore.
3. Network scheduling er karone Writer B age Redis e `SET v2 = 200` kore.
4. Delayed Writer A pore Redis e `SET v1 = 100` kore!
- **Outcome:** DB te `200`, cache e `100`. Plus, cold key holeo protiti write e cache populate kore RAM waste hoy (lazy population lost).

#### Ordering 3: Update DB First → Then Delete Cache (Standard Cache-Aside — Much Safer, Narrow Race)

Nicher sequence diagram ta dekhay keno "Update DB → Delete Cache" 99.99% case e safe, kintu kon exact narrow interleaving e tao race condition hoy:

```mermaid
sequenceDiagram
  participant R as Reader (Miss)
  participant C as Redis Cache
  participant DB as PostgreSQL Primary
  participant W as Writer (Update)

  R->>C: GET product:42 (MISS)
  R->>DB: SELECT price FROM products WHERE id=42
  DB-->>R: Returns OLD price = 100 (version 1)
  Note over R: Reader stalls (GC pause / network jitter 80ms)
  W->>DB: UPDATE products SET price=200, version=2 WHERE id=42
  DB-->>W: COMMIT OK
  W->>C: DEL product:42
  C-->>W: OK
  Note over R: Reader wakes up and populates cache
  R->>C: SET product:42 value=100 (OLD)
  C-->>R: OK (Cache is now STALE with 100 while DB has 200)
```

**Keno eta Ordering 1 er cheye onek rare?** Karon ei race ghotar jonno 3 ta condition eksathe true hote hoy: (a) cache miss obosthay reader ashte hobe, (b) reader er `SELECT` finish howar por `SET` korar age writer er puro `UPDATE` (disk fsync + lock) + `DEL` complete hote hobe. Normally DB write > DB read, tai chance kom — **kintu** JVM/Node GC pause, network packet drop, ba **Read Replica lag** ([Replication](/track-05-database-internals-scaling/02-replication)) thakle eta production e regular ghote!

#### How to Mitigate & Eliminate This Race Condition

1. **Read Primary on Cache Miss (or Version-Check Replica):** Cache populate korar shomoy lagging read replica theke read korle stale data cache e dhokar chance 100x bere jay. Critical entities er cache-fill read primary theke korun, ba replica LSN/version verify korun.
2. **Delayed Double Delete (Heuristic):**
   - `DEL cache` → `UPDATE DB` → async delay `500ms` (longer than p99 read+GC time) → `DEL cache` again.
   - *Limitation:* Delay magic number guess korte hoy; process crash hole second delete haray (tai message queue delayed message use korte hoy).
3. **Monotonic Version Guard / Fencing Token (Deterministic — Recommended):**
   - Protiti DB row e ekta monotonic `version` column (`BIGINT`, incremented on every `UPDATE`) thake.
   - Cache e shudhu value na, `{version, data}` (ba Redis Hash `v`, `payload`) rakha hoy.
   - Writer `DEL` er bodole **versioned tombstone** (short TTL, e.g. 10s, `{version: 2, deleted: true}`) set korte pare, ba updated `{version: 2, data}` set korte pare via **Redis Lua script**:
     - `IF existing_version >= incoming_version THEN reject write`.
   - Ekhon stalled Reader `version: 1` niye ashle Lua script dekhe Redis e already `version: 2` (tombstone ba data) ache — reader er stale write **atomically rejected**!
4. **Cache Leases (Meta / Facebook Memcache Paper):**
   - Cache miss hole cache server reader ke ekta unique 64-bit **lease token** dey.
   - Writer jokhon key ta invalidate (`DEL`) kore, cache server shei key er active lease token invalidate kore dey.
   - Stalled reader pore purono lease token niye `SET` korte ashle cache server `SET` ta silently ignore kore! Ete **stale set** ar **thundering herd** dui tai eksathe solve hoy ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).

## 4. Practical Examples (Code / SQL / Config)

Ekhane amra 3 ta production-grade implementation dekhbo: (1) TypeScript e `O(1)` LRU + TTL Jitter + Namespaced Key Manager, (2) Redis Lua atomic version-guarded write (DB-cache race condition elimination), ar (3) Go 1.22+ e Kafka CDC Cache Invalidator Worker.

### 4.1 TypeScript: O(1) In-Process LRU Cache with TTL Jitter

Ei implementation ta dekhay kivabe doubly linked list + `Map` diye strict `O(1)` LRU banate hoy, shathe randomized TTL jitter (cache avalanche atkate) ar lazy expiration on read.

```ts
// lru-cache.ts — Production-grade O(1) LRU cache with TTL jitter (Node.js 20+)
import { randomInt } from "node:crypto";

const DEFAULT_JITTER_RATIO = 0.15; // +/- 15% TTL smear to prevent synchronized expiry
const MIN_CAPACITY = 1;

interface CacheNode<K, V> {
  key: K;
  value: V;
  expiresAtMs: number;
  prev: CacheNode<K, V> | null;
  next: CacheNode<K, V> | null;
}

export interface LruMetrics {
  hits: number;
  misses: number;
  evictions: number;
  expirations: number;
}

export class JitteredLruCache<K, V> {
  private readonly capacity: number;
  private readonly jitterRatio: number;
  private readonly store = new Map<K, CacheNode<K, V>>();
  private head: CacheNode<K, V> | null = null; // Most recently used
  private tail: CacheNode<K, V> | null = null; // Least recently used
  private metrics: LruMetrics = { hits: 0, misses: 0, evictions: 0, expirations: 0 };

  constructor(capacity: number, jitterRatio = DEFAULT_JITTER_RATIO) {
    if (!Number.isInteger(capacity) || capacity < MIN_CAPACITY) {
      throw new RangeError(`Cache capacity must be an integer >= ${MIN_CAPACITY}`);
    }
    if (jitterRatio < 0 || jitterRatio >= 1) {
      throw new RangeError("jitterRatio must be in [0, 1)");
    }
    this.capacity = capacity;
    this.jitterRatio = jitterRatio;
  }

  public get(key: K): V | undefined {
    const node = this.store.get(key);
    if (!node) {
      this.metrics.misses++;
      return undefined;
    }

    // Lazy expiration check before promoting the entry
    if (Date.now() >= node.expiresAtMs) {
      this.removeNode(node);
      this.store.delete(key);
      this.metrics.expirations++;
      this.metrics.misses++;
      return undefined;
    }

    this.moveToHead(node);
    this.metrics.hits++;
    return node.value;
  }

  public set(key: K, value: V, baseTtlMs: number): void {
    if (baseTtlMs <= 0) {
      throw new RangeError("baseTtlMs must be positive");
    }
    const expiresAtMs = Date.now() + this.applyJitter(baseTtlMs);
    const existing = this.store.get(key);

    if (existing) {
      existing.value = value;
      existing.expiresAtMs = expiresAtMs;
      this.moveToHead(existing);
      return;
    }

    const node: CacheNode<K, V> = {
      key,
      value,
      expiresAtMs,
      prev: null,
      next: null,
    };
    this.store.set(key, node);
    this.addToHead(node);

    // Evict least recently used item when over capacity
    if (this.store.size > this.capacity && this.tail) {
      const victim = this.tail;
      this.removeNode(victim);
      this.store.delete(victim.key);
      this.metrics.evictions++;
    }
  }

  public delete(key: K): boolean {
    const node = this.store.get(key);
    if (!node) return false;
    this.removeNode(node);
    return this.store.delete(key);
  }

  public getMetrics(): Readonly<LruMetrics> {
    return { ...this.metrics };
  }

  private applyJitter(baseTtlMs: number): number {
    if (this.jitterRatio === 0) return baseTtlMs;
    const maxDelta = Math.floor(baseTtlMs * this.jitterRatio);
    if (maxDelta < 1) return baseTtlMs;
    // Uniform integer jitter in [-maxDelta, +maxDelta]
    const delta = randomInt(-maxDelta, maxDelta + 1);
    return Math.max(1, baseTtlMs + delta);
  }

  private addToHead(node: CacheNode<K, V>): void {
    node.prev = null;
    node.next = this.head;
    if (this.head) this.head.prev = node;
    this.head = node;
    if (!this.tail) this.tail = node;
  }

  private removeNode(node: CacheNode<K, V>): void {
    if (node.prev) node.prev.next = node.next;
    else this.head = node.next;

    if (node.next) node.next.prev = node.prev;
    else this.tail = node.prev;

    node.prev = null;
    node.next = null;
  }

  private moveToHead(node: CacheNode<K, V>): void {
    if (node === this.head) return;
    this.removeNode(node);
    this.addToHead(node);
  }
}
```

**Code walkthrough:** `store` (`Map`) diye key lookup `O(1)`, ar doubly linked list (`head`/`tail`) diye promotion o eviction `O(1)`. `applyJitter()` method e `node:crypto` er `randomInt` diye uniform `±15%` smear dewa hoyeche jate bulk warm-up korleo keys ekshathe expire na hoy. `getMetrics()` diye production e hit ratio ar eviction rate Prometheus e export kora jay.

---

### 4.2 Redis Lua + TypeScript: Version-Guarded Cache Fill & Namespace Invalidation

Ei example ta **DB update vs stalled reader race condition** 100% atomically solve kore. Protiti Redis Hash key te `version`, `state` (`"DATA"` or `"TOMBSTONE"`), ar `payload` rakha hoy. Writer DB commit korar por `version` niye tombstone set kore (short TTL 15s), ar reader cache miss e populate korar shomoy Lua script check kore `incoming_version > current_version`.

```lua
-- versioned_cache_write.lua
-- Atomically writes data or a tombstone only if incoming_version is strictly newer.
-- KEYS[1]: cache key (e.g. "shop:42:v7:product:991")
-- ARGV[1]: incoming monotonic version (integer string)
-- ARGV[2]: state ("DATA" or "TOMBSTONE")
-- ARGV[3]: serialized JSON payload (empty string for TOMBSTONE)
-- ARGV[4]: TTL in milliseconds (with jitter applied by caller)

local key = KEYS[1]
local incomingVer = tonumber(ARGV[1])
local state = ARGV[2]
local payload = ARGV[3]
local ttlMs = tonumber(ARGV[4])

local currentVerStr = redis.call("HGET", key, "version")
if currentVerStr then
  local currentVer = tonumber(currentVerStr)
  -- Reject stale writes from delayed readers or out-of-order writers
  if incomingVer <= currentVer then
    return 0
  end
end

redis.call("HSET", key,
  "version", tostring(incomingVer),
  "state", state,
  "payload", payload
)
redis.call("PEXPIRE", key, ttlMs)
return 1
```

Ebar dekhi TypeScript service kivabe ei Lua script ar **O(1) Namespace Versioning** eksathe use kore:

```ts
// versioned-product-cache.ts — Race-free cache-aside with O(1) tenant invalidation
import { randomInt } from "node:crypto";
import type { Redis } from "ioredis";

const SCHEMA_VERSION = "s2"; // Bump on breaking JSON schema changes
const DATA_BASE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TOMBSTONE_TTL_MS = 15 * 1000; // Covers worst-case reader GC pause + DB read
const JITTER_PERCENT = 0.15;

export interface ProductRecord {
  id: string;
  tenantId: string;
  priceCents: number;
  version: number; // Monotonic BIGINT from PostgreSQL row
}

export class VersionedProductCache {
  private readonly writeSha: string;

  constructor(
    private readonly redis: Redis,
    luaScriptSha: string
  ) {
    this.writeSha = luaScriptSha;
  }

  private nsKey(tenantId: string): string {
    return `ns:${SCHEMA_VERSION}:tenant:${tenantId}`;
  }

  private async getTenantNamespaceVersion(tenantId: string): Promise<string> {
    const ver = await this.redis.get(this.nsKey(tenantId));
    return ver ?? "1";
  }

  private async buildProductKey(tenantId: string, productId: string): Promise<string> {
    const nsVer = await this.getTenantNamespaceVersion(tenantId);
    return `tenant:${tenantId}:v${nsVer}:${SCHEMA_VERSION}:product:${productId}`;
  }

  public async getProduct(tenantId: string, productId: string): Promise<ProductRecord | null> {
    const key = await this.buildProductKey(tenantId, productId);
    const entry = await this.redis.hgetall(key);

    // Cache miss or active tombstone -> caller must read from DB primary
    if (!entry || !entry.state || entry.state === "TOMBSTONE") {
      return null;
    }
    return JSON.parse(entry.payload) as ProductRecord;
  }

  public async populateIfNewer(product: ProductRecord): Promise<boolean> {
    const key = await this.buildProductKey(product.tenantId, product.id);
    const jitteredTtl = this.withJitter(DATA_BASE_TTL_MS);

    const applied = await this.redis.evalsha(
      this.writeSha,
      1,
      key,
      String(product.version),
      "DATA",
      JSON.stringify(product),
      String(jitteredTtl)
    );
    return applied === 1;
  }

  // Called immediately after PostgreSQL COMMIT increments product.version
  public async invalidateSingleProduct(
    tenantId: string,
    productId: string,
    newVersion: number
  ): Promise<void> {
    const key = await this.buildProductKey(tenantId, productId);
    await this.redis.evalsha(
      this.writeSha,
      1,
      key,
      String(newVersion),
      "TOMBSTONE",
      "",
      String(TOMBSTONE_TTL_MS)
    );
  }

  // O(1) bulk invalidation of ALL cached products for a tenant (zero KEYS/SCAN)
  public async invalidateEntireTenant(tenantId: string): Promise<number> {
    return this.redis.incr(this.nsKey(tenantId));
  }

  private withJitter(baseMs: number): number {
    const delta = Math.floor(baseMs * JITTER_PERCENT);
    return baseMs + randomInt(-delta, delta + 1);
  }
}
```

**Keno eta production-ready?**
1. **Stalled reader safe:** Reader `version=1` niye 80ms pause kore woke up holeo, writer er `TOMBSTONE (version=2)` already Redis e ache — Lua script `1 <= 2` dekhe stale write reject korbe.
2. **O(1) tenant wipe:** `invalidateEntireTenant()` ekta single `INCR` e 100,000 key invalidate kore; purono keys jittered TTL shesh hole automatically clean hoy.
3. **Zero schema deploy crash:** `SCHEMA_VERSION = "s2"` change korle rolling deploy er shomoy old ar new pod eksathe safe bhabe chole.

---

### 4.3 Go: Kafka CDC-Driven Cache Invalidator Worker

Ei Go 1.22+ consumer ta Debezium PostgreSQL CDC event (Kafka topic `pg.public.products`) pore ar Redis e atomic versioned tombstone write kore. Ete app write path Redis failure theke decoupled thake, ar DBA/admin/cron script DB change korleo cache invalidate hoy.

```go
// cdc_invalidator.go — Decoupled Debezium/Kafka cache invalidation worker (Go 1.22+)
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/segmentio/kafka-go"
)

const (
	redisOpTimeout    = 2 * time.Second
	tombstoneTTLMs    = 15000 // 15s fencing window against lagging readers
	schemaVersion     = "s2"
	maxProcessRetries = 3
)

// DebeziumEnvelope models the standard Debezium CDC event payload.
type DebeziumEnvelope struct {
	Payload struct {
		Op     string      `json:"op"` // "c" create, "u" update, "d" delete
		Before *ProductRow `json:"before"`
		After  *ProductRow `json:"after"`
	} `json:"payload"`
}

type ProductRow struct {
	ID       string `json:"id"`
	TenantID string `json:"tenant_id"`
	Version  int64  `json:"version"`
}

type CacheInvalidator struct {
	rdb       *redis.Client
	writeLua  *redis.Script
	logger    *slog.Logger
}

func NewCacheInvalidator(rdb *redis.Client, luaSource string, logger *slog.Logger) *CacheInvalidator {
	return &CacheInvalidator{
		rdb:      rdb,
		writeLua: redis.NewScript(luaSource),
		logger:   logger,
	}
}

func (ci *CacheInvalidator) HandleMessage(ctx context.Context, msg kafka.Message) error {
	var env DebeziumEnvelope
	if err := json.Unmarshal(msg.Value, &env); err != nil {
		// Malformed message: log and route to DLQ in production rather than blocking partition
		return fmt.Errorf("unmarshal debezium event offset=%d: %w", msg.Offset, err)
	}

	row := env.Payload.After
	if env.Payload.Op == "d" {
		row = env.Payload.Before
	}
	if row == nil || row.ID == "" || row.TenantID == "" {
		return nil // Heartbeat or snapshot tombstone; nothing to invalidate
	}

	// For hard deletes, bump version by 1 so the tombstone fences all prior versions
	fenceVersion := row.Version
	if env.Payload.Op == "d" {
		fenceVersion++
	}

	return ci.writeTombstoneWithRetry(ctx, row.TenantID, row.ID, fenceVersion)
}

func (ci *CacheInvalidator) writeTombstoneWithRetry(
	ctx context.Context,
	tenantID, productID string,
	version int64,
) error {
	var lastErr error
	for attempt := 1; attempt <= maxProcessRetries; attempt++ {
		opCtx, cancel := context.WithTimeout(ctx, redisOpTimeout)

		nsKey := fmt.Sprintf("ns:%s:tenant:%s", schemaVersion, tenantID)
		nsVer, err := ci.rdb.Get(opCtx, nsKey).Result()
		if errors.Is(err, redis.Nil) {
			nsVer = "1"
			err = nil
		}
		if err == nil {
			cacheKey := fmt.Sprintf("tenant:%s:v%s:%s:product:%s", tenantID, nsVer, schemaVersion, productID)
			_, err = ci.writeLua.Run(
				opCtx,
				ci.rdb,
				[]string{cacheKey},
				version,
				"TOMBSTONE",
				"",
				tombstoneTTLMs,
			).Int()
		}
		cancel()

		if err == nil {
			return nil
		}
		lastErr = err
		ci.logger.Warn("redis invalidation retry",
			"attempt", attempt,
			"product_id", productID,
			"err", err,
		)
		time.Sleep(time.Duration(attempt*100) * time.Millisecond)
	}
	return fmt.Errorf("invalidation failed after %d attempts for product=%s: %w", maxProcessRetries, productID, lastErr)
}
```

**Code walkthrough:** Kafka consumer ekta partition er message order e pore, tai same `product_id` er update gulo strict order e process hoy. Hard delete (`op == "d"`) hole `fenceVersion` 1 bariye tombstone dewa hoy jate purono version er kono concurrent reader deleted row ta cache e resurrect korte na pare. Retry fail korle error return hoy ebong caller Kafka offset commit kore na (at-least-once delivery guarantee).

## 5. System Designer's Trade-offs

### Eviction Policy Comparison

| Policy | Complexity | Memory Overhead | Scan Resistant? | Adapts to Shifting Workload? | Best Used For |
|---|---|---|---|---|---|
| FIFO | `O(1)` | Minimal (1 pointer/item) | No | No | Embedded/minimal buffers, S3-FIFO building block |
| LRU (Exact) | `O(1)` | Medium (2 pointers = 16B/item) | No (scan thrashes cache) | Yes (recency-focused) | General-purpose recency workloads (sessions, recent feeds) |
| LRU (Approximated) | `O(1)` | Very Low (24-bit clock) | No | Yes (approximate) | Distributed caches like Redis (`allkeys-lru`) |
| LFU (with Aging) | `O(1)` | Low–Medium (counter + decay) | Yes | Slow (needs decay tuning) | Skewed Zipfian workloads (CDNs, product catalogs, `allkeys-lfu`) |
| ARC | `O(1)` | Medium (ghost key lists `B1`/`B2`) | Yes | Yes (self-tunes `p`) | Storage/DB buffer pools (ZFS), mixed recency + scan workloads |
| W-TinyLFU | `O(1)` | Very Low (~8B sketch + SLRU) | Yes (admission filter) | Yes (Window + periodic halving) | Modern in-process caches (Caffeine, Ristretto, Otter) |

### Invalidation Strategy Comparison

| Strategy | Consistency Window | Write Latency Impact | Operational Complexity | Failure Resilience |
|---|---|---|---|---|
| TTL Only (with Jitter) | Seconds to hours (bounded) | Zero | Lowest | Highest (no write coupling) |
| Sync `DEL` + Safety TTL | Milliseconds (narrow race possible) | +1–3ms on write path | Low | Medium (dual-write risk if crash) |
| Versioned Keys + `INCR` | Immediate (`O(1)` bulk wipe) | +1ms (`INCR`) + extra read hop | Low–Medium | High (old keys auto-expire) |
| Version-Guarded Tombstone (Lua) | Milliseconds (race-eliminated) | +1–3ms (Lua eval) | Medium | High (requires DB `version` column) |
| CDC-Driven (Debezium + Kafka) | 30ms–300ms (eventual) | Zero on app write path | High (Kafka + Debezium ops) | Highest (durable replay, polyglot safe) |

### When to use

- **W-TinyLFU / LFU with Aging:** Skewed read distributions (80/20 rule — top 5% items serve 80% reads) ba jekhane periodic batch scans cache pollute korte pare.
- **LRU (`allkeys-lru`):** Temporal locality dominant hole (user session, recent chat messages, news feed timeline) jekhane recent items shobcheye beshi access hoy.
- **TTL + Jitter alone:** Analytics dashboard, public blog post, leaderboard, weather data — jekhane 30 second theke 10 minute staleness user er jonno acceptable.
- **Sync Invalidation + Version Guard + Safety TTL:** User profile, e-commerce price, feature flags — jekhane user update korar por nijei sathe sathe notun value dekhte chay (read-your-own-writes, see [Consistency Models](/track-09-distributed-systems/03-consistency-models)).
- **CDC-Driven Invalidation:** Multi-service architecture jekhane multiple microservices ba legacy batch jobs same database tables mutate kore ebong dual-write inconsistency unacceptable.

### When NOT to use

- **Exact LRU for scan-heavy workloads:** Nightly ETL ba full-table search cache path diye gele LRU hit ratio zero te namiye debe.
- **CDC Invalidation for small monoliths:** Ekta single service + single Postgres app e Debezium + Kafka cluster chalano classic over-engineering — simple `UPDATE DB -> DEL cache + jittered TTL` onek beshi maintainable.
- **Explicit invalidation for high-write, low-read keys:** Protiti second e 10,000 bar write hocche kintu minute e 5 bar read hoy (jemon telemetry counter) — cache invalidation overhead DB read er cheye beshi hobe.
- **Strong consistency requirements (bank balances, seat booking):** Cache-aside invalidation race ar network partition er karone strict serializability guarantee kore na — direct DB primary transaction use korun.

### Pros

- **Right eviction policy = free hardware:** LRU theke W-TinyLFU ba LFU e switch korle same RAM e hit ratio 80% theke 92% e uthte pare — jeta DB load 60% komiye dey ek taka extra hardware chharai!
- **Hybrid invalidation (Explicit/CDC + Jittered TTL):** Best of both worlds — normal time e millisecond freshness, failure holeo self-healing bounded staleness.
- **O(1) Namespace versioning:** Dangerous `KEYS *` ba slow `SCAN` chharai instant bulk invalidation.

### Cons

- **Eviction tuning blind spots:** Redis `lfu-decay-time` ba `maxmemory-samples` bhul tune korle subtle hit ratio drop hoy ja lokkho kora kothin monitoring chhara.
- **Extra hop in versioned keys:** Protiti read e namespace version lookup ekta extra Redis round-trip (0.3–1ms) jog kore, jodio Redis pipelining ba short L1 cache diye eta minimize kora jay.
- **CDC lag breaks read-your-own-writes:** User profile save kore sathe sathe page reload dile 150ms CDC lag er moddhe purono profile dekhte pare (fix: sync `DEL` for the acting user + CDC as universal safety net).

### Alternatives

- **HTTP / Edge Caching (`ETag`, `stale-while-revalidate`):** Public API ar static/semi-static content er jonno app-level Redis invalidation er bodole CDN surrogate keys ar HTTP conditional validation use korun ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
- **Write-Through Cache:** Read-heavy kintu write-moderate workload e DB ar cache ekshathe update kore invalidation complexity komano jay ([Caching Strategies](/track-07-caching/02-caching-strategies)).
- **PostgreSQL Native Buffer Pool / Materialized Views:** Total working set DB server RAM e fit hole distributed Redis cache add korar kono dorkar-i nai — zero invalidation bug!

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Pitfall 1: Fixed TTL without Jitter (Cache Avalanche).**
  *Symptom:* Protiti sharp hour er shuru te (12:00, 1:00, 2:00) API p99 latency 25ms theke 2.4s e jump kore ar PostgreSQL CPU 95% touch kore 40 second er jonno.
  *Root cause:* Cache warm-up job shob 100,000 key exact `TTL = 3600s` diye set korechilo, tai shob key ekshathe expire hocche.
  *Fix:* Protiti cache `SET` e base TTL er upor `±10%–20%` random jitter mandatory korun; cache helper library level e enforce korun jate developer bhul koreo jitter chara TTL dite na pare.

- **Pitfall 2: Setting `volatile-lru` in Redis When Keys Have No TTL.**
  *Symptom:* Redis memory 100% full, `OOM command not allowed when used memory > 'maxmemory'` error throw hocche, shob write fail korche, kintu eviction count `0`!
  *Root cause:* Redis er `maxmemory-policy` chilo `volatile-lru` (shudhu TTL-wala key evict kore), kintu 70% key TTL chhara insert kora hoyechilo.
  *Fix:* Pure cache cluster e `allkeys-lru` ba `allkeys-lfu` use korun, ar application level e TTL mandatory korun. Cache ar persistent state (jemon rate-limit/session/queue) kokhono same Redis instance e mix korben na.

- **Pitfall 3: Populating Cache From a Lagging Read Replica.**
  *Symptom:* User password ba shipping address update kore, DB primary te update ache, kintu 10 minute dhore cache e purono data dekha jacche.
  *Root cause:* Write primary te holo + Redis `DEL` holo; 50ms pore reader cache miss peye **read replica** (jar replication lag 400ms) theke purono row pore Redis e `SET` kore dilo!
  *Fix:* Cache-fill read primary theke korun, othoba monotonic `version` fencing / tombstone use korun jate lagging replica er purono version reject hoy.

- **Pitfall 4: Using `KEYS prefix:*` for Prefix Invalidation in Production.**
  *Symptom:* Admin jokhon ekta category update kore, pura site 2–4 second freeze hoye jay ar health-check fail kore pods restart hoy.
  *Root cause:* Category invalidate korte code e `redis.keys("cat:12:*")` chalano hoyechilo; 15 million key er Redis single thread 3 second block hoye geche.
  *Fix:* `KEYS` command production Redis config e `rename-command KEYS ""` diye disable korun, ar bulk invalidation er jonno **O(1) Namespace Version Counter (`INCR`)** use korun.

- **Pitfall 5: Explicit Invalidation Without a Safety TTL.**
  *Symptom:* 2 mash age bondho hoye jawa ekta promo code ekhono kichu user er jonno active dekha jacche.
  *Root cause:* Promo deactivate korar shomoy Redis failover cholchilo, `DEL` command error kheye silent catch hoyechilo, ar key ta infinite TTL diye rakha chilo.
  *Fix:* Shob cached key te finite safety TTL (with jitter) rakhun, `DEL` error log + alert korun, ar critical domain e CDC-driven invalidation add korun.

- **Pitfall 6: Unbounded In-Process L1 Cache Causing OOM Kills.**
  *Symptom:* API pods protiti 6 ghonta por por Kubernetes e `OOMKilled` (exit code 137) hoye restart nicche.
  *Root cause:* Local Node.js `Map` e cache rakha hoyeche kono `maxEntries` / `maxMemoryBytes` limit ba eviction policy chhara — long-tail unique keys memory leak kore container limit cross koreche.
  *Fix:* Shob in-process cache e strict capacity cap + W-TinyLFU/LRU eviction policy (e.g. `lru-cache`, Caffeine, Ristretto) set korun ar eviction rate monitor korun.

### 1-Minute Cheat Sheet

- **Eviction = capacity full hole kon key drop hobe**; **Invalidation = DB change hole purono key kivabe shorabe** — dutoi lagbe.
- **FIFO** hot items evict kore (Belady's anomaly); **LRU** sequential scan e thrash hoy; **LFU** historical popularity te jam hoy (aging/decay chara).
- **ARC** 4 ta list (`T1`, `T2`, `B1`, `B2`) diye recency vs frequency runtime e self-tune kore; **W-TinyLFU** (Window LRU + 4-bit Count-Min Sketch admission + SLRU) modern in-process caches (Caffeine, Ristretto) er gold standard.
- Redis exact LRU na — **approximated LRU** (random `maxmemory-samples`) ar **Morris logarithmic LFU with decay** use kore; pure cache e `allkeys-lru` / `allkeys-lfu` set korun.
- **TTL Jitter (`±10%–20%`) mandatory** — synchronized expiry theke Cache Avalanche atkanor shobcheye shohoj upay.
- Kokhono **shudhu explicit invalidation** (TTL chara) korben na — network blip e ekta `DEL` miss hole key permanently stale thakbe; shobshomoy **Explicit/CDC + Safety TTL** combine korun.
- Bulk/prefix invalidation e **`KEYS *` strictly banned** — **O(1) Namespace Version Counter (`INCR ns:tenant:id`)** use korun, purono version er keys TTL/eviction e nijei clean hobe.
- **Delete Cache → Update DB** broken; **Update DB → Set Cache** concurrent write e broken; **Update DB → Delete Cache** standard kintu stalled reader / replica lag e narrow race thake.
- Race condition deterministically eliminate korte **Monotonic Version Guard (Lua CAS + short Tombstone)** ba **Cache Leases** use korun, ar cache-fill read lagging replica theke korben na.
- Multi-writer system e dual-write bug ar write-path coupling shorate **CDC-driven invalidation (DB WAL → Debezium → Kafka → Idempotent Redis Worker)** use korun.
