---
title: "Scalability Fundamentals"
description: "Vertical vs horizontal scaling, stateless vs stateful design, the Scale Cube, Amdahl's Law, USL, shared-nothing architecture, and scaling from 1 to 10M users."
---

# Scalability Fundamentals

> Scalability mane shudhu "aro server lagao" na — eta holo load barle cost ar latency control e rekhe system er capacity baranor science. Ei module e amra vertical/horizontal scaling, stateless design, Scale Cube, USL math, ar 1 theke 10M user er scaling journey shikhbo.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta e-commerce checkout service ache. Normal din e 200 requests per second (RPS) ashe, p99 latency 120ms, CPU 25% — shob kichu shanto. Tarpor Eid flash sale shuru holo, ar 2 minute er moddhe traffic 200 RPS theke 15,000 RPS e jump korlo. Jodi system scalable na hoy, tahole ki ghote?

- Single application server er CPU 100% e atke jay, request queue boro hote thake, ar p99 latency 120ms theke 12 second e chole jay.
- Apni tarahura kore aro 10 ta app server launch korlen, kintu user ra bar bar logout hoye jacche — karon session data ager server er RAM e chilo.
- Session fix korar por abar dekhen database er connection limit (e.g. 500 connections) full, ar PostgreSQL primary er CPU 100% — mane 10 ta app server mile database ke-i DDoS kore diyeche.
- Aro 20 ta node add korlen, kintu total throughput barar bodole aro kome gelo, karon shob node ekta shared lock niye maramari korche.

Ei charta scenario-i **scalability** er ashol problem. Scalability er crisp engineering definition holo: **load (traffic, data volume, concurrent users) barle proportional resource add kore system er performance (latency, throughput, error rate) maintain korar khomota.**

Ekta simple restaurant analogy bhabun:

- **Vertical scaling (scale-up):** Ekjon chef ke superhuman banano — boro chula, tez churi, aro boro kitchen table. Kintu ekjon manush er physical limit ache; chula jotoi boro hok, ekjon chef ghontay 500 plate biryani ranna korte parbe na. Ar oi chef oshustho hole puro restaurant bondho.
- **Horizontal scaling (scale-out):** 1 jon er jaygay 10 jon chef rakha. Prottek chef jodi nijeder station e kaaj kore, tahole 10x order handle kora jay. Kintu jodi 10 jon chef-kei ekta matro common spice jar share korte hoy (shared bottleneck), tahole 9 jon line e dariye thakbe — aro chef ene labh hobe na, borong kitchen e dhakkadhakki bere speed aro kome jabe.

Real-world production system e scalability shob jaygay core challenge: bKash ba Stripe er transaction spike, YouTube er live stream viewer surge, Slack er Monday morning 9 AM reconnect storm, ba Uber er New Year's Eve ride request flood. Jodi apni shuru thekei stateless design, bottleneck identification, ar scaling math na bojhen, tahole traffic barle throw-hardware-at-it strategy fail korbe ar cloud bill 10x hoye jabe.

## 2. Architecture & Visual Diagram

Scalability ke adho-adho bhabe na dekhe ekta systematic 3-dimensional model e dekha hoy — er naam **AKF Scale Cube** (X, Y, Z axis). Nicher diagram ta dekhay kivabe ekta single monolith server theke system tin-dike scale kore.

```mermaid
flowchart TB
  CLIENT["Clients (Web / Mobile)"] --> EDGE["CDN and Edge Cache"]
  EDGE --> LB["L7 Load Balancer"]

  subgraph XAXIS["X-Axis: Horizontal Cloning (Stateless Compute)"]
    direction LR
    API1["API Clone 1"]
    API2["API Clone 2"]
    API3["API Clone N"]
  end

  LB --> API1
  LB --> API2
  LB --> API3

  subgraph YAXIS["Y-Axis: Functional Decomposition (Services)"]
    direction LR
    AUTH["Auth Service"]
    ORDER["Order Service"]
    CATALOG["Catalog Service"]
  end

  API1 --> AUTH
  API2 --> ORDER
  API3 --> CATALOG

  AUTH --> REDIS[("Shared Session Store (Redis)")]
  CATALOG --> CACHE[("Read Cache + Read Replicas")]

  subgraph ZAXIS["Z-Axis: Data Partitioning (Shards)"]
    direction LR
    SHARD1[("Order Shard 1 (user_id % 3 == 0)")]
    SHARD2[("Order Shard 2 (user_id % 3 == 1)")]
    SHARD3[("Order Shard 3 (user_id % 3 == 2)")]
  end

  ORDER --> ROUTER["Shard Router"]
  ROUTER --> SHARD1
  ROUTER --> SHARD2
  ROUTER --> SHARD3
```

**Diagram walkthrough:**

- **Edge & Load Balancer:** Static asset (image, JS, video) [CDN](/track-02-networking/08-cdn-and-edge) theke serve hoy; dynamic API traffic [Load Balancer](/track-02-networking/06-load-balancing) diye compute tier e dhoke.
- **X-Axis (Horizontal Cloning):** `API Clone 1..N` holo identical stateless process. Load barle aro clone add kora jay, ar kono local session na thakay ekta clone crash korleo user er kono issue hoy na.
- **Y-Axis (Functional Decomposition):** Boro system ke domain onujayi bhag kora hoy (`Auth`, `Order`, `Catalog`). Protiti service alada rate e scale korte pare — `Catalog` read-heavy, tai beshi cache ar replica pay; `Order` write-heavy, tai strong consistency ar sharding pay.
- **Shared External State:** Session data local RAM er bodole Redis e rakha hoy jate X-axis clones 100% stateless thake.
- **Z-Axis (Data Partitioning / Sharding):** Jokhon ekta single database node ar write throughput ba storage hold korte pare na, tokhon `Order` data ke `user_id` er moto shard key diye multiple independent database shard e bhag kora hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Vertical Scaling (Scale-Up) vs Horizontal Scaling (Scale-Out)

Capacity baranor prothom decision holo: boro machine kinbo, naki onek gulo chhoto machine kinbo?

**Vertical scaling (Scale-Up)** mane existing node e beshi CPU core, beshi RAM, faster NVMe SSD, ba high-bandwidth NIC lagano — jemon AWS EC2 te `m7i.large` (2 vCPU, 8 GB RAM) theke `m7i.16xlarge` (64 vCPU, 256 GB RAM) e upgrade kora.

Under the hood, vertical scaling eto attractive keno?
1. **Zero distributed complexity:** Code change lage na, inter-process communication (IPC) network hop chhara shared RAM e nanoseconds (~100 ns) e hoy, ar single database e ACID transaction trivial.
2. **Fastest early-stage ROI:** 2025+ er modern server onek powerful — ekta single 64-vCPU, 256 GB RAM, NVMe PostgreSQL box properly tuned hole 50,000+ read QPS ar 5,000–10,000 write QPS easily handle korte pare.

Kintu vertical scaling er 4 ta hard ceiling ache:
1. **Hardware ceiling:** Cloud provider er highest standard VM (jemon `m7i.48xlarge` at 192 vCPU / 768 GB RAM, ba specialized memory instances) er pore ar upore jawa jay na.
2. **Non-linear cost:** 2x bigger machine mane always 2x price na — ultra-large bare-metal ba high-RAM instance e per-vCPU cost sharply bere jay.
3. **Downtime during resize:** Beshi bhag VM resize e instance stop-start korte hoy (typically 1–5 minute downtime), ja strict availability SLO break kore.
4. **Single Point of Failure (SPOF):** Shob load ekta physical machine e thakay kernel panic, power supply failure, ba rack outage puro system down kore dey ([Availability Basics](/track-01-foundations/04-availability-reliability-basics)).

**Horizontal scaling (Scale-Out)** mane ekta boro box er bodole `N` ta commodity server (e.g. 20 ta `m7i.xlarge` node) parallel e chalano.

Horizontal scaling er mechanism:
1. Incoming request age ekta Load Balancer ba API Gateway te ashe.
2. Load balancer health-check kore shudhu healthy node gulo te traffic route kore (round-robin, least-connections, ba consistent hashing).
3. Traffic barle auto-scaler notun node add kore; raat 3 tay traffic komle node terminate kore cost bachay.

Kintu horizontal scaling free na: ekhon protiti cross-node call e network latency (~0.5–2ms within same AZ, ~1–3ms cross-AZ), partial failure, distributed logging, deployment orchestration, ar state synchronization handle korte hoy.

### 3.2 Stateless vs Stateful Services

Horizontal scaling shofol korar #1 prerequisite holo **stateless compute tier**. Kintu "state" bolte exactly ki bojhano hoy?

**State** holo kono data ja ekta request shesh howar poreo server e theke jay ebong poroborti request er correct output er jonno dorkar hoy. Common hidden state gulo holo:
- In-memory HTTP user session (`sessions = new Map()`).
- Local disk e save kora user upload (`/var/app/uploads/avatar.png`).
- In-process rate-limit counter ba shopping cart.
- Long-lived WebSocket connection map (ekta user kon socket e connected).
- Local in-memory cron job lock.

```mermaid
flowchart LR
  subgraph BAD["Stateful App Tier (Breaks Scaling)"]
    U1["User A"] --> LB1["Load Balancer"]
    LB1 -- "Req 1 (Login)" --> S1["Server 1 (RAM: User A Session)"]
    LB1 -- "Req 2 (Checkout)" --> S2["Server 2 (No Session -> 401 Error)"]
  end

  subgraph GOOD["Stateless App Tier (Scales Horizontally)"]
    U2["User A"] --> LB2["Load Balancer"]
    LB2 -- "Req 1 or Req 2" --> A1["App Node 1 (No Local State)"]
    LB2 -- "Req 1 or Req 2" --> A2["App Node 2 (No Local State)"]
    A1 --> R[("Redis Session Store")]
    A2 --> R
  end
```

**Sticky sessions keno trap?**
Onek engineer stateful app scale korar shomoy Load Balancer e **sticky sessions** (cookie-based affinity) on kore dey, jate User A shobshomoy Server 1 e jay. Eta 3 ta serious problem create kore:
1. **Uneven load (hot spotting):** Corporate NAT ba mobile proxy er pichone 5,000 user ekta server e stick hoye oi server crash korate pare, jokhon baki server 10% CPU te boshe thake.
2. **Broken rolling deployments & autoscaling:** Scale-in korle ba notun code deploy kore Server 1 restart dile oi server er shob active user logout hoye jay.
3. **No seamless failover:** Server 1 crash korle active session haray.

**Stateless bananor exact pattern:**
1. **Sessions:** Externalize to a fast in-memory store like [Redis](/track-07-caching/04-redis-deep-dive) (sub-millisecond reads, shared by all app nodes) athoba signed stateless tokens like [JWTs](/track-12-security/04-jwt-and-session-management) (with short expiry + refresh token rotation).
2. **Files & Media:** Local disk kokhono na — direct [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) e pre-signed URL diye upload.
3. **Durable Business Data:** External relational/NoSQL database e store korun.
4. **Scheduled Jobs:** App process er moddhe `setInterval` na chaliye distributed scheduler ba [message queue](/track-08-async-messaging-streaming/01-async-processing-fundamentals) use korun.

Ekhane ekta crucial truth mone rakhun: **state kothao haray na — amra shudhu state ke compute tier theke shoriye dedicated stateful tier (DB, Redis, Kafka, S3) e push kori.** Karon stateful system scale kora (replication, sharding, quorum consensus) 10x beshi kothin, tai stateful component joto kom ar centralized thakbe, puro architecture toto clean hobe.

### 3.3 The Scale Cube (X, Y, and Z Axes)

Martin Abbott ar Michael Fisher tader *The Art of Scalability* boi te **AKF Scale Cube** introduce koren. Kono system ke scale korar tin-ta orthogonal axis ache:

1. **X-Axis — Horizontal Duplication (Cloning):**
   - Load balancer er pichone exact same codebase er `N` ta copy chalano.
   - **Ki solve kore:** Compute (CPU/RAM) bottleneck ar basic high availability.
   - **Ki solve kore na:** Protiti clone same database e hit kore, tai database write throughput, storage size, ar massive codebase team collision solve hoy na.
   - **Cost & effort:** Shobcheye kom. Prothom scaling move shobshomoy X-axis howa uchit.

2. **Y-Axis — Functional Decomposition (Splitting by Service / Domain):**
   - Monolith ke alada business capability (verb/noun) onujayi alada service + alada database e split kora: `User Service`, `Payment Service`, `Inventory Service`, `Search Service`.
   - **Ki solve kore:** Team velocity (50 jon engineer ekta repo te merge conflict korche), fault isolation (`Search` crash korleo `Checkout` chole), independent scaling (`Search` e 40 pod, `Billing` e 3 pod), ar right-tool-for-the-job (Search e Elasticsearch, Billing e PostgreSQL).
   - **Ki solve kore na:** Ekta single service (jemon `Order Service`) nijeri database jodi 20 TB ar 80,000 write QPS cross kore, Y-axis o ar bachate parbe na.
   - Deep dive: [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices).

3. **Z-Axis — Data Partitioning (Sharding):**
   - Same service ar same schema er multiple isolated partition chalano, jekhane protiti partition total data er ekta fraction hold kore (e.g. `user_id % 16`, tenant ID, ba geographic region `ap-south` / `eu-west`).
   - **Ki solve kore:** Database write throughput ceiling, single-node storage limit, index size exceeding RAM (working set fits in memory per shard), ar blast radius (1 shard down mane 1/16th user affected, 100% na).
   - **New complexity:** Cross-shard JOIN ar distributed transaction (2PC/Saga) expensive, shard key bhul hole hot shard hoy, ar resharding operational nightmare — tai [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) ar [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) carefully design korte hoy.

**Golden rule of the Scale Cube:** Order matter kore. Shuru korun **X-axis** diye (stateless clones + read replicas + cache). Organization ba domain pain ashle **Y-axis** e jan. Single database er write/storage limit hit korle tobei **Z-axis** (sharding) e hat din.

### 3.4 Amdahl's Law and the Universal Scalability Law (USL)

Onek junior engineer bhaben 10 ta server dile throughput exactly 10x hobe (**linear scaling**). Reality te eta prai kokhonoi hoy na. Keno hoy na, shetar exact math holo **Amdahl's Law** ar **Universal Scalability Law (USL)**.

#### Amdahl's Law (Contention / Serialization Limit)

Gene Amdahl (1967) dekhayechen: kono workload er ekta ongsho `s` (0 <= `s` <= 1) jodi strictly **serial** hoy (parallel kora jay na — jemon single database primary lock, global sequence generator, ba leader election), ar baki `(1 - s)` ongsho parallel hoy, tahole `N` ta processor/node diye maximum speedup `S(N)`:

```text
S(N) = 1 / ( s + (1 - s) / N )

As N -> infinity:
S_max = 1 / s
```

Concrete number diye reality ta dekhi — dhorun apnar request er **shudhu 5% (`s = 0.05`)** serial (e.g. ekta single-row inventory lock update):
- `N = 1` node: `S(1) = 1.00x`
- `N = 10` nodes: `S(10) = 1 / (0.05 + 0.95/10) = 6.90x` (31% capacity wasted)
- `N = 50` nodes: `S(50) = 1 / (0.05 + 0.95/50) = 14.49x`
- `N = 100` nodes: `S(100) = 1 / (0.05 + 0.95/100) = 16.81x`
- `N = infinity`: `S_max = 20.00x`!

Think about that: apni 100 ta server er cloud bill dicchen, kintu pachhen matro 16.8x throughput — karon **shudhu 5% code serial chilo**. Scaling er ashol kaaj node barano na, **serial fraction `s` komano**.

#### Universal Scalability Law (USL) — Why Adding Nodes Can Make Things Worse

Amdahl's Law e ekta missing piece chilo: Amdahl onujayi `N` barale throughput plateau kore, kintu kokhono *kome na*. Kintu real distributed system e amra dekhi 32 node er por 64 node dile throughput **drop kore**! Eke bole **retrograde scalability**.

Dr. Neil Gunther er **Universal Scalability Law (USL)** ei phenomenon ke model kore dui-ta parameter diye:
- **`alpha` (contention):** Serial waiting/queueing cost (Amdahl er moto — lock contention, shared DB primary).
- **`beta` (coherency):** Node gulo eke oporer sathe state consistent rakhte giye je pairwise cross-talk kore (cache invalidation broadcast, Raft/Paxos quorum replication, distributed lock heartbeats, cluster gossip). Pairwise communication `N * (N - 1)` rate e bare (quadratic)!

```text
C(N) = N / ( 1 + alpha * (N - 1) + beta * N * (N - 1) )

Peak throughput occurs near:
N_peak ≈ sqrt( (1 - alpha) / beta )   (compare floor and ceil for exact integer N_max)
```

Dhorun ekta distributed cluster e `alpha = 0.05` (5% serialization) ar `beta = 0.002` (0.2% cross-node coherency overhead):

| Nodes (`N`) | Linear Ideal | Amdahl (`beta = 0`) | USL (`alpha = 0.05, beta = 0.002`) | Per-Node Efficiency |
|---|---|---|---|---|
| 1 | 1.0x | 1.00x | 1.00x | 100% |
| 4 | 4.0x | 3.48x | 3.41x | 85% |
| 8 | 8.0x | 5.93x | 5.47x | 68% |
| 16 | 16.0x | 9.14x | 7.17x | 45% |
| 22 (`N_max`) | 22.0x | 10.73x | **7.40x (Peak)** | 34% |
| 32 | 32.0x | 12.55x | 7.05x (Dropping!) | 22% |
| 64 | 64.0x | 15.42x | 5.23x (Worse than 8 nodes!) | 8% |

Oi last row ta bhalo kore dekhen: **64 ta node er throughput 8 ta node er thekeo kom!** Production e jokhon autoscaler blind bhabe node add korte thake ar cluster CPU lock/sync overhead e dube jay, tokhon exactly ei USL retrograde curve e system crash kore.

### 3.5 Shared-Nothing Architecture

`alpha` ar `beta` zero er kachakachi anar shobcheye powerful architectural principle holo **Shared-Nothing Architecture** (Michael Stonebraker, 1986).

Tin-ta classical hardware/software topology tulona kori:
1. **Shared-Memory (SMP):** Shob CPU core ekta common RAM ar disk share kore (standard single server). Fast communication, kintu CPU cache coherency (MESI protocol) ar memory bus bandwidth ~128–256 core er por bottleneck hoy.
2. **Shared-Disk:** Multiple compute node alada RAM niye chole, kintu shobai ekta shared storage array (SAN, NFS, EFS, classic Oracle RAC) e read/write kore. Compute scale hoy, kintu storage controller I/O ar distributed lock manager (DLM) massive `alpha` + `beta` bottleneck hoye daray.
3. **Shared-Nothing:** Protiti node (ba shard) completely independent — nijer CPU, nijer RAM, nijer disk/partition. Kono shared mutable state nai; coordination shudhu explicit network message (API / RPC / event) diye hoy.

**Shared-nothing keno scale kore?**
- Kono global lock nai (`alpha` tiny).
- Node gulo ekta arektar memory invalidate kore na (`beta` tiny).
- Blast radius isolated: 1 ta node mara gele shudhu oi node er slice affected (ba replica take over kore).
- Real examples: Stateless Kubernetes API pods, Apache Cassandra, DynamoDB partitions, Apache Kafka partitions, Citus / Vitess sharded SQL.

**2025+ Cloud-Native Nuance (Disaggregated Storage):** Ajkal Aurora, Neon (Serverless Postgres), ar Snowflake compute ar storage separate kore (shared-storage dekhte lagleo, storage layer ta nijeri ekta distributed **shared-nothing** log/object storage cluster — S3 ba multi-node page servers). Principle same: avoid single shared mutable bottlenecks at every layer.

### 3.6 Scaling Stages: From 1 User to 10M Users

Real engineering e apni Day 1 theke 10M user er architecture banan na — tar jonno apnar startup ship korar agei budget shesh hoye jabe. Instead, apni **bottleneck-driven evolution** follow koren.

```mermaid
flowchart LR
  S0["Stage 0: 1-1K Users (Single VM, ~5 QPS)"] --> S1["Stage 1: 1K-10K (Split App + Managed DB, ~50 QPS)"]
  S1 --> S2["Stage 2: 10K-100K (LB + Stateless Clones + CDN + Redis, ~500 QPS)"]
  S2 --> S3["Stage 3: 100K-1M (Read Replicas + Cache + Queues, ~5K QPS)"]
  S3 --> S4["Stage 4: 1M-10M+ (Y-Axis Services + Z-Axis Shards + Multi-Region, 50K+ QPS)"]
```

Protiti stage e **trigger (ki bhangche)** ar **fix (ki add korbo)** step by step dekhi:

1. **Stage 0: 1 to 1,000 Users (~1–5 QPS)**
   - **Setup:** Ekta single VM (e.g. 2 vCPU, 4 GB RAM) e reverse proxy (Nginx/Caddy), monolithic app, ar PostgreSQL. Automated daily backup S3 te.
   - **Why:** Fastest shipping speed, monthly bill $20–$50, zero network hop between app and DB.
   - **When it breaks:** App er memory spike korle Linux OOM killer PostgreSQL ke mere dey, ba deploy er shomoy DB restart/contention hoy.

2. **Stage 1: 1,000 to 10,000 Users (~50 QPS)**
   - **Trigger:** CPU/RAM contention between app and DB; need reliable automated backups and vertical upgrades.
   - **Evolution:** App server ar database alada korun. Managed PostgreSQL (RDS / Cloud SQL) nen; vertical scaling (scale-up) diye DB ar app size baran. Basic metrics & alerting add korun.
   - **Why:** Ekhono simple architecture, zero distributed state headache.

3. **Stage 2: 10,000 to 100,000 Users (~500 QPS)**
   - **Trigger:** Single app server restart dile downtime hoy (SPOF), static image bandwidth bill barche, peak hour e app CPU 80%+.
   - **Evolution (X-Axis):**
     - Local session/file shoriye Redis (sessions) ar [S3](/track-06-nosql-specialized-stores/08-object-storage-s3) (uploads) e nin — app ke **100% stateless** banan.
     - Samne [Load Balancer](/track-02-networking/06-load-balancing) bosiye 2–4 ta app instance (across 2 Availability Zones) chalan.
     - Static asset ar media [CDN](/track-02-networking/08-cdn-and-edge) (CloudFront / Cloudflare) diye serve korun — origin bandwidth 70–90% kome jabe.

4. **Stage 3: 100,000 to 1,000,000 Users (~5,000 QPS, typically 90% reads / 10% writes)**
   - **Trigger:** App tier easily scale korche, kintu single PostgreSQL er CPU 90%+ (read query storm + connection exhaustion), ar slow tasks (PDF invoice, email, video transcoding) API worker thread block korche.
   - **Evolution (Offload Reads & Slow Work):**
     - **Caching:** Hot read data (product catalog, user profile, feed) [Redis cache-aside](/track-07-caching/01-caching-fundamentals) te anen. 80–95% DB reads vanish hoye jabe.
     - **Read Replicas:** PostgreSQL e 2–3 ta [Read Replica](/track-05-database-internals-scaling/02-replication) add kore analytics ar read-heavy queries offload korun (replication lag tolerate korte pare emon reads).
     - **Connection Pooling:** App pod 20 ta hole protiti pod 20 connection khullei 400 connection — DB overwhelm hoy. Samne PgBouncer ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)) boshan.
     - **Async Queues:** Slow side-effects (email, push notification, webhook, thumbnail) [Message Queue](/track-08-async-messaging-streaming/01-async-processing-fundamentals) (SQS / RabbitMQ / Kafka) + separate background worker pool e pathan. API response 2,000ms theke 80ms e neme ashbe.

5. **Stage 4: 1,000,000 to 10,000,000+ Users (50,000+ QPS)**
   - **Trigger:** Primary DB er **write throughput** saturate hoye gese (read replicas write scale korte pare na!), single database 10+ TB hoye vacuum/index rebuild slow hoye jacche, global users high latency pacche (Dhaka theke US-East 240ms RTT), ar 60+ engineer ekta monolith e deploy collision korche.
   - **Evolution (Y-Axis + Z-Axis + Global):**
     - **Y-Axis Functional Split:** High-growth ba distinct-workload domain gulo (Auth, Search, Payments, Feed, Notifications) separate service + dedicated data store e split korun.
     - **Z-Axis Sharding:** Write-heavy massive tables (`orders`, `messages`, `events`) ke `user_id` ba `tenant_id` diye shard korun, ba horizontally scalable distributed DB (DynamoDB, Cassandra, CockroachDB, Citus) use korun.
     - **Multi-Region & Edge:** Global latency komate [Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery) deployment + GeoDNS routing.
     - **Overload Protection:** Autoscaling er shathe [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) ar rate limiting add korun jate traffic spike e cascading failure na hoy.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Modeling Amdahl's Law & USL in TypeScript

Capacity planning ba load testing er shomoy "aro 16 ta node add korle ki throughput double hobe?" — ei proshner uttor guess na kore USL diye calculate kora uchit. Nicher TypeScript utility ta `alpha` (contention) ar `beta` (coherency) diye cluster throughput, per-node efficiency, ar exact retrograde threshold `N_max` compute kore.

```ts
// usl-capacity-model.ts — Amdahl's Law and Universal Scalability Law (USL) analyzer.
// Run: npx tsx usl-capacity-model.ts

interface ScalabilityParams {
  /** Contention / serial fraction (0 <= alpha < 1), e.g., 0.05 = 5% serialized work. */
  alpha: number;
  /** Coherency / cross-node coordination penalty (beta >= 0), e.g., 0.002. */
  beta: number;
  /** Baseline throughput of a single node in requests per second (RPS). */
  singleNodeRps: number;
}

interface NodeProjection {
  nodes: number;
  amdahlSpeedup: number;
  uslSpeedup: number;
  projectedRps: number;
  efficiencyPct: number;
  retrograde: boolean;
}

const MIN_EFFICIENCY_WARNING_PCT = 35;

function validateParams(params: ScalabilityParams): void {
  if (params.alpha < 0 || params.alpha >= 1) {
    throw new Error(`alpha must be in [0, 1), received ${params.alpha}`);
  }
  if (params.beta < 0) {
    throw new Error(`beta must be >= 0, received ${params.beta}`);
  }
  if (params.singleNodeRps <= 0) {
    throw new Error(`singleNodeRps must be positive, received ${params.singleNodeRps}`);
  }
}

/** Computes Amdahl speedup: S(N) = 1 / (alpha + (1 - alpha) / N). */
function amdahlSpeedup(nodes: number, alpha: number): number {
  return 1 / (alpha + (1 - alpha) / nodes);
}

/** Computes USL relative capacity: C(N) = N / (1 + alpha*(N-1) + beta*N*(N-1)). */
function uslSpeedup(nodes: number, alpha: number, beta: number): number {
  const denominator = 1 + alpha * (nodes - 1) + beta * nodes * (nodes - 1);
  return nodes / denominator;
}

/** Returns exact integer peak node count before coherency causes retrograde scaling. */
function optimalNodeCount(alpha: number, beta: number): number | null {
  if (beta === 0) return null; // No coherency penalty -> asymptotic plateau, never drops
  const continuousPeak = Math.sqrt((1 - alpha) / beta);
  const low = Math.max(1, Math.floor(continuousPeak));
  const high = Math.max(1, Math.ceil(continuousPeak));
  return uslSpeedup(high, alpha, beta) >= uslSpeedup(low, alpha, beta) ? high : low;
}

function projectCluster(params: ScalabilityParams, nodeCounts: readonly number[]): NodeProjection[] {
  validateParams(params);
  let previousUsl = 0;

  return nodeCounts.map((nodes) => {
    if (!Number.isInteger(nodes) || nodes < 1) {
      throw new Error(`Node count must be a positive integer, received ${nodes}`);
    }
    const amdahl = amdahlSpeedup(nodes, params.alpha);
    const usl = uslSpeedup(nodes, params.alpha, params.beta);
    const efficiencyPct = (usl / nodes) * 100;
    const retrograde = previousUsl > 0 && usl < previousUsl;
    previousUsl = usl;

    return {
      nodes,
      amdahlSpeedup: Number(amdahl.toFixed(2)),
      uslSpeedup: Number(usl.toFixed(2)),
      projectedRps: Math.round(usl * params.singleNodeRps),
      efficiencyPct: Number(efficiencyPct.toFixed(1)),
      retrograde,
    };
  });
}

// Example: service with 5% DB lock serialization and 0.2% distributed cache invalidation cost
const serviceParams: ScalabilityParams = {
  alpha: 0.05,
  beta: 0.002,
  singleNodeRps: 1_200,
};

const peakNodes = optimalNodeCount(serviceParams.alpha, serviceParams.beta);
const projections = projectCluster(serviceParams, [1, 4, 8, 16, 22, 32, 64]);

console.log(`Peak throughput node count (N_max): ${peakNodes ?? 'unbounded'}`);
console.table(projections);

for (const row of projections) {
  if (row.retrograde) {
    console.warn(`[ALERT] ${row.nodes} nodes is RETROGRADE (${row.projectedRps} RPS). Reduce beta or shard state.`);
  } else if (row.efficiencyPct < MIN_EFFICIENCY_WARNING_PCT) {
    console.warn(`[WARN] ${row.nodes} nodes has low efficiency (${row.efficiencyPct}%). Check serial bottlenecks.`);
  }
}
// Output highlights:
// Peak throughput node count (N_max): 22
// 22 nodes -> ~8,877 RPS (uslSpeedup 7.40x, efficiency 33.6%)
// 32 nodes -> ~8,459 RPS (RETROGRADE — paying 45% more for LESS throughput!)
// 64 nodes -> ~6,271 RPS (worse than 8 nodes at 6,563 RPS!)
```

Ei chhoto script ta [Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing) er shomoy Goldmine: apni staging e 1, 2, 4, 8 node e benchmark kore `alpha` ar `beta` fit korlei bujhte parben 32 node e scale korle system survive korbe naki retrograde hoye collapse korbe.

### 4.2 Externalizing State: Turning a Stateful Service into a Stateless One

Nicher TypeScript module ta dekhay kivabe ekta non-scalable in-memory session implementation ke external Redis-backed stateless store e convert korte hoy — strict timeout, key namespacing, sliding TTL, ar structured error handling shoho.

```ts
// stateless-session-store.ts — Externalized session store enabling X-axis horizontal scaling.
// Assumes ioredis client configured with connection pooling and timeouts.

import { randomBytes } from 'node:crypto';
import type Redis from 'ioredis';

export interface UserSession {
  userId: string;
  tenantId: string;
  roles: readonly string[];
  issuedAtEpochMs: number;
}

const SESSION_KEY_PREFIX = 'sess:v1:';
const SESSION_TTL_SECONDS = 30 * 60; // 30 minutes sliding expiration
const SESSION_ID_BYTES = 32; // 256 bits of cryptographic entropy
const REDIS_OP_TIMEOUT_MS = 150;

export class StatelessSessionStore {
  constructor(private readonly redis: Redis) {}

  private buildKey(sessionId: string): string {
    return `${SESSION_KEY_PREFIX}${sessionId}`;
  }

  /** Wraps Redis calls with an explicit deadline so a slow cache never stalls app threads. */
  private async withTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`SessionStore timeout (${REDIS_OP_TIMEOUT_MS}ms) in ${label}`)), REDIS_OP_TIMEOUT_MS);
    });
    try {
      return await Promise.race([operation, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Creates a new session in shared Redis; any stateless API replica can now validate it. */
  async create(payload: Omit<UserSession, 'issuedAtEpochMs'>): Promise<string> {
    if (!payload.userId || !payload.tenantId) {
      throw new Error('userId and tenantId are required to create a session');
    }
    const sessionId = randomBytes(SESSION_ID_BYTES).toString('base64url');
    const session: UserSession = { ...payload, issuedAtEpochMs: Date.now() };

    await this.withTimeout(
      this.redis.set(this.buildKey(sessionId), JSON.stringify(session), 'EX', SESSION_TTL_SECONDS),
      'create',
    );
    return sessionId;
  }

  /** Reads and refreshes TTL atomically via GETEX (Redis 6.2+) to avoid an extra round-trip. */
  async getAndRefresh(sessionId: string): Promise<UserSession | null> {
    if (!sessionId || sessionId.length < 16) return null;

    const raw = await this.withTimeout(
      this.redis.getex(this.buildKey(sessionId), 'EX', SESSION_TTL_SECONDS),
      'getAndRefresh',
    );
    if (!raw) return null;

    try {
      return JSON.parse(raw) as UserSession;
    } catch (error) {
      // Corrupted payload: evict key and force clean re-authentication
      await this.redis.del(this.buildKey(sessionId)).catch(() => undefined);
      throw new Error(`Corrupted session payload for key prefix ${SESSION_KEY_PREFIX}: ${String(error)}`);
    }
  }

  /** Immediate logout across all API replicas simultaneously. */
  async revoke(sessionId: string): Promise<void> {
    if (!sessionId) return;
    await this.withTimeout(this.redis.del(this.buildKey(sessionId)), 'revoke');
  }
}
```

Ekhane duto production detail kheyal korun:
1. **`GETEX` command:** Read ar TTL refresh ekta single network round-trip e hoy (`GET` + `EXPIRE` alada call korle 2x Redis load hoy).
2. **Explicit 150ms timeout:** Redis slow hole jate apnar 50 ta stateless API pod shob thread hang kore cascade fail na kore. Ekhon apni Load Balancer theke sticky session completely bondho kore 2 theke 50 pod e zero-downtime autoscaling korte parben.

### 4.3 Production X-Axis Autoscaling with Kubernetes HPA & Safe Draining

Stateless service toiri korar por production e X-axis scaling automatically chalate hoy. Nicher Kubernetes manifest ta dekhay kivabe ekta stateless `checkout-api` ke safely 3 theke 30 replica te scale kora hoy — graceful shutdown (`preStop`), `PodDisruptionBudget`, ar HPA stabilization window shoho jate scale-up/scale-down flapping (thrashing) na hoy.

```yaml
# api-autoscale.yaml — Production stateless Deployment + HPA + PodDisruptionBudget
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-api
  namespace: commerce
spec:
  replicas: 3 # Minimum baseline; HPA manages live count between 3 and 30
  selector:
    matchLabels:
      app: checkout-api
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0 # Never reduce capacity during deploys
      maxSurge: 25%
  template:
    metadata:
      labels:
        app: checkout-api
    spec:
      terminationGracePeriodSeconds: 45
      containers:
        - name: api
          image: registry.example.com/commerce/checkout-api:2.14.0
          ports:
            - containerPort: 8080
          resources:
            requests:
              cpu: "500m"
              memory: "512Mi"
            limits:
              cpu: "1000m"
              memory: "1Gi"
          readinessProbe:
            httpGet:
              path: /healthz/ready
              port: 8080
            periodSeconds: 5
            failureThreshold: 2
          lifecycle:
            preStop:
              exec:
                # Allow load balancer / kube-proxy 10s to remove pod IP before closing sockets
                command: ["sh", "-c", "sleep 10"]
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: checkout-api-hpa
  namespace: commerce
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkout-api
  minReplicas: 3
  maxReplicas: 30
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65 # Leave 35% headroom for sudden spikes while new pods boot
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 30
      policies:
        - type: Percent
          value: 100 # Double pods quickly during traffic surges
          periodSeconds: 60
    scaleDown:
      stabilizationWindowSeconds: 300 # Wait 5m before removing pods to avoid thrashing
      policies:
        - type: Percent
          value: 15
          periodSeconds: 60
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: checkout-api-pdb
  namespace: commerce
spec:
  minAvailable: 2
  selector:
    matchLabels:
      app: checkout-api
```

Keno `averageUtilization: 65` (85% ba 90% na)? Karon notun pod image pull + JVM/Node warm-up + readiness check pass korte 20–60 second lage. Target 90% rakhle spike ashle notun pod ready howar agei existing pod 100% CPU te saturate hoye 503 return korbe. Ar `scaleDown.stabilizationWindowSeconds: 300` thakay traffic ektu komlei pod delete hoye abar 1 minute por boot hobe na ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)).

## 5. System Designer's Trade-offs

Protiti scaling strategy alada problem solve kore ar alada cost niye ashe. Niche major scaling approaches gulor head-to-head comparison:

| Strategy | Bottleneck Solved | Complexity | Cost Curve | Blast Radius / HA | Best Starting Point |
|---|---|---|---|---|---|
| Vertical Scaling (Scale-Up) | Single-node CPU, RAM, disk I/O | Very Low (no code change) | Non-linear (expensive at top end) | High (single node SPOF) | Stage 0–1 (up to ~10K users, single DB primary) |
| X-Axis Horizontal Cloning | Stateless compute, basic HA | Low–Medium (LB + external state) | Linear (pay per replica) | Low (1 of N pods fails safely) | Stage 2+ (all web/API/worker tiers) |
| Y-Axis Functional Decomposition | Team velocity, domain isolation, heterogeneous workloads | High (RPC, distributed tracing, versioning) | Medium–High (extra infra per service) | Isolated per service domain | Stage 3–4 (when team > 20–30 or workloads diverge sharply) |
| Z-Axis Data Partitioning (Sharding) | DB write throughput, multi-TB storage, index RAM fit | Very High (routing, resharding, no cross-shard JOIN) | Linear per shard (plus ops cost) | Isolated per shard (1/K users) | Stage 4 (only when vertical DB + cache + replicas are exhausted) |
| Shared-Nothing Architecture | Global locks, cache/disk contention (`alpha`, `beta`) | Medium–High (designing partition boundaries) | Predictable & linear | Node-local failure isolation | Default blueprint for any distributed tier |

### When to use Vertical Scaling vs Horizontal Scaling

- **Vertical Scaling use korun jokhon:** Early-stage product, chhoto team, single relational database jekhane strong ACID transactions ar complex JOIN dorkar, ba current box 16 vCPU te ache ar 64 vCPU te gele 18 masher runway pawa jay.
- **Horizontal Scaling (X-axis) use korun jokhon:** Zero-downtime deploy ar HA (multiple AZs) lagbe, traffic diurnal (din e 10x, raat e 1x — autoscale kore [cloud cost](/track-11-devops-cloud/09-cloud-cost-optimization) bachano jay), ba stateless compute single-node limit e pouchheche.
- **Y-axis / Z-axis use korun jokhon:** Proven measurement dekhacche single database write QPS/storage limit hit korche, ba org size er karone monolith deployment bottleneck hoye geche.

### When NOT to use Horizontal / Distributed Scaling (Y & Z Axes)

- **Under 5,000 QPS and under 1–2 TB data:** Ekta properly indexed PostgreSQL + Redis + PgBouncer easily eta handle kore; sharding ba 15 ta microservice ekhane net negative.
- **Strong cross-entity transactions everywhere:** Financial ledger jekhane arbitrary dui account er moddhe atomic transfer hoy — unnecessary sharding distributed transaction (2PC/Saga) er nightmare niye ashe.
- **No observability or DevOps maturity:** Monitoring, distributed tracing, ar automated CI/CD chhara Y/Z axis e gele outage debug korte ghontar por ghonta lagbe.

### Pros of Horizontal, Stateless, Shared-Nothing Scaling

- **Near-unbounded growth:** Hardware ceiling nai; commodity nodes add kore million-QPS scale kora jay.
- **Built-in high availability:** Ekta node ba ekta AZ down holeo baki nodes traffic carry kore.
- **Elastic cost efficiency:** Traffic komle scale-in kore idle hardware er taka bachano jay.
- **Incremental blast radius:** Sharded/decomposed system e ekta bug ba node crash shob user ke impact kore na.

### Cons and Hidden Costs

- **Distributed systems tax:** Network latency, retries, timeouts, partial failures, eventual consistency, ar harder debugging.
- **Coordination overhead (USL `beta`):** Bhul design e cross-node sync traffic throughput ke peak er por komiye dey.
- **Data gravity & resharding pain:** Z-axis shard key ekbar bhul select korle terabytes of live data re-partition kora weeks-long risky migration.
- **Operational overhead:** Load balancers, service discovery, connection poolers, schema coordination, ar distributed tracing maintain korte hoy.

### Alternatives to Building Custom Scaling Infrastructure

- **Managed auto-scaling databases (NewSQL / Serverless SQL / DynamoDB):** Nije Postgres sharding maintain na kore CockroachDB, TiDB, Spanner, Aurora, ba DynamoDB use korle Z-axis partitioning vendor handle kore ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).
- **Caching + CDN + Async offloading first:** Hardware scale korar age 80% load eliminate kora (cache hit rate 95%, CDN edge caching, query optimization) prai shobshomoy aro sosta ar faster.
- **Serverless compute (Lambda / Cloud Run):** Unpredictable bursty workloads er jonno zero-to-N horizontal scaling without managing nodes ([Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Hidden local state breaking horizontal autoscaling.**
  *Symptom:* Traffic barle HPA 4 pod theke 12 pod e scale kore, ar shathe shathe user ra random 401 logout error ba "uploaded file not found" error pay.
  *Root cause:* Auth session ba uploaded temp file container er local RAM/disk e rakha chilo, ar notun pod gulor kache ager pod er state nai.
  *Fix:* Shob session Redis e ba signed JWT te nin, uploads direct S3 te pathan, ar staging e load test er shomoy pod kill kore statelessness verify korun.

- **Scaling the app tier while starving the database (connection storm).**
  *Symptom:* Flash sale e API pods 5 theke 50 e autoscale holo, kintu throughput barar bodole puro site `FATAL: too many connections` diye down hoye gelo.
  *Root cause:* Protiti API pod 25 ta DB connection pool khuleche (`50 * 25 = 1,250` connections), ja PostgreSQL er `max_connections` ar CPU context-switching limit cross kore geche.
  *Fix:* App ar DB er majhe PgBouncer (transaction pooling) boshan, read cache add korun, ar `maxReplicas` set korar shomoy downstream DB connection budget hishab korun.

- **Hitting USL retrograde scalability (throwing nodes at a lock bottleneck).**
  *Symptom:* Cluster 16 node theke 48 node korar por total RPS 12,000 theke 7,500 e neme esheche, ar p99 latency 4x bere geche.
  *Root cause:* Shob node ekta shared hot row (jemon global counter ba flash-sale SKU inventory row) lock korche athoba distributed cache invalidation broadcast korche — `alpha` ar `beta` dominate korche.
  *Fix:* Hot key split korun (sharded counters / bucketed inventory), unnecessary cross-node sync remove korun, ar USL curve measure kore serial section eliminate korun.

- **Premature microservices and sharding (resume-driven scaling).**
  *Symptom:* 8 jon engineer er team 18 ta microservice ar 4 ta sharded DB chalacche; simple ekta checkout field add korte 6 ta repo te PR ar 2 soptaho lage.
  *Root cause:* 5,000 DAU te 10M DAU er Y-axis + Z-axis complexity adopt kora hoyeche.
  *Fix:* Modular monolith + single managed Postgres + Redis + X-axis stateless replicas diye shuru korun; real bottleneck metric dekhe tobei split korun.

- **Autoscaling too slowly for flash spikes.**
  *Symptom:* Push notification pathanor 30 second er moddhe traffic 15x hoy, ar HPA notun pod boot korar (90s) agei existing pods OOM crash kore — cascading retry storm shuru hoy.
  *Root cause:* Reactive CPU-based autoscaling cold-start time (image pull + container init + JIT warm-up) er theke traffic ramp-up faster.
  *Fix:* Predictable events (flash sales, marketing blasts) er age scheduled pre-warming korun, CPU target 60–65% e rakhun, container image chhoto korun, ar overload atkate [load shedding](/track-14-reliability-sre/03-load-shedding-backpressure) add korun.

- **Skewed shard key creating a hot partition ("celebrity problem").**
  *Symptom:* 16 ta database shard er moddhe 15 ta shard 15% CPU te, kintu Shard #7 100% CPU te melt down hoye jacche.
  *Root cause:* `tenant_id` ba `celebrity_user_id` diye naive sharding kora hoyeche, jekhane ekta enterprise tenant ba viral account total traffic er 40% generate kore.
  *Fix:* High-cardinality composite shard key use korun (e.g. `(tenant_id, random_bucket)`), hot tenant ke dedicated shard e isolate korun, ar hot reads aggressive caching diye absorb korun.

### 1-Minute Cheat Sheet

- **Scalability** = load barle proportional resources add kore latency/throughput SLO maintain kora; shudhu server barano na.
- **Scale-Up (Vertical)** first for databases: zero code change, modern single nodes handle 50K+ reads/sec — kintu hardware ceiling ar SPOF ache.
- **Scale-Out (Horizontal)** mandatory for app tiers: commodity nodes + Load Balancer = high availability + elastic cost.
- **Stateless compute is rule #1:** RAM/disk theke session, uploads, local cron shoriye Redis/S3/DB/Queue te nin; sticky sessions avoid korun.
- **AKF Scale Cube:** **X-axis** = stateless cloning (do first), **Y-axis** = functional/service split (do for org/domain isolation), **Z-axis** = data sharding (do last, for write/storage limits).
- **Amdahl's Law:** Even 5% serial work (`s = 0.05`) caps maximum speedup at `20x`, even with infinite servers — shrink the serial bottleneck first.
- **Universal Scalability Law (USL):** Contention (`alpha`) flattens throughput; coherency cross-talk (`beta`) causes **retrograde scaling** beyond `N_max = sqrt((1 - alpha) / beta)`.
- **Shared-Nothing Architecture:** Every node owns its CPU, RAM, and data slice with no shared mutable locks — minimizes both `alpha` and `beta`.
- **1 to 10M users evolution:** Single VM → Split App/DB → LB + Stateless + CDN + Redis → Read Replicas + Cache-Aside + Pooler + Queues → Y-axis Services + Z-axis Shards + Multi-Region.
- **Never autoscale compute blindly:** Always check downstream database connections, hot locks, and cold-start boot latency before raising `maxReplicas`.
