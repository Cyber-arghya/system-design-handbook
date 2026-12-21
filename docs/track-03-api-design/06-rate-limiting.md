---
title: "Rate Limiting & Throttling"
description: "Token bucket, leaky bucket, fixed and sliding windows, Redis + Lua distributed limiting, HTTP 429 & RateLimit headers, and edge vs app placement."
---

# Rate Limiting & Throttling

> Ekjon abusive user ba ekta buggy retry loop jeno apnar puro production system down korte na pare — shei first line of defense holo rate limiting ar throttling. Ei module e amra algorithm theke shuru kore distributed Redis + Lua implementation ebong edge-to-app architecture porjonto shob shikhbo.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) · [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta B2B SaaS API ache jeita normal dine 2,500 requests per second (RPS) handle kore, p99 latency 45ms, database CPU 35%. Hothat ekdin ekjon enterprise customer tader background worker deploy korlo jekhane ekta bug er karone kono backoff chhara infinite loop e request jacche — 25,000 RPS ekshathe. Kichukkhon er moddhei ki hobe?

- **Noisy neighbor meltdown:** Ekjon tenant er traffic apnar 200-ta PostgreSQL connection pool purota dokhol kore felbe. Baki 5,000 innocent customer er p99 latency 45ms theke 6 second e jump korbe, tarpor `503 Service Unavailable`.
- **Retry storm amplification:** Slow response dekhe onno client gulo timeout khabe ar retry pathabe ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)), fole traffic 3x–5x aro bere jabe.
- **Runaway cost explosion:** Jodi apnar endpoint ta third-party SMS OTP, Google Maps, ba LLM inference call kore, tahole ek ghontar abuse e $15,000 er bill eshe jete pare.
- **Security abuse:** `/auth/login` ba `/otp/verify` endpoint e attacker seconds er moddhe 100,000 credential-stuffing attempt chaliye account take over korar chesta korbe.

Ekta simple analogy bhabun: ekta busy highway er **ramp metering** ar ekta concert hall er **bouncer**. Bouncer check kore ekjon ticket holder koybar dhukte parbe ar capacity full hole clearly na bole dey — eta holo **rate limiting**. Ar highway ramp er traffic light gari gulo ke steady pace e (proti 3 second e 1 ta gari) highway te chare jate traffic jam na hoy — eta holo **throttling** (traffic shaping).

Engineer ra pray-i ei duto term eksathe use koren, kintu ekta crisp parthokko ache:

- **Rate Limiting (Hard Cap & Fast Reject):** Caller tar allocated quota cross korle request ta immediately reject kora hoy (`429 Too Many Requests`). Goal: abuse atkano, billing tier enforce kora, ar downstream resource bachano.
- **Throttling (Smoothing & Slowdown):** Excess request drop na kore temporary queue te delay kora, bandwidth komano, ba lower priority te process kora, jate downstream system steady pace e kaaj korte pare.

Aro ekta distinction mone rakha joruri: **Rate Limiting** holo *caller-centric* (user, IP, ba tenant er fairness enforce kore), ar **Load Shedding** holo *server-centric* (server er CPU ba queue depth overload hole caller na dekhei excess load drop kore — etar deep dive ache [Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure) module e).

Real-world production e rate limiting shob boro platform er backbone: **Stripe** live-mode API te account-proti 100 read/write RPS enforce kore; **GitHub REST API** authenticated user ke 5,000 requests/hour ar unauthenticated IP ke 60 requests/hour dey; **OpenAI** ekshathe RPM (requests per minute) ebong TPM (tokens per minute) dutoi limit kore; **Cloudflare** edge network e protidin trillion-level abusive request origin e pouchhanor agei block kore.

## 2. Architecture & Visual Diagram

<RateLimiterSimulator />

Production e ekta matro jaygay rate limiter bosiye shob problem solve kora jay na. Modern system **defense-in-depth** follow kore: Edge/CDN coarse IP flood atkay, API Gateway centralized per-tenant/per-key quota check kore, ar Application layer expensive business-logic ba cost-weighted limit enforce kore.

```mermaid
flowchart LR
  C["Clients (Web / Mobile / Partner)"] --> EDGE["Edge CDN and WAF (Per-IP Coarse Limit)"]
  EDGE -- "Flood rejected" --> R429E["429 at Edge"]
  EDGE --> GW["API Gateway Fleet (Envoy / Kong)"]
  GW <--> REDIS[("Redis Cluster (Atomic Lua State)")]
  GW -- "Quota exceeded" --> R429G["429 + RateLimit Headers"]
  GW --> APP["App Service Pods (Cost / Domain Limit)"]
  APP <--> REDIS
  APP -- "Business quota exceeded" --> R429A["429 Problem Details"]
  APP --> DB[("Primary DB / Downstream APIs")]
```

**Architecture walkthrough:**

- **Edge CDN & WAF** ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)) shobar age coarse IP ar bot-signature based volumetric flood block kore — origin VPC te ekta packet o dhukte dey na.
- **API Gateway Fleet** ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)) stateless multiple node e chole. Protiti gateway node JWT ba API key validate kore `tenant_id` ar `plan` ber kore, tarpor shared **Redis Cluster** e atomic Lua script chaliye check kore ei request ta allowed kina.
- **Redis Cluster** distributed counter ar token bucket state memory te hold kore, jate 50 ta stateless gateway pod ekshathe consistent quota share korte pare.
- **App Service Pods** shudhu shei limit gulo check kore jegulo gateway bujhte pare na — jemon GraphQL query depth/complexity cost, LLM prompt token count, ba "per email max 3 OTP per hour".

Ebar dekhun ekta single request API Gateway theke Redis Lua script hoye kivabe allow ba deny hoy:

```mermaid
sequenceDiagram
  participant Client as API Client
  participant GW as API Gateway
  participant Redis as Redis Primary
  participant App as Backend Service

  Client->>GW: POST /v1/orders (API Key)
  GW->>Redis: EVALSHA token_bucket_sha key capacity refill cost
  alt Tokens available
    Redis-->>GW: allowed=1 remaining=41 reset=18
    GW->>App: Forward request
    App-->>GW: 201 Created
    GW-->>Client: 201 Created + RateLimit headers
  else Quota exhausted
    Redis-->>GW: allowed=0 remaining=0 retry_after=4
    GW-->>Client: 429 Too Many Requests + Retry-After 4
  end
```

**Sequence walkthrough:**

- Gateway shudhu **ekta network round-trip** (`EVALSHA`, ~0.4ms intra-VPC) kore Redis e. Read, refill calculation, check, ar decrement purota Redis er single thread e atomically hoy.
- Request allowed hole Gateway response e `RateLimit` ar `RateLimit-Policy` header attach kore dey, jate client proactive bhabe nijer speed adjust korte pare.
- Quota shesh hole Gateway downstream `Backend Service` ke ekbaro call kore na — immediately `429 Too Many Requests` ar `Retry-After` return kore.

## 3. Deep Dive & Working Mechanism

### 3.1 The Five Core Rate Limiting Algorithms

Protiti algorithm er memory footprint, burst tolerance, ar accuracy alada. Bhul algorithm select korle hoy memory blow up korbe, na hoy boundary spike e database crash korbe.

#### 1. Token Bucket

Token bucket holo industry default algorithm (Amazon API Gateway, Stripe, Envoy shobai eta use kore).

- **Parameters:** Bucket capacity `B` (maximum burst size) ar refill rate `r` (tokens per second).
- **Working mechanism (Lazy Refill):** Background e kono timer thread chaliye token add kora hoy na — sheta million-user scale e impossible. Tar bodole jokhon notun request ashe, tokhon on-the-fly refill hishab kora hoy:
  1. Redis theke last saved `(tokens, last_refill_ts)` read korun. Key na thakle `tokens = B, last_refill_ts = now`.
  2. Elapsed time hishab korun: `elapsed = max(0, now - last_refill_ts)`.
  3. Refill korun: `tokens = min(B, tokens + elapsed * r)`.
  4. Jodi `tokens >= cost` hoy (normal request e `cost = 1`, heavy request e `cost = 5`): `tokens = tokens - cost`, `last_refill_ts = now` save korun, request **ALLOW**.
  5. Jodi `tokens < cost` hoy: state update na kore **DENY**, ebong `retry_after = (cost - tokens) / r` return korun.
- **Concrete example:** Dhorun `B = 20`, `r = 5` tokens/sec. Ekjon idle user hothat page load korlo jekhane 15 ta parallel API call lagbe — bucket e 20 token thakay shob 15 ta instant pass korbe (great UX!). Tarpor continuous traffic 5 RPS e cap hoye jabe.
- **Memory & Complexity:** `O(1)` time, `O(1)` memory per key — shudhu 2 ta floating-point number (~32–64 bytes Redis hash overhead shoho).

#### 2. Leaky Bucket (Traffic Shaping & GCRA)

Ekta balti bhabun jar niche chhoto ekta chidro ache. Upor theke joto druto-i pani dhalen na keno, niche diye constant rate e ber hoy; balti bhore gele extra pani pore jay (drop).

Production e leaky bucket dui rokom bhabe implement hoy:

- **Queueing Variant (Strict Smoothing):** Incoming request ekta bounded FIFO queue (size `Q`) te dhuke, ar background worker fixed interval `1 / r` por por ekta kore request downstream e pathay (Nginx `limit_req` without `nodelay` ei model follow kore). Queue full hole immediately `429` ba `503`.
  - *Strength:* Downstream fragile legacy database ba strict third-party API ke ekdom smooth, predictable QPS dey — kono burst-i pouchhay na.
  - *Weakness:* Burst ashle request queue te bose thake, tai p99 latency bere jay.
- **Metering Variant — GCRA (Generic Cell Rate Algorithm):** Queue na baniye virtual scheduling use kore. Protiti key er jonno shudhu **ekta timestamp** store kore: `TAT` (Theoretical Arrival Time).
  - Request time `t` te ashle: `new_tat = max(t, TAT) + emission_interval`. Jodi `new_tat - t <= burst_tolerance`, request allow kore `TAT = new_tat` update kore; nahole reject.
  - GCRA mathematically Token Bucket er exact equivalent, kintu 2 ta field er bodole shudhu **1 ta number** (8 bytes) store kore. Go er `redis_rate` library ar Envoy/Kong er modern limiter e GCRA khub popular.

#### 3. Fixed Window Counter

Timeline ke fixed-size slot e bhag kora hoy — jemon protiti minute (`12:00:00–12:00:59`, `12:01:00–12:01:59`).

- **Mechanism:** Current window ID hishab korun: `window_id = floor(now_sec / 60)`. Redis key hoy `rl:user_42:28910020`. Request ashle `INCR key` (first request e `EXPIRE key 60`). Value `<= limit` hole allow, nahole `429`.
- **Memory:** `O(1)` per key (ekta 64-bit integer).
- **The Boundary Spike (Double-Burst) Problem:** Dhorun limit 100 req/min. Ekjon client `12:00:58` theke `12:00:59` er moddhe 100 ta request pathalo (Window 1 count = 100, allowed). Tarpor `12:01:00` theke `12:01:01` er moddhe aro 100 ta request pathalo (Window 2 count = 100, allowed). Fole **3 second er moddhe 200 ta request (2x limit)** apnar backend e hit korlo!

```mermaid
flowchart TD
  subgraph FW["Fixed Window Boundary Spike (Limit 100/min)"]
    W1["Window 12:00 (00s-59s): 100 reqs at 59s"] --> B["Minute Boundary 12:01:00"]
    B --> W2["Window 12:01 (00s-59s): 100 reqs at 01s"]
    W2 --> SPIKE["2-sec Rolling Span Sees 200 reqs (2x Spike)"]
  end
  subgraph SWC["Sliding Window Counter Mitigation"]
    PREV["Prev Window: 100 reqs"] --> CALC["At 12:01:01 (98.3% overlap): est = 100*0.983 + 1 = 99.3"]
    CALC --> CAP["2nd req at 12:01:01 -> est 100.3 > 100 (429 Denied)"]
  end
```

#### 4. Sliding Window Log

Fixed window er boundary spike puro-puri dur korte protiti request er exact millisecond timestamp save kora hoy.

- **Mechanism (Redis Sorted Set `ZSET`):**
  1. Window er baire chole jawa purono entry delete korun: `ZREMRANGEBYSCORE key 0 (now_ms - window_ms)`.
  2. Current count check korun: `count = ZCARD key`.
  3. Jodi `count < limit`: `ZADD key now_ms unique_req_id` ebong `PEXPIRE key window_ms`, then **ALLOW**.
  4. Nahole **DENY** (pro-tip: rejected request er timestamp log e add korben na, nahole aggressive client nijeke permanently lock out kore felbe; tobe anti-abuse strict mode e kichu system add kore).
- **Accuracy:** 100% exact rolling window, zero boundary spike.
- **Memory Disaster at Scale:** `O(N)` per key, jekhane `N` holo window limit. Dhorun apnar 1,000,000 active user ar limit 500 req/min. Worst case e `500,000,000` sorted-set member! Redis ZSET e protiti entry ~64–90 bytes ney -> **~40 GB RAM** shudhu rate limiter er jonno! Tai Sliding Window Log high-QPS API te use kora hoy na — eta shudhu low-limit, high-stakes endpoint e fit hoy (jemon `/auth/otp`: 3 attempts / 15 min, ba `/password-reset`: 5 / hour).

#### 5. Sliding Window Counter (Weighted Hybrid)

Fixed window er `O(1)` memory ar Sliding Window Log er smooth accuracy — duitar best combination. Cloudflare ar Kong scale e ei algorithm use kore.

- **Mechanism:** Shudhu duita integer counter rakha hoy: `prev_count` (ager window) ar `curr_count` (bortoman window). Current window er bhitore koto fraction shomoy par hoyeche ta dekhe weighted rolling count estimate kora hoy:
  - `overlap_ratio = 1 - (elapsed_in_curr_window / window_size)`
  - `estimated_count = prev_count * overlap_ratio + curr_count`
  - Jodi `estimated_count + 1 <= limit`, `curr_count` increment kore **ALLOW**, nahole **DENY**.
- **Concrete numbers:** Limit = 100 req/min. `12:00` minute e user 84 ta request pathiyeche (`prev_count = 84`). Ekhon `12:01:15` (current minute er 15s par hoyeche, mane 25% elapsed, previous window er 75% overlap ache) ebong current minute e 30 ta request hoyeche (`curr_count = 30`).
  - `estimated_count = 84 * 0.75 + 30 = 63 + 30 = 93`.
  - `93 + 1 = 94 <= 100` -> **ALLOW**.
- **Accuracy & Memory:** `O(1)` memory (just 2 integers per key). Eta assume kore je previous window er traffic roughly evenly distributed chilo. Cloudflare tader 400M+ real request e test kore dekheche exact sliding log er tulonay error rate **0.003% er o kom**!

### 3.2 Distributed Rate Limiting with Redis + Lua

Single server e in-memory `Map` diye rate limiting kora shohoj, kintu production e apnar load balancer er piche 20 ta stateless API pod thake. Local in-memory limit rakhle duto problem hoy:

1. Protiti pod e 100 RPS limit dile effective limit hoye jay `20 * 100 = 2,000 RPS` (20x leak!).
2. Limit ke 20 diye bhag kore pod-proti 5 RPS dile, sticky connection ba uneven load balancing er karone valid user 6th request ei `429` khabe jodio baki 19 ta pod khali!

Tai distributed environment e centralized fast store — almost always **Redis** — use kora hoy. Kintu naive Redis code e ekta fatal concurrency bug thake:

#### The TOCTOU (Time-of-Check to Time-of-Use) Race Condition

Jodi app server age `GET key` kore, memory te check kore `count < 10`, ar tarpor `INCR key` pathay:

1. Request A ar Request B ek-i millisecond e `GET key` kore, dujonei pay `count = 9`.
2. Dujonei check kore `9 < 10` (true!).
3. Dujonei `INCR` kore ebong backend e dhuke jay — limit 10 thaka shotteo 11 (concurrent burst e 50+) request pass hoye jay!

#### Atomic Execution via Redis Lua (`EVALSHA`)

Redis er command execution loop single-threaded ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Jokhon apni ekta Lua script `EVALSHA` diye execute koren, Redis puro script ta ekshathe atomically run kore — majhkhane onno kono client er command dhukte pare na.

- **1 Network RTT:** `GET` + `SET` + `EXPIRE` er 3 ta round-trip (1.5–3ms) kome 1 ta round-trip (~0.3–0.6ms) hoye jay.
- **Server-Side Time (`redis.call('TIME')`):** 20 ta API server er system clock e 50ms–500ms NTP drift thakte pare ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). App server theke timestamp pass korle refill math negative ba inconsistent hoye jay. Redis er nijer `TIME` command use korle single authoritative clock pawa jay.
- **Redis Cluster & Hash Tags:** Sliding window counter e duto key (`prev` ar `curr`) ekshathe Lua te access korte hoy. Redis Cluster e multi-key Lua script tokhoni cholbe jokhon shob key same hash slot e pore. Ejonno key te curly-brace hash tag use korte hoy — jemon `rl:tenant_42` portion ta hash tag e wrap kore `prev` ar `curr` ke same shard e pin kora hoy.

#### Scaling Past 200k RPS: Local Batching & Failure Modes

Single Redis shard ~80,000–120,000 Lua ops/sec handle korte pare. 500k+ RPS e gele duto pattern kaje ashe:

- **Redis Cluster Sharding:** Key space ke 8–16 primary shard e bhag kore horizontally scale kora.
- **Local L1 Batching / Token Leasing:** Gateway protiti request e Redis call na kore ekbare 20–50 ta token lease kore local RAM e rakhe (ba 100ms por por async sync kore). Ete latency 0.5ms theke 0.01ms e neme ashe, kintu tradeoff holo ~5–10% temporary overshoot (eventual consistency).
- **Fail-Open vs Fail-Closed:** Redis jodi unreachable hoy ba 50ms timeout cross kore, tokhon decision ta business-criticality er upor depend kore:
  - **Fail-Open (with conservative local fallback):** E-commerce catalog, social feed, search — Redis down hole traffic allow korun (ar in-memory emergency cap chalun), jate Redis er karone puro site down na hoy.
  - **Fail-Closed:** Login, OTP verification, money transfer, expensive AI generation — Redis down hole request reject korun (ba tiny local cap enforce korun), karon unthrottled traffic fraud ba $50k bill toiri korbe.

### 3.3 Scoping Dimensions: Per-IP, Per-User, Per-Tenant & Cost-Based Limits

Kake limit korben (the **key**), sheta algorithm er cheyeo beshi important:

| Dimension | Example Key Pattern | Kothay Use Hoy | Main Gotcha |
|---|---|---|---|
| **Per-IP** | `rl:ip:203.0.113.42` | Unauthenticated routes (`/login`, `/signup`, public docs), L7 bot blocking | Corporate NAT ar mobile CGNAT e 5,000 user ek-i IP share kore; `X-Forwarded-For` spoof hote pare |
| **Per-User** | `rl:usr:u_9812` | Authenticated B2C APIs (social feed, messaging, checkout) | Ekjon attacker 1,000 fake account khule bypass korte pare (Sybil attack) |
| **Per-API-Key** | `rl:key:sk_live_4a9f` | Public developer APIs (Stripe, Twilio, GitHub) | Key leak hole attacker puro quota burn kore legitimate app down kore dey |
| **Per-Tenant / Org** | `rl:org:t_501:write` | Multi-tenant B2B SaaS ([Multi-Tenancy & SaaS](/track-10-architecture-patterns/08-multi-tenancy-saas)) | Tier-based dynamic config lage (Free: 60 RPM, Pro: 1,000 RPM, Enterprise: 10,000 RPM) |
| **Global / Route Cap** | `rl:global:pdf_export` | Shared bottleneck protection (heavy report worker, legacy ERP connector) | Ekjon heavy caller shobar jonno global quota shesh kore felte pare — per-tenant cap er sathe pair korun |

**Cost-Based (Weighted) Rate Limiting:** Protiti API call er backend cost ek na. Ekta `GET /v1/users/me` 1ms CPU ney (`cost = 1`), kintu `POST /v1/analytics/export` 4 second DB query chalay (`cost = 25`), ba ekta GraphQL query 8 ta nested relation fetch kore ([GraphQL](/track-03-api-design/02-graphql)). Token bucket e `cost` parameter pass kore heavy request er jonno beshi token kata jay. LLM API te dui-step **reserve & reconcile** use hoy: request shurute `max_tokens` reserve kora hoy, response sheshe actual token kom hole baki token bucket e refund kora hoy.

### 3.4 HTTP `429` & Standard `RateLimit-*` Headers

Rate limiting shudhu server bachanor jonno na — well-behaved client ke guide korar jonnoo. Bhalo API response design client er blind retry bondho kore:

1. **HTTP Status Code:** Always **`429 Too Many Requests`** (RFC 6585). Kokhono `503` (client bhabbe server crash koreche ar aggressively retry korbe) ba `403` (client bhabbe API key revoked) return korben na.
2. **Modern IETF Standard Headers (2025+ best practice — draft-ietf-httpapi-ratelimit-headers):**
   - `RateLimit-Policy: "standard";q=100;w=60` — quota `q=100` requests per `w=60` seconds window.
   - `RateLimit: "standard";r=42;t=18` — `r=42` remaining units, `t=18` seconds pore quota reset hobe.
   - Relative delta seconds (`t=18`) use kora Unix epoch timestamp er cheye onek safe, karon client device er clock 5 minute bhul thakleo delta seconds accurate thake.
3. **Legacy `X-RateLimit-*` Headers:** Onek purono SDK ekhono `X-RateLimit-Limit`, `X-RateLimit-Remaining`, ar `X-RateLimit-Reset` expect kore. Public API te migration period e modern `RateLimit` er sathe legacy header dual-emit kora jay.
4. **`Retry-After` Header (RFC 9110):** Protiti `429` response e `Retry-After: 4` (integer seconds) pathan. Client library ei value dekhe thik 4s + random jitter wait kore retry korbe.
5. **RFC 9457 Problem Details Body:** Machine-readable JSON payload din ([REST API Design](/track-03-api-design/01-rest-api-design)):

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
RateLimit-Policy: "pro-write";q=100;w=60
RateLimit: "pro-write";r=0;t=4
Retry-After: 4

{
  "type": "https://api.example.com/errors/rate-limit-exceeded",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Tenant quota of 100 requests per 60 seconds exceeded. Retry after 4 seconds.",
  "retry_after_seconds": 4,
  "policy": "pro-write"
}
```

### 3.5 Placement: Edge vs API Gateway vs Application Layer

Rate limiter kothay boshaben sheta latency, cost, ar context visibility er moddhe direct trade-off:

| Placement Layer | Examples | What It Knows | Strengths | Limitations |
|---|---|---|---|---|
| **Edge / CDN / WAF** | Cloudflare, AWS CloudFront + WAF, Fastly | Client IP, ASN, country, TLS JA4 fingerprint, URL path, headers | Stops 10M+ RPS volumetric L7 floods before origin VPC; lowest origin cost | Blind to DB-backed tenant plans, user roles, or request payload cost; eventual global sync |
| **API Gateway / Proxy** | Envoy, Kong, Nginx, AWS API Gateway | Validated JWT claims (`sub`, `tenant_id`, `tier`), API keys, route patterns | Single centralized enforcement for all microservices; stops abusive traffic before app pods allocate memory/DB connections | Cannot inspect deep business state (e.g., remaining credits, GraphQL resolver cost) without custom plugins |
| **Application / Service** | Express/Fastify middleware, Go interceptor, gRPC interceptor | Full domain context: payload size, GraphQL AST cost, LLM token count, DB user state | Supports complex weighted quotas and domain-specific limits (e.g., 3 OTPs per phone number) | Every rejected request still consumed network ingress, TLS termination, LB, and app thread/memory |

**Production Rule of Thumb:** Tin layer-i ekshathe use korun:
- **Edge:** Coarse IP & bot flood cap (e.g., 500 RPS/IP, strict `/login` bot challenge — [Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)).
- **API Gateway:** Standardized per-tenant & per-API-key quotas backed by Redis Cluster (e.g., Free = 10 RPS, Pro = 100 RPS).
- **Application:** Expensive or domain-specific weighted limits (e.g., 5 CSV exports/min per org, 100k LLM TPM).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Atomic Distributed Token Bucket in Redis + Lua

Nicher Lua script ta production-ready Token Bucket implement kore. Eta Redis er nijer `TIME` command use kore (tai app server clock skew er kono risk nai), weighted `cost` support kore, ar dynamic `PEXPIRE` set kore jate inactive key automatic clean hoye memory leak na hoy.

```lua
-- token_bucket.lua
-- KEYS[1]: rate limit bucket key, e.g. "rl:org_42:write"
-- ARGV[1]: capacity (max burst tokens, positive number)
-- ARGV[2]: refill_rate (tokens per second, positive number)
-- ARGV[3]: cost (tokens required for this request, default 1)
-- Returns: { allowed (0|1), remaining_tokens, retry_after_ms, reset_after_ms }

local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])

-- Use Redis server clock to eliminate clock skew across stateless app nodes
local redis_time = redis.call("TIME")
local now_ms = (tonumber(redis_time[1]) * 1000) + math.floor(tonumber(redis_time[2]) / 1000)

-- Load previous bucket state; initialize full bucket if absent
local bucket = redis.call("HMGET", key, "tokens", "last_refill_ms")
local tokens = tonumber(bucket[1])
local last_refill_ms = tonumber(bucket[2])

if tokens == nil or last_refill_ms == nil then
  tokens = capacity
  last_refill_ms = now_ms
end

-- Lazy refill based on elapsed milliseconds since last update
local elapsed_ms = math.max(0, now_ms - last_refill_ms)
local refilled = (elapsed_ms / 1000.0) * refill_rate
tokens = math.min(capacity, tokens + refilled)

local allowed = 0
local retry_after_ms = 0

if tokens >= cost then
  allowed = 1
  tokens = tokens - cost
  last_refill_ms = now_ms
else
  allowed = 0
  -- Calculate exact wait time until enough tokens accumulate
  local deficit = cost - tokens
  retry_after_ms = math.ceil((deficit / refill_rate) * 1000)
end

-- Time until bucket returns to full capacity (for IETF RateLimit 't' parameter)
local missing_for_full = math.max(0, capacity - tokens)
local reset_after_ms = math.ceil((missing_for_full / refill_rate) * 1000)

-- Set TTL to 2x full-refill duration (min 60s) so idle keys expire cleanly
local ttl_ms = math.max(60000, math.ceil((capacity / refill_rate) * 2000))

if allowed == 1 then
  redis.call("HSET", key, "tokens", tostring(tokens), "last_refill_ms", tostring(last_refill_ms))
  redis.call("PEXPIRE", key, ttl_ms)
end

return { allowed, math.floor(tokens), retry_after_ms, reset_after_ms }
```

**Banglish explanation:** Ekhane duto subtle production detail lokkho korun. Prothomoto, jokhon request deny hoy (`allowed == 0`), amra `HSET` call kori na — fole ekjon attacker million invalid key spam korleo Redis e unnecessary write pressure ba garbage state toiri hoy na. Ditiyoto, `ttl_ms` dynamic bhabe full-refill time er 2x set kora hoyeche: bucket abar full hoye jawar por key ta delete hoye geleo kono data loss nei, karon notun request ashle fresh full bucket diyei shuru hobe!

### 4.2 TypeScript Production Rate-Limiter Middleware (Node.js 20+ & `ioredis`)

Ei middleware ta uporer Lua script ke `EVALSHA` diye execute kore, 50ms strict timeout enforce kore, IETF `RateLimit` / `RateLimit-Policy` ar `Retry-After` header set kore, ebong Redis down hole configurable fail-open/fail-closed behavior follow kore.

```ts
// rateLimiter.ts
import type { NextFunction, Request, Response } from "express";
import type Redis from "ioredis";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface RateLimitPolicy {
  readonly policyName: string;
  readonly capacity: number;
  readonly refillRatePerSec: number;
  readonly windowSeconds: number;
  readonly failMode: "open" | "closed";
  readonly redisTimeoutMs: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
  readonly resetAfterSeconds: number;
}

const DEFAULT_REDIS_TIMEOUT_MS = 50;
const LUA_SOURCE = readFileSync(resolve(__dirname, "token_bucket.lua"), "utf8");

export class DistributedTokenBucketLimiter {
  private scriptSha: string | null = null;

  constructor(private readonly redis: Redis) {}

  private async ensureScriptLoaded(): Promise<string> {
    if (this.scriptSha) {
      return this.scriptSha;
    }
    const sha = (await this.redis.script("LOAD", LUA_SOURCE)) as string;
    this.scriptSha = sha;
    return sha;
  }

  public async consume(
    key: string,
    policy: RateLimitPolicy,
    cost = 1,
  ): Promise<RateLimitDecision> {
    const sha = await this.ensureScriptLoaded();
    const timeoutMs = policy.redisTimeoutMs || DEFAULT_REDIS_TIMEOUT_MS;

    const evalPromise = this.evalWithNoscriptRetry(
      sha,
      key,
      policy.capacity,
      policy.refillRatePerSec,
      cost,
    );

    // Enforce strict ceiling so a slow Redis never stalls the API event loop
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`Redis rate-limit timeout (${timeoutMs}ms)`)), timeoutMs);
    });

    const [allowed, remaining, retryAfterMs, resetAfterMs] = await Promise.race([
      evalPromise,
      timeoutPromise,
    ]);

    return {
      allowed: allowed === 1,
      remaining,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      resetAfterSeconds: Math.max(0, Math.ceil(resetAfterMs / 1000)),
    };
  }

  private async evalWithNoscriptRetry(
    sha: string,
    key: string,
    capacity: number,
    refillRate: number,
    cost: number,
  ): Promise<[number, number, number, number]> {
    try {
      return (await this.redis.evalsha(
        sha,
        1,
        key,
        String(capacity),
        String(refillRate),
        String(cost),
      )) as [number, number, number, number];
    } catch (err) {
      // Handle Redis restart where script cache was flushed
      if (err instanceof Error && err.message.includes("NOSCRIPT")) {
        this.scriptSha = null;
        const freshSha = await this.ensureScriptLoaded();
        return (await this.redis.evalsha(
          freshSha,
          1,
          key,
          String(capacity),
          String(refillRate),
          String(cost),
        )) as [number, number, number, number];
      }
      throw err;
    }
  }
}

export function createRateLimitMiddleware(
  limiter: DistributedTokenBucketLimiter,
  resolvePolicy: (req: Request) => { key: string; policy: RateLimitPolicy; cost?: number },
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { key, policy, cost = 1 } = resolvePolicy(req);

    try {
      const decision = await limiter.consume(key, policy, cost);

      // Emit IETF draft standard RateLimit headers on every response
      res.setHeader(
        "RateLimit-Policy",
        `"${policy.policyName}";q=${policy.capacity};w=${policy.windowSeconds}`,
      );
      res.setHeader(
        "RateLimit",
        `"${policy.policyName}";r=${decision.remaining};t=${decision.resetAfterSeconds}`,
      );

      if (!decision.allowed) {
        res.setHeader("Retry-After", String(decision.retryAfterSeconds));
        res.status(429).type("application/problem+json").json({
          type: "https://api.example.com/errors/rate-limit-exceeded",
          title: "Too Many Requests",
          status: 429,
          detail: `Rate limit exceeded for policy '${policy.policyName}'. Retry after ${decision.retryAfterSeconds}s.`,
          retry_after_seconds: decision.retryAfterSeconds,
        });
        return;
      }

      next();
    } catch (err) {
      // Structured log + metric increment should fire here for alerting
      console.error("[rate-limiter] Redis failure:", { key, policy: policy.policyName, err });

      if (policy.failMode === "open") {
        // Degrade gracefully rather than taking down non-critical traffic
        res.setHeader("X-RateLimit-Bypass", "redis-unavailable");
        next();
        return;
      }

      res.status(503).type("application/problem+json").json({
        type: "https://api.example.com/errors/rate-limiter-unavailable",
        title: "Service Unavailable",
        status: 503,
        detail: "Rate limiting subsystem temporarily unavailable.",
      });
    }
  };
}
```

**Banglish explanation:** Ei code e charta production-grade pattern ache: (1) `SCRIPT LOAD` + `EVALSHA` use koray protiti request e 1.5 KB Lua text network e pathate hoy na, ar Redis failover e `NOSCRIPT` ele auto-reload kore; (2) `Promise.race` diye 50ms hard timeout set kora hoyeche jate Redis slow hole API thread hang na hoy; (3) `resolvePolicy(req)` callback diye apni dynamically tenant tier (Free vs Pro) ba endpoint cost (`cost = 10` for export) pass korte parben; (4) `failMode` per-route configurable — public catalog `open`, login/OTP `closed`.

### 4.3 Edge / Reverse Proxy Leaky Bucket in Nginx (`nginx.conf`)

Application tier e pouchhanor agei Nginx proxy te coarse per-IP leaky bucket boshano jay. Ekhane duto zone dekhano holo: ekta strict `/auth/login` er jonno, arekta general API er jonno burst + `nodelay` shoho.

```nginx
http {
    # Trust ONLY your CDN / Cloud Load Balancer CIDR to prevent X-Forwarded-For spoofing
    set_real_ip_from  10.0.0.0/8;
    set_real_ip_from  173.245.48.0/20;
    real_ip_header    X-Forwarded-For;
    real_ip_recursive on;

    # 10 MB shared memory holds ~160,000 IP states
    # General API: sustained 20 req/s per IP
    limit_req_zone $binary_remote_addr zone=api_ip_zone:10m rate=20r/s;

    # Auth endpoints: strict 5 req/min per IP against brute force
    limit_req_zone $binary_remote_addr zone=auth_ip_zone:10m rate=5r/m;

    # Return HTTP 429 instead of Nginx's default 503
    limit_req_status 429;

    upstream api_backend {
        server 10.0.1.11:8080;
        server 10.0.1.12:8080;
        keepalive 64;
    }

    server {
        listen 443 ssl http2;
        server_name api.example.com;

        # Custom RFC 9457 JSON body + Retry-After on 429
        error_page 429 = @rate_limited;
        location @rate_limited {
            default_type application/problem+json;
            add_header Retry-After 2 always;
            return 429 '{"type":"https://api.example.com/errors/rate-limit-exceeded","title":"Too Many Requests","status":429,"detail":"Edge IP rate limit exceeded."}';
        }

        location /v1/auth/ {
            # Strict leaky bucket: allow tiny burst of 3, queue up to 3 without nodelay (throttling)
            limit_req zone=auth_ip_zone burst=3;
            proxy_pass http://api_backend;
        }

        location /v1/ {
            # Two-stage shaping: first 15 burst requests pass immediately (delay=15),
            # requests 16-40 are smoothed (throttled), 41+ get instant 429
            limit_req zone=api_ip_zone burst=40 delay=15;
            proxy_pass http://api_backend;
        }
    }
}
```

**Banglish explanation:** Nginx er `limit_req` e `burst=40 delay=15` parameter ta khub powerful. Prothom 15 ta burst request zero latency te pass hoy (token bucket er moto great UX), 16 theke 40 number request queue te smooth/throttle hoy (leaky bucket shaping), ar 41 number theke instant `429` return hoy! Sathe `set_real_ip_from` ar `real_ip_recursive on` ensure kore je attacker fake `X-Forwarded-For` pathiye IP limit bypass korte parbe na.

## 5. System Designer's Trade-offs

Algorithm choice kokhono "shobar jonno ekta best" hoy na — memory budget, burst requirement, ar downstream tolerance er upor decision depend kore:

| Algorithm | Memory per Key | Burst Handling | Boundary Accuracy | Implementation Complexity | Best Production Fit |
|---|---|---|---|---|---|
| **Token Bucket** | `O(1)` (~48B hash) | Allows controlled bursts up to `B` | High (continuous lazy refill) | Low–Medium (Redis Lua) | General-purpose REST/gRPC APIs, weighted/cost-based limits (Stripe, AWS) |
| **Leaky Bucket (Queue)** | `O(Q)` queue slots | Smooths bursts into fixed outflow | High (strict constant pace) | Medium | Protecting fragile legacy DBs, payment gateways, strict downstream third-party APIs |
| **Leaky Bucket (GCRA)** | `O(1)` (1 timestamp, ~16B) | Controlled burst via tolerance | High (equivalent to token bucket) | Medium (math subtle) | Ultra-high-scale gateways wanting minimal Redis RAM (Envoy, Go `redis_rate`) |
| **Fixed Window Counter** | `O(1)` (1 integer, ~16B) | Allows up to **2x** burst at boundary | Low (boundary spike bug) | Very Low (`INCR` + `EXPIRE`) | Simple internal tools, coarse non-critical caps, quick MVP |
| **Sliding Window Log** | `O(N)` (`N` timestamps) | Exact rolling window | 100% Exact | Medium (`ZSET` Lua) | Low-limit, high-stakes security routes (`/login`, `/otp`, password reset) |
| **Sliding Window Counter** | `O(1)` (2 integers, ~32B) | Smooths boundary spike (~0.003% err) | Very High (approximation) | Low–Medium (Redis Lua) | High-scale public APIs & edge networks (Cloudflare, Kong) |

### When to use Rate Limiting & Throttling

- Public ba partner-facing API jekhane caller er behavior apnar control e nai.
- Multi-tenant SaaS jekhane noisy neighbor isolation ebong billing tier (Free / Pro / Enterprise) enforce korte hoy.
- Security-sensitive routes (`/login`, `/otp`, `/signup`, `/password-reset`) jekhane brute force ar credential stuffing atkate hobe.
- Expensive downstream calls (SMS, email, PDF rendering, search indexing, LLM inference) jekhane cost control critical.

### When NOT to use Rate Limiting (as the Primary Fix)

- **Fixing slow unindexed queries:** Apnar database 50 RPS ei 100% CPU hocche karon missing index — ekhane rate limit bosiye legitimate user block korar bodole query optimize ar caching korun.
- **Volumetric L3/L4 DDoS attacks:** SYN flood ba UDP amplification attack apnar Redis-backed API gateway porjonto pouchhanor agei NIC saturate kore felbe — etar jonno edge network scrubbing / Anycast DDoS mitigation dorkar ([Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)).
- **Backend overload from legitimate traffic surge:** Black Friday te 10x genuine user ele per-user rate limit kaaj korbe na (karon protiti user limit er nichei ache). Tokhon **adaptive load shedding** ar autoscaling dorkar ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

### Pros

- Predictable backend capacity ar noisy-neighbor isolation guarantee kore.
- Runaway client retry bug ar cloud/third-party cost spike theke immediate financial protection dey.
- Monetization ar tiered SaaS pricing (Free vs Enterprise quota) shohoje enforce kora jay.

### Cons

- **Added latency & infrastructure dependency:** Distributed Redis call protiti request e 0.5–2ms latency add kore ebong notun operational component (Redis HA/Cluster) manage korte hoy.
- **False positives hurt UX:** Tight per-IP limit corporate NAT ba mobile carrier er innocent user der block kore revenue loss ghotate pare.
- **Config sprawl:** Hundreds of endpoints, plans, ar custom enterprise overrides manage korar jonno dynamic config system ar observability dashboard lage.

### Alternatives & Complementary Mechanisms

- **Adaptive Concurrency Limiting (Little's Law / Vegas / CoDel):** Static RPS limit er bodole real-time latency dekhe in-flight concurrency adjust kore (Netflix `concurrency-limits`). Server health protect korar jonno static rate limits er cheye better.
- **Async Queueing & Backpressure:** Write-heavy bursty workload (webhooks, bulk imports) ke immediate reject na kore Kafka/SQS e buffer kore worker speed e process kora ([Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)).
- **HTTP & Edge Caching:** Read-heavy endpoints ke CDN e cache kore dile 90% traffic origin ei ashe na — rate limiter er pressure-i kome jay ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
- **Proof-of-Work / CAPTCHA / Turnstile Challenges:** Unauthenticated bot traffic ke blind `429` na diye interactive challenge dewa, jate human user pass kore ar headless scraper atke jay.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Corporate NAT / Mobile CGNAT Collateral Damage (Per-IP Trap).**
  *Symptom:* Enterprise office ba telecom network er 2,000 genuine user ekshathe `429` pacche, jodio protiti user minute e matro 2 ta request korche.
  *Root cause:* Authenticated API endpoints e tight per-IP limit (e.g., 30 RPS/IP) boshano hoyeche, kintu puro office ekta single NAT IP share kore.
  *Fix:* Authenticated endpoints e `user_id` ba `tenant_id` diye limit korun; per-IP limit shudhu generous coarse ceiling (e.g., 500–1,000 RPS/IP) ba unauthenticated routes e rakhun.

- **Non-Atomic Redis `GET` + `INCR` Race Condition.**
  *Symptom:* Coupon redeem ba OTP endpoint e limit 3/min thaka shotteo ekjon attacker concurrent script chaliye 1 second e 25 ta request pass kore niyeche.
  *Root cause:* Application server `GET` kore check kore tarpor alada network call e `INCR` korche (TOCTOU gap).
  *Fix:* Puro check-and-update logic ekta Redis Lua script (`EVALSHA`) e move korun jate execution 100% atomic hoy.

- **Rate Limiter Redis Outage Causing Full Site Outage.**
  *Symptom:* Redis primary failover nite 15 second laglo, ar shei 15 second e puro production API 100% `504 Gateway Timeout` dilo.
  *Root cause:* Redis client e 30-second default socket timeout chilo ar middleware fail-closed mode e wait korchilo.
  *Fix:* Rate limiter er jonno strict 20–50ms timeout set korun, non-critical endpoints e **fail-open** (with local in-memory fallback) rakhun, ar rate-limit metrics (`rate_limit_redis_errors_total`) e alert boshan ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

- **Shared Redis Instance Evicting Sessions or Cache Data (OOM).**
  *Symptom:* Ekta DDoS botnet 5 million unique IPv6 address diye hit korlo; rate-limit key gulo Redis memory bhore fello, ar LRU policy active user session ar cart data evict kore dilo.
  *Root cause:* Rate limiter ar application cache/session ek-i Redis cluster e rakha hoyeche, ba key te TTL set kora hoy nai.
  *Fix:* Rate limiting er jonno **dedicated Redis instance/cluster** use korun, protiti key te mandatory `PEXPIRE` set korun, ar IPv6 ke `/64` subnet e normalize korun (single `/128` IP er bodole).

- **`X-Forwarded-For` Header Spoofing Bypass.**
  *Symptom:* Attacker protiti request e `X-Forwarded-For: 1.2.3.x` random IP pathiye rate limiter puro-puri bypass kore database overload kore fello.
  *Root cause:* App server blindly `X-Forwarded-For` header er prothom IP trust koreche, proxy chain verify na korei.
  *Fix:* Trusted proxy CIDR (`set_real_ip_from`) configure korun ebong shudhu apnar edge/LB append kora rightmost untrusted IP tai client IP hisebe nin.

- **Aggressive Client Retries Ignoring `Retry-After`.**
  *Symptom:* Ekjon client quota exceed korar por tar traffic komar bodole 4x bere gelo, gateway CPU 95% e uthe gelo.
  *Root cause:* Server `429` e `Retry-After` header dey nai, ar client SDK blind immediate retry loop e `429` ke transient error bhebe retry korche.
  *Fix:* Protiti `429` e accurate `Retry-After` ar `RateLimit` header pathan, SDK te `Retry-After` + jitter honor korun, ar chronic abuser der edge WAF e temporary ban korun.

### 1-Minute Cheat Sheet

- **Rate limiting** quota cross korle fast-reject (`429`) kore; **throttling** excess traffic queue/delay kore smooth outflow dey.
- **Token Bucket** holo industry default: `O(1)` memory, lazy refill math, controlled burst allow kore, weighted/cost-based request support kore.
- **Leaky Bucket** smooth constant outflow dey (fragile downstream protect kore); **GCRA** single-timestamp `O(1)` equivalent.
- **Fixed Window** shobcheye simple (`INCR` + `EXPIRE`), kintu minute boundary te **2x double-burst spike** allow kore.
- **Sliding Window Log** 100% accurate kintu `O(N)` memory — shudhu low-limit security routes (`/login`, `/otp`) e use korun.
- **Sliding Window Counter** `O(1)` memory te weighted interpolation kore (< 0.003% error) — high-scale public APIs er jonno darun fit.
- Distributed rate limiting e always **Redis + Lua (`EVALSHA`)** ebong Redis er nijer `TIME` command use korun — zero race condition, zero app clock skew.
- Defense-in-depth placement: **Edge/WAF** (coarse IP/bot flood) -> **API Gateway** (per-tenant/per-API-key quotas) -> **Application** (cost/domain limits).
- Always return **`429 Too Many Requests`** with **`Retry-After`**, IETF **`RateLimit` / `RateLimit-Policy`** headers, and an RFC 9457 JSON body.
- Redis failure plan age thik korun: 50ms hard timeout, dedicated Redis cluster, consumer routes e **fail-open**, auth/payment/AI routes e **fail-closed**.
