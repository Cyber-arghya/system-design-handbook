---
title: "Practice Plan & Problem Bank"
description: "8-week study roadmap mapped to Tracks 01-15, 30 curated system design problems with hints, mock interview checklist, and self-review scoring rubric."
---

# Practice Plan & Problem Bank

> Random 50 ta system design problem pore kono labh hoy na jodi apni 45-minute clock er niche trade-off defend korte na paren — ei module apnake ekta disciplined 8-week execution plan, 30 ta curated problem, ar objective self-review rubric dibe.

**Prerequisites:** [System Design Interview Framework](/track-01-foundations/06-system-design-framework) · [How System Design Interviews Are Evaluated](/track-16-interview-prep/01-how-interviews-are-evaluated) · [Deep-Dive Questions & Trade-off Phrasebook](/track-16-interview-prep/04-deep-dive-questions-trade-off-phrasebook)

## 1. Core Intuition & Problem Statement

Besirbhag engineer system design preparation shuru kore YouTube video dekhe ba blog post pore. Prothom 2 shopta valo lage, kintu jokhon real interview e blank whiteboard er shamne daray, tokhon matha blank hoye jay. Keno? Karon **passive recognition** ar **active recall under time pressure** duita puro alada skill. Apni ekta architecture diagram dekhe bujhte paren je Kafka ekhane lagbe, kintu interviewer jokhon jiggesh kore *"Kafka consumer lag 500k message e pouchale ki korben?"*, tokhon memorized diagram ar kaaj kore na.

Ei problem ta bujhar jonno gym training er analogy dekhen. Apni jodi competition er age shudhu fitness video dekhen ba random machine e exercise karen, apnar strength balanced hobe na. Ekta proper training split e age compound lifts (foundations), tarpor targeted isolation (storage, caching, distributed consensus), ar sheshe timed mock competition thake.

Structured practice plan chara 3 ta jinish guaranteed venge pore:
1. **Time Management Collapse:** Candidate-ra 45 minute er moddhe 25 minute shudhu requirement ar capacity math e noshto kore, tarpor database schema ar failure mode dekhanor somoy pay na.
2. **Shallow Buzzword Dropping:** "Amra ekta Redis cache, Kafka queue, ar Cassandra dibo" — kintu keno PostgreSQL ba RabbitMQ noy, seta explain korte pare na.
3. **Blind Spots in Weak Domains:** Keu frontend/API te strong hole database internals ba observability (metrics, tracing, SLOs) puro skip kore jay, ar exact oi jaygatei Senior/Staff bar fail hoy.

[System Design Interview Framework](/track-01-foundations/06-system-design-framework) e amra 45-minute session er 4-step structure shikhsi. Ei module oi framework ke **8-week training engine** e convert kore — jekhane protita week Tracks 01–15 er sathe mapped, 30 ta progressive problem ache, ar protita mock interview er por apni nijeke numbers diye score korte parben.

## 2. Architecture & Visual Diagram

Ekta effective 8-week preparation loop shudhu porashona noy; eta ekta closed-loop feedback system. Niche 4-phase study pipeline ebong mock-to-remediation loop ta dekhano holo:

```mermaid
flowchart TD
    P1["Phase 1: Weeks 1-2 (Foundations, Networking, APIs, SQL)"] --> P2["Phase 2: Weeks 3-4 (Storage Internals, NoSQL, Caching, Async)"]
    P2 --> P3["Phase 3: Weeks 5-6 (Distributed Systems, Architecture, SRE)"]
    P3 --> P4["Phase 4: Weeks 7-8 (Case Studies & Timed Mocks)"]
    P4 --> MOCK["45-Min Timed Mock Interview"]
    MOCK --> SCORE["Self-Review Scoring Sheet (0-20 Points)"]
    SCORE --> CHECK{"Score >= 16?"}
    CHECK -- "Yes" --> NEXT["Advance to Harder Tier Problem"]
    CHECK -- "No" --> REMEDIATE["Target Weak Track & Re-Drill"]
    REMEDIATE --> MOCK
```

Ei diagram ta dekhae kivabe apnar 8 week sequentially build hoy:
- **Phase 1 & 2 (Weeks 1–4):** Core building blocks build kora — networking, API contracts, SQL/NoSQL storage engines, caching, ar async messaging. Ekhane kono full 45-minute mock neyar dorkar nei; choto 15-minute component drills korben.
- **Phase 3 (Weeks 5–6):** Distributed systems, architecture patterns, cloud/K8s, security, observability, ar SRE reliability. Ekhon theke apni Senior-level trade-off ar failure-mode thinking add korben.
- **Phase 4 (Weeks 7–8):** Track 15 er case studies solve kora ebong weekly 2–3 ta full 45-minute timed mock deya. Protita mock er por **Self-Review Scoring Sheet** fill korben. Score 16/20 er niche hole agami problem e na giye exact je track e score kom (jemon Sharding ba Backpressure), oi track er module abar revise kore re-drill korben.

## 3. Deep Dive & Working Mechanism

### 3.1 8-Week Study Plan Mapped to Tracks 01–15

Ei plan ta **10–12 hours per week** dhore design kora (weekdays e 1.5 hours, weekend e 2.5 hours/day). Rule of thumb: protita week e **60% time reading + active note-taking** ebong **40% time blank paper/Excalidraw te diagram draw + estimation drill**.

| Week | Tracks Covered | Core Focus Areas | Weekly Deliverable |
|---|---|---|---|
| **Week 1** | Track 01 & Track 02 | Scalability, latency/throughput, SLAs, BOTE estimation, TCP/QUIC, DNS, Load Balancing, CDN | 5 estimation drills under 4 mins each; draw L4 vs L7 LB flow |
| **Week 2** | Track 03 & Track 04 | REST, gRPC, Idempotency, Rate Limiting, Indexing (B-Tree), MVCC, Transactions, Pooling | Design a rate limiter API + PostgreSQL schema with composite indexes |
| **Week 3** | Track 05 & Track 06 | B-Tree vs LSM, Replication, Sharding, DynamoDB, Cassandra, Elasticsearch, S3, Vector DB | Choose the right DB for 6 workloads without guessing |
| **Week 4** | Track 07 & Track 08 | Cache-aside vs Write-through, Redis, Stampede, Kafka, Outbox/CDC, Stream Processing | Draw Kafka consumer rebalance + Transactional Outbox sequence |
| **Week 5** | Track 09 & Track 10 | CAP/PACELC, Raft, Sagas, CRDTs, Consistent Hashing, Snowflake IDs, Monolith vs Microservices, CQRS | Design a Saga orchestrator + Consistent Hashing ring on paper |
| **Week 6** | Track 11, 12, 13 & 14 | Kubernetes, Deployment Strategies, OAuth2/JWT, DDoS, Prometheus/Tracing, SLOs, Circuit Breakers, Load Shedding | Add observability + circuit breaker + multi-AZ failover to an existing design |
| **Week 7** | Track 15 (01–07) | URL Shortener, News Feed, Chat, Notification, Video Streaming, Ride Sharing, Autocomplete | 2 full 45-min timed mocks + 2 self-review scorecards |
| **Week 8** | Track 15 (08–14) | Web Crawler, File Storage, Payment System, Flash Sale, Distributed KV, Collab Editor, Ad Aggregator | 3 full 45-min timed mocks + weak-track remediation sprints |

**Execution Mechanics:**
- **Spaced Repetition (Day 1, Day 3, Day 7):** Ajke je concept porlen (jemon [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)), 3 din por 5 minute e blank page e virtual nodes ar rebalancing draw kore check koren mone ache kina.
- **No Solution Peeking Before 20 Minutes:** Problem solve korar somoy prothom 20 minute kono reference dekhben na. Atke gele shudhu niche deya **Hint** ta dekhen, tarpor abar try koren.

### 3.2 30 Practice Problems with Hints & Key Concepts

Ei 30 ta problem 4 ta tier e vag kora hoyeche. Tier 1 diye warm up koren, Tier 2 & 3 holo standard Senior interview bar, ar Tier 4 Staff/Principal-level depth test kore.

#### Tier 1: Foundations & Core Backend (Problems 1–7)

1. **URL Shortener (e.g., TinyURL)**
   - **Hint:** Read-to-write ratio 100:1; base62 encoding vs pre-generated KGS (Key Generation Service) er collision tradeoff bhaben.
   - **Key Concepts:** [URL Shortener](/track-15-case-studies/01-url-shortener), [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation), [Caching Strategies](/track-07-caching/02-caching-strategies).
2. **Pastebin / Code Snippet Sharing**
   - **Hint:** Small metadata SQL e rakhben, kintu multi-MB text blob object storage e offload korben; TTL expiration lazy + batch cleanup diye handle koren.
   - **Key Concepts:** [Object Storage S3](/track-06-nosql-specialized-stores/08-object-storage-s3), [HTTP and Edge Caching](/track-07-caching/06-http-and-edge-caching).
3. **Distributed Rate Limiter**
   - **Hint:** Single-node token bucket race condition dey; Redis Lua script ba sliding-window counter use koren atomic check-and-decrement er jonno.
   - **Key Concepts:** [Rate Limiting](/track-03-api-design/06-rate-limiting), [Redis Deep Dive](/track-07-caching/04-redis-deep-dive).
4. **API Gateway & Auth Proxy**
   - **Hint:** L7 termination, JWT signature verification at edge vs central introspection, ar downstream circuit breaking alada rakhen.
   - **Key Concepts:** [Proxies and API Gateways](/track-02-networking/07-proxies-and-api-gateways), [JWT and Session Management](/track-12-security/04-jwt-and-session-management).
5. **Webhook Delivery System**
   - **Hint:** Slow third-party endpoints apnar worker pool block korbe; per-tenant isolated queues, exponential backoff with jitter, ar HMAC signature verification lagbe.
   - **Key Concepts:** [Webhooks](/track-03-api-design/08-webhooks), [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries).
6. **Job Scheduler / Delayed Task Queue**
   - **Hint:** Polling `SELECT * WHERE run_at <= NOW()` scale kore na; hierarchical timing wheels ba Redis ZSET + Kafka partitioning use koren.
   - **Key Concepts:** [Background Jobs & Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling), [Concurrency Control (MVCC & Locking)](/track-04-relational-databases/04-concurrency-control-mvcc-locking).
7. **Feature Flag & Dynamic Config Service**
   - **Hint:** Protita request config DB hit korte parbe na; SDK side e local in-memory cache + SSE/long-polling push updates lagbe sub-second propagation er jonno.
   - **Key Concepts:** [Real-Time Communication](/track-02-networking/09-real-time-communication), [Caching Fundamentals](/track-07-caching/01-caching-fundamentals).

#### Tier 2: High-Throughput Consumer Systems (Problems 8–17)

8. **Social Media News Feed**
   - **Hint:** Fan-out on write normal user der jonno fast, kintu 50M follower celebrity der jonno system crash korbe; hybrid fan-out use koren.
   - **Key Concepts:** [News Feed](/track-15-case-studies/02-news-feed), [Async Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals).
9. **1:1 and Group Chat Messaging System**
   - **Hint:** Stateful WebSocket gateway-te user connection map thake; offline user der jonno push notification + sequence ID diye ordering preserve koren.
   - **Key Concepts:** [Chat Messaging System](/track-15-case-studies/03-chat-messaging-system), [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering).
10. **Multi-Channel Notification System**
    - **Hint:** Priority queues (OTP vs marketing) separate na korle bulk promo OTP delay korbe; provider fallback + user rate cap lagbe.
    - **Key Concepts:** [Notification System](/track-15-case-studies/04-notification-system), [Message Queues (RabbitMQ & SQS)](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs).
11. **Video Streaming Platform (VOD)**
    - **Hint:** Upload path e async DAG transcoding (HLS/DASH segments) ar playback path e multi-tier CDN caching; adaptive bitrate client handle kore.
    - **Key Concepts:** [Video Streaming Platform](/track-15-case-studies/05-video-streaming-platform), [CDN and Edge](/track-02-networking/08-cdn-and-edge).
12. **Search Autocomplete / Typeahead**
    - **Hint:** Trie memory-te rakhle fast, kintu top-k precompute korte hobe protita prefix node e; update path offline batch/stream e separate rakhen.
    - **Key Concepts:** [Search Autocomplete](/track-15-case-studies/07-search-autocomplete), [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures).
13. **Ride-Sharing Dispatch (e.g., Uber)**
    - **Hint:** Driver location write-heavy (every 3–5s); Geohash ba H3 hexagonal index in-memory rakhben, ar matching e distributed lock diye double-booking atkabey.
    - **Key Concepts:** [Ride-Sharing Service](/track-15-case-studies/06-ride-sharing-service), [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing).
14. **E-Commerce Product Search & Catalog**
    - **Hint:** Inventory count strong consistency chay (SQL), kintu full-text faceted search eventual consistency tolerate kore (Elasticsearch via CDC).
    - **Key Concepts:** [Search Engines (Elasticsearch)](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch), [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc).
15. **Live Sports / Gaming Leaderboard**
    - **Hint:** Relational `ORDER BY score DESC` 10M row te slow; Redis Sorted Set (`ZADD`/`ZREVRANGE`) O(log N) dey, kintu tie-breaking ar sharding bhabte hobe.
    - **Key Concepts:** [Redis Deep Dive](/track-07-caching/04-redis-deep-dive), [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding).
16. **Distributed File Storage (e.g., Dropbox)**
    - **Hint:** 4MB chunking + content-addressable hashing (SHA-256) diye deduplication ar delta sync hoy; metadata DB chunk-list track kore.
    - **Key Concepts:** [Distributed File Storage](/track-15-case-studies/09-distributed-file-storage), [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution).
17. **Hotel / Airline Reservation System**
    - **Hint:** Overbooking avoid korte pessimistic row-level locking (`SELECT ... FOR UPDATE`) ba optimistic version check + 10-min Redis hold TTL lagbe.
    - **Key Concepts:** [Transactions and Isolation](/track-04-relational-databases/03-transactions-and-isolation), [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks).

#### Tier 3: Distributed Systems & Consistency-Critical (Problems 18–25)

18. **Payment Processing & Double-Entry Ledger**
    - **Hint:** Idempotency key chara retry korle double charge hobe; immutable append-only ledger table + Outbox pattern diye PSP webhook sync rakhen.
    - **Key Concepts:** [Payment System](/track-15-case-studies/10-payment-system), [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas).
19. **Flash Sale / Ticket Booking (100k RPS Spike)**
    - **Hint:** DB connection pool 100k concurrent user e exhaust hobe; virtual waiting room, Redis atomic Lua inventory decrement, ar async order confirmation queue use koren.
    - **Key Concepts:** [Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale), [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure).
20. **Distributed Key-Value Store (Dynamo-style)**
    - **Hint:** Consistent hashing ring + sloppy quorum (`W + R > N`) + vector clocks/LWW conflict resolution + Merkle tree anti-entropy repair.
    - **Key Concepts:** [Distributed Key-Value Store](/track-15-case-studies/12-distributed-key-value-store), [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection).
21. **Collaborative Document Editor (e.g., Google Docs)**
    - **Hint:** Last-write-wins user edits overwrite kore; OT (Operational Transformation) ba CRDTs diye concurrent character insertions merge koren.
    - **Key Concepts:** [Collaborative Document Editor](/track-15-case-studies/13-collaborative-document-editor), [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts).
22. **Distributed Web Crawler**
    - **Hint:** URL frontier e politeness (per-domain rate limit) ar priority alada korte hobe; Bloom filter diye 10B+ seen URL deduplicate koren.
    - **Key Concepts:** [Web Crawler](/track-15-case-studies/08-web-crawler), [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures).
23. **Real-Time Ad Click Aggregator**
    - **Hint:** Exact deduplication + tumbling window aggregation Flink/Kafka Streams e koren; hot ad-ID skew handle korte two-stage pre-aggregation lagbe.
    - **Key Concepts:** [Ad Click Aggregator](/track-15-case-studies/14-ad-click-aggregator), [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing).
24. **Metrics & Time-Series Monitoring System**
    - **Hint:** High-cardinality tags index explode kore; LSM-tree / Gorilla compression + downsampling retention tiers (10s -> 1m -> 1h) design koren.
    - **Key Concepts:** [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases), [Metrics and Prometheus](/track-13-observability/03-metrics-and-prometheus).
25. **Distributed Tracing Pipeline**
    - **Hint:** 100% trace store kora prohibitively expensive; head-based sampling errors miss kore, tai tail-based sampling collector memory window te koren.
    - **Key Concepts:** [Distributed Tracing](/track-13-observability/04-distributed-tracing), [Columnar OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses).

#### Tier 4: Staff-Level Infra, Multi-Tenant & AI Systems (Problems 26–30)

26. **Multi-Tenant SaaS Platform (Noisy Neighbor Isolation)**
    - **Hint:** Shared DB te ekta tenant er heavy query bakider p99 nosto kore; tenant-tier isolation (shared pool vs siloed schema), per-tenant rate limits, ar fair-queuing lagbe.
    - **Key Concepts:** [Multi-Tenancy SaaS](/track-10-architecture-patterns/08-multi-tenancy-saas), [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling).
27. **Enterprise RAG & Semantic Search Engine**
    - **Hint:** HNSW vector index RAM-bound; metadata pre-filtering + hybrid BM25 + vector RRF (Reciprocal Rank Fusion) ar document ACL enforcement critical.
    - **Key Concepts:** [Vector Databases](/track-06-nosql-specialized-stores/10-vector-databases), [Authorization Models](/track-12-security/05-authorization-models).
28. **Global Multi-Region Active-Active Database**
    - **Hint:** Cross-region RTT 100–200ms; read-local write-local e conflict hoy, tai data residency pinning + Raft/Spanner TrueTime ba CRDTs choose korte hobe.
    - **Key Concepts:** [NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql), [CAP and PACELC](/track-09-distributed-systems/02-cap-and-pacelc).
29. **Zero-Downtime Legacy Monolith Migration**
    - **Hint:** Big-bang rewrite fail kore; Strangler Fig proxy routing + dual-write with shadow traffic comparison + CDC sync diye gradual cutover koren.
    - **Key Concepts:** [Legacy Migration (Strangler Fig)](/track-10-architecture-patterns/09-legacy-migration-strangler-fig), [Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies).
30. **Distributed CI/CD & Container Build Farm**
    - **Hint:** Untrusted user code run korle host compromise hote pare; ephemeral Firecracker microVMs/gVisor sandboxes + content-addressed remote build cache lagbe.
    - **Key Concepts:** [Docker and Containers](/track-11-devops-cloud/02-docker-and-containers), [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines).

### 3.3 Mock Interview Checklist

Mock interview shudhu "ekta question niye boshe pora" noy. Real interview environment simulate korte niche deya 3-stage checklist follow koren:

**Pre-Mock Setup (2 Minutes Before Start):**
- Blank Excalidraw ba physical whiteboard open koren (kono old notes ba cheat sheet shamne thakbe na).
- Visible countdown timer set koren **45 minutes** e.
- Screen + microphone record ON koren (nijer explanation pore shunle filler words ar unclear phrasing dhora pore).

**During-Mock Time Gates:**
- **00:00 – 05:00 (Clarify & Scope):** Functional (3–4 core) ar Non-Functional requirements (QPS, latency SLO, consistency) lock koren. Out-of-scope explicitly bolen.
- **05:00 – 10:00 (Estimation):** 2–3 ta key number calculate koren (Write QPS, Read QPS, 5-year storage, peak bandwidth). Exact math er cheye order-of-magnitude correctness important.
- **10:00 – 22:00 (High-Level Design):** End-to-end API contract, core DB schema, ar happy-path diagram draw koren. Prothom 22 minute er moddhe working end-to-end flow complete hotei hobe.
- **22:00 – 38:00 (Deep Dives):** 2 ta bottleneck pick koren (e.g., hot partition, race condition, cache stampede) ar concrete mechanism diye solve koren.
- **38:00 – 45:00 (Failures & Observability):** Single points of failure, circuit breakers, SLO alerting, ar 10x scale bottleneck summarize koren.

**Post-Mock Debrief (Within 30 Minutes):**
- Recording er 2x speed e replay dekhen: kothay hesitations chilo, kon trade-off explain korte paren nai?
- Niche deya **Self-Review Scoring Sheet** fill koren ar weak track identify koren.

### 3.4 Self-Review Scoring Sheet

Protita mock interview ke 5 ta axis e **1 theke 4** scale e score koren (Maximum = **20 points**):

| Axis | 1 (Weak / Red Flag) | 2 (Below Bar) | 3 (Meets Bar / Senior) | 4 (Strong Hire / Staff) |
|---|---|---|---|---|
| **1. Requirements & Estimation** | Assumed scope without asking; wrong math by 100x+ | Asked basic questions; estimation disconnected from design | Clear FR/NFR, explicit out-of-scope, estimation drives DB/cache sizing | Quantified SLOs (p99, availability), identified hidden edge constraints early |
| **2. High-Level Architecture** | Missing core components; broken data flow | Working happy path, but vague API/schema contracts | Clean end-to-end flow, explicit REST/gRPC contracts & table schemas | Modular boundaries, clear read/write path separation, zero SPOFs |
| **3. Deep Dive & Internals** | Buzzwords only ("just add Kafka/Redis") | Explains *what* a tool does, not *how* it handles scale | Explains partitioning keys, indexing, locking, or consumer lag mechanics | Proactively catches hot keys, thundering herds, and tail-latency traps |
| **4. Trade-offs & Justification** | Picks tech blindly without alternatives | Mentions 1 alternative superficially | Compares 2+ options with concrete pros/cons tied to workload | Quantifies cost vs latency vs consistency trade-offs and migration path |
| **5. Reliability & Communication** | Silent for >60s; ignores failures & monitoring | Mentions "add replicas" at the end | Covers retries/idempotency, circuit breakers, metrics, and graceful degradation | Drives the session proactively, summarizes checkpoints, designs for 10x failure |

**Score Interpretation:**
- **16–20:** Interview-ready for that problem tier. Move to the next tier.
- **13–15:** Close, kintu 1–2 ta axis e polish lagbe. Weak axis er module revise koren.
- **< 13:** Stop grinding new problems. Identify the lowest-scoring axis, re-read the corresponding Track, ar 48 hours por **same problem** abar mock den.

## 4. Practical Examples (Code / SQL / Config)

Niche 3 ta practical, copy-pasteable engineering artifact deya holo ja diye apni apnar 8-week study plan track korte parben, timed mock run korte parben, ar post-mock debrief automate korte parben.

### 4.1 8-Week Study & Spaced Repetition Config (`study-plan.json`)

Ei JSON schema ta apnar 8-week curriculum ar spaced-repetition state store korar jonno. Apni eta Git repo ba local tracker script e use korte parben.

```json
{
  "planVersion": "2025.1",
  "weeklyBudgetHours": 12,
  "spacedRepetitionDays": [1, 3, 7, 21],
  "passingMockScore": 16,
  "weeks": [
    {
      "week": 1,
      "tracks": ["track-01-foundations", "track-02-networking"],
      "drillTarget": "5 BOTE estimations under 4 minutes each",
      "mockRequired": false
    },
    {
      "week": 4,
      "tracks": ["track-07-caching", "track-08-async-messaging-streaming"],
      "drillTarget": "Draw Kafka rebalance and Transactional Outbox sequence",
      "mockRequired": false
    },
    {
      "week": 7,
      "tracks": ["track-15-case-studies"],
      "problemIds": [1, 8, 9, 10, 11, 12, 13],
      "drillTarget": "2 full 45-minute timed mocks with self-review",
      "mockRequired": true
    },
    {
      "week": 8,
      "tracks": ["track-15-case-studies", "track-14-reliability-sre"],
      "problemIds": [18, 19, 20, 21, 22, 23],
      "drillTarget": "3 full 45-minute timed mocks and weak-track remediation",
      "mockRequired": true
    }
  ]
}
```

### 4.2 Timed Mock Evaluator & Remediation Engine (`mock-evaluator.ts`)

Ei TypeScript script ta apnar 5-axis self-review score compute kore, minimum threshold check kore, ar kon axis e score kom shei onujayi exact Track remediation suggest kore.

```ts
// Strict types for the 5-axis System Design self-review rubric
export type RubricAxis =
  | "requirements"
  | "architecture"
  | "deepDive"
  | "tradeOffs"
  | "reliability";

export interface MockAttempt {
  readonly problemId: number;
  readonly problemTitle: string;
  readonly durationMinutes: number;
  readonly scores: Record<RubricAxis, 1 | 2 | 3 | 4>;
}

export interface EvaluationResult {
  readonly totalScore: number;
  readonly maxScore: number;
  readonly verdict: "STRONG_HIRE" | "HIRE_BORDERLINE" | "REMEDIATE";
  readonly timePenaltyApplied: boolean;
  readonly remediationTracks: readonly string[];
}

const TARGET_DURATION_MINUTES = 45;
const PASSING_SCORE = 16;
const BORDERLINE_SCORE = 13;

// Maps weak rubric axes to specific System Design Handbook tracks
const AXIS_TO_TRACK_MAP: Record<RubricAxis, string> = {
  requirements: "/track-16-interview-prep/02-requirements-estimation-drills",
  architecture: "/track-03-api-design/01-rest-api-design",
  deepDive: "/track-05-database-internals-scaling/03-partitioning-and-sharding",
  tradeOffs: "/track-16-interview-prep/04-deep-dive-questions-trade-off-phrasebook",
  reliability: "/track-14-reliability-sre/02-resilience-patterns",
};

export function evaluateMockAttempt(attempt: MockAttempt): EvaluationResult {
  const axes = Object.keys(attempt.scores) as RubricAxis[];
  let rawTotal = 0;
  const weakTracks: string[] = [];

  for (const axis of axes) {
    const score = attempt.scores[axis];
    if (score < 1 || score > 4) {
      throw new RangeError(`Invalid score ${score} for axis ${axis}; expected 1-4.`);
    }
    rawTotal += score;

    // Any axis scoring 2 or below triggers mandatory track remediation
    if (score <= 2) {
      weakTracks.push(AXIS_TO_TRACK_MAP[axis]);
    }
  }

  // Penalize overrun mocks (> 50 mins) because real interviews have hard stops
  const timePenaltyApplied = attempt.durationMinutes > TARGET_DURATION_MINUTES + 5;
  const totalScore = timePenaltyApplied ? Math.max(0, rawTotal - 1) : rawTotal;

  let verdict: EvaluationResult["verdict"] = "REMEDIATE";
  if (totalScore >= PASSING_SCORE && weakTracks.length === 0) {
    verdict = "STRONG_HIRE";
  } else if (totalScore >= BORDERLINE_SCORE) {
    verdict = "HIRE_BORDERLINE";
  }

  return {
    totalScore,
    maxScore: 20,
    verdict,
    timePenaltyApplied,
    remediationTracks: weakTracks,
  };
}
```

### 4.3 Post-Mock Debrief & Checklist Template (`mock-debrief.yaml`)

Protita mock interview shesh korar 30 minute er moddhe ei YAML template ta fill kore apnar `notes/` folder e save korben jate 2 week por progress compare kora jay.

```yaml
# Post-Mock Interview Debrief Template
meta:
  date: "2025-05-12"
  problem_id: 19
  problem_name: "Flash Sale / Ticket Booking"
  tier: 3
  total_minutes_used: 44

phase_timing:
  clarify_and_scope_min: 5        # Target: <= 5m
  estimation_min: 4               # Target: <= 5m
  high_level_design_min: 12       # Target: <= 12m
  deep_dives_min: 16              # Target: 15-18m
  failures_and_wrapup_min: 7      # Target: 5-7m

rubric_scores:
  requirements: 3                 # 1-4
  architecture: 3                 # 1-4
  deep_dive: 2                    # 1-4 (Missed Redis Lua atomicity edge case)
  trade_offs: 3                   # 1-4
  reliability: 3                  # 1-4

action_items:
  - "Re-read /track-07-caching/04-redis-deep-dive on Lua script atomicity"
  - "Re-drill inventory hold expiration with TTL + dead-letter queue in 48h"
```

## 5. System Designer's Trade-offs

Preparation strategy choose kora o ekta engineering trade-off — apnar available time, current seniority, ar interview timeline er upor depend kore kon approach best hobe:

| Prep Strategy | Time Efficiency | Deep-Dive Retention | Interview Realism | Burnout Risk | Best For |
|---|---|---|---|---|---|
| **8-Week Track + Timed Mock Loop** | High | Very High | High | Medium | Structured 2-month prep for Senior/Staff roles |
| **Random Problem Grinding** | Low | Low | Low | High | Not recommended; creates false confidence |
| **Passive Video/Blog Binging** | Very Low | Very Low | None | Low | Absolute beginners in Week 0 only |
| **Peer Mock Exchanges Only** | Medium | Medium | Very High | Medium | Candidates who already know fundamentals |
| **Solo Recorded Whiteboard Drills** | High | High | Medium-High | Low | Busy engineers without mock partners |

- **When to use (8-Week Structured Loop):** Jokhon apnar hate 6–8 week somoy ache ebong apni Senior ba Staff loop target korchen jekhane database internals, distributed consensus, ar SRE reliability equal weight pay.
- **When NOT to use:** Jodi apnar interview 5 din por hoy — tokhon 8-week plan shuru na kore shudhu Tier 2/3 er top 5 high-frequency problems ar [Deep-Dive Questions & Trade-off Phrasebook](/track-16-interview-prep/04-deep-dive-questions-trade-off-phrasebook) drill koren.
- **Pros:** Zero blind spots across Tracks 01–15; objective scoring prevents ego-driven bias; spaced repetition ensures concepts stick under pressure.
- **Cons:** Requires strict weekly discipline (10–12 hours/week); early weeks feel slow before reaching full case studies in Week 7.
- **Alternatives:** Time-compressed 4-week sprint (combine Weeks 1–2 and Weeks 3–4, drop Tier 4 problems unless targeting Staff+).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Interview prep e engineers-ra je 5 ta common trap e pore:

1. **Buzzword Soup Without Internals**
   - **Symptom:** Mock debrief e apnar diagram e Kafka, Redis, Cassandra, ar Kubernetes shob ache, kintu "keno eta?" jiggesh korle stutter koren.
   - **Root cause:** Track 15 er case studies age pore felsen Tracks 04–09 er storage/distributed fundamentals bujhar agei.
   - **Fix:** Weeks 1–5 e kono case study video dekhben na. Age [Storage Engines (B-Tree vs LSM)](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) ar [CAP and PACELC](/track-09-distributed-systems/02-cap-and-pacelc) bujhe nen.

2. **Silent Whiteboarding Syndrome**
   - **Symptom:** Apni 3 minute chupchap diagram draw kortesen ar interviewer bored hoye phone check kortese.
   - **Root cause:** Solo practice e mathay chinta kore diagram draw korar obbhash, loud narration practice na kora.
   - **Fix:** Protita solo drill e microphone ON kore aloud explain koren — protita box draw korar age bolen *"Ekhane ami X add kortesi karon Y bottleneck solve korte hobe."*

3. **Capacity Math Paralysis**
   - **Symptom:** Minute 14 e giyeo apni bytes-per-day ar exact IOPS calculate kortesen, ar high-level design shuru hoy nai.
   - **Root cause:** Exact precision er chesta kora (e.g., `86,400` ke `100,000` round na kora) ebong math ke design er sathe connect na kora.
   - **Fix:** Week 1 e [Requirements & Estimation Drills](/track-16-interview-prep/02-requirements-estimation-drills) diye 4-minute timer drill koren; shob somoy powers of 10 round off koren.

4. **Skipping Post-Mock Postmortems**
   - **Symptom:** 10 ta mock deyar por-o score 12–13 er moddhe atke ache.
   - **Root cause:** Ekta mock kharap howar por frustated hoye next din notun problem niye bosha, root cause fix na kora.
   - **Fix:** Protita mock er por `mock-evaluator.ts` rubric fill koren; score 16 er niche hole 48 hours e weak track revise kore same problem abar repeat koren.

5. **Ignoring Failure Modes Until Minute 42**
   - **Symptom:** Happy path sundor hoyeche, kintu interviewer "region down hole ki hobe?" jiggesh korle puro design refactor korte hoy.
   - **Root cause:** Availability, idempotency, ar backpressure ke afterthought hisebe dekha.
   - **Fix:** Minute 22 thekei deep-dive e ekta failure scenario (retry storm, hot key, ba split-brain) proactively niye ashen.

### 1-Minute Cheat Sheet

- **8-Week Split:** Weeks 1–2 (Foundations/Net/API/SQL) → Weeks 3–4 (Storage/NoSQL/Cache/Async) → Weeks 5–6 (Distributed/Arch/Cloud/SRE) → Weeks 7–8 (Case Studies + 5 Timed Mocks).
- **60/40 Rule:** Study time er 60% reading/concepts, 40% active whiteboarding, estimation drills, ar aloud narration.
- **30-Problem Progression:** Tier 1 (1–7 Core) → Tier 2 (8–17 Consumer Scale) → Tier 3 (18–25 Consistency/Distributed) → Tier 4 (26–30 Staff/Multi-Tenant/AI).
- **Hard Time Gates:** 0–5m Clarify, 5–10m Estimate, 10–22m High-Level Design, 22–38m Deep Dives, 38–45m Failures & Observability.
- **20-Minute No-Peek Rule:** Problem solve korar somoy prothom 20 minute solution dekhben na; atke gele shudhu 1-line Hint dekhen.
- **5-Axis Rubric (20 pts):** Requirements, Architecture, Deep Dive, Trade-offs, Reliability (each 1–4). Target **>= 16/20** with zero axis `<= 2`.
- **Remediation Loop:** Score `< 16` hole notun problem e jaben na; lowest axis er Track revise kore 48 hours por same problem re-drill koren.
- **Record Every Mock:** 2x speed e nijer mock recording replay korlei 80% communication ar pacing flaws dhora pore.
