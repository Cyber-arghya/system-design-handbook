---
title: "Distributed Caching Failure Modes"
description: "Cache stampede, single-flight, probabilistic early expiration, penetration, avalanche, hot keys, and cold-start warming in distributed caches."
---

# Distributed Caching Failure Modes

> Cache jokhon kaj kore tokhon apnar database 2% CPU te ghumay; kintu cache jokhon bhul bhabe fail kore tokhon 10 second er moddhei puro production system crash kore. Ei module e amra distributed cache er shobcheye bhoyonkor 5 ti failure mode ar tader production-grade solution gulo shikhbo.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [Caching Strategies](/track-07-caching/02-caching-strategies) · [Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekta flash sale shuru hoyeche — 100,000 requests per second (QPS) asche. Apnar Redis cluster 99% cache hit ratio dicche, tai PostgreSQL primary te matro 1,000 QPS jacche. Dashboard sobuj, p99 latency 12ms, shobai khushi.

Ebar chinta korun ekta chhoto ghotona ghotlo:

- **Scenario A:** Flash-sale er main product key `product:iphone-16` er 5-minute TTL thik 12:00:00 PM e expire holo. Oi ek millisecond e 4,000 concurrent request cache miss pelo — shobai ekshathe PostgreSQL e same `SELECT * FROM products` query pathalo.
- **Scenario B:** Ekta automated scraper ba DDoS bot `product:-999`, `product:999999991`, `product:999999992` erokom 20,000 random nonexistent ID request korlo. Kono key-i cache e nai, database eo nai — tai protiti request cache bypass kore direct DB te aghat korlo.
- **Scenario C:** Raat 12 tay batch job diye 2 million product er cache load kora hoyechilo, shobar TTL exactly `3600` second. Thik raat 1 tay shob 2 million key ekshathe expire holo, hit ratio 99% theke 0% e namlo, ar 5 second er moddhe database OOM kill hoye gelo.
- **Scenario D:** Ekjon celebrity ekta post dilo. 16-shard Redis Cluster er 15 ta shard 8% CPU te boshe ache, kintu oi ekta key `post:88412` jei shard e hash hoyeche shei shard 100% CPU te choke hoye timeout dicche.
- **Scenario E:** Region failover er por notun Redis cluster uthlo — memory ekdom khali (cold). 100% traffic direct database e giye failover er shomoy-i secondary region takeo fele dilo.

Ekta real-world analogy bhabun: ekta bridge er capacity 500 gari per minute. Bridge er age ekta toll plaza (cache) 99% gari ke bypass lane diye ghurai dey, tai bridge e matro 5 ta gari dhuke. Ekhon jodi toll plaza hothat bondho hoye jay ba shob gari ekshathe same gate e dhuke pore, tahole bridge ta 10 second er moddhe bhenge porbe. **Cache shudhu latency komanor tool na — high-traffic system e cache holo database er primary shock absorber.**

Cache hit ratio 99% theke 95% e namle shuney mone hoy "matro 4% komse" — kintu math ta bhoyonkor:

- **99% hit ratio:** DB te jay `1%` traffic (100,000 QPS er moddhe **1,000 QPS**).
- **95% hit ratio:** DB te jay `5%` traffic (**5,000 QPS** — **5x load spike**).
- **90% hit ratio:** DB te jay `10%` traffic (**10,000 QPS** — **10x load spike**).
- **0% hit ratio (cold / avalanche):** DB te jay **100,000 QPS** — **100x load spike**, ja database er connection pool ar CPU ke instant destroy kore dey ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

Eta real world e Facebook (Memcached lease architecture), Twitter/X (celebrity hot keys), Amazon Prime Day (cold-start warming), ar ticket-booking flash sales ([Design Ticket Booking & Flash Sales](/track-15-case-studies/11-ticket-booking-flash-sale)) e protiniyoto dekha jay. Tai senior engineer hisebe cache bosanor shathe shathei ei failure mode gulor defense design kora mandatory.

## 2. Architecture & Visual Diagram

<CacheStampedeSimulator />

Nicher diagram ta dekhay kivabe ekta production-grade distributed caching layer protiti failure mode er jonno alada defense ring toiri kore, jate kono ekta anomaly kokhono primary database ke overwhelmed korte na pare.

```mermaid
flowchart LR
  REQ["Incoming Read Requests"] --> GUARD["Input Validation + Bloom Filter"]
  GUARD -. "invalid or absent ID" .-> FAST404["Fast 404 (Blocks Penetration)"]
  GUARD --> L1["L1 Local Micro-Cache (TTL 2-5s)"]
  L1 -- "L1 Hit (Absorbs Hot Keys)" --> RESP["Response"]
  L1 -- "L1 Miss" --> SF["Single-Flight Coalescer"]
  SF --> XFETCH["L2 Redis Cluster + XFetch Check"]
  XFETCH -- "Fresh Hit or Salted Shard Hit" --> RESP
  XFETCH -- "Negative Sentinel Hit" --> FAST404
  XFETCH -- "Miss or Early Refresh" --> CB["Circuit Breaker + Rate Limiter"]
  CB -- "Open (Avalanche Fallback)" --> STALE["Serve Stale Snapshot"]
  CB -- "Closed (1 Leader Query)" --> DB[("PostgreSQL Primary")]
  DB --> WRITEBACK["Write Cache with Jittered TTL"]
  WRITEBACK --> XFETCH
  WARM["Offline Pre-Warming Job"] -. "Cold Start Hydration" .-> XFETCH
```

**Diagram walkthrough:**

- **Input Validation + Bloom Filter (Penetration Guard):** Invalid format ba database e exist kore na emon ID prothom layer ei reject hoye jay, tai malicious random ID scan Redis ba PostgreSQL ke touch kore na.
- **L1 Local Micro-Cache (Hot Key Shield):** Protiti application pod er nijer RAM e 2–5 second er ekta chhoto bounded LRU cache thake. Celebrity ba flash-sale er moto hot key 100,000 QPS pele shob L1 thekei serve hoy, Redis shard e matro koyeksho QPS jay.
- **Single-Flight Coalescer (Stampede Shield):** Ekta pod e jodi ekshathe 500 ta request same key er jonno miss kore, single-flight tader merge kore matro **1 ta** upstream call pathay; baki 499 ta request oi ekta result er jonno wait kore.
- **L2 Redis Cluster + XFetch + Salted Shards:** Hot key write/read spread korte key splitting (`key#0..N-1`) use hoy, ar **probabilistic early expiration (XFetch)** key expire howar agei background ba single-caller refresh kore dey.
- **Circuit Breaker + Stale Fallback (Avalanche Shield):** Redis cluster crash korle ba massive expiry hole circuit breaker database ke protect kore ar stale fallback serve kore ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).
- **Offline Pre-Warming Job (Cold Start Shield):** Notun cluster deploy ba region failover er agei top hot keys age theke Redis e load kore dewa hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Cache Stampede (Thundering Herd)

**Cache stampede** (ba **thundering herd** / **dogpile effect**) ghote jokhon ekta popular key expire hoy (ba invalidate hoy), ar oi same muhurte onek gulo concurrent request cache miss peye shobai ekshathe origin database e expensive query chalay.

Keno eta eto bhoyonkor? Dhorun ekta homepage recommendation query chalate PostgreSQL er 150ms lage ar key ta protiti second e 2,000 requests pay:

1. `t = 0.000s`: Key `home:trending` er TTL shesh hoye Redis theke delete hoy.
2. `t = 0.001s` theke `t = 0.150s`: Key ta abar populate howar agei 150ms er moddhe `2,000 × 0.15 = 300` ta concurrent request cache miss pay.
3. Shob 300 ta request PostgreSQL e same heavy aggregation query pathay.
4. PostgreSQL er CPU ar I/O saturated hoye query time 150ms theke bere **2,500ms** hoye jay.
5. Query slow howay abar `2,000 × 2.5 = 5,000` ta notun request miss peye queue te joma hoy — **positive feedback loop** toiri hoye database completely freeze hoye jay.

Nicher sequence diagram ta stampede vs single-flight coalescing er tofat clear kore:

```mermaid
sequenceDiagram
  participant C1 as Client 1..500
  participant App as App Pod (Single-Flight)
  participant Redis as Redis L2
  participant DB as PostgreSQL

  Note over C1,DB: Without Coalescing (Stampede)
  C1->>Redis: 500 concurrent GET product:42
  Redis-->>C1: 500x Cache Miss
  C1->>DB: 500 identical SQL queries
  DB-->>C1: Pool exhausted / timeouts

  Note over C1,DB: With Single-Flight Coalescing
  C1->>App: 500 concurrent requests for product:42
  App->>Redis: 1x GET product:42 (Leader)
  Redis-->>App: Cache Miss
  App->>DB: 1x SELECT * FROM products WHERE id = 42
  DB-->>App: Product row (15ms)
  App->>Redis: SET product:42 with TTL + jitter
  App-->>C1: Fan out same result to all 500 callers
```

### 3.2 Request Coalescing (Single-Flight) & Distributed Leases

Stampede thamanor shobcheye clean dui ta mechanism holo **in-process single-flight** ar **distributed lock / lease**.

#### In-Process Single-Flight (Per-Pod Coalescing)

Protiti application instance e ekta in-memory map thake (`key -> inFlightPromise` ba Go er `golang.org/x/sync/singleflight.Group`):

1. Request 1 `product:42` er jonno cache miss peye map e check kore: ei key er jonno ki kono fetch already cholche?
2. Na thakle, Request 1 nijeke **leader** hisebe register kore, DB call shuru kore, ar ekta shared future/channel map e rakhe.
3. Oi 15ms er moddhe Request 2 theke Request 500 same pod e ashle tara map e active entry dekhe DB call na kore oi same future/channel e wait kore.
4. Leader DB theke data peye Redis e write kore, map entry remove kore, ar ekshathe shob 500 caller ke same result return kore.

**Important caveat (Cluster Amplification):** Apnar jodi 50 ta Kubernetes pod thake, tahole in-process single-flight DB queries ke 25,000 theke komiye **50** e namabe (protiti pod theke 1 ta). Beshi bhag system e 50 ta query PostgreSQL shohojei handle kore. Kintu jodi apnar 500 ta pod thake ba query ta 3 second ney, tokhon 500 ta concurrent query-o DB ke fele dite pare.

#### Cross-Node Coalescing: Distributed Lock / Cache Lease

500 pod er moddheo matro **1 ta** DB query ensure korte chaile Redis e ekta short-lived distributed lock (`SET lock:product:42 <token> NX PX 3000`) use kora hoy ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)):

1. Pod-A `SET lock:product:42` acquire kore DB theke recompute kore ar Redis e value likhe lock release kore.
2. Pod-B lock na peye 20–50ms jittered backoff sleep kore abar Redis `GET` retry kore (ba purono stale value serve kore).
3. **Failure edge case:** Pod-A jodi lock niye crash kore, 3-second `PX` expiry lock ta auto-release korbe; kintu lock TTL query latency er cheye chhoto hole duplicate compute hote pare. Tai lock holder er crash ar GC pause er risk thake.

#### Single-Flight Cancellation Hazard

Ekta classic production bug holo **shared context cancellation**: jodi Request 1 (leader) er HTTP client 50ms e disconnect kore ar tar `context.Context` cancel hoy, tahole leader DB call cancel hoye shob 499 waiting caller-o fail korbe! **Fix:** Leader DB fetch e always ekta detached, bounded timeout context (e.g., `context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)`) use korun, ar waiting caller nijer `ctx.Done()` e early exit korte parbe.

### 3.3 Probabilistic Early Expiration (PER / XFetch)

Distributed lock e coordination overhead, wait-retry latency, ar lock-holder crash er jhamela ache. 2015 e Vattani, Chierichetti, ar Lowenstein ekta brilliant lock-free algorithm publish koren: **XFetch (Optimal Probabilistic Cache Stampede Prevention)**.

**Core intuition:** Key ta *actually* expire howar agei, jokhon expiry khub kache chole ashe, kono ekjon lucky reader probabilistically trigger hoye key ta background ba inline recompute kore TTL barai dey — baki shobai tokhon-o valid cached value pete thake!

**The exact formula:** Protiti cached entry te amra 3 ta jinis rakhi:
- `value`: actual payload
- `delta`: last bar ei value ta DB theke compute korte koto shomoy legechilo (seconds)
- `expiry`: logical expiration timestamp (Unix seconds)

Protiti cache read e amra check kori:

```text
shouldRecompute = (now - delta * beta * ln(random(0, 1))) >= expiry
```

Ekhane math ta keno kaj kore bujhun:
- `random(0, 1)` holo `(0, 1]` er uniform random float. Tar natural logarithm `ln(u)` always negative (e.g., `u = 0.5` hole `ln(0.5) = -0.693`; `u = 0.01` hole `ln(0.01) = -4.605`).
- Minus sign er karone `-delta * beta * ln(u)` ekta **positive exponential random variable** hoy.
- `now` jokhon `expiry` theke onek dure (e.g., 250s baki), tokhon `-delta * beta * ln(u) >= 250` howar probability virtually `0`.
- `now` jokhon `expiry` er khub kache (e.g., 2s baki) ar `delta = 0.5s`, `beta = 1.0`, tokhon `P(refresh) = exp(-(expiry - now) / (delta * beta)) = exp(-2 / 0.5) = 1.8%`.
- **Magic property:** Key ta joto **hot** (beshi QPS), toto beshi request oi last 2 second e ashbe, tai statistically ekta request exact right time e refresh trigger korbe! Ar cold key (kom QPS) hole early recompute waste hobe na.
- `beta` tuning: `beta = 1.0` mathematically optimal; `beta > 1.0` (e.g., `1.5–2.0`) aro aggressive early refresh kore jodi traffic bursty hoy; `beta < 1.0` conservative.
- **Physical vs Logical TTL:** Redis er physical TTL ta logical `expiry` er cheye ektu beshi rakhun (e.g., logical TTL 300s, Redis `EX` 360s) jate recompute cholakalin baki reader ra stale value serve pete pare.

### 3.4 Cache Penetration and Negative Caching

**Cache penetration** mane holo emon request asha jar data **cache eo nai, database eo nai**. Protiti request cache miss kore, DB te query chalay, DB returns `0 rows`, application kichu cache kore na — tai porer request abar DB te jay.

Kothay theke eta ashe?
1. **Malicious traffic / DDoS:** Attacker random negative ID (`-1`, `0`) ba random UUID pathiye `GET /api/users/{id}` flood kore.
2. **Broken client / crawler:** Purono deleted product URL Googlebot ba mobile app retry loop e bar bar hit kore.
3. **Business logic gaps:** Unauthenticated user er missing profile row protiti page load e query hoy.

**3-layer defense against penetration:**

1. **Strict Input Validation at the Edge:** ID format (UUID v4, positive 64-bit integer range, valid slug regex) API gateway ba handler er prothom line ei validate korun. `id <= 0` hole Redis ba DB porjonto jawar dorkar nai.
2. **Negative Caching (Sentinel / Null Object):** DB jokhon `NOT FOUND` return kore, tokhon Redis e ekta lightweight sentinel marker (e.g., `"__NULL__"` ba `{"found":false}`) **short TTL + jitter** (typically 30–120 seconds) diye cache kore din.
   - **Trade-off:** Jodi oi ID ta 10 second pore create hoy, tahole negative cache invalidate korte hobe (write path e `DEL product:<id>`), nahole 30–120s porjonto user false 404 dekhbe.
   - **Memory hazard:** Attacker jodi 10 million unique random nonexistent ID pathay ar apni shob negative cache koren, tahole Redis er RAM full hoye valid hot keys evict hoye jabe! Eijonno negative caching er sathe **Bloom Filter** combine kora best practice.
3. **Bloom Filter / Cuckoo Filter Front-Guard:** Ekta space-efficient probabilistic data structure e shob **existing** ID store kora thake ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)).
   - 100 million product ID 1% false-positive rate e store korte Bloom Filter er matro **~114 MB RAM** lage (ekta plain hash set e lagto 3–5 GB).
   - Bloom Filter jodi bole **"definitely NOT present"**, request instant 404 — zero Redis miss, zero DB query, zero memory pollution.
   - Bloom Filter jodi bole **"probably present"** (1% false positive), tokhon normal cache + DB path chole, ar oi 1% false positive ke negative caching absorb kore.
   - Note: Standard Bloom filter delete support kore na — deletion lagle **Counting Bloom Filter**, **Cuckoo Filter**, ba periodic rebuild (e.g., nightly snapshot) use korun.

### 3.5 Cache Avalanche

**Cache avalanche** holo stampede er macro-scale bhoyonkor version: ekta key na, **hajar hajar ba lokkho key ekshathe unavailable hoye jay**, jate database e sudden 50x–100x traffic tsunami aghat kore.

Avalanche dui bhabe ghote:

1. **Correlated Expiration Avalanche:** Batch job ba cache-warming script shob 500,000 catalog item same `EX 3600` diye load koreche. Ek ghonta por exact same second e shob key expire hoy.
2. **Infrastructure Outage Avalanche:** Ekta Redis primary node OOM crash kore (failover nite 10–30s lage), ba ekta network partition Redis cluster ke unreachable kore dey, ba `FLUSHALL` bhul kore production e chaliye dewa hoy.

**Multi-layered defense against avalanche:**

1. **TTL Jitter (Mandatory Baseline):** Kokhono fixed TTL use korben na. Protiti TTL e ±10% to ±20% random jitter add korun ([Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)): `effectiveTTL = baseTTL + random(-0.15 * baseTTL, +0.15 * baseTTL)`. Ete 500,000 key 1 second e expire na hoye 18 minute jure smoothly spread hoy.
2. **Multi-Tier Caching (L1 + L2 + Stale Backup):** Redis down holeo application pod er L1 cache (ba ekta separate standby Redis / CDN edge cache) traffic er boro ongsho absorb kore.
3. **Logical Expiration + Stale-While-Revalidate:** Cache entry delete na kore background refresh use korun; Redis reachable thakle stale data serve kore DB ke bachano jay ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
4. **Circuit Breaker + Concurrency Limit + Load Shedding:** Redis down hoye gele jodi shob 100,000 QPS direct PostgreSQL e fall back kore, tahole PostgreSQL-o down hoye jabe (cascading failure). Database er shamne **semaphore / bulkhead** (max N concurrent DB queries per pod) ar **circuit breaker** bosan ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)). 5% request ke `503 Service Unavailable` dewa 100% system ke 45 minute down korar cheye onek bhalo.
5. **High-Availability Redis Topology:** Production e single-node Redis avoid korun. Redis Cluster (multi-AZ primaries + replicas) ba Sentinel use korun jate ekta AZ ba node mara gele shudhu 1/N hash slots briefly affected hoy ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).

### 3.6 Hot Keys and Key Splitting

Distributed cache e data consistent hashing ba Redis Cluster er 16,384 hash slots diye shard kora hoy ([Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)). Kintu real-world traffic kokhono uniform hoy na — eta **Zipfian (power-law) distribution** follow kore: top 0.1% keys prai 40–60% traffic generate kore.

Dhorun apnar 16-shard Redis Cluster ache, protiti shard comfortably 80,000 QPS handle korte pare (total capacity = 1.28M QPS). Ekhon ekta cricket match er live score key `match:ind-vs-ban:score` e hothat **250,000 QPS** asche:

- `CRC16("match:ind-vs-ban:score") % 16384` always **exact same hash slot** e map hoy — mane **exact same single Redis shard** (ar Redis er single-threaded command execution loop!).
- Shard 7 e 250,000 QPS giye CPU 100% ar network NIC saturate hoye timeout shuru kore; baki 15 ta shard 10% load e bose thake.
- Shudhu `match:ind-vs-ban:score` na, Shard 7 e thaka baki shob innocent key-o timeout khay (noisy neighbor collapse)!

**Step 1 — Hot Key Detection:**
- **Redis built-in:** `redis-cli --hotkeys` (requires `allkeys-lfu` or `volatile-lfu` eviction policy) ba `MONITOR` sampling (never run `MONITOR` continuously in prod — 50%+ throughput drop!).
- **Client-side / Proxy Heavy-Hitter Tracking:** Application SDK te Count-Min Sketch ba sliding-window Top-K tracker rekhe real-time e detect kora kon key > 5,000 QPS cross korche.

**Step 2 — 3 Proven Mitigations for Hot Keys:**

1. **L1 Local In-Process Cache (Best for Read-Heavy Hot Keys):** Application pod er local memory te hot key gulo 2–10 second TTL diye cache korun (ba **Redis Client-Side Caching** `CLIENT TRACKING ON` use kore invalidation message receive korun). Apnar 100 ta app pod thakle 250,000 QPS komiye Redis e jay matro `100 pods / 2s = 50 QPS` — **5,000x load reduction**!
2. **Key Splitting / Key Salting (Horizontal Shard Fan-Out):** Ekta hot key ke `K` ta replica key te bhag korun (e.g., `K = 16` for a 16-shard cluster):
   - **Write path:** Value update korar shomoy `match:score#0`, `match:score#1`, ..., `match:score#15` shob gulo shard e pipeline kore write korun (careful: hash tags `{...}` use korben na, nahole shob same slot e jabe!).
   - **Read path:** Reader randomly `r = randInt(0, K-1)` pick kore `match:score#<r>` read kore.
   - **Result:** 250,000 QPS shob 16 ta shard e ~15,625 QPS kore evenly distribute hoye jay!
   - **Trade-off:** Write amplification `K`x bare ar update er 1–5ms window e different shard e slight inconsistency thakte pare. Dynamic detection diye shudhu detected hot keys kei salt kora bhalo.
3. **Read-Replica Scaling:** Redis Cluster e `READONLY` mode enable kore shard er read replicas theke read serve kora jay (linear read scaling with slight async replication lag).

### 3.7 Cold Start and Cache Warming

**Cold start** ghote jokhon ekta notun cache cluster start hoy, Redis restart hoy (AOF/RDB disabled ba corrupted), region failover hoy, ba notun deployment e cache key version prefix bump kora hoy (`v1:` -> `v2:`).

Result: Hit ratio 98% theke instant **0%** e name. Apnar primary DB normally 2,000 QPS handle korar jonno sized — cold cache er karone hothat 100,000 QPS eshe DB ke dead kore dey.

**4 Production Strategies for Cache Warming:**

1. **Offline Pre-Warming Pipeline (Top-K Hydration):**
   - Analytics warehouse, access logs, ba DB popularity index theke top 50,000–500,000 hot keys query kore (ja 80–90% traffic cover kore) ekta rate-limited worker job diye notun Redis cluster e load korun *traffic switch korar agei*.
   - **Mandatory rule:** Warming job e **rate limit** (e.g., max 500 DB queries/sec) ar **TTL jitter** rakhte hobe — nahole warming job nijei DB ke overload korbe ar 1 ghonta por avalanche create korbe!
2. **Gradual Traffic Shifting (Canary Ramp):**
   - Notun region ba notun key-prefix e 100% traffic ekshathe shift korben na ([Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)).
   - 1% -> 5% -> 15% -> 50% -> 100% ramp korun 15–30 minute dhore, jate organic read traffic safe speed e cache warm kore.
3. **Shadow Traffic / Dark Launch Replay:**
   - Production load balancer theke real read traffic er ekta copy asynchronously notun cluster e mirror korun (response discard kore). 10 minute ei notun cluster 95%+ real working set diye warm hoye jay!
4. **Dual-Read Key Version Migration:**
   - Schema change er karone `v1:user:42` theke `v2:user:42` te migrate korar shomoy `v1` instant drop korben na. Prothome `v2` write + `v2` read with fallback to `v1` chalayen, ba background backfill complete howar por switch korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Go: Single-Flight + Probabilistic Early Expiration (XFetch) + Negative Caching + Jitter

Ei production-grade Go service ta ekshathe **4 ti defense** combine kore:
1. `singleflight.Group` diye in-process stampede prevention (detached timeout context shoho jate leader cancel hole waiters fail na kore).
2. **XFetch** algorithm diye lock-free probabilistic early refresh.
3. **Negative caching** (`NotFound` sentinel) short TTL diye penetration mitigation.
4. **TTL jitter** (±15%) diye avalanche prevention.

```go
// resilient_cache.go — Single-Flight + XFetch (PER) + Negative Caching + TTL Jitter (Go 1.22+)
package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"time"

	"golang.org/x/sync/singleflight"
)

const (
	DefaultLogicalTTL   = 5 * time.Minute
	PhysicalTTLBuffer   = 60 * time.Second // Keeps stale entry alive during early refresh
	NegativeCacheTTL    = 45 * time.Second // Short TTL for missing keys
	TTLJitterRatio      = 0.15             // +/- 15% jitter to prevent correlated expiry
	XFetchBeta          = 1.0              // Higher beta = more aggressive early refresh
	UpstreamFetchBudget = 2 * time.Second  // Hard timeout for DB recomputation
)

var ErrNotFound = errors.New("record not found")

type RedisClient interface {
	Get(ctx context.Context, key string) ([]byte, error)
	Set(ctx context.Context, key string, value []byte, ttl time.Duration) error
}

// CacheEnvelope wraps the payload with metadata required by XFetch and negative caching.
type CacheEnvelope[T any] struct {
	Found       bool    `json:"found"`
	Value       T       `json:"value,omitempty"`
	DeltaSec    float64 `json:"delta_sec"`     // Last DB recompute duration in seconds
	LogicalExp  int64   `json:"logical_exp"`   // Unix timestamp (seconds) of logical expiry
}

type ResilientCache[T any] struct {
	redis RedisClient
	sf    singleflight.Group
}

func NewResilientCache[T any](redis RedisClient) *ResilientCache[T] {
	return &ResilientCache[T]{redis: redis}
}

func (c *ResilientCache[T]) GetOrLoad(
	ctx context.Context,
	key string,
	loader func(context.Context) (T, error),
) (T, error) {
	var zero T

	// 1. Fast path: attempt L2 Redis lookup
	raw, err := c.redis.Get(ctx, key)
	if err == nil && len(raw) > 0 {
		var env CacheEnvelope[T]
		if unmarshalErr := json.Unmarshal(raw, &env); unmarshalErr == nil {
			nowSec := float64(time.Now().UnixNano()) / 1e9

			// Check XFetch condition: now - delta * beta * ln(rand()) >= logicalExp
			if !shouldTriggerXFetch(nowSec, env.DeltaSec, float64(env.LogicalExp), XFetchBeta) {
				if !env.Found {
					return zero, ErrNotFound // Negative cache hit: blocks DB penetration
				}
				return env.Value, nil
			}
			// XFetch triggered: fall through to single-flight refresh before physical expiry
		}
	}

	// 2. Coalesce concurrent misses or early refreshes on this pod
	resultCh := c.sf.DoChan(key, func() (any, error) {
		// Detach from caller cancellation so one dropped client cannot abort 499 waiters
		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), UpstreamFetchBudget)
		defer cancel()

		start := time.Now()
		val, loadErr := loader(fetchCtx)
		deltaSec := math.Max(time.Since(start).Seconds(), 0.005) // Floor at 5ms

		if errors.Is(loadErr, ErrNotFound) {
			negTTL := applyJitter(NegativeCacheTTL, TTLJitterRatio)
			negEnv := CacheEnvelope[T]{
				Found:      false,
				DeltaSec:   deltaSec,
				LogicalExp: time.Now().Add(negTTL).Unix(),
			}
			if encoded, mErr := json.Marshal(negEnv); mErr == nil {
				_ = c.redis.Set(fetchCtx, key, encoded, negTTL)
			}
			return zero, ErrNotFound
		}
		if loadErr != nil {
			return zero, fmt.Errorf("upstream loader failed for key %q: %w", key, loadErr)
		}

		logicalTTL := applyJitter(DefaultLogicalTTL, TTLJitterRatio)
		physicalTTL := logicalTTL + PhysicalTTLBuffer
		env := CacheEnvelope[T]{
			Found:      true,
			Value:      val,
			DeltaSec:   deltaSec,
			LogicalExp: time.Now().Add(logicalTTL).Unix(),
		}
		if encoded, mErr := json.Marshal(env); mErr == nil {
			// Best-effort cache fill; do not fail the user request if Redis write errors
			_ = c.redis.Set(fetchCtx, key, encoded, physicalTTL)
		}
		return val, nil
	})

	// Respect the individual caller's timeout while letting the shared fetch finish
	select {
	case <-ctx.Done():
		return zero, ctx.Err()
	case res := <-resultCh:
		if res.Err != nil {
			return zero, res.Err
		}
		return res.Val.(T), nil
	}
}

func shouldTriggerXFetch(nowSec, deltaSec, logicalExpSec, beta float64) bool {
	if nowSec >= logicalExpSec {
		return true
	}
	u := rand.Float64()
	if u <= 1e-12 {
		u = 1e-12 // Guard against math.Log(0) = -Inf
	}
	return (nowSec - deltaSec*beta*math.Log(u)) >= logicalExpSec
}

func applyJitter(base time.Duration, ratio float64) time.Duration {
	// Uniform random multiplier in [1 - ratio, 1 + ratio]
	factor := 1.0 + (rand.Float64()*2.0-1.0)*ratio
	return time.Duration(float64(base) * factor)
}
```

**Code walkthrough (Banglish):**
- `CacheEnvelope` er bhitore `DeltaSec` ar `LogicalExp` store kora hoyeche, ar Redis e physical TTL `logicalTTL + 60s` dewa hoyeche. Fole logical expiry er 2–5 second agei `shouldTriggerXFetch` true hoye ekjon caller DB theke fresh data niye ashe, ar baki shobai tokhon-o valid cache hit pay.
- `c.sf.DoChan` + `context.WithoutCancel(ctx)` pattern ta khub critical: Prothom request jodi client disconnect kore cancel hoye jay, tao shared DB fetch complete hobe ar onno waiters ra data pabe — kintu waiting caller nijer `ctx.Done()` e early abort korte parbe.
- `ErrNotFound` pele `Found: false` diye 45s (±15% jitter) er negative cache lekha hocche, tai missing ID er jonno bar bar PostgreSQL hit hoy na.

### 4.2 TypeScript: Hot Key Splitting (Key Salting) + L1 Micro-Cache

Jokhon ekta single key (e.g., live cricket score ba flash-sale product) 200,000 QPS receive kore, tokhon ekta Redis shard choke hoye jay. Nicher TypeScript module ta **L1 bounded in-process cache** ar **Redis key splitting (`#0..#N-1`)** implement kore:

```ts
// hot-key-cache.ts — L1 micro-cache + Redis hot key splitting (Node.js 20+, strict TypeScript)

const DEFAULT_HOT_KEY_SHARDS = 16; // Spread hot key across 16 Redis Cluster hash slots
const L1_MAX_ENTRIES = 1_000;      // Hard cap to prevent Node.js heap bloat
const L1_TTL_MS = 3_000;           // 3s local TTL cuts Redis QPS by orders of magnitude
const L2_BASE_TTL_SEC = 120;
const L2_JITTER_SEC = 20;

interface RedisClusterPipeline {
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): RedisClusterPipeline;
  exec(): Promise<Array<[Error | null, unknown]>>;
}

interface RedisClusterClient {
  get(key: string): Promise<string | null>;
  pipeline(): RedisClusterPipeline;
}

interface L1Entry<T> {
  value: T;
  expiresAtMs: number;
}

export class HotKeyAwareCache<T> {
  private readonly l1 = new Map<string, L1Entry<T>>();

  constructor(
    private readonly redis: RedisClusterClient,
    private readonly hotKeyPrefixes: ReadonlySet<string>,
    private readonly shardCount: number = DEFAULT_HOT_KEY_SHARDS,
  ) {}

  async get(key: string): Promise<T | null> {
    // 1. Check L1 local in-process micro-cache first (zero network hops)
    const localHit = this.readL1(key);
    if (localHit !== undefined) {
      return localHit;
    }

    // 2. If key is marked hot, pick a random salted replica to spread Redis Cluster load
    const targetRedisKey = this.isHotKey(key) ? this.pickRandomShardKey(key) : key;
    const raw = await this.redis.get(targetRedisKey);
    if (raw === null) {
      return null;
    }

    const parsed = JSON.parse(raw) as T;
    this.writeL1(key, parsed);
    return parsed;
  }

  async set(key: string, value: T): Promise<void> {
    const serialized = JSON.stringify(value);
    const jitteredTtl = L2_BASE_TTL_SEC + Math.floor(Math.random() * L2_JITTER_SEC);

    // 1. Update L1 immediately on the writer pod
    this.writeL1(key, value);

    // 2. For hot keys, fan out writes across all salted shard keys in one pipeline
    const pipeline = this.redis.pipeline();
    if (this.isHotKey(key)) {
      for (let i = 0; i < this.shardCount; i += 1) {
        // Do NOT wrap the base key in {braces}, otherwise all shards map to one hash slot
        pipeline.set(`${key}#${i}`, serialized, 'EX', jitteredTtl);
      }
    } else {
      pipeline.set(key, serialized, 'EX', jitteredTtl);
    }

    const results = await pipeline.exec();
    const failed = results.filter(([err]) => err !== null);
    if (failed.length > 0) {
      throw new Error(`Redis hot-key write partial failure: ${failed.length}/${results.length} shards failed`);
    }
  }

  private isHotKey(key: string): boolean {
    for (const prefix of this.hotKeyPrefixes) {
      if (key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  private pickRandomShardKey(key: string): string {
    const shardIndex = Math.floor(Math.random() * this.shardCount);
    return `${key}#${shardIndex}`;
  }

  private readL1(key: string): T | undefined {
    const entry = this.l1.get(key);
    if (!entry) {
      return undefined;
    }
    if (Date.now() > entry.expiresAtMs) {
      this.l1.delete(key);
      return undefined;
    }
    // Refresh recency for LRU eviction order
    this.l1.delete(key);
    this.l1.set(key, entry);
    return entry.value;
  }

  private writeL1(key: string, value: T): void {
    if (this.l1.size >= L1_MAX_ENTRIES && !this.l1.has(key)) {
      // Evict the oldest (least recently used) entry from JavaScript Map insertion order
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1.delete(oldestKey);
      }
    }
    this.l1.set(key, { value, expiresAtMs: Date.now() + L1_TTL_MS });
  }
}
```

**Code walkthrough (Banglish):**
- Protiti app pod e `L1_MAX_ENTRIES = 1_000` bounded LRU cache ache, jar TTL matro 3 second. Flash sale e 100 ta pod thakle L1 shob hot-key read absorb kore — Redis e traffic 1000x+ kome jay.
- L1 miss hole `isHotKey(key)` check kore random `0..15` suffix lagano hoy (`product:iphone#7`). **Critical detail:** Key er moddhe Redis Cluster hash tag (`{product:iphone}#7`) use kora hoy **nai**, karon hash tag dile CRC16 shudhu `{...}` er bhitore calculate kore shob 16 ta key ke abar same shard ei pathiye dito!
- Write er shomoy `pipeline()` diye shob 16 ta shard key parallel e update hoy, ar `jitteredTtl` dewa hoy jate shob replica ekshathe expire na hoy.

### 4.3 SQL + Kubernetes Job: Rate-Limited Cold-Start Cache Warming

Notun Redis cluster deploy ba disaster recovery failover er age database theke top hot product gulo rate-limited batch e query kore pre-warm korte hoy. Nicher PostgreSQL 16 query ta keyset pagination use kore (offset scan avoid kore) hot items extract kore, ar Kubernetes Job manifest ta controlled concurrency te warmer chalay:

```sql
-- warm_candidates.sql — Keyset-paginated Top-K hot products for cold-start warming (PostgreSQL 16)
-- Requires index: CREATE INDEX idx_products_active_rank ON products (popularity_score DESC, id ASC) WHERE is_active = true;

SELECT
    p.id,
    p.slug,
    p.title,
    p.price_cents,
    p.stock_qty,
    p.popularity_score
FROM products AS p
WHERE p.is_active = true
  AND (
      p.popularity_score < $1
      OR (p.popularity_score = $1 AND p.id > $2)
  )
ORDER BY p.popularity_score DESC, p.id ASC
LIMIT 500;
```

```yaml
# k8s-cache-warmer-job.yaml — Controlled pre-warming before shifting traffic to a cold cluster
apiVersion: batch/v1
kind: Job
metadata:
  name: redis-cold-start-warmer
  namespace: commerce-prod
spec:
  backoffLimit: 3
  activeDeadlineSeconds: 1800 # Hard cap: abort if warming takes over 30 minutes
  template:
    spec:
      restartPolicy: OnFailure
      containers:
        - name: cache-warmer
          image: ghcr.io/acme/cache-warmer:v2.4.1
          args:
            - "--top-k=200000"            # Warm top 200k products (~92% of read traffic)
            - "--batch-size=500"
            - "--max-db-qps=40"           # Rate limit to protect PostgreSQL read replica
            - "--base-ttl-sec=1800"
            - "--ttl-jitter-ratio=0.20"   # Spread expiry over +/- 6 minutes (no avalanche)
          env:
            - name: DB_REPLICA_DSN
              valueFrom:
                secretKeyRef:
                  name: commerce-db-secrets
                  key: replica_dsn        # Always read from replica, never the primary
            - name: TARGET_REDIS_ADDR
              value: "redis-cluster-dr.commerce-prod.svc:6379"
          resources:
            requests:
              cpu: "250m"
              memory: "256Mi"
            limits:
              cpu: "500m"
              memory: "512Mi"
```

**Config walkthrough (Banglish):**
- Warming query always **read replica** (`DB_REPLICA_DSN`) theke chole, primary theke na, ar keyset pagination use kore jate `OFFSET 150000` er moto slow scan na hoy.
- `--max-db-qps=40` ar `--ttl-jitter-ratio=0.20` mandatory guardrails: 200,000 item (400 batches) matro ~10–15 second e warm hoy without stressing the database, ar 30 minute por shob key ekshathe expire hoye secondary avalanche create kore na.

## 5. System Designer's Trade-offs

Protiti failure mode er mitigation nijero kichu cost (complexity, memory, staleness, ba write amplification) niye ashe. Niche 7 ti core defense mechanism er head-to-head comparison:

| Mechanism | Primary Failure Prevented | Latency Impact | Memory / Write Overhead | Consistency / Staleness Risk | Operational Complexity |
|---|---|---|---|---|---|
| In-Process Single-Flight | Cache stampede (per pod) | Zero on hit; waiting callers share leader latency | Negligible (in-flight map) | None (fresh DB read) | Low (stdlib / small helper) |
| Distributed Lock / Lease | Cache stampede (cluster-wide) | Extra lock RTT + retry backoff for waiters | Low (temporary lock keys) | Low (bounded by lock TTL) | Medium (deadlock & GC pause handling) |
| Probabilistic Early Expiration (XFetch) | Cache stampede (hot keys) | Zero lock wait; 1 caller pays recompute early | Extra 16 bytes metadata (`delta`, `exp`) | Slight staleness up to buffer window | Low–Medium (tuning `beta`) |
| Negative Caching (Sentinel) | Cache penetration | Fast negative hit (~1ms) | High risk under random-ID DDoS without filter | False 404 until short TTL or write-invalidation | Low |
| Bloom Filter Front-Guard | Cache penetration (random IDs) | Sub-millisecond local check | ~1.2 bytes per item (1% FP rate) | Needs rebuild/sync on deletes & inserts | Medium–High (distributed sync) |
| TTL Jitter + Circuit Breaker | Cache avalanche | Zero normal overhead; fast-fail during outage | None | Serves stale or 503 during Redis crash | Low–Medium |
| L1 Micro-Cache + Key Splitting | Hot keys (single-shard overload) | Sub-millisecond L1 hits | `K`x Redis write amplification + pod RAM | 2–5s staleness on L1; brief cross-shard skew | Medium–High |
| Offline Pre-Warming + Canary Ramp | Cold start | Zero runtime latency penalty | Extra replica read load during warm job | Warmed data slightly stale before traffic arrives | Medium (pipeline + runbook) |

### When to use these defenses

- **TTL Jitter + In-Process Single-Flight:** Protiti production distributed cache e **by default** use korun — cost prai zero, payoff massive.
- **XFetch (Probabilistic Early Expiration):** Jokhon recomputation expensive (100ms+ aggregation, ML ranking, multi-join query) ar key khub frequently accessed.
- **Bloom Filter + Negative Caching:** Public-facing read APIs (user profile, product detail, short URL lookup) jekhane arbitrary user-supplied ID accept kora hoy ar scraping/DDoS risk ache.
- **L1 Micro-Cache + Key Splitting:** High-skew workloads (social media celebrities, live sports scores, flash-sale SKUs) jekhane single Redis shard > 50% CPU cross kore.
- **Pre-Warming + Canary Ramp:** Multi-region failover, major cache migrations, ba high-traffic launches (e.g., Black Friday, Eid flash sales).

### When NOT to use heavy defenses

- **Low-QPS internal tools (< 100 QPS):** Distributed lock, Bloom filter sync, ba 16-way key splitting add korle maintainability noshto hobe kintu kono real problem solve hobe na.
- **Strict real-time consistency data (bank balance, seat inventory lock):** L1 local cache (3s stale) ba stale-while-revalidate use kora jabe na — ekhane direct transactional DB read ba atomic Lua/row-level lock dorkar.
- **Write-heavy keys (10,000 writes/sec on one key):** Key splitting (`K = 16`) write load ke 160,000 writes/sec kore shard-gulo abar saturate kore dibe.

### Pros of layered caching resilience

- Database er load predictable ar bounded thake — even under 10x traffic bursts ba partial cache outages.
- Tail latency (p99/p99.9) smooth thake, karon key expiry te sudden latency spikes ar queue buildup hoy na ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
- Region failover ar cache cluster upgrade downtime chhara smoothly kora jay.

### Cons and risks

- **Staleness complexity:** L1 local cache + XFetch + negative caching ekshathe thakle user write korar por 2–45 second purono data ba false 404 dekhte pare, jodi invalidation carefully handle na kora hoy.
- **Memory inflation:** Key splitting (`K` copies) ar unchecked negative caching Redis RAM druto bhoriye `allkeys-lru` eviction storm shuru korte pare.
- **Debugging overhead:** "Keno User A notun price dekhche ar User B purono price?" — L1 cache, salted shard, ar negative cache er karone root-cause trace kora kothin hoy without proper observability headers/metrics.

### Alternatives

- **Managed Request Coalescing Proxies:** Memcached-compatible proxies like **Mcrouter** (Meta) ba **Envoy / Varnish / Nginx `proxy_cache_lock`** — app code e single-flight na likhe proxy layer ei stampede absorb kora jay.
- **Refresh-Ahead Background Workers:** Popular top 1,000 keys ke TTL expire howar agei scheduled worker diye proactively refresh kora (good for small, known hot sets like homepage banners).
- **Database Read Replicas + Materialized Views:** Jodi data set chhoto hoy ar consistency strict hoy, over-engineered distributed cache er bodole PostgreSQL materialized view ba dedicated read replica simpler ar safer hote pare.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Single-flight e caller context directly pass kora.**
  *Symptom:* Peak traffic e ekta mobile client timeout/cancel korar shathe shathe 300 ta healthy concurrent request ekshathe `context canceled` error diye fail korche.
  *Root cause:* Leader goroutine/promise prothom caller er request context niye DB query korchilo; prothom caller disconnect koray shared query abort hoye gese.
  *Fix:* Shared upstream fetch always detached bounded timeout context (`context.WithoutCancel` + `WithTimeout`) diye chalaben; protiti waiting caller alada bhabe nijer context cancel handle korbe.

- **Unbounded negative caching diye Redis OOM / eviction storm.**
  *Symptom:* Scraper ba bot attack er 10 minute por valid hot product keys er cache hit ratio 98% theke 40% e neme gese, Redis memory 100% full.
  *Root cause:* Attacker 5 million random nonexistent ID hit koreche, ar protiti missing ID 10-minute TTL diye negative cache hoye legitimate keys ke evict kore diyeche.
  *Fix:* Negative caching er age input validation + Bloom filter bosan, negative TTL short rakhun (30–60s), ar negative entries er jonno separate Redis namespace/memory budget ba rate limiter use korun.

- **Redis Cluster e key splitting korar shomoy hash tag `{...}` bhul kore rekhe dewa.**
  *Symptom:* 16-way key splitting deploy korar poreo Shard 4 er CPU ekhono 99% e atke ache, onno 15 ta shard idle.
  *Root cause:* Key format `{product:iphone}#0` theke `{product:iphone}#15` lekha hoyechilo. Redis Cluster `{...}` er bhitore CRC16 hash kore, tai shob 16 ta replica exact same hash slot e giye poreche!
  *Fix:* Hot-key salting e kokhono curly-brace hash tag use korben na (`product:iphone#0` .. `product:iphone#15`), ar `CLUSTER KEYSLOT` command diye verify korun key gulo different slots e porche kina.

- **Fixed TTL diye batch cache warming kore scheduled avalanche create kora.**
  *Symptom:* Protiti ghontar exact `:00` minute e PostgreSQL CPU 95% e spike kore ar API p99 latency 40ms theke 2.8s e jump kore.
  *Root cause:* Hourly cron job ba bulk warmer 300,000 key ke exact `EX 3600` diye load koreche, fole 1 ghonta por shob key exact same second e expire hocche.
  *Fix:* Protiti `SET` call (warming job shoho) e mandatory ±15–20% random TTL jitter add korun, ar Prometheus e `cache_miss_rate` er spike alert setup korun ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

- **Negative cache invalidate na kora write path e.**
  *Symptom:* Notun user signup ba notun product publish korar por 1 minute porjonto API `404 Not Found` dekhay.
  *Root cause:* Create howar agei kono request/webhook oi ID read kore negative sentinel cache kore rekhechilo, ar `INSERT` handler cache key ta delete kore nai.
  *Fix:* Protiti `CREATE / INSERT` flow e oi entity key er jonno explicit `DEL` (ba overwrite) chalaben jate existing negative sentinel immediately clear hoy.

- **Redis down hole circuit breaker chhara 100% DB fallback.**
  *Symptom:* Ekta chhoto 15-second Redis failover er karone PostgreSQL primary crash hoye 40-minute full outage hoye gese.
  *Root cause:* Cache client error catch kore silently direct DB query korchilo — kono concurrency cap ba circuit breaker chilo na, tai 50,000 QPS instant DB te dhuke connection pool exhausted kore diyeche.
  *Fix:* DB fallback path e per-pod semaphore/bulkhead ar circuit breaker lagan; Redis unhealthy hole non-critical reads shed korun (stale fallback ba `503`) jate database alive thake.

### 1-Minute Cheat Sheet

- **Hit ratio math is non-linear:** 99% theke 95% hit ratio mane DB load **5x** bere jawa; 0% mane **100x** load spike.
- **Cache stampede (thundering herd):** Ekta hot key expire hole shob concurrent miss DB te aghat kore — fix korun **in-process single-flight** (detached timeout context shoho), **distributed lease**, ba **XFetch** diye.
- **Probabilistic Early Expiration (XFetch):** `now - delta * beta * ln(rand()) >= logicalExp` — lock chharai hot key expire howar agei refresh hoy; Redis physical TTL logical expiry er cheye 30–60s beshi rakhun.
- **Cache penetration:** Nonexistent keys cache ar DB duitai miss kore — fix korun **input validation** + **Bloom/Cuckoo filter** + **short-TTL negative caching** diye (write path e negative sentinel delete korte bhulben na).
- **Cache avalanche:** Correlated bulk expiry ba Redis outage e massive DB flood — fix korun **±10–20% TTL jitter**, **multi-tier L1+L2 caching**, **HA cluster**, ar **DB circuit breaker / bulkhead** diye.
- **Hot keys:** Zipfian skew ekta single Redis shard ke 100% CPU te choke kore — detect korun `LFU / --hotkeys` ba client Top-K diye; fix korun **L1 local micro-cache (2–5s TTL)** ar **key splitting (`key#0..N-1`, NO hash tags)** diye.
- **Cold start:** Empty cache cluster ba key-prefix migration e 0% hit ratio — fix korun **rate-limited replica pre-warming** (keyset pagination + jittered TTL), **canary traffic ramp (1% -> 100%)**, ba **shadow traffic replay** diye.
- **Never trust unbounded fallback:** Redis fail korle database ke blind fallback diye mere felben na — graceful degradation ar load shedding always full outage er cheye better.
- **Monitor the right signals:** Track `cache_hit_ratio` per key prefix, per-shard Redis CPU/network skew, DB connection pool wait time, ar single-flight coalesced-waiter count.
- **Default starter kit for every service:** TTL jitter + in-process single-flight + short negative cache + DB fallback bulkhead — ei 4 ta baseline 90% production cache incidents prevent kore.
