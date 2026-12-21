---
title: "A Repeatable System Design Framework"
description: "A 6-step system design framework covering requirements, estimation, APIs, data modeling, high-level design, deep dives, trade-offs, and anti-patterns."
---

# A Repeatable System Design Framework

> Blank whiteboard dekhe matha hang hoye jaowa ba messy design review meeting e ghontar por ghonta argue kora — ei dui somoshshari solution holo ekta disciplined, repeatable 6-step framework. Ei module e amra shei playbook ta shikbo ja interview ar production RFC dui jaygatei kaaj kore.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design) · [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) · [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput) · [Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)

## 1. Core Intuition & Problem Statement

Dhorun apnar samne duita scenario ache. Prothom ta ekta 45-minute senior backend interview: interviewer bollen, *"Design a Webhook Delivery System."* Ditiyo ta apnar office er real project: product manager bollen, *"Next quarter e amader merchant der jonno reliable event webhook platform launch korte hobe."*

Kono repeatable process na thakle beshirbhag engineer same bhul ta kore: prothom 2 minute ei whiteboard ba Lucidchart e Load Balancer, Kafka, Redis, ar 6 ta microservice eke fele. Tarpor ki hoy?

- 20 minute por bojha jay peak traffic matro 600 QPS — Kafka ar 6 ta microservice er kono dorkar-i chilo na.
- API contract ar idempotency key niye keu bhabe nai, tai network retry te duplicate webhook giye merchant er billing double charge hoye jay.
- Database table design kora hoyeche access pattern na jene, tai retry worker er query protiti poll e full table scan kore CPU 95% e tule dey.
- Interview e 45 minute shesh hoye jay high-level boxes aktei — asol engineering bottleneck ar failure mode niye kotha bolar shomoy-i thake na.

Ekta simple analogy bhabun: ekjon 20 bochorer experienced commercial airline captain-o protiti flight er age **pre-flight checklist** pore. Uni ki engine start korar niyom bhule gechen? Na. Pressure, time constraint, ar high stakes er moddhe human memory important jinis skip kore fele — checklist shei blind spot bondho kore.

System design framework holo software architect er pre-flight checklist. Ei framework ta kono rigid school formula na; eta ekta **dependency-ordered decision pipeline**. Protiti step er output porer step er input hisebe kaaj kore: requirements theke number ashe, number theke API ar storage choice ashe, tarpor high-level architecture ashe, ar sheshe stress-test kore bottleneck fix kora hoy.

Real world e boro engineering organization gulo (Google er Design Docs, Amazon er PR/FAQ, Stripe er Architecture RFCs) ei exact structure follow kore, ar L4–L6 system design interview teo evaluator ei disciplined progression ta-i khuje ber kore ([How System Design Interviews Are Evaluated](/track-16-interview-prep/01-how-interviews-are-evaluated)). Ei module e amra Track 01 er shob foundation (requirements, scalability, latency, availability, estimation) ke ekta unified workflow te jora lagabo, ja poroborti shob [End-to-End Case Studies](/track-15-case-studies/) e direct apply kora jabe.

## 2. Architecture & Visual Diagram

Nicher diagram ta puro 6-step system design pipeline, protiti step er primary output, interview vs RFC time budget, ar deep-dive feedback loop dekhay.

```mermaid
flowchart TD
  S1["Step 1: Requirements & Scope (5-7m / Days 1-3)"] --> S2["Step 2: Estimation & Constraints (3-5m / Day 3)"]
  S2 --> S3["Step 3: API Design & Contracts (5-7m / Days 4-5)"]
  S3 --> S4["Step 4: Data Model & Storage (5-7m / Days 5-7)"]
  S4 --> S5["Step 5: High-Level Design (10-12m / Days 7-10)"]
  S5 --> S6["Step 6: Deep Dives & Bottlenecks (12-15m / Days 10-14)"]
  S6 -. "hot key or schema bottleneck" .-> S4
  S6 -. "SPOF or scaling gap" .-> S5
  S6 --> OUT["Defensible Design + Documented Trade-offs (ADR / RFC)"]
```

**Diagram walkthrough:**

- **Strict forward chain:** Step 1 e scope ar NFR lock na kore Step 2 e number dhora jay na. Step 3 er API ar Step 4 er access pattern na jene Step 5 e component box aka mane ondhokare tir chhora.
- **Time budget discipline (45-minute interview):** Prothom 4 ta step (Requirements + Estimation + API + Data Model) 20–25 minute er bhitore sesh korte hobe. Taholei Step 5 (10 min) ar Step 6 (12–15 min) er jonno enough shomoy thake — karon Step 6 ei senior signal beshi dekhano jay.
- **Controlled feedback loops (dotted arrows):** Design linear waterfall na. Step 6 e jokhon apni stress-test korben ("Ekjon enterprise merchant jodi 40% traffic pathay?"), tokhon hoyto Step 4 er partition key ba Step 5 er rate-limiting/queue topology refine korte hobe.
- **Final artifact:** Interview e eta holo clear whiteboard + articulated trade-offs; workplace e eta holo peer-reviewed RFC + ADR (Architecture Decision Record).

## 3. Deep Dive & Working Mechanism

Ei puro deep dive e amra ekta concrete running example use korbo: **Multi-Tenant Webhook Event Delivery System** (Stripe ba GitHub er moto, jekhane merchant ra order/payment event er jonno HTTPS callback URL register kore). Protiti step e amra dekhbo thik ki korte hoy, ki output ber korte hoy, ar ki bhul eriye cholte hoy. (Webhook delivery er full protocol internals [Webhooks & Outbound Event Delivery](/track-03-api-design/08-webhooks) module e ache — ekhane amra framework apply korar process ta shikhbo.)

### 3.1 Step 1: Requirements & Scope

Protiti bhalo design er prothom 5–7 minute shudhu **problem boundary define korar** jonno. Ambiguous prompt ke concrete specification e convert na korle puro design bheshe jabe.

Requirements ke tin bhage likhun:

1. **Functional Requirements (In-Scope — top 3 to 5):**
   - Merchant HTTPS webhook endpoint register/update/disable korte parbe.
   - Internal producer service event publish korte parbe (e.g. `payment.succeeded`).
   - System endpoint e signed HTTPS POST delivery korbe ar failure e exponential backoff diye retry korbe.
   - Merchant delivery status ar recent attempt log query korte parbe.
2. **Explicitly Out-of-Scope (Must state aloud):**
   - Merchant billing, web dashboard UI, real-time analytics aggregation, ar multi-region active-active delivery v1 er baire.
   - *Keno important?* Out-of-scope bole dewa mane apni scope creep control korchen ar main engineering problem e focus rakhchen.
3. **Non-Functional Requirements (Quantified NFRs):**
   - **Scale:** 10,000 active merchants, 10M events/day, average 2 subscribed endpoints per event = 20M deliveries/day.
   - **Latency:** Ingestion API (`POST /v1/events`) p99 latency 150ms er niche; end-to-end delivery median 2 seconds er niche.
   - **Availability:** Ingestion path 99.95% available (~4.38 hours/year downtime budget; recap in [Availability Basics](/track-01-foundations/04-availability-reliability-basics)).
   - **Delivery Semantics & Durability:** At-least-once delivery; kono accepted event harano jabe na. 30-day delivery log retention.
   - **Security:** HMAC-SHA256 payload signature ar outbound SSRF protection.

**High-signal vs low-signal clarifying questions:**
"System ta ki scalable hobe?" — eta low-signal question; uttor shob shomoy "yes". Tar bodole jiggesh korun: *"Event loss acceptable naki strong durability dorkar?"*, *"Ordering per-endpoint mandatory naki best-effort?"*, *"Traffic ki steady naki flash-sale er shomoy 10x spike kore?"* ([Requirements & Estimation Drills](/track-16-interview-prep/02-requirements-estimation-drills)).

### 3.2 Step 2: Back-of-the-Envelope Estimation

Step 2 er ekta strict rule ache: **jodi ekta calculation kono architectural decision change na kore, tahole shei calculation korben na.** Full arithmetic shortcut gulo [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) e ache — ekhane amra dekhbo number theke decision kivabe tana hoy.

Amader Webhook Delivery System er 4 ta decision-driving number:

1. **Write & Delivery QPS:**
   - Ingestion: 10M events / 86,400 sec ≈ **116 avg QPS**. Assuming 5x burst traffic (flash sales, batch cron jobs) → **~580 peak ingestion QPS**.
   - Outbound deliveries: 20M / 86,400 sec ≈ **232 avg QPS** → with 5x burst + 15% retries → **~1,350 peak delivery QPS**.
   - *Decision unlocked:* 580 write QPS ekta tuned PostgreSQL 16 primary (easily 3,000–5,000 write QPS) comfortably handle korte pare. **Day 1 e write sharding dorkar nai.**
2. **Storage (30-day hot + 1-year archive):**
   - Average event JSON payload = 2 KB; metadata + delivery attempt rows = 1 KB → ~3 KB/event.
   - Daily storage: 10M × 3 KB = **30 GB/day**.
   - 30-day hot window: 30 × 30 GB = **900 GB (~1 TB)** (index + WAL overhead shoho ~1.8 TB).
   - *Decision unlocked:* Single NVMe volume e 30 din hot data fit kore, kintu `delivery_attempts` table **daily time-partitioning** korte hobe jate 30 din por `DROP PARTITION` millisecond e hoy (heavy `DELETE` + vacuum storm avoid korar jonno). 30 din por cold logs S3 te archive hobe.
3. **Network Bandwidth:**
   - Peak outbound: 1,350 req/sec × 2 KB ≈ **2.7 MB/sec (~22 Mbps)**.
   - *Decision unlocked:* Bandwidth kono bottleneck na; CDN ba dedicated media tier lagbe na.
4. **Cache Working Set:**
   - 10,000 merchants × 5 endpoints × 1 KB config = **50 MB**.
   - *Decision unlocked:* Puro active endpoint registry ekta chhoto Redis instance (even 256 MB) + in-memory short-TTL cache e easily fit kore. Read path e DB hit prai zero kora jabe.

Lokkho korun: 4 minute er math amader 4 ta concrete architectural decision diye dilo — kono guessing nai.

### 3.3 Step 3: API Design & Contracts

Internal box akar age system er public boundary freeze korun. API design klarity thakle downstream service ar client er moddhe contract clear thake ([REST API Design](/track-03-api-design/01-rest-api-design)).

Protiti API design e ei 5 ta jinis explicitly specify korte hoy:

1. **Protocol choice:** Public merchant API er jonno REST over HTTPS/JSON (universal tooling, easy debugging); internal producer theke ingestion service er jonno gRPC ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)) jodi ultra-low latency dorkar hoy.
2. **Core endpoints & semantics:**
   - `POST /v1/endpoints` → `201 Created` (register webhook URL + subscribed event types + signing secret returned once).
   - `POST /v1/events` → `202 Accepted` (async processing start hoyeche; `200 OK` na, karon delivery ekhono complete hoy nai).
   - `GET /v1/events/{event_id}/attempts?cursor=...&limit=50` → `200 OK` (cursor-based pagination; offset pagination deep page e slow).
3. **Idempotency contract:** `POST /v1/events` MUST accept an `Idempotency-Key` header (UUID). Network timeout e producer retry korle same `event_id` return hobe, duplicate webhook jabe na ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
4. **Error model & Rate limits:** Consistent JSON error envelope (`code`, `message`, `request_id`), `429 Too Many Requests` with `Retry-After` header ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)).
5. **Auth & Tenant Isolation:** `Authorization: Bearer <token>` theke `tenant_id` extract hobe — client body theke `tenant_id` trust kora jabe na (prevents cross-tenant data leak).

### 3.4 Step 4: Data Model & Storage Selection

Ekhane onekei ulto kaj kore: prothome "Ami MongoDB/Postgres nibo" bole, tarpor schema jor kore bosay. Shothik order holo: **Entities → Access Patterns → Storage Engine → Indexes & Partitioning.**

1. **Core entities:**
   - `webhook_endpoints`: `id`, `tenant_id`, `target_url`, `secret_ref`, `event_types[]`, `status`, `created_at`.
   - `webhook_events`: `id`, `tenant_id`, `idempotency_key`, `event_type`, `payload` (JSONB), `created_at`.
   - `delivery_attempts`: `id`, `event_id`, `endpoint_id`, `tenant_id`, `status`, `attempt_number`, `next_attempt_at`, `http_status`, `latency_ms`, `response_snippet`.
2. **Top access patterns (QPS + latency driven):**
   - *AP-1 (Write, 580 peak QPS):* Insert event + initial pending delivery rows atomically, enforcing uniqueness on `(tenant_id, idempotency_key)`.
   - *AP-2 (Read, 1,350 peak QPS):* Lookup active endpoints for `(tenant_id, event_type)` → served from Redis cache (50 MB working set).
   - *AP-3 (Write/Read, 1,350 peak QPS):* Worker claims due delivery attempts where `status IN ('pending', 'retrying') AND next_attempt_at <= NOW()`.
   - *AP-4 (Read, 100 QPS):* Merchant lists recent attempts for an event (`WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at DESC LIMIT 50`).
3. **Storage selection:**
   - AP-1 e atomic multi-row write (event + outbox/deliveries) ar strict uniqueness constraint dorkar → **PostgreSQL 16** fits naturally ([The Relational Model](/track-04-relational-databases/01-relational-model-and-normalization), [The NoSQL Landscape](/track-06-nosql-specialized-stores/01-nosql-landscape)).
   - Endpoint config lookup (AP-2) high read QPS, tiny footprint → **Redis** cache-aside.
   - Cold logs (> 30 days) → **S3 (Parquet/JSONL)** for cheap compliance storage.
4. **Indexes & Partitioning:**
   - Unique index on `webhook_events(tenant_id, idempotency_key)` for O(log N) idempotency enforcement.
   - Partial composite index on `delivery_attempts(next_attempt_at, id) WHERE status IN ('pending', 'retrying')` — index size chhoto thake karon completed row index e dhuke na ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).
   - Partition `delivery_attempts` by day on `created_at` for instant retention drops ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).

### 3.5 Step 5: High-Level Design

Ebar boxes ar arrows anar shomoy. Rule of thumb: **start with the simplest architecture that satisfies Step 1 NFRs and Step 2 numbers.** Prothome synchronous ingestion path ar asynchronous delivery path alada korun ([Async Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)).

Nicher sequence diagram ta dekhay kivabe ekta event 150ms er niche reliably accept hoy, ar tarpor background worker outbound HTTP delivery ar retry handle kore.

```mermaid
sequenceDiagram
  participant P as Producer Service
  participant GW as API Gateway
  participant ING as Ingestion API
  participant DB as PostgreSQL Primary
  participant Q as Message Queue
  participant W as Delivery Worker
  participant M as Merchant Endpoint

  P->>GW: POST /v1/events with Idempotency-Key
  GW->>ING: Forward after Auth and Rate Limit
  ING->>DB: BEGIN TX insert event + outbox row
  DB-->>ING: COMMIT OK
  ING-->>P: 202 Accepted with event_id
  Note over DB,Q: Outbox relay publishes event_id reliably
  DB->>Q: Publish delivery job
  Q->>W: Consume job message
  W->>M: POST signed webhook payload with 5s timeout
  alt HTTP 2xx received
    M-->>W: 200 OK
    W->>DB: Mark attempt succeeded
  else Timeout or HTTP 5xx
    M-->>W: 503 Service Unavailable
    W->>DB: Schedule retry with exponential backoff
  end
```

**High-level path walkthrough:**

1. **Synchronous Write Path (latency target 150ms p99):** Producer → API Gateway (TLS, JWT auth, per-tenant rate limit) → Stateless Ingestion API → PostgreSQL Primary (single ACID transaction e `webhook_events` + `outbox_jobs` insert) → `202 Accepted`. Ekhane kono third-party HTTP call nai, tai merchant server down thakleo amader ingestion p99 latency 15–30ms e steady thake.
2. **Reliable Queue Handoff (Zero Dual-Write Bug):** Ingestion API jodi DB write korar por alada kore SQS/Kafka te publish kore, tahole DB commit er por app crash hole event queue te jabe na. Tai **Transactional Outbox** pattern use kora hoy ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
3. **Asynchronous Delivery Path:** Outbox relay job queue te push kore; stateless Delivery Worker pool queue theke consume kore, Redis theke endpoint config + signing secret reference ney, HMAC-SHA256 sign kore, ar strict timeout (connect 2s, total 5s) diye merchant URL e POST kore.
4. **Read Path:** Merchant dashboard / API query gulo PostgreSQL Read Replica te jay, jate heavy status query primary write path e interfere na kore.

### 3.6 Step 6: Deep Dives, Bottlenecks & Failure Modes

Interview te Step 5 sesh hole junior ra thame; senior engineer nije thekei bole: *"Amader high-level design ta happy path e chole — ebar cholun eta ke bhangar cheshta kori."* Ei 5 ta dimension e design stress-test korun:

1. **Noisy Neighbor & Slow-Endpoint Poisoning (Head-of-Line Blocking):**
   - *Failure scenario:* Ekjon merchant er endpoint 5 second kore hang korche ar 500 error dicche. Tar 50,000 pending event jodi shared FIFO queue te jome, tahole shob worker thread shei ekjon broken merchant er pichone atke jabe — baki 9,999 healthy merchant er webhook delay hoye 30 minute hoye jabe!
   - *Fix:* Per-endpoint **concurrency cap** (e.g. max 10 in-flight requests per endpoint), **circuit breaker** (consecutive 50 failures → endpoint temporarily paused / routed to slow-lane retry queue), ar **fair queueing / tenant-weighted scheduling** ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns), [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).
2. **Retry Storms & Thundering Herd:**
   - *Failure scenario:* Merchant er server 10 minute down chilo; recovery er sathe sathe 10,000 failed job same second e retry korle merchant server abar crash kore.
   - *Fix:* Exponential backoff with **full jitter** (`random(0, min(cap, base * 2^attempt))`), max retry cap (e.g. 8 attempts over 24 hours), tarpor Dead-Letter Queue (DLQ) + merchant alert.
3. **Single Points of Failure & Availability Math:**
   - Ingestion API stateless → multiple pods across 3 Availability Zones.
   - PostgreSQL Primary → synchronous standby replica in a second AZ + automated failover (RTO 30–60s) to hit 99.95% availability ([High Availability & DR](/track-14-reliability-sre/04-high-availability-disaster-recovery)).
   - Redis down hole ki hobe? Circuit-break cache miss and fall back to Read Replica with request coalescing (singleflight) jate DB stampede na hoy ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
4. **Security Deep Dive (SSRF & Replay Attacks):**
   - *SSRF risk:* Malicious merchant target URL dite pare `http://169.254.169.254/latest/meta-data/` (AWS metadata) ba internal `10.0.0.5`.
   - *Fix:* Delivery worker ke dedicated egress VPC subnet e run kora, DNS resolve korar por IP check kore RFC1918 / loopback / link-local block kora, ar HTTP redirect disable kora ([Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling)).
   - *Replay protection:* Header e `X-Webhook-Timestamp` + `X-Webhook-Signature = HMAC_SHA256(secret, timestamp + "." + raw_body)` pathano; receiver 5 minute er purono timestamp reject korbe.
5. **Observability & Scale-to-10x Plan:**
   - Golden metrics: ingestion p99 latency, queue depth / lag age, delivery success rate per tenant, DLQ rate ([Observability Fundamentals](/track-13-observability/01-observability-fundamentals)).
   - 10x scale (100M events/day, ~6k peak ingestion QPS): move high-volume event payload to S3 + keep metadata in Postgres, or shard Postgres by `tenant_id` (consistent hashing) with dedicated shards for whale tenants.

### 3.7 Articulating Trade-offs Like a Senior Engineer

System design e kono choice-i free na. Evaluator ba staff reviewer dekhte chay apni ki **conscious trade-off** korchen naki random tech stack chhure marchen.

Protiti major decision e ei **4-part Trade-off Formula** use korun:

1. **Decision:** Ami ki choose korchi.
2. **Anchor:** Step 1 NFR ba Step 2 estimation er kon constraint eta ke justify kore.
3. **Rejected Alternative:** Ki alternative bhebechi ar keno bad dilam.
4. **Revisit Trigger:** Kon measurable threshold cross korle amra decision ta change korbo.

| Decision area | Weak (Junior phrasing) | Strong (Senior 4-part phrasing) |
|---|---|---|
| Primary DB | "Postgres bhalo ar popular, tai Postgres nibo." | "Amra Postgres 16 nichi karon peak write 580 QPS ar transactional outbox + unique idempotency key ACID dorkar. DynamoDB avoid korlam karon ad-hoc attempt filtering ar multi-row transaction cost beshi. Peak write 10,000 QPS cross korle `tenant_id` te shard korbo." |
| Message Queue | "Kafka use korbo karon Kafka fast." | "Amra SQS (plus dedicated slow-lane queue) nichi karon 1,350 peak QPS e managed queue operational burden zero rakhe ar per-message visibility timeout retry easy kore. Kafka reject korlam karon broker ops ar partition rebalancing overhead justify hoy na. 20,000+ QPS ba multi-consumer event replay lagle Kafka te move korbo." |
| Delivery Semantics | "Exactly-once delivery dibo." | "Network er upore true exactly-once possible na, tai amra at-least-once delivery + deterministic `event_id` idempotency token dicchi. Receiver dedup korle effectively-once behavior pawa jay, ar amader server side e complex two-phase commit avoid hoy." |

Ei phrase pattern gulo aro practice korte [Deep-Dive Questions & Trade-off Phrasebook](/track-16-interview-prep/04-deep-dive-questions-trade-off-phrasebook) ar [Building Blocks Decision Guide](/track-16-interview-prep/03-building-blocks-decision-guide) dekhun.

### 3.8 Common Anti-Patterns in Design Reviews and Interviews

Framework jana joto important, ei 6 ta anti-pattern chena ar avoid kora toto-i important:

1. **The Whiteboard Reflex (Solutioning First):** Prompt shonar 60 second er moddhe boxes aka shuru kora. Result: requirement miss, wrong scale assumptions, ar interview er 25 minute e redesign korte hoy.
2. **Orphan Math (Estimation Theater):** Board er konay 12 line QPS ar PB calculation kore tarpor shegulo ar ekbar-o mention na kora. Protiti number ke ekta design choice er sathe link korun.
3. **Buzzword Bingo / Resume-Driven Architecture:** 200 QPS system e Kubernetes + Istio + Kafka + Cassandra + GraphQL + Elasticsearch jor kore dhokano. Reviewer bujhe fele apni operational cost ar complexity bujhen na.
4. **Happy-Path Tunnel Vision:** Shudhu `200 OK` path explain kora — timeout, partial failure, retry duplicate, cache miss storm, ba schema migration niye ekta kotha-o na bola.
5. **Monologuing Without Check-ins:** Interviewer ba team reviewer er sathe alignment na niye 20 minute eka kotha bola. Protiti step sesh e 10 second pause kore jiggesh korun: *"Requirements ar scope ta ki thik ache? Ami ki estimation e jabo?"*
6. **Fence-Sitting (Refusing to Commit):** *"Amra Postgres-o nite pari, DynamoDB-o nite pari, Cassandra-o chole"* bole kono ekta pick na kora. Options compare korun, tarpor **clearly ekta recommend korun** ar keno sheta bolun.

## 4. Practical Examples (Code / SQL / Config)

Framework ta shudhu theory na — real project e Steps 3, 4, 5, ar 6 theke direct production artifacts ber hoy. Niche amader Webhook Delivery System er tin-ta concrete artifact dewa holo.

### 4.1 Step 3 Artifact: OpenAPI 3.1 Contract with Idempotency & Cursor Pagination

Step 3 e API contract lock korar production format holo OpenAPI 3.1 YAML. Ekhane `202 Accepted`, mandatory `Idempotency-Key`, rate-limit headers, ar cursor pagination explicitly define kora ache.

```yaml
# openapi.yaml — Step 3 output: versioned contract for Webhook Event Ingestion & Logs
openapi: 3.1.0
info:
  title: Webhook Delivery Platform API
  version: 1.0.0

paths:
  /v1/events:
    post:
      summary: Publish an event for asynchronous webhook delivery
      operationId: publishEvent
      security:
        - bearerAuth: []
      parameters:
        - name: Idempotency-Key
          in: header
          required: true
          description: Client-generated UUIDv4/UUIDv7 to safely retry without duplicate deliveries
          schema:
            type: string
            minLength: 16
            maxLength: 128
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [event_type, payload]
              properties:
                event_type:
                  type: string
                  pattern: "^[a-z]+\\.[a-z_]+$"
                  example: "payment.succeeded"
                payload:
                  type: object
                  additionalProperties: true
      responses:
        "202":
          description: Event durably persisted and queued for async delivery
          headers:
            X-RateLimit-Remaining:
              schema: { type: integer }
          content:
            application/json:
              schema:
                type: object
                required: [event_id, status, deduplicated]
                properties:
                  event_id: { type: string, format: uuid }
                  status: { type: string, enum: [accepted] }
                  deduplicated: { type: boolean }
        "409":
          description: Same Idempotency-Key reused with a different payload hash
        "429":
          description: Tenant rate limit exceeded; honor Retry-After header
          headers:
            Retry-After:
              schema: { type: integer }

  /v1/events/{event_id}/attempts:
    get:
      summary: List delivery attempts for an event using cursor pagination
      operationId: listDeliveryAttempts
      security:
        - bearerAuth: []
      parameters:
        - name: event_id
          in: path
          required: true
          schema: { type: string, format: uuid }
        - name: cursor
          in: query
          required: false
          description: Opaque base64 cursor from the previous page
          schema: { type: string }
        - name: limit
          in: query
          required: false
          schema: { type: integer, minimum: 1, maximum: 100, default: 50 }
      responses:
        "200":
          description: Paginated list of delivery attempts
```

Ei contract ta frontend, producer team, ar QA ke day 1 thekei parallel e kaaj shuru korte dey. Lokkho korun `409 Conflict` explicitly define kora ache — jodi keu same `Idempotency-Key` diye bhinno payload pathay, system silently ignore na kore client bug ta dhoriye dibe.

### 4.2 Step 4 Artifact: Access-Pattern-Driven PostgreSQL 16 Schema

Step 4 er output holo concrete DDL jekhane protiti index ekta specific access pattern (AP-1 theke AP-4) serve kore — kono speculative index nai.

```sql
-- schema.sql — Step 4 output: PostgreSQL 16 schema driven by AP-1 through AP-4

CREATE TABLE webhook_endpoints (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL,
    target_url   TEXT NOT NULL,
    secret_ref   TEXT NOT NULL, -- KMS / Vault key ID, never store raw plaintext secrets
    event_types  TEXT[] NOT NULL,
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Serves AP-2 fallback when Redis misses: lookup active endpoints for a tenant
CREATE INDEX idx_endpoints_tenant_active
    ON webhook_endpoints (tenant_id)
    WHERE is_active = TRUE;

CREATE TABLE webhook_events (
    id               UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL,
    idempotency_key  TEXT NOT NULL,
    payload_sha256   CHAR(64) NOT NULL, -- detects conflicting retries on the same key
    event_type       TEXT NOT NULL,
    payload          JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Serves AP-1: atomic duplicate prevention scoped strictly per tenant
    CONSTRAINT uq_events_tenant_idem UNIQUE (tenant_id, idempotency_key)
);

-- Partitioned by day so 30-day retention (Step 2: ~1 TB) drops partitions in milliseconds
CREATE TABLE delivery_attempts (
    id               UUID NOT NULL,
    event_id         UUID NOT NULL,
    endpoint_id      UUID NOT NULL,
    tenant_id        UUID NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('pending', 'retrying', 'succeeded', 'dead_letter')),
    attempt_number   SMALLINT NOT NULL DEFAULT 0,
    next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    http_status      SMALLINT,
    latency_ms       INTEGER,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- Serves AP-3: partial index stays tiny because succeeded/dead_letter rows are excluded
CREATE INDEX idx_attempts_due_work
    ON delivery_attempts (next_attempt_at, id)
    WHERE status IN ('pending', 'retrying');

-- Serves AP-4: merchant audit lookup ordered newest-first
CREATE INDEX idx_attempts_tenant_event
    ON delivery_attempts (tenant_id, event_id, created_at DESC);

-- Worker dequeue query (AP-3): safe across concurrent workers without lock contention
-- SELECT id, event_id, endpoint_id, attempt_number
-- FROM delivery_attempts
-- WHERE status IN ('pending', 'retrying')
--   AND next_attempt_at <= NOW()
-- ORDER BY next_attempt_at ASC
-- FOR UPDATE SKIP LOCKED
-- LIMIT 50;
```

Ekhane Step 2, Step 4, ar Step 6 er shongjog ta dekha jacche: Step 2 er 30 GB/day estimate er jonno `PARTITION BY RANGE (created_at)` neya hoyeche, AP-3 er jonno partial index + `FOR UPDATE SKIP LOCKED` use kora hoyeche jate 20 ta worker eki row niye lock contention na banay, ar `secret_ref` rekhe database dump leak holeo raw signing secret safe rakha hoyeche.

### 4.3 Step 5 & Step 6 Artifact: Idempotent Ingestion + Transactional Outbox (TypeScript)

Step 5 (synchronous ingestion + outbox) ar Step 6 (idempotency conflict check, timeout guard, deterministic error handling) ekshathe production TypeScript code e kemon dekhte hoy ta niche dekhun.

```ts
// ingest-event.ts — Step 5 & 6 output: atomic ingestion with idempotency & outbox
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

const MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB guard against oversized events
const TX_TIMEOUT_MS = 2_000;         // fail fast so ingestion stays under 150ms p99 budget

export interface PublishEventInput {
  tenantId: string;
  idempotencyKey: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export interface PublishEventResult {
  eventId: string;
  status: 'accepted';
  deduplicated: boolean;
}

export class IdempotencyConflictError extends Error {
  readonly statusCode = 409;
  constructor(idempotencyKey: string) {
    super(`Idempotency-Key "${idempotencyKey}" already used with a different payload`);
  }
}

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(bytes: number) {
    super(`Event payload (${bytes} bytes) exceeds limit of ${MAX_PAYLOAD_BYTES} bytes`);
  }
}

function hashPayload(serialized: string): string {
  return createHash('sha256').update(serialized).digest('hex');
}

export async function publishEvent(
  pool: Pool,
  input: PublishEventInput,
): Promise<PublishEventResult> {
  const serialized = JSON.stringify(input.payload);
  const payloadBytes = Buffer.byteLength(serialized, 'utf8');
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    throw new PayloadTooLargeError(payloadBytes);
  }

  const payloadHash = hashPayload(serialized);
  const newEventId = randomUUID();
  const client: PoolClient = await pool.connect();

  try {
    await client.query('BEGIN');
    // Enforce server-side statement timeout so a slow lock never exhausts the pool
    await client.query(`SET LOCAL statement_timeout = '${TX_TIMEOUT_MS}ms'`);

    // Attempt atomic insert; ON CONFLICT DO NOTHING avoids throwing on duplicate retries
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO webhook_events (id, tenant_id, idempotency_key, payload_sha256, event_type, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [newEventId, input.tenantId, input.idempotencyKey, payloadHash, input.eventType, serialized],
    );

    if (inserted.rowCount === 0) {
      // Key already exists — verify payload hash to distinguish safe retry from client bug
      const existing = await client.query<{ id: string; payload_sha256: string }>(
        `SELECT id, payload_sha256
         FROM webhook_events
         WHERE tenant_id = $1 AND idempotency_key = $2`,
        [input.tenantId, input.idempotencyKey],
      );
      await client.query('COMMIT');

      const row = existing.rows[0];
      if (!row || row.payload_sha256 !== payloadHash) {
        throw new IdempotencyConflictError(input.idempotencyKey);
      }
      return { eventId: row.id, status: 'accepted', deduplicated: true };
    }

    // Fan out initial pending attempts in the SAME transaction (eliminates dual-write loss)
    await client.query(
      `INSERT INTO delivery_attempts (id, event_id, endpoint_id, tenant_id, status)
       SELECT gen_random_uuid(), $1, e.id, $2, 'pending'
       FROM webhook_endpoints e
       WHERE e.tenant_id = $2
         AND e.is_active = TRUE
         AND $3 = ANY(e.event_types)`,
      [newEventId, input.tenantId, input.eventType],
    );

    await client.query('COMMIT');
    return { eventId: newEventId, status: 'accepted', deduplicated: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {
      // Preserve the original error if rollback also fails on a broken connection
    });
    throw err;
  } finally {
    client.release();
  }
}
```

Ei code ta dekhiye dey keno Step 6 er edge-case chinta design level ei korte hoy: `SET LOCAL statement_timeout` pool exhaustion atkay, `ON CONFLICT DO NOTHING` + `payload_sha256` safe retry ar client bug alada kore, ar single ACID transaction dual-write data loss completely eliminate kore.

## 5. System Designer's Trade-offs

Shob task er jonno full 6-step process chalano thik na — abar kono process na manleo disaster hoy. Niche 5 ta design methodology er comparison dewa holo:

| Approach | Time investment | Best suited for | Primary artifact | Risk of over-engineering | Risk of hidden failure |
|---|---|---|---|---|---|
| Full 6-Step Framework | 45 min (interview) or 1–2 weeks (RFC) | New services, public APIs, stateful/high-scale systems, L4–L6 interviews | Design Doc / RFC + ADRs + API spec | Low (if anchored to Step 2 numbers) | Very low |
| Lightweight 1-Page RFC / ADR | 2–4 hours | Scoped feature additions, library swaps, single-service refactors | 1-page Markdown ADR in repo | Very low | Low–Medium |
| Spike / Prototype-First | 1–3 days | Unknown technology, ML/performance uncertainty, unproven UX | Throwaway PoC + benchmark report | Very low | Medium (if PoC ships to prod) |
| Ad-hoc / Code-First | 0 upfront | Reversible tiny CRUD tasks, internal scripts, bug fixes | Pull Request | Zero | High for distributed systems |
| Big Design Up Front (BDUF) | 1–3 months | Regulated aerospace/banking cores with fixed multi-year contracts | 80-page specification document | Very high | High (assumptions go stale) |

### When to use the full 6-step framework

- Notun service, notun database, ba breaking public API launch korchen (irreversible "one-way door" decisions).
- Multiple team ba downstream system integrate korbe, tai contract age freeze kora dorkar.
- Strict NFR ache — high throughput (1,000+ QPS), low latency (p99 under 200ms), high availability (99.9%+), ba financial/compliance durability.
- Jekono technical system design interview (45–60 min).

### When NOT to use the full 6-step framework

- Chhoto, easily reversible change ("two-way door" — jemon ekta internal admin endpoint add kora ba CSS/logging tweak).
- Problem space ekhono foggy — age 1-day prototype/spike kore real latency ba API behavior measure kora dorkar.
- Emergency production outage mitigation — tokhon incident runbook follow kore age system stabilize korun, pore postmortem + RFC likhun.

### Pros

- **Eliminates blank-page paralysis:** Interview hok ba complex production project, porer step ki hobe sheta shob shomoy clear thake.
- **Evidence-driven architecture:** Protiti box ar database choice Step 1 NFR ba Step 2 estimation diye backed thake — opinion-based debate kome.
- **Early risk detection:** Step 6 stress-test implementation shuru korar agei SPOF, hot partition, ar dual-write bug dhoriye dey (design stage e fix korte 10 minute lage; production e fix korte 3 mash).

### Cons

- **Process theater risk:** Step gulo mechanically tick korle (numbers calculate kore use na korle) time waste hoy kintu design improve hoy na.
- **False sense of certainty:** Real production traffic shob shomoy estimation er cheye weird hoy — design doc er por load test na korle blind spot theke jay.
- **Slows down trivial work:** 20-line CRUD task e 2-week RFC process lagale engineering velocity nosto hoy.

### Alternatives

- **Evolutionary Architecture (Fitness Functions):** Minimal viable design diye launch kore automated SLO/latency/error-rate alerts diye dhire dhire bottleneck-driven refactor kora.
- **RFC-Lite (1-Pager):** Problem, proposed API/schema diff, 2 alternatives, ar rollback plan — 30 minute e lekha jay, medium-size feature er jonno ideal.
- **Event Storming + Domain-Driven Design:** Complex business workflow (e.g., multi-party fintech settlement) e Step 1–4 er age domain boundary bujhar jonno useful ([Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production & Review Pitfalls

- **Skipping NFRs and designing for imaginary scale.**
  *Symptom:* 3-month build er por 400 QPS er ekta internal tool er jonno 8 ta microservice ar monthly $18,000 cloud bill — ar deploy korte 45 minute lage.
  *Root cause:* Step 1 e peak traffic ar team constraint quantify na kore "future-proof" er name overkill architecture neya hoyeche.
  *Fix:* Protiti RFC er top e current QPS, 12-month projected QPS, ar latency/availability SLO likhun; current scale er 3–5x er beshi upfront build korben na, shudhu clean evolution path (revisit trigger) rakhun.

- **Orphan estimations disconnected from architecture.**
  *Symptom:* Design doc e sundor storage ar QPS table ache, kintu tar poreo 50 GB data er jonno multi-region Cassandra propose kora hoyeche.
  *Root cause:* Estimation ke ritual hisebe kora hoyeche, decision filter hisebe na.
  *Fix:* Protiti estimation row er pashe ekta "Architectural implication" column add korun (e.g. "580 write QPS → single Postgres primary sufficient").

- **Schema designed before access patterns.**
  *Symptom:* Launch er 2 shoptaho por retry polling query p99 latency 40ms theke 6.5s e jump kore, ar database CPU 100% e choke hoy.
  *Root cause:* Normalized ER diagram banano hoyeche kintu worker polling query (`status` + `next_attempt_at`) ba tenant-scoped pagination index check kora hoy nai.
  *Fix:* Step 4 e top 5–8 query SQL/pseudocode likhe `EXPLAIN (ANALYZE, BUFFERS)` plan verify kore tarpor schema approve korun.

- **Blocking the synchronous request path with slow external I/O.**
  *Symptom:* Ekjon third-party partner slow hole amader checkout ba ingestion API er worker pool 30 second e exhaust hoye shob user `504 Gateway Timeout` pay.
  *Root cause:* Step 5 e synchronous ingestion ar asynchronous delivery separate kora hoy nai.
  *Fix:* User-facing path e shudhu validation + durable DB/outbox persist rekhe `202 Accepted` return korun; external HTTP call, PDF generation, ar email sending background worker e pathan.

- **Ignoring noisy neighbors and failure cascades in Step 6.**
  *Symptom:* Ekjon enterprise customer bulk import chalale shared queue te 2M job jome, ar baki shob customer er real-time notification 40 minute delay hoy.
  *Root cause:* Deep dive e multi-tenant fairness, per-tenant quota, ar circuit breaker niye bhabha hoy nai.
  *Fix:* Per-tenant rate limit, per-destination concurrency cap, separate slow-lane retry queue, ar jittered exponential backoff design er first-class part korun.

- **Design doc drift after launch.**
  *Symptom:* 9 mash por incident er shomoy on-call engineer design doc dekhe Redis check kore, kintu actual production e 4 mash age Redis shoriye DynamoDB lagano hoyeche.
  *Root cause:* Design doc Google Drive e publish kore bhule jaowa hoyeche; post-launch change gulo ADR e record hoy nai.
  *Fix:* Architecture docs ar ADRs code repository te (`docs/adr/`) rakhun ar PR review checklist e "Architecture changed? Update ADR" enforce korun.

### 1-Minute Cheat Sheet

- **The 6 Steps in order:** 1. Requirements & Scope → 2. Estimation → 3. API Design → 4. Data Model → 5. High-Level Design → 6. Deep Dives & Bottlenecks.
- **45-min Interview pacing:** Step 1 (5–7m) · Step 2 (3–5m) · Step 3 (5–7m) · Step 4 (5–7m) · Step 5 (10–12m) · Step 6 (12–15m). Never spend 30 minutes on Steps 1–3.
- **Always state Out-of-Scope:** Ki banaben na sheta prothom 5 minute e clear kora seniority er strongest signal.
- **No orphan math:** Protiti QPS, storage, bandwidth, ba cache number theke ekta direct design conclusion tanun.
- **Access patterns before DB choice:** Age top read/write queries list korun, tarpor relational vs NoSQL ar index/partitioning decide korun.
- **Start simple, layer complexity on evidence:** Single DB + stateless API + cache + async queue prai 80% production problem solve kore; sharding ba Kafka shudhu number justify korle anben.
- **Stress-test your own diagram in Step 6:** SPOF, 10x scale, noisy neighbor, dual-write race, retry storm, security (SSRF/auth), ar observability check korun.
- **4-Part Trade-off Formula:** `Decision + Requirement/Number Anchor + Rejected Alternative + Revisit Trigger`.
- **Check in between steps:** Protiti phase sesh e reviewer ba interviewer er sathe 10 second align kore porer step e jan.
- **Avoid the top 3 killers:** Jumping straight to boxes (whiteboard reflex), buzzword over-engineering, ar refusing to commit to a clear recommendation.
