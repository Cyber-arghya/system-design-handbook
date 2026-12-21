---
title: "Idempotency, Timeouts & Retries in APIs"
description: "Why networks force retries, idempotency keys, natural vs synthetic idempotency, backoff with jitter, retry budgets, timeouts, and deadline propagation."
---

# Idempotency, Timeouts & Retries in APIs

> Distributed network e kono request 100% guarantee diye ekbar-i pouchabe na — packet harabe, server slow hobe, ar client retry korbei. Ei module e amra shikhbo kivabe idempotency, layered timeout, backoff with jitter, retry budget, ar deadline propagation diye API ke double-charge ar cascading outage theke bachano jay.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf) · [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce app e ekjon customer 4,500 takar ekta order er "Pay Now" button e click korlo. Mobile app ta `POST /v1/payments` request pathalo. Payment server ta bank gateway ke call kore 4,500 taka kete nilo ar database e transaction commit kore dilo. Kintu response ta mobile e pherar pothe user lift e dhuke gelo — 4G connection drop hoye gelo. 5 second por mobile app e timeout error dekhailo.

Ekhon mobile app ki korbe?

- **Jodi retry na kore:** user bhabbe payment fail hoyeche, abar "Pay Now" press korbe — account theke **9,000 taka (double charge)** kete jabe.
- **Jodi blindly auto-retry kore:** app nijei abar `POST /v1/payments` pathabe — abar **double charge**!
- **Jodi timeout na thake:** downstream bank API 2 minute hang korle apnar API server er shob worker thread ar DB connection atke jabe, ar puro checkout system freeze hoye jabe.
- **Jodi 10,000 user ekshathe timeout peye protiti 1 second por por retry kore:** downstream server ta recover howar aagei 10x traffic wave e abar crash korbe — etakei bole **retry storm**.

Ekta simple real-world analogy bhabun: apni ekta noisy restaurant e waiter ke bollen "ek plate biryani anen." Kintu bhir er shobde waiter kichu shunte pelen ki na, apni confirm na. Jodi apni abar bolen "ek plate biryani anen," duita plate chole ashte pare. Kintu jodi apni token number bole den — "Token `#482` er jonno ek plate biryani" — tahole apni 3 bar bolleo kitchen bujhbe eta same order, ar ekta plate-i pathabe. Ei token number ta-i API er **idempotency key**.

Keno network amader ei jhamelay fele? Single-process function call e duita outcome thake: **success** ba **failure**. Kintu network call e tinti outcome thake:

1. **Success:** request pouchalo, execute holo, response ferot elo.
2. **Definite failure:** request server e pouchay nai (connection refused) ba server execute korar aagei reject korlo (`400 Bad Request`).
3. **Unknown outcome (ambiguity):** connection reset holo ba timeout marlo. Client konodin-i sure hote parbe na request ta server e pouchanor aage haralo, server er moddhe crash korlo, naki commit howar por response ta rastay haralo.

Ei third state — **unknown outcome** — distributed system er ekta fundamental reality ([Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals)). Network transient blip (packet drop, rolling deployment e pod restart, BGP route flap, GC pause) protidin-i ghote. Tai reliable API banate hole **retries unavoidable**, ar retries safe korte hole **idempotency mandatory**, ar retries ke system killer howa theke atkate hole **timeouts, jitter, retry budgets, ar deadline propagation** mandatory.

Real-world production e Stripe, Adyen, AWS S3/DynamoDB, Uber, ar bKash er moto protiti mission-critical platform ei charta pillar eksathe chalay. Eder ekta bad dilei financial loss ba cascading outage dekha dey.

## 2. Architecture & Visual Diagram

Nicher sequence diagram ta dekhay kivabe ekta payment API `Idempotency-Key` header, atomic lock, payload hash verification, ar response replay use kore network drop er poreo exactly-once business effect ensure kore.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client App
  participant GW as API Gateway
  participant API as Payment Service
  participant DB as PostgreSQL (Idempotency + Ledger)

  C->>GW: POST /v1/payments (Idempotency-Key uuid-91a, Deadline 3000ms)
  GW->>API: Forward request (Remaining 2950ms)
  API->>DB: BEGIN TX + INSERT idempotency_keys (status IN_PROGRESS, req_hash)
  DB-->>API: Lock acquired (1 row inserted)
  API->>DB: INSERT ledger_entries (-4500 BDT) + UPDATE idempotency_keys (COMPLETED, 201 JSON)
  API->>DB: COMMIT TX
  DB-->>API: Committed
  API-->>GW: 201 Created (payment_id pay_77)
  GW--xC: Network drop / client read timeout at 3000ms

  Note over C: Client waits exponential backoff + full jitter (e.g. 420ms)

  C->>GW: Retry POST /v1/payments (Same Idempotency-Key uuid-91a)
  GW->>API: Forward retry request
  API->>DB: SELECT status, req_hash, response_code, response_body FROM idempotency_keys
  DB-->>API: Found COMPLETED + matching req_hash
  API-->>GW: Replay cached 201 Created (payment_id pay_77)
  GW-->>C: 201 Created (No duplicate charge)
```

**Diagram walkthrough:**

- **Steps 1–2:** Client request er sathe ekta unique `Idempotency-Key` (`uuid-91a`) ar overall timeout budget pathay. Gateway request forward korar shomoy elapsed time bad diye remaining deadline pass kore.
- **Steps 3–4:** Payment Service database transaction er bhitore `idempotency_keys` table e `IN_PROGRESS` row insert kore request payload er SHA-256 hash shoho. Unique constraint ensure kore ekshomoye duita concurrent request ek-i key niye dhukte parbe na.
- **Steps 5–7:** Business mutation (`ledger_entries`) ar idempotency record update (`COMPLETED` + serialized `201` response) **eki ACID transaction** e commit hoy. Fole ledger write hoyeche kintu idempotency record save hoy nai — emon half-baked state kokhono hobe na.
- **Step 9:** Response ta network e haraye jay, client timeout khay. Client **exponential backoff with full jitter** wait kore same key diye retry kore.
- **Steps 10–14:** Retry request ashar por service key ta lookup kore, payload hash match check kore, ar `COMPLETED` dekhe kono notun ledger write charai stored `201 Created` response replay kore dey.

## 3. Deep Dive & Working Mechanism

### 3.1 Why Networks Force Retries (and Safe vs Idempotent Methods)

Distributed communication e duita node er moddhe kono shared memory nai — shob kotha unreliable wire diye jay ([Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)). Production traffic e 0.01%–0.5% request transient karone fail kora khub normal:

- **Transport & infrastructure blips:** TCP packet loss, NAT gateway idle eviction, load balancer target drain during Kubernetes rolling deploy.
- **Transient server overload:** 200ms JVM/Go GC pause, primary database failover (5–15 seconds blip), sudden micro-burst e connection pool exhaustion.

Ei transient failure gulo user ke direct error hisebe dekhale 99.9% SLO meet kora osombhob. Tai client SDK ba service mesh retry kore. Kintu retry korar aage HTTP semantics bojha joruri ([REST API Design](/track-03-api-design/01-rest-api-design)):

- **Safe methods (`GET`, `HEAD`, `OPTIONS`):** server state change kore na — blindly retry kora safe.
- **Naturally idempotent methods (`PUT`, `DELETE`):** ekbar chalale ja state hoy, 10 bar chalaleo tai thake (`f(f(x)) = f(x)`).
- **Non-idempotent methods (`POST`, `PATCH`):** protibar notun resource create kore ba delta apply kore (`balance = balance - 100`). Ei gulote retry korle duplicate side-effect hoy — jodi na amra idempotency mechanism add kori.

> **Important nuance:** `DELETE /orders/123` prothom bar `204 No Content` ar ditiyo bar `404 Not Found` dileo eta idempotent — karon server er **end state** same (order ta ar exist kore na). Status code identical howa idempotency er strict shortho na, kintu API usability er jonno synthetic idempotency replay korle identical response dewa better UX dey.

### 3.2 Natural vs Synthetic Idempotency

Engineering e idempotency dui bhabe achieve kora jay:

#### Natural Idempotency

Operation tar mathematical ba domain design-i emon je bar bar chalale kono extra effect hoy na — alada `idempotency_keys` table lagena.

1. **Absolute state assignment (PUT semantics):** `UPDATE users SET email = 'a@b.com' WHERE id = 42`. 5 bar run korleo email `'a@b.com'`-i thakbe. Compare korun relative operation er sathe: `UPDATE accounts SET balance = balance - 500` — eta naturally non-idempotent!
2. **Domain unique constraints (Upsert / Deduplication):** Client jodi domain-level unique ID generate kore (jemon `order_id` ba `event_id`), tahole `INSERT INTO payments (order_id, amount) VALUES ($1, $2) ON CONFLICT (order_id) DO NOTHING` database level ei duplicate atke dey.
3. **Conditional updates & Optimistic Concurrency Control (OCC):** `UPDATE inventory SET qty = qty - 1, version = version + 1 WHERE sku = 'SKU-9' AND version = 14`. Ditiyo retry jokhon `version = 14` niye ashe, tokhon `0 rows updated` hoy karon version already `15`. REST e `If-Match: "etag-v14"` header diyei eta kora jay ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
4. **Monotonic state machines:** Order state transition jodi strictly `PENDING -> PAID -> SHIPPED` hoy, tahole `UPDATE orders SET status = 'PAID' WHERE id = $1 AND status = 'PENDING'` ekbar-i match korbe.

#### Synthetic (Key-Based) Idempotency

Jokhon domain operation naturally idempotent kora jay na — jemon `POST /v1/charges` (same customer ek-i amount diye 2 minute por abar arekta coffee kinte pare!) ba external third-party payment gateway call — tokhon amra **synthetic idempotency** use kori. Client protiti logical user action er jonno ekta random opaque token (`Idempotency-Key: <UUIDv4 or ULID>`) generate kore header e pathay, ar server shei key er against e execution lock ar final response store kore rakhe.

**Best practice — Defense in Depth:** Production payment ba order system e duita eksathe use kora hoy: API layer e **synthetic idempotency key** (exact response replay er jonno), ar database layer e **natural unique constraint** (jemon `UNIQUE (order_id, attempt_no)`) jate idempotency key expire hoye geleo ba cache flush holeo duplicate row insert na hoy.

### 3.3 Idempotency Keys Under the Hood: Storage, State Machine, TTL & Replay

Idempotency key implementation dekhte simple lagleo edge case onek. Nicher state machine ta protiti transition clear kore:

```mermaid
stateDiagram-v2
  [*] --> NEW: Request arrives with Idempotency-Key
  NEW --> IN_PROGRESS: Atomic INSERT lock + req_hash
  IN_PROGRESS --> IN_PROGRESS: Concurrent retry returns 409 Conflict
  IN_PROGRESS --> COMPLETED: Business TX commits + save response
  IN_PROGRESS --> DELETED: Transient 5xx or lock timeout rollback
  DELETED --> NEW: Client retries safely
  COMPLETED --> COMPLETED: Retry with matching req_hash replays stored response
  COMPLETED --> REJECTED_422: Retry with mismatched req_hash returns 422
  COMPLETED --> EXPIRED: TTL elapsed (e.g. 24h to 7d)
  EXPIRED --> [*]
```

Step-by-step internal mechanics:

1. **Key scoping (Multi-tenant isolation):** Key ta kokhono globally unique dhorben na! Always scope korun `(tenant_id / user_id, endpoint_or_method, idempotency_key)` diye. Na hole User A ar User B accidentally same simple key (`"order-1"`) pathale User B User A er payment response dekhe felbe — eta ekta severe security leak!
2. **Payload fingerprinting (Request hash validation):** Client jodi `Idempotency-Key: k1` diye prothom bar `amount: 100` pathay, ar bug er karone same `k1` diye ditiyo bar `amount: 500` pathay, server blindly `amount: 100` er cached `201` replay korle customer silently wrong amount er confirmation pabe. Tai server request method + path + canonicalized JSON body er `SHA-256` hash store kore. Retry e hash mismatch hole immediately `422 Unprocessable Entity` (ba `400`) return korte hobe.
3. **Concurrent in-flight lock (`IN_PROGRESS` handling):** User button e 200ms er moddhe double-click korlo, ba impatient client 500ms ei retry pathalo jokhon prothom request ekhono cholche. Atomic `INSERT ... ON CONFLICT DO NOTHING` (Postgres) ba `SET key val NX EX 30` (Redis) ensure kore shudhu ekta worker execute korbe. Ditiyo request jokhon `status = IN_PROGRESS` dekhe:
   - **Option A (Recommended):** Immediately `409 Conflict` + `Retry-After: 1` return korun (Stripe ei pattern use kore). Client ektu pore retry kore `COMPLETED` response peye jabe.
   - **Option B:** Short wait/poll (200ms–500ms) kore check korun complete holo ki na — kintu eta server thread hold kore rakhe, high concurrency te dangerous.
4. **Stale lock recovery:** Prothom worker `IN_PROGRESS` row insert kore `OOMKilled` hoye crash korlo! Jodi lock er kono lease expiry (`locked_at`) na thake, oi key ta chirodin `IN_PROGRESS` hoye atke thakbe. Tai `locked_at + lease_duration` (jemon 60 seconds) par hoye gele lock stale hisebe consider kore takeover ba cleanup korar rule thakte hobe — tobe **same DB transaction** e PostgreSQL use korle crash korle transaction automatically rollback hoye `IN_PROGRESS` row muche dey! (External API call thakle transaction hold kora jay na, tokhon lease + recovery point dorkar hoy — dekhun [Design a Payment System (Stripe)](/track-15-case-studies/10-payment-system)).
5. **Which responses to cache vs discard:**
   - **Cache & replay:** Shob `2xx` (`200`, `201`, `202`) ar deterministic client error (`400`, `402 Payment Required`, `404`, `422`).
   - **Do NOT cache (delete/rollback key):** Transient server error (`500`, `502`, `503`, `504`) ar `429 Too Many Requests`. Jodi apni `503` cache kore felun, tahole client 24 ghonta retry korleo same `503` pabe!
6. **Storage choice & TTL:**
   - **PostgreSQL (same DB as business data):** Atomic ACID guarantee! Business write ar idempotency completion ek-i transaction e commit hoy ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)). Con: write IOPS bare ar purono key prune korte partition drop ba background vacuum lage.
   - **Redis:** Sub-millisecond latency ar built-in `EX` TTL ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Con: Redis ar Postgres alada system — Postgres commit howar por Redis crash korle ba eviction (`allkeys-lru`) hole duplicate execution er window toiri hoy (dual-write problem). Tai financial write e Redis shudhu fast pre-filter ba dedicated persistent Redis with `noeviction` + DB unique constraint er sathe use korun.
   - **TTL sizing:** Typical window **24 hours** (Stripe default) theke **7 days** (offline mobile sync ba webhook retry er jonno — [Webhooks & Outbound Event Delivery](/track-03-api-design/08-webhooks)). Chhoto TTL (jemon 5 min) rakhle slow webhook retry ba flaky mobile network duplicate create kore; infinite TTL rakhle table terabyte hoye index bloat hoy. Daily time-partitioned table (`PARTITION BY RANGE (created_at)`) use korle purono partition `DROP TABLE` kore millisecond e clean kora jay without vacuum pain.

### 3.4 Exponential Backoff with Jitter

Retry korar shomoy sobcheye boro bhul holo **immediate retry** ba **fixed-interval retry** (jemon protiti 1s por por). Downstream service jokhon overloaded thake, fixed retry thik same second e abar hammer kore.

**Exponential backoff** protiti failed attempt er por wait time double kore dey, ekta upper `cap` porjonto:

```text
raw_delay = min(max_cap, base_delay * 2^attempt)

Example (base = 100ms, cap = 10,000ms):
  attempt 0 -> 100ms
  attempt 1 -> 200ms
  attempt 2 -> 400ms
  attempt 3 -> 800ms
  attempt 4 -> 1,600ms
  attempt 5 -> 3,200ms
```

Kintu **pure exponential backoff-eo ekta boro trap ache: synchronized thundering herd.** Dhorun `12:00:00.000` e ekta database failover holo ar 5,000 ta client request fail korlo. Sob client ekshathe `100ms` por (`12:00:00.100`) retry korbe — abar crash! Tarpor sobai ekshathe `200ms` por (`12:00:00.300`) retry korbe — abar crash! Wave gulo aligned hoye thake.

Er solution holo **jitter (randomization)** — retry time gulo ke window er bhitore spread kore dewa. AWS Architecture Blog er classic simulation tinti jitter algorithm compare koreche:

1. **Full Jitter (Recommended default):**
   ```text
   sleep = random_between(0, min(cap, base * 2^attempt))
   ```
   Wait time ke `0` theke exponential ceiling porjonto uniformly spread kore. Simulation e dekhano hoyeche Full Jitter **lowest total server work** ar fastest cluster recovery dey, karon spike gulo flat hoye jay.
2. **Equal Jitter:**
   ```text
   temp  = min(cap, base * 2^attempt)
   sleep = (temp / 2) + random_between(0, temp / 2)
   ```
   Protibar at least half backoff wait guarantee kore — ultra-short 2ms retry avoid korte chaile useful, kintu server work Full Jitter er cheye ektu beshi.
3. **Decorrelated Jitter:**
   ```text
   sleep = min(cap, random_between(base, prev_sleep * 3))
   ```
   Previous sleep er upor depend kore next random range baray — long retry chain e bhalo spread dey.

**Retryability rules & `Retry-After`:**

- **Retry korun:** Network connect/reset/timeout error (safe/idempotent call e), HTTP `408 Request Timeout`, `429 Too Many Requests`, `502 Bad Gateway`, `503 Service Unavailable`, `504 Gateway Timeout`, gRPC `UNAVAILABLE` ar `RESOURCE_EXHAUSTED` (with backoff).
- **Kokhono retry korben na:** `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `409 Conflict` (unless explicitly idempotency in-progress), `422 Unprocessable Entity`, `501 Not Implemented`. Egulo 100 bar retry korleo fail korbe — shudhu CPU ar bandwidth noshto hobe.
- **`Retry-After` honor korun:** Rate limiter (`429`) ba overloaded server (`503`) jodi `Retry-After: 5` header pathay ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)), tahole apnar backoff calculation er bodole server er dewa duration (plus small positive jitter) follow korun.

### 3.5 Retry Budgets & Retry Storms

Microservices architecture e **per-request retry limit** (`max_retries = 3`) thakleo system dhongsho hoye jete pare. Keno? **Retry amplification** er karone!

Hishab ta dekhun: dhorun ekta 4-tier call chain ache `Gateway -> Order -> Pricing -> Inventory`. Protiti hop e `max_retries = 3` (mane total `1 + 3 = 4` attempts).

```text
1 request hits Gateway
  -> Gateway calls Order up to 4 times
    -> Each Order call calls Pricing up to 4 times (4 x 4 = 16)
      -> Each Pricing call calls Inventory up to 4 times (4 x 4 x 4 = 64)
```

Normal traffic e Inventory jodi 1,000 QPS handle kore, ar ekta 5-second slowness e latency timeout cross kore, tahole suddenly Inventory er upor **64,000 QPS** achre porbe! Even jodi original bug ta 5 second por thik hoye jay, ei 64x retry storm Inventory ke 100% CPU te pin kore rakhbe — etakei SRE bhashay **metastable failure** bole. System nijer retry diye nijeke DDoS korche!

Ei problem theke bachar tinti proven mechanism:

1. **Retry Budgets (Token Bucket per Client):**
   Fixed per-request retry count er pashe ekta **client-wide retry budget** boshan (Google SRE, Envoy Proxy, ar Twitter Finagle ei pattern popular koreche).
   - **Rule:** Total outgoing traffic er maximum **10%–20%** retry hote parbe.
   - **Mechanic:** Protiti normal (first-attempt) request token bucket e `0.1` token (for 10% budget) ba `0.2` token (for 20% budget) deposit kore, ekta max cap porjonto (jemon 100 tokens). Protiti retry `1.0` token withdraw kore. Token 0 hoye gele client retry bondho kore immediate error return kore.
   - **Low-traffic floor (`min_retry_concurrency`):** Jodi raat 3 tay traffic matro 2 QPS hoy, tahole 10% budget e 1 ta retry-o kora jabe na. Tai budget er sathe ekta small floor rakha hoy (jemon `min_retry_concurrency = 3`), jate low-QPS transient blip retry hote pare, kintu overload e storm na hoy.
2. **Retry at a Single Layer Only:**
   Multi-hop call chain e **protiti layer e retry enable korben na**. Generally retry korun ekdom **outermost caller** e (jemon Edge/Client) athoba ekdom **leaf dependency call** e (jemon single stateless DB read). Intermediate service gulo fail fast kore error propagate korbe.
3. **Combine with Circuit Breakers & Load Shedding:**
   Retry budget retry volume cap kore, ar **circuit breaker** downstream 100% dead thakle primary traffic-o stop kore dey ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns), [Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

### 3.6 Client-Side vs Server-Side Timeouts

Timeout chara network call likha mane production e time bomb boshano. Onek popular library default e **no timeout (infinite wait)** dey — jemon Go er `http.DefaultClient` (`Timeout: 0`) ba PostgreSQL er default `statement_timeout = 0`. Ekta downstream service hang korle apnar thread pool, file descriptor, ar DB connection pool 100% full hoye puro fleet crash korbe.

Timeouts ke duita perspective theke layer kore configure korte hoy:

#### Client-Side Timeouts (Granular Phase Control)

Ekta HTTP/RPC request er protiti phase er alada failure mode ache, tai shudhu ekta coarse total timeout enough na:

| Timeout Phase | Ki control kore | Typical Internal RPC | Typical External API |
|---|---|---|---|
| **DNS lookup timeout** | Hostname resolve er wait | 200ms–500ms | 1s–2s |
| **TCP connect timeout** | 3-way handshake complete howar wait | 200ms–500ms | 1s–3s |
| **TLS handshake timeout** | Certificate exchange & cipher negotiation | 500ms–1s | 2s–3s |
| **Response header (TTFB) timeout** | Server theke prothom header ashar wait | 500ms–2s | 5s–15s |
| **Read / Idle body timeout** | Streaming body chunk er majher gap | 1s–2s | 5s–10s |
| **Overall request timeout** | End-to-end hard wall-clock limit | 1s–3s | 10s–30s |

**Keno granular timeout joruri?** Dhorun apnar overall timeout 10 seconds, ar ekta dead host e TCP SYN packet silently drop hocche. Jodi TCP connect timeout `500ms` set kora thake, apni 500ms ei fail kore onno healthy backend e failover korte parben — 10 second wait korte hobe na!

#### Server-Side Timeouts (Self-Protection)

Client er timeout er upor server kokhono depend korbe na — malicious ba misconfigured client 10 minute open connection rakhte pare (Slowloris attack).

- **Edge / Reverse Proxy (Nginx / Envoy):** `client_header_timeout` (slow header attack atkay), `client_body_timeout`, `proxy_connect_timeout`, `proxy_read_timeout`.
- **Application Handler Timeout:** Go te `http.Server{ReadHeaderTimeout, IdleTimeout}` + handler e `context.WithTimeout`; Node.js e `server.headersTimeout`, `server.requestTimeout`, ar `AbortSignal.timeout()`.
- **Database Timeouts:** PostgreSQL e **`statement_timeout`** (ekta query max koto khon cholbe, jemon `2000ms`) ar **`lock_timeout`** (row/table lock er jonno max koto khon wait korbe, jemon `500ms`). `lock_timeout` khub critical — na hole ekta slow migration `ALTER TABLE` er pichone 500 ta query queue hoye DB freeze kore dey!

**Timeout value kivabe choose korben?**
Kono shomoy average ba p50 latency dekhe timeout set korben na ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)). Jodi ekta service er p50 = 20ms, p99 = 180ms, p99.9 = 450ms hoy, ar apni timeout 200ms set koren, tahole healthy traffic er 1% request falto timeout khabe ar retry storm trigger korbe! Rule of thumb: **timeout = 2x to 3x of healthy p99** (ekhane ~500ms–600ms), ar protiti downstream dependency er sum parent er timeout er cheye chhoto hote hobe.

### 3.7 Deadline Propagation

Dhorun ekta user checkout request er overall SLA holo **2,000ms**. Ekhon ki hoy jodi protiti service nijer hardcoded relative timeout use kore vs deadline propagate kore:

```mermaid
flowchart LR
  C["Client (Budget 2000ms)"] -->|"Remaining 1950ms"| GW["API Gateway (50ms spent)"]
  GW -->|"Remaining 1400ms"| ORD["Order Service (550ms spent)"]
  ORD -->|"Remaining 600ms"| INV["Inventory Service (800ms spent)"]
  INV -->|"statement_timeout 550ms"| DB[("PostgreSQL")]
```

**Hardcoded relative timeout er problem (Zombie Work):**
Dhorun Gateway er timeout `2,000ms`, Order Service er downstream call timeout `1,500ms`, ar Inventory Service er DB query timeout `1,500ms`. Order Service jodi slow hoye `1,400ms` lagay, tarpor Inventory ke call kore — Inventory `1,000ms` por DB theke result ane. Total time = `2,400ms`. Kintu Gateway already `2,000ms` e client ke `504 Gateway Timeout` diye connection close kore diyeche! Inventory er `1,000ms` CPU, network, ar DB query pura **zombie work** — result ta keu receive-i korlo na! High load e ei zombie work gulo cascade kore pura cluster ke clog kore fele.

**Deadline propagation kivabe kaaj kore:**

1. **Ingress e budget set:** Edge / API Gateway request dhokar shomoy absolute deadline (`now + 2000ms`) calculate kore.
2. **Wire format — Remaining Duration vs Absolute Timestamp:**
   - **Absolute timestamp** (jemon `X-Deadline-Epoch-Ms: 1797672602450`) pathale Service A ar Service B er clock er moddhe jodi 400ms NTP drift thake ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)), tahole Service B erroneously bhabte pare deadline already par hoye gese!
   - **Remaining duration** (jemon gRPC er native `grpc-timeout: 1400m` ba HTTP header `X-Deadline-Remaining-Ms: 1400`) clock skew immune! Sender pathanor thik aage `remaining = deadline - monotonic_now()` compute kore (optional small network RTT buffer bad diye), ar receiver peyei nijer local monotonic clock diye `local_deadline = monotonic_now() + remaining` set kore ney.
3. **Hop-by-hop clamping:** Konoi downstream service nijeder configured timeout er cheye boro deadline accept korbe na: `effective_timeout = min(local_max_timeout, incoming_remaining_deadline)`.
4. **Minimum viable budget check (Fail Fast):** Inventory Service jokhon dekhe `incoming_remaining_deadline = 15ms`, kintu tar ekta SQL query er minimum p50-i `25ms`, tokhon DB ke hit korar kono mane nai — immediately `504` / `DEADLINE_EXCEEDED` return kore load shed korun.
5. **Cancellation down to the database:** Request context expire hole (`ctx.Done()` in Go, `AbortSignal` in Node.js) driver database e query cancel signal pathay ar Postgres e `SET LOCAL statement_timeout` query take kill kore row lock chhere dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Transactional Idempotency Key Implementation (PostgreSQL 16 + TypeScript)

Prothome PostgreSQL 16 e `idempotency_keys` table design kori. Lokkho korun: primary key `(tenant_id, idempotency_key)` multi-tenant isolation dey, `request_hash` payload mismatch dhore, ar `expires_at` index cleanup fast kore.

```sql
-- idempotency_keys.sql — PostgreSQL 16 schema for atomic synthetic idempotency
CREATE TABLE idempotency_keys (
  tenant_id       TEXT        NOT NULL,
  idempotency_key TEXT        NOT NULL,
  request_hash    CHAR(64)    NOT NULL, -- SHA-256 hex digest of method + path + canonical body
  status          TEXT        NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_status SMALLINT,             -- HTTP status code to replay (e.g., 201, 402, 422)
  response_body   JSONB,                -- Serialized JSON response payload
  locked_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key)
);

-- Supports efficient background pruning of expired keys (e.g., hourly job)
CREATE INDEX idx_idempotency_keys_expires_at ON idempotency_keys (expires_at);
```

Ebar Node.js 20+ (TypeScript) e handler dekhi je **ek-i database transaction** er bhitore lock acquire, business ledger write, ar idempotency response save kore. Jodi kono transient `5xx` hoy, transaction rollback hoye key free hoye jay jate client safely retry korte pare.

```ts
// payment-idempotency.ts — Atomic PostgreSQL idempotency wrapper (Node.js 20+ / pg)
import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

const IDEMPOTENCY_TTL_HOURS = 24;
const LOCK_TIMEOUT_MS = 500;
const MIN_VIABLE_BUDGET_MS = 50;

export interface PaymentRequest {
  tenantId: string;
  idempotencyKey: string;
  orderId: string;
  amountCents: number;
  currency: string;
  remainingDeadlineMs: number;
}

export interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
  replayed?: boolean;
}

function hashPayload(orderId: string, amountCents: number, currency: string): string {
  // Canonical string ensures field-order independence for hash comparison
  const canonical = JSON.stringify({ amountCents, currency, orderId });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export async function createPaymentIdempotently(
  pool: Pool,
  req: PaymentRequest
): Promise<ApiResponse> {
  // 1. Fail fast if propagated deadline is already too small to complete DB work
  if (req.remainingDeadlineMs < MIN_VIABLE_BUDGET_MS) {
    return { status: 504, body: { error: 'DEADLINE_EXCEEDED', message: 'Insufficient budget' } };
  }

  const reqHash = hashPayload(req.orderId, req.amountCents, req.currency);
  const client: PoolClient = await pool.connect();

  try {
    await client.query('BEGIN');

    // 2. Propagate remaining deadline directly into PostgreSQL statement & lock timeouts
    const statementTimeoutMs = Math.max(MIN_VIABLE_BUDGET_MS, Math.floor(req.remainingDeadlineMs - 20));
    await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);

    // 3. Attempt atomic lock insertion; ON CONFLICT DO NOTHING detects existing keys safely
    const insertRes = await client.query(
      `INSERT INTO idempotency_keys (tenant_id, idempotency_key, request_hash, status, expires_at)
       VALUES ($1, $2, $3, 'IN_PROGRESS', NOW() + ($4 || ' hours')::INTERVAL)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [req.tenantId, req.idempotencyKey, reqHash, IDEMPOTENCY_TTL_HOURS]
    );

    if (insertRes.rowCount === 0) {
      // Key already exists — inspect its state and payload hash
      const existingRes = await client.query(
        `SELECT request_hash, status, response_status, response_body
         FROM idempotency_keys
         WHERE tenant_id = $1 AND idempotency_key = $2`,
        [req.tenantId, req.idempotencyKey]
      );
      await client.query('ROLLBACK');

      const record = existingRes.rows[0];
      if (!record) {
        // Concurrent request rolled back right before our SELECT — safe to retry
        return { status: 409, body: { error: 'CONCURRENT_RETRY', message: 'Please retry' } };
      }
      if (record.request_hash !== reqHash) {
        return {
          status: 422,
          body: { error: 'IDEMPOTENCY_PARAM_MISMATCH', message: 'Key reused with different payload' },
        };
      }
      if (record.status === 'IN_PROGRESS') {
        return {
          status: 409,
          body: { error: 'REQUEST_IN_PROGRESS', message: 'Original request still processing' },
        };
      }
      // Replay exact stored response without touching ledger
      return { status: record.response_status, body: record.response_body, replayed: true };
    }

    // 4. Execute core business write inside the SAME ACID transaction
    // Natural idempotency backup: payments table also has UNIQUE (tenant_id, order_id)
    const payRes = await client.query(
      `INSERT INTO payments (tenant_id, order_id, amount_cents, currency, status)
       VALUES ($1, $2, $3, $4, 'CAPTURED')
       RETURNING payment_id, created_at`,
      [req.tenantId, req.orderId, req.amountCents, req.currency]
    );

    const responseBody = {
      paymentId: payRes.rows[0].payment_id,
      orderId: req.orderId,
      amountCents: req.amountCents,
      currency: req.currency,
      status: 'CAPTURED',
    };

    // 5. Mark idempotency key COMPLETED and persist response atomically
    await client.query(
      `UPDATE idempotency_keys
       SET status = 'COMPLETED', response_status = 201, response_body = $3
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [req.tenantId, req.idempotencyKey, JSON.stringify(responseBody)]
    );

    await client.query('COMMIT');
    return { status: 201, body: responseBody, replayed: false };
  } catch (err) {
    // Transient DB / timeout error: ROLLBACK automatically deletes IN_PROGRESS row so retries succeed
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
```

Ei pattern er beauty holo **zero dual-write gap**: `payments` table e row insert ar `idempotency_keys` e `COMPLETED` update eki `COMMIT` e hoy. Server crash korle ba `statement_timeout` fire korle PostgreSQL pura transaction rollback kore dey — kono orphan `IN_PROGRESS` lock thake na, ar duplicate payment-o hoy na. Note: jodi external bank API call korte hoy (ja DB transaction er moddhe rakha uchit na karon lock hold kore), tokhon transactional outbox ba multi-phase recovery point pattern use korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

### 4.2 Resilient HTTP Client: Granular Timeouts, Full Jitter & Retry Budget (Go 1.22+)

Nicher Go client ta ekshathe char-ti production safeguard implement kore: granular TCP/TLS/header timeouts, **Full Jitter** exponential backoff, **10% token-bucket retry budget** with low-traffic floor, `Retry-After` header support, ar **deadline propagation** via `X-Deadline-Remaining-Ms`.

```go
// resilient_client.go — Production HTTP client with granular timeouts,
// full-jitter backoff, token-bucket retry budget, and deadline propagation.
package apiclient

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const (
	DefaultMaxRetries    = 3
	DefaultBaseBackoff   = 100 * time.Millisecond
	DefaultMaxBackoff    = 5 * time.Second
	MinAttemptBudget     = 50 * time.Millisecond
	HeaderIdempotencyKey = "Idempotency-Key"
	HeaderDeadlineRemMs  = "X-Deadline-Remaining-Ms"
)

// RetryBudget caps retries to a fraction of normal request volume (e.g., 10%)
// to prevent retry storms during downstream degradation.
type RetryBudget struct {
	mu             sync.Mutex
	tokens         float64
	maxTokens      float64
	depositPerReq  float64 // e.g., 0.1 allows 10% retry rate
	minConcurrency int     // floor allowance when QPS is very low
	inFlightRetry  int
}

func NewRetryBudget(ratio float64, maxTokens float64, minConcurrency int) *RetryBudget {
	return &RetryBudget{
		tokens:         maxTokens,
		maxTokens:      maxTokens,
		depositPerReq:  ratio,
		minConcurrency: minConcurrency,
	}
}

func (b *RetryBudget) RecordRequest() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.tokens = math.Min(b.maxTokens, b.tokens+b.depositPerReq)
}

func (b *RetryBudget) TryAcquireRetry() (allowed bool, usedFloor bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		b.inFlightRetry++
		return true, false
	}
	// Allow a small number of concurrent retries even when bucket is empty (low-QPS safety)
	if b.inFlightRetry < b.minConcurrency {
		b.inFlightRetry++
		return true, true
	}
	return false, false
}

func (b *RetryBudget) ReleaseRetry() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.inFlightRetry > 0 {
		b.inFlightRetry--
	}
}

type Client struct {
	httpClient *http.Client
	budget     *RetryBudget
	maxRetries int
}

func NewClient() *Client {
	// Never use http.DefaultClient (it has zero timeouts). Set per-phase timeouts explicitly.
	transport := &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   500 * time.Millisecond, // TCP connect timeout
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout:   1 * time.Second,
		ResponseHeaderTimeout: 2 * time.Second, // TTFB limit per attempt
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   64,
	}

	return &Client{
		httpClient: &http.Client{Transport: transport},
		budget:     NewRetryBudget(0.10, 100.0, 3), // 10% retry budget, floor of 3 concurrent retries
		maxRetries: DefaultMaxRetries,
	}
}

func isRetryableStatus(code int) bool {
	switch code {
	case http.StatusRequestTimeout, // 408
		http.StatusTooManyRequests,  // 429
		http.StatusBadGateway,       // 502
		http.StatusServiceUnavailable, // 503
		http.StatusGatewayTimeout:   // 504
		return true
	default:
		return false
	}
}

func fullJitterBackoff(attempt int) time.Duration {
	exp := float64(DefaultBaseBackoff) * math.Pow(2, float64(attempt))
	capNs := math.Min(float64(DefaultMaxBackoff), exp)
	// Uniform random in [0, capNs] spreads retry load evenly across the window
	return time.Duration(rand.Float64() * capNs)
}

func parseRetryAfter(h http.Header) (time.Duration, bool) {
	raw := h.Get("Retry-After")
	if raw == "" {
		return 0, false
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs > 0 {
		// Add small positive jitter (0..250ms) to avoid synchronized wakeups
		return time.Duration(secs)*time.Second + time.Duration(rand.IntN(250))*time.Millisecond, true
	}
	return 0, false
}

// PostIdempotent sends a JSON POST with an Idempotency-Key, respecting ctx deadline and retry budget.
func (c *Client) PostIdempotent(
	ctx context.Context,
	url string,
	idempotencyKey string,
	payload []byte,
) (int, []byte, error) {
	if idempotencyKey == "" {
		return 0, nil, errors.New("idempotencyKey is required for retryable POST requests")
	}

	c.budget.RecordRequest()
	var lastErr error

	for attempt := 0; attempt <= c.maxRetries; attempt++ {
		// Check remaining end-to-end deadline before starting an attempt
		remaining := 3 * time.Second
		if deadline, ok := ctx.Deadline(); ok {
			remaining = time.Until(deadline)
			if remaining < MinAttemptBudget {
				return 0, nil, fmt.Errorf("deadline budget exhausted (%v left): %w", remaining, context.DeadlineExceeded)
			}
		}

		if attempt > 0 {
			allowed, _ := c.budget.TryAcquireRetry()
			if !allowed {
				return 0, nil, fmt.Errorf("retry budget exhausted after %d attempts: %w", attempt, lastErr)
			}
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
		if err != nil {
			if attempt > 0 {
				c.budget.ReleaseRetry()
			}
			return 0, nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(HeaderIdempotencyKey, idempotencyKey)
		// Propagate remaining budget (clock-skew safe) to downstream service
		req.Header.Set(HeaderDeadlineRemMs, strconv.FormatInt(remaining.Milliseconds(), 10))

		resp, err := c.httpClient.Do(req)
		if attempt > 0 {
			c.budget.ReleaseRetry()
		}

		var waitDur time.Duration
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return 0, nil, err // Never retry when caller already gave up
			}
			lastErr = err
			waitDur = fullJitterBackoff(attempt)
		} else {
			body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			if readErr != nil {
				lastErr = readErr
				waitDur = fullJitterBackoff(attempt)
			} else if !isRetryableStatus(resp.StatusCode) {
				// 2xx or non-retryable 4xx (400/401/403/404/422) — return immediately
				return resp.StatusCode, body, nil
			} else {
				lastErr = fmt.Errorf("downstream returned retryable status %d", resp.StatusCode)
				if ra, ok := parseRetryAfter(resp.Header); ok {
					waitDur = ra
				} else {
					waitDur = fullJitterBackoff(attempt)
				}
			}
		}

		if attempt == c.maxRetries {
			break
		}

		// Respect context cancellation while sleeping between retries
		timer := time.NewTimer(waitDur)
		select {
		case <-ctx.Done():
			timer.Stop()
			return 0, nil, fmt.Errorf("cancelled during backoff: %w", ctx.Err())
		case <-timer.C:
		}
	}

	return 0, nil, fmt.Errorf("all %d attempts failed: %w", c.maxRetries+1, lastErr)
}
```

Ekhane tinti subtle detail lokkho korun: (1) `ctx.Done()` select e thakay overall deadline par hoye gele client backoff sleep er moddhei immediately abort kore — kono wasted wait nai; (2) `idempotencyKey` empty hole function compile/runtime ei refuse kore, fole keu bhule non-idempotent `POST` retry korte parbe na; (3) `RetryBudget` 10% cap enforce koray downstream degraded hole retry storm trigger hobe na.

### 4.3 Edge Proxy Timeouts & Safe Upstream Retry Rules (Nginx)

Reverse proxy layer e default config onek shomoy silent double-charge create kore! Nginx e `proxy_next_upstream` default e `error timeout` set thake, kintu `non_idempotent` flag **off** rakha khub critical jate `POST` request timeout hole Nginx nijei abar onno upstream server e na pathay.

```nginx
# nginx.conf — Layered edge timeouts and safe upstream retry policy
upstream payment_api {
    server 10.0.1.11:8080 max_fails=3 fail_timeout=10s;
    server 10.0.1.12:8080 max_fails=3 fail_timeout=10s;
    keepalive 64;
}

server {
    listen 443 ssl http2;

    # Protect edge from slowloris / stalled clients
    client_header_timeout 5s;
    client_body_timeout   10s;
    send_timeout          10s;

    location /v1/payments {
        proxy_pass http://payment_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        # Granular upstream timeouts (fail fast on dead TCP, bounded wait for response)
        proxy_connect_timeout 500ms;
        proxy_send_timeout    2s;
        proxy_read_timeout    3s;

        # Retry ONLY safe/idempotent methods (GET/HEAD/PUT/DELETE) on upstream error/timeout.
        # Explicitly OMIT 'non_idempotent' so timed-out POST requests are NEVER silently re-sent
        # to a second upstream by the proxy without client-controlled idempotency handling.
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;
        proxy_next_upstream_timeout 2s;
    }
}
```

Ei Nginx config ta ensure kore: (1) dead upstream pod e `proxy_connect_timeout 500ms` e fast failover hobe; (2) `proxy_next_upstream` e `non_idempotent` na thakay `POST /v1/payments` read-timeout khele Nginx blindly second instance e duplicate request pathabe na; (3) `proxy_next_upstream_timeout 2s` ensure kore multiple upstream try korleo overall latency budget cross korbe na.

## 5. System Designer's Trade-offs

Reliability mechanism gulo "free" na — protiti choice latency, storage cost, complexity, ar availability er moddhe trade-off kore:

| Dimension / Pattern | Latency Impact | Consistency / Safety | Storage & Ops Cost | Best Fit |
|---|---|---|---|---|
| **Natural Idempotency** (UPSERT / OCC / PUT) | Negligible (~0ms extra) | High (DB constraint enforced) | Zero extra table | State updates, inventory decrement, entity creation with client UUID |
| **Synthetic Idempotency in PostgreSQL** | +2 to 8ms (same TX insert/update) | Highest (ACID with business write) | Medium (table growth + TTL partitioning) | Payments, order placement, ledger transfers |
| **Synthetic Idempotency in Redis** | +0.5 to 1.5ms | Medium (dual-write risk on failover/eviction) | Medium (RAM cost for 24h response cache) | High-QPS non-financial dedupe, webhook pre-filter, paired with DB constraint |
| **Full Jitter Backoff** | Slightly higher tail latency on retry | Prevents thundering herd | Zero | General-purpose APIs and high-fanout clients |
| **Equal Jitter Backoff** | Guaranteed min delay (`>= base/2`) | Slightly more contention than Full Jitter | Zero | Latency-sensitive internal RPCs wanting bounded minimum wait |
| **Per-Request Max Retries Only** | Simple, predictable single-call bound | High risk of retry storms in deep chains | Zero | Shallow 1-hop edge clients only |
| **Client-Wide Retry Budget (10%)** | Fails fast under overload | Prevents cascading/metastable outages | Low (in-memory token bucket) | Service-to-service meshes and high-QPS microservices |
| **Deadline Propagation** | Cuts wasted work, lowers cluster p99 | Eliminates zombie DB queries | Low (header + context plumbing) | Any multi-hop service graph (`>= 2` hops) |

### When to use synthetic idempotency, retries & deadline propagation

- **Synthetic idempotency keys:** Shob non-idempotent mutating endpoint (`POST` payments, transfers, orders, bookings, refund triggers) jekhane duplicate execution financial loss ba user-visible bug create kore.
- **Retries with jitter + retry budget:** Transient failure susceptible network calls (cross-AZ RPC, cloud storage, third-party payment/SMS APIs, mobile clients on flaky cellular networks).
- **Deadline propagation:** 2 ba tar beshi microservice hop thakle, ar je shob flow e strict user-facing SLA (jemon checkout `< 2s` ba search `< 300ms`) maintain korte hoy.

### When NOT to use them

- **Synthetic idempotency:** Read-only `GET` endpoints, telemetry/metrics fire-and-forget ingestion (jekhane occasional duplicate acceptable), ba operation jekhane natural idempotency (`PUT` / `UNIQUE` constraint) already 100% sufficient.
- **Retries:** Non-retryable `4xx` errors (`400`, `401`, `403`, `422`), interactive real-time flows jekhane timeout budget matro 50ms (retry korar shomoy-i nai), ba jokhon downstream already 100% overloaded (circuit breaker open).
- **Aggressive short timeouts:** Batch jobs, report generation, ba asynchronous long-running tasks — egulo synchronous timeout e fit korar cheye `202 Accepted` + polling/webhook pattern e nin ([REST API Design](/track-03-api-design/01-rest-api-design)).

### Pros

- Network instability thakar poreo **at-most-once / effectively-once** business semantics deliver kora jay.
- Layered timeouts + deadline propagation cascading thread exhaustion ar zombie DB queries bondho kore.
- Full jitter + retry budgets partial outage ke full cluster meltdown howa theke atkay.

### Cons

- **Storage & memory overhead:** 1,000 write QPS e 24h TTL ar 2 KB response size mane `1,000 * 86,400 * 2 KB = ~172 GB/day` idempotency storage — partitioning ar payload trimming design korte hoy.
- **Debugging complexity:** Replayed responses cache theke ashay developer confuse hote pare ("notun log koi?") — tai response e `Idempotent-Replayed: true` header dewa bhalo.
- **Tuning effort:** Timeout khub chhoto hole false timeout storm hoy; khub boro hole slow failure detection hoy. Real production p99 metrics dekhe continuously tune korte hoy.

### Alternatives

- **Async Queue + Consumer Deduplication:** Synchronous HTTP retry er bodole request ta queue te (`SQS` / `Kafka`) accept kore `202 Accepted` diye background worker e process korun ([Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)). Eteo worker side e idempotency lagbe, kintu client timeout pressure kome jay.
- **Hedged Requests (Tail Latency Mitigation):** Failure er jonno wait na kore p95 latency par holei second replica te ekta parallel read request pathano (Google's "The Tail at Scale"). Shudhu strictly safe/idempotent read e use korun, ar hedge budget 5%–10% e cap korun.
- **Service Mesh Policies (Envoy / Istio):** Protiti app e retry budget ar timeout code na likhe Envoy sidecar config e centrally enforce kora ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)) — tobe idempotency business logic app layer ei thakte hobe.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Caching transient `5xx` responses under the idempotency key.**
  *Symptom:* Downstream DB 3 second er jonno restart howar por ekjon customer er checkout 24 ghonta dhore `503 Service Unavailable` dicche, even after system healthy!
  *Root cause:* Middleware error status check na korei `503` response ta `idempotency_keys` table e `COMPLETED` hisebe save kore feleche.
  *Fix:* Shudhu `2xx` ar deterministic `4xx` (`400`, `402`, `422`) persist korun; `5xx` ba `429` hole transaction rollback / key delete kore din jate next retry execute hote pare.

- **Client generates a fresh UUID inside the retry loop.**
  *Symptom:* Server e perfect idempotency implementation thakar poreo mobile network drop hole customer double-charge hocche.
  *Root cause:* Frontend developer `uuidv4()` call ta HTTP retry helper er bhitore likhe diyeche — tai protiti retry notun key niye geche!
  *Fix:* Idempotency key user action boundary te generate korte hobe (jemon checkout screen load ba "Pay" click e, state e persist kore), retry loop er baire.

- **Multi-layer retry amplification (Retry Storm).**
  *Symptom:* Ekta chhoto 2-second downstream blip er por pura microservices cluster 45 minute down thake, CPU 100% locked.
  *Root cause:* Client SDK (3 retries), Nginx (2 retries), Order Service (3 retries), ar Payment Service (3 retries) sobai retry korche — single error e `4 * 3 * 4 * 4 = 192x` traffic amplification!
  *Fix:* Retry shudhu ek layer e enable korun, Nginx e `non_idempotent` off rakhun, ar client-wide **10% retry budget** + circuit breaker boshan.

- **Zombie database queries after client timeout.**
  *Symptom:* API Gateway 3 second e `504` diye request close koreche, kintu PostgreSQL e 300 ta heavy query 45 second dhore CPU 100% kore boshe ache ar onno healthy request block korche.
  *Root cause:* Client timeout chilo 3s, kintu app handler `ctx` cancel propagate kore nai ar PostgreSQL e `statement_timeout` default `0` (infinite) chilo.
  *Fix:* Incoming remaining deadline theke PostgreSQL e `SET LOCAL statement_timeout` ar `lock_timeout` set korun, ar HTTP/gRPC context cancellation DB driver porjonto pass korun.

- **Reusing an `Idempotency-Key` with a modified payload without hash checking.**
  *Symptom:* Customer 500 takar item cart theke shoriye 1,200 takar item order korlo, kintu order confirm holo 500 takay!
  *Root cause:* Client bug er karone purono `Idempotency-Key` reuse koreche, ar server payload compare na korei purono `201` response replay kore diyeche.
  *Fix:* Protiti key er sathe canonical request body er `SHA-256` hash store korun; mismatch hole immediately `422 Unprocessable Entity` return korun.

- **Using Redis with `allkeys-lru` eviction as the sole idempotency store.**
  *Symptom:* Black Friday flash sale e memory pressure er karone 2% payment duplicate charge hoyeche.
  *Root cause:* Redis RAM full howay active `idempotency_key` gulo TTL shesh howar 20 ghonta aagei LRU policy te evict hoye gese!
  *Fix:* Financial idempotency primary ACID database e rakhun (same TX as ledger), ar Redis use korle dedicated instance e `noeviction` policy + database `UNIQUE` constraint backup hisebe rakhun.

### 1-Minute Cheat Sheet

- **Network calls have 3 outcomes:** success, definite failure, and **unknown outcome** — unknown outcome-i retries ke unavoidable ar idempotency ke mandatory banay.
- **Natural idempotency** (`PUT`, `DELETE`, `UPSERT`, OCC `version`) use korun jekhane possible; non-idempotent `POST` er jonno **synthetic `Idempotency-Key`** + DB unique constraint combine korun.
- **Idempotency key checklist:** tenant-scoped key + `SHA-256` payload hash check (`422` on mismatch) + atomic `IN_PROGRESS` lock (`409` on concurrent hit) + atomic commit with business write + 24h–7d TTL.
- **Never cache `5xx` or `429`** in the idempotency table — rollback/delete the key on transient errors so retries can succeed.
- **Always add jitter to exponential backoff:** default to **Full Jitter** (`random(0, min(cap, base * 2^attempt))`) to break synchronized thundering herds, and honor `Retry-After` headers.
- **Stop retry storms with retry budgets:** cap retries at **10%–20%** of normal request volume (with a small low-QPS concurrency floor) and retry at **one layer only**.
- **Never leave default infinite timeouts:** configure granular client timeouts (DNS, TCP connect, TLS, TTFB, total) and server timeouts (proxy, handler, DB `statement_timeout`, `lock_timeout`).
- **Size timeouts from p99, never p50:** target **2x–3x healthy p99**, and ensure child timeouts fit strictly inside parent budgets.
- **Propagate remaining deadline, not wall-clock timestamps:** pass remaining milliseconds (`grpc-timeout` / `X-Deadline-Remaining-Ms`) to avoid NTP clock skew, and fail fast when remaining budget drops below minimum viable execution time.
- **Kill zombie work:** wire context cancellation and remaining deadline all the way down to PostgreSQL `SET LOCAL statement_timeout`.
