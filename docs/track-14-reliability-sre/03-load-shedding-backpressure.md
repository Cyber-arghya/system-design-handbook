---
title: "Load Shedding, Backpressure & Overload Control"
description: "Prevent metastable collapse with admission control, priority shedding, adaptive concurrency limits, CoDel/LIFO queues, and client-side throttling."
---

# Load Shedding, Backpressure & Overload Control

> Traffic 3x holei apnar server jodi 100% healthy capacity teo 0 req/s goodput e neme ashe, sheta capacity bug na — overload control er abhab. Ei module e amra shikhbo kivabe metastable failure thamano jay, critical request bachiye excess load shed kora jay, ar adaptive concurrency + queue control diye system ke steady rakha jay.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Rate Limiting](/track-03-api-design/06-rate-limiting) · [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)

## 1. Core Intuition & Problem Statement

Dhorun apnar checkout service normal state e 1,000 req/s handle kore, p99 latency 45 ms, CPU 55%. Flash sale er shomoy traffic hothat 2,500 req/s e uthe gelo. Intuition bole: "Service 1,000 req/s serve korbe, baki 1,500 req/s fail hobe." Reality ekdom ulto. Overload control na thakle apnar service 1,000 req/s o serve korte parbe na — goodput (successful, non-timed-out responses) 1,000 theke neme 50 req/s ba 0 req/s hoye jabe. Aro bhoyonkor bepar holo, traffic abar 800 req/s e neme ashleo system nije theke recover korbe na; apnake manual restart ba traffic drain korte hobe.

Ei phenomenon ke bole **Metastable Failure**. Real-life analogy bhabun ekta hospital emergency room (ER) er kotha. ER e 10 jon doctor ache, ghontay 40 jon patient dekhte pare. Hothat boro accident hoye 200 jon patient ekshathe dhuke porlo — tader moddhe 20 jon critical heart-attack patient ar 180 jon mild fever. Triage desk (admission control) na thakle sobai waiting room ar hallway block kore felbe, doctor ra mild fever dekhte giye critical patient harabe, ar waiting time 6 ghonta hoye gele patient ra abar reception e giye jiggesh korte thakbe (retry storm). Result: ER er actual treatment rate 40/hr theke neme 5/hr hoye jabe.

Software systems e ei collapse er jonno 3 ta mechanism eksathe kaj kore:

- **Unbounded queueing & expired work:** Request gulo in-memory queue ba thread pool e joma hote thake. Client er timeout 500 ms, kintu request ta queue tei 900 ms boshe thake. Server sheta 1,000 ms pore process kore response pathay, kintu client already disconnect kore feleche. CPU 100% busy, kintu **useful work (goodput) 0%**.
- **Resource contention & GC thrashing:** High concurrency te thread context switching, lock contention, database connection pool exhaustion (details in [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)), ar memory pressure bere jay. JVM/Go/Node runtime garbage collection e 40%–60% CPU noshto kore, latency aro bare.
- **Amplification feedback loops:** Latency barle client timeout hoy ar retry mare. 1,000 req/s with 3 retries = 4,000 req/s. Cache miss storm (see [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)) ba connection churn aro load baray. Traffic normal level e ferot ashleo ei sustaining loop system ke degraded state e atke rakhe.

[Rate Limiting](/track-03-api-design/06-rate-limiting) ekhane enough na. Rate limiter holo **per-tenant fairness / quota** control — shey jane na apnar downstream database slow hoye geche kina ba single query 10 ms theke 400 ms hoye geche kina. **Overload Control** (admission control, load shedding, backpressure) holo **system self-preservation**: apnar backend er real-time capacity dekhe excess work shuru tei fast-reject kora, jate system tar peak sustainable throughput ("knee of the curve") e steady thake. Google Front End (GFE), Envoy Proxy, AWS API Gateway, Netflix Zuul, ar Stripe er core payment API sobai ei exact defense-in-depth stack use kore.

## 2. Architecture & Visual Diagram

Overload control kono ekta single knob na — eta client theke database porjonto layered defense pipeline. Niche amra end-to-end request lifecycle dekhbo jekhane client-side throttling, edge admission control, priority-based shedding, adaptive concurrency limit, ebong CoDel/LIFO queue eksathe kaj kore.

```mermaid
flowchart LR
    Client["Client SDK (Adaptive Throttler)"] --> Edge["Edge / API Gateway (Admission Control)"]
    Edge --> Prio{"Priority Shedder (CRITICAL vs SHEDDABLE)"}
    Prio -->|Shed Low Priority| Reject503["Fast 503 + Retry-After"]
    Prio -->|Admit| Concurrency{"Adaptive Concurrency Limiter (AIMD / Gradient2)"}
    Concurrency -->|Limit Reached| Reject503
    Concurrency -->|Token Acquired| Queue["Bounded LIFO + CoDel Queue"]
    Queue -->|Sojourn > Target| Reject503
    Queue -->|Pop Freshest| Worker["Worker Pool + Deadline Check"]
    Worker --> Downstream["Database / Downstream RPC"]
    Reject503 -.->|Rejection Ratio Feedback| Client
```

Diagram ta left-to-right trace korle 5 ta clear protection gate dekha jay:

1. **Client SDK (Adaptive Throttler):** Server theke 503 ba timeout feedback ashle client nijei local drop probability calculate kore excess call pathano bondho kore. Ete network ar server er CPU parse/TLS cost bache.
2. **Edge Admission Control:** Cheap check (deadline already expired kina, payload size valid kina, global overload flag on kina) sobar agey hoy — kono JSON parse ba DB lookup er agei invalid/stale work drop hoy.
3. **Priority Shedder:** System load 70%–85% cross korle low-priority traffic (`SHEDDABLE`, e.g., analytics, recommendation feed) agey drop hoy, kintu `CRITICAL_PLUS` (checkout, payment capture, auth) 100% capacity pay.
4. **Adaptive Concurrency Limiter:** Fixed RPS er bodole in-flight request count control kore. Downstream slow hole (RTT barle) limit automatically kome ashe, healthy hole dhire dhire bare.
5. **Bounded LIFO + CoDel Queue & Deadline Check:** Worker busy thakle request ekta choto bounded queue te dhoke. Queue sojourn time target (e.g., 20 ms) cross korle CoDel stale items drop kore, ar LIFO order e freshest request agey process hoy jate client timeout howar agei response pay.

Nicher state diagram ta dekhay keno ei defense na thakle system **Metastable Failure** loop e atke jay:

```mermaid
stateDiagram-v2
    [*] --> Healthy: Normal load (60% CPU, 30ms p99)
    Healthy --> Trigger: Traffic spike or DB stall
    Trigger --> Overloaded: Queues grow + timeouts begin
    Overloaded --> Metastable: Retries + GC thrash sustain high load
    Metastable --> Metastable: Sustaining loop persists even after spike ends
    Metastable --> Recovery: Load shedding or traffic drain breaks loop
    Recovery --> Healthy: Queues empty + minRTT restored
```

## 3. Deep Dive & Working Mechanism

Ekhon amra 6 ta core mechanism step-by-step under the hood dekhbo — math, exact thresholds, ebong production edge cases shoho.

### 3.1 Why Systems Collapse: Metastable Failures & Little's Law

Ekta metastable failure er 3 ta ingredient thake: **Trigger** (e.g., 5-second network blip, cache flush, ba flash sale), **Amplification Mechanism** (e.g., retries, connection pool wait, work amplification), ebong **Sustaining Effect** (ekbar degraded state e dhukle normal load eo amplification nijeke bachiye rakhe).

Etar math bujhte **Little's Law** lagbe:

```text
L = lambda * W
```

Ekhane `L` = average concurrency (in-flight requests), `lambda` = arrival throughput (req/s), ebong `W` = average latency (seconds). Dhorun apnar service er max healthy concurrency `L_max = 100`, ar normal processing time `W = 0.05 s` (50 ms). Tahole max sustainable throughput holo `100 / 0.05 = 2,000 req/s`.

Ebar dhorun DB te ekta lock contention er karone `W` bere `0.25 s` (250 ms) hoye gelo. Apnar system ekhon matro `100 / 0.25 = 400 req/s` handle korte pare. Kintu traffic jodi still 1,200 req/s ashte thake, `L` bere `1,200 * 0.25 = 300` concurrency te pouche jabe — ja apnar healthy capacity er 3x. Ete queue boro hoye `W` aro bere 1.5 s hoye jabe, client er 1 s timeout trigger hobe, client 2x retry korbe (`lambda = 3,600 req/s`), ar goodput 0 te nambe. Ekhon DB lock chole geleo ei 3,600 req/s retry wave system ke ar uthte dibe na.

Overload control er single goal holo: **goodput curve er knee point e `L` ke clamp kore rakha**, jate excess load system er bhitore dhuke `W` ke explode korte na pare.

### 3.2 Admission Control & Backpressure

**Backpressure** mane holo downstream jokhon busy, tokhon upstream ke signal dewa jate shey data pathano slow kore ba thamay. Streaming ar TCP layer e eta naturally kaj kore (TCP receive window `rwnd = 0`, gRPC HTTP/2 `WINDOW_UPDATE`, reactive streams `request(n)`, ba bounded Kafka consumer lag — see [Async Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)).

Kintu user-facing synchronous HTTP/RPC API te apni end-user er browser ke infinitely slow korte paren na — connection open rakhle apnar load balancer er file descriptor ar RAM shesh hoye jabe. Tai synchronous boundary te backpressure convert hoy **Admission Control** ebong **Load Shedding** e:

1. **Reject at the cheapest possible layer:** TLS terminate howar por prothom middleware ei check korun — auth token verify, body deserialize, ba downstream call korar agei. Ekta rejected request er CPU cost accepted request er tulonay 1%–5% er niche thaka uchit (ideally under 0.2 ms CPU).
2. **Propagate deadlines end-to-end:** Client request e `Grpc-Timeout` ba `X-Request-Deadline-Ms` header pathabe. Server jokhon request receive korbe, remaining budget check korbe: `remaining = deadline - now`. Jodi `remaining < min_service_time` (e.g., 15 ms baki ache kintu DB call ei 25 ms lage), tahole request start na korei `504 Gateway Timeout` / `503` return korun. Ete **zombie work** (caller already gone) 90%+ kome jay.
3. **Explicit overload signals:** Shed korle HTTP `503 Service Unavailable` (ba rate quota hole `429 Too Many Requests`) + `Retry-After` header + custom `X-Overload-Shed: true` din. Kono shomoy overload er jonno `500 Internal Server Error` diben na — alerting ar circuit breaker logic (see [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)) `500` ke application bug hishabe treat kore.

### 3.3 Priority-Based Load Shedding (Criticality Tiers & Watermarks)

Sob request er business value shoman na. Flash sale e checkout request (`POST /orders`) drop hole direct revenue loss, kintu homepage er "Recently Viewed Items" widget (`GET /recommendations`) drop hole user fallback UI dekhe smooth checkout korte parbe.

Google SRE ar Uber/Stripe production systems e **4-tier Criticality Model** standard practice:

| Tier | Priority Level | Examples | Shedding Behavior |
|---|---|---|---|
| `CRITICAL_PLUS` | 0 (Highest) | Payment capture, auth token refresh, health probes, admin kill-switch | Never shed unless total OOM/crash imminent (load > 98%) |
| `CRITICAL` | 1 | Core checkout, order creation, login, primary read path | Shed only under severe overload (load > 90%) |
| `SHEDDABLE_PLUS` | 2 | Search suggestions, product reviews, user profile enrichment | Shed early when saturation begins (load > 75%) |
| `SHEDDABLE` | 3 (Lowest) | Analytics beacons, batch sync, background prefetch, recommendations | First to drop on any pressure signal (load > 60%) |

**How Priority Watermark Shedding Works (Step-by-Step):**

1. Protiti request er header e (ba gateway route rule e) ekta `criticality` tier assign kora thake. Unauthenticated external client er header blindly trust korben na — edge gateway route + user tier dekhe internal signed header (`X-Request-Priority`) set korbe.
2. Service nije ekta continuous **overload score** ba **concurrency utilization** (`u = current_inflight / current_limit`) calculate kore, othoba host CPU/event-loop lag monitor kore.
3. Protiti tier er jonno ekta **shedding threshold** thake, ar tier er bhitore thake **cohorts** (0–127 porjonto deterministic hash buckets, e.g. `hash(user_id) % 128`).
4. Load 60% theke 75% er moddhe gele system `SHEDDABLE` tier er sob request ekshathe drop na kore proportionally cohort-by-cohort shed kore (e.g., 67.5% load e cohort 0–63 allow, 64–127 drop). Cohort-based shedding er boro shubidha holo **consistency**: same user er ekta page load e 5 ta API call thakle, hoy shobgulo pass korbe noyto shobgulo shed hobe — partial broken page toiri hobe na.
5. Load 75% cross korle `SHEDDABLE` 100% drop hoy, ar `SHEDDABLE_PLUS` proportional shedding shuru kore. Ebhabe `CRITICAL` ar `CRITICAL_PLUS` full headroom pay.

### 3.4 Adaptive Concurrency Limits (AIMD, Vegas & Gradient2)

Static concurrency cap (e.g., `MAX_INFLIGHT = 200`) shudhu tokhoni thik kaj kore jokhon protiti request er cost ebong downstream DB latency constant thake. Real production e deploy, cache warm-up, noisy neighbor, ba slow query er karone optimal concurrency 5 minute ei 250 theke 40 e neme ashte pare. Limit 200 e fixed rakhle server 40 er upor giyei thrash korbe; abar limit 40 e fixed rakhle peak hour e 80% hardware idle pore thakbe.

Etar solution holo **Adaptive Concurrency Control** — TCP congestion control (Vegas / BBR) theke inspired algorithm ja Netflix `concurrency-limits` ebong Envoy Adaptive Concurrency Filter e production-proven.

Core insight ta simple: **Queueing latency is the earliest indicator of saturation.** Server jokhon unsaturated, response time thake tar true baseline processing time (`RTT_no_load`, jake `minRTT` bola hoy). Concurrency jokhon knee point cross kore, request queue hote shuru kore ar `RTT_sample` bere jay.

**Gradient2 Algorithm (Netflix / Envoy standard) Step-by-Step:**

1. **Track baseline latency (`minRTT`):** Sliding window te (e.g., 10–30 seconds) recent successful request gulor low-percentile latency (e.g., p50 ba EWMA of minimum samples) track korun. Periodic drift prevent korte protiti `N` window por (e.g., 60s) ekta tiny concurrency probe kore `minRTT` recalibrate korun, jate persistent overload `minRTT` ke permanently inflate na kore.
2. **Measure current latency (`sampleRTT`):** Short window (e.g., 1 second ba 100 requests) er p90/average RTT measure korun.
3. **Compute latency gradient:**
   ```text
   gradient = clamp(minRTT / sampleRTT, 0.5, 1.0)
   ```
   Jodi `sampleRTT == minRTT` (no queueing), `gradient = 1.0`. Jodi queueing er karone `sampleRTT` 2x hoye jay, `gradient = 0.5`.
4. **Update concurrency limit:**
   ```text
   queue_allowance = sqrt(current_limit)
   new_limit = current_limit * gradient + queue_allowance
   smoothed_limit = current_limit * (1 - alpha) + new_limit * alpha
   ```
   Ekhane `alpha` (smoothing factor, typically `0.2`) abrupt oscillation thamay, ar `queue_allowance` (`sqrt(limit)` ba fixed headroom e.g. `+4`) system ke dhire dhire probe kore higher capacity discover korte dey jokhon `gradient` near 1.0 thake.
5. **Enforce bounds:** `limit` ke `[MIN_LIMIT, MAX_LIMIT]` er moddhe clamp korun (e.g., `[10, 500]`). `MIN_LIMIT` khub important — limit 0 hoye gele kono sample ashbe na ar system deadlocked hoye jabe.
6. **Exclude fast errors from `minRTT`:** 2 ms e return howa `500` ba `401` error ke `minRTT` calculation e dhukaben na; naile fast failures limiter ke bhababe server super fast, ebong limit wrong direction e barate thakbe.

**AIMD (Additive Increase, Multiplicative Decrease)** ekta simpler alternative: protiti successful request jekhane `RTT <= latency_threshold` shekhane `limit += 1` (per window), ar kono timeout / `503` / `RTT > latency_threshold` holei `limit = limit * 0.9` (or `0.8`). AIMD implement kora easy, kintu static `latency_threshold` choose korte hoy; Gradient2 self-calibrating bole heterogeneous endpoints e better kaj kore.

### 3.5 Queue Management: Bounded Queues, LIFO Under Load & CoDel

Worker pool busy thakle ekta choto buffer queue lagbe micro-burst absorb korar jonno (see [Backend Concurrency Models](/track-10-architecture-patterns/07-backend-concurrency-models)). Kintu **default unbounded FIFO queue** overload er shomoy biggest killer.

Keno FIFO fail kore? Dhorun client timeout `1,000 ms`, worker processing time `50 ms`, ar queue te 40 ta request jome geche. Queue er head e je request ta ache sheta already `1,200 ms` boshe ache (client already dead). FIFO order e worker protiti dead request 50 ms kore process korbe — shob response client drop korbe, ar notun asha fresh request o queue er tail e boshe 2,000 ms pore expire hoye jabe. Eta holo **Head-of-Line Queue Expiration**: 100% CPU usage, 0% goodput.

Etar duita proven fix ache, ar production e duitai eksathe use kora hoy:

1. **LIFO (Last-In, First-Out) Under Load:** Queue jokhon deep hoy, **freshest request** (stack er top) agey pop korun. Freshest request er client ekhono alive thakar probability 99%, ar sheta fast response peye retry korbe na. Purono request gulo queue er bottom e theke timeout cross korle silently drop hoye jabe (ba eviction thread 503 return korbe).
   - *Important nuance:* Normal low load e queue empty thake bole FIFO ar LIFO behave identically (0 ms wait). Shudhu overload er shomoy LIFO tail latency ke bimodal kore — 80% user fast success pay, ar oldest 20% fail hoy, jekhane FIFO te 100% user fail hoto.
2. **CoDel (Controlled Delay — Active Queue Management):** RFC 8289 theke networking e popular howa CoDel algorithm (Facebook/Meta `folly` ar Envoy e widely used) queue length er bodole **sojourn time** (ekta item queue te kotokkhon chilo: `now - enqueue_time`) dekhe drop decision ney. Keno queue length na? Karon `queue_length = 50` fast 1 ms RPC te matro 50 ms delay, kintu slow 100 ms DB query te 5,000 ms delay.
   - **CoDel Parameters:** `target` (acceptable standing queue delay, e.g., `20 ms`) ebong `interval` (window to tolerate transient bursts, e.g., `100 ms`).
   - **CoDel Mechanism:**
     1. Protiti item enqueue korar shomoy `enqueued_at` timestamp save korun.
     2. Dequeue korar shomoy `sojourn = now - item.enqueued_at` measure korun.
     3. Jodi `sojourn < target`, queue healthy — dropping state off korun, timer reset korun.
     4. Jodi `sojourn >= target` continuously for the entire `interval` (e.g., 100 ms dhore minimum sojourn ekbaro 20 ms er niche nameni), mane eta transient burst na, eta **standing queue**. Tokhon CoDel **dropping state** e dhoke.
     5. Dropping state e CoDel oldest item drop kore (`503`), ar drop interval gradually choto kore: `next_drop = now + interval / sqrt(drop_count)`. Queue delay abar `target` er niche namlei dropping state off hoy.

LIFO + CoDel combine korle burst absorb hoy, standing queue create hoy na, ar stale work CPU khay na.

### 3.6 Client-Side Adaptive Throttling & Retry Budgets

Server jotoi fast `503` return koruk, 100,000 req/s traffic server er network card ar TLS layer ei saturate kore felte pare. Tai overload control er first line of defense thakte hoy **caller (client SDK / upstream microservice)** er kache.

Google SRE book er battle-tested **Adaptive Client-Side Throttling** algorithm ekhane gold standard:

Protiti client (per backend target / service cluster) ekta sliding window te (typically **2 minutes**) duita counter rakhe:
- `requests`: total requests attempted by this client (accepted + locally rejected + backend rejected).
- `accepts`: total requests accepted by the backend (non-overload responses; note: `400 Bad Request` or `404 Not Found` counts as accepted because the server had capacity to process it, whereas `503`, `429`, or timeout counts as rejected).

Protiti outgoing request er agey client local drop probability calculate kore:

```text
P(reject) = max(0, (requests - K * accepts) / (requests + 1))
```

Ekhane `K` holo multiplier (typically `K = 2.0`, Google default; stricter protection er jonno `K = 1.1` to `1.5`).

**Concrete Math Example:**
- Healthy state: `requests = 1,000`, `accepts = 1,000`, `K = 2`. Numerator `1000 - 2000 = -1000`, so `P(reject) = 0`. Zero client drops.
- Backend starts shedding 60% of traffic: `requests = 1,000`, `accepts = 400`, `K = 2`. Numerator `1000 - 800 = 200`, so `P(reject) = 200 / 1001 = 20%`. Client nijei 20% request local e drop korbe without touching the network.
- Backend severely overloaded (90% shed): `requests = 1,000`, `accepts = 100`, `K = 2`. `P(reject) = 800 / 1001 = 80%`. Backend er upor load 5x kome jabe, kintu 20% probe traffic ekhono jabe jate backend recover korlei `accepts` bare ar client smoothly traffic restore kore.

Etake pair korte hoy **Retry Budgets** er shathe (Envoy / Linkerd / Finagle standard): global retry volume ke active requests er max **10%–20%** e cap korun (`retry_budget = 0.2`, plus minimum 3–10 retries/sec floor for low-QPS services). Per-request fixed `max_retries = 3` kono shomoy safe na — overload er shomoy 100% caller eksathe 3x retry marle traffic instantly 4x hoye metastable loop trigger kore.

## 4. Practical Examples (Code / SQL / Config)

Niche 3 ta production-grade implementation dewa holo: Go te Priority Admission + Gradient2 Adaptive Concurrency middleware, TypeScript e Bounded LIFO + CoDel Queue ebong Google SRE Client-Side Throttler, ar Envoy Proxy er production overload YAML config.

### 4.1 Priority Admission Control + Adaptive Concurrency Limiter (Go)

Ei Go middleware ta ekshathe 3 ta kaj kore: (1) expired request deadline check, (2) 4-tier priority shedding based on current concurrency utilization, ebong (3) Gradient2 algorithm diye dynamically concurrency limit adjust kora. Non-2xx fast errors `minRTT` theke exclude kora hoyeche jate limiter corrupt na hoy.

```go
package overload

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

type Priority int

const (
	PriorityCriticalPlus  Priority = 0 // Auth, payment capture, health checks
	PriorityCritical      Priority = 1 // Core checkout / write path
	PrioritySheddablePlus Priority = 2 // Reviews, enrichment
	PrioritySheddable     Priority = 3 // Analytics, recommendations
)

const (
	DefaultMinLimit     = 10.0
	DefaultMaxLimit     = 500.0
	DefaultInitialLimit = 50.0
	GradientSmoothing   = 0.2
	MinRTTDecayInterval = 60 * time.Second
	MinRemainingBudget  = 15 * time.Millisecond
)

// PriorityThresholds define max utilization allowed per priority tier.
var PriorityThresholds = map[Priority]float64{
	PriorityCriticalPlus:  1.00, // Never shed below 100% of dynamic limit
	PriorityCritical:      0.90,
	PrioritySheddablePlus: 0.75,
	PrioritySheddable:     0.60,
}

type AdaptiveLimiter struct {
	mu           sync.Mutex
	limit        float64
	minLimit     float64
	maxLimit     float64
	minRTT       time.Duration
	lastReset    time.Time
	inFlight     atomic.Int64
	windowRTTs   []time.Duration
	windowStart  time.Time
}

func NewAdaptiveLimiter() *AdaptiveLimiter {
	return &AdaptiveLimiter{
		limit:       DefaultInitialLimit,
		minLimit:    DefaultMinLimit,
		maxLimit:    DefaultMaxLimit,
		lastReset:   time.Now(),
		windowStart: time.Now(),
	}
}

// TryAcquire checks priority watermark and dynamic concurrency limit.
func (l *AdaptiveLimiter) TryAcquire(prio Priority) (release func(rtt time.Duration, overloaded bool), ok bool) {
	l.mu.Lock()
	currLimit := l.limit
	l.mu.Unlock()

	current := l.inFlight.Add(1)
	utilization := float64(current) / currLimit

	threshold, exists := PriorityThresholds[prio]
	if !exists {
		threshold = PriorityThresholds[PrioritySheddable]
	}

	if utilization > threshold {
		l.inFlight.Add(-1)
		return nil, false
	}

	return func(rtt time.Duration, overloaded bool) {
		l.inFlight.Add(-1)
		l.recordSample(rtt, overloaded)
	}, true
}

func (l *AdaptiveLimiter) recordSample(rtt time.Duration, overloaded bool) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	if overloaded {
		// Multiplicative backoff on explicit downstream overload or timeout.
		l.limit = math.Max(l.minLimit, l.limit*0.85)
		return
	}

	if rtt <= 0 {
		return
	}

	// Periodically recalibrate minRTT to prevent stale low/high drift.
	if l.minRTT == 0 || rtt < l.minRTT || now.Sub(l.lastReset) > MinRTTDecayInterval {
		l.minRTT = rtt
		l.lastReset = now
	}

	l.windowRTTs = append(l.windowRTTs, rtt)
	if now.Sub(l.windowStart) < time.Second || len(l.windowRTTs) < 20 {
		return
	}

	// Compute average RTT for the completed 1-second sample window.
	var total time.Duration
	for _, sample := range l.windowRTTs {
		total += sample
	}
	avgRTT := total / time.Duration(len(l.windowRTTs))
	l.windowRTTs = l.windowRTTs[:0]
	l.windowStart = now

	// Gradient2 update: shrink on queueing delay, probe gently when healthy.
	gradient := float64(l.minRTT) / float64(avgRTT)
	gradient = math.Max(0.5, math.Min(1.0, gradient))

	queueAllowance := math.Sqrt(l.limit)
	targetLimit := l.limit*gradient + queueAllowance
	nextLimit := l.limit*(1-GradientSmoothing) + targetLimit*GradientSmoothing

	l.limit = math.Max(l.minLimit, math.Min(l.maxLimit, nextLimit))
}

// Middleware enforces deadline checks, priority admission, and concurrency tracking.
func (l *AdaptiveLimiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 1. Cheap deadline admission check before spending CPU.
		if rawDeadline := r.Header.Get("X-Request-Deadline-Ms"); rawDeadline != "" {
			if deadlineMs, err := strconv.ParseInt(rawDeadline, 10, 64); err == nil {
				remaining := time.Until(time.UnixMilli(deadlineMs))
				if remaining < MinRemainingBudget {
					w.Header().Set("X-Overload-Shed", "deadline-expired")
					http.Error(w, "request deadline exceeded", http.StatusGatewayTimeout)
					return
				}
			}
		}

		// 2. Parse gateway-signed priority header (default to lowest tier).
		prio := parsePriority(r.Header.Get("X-Request-Priority"))
		release, admitted := l.TryAcquire(prio)
		if !admitted {
			w.Header().Set("Retry-After", "2")
			w.Header().Set("X-Overload-Shed", "concurrency-priority")
			http.Error(w, "service overloaded, shed by priority", http.StatusServiceUnavailable)
			return
		}

		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)

		// Treat 503/504/429 as overload signals; exclude 4xx fast errors from minRTT.
		isOverload := rec.status == http.StatusServiceUnavailable ||
			rec.status == http.StatusGatewayTimeout ||
			rec.status == http.StatusTooManyRequests
		isFastClientErr := rec.status >= 400 && rec.status < 500 && !isOverload

		if isFastClientErr {
			release(0, false)
			return
		}
		release(time.Since(start), isOverload)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func parsePriority(header string) Priority {
	switch header {
	case "CRITICAL_PLUS":
		return PriorityCriticalPlus
	case "CRITICAL":
		return PriorityCritical
	case "SHEDDABLE_PLUS":
		return PrioritySheddablePlus
	default:
		return PrioritySheddable
	}
}
```

Ei pattern er key detail holo `PriorityThresholds`: limit 100 hole `SHEDDABLE` traffic 60 in-flight cross korlei shed howa shuru kore, `SHEDDABLE_PLUS` 75 e, `CRITICAL` 90 e, ar `CRITICAL_PLUS` puro 100 porjonto jay. Ar `isFastClientErr` e `rtt = 0` pass koray 1 ms er `401 Unauthorized` response `minRTT` ke corrupt kore na.

### 4.2 Bounded LIFO + CoDel Queue & Google SRE Client Throttler (TypeScript)

Nicher TypeScript implementation e duita complementary piece ache: server side e ekta bounded LIFO queue with CoDel sojourn-time dropping, ar client side e Google SRE Adaptive Throttler ja 2-minute sliding bucket window maintain kore.

```ts
// --- Part A: Bounded LIFO Queue with CoDel (Controlled Delay) ---

interface QueuedTask<T> {
  enqueuedAtMs: number;
  deadlineMs: number;
  execute: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

export class OverloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OverloadError";
  }
}

export class CoDelLifoQueue<T> {
  private readonly stack: QueuedTask<T>[] = [];
  private readonly maxDepth: number;
  private readonly targetDelayMs: number;
  private readonly intervalMs: number;

  private firstAboveTimeMs = 0;
  private dropping = false;
  private dropCount = 0;
  private dropNextMs = 0;

  constructor(opts: { maxDepth: number; targetDelayMs?: number; intervalMs?: number }) {
    this.maxDepth = opts.maxDepth;
    this.targetDelayMs = opts.targetDelayMs ?? 20;
    this.intervalMs = opts.intervalMs ?? 100;
  }

  enqueue(execute: () => Promise<T>, timeoutMs: number): Promise<T> {
    const now = Date.now();
    // Bounded queue: evict the oldest item (bottom of LIFO stack) when full.
    if (this.stack.length >= this.maxDepth) {
      const oldest = this.stack.shift();
      oldest?.reject(new OverloadError("queue capacity reached, evicted oldest task"));
    }

    return new Promise<T>((resolve, reject) => {
      this.stack.push({
        enqueuedAtMs: now,
        deadlineMs: now + timeoutMs,
        execute,
        resolve,
        reject,
      });
    });
  }

  // Dequeue pops freshest task (LIFO) while CoDel drops standing stale tasks.
  dequeue(): QueuedTask<T> | undefined {
    while (this.stack.length > 0) {
      const now = Date.now();

      // Always drop already-expired tasks from bottom first to avoid zombie work.
      if (this.stack[0].deadlineMs <= now) {
        const expired = this.stack.shift();
        expired?.reject(new OverloadError("task deadline expired in queue"));
        continue;
      }

      const task = this.stack.pop()!;
      const sojournMs = now - task.enqueuedAtMs;

      if (this.shouldCoDelDrop(sojournMs, now)) {
        task.reject(new OverloadError(`codel dropped task after ${sojournMs}ms sojourn`));
        continue;
      }
      return task;
    }
    return undefined;
  }

  private shouldCoDelDrop(sojournMs: number, now: number): boolean {
    if (sojournMs < this.targetDelayMs) {
      // Queue drained below target: reset CoDel standing-queue state.
      this.firstAboveTimeMs = 0;
      this.dropping = false;
      return false;
    }

    if (this.firstAboveTimeMs === 0) {
      this.firstAboveTimeMs = now + this.intervalMs;
      return false;
    }

    if (now < this.firstAboveTimeMs) {
      // Still within grace interval for transient micro-bursts.
      return false;
    }

    if (!this.dropping) {
      this.dropping = true;
      this.dropCount = 1;
      this.dropNextMs = now + this.intervalMs;
      return true;
    }

    if (now >= this.dropNextMs) {
      this.dropCount += 1;
      // Drop faster as standing queue persists: interval / sqrt(dropCount).
      const nextStep = this.intervalMs / Math.sqrt(this.dropCount);
      this.dropNextMs = now + Math.max(5, nextStep);
      return true;
    }
    return false;
  }
}

// --- Part B: Google SRE Adaptive Client-Side Throttler ---

interface TimeBucket {
  epochSec: number;
  requests: number;
  accepts: number;
}

export class AdaptiveClientThrottler {
  private readonly buckets: TimeBucket[] = [];
  private readonly windowSec: number;
  private readonly kFactor: number;

  constructor(opts?: { windowSec?: number; kFactor?: number }) {
    this.windowSec = opts?.windowSec ?? 120; // 2-minute sliding window
    this.kFactor = opts?.kFactor ?? 2.0; // Google SRE default K=2
  }

  allowRequest(): boolean {
    const nowSec = Math.floor(Date.now() / 1000);
    this.pruneOldBuckets(nowSec);

    let totalRequests = 0;
    let totalAccepts = 0;
    for (const b of this.buckets) {
      totalRequests += b.requests;
      totalAccepts += b.accepts;
    }

    // SRE formula: P(reject) = max(0, (requests - K * accepts) / (requests + 1))
    const rejectProb = Math.max(0, (totalRequests - this.kFactor * totalAccepts) / (totalRequests + 1));

    // Always record the attempted request (including locally rejected ones).
    const bucket = this.getOrCreateBucket(nowSec);
    bucket.requests += 1;

    if (rejectProb > 0 && Math.random() < rejectProb) {
      return false;
    }
    return true;
  }

  recordBackendResponse(statusCode: number): void {
    // 503, 429, and 504 indicate overload; 2xx/3xx/4xx(except 429) count as accepted.
    const isOverload = statusCode === 503 || statusCode === 429 || statusCode === 504;
    if (!isOverload) {
      const nowSec = Math.floor(Date.now() / 1000);
      this.pruneOldBuckets(nowSec);
      this.getOrCreateBucket(nowSec).accepts += 1;
    }
  }

  private getOrCreateBucket(epochSec: number): TimeBucket {
    const last = this.buckets[this.buckets.length - 1];
    if (last && last.epochSec === epochSec) {
      return last;
    }
    const created: TimeBucket = { epochSec, requests: 0, accepts: 0 };
    this.buckets.push(created);
    return created;
  }

  private pruneOldBuckets(nowSec: number): void {
    const cutoff = nowSec - this.windowSec;
    while (this.buckets.length > 0 && this.buckets[0].epochSec < cutoff) {
      this.buckets.shift();
    }
  }
}
```

Lokkho korun `allowRequest()` e locally rejected request o `bucket.requests` e count hoyeche. Eta intentional: locally dropped request `requests` e na rakhle `rejectProb` artificially kome giye client abar flood shuru korbe (oscillation). Ar `recordBackendResponse()` e `404` ba `400` ke `accepts` e count kora hoyeche, karon backend healthy chilo bolei validation kore response dite pereche.

### 4.3 Envoy Proxy Adaptive Concurrency & Overload Manager (YAML)

Kubernetes ba service mesh architecture e application code e sob overload logic na likhe Envoy sidecar / ingress proxy te configure kora standard 2025+ practice. Nicher Envoy config e Gradient Controller adaptive concurrency, heap-based overload manager, ebong 20% retry budget eksathe dekhanor holo.

```yaml
overload_manager:
  refresh_interval: 0.25s
  resource_monitors:
    - name: envoy.resource_monitors.fixed_heap
      typed_config:
        "@type": type.googleapis.com/envoy.extensions.resource_monitors.fixed_heap.v3.FixedHeapConfig
        # Cap Envoy heap at 1 GiB to prevent Linux OOM killer crashes.
        max_heap_size_bytes: 1073741824
  actions:
    - name: envoy.overload_actions.shrink_heap
      triggers:
        - name: envoy.resource_monitors.fixed_heap
          threshold:
            value: 0.75 # Start aggressive memory reclamation at 75% heap.
    - name: envoy.overload_actions.stop_accepting_requests
      triggers:
        - name: envoy.resource_monitors.fixed_heap
          threshold:
            value: 0.90 # Shed all new HTTP requests with 503 at 90% heap.

http_filters:
  - name: envoy.filters.http.adaptive_concurrency
    typed_config:
      "@type": type.googleapis.com/envoy.extensions.filters.http.adaptive_concurrency.v3.AdaptiveConcurrency
      gradient_controller_config:
        sample_aggregate_percentile:
          value: 90.0 # Use p90 latency to react early to tail queueing.
        concurrency_limit_params:
          max_concurrency_limit: 500
          concurrency_update_interval: 0.5s
        min_rtt_calc_params:
          jitter:
            value: 15.0 # Add 15% jitter so fleet instances do not recalibrate together.
          interval: 30s
          request_count: 50
          min_concurrency: 10 # Floor to guarantee liveness during recalibration.
      enabled:
        default_value: true
        runtime_key: adaptive_concurrency.enabled

clusters:
  - name: checkout_service
    connect_timeout: 0.25s
    circuit_breakers:
      thresholds:
        - priority: DEFAULT
          max_connections: 256
          max_pending_requests: 64 # Bounded queue to prevent unbounded latency growth.
          max_requests: 512
          # Cap retries at 20% of active requests (with 5 req/s min concurrency).
          retry_budget:
            budget_percent:
              value: 20.0
            min_retry_concurrency: 5
```

Ei YAML e duita critical production detail ache: prothomoto, `min_rtt_calc_params.jitter: 15.0` — eta chara apnar 50 ta pod eksathe `min_concurrency: 10` e neme giye synchronized traffic drop (thundering herd) ghotabe. Ditiyoto, `retry_budget` 20% e bound kora ache, jate kono transient error spike retry storm e convert na hoy.

## 5. System Designer's Trade-offs

Overload control er protiti mechanism alada layer e ar alada failure signal e kaj kore. Niche 6 ta approach er direct comparison dewa holo:

| Mechanism | Control Signal | Enforcement Layer | Adapts to Downstream Slowness | Business Priority Aware | Primary Failure Mode |
|---|---|---|---|---|---|
| Static Rate Limiting (Token Bucket) | Requests per second (RPS) | Edge / API Gateway | No (blind to latency) | Partially (per-key tier) | Allows overload when query cost jumps 5x |
| Static Concurrency Cap (Bulkhead) | Fixed in-flight count | Service / Proxy | Partially (caps `L`, not `W`) | No (unless per-tier pools) | Hard to tune; either underutilizes or thrashes |
| Adaptive Concurrency (Gradient2 / AIMD) | `minRTT` vs `sampleRTT` | Service / Envoy Sidecar | Yes (auto-shrinks on latency rise) | Yes (when paired with tiers) | `minRTT` drift if calibrated during overload |
| Priority-Based Load Shedding | CPU / Utilization + Criticality | Gateway + Service | Yes (drops low-tier first) | Yes (core design goal) | Misclassified critical tier starves real critical traffic |
| Bounded LIFO + CoDel Queue | Queue sojourn time (`ms`) | Worker Pool / RPC Server | Yes (evicts standing queue) | Optional (priority queues) | LIFO starves oldest requests during sustained overload |
| Client-Side Adaptive Throttling | Local `requests` vs `accepts` | Caller SDK / Upstream | Yes (reacts to 503/timeouts) | Yes (caller can bypass for critical) | Requires cooperative clients; useless against malicious DDoS |

### When to use
- **Adaptive Concurrency + Priority Shedding:** High-throughput microservices, checkout/payment backends, multi-tenant APIs jekhane downstream latency variable ebong mixed criticality traffic eksathe chole (e.g., [Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale)).
- **CoDel + LIFO Queueing:** CPU-bound ba DB-bound worker pools jekhane micro-bursts absorb korte hoy kintu strict SLA timeout (e.g., 200 ms–1,000 ms) enforce korte hoy.
- **Client-Side Adaptive Throttling + Retry Budgets:** Internal microservice-to-microservice RPC mesh (gRPC/HTTP) jekhane apni caller SDK ba Envoy sidecar control koren.

### When NOT to use
- **Public DDoS Mitigation alone:** Client-side throttling malicious attacker ra obey korbe na — okhane network/edge WAF ar L3/L4 filtering lagbe (see [Network Security & DDoS](/track-12-security/08-network-security-ddos)).
- **Asynchronous Durable Batch Pipelines:** Offline ETL ba order-sensitive event consumers (Kafka / RabbitMQ) e LIFO ba request shedding use korben na; okhane durable queue backpressure ar consumer lag scaling (see [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)) better choice.
- **Strict FIFO Compliance Workloads:** Financial ledger sequencing ba single-partition state machines jekhane out-of-order processing invariant break kore, okhane LIFO avoid kore bounded FIFO + early admission rejection use korun.

### Pros
- **Preserves goodput at knee of the curve:** 10x overload eo service 100% healthy capacity te critical requests serve korte thake instead of collapsing to 0%.
- **Prevents metastable lock-in:** Amplification loop shuru howar agei shed kore, tai spike shesh holei system seconds er moddhe auto-recover kore.
- **Zero manual threshold firefighting:** Adaptive concurrency (Gradient2) hardware upgrade, query plan change, ba noisy neighbor er shathe nijei adjust hoy.

### Cons
- **Added operational complexity:** `minRTT` recalibration, priority header signing, ar multi-layer timeout alignment thikmoto na korle false shedding hoy.
- **Observability blind spots if misconfigured:** Shed kora `503` ke normal server bug (`500`) theke separate metric e track na korle error budget (see [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)) ar PagerDuty noise hoye jay.
- **Partial degradation UX required:** Frontend ar upstream caller ke gracefully handle korte hobe jokhon `SHEDDABLE` endpoints 503 dey (e.g., hide recommendation carousel without breaking checkout).

### Alternatives
- **Auto-scaling (HPA / KEDA):** Medium-to-long-term load growth handle kore (2–5 minutes lag time), kintu sudden 10x flash spikes ba downstream DB lock handle korte pare na. Overload control ar auto-scaling complementary — load shedding buys time until auto-scaler spins up pods (see [Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing)).
- **Static Rate Limiting:** Per-customer billing quota ar abuse prevention er jonno essential, kintu backend health protect korte overload control er shathe combine korte hoy.
- **Circuit Breakers:** Downstream completely dead hole fast-fail korar jonno (binary Open/Closed), kintu partial overload (server 70% healthy, 30% over capacity) e circuit breaker all-or-nothing drop kore; load shedding smooth partial admission dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Retry Storm Turning a 10-Second Glitch into a 2-Hour Metastable Outage
- **Symptom:** Downstream DB 10 second er jonno pause hoyechilo (e.g., failover), kintu DB healthy howar 1 ghonta poreo API er CPU 100% ar success rate 15%.
- **Root cause:** 50 ta upstream client fixed `max_retries = 3` with short linear backoff (100 ms) use korche, ar kono retry budget ba client-side throttling nei. Protiti failed request 4x amplification create kore healthy capacity er upore traffic dhore rekheche.
- **Fix:** Exponential backoff + full jitter add korun, per-client retry budget 10%–20% e cap korun, ar Google SRE adaptive client throttling (`K = 2`) enable korun. Never retry `503` with `X-Overload-Shed` without respecting `Retry-After`.

### Pitfall 2: FIFO Queue Head-of-Line Expiration (100% CPU, 0% Goodput)
- **Symptom:** Service metrics e CPU 98%, request processing rate normal (1,000/s), kintu API gateway 99% `504 Gateway Timeout` dekhacche.
- **Root cause:** Worker pool er samne ekta large FIFO queue (e.g., 5,000 items) ache. Queue wait time 1.5 s cross kore geche, kintu caller timeout 1.0 s. Worker ra protiti dead request purota process kore discard korche.
- **Fix:** Queue size tightly bound korun (e.g., `2 * worker_count`), overload e LIFO + CoDel (`target = 20ms`, `interval = 100ms`) use korun, ebong handler er shuru te ar DB call er agey propagated `context.Deadline` check korun.

### Pitfall 3: Shedding Health Checks and Heartbeats Under Overload (Kubernetes Death Spiral)
- **Symptom:** Traffic spike ashlei load shedding active hoy, tar 30 second por Kubernetes ekta ekta kore sob healthy pod restart (`CrashLoopBackOff` / readiness failure) kore pure cluster down kore dey.
- **Root cause:** Liveness/readiness probe (`/healthz`, `/readyz`) same HTTP port, thread pool, ebong admission limiter diye jachilo. Concurrency limit full hole limiter health probe ke `503` diye shed koreche — Kubernetes bhablo pod dead, pod kill korlo, baki pods e load aro barlo (cascading collapse).
- **Fix:** Health probes ke always `CRITICAL_PLUS` exempt rakhun ebong dedicated admin port + isolated goroutine/thread pool e serve korun. Readiness probe ke kono downstream dependency ba load-shedder status er upor tightly couple korben na.

### Pitfall 4: Late Load Shedding (Rejecting After Spending 80% of the CPU)
- **Symptom:** Load shedder 70% traffic `503` diye reject korche, tobuo server CPU 95%+ ar `CRITICAL` requests slow hoye jacche.
- **Root cause:** Admission control check ta heavy middleware (JWT asymmetric signature verify, 2 MB JSON body parse, Redis session fetch) er pore boshano hoyeche. Reject korar agei server beshirbhag CPU ar GC allocation khoroch kore felche.
- **Fix:** Overload check pipeline er sobcheye prothom layer e nin — ideally Envoy / API gateway edge e, ba app er raw connection/routing hook e body read korar agei. Measure korun: shed request er p99 CPU time 0.5 ms er niche thakte hobe.

### Pitfall 5: Synchronized `minRTT` Recalibration Across Fleet
- **Symptom:** Protiti 60 second por por exact same second e cluster er throughput 30% drop kore ar brief `503` spike dekha jay (sawtooth graph in [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).
- **Root cause:** Shob service pod same deploy timestamp e start hoyeche ebong adaptive limiter er `minRTT` recalibration window (e.g., `60s`) kono jitter chara simultaneously trigger hoye concurrency limit floor e namacche.
- **Fix:** Recalibration interval e 15%–25% random jitter add korun (Envoy `min_rtt_calc_params.jitter`) ebong recalibration er shomoy limit ke abrupt 0 ba 1 e na namiye `min_concurrency` floor + gradual decay use korun.

### 1-Minute Cheat Sheet

- **Goodput over Throughput:** Overload control er target maximum raw RPS na — knee of the curve e maximum non-expired, successful goodput maintain kora.
- **Metastable Failure Formula:** Trigger + Amplification (retries, queue bloat, GC thrash) + Sustaining Loop = spike shesh holeo system ar recover kore na.
- **Concurrency over RPS:** Little's Law (`L = lambda * W`) onujayi `L` (in-flight concurrency) control korun, karon downstream slow (`W` rises) hole fixed RPS limiter system ke bachate pare na.
- **Adaptive Limits (Gradient2):** `gradient = clamp(minRTT / sampleRTT, 0.5, 1.0)` diye queueing delay barlei limit shrink korun, healthy hole `sqrt(limit)` allowance diye probe korun, ar fast 4xx errors `minRTT` theke exclude korun.
- **4-Tier Priority Shedding:** `SHEDDABLE` (60%) -> `SHEDDABLE_PLUS` (75%) -> `CRITICAL` (90%) -> `CRITICAL_PLUS` (100%). Cohort hashing use korun jate same user consistent experience pay.
- **LIFO + CoDel Queues:** Unbounded FIFO queue head-of-line expiration ghotay. Bounded queue + LIFO under load + CoDel (`target ~20ms`, `interval ~100ms`) freshest request bachay ar standing queue drop kore.
- **Deadline Propagation:** Caller theke remaining timeout budget forward korun; `remaining < min_work_time` hole work start korar agei fast-reject korun.
- **Google SRE Client Throttling:** Caller e 2-minute window te `P(reject) = max(0, (requests - K * accepts) / (requests + 1))` (`K = 2`) chalano + global retry budget 10%–20% e cap kora retry storm thamay.
- **Protect the Control Plane:** Health probes (`/healthz`), metrics scrape, ar admin endpoints never shed; always isolate them from user-traffic admission pools.
- **Signal Clearly:** Overload shed hole HTTP `503` + `Retry-After` + explicit shed header pathan, ar `500` bug rate theke alada dashboard/alert e track korun.
