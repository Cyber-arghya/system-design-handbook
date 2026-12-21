---
title: "Redis Deep Dive"
description: "Redis internals: data structures, event loop and I/O threads, RDB/AOF persistence, pipelining, Lua, Sentinel vs Cluster, memory eviction, and Valkey."
---

# Redis Deep Dive

> Redis shudhu ekta simple key-value cache na — eta ekta sub-millisecond in-memory data structure server. Ei module e amra dekhbo single-threaded hoyeo Redis kivabe 100k+ ops/sec dey, persistence-sharding-eviction kivabe kaj kore, ar Valkey keno modern production e standard hocche.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [Caching Strategies](/track-07-caching/02-caching-strategies) · [Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e flash sale cholche — 80,000 request per second. Protiti request e 4 ta kaaj korte hoy: user er session verify kora, product stock atomically decrement kora, live leaderboard e top buyer dekha, ar per-user API rate limit check kora. Apni jodi egulo shob PostgreSQL e koren, tahole disk I/O, row lock contention, ar MVCC vacuum pressure e database p99 latency 15ms theke 2.5s e jump korbe.

Ekhon bhabun: "Tahole toh Memcached ba simple in-memory hash map use korlei hoy!" Kintu okhane arek problem:

- Simple key-value cache e ekta user er cart theke shudhu ekta item update korte puro JSON blob fetch kore, deserialize kore, modify kore, abar serialize kore write korte hoy — network bandwidth noshto ar concurrent update e race condition hoy.
- Server restart dile puro cache shunya — database e thundering herd aghat kore ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
- Leaderboard er jonno top 100 user sort korte gele application server e lakh lakh record ante hoy.

**Redis** (Remote Dictionary Server) ei shob problem eksathe solve kore **in-memory data structures** diye. Server er bhitorei hash, sorted set, stream, bitmap, ar HyperLogLog thake — tai apni puro object na tene server-side e atomic `HINCRBY`, `ZINCRBY`, ba `PFADD` chalate paren sub-millisecond latency te (~0.2–0.8ms LAN RTT shoho).

Ekta simple analogy dei: PostgreSQL holo boro warehouse jekhane protiti shelf e inventory ledger maintain kora hoy (durable, ACID, kintu shelf e giye khuje ber korte shomoy lage). Simple key-value cache holo ekta sticky-note board — shudhu flat string rakha jay. Ar **Redis holo ekjon super-fast chef er prep counter**: shob ingredient haater kache (RAM e), alada alada organized tray te (Hashes, Sorted Sets, Lists, Streams), ar ekjon master chef (single-threaded event loop) bina kono lock-jhagray protiti order microseconds e finish kore dey.

Real-world production e Redis ar tar open-source fork **Valkey** prai protiti scale-out architecture e thake: GitHub background job queues, Discord presence & rate limiting, Twitter/X timeline caching, Stripe idempotency locks, ar gaming platforms er real-time leaderboards.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta modern Redis / Valkey instance er internal architecture dekhay: network I/O thread pool kivabe single-threaded command execution loop ke feed kore, ar background process/thread gulo kivabe persistence (`RDB`/`AOF`) ar replication chalay main thread ke block na korei.

```mermaid
flowchart TB
  C1["App Clients (RESP2 / RESP3)"] --> IO["I/O Thread Pool (Socket Read / Parse / Write)"]
  IO --> LOOP["Single-Threaded Event Loop (epoll / kqueue)"]
  LOOP --> CMD["Atomic Command Execution + Lua Engine"]
  CMD --> MEM[("In-Memory Data Structures (RAM)")]
  CMD --> EVICT["Active Expiry & Eviction (LRU / LFU)"]
  EVICT --> MEM
  MEM -. "fork() + Copy-on-Write" .-> CHILD["Background Child Process"]
  CHILD --> RDB[("RDB Snapshot (dump.rdb)")]
  CHILD --> AOF[("AOF Log (appendonly.aof)")]
  MEM -. "Async Replication Stream (PSYNC2)" .-> REP["Replica Node"]
  MEM -. "Lazy Free (UNLINK)" .-> BIO["Background I/O Threads (fsync / free)"]
```

**Diagram walkthrough:**

- **I/O Thread Pool (Redis 6+ / Valkey 8+):** Multiple client socket theke bytes pora, RESP protocol parse kora, ar response socket e write kora — ei network-heavy kaaj gulo parallel worker thread e offload kora jay.
- **Single-Threaded Event Loop:** Kernel er `epoll` (Linux) ba `kqueue` (macOS/BSD) diye hazar hazar open TCP connection monitor kore. Protiti parsed command ekta single thread e **serially ar atomically** execute hoy — tai data structure e kono mutex lock lage na.
- **In-Memory Data Structures:** Shob data RAM e specialized C encoding e thake (`SDS`, `listpack`, `skiplist`, `rax`).
- **Background Child Process (`fork()`):** Snapshot (`BGSAVE`) ba AOF compaction (`BGREWRITEAOF`) korte Redis OS-level `fork()` chalay. OS Copy-on-Write (CoW) diye memory page share kore jate main thread serve chaliye jete pare.
- **Background I/O Threads (`BIO`):** Slow disk `fsync` (`appendfsync everysec`) ar boro key memory free kora (`UNLINK`) main thread er baire background thread e hoy.
- **Async Replication Stream:** Write command gulo non-blocking bhabe replica te stream hoy, jate primary er write latency na bare.

## 3. Deep Dive & Working Mechanism

### 3.1 Core Data Structures & Internal Encodings

Redis er ashol shokti tar **abstract data type** ar tar pichoner **memory-optimized internal encoding** e. Chhoto data r jonno Redis compact linear layout (jemon `listpack`) use kore, ar size threshold par hole automatically scalable structure (jemon `hashtable` ba `skiplist`) e upgrade kore.

| Data Structure | Internal Encoding | Typical Complexity | Production Use Case |
|---|---|---|---|
| **String** | `int`, `embstr` (≤44B), `raw` (SDS) | `GET`/`SET`/`INCR` O(1) | Session token, HTML/JSON cache, distributed counter, distributed lock (`SET NX PX`) |
| **Hash** | `listpack` (small), `hashtable` (large) | `HGET`/`HSET`/`HINCRBY` O(1) | User profile, shopping cart, feature flags (field-level TTL via `HEXPIRE` in Redis 7.4+) |
| **List** | `quicklist` (linked list of `listpack`s) | `LPUSH`/`RPOP`/`BLPOP` O(1) | Bounded recent activity feed (`LTRIM`), lightweight FIFO job queue |
| **Set** | `intset`, `listpack`, `hashtable` | `SADD`/`SISMEMBER` O(1), `SINTER` O(N*M) | Unique tags, mutual friends, online user IDs, IP blocklist |
| **Sorted Set (ZSET)** | `listpack` (small), `skiplist` + `hashtable` | `ZADD`/`ZREM` O(log N), `ZSCORE` O(1), `ZRANGE` O(log N + M) | Real-time leaderboard, sliding-window rate limiter, delayed task scheduler |
| **Stream** | Radix tree (`rax`) of `listpack`s | `XADD` O(1), `XREADGROUP` O(M) | Append-only event log, decoupled microservices with consumer groups |
| **Bitmap** | String (bit array, max 512 MB = 2^32 bits) | `SETBIT`/`GETBIT` O(1), `BITCOUNT` O(N) | Daily active user (DAU) tracking, user retention cohorts, feature flags |
| **HyperLogLog** | Dense (12 KB) or sparse probabilistic register | `PFADD`/`PFCOUNT` O(1), `PFMERGE` O(N) | Approximate unique visitor / search query cardinality (~0.81% standard error) |

Protiti key structure er vitore ki hoy ektu dekha jak:

- **Strings (SDS):** C er null-terminated string na — Redis **Simple Dynamic String (SDS)** use kore jekhane length header e thake. Tai `STRLEN` O(1), binary-safe (image ba Protobuf bytes rakha jay, max 512 MB), ar integer hole `int` encoding e pointer overhead bachay.
- **Hashes:** 10 million user object ke 10 million separate String key hisebe rakhle protiti key er top-level dictionary overhead (~60–90 bytes) diye 600–900 MB extra RAM khoroch hoy. Same data Hash e pack korle (ba user er fields ekta Hash e rakhle) `listpack` encoding e memory 3x–5x kom lage, ar ekta field update korle puro JSON rewrite korte hoy na.
- **Sorted Sets (ZSET):** Boro ZSET e Redis **dui ta structure eksathe** maintain kore: ekta `hashtable` (member → score lookup O(1)) ar ekta `skiplist` (score order e sorted, range query O(log N + M)). Ejonnoi apni ek-i data te user er rank (`ZREVRANK`), score (`ZSCORE`), ar top-50 list (`ZREVRANGE 0 49`) millisecond er bhognangshe pan.
- **Streams:** Pub/Sub er moto fire-and-forget na — Redis Streams message persist kore, consumer group (`XGROUP CREATE`), load balancing (`XREADGROUP`), explicit acknowledgment (`XACK`), ar crashed consumer er message recover korar Pending Entries List (`PEL` + `XAUTOCLAIM`) dey. Heavy multi-terabyte retention ar multi-team event backbone er jonno Kafka better ([Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)), kintu lightweight sub-millisecond eventing e Redis Streams darun.
- **Bitmaps & HyperLogLog:** 100 million user er DAU track korte Set use korle ~4–6 GB RAM lagbe. **Bitmap** e 1 bit per user = `100,000,000 / 8 ≈ 12.5 MB`! Ar jodi exact user ID na lege shudhu approximate count lage (jemon "ajke koto unique IP visit korlo?"), tahole **HyperLogLog** shudhu **12 KB fixed RAM** e billion+ unique element count korte pare 0.81% error margin e ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)).

### 3.2 Single-Threaded Event Loop & Multi-Threaded I/O

Interview te shobcheye common proshno: *"Redis single-threaded hoyeo eto fast kivabe?"* Char ta concrete karon:

1. **Pure RAM Execution:** RAM access ~100 nanoseconds; NVMe SSD ~50–100 microseconds (500x–1,000x slower). In-memory O(1) hash lookup korte CPU er matro koyek hundred nanosecond lage.
2. **Non-Blocking I/O Multiplexing:** Linux `epoll` (ba `kqueue`) ekta thread diyei 10,000+ idle ar active TCP socket watch kore — protiti connection er jonno OS thread spawn korte hoy na ([Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)).
3. **Zero Lock Contention & Context Switching:** Multi-threaded database e mutex lock, latch, ar thread context switch e CPU time noshto hoy. Redis e ekta thread execute kore bole kono lock nai ar CPU L1/L2 cache hit rate high thake.
4. **Bottleneck Usually Network/Memory, Not CPU:** Typical 1 Gbps–10 Gbps NIC ar TCP stack saturate hoye jay single CPU core 100% howar agei.

**Tahole I/O Threads (Redis 6+ / Valkey 8+) keno elo?**
Modern 25–100 Gbps cloud NIC ar TLS encryption er karone socket `read()`, TLS decrypt, RESP parse, ar socket `write()` CPU er 60–80% kheye ney. Redis 6 introduce kore **threaded I/O** (`io-threads 4`, `io-threads-do-reads yes`):

1. Main thread `epoll_wait` diye ready socket gulo collect kore ar I/O thread pool e distribute kore.
2. I/O threads parallel e socket theke bytes pore ar RESP command parse kore.
3. **Main thread eka** shob parsed command serially execute kore (100% atomicity preserved — kono race condition nai).
4. I/O threads parallel e serialized response gulo client socket e write kore.

Rule of thumb: 4+ vCPU machine e high throughput (50k+ ops/sec), TLS, ba multi-KB payload thakle `io-threads` 2–4 set korle throughput 1.5x–2.5x bare. 8 er beshi I/O thread dile synchronization overhead er karone gain kome jay.

**Head-of-Line Blocking Warning:** Command execution single-threaded howar flip side holo — ekta slow command (jemon `KEYS *` 10 million key te, ba `HGETALL` 500k field e) jodi 400ms ney, tahole oi 400ms e **onno shob 5,000 client freeze** hoye thakbe. Tai production e O(N) command er bodole incremental cursor (`SCAN`, `HSCAN`, `SSCAN`, `ZSCAN`) ar non-blocking `UNLINK` (instead of `DEL` on huge keys) use korte hoy.

### 3.3 Persistence Internals: RDB, AOF & Hybrid Mode

In-memory mane reboot hole data harabe — jodi persistence configure na koren. Redis dui ta persistence mechanism dey, ar modern production e duitar hybrid use hoy.

**1. RDB (Point-in-Time Snapshot):**
- Trigger: config rule (`save 900 1`, `save 300 10`) ba manual `BGSAVE`.
- Mechanism: Main process OS `fork()` call kore ekta child process banay. Child process memory er point-in-time view ta compact binary file (`dump.rdb`) e write kore ar atomically rename kore.
- **Copy-on-Write (CoW) Trap:** `fork()` er shomoy OS memory copy kore na — shudhu page table copy kore. Kintu child snapshot likhar shomoy main process joto memory page modify korbe, OS oi 4 KB page gulo duplicate korbe. Heavy write workload e RAM usage **2x porjonto spike** korte pare! Ar boro dataset (jemon 32 GB) e page table copy korte `fork()` nijei main thread ke 200–500ms freeze korte pare (especially VM ba Transparent Huge Pages enabled thakle).
- Pros: Tiny file size, khub fast restart (10 GB RDB load hoy ~10–20s e). Cons: Last snapshot er por theke crash porjonto shob write haray (typically 1–5 minute RPO).

**2. AOF (Append-Only File):**
- Mechanism: Protiti write command RESP format e log file e append hoy.
- **`appendfsync` Trade-off:**
  - `always`: Protiti write e `fsync()` — max durability (0–1 command loss), kintu SSD latency r karone throughput ~5k–10k ops/sec e neme ashe.
  - `everysec` *(production default)*: Background thread protiti second e `fsync()` kore — high speed, max ~1 second data loss.
  - `no`: OS page cache flush kore (~30s window) — fastest, highest loss risk.
- **AOF Rewrite (`BGREWRITEAOF`):** Ekta counter 1 million bar `INCR` hole AOF e 1 million line thakto. Rewrite child process current in-memory state theke minimal command set likhe file compact kore. **Redis 7+ Multi-Part AOF** file ke `base` + `incr` + `manifest` e bhag kore, fole rewrite er shomoy purono double-memory buffer spike ar hoy na.

**3. Hybrid Persistence (`aof-use-rdb-preamble yes`):**
Redis 5+ e default. `BGREWRITEAOF` jokhon chale, base part ta **RDB binary format** e likhe ar tar porer notun write gulo **AOF text command** hisebe append hoy. Fole apni dui diker best pan: RDB er moto fast restart + AOF er moto 1-second RPO.

### 3.4 Pipelining, Transactions & Lua Scripting

Network Round-Trip Time (RTT) prai shomoy Redis execution time er cheye 100x beshi. Ekta `GET` Redis e 5 microseconds ney, kintu VPC er bhitore network RTT ~0.5ms (500 microseconds). 100 ta sequential command chalale `100 × 0.5ms = 50ms`!

- **Pipelining:** Client response er jonno wait na kore 100 ta command ekta TCP packet burst e pathay, ar server shob response ekshathe return kore. 100 command er time 50ms theke **~1–2ms** e neme ashe.
  - *Caveat:* Pipeline **atomic na**. Apnar 100 ta command er majhkhane onno client er command dhukte pare. Ar 100,000 command ekta pipeline e pathale server er client output buffer OOM hoye jabe — batch size **100–1,000 commands** e rakhun.
- **Transactions (`MULTI` / `EXEC` / `WATCH`):** `MULTI` er por command gulo queue hoy, `EXEC` dile shob gulo uninterruptedly execute hoy. Optimistic concurrency control (CAS) er jonno `WATCH key` use korle key ta `EXEC` er age onno keu change korle transaction abort hoy (`nil` return).
  - *Gotcha:* Redis transaction e **rollback nai**! Syntax error hole puro block reject hoy, kintu runtime error (jemon String e `LPUSH`) hole oi command fail kore baki command execute hoye jay.
- **Lua Scripting (`EVAL` / `EVALSHA`) & Redis Functions:** Complex read-modify-write logic (jemon check stock -> decrement -> log order, ba sliding-window rate limiter) jodi client e koren tahole 2 RTT + race condition hoy. Lua script server er single-threaded event loop er bhitorei **100% atomically 1 RTT te** execute hoy.
  - Production e protibar full script text na pathiye `SCRIPT LOAD` kore SHA1 digest diye `EVALSHA` chalano hoy (bandwidth save).
  - **Keys vs Args rule:** Script e kono key hardcode ba dynamically compute korben na — shob key `KEYS[1]`, `KEYS[2]` diye pass korte hobe, ar data value `ARGV[1]` diye. Karon Redis Cluster execute korar age `KEYS` array check kore verify kore shob key same hash slot e ache kina!
  - Redis 7+ introduce koreche **Redis Functions** (`FUNCTION LOAD`, `FCALL`), jekhane server-side code persistence + replica te automatically propagate hoy (ephemeral script cache er problem solve kore).

### 3.5 High Availability & Sharding: Sentinel vs Redis Cluster

Single Redis node ekta Single Point of Failure (SPOF) ar ekta machine er RAM/CPU te limited. Production e scale ar HA er jonno dui ta official topology ache: **Sentinel** ar **Redis Cluster**.

```mermaid
flowchart LR
  subgraph S["Redis Sentinel (HA Only, No Sharding)"]
    direction TB
    S1["Sentinel 1"] --- S2["Sentinel 2"]
    S2 --- S3["Sentinel 3"]
    S1 -. "monitor / failover" .-> SP["Primary (All Keys)"]
    SP -. "async repl" .-> SR1["Replica 1"]
    SP -. "async repl" .-> SR2["Replica 2"]
  end

  subgraph CL["Redis Cluster (Sharding + Built-in HA)"]
    direction TB
    APP["Cluster-Aware Client (Slot Map)"] --> N1["Shard 1 Primary (Slots 0-5460)"]
    APP --> N2["Shard 2 Primary (Slots 5461-10922)"]
    APP --> N3["Shard 3 Primary (Slots 10923-16383)"]
    N1 -. "async repl" .-> NR1["Shard 1 Replica"]
    N2 -. "async repl" .-> NR2["Shard 2 Replica"]
    N3 -. "async repl" .-> NR3["Shard 3 Replica"]
  end
```

#### Redis Sentinel (High Availability Without Sharding)
Jokhon puro dataset ekta node er RAM e aate (jemon < 32–64 GB) ar write throughput single core e handle hoy (< 80k writes/sec), tokhon Sentinel simple ar clean:
1. Minimum **3 ta independent Sentinel process** (odd number for quorum, e.g., `quorum = 2`) alada host/AZ te chole.
2. Protiti Sentinel primary ke `PING` kore. Ekta Sentinel response na pele primary ke **SDOWN** (Subjectively Down) mark kore.
3. Quorum sonkhok Sentinel (≥ 2) agree korle state hoy **ODOWN** (Objectively Down).
4. Sentinel gulo Raft-like election diye ekta leader select kore, best replica (lowest replication lag / highest priority) ke `REPLICAOF NO ONE` diye promote kore, baki replica ke new primary te point kore, ar client der pub/sub diye notify kore.
5. **Async Replication Window:** Primary crash korar muhurte kichu write replica te na pouchale shegulo harate pare ([Replication](/track-05-database-internals-scaling/02-replication)). Split-brain e isolated purono primary te write atkate `min-replicas-to-write 1` ar `min-replicas-max-lag 10` set korun.

#### Redis Cluster (Horizontal Sharding + Built-in HA)
Dataset ekta node er RAM par hoye gele ba write throughput 100k+ ops/sec lagle **Redis Cluster** lage ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).

- **16,384 Hash Slots:** Redis Cluster traditional consistent hashing ring ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) use kore na — fixed **16,384 logical slot** use kore:
  `slot = CRC16(key) mod 16384`
  - *Keno 16,384, 65,536 na?* Protiti node gossip bus (port `client_port + 10000`, jemon 16379) diye periodic heartbeat pathay jar moddhe oi node er slot ownership er ekta **bitmap** thake ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)). `16,384 bits = 2 KB` per heartbeat, jekhane `65,536 bits = 8 KB` hoye jeto — cluster boro hole gossip bandwidth explode korto. Ar Redis Cluster ~1,000 node er opore design kora na.
- **Smart Client Routing (`MOVED` & `ASK`):** Client startup e `CLUSTER SLOTS` diye pura slot-to-node map cache kore, tai request direct right shard e jay (zero proxy hop!). Topology change hole server reply dey:
  - `MOVED <slot> <ip:port>`: Slot permanently move hoyeche — client nijer slot map update kore retry korbe.
  - `ASK <slot> <ip:port>`: Live resharding cholche — client shudhu ei ekta request er jonno target node e `ASKING` + command pathabe, slot map update korbe na.
- **Hash Tags for Multi-Key Operations:** Cluster e `MGET`, `SUNION`, ba Lua script er shob key **ek-i hash slot** e thakte hobe, noyto `CROSSSLOT Keys in request don't hash to the same slot` error ashbe! Solution holo **Hash Tags**: key er bhitore `{...}` er moddhe jeta thake shudhu shetai CRC16 hash hoy. Jemon `{user:42}:profile` ar `{user:42}:cart` — dui ta key-i `user:42` hash kore same slot e porbe. *Warning:* khub broad tag (jemon `{global}:...`) dile shob key ekta slot e giye shard hotspot banabe!
- **Cluster Failover:** Minimum 3 primary + 3 replica (6 nodes across 3 AZs). Ekta primary mara gele majority primaries agree kore tar replica ke automatically promote kore. Kono ekta slot uncovered thakle default (`cluster-require-full-coverage yes`) e puro cluster write accept kora bondho kore — pure cache use case e onek team eta `no` kore rakhe jate baki 2 shard serve chaliye jay.

### 3.6 Memory Management, Fragmentation & Eviction

Production e Redis er 70% incident memory management theke ashe:

1. **Always Set `maxmemory`:** Unset rakhle Redis host er puro RAM kheye Linux OOM Killer ke trigger korbe (instant crash). Production rule: `maxmemory` ke total host RAM er **65–75%** e set korun — baki 25–35% thakbe `fork()` CoW spikes, replication backlog buffer, client output buffer, ar allocator overhead er jonno.
2. **Memory Fragmentation (`mem_fragmentation_ratio`):** `used_memory_rss / used_memory`.
   - `1.0 – 1.3`: Healthy (`jemalloc` overhead normal).
   - `> 1.5`: Heavy fragmentation (onek different-sized key delete/update hoyeche). Enable `activedefrag yes` jate Redis incrementally RAM compact kore.
   - `< 1.0`: **Emergency!** Redis OS swap space (disk) e memory spill korche — latency 0.5ms theke 500ms+ e jump korbe. Immediately RAM baran ba swap off korun.
3. **Eviction Policies (`maxmemory-policy`):** Memory `maxmemory` chhule Redis ki korbe ([Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)):
   - `noeviction` *(default)*: Write command e `OOM` error return kore. Primary state / job queue / rate limiter jekhane silent data drop cholbe na shekhane use korun.
   - `allkeys-lru`: Shob key er moddhe least recently used evict kore — general-purpose cache er best default.
   - `allkeys-lfu`: Least frequently used evict kore (Morris logarithmic counter + decay) — skewed access pattern (Pareto 80/20) e `allkeys-lru` er cheye better hit rate dey.
   - `volatile-lru` / `volatile-lfu` / `volatile-ttl`: Shudhu TTL-set kora key gulo theke evict kore — jodi ek-i instance e persistent data (no TTL) ar cache data (with TTL) mix koren (though separate instance safer).
   - **Approximated LRU/LFU:** True LRU linked list maintain korte protiti key te 16+ bytes extra pointer lagto. Redis er bodole random `maxmemory-samples` (default 5; 10 korle true LRU er prai kachakachi) key sample kore tader moddhe oldest/coldest ta evict kore — memory save + O(1) cost.
4. **TTL Expiration Mechanics:** TTL shob key e timer thread chalay na. Dui ta combined mechanism:
   - **Passive (Lazy):** Client expired key access korle Redis check kore delete kore ar `nil` dey.
   - **Active:** Protiti 100ms e (10 Hz) Redis random 20 ta TTL-wala key sample kore, expired gulo delete kore; jodi >25% expired pawa jay, loop repeat kore (CPU budget cap 25% er moddhe).

### 3.7 Valkey: The Open-Source Successor

March 2024 e Redis Ltd tader license permissive **BSD-3-Clause** theke source-available dual license (**RSALv2 / SSPLv1**) e change kore (pore 2025 e Redis 8 e AGPLv3 o add hoyeche). Cloud provider ar enterprise team der jonno SSPL/AGPL compliance risk toiri howay **Linux Foundation** er under e core Redis maintainer ra + AWS, Google Cloud, Oracle, Ericsson, Snap mile Redis 7.2.4 theke **Valkey** fork kore — permanent **BSD-3-Clause** license e.

System designer hisebe Valkey somporke ja jana joruri:

- **100% Drop-In Compatible:** Same RESP2/RESP3 wire protocol, same commands, same `redis-cli` / `ioredis` / `go-redis` client libraries, same RDB/AOF binary format. Migration mane prai shudhu container image (`valkey:8-alpine`) ba managed service engine switch kora.
- **Valkey 8+ Architectural Upgrades:**
  - **Asynchronous Multi-Threaded I/O:** Redesigned I/O threading pipeline ja multi-core server e single-node throughput **1.1M+ ops/sec** porjonto niye jay (Redis 7.2 er cheye ~2x–3x faster heavy networking e).
  - **Memory Efficiency:** Compact hash table ar embedded key metadata diye protiti key te **~20–40 bytes RAM save** hoy — 100 million key te eta 2–4 GB direct RAM savings!
  - **Dual-Channel Replication:** Primary eksathe RDB snapshot ar live write stream alada TCP channel e replica te pathay — replica sync time drastically kome ar primary er replication buffer memory pressure kome.
  - **Cloud Ecosystem Default:** AWS ElastiCache for Valkey (Redis engine er cheye ~20–33% sosta pricing!) ar GCP Memorystore for Valkey 2025+ e managed caching er default choice hoye darieche.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Atomic Sliding-Window Rate Limiter (Lua) & Pipelining in TypeScript

Nicher TypeScript (`ioredis`) example ta duita production pattern eksathe dekhay: (1) ekta **Lua script** (`EVALSHA` cached) diye ZSET-based atomic sliding-window rate limiter ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)) ja 1 RTT te race-condition-free kaaj kore, ar (2) **Pipelining** diye ekshathe multiple user profile fetch kora jate network RTT 10x–50x kome.

```ts
// redis-patterns.ts — Atomic Lua rate limiter + pipelined batch fetch using ioredis
// Works identically against Redis 7+ and Valkey 8+ (RESP3/RESP2 compatible).
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 100;
const COMMAND_TIMEOUT_MS = 500;
const PIPELINE_BATCH_SIZE = 200;

// Atomic sliding-window log rate limiter executed inside Redis single-threaded loop.
// KEYS[1]: rate limit sorted set key, e.g. "rl:{user:42}"
// ARGV[1]: current timestamp in ms
// ARGV[2]: window duration in ms
// ARGV[3]: max allowed requests in window
// ARGV[4]: unique member ID (prevents collisions for same-ms requests)
const SLIDING_WINDOW_LUA = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  local member = ARGV[4]

  -- Remove entries outside the rolling window
  redis.call('ZREMRANGEBYSCORE', key, 0, now - window)

  local current = redis.call('ZCARD', key)
  if current >= limit then
    -- Return [allowed=0, remaining=0] without inserting
    return {0, 0}
  end

  redis.call('ZADD', key, now, member)
  -- Set TTL slightly beyond the window so idle keys self-clean
  redis.call('PEXPIRE', key, window + 1000)
  return {1, limit - current - 1}
`;

export const redis = new Redis({
  host: process.env.REDIS_HOST ?? '127.0.0.1',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD,
  commandTimeout: COMMAND_TIMEOUT_MS,
  maxRetriesPerRequest: 2,
  enableReadyCheck: true,
  retryStrategy(times: number): number | null {
    // Exponential backoff capped at 2 seconds
    if (times > 10) return null;
    return Math.min(times * 100, 2_000);
  },
});

// Register once; ioredis automatically uses EVALSHA and falls back to EVAL on NOSCRIPT.
redis.defineCommand('checkRateLimit', {
  numberOfKeys: 1,
  lua: SLIDING_WINDOW_LUA,
});

declare module 'ioredis' {
  interface RedisCommander<Context> {
    checkRateLimit(
      key: string,
      nowMs: number,
      windowMs: number,
      limit: number,
      member: string,
    ): Promise<[number, number]>;
  }
}

export async function allowRequest(userId: string): Promise<{ allowed: boolean; remaining: number }> {
  const now = Date.now();
  const key = `rl:{user:${userId}}`; // Hash tag keeps key cluster-compatible
  const member = `${now}:${randomUUID()}`;

  const [allowedFlag, remaining] = await redis.checkRateLimit(
    key,
    now,
    RATE_LIMIT_WINDOW_MS,
    RATE_LIMIT_MAX_REQUESTS,
    member,
  );

  return { allowed: allowedFlag === 1, remaining };
}

export async function fetchUserProfilesBatched(
  userIds: readonly string[],
): Promise<Map<string, Record<string, string>>> {
  const results = new Map<string, Record<string, string>>();

  // Chunk pipelines to avoid oversized server client-output buffers
  for (let i = 0; i < userIds.length; i += PIPELINE_BATCH_SIZE) {
    const chunk = userIds.slice(i, i + PIPELINE_BATCH_SIZE);
    const pipeline = redis.pipeline();

    for (const id of chunk) {
      pipeline.hgetall(`user:{${id}}:profile`);
    }

    const responses = await pipeline.exec();
    if (!responses) continue;

    chunk.forEach((id, idx) => {
      const [err, data] = responses[idx];
      if (!err && data && typeof data === 'object' && Object.keys(data).length > 0) {
        results.set(id, data as Record<string, string>);
      }
    });
  }

  return results;
}
```

Ekhane duto crucial detail lokkho korun: prothomoto, `ioredis.defineCommand` script er SHA1 hash cache kore `EVALSHA` pathay — tai protiti request e 25 line Lua text network e jay na. Ditiyoto, `fetchUserProfilesBatched` pipeline ke `PIPELINE_BATCH_SIZE = 200` e chunk koreche — jodi apni ekshathe 50,000 ID ekta pipeline e pathaten, server er output buffer spike kore client disconnect hoye jeto.

### 4.2 Production `valkey.conf` / `redis.conf` Blueprint

Default Redis/Valkey configuration development er jonno, production er jonno na (default e `maxmemory` unlimited, `noeviction`, ar slowlog loose thake). Nicher config file ta ekta 16 GB RAM host er jonno battle-tested production baseline — Redis 7.4 ar Valkey 8 duitatei chole.

```ini
# valkey.conf / redis.conf — Production baseline for a 16 GB RAM, 4 vCPU host

# --- Network & Safety ---
bind 127.0.0.1 10.0.1.15
protected-mode yes
port 6379
tcp-backlog 511
timeout 300
tcp-keepalive 60

# --- Multi-Threaded Network I/O (keep <= physical vCPUs - 1) ---
io-threads 3
io-threads-do-reads yes

# --- Memory Management (~70% of 16 GB RAM; reserve ~30% for fork CoW & buffers) ---
maxmemory 11gb
maxmemory-policy allkeys-lfu
maxmemory-samples 10

# Incremental defragmentation when allocator fragmentation exceeds threshold
activedefrag yes
active-defrag-ignore-bytes 100mb
active-defrag-threshold-lower 10
active-defrag-threshold-upper 100

# --- Non-Blocking Lazy Freeing (avoids event-loop stalls on large key deletes) ---
lazyfree-lazy-eviction yes
lazyfree-lazy-expire yes
lazyfree-lazy-server-del yes
replica-lazy-flush yes

# --- Hybrid Persistence (RDB preamble + AOF incremental, max ~1s data loss) ---
save 900 1
save 300 100
save 60 10000
rdbcompression yes
rdbchecksum yes
stop-writes-on-bgsave-error yes

appendonly yes
appendfsync everysec
no-appendfsync-on-rewrite yes
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 256mb
aof-use-rdb-preamble yes

# --- Replication Split-Brain Guard ---
# Refuse writes if fewer than 1 healthy replica is within 10s lag
min-replicas-to-write 1
min-replicas-max-lag 10
repl-backlog-size 256mb

# --- Observability & Dangerous Command Protection ---
slowlog-log-slower-than 5000
slowlog-max-len 256
latency-monitor-threshold 20
rename-command KEYS ""
rename-command FLUSHALL ""
rename-command FLUSHDB ""
```

Ei config er tinti line production outage bachay: (1) `maxmemory 11gb` 16 GB machine e 5 GB CoW + buffer headroom dey; (2) `lazyfree-lazy-eviction yes` ar `lazyfree-lazy-expire yes` boro key expire hole main event loop freeze howa atkay; ar (3) `rename-command KEYS ""` diye accidental `KEYS *` production e disable kora hoyeche (Valkey/Redis ACL diyeo role-based command block kora jay).

### 4.3 Redis Cluster Hash Tags & Streams Consumer Group in Go

Nicher Go (`go-redis/v9`) snippet ta dekhay kivabe Cluster mode e **Hash Tags** use kore `CROSSSLOT` error charai multi-key transaction/pipeline chalano jay, ar **Redis Streams** e consumer group (`XREADGROUP` + `XACK`) diye reliable event processing kora jay.

```go
// cluster_streams.go — Go client for Redis/Valkey Cluster hash tags & Streams consumer group
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	streamKey     = "{orders}:events" // Hash tag pins stream & checkpoint keys to the same slot
	consumerGroup = "billing-workers"
	consumerName  = "worker-pod-1"
	readBlockTime = 2 * time.Second
)

func newClusterClient(addrs []string) *redis.ClusterClient {
	return redis.NewClusterClient(&redis.ClusterOptions{
		Addrs:        addrs,
		DialTimeout:  1 * time.Second,
		ReadTimeout:  3 * time.Second,
		WriteTimeout: 1 * time.Second,
		PoolSize:     50,
		MinIdleConns: 10,
		// Route read-only queries to replicas only when eventual consistency is acceptable
		RouteByLatency: true,
	})
}

func consumeOrderEvents(ctx context.Context, rdb *redis.ClusterClient) error {
	// Idempotently create consumer group starting from new messages ($)
	err := rdb.XGroupCreateMkStream(ctx, streamKey, consumerGroup, "$").Err()
	if err != nil && err.Error() != "BUSYGROUP Consumer Group name already exists" {
		return fmt.Errorf("create consumer group: %w", err)
	}

	for {
		streams, err := rdb.XReadGroup(ctx, &redis.XReadGroupArgs{
			Group:    consumerGroup,
			Consumer: consumerName,
			Streams:  []string{streamKey, ">"},
			Count:    32,
			Block:    readBlockTime,
		}).Result()

		if errors.Is(err, redis.Nil) {
			continue // No new events within block timeout
		}
		if err != nil {
			return fmt.Errorf("xreadgroup failed: %w", err)
		}

		// Batch-acknowledge processed IDs in a single pipeline round-trip
		pipe := rdb.Pipeline()
		for _, stream := range streams {
			for _, msg := range stream.Messages {
				log.Printf("processing order event id=%s payload=%v", msg.ID, msg.Values)
				// Both keys share the {orders} hash tag -> guaranteed same Cluster slot
				pipe.HIncrBy(ctx, "{orders}:stats", "processed_count", 1)
				pipe.XAck(ctx, streamKey, consumerGroup, msg.ID)
			}
		}
		if _, err := pipe.Exec(ctx); err != nil {
			return fmt.Errorf("ack pipeline failed: %w", err)
		}
	}
}
```

Ekhane `{orders}:events` ar `{orders}:stats` dui key er moddhei `{orders}` hash tag ache, tai Redis Cluster duitakei exact same hash slot e rakhe — ekta single shard e pipelined `HINCRBY` + `XACK` zero cross-shard overhead e chole. Real production worker e crashed pod er unacknowledged message recover korte periodic `XAUTOCLAIM` background goroutine o chalano hoy.

## 5. System Designer's Trade-offs

Redis/Valkey er topology ar alternative engine choose kora system design er critical decision. Nicher table ta primary options compare kore:

| Dimension | Redis Standalone | Redis Sentinel | Redis Cluster | Valkey 8 (Cluster) | Memcached |
|---|---|---|---|---|---|
| **Data Structures** | Rich (8+ types, Lua) | Rich (8+ types, Lua) | Rich (slot-scoped multi-key) | Rich (100% Redis 7.2 compatible) | Flat String/Blob only |
| **Max Memory / Write Scale** | 1 node (~64–256 GB, ~100k ops/s) | 1 primary (~100k writes/s; replicas scale reads) | Multi-shard (TB+ RAM, millions ops/s) | Multi-shard (TB+ RAM, 1M+ ops/s/node) | Multi-node via client consistent hashing |
| **High Availability** | None (SPOF) | Automatic failover (3+ Sentinels) | Built-in per-shard replica promotion | Built-in + faster dual-channel sync | None (cache miss falls back to DB) |
| **Persistence** | RDB + AOF | RDB + AOF | RDB + AOF per shard | RDB + AOF per shard | None (pure ephemeral RAM) |
| **Multi-Key Ops / Lua** | Unrestricted | Unrestricted | Restricted to same hash slot (`{tag}`) | Restricted to same hash slot (`{tag}`) | `multi-get` only, no server-side scripts |
| **License (2025+)** | Dual RSALv2 / SSPLv1 / AGPLv3 | Dual RSALv2 / SSPLv1 / AGPLv3 | Dual RSALv2 / SSPLv1 / AGPLv3 | BSD-3-Clause (OSI Open Source) | BSD-3-Clause (OSI Open Source) |
| **Operational Complexity** | Low | Medium | High (resharding, slot skew, `CROSSSLOT`) | High (same as Redis Cluster) | Very Low |

### When to use Redis / Valkey

- **Sub-millisecond hot-path reads/writes:** Session store, API response cache, product catalog cache.
- **Rich server-side atomic operations:** Real-time leaderboards (`ZSET`), sliding-window rate limiters (Lua + `ZSET`), atomic counters/inventory (`INCRBY`), unique visitor counts (`HyperLogLog`), DAU bitmaps (`Bitmap`).
- **Ephemeral coordination:** Distributed leases/locks with fencing tokens ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)), lightweight pub/sub, short-retention Streams.
- **Choose Valkey over Redis** for greenfield deployments or cloud-managed caching (AWS ElastiCache / GCP Memorystore) to keep BSD-3-Clause open-source licensing, lower cloud cost, and Valkey 8's higher multi-core throughput and lower per-key RAM footprint.

### When NOT to use Redis / Valkey

- **Primary source of truth for financial / strongly consistent data:** Async replication mane failover er shomoy acknowledged write harate pare, ar full ACID multi-table relational integrity nai — PostgreSQL ba NewSQL use korun.
- **Dataset RAM budget er cheye onek boro (multi-terabyte cold data):** RAM disk er cheye ~20x–50x expensive. Cold/warm terabyte key-value data r jonno DynamoDB, RocksDB, ba PostgreSQL + SSD cache cost-effective.
- **Complex ad-hoc queries, joins, full-text search, ba long-term analytics:** Secondary indexing ar relational query planner nai — PostgreSQL, Elasticsearch, ba ClickHouse better fit.
- **Multi-day durable event log with replayable terabytes:** Kafka disk-backed sequential log e 10x cheaper ar stronger durability guarantees dey.

### Pros

- Consistent sub-millisecond p99 latency (~0.3–1ms in-region) single-threaded lock-free execution er karone.
- Rich built-in data structures ar Lua scripting network RTT ar application-side race condition eliminate kore.
- Flexible durability spectrum: pure ephemeral cache theke 1-second RPO hybrid AOF+RDB porjonto tune kora jay.
- Massive ecosystem: every backend language has mature, battle-tested clients compatible with both Redis and Valkey.

### Cons

- **RAM-bound cost:** Puro working set memory te thakte hoy; unexpected key growth direct OOM outage ghotay.
- **Single-threaded blast radius:** Ekta careless O(N) command ba slow Lua script puro shard er latency spike koray.
- **Async replication durability gap:** Strict zero-data-loss (RPO = 0) guarantee dey na failover er shomoy (`WAIT` command help kore kintu still not Raft/Paxos consensus).
- **Cluster ergonomics:** Multi-key commands ar Lua scripts e `{hash_tag}` discipline na manle `CROSSSLOT` error ar hot-shard skew toiri hoy.

### Alternatives

- **Memcached:** Pure multi-threaded key-value cache; ultra-simple, zero persistence overhead, huge object caching e bhalo — kintu kono data structures, replication, ba Lua nai.
- **Dragonfly / Garnet:** Modern multi-threaded shared-nothing Redis-compatible engines (Dragonfly uses fiber/io_uring; Microsoft Garnet uses Tsavorite hybrid log) — single large VM e vertical scale korte chaile bhalo alternative, though smaller production track record than Redis/Valkey.
- **In-Process Local Cache (Caffeine / Ristretto):** Sub-microsecond latency ar zero network hop — read-heavy immutable/config data r jonno L1 cache hisebe Redis (L2) er samne boshale best result dey ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).
- **DynamoDB + DAX / Aerospike:** SSD-backed low-latency key-value stores jokhon dataset terabytes e chole jay ar pure RAM cost prohibitive hoye pore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Production e `KEYS *` ba huge collection e `HGETALL` / `SMEMBERS` chalano.**
  *Symptom:* Hothat puro application er Redis p99 latency 1ms theke 800ms–5s e spike kore, health check fail kore, ar cascading timeout hoy.
  *Root cause:* Single-threaded command loop ekta O(N) command execute korar shomoy onno shob client er command queue te atke thake (head-of-line blocking).
  *Fix:* Production e `KEYS` command ACL/`rename-command` diye disable korun; incremental `SCAN`/`HSCAN` use korun; boro key (>10k elements) delete korte `DEL` er bodole non-blocking `UNLINK` chalaben; `slowlog-log-slower-than 5000` (5ms) monitor korun.

- **BGSAVE / BGREWRITEAOF `fork()` er shomoy Linux OOM Killer crash.**
  *Symptom:* Normal traffic e Redis 85% RAM e cholchilo, kintu hourly snapshot ba replica full sync shuru howar 10 second por process hothat killed (`OOMKilled` in Kubernetes).
  *Root cause:* `fork()` er por Copy-on-Write (CoW) protiti modified 4 KB memory page duplicate kore (ar Linux Transparent Huge Pages enabled thakle 2 MB page duplicate hoy!). Heavy write rate e RAM footprint rapidly double hoye host limit par kore.
  *Fix:* `maxmemory` host RAM er 65–75% e cap korun; host OS e Transparent Huge Pages (`THP`) disable korun (`echo never > /sys/kernel/mm/transparent_hugepage/enabled`); pure cache e RDB/AOF turn off kore rakhun.

- **Big Keys ar Hot Keys ekta Cluster shard ke melt kore dewa.**
  *Symptom:* 6-node Redis Cluster e 5 ta shard 15% CPU te idle, kintu Shard 2 100% CPU ar network saturated — p99 latency skyrocketing.
  *Root cause:* Ekta celebrity user er feed ZSET (500 MB "big key") ba sobar dorkari config key (`"homepage:featured"` "hot key") ekta single hash slot e poreche, ba over-broad hash tag `{app}:*` shob key ke ek slot e pathiyeche.
  *Fix:* `redis-cli --bigkeys` ar `--hotkeys` (LFU enabled) diye detect korun; big collection ke time/bucket e shard korun (`user:42:feed:2026-12`), hot key ke read replica ba L1 local cache e serve korun, ba key splitting (`key#1`..`key#N`) apply korun ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).

- **`maxmemory` unset rakha ba cache e `noeviction` bhul policy.**
  *Symptom:* Peak traffic e Redis sob write reject korche `OOM command not allowed when used memory > 'maxmemory'` error diye, checkout flow broken.
  *Root cause:* Cache workload e default `noeviction` policy chilo, athoba `volatile-lru` set chilo kintu developer kichu key te TTL set korte bhule geche (tai evict korar moto kono volatile key baki nai).
  *Fix:* Pure cache instance e `allkeys-lru` ba `allkeys-lfu` use korun; queue/lock/state workload alada Redis instance e `noeviction` + memory alerting (at 75% usage) diye isolate korun.

- **Memory Fragmentation ar Silent OS Swapping.**
  *Symptom:* Redis CPU low (20%) kintu latency randomly 100ms–1s spike kore; `INFO memory` te `mem_fragmentation_ratio` 0.75 (swap) ba 2.4 (fragmentation) dekhay.
  *Root cause:* Heavy churn of variable-sized keys fragmented `jemalloc` pages, ba RAM exceed kore Linux Redis pages disk swap e pathiyeche.
  *Fix:* `mem_fragmentation_ratio` metric e alert boshan (`< 1.0` critical, `> 1.5` warning); `activedefrag yes` enable korun; production cache host e OS swap disable (`vm.swappiness=0` or `swapoff`) korun.

- **Sentinel / Cluster Failover e Acknowledged Write Harano (Split-Brain).**
  *Symptom:* Network partition er por primary failover hoyeche, kintu user complain korche last 3 second er rate-limit state ba distributed lock vanish hoye geche.
  *Root cause:* Redis replication asynchronous — primary client ke `OK` boleche kintu replica te replicate howar agei primary partitioned/crashed hoyeche. Partitioned old primary Sentinel failover howar ag porjonto stale writes accept koreche.
  *Fix:* `min-replicas-to-write 1` ar `min-replicas-max-lag 10` diye stale primary er write window narrow korun; critical financial/locking correctness er jonno Redis er upor sole source of truth hisebe depend korben na.

### 1-Minute Cheat Sheet

- **Single-threaded core + `epoll`:** Command execution lock-free ar atomic (~100k+ ops/sec/core); Redis 6+ / Valkey 8+ **I/O threads** shudhu socket read/parse/write parallelize kore.
- **Choose the right data structure:** Hashes (`listpack`) save 3x–5x RAM over flat Strings; ZSET (`skiplist` + `hashtable`) powers leaderboards & sliding windows; Bitmaps track 100M DAU in ~12.5 MB; HyperLogLog counts billions of uniques in 12 KB (~0.81% error).
- **Never block the event loop:** Ban `KEYS *` in prod; use `SCAN`, `UNLINK`, `lazyfree-lazy-* yes`, and keep Lua scripts under ~1ms.
- **Persistence = Hybrid default:** `aof-use-rdb-preamble yes` + `appendfsync everysec` combines fast RDB startup with ~1s RPO; disable persistence entirely on pure rebuildable caches to avoid `fork()` CoW spikes.
- **Pipelining vs Lua:** Pipelining cuts network RTT (100–1,000 cmds/batch) but is **not atomic**; Lua (`EVALSHA`) & Redis Functions are **atomic** in 1 RTT — always pass keys via `KEYS[]`, never hardcode.
- **Sentinel vs Cluster:** Use **Sentinel** (3+ nodes) for HA when data fits in 1 node's RAM; use **Cluster** (16,384 hash slots via `CRC16(key) mod 16384`, min 3 primary + 3 replica) when sharding RAM or write QPS.
- **Cluster Hash Tags:** Put `{entity_id}` in keys so multi-key commands and Lua scripts land on the same slot and avoid `CROSSSLOT` errors — never use overly broad tags that create hot shards.
- **Memory safety rule:** Cap `maxmemory` at 65–75% of host RAM, disable Linux THP, monitor `mem_fragmentation_ratio` (`< 1.0` = swap death, `> 1.5` = enable `activedefrag`), and use `allkeys-lfu` or `allkeys-lru` for caches.
- **Async replication reality:** Failover can lose recent writes — mitigate split-brain with `min-replicas-to-write 1`, and never treat Redis as a strongly consistent financial ledger.
- **Valkey (BSD-3-Clause):** Linux Foundation open-source drop-in successor to Redis 7.2; Valkey 8+ delivers faster multi-threaded I/O, ~20–40 bytes/key lower RAM overhead, dual-channel replication, and lower cloud managed-service cost.
