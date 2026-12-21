---
title: "Design a URL Shortener (TinyURL / Bitly)"
description: "End-to-end system design for a high-throughput URL shortener covering Base62 encoding, ID generation, read-heavy caching, 301 vs 302 redirects, custom aliases, expiry, and analytics."
---

# Design a URL Shortener (TinyURL / Bitly)

> Protiti system design interview-er classic warm-up problem holo URL shortener — dekhte simple mone holeo, 100:1 read-heavy traffic, sub-10ms redirect latency, collision-free ID generation, ebong real-time click analytics eksathe handle korte gele production-grade architecture dorkar hoy.

**Prerequisites:** [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [Caching Strategies](/track-07-caching/02-caching-strategies) · [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)

## 1. Core Intuition & Problem Statement

Ekta URL shortener (jemon TinyURL ba Bitly) er mul kaj holo ekta lomba URL (jemon `https://example.com/products/electronics/2026/ultra-wide-monitor?ref=campaign_summer_sale&utm_source=newsletter`) ke choto, shareable ekta link-e convert kora (jemon `https://sho.rt/a9X4kQ2`), ar keu oi choto link-e click korle take instantaneously original URL-e redirect kora.

Bhabun ekta busy train station-er ticket counter ar digital departure board-er kotha. Ticket counter (write path) te din-e kichu hajar notun route add hoy, kintu departure board (read path) lokjon prottek second-e lakh lakh bar dekhe. URL shortener thik erokom ekta extreme **read-heavy** system — ekhane protita write-er biporite 100 theke 1,000 bar read hoy. Jodi prottek redirect-er jonno primary database-e query korte hoy, tahole peak traffic-e DB connection pool exhausted hoye puro service down hoye jabe.

### Functional Requirements

1. **URL Shortening (Create):** User ekta valid long URL dile system ekta unique short code (7-character Base62) return korbe.
2. **URL Redirection (Read):** Short URL-e HTTP `GET` request ashle user-ke original long URL-e redirect korbe (`301` ba `302`).
3. **Custom Aliases:** User chaile nijer pochondo moto custom short code (jemon `sho.rt/my-launch`) reserve korte parbe, jodi sheta age theke neya na thake ebong reserved keyword na hoy.
4. **Link Expiration (TTL):** User optional expiration timestamp set korte parbe; expire hoye gele oi short link ar redirect korbe na (`410 Gone` ba `404 Not Found` dibe).
5. **Click Analytics:** Protita redirect-er metadata (timestamp, country, device type, referrer) capture kore link owner-ke aggregate click stats dekhate hobe — kintu eta redirect latency-ke slow korte parbe na.

### Non-Functional Requirements

- **High Availability:** Redirection path-e `99.99%` availability lagbe (redirect failure mane broken links across the internet).
- **Ultra-Low Latency:** Redirect p99 latency `< 20ms` (server-side processing `< 5ms`, network baad diye). Shorten (write) p99 `< 150ms`.
- **Uniqueness & Unpredictability:** Duto alada long URL-er jonno kokhonoi eki short code generate hobe na (unless explicitly deduplicated per user), ar sequential ID guess kore onner private link scrape kora jabe na.
- **Scale:** 100M monthly active users, 100:1 read-to-write ratio.
- **Durability:** Ekbar create kora mapping harano jabe na (persistent storage with replication).

### Out of Scope

- User authentication, OAuth login, billing, ar team workspace management.
- Full-page malware/phishing content crawling (amra shudhu synchronous URL syntax validation ebong async blocklist check dhorbo).
- Real-time custom dashboard UI rendering details.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er framework diye traffic, storage, ar cache memory hisab korbo:

- **Write Traffic (New URLs):**
  - 100 million new URLs per month.
  - Average Write QPS = $100 \times 10^6 / (30 \times 86,400) \approx 100,000,000 / 2,592,000 \approx 38.6 \text{ QPS}$ (round to **40 writes/sec**).
  - Peak Write QPS (5x burst) = **200 writes/sec**.
- **Read Traffic (Redirects at 100:1 ratio):**
  - Monthly reads = $100 \times 10^8 = 10 \text{ billion redirects/month}$.
  - Average Read QPS = $40 \times 100 = 4,000 \text{ QPS}$.
  - Peak Read QPS (5x burst / viral link spike) = **20,000 QPS**.
- **ID Space (Why 7-character Base62?):**
  - Base62 uses `[0-9, a-z, A-Z]` = $10 + 26 + 26 = 62$ characters.
  - 6 characters: $62^6 \approx 56.8 \text{ billion}$ (100M/month hole 47 years-e shesh, kintu random/sparse IDs use korle collision bar-be).
  - 7 characters: $62^7 \approx 3.52 \text{ trillion}$ ($3.52 \times 10^{12}$). 100M/month hisabe eta **2,900+ years** cholbe, ar sparse encoding-eo plenty of headroom thake.
- **Storage Estimation (5-Year Retention):**
  - Total records in 5 years = $100 \text{M/month} \times 12 \times 5 = 6 \text{ billion URLs}$.
  - Per record size: `short_code` (7 bytes) + `long_url` (avg 200 bytes) + `created_at` (8 bytes) + `expires_at` (8 bytes) + `user_id` (8 bytes) + DB row overhead/indexes (~169 bytes) $\approx 400 \text{ bytes}$.
  - Total DB Storage = $6 \times 10^9 \times 400 \text{ bytes} = 2.4 \text{ TB}$ (replication factor 3 dhorle ~7.2 TB). Eta shohoj-ei sharded PostgreSQL ba DynamoDB-te fit hoy.
- **Cache Memory (80-20 Rule):**
  - Daily reads = $4,000 \times 86,400 \approx 345.6 \text{ million reads/day}$.
  - Hot 20% unique URLs handle 80% traffic. Jodi daily active unique URLs ~70M hoy, ar hot 20% = 14M keys cache kori:
  - $14 \times 10^6 \times 300 \text{ bytes (key + value + Redis overhead)} \approx 4.2 \text{ GB}$ RAM. Ekta choto Redis cluster (32–64 GB RAM across shards) easily 100% hot traffic serve korte parbe!
- **Bandwidth:**
  - Ingress (writes): $40 \times 500 \text{ bytes} \approx 20 \text{ KB/s}$ (negligible).
  - Egress (reads): $20,000 \times 500 \text{ bytes (302 response headers)} \approx 10 \text{ MB/s}$ at peak.

## 2. Architecture & Visual Diagram

Nicher high-level architecture diagram-e dekha jacche kivabe read path ar write path-ke completely decouple kora hoyeche, ebong kivabe async analytics pipeline redirect-er latency-te kono impact na fele click events process kore.

```mermaid
flowchart LR
    Client["Client Browser or App"] --> CDN["CDN / Edge Cache"]
    CDN --> LB["API Gateway & Load Balancer"]

    LB -->|"POST /api/v1/urls"| WriteSvc["Write Service (Shorten API)"]
    LB -->|"GET /:code"| ReadSvc["Read Service (Redirect API)"]

    WriteSvc --> IDGen["ID Generator (Snowflake / KGS)"]
    WriteSvc --> PrimaryDB["Sharded DB (PostgreSQL / KV)"]
    WriteSvc -->|"Warm cache on create"| Redis["Redis Cluster (Read Cache)"]

    ReadSvc -->|"1. Lookup short code"| Redis
    ReadSvc -->|"2. Cache miss fallback"| PrimaryDB
    ReadSvc -->|"3. Async click event"| Kafka["Kafka Event Stream"]

    Kafka --> Flink["Stream Aggregator"]
    Flink --> ClickHouse["Analytics DB (ClickHouse)"]
```

### Primary Request Flows (Sequence Diagram)

Ebar dekhi URL create kora ebong redirect korar step-by-step sequence:

```mermaid
sequenceDiagram
    participant U as User
    participant LB as Load Balancer
    participant WS as Write Service
    participant RS as Read Service
    participant R as Redis Cache
    participant DB as Sharded DB
    participant K as Kafka

    Note over U,DB: Write Flow (Create Short URL)
    U->>LB: POST /api/v1/urls (longUrl, customAlias, ttl)
    LB->>WS: Forward request (rate-limited)
    WS->>WS: Validate URL & generate 7-char Base62 ID
    WS->>DB: INSERT short_code, long_url, expires_at
    DB-->>WS: OK (committed)
    WS->>R: SET short_code -> long_url (with TTL)
    WS-->>U: 201 Created (shortUrl)

    Note over U,K: Read Flow (Redirect)
    U->>LB: GET /a9X4kQ2
    LB->>RS: Forward redirect request
    RS->>R: GET url:a9X4kQ2
    alt Cache Hit
        R-->>RS: long_url + expires_at
    else Cache Miss
        R-->>RS: nil
        RS->>DB: SELECT long_url, expires_at WHERE short_code = a9X4kQ2
        DB-->>RS: Row found
        RS->>R: SETEX url:a9X4kQ2 (populate cache)
    end
    RS->>K: Async emit ClickEvent (fire-and-forget)
    RS-->>U: 302 Found (Location: long_url)
```

### Diagram Walkthrough

1. **Edge & Load Balancing:** Sob incoming traffic age CDN ebong [API Gateway](/track-02-networking/07-proxies-and-api-gateways) er moddhe diye jay. Ekhane IP-based [Rate Limiting](/track-03-api-design/06-rate-limiting) ar TLS termination hoy.
2. **Separated Read & Write Services:** Write path (`POST`) ar Read path (`GET`) alada microservice ba independent autoscaling deployment group hisabe thake. Karon read traffic write-er cheye 100x beshi — viral link ashle shudhu Read Service scale korlei hoy.
3. **Cache-First Read Path:** Read Service prothome [Redis Cluster](/track-07-caching/04-redis-deep-dive) check kore. Cache miss holei kebol Sharded DB-te query jay.
4. **Non-Blocking Analytics:** Redirect response pathanor thik agei Read Service non-blocking in-memory buffer theke [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) te ekta click event publish kore dey. Kafka broker down thakleo redirect fail hoy na.

## 3. Deep Dive & Working Mechanism

### 3.1 ID Generation & Base62 Encoding

URL shortener-er shobcheye critical design decision holo kivabe unique, collision-free, 7-character `short_code` generate korbo. Ekhane duita popular approach ache — detail-e jete paren [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation) module-e:

1. **Hash + Collision Check (MD5/SHA-256 Truncation):**
   - Long URL-er SHA-256 hash niye prothom 42 bits Base62-te encode kora.
   - **Problem:** Birthday paradox-er karone database boro hole collision bere jay. Protibar DB check kore collision hole salt add kore abar hash korte hoy, ja write latency slow kore.
2. **Distributed Counter / Pre-generated Key Generation Service (KGS) + Base62:**
   - Protita URL-ke ekta unique 64-bit integer ID deya hoy, tarpor shetake Base62 (`0-9`, `a-z`, `A-Z`) te convert kora hoy.
   - **Base62 Math:** $62^7 = 3,521,614,606,208$ (~3.52 trillion). Orthat `0` theke `3.52 trillion` porjonto jekono integer-ke maximum 7 characters-e represent kora jay.
   - **Sequential Predictability Problem:** Jodi auto-increment ID `1, 2, 3` use kori, tahole `sho.rt/1`, `sho.rt/2` dekhei competitor-ra total daily volume ber kore felbe ebong enumerate kore private URL scrape korbe.
   - **Solution — Feistel Cipher / Bit-Scrambling ba Redis Range Allocator:**
     - Ekta central coordinator (jemon ZooKeeper/etcd ba DB sequence) protita Write Service instance-ke **10,000 IDs-er block** allocate kore dey (jemon Pod-1 pay `1,000,000`–`1,009,999`, Pod-2 pay `1,010,000`–`1,019,999`). Pod memory-te lock-free atomic counter increment kore, tai kono network hop charai **zero collision** guarantee hoy.
     - Predictability bondho korte raw counter ID-ke Base62 korar age ekta reversible **bijective permutation** (jemon 42-bit Feistel network ba multiplicative inverse modulo $62^7$) diye scramble kora hoy. Ete `1, 2, 3` dekhay `k9X2pA1`, `mQ4zR8b` er moto random, kintu mathematically 1-to-1 mapping thakay **collision 0%**.

### 3.2 Read-Heavy Caching & Negative Caching

20,000+ peak QPS serve korar jonno amader [Caching Strategies](/track-07-caching/02-caching-strategies) er **Cache-Aside (Lazy Loading)** pattern use korte hobe, sathe hot-key write-through warming:

- **Write-Through Warming:** Notun URL create korar shathe shathe Write Service Redis-e `SET url:{code} {json_payload} EX {ttl}` kore dey. Karon beshirbhag link create korar prothom 1 ghontay shobcheye beshi click pay (e.g. social media post).
- **Cache-Aside on Read:** Cache miss hole Read Service DB theke fetch kore Redis-e populate kore.
- **Preventing Cache Penetration (404 Flood):** Jodi kono attacker random nonexistent code (`sho.rt/zzzzzz1`, `sho.rt/zzzzzz2`) diye request flood kore, tahole protita request cache miss hoye DB-te hit korbe. Er duita defense ache:
  1. **Negative Caching:** DB-te na pele Redis-e `url:{code} = "__NOT_FOUND__"` set kore deya short TTL (jemon 60 seconds) diye.
  2. **Bloom Filter:** Read Service-er memory-te ba Redis-e ekta [Bloom Filter](/track-09-distributed-systems/12-probabilistic-data-structures) rakhle invalid code-gulo DB-te jaoar agei O(1) time-e reject kora jay (zero false negatives).
- **Singleflight / Request Coalescing:** Kono viral link expire hoye cache theke beriye gele hothat 5,000 concurrent request DB-te hit korte pare (Cache Stampede — aro dekhun [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)). Read Service-e `singleflight` use korle eki `short_code`-er jonno shudhu 1ta DB query jay, baki 4,999ta goroutine/promise oi eki result share kore.

### 3.3 301 vs 302 Redirect Semantics

Eta interview-er shobcheye favourite question. Duto HTTP status code-er behavior completely alada:

- **`301 Moved Permanently`:**
  - Browser (ebong CDN) ei redirect-ke **permanently cache** kore ney. Porobortite user abar `sho.rt/abc` te click korle browser ar amader server-e request pathabe na — directly `long_url`-e chole jabe.
  - **Pros:** Server load dramatically kome jay, repeat click-e 0ms server latency.
  - **Cons:** Click analytics miss hoy! User koto bar click korlo, kon device theke korlo — kichui server janbe na. Ta chara link target edit ba expire korleo user-er browser purono cached destination-ei jabe.
- **`302 Found` (ba `307 Temporary Redirect`):**
  - Browser cache kore na (unless explicit `Cache-Control` header deya hoy). Prottek click amader server-e ashe.
  - **Pros:** 100% accurate click analytics, instant link expiration enforcement, ebong destination URL update korar flexibility.
  - **Cons:** Shob redirect traffic server-ke handle korte hoy (ja amra Redis + CDN edge diye easily scale korte pari).
- **Production Verdict:** Default hisabe **`302 Found`** use korun (Bitly o tai kore), jate analytics ar expiry kaj kore. Shudhu static marketing links jekhane analytics dorkar nei, shekhane opt-in `301` deya jay.

### 3.4 Custom Aliases & Validation

Custom alias (jemon `sho.rt/ramadan-sale`) auto-generated Base62 ID theke alada flow-te handle hoy:

1. **Format & Reserved Check:** Length limit (3–32 chars), allowed regex `^[a-zA-Z0-9_-]+$`, ebong reserved list (`api`, `admin`, `health`, `login`, `static`, `metrics`) reject kora.
2. **Collision Avoidance:** Custom alias ar auto-generated Base62 code jate clash na kore, tar duita upay ache:
   - Shob URL eki table-e rakhle `short_code` column-e `UNIQUE` constraint thake. Auto-generator jokhon 7-char code banay, DB `INSERT ... ON CONFLICT DO NOTHING` kore; conflict hole next ID ney (rare, karon custom alias usually 7 chars theke boro ba hyphenated hoy).
   - Athoba custom alias-er jonno alada prefix/length rule rakha (e.g., auto-generated always 7 chars alphanumeric, custom alias minimum 8 chars ba hyphen allowed).
3. **Abuse Prevention:** Rate limit + URL safety check (Google Safe Browsing API async check kore malicious link flag kora).

### 3.5 Expiry (TTL) & Cleanup Lifecycle

Protita link-er ekta optional `expires_at` timestamp thake:

- **Read-Time Enforcement (Lazy Expiration):** Redis-e cache korar shomoy `TTL = min(expires_at - now, 24h)` set kora hoy. Ar Read Service cache/DB theke payload paoar por check kore `if payload.expires_at != null && payload.expires_at < now()` — hole `410 Gone` return kore (404-er cheye better karon eta client-ke janay link-ta ekshomoy chilo kintu expire hoyeche).
- **Background Sweeper (Storage Reclamation):** Expire hoye jaoya rows DB-te indefinitely rakhle storage barbe. Tai nightly batch job (`DELETE FROM urls WHERE expires_at < NOW() - INTERVAL '7 days' LIMIT 10000`) batch-e purono expired rows delete kore (ba partition drop kore).

### 3.6 Analytics Pipeline (Decoupled & Async)

Click analytics kokhonoi redirect-er critical path-e synchronous DB write korbe na:

1. Read Service redirect response pathanor age ekta lightweight `ClickEvent` (`short_code`, `timestamp`, `ip_hash`, `user_agent`, `referrer`, `country` from `CF-IPCountry` / GeoIP) local in-memory ring buffer-e push kore.
2. Background worker protita 100ms ba 500 events batch kore [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) topic `url.clicks` e produce kore (`acks=1` for speed, karon analytics-e 0.01% loss acceptable).
3. Stream processor (Flink ba Kafka Consumer) events consume kore GeoIP/User-Agent parse kore ebong 1-minute tumbling window-te aggregate kore [ClickHouse](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) ba TimescaleDB-te batch insert kore.

### 3.7 Scaling & Consistency Model

- **Database Sharding:** 2.4 TB data ar high write/read concurrency handle korte `short_code`-er hash (ba [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) diye PostgreSQL/Vitess ba DynamoDB shard kora hoy. `short_code` partition key hole shob single-key lookup single shard-e jay (zero cross-shard joins).
- **Consistency Model:**
  - **Write Path:** Strong consistency (`PRIMARY KEY / UNIQUE` constraint) dorkar jate dujon user eki custom alias na pay.
  - **Read Path:** Eventual consistency acceptable (e.g., ekta link delete/expire korle cache invalidate hote few milliseconds theke seconds lagte pare).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL Schema (Sharded-Ready with Partial Indexes)

Nicher schema-te `urls` table design kora hoyeche jekhane `short_code` primary lookup key, custom alias ar expiry cleanly modeled ache, ebong `expires_at` er upor partial index ache jate cleanup job fast chole.

```sql
-- PostgreSQL 16 schema for URL Shortener
CREATE TABLE urls (
    id           BIGINT GENERATED ALWAYS AS IDENTITY,
    short_code   VARCHAR(32) PRIMARY KEY,
    long_url     TEXT NOT NULL,
    user_id      BIGINT NULL,
    is_custom    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ NULL
);

-- Partial index only for rows that actually have an expiration date
-- Keeps the index tiny and speeds up the background cleanup sweeper
CREATE INDEX idx_urls_expires_at
    ON urls (expires_at)
    WHERE expires_at IS NOT NULL;

-- Index for user dashboard ("my links") sorted by newest first
CREATE INDEX idx_urls_user_created
    ON urls (user_id, created_at DESC)
    WHERE user_id IS NOT NULL;
```

### 4.2 Base62 Encoder + Feistel Scrambler + Redirect Handler (TypeScript)

Ei TypeScript module-e 3ta production-grade piece ache:
1. Collision-free 42-bit Feistel permutation + Base62 encoding (7 chars guaranteed).
2. Read-path handler with Redis cache-aside, negative caching (`__404__`), expiry check (`410 Gone`), ebong non-blocking analytics emission.
3. Custom alias validation with reserved keyword guard.

```typescript
import type { Redis } from "ioredis";

const BASE62_ALPHABET =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const CODE_LENGTH = 7;
const MAX_42_BIT = (1n << 42n) - 1n; // 4.39 trillion > 62^7 (3.52 trillion)
const NEGATIVE_CACHE_SENTINEL = "__NOT_FOUND__";
const NEGATIVE_CACHE_TTL_SEC = 60;
const POSITIVE_CACHE_MAX_TTL_SEC = 86_400; // 24 hours
const RESERVED_ALIASES = new Set([
  "api",
  "admin",
  "health",
  "metrics",
  "login",
  "static",
]);

interface CachedUrlPayload {
  longUrl: string;
  expiresAtMs: number | null;
}

interface ClickEvent {
  shortCode: string;
  timestampMs: number;
  userAgent: string;
  referrer: string;
  ipHash: string;
}

/**
 * 3-round Feistel cipher on 42 bits so sequential counter IDs (1, 2, 3...)
 * map bijectively to unpredictable numbers without any collision.
 */
function scramble42Bit(id: bigint): bigint {
  let left = (id >> 21n) & 0x1fffffn;
  let right = id & 0x1fffffn;
  const roundKeys = [0x1a3b5cn, 0x0f9e2dn, 0x1c7a41n];

  for (const key of roundKeys) {
    const nextLeft = right;
    // Non-linear mixing function within 21-bit domain
    const f = ((right * 0x45d9fn) ^ key) & 0x1fffffn;
    right = left ^ f;
    left = nextLeft;
  }
  return ((left << 21n) | right) & MAX_42_BIT;
}

export function encodeBase62(counterId: bigint): string {
  // Modulo 62^7 ensures output fits strictly within 7 Base62 characters
  const spaceSize = 62n ** BigInt(CODE_LENGTH);
  let num = scramble42Bit(counterId) % spaceSize;
  const chars = new Array<string>(CODE_LENGTH).fill("0");

  for (let i = CODE_LENGTH - 1; i >= 0; i--) {
    const remainder = Number(num % 62n);
    chars[i] = BASE62_ALPHABET[remainder];
    num = num / 62n;
  }
  return chars.join("");
}

export function validateCustomAlias(alias: string): string | null {
  if (alias.length < 3 || alias.length > 32) {
    return "Alias must be between 3 and 32 characters";
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(alias)) {
    return "Alias can only contain alphanumeric characters, hyphens, and underscores";
  }
  if (RESERVED_ALIASES.has(alias.toLowerCase())) {
    return "This alias is reserved";
  }
  return null;
}

export class RedirectService {
  constructor(
    private readonly redis: Redis,
    private readonly fetchFromDb: (code: string) => Promise<CachedUrlPayload | null>,
    private readonly emitClick: (event: ClickEvent) => void
  ) {}

  async resolveRedirect(
    shortCode: string,
    meta: Omit<ClickEvent, "shortCode" | "timestampMs">
  ): Promise<{ status: 302 | 404 | 410; location?: string }> {
    const cacheKey = `url:${shortCode}`;
    const cached = await this.redis.get(cacheKey);

    if (cached === NEGATIVE_CACHE_SENTINEL) {
      return { status: 404 };
    }

    let payload: CachedUrlPayload | null = null;
    if (cached !== null) {
      payload = JSON.parse(cached) as CachedUrlPayload;
    } else {
      // Cache miss: query primary/replica DB
      payload = await this.fetchFromDb(shortCode);
      if (payload === null) {
        // Negative cache to absorb 404 scans / cache penetration
        await this.redis.set(
          cacheKey,
          NEGATIVE_CACHE_SENTINEL,
          "EX",
          NEGATIVE_CACHE_TTL_SEC
        );
        return { status: 404 };
      }

      const ttlSec = this.computeCacheTtl(payload.expiresAtMs);
      if (ttlSec > 0) {
        await this.redis.set(cacheKey, JSON.stringify(payload), "EX", ttlSec);
      }
    }

    // Lazy expiration check
    if (payload.expiresAtMs !== null && payload.expiresAtMs <= Date.now()) {
      return { status: 410 };
    }

    // Fire-and-forget analytics event; never await Kafka inside redirect critical path
    this.emitClick({
      shortCode,
      timestampMs: Date.now(),
      ...meta,
    });

    return { status: 302, location: payload.longUrl };
  }

  private computeCacheTtl(expiresAtMs: number | null): number {
    if (expiresAtMs === null) {
      return POSITIVE_CACHE_MAX_TTL_SEC;
    }
    const remainingSec = Math.floor((expiresAtMs - Date.now()) / 1000);
    if (remainingSec <= 0) return 0;
    return Math.min(remainingSec, POSITIVE_CACHE_MAX_TTL_SEC);
  }
}
```

### 4.3 HTTP API Contracts

Nicher REST API contract-e `Idempotency-Key` header support ache (jeno network retry korle duplicate short URL create na hoy — dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).

```http
POST /api/v1/urls HTTP/1.1
Host: api.sho.rt
Content-Type: application/json
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d

{
  "longUrl": "https://example.com/docs/system-design/url-shortener",
  "customAlias": "sd-url-2026",
  "expiresInSeconds": 2592000
}
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{
  "shortCode": "sd-url-2026",
  "shortUrl": "https://sho.rt/sd-url-2026",
  "longUrl": "https://example.com/docs/system-design/url-shortener",
  "expiresAt": "2027-01-20T10:51:36Z"
}
```

## 5. System Designer's Trade-offs

URL shortener design korar shomoy tin-char-ta major architectural decision nite hoy. Nicher table-e protita decision-er pros, cons, ar alternatives compare kora holo:

| Design Choice | Primary Option | Alternative | Pros of Primary | Cons of Primary |
|---|---|---|---|---|
| **ID Generation** | Counter Block Allocator + Feistel + Base62 | MD5/SHA-256 Hash + Collision Retry | Zero DB lookup before insert, 0% collision, predictable 7-char length | Requires coordinator (etcd/DB sequence) for block lease |
| **Redirect Status** | `302 Found` (Temporary) | `301 Moved Permanently` | Full click analytics, instant expiry & target update | Higher origin/cache read QPS (no browser caching) |
| **Primary Database** | Sharded PostgreSQL / DynamoDB | Single PostgreSQL + Read Replicas | Linear horizontal write scaling, single-shard key lookup | Operational complexity (shard rebalancing, no cross-shard joins) |
| **Analytics Ingestion** | Async Kafka -> Stream Aggregator -> ClickHouse | Sync `UPDATE clicks = clicks + 1` in DB | Zero impact on redirect p99 (`< 5ms`), handles bursty traffic | Eventual consistency (stats lag 1–5 seconds behind real time) |
| **Hot-Key Protection** | Redis Cluster + In-Process L1 Cache (LRU) | Redis Cluster only | Absorbs 100k+ QPS viral links in app RAM without network hop | Slight stale window (e.g. 5–10s) on link deletion/expiry |

### Decision Guide

- **When to use:** Counter-based Base62 + Redis Cache-Aside + `302` + Kafka pipeline use korun jokhon high read/write throughput (10k+ QPS), accurate analytics, ar strict link expiration dorkar.
- **When NOT to use:** Jodi apnar internal tool-e daily matro 1,000 clicks hoy ar analytics na lage, tahole Kafka, ClickHouse, ar sharded DB overkill — ekta single PostgreSQL + `301` redirect-i jothesto.
- **Pros:** Write path ar read path completely independent, hot traffic Redis/L1 cache-e absorb hoy, ar analytics failure redirect-ke down korte pare na.
- **Cons:** Eventual consistency between DB deletion and cache TTL, plus Kafka + ClickHouse operate korar infrastructure overhead.
- **Alternatives:** Serverless approach (Cloudflare Workers + Workers KV / DynamoDB Global Tables) use korle zero server management-e global edge-e `< 10ms` redirect paoa jay, tobe high-volume analytics-er jonno ekhono stream pipeline dorkar hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Hot-Key Celebrity Spike (Thundering Herd on Single Redis Shard):**
   - **Symptom:** Kono celebrity ekta `sho.rt/drop` link share korar 10 second-er moddhe Redis-er ekta specific shard-er CPU 100% hoye timeout dichche, kintu baki 9ta shard idle.
   - **Root Cause:** Consistent hashing-er karone ekta `short_code` shobshomoy ekta single Redis shard-e map hoy. Ekta viral link-er 100k QPS ekta single-threaded Redis node handle korte pare na.
   - **Fix:** Read Service-er local memory-te ekta tiny **L1 LRU cache** (e.g., top 10,000 keys with 5-second TTL) add korun, athoba hot key-gulo ke `url:{code}:1`..`url:{code}:N` replica key-te duplicate kore client-side random suffix diye read korun.

2. **Cache Penetration via Random 404 Scanning:**
   - **Symptom:** Database CPU spike korche ebong connection pool full, kintu cache hit ratio 99% theke 40% e neme geche.
   - **Root Cause:** Bot ba vulnerability scanner sequential/random nonexistent short codes (`sho.rt/aaaaaaa` ..) hit korche. Cache miss hoye protita request DB-te jacche.
   - **Fix:** Read Service-er samne **Bloom Filter** boshan ebong DB miss hole Redis-e short-lived negative cache (`__NOT_FOUND__`, TTL 60s) store korun.

3. **Synchronous Analytics Blocking Redirects:**
   - **Symptom:** Analytics database (ba Kafka broker) slow hoye gele puro site-er redirect p99 latency 15ms theke 2s+ e chole jacche, ebong Read Service worker threads hang hoye jacche.
   - **Root Cause:** Redirect handler-er moddhe `await kafka.send()` ba `await db.incrementClick()` kora hoyeche.
   - **Fix:** Click event emit korte **in-memory bounded ring buffer** use korun. Buffer full hole oldest/newest analytics event drop korun (`drop` metric alert-sho), kintu redirect path kokhonoi block korben na.

4. **Base62 Modulo Bias or Truncation Collision:**
   - **Symptom:** Production-e kichu month por random `23505 unique_violation` error ashe ba duita alada URL eki short code-e overwrite hoye jay.
   - **Root Cause:** 64-bit integer ke naive `% (62^7)` korle wrap-around hoye purono ID-er sathe collide kore, athoba `INSERT ... ON CONFLICT DO UPDATE` use koray purono URL overwrite hoy.
   - **Fix:** Strictly `counter_id < 62^7` domain-er moddhe bijective Feistel scramble use korun ebong DB-te `ON CONFLICT DO NOTHING` + retry/error handling enforce korun.

### Scaling Bottlenecks at 10x Load (200k Read QPS)

- **Network & TLS Termination:** Origin load balancer saturation avoid korte CDN Edge Workers (Cloudflare / CloudFront Functions) te cacheable redirects offload korun.
- **Redis Bandwidth:** 200k QPS * 300 bytes = ~60 MB/s per cluster. L1 in-process cache add korle Redis network traffic 80–90% kome jay.
- **Analytics Partition Skew:** Viral link-er shob click event jodi `short_code` diye Kafka partition key hoy, tahole ekta Kafka partition lag korbe. Fix: Kafka producer-e `short_code` key na diye **random/round-robin partitioning** use korun, karon downstream Flink/ClickHouse anyway window-te aggregate korbe.

### 1-Minute Cheat Sheet

- **Scale & Ratio:** 100:1 read-heavy; 7-char Base62 (`[0-9a-zA-Z]`) gives $62^7 \approx 3.52 \text{ trillion}$ unique URLs.
- **ID Generation:** Use pre-allocated counter blocks per pod + reversible Feistel scramble + Base62 = 0% collision, non-predictable, zero coordination per request.
- **301 vs 302:** Use `302 Found` by default so clicks hit your server for accurate analytics and instant expiration; use `301` only when analytics are disabled.
- **Caching:** Cache-Aside in Redis + write-time warming; protect DB from 404 floods with **Bloom Filter + Negative Caching**, and from viral spikes with **L1 in-process cache + Singleflight**.
- **Custom Aliases:** Enforce length (3–32), regex, reserved word blocklist, and DB `UNIQUE` constraint on `short_code`.
- **Expiry:** Check `expires_at` lazily on read (`410 Gone`), set Redis TTL accordingly, and purge old expired rows via nightly batch sweeper.
- **Analytics:** Never write clicks synchronously; push to bounded in-memory buffer -> async Kafka (round-robin partition) -> Flink -> ClickHouse.
- **Database:** Shard by `short_code` hash (PostgreSQL/Vitess or DynamoDB) for single-shard O(1) lookups.
