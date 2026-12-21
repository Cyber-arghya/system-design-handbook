---
title: "Caching Fundamentals"
description: "Locality of reference, skewed access, the full cache hierarchy, hit-ratio latency math, what to cache, and local vs distributed caches."
---

# Caching Fundamentals

> Caching holo system design er shobcheye high-leverage performance multiplier — shothik bhabe apply korle 50ms er database query 1ms e namiye 10x–100x beshi traffic handle kora jay. Kintu bhul jaygay ba hit-ratio math na bujhe cache lagale ulto outage ar stale-data bug toiri hoy. Ei module e amra caching er first-principles foundation build korbo.

**Prerequisites:** [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta boro e-commerce platform chalachhen. Eid flash sale shuru hoyeche — ek shathe 50,000 jon user homepage ar featured product page load korche. Shobai praai same 200 ta hot product dekhche, jader price ar description agami 15 minute e change hobe na. Kintu apnar system e kono application cache nai: protiti request direct PostgreSQL e giye `products`, `pricing`, `categories`, ar `review_stats` table join korche.

Ki ghotbe?

- Protiti query te 35–50 ms time ar significant CPU lagche.
- 50,000 concurrent request eshe database connection pool bhorti kore felche, CPU 100% e pin hoye geche.
- Site er p99 latency 80 ms theke jump kore 4.5 second e chole geche, tarpor timeout e pura checkout flow down.
- Shobcheye frustrating bishoy: apnar database **same uttor ta bar bar compute korche** — second e hajar bar ek-i data disk/buffer theke tule join kore JSON banachhe.

Ekta real-life analogy bhabun: **desk vs central library**. Library te 10 lakh boi ache (eta apnar disk-backed database). Kono boi lagle shelf khuje ante 10 minute lage. Kintu apni jodi je 5 ta reference boi protidin 50 bar dekhen, shegulo nijer study desk e (RAM cache) rekhe den, tahole 2 second e peye jaben. Desk ta chhoto — 10 lakh boi okhane dhorbe na. Kintu apnar 90% kaaj oi 5 ta boi diyei hoye jay.

**Cache** holo ekta chhoto, fast, temporary storage layer ja frequently accessed ba expensive-to-compute data ke requester er kachakachi rakhe, jate bar bar slow origin (database, disk, ba remote API) e jete na hoy.

Caching chhara ki break kore?

1. **Latency floor:** Protiti read e network RTT + SQL planning + disk/index I/O + serialization er puro cost dite hoy.
2. **Throughput ceiling:** Ekta relational database vertical CPU ar IOPS limit e khub druto dhhakka khay; shudhu read replica barale cloud bill akash-chhoya hoye jay.
3. **Origin fragility:** External third-party API ba downstream microservice slow hole apnar puro user experience hang hoye jay.

Real world e caching kono optional add-on na — eta modern computing er protiti layer e baked in ache: apnar laptop er CPU L1 cache theke shuru kore Chrome browser cache, Cloudflare CDN edge server, backend er Redis cluster, ebong PostgreSQL er nijer `shared_buffers` porjonto shob jaygay same principle kaaj kore.

## 2. Architecture & Visual Diagram

Ekta single web request user er device theke database disk porjonto jete gele onk gulo cache layer par hoy. Nicher diagram ta puro **end-to-end cache hierarchy** dekhachhe — protiti layer e **HIT** hole request okhan thekei fast return kore; **MISS** hole nicher boro kintu slower layer e forward hoy.

```mermaid
flowchart TD
  USER["User App / Browser"] --> CPU["CPU L1/L2/L3 Cache (1-20 ns)"]
  CPU --> BROWSER["Browser Cache (0.1-5 ms, 0 RTT)"]
  BROWSER -- "Cache Miss" --> CDN["CDN Edge PoP (10-30 ms RTT)"]
  CDN -- "Cache Miss" --> PROXY["Reverse Proxy / API Gateway (1-3 ms)"]
  PROXY -- "Cache Miss" --> L1["App Local In-Process Cache L1 (0.05-0.2 ms)"]
  L1 -- "Cache Miss" --> L2[("Distributed Cache L2: Redis / Valkey (0.5-2 ms)")]
  L2 -- "Cache Miss" --> DBBUF[("DB Buffer Pool & OS Page Cache (0.2-2 ms RAM)")]
  DBBUF -- "Page Miss" --> DISK[("NVMe SSD / Disk Storage (5-20 ms + SQL compute)")]

  BROWSER -. "HIT: instant render" .-> USER
  CDN -. "HIT: edge response" .-> USER
  L1 -. "HIT: zero network hop" .-> PROXY
  L2 -. "HIT: skip DB compute" .-> L1
```

**Diagram walkthrough:**

- **CPU Cache (L1/L2/L3):** Hardware level e thake — protiti machine (user er phone, API server, DB server) er bhitorei kaj kore. Nanosecond scale e hot instruction ar memory line serve kore.
- **Browser Cache:** User er device er memory ba local disk e static assets (JS, CSS, image) ebong cacheable HTTP response rakhe. Hit hole **zero network call** — latency prai instantaneous.
- **CDN Edge PoP:** User er geographic location er kachakachi edge server theke static ar cacheable dynamic content serve kore ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)). Dhaka theke US origin e 220 ms RTT er bodole Singapore/Dhaka edge theke 15–30 ms e response ashe.
- **Reverse Proxy / API Gateway:** Nginx, Varnish, ba Envoy layer e repeated GET response cache kore, jate application server er CPU bache ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
- **Local In-Process Cache (L1):** Application process er nijer RAM heap e hot object rakhe — zero network hop ar zero JSON deserialization cost.
- **Distributed Cache (L2):** Redis ba Valkey er moto shared external cluster ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)), ja shob stateless API pod er majhe common warm cache hisebe kaaj kore.
- **DB Buffer Pool & OS Page Cache:** Database engine (PostgreSQL `shared_buffers`, MySQL InnoDB Buffer Pool) ar Linux kernel hot disk page gulo RAM e rakhe, jate protiti query te SSD read na lage.
- **NVMe SSD / Disk:** Source of truth — shobcheye boro capacity ar durable, kintu shobcheye slow ar expensive per operation.

## 3. Deep Dive & Working Mechanism

### 3.1 Why Caching Works: Locality of Reference & Skewed Access

Ekta fundamental proshno: apnar database e jodi 10 TB data thake ar Redis e matro 64 GB RAM thake (total data er matro 0.6%), tahole 95%+ request kivabe cache hit hoy? Jodi shob data soman bhabe random access hoto, tahole apnar hit ratio hoto matro 0.6% — cache pura useless hoye jeto.

Caching kaaj korar pichone computer science er **tin-ta natural law** kaj kore:

1. **Temporal Locality (Time-based reuse):** Ekta data item ekhon access hole, khub olpo shomoyer moddhe (koyek millisecond theke koyek ghonta) shei same item ta abar access hobar shombhabona onek beshi.
   - *Examples:* Ekjon user login korar por agami 20 minute dhore 40 ta API call korbe — protiti call e tar session ar permission check hobe. Ekta breaking news publish hole prothom 30 minute e lakh lakh user same article porbe.
2. **Spatial Locality (Neighborhood reuse):** Ekta data item access hole, tar memory address ba logical neighborhood er pashe thaka data-o khub shighroi access hobar shombhabona beshi.
   - *Examples:* CPU jokhon RAM theke 1 byte pore, tokhon pura **64-byte cache line** tene ane. PostgreSQL jokhon ekta row pore, tokhon pura **8 KB heap page** buffer pool e load kore, karon porer query ta khub shombhoboto same page er pasher row ta chaibe. Feed pagination e Page 1 dekhle Page 2 dekhar chance beshi.
3. **Skewed Access & Power Laws (Zipfian Distribution):** Real-world traffic kokhono uniform na — eta heavily skewed. Textbook e etake **Pareto Principle (80/20 rule)** bola hoy (20% data serves 80% reads), kintu large-scale internet system e skew aro extreme: **95/5 ba 99/1** khub common.
   - Meta (Facebook TAO), Twitter, ar e-commerce production trace gulo **Zipfian distribution** follow kore: k-th most popular item er access probability proportional to `1 / (k^alpha)`, jekhane `alpha` usually `0.8` theke `1.2` er moddhe thake.
   - *Concrete example:* Dhorun apnar catalog e 10 million product ache (total DB size 50 GB). Kintu `alpha = 1.0` Zipf access e top 1% product (100,000 items, ~500 MB) puro site er 75%–85% read traffic serve kore!

Ei karonei system design e amra **Total Dataset Size** dekhe cache size calculate kori na — amra calculate kori **Working Set Size** (kon hot subset ta active window e bar bar read hocche). Apnar cache jodi active working set ta RAM e dhorte pare, tahole 0.5% RAM diyeo 95%+ hit ratio pawa shombhob. Reverse ta-o shotti: jodi apnar workload uniform random hoy (jemon random 5-bochor purono transaction UUID lookup), tahole locality nai ebong caching kono labh debe na.

### 3.2 The Full Cache Hierarchy (CPU to DB Buffer Pool)

Computer architecture theke global distributed system porjonto puro stack ta ekta **latency vs capacity pyramid**. Uporer layer gulo chhoto, dami (per GB), ar requester er kache — kintu insane fast. Nicher layer gulo boro ar shosta, kintu slow.

| Hierarchy Layer | Typical Latency | Typical Capacity | Scope & Owner | What Lives Here |
|---|---|---|---|---|
| CPU L1 / L2 / L3 Cache | 0.5–20 ns | 32 KB – 128 MB | Per core / socket (Hardware) | Hot instructions, structs, array slices |
| Main System RAM | ~100 ns | 16 GB – 2 TB | Single host (OS) | App heap, OS buffers, active processes |
| Browser Cache | 0.1–5 ms (0 RTT) | 50 MB – 2 GB | Single user device (Browser) | JS/CSS bundles, images, GET API JSON |
| DNS Cache | 0.1–2 ms (saves 20–100 ms) | Thousands of records | OS / ISP / Resolver | Domain-to-IP mappings ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)) |
| CDN / Edge PoP | 10–30 ms RTT | TBs per PoP | Regional users (Cloudflare/CloudFront) | Static media, public HTML, edge API responses |
| Reverse Proxy Cache | 1–3 ms | 1–64 GB per node | Datacenter tier (Nginx/Varnish) | Full HTTP responses before hitting app code |
| Local App Cache (L1) | 0.05–0.2 ms | 64 MB – 4 GB per pod | Single app process | Feature flags, config, ultra-hot small keys |
| Distributed Cache (L2) | 0.5–2 ms intra-AZ | 10 GB – 10+ TB cluster | Shared across all pods (Redis/Valkey) | Sessions, profiles, hot query results, counters |
| DB Buffer Pool & Page Cache | 0.2–2 ms RAM page hit | 25%–75% of DB host RAM | Single DB instance | Hot B-tree index pages and table heap pages |
| NVMe SSD / Disk Storage | 5–20 ms + SQL execution | TBs – PBs | Durable source of truth | Full tables, WAL logs, cold historical data |

Ekta crucial misconception clear kora dorkar: **onek junior engineer bhaben "PostgreSQL to disk theke pore, tai Redis lagalei 100x fast hobe."** Eta shobshomoy shotti na!

Modern PostgreSQL er bhitore duita strong RAM cache age thekei thake:
1. **PostgreSQL `shared_buffers`** (usually DB server RAM er 25%–40%): hot 8 KB table ar B-tree index page gulo database er nijer shared memory te rakhe.
2. **Linux OS Page Cache** (baki free RAM): disk block gulo kernel memory te cache kore.

Ekta properly indexed primary-key lookup jodi DB buffer pool e hit kore, tahole PostgreSQL 0.5–2 ms ei uttor dite pare — Redis er kachakachi! Tahole amra external distributed cache (Redis) **keno** use kori? Tin-ta specific karone:

- **Skip expensive compute:** Complex multi-table join, `GROUP BY` aggregation, permission tree traversal, ba heavy JSON/HTML rendering er result DB buffer pool e page hisebe thakleo protiti request e CPU abar query plan + MVCC visibility check ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)) + join execute kore. Redis pre-computed final result store kore.
- **Horizontal read throughput:** Ekta single DB primary node e max 10k–30k QPS er por CPU ar connection pool bottleneck hoye jay. Sharded Redis cluster easily 1M+ QPS serve korte pare, onek kom khoroche.
- **Shield external / slow dependencies:** Third-party payment/shipping/geo API (200–600 ms latency, strict rate limit) er response cache korle latency ar cost duitai bache.

### 3.3 Hit Ratio Math, Downstream Amplification & Tail Latency

Caching er shobcheye important metric holo **Hit Ratio (`H`)** ebong tar complement **Miss Ratio (`M = 1 - H`)**:

```text
Hit Ratio  (H) = Cache Hits / (Cache Hits + Cache Misses)
Miss Ratio (M) = 1 - H
```

#### Expected / Average Latency (EMAT)

Jodi cache lookup er latency `T_hit` hoy, ar cache miss hole origin (DB) theke fetch kore return korar extra latency `T_origin` hoy, tahole average response time holo:

```text
T_avg = H * T_hit + (1 - H) * (T_hit + T_origin)
      = T_hit + (1 - H) * T_origin
```

(Notice korun: cache-aside pattern e miss hole age cache check korar `T_hit` time ta-o khoroch hoy, tarpor `T_origin` lage.)

Ebar real number bosiye dekhi. Dhorun Redis lookup `T_hit = 1 ms`, ar PostgreSQL query `T_origin = 50 ms`, ar apnar service e total load `100,000 QPS`:

| Hit Ratio (`H`) | Miss Ratio (`1 - H`) | Average Latency (`T_avg`) | Downstream DB Load (QPS) | DB Load vs 99% Baseline | p99 Latency |
|---|---|---|---|---|---|
| 99.5% | 0.5% | 1.25 ms | 500 QPS | 0.5x | 1 ms (Hit!) |
| 99.0% | 1.0% | 1.50 ms | 1,000 QPS | 1.0x | 1–51 ms (Border) |
| 95.0% | 5.0% | 3.50 ms | 5,000 QPS | **5.0x** | 51 ms (Miss!) |
| 90.0% | 10.0% | 6.00 ms | 10,000 QPS | **10.0x** | 51 ms (Miss!) |
| 80.0% | 20.0% | 11.00 ms | 20,000 QPS | **20.0x** | 51 ms (Miss!) |
| 50.0% | 50.0% | 26.00 ms | 50,000 QPS | **50.0x** | 51 ms (Miss!) |
| 0.0% (Cold) | 100.0% | 51.00 ms | 100,000 QPS | **100.0x** | 51 ms (Miss!) |

Ei table er moddhe **duita production-saving insight** lukano ache:

1. **The Miss-Ratio Amplification Cliff:** Dashboard e hit ratio `99%` theke `95%` e namle manager bolte pare "areh, shudhu 4% komse, tension er kichu nai!" Kintu math ta dekhun: miss ratio `1%` theke `5%` e giyeche — mane apnar database e **hothat 5x traffic surge** eshe poreche! Jodi apnar Postgres cluster 3,000 QPS capacity te sized thake, tahole "shudhu 4% hit ratio drop" puro site down kore debe. Ei jonno experienced SRE ra dashboard e `cache_miss_rate` ar `downstream_origin_qps` alert lagan, shudhu hit ratio na.
2. **Tail Latency (p99) Illusion & Fan-Out Math:**
   - Jodi single-key hit ratio `98%` hoy, tahole **2% request miss kore**. Tar mane apnar **p99 latency ekhono 51 ms** (full DB miss latency)! Average latency 2 ms dekhaleo apnar 100 joner moddhe 2 jon user slow path pabe.
   - Ebar fan-out bhabun: ekta product listing page ba news feed load korte `N = 20` ta independent cached object lage. Jodi protiti key er hit ratio `H = 0.98` hoy, tahole pura page e zero DB miss hobar probability:
     ```text
     P(all 20 hit) = 0.98 ^ 20 = 0.6676  (66.8%)
     P(at least 1 miss) = 1 - 0.6676 = 0.3324 (33.2%)
     ```
     Mane protiti key 98% hit howar poreo **prati 3 ta page load er 1 ta te DB call lagche**, ebong p95/p99 latency completely DB-bound hoye jacche! ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput) e fan-out tail latency er aro details ache.)

#### Multi-Tier (L1 + L2) Hit Ratio Math

Jokhon apni L1 (in-process local cache) er piche L2 (Redis) rakhen, tokhon L2 shudhu L1 er miss gulo pay:

```text
Effective Miss Ratio = (1 - H1) * (1 - H2)
Effective Hit Ratio  = 1 - (1 - H1) * (1 - H2)
T_avg                = T_L1 + (1 - H1) * T_L2 + (1 - H1) * (1 - H2) * T_origin
```

*Worked example:* Dhorun L1 hit ratio `H1 = 80%` (`T_L1 = 0.1 ms`), L2 hit ratio `H2 = 90%` on L1 misses (`T_L2 = 1.5 ms`), ar DB latency `T_origin = 50 ms`:
- Effective combined hit ratio = `1 - (0.20 * 0.10) = 98%`.
- Redis er upor traffic **80% kome jay** (100k QPS theke 20k QPS — hot-key network saturation bondho!).
- Average latency = `0.1 + (0.20 * 1.5) + (0.02 * 50) = 0.1 + 0.3 + 1.0 = 1.4 ms`.

### 3.4 What to Cache — and What NOT to Cache

Shob kichu cache korle system fast hoy na — ulto memory waste, stale data bug, ar cache thrashing hoy. Kono data cache korar age ei **5-point Cacheability Checklist** diye filter korun:

1. **Read-to-Write Ratio:** Read jodi write er cheye onek beshi hoy (`>= 10:1`), tahole cache shine kore. Write-heavy data (`1:1` ba `1:5`) cache korle bar bar invalidate/overwrite kortei beshi cost chole jay.
2. **Cost of Recomputation / I/O:** Data ta generate korte koto time ar CPU lage? Multi-table SQL join, ML inference score, complex permission resolution, ba external HTTP call cache korle ROI massive. Ekta trivial `O(1)` in-memory calculation cache korar kono mane nai.
3. **Staleness Tolerance:** Business ki 5 second, 1 minute, ba 10 minute purono data accept korte parbe? Stale data te jodi financial loss ba security breach hoy, shekhane aggressive caching kora jabe na (athoba strict invalidation strategy lagbe — [Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)).
4. **Reuse Probability (Skew):** Key ta cache e rakhle expiry ba eviction er age ki onno request sheta abar chaibe? Jodi key ta ekbar-i read hoy (jemon one-time password verify token ba unique historical invoice download), tahole sheta cache korle shudhu useful hot item ke evict korbe (**cache pollution**).
5. **Payload Size & Security Boundary:** Small-to-medium hot payloads (500 bytes – 50 KB) RAM cache er jonno ideal. 50 MB video ba un-scoped user PII shared cache e rakha bhoyonkor.

| Decision | Examples | Why |
|---|---|---|
| **Great to Cache** | Product catalog, pricing tiers, CMS pages, feature flags | High read:write (100:1+), seconds-to-minutes staleness acceptable |
| **Great to Cache** | User sessions, auth profiles, RBAC roles (short TTL) | Checked on every single API request (extreme temporal locality) |
| **Great to Cache** | Precomputed leaderboards, feed slices, expensive SQL aggregates | Saves heavy DB CPU; easy to serve in `< 2 ms` |
| **Great to Cache** | Static assets (JS/CSS/images), DNS records | Immutable or versioned; ideal for browser & CDN edge caching |
| **Do NOT Cache** | Bank account balance during debit, inventory count during checkout lock | Strong consistency mandatory; stale read causes double-spend or oversell |
| **Do NOT Cache** | Write-only or read-once data (audit logs, telemetry events, single-use OTPs) | Near-zero hit ratio; pollutes RAM and evicts genuinely hot keys |
| **Do NOT Cache** | Huge binary blobs (videos, raw ZIP backups) in Redis/App RAM | Destroys RAM capacity and blocks single-threaded Redis network I/O; use [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) + CDN |
| **Do NOT Cache** | Unbounded high-cardinality search queries without normalization | Millions of unique keys with 1 hit each -> `< 5%` hit rate + memory churn |
| **Be Very Careful** | Private user/tenant PII in shared CDN or reverse proxy | Missing tenant/user key scope or wrong `Cache-Control` leaks User A data to User B |

### 3.5 Local (In-Process) vs Distributed Caches

Application tier e cache design korar shomoy prothom architectural decision holo: cache ta ki **application process er bhitore (Local)** thakbe, naki **alaga shared server/cluster e (Distributed)** thakbe, naki **duitar combination (Two-Level Hybrid)**?

```mermaid
flowchart TD
  subgraph LOCAL["Pattern A: Local (In-Process) Cache"]
    LB1["Load Balancer"] --> P1["API Pod 1 (Local RAM: key=X v2)"]
    LB1 --> P2["API Pod 2 (Local RAM: key=X v1 STALE)"]
    P1 --> DB1[("PostgreSQL")]
    P2 --> DB1
  end

  subgraph DIST["Pattern B: Distributed Cache"]
    LB2["Load Balancer"] --> P3["API Pod 1"]
    LB2 --> P4["API Pod 2"]
    P3 --> R1[("Shared Redis Cluster (key=X v2)")]
    P4 --> R1
    R1 -. "On Miss" .-> DB2[("PostgreSQL")]
  end

  subgraph HYBRID["Pattern C: Two-Level Hybrid (L1 + L2)"]
    LB3["Load Balancer"] --> P5["API Pod 1 (Tiny L1: 10s TTL)"]
    LB3 --> P6["API Pod 2 (Tiny L1: 10s TTL)"]
    P5 --> R2[("Shared Redis L2 (15m TTL)")]
    P6 --> R2
    R2 -. "On Miss" .-> DB3[("PostgreSQL")]
  end
```

#### Local (In-Process) Cache

Application process er heap memory tei cache store thake — jemon Node.js e `lru-cache`, Go te `otter` ba `ristretto`, Java te `Caffeine`.

- **How it works:** Direct in-memory hash table lookup (`O(1)`). Kono TCP socket, network hop, ba JSON/Protobuf serialization-deserialization lage na — native language object/struct reference directly return hoy.
- **Numbers:** Lookup latency `50 ns – 200 us`. Throughput single pod ei `1M+ ops/sec`.
- **Key limitations:**
  1. **Cross-node inconsistency:** Pod 1 jodi database e `product:42` er price update kore nijer local cache update kore, Pod 2 ar Pod 3 ekhono purono price serve korbe jotokkhon na tader TTL expire hoy (ba Redis Pub/Sub invalidation event pathano hoy).
  2. **Memory duplication:** Apnar jodi 20 ta API pod thake ar working set 1 GB hoy, tahole cluster e total 20 GB RAM lagche same data 20 bar duplicate kore rakhte.
  3. **Cold start on deploy:** Protiti rolling deployment ba autoscaling event e notun pod 0% hit ratio niye boot hoy, ja DB te mini-spike toiri kore.
  4. **GC pressure:** Garbage-collected runtime (V8/Node.js, JVM, Go) e million million object heap e rakhle GC pause spike korte pare (Go te `bigcache` ba `ristretto` byte-slice trick use kore GC avoid korar jonno).

#### Distributed (External) Cache

Alada cluster e memory-optimized daemon chole — **Redis**, **Valkey**, ba **Memcached**. Shob stateless API pod network diye ei cluster er sathe kotha bole.

- **How it works:** App pod key hash kore shothik shard e TCP/RESP request pathay ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)), payload bytes receive kore, tarpor deserialize kore object banay.
- **Numbers:** Intra-AZ network RTT `0.5 – 2 ms`. Single Redis node handles `50k – 150k ops/sec`; clustered Redis scales horizontally to millions of QPS and multiple terabytes of RAM.
- **Key strengths & limitations:**
  1. **Single shared view:** Pod 1 data invalidate ba update korle shob pod instantly fresh value dekhe.
  2. **Survives app deployments:** API pod restart ba scale-out korleo Redis warm thake — zero cold-start shock to DB.
  3. **Independent scaling:** App CPU ar cache RAM alada bhabe scale kora jay.
  4. **Costs:** Network latency (`0.5–2 ms` vs `0.05 ms`), serialization CPU overhead, extra stateful infrastructure (HA, failover, patching), ar **hot-key bottleneck** (ekta viral key jodi single Redis shard e 200k QPS hit kore, oi shard er single thread/NIC saturate hoye jabe — detail dekhun [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).

#### Two-Level Hybrid (L1 Local + L2 Distributed)

High-scale production system (jemon e-commerce catalog, auth JWKS keys, config flags, viral social profiles) e amra dui duniyar best part combine kori:

- **L1 (Local In-Process):** Khub chhoto (jemon max 5,000 hot keys, ~20 MB RAM) ar khub short TTL (5–15 seconds). Eta viral hot key er 80%–95% read locally absorb kore, fole Redis hot-key overload theke bache ar average latency sub-millisecond hoy.
- **L2 (Distributed Redis):** Boro working set (10M keys, 15–60 minute TTL). App deploy hole ba L1 miss hole L2 theke 1 ms e serve hoy, DB e jete hoy na.

Cache kivabe populate o update korben (Cache-Aside, Write-Through, Write-Behind) sheta porer module [Caching Strategies](/track-07-caching/02-caching-strategies) e deep dive kora hoyeche, ar eviction/invalidation details ache [Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation) module e.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Two-Level (L1 Local + L2 Distributed) Cache Wrapper in TypeScript

Production backend e local cache ar Redis eksathe chalate gele tin-ta jinish oboshshoi thakte hobe: (1) L1 memory bounded rakha (max entries cap, nahole OOMKill), (2) L2 Redis call e strict timeout dewa (Redis slow hole app hang jeno na hoy), ar (3) protiti tier er hit/miss metric track kora. Nicher TypeScript (Node.js 20+) implementation ta exactly shei pattern follow kore.

```ts
// two-level-cache.ts — Bounded L1 in-process LRU + L2 Redis wrapper with timeout & telemetry.
// Requires Node.js 20+.

export interface DistributedCacheClient {
  get(key: string, signal?: AbortSignal): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number, signal?: AbortSignal): Promise<void>;
}

export interface CacheMetrics {
  l1Hits: number;
  l2Hits: number;
  originFetches: number;
  l2TimeoutsOrErrors: number;
}

interface LocalEntry<T> {
  value: T;
  expiresAtMs: number;
}

const DEFAULT_L1_MAX_ENTRIES = 5_000;
const DEFAULT_L1_TTL_MS = 10_000;      // 10s bounded staleness window in L1
const DEFAULT_L2_TTL_SECONDS = 900;    // 15m shared warm cache in L2 Redis
const DEFAULT_L2_TIMEOUT_MS = 30;      // Fail fast if Redis stalls; degrade to origin

export class TwoLevelCache<T> {
  private readonly l1 = new Map<string, LocalEntry<T>>();
  private readonly metrics: CacheMetrics = {
    l1Hits: 0,
    l2Hits: 0,
    originFetches: 0,
    l2TimeoutsOrErrors: 0,
  };

  constructor(
    private readonly l2: DistributedCacheClient,
    private readonly options: {
      l1MaxEntries?: number;
      l1TtlMs?: number;
      l2TtlSeconds?: number;
      l2TimeoutMs?: number;
    } = {},
  ) {}

  async getOrLoad(key: string, loadFromOrigin: () => Promise<T>): Promise<T> {
    if (!key) throw new Error('Cache key must be a non-empty string');

    // 1. Check L1 (in-process RAM, zero network hop)
    const localHit = this.readL1(key);
    if (localHit !== undefined) {
      this.metrics.l1Hits += 1;
      return localHit;
    }

    // 2. Check L2 (distributed Redis) with a strict fail-fast timeout
    const remoteRaw = await this.safeReadL2(key);
    if (remoteRaw !== null) {
      try {
        const parsed = JSON.parse(remoteRaw) as T;
        this.metrics.l2Hits += 1;
        this.writeL1(key, parsed);
        return parsed;
      } catch (err) {
        // Corrupted payload in L2 should not crash the request; fall through to origin
        console.error(`Corrupted JSON in L2 for key=${key}`, err);
      }
    }

    // 3. Cache miss on both tiers -> fetch from origin (DB / upstream service)
    this.metrics.originFetches += 1;
    const freshValue = await loadFromOrigin();

    // Populate L1 synchronously and L2 best-effort with timeout protection
    this.writeL1(key, freshValue);
    await this.safeWriteL2(key, freshValue);

    return freshValue;
  }

  snapshotMetrics(): Readonly<CacheMetrics> & { combinedHitRatio: number } {
    const total = this.metrics.l1Hits + this.metrics.l2Hits + this.metrics.originFetches;
    const hits = this.metrics.l1Hits + this.metrics.l2Hits;
    return {
      ...this.metrics,
      combinedHitRatio: total === 0 ? 0 : Number((hits / total).toFixed(4)),
    };
  }

  private readL1(key: string): T | undefined {
    const entry = this.l1.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAtMs) {
      this.l1.delete(key);
      return undefined;
    }
    // Refresh recency for LRU eviction using Map insertion order
    this.l1.delete(key);
    this.l1.set(key, entry);
    return entry.value;
  }

  private writeL1(key: string, value: T): void {
    const maxEntries = this.options.l1MaxEntries ?? DEFAULT_L1_MAX_ENTRIES;
    const ttlMs = this.options.l1TtlMs ?? DEFAULT_L1_TTL_MS;

    if (this.l1.has(key)) this.l1.delete(key);
    this.l1.set(key, { value, expiresAtMs: Date.now() + ttlMs });

    // Evict oldest entry when capacity cap is exceeded to prevent OOM
    if (this.l1.size > maxEntries) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) this.l1.delete(oldestKey);
    }
  }

  private async safeReadL2(key: string): Promise<string | null> {
    const timeoutMs = this.options.l2TimeoutMs ?? DEFAULT_L2_TIMEOUT_MS;
    try {
      return await this.l2.get(key, AbortSignal.timeout(timeoutMs));
    } catch (err) {
      this.metrics.l2TimeoutsOrErrors += 1;
      console.warn(`L2 GET failed for key=${key}; degrading to origin`, err);
      return null;
    }
  }

  private async safeWriteL2(key: string, value: T): Promise<void> {
    const timeoutMs = this.options.l2TimeoutMs ?? DEFAULT_L2_TIMEOUT_MS;
    const ttlSeconds = this.options.l2TtlSeconds ?? DEFAULT_L2_TTL_SECONDS;
    try {
      await this.l2.set(key, JSON.stringify(value), ttlSeconds, AbortSignal.timeout(timeoutMs));
    } catch (err) {
      this.metrics.l2TimeoutsOrErrors += 1;
      console.warn(`L2 SET failed for key=${key}; continuing with L1 only`, err);
    }
  }
}
```

Ei code e tin-ta production detail kheyal korun:
1. `DEFAULT_L1_TTL_MS = 10_000` (10 second) ar `DEFAULT_L2_TTL_SECONDS = 900` (15 minute): L1 er TTL shobshomoy L2 er cheye onek chhoto rakha hoy, jate cross-pod staleness worst-case 10 second e capped thake.
2. `AbortSignal.timeout(30)`: Redis jodi network blip ba failover er jonno 5 second hang kore, tahole apnar API thread 5 second wait korbe na — 30 ms e fail-fast kore origin theke serve korbe.
3. `l1MaxEntries`: Bounded LRU cap chhara plain `Map` use korle high-cardinality key eshe pod OOMKill hoye jabe.

### 4.2 Auditing PostgreSQL's Built-In Buffer Cache Before Adding Redis

Notun Redis cluster bosanor age senior backend engineer ra age check koren: **PostgreSQL er nijer RAM buffer pool koto percent hit korche, ar kon query gulo ashole slow?** Nicher PostgreSQL 16 diagnostic SQL gulo production e direct chalano jay.

```sql
-- 1. Database-wide buffer pool hit ratio (target >= 99% for OLTP workloads)
SELECT
  datname AS database_name,
  blks_hit AS buffer_hits,
  blks_read AS disk_reads,
  ROUND(
    100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0),
    2
  ) AS buffer_hit_ratio_pct
FROM pg_stat_database
WHERE datname = current_database();

-- 2. Per-table heap & index buffer hit ratio — find tables thrashing disk I/O
SELECT
  relname AS table_name,
  heap_blks_hit,
  heap_blks_read,
  ROUND(
    100.0 * heap_blks_hit / NULLIF(heap_blks_hit + heap_blks_read, 0),
    2
  ) AS heap_hit_pct,
  ROUND(
    100.0 * idx_blks_hit / NULLIF(idx_blks_hit + idx_blks_read, 0),
    2
  ) AS index_hit_pct
FROM pg_statio_user_tables
WHERE (heap_blks_hit + heap_blks_read) > 10000
ORDER BY heap_blks_read DESC
LIMIT 15;

-- 3. Identify top cacheable read queries (requires pg_stat_statements extension)
-- Look for high calls + high mean_exec_time + read-only SELECT patterns
SELECT
  LEFT(query, 90) AS query_sample,
  calls,
  ROUND(mean_exec_time::numeric, 2) AS avg_ms,
  ROUND(total_exec_time::numeric, 1) AS total_ms,
  shared_blks_hit,
  shared_blks_read
FROM pg_stat_statements
WHERE calls > 1000
  AND query ILIKE 'SELECT%'
ORDER BY total_exec_time DESC
LIMIT 10;
```

Output kivabe read korben?
- Jodi `buffer_hit_ratio_pct` **95% er niche** hoy ar `heap_blks_read` huge hoy, tahole hoy apnar missing index er karone sequential scan hocche ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)), athoba `shared_buffers` / DB RAM apnar working set er cheye chhoto. Age index o query fix korun ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)).
- Jodi `buffer_hit_ratio_pct` **99.5%** howar poreo `pg_stat_statements` e dekhen ekta `SELECT` query second e 5,000 bar chole ar CPU kheye felche (heavy join/aggregation), tahole sheta **application-level Redis cache** er prime candidate.

### 4.3 Hit-Ratio, Downstream Amplification & Fan-Out Latency Simulator in Go

Capacity planning ba design review er shomoy stakeholders der dekhate hoy: "Hit ratio 99% theke 95% namle DB te ki hobe?" ar "20 ta item fan-out korle page load er koto % DB hit korbe?" Nicher Go 1.22+ tool ta exact number gulo calculate kore print kore.

```go
// cache_math.go — Computes EMAT, downstream DB amplification, and fan-out miss probability.
// Run: go run cache_math.go
package main

import (
	"fmt"
	"math"
	"os"
)

const (
	totalTrafficQPS = 100_000.0
	cacheHitMs      = 1.0  // Typical intra-AZ Redis GET latency
	originFetchMs   = 50.0 // Typical relational DB query latency
	fanOutKeys      = 20   // Keys fetched to render a single feed/listing page
	baselineHitRate = 0.99
)

type ScenarioReport struct {
	HitRatio          float64
	MissRatio         float64
	AvgLatencyMs      float64
	DownstreamDBQPS   float64
	DBLoadMultiplier  float64
	FanOutMissPercent float64
}

func evaluateScenario(hitRatio float64) (ScenarioReport, error) {
	if hitRatio < 0 || hitRatio > 1 {
		return ScenarioReport{}, fmt.Errorf("hitRatio must be in [0, 1], got %.4f", hitRatio)
	}

	missRatio := 1.0 - hitRatio
	// Cache-aside EMAT: every request pays cache lookup; misses also pay origin fetch.
	avgLatencyMs := cacheHitMs + (missRatio * originFetchMs)
	dbQPS := totalTrafficQPS * missRatio
	baselineDBQPS := totalTrafficQPS * (1.0 - baselineHitRate)

	// Probability that at least one of N independent key lookups misses the cache.
	allHitProb := math.Pow(hitRatio, float64(fanOutKeys))
	fanOutMissPct := (1.0 - allHitProb) * 100.0

	return ScenarioReport{
		HitRatio:          hitRatio,
		MissRatio:         missRatio,
		AvgLatencyMs:      avgLatencyMs,
		DownstreamDBQPS:   dbQPS,
		DBLoadMultiplier:  dbQPS / baselineDBQPS,
		FanOutMissPercent: fanOutMissPct,
	}, nil
}

func main() {
	hitRatios := []float64{0.995, 0.99, 0.98, 0.95, 0.90, 0.80, 0.50}

	fmt.Printf(
		"Traffic: %.0f QPS | T_hit: %.1f ms | T_origin: %.1f ms | Fan-out: %d keys/page\n\n",
		totalTrafficQPS, cacheHitMs, originFetchMs, fanOutKeys,
	)
	fmt.Printf("%-8s %-8s %-10s %-12s %-10s %-18s\n",
		"Hit%", "Miss%", "Avg(ms)", "DB QPS", "vs 99%", "Fan-Out Miss%")

	for _, h := range hitRatios {
		r, err := evaluateScenario(h)
		if err != nil {
			fmt.Fprintf(os.Stderr, "invalid input: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("%-8.1f %-8.1f %-10.2f %-12.0f %-10.1fx %-18.1f\n",
			r.HitRatio*100, r.MissRatio*100, r.AvgLatencyMs,
			r.DownstreamDBQPS, r.DBLoadMultiplier, r.FanOutMissPercent,
		)
	}
}
```

Ei program ta run korle dekhte paben: `98.0%` hit ratio te single-key average latency matro `2.0 ms`, kintu `20` ta key fan-out korle **33.2% page load** e ontoto ekta DB miss hocche! Ar hit ratio `99%` theke `95%` e namle DB QPS `1,000` theke `5,000` (`5.0x`) e jump korche. Capacity planning er shomoy database size korar jonno `baseline` hit ratio na, **degraded hit ratio** (jemon 90% ba cold-start burst) dhore calculation korte hoy.

## 5. System Designer's Trade-offs

Protiti cache layer er nijoshsho strength ar cost ache. Nicher table ta 6 ta primary cache architecture compare korche:

| Cache Layer / Topology | Typical Latency | Memory Efficiency | Cross-Node Consistency | Survives App Deploy | Operational Overhead | Best Fit |
|---|---|---|---|---|---|---|
| **Browser Cache** | 0.1–5 ms (0 RTT) | Offloaded to client | Hard to purge before TTL | Yes | Very low (HTTP headers) | Static assets, user-local immutable resources |
| **CDN / Edge Cache** | 10–30 ms RTT | High (shared per PoP) | Eventual (purge takes seconds) | Yes | Low–Medium (managed CDN) | Global media, public HTML, read-heavy public APIs |
| **Local In-Process (L1)** | 0.05–0.2 ms | Low (duplicated per pod) | Weak (per-pod staleness) | No (cold on restart) | Zero extra infra | Tiny hot configs, feature flags, ultra-hot read keys |
| **Distributed (L2 Redis)** | 0.5–2 ms intra-AZ | High (single shared pool) | Strongest among caches | Yes | Medium–High (cluster, HA, failover) | Sessions, profiles, shared query results, counters |
| **Two-Level (L1 + L2)** | 0.1 ms (L1) / 1.5 ms (L2) | High (tiny L1 + shared L2) | Bounded staleness (L1 TTL) | Warm via L2 | High (2 tiers to monitor & tune) | High-QPS hot keys (100k+ QPS) with large working set |
| **DB Buffer Pool** | 0.2–2 ms RAM page hit | High (managed by DB) | Exact transactional consistency | Yes (DB stays warm) | Zero extra code (built-in) | Indexed OLTP point lookups, ACID-critical reads |

### When to use caching

- **Read-heavy skewed workload:** Read:write ratio `>= 10:1` ebong hot working set RAM e fit kore (Zipfian access pattern).
- **Expensive read computation or I/O:** Multi-table joins, heavy aggregations, external third-party API calls, ba cross-region origin fetches.
- **Latency or throughput bottleneck proven by metrics:** Database CPU 70%+ repetitive `SELECT` query te kharch hocche, athoba p99 latency SLO meet korte parchen na.
- **Local vs Distributed rule of thumb:** Data jodi tiny (`< 100 MB`), rarely mutated, ba 5–30 second staleness cholbe -> **Local cache** (zero infra). Data jodi shared across pods, large (`> 1 GB`), deploy-safe hote hoy, ba immediate invalidation dorkar -> **Distributed cache (Redis/Valkey)**. Extreme hot keys thakle -> **Two-level L1 + L2**.

### When NOT to use caching

- **Before fixing bad queries or missing indexes:** Ekta missing B-tree index er karone query 500 ms lagle Redis lagano holo bhanga paye painkiller khawa — cache flush holei DB crush korbe.
- **Write-heavy or single-read workloads:** Protiti key jodi 1 bar-i read hoy ba protiti second e overwrite hoy, tahole caching latency barabe ar RAM nosto korbe.
- **Zero-staleness transactional paths:** Money transfer balance check, seat reservation lock, ba inventory decrement direct database transaction diyei kora uchit.
- **Small scale where DB buffer pool is already fast:** 500 QPS er app jekhane Postgres 10% CPU te 2 ms e serve korche — okhane Redis add kora unnecessary complexity ar notun failure point.

### Pros

- **Order-of-magnitude latency reduction:** 50 ms disk/SQL path ke 0.1–2 ms e namiye ane.
- **Massive cost & throughput leverage:** Ekta modest Redis cluster 10 ta expensive DB read replica er load absorb korte pare.
- **Resilience buffer:** Origin momentarily slow ba overloaded hole cached stale data diye partial availability dhore rakha jay.

### Cons

- **Stale data & invalidation complexity:** Data copy mane consistency bug er risk — Phil Karlton er famous quote: cache invalidation is one of the two hard things in computer science.
- **New failure modes:** Cache stampede, hot keys, cache avalanche, ar cold-start DB meltdown ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
- **Operational & memory cost:** DRAM disk er cheye 10x–30x dami; distributed cache cluster monitoring, failover, ar capacity planning dorkar hoy.

### Alternatives

- **Database Indexing & Query Tuning:** Shobcheye prothom alternative — composite index ba covering index diye 200 ms query ke 2 ms e ana jay, zero staleness ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).
- **Database Read Replicas:** Read throughput scale korte chaile ebong SQL query flexibility lagle asynchronous read replica add korun ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Materialized Views / Precomputed Read Models:** Heavy analytics ba dashboard aggregation er jonno PostgreSQL Materialized View ba event-driven CQRS read table ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)) cache er cheye beshi durable ar queryable.
- **Denormalization:** Expensive multi-table join avoid korte write time ei read-optimized schema te data store kora.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Monitoring hit ratio instead of miss ratio and p99 latency.**
  *Symptom:* Dashboard e "95% cache hit ratio — all green!" dekhachhe, kintu PostgreSQL CPU 100% e spike hoye checkout fail korche ar p99 latency 4 seconds.
  *Root cause:* Hit ratio 99% theke 95% e nama mane miss rate 5x bere jawa (DB load 5x surge). Ta chhara 95% hit ratio te p99 latency always cache-miss bucket e pore.
  *Fix:* Prometheus/Grafana te `cache_miss_qps`, `origin_db_qps`, ebong hit vs miss bucket er alada p99 latency alert set korun ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

- **Using Redis as a Band-Aid for missing indexes or N+1 queries.**
  *Symptom:* Normal time e site fast chole, kintu Redis failover, restart, ba deploy er por puro database freeze hoye 20 minute outage hoy.
  *Root cause:* Underlying SQL query gulo 400 ms sequential scan chilo; cache hide kore rekhechilo. Cold cache er shomoy unindexed query DB ke mere feleche.
  *Fix:* Cache add korar age `EXPLAIN ANALYZE` o `pg_statio_user_tables` diye DB query ar buffer hit ratio optimize korun, ebong cold-cache failover test korun.

- **Unbounded in-process cache causing rolling OOMKills.**
  *Symptom:* API pod gulo protiti 6–8 ghonta por por Kubernetes e `Exit Code 137 (OOMKilled)` hoye restart nicche.
  *Root cause:* Developer ra quick local cache banate giye plain JavaScript `Map`, Python `dict`, ba Go `sync.Map` e key insert koreche kono `maxEntries` ba `maxBytes` eviction limit chhara.
  *Fix:* Shobshomoy bounded LRU/W-TinyLFU library use korun (strict entry + memory byte limit shoho) ebong container memory usage alert rakhun.

- **Caching user-specific or tenant-private data under un-scoped shared keys.**
  *Symptom:* Security incident — User B nijeder `/api/account/profile` page reload kore User A er email ar billing address dekhte pachhe.
  *Root cause:* Shared cache (Redis, Nginx, ba CDN) e cache key chilo shudhu route path (`/api/account/profile`) — `tenantId` ba `userId` key er moddhe include kora hoy nai, athoba `Cache-Control: private` header missing chilo.
  *Fix:* Protiti private key te mandatory namespace prefix din (`tenant:{tenantId}:user:{userId}:profile`), ar edge/CDN e private response er jonno explicit `Cache-Control: private, no-store` enforce korun.

- **Caching huge serialized blobs over the network.**
  *Symptom:* Redis add korar por API latency 8 ms theke bere 22 ms hoye geche ar Redis CPU saturate hocche.
  *Root cause:* Ekta 3 MB giant JSON object cache e rakha hoyeche. Protiti request e 3 MB TCP transfer + single-threaded Redis response flush + Node.js `JSON.parse()` DB er indexed query er cheye beshi slow.
  *Fix:* Cache payload chhoto o focused rakhun (typically `< 50 KB`), shudhu required fields store korun, boro payload hole zstd/lz4 compression evaluate korun, ar media blobs S3 + CDN e rakhun.

- **Undersized cache RAM causing continuous eviction thrashing.**
  *Symptom:* Cache hit ratio 15% er niche pore ache; average latency direct DB call er cheyeo kharap hoye geche.
  *Root cause:* Active working set 40 GB, kintu Redis cluster allocate kora hoyeche matro 4 GB. Key insert hote na hotei porer millisecond ei evict hoye jacche — fole protiti request e Redis check (miss) + DB query + Redis write er double overhead lagche.
  *Fix:* Working set size estimate kore RAM allocate korun, `evicted_keys` metric monitor korun, ebong low-reuse high-cardinality keys cache theke baad din.

### 1-Minute Cheat Sheet

- **Caching works because of locality & skew:** Temporal locality (time reuse), spatial locality (nearby reuse), ar Zipfian skew (top 1%–5% keys generate 70%–85%+ reads).
- **Size cache for the working set, not the whole database:** 1%–5% of total dataset size in RAM can often deliver 95%+ hit ratio if access is skewed.
- **Know the cache hierarchy latency ladder:** CPU L1–L3 (`1–20 ns`) -> RAM (`100 ns`) -> Local L1 (`0.05–0.2 ms`) -> Distributed L2 Redis (`0.5–2 ms`) -> DB Buffer Pool (`0.2–2 ms`) -> NVMe/SQL (`5–20 ms+`) -> CDN (`10–30 ms` vs `200 ms` cross-region origin).
- **Always watch Miss Ratio (`1 - H`), not just Hit Ratio:** Dropping from 99% to 95% hit ratio multiplies downstream DB traffic by **5x**.
- **p99 latency stays at miss latency until `H > 99%`:** And fan-out reads amplify misses exponentially (`P(all hit) = H^N`).
- **Check DB `shared_buffers` before adding Redis:** Fix missing indexes and slow queries first; never use a cache to mask broken SQL.
- **Cache high read:write, expensive, skew-heavy, staleness-tolerant data:** Skip financial balances, write-heavy/read-once data, huge blobs, and un-scoped PII.
- **Local cache = ultra-fast, zero infra, but duplicated RAM & cross-pod stale:** Best for small, rarely changing data or a tiny short-TTL L1 shield.
- **Distributed cache = shared consistent view & deploy-safe, but network + ser/deser cost:** Best for shared working sets across stateless API pods.
- **Two-level (L1 + L2) = best of both worlds for hot keys:** Short-TTL bounded L1 absorbs hot-key spikes; L2 keeps the broad working set warm across deploys.
- **Every cache call needs a fail-fast timeout & bounded memory:** Cache is an optimization, never an unbounded memory leak or blocking SPOF.
