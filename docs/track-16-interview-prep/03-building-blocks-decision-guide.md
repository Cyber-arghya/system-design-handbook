---
title: "Building Blocks Decision Guide"
description: "Map interview requirements to databases, caches, queues, search, CDNs, and object stores with memorized numbers and whiteboard justifications."
---

# Building Blocks Decision Guide

> Interview whiteboard e "buzzword bingo" na khele kivabe prottek requirement ke thik building block e map korben, memorized numbers diye size korben, ar protita box logic diye justify korben — ei module tar complete playbook.

**Prerequisites:** [System Design Framework](/track-01-foundations/06-system-design-framework) · [Requirements & Estimation Drills](/track-16-interview-prep/02-requirements-estimation-drills)

## 1. Core Intuition & Problem Statement

System design interview te shobcheye common failure mode holo **unjustified complexity**. Ekjon candidate prompt shonar 3 minute er moddhei whiteboard e API Gateway, Kafka, Cassandra, Elasticsearch, ar Redis ekshathe draw kore dey — kintu interviewer jokhon jiggesh kore, *"Ekhane Kafka keno, SQS ba Postgres job table keno noy?"* tokhon candidate ar answer dite pare na.

Eke ekta commercial kitchen setup er shathe compare korte paren. Apni jodi ekta neighborhood coffee shop khulen, tahole apnar industrial blast chiller ba 20-liter sous-vide tank lagbe na — ekta espresso machine ar refrigerator ei enough. Kintu apni jodi 5,000 meal/hour caterer banan, tokhon walk-in freezer ar conveyor oven chara kitchen jam hoye jabe. System design interview teo apnar kaj holo requirement dekhe **minimum viable building blocks** select kora, ar protita box er jonno ekta concrete trigger dekhano.

Ei decision guide chara 3 ta jinish break kore:
1. **Over-engineering:** 15 minute waste hoy Kafka ar Cassandra explain korte, jekhane single PostgreSQL primary + read replica 5,000 QPS easily handle korto.
2. **Under-engineering:** 50 MB user video blob PostgreSQL `BYTEA` column e rakha, ba `LIKE '%keyword%'` diye 100M product rows search kora.
3. **Weak justification:** Box draw korar por interviewer er "Why?" question e vague answer dewa ("for scalability" ba "for performance"), jar fole Senior/Staff bar miss hoy.

[System Design Framework](/track-01-foundations/06-system-design-framework) apnake 45-minute interview er time-boxing ar 4-step structure dey. Ei module shei framework er Step 2 (High-Level Design) ar Step 3 (Deep Dive) ke operationalize kore — jate apni 90 second e default skeleton draw kore, requirement onujayi thik building block plug in korte paren.

## 2. Architecture & Visual Diagram

Interview te prottek problem er jonno zero theke chinta korar dorkar nei. 80% backend system design problem (URL shortener, Twitter feed, e-commerce, ride-sharing, notification service) ekta **7-box default skeleton** theke shuru hoy. Apni shurute core path draw korben, tarpor non-functional requirements onujayi specialized blocks activate korben.

```mermaid
flowchart TD
    Client["Client (Web / Mobile)"] --> CDN["CDN & Edge Cache"]
    CDN --> LB["Load Balancer + API Gateway"]
    LB --> App["Stateless App Servers"]

    App --> Cache["Distributed Cache (Redis)"]
    App --> PrimaryDB["Primary Database (SQL / NoSQL)"]
    PrimaryDB --> Replica["Read Replicas"]

    App --> Queue["Message Queue / Event Bus"]
    Queue --> Workers["Async Workers"]
    Workers --> Search["Search Index (Elasticsearch)"]
    Workers --> PrimaryDB

    Client -.->|"Presigned URL Upload"| Blob["Object Storage (S3)"]
    CDN -.->|"Static & Media Pull"| Blob
```

Ei diagram e solid arrow gulo synchronous request path ar dotted arrow gulo direct media/blob path dekhay:
- **Edge & Ingress:** `Client` static assets ar public media pull kore `CDN` theke; dynamic API traffic `Load Balancer + API Gateway` diye TLS termination, routing, ar rate limiting pass kore `Stateless App Servers` e jay.
- **Hot & Cold Storage:** App servers age `Distributed Cache (Redis)` check kore; miss hole `Primary Database` (writes) ba `Read Replicas` (reads) query kore.
- **Async & Specialized:** Slow ba spike-prone kaj (email, fan-out, search indexing) `Message Queue / Event Bus` e push hoy, jeta `Async Workers` consume kore `Search Index` ba DB update kore. Boro binary files app server er bhetor diye na giye presigned URL diye direct `Object Storage (S3)` e jay.

Kintu kon requirement ashle kon specialized box add korben? Nicher decision flow ta follow korun:

```mermaid
flowchart LR
    Req["System Requirement"] --> Q1{"Read:Write > 10:1<br/>or p99 < 10ms?"}
    Q1 -->|Yes| AddCache["Add Redis Cache"]
    Req --> Q2{"Payload > 100 KB<br/>or Media Files?"}
    Q2 -->|Yes| AddS3["Add S3 + CDN"]
    Req --> Q3{"Full-Text / Fuzzy<br/>or Faceted Search?"}
    Q3 -->|Yes| AddES["Add Elasticsearch"]
    Req --> Q4{"Burst Traffic or<br/>Task > 200ms?"}
    Q4 -->|Yes| AddQ["Add SQS or Kafka"]
    Req --> Q5{"Strict ACID & Joins<br/>or High Write Scale?"}
    Q5 -->|ACID| AddSQL["PostgreSQL"]
    Q5 -->|Massive Writes| AddNoSQL["DynamoDB / Cassandra"]
```

## 3. Deep Dive & Working Mechanism

### 3.1 Requirement-to-Component Mapping Matrix

Interview te requirement shonar shathe shathe ei 6 ta axis e decision nin. Protita component er pichone specific mechanical reason ache:

1. **Database Type Selection (RDBMS vs NoSQL)**
   - **PostgreSQL (RDBMS):** Default choice jokhon data relational, ACID transactions dorkar (payments, bookings, inventory), ba flexible ad-hoc queries lagbe. Single tuned primary node 5,000–15,000 writes/sec ar read replicas diye 50,000+ reads/sec handle korte pare.
   - **Key-Value / Wide-Column (DynamoDB, Cassandra):** Choose korun jokhon write throughput 50,000+ writes/sec cross kore, access pattern fixed (`user_id` ba `device_id` diye lookup), ar multi-table joins dorkar nei. [NoSQL Landscape](/track-06-nosql-specialized-stores/01-nosql-landscape) e ei trade-off detail e ache.
   - **Document Store (MongoDB):** Jokhon schema rapidly evolve kore (catalog items with heterogeneous attributes) ar nested JSON document ekshathe fetch korte hoy.
   - **Specialized Stores:** Time-series metrics er jonno TimescaleDB/InfluxDB, social/fraud relationship traversal er jonno Neo4j, ar AI semantic similarity search er jonno pgvector ba Qdrant.

2. **Cache (Redis vs Memcached vs CDN)**
   - **Trigger:** Read-heavy workload (`> 10:1` read-to-write ratio), p99 latency target `< 10 ms`, ba hot-key skew (ekta celebrity post 100k QPS pacche).
   - **Mechanism:** In-memory hash table RAM theke sub-millisecond (`0.3–1 ms`) response dey, jekhane disk-backed DB index lookup 5–20 ms ney. [Caching Strategies](/track-07-caching/02-caching-strategies) onujayi default holo Cache-Aside (Lazy Loading).
   - **Bonus use cases:** Distributed rate limiter (sliding window), session store, leaderboard (Redis Sorted Sets), ar short-lived distributed locks.

3. **Message Queue vs Event Stream (SQS/RabbitMQ vs Kafka)**
   - **Trigger:** Synchronous request 200 ms er beshi block hocche (video transcoding, PDF generation, email), traffic burst 10x spike kore, ba ekta event multiple independent services ke notify korte hobe.
   - **Queue (SQS / RabbitMQ):** Point-to-point work distribution. Protita message ekjon worker process kore delete kore dey. Retries ar Dead-Letter Queue (DLQ) built-in. Detail: [Message Queues](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs).
   - **Event Log (Kafka):** Append-only partitioned log with retention (7–30 days). Multiple consumer groups eki event alada speed e read korte pare (billing, analytics, search indexer), ar replay kora jay. Detail: [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive).

4. **Search Engine (Elasticsearch / OpenSearch)**
   - **Trigger:** Typo-tolerant full-text search, autocomplete/prefix matching, multi-attribute faceted filtering (price range + brand + rating), ba relevance ranking (BM25).
   - **Why DB fails:** SQL `LIKE '%term%'` B-Tree index use korte pare na ar full table scan kore. Search engine **inverted index** maintain kore jekhane token theke document ID list O(1) e pawa jay. Detail: [Search Engines](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch).
   - **Rule:** Elasticsearch kokhono Source of Truth noy; primary DB theke CDC/Kafka diye async sync korun.

5. **Blob / Object Storage (Amazon S3 / GCS)**
   - **Trigger:** Binary payload `> 100 KB` (images, videos, audio, invoices, ML artifacts) ba petabyte-scale cheap cold storage (`~$0.023/GB/month`).
   - **Mechanism:** App server ke byte proxy banaben na. Client ke short-lived **Presigned URL** din jate client direct S3 te upload kore, ar S3 event notification diye async metadata save korun. Detail: [Object Storage](/track-06-nosql-specialized-stores/08-object-storage-s3).

6. **CDN & Edge Network (Cloudflare / CloudFront)**
   - **Trigger:** Global user base, static assets (JS/CSS/images/video segments), ba unauthenticated cacheable API reads.
   - **Mechanism:** Edge PoP (Point of Presence) user theke 10–30 ms RTT te thake, jekhane origin server 150–300 ms dure hote pare. Origin shield enable korle 90%+ traffic origin e pouchay na. Detail: [CDN and Edge](/track-02-networking/08-cdn-and-edge).

### 3.2 Numbers Every Candidate Must Memorize (2025+ Baseline)

[Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er math druto korar jonno interview te ei concrete numbers gulo mukhosto rakhun:

| Metric / Resource | Baseline Number (2025+) | Interview Use Case |
|---|---|---|
| **L1 / RAM Read** | `~1 ns` / `~100 ns` | Why in-memory structures beat disk |
| **Redis Network Round-Trip (Same AZ)** | `0.5 – 1.5 ms` | Cache hit latency budget |
| **NVMe SSD Random Read (4 KB)** | `~0.1 ms` (100 µs) | Local DB page read |
| **PostgreSQL Indexed Query (p95)** | `2 – 10 ms` | Uncached DB read budget |
| **Cross-Region RTT (US-East ↔ EU-West)** | `70 – 90 ms` | Why multi-region needs CDN / local replicas |
| **Cross-Continent RTT (US ↔ Asia)** | `180 – 250 ms` | Global latency motivation |
| **Single PostgreSQL Node (Tuned)** | `5k–15k` writes/s, `30k–50k` reads/s | When NOT to shard |
| **Single Redis Node** | `~100,000` ops/sec (pipelined higher) | Hot-key / shard threshold |
| **Single Kafka Partition** | `~10–50 MB/s` (10k–50k msgs/s) | Partition count math |
| **Standard 10 Gbps Server NIC** | `~1.25 GB/s` theoretical (`~1 GB/s` usable) | Bandwidth bottleneck check |
| **Availability 99.9% ("Three Nines")** | `8.76 hours/year` downtime | Standard SaaS SLA |
| **Availability 99.99% ("Four Nines")** | `52.6 minutes/year` downtime | Payments / core infra SLA |
| **Time Shortcuts** | `1 day = 86,400s ≈ 10^5s`, `1 month ≈ 2.5 × 10^6s` | QPS ↔ Daily active math |

### 3.3 The Default Architecture Skeleton & Box-by-Box Whiteboard Justification

Interview er Step 2 te whiteboard e box gulo draw korar shomoy ei **3-step verbal discipline** follow korun:
1. **State the trigger:** *"Our estimation shows 80k read QPS with 95% repeated reads..."*
2. **Place the box:** *"...so I am adding a Redis Cluster in front of PostgreSQL..."*
3. **State the failure mode prevented:** *"...otherwise the database connection pool saturates and p99 jumps from 15 ms to 2 seconds."*

Protita box er ready-to-speak whiteboard justification:
- **CDN:** *"Static media and cacheable public responses go through a CDN to cut cross-continent RTT from ~200 ms to ~20 ms and absorb 90% of origin egress."*
- **Load Balancer & API Gateway:** *"An L7 Load Balancer distributes traffic across stateless app instances, while the API Gateway handles TLS termination, auth, and token-bucket rate limiting at the edge."* (See [Load Balancing](/track-02-networking/06-load-balancing) and [Rate Limiting](/track-03-api-design/06-rate-limiting)).
- **Stateless App Tier:** *"Keeping application servers stateless lets us auto-scale horizontally behind the LB and survive single-node crashes with zero session loss."*
- **Primary DB + Read Replicas:** *"PostgreSQL gives us ACID guarantees for core state; adding asynchronous read replicas offloads read-heavy queries as long as the feature tolerates 50–200 ms of replication lag."*
- **Redis Cache:** *"A cache-aside Redis layer absorbs hot-key reads at ~1 ms latency, protecting DB CPU and IOPS."*
- **Message Queue / Kafka:** *"Decoupling non-critical side effects into a queue keeps our P99 API latency under 100 ms and smooths out 10x traffic spikes via backpressure."*
- **Object Store (S3):** *"Storing binaries in S3 via presigned URLs keeps our database lean and prevents app servers from wasting memory buffering multi-megabyte uploads."*

## 4. Practical Examples (Code / SQL / Config)

<DatabasePickerWizard />

Interview prep ke concrete korar jonno ekhane 3 ta structured artifact dewa holo: ekta TypeScript decision engine jeta requirements input niye component justify kore, ekta JSON whiteboard rubric, ar ekta 5-minute timed drill script.

### 4.1 TypeScript Component Decision & Sizing Engine

Ei production-style TypeScript module ta apnar interview mental model ke codify kore. Apni jokhon practice korben, tokhon requirements pass kore dekhte parben kon threshold cross korle kon building block trigger hoy ar tar capacity math ki.

```ts
// decision-engine.ts — Deterministic System Design Building Block Advisor

export interface SystemRequirements {
  readonly readQps: number;
  readonly writeQps: number;
  readonly readWriteRatio: number;
  readonly p99LatencyTargetMs: number;
  readonly needsStrictAcid: boolean;
  readonly maxPayloadKb: number;
  readonly needsFullTextSearch: boolean;
  readonly globalUserBase: boolean;
  readonly asyncSpikeFactor: number;
}

export interface ComponentRecommendation {
  readonly component: string;
  readonly selectedTech: string;
  readonly justification: string;
  readonly estimatedUnits: string;
}

// Memorized 2025+ single-node capacity baselines
const POSTGRES_MAX_WRITE_QPS = 10_000;
const POSTGRES_MAX_READ_QPS = 40_000;
const REDIS_SINGLE_NODE_QPS = 80_000;
const BLOB_THRESHOLD_KB = 100;
const HIGH_READ_RATIO = 10;
const STRICT_CACHE_LATENCY_MS = 15;

export function recommendBuildingBlocks(
  req: SystemRequirements
): ComponentRecommendation[] {
  if (req.readQps < 0 || req.writeQps < 0) {
    throw new Error("QPS values must be non-negative");
  }

  const recommendations: ComponentRecommendation[] = [];

  // 1. Primary Database Selection
  if (req.needsStrictAcid && req.writeQps <= POSTGRES_MAX_WRITE_QPS) {
    const replicas = Math.max(1, Math.ceil(req.readQps / POSTGRES_MAX_READ_QPS));
    recommendations.push({
      component: "Primary Database",
      selectedTech: "PostgreSQL (Primary + Read Replicas)",
      justification:
        "Strict ACID required and write QPS fits comfortably on a single tuned primary.",
      estimatedUnits: `1 primary + ${replicas} read replica(s)`,
    });
  } else if (req.writeQps > POSTGRES_MAX_WRITE_QPS) {
    recommendations.push({
      component: "Primary Database",
      selectedTech: "Cassandra / DynamoDB (Partitioned NoSQL)",
      justification: `Write QPS (${req.writeQps}/s) exceeds single-node RDBMS ceiling (${POSTGRES_MAX_WRITE_QPS}/s).`,
      estimatedUnits: `${Math.ceil(req.writeQps / 15_000)} storage shards (RF=3)`,
    });
  } else {
    recommendations.push({
      component: "Primary Database",
      selectedTech: "PostgreSQL (Default Relational)",
      justification:
        "Balanced read/write load; relational schema preserves flexibility for future queries.",
      estimatedUnits: "1 primary + 1 standby replica",
    });
  }

  // 2. Caching Layer Trigger
  if (
    req.readWriteRatio >= HIGH_READ_RATIO ||
    req.p99LatencyTargetMs <= STRICT_CACHE_LATENCY_MS
  ) {
    const redisShards = Math.max(1, Math.ceil(req.readQps / REDIS_SINGLE_NODE_QPS));
    recommendations.push({
      component: "Distributed Cache",
      selectedTech: "Redis Cluster (Cache-Aside)",
      justification: `Read:Write ratio (${req.readWriteRatio}:1) or tight p99 (${req.p99LatencyTargetMs}ms) requires RAM-speed lookups.`,
      estimatedUnits: `${redisShards} primary shard(s) + ${redisShards} replica(s)`,
    });
  }

  // 3. Async Queue / Event Streaming Trigger
  if (req.asyncSpikeFactor >= 5 || req.writeQps >= 5_000) {
    const useKafka = req.writeQps >= 10_000;
    recommendations.push({
      component: "Async Messaging",
      selectedTech: useKafka ? "Apache Kafka" : "Amazon SQS / RabbitMQ",
      justification: useKafka
        ? "High throughput with potential multi-consumer fan-out and replay needs."
        : "Smooths traffic bursts and decouples slow background tasks with built-in DLQ.",
      estimatedUnits: useKafka
        ? `${Math.max(3, Math.ceil(req.writeQps / 10_000))} partitions`
        : "Standard Queue + Dead-Letter Queue",
    });
  }

  // 4. Blob Storage & CDN Trigger
  if (req.maxPayloadKb > BLOB_THRESHOLD_KB) {
    recommendations.push({
      component: "Object Storage",
      selectedTech: "Amazon S3 + Presigned URLs",
      justification: `Payload (${req.maxPayloadKb} KB) exceeds ${BLOB_THRESHOLD_KB} KB; offload bytes from DB and app servers.`,
      estimatedUnits: "Multi-AZ bucket with lifecycle tiering",
    });
  }

  if (req.globalUserBase || req.maxPayloadKb > BLOB_THRESHOLD_KB) {
    recommendations.push({
      component: "Edge Delivery",
      selectedTech: "CDN (CloudFront / Cloudflare)",
      justification: "Reduces cross-region RTT to <30ms and shields origin from static/media egress.",
      estimatedUnits: "Global PoPs + Origin Shield",
    });
  }

  // 5. Search Engine Trigger
  if (req.needsFullTextSearch) {
    recommendations.push({
      component: "Search Index",
      selectedTech: "Elasticsearch / OpenSearch (Async Synced)",
      justification: "Inverted index required for typo-tolerant full-text and faceted queries.",
      estimatedUnits: "3-node cluster synced via CDC / Kafka",
    });
  }

  return recommendations;
}
```

### 4.2 Structured JSON Whiteboard Rubric

Ei JSON rubric ta apnar mock interview self-grading er jonno. Protita box draw korar por check korun apni trigger, anti-pattern, ar failure mode bolte parchen kina.

```json
{
  "rubricVersion": "2025.1",
  "interviewPhase": "High-Level Design & Component Selection",
  "targetDurationMinutes": 8,
  "components": [
    {
      "box": "CDN & Edge",
      "triggerCondition": "Global users OR static/media payloads > 100 KB",
      "spokenJustification": "Absorbs 90%+ cacheable traffic at edge PoPs (<30ms RTT) and cuts origin egress.",
      "interviewerFollowUpTrap": "How do you invalidate stale objects immediately? -> Versioned URLs or surrogate-key purge.",
      "skipWhen": "Internal B2B dashboard in a single region with dynamic-only JSON APIs."
    },
    {
      "box": "Redis Cache",
      "triggerCondition": "Read:Write >= 10:1 OR p99 target < 15ms OR hot-key skew",
      "spokenJustification": "Serves hot reads from RAM in ~1ms to protect DB IOPS and connection pools.",
      "interviewerFollowUpTrap": "What happens if Redis goes down? -> Circuit breaker + graceful DB fallback or singleflight to stop stampede.",
      "skipWhen": "Write-heavy ingestion pipeline with zero repeated reads."
    },
    {
      "box": "Message Queue (SQS) vs Kafka",
      "triggerCondition": "Task > 200ms OR burst spike >= 5x OR multi-consumer fan-out",
      "spokenJustification": "Decouples slow side effects from user-facing latency and absorbs traffic spikes.",
      "interviewerFollowUpTrap": "What if a consumer crashes mid-processing? -> Idempotency keys + visibility timeout + DLQ.",
      "skipWhen": "Simple synchronous CRUD where the client needs immediate DB commit confirmation."
    },
    {
      "box": "Search (Elasticsearch)",
      "triggerCondition": "Full-text, prefix autocomplete, fuzzy match, or multi-facet filters",
      "spokenJustification": "Provides O(1) inverted-index token lookup where SQL LIKE scans fail.",
      "interviewerFollowUpTrap": "How do you keep Search in sync with Primary DB? -> Transactional Outbox + CDC (Debezium) to Kafka.",
      "skipWhen": "Exact-match lookups by primary key or simple indexed range queries."
    }
  ]
}
```

### 4.3 Timed 5-Minute Component Mapping Drill Script

Self-practice er shomoy timer set kore ei 5-minute drill ta chalaben:

```text
=== 5-MINUTE BUILDING BLOCKS DRILL (Example: Instagram / Photo Feed) ===

[0:00 - 1:00] State Requirements & Trigger Signals
- Read QPS: 100,000/s | Write QPS: 1,000/s -> Read:Write = 100:1 (CACHE TRIGGER)
- Media: 2 MB photos -> > 100 KB (OBJECT STORE + CDN TRIGGER)
- Feed / Hashtag Search -> Full-text + ranking (SEARCH TRIGGER)
- Fan-out on write to 10M followers -> Slow async task (QUEUE/KAFKA TRIGGER)

[1:00 - 2:30] Draw the 7-Box Skeleton (Silent drawing = bad; narrate each box)
- Draw Client -> CDN -> LB/API Gateway -> App Servers.
- Draw PostgreSQL (users, photo metadata, follows) + Read Replicas.
- Add Redis (user timelines, hot photo metadata).
- Add S3 (photo binaries via Presigned URLs) connected to CDN.

[2:30 - 4:00] Add Specialized Boxes with Explicit "Because"
- "Because celebrity fan-out blocks the upload API, I add Kafka between App Servers and Fan-out Workers."
- "Because hashtag search cannot use SQL LIKE '%tag%', I add Elasticsearch synced asynchronously from Kafka."

[4:00 - 5:00] Quick Sanity Check (Numbers & Bottlenecks)
- Single Redis shard handles ~80k QPS -> 100k read QPS needs 2+ Redis shards.
- 1,000 write QPS easily fits on 1 PostgreSQL primary (ceiling ~10k writes/s).
- Upload egress: 1,000 * 2 MB = 2 GB/s -> Presigned URLs keep all 2 GB/s off App Servers.
```

## 5. System Designer's Trade-offs

Interview te kono component select korar mane holo tar operational cost ar complexity accept kora. Nicher table e protita building block er decision boundary compare kora holo:

| Building Block | Primary Trigger | Latency Target | Single-Node Ceiling | Scaling Pattern | Biggest Operational Trap |
|---|---|---|---|---|---|
| **PostgreSQL** | ACID, relations, joins | `2–15 ms` | `~10k` writes/s, `~40k` reads/s | Read replicas, then sharding | Connection exhaustion, replication lag |
| **DynamoDB / Cassandra** | `>15k` writes/s, key-value | `2–10 ms` | `~15k–30k` ops/s per node | Horizontal consistent hashing | Hot partition keys, no ad-hoc joins |
| **Redis Cluster** | `>10:1` read:write, hot keys | `0.5–1.5 ms` | `~80k–100k` ops/s | Hash-slot sharding (16,384 slots) | Cache stampede, OOM eviction, big keys |
| **SQS / RabbitMQ** | Async jobs, burst smoothing | `10–50 ms` enqueue | `~3k–30k` msgs/s | Managed queues + worker pool | Poison-pill messages looping without DLQ |
| **Apache Kafka** | Event log, fan-out, replay | `5–20 ms` | `~10–50 MB/s` per partition | Add partitions + consumer groups | Partition skew, consumer group rebalance |
| **Elasticsearch** | Full-text, fuzzy, facets | `10–50 ms` | `~2k–5k` queries/s | Index sharding + replicas | Split-brain, heap GC pauses, stale sync |
| **S3 + CDN** | Blobs `>100 KB`, global assets | `15–40 ms` (CDN hit) | Practically unlimited | Managed edge PoPs + prefix hashing | Cache invalidation lag, origin shield miss |

### When to use the Minimalist Skeleton
- **When to use:** Shob greenfield system design interview er prothom 5–10 minute e. Start with `LB -> App -> PostgreSQL -> Redis`, tarpor requirement onujayi expand korun.
- **When NOT to use:** Jokhon prompt explicitly high-throughput stream processing (e.g., Ad-Click Aggregator at 500k events/sec) ba global distributed KV store design korte bole — shekhane shuru thekei partitioned storage ar streaming pipeline lagbe.
- **Pros:** High clarity, zero wasted time on unused components, interviewer er shathe fast alignment.
- **Cons:** Apni jodi prompt er hidden scale constraint (e.g., 100k writes/sec) miss koren, tahole later pivot korte extra time lagbe.
- **Alternatives:** Domain-first microservice decomposition (only use jokhon organizational/team boundaries prompt er part hoy).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Interview te senior-level signal dite hole ei production pitfalls gulo aagei anticipate korun (aro detail phrasebook er jonno dekhun [Deep-Dive Questions & Trade-off Phrasebook](/track-16-interview-prep/04-deep-dive-questions-trade-off-phrasebook)):

1. **Premature Sharding ("Resume-Driven Architecture")**
   - **Symptom:** 500 QPS er ekta URL shortener ba booking app e shuru thekei 16-shard Cassandra + Kafka draw kora.
   - **Root cause:** Single-node modern hardware er capacity (10k writes/s, 40k reads/s on Postgres) underestimate kora.
   - **Fix:** Always calculate QPS first; stay on single-primary PostgreSQL + Read Replicas until write QPS crosses `~10,000/s` or dataset crosses `~2–5 TB`.

2. **Using PostgreSQL as a Job Queue or Blob Store**
   - **Symptom:** DB CPU 100% spike kore, `VACUUM` freeze hoye jay, ar table bloat 10x bere jay.
   - **Root cause:** Frequent `UPDATE/DELETE` polling on a `jobs` table MVCC dead tuples create kore, ar `BYTEA` blobs buffer pool ke pollute kore.
   - **Fix:** Background jobs er jonno SQS/Redis Streams use korun, ar `> 100 KB` binary files S3 te rakhun (DB te sudhu S3 key/URL).

3. **Confusing a Work Queue (SQS) with an Event Log (Kafka)**
   - **Symptom:** Billing, analytics, ar notification team eki queue consume korte giye ekjon arekjoner message delete kore dicche, ba failed event replay kora jacche na.
   - **Root cause:** Point-to-point queue te message consume korle remove hoye jay; multi-subscriber fan-out er jonno eta design kora hoy ni.
   - **Fix:** Single-purpose background tasks er jonno SQS/RabbitMQ nin; multiple independent consumers + historical replay lagle Kafka nin.

4. **Ignoring Cache Stampede & Hot-Key Skew**
   - **Symptom:** Ekta viral item er TTL expire howar shathe shathe 50,000 concurrent request database e hit kore DB crash kore.
   - **Root cause:** Cache-aside miss hole prottek app instance eki shomoy DB query kore.
   - **Fix:** Jittered TTL add korun, request coalescing (`singleflight`) use korun, ar hot keys ke local in-process L1 cache (1–5s TTL) ba read replicas diye shield korun.

5. **Proxying Large File Uploads Through App Servers**
   - **Symptom:** App server pods OOMKilled hoy ba worker threads 30-second upload e block hoye health checks fail kore.
   - **Root cause:** 50 MB video client theke app server hoye S3 te stream kora double bandwidth ar high memory consume kore.
   - **Fix:** App server sudhu auth check kore ekta 5-minute **S3 Presigned URL** generate korbe; client direct S3 te upload korbe.

### 1-Minute Cheat Sheet

- **Default Start:** Always start with `Client -> CDN -> LB/Gateway -> Stateless App -> PostgreSQL (+ Replicas)` and justify every extra box with a metric.
- **Database Rule:** Need ACID + joins + `< 10k` writes/s? **PostgreSQL**. Need `> 15k` writes/s + simple key lookups? **DynamoDB / Cassandra**.
- **Cache Trigger:** Read:Write `>= 10:1`, p99 `< 15 ms`, or hot-key skew → **Redis** (80k–100k ops/s per node).
- **Queue vs Kafka:** Task decoupling + DLQ + single consumer → **SQS / RabbitMQ**. Multi-consumer fan-out + replay + ordering → **Kafka** (`10–50 MB/s` per partition).
- **Search Trigger:** Fuzzy match, autocomplete, or multi-facet filtering → **Elasticsearch** (never Source of Truth; sync via CDC/Kafka).
- **Blob Trigger:** Any file `> 100 KB` → **S3 + Presigned URLs + CDN** (never store blobs in DB or proxy bytes through app servers).
- **Latency Anchors:** Redis `~1 ms` · NVMe `~0.1 ms` · Postgres indexed query `2–10 ms` · Cross-region RTT `70–250 ms`.
- **Whiteboard Formula:** *"Because [requirement/metric], I am adding [component], otherwise [specific bottleneck] occurs."*
