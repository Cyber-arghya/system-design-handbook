---
title: "Deep-Dive Questions & Trade-off Phrasebook"
description: "40 common system design follow-ups, trade-off phrasing patterns, 10x scale and node failure drills, and mid-interview mistake recovery."
---

# Deep-Dive Questions & Trade-off Phrasebook

> High-level boxes ar arrows sobai draw korte pare, kintu interview pass hoy last 15 minutes er deep-dive cross-questioning e — ei module apnake shekhabe kivabe sharp trade-off bolte hoy, 10x traffic ba node crash handle korte hoy, ar bhul korle gracefully recover korte hoy.

**Prerequisites:** [System Design Framework](/track-01-foundations/06-system-design-framework) · [How System Design Interviews Are Evaluated](/track-16-interview-prep/01-how-interviews-are-evaluated) · [Building Blocks Decision Guide](/track-16-interview-prep/03-building-blocks-decision-guide)

## 1. Core Intuition & Problem Statement

Beshirbhag mid-level ar senior candidate system design interview er prothom 20 minute bhalo kore — tara [System Design Framework](/track-01-foundations/06-system-design-framework) follow kore requirements clear kore, API likhe, ar ekta clean high-level architecture diagram draw kore. Kintu jeikhane candidate ra fail kore, sheta holo minutes 25 theke 40 er deep-dive round. Jokhon interviewer jiggesh kore, *"What happens if this Redis node dies?"* ba *"Traffic 10x hole kon component ta prothom break korbe?"*, tokhon unprepared candidate ra panic kore ba hand-waving shuru kore.

Eta ke ekta gari kenar sathe compare kora jay: showroom er brochure pore gari'r feature bola easy, kintu ekjon mechanic jokhon bonnet khule jiggesh kore *"120 km/h speed e radiator pipe fatle engine ki korbe?"*, tokhon apnar real mechanical understanding test hoy. System design interview teo interviewer apnar diagram er weak spot gulo poke kore dekhte chay apni real production trade-offs bujhen kina.

Ei preparation na thakle tin ta common failure pattern dekha jay:
- **Buzzword Dumping:** *"Amra Kafka ar Kubernetes lagay dibo"* — keno lagaben, latency ba complexity te ki cost ashbe, sheta bola hoy na.
- **Zero Quantification:** Bottleneck bolte na para — jemon *"DB slow hoye jabe"* bolar bodole *"single PostgreSQL primary 3,000 write IOPS e saturate hobe"* bolte na para.
- **Defensive Spiral:** Nijer design e ekta flaw dhora porle admit na kore argue kora, jar fole interview er baki 10 minute waste hoy.

Production engineering e kono "perfect" architecture nei; protita choice ekta trade-off. Interviewer chaan apni **explicitly** bolen apni ki gain korchen ar tar binimoye ki sacrifice korchen. Ei module e amra exact phrasing patterns, 40 ta most-asked follow-up questions with quantified answers, 10x scale o node-failure playbooks, ar mid-interview recovery scripts practice korbo.

## 2. Architecture & Visual Diagram

Deep-dive phase e interviewer er jekono follow-up question ke handle korar jonno ekta repeatable mental state machine thaka dorkar. Niche diagram e dekha jacche kivabe ekta follow-up question ashle 4-step response loop follow korte hoy, ar jodi nijeri design e kono bhul dhora pore, tahole kivabe recovery branch diye pivot korte hoy.

```mermaid
flowchart TD
    Q["Interviewer Follow-up Question"] --> C["1. Classify Axis: Scale, Failure, Consistency, or Cost"]
    C --> M{"Mistake Detected in Current Design?"}
    M -- "No" --> QN["2. Quantify Bottleneck (QPS, Memory, p99, IOPS)"]
    M -- "Yes" --> R["Acknowledge Gap Directly (No Defensiveness)"]
    R --> P["Propose Minimal Surgical Fix + State New Trade-off"]
    P --> V["Verify Downstream Impact"]
    QN --> F["3. Propose Targeted Mechanism (Shard, Cache, Quorum, Backpressure)"]
    F --> T["4. State Explicit Trade-off (Gain vs Cost + Mitigation)"]
    T --> V
    V --> Next["Ready for Next Drill"]
```

Ei flow ta mathay set thakle apni kokhono blank hoben na. Prothome question ta kon axis e porche (Scale, Failure, Consistency, naki Cost) sheta identify korun. Jodi apnar ager design e kono bhul thake (jemon apni idempotency key dite bhule gechen), tahole defensive na hoye direct recovery branch e jan: bhul ta acknowledge korun, surgical fix bolun, ar tar trade-off explain korun. Ar design thik thakle prothome current limit ta number diye quantify korun, tarpor fix bolun, ar sheshe explicit trade-off diye close korun.

## 3. Deep Dive & Working Mechanism

### 3.1 Trade-off Phrasing Patterns (The Senior Engineer Vocabulary)

Junior ar senior candidate er moddhe main difference holo tader sentence structure. Junior bole *"We should use Redis"*; senior bole *"We should introduce Redis look-aside caching to cut p99 read latency from 45ms to 3ms, accepting eventual consistency up to a 60-second TTL."* Niche 6 ta battle-tested phrasing pattern dewa holo:

1. **The Gain-vs-Cost Pattern:** *"By choosing `[Option A]` over `[Option B]`, we optimize for `[Primary Goal: e.g., sub-10ms p99 reads]` at the expense of `[Cost: e.g., 500ms stale reads]`. That is acceptable here because `[Business Reason: e.g., product catalog prices rarely change mid-checkout]`."*
2. **The Scale-Threshold Pivot Pattern:** *"At our initial 1,000 RPS, `[Simple Design: e.g., single PostgreSQL primary]` is sufficient and keeps operational complexity low. Once we cross `[Threshold: e.g., 10,000 write RPS or 2 TB storage]`, we will hit `[Bottleneck: e.g., connection pool saturation / disk IOPS]`, at which point we should pivot to `[Scaled Design: e.g., hash-based sharding]`."*
3. **The Failure-Blast-Radius Pattern:** *"If `[Component X]` goes down, the blast radius is `[Impact: e.g., writes fail for 15 seconds during leader election]`. To bound this, we add `[Mitigation: e.g., multi-AZ synchronous standby + client-side exponential backoff with jitter]`."*
4. **The Consistency-Budget Pattern:** *"Strict linearizability here costs `[Latency/Availability Penalty: e.g., 2x RTT cross-AZ quorum]`. Since `[Use Case: e.g., social feed likes]` tolerates a few seconds of staleness, we can use `[Relaxed Model: e.g., async replication + read-your-own-writes via session pinning]`."*
5. **The Build-vs-Buy / Complexity Pattern:** *"Instead of building a custom `[Complex Component: e.g., distributed lock manager]`, we can rely on `[Standard Primitive: e.g., Postgres advisory locks or Etcd leases]` to avoid split-brain edge cases until scale demands dedicated infrastructure."*
6. **The Backpressure-Protection Pattern:** *"Rather than letting `[Downstream Service]` collapse under a 10x burst, we should enforce `[Protection: e.g., token-bucket rate limiting + load shedding at 80% CPU]` so existing healthy traffic stays under our 200ms SLO."*

### 3.2 Handling "What If Traffic 10x?" (The 5-Layer Bottleneck Scan)

Jokhon interviewer bole *"Traffic hothat 10x bere gele ki hobe?"*, tokhon random component er kotha na bole **top-to-bottom 5-layer scan** korun. Dhoren baseline chilo 2,000 RPS, ar 10x mane 20,000 RPS:

1. **Layer 1 — Edge & DNS / Load Balancer:** 20,000 RPS e TLS termination CPU-bound hoye jete pare, ebong single NAT gateway ba L4/L7 LB ephemeral port limit (65,535 ports per IP) hit korte pare. Fix: Anycast DNS + horizontally scaled L7 load balancers + HTTP/2 connection multiplexing + CDN edge caching for static/cacheable GETs ([Load Balancing](/track-02-networking/06-load-balancing), [CDN and Edge](/track-02-networking/08-cdn-and-edge)).
2. **Layer 2 — Stateless Compute & Thread Pools:** Protita request jodi 50ms block kore, tahole 20,000 RPS handle korte `20,000 * 0.05 = 1,000` concurrent workers lagbe. Auto-scaling (HPA) scale-out korte 60–90 seconds ney — ei gap e queue backlog bere p99 latency 2s+ hoye jay. Fix: Pre-warmed buffer capacity (30% headroom) + [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) at 80% saturation.
3. **Layer 3 — Cache & Hot Keys:** 10x traffic e cache miss rate jodi 5% theke 15% hoy, DB te 30x beshi load pore! Plus ekta viral key (celebrity profile, flash sale item) single Redis shard er 100k ops/sec limit saturate kore dey. Fix: Request coalescing (singleflight) to prevent cache stampede + local in-process L1 cache (1–5s TTL) or key salting (`key#1..N`) for hot keys ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
4. **Layer 4 — Database & Connection Pools:** App servers scale hoye 100 pod hole, protita pod 20 connections rakhle 2,000 DB connections open hobe — PostgreSQL er memory ar context-switching crash korbe. Write 10x hole single primary disk IOPS (e.g. 16,000 IOPS limit) saturate hobe. Fix: PgBouncer transaction pooling ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)) + read replicas for reads + [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) for writes.
5. **Layer 5 — Async Queues & Downstream Dependencies:** Synchronous downstream calls 10x hole cascading timeout hoy. Fix: Decouple non-critical writes via [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) with partitioned consumer groups + circuit breakers ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

### 3.3 Handling "What If This Node Dies?" (Blast Radius & Recovery Protocol)

Interviewer jokhon ekta box e finger point kore bole *"What if this node dies?"*, tokhon ei 4-step protocol follow korun:

1. **Detect (Detection Time):** Health check interval ar timeout koto? Jemon 5s interval, 3 failures = 15s detection. Heartbeat miss hole false positive avoid korte quorum-based failure detection ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)) use hoy.
2. **Isolate & Failover (Mitigation):** Traffic kivabe route hobe? Stateless app pod hole LB health check fail kore 10–15s e traffic soray ney. Primary DB hole Patroni/Raft lease expire howar por sync standby promote hoy (RTO ~15–30s).
3. **Data Loss & Consistency Impact (RPO):** Sync replication thakle RPO = 0 (zero data loss), kintu write latency 1–2ms bere jay. Async replication thakle RPO = replication lag (e.g., 50–500ms of committed writes lost) — split-brain avoid korte fencing token ba epoch number dorkar ([Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
4. **Recovery & Backfill:** Dead node wapas ashle ki hobe? Cold Redis node wapas ashle cache miss storm hote pare — tai gradual warm-up ba consistent hashing virtual nodes ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) use korte hoy jate ek node er load ekta neighbor er upor na pore evenly distribute hoy.

### 3.4 Recovering From Mistakes Mid-Interview

Interview te bhul howa normal; senior engineers bhul korena emon na, tara druto self-correct kore. Niche 4 ta common mistake ar exact recovery scripts:

- **Scenario 1 — Wrong Estimation Math (e.g., QPS 10x off):**
  - *Recovery:* *"Wait — let me double-check that division. 100M requests per day divided by 86,400 seconds is roughly 1,150 RPS, not 11,500 RPS. With a 3x peak multiplier, peak is ~3,500 RPS. That actually simplifies our DB tier — a single primary with one read replica handles this comfortably instead of sharding upfront."*
- **Scenario 2 — Missed Single Point of Failure (SPOF):**
  - *Recovery:* *"Good catch — right now this single Redis instance is a SPOF. If it crashes, 100% of reads hit the DB and cause a stampede. To fix that, I will put Redis in cluster mode with a replica per shard across AZs, and add a singleflight request coalescer in the app layer."*
- **Scenario 3 — Over-Engineered Too Early:**
  - *Recovery:* *"Looking at our 500 write RPS requirement, introducing Kafka plus Cassandra here adds unnecessary operational overhead. Let me simplify this to PostgreSQL with an outbox table for async tasks, and keep sharding as a future evolution path if writes cross 10k RPS."*
- **Scenario 4 — Cornered on Consistency Choice:**
  - *Recovery:* *"Earlier I suggested eventual consistency for wallet balances, which risks double-spending under concurrent withdrawals. For the ledger table specifically, we must switch to serializable/pessimistic row locking or optimistic versioning (`WHERE version = old_version`), while keeping analytics eventual."*

### 3.5 The 40 Common Interviewer Follow-Ups (Grouped by Domain)

Niche 40 ta most-frequent interviewer follow-ups dewa holo — protita question er sathe crisp, quantified model answer ebong home module link ache.

#### Group A: Networking, APIs & Edge (Q1–Q8)

1. **Why HTTP/2 or HTTP/3 instead of HTTP/1.1 between client and gateway?**
   HTTP/1.1 head-of-line blocking er karone browser per-domain 6 ta TCP connection e limited thake. HTTP/2 single TCP connection e multiplexing dey, ar HTTP/3 (QUIC) packet loss holeo stream-level blocking bondho kore mobile networks e tail latency 20–30% komay.
2. **How do you prevent duplicate writes when clients retry on timeouts?**
   Client ke protita mutation e ekta UUID `Idempotency-Key` header pathate boli, ja server Redis/DB te 24h TTL shoho store kore ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)). Same key ashle duplicate execute na kore cached response return kori.
3. **Where should rate limiting live, and which algorithm do you pick?**
   Edge/API Gateway te Redis-backed Sliding Window Counter or Token Bucket use kori ([Rate Limiting](/track-03-api-design/06-rate-limiting)). Token bucket short legitimate bursts allow kore sustained abuse block kore, ar Redis Lua script atomicity guarantee dey (~1ms overhead).
4. **How do you handle a sudden thundering herd of client retries after a 5-second outage?**
   Exponential backoff with full jitter (`sleep = random(0, min(cap, base * 2^attempt))`) client side e enforce kori, ar server side e `Retry-After` header shoho circuit breaker open rakhi jate recovery er somoy traffic spike na hoy.
5. **L4 vs L7 Load Balancer — which one do you place at the edge?**
   Edge e L7 LB (e.g., Envoy/ALB) use kori TLS termination, path-based routing, ar rate limiting er jonno; ultra-high-throughput internal TCP/gRPC routing e L4 (e.g., NLB/IPVS) use kori karone packet inspect na kore kernel space e millions of PPS forward korte pare ([Load Balancing](/track-02-networking/06-load-balancing)).
6. **How do you push real-time updates to 1 million concurrent users?**
   Bidirectional chat/collaboration hole WebSockets (sticky L4 LB + Redis Pub/Sub fan-out); one-way live feed/ticker hole Server-Sent Events (SSE) HTTP/2 er upore, karon reconnection ar auth headers built-in thake.
7. **How do you secure internal service-to-service traffic?**
   Service mesh (e.g., Istio/Envoy) diye mTLS enforce kori jate zero-trust identity thake, ar short-lived SPIFFE certificates rotate hoy; latency overhead ~1–2ms per hop.
8. **How do you handle webhook delivery when a customer endpoint is slow or down?**
   Dedicated async worker pool + per-tenant queue isolation use kori jate ekta slow customer baki der block na kore, sathe 5s strict timeout, exponential backoff (up to 24h), ar Dead Letter Queue (DLQ) rakhbo.

#### Group B: Databases & Storage Internals (Q9–Q16)

9. **SQL vs NoSQL — why did you pick PostgreSQL/DynamoDB here?**
   ACID transactions, complex joins, ar evolving query patterns thakle PostgreSQL; predictable key-access patterns, single-digit ms latency at 100k+ write RPS, ar horizontal auto-sharding lagle DynamoDB/Cassandra ([Building Blocks Decision Guide](/track-16-interview-prep/03-building-blocks-decision-guide)).
10. **How do you choose a shard key to avoid hot partitions?**
    High-cardinality, evenly distributed key pick kori ja common query pattern e thake (e.g., `tenant_id` ba `hash(user_id)`). Timestamp ba monotonically increasing ID shard key korle sob write latest shard e giye hot spot banabe ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
11. **What happens during a cross-shard query or join?**
    Cross-shard scatter-gather queries latency 5–10x baray ar tail latency worst shard er upor depend kore. Tai hot path e cross-shard join avoid korte data denormalize kori ba read path er jonno Elasticsearch/secondary index maintain kori.
12. **How do you handle schema migrations on a 500M-row table without downtime?**
    Expand-and-contract pattern use kori: prothome nullable column add (`ADD COLUMN` instant metadata change), tarpor dual-write deploy, batch backfill in 10k-row chunks with sleep, ar sheshe `NOT VALID` constraint validate kore old column drop kori. `ALTER TABLE ... LOCK` avoid kori.
13. **Why did you pick B-Tree vs LSM-Tree storage engine?**
    Read-heavy workloads with point/range queries er jonno B-Tree (PostgreSQL) bhalo karon predictable read latency dey. Write-heavy append/ingest workloads (logs, time-series, Cassandra/RocksDB) er jonno LSM-Tree bhalo karon random write ke sequential memtable/SSTable flush e convert kore ([Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).
14. **How do you prevent connection pool exhaustion under microservice scale?**
    App pods ar PostgreSQL er majhe PgBouncer transaction pooling bosai. 200 app pods theke 2,000 logical connections ashleo DB te matro 50–100 active physical connections open thakbe ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
15. **How do you handle replication lag causing users to miss their own recent writes?**
    Read-your-own-writes consistency dite write er por 5–10s er jonno user er reads primary DB te pin kori (session cookie/Redis flag), othoba write er LSN/commit timestamp pass kore replica oi LSN e reach na kora porjonto wait kori ([Replication](/track-05-database-internals-scaling/02-replication)).
16. **How do you store and serve large binary files (images/videos) efficiently?**
    App server diye file stream na kore client ke short-lived S3 pre-signed URL dei jate upload/download direct Object Storage e hoy, ar reads er samne CDN bosai cache hit ratio 95%+ rakhi.

#### Group C: Caching & Consistency (Q17–Q24)

17. **Cache-aside vs Write-through — which one fits here and why?**
    Read-heavy general workloads e Cache-aside use kori karon only requested data cache e thake (memory efficient) ar Redis down hole DB fallback kora jay. Write-through use kori jokhon cache stale howa strictly unacceptable, kintu write latency 2x hoy ar unused data memory fill kore.
18. **How do you prevent a cache stampede (thundering herd) on a popular expired key?**
    Tin ta defense: (1) Singleflight / request coalescing jate ekta key er jonno 1,000 concurrent miss holeo matro 1 ta DB query jay; (2) Jittered TTL (`base + rand(0, 60s)`) jate keys eksathe expire na hoy; (3) Probabilistic early expiration.
19. **How do you handle cache penetration (queries for non-existent IDs)?**
    Empty/null results short TTL (e.g., 30–60s) diye cache kori, othoba Redis/app layer er samne Bloom Filter bosai (~1% false positive rate, 10 bits/key) jate non-existent keys DB te na pouchay ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
20. **What happens if a DB write succeeds but cache invalidation fails?**
    TTL upper bound rakhle eventual recovery hoy, kintu strictness lagle DB transaction er sathe Outbox/CDC (Debezium) use kore asynchronously cache delete kori, jate at-least-once invalidation guarantee thake.
21. **How do you solve the hot key problem in a Redis cluster?**
    Single Redis shard ~100k ops/sec handle kore. Ekta viral key 500k RPS pele: (a) App container memory te 1–3s L1 local cache rakhbo, othoba (b) Key ke `hot_key_0..9` e replicate kore client random suffix pick kore read korbe.
22. **When do you choose AP vs CP under CAP/PACELC?**
    Network partition er somoy financial ledger ba inventory reservation e CP (reject writes rather than double-sell); social feed, shopping cart, ba metrics ingestion e AP (accept writes, reconcile later via CRDTs or LWW) ([CAP and PACELC](/track-09-distributed-systems/02-cap-and-pacelc)).
23. **How do you prevent double-booking or overselling in flash sales?**
    Atomic conditional update (`UPDATE inventory SET stock = stock - 1 WHERE item_id = $1 AND stock > 0`), othoba Redis Lua script diye atomic `DECR` kore async order confirmation queue te pathai.
24. **How do you generate globally unique, time-sortable IDs without a single DB bottleneck?**
    64-bit Snowflake IDs (41 bits timestamp + 10 bits machine ID + 12 bits sequence) use kori — zero network coordination, per-node 4,096 IDs/ms throughput, ar B-Tree index e sequential insert er karone page splits kom hoy.

#### Group D: Async Messaging & Distributed Systems (Q25–Q32)

25. **Kafka vs RabbitMQ/SQS — why did you choose one over the other?**
    High-throughput event streaming, replayability (retention), ar multiple independent consumer groups lagle Kafka; complex per-message routing, priority queues, ba simple task queue with per-message ACK/DLQ lagle RabbitMQ/SQS.
26. **How do you guarantee atomic DB write + event publish (no dual-write bug)?**
    Transactional Outbox pattern use kori: business table ar `outbox` table e same local ACID transaction e write kori, tarpor Debezium CDC diye outbox tail kore Kafka te publish kori ([Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
27. **How do you maintain strict ordering in Kafka without killing throughput?**
    Entity ID (e.g., `order_id` ba `user_id`) ke partition key hishebe use kori — Kafka single partition er moddhe strict FIFO order guarantee dey, ar multiple partitions diye horizontal parallelism pawa jay ([Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).
28. **How do you handle a poison pill message that crashes consumers repeatedly?**
    Consumer e max retry count (e.g., 3 retries with backoff) rakhbo; tarpor fail korle message ta Dead Letter Topic (DLT) e move kore offset commit korbo jate partition head-of-line blocking na hoy.
29. **How do you coordinate a multi-service transaction without 2PC?**
    Saga pattern (orchestration-based for complex workflows, choreography for simple ones) use kori: protita step local transaction commit kore, ar kono step fail korle compensating transactions reverse order e run hoy ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).
30. **Why not use 2-Phase Commit (2PC) across microservices?**
    2PC blocking protocol — coordinator crash hole participating databases locks dhore bose thake, latency bere jay, ar availability drop kore. Modern microservices e Saga + Idempotency better scale kore.
31. **How do you implement a distributed lock safely?**
    Etcd/ZooKeeper lease ba Redis Redlock with fencing tokens use kori. Shudhu Redis `SET NX PX` use korle GC pause er karone lock expire hoye duita worker eksathe critical section e dhuke jete pare — tai storage layer e monotonic fencing token check kora mandatory ([Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
32. **How do you handle clock skew in distributed ordering?**
    Physical wall clocks (NTP) 10–100ms drift korte pare, tai ordering er jonno wall clock trust kori na. Causality track korte Lamport timestamps / Vector clocks, othoba Google Spanner er moto TrueTime bounded uncertainty intervals use kori.

#### Group E: Reliability, Observability & Multi-Region Scale (Q33–Q40)

33. **How do you protect your service if a downstream dependency slows down from 20ms to 5s?**
    Tight timeouts (e.g., 500ms) + Circuit Breaker (open after 50% failure rate over 10s window) + Bulkhead isolation (separate thread/connection pools per downstream) use kori jate ekta slow dependency puro service er threads exhaust na kore ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).
34. **What is your load shedding strategy when CPU hits 90%?**
    Request priority classify kori (e.g., checkout = P0, analytics/recommendations = P3). Load balancer ba middleware level e P3/P2 requests age drop kori `503 Service Unavailable` + `Retry-After` diye, ar LIFO queue/adaptive concurrency (CoDel) use kori jate stale queued requests process na hoy ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).
35. **How do you handle a multi-region active-active deployment?**
    DNS/Anycast latency-based routing diye user ke nearest region e pathai. Stateless compute sob region e active thake; data layer e user-home-region affinity (e.g., EU data stays in EU) othoba CRDTs/multi-region Raft (CockroachDB/Spanner) use kori cross-region RTT (80–150ms) manage korte.
36. **How do you design for zero-downtime deployments?**
    Rolling updates or Blue/Green with readiness probes + graceful shutdown (`SIGTERM` pele new connections reject kore in-flight requests 30s drain kore). Canary deployment e 5% traffic e error rate ar p99 check kore full rollout kori.
37. **Which metrics and alerts do you set up on day one?**
    Four Golden Signals (Latency p50/p95/p99, Traffic RPS, Errors 5xx rate, Saturation CPU/pool usage) track kori. Alerting korbo SLO burn-rate er upor (e.g., 2% error budget burned in 1 hour), raw CPU spike er upor na.
38. **How do you debug a sudden p99 latency spike when average latency is flat?**
    Distributed tracing (OpenTelemetry) diye slow traces filter kori to isolate kon span (GC pause, lock contention, cold cache miss, noisy neighbor shard) time niche, ar tail-based sampling enable kori jate slow/error traces drop na hoy.
39. **How do you estimate and control cloud costs at 10x scale?**
    Data transfer (cross-AZ egress \$0.01–\$0.02/GB) ar over-provisioned DB IOPS biggest cost drivers. Same-AZ routing preference (topology-aware routing), S3 lifecycle tiers (Intelligent-Tiering/Glacier), ar compute spot/reserved instances diye 30–50% cost komano jay.
40. **If you had 2 more weeks to harden this system for production, what would you add?**
    Automated chaos testing (fault injection on primary DB & Redis), load testing at 2x peak with k6, end-to-end DLQ replay tooling, ar automated runbooks linked to every high-severity SLO alert.

## 4. Practical Examples (Code / SQL / Config)

Interview prep ke measurable korar jonno shudhu pora jothesto na — timed drills ar structured evaluation lagbe. Niche tin ta concrete artifact dewa holo: ekta TypeScript deep-dive rubric evaluator, ekta JSON timed drill bank, ar ekta worked 10x calculation script.

### Example 1: TypeScript Deep-Dive Response Rubric Evaluator

Ei TypeScript module ta apnar mock interview answer ke 4 ta senior-level criteria te score kore (Bottleneck Quantification, Explicit Trade-off, Failure Mode Coverage, Pivot Clarity) ebong pass/fail threshold enforce kore.

```ts
// deep-dive-evaluator.ts — Evaluates interview follow-up answers against senior rubric
export type DrillAxis = 'SCALE_10X' | 'NODE_FAILURE' | 'CONSISTENCY' | 'MISTAKE_RECOVERY';

export interface DeepDiveAnswer {
  readonly questionId: string;
  readonly axis: DrillAxis;
  readonly durationSeconds: number;
  readonly quantifiedBottleneck: boolean; // Cited concrete QPS, IOPS, memory, or p99 numbers
  readonly statedExplicitTradeOff: boolean; // Stated both what is gained and what is sacrificed
  readonly addressedBlastRadius: boolean; // Covered detection, failover, RPO/RTO, or mitigation
  readonly usedConciseStructure: boolean; // Avoided buzzword dumping and stayed under 120s
}

export interface EvaluationResult {
  readonly score: number;
  readonly maxScore: number;
  readonly passed: boolean;
  readonly feedback: readonly string[];
}

const MAX_TARGET_DURATION_SEC = 120;
const PASSING_SCORE = 3;

export function evaluateDeepDiveAnswer(answer: DeepDiveAnswer): EvaluationResult {
  const feedback: string[] = [];
  let score = 0;

  if (answer.quantifiedBottleneck) {
    score += 1;
  } else {
    feedback.push('Missing numbers: quantify the exact limit (e.g., 16k IOPS, 65k ports, or p99 ms).');
  }

  if (answer.statedExplicitTradeOff) {
    score += 1;
  } else {
    feedback.push('Missing trade-off: explicitly state what you sacrifice for the chosen fix.');
  }

  if (answer.addressedBlastRadius) {
    score += 1;
  } else {
    feedback.push('Missing failure impact: state RPO/RTO, detection time, or downstream mitigation.');
  }

  if (answer.usedConciseStructure && answer.durationSeconds <= MAX_TARGET_DURATION_SEC) {
    score += 1;
  } else {
    feedback.push(`Time/clarity issue: keep answer under ${MAX_TARGET_DURATION_SEC}s without hand-waving.`);
  }

  return {
    score,
    maxScore: 4,
    passed: score >= PASSING_SCORE,
    feedback,
  };
}
```

Mock interview practice korar somoy apni jekono partner ba AI prompt er sathe ei rubric ta run korle bujhte parben apnar answer e exact kon dimension ta miss hocche (jemon numbers na bola ba trade-off skip kora).

### Example 2: JSON Timed Drill Bank & Scripts

Ei JSON structure ta 3 ta timed 90-second drill define kore (10x Traffic, Primary Node Crash, Mid-Interview Mistake Pivot) — protita drill e target threshold ar expected checkpoints dewa ache.

```json
{
  "drillVersion": "2026.1",
  "timeLimitSeconds": 90,
  "drills": [
    {
      "id": "drill-10x-flash-sale",
      "axis": "SCALE_10X",
      "prompt": "Baseline is 2,000 RPS. A flash sale pushes traffic to 20,000 RPS in 30 seconds. Walk me through what breaks first and how you stabilize it.",
      "expectedCheckpoints": [
        "App auto-scaling takes 60-90s so pre-warmed headroom + load shedding at 80% CPU is needed immediately",
        "DB connection pool saturates without PgBouncer transaction pooling",
        "Hot item key saturates single Redis shard (>100k ops/sec); mitigate with L1 local cache (1-2s TTL)",
        "Explicit trade-off: 1-2s stale stock count in L1 cache vs atomic DB check at final checkout"
      ]
    },
    {
      "id": "drill-node-die-primary-db",
      "axis": "NODE_FAILURE",
      "prompt": "Your primary PostgreSQL node just lost power mid-write. What happens to in-flight requests and committed data?",
      "expectedCheckpoints": [
        "Detection via Patroni/health checks takes 10-30s; in-flight writes time out and require idempotent client retries",
        "Async replication risks losing 50-500ms of committed writes (RPO > 0); sync standby gives RPO=0 at +1-2ms write RTT",
        "Fencing/STONITH prevents split-brain if the old primary comes back online"
      ]
    },
    {
      "id": "drill-mistake-recovery-spof",
      "axis": "MISTAKE_RECOVERY",
      "prompt": "You forgot to mention how your distributed lock handles a 15-second JVM GC pause. The interviewer points out two workers now hold the lock.",
      "expectedCheckpoints": [
        "Acknowledge the race condition immediately without arguing",
        "Add monotonic fencing token from lock service validated by the storage layer",
        "State trade-off: requires storage engine to support conditional version/token checks"
      ]
    }
  ]
}
```

Protidin 15 minute ei 3 ta JSON drill timer lagiye aloud practice korle apnar reflex sharp hoye jabe ebong interview pressure e stutter korben na.

### Example 3: Worked 10x Traffic Calculation & Spoken Pivot Script

Niche ekta complete worked calculation dekhano holo — baseline 2,000 RPS theke 20,000 RPS (10x) e gele kivabe math kore exact bottleneck bar korte hoy ebong interviewer ke bolte hoy.

```text
=== WORKED 10x CALCULATION (2,000 RPS -> 20,000 RPS) ===
Assumptions: 80% reads (16,000 RPS), 20% writes (4,000 RPS). Avg payload = 2 KB.

1. Network Bandwidth:
   20,000 RPS * 2 KB = 40,000 KB/s = ~40 MB/s = 320 Mbps (fits easily in 10 Gbps NIC).
   -> Conclusion: Network NIC is NOT the bottleneck.

2. Compute & Connections:
   Avg handler latency = 40 ms -> Concurrent requests = 20,000 * 0.04s = 800.
   At 25 concurrent reqs/pod -> Need 32 pods (up from 4 pods).
   If each pod opens 20 DB connections -> 32 * 20 = 640 connections.
   -> Bottleneck #1: PostgreSQL default max_connections (100-200) exhausts.
   -> Fix: Add PgBouncer in transaction mode (640 app conns -> 50 DB conns).

3. Cache & Database Read/Write Load:
   Cache hit ratio = 90% -> 1,600 read misses/sec hit DB + 4,000 writes/sec = 5,600 DB QPS.
   Single Postgres primary SSD limit ~ 5,000-10,000 write IOPS (with WAL + indexes).
   -> Bottleneck #2: Primary DB approaches write IOPS saturation; any cache dip (90% -> 70%)
      pushes reads to 4,800 QPS + 4,000 writes = 8,800 QPS and crashes primary.
   -> Fix: Add 2 read replicas for misses + shard writes by user_id if writes > 8k QPS.

=== SPOKEN PIVOT SCRIPT (60 SECONDS) ===
"At 20,000 RPS, network bandwidth is only 320 Mbps so the NIC is fine. However, scaling
from 4 to 32 app pods opens 640 DB connections, which saturates Postgres. I will put
PgBouncer in transaction mode to multiplex that down to 50 physical connections. Second,
with 4,000 write RPS plus 1,600 cache misses, a single primary sits near its IOPS ceiling.
I will offload read misses to two read replicas, accepting ~50ms replication lag on
non-critical reads, and prepare hash-sharding on user_id as our next step past 8k writes."
```

Ei script ta dekhay je math simple rakhleo (just multiplication and division) apnar answer 10x beshi credible shonay, karon apni exact kon layer break korbe ar kon layer safe ache sheta prove korchen.

## 5. System Designer's Trade-offs

Deep-dive phase e interviewer jokhon solution er alternative jiggesh kore, tokhon niche dewa comparison matrix ta quick reference hishebe kaj kore:

| Deep-Dive Pivot | Primary Gain | Primary Cost | Best Trigger Threshold | Concrete Alternative |
|---|---|---|---|---|
| **PgBouncer Transaction Pooling** | Cuts DB connections 10x (640 to 50) | Breaks session-level prepared statements / temp tables | `> 100` active app connections | Application-side bounded pool + read replicas |
| **L1 In-Process Cache (1–5s TTL)** | Survives 500k+ RPS hot keys with 0 network hop | Stale reads up to TTL; extra pod RAM | `> 50k` ops/sec on a single Redis key | Key salting (`key#0..9`) across Redis shards |
| **Sync Replication (Standby)** | Zero data loss (`RPO = 0`) on primary crash | `+1-2ms` write latency; stalls if standby lags | Financial ledgers, auth credentials | Async replication + client idempotency / WAL archive |
| **Hash-Based DB Sharding** | Linear write scaling past single-node IOPS | Cross-shard joins fail; painful resharding | `> 8k-10k` write IOPS or `> 2 TB` hot data | Vertical scale + read replicas + table partitioning |
| **Orchestrated Saga (vs 2PC)** | High availability; no distributed DB locks | Eventual consistency; requires compensating logic | Multi-service workflows (order + payment) | Single-DB ACID monolith until scale demands split |

**When to use explicit trade-off phrasing & structured deep-dives:**
- Protita architecture decision e (DB choice, replication mode, caching strategy) jokhon interviewer "why?" jiggesh kore.
- Jokhon scale 10x barano hoy ba failure injection (node crash, network partition) test kora hoy.

**When NOT to use heavy distributed pivots:**
- Prothom 15 minute e jokhon baseline requirements 1,000 RPS er niche — age sharding ba multi-region active-active propose korle over-engineering signal jay.
- Jokhon interviewer simple consistency rule expect kore, tokhon unnecessary CRDTs ba consensus protocols tene ana.

**Pros:**
- Interviewer er sathe collaborative senior-to-senior conversation create kore.
- Buzzword-free, quantified answers evaluation rubric er sob axis cover kore.
- Bhul dhora porle panic na kore structured recovery path dey.

**Cons:**
- Protita choice er downside openly bolte hoy, tai half-baked idea hide kora jay na.
- Baseline estimation math accurate na hole downstream numbers inconsistent hoye jete pare.

**Alternatives:**
- **Checklist-First Approach:** Pre-memorized checklist (LB, Cache, DB, Queue) diye answer dewa — eta simple problems e kaj kore kintu dynamic 10x/failure follow-ups e fail kore.
- **Component-Centric Deep Dive:** Shudhu ekta favorite component (e.g., Kafka) niye 15 minute kotha bola — eta bottleneck missed korle negative signal dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Interview te ar real production e candidate ra niche dewa 5 ta common trap e pore:

1. **Pitfall 1: "We Will Just Add a Cache" Without Invalidation or Stampede Defense**
   - **Symptom:** Interviewer jiggesh kore *"What if the cached item updates or expires under 20k RPS?"*, ar candidate chup hoye jay.
   - **Root cause:** Shudhu happy-path cache hit chinta kora, write invalidation ar concurrent miss amplification ignore kora.
   - **Fix:** Sob somoy cache propose korar sathe TTL + invalidation strategy (outbox/CDC or write-through) ebong singleflight request coalescing mention korun.

2. **Pitfall 2: Ignoring Connection Pool Saturation During App Auto-Scaling**
   - **Symptom:** App pods 4 theke 40 e scale hoy, kintu overall error rate 0% theke 80% e jump kore (`FATAL: too many clients already`).
   - **Root cause:** Protita pod nijer local DB pool open kore, jar sum PostgreSQL er `max_connections` (usually 100–200) cross kore.
   - **Fix:** Stateless app tier ar relational DB er majhe PgBouncer (transaction pooling) othoba RDS Proxy mandatory hishebe add korun.

3. **Pitfall 3: Treating Async Replication as Zero Data Loss**
   - **Symptom:** Primary DB crash korar por candidate bole *"Standby promote korbo, zero data loss hobe."*
   - **Root cause:** Async replication e committed writes standby te pouchate 50–500ms lag thake — primary morle oi window er data haray (`RPO > 0`).
   - **Fix:** Explicitly differentiate korun: `RPO = 0` lagle synchronous replication (with `+1-2ms` write latency cost), ar async hole acceptable data-loss window state korun.

4. **Pitfall 4: Defending a Flawed Choice Instead of Pivoting**
   - **Symptom:** Interviewer ekta genuine bottleneck point out korar por candidate 5 minute argue kore prove korte chay design thik ache.
   - **Root cause:** Interviewer er hint ke attack hishebe neya, collaboration hishebe na.
   - **Fix:** Rule of thumb: interviewer kono flaw dekhale 3 seconds er moddhe acknowledge korun (*"Good catch, that creates a single point of failure"*), ar 10 seconds e surgical fix + trade-off bolun.

5. **Pitfall 5: Proposing Cross-Region Active-Active Without Solving Write Conflicts**
   - **Symptom:** Candidate global low latency er jonno 3 ta region e active-active DB draw kore, kintu same user dui region e write korle ki hobe bolte pare na.
   - **Root cause:** Multi-region compute easy, kintu multi-region mutable state physics (speed-of-light RTT 80–150ms) ar conflict resolution ignore kora.
   - **Fix:** Home-region affinity (user writes routed to home region) use korun, othoba explicitly conflict resolution (CRDTs / LWW / multi-region consensus) ar tar latency cost mention korun.

### 1-Minute Cheat Sheet

- **4-Step Follow-Up Loop:** Classify Axis (Scale/Failure/Consistency/Cost) -> Quantify Bottleneck -> Propose Targeted Fix -> State Explicit Trade-off.
- **Gain-vs-Cost Formula:** *"Choosing X over Y optimizes for A at the cost of B, which is acceptable because C."*
- **10x Traffic 5-Layer Scan:** Edge/Ports -> Compute/HPA lag -> Cache/Hot Keys -> DB Connections/IOPS -> Async Queues/Backpressure.
- **Node Failure 4-Step Protocol:** Detection time (10–30s) -> Failover/Isolation -> Data loss (`RPO` vs `RTO`) -> Cold-start recovery.
- **Mistake Recovery Rule:** Never argue with the interviewer; acknowledge in 3 seconds, state the surgical fix, and name the new trade-off.
- **Hot Key Numbers:** Single Redis shard caps around ~100k ops/sec; defend with L1 local cache (1–3s TTL) or key salting.
- **DB Scaling Thresholds:** Single PostgreSQL primary handles ~5k–10k write IOPS; add PgBouncer above 100 app connections, shard past 10k write RPS or 2 TB hot data.
- **Zero-Loss vs Speed:** Sync replication = `RPO 0` + higher write latency; Async replication = fast writes + `RPO > 0` during sudden primary loss.
- **Atomic Event Publishing:** Never dual-write app DB + Kafka; use Transactional Outbox + CDC (Debezium).
- **Resilience Triad:** Tight timeouts + Circuit Breaker + Load Shedding (drop P3 traffic at 80% CPU so P0 checkout survives).
