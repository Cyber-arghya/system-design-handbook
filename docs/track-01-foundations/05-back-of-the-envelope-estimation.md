---
title: "Back-of-the-Envelope Estimation"
description: "Powers of two, DAU to peak QPS, storage, bandwidth, cache memory, and server count estimation with three fully worked examples."
---

# Back-of-the-Envelope Estimation

> Kon database lagbe, koto server lagbe, ar CDN chhara cholbe kina — egulo guess kore na, 5 minute er rough math diye verify korte hoy. Ei module e amra shei practical capacity estimation er system shikhbo.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design) · [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) · [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput) · [Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics)

## 1. Core Intuition & Problem Statement

Dhorun apnar team ekta notun photo-sharing feature launch korche. Product manager bollo, "Amader 10M daily active user ache, shobai jodi din e gor-e 2 ta kore photo upload kore ar 30 ta dekhe, amra ki existing PostgreSQL server ar 4 ta API pod diyei chalate parbo?" Jodi apni math na kore "hoye jabe" bole launch kore den, launch er prothom ghontay ki hobe?

- Protidin 20M photo upload mane ~40 TB notun data — apnar 2 TB disk 2 ghontay 100% full hoye database crash korbe.
- Peak hour e photo dekhar egress traffic ~100 Gbps cross korbe — apnar 4 ta API server er 1 Gbps NIC saturate hoye shob user timeout pabe.
- Onno dike, jodi bhoy peye ekta chhoto internal admin tool (500 DAU, 5 QPS) er jonno 12-node Cassandra cluster + Kafka + multi-region CDN setup koren, tahole mashe hazar hazar dollar cloud bill uthbe ar team maintenance e dubbe.

**Back-of-the-envelope estimation** mane holo ekta khamar/napkin er pichone 3–5 minute e rough arithmetic kore **order of magnitude** bujhe neya. Amader goal 17.43 ta server ber kora na — amader goal holo eta bujha je lagbe **2 ta, 20 ta, naki 2,000 ta server**; data size **10 GB, 10 TB, naki 10 PB**; ar bandwidth **50 Mbps, 5 Gbps, naki 500 Gbps**.

Ekta simple analogy dekhi: ekjon civil contractor bari bananor age receipt er pichone rough hishab kore koto hazar ita, koto bag cement, ar koyta truck lagbe. Tar 4 decimal place accuracy dorkar nai — kintu shey jodi 1 truck er jaygay 100 truck lagbe eta age na bujhe, tahole kajer majhe rasta bondho hobe ar budget bhenge porbe. Software architecture eo exact same: estimation apnake **architecture class** select korte help kore.

Real system e ei skill ta char jaygay niyomito kaaj e lage:

1. **Architecture RFC & Design Review:** Sharding lagbe naki single PostgreSQL enough — eta opinion diye na, number diye settle hoy.
2. **Cloud Cost & FinOps Sanity Check:** Notun feature er storage ar egress bill koto hote pare ta build korar agei dhora jay ([Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)).
3. **Incident & Growth Planning:** Traffic 5x barle kon bottleneck age fatbe (CPU, RAM, disk, naki network)?
4. **System Design Interview:** Interviewer 5 minute e dekhe apni business requirements ke concrete engineering constraint e translate korte paren kina ([Requirements & Estimation Drills](/track-16-interview-prep/02-requirements-estimation-drills)).

## 2. Architecture & Visual Diagram

Estimation kono random formula mukhosto kora na — eta ekta repeatable pipeline. Business input theke step-by-step traffic, storage, bandwidth, cache memory, ar server count derive hoy, ar shei number gulo direct architecture decision drive kore.

```mermaid
flowchart LR
  subgraph IN["1. Product Inputs"]
    DAU["DAU / MAU"]
    ACT["Actions per User / Day"]
    PAY["Avg Payload Size"]
    RET["Retention Window (Years)"]
  end

  subgraph TRF["2. Traffic Sizing"]
    QPS["Avg Read / Write QPS"]
    PEAK["Peak QPS (2x to 10x)"]
  end

  subgraph RES["3. Resource Sizing"]
    STOR["Storage (Raw x Index x Replicas)"]
    BW["Bandwidth (Ingress / Egress Gbps)"]
    MEM["Cache RAM (80/20 Working Set)"]
    SRV["Server Count (CPU / RAM / NIC)"]
  end

  subgraph DEC["4. Architecture Decisions"]
    DB["Single DB vs Sharded / NoSQL"]
    CDN["Origin vs CDN + Object Storage"]
    CACHE["Single Redis vs Redis Cluster"]
    SCALE["Auto-Scaling + Multi-AZ Bounds"]
  end

  DAU --> QPS
  ACT --> QPS
  QPS --> PEAK
  QPS --> STOR
  PAY --> STOR
  RET --> STOR
  PEAK --> BW
  PAY --> BW
  QPS --> MEM
  PAY --> MEM
  PEAK --> SRV
  BW --> SRV
  STOR --> DB
  BW --> CDN
  MEM --> CACHE
  SRV --> SCALE
```

**Diagram walkthrough:**

- **Product Inputs:** Shob hishab shuru hoy 4 ta basic business number theke — koto jon active user (`DAU`), protijon din e koybar read/write kore, ekta record ba media file er average size koto, ar data koto bochor rakhte hobe.
- **Traffic Sizing:** Daily action ke ek din er second (`86,400`) diye bhag korle average Read/Write QPS pawa jay. Tarpor diurnal curve ar spike factor diye gun kore **Peak QPS** ber korte hoy.
- **Resource Sizing:** Traffic ar payload mile char ta independent resource metric ber hoy — multi-year **Storage** (index ar replication shoho), peak **Bandwidth** (`Gbps`), hot working set er **Cache RAM**, ar **Server Count**.
- **Architecture Decisions:** Ei char ta number-i design dictate kore. Storage TB range e hole single/replicated SQL chole; PB range e hole object storage ba sharding lagbe. Egress 100 Gbps hole CDN mandatory. Hot dataset 30 GB hole ekta Redis primary enough; 500 GB hole sharded Redis Cluster dorkar.

## 3. Deep Dive & Working Mechanism

### 3.1 Powers of Two, Time Constants, and Unit Cheat Sheet

Math druto korar jonno koyekta conversion number mathay ready rakhte hoy. Computer memory binary (`2^10 = 1,024`) e count hoy, ar network/disk vendor decimal (`10^3 = 1,000`) use kore. Back-of-the-envelope e `2^10 ≈ 10^3` dhora hoy — protiti step e difference matro 2.4% (GB e ~7%, TB e ~10%), ja order-of-magnitude decision e matter kore na.

| Power of 2 | Exact Bytes | Approx Decimal | Unit | Practical Reference |
|---|---|---|---|---|
| `2^10` | 1,024 | 1 Thousand (`10^3`) | 1 KB | Short JSON record / 2–3 tweets |
| `2^20` | 1,048,576 | 1 Million (`10^6`) | 1 MB | 1 compressed smartphone photo |
| `2^30` | 1,073,741,824 | 1 Billion (`10^9`) | 1 GB | 20 min of 1080p compressed video |
| `2^40` | 1,099,511,627,776 | 1 Trillion (`10^12`) | 1 TB | 1B records of 1 KB each |
| `2^50` | 1,125,899,906,842,624 | 1 Quadrillion (`10^15`) | 1 PB | ~1,000 enterprise NVMe drives (1 TB each) |

**Time conversion shortcuts:**

| Duration | Exact Seconds | Mental-Math Shortcut | Error of Shortcut |
|---|---|---|---|
| 1 minute | 60 | 60 | 0% |
| 1 hour | 3,600 | 3,600 (or 4,000) | +11% |
| 1 day | 86,400 | `10^5` (100,000) | +15.7% |
| 1 month (30d) | 2,592,000 | `2.5 × 10^6` | -3.5% |
| 1 year (365d) | 31,536,000 | `3 × 10^7` | -4.9% |

Ekta subtle trick mone rakhun: jokhon apni `Daily Requests / 10^5` diye QPS ber koren, apni actually `86,400` er bodole `100,000` diye bhag korchen — mane result ta **~14% kom** ashe. Tai mentally result er sathe `15%` jog kore nile (ba `× 1.15`) ekdom accurate number paben. Ar `10^6 / 10^5 = 10` — mane **1 Million requests/day ≈ 12 QPS**. Ei ekta anchor number mone rakhlei je kono daily volume theke 2 second e QPS bola jay:

- `1M requests/day ≈ 12 QPS`
- `10M requests/day ≈ 116 QPS`
- `100M requests/day ≈ 1,160 QPS`
- `1B requests/day ≈ 11,600 QPS`

**Typical data sizes and hardware ceilings (2025+ cloud baseline):**

| Component / Item | Typical Value / Safe Ceiling | Notes |
|---|---|---|
| 64-bit integer / Timestamp | 8 bytes | Binary representation |
| UUID | 16 bytes (binary) / 36 bytes (UTF-8 string) | Always store as `UUID` type, not `VARCHAR` |
| Typical JSON row (user / order / URL) | 500 bytes – 2 KB | Depends on column count and metadata |
| Compressed thumbnail / avatar | 20 KB – 50 KB | WebP / AVIF format |
| Smartphone photo (compressed) | 1 MB – 3 MB | Original upload before transcoding |
| 1 minute 1080p video | 50 MB – 100 MB | H.264/H.265 encoded |
| Single stateless API node (4–8 vCPU) | 1,000 – 5,000 QPS | I/O-bound REST/gRPC; lower if CPU-heavy |
| Single PostgreSQL primary (NVMe) | 5,000 – 15,000 write QPS; 30,000 – 50,000 read QPS | Depends on row size, index count, WAL sync |
| Single Redis node | 80,000 – 100,000 QPS; 64 – 256 GB RAM | Single-threaded command loop |
| Single Kafka partition | 10 – 50 MB/s write throughput | Scale horizontally via partition count |
| Standard cloud VM NIC | 1 Gbps (125 MB/s) – 10 Gbps (1.25 GB/s) | Network egress is often cheaper to offload to CDN |

Latency numbers (L1 cache, RAM, SSD, cross-region RTT) er full breakdown [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput) module e dewa ache — ekhane amra throughput ar capacity ceilings er upor focus korbo.

### 3.2 From DAU to Average QPS and Peak QPS

Capacity estimation er prothom dhop holo user count ke per-second request rate e convert kora.

1. **MAU theke DAU ber korun** (jodi shudhu MAU dewa thake): Daily active user usually Monthly active user er `20%` theke `50%` hoy (social/messaging app e 50%–70%, e-commerce e 15%–25%).
2. **Daily Requests ber korun:** `Daily Requests = DAU × Avg Actions per User per Day`.
3. **Read ar Write alada korun:** Kokhono read ar write ekshathe meshayen na! Karon read cache kora jay ar replica te pathano jay, kintu write primary database e disk sync kore. Common read-to-write ratio:
   - URL shortener / news site: `100:1` (extreme read-heavy)
   - Social feed / e-commerce catalog: `10:1` to `50:1`
   - Chat / telemetry / ride location updates: `1:1` to `2:1` (write-heavy)
4. **Average QPS ber korun:** `Avg QPS = Daily Requests / 86,400`.
5. **Peak QPS ber korun:** Traffic kokhono 24 ghonta shoman thake na. Manush raat 3 tay ghumay ar shondhya 8 tay app chalay.
   - **Global product (multi-timezone):** `Peak QPS = 2x – 3x Avg QPS` (ek timezone ghumale onno timezone jage).
   - **Single-region product (e.g., Bangladesh ba India only):** `Peak QPS = 4x – 6x Avg QPS` (shobai eki shomoy office/evening peak e ashe).
   - **Event-driven / flash sale / cricket match:** `Peak QPS = 10x – 20x Avg QPS` (ekta notification ba toss er por 2 minute e spike).

```mermaid
flowchart LR
  M["10M DAU"] --> W1["Writes: 0.5 / user / day = 5M / day"]
  M --> R1["Reads: 20 / user / day = 200M / day"]
  W1 --> W2["Avg Write QPS = 5M / 86400 = 58"]
  R1 --> R2["Avg Read QPS = 200M / 86400 = 2,315"]
  W2 --> W3["Peak Write (3x) = 175 QPS"]
  R2 --> R3["Peak Read (3x) = 6,950 QPS"]
```

### 3.3 Storage and Bandwidth Estimation

Onek engineer ekhane shobcheye boro bhul kore: tara shudhu raw payload multiply kore theme jay, ar production e 6 masher moddhe disk bhorti hoye jay.

**Step 1: Raw Storage**
- `Daily Raw Storage = Writes per Day × Avg Record Size`
- `Total Raw Storage = Daily Raw Storage × 365 × Retention Years`

**Step 2: Real-World Storage Multipliers**
Raw number ke nicher multiplier gulo diye adjust korte hoy:
- **Database Indexes & Metadata (`1.3x – 2.0x`):** Protiti secondary B-Tree index, row header, MVCC tuple overhead, ar WAL/bloat extra space ney ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).
- **Replication Factor (`3x`):** Production database e standard holo 1 primary + 2 replicas (ba distributed store e `RF = 3`) durability ar HA er jonno ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Disk Utilization Headroom (`÷ 0.7`, roughly `1.4x`):** SSD/NVMe disk 80% er beshi full hole LSM compaction slow hoy, B-tree fragmentation bare, ar emergency growth er jayga thake na.
- **Media Variants (`2x – 3x`):** Ekta uploaded image er thumbnail, medium, large WebP variant create hoy; video te 360p/720p/1080p adaptive bitrate ladder thake.

Formula:
```text
Provisioned DB Storage = Raw Storage x Index Overhead (1.5) x Replication (3) / Max Disk Fill (0.7)
                       ≈ Raw Storage x 6.4 (cluster-wide total disk)
```
Single primary node er disk size ber korte replication factor baad din (`Raw × 1.5 / 0.7 ≈ 2.1x Raw`). Ei number ta jodi **2–4 TB** er niche thake, ekta modern cloud PostgreSQL node comfortably handle kore. Jodi **10 TB+** hoy, tahole [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) ba distributed NoSQL niye bhabte hobe.

**Step 3: Network Bandwidth (Ingress & Egress)**
- `Peak Ingress (Bytes/s) = Peak Write QPS × Avg Write Payload`
- `Peak Egress (Bytes/s) = Peak Read QPS × Avg Read Payload`
- **Critical conversion:** Network link ar cloud NIC speed **bits per second (`Mbps` / `Gbps`)** e measure hoy, **Bytes** e na! Tai **8 diye gun** korun (ar TCP/TLS/HTTP header framing er jonno practically `× 10` dhorle extra safe margin pawa jay):
  - `125 MB/s = 1 Gbps`
  - `1.25 GB/s = 10 Gbps`
- Static asset ba media delivery te jodi **CDN** use koren (90% cache hit ratio), tahole origin server er egress `10x` kome jay ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)).

### 3.4 Memory Sizing for Caches

Shob data RAM e rakhar dorkar nai — ar rakha possible o na, karon RAM disk er cheye ~20x–50x dami. Cache sizing er jonno **80/20 rule (Pareto / Zipf distribution)** apply kora hoy: prai **20% hot data** system er **80% read traffic** serve kore ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).

**Step-by-step cache memory formula:**
1. **Daily Read Working Set:** Din e koto unique item read hoy × avg item size. Jodi unique count na janen, tahole `Daily Read Volume × 0.20` (conservative upper bound) ba `Active Users × Per-User Hot State` dhorun.
2. **Per-Key Metadata Overhead:** Redis e protiti key-value pair e SDS header, `robj` pointer, dictionary entry, ar TTL metadata mile ~60–100 bytes extra lage ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Chhoto value (e.g., 32-byte counter) er jonno metadata value er cheyeo boro hoye jay!
3. **Fragmentation & Safety Headroom (`1.4x – 1.5x`):** Allocator fragmentation (jemalloc) ar BGSAVE/replication copy-on-write buffer er jonno Redis `maxmemory` kokhono host RAM er `70%–75%` er beshi set kora hoy na.

```text
Provisioned Cache RAM = (Hot Keys x (Avg Value Bytes + 100 B Metadata)) x 1.5
```
Jodi result `≤ 50 GB` hoy, ekta single 64 GB Redis primary + 1 replica enough. Jodi `> 100 GB` hoy ba QPS `> 80,000` cross kore, tahole multiple shards (Redis Cluster) lagbe.

### 3.5 Server Count Estimation

Server count ber korar shomoy shudhu CPU/QPS dekhle hobe na. Protiti tier e **tinta independent bottleneck** check kore **shobcheye boro count** ta nite hoy:

1. **CPU / Throughput Bound:**
   `N_cpu = ceil(Peak QPS / Safe QPS per Server)`
   Ekhane `Safe QPS` mane holo `60%–70%` CPU utilization e server ja handle korte pare. Keno 100% na? Karon queueing theory onujayi 75%–80% utilization er por latency exponentially spike kore ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
2. **Concurrency / Memory Bound (Little's Law):**
   `Concurrent In-Flight Requests = Peak QPS × Avg Latency (seconds)`
   Jodi long-lived connection (WebSocket, SSE, gRPC stream) thake, tahole `Concurrent Connections` direct DAU theke ashe.
   `N_mem = ceil((Concurrent Connections × Memory per Connection) / Safe Usable RAM per Server)`
3. **Network Bandwidth Bound:**
   `N_net = ceil(Peak Egress Gbps / Safe NIC Gbps per Server)`
   (e.g., ekta 10 Gbps NIC er safe ceiling ~6–7 Gbps dhora hoy.)

Tarpor **raw minimum** holo `N_base = max(N_cpu, N_mem, N_net)`.

**Failure & Multi-AZ Redundancy Margin:**
Production e kokhono exact `N_base` chalaben na. Ekta server crash korle ba rolling deployment cholle ba puro ekta Availability Zone (AZ) down hole baki server gulo jate load nite pare:
- Small cluster: `N_prod = N_base + 2` (N+2 redundancy).
- 3-AZ production cluster (survive losing 1 full AZ): `N_prod = ceil(N_base × 1.5)`, ar 3 diye divisible kore protiti AZ e shoman server boshano hoy ([Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics)).

### 3.6 Three Fully Worked Examples

Ebar amra ei puro method ta tinta completely different system e apply korbo. Lokkho korun kivabe protiti system er **primary bottleneck** alada ber hoy.

#### Worked Example 1: URL Shortener (TinyURL / Bitly) — Read-Heavy, Tiny Payload

Full architecture deep dive [Design a URL Shortener](/track-15-case-studies/01-url-shortener) module e ache; ekhane amra capacity math ta step-by-step korbo.

**Assumptions:**
- New URLs created: `100M / month` (`≈ 3.3M / day`)
- Read-to-write ratio: `100:1` (`330M redirects / day`)
- Average record size: `500 bytes` (short code 8 B + long URL 300 B + timestamps, owner ID, flags)
- Retention: `5 years`
- Peak-to-average multiplier: `3x`

**Calculations:**
1. **QPS:**
   - Avg Write QPS: `3,300,000 / 86,400 ≈ 38 QPS` → **Peak Write QPS ≈ 115 QPS**
   - Avg Read QPS: `38 × 100 = 3,800 QPS` → **Peak Read QPS ≈ 11,400 QPS**
2. **Storage (5 years):**
   - Total records: `100M/mo × 12 × 5 = 6B records`
   - Raw storage: `6 × 10^9 × 500 B = 3 × 10^12 B = 3 TB`
   - Primary node disk (1.5x index / 0.7 headroom): `3 × 2.14 ≈ 6.4 TB`
   - Total cluster storage (3x replication): `≈ 19.2 TB`
3. **Bandwidth:**
   - Peak Ingress: `115 × 500 B ≈ 57.5 KB/s ≈ 0.5 Mbps` (negligible)
   - Peak Egress: `11,400 × 500 B ≈ 5.7 MB/s ≈ 46 Mbps` (ekta 1 Gbps NIC er 5% er o kom!)
4. **Cache Memory (80/20 rule on daily reads):**
   - Daily reads = 330M; assume 20% hot working set (even conservatively assuming 66M distinct hot records): `66M × (500 B + 100 B Redis overhead) ≈ 39.6 GB`
   - With 1.4x fragmentation/headroom: `≈ 55 GB` → ekta **64 GB Redis primary + 1 replica** e arame fit kore.
5. **Server Count (Stateless Redirect API):**
   - Simple Redis lookup + HTTP 302 redirect: safe `2,000 QPS` per 4-vCPU API server.
   - `N_cpu = ceil(11,400 / 2,000) = 6` servers.
   - 3-AZ redundancy (`× 1.5`): **9 API servers** (3 per AZ).

**Architecture Takeaway:** Write QPS matro 115 ar raw data 3 TB — mane **sharding charai partitioned PostgreSQL primary + read replica** chole! Asol bottleneck holo 11.4k read QPS low latency te serve kora, ja ekta 64 GB Redis cache effortlessly solve kore.

---

#### Worked Example 2: Photo-Sharing Platform (Instagram-like) — Storage & Egress Bound

Full system design [Design a News Feed](/track-15-case-studies/02-news-feed) module e ache; ekhane media ar metadata alada kore hishab korbo.

**Assumptions:**
- DAU: `50M`
- Uploads: 10% of DAU upload 1 photo/day = `5M photos / day`
- Average uploaded photo: `2 MB`; stored variants (thumbnail + WebP + original) = `2.5 MB / photo`
- Metadata per photo (caption, user_id, geo, timestamps): `1 KB`
- Photo views: `40 views / user / day` = `2B views / day`, avg served WebP size = `300 KB`
- Retention: `5 years`; Peak multiplier: `3x`

**Calculations:**
1. **QPS:**
   - Avg Upload Write QPS: `5,000,000 / 86,400 ≈ 58 uploads/s` → **Peak ≈ 175 uploads/s**
   - Avg Photo View Read QPS: `2,000,000,000 / 86,400 ≈ 23,150 QPS` → **Peak ≈ 70,000 QPS**
2. **Storage (5 years):**
   - **Metadata DB:** `5M/day × 1 KB = 5 GB/day` → `1.83 TB/year` → **`9.1 TB` raw over 5 years** (`~20 TB` per primary with index/headroom → DB partitioning/sharding dorkar).
   - **Media Object Storage:** `5M/day × 2.5 MB = 12.5 TB/day` → `4.56 PB/year` → **`22.8 PB` over 5 years!**
3. **Bandwidth:**
   - Peak Upload Ingress: `175 × 2 MB = 350 MB/s = 2.8 Gbps`
   - Peak View Egress: `70,000 × 300 KB = 21 GB/s = 168 Gbps`!
4. **Cache Memory (Metadata & Feed Cache):**
   - Hot users (20% of 50M = 10M users), each user's precomputed feed holds 50 post entries × 100 B = `5 KB`.
   - `10M × 5 KB = 50 GB` + 1.4x overhead = **`70 GB`** → 2 to 3 Redis shards (64 GB each) + replicas.
5. **Server Count:**
   - **Media delivery:** 168 Gbps direct origin theke serve korte ~28 ta 10 Gbps server lagto ar cloud egress bill skyrocket korto. **CDN (90% hit rate)** origin egress ke `16.8 Gbps` e namiye ane — S3 + CloudFront/Fastly handle kore.
   - **Feed/Metadata API:** 70,000 peak QPS; safe 1,000 QPS per API pod → `N_cpu = 70` → 3-AZ redundancy (`× 1.5`) = **105 API pods** (35 per AZ), plus dedicated async transcoding workers for 175 uploads/s.

**Architecture Takeaway:** Ekhane main bottleneck holo **22.8 PB media storage** ar **168 Gbps egress**. Ei number dekhei 10 second e clear hoy: binary file kokhono DB te rakhben na ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)), ar CDN chhara system economically viable na.

---

#### Worked Example 3: Real-Time Chat System (WhatsApp / Slack-like) — Write & Connection Bound

Full design [Design a Chat System](/track-15-case-studies/03-chat-messaging-system) module e ache; ekhane concurrent WebSocket ar write-heavy storage sizing dekhbo.

**Assumptions:**
- DAU: `20M`
- Messages sent: `50 messages / user / day` = `1B messages / day`
- Average message size: `200 bytes` (text + sender/chat IDs + timestamp)
- Concurrent online users at peak: `20% of DAU = 4M simultaneous WebSocket connections`
- Presence heartbeat: every `30 seconds` per connected client
- Retention: `3 years`; Peak write multiplier: `4x` (regional evening spike)

**Calculations:**
1. **QPS:**
   - Avg Write QPS: `1,000,000,000 / 86,400 ≈ 11,575 msg/s` → **Peak Write QPS (`× 4`) ≈ 46,300 msg/s**
   - Presence Heartbeat QPS: `4,000,000 / 30 ≈ 133,333 QPS`! (Onek engineer eta bhule jay!)
2. **Storage (3 years):**
   - Daily raw: `1B × 200 B = 200 GB / day`
   - 3-year raw: `200 GB × 365 × 3 ≈ 219 TB`
   - Cluster storage (1.3x LSM overhead × 3x replication / 0.7 headroom): `≈ 1.2 PB` across nodes!
3. **Bandwidth:**
   - Peak Ingress: `46,300 × 200 B = 9.26 MB/s ≈ 74 Mbps`
   - Peak Fan-out Egress (avg 1.5 recipients/msg): `≈ 111 Mbps`
   - Notice: Bandwidth ekhane **kono problem-i na**!
4. **Server Count (Connection-Bound Chat Gateways):**
   - Each persistent TLS WebSocket connection consumes ~20 KB (TCP socket buffers + TLS state + user-space struct).
   - Total connection RAM: `4M × 20 KB = 80 GB`.
   - Safe operational cap per gateway server (file descriptors, epoll loop, reconnect storm headroom): `50,000 connections / server`.
   - `N_conn = 4,000,000 / 50,000 = 80` gateway servers.
   - 3-AZ redundancy (`× 1.5`): **120 WebSocket gateway servers** (40 per AZ) ([Real-Time Communication](/track-02-networking/09-real-time-communication)).
5. **Cache / Presence Routing Sizing (Redis):**
   - Online user map (`user_id → gateway_id`, ~128 B with Redis overhead): `4M × 128 B ≈ 512 MB` RAM!
   - Kintu heartbeat QPS holo **133,333 QPS** — ekta Redis node er 80k–100k ceiling cross kore! Tai memory 512 MB holeo **throughput er jonno 3–4 ta Redis shard** lagbe.

**Architecture Takeaway:** Bandwidth tiny (111 Mbps), kintu **46k sustained write QPS + 219 TB raw storage** ekta single Postgres ke crush korbe — tai write-optimized sharded store (Cassandra / ScyllaDB ba sharded Postgres) lagbe. Ar gateway server count CPU na, **4M concurrent WebSocket connections** diye bound, ar Redis sharding RAM na, **133k heartbeat QPS** diye bound!

## 4. Practical Examples (Code / SQL / Config)

<CapacityCalculator />

### 4.1 Reusable Capacity Sizing Engine in TypeScript

Design review ba RFC lekhar shomoy manual calculator e bar bar bhul howar chance thake. Nicher strict-typed TypeScript estimator ta DAU, payload, retention, ar hardware ceiling input niye QPS, storage, bandwidth, cache RAM, ar multi-AZ server count automatically calculate kore — ar amader 3 ta worked example run kore output verify kore.

```ts
// capacity-estimator.ts — deterministic back-of-the-envelope capacity model.
// Run: npx tsx capacity-estimator.ts

const SECONDS_PER_DAY = 86_400;
const DAYS_PER_YEAR = 365;
const BYTES_PER_GB = 1e9;
const BYTES_PER_TB = 1e12;
const BITS_PER_BYTE = 8;

const DB_INDEX_OVERHEAD = 1.5;
const REPLICATION_FACTOR = 3;
const MAX_DISK_UTILIZATION = 0.7;
const REDIS_METADATA_BYTES_PER_KEY = 100;
const REDIS_MEMORY_HEADROOM = 1.4;
const MULTI_AZ_REDUNDANCY_FACTOR = 1.5; // Survive losing 1 of 3 AZs

interface WorkloadInput {
  readonly name: string;
  readonly dailyWrites: number;
  readonly dailyReads: number;
  readonly peakMultiplier: number;
  readonly avgWriteBytes: number;
  readonly avgReadBytes: number;
  readonly retentionYears: number;
  readonly cdnHitRatio: number; // 0.0 to 0.99
  readonly hotCacheKeys: number;
  readonly avgCacheValueBytes: number;
  readonly safeQpsPerApiServer: number;
  readonly safeNicGbpsPerServer: number;
}

interface SizingReport {
  readonly name: string;
  readonly avgWriteQps: number;
  readonly peakWriteQps: number;
  readonly avgReadQps: number;
  readonly peakReadQps: number;
  readonly rawStorageTb: number;
  readonly clusterStorageTb: number;
  readonly peakOriginEgressGbps: number;
  readonly provisionedCacheGb: number;
  readonly apiServersMultiAz: number;
  readonly bottleneck: 'cpu-qps' | 'network-egress';
}

function validateInput(input: WorkloadInput): void {
  if (input.dailyWrites < 0 || input.dailyReads < 0) {
    throw new Error(`${input.name}: daily traffic counts cannot be negative`);
  }
  if (input.peakMultiplier < 1) {
    throw new Error(`${input.name}: peakMultiplier must be >= 1`);
  }
  if (input.cdnHitRatio < 0 || input.cdnHitRatio >= 1) {
    throw new Error(`${input.name}: cdnHitRatio must be in [0, 1)`);
  }
  if (input.safeQpsPerApiServer <= 0 || input.safeNicGbpsPerServer <= 0) {
    throw new Error(`${input.name}: server capacity limits must be positive`);
  }
}

function estimateSystem(input: WorkloadInput): SizingReport {
  validateInput(input);

  const avgWriteQps = input.dailyWrites / SECONDS_PER_DAY;
  const peakWriteQps = avgWriteQps * input.peakMultiplier;
  const avgReadQps = input.dailyReads / SECONDS_PER_DAY;
  const peakReadQps = avgReadQps * input.peakMultiplier;

  // Multi-year storage: raw vs fully replicated + indexed + disk headroom
  const totalRawBytes =
    input.dailyWrites * input.avgWriteBytes * DAYS_PER_YEAR * input.retentionYears;
  const rawStorageTb = totalRawBytes / BYTES_PER_TB;
  const clusterStorageTb =
    (rawStorageTb * DB_INDEX_OVERHEAD * REPLICATION_FACTOR) / MAX_DISK_UTILIZATION;

  // Origin egress after CDN offload, converted from Bytes/s to Gbps
  const totalEgressBytesPerSec = peakReadQps * input.avgReadBytes;
  const originEgressBytesPerSec = totalEgressBytesPerSec * (1 - input.cdnHitRatio);
  const peakOriginEgressGbps = (originEgressBytesPerSec * BITS_PER_BYTE) / BYTES_PER_GB;

  // Cache memory including per-key Redis metadata and fragmentation headroom
  const rawCacheBytes =
    input.hotCacheKeys * (input.avgCacheValueBytes + REDIS_METADATA_BYTES_PER_KEY);
  const provisionedCacheGb = (rawCacheBytes * REDIS_MEMORY_HEADROOM) / BYTES_PER_GB;

  // Server count: take the maximum across CPU/QPS and origin NIC ceilings
  const totalPeakApiQps = peakWriteQps + peakReadQps;
  const cpuServers = Math.ceil(totalPeakApiQps / input.safeQpsPerApiServer);
  const netServers = Math.ceil(peakOriginEgressGbps / input.safeNicGbpsPerServer);
  const baseServers = Math.max(cpuServers, netServers, 1);

  // Round up to a multiple of 3 for balanced 3-AZ deployment
  const multiAzRaw = Math.ceil(baseServers * MULTI_AZ_REDUNDANCY_FACTOR);
  const apiServersMultiAz = Math.ceil(multiAzRaw / 3) * 3;

  return {
    name: input.name,
    avgWriteQps: Math.ceil(avgWriteQps),
    peakWriteQps: Math.ceil(peakWriteQps),
    avgReadQps: Math.ceil(avgReadQps),
    peakReadQps: Math.ceil(peakReadQps),
    rawStorageTb: Number(rawStorageTb.toFixed(2)),
    clusterStorageTb: Number(clusterStorageTb.toFixed(2)),
    peakOriginEgressGbps: Number(peakOriginEgressGbps.toFixed(2)),
    provisionedCacheGb: Number(provisionedCacheGb.toFixed(1)),
    apiServersMultiAz,
    bottleneck: netServers > cpuServers ? 'network-egress' : 'cpu-qps',
  };
}

const workloads: readonly WorkloadInput[] = [
  {
    name: 'URL Shortener',
    dailyWrites: 3_300_000,
    dailyReads: 330_000_000,
    peakMultiplier: 3,
    avgWriteBytes: 500,
    avgReadBytes: 500,
    retentionYears: 5,
    cdnHitRatio: 0,
    hotCacheKeys: 66_000_000,
    avgCacheValueBytes: 500,
    safeQpsPerApiServer: 2_000,
    safeNicGbpsPerServer: 6,
  },
  {
    name: 'Photo Feed (with 90% CDN)',
    dailyWrites: 5_000_000,
    dailyReads: 2_000_000_000,
    peakMultiplier: 3,
    avgWriteBytes: 1_000, // Metadata only; 2.5 MB media goes to S3
    avgReadBytes: 300_000,
    retentionYears: 5,
    cdnHitRatio: 0.9,
    hotCacheKeys: 10_000_000,
    avgCacheValueBytes: 5_000,
    safeQpsPerApiServer: 1_000,
    safeNicGbpsPerServer: 6,
  },
];

console.table(workloads.map(estimateSystem));
```

Ei script tar shobcheye boro shubidha holo **sensitivity analysis**: apni `peakMultiplier` 3 theke 8 korle ba `cdnHitRatio` 0.90 theke 0.70 e namle instantly dekhte paren kon resource break korche ar server count koto jump korche. Design doc er pashe ei chhoto file ta commit kore rakhle reviewer assumption gulo direct check korte pare.

### 4.2 Connection-Bound Gateway & Presence Shard Estimator in Go

Stateful service (jemon WebSocket chat gateway ba live notification server) e QPS er cheye concurrent TCP connection ar heartbeat rate age bottleneck hoy. Nicher Go program ta memory, file descriptor ceiling, ar Redis heartbeat throughput check kore safe fleet size ber kore.

```go
// gateway_sizer.go — sizes connection-bound WebSocket gateways and Redis presence shards.
// Run: go run gateway_sizer.go
package main

import (
	"errors"
	"fmt"
	"math"
)

const (
	azCount                   = 3
	maxConnPerGateway         = 50_000 // Safe cap for epoll loop and reconnect storms
	bytesPerConnection        = 20_480 // ~20 KB: kernel TCP buffers + TLS + Go goroutine
	safeRamUtilization        = 0.70
	bytesPerGB                = 1024 * 1024 * 1024
	safeQpsPerRedisShard      = 60_000 // Conservative ceiling under 80k-100k limit
	bytesPerPresenceEntry     = 128    // user_id -> gateway_host + Redis metadata
	safeUsableGbPerRedisShard = 48.0   // 75% of a 64 GB node
)

type ChatSpec struct {
	ConcurrentUsers     int64
	GatewayRamGB        float64
	HeartbeatIntervalS  int64
	SurviveLostAZs      int
}

type GatewayPlan struct {
	GatewaysTotal      int
	GatewaysPerAZ      int
	GatewayBottleneck  string
	HeartbeatQPS       int64
	RedisShardsTotal   int
	RedisBottleneck    string
}

func sizeChatFleet(spec ChatSpec) (GatewayPlan, error) {
	if spec.ConcurrentUsers <= 0 || spec.GatewayRamGB <= 0 || spec.HeartbeatIntervalS <= 0 {
		return GatewayPlan{}, errors.New("concurrent users, RAM, and heartbeat interval must be positive")
	}
	if spec.SurviveLostAZs < 0 || spec.SurviveLostAZs >= azCount {
		return GatewayPlan{}, fmt.Errorf("surviveLostAZs must be in [0, %d)", azCount)
	}

	// 1. Gateway server count: check connection cap vs RAM cap
	usableBytesPerHost := spec.GatewayRamGB * bytesPerGB * safeRamUtilization
	ramCappedConns := int64(usableBytesPerHost / bytesPerConnection)
	effectiveConnsPerHost := int64(maxConnPerGateway)
	gwBottleneck := "connection-limit"
	if ramCappedConns < effectiveConnsPerHost {
		effectiveConnsPerHost = ramCappedConns
		gwBottleneck = "memory-limit"
	}

	baseGateways := int(math.Ceil(float64(spec.ConcurrentUsers) / float64(effectiveConnsPerHost)))
	survivingAZs := azCount - spec.SurviveLostAZs
	gatewaysPerAZ := int(math.Ceil(float64(baseGateways) / float64(survivingAZs)))

	// 2. Presence Redis cluster: check heartbeat QPS vs RAM footprint
	heartbeatQPS := spec.ConcurrentUsers / spec.HeartbeatIntervalS
	shardsByQPS := int(math.Ceil(float64(heartbeatQPS) / safeQpsPerRedisShard))
	presenceGB := float64(spec.ConcurrentUsers*bytesPerPresenceEntry) / bytesPerGB
	shardsByRAM := int(math.Ceil(presenceGB / safeUsableGbPerRedisShard))

	redisShards := shardsByQPS
	redisBottleneck := "heartbeat-qps"
	if shardsByRAM > redisShards {
		redisShards = shardsByRAM
		redisBottleneck = "memory-footprint"
	}
	if redisShards < 1 {
		redisShards = 1
	}

	return GatewayPlan{
		GatewaysTotal:     gatewaysPerAZ * azCount,
		GatewaysPerAZ:     gatewaysPerAZ,
		GatewayBottleneck: gwBottleneck,
		HeartbeatQPS:      heartbeatQPS,
		RedisShardsTotal:  redisShards,
		RedisBottleneck:   redisBottleneck,
	}, nil
}

func main() {
	plan, err := sizeChatFleet(ChatSpec{
		ConcurrentUsers:    4_000_000,
		GatewayRamGB:       16,
		HeartbeatIntervalS: 30,
		SurviveLostAZs:     1,
	})
	if err != nil {
		panic(err)
	}
	fmt.Printf(
		"Gateways: %d total (%d/AZ, bound by %s) | Presence: %d QPS -> %d Redis shards (bound by %s)\n",
		plan.GatewaysTotal, plan.GatewaysPerAZ, plan.GatewayBottleneck,
		plan.HeartbeatQPS, plan.RedisShardsTotal, plan.RedisBottleneck,
	)
}
```

Output dekhen: `Gateways: 120 total (40/AZ, bound by connection-limit) | Presence: 133333 QPS -> 3 Redis shards (bound by heartbeat-qps)`. Ekhane clear dekha jacche je 16 GB RAM host e RAM problem na — connection cap ar presence heartbeat QPS holo real constraint.

### 4.3 Translating Estimates into Kubernetes Auto-Scaling & Disruption Config

Back-of-the-envelope number gulo document e fele rakhle kono labh nai — shegulo direct production infrastructure config e map korte hoy. Nicher Kubernetes YAML ta Worked Example 1 (URL Shortener: 9 multi-AZ baseline pods, 3x peak spike margin) ke real `HorizontalPodAutoscaler` ar `PodDisruptionBudget` e convert kore.

```yaml
# k8s-url-shortener-sizing.yaml
# Derived from: 3.8k avg QPS, 11.4k peak QPS, 2k safe QPS/pod, 3-AZ failover (N+AZ)
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: redirect-api-hpa
  namespace: url-shortener
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: redirect-api
  minReplicas: 9          # Baseline for 11.4k peak with 1-AZ failure tolerance (3 pods/AZ)
  maxReplicas: 36         # 4x headroom for viral link spikes (up to ~48k QPS safely)
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 15
      policies:
        - type: Percent
          value: 100      # Double capacity quickly during sudden traffic spikes
          periodSeconds: 30
    scaleDown:
      stabilizationWindowSeconds: 300 # Avoid thrashing after diurnal peak subsides
      policies:
        - type: Percent
          value: 20
          periodSeconds: 60
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65 # Keep below the 75-80% queueing latency knee
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: redirect-api-pdb
  namespace: url-shortener
spec:
  minAvailable: 6         # Matches N_cpu=6 required to handle 11.4k peak during node drains
  selector:
    matchLabels:
      app: redirect-api
```

Lokkho korun kivabe protiti number amader math theke direct esheche: `minReplicas: 9` mane 3 AZ te 3 ta kore pod; `minAvailable: 6` ensure kore je node upgrade ba drain er shomoy o minimum 6 ta pod (`12,000 QPS` safe capacity) live thakbe; ar `averageUtilization: 65` CPU ke queueing knee er niche rakhe.

## 5. System Designer's Trade-offs

Back-of-the-envelope math shob situation e ekmatro tool na. Design lifecycle er kon stage e kon capacity sizing method use korben, sheta nicher table e dekhen:

| Method | Time Needed | Accuracy | Best Stage | Cost | Blind Spots |
|---|---|---|---|---|---|
| Back-of-the-Envelope Estimation | 5–15 minutes | Order of magnitude (2x–5x) | Early RFC, architecture choice, interviews | Near zero | Misses GC pauses, lock contention, hot keys |
| Spreadsheet / Code Capacity Model | 1–3 hours | Moderate (±30%–50%) | Quarterly capacity planning, FinOps budgeting | Low | Still relies on assumed workload ratios |
| Load Testing (k6 / Locust / Vegeta) | 1–3 days | High (±10%) | Pre-launch verification, bottleneck discovery | Medium (staging infra) | Synthetic traffic may miss real Zipf skew |
| Production Telemetry Extrapolation | Continuous | Very high (for existing flows) | Post-launch growth scaling, SLO tuning | Low (existing metrics) | Cannot size brand-new unlaunched features |
| Reactive Auto-Scaling Only | Minutes to configure | N/A (reactive) | Bursty stateless workloads | High if misconfigured | Cannot save stateful DBs, cold-start lag during flash spikes |

### When to use Back-of-the-Envelope Estimation

- Notun system ba feature design korar ekdom shurute — database type, sharding need, CDN need, ar cache tier thik korar jonno.
- Architecture review ba RFC te "amader Kafka lagbe" ba "sharding lagbe" dhoroner claim ke reality-check korar jonno.
- Cloud cost er rough order-of-magnitude (mashe $200 naki $200,000?) agei bujhar jonno.
- System design interview e 5 minute er moddhe design scope ar bottleneck justify korar jonno ([A Repeatable System Design Framework](/track-01-foundations/06-system-design-framework)).

### When NOT to use Back-of-the-Envelope Estimation

- Final production hardware procurement ba exact Kubernetes resource request/limit lock korar jonno — ekhane real load test lagbe ([Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing)).
- Micro-level latency tuning (e.g., "p99 45ms theke 25ms e nambe kina") — napkin math tail latency, lock contention, ba garbage collection pause predict korte pare na.
- Complex multi-tenant query workload jekhane CPU usage data skew ar join plan er upor depend kore.

### Pros

- **Blazing fast:** 5 minute ei major architectural mistake (jemon SQL e 20 PB image rakha ba 50 QPS e Cassandra neya) dhora pore.
- **Shared language:** Product manager er "50M DAU" ke engineering er "168 Gbps egress" e translate kore.
- **Zero infrastructure cost:** Kono code ba staging cluster chharai major trade-off evaluate kora jay.

### Cons

- **Garbage in, garbage out:** Product assumption (e.g., peak multiplier 3x dhorlen kintu real flash sale e 30x ashlo) bhul hole puro estimate off hoye jay.
- **False precision trap:** Engineer ra majhe majhe "14.32 servers" likhe bishwash kore eta exact science — kintu eta shudhu rough bound.
- **Ignores non-linear bottlenecks:** Hot partition, connection pool exhaustion, ar cache stampede linear multiplication e dhora pore na.

### Alternatives

- **Benchmarks & Load Testing:** Realistic staging environment e k6 ba Vegeta diye real QPS ar p99 measure kora.
- **Canary & Shadow Traffic:** Real production traffic er 1%–5% notun service e mirror kore exact CPU/RAM per request measure kora.
- **Unit-Economics FinOps Modeling:** Cloud pricing API (S3 storage, NAT Gateway, egress per GB, RDS IOPS) diye exact dollar-per-million-requests spreadsheet banano.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Average QPS diye system size kora, Peak QPS bhule jawa.**
  *Symptom:* Shara din system smooth chole, kintu protidin shondhya 8 tay ba ekta push notification pathalei 503 error ar timeout shuru hoy.
  *Root cause:* Daily traffic ke 86,400 diye bhag kore average QPS er upor server ar DB pool size kora hoyeche; regional diurnal spike (4x–6x) ba notification burst (10x+) hishab e neya hoy nai.
  *Fix:* Shobshomoy peak-to-average multiplier explicitly define korun (global 2x–3x, regional 4x–6x, event-driven 10x+) ar load test peak er 1.5x e chalan.

- **Bits (`Gbps`) ar Bytes (`GB/s`) gulie fela.**
  *Symptom:* Architecture review te calculate kora holo "20 GB/s egress, tai 2 ta 10 Gbps NIC server enough" — kintu launch e network 8x over-saturated hoye packet drop hocche.
  *Root cause:* Payload bytes e measure hoy kintu NIC ar ISP link bits e (`1 Byte = 8 bits`). 20 GB/s mane 20 Gbps na, **160 Gbps**!
  *Fix:* Bandwidth calculation e shobshomoy unit capital `B` (Bytes) ar lowercase `b` (bits) strict rakhun, ar Bytes/s theke bps e jete `× 8` (ba header shoho `× 10`) explicitly likhun.

- **Raw storage ke final disk size dhore neya.**
  *Symptom:* 5 bochorer jonno 2 TB raw data estimate kore 3 TB RDS volume newa hoyeche, kintu 14 masher mathay disk 95% full hoye write lock hoye geche.
  *Root cause:* Secondary B-tree index (`1.5x–2x`), WAL logs, MVCC bloat, automated snapshot/backup, ar 70%–80% safe disk ceiling count kora hoy nai.
  *Fix:* Primary disk size er jonno raw storage ke minimum `2x–2.5x` diye gun korun, ar cluster storage er jonno `× replication factor` add korun.

- **Cache memory sizing e metadata ar fragmentation baad dewa.**
  *Symptom:* 100M chhoto 50-byte key rakhbo bole 8 GB Redis cluster nilen ("5 GB raw data, 8 GB e arame hobe"), kintu 40M key dhuktei Redis OOM hoye eviction storm shuru korlo.
  *Root cause:* Redis e protiti key te ~60–100 bytes metadata/pointer overhead lage (50 B value + 100 B overhead = 3x size!), tar upor allocator fragmentation ar 75% `maxmemory` cap.
  *Fix:* Protiti key er jonno `value + key + 100 B` dhorun, tarpor `1.4x–1.5x` multiply korun, ar small value group korte Redis Hash use korun.

- **Shudhu CPU/QPS check kore connection ba heartbeat bottleneck miss kora.**
  *Symptom:* Chat server er CPU 15% e boshe ache, kintu notun user connect korte parchena ar presence Redis 100% CPU te freeze hoye geche.
  *Root cause:* Text message QPS kom chilo, kintu 4M concurrent WebSocket connection er file descriptor/RAM limit ar protiti 30s er 133k heartbeat QPS count kora hoy nai.
  *Fix:* Protiti tier e CPU/QPS, concurrent connection/RAM, network egress, ar background control-plane traffic (heartbeats, retries, health checks) — shob alada check kore maximum ta nin.

- **False precision niye time noshto kora ar assumptions validate na kora.**
  *Symptom:* Interview ba design review te 15 minute dhore `86,400` diye exact division korlen, kintu main architecture deep dive er time shesh hoye gelo; ba production e real payload estimate er 4x boro ber holo.
  *Root cause:* Rough order-of-magnitude tool ke accounting spreadsheet bhaba, ar assumption gulo real metric diye update na kora.
  *Fix:* Clean round numbers use korun (2 significant digits enough), assumption gulo upfront bold kore likhun, ar prototype/canary er por real telemetry diye model recalibrate korun.

### 1-Minute Cheat Sheet

- **Goal = order of magnitude, exact decimal na:** 10 GB vs 10 TB vs 10 PB ar 5 vs 50 vs 500 server — ei decision gulo-i main.
- **Powers of two anchor:** `2^10 ≈ 1 KB`, `2^20 ≈ 1 MB`, `2^30 ≈ 1 GB`, `2^40 ≈ 1 TB`, `2^50 ≈ 1 PB`.
- **Golden QPS shortcut:** `1 day = 86,400 s ≈ 10^5 s` → **`1M requests/day ≈ 12 QPS`**, **`1B requests/day ≈ 11,600 QPS`**.
- **Read ar Write alada hishab korun:** Peak QPS = `2x–3x` (global), `4x–6x` (regional), `10x–20x` (flash event).
- **Bits vs Bytes rule:** `1 Gbps = 125 MB/s`, `10 Gbps = 1.25 GB/s`. Bytes/s ke bits/s e nite shobshomoy **× 8** korun.
- **Storage multipliers bhulben na:** Primary disk ≈ `Raw × 1.5 (indexes) ÷ 0.7 (headroom) ≈ 2.1x Raw`; total cluster ≈ `× 3` replication.
- **Cache sizing (80/20 rule):** `Hot Keys × (Value + 100 B metadata) × 1.5` headroom; Redis single node safe ceiling ~80k QPS / 64–256 GB.
- **Server count = max of three:** `max(CPU/QPS bound, Connection/RAM bound, Network NIC bound)`, tarpor **× 1.5** (3-AZ failover) add korun.
- **Different systems, different bottlenecks:** URL shortener = Read QPS/Cache; Photo/Video = Object Storage + CDN Egress; Chat = Write QPS + Concurrent Connections + Heartbeats.
- **Estimation is step 1, not the last step:** Number diye architecture choose korun, tarpor load testing ar production telemetry diye verify korun.
