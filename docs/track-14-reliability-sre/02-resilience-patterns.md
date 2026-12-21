---
title: "Resilience Patterns"
description: "Build fault-tolerant distributed services using timeouts, jittered retries, circuit breakers, bulkheads, fallbacks, and hedged requests."
---

# Resilience Patterns

> Distributed system e kono ekta downstream service slow hoye gele jeno pura platform domino er moto pore na jay, tar jonno timeouts, retries, circuit breakers, bulkheads, fallbacks, ar hedged requests kivabe design ar tune korte hoy tai ei module e shikhben.

**Prerequisites:** [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)

## 1. Core Intuition & Problem Statement

Production distributed system e ekta hard truth ache: **partial failure normal, ar slow failure crash er cheye onek beshi dangerous.** Ekta microservice jodi instantly crash kore `503 Service Unavailable` return kore, tahole caller 2ms ei bujhe fele je kaj hoy nai. Kintu shei service jodi crash na kore hang hoye jay — database lock, GC pause, ba packet drop er karone 30 second dhore kono response na dey — tokhon ashol disaster shuru hoy.

Ekta real-world e-commerce checkout example bhabun. Apnar `Order Service` e 200 ta worker thread ba HTTP connection slot ache. Checkout korar shomoy shey 3 ta downstream call kore: `Inventory Service` (critical), `Payment Service` (critical), ar `Recommendation Service` (non-critical, "People also bought" dekhanor jonno). Ekhon dhorun `Recommendation Service` er Redis cluster degrade hoye gese, ar tar latency 15ms theke bere 25 second hoye gese.

Jodi `Order Service` e kono resilience pattern na thake, tahole ki hobe?

1. Protita checkout request `Recommendation Service` er jonno 25 second wait korbe.
2. Matro 10 requests/sec ashlei 20 second er moddhe `Order Service` er shob 200 ta thread/connection slot blocked hoye jabe.
3. Ekhon notun user ra checkout korte parbe na, health check fail korbe, load balancer pod restart korbe, ar retry storm er karone upstream `API Gateway` o choke hoye jabe. Ekta non-critical recommendation widget pura revenue-generating checkout system ke down kore dilo. Etai holo **cascading failure**.

**Simple Analogy — Jahaj ar Barir Electrical Panel:**
Boro cargo ship er hull ekta boro khali room hoy na — shekhane steel er watertight compartments thake, jeguloke bole **bulkheads**. Ekta compartment e chhidro hoye pani dhukleo baki ship dube jay na. Thik temni, apnar barir electrical panel e **circuit breaker** thake: kitchen er toaster short-circuit hole breaker trip kore electricity cut kore dey, jeno pura bashay agun na lage. Software resilience patterns thik ei duita engineering principle ke network calls er upor apply kore: **bound waiting time, isolate blast radius, fail fast, and degrade gracefully.**

Resilience patterns protita production boundary te dekha jay: API gateways (Envoy, Kong), service-to-service RPC clients (gRPC, HTTP/2), database connection pools, message consumers, ar third-party payment or shipping integrations. Ei pattern gulo chara apnar [SLO ar error budget](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) ekta single downstream hiccup ei shesh hoye jabe.

## 2. Architecture & Visual Diagram

<CircuitBreakerSimulator />

Ekta outgoing RPC call jokhon ekta resilient client pipeline diye jay, tokhon protita pattern ekta fixed order e wrap thake. Ordering ta khub crucial — bhul order e wrap korle pattern gulo nijeder moddhei conflict kore.

```mermaid
flowchart LR
    Caller["Incoming Request"] --> Fallback["Fallback Handler"]
    Fallback --> Bulkhead["Bulkhead (Concurrency Cap)"]
    Bulkhead --> OverallTimeout["Overall Deadline (e.g. 800ms)"]
    OverallTimeout --> Retry["Retry Policy (Backoff + Jitter + Budget)"]
    Retry --> Breaker["Circuit Breaker (Closed / Open / Half-Open)"]
    Breaker --> AttemptTimeout["Per-Attempt Timeout (e.g. 250ms)"]
    AttemptTimeout --> Hedge["Hedged Request (Optional, Reads Only)"]
    Hedge --> Downstream["Downstream Service"]
    Breaker -. "Open / Fail Fast" .-> Fallback
    Bulkhead -. "Pool Full / 429" .-> Fallback
    OverallTimeout -. "Deadline Exceeded" .-> Fallback
```

### Pipeline Walkthrough

Outermost theke innermost layer porjonto request kivabe travel kore:

1. **Fallback Handler (Outermost):** Shobcheye baire thake jeno nicher jekono layer fail korle (bulkhead full, circuit open, ba overall timeout exceeded) caller ke ekta safe degraded response dewa jay.
2. **Bulkhead:** Downstream dependency-wise concurrency limit enforce kore (jemon `Recommendation Service` max 20 concurrent calls). Pool full hole request instant reject hoy, thread ba event-loop slot block hoy na.
3. **Overall Deadline:** Pura operation tar jonno total time budget set kore (jemon 800ms). Retries joto bar-i hok, total latency 800ms cross korbe na.
4. **Retry Policy with Budget:** Transient failure hole exponential backoff ar jitter diye retry kore, kintu shudhu retry budget baki thakle ar overall deadline shesh na hole.
5. **Circuit Breaker:** Retry er **bhetore** thake. Keno? Protita failed attempt circuit breaker er failure counter e record hote hobe, ar circuit jodi open hoye jay tahole baki retry attempts instantly short-circuit hoye jabe — unhealthy server ke ar hit korbe na.
6. **Per-Attempt Timeout:** Protita individual network call er jonno tighter timeout (jemon 250ms) enforce kore.
7. **Hedged Request (Innermost, Idempotent Reads Only):** Primary call jodi tail-latency threshold (jemon p95 = 60ms) cross kore, tokhon same read request arekta replica te pathay ar je age response dey sheta niye baki ta cancel kore.

## 3. Deep Dive & Working Mechanism

Ekhon protita resilience pattern er under-the-hood mechanics, exact math, ar production tuning rules step by step dekhi.

### 3.1 Timeouts Everywhere & Deadline Propagation

Default HTTP clients ar database drivers onek shomoy **no timeout (infinite wait)** niye ship kore — jemon Go er default `http.DefaultClient` e `Timeout: 0`, ba Node.js er onek older client library te socket timeout thake na. Production e infinite timeout mane slow memory leak ar thread exhaustion er time bomb.

Ekta single "timeout" number jothesto na; network lifecycle er protita phase e alada bound lagbe:

1. **DNS & Connect Timeout (`100ms–500ms`):** TCP handshake ar TLS negotiation er max time. Same-region VPC te TCP connect 1ms–5ms e hoy; 300ms wait koreo connect na hole host unreachable.
2. **Per-Attempt Read/Request Timeout (`100ms–2s`):** Response headers ar body ashar max wait time. Eita set korben downstream service er historical **p99 latency er 2x–3x** hishebe (jemon p99 = 80ms hole per-attempt timeout 200ms–250ms).
3. **Idle / Keep-Alive Timeout (`30s–90s`):** Persistent connection pool e unused socket koto shomoy open thakbe. Client er idle timeout server/load-balancer er idle timeout er cheye **5–10 second kom** rakhte hoy, noile half-closed socket e write korte giye `ECONNRESET` khaben.
4. **Database Timeouts:** PostgreSQL e shudhu client query timeout dilei cholbe na — client abandon korleo server query chalate thake. Tai DB side e `statement_timeout` (jemon `2000ms`), `lock_timeout` (jemon `500ms`), ar `idle_in_transaction_session_timeout` (`10000ms`) set korun. Connection pooling details er jonno [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling) dekhun.
5. **Overall Request Deadline & Propagation:** Dhorun user facing API er budget `1000ms`. Service A 200ms kaj korar por Service B ke call korlo. Jodi Service B nijeder hardcoded `1000ms` timeout use kore, tahole Service A 800ms pore caller ke timeout return korar poreo Service B ar Service C aro 200ms waste korbe (**zombie work**). Solution holo **deadline propagation**: HTTP header (`Grpc-Timeout` ba `X-Request-Deadline-Ms`) e remaining budget pass kora. Service B remaining budget `800ms` pabe; jodi remaining budget `<= 0` hoy, downstream e call korar agei immediately abort korbe.

### 3.2 Retries with Backoff, Jitter & Retry Budgets (Applied View)

Retry mechanics, idempotency keys, ar exponential backoff er foundational theory amra [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) module e cover korechi. Ekhane SRE production perspective e 4 ta applied rule focus korbo jeta retry ke helpful rakhe ar **retry storm** theke bachay.

**1. Retryable vs Non-Retryable Classification:**
Blindly shob error retry korben na.
- **Retryable:** Network timeouts, connection reset, HTTP `429 Too Many Requests`, `502 Bad Gateway`, `503 Service Unavailable`, `504 Gateway Timeout`, gRPC `UNAVAILABLE` ar `DEADLINE_EXCEEDED` (idempotent operation er jonno).
- **Non-Retryable:** HTTP `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `409 Conflict`, `422 Unprocessable Entity`, ar non-idempotent `POST` without an idempotency key.

**2. Full Jitter & Server Hints:**
Deterministic backoff (`100ms`, `200ms`, `400ms`) use korle 1,000 ta client exact same millisecond e abar server ke hit kore (**thundering herd**). AWS Architecture Blog er benchmark onujayi **Full Jitter** best load spreading dey:
`sleep = random(0, min(capMs, baseMs * 2^attempt))`
Ar server jodi `Retry-After` header pathay (especially `429` ba `503` te), tahole client er backoff formula override kore server er hint respect kora uchit (overall deadline er moddhe thakle).

**3. Multi-Tier Retry Amplification Math:**
Dhorun apnar call chain 4 layer deep: `API Gateway -> Service A -> Service B -> Service C`, ar protita layer 3 ta kore attempt (1 initial + 2 retries) kore. Service C down hole ekta single user request `3^4 = 81` ta request generate korbe! Service C jokhon recover korar try korbe, 81x traffic spike take abar crash korabe — etake bole **metastable failure**.
**Rule:** Multi-hop architecture e shudhu **ekta layer** (generally caller edge ba immediate client of an idempotent leaf service) retry korbe. Intermediate services retry korbe na, shudhu error propagate korbe.

**4. Client-Side Retry Budgets:**
Per-request max retries (`maxAttempts = 3`) thakleo outage er shomoy traffic 3x bere jay. Tai Google SRE ar Envoy/Linkerd use kore **Retry Budget**: sliding window (jemon last 10 seconds) e total outgoing requests er **maximum 10%–20%** retry hote parbe (plus a small floor like `minRetryConcurrency = 10` for low-traffic services). Budget shesh hoye gele client retry bondho kore direct failure return kore, jate struggling downstream breathe korar shomoy pay.

### 3.3 Circuit Breakers: States, Windows & Tuning

Retry transient glitch solve kore, kintu downstream service jodi 5 minute er jonno completely broken thake, tahole protita request e timeout wait kore retry kora mane resource burn kora. **Circuit Breaker** failure rate monitor kore, ar threshold cross korle traffic short-circuit kore instant fail kore dey.

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open : "Failure rate >= threshold AND calls >= minCalls"
    Open --> HalfOpen : "Wait duration elapsed (e.g. 30s)"
    HalfOpen --> Closed : "Probe requests succeed >= required"
    HalfOpen --> Open : "Any probe fails or times out"
```

#### The Three States Under the Hood

1. **Closed (Normal Operation):** Shob request downstream e jay. Breaker ekta sliding window te protita call er outcome (success, failure, slow call) track kore.
2. **Open (Fail Fast):** Sliding window te failure rate (ba slow-call rate) threshold cross korle breaker `Open` hoy. Ekhon downstream e **kono request jay na**; protita call sub-millisecond e `CircuitOpenError` throw kore fallback trigger kore. Ei state ekta configured cooldown duration (`openStateDurationMs`, e.g., `15s–60s`) porjonto thake.
3. **Half-Open (Controlled Recovery Probe):** Cooldown shesh hole breaker `Half-Open` e jay. Shudhu limited shonkhyok probe request (jemon `permittedCallsInHalfOpen = 5`) downstream e jete dey; baki concurrent requests ekhono fast-fail kore. Shob probe pass korle breaker `Closed` hoye normal traffic chere dey; ektao fail korle abar `Open` hoye timer reset kore.

#### Sliding Window Design & Production Tuning

Naively fixed-interval counter (jemon protita minute er shuru te reset) use korle boundary spikes miss hoy. Production libraries (Resilience4j, Envoy, gobreaker) duita window type support kore:
- **Count-based ring buffer:** Last `N` calls (jemon `N = 100`) er array track kore. Low-to-moderate traffic service e predictable.
- **Time-based bucketed ring buffer:** Last `T` seconds (jemon `60s` split into 60 one-second buckets) track kore. High-QPS service e stale data quickly expire hoy.

Key tuning parameters ar sensible production defaults:

- **`minimumNumberOfCalls` (e.g., `20`):** Khub critical guard! Eita na thakle deployment er por prothom request fail korlei `1/1 = 100%` failure rate hoye breaker trip korbe.
- **`failureRateThreshold` (e.g., `50%`):** Koto percent failure hole open hobe. Critical payment gateway te `30%–50%`, flaky third-party webhook e `60%–70%`.
- **`slowCallDurationThreshold` & `slowCallRateThreshold` (e.g., `> 500ms` for `60%` of calls):** Timeout howar agei slowness detect kore trip kore. Downstream 100% `200 OK` dileo jodi 2s kore ney, slow-call threshold apnar threads bachabe.
- **`waitDurationInOpenState` (e.g., `30s` with jitter):** Jitter add korun (`30s +/- 20%`) jeno 50 ta upstream pod exact same second e Half-Open hoye downstream ke ekshathe probe na kore.

**Client-Side vs Mesh-Side (Envoy Outlier Detection):**
Application code e in-process breaker rakhle business logic (jemon partial payload error) bujhte pare ar custom fallback chalate pare. Ar [Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) (Envoy/Istio) er outlier detection per-pod health track kore unhealthy individual pod ke load-balancer pool theke eject kore — duita complementary, ekta arektar replacement na.

### 3.4 Bulkheads: Isolating Blast Radius

Circuit breaker reactive: failure howar por trip kore. **Bulkhead** proactive: ekta dependency slow howar shathe shathe baki dependencies er resources completely protected thake.

Bulkhead implement korar 3 ta level ache:

1. **Semaphore Bulkhead (Concurrency Limit):** Protita downstream dependency er jonno ekta lightweight counter/semaphore thake (Node.js async, Go goroutines, Java reactive e ideal). Dhorun `Order Service` er total capacity 200 concurrent requests. Amra allocate korlam:
   - `PaymentClient`: max 100 concurrent calls
   - `InventoryClient`: max 60 concurrent calls
   - `RecommendationClient`: max 20 concurrent calls, queue wait `0ms`
   `RecommendationClient` hang korle shudhu tar 20 ta slot occupy hobe; 21st call instant reject hoye fallback return korbe. `Payment` ar `Inventory` er 160 ta slot 100% unaffected!
2. **Thread-Pool / Connection-Pool Bulkhead:** Thread-per-request runtime (Java/Tomcat, Python WSGI) e alada thread pool ar DB connection pool assign kora hoy. Extra benefit: thread-pool queue ar timeout isolation pawa jay, tobe context-switching memory overhead ache.
3. **Process / Cell-Based Bulkhead:** High-scale multi-tenant systems (jemon AWS, Slack, Stripe) e ekta noisy whale customer jeno baki customer der impact na kore, tai dedicated worker pools ba independent deployment cells e traffic partition kora hoy.

**Sizing a Bulkhead with Little's Law:**
Blindly number guess korben na. Little's Law use korun: `Concurrency = Throughput (RPS) * Latency (seconds)`.
Dhorun `RecommendationClient` er peak traffic `200 RPS` ar target p99 latency `50ms` (`0.05s`).
Normal concurrency = `200 * 0.05 = 10` concurrent requests.
2x headroom add kore bulkhead limit set korun `20`–`25`. Jodi `RecommendationClient` degrade hoye 2s latency te jay, 20 ta slot bhorti hoye jabe matro 100ms er moddhe — ar baki traffic fail-fast korbe. Server-side overload protection ar adaptive concurrency er jonno [Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure) dekhun.

### 3.5 Fallbacks & Graceful Degradation

Request jokhon timeout, bulkhead rejection, ba open circuit breaker e fail kore, tokhon user ke raw `500 Internal Server Error` dekhanor poriborte system er uchit **gracefully degrade** kora — core user journey ta chalu rakha.

Production e 5 ta proven fallback strategy ache:

1. **Static / Empty Safe Default:** Non-critical UI widget (recommendations, user badges, recently viewed) fail korle empty list `[]` ba curated static bestseller list return korun. User product kinte parbe without noticing.
2. **Stale-While-Error (Cached Last-Known-Good):** Live pricing ba catalog service down hole local in-memory cache ba Redis theke slightly stale data serve korun (`stale-if-error` pattern). Cache failure modes ar stampede protection er jonno [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes) dekhun.
3. **Degraded Read-Only or Async Mode:** Primary write path overloaded hole write request queue te accept kore `202 Accepted` din (eventual processing), ba analytics dashboard e live query bondho kore last hourly snapshot dekhan.
4. **Secondary / Failover Provider:** Primary SMS gateway (jemon Twilio) er circuit open hole automatically secondary provider (jemon Vonage/AWS SNS) e route korun.
5. **Fail-Closed vs Fail-Open Decision:** Shob khetre fallback safe na!
   - **Fail-Open:** Ad-serving, recommendations, analytics, rate-limit Redis down hole temporary bypass (availability > strictness).
   - **Fail-Closed:** Authentication, authorization, fraud check, payment capture. Auth service down hole never fallback to "allow admin access" — reject with `503`.

**Crucial SRE Rule — Fallbacks Rot Unless Tested:**
Fallback path jodi 6 mash execute na hoy, tar code, cache key, ba fallback DB capacity silently break hoye thake. Jokhon ashol outage hoy, fallback nijei crash kore (sometimes worse than the original failure, jemon fallback DB te 10x unexpected read load). Tai [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) game days e regularly fallback paths trigger kore verify korun.

### 3.6 Hedged Requests (Cutting Tail Latency)

Large fan-out distributed systems e (jemon ekta search query 50 ta shard e scatter-gather kore), ekta single slow replica pura response ke slow kore dey. Jeff Dean er classic Google paper **"The Tail at Scale"** dekhiyeche: ekta leaf service er p99 jodi 1 second hoy, ar root service 100 ta leaf call kore, tahole `1 - (0.99)^100 = 63.4%` user requests 1 second er beshi slow hobe!

**Hedged Requests** ei tail-latency problem solve kore:
1. Client primary request pathay Replica A te.
2. Client wait kore ekta short **hedge delay**, typically the service's **p95 latency** (jemon `40ms`).
3. Jodi 40ms er moddhe Replica A response na dey, client **original request cancel na korei** ekta duplicate identical request pathay Replica B te.
4. Je replica age response dey, client shei result accept kore ar onno in-flight request ta immediately `context.Cancel` / `AbortController.abort()` diye cancel kore.

**The Math Behind Why Hedging Works:**
Jodi hedge delay p95 te set kora hoy, tahole **95% requests normal path e shesh hoy** — shudhu **5% extra load** cluster e add hoy. Kintu oi 5% slowest requests er jonno probability je *duita* independent replica ekshathe tail slow hobe sheta `0.05 * 0.05 = 0.0025` (0.25%)! Result: matro 5% extra QPS khoroch kore p99.9 latency 5x–10x kome jete pare.

**Strict Guardrails for Hedged Requests:**
- **Strictly Idempotent Reads Only:** Write operation (`POST /orders`, `debit`) kokhono hedge korben na — duplicate execution hobe.
- **Hedge Budget / Token Bucket:** Cluster jodi already overloaded thake, tahole 95% requests e p95 threshold cross korbe, ar hedging load 2x kore cluster ke crash korabe! Tai retry budget er motoi **hedge budget** (max 5%–10% of total requests, plus circuit breaker check) mandatory.
- **Tied Requests (Advanced):** Duita replica ke ekshathe request pathiye protita request e onno replica er identity tag kore dewa — ekjon processing shuru korlei arekjonke cancel signal pathay jate server-side queue work waste na hoy.

## 4. Practical Examples (Code / SQL / Config)

Niche duita production-ready implementation dewa holo: prothomta **TypeScript (Node.js 20+)** e full client resilience pipeline (Bulkhead + Circuit Breaker + Per-Attempt Timeout + Jittered Retry + Fallback), ar ditiyota **Go (1.22+)** e **Hedged Requests with Hedge Budget, Semaphore Bulkhead, and Context Cancellation**.

### 4.1 TypeScript: Composable Resilience Pipeline (Bulkhead + Circuit Breaker + Timeout + Jittered Retry + Fallback)

Ei TypeScript example ta external library charai pure Node.js 20+ (`AbortSignal.timeout`, `AbortSignal.any`) diye production-style resilience wrapper build kore. Notice korun kivabe `CircuitBreaker` sliding window track kore, `SemaphoreBulkhead` fast-reject kore, ar `executeWithResilience` exact pipeline order maintain kore.

```ts
// resilience.ts — Node.js 20+ (TypeScript 5+ strict mode)

const DEFAULT_OVERALL_TIMEOUT_MS = 800;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 250;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_BACKOFF_MS = 40;
const DEFAULT_MAX_BACKOFF_MS = 300;

export class BulkheadRejectedError extends Error {
  constructor(dependency: string, limit: number) {
    super(`Bulkhead full for ${dependency}: max concurrency ${limit} reached`);
    this.name = "BulkheadRejectedError";
  }
}

export class CircuitOpenError extends Error {
  constructor(dependency: string) {
    super(`Circuit breaker is OPEN for ${dependency}`);
    this.name = "CircuitOpenError";
  }
}

export class SemaphoreBulkhead {
  private activeCalls = 0;

  constructor(
    private readonly dependency: string,
    private readonly maxConcurrent: number,
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    // Fail fast instead of queuing unbounded requests in memory
    if (this.activeCalls >= this.maxConcurrent) {
      throw new BulkheadRejectedError(this.dependency, this.maxConcurrent);
    }
    this.activeCalls += 1;
    try {
      return await fn();
    } finally {
      this.activeCalls -= 1;
    }
  }
}

type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerConfig {
  dependency: string;
  windowSize: number;           // Ring buffer size (e.g. 50 calls)
  minimumCalls: number;         // Minimum samples before evaluating failure rate
  failureRateThreshold: number; // 0.0 to 1.0 (e.g. 0.5 = 50%)
  openDurationMs: number;       // Cooldown before transitioning to HALF_OPEN
  halfOpenMaxProbes: number;    // Concurrent probes allowed in HALF_OPEN
}

export class CircuitBreaker {
  private state: BreakerState = "CLOSED";
  private outcomes: boolean[] = []; // true = success, false = failure
  private openedAtMs = 0;
  private halfOpenInFlight = 0;
  private halfOpenSuccesses = 0;

  constructor(private readonly cfg: CircuitBreakerConfig) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.evaluateTransition();

    if (this.state === "OPEN") {
      throw new CircuitOpenError(this.cfg.dependency);
    }

    if (this.state === "HALF_OPEN") {
      if (this.halfOpenInFlight >= this.cfg.halfOpenMaxProbes) {
        throw new CircuitOpenError(this.cfg.dependency);
      }
      this.halfOpenInFlight += 1;
    }

    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    } finally {
      if (this.state === "HALF_OPEN" && this.halfOpenInFlight > 0) {
        this.halfOpenInFlight -= 1;
      }
    }
  }

  private evaluateTransition(): void {
    if (this.state !== "OPEN") return;
    // Add +/- 15% jitter to prevent synchronized thundering-herd probes across pods
    const jitteredCooldown = this.cfg.openDurationMs * (0.85 + Math.random() * 0.3);
    if (Date.now() - this.openedAtMs >= jitteredCooldown) {
      this.state = "HALF_OPEN";
      this.halfOpenInFlight = 0;
      this.halfOpenSuccesses = 0;
    }
  }

  private recordSuccess(): void {
    if (this.state === "HALF_OPEN") {
      this.halfOpenSuccesses += 1;
      if (this.halfOpenSuccesses >= this.cfg.halfOpenMaxProbes) {
        this.state = "CLOSED";
        this.outcomes = [];
      }
      return;
    }
    this.pushOutcome(true);
  }

  private recordFailure(): void {
    if (this.state === "HALF_OPEN") {
      // Any failed probe immediately re-opens the circuit
      this.tripOpen();
      return;
    }
    this.pushOutcome(false);
    if (this.outcomes.length >= this.cfg.minimumCalls) {
      const failures = this.outcomes.filter((ok) => !ok).length;
      if (failures / this.outcomes.length >= this.cfg.failureRateThreshold) {
        this.tripOpen();
      }
    }
  }

  private tripOpen(): void {
    this.state = "OPEN";
    this.openedAtMs = Date.now();
    this.outcomes = [];
  }

  private pushOutcome(ok: boolean): void {
    this.outcomes.push(ok);
    if (this.outcomes.length > this.cfg.windowSize) {
      this.outcomes.shift();
    }
  }
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof CircuitOpenError || err instanceof BulkheadRejectedError) {
    return false; // Never retry fail-fast rejections
  }
  if (err instanceof Error && err.name === "TimeoutError") return true;
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = Number((err as { status: unknown }).status);
    return status === 429 || status === 502 || status === 503 || status === 504;
  }
  return false;
}

function fullJitterDelayMs(attempt: number): number {
  const exp = Math.min(DEFAULT_MAX_BACKOFF_MS, DEFAULT_BASE_BACKOFF_MS * 2 ** attempt);
  return Math.floor(Math.random() * exp);
}

async function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

// Composed pipeline: Fallback -> Bulkhead -> Overall Deadline -> Retry -> Breaker -> Attempt Timeout
export async function fetchRecommendations(
  userId: string,
  bulkhead: SemaphoreBulkhead,
  breaker: CircuitBreaker,
  cachedFallback: string[],
): Promise<{ items: string[]; degraded: boolean }> {
  const overallSignal = AbortSignal.timeout(DEFAULT_OVERALL_TIMEOUT_MS);

  try {
    const items = await bulkhead.execute(async () => {
      let lastError: unknown;

      for (let attempt = 0; attempt < DEFAULT_MAX_ATTEMPTS; attempt += 1) {
        if (overallSignal.aborted) {
          throw overallSignal.reason;
        }
        try {
          return await breaker.execute(async () => {
            // Combine overall deadline with tighter per-attempt timeout
            const attemptSignal = AbortSignal.any([
              overallSignal,
              AbortSignal.timeout(DEFAULT_ATTEMPT_TIMEOUT_MS),
            ]);

            const res = await fetch(
              `http://recommendation-svc.internal/v1/users/${encodeURIComponent(userId)}`,
              { signal: attemptSignal },
            );
            if (!res.ok) {
              throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
            }
            return (await res.json()) as string[];
          });
        } catch (err) {
          lastError = err;
          const isLastAttempt = attempt === DEFAULT_MAX_ATTEMPTS - 1;
          if (isLastAttempt || !isRetryableError(err)) {
            throw err;
          }
          await sleepWithSignal(fullJitterDelayMs(attempt), overallSignal);
        }
      }
      throw lastError;
    });

    return { items, degraded: false };
  } catch (err) {
    // Emit metric + structured log in production before serving fallback
    console.warn("recommendation_fallback_triggered", { userId, reason: String(err) });
    return { items: cachedFallback, degraded: true };
  }
}
```

**Keno ei structure ta solid:**
- `AbortSignal.any([overallSignal, AbortSignal.timeout(...)])` use koray kono single attempt overall deadline cross korte parbe na, ar backoff sleep er shomoy deadline expire hole `sleepWithSignal` sathe sathe abort korbe.
- `isRetryableError` explicitly `CircuitOpenError` ar `BulkheadRejectedError` ke non-retryable mark koreche — tai circuit open hole loop instant exit kore fallback serve kore.
- `degraded: true` flag caller ke signal dey jate Prometheus counter increment kora jay ar dashboard e silent degradation dhora jay.

### 4.2 Go: Hedged Requests with Hedge Budget, Semaphore Bulkhead & Cancellation

Go er `context` package ar channels hedged requests ar concurrency isolation er jonno natural fit. Niche ekta production-style Go implementation dewa holo jeta idempotent read RPC er jonno p95 hedge delay, token-bucket hedge budget (max 5% extra load), ar semaphore bulkhead enforce kore.

```go
package resilience

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

const (
	defaultMaxConcurrent = 64
	defaultHedgeDelay    = 45 * time.Millisecond // Set to downstream p95 latency
	defaultCallTimeout   = 300 * time.Millisecond
	hedgeBudgetRatio     = 20 // 1 hedge allowed per 20 primary requests (5% cap)
	maxHedgeTokens       = 50
)

var (
	ErrBulkheadFull = errors.New("bulkhead concurrency limit reached")
)

// HedgedClient executes idempotent GET requests across replicas with bulkhead & hedge budget.
type HedgedClient struct {
	httpClient  *http.Client
	sem         chan struct{}
	hedgeTokens atomic.Int64
	reqCounter  atomic.Uint64
	hedgeDelay  time.Duration
}

func NewHedgedClient(maxConcurrent int, hedgeDelay time.Duration) *HedgedClient {
	if maxConcurrent <= 0 {
		maxConcurrent = defaultMaxConcurrent
	}
	if hedgeDelay <= 0 {
		hedgeDelay = defaultHedgeDelay
	}
	transport := &http.Transport{
		MaxIdleConns:        maxConcurrent * 2,
		MaxIdleConnsPerHost: maxConcurrent,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: 200 * time.Millisecond,
	}
	c := &HedgedClient{
		httpClient: &http.Client{Transport: transport}, // Per-call timeouts enforced via context
		sem:        make(chan struct{}, maxConcurrent),
		hedgeDelay: hedgeDelay,
	}
	c.hedgeTokens.Store(10) // Small initial burst so cold start can hedge immediately
	return c
}

type hedgeResult struct {
	resp *http.Response
	err  error
}

// GetHedged fires a primary request to endpoints[0]. If no response arrives within hedgeDelay
// and hedge budget permits, it fires a secondary request to endpoints[1] and cancels the loser.
func (c *HedgedClient) GetHedged(ctx context.Context, endpoints []string) (*http.Response, error) {
	if len(endpoints) == 0 {
		return nil, errors.New("at least one endpoint is required")
	}

	// 1. Bulkhead acquisition (fail fast without blocking caller)
	select {
	case c.sem <- struct{}{}:
		defer func() { <-c.sem }()
	default:
		return nil, ErrBulkheadFull
	}

	// Replenish hedge budget: +1 token for every 20 primary requests (5% ceiling)
	if c.reqCounter.Add(1)%hedgeBudgetRatio == 0 {
		if c.hedgeTokens.Load() < maxHedgeTokens {
			c.hedgeTokens.Add(1)
		}
	}

	// Enforce overall call timeout while respecting any tighter parent deadline
	callCtx, cancel := context.WithTimeout(ctx, defaultCallTimeout)
	defer cancel()

	// Buffer size 2 ensures the slower goroutine never leaks when sending its result
	results := make(chan hedgeResult, 2)
	attempts := 1

	go c.doRequest(callCtx, endpoints[0], results)

	// Single endpoint or no time left for hedging -> wait directly for primary
	if len(endpoints) < 2 {
		return awaitFirstSuccess(callCtx, results, attempts)
	}

	timer := time.NewTimer(c.hedgeDelay)
	defer timer.Stop()

	select {
	case res := <-results:
		if res.err == nil {
			return res.resp, nil
		}
		// Primary failed fast before hedgeDelay -> fire replica immediately if budget allows
		if c.tryConsumeHedgeToken() {
			attempts++
			go c.doRequest(callCtx, endpoints[1], results)
			return awaitFirstSuccess(callCtx, results, attempts-1)
		}
		return nil, res.err

	case <-timer.C:
		// Primary exceeded p95 latency -> launch hedge if budget permits
		if c.tryConsumeHedgeToken() {
			attempts++
			go c.doRequest(callCtx, endpoints[1], results)
		}
		return awaitFirstSuccess(callCtx, results, attempts)

	case <-callCtx.Done():
		return nil, fmt.Errorf("hedged call canceled: %w", callCtx.Err())
	}
}

func (c *HedgedClient) tryConsumeHedgeToken() bool {
	for {
		current := c.hedgeTokens.Load()
		if current <= 0 {
			return false
		}
		if c.hedgeTokens.CompareAndSwap(current, current-1) {
			return true
		}
	}
}

func (c *HedgedClient) doRequest(ctx context.Context, url string, out chan<- hedgeResult) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		out <- hedgeResult{err: err}
		return
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		out <- hedgeResult{err: err}
		return
	}
	if resp.StatusCode >= 500 {
		resp.Body.Close()
		out <- hedgeResult{err: fmt.Errorf("upstream 5xx status: %d", resp.StatusCode)}
		return
	}
	out <- hedgeResult{resp: resp}
}

func awaitFirstSuccess(ctx context.Context, results <-chan hedgeResult, pending int) (*http.Response, error) {
	var lastErr error
	for range pending {
		select {
		case res := <-results:
			if res.err == nil {
				// Caller's defer cancel() aborts the losing in-flight request
				return res.resp, nil
			}
			lastErr = res.err
		case <-ctx.Done():
			return nil, fmt.Errorf("request deadline exceeded: %w", ctx.Err())
		}
	}
	return nil, lastErr
}
```

**Important Go Production Details:**
- `results := make(chan hedgeResult, 2)` buffered channel rakha hoyeche jeno winner return kore beriye geleo loser goroutine blocked hoye memory leak na kore.
- `defer cancel()` first winner pawa matroi losing HTTP request er TCP/HTTP2 stream cancel kore dey.
- `tryConsumeHedgeToken()` lock-free CAS loop use kore hedge rate 5% e cap kore, jate cluster-wide slowdown e hedging load double na korte pare.

### 4.3 Service Mesh Config: Envoy Outlier Detection & Retry Budget (Kubernetes / Istio)

Application code e shob kichu likhte na chaile (polyglot microservices e), Envoy/Istio level e circuit breaking ar outlier detection enforce kora jay:

```yaml
# destination-rule-recommendation.yaml
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: recommendation-service-resilience
  namespace: checkout
spec:
  host: recommendation-service.checkout.svc.cluster.local
  trafficPolicy:
    connectionPool:
      tcp:
        maxConnections: 100          # L4 bulkhead across all upstream pods
        connectTimeout: 200ms
      http:
        http1MaxPendingRequests: 20  # Reject fast instead of deep queueing
        http2MaxRequests: 200
        maxRetries: 10               # Concurrent retry cap
        idleTimeout: 55s             # Shorter than server 60s idle timeout
    outlierDetection:
      consecutive5xxErrors: 5        # Eject unhealthy pod after 5 consecutive 5xx
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50         # Never eject more than 50% of healthy fleet
```

`maxEjectionPercent: 50` khub important safety net: jodi temporary network blip e shob pod e 5xx ashe, tahole Envoy 100% pods eject kore total outage create korbe na — at least half fleet reachable rakhbe.

## 5. System Designer's Trade-offs

Resilience patterns free na — protita pattern extra complexity, memory, ba subtle failure mode niye ashe. Niche 6 ta core pattern er comparative matrix dewa holo:

| Pattern | Primary Failure Mode Addressed | Latency Impact | Blast-Radius Control | Idempotency Required | Best Enforcement Layer |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Timeouts & Deadlines** | Hanging sockets, slow locks, zombie work | Caps worst-case tail latency | Medium (bounds thread hold time) | No (but caller must handle unknown outcome) | Every network & DB client |
| **Retries (Backoff + Jitter)** | Brief transient blips, single-pod restarts | Increases p99 on retries | Low (can amplify load if unbudgeted) | Yes (strictly required for writes) | Edge caller or single leaf client |
| **Circuit Breaker** | Sustained downstream outage or severe slowdown | Sub-millisecond fail-fast when Open | High (protects caller & lets target recover) | No | App RPC client + Mesh outlier detection |
| **Bulkhead** | Noisy dependency exhausting shared threads/connections | Zero overhead until saturated, then instant reject | Very High (isolates dependencies proactively) | No | App client pools, worker pools, cells |
| **Fallbacks & Degradation** | User-visible errors during partial outages | Often faster than live call (cached/static) | High (preserves core user journeys) | No | Application / BFF / API Gateway |
| **Hedged Requests** | Tail latency spikes across replicated read services | Dramatically lowers p99 & p99.9 | Low (adds 1%–5% extra read QPS) | Yes (read-only / strictly idempotent) | Read-heavy fan-out RPC clients |

### When to Use
- **Timeouts + Bulkheads:** **100% of production network calls** — kono exception nai. External API, internal microservice, cache, ar database shob jaygay mandatory.
- **Retries with Jitter & Budget:** Transient network drops, rolling deployments, ar rate-limited APIs jekhane operation idempotent.
- **Circuit Breakers:** Synchronous downstream calls jekhane sustained failure er shomoy fail-fast kore fallback serve kora possible.
- **Fallbacks:** Non-critical enrichments (recommendations, avatars, badges), stale-cacheable reads, ar multi-provider integrations.
- **Hedged Requests:** High fan-out, latency-sensitive, stateless read services (search, feed ranking, feature stores) jekhane p99 SLA strict (`< 50ms`) ar replicas independent.

### When NOT to Use
- **Retries:** Non-idempotent mutations without idempotency keys, overloaded systems with zero retry budget, ba client-side `4xx` errors.
- **Circuit Breakers:** Low-traffic internal cron jobs (sample size eto kom je window noise e false trip hobe), ba single-dependency critical path jekhane kono fallback nai (ekhane load shedding better).
- **Fallbacks:** Security boundaries (auth, RBAC, fraud scoring) ar financial ledger writes — silent wrong data is worse than an explicit `503`.
- **Hedged Requests:** Write paths, single-instance databases (hedging same overloaded node only makes queues deeper), ba CPU-saturated clusters jekhane extra 5% load saturation point cross kore dibe.

### Pros
- **Bounded Blast Radius:** Ekta minor microservice er outage core revenue path ke down korte pare na.
- **Faster Recovery:** Circuit breakers ar retry budgets struggling dependency ke breathing room dey jate auto-scaling ba DB failover succeed korte pare.
- **Predictable Tail Latency:** Timeouts ar hedged requests p99 latency ke deterministic boundary er bhetore rakhe.

### Cons
- **Configuration & Tuning Burden:** Bhul threshold (jemon too-short timeout ba low `minimumCalls`) healthy system keo unnecessary fail-fast korate pare.
- **Hidden State & Debugging Complexity:** Circuit open, bulkhead full, ar fallback triggers properly instrumented na thakle on-call engineer bujhte parbe na keno stale data serve hocche.
- **False Sense of Security:** Untested fallbacks ar misconfigured retry budgets outage er din nijederi notun outage create kore.

### Alternatives
- **Asynchronous Decoupling (Queues / Events):** Synchronous RPC resilience pattern er cheye onek shomoy best alternative holo call tai async kore dewa (Kafka / SQS). Downstream down thakle message queue te buffer hoye thake — kono timeout, circuit breaker, ba fallback er dorkar hoy na.
- **Adaptive Load Shedding & Backpressure:** Circuit breaker client side theke protect kore, kintu server-side self-defense er jonno [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) (CoDel, Little's Law concurrency limiters) use korun.
- **Multi-Region Active-Active Failover:** Single-region dependency completely down hole local resilience enough na; DNS/anycast routing diye healthy region e traffic shift korte hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real production outages e resilience patterns kivabe backfire kore — niche 5 ta classic pitfall:

### Pitfall 1: Retry Storm Across Microservice Tiers
- **Symptom:** Ekta minor 5-second database hiccup er por pura platform 20 minute dhore down thake, CPU 100%, ar traffic normal er cheye 10x–30x beshi dekha jay.
- **Root Cause:** Call chain er protita hop (Gateway -> BFF -> Order -> Inventory) nijer 3-attempt retry chalay (`3^4 = 81x` amplification) without retry budgets or jitter. Downstream recover korleo backlog ar retry storm take abar crash koray.
- **Fix:** Shudhu ekta layer (usually edge ba direct leaf caller) e retry allow korun, full jitter add korun, ar per-client 10% retry budget enforce korun.

### Pitfall 2: Retrying Faster Than Timeout (Timeout < Normal Latency)
- **Symptom:** Downstream service 100% healthy, kintu latency 200ms theke 350ms e jetei error rate 80% e jump kore ar downstream CPU double hoye jay.
- **Root Cause:** Client timeout 300ms set kora, ar retry enabled. Protita request 300ms e cancel hoye retry hoy — kintu server side e prothom request cancel na hoye 350ms e complete hoy. Client double load create korche ar kono response-i pacche na.
- **Fix:** Per-attempt timeout downstream er **p99 latency er 2x–3x** rakhen, server side e `context.Done()` check kore canceled work abort korun, ar deadline propagation implement korun.

### Pitfall 3: Circuit Breaker Tripping on 4xx Client Errors
- **Symptom:** Ekta buggy mobile app release invalid payload (`400 Bad Request` ba `404 Not Found`) pathate thake, ar hothat shob legitimate user der jonno service completely `503` hoye jay.
- **Root Cause:** Circuit breaker shob non-2xx HTTP status ke failure hishebe count korche. Client-side validation error ke downstream infrastructure failure bhebe breaker `Open` hoye gese.
- **Fix:** Circuit breaker e explicitly failure predicate define korun: shudhu network errors, timeouts, `429`, ar `5xx` count hobe; `400`, `401`, `403`, `404`, `422` circuit breaker er chokhe success (service is alive and responding accurately).

### Pitfall 4: Untested Fallback Causing a Secondary Outage
- **Symptom:** Recommendation service down howar por fallback activate hoy, ar 30 second er moddhe primary PostgreSQL database 100% CPU te crash kore.
- **Root Cause:** Fallback path e `SELECT * FROM products ORDER BY popularity DESC LIMIT 10` direct primary DB te query korchilo. Normal traffic e ei code path 8 mash run hoy nai, tai keu bujhe nai je 2,000 RPS e ei uncached query primary DB ke kill korbe.
- **Fix:** Fallback path kokhono shared critical dependency (like primary OLTP DB) ke heavy query korbe na. In-memory static/cached data use korun, ar [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) e monthly fault injection kore fallback load-test korun.

### Pitfall 5: Global Circuit Breaker Without Per-Endpoint or Per-Tenant Granularity
- **Symptom:** `User Service` er ekta slow reporting endpoint (`/v1/users/export`) fail koray critical login endpoint (`/v1/users/auth`) o bondho hoye gese.
- **Root Cause:** Client ekta single `CircuitBreaker` ar single `Bulkhead` instance share korchilo pura host er shob endpoints er jonno.
- **Fix:** Criticality onujayi circuit breaker ar bulkhead partition korun (e.g., `user-svc:auth` vs `user-svc:export`), ar observability metrics ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus), [Distributed Tracing](/track-13-observability/04-distributed-tracing)) e breaker state transitions, bulkhead rejections, ar fallback rates alert-worthy dashboard e track korun.

### 1-Minute Cheat Sheet

- **Slow failure beats crash:** Hanging dependency thread/connection exhaust kore cascading failure ghotay — protita socket, HTTP call, ar DB query te explicit timeout din.
- **Pipeline order matters:** Always wrap as `Fallback -> Bulkhead -> Overall Deadline -> Retry -> Circuit Breaker -> Per-Attempt Timeout -> Hedging`.
- **Propagate deadlines:** Remaining time budget downstream RPC headers e pathan jeno expired request er jonno server zombie work na kore.
- **Never retry blindly:** Shudhu transient errors + idempotent operations retry korun; **Full Jitter** ar **10%–20% retry budget** use korun, ar multi-tier chains e shudhu ekta layer e retry rakhen.
- **Tune circuit breakers carefully:** `minimumNumberOfCalls` (20+) set korun, `4xx` errors exclude korun, slow-call thresholds enable korun, ar Open->Half-Open cooldown e jitter din.
- **Size bulkheads with Little's Law:** `Limit = Peak RPS * p99 Latency * 2` — queue depth choto ba zero rakhen jeno saturated dependency fast-fail kore.
- **Know fail-open vs fail-closed:** Non-critical UI widgets fail-open (stale cache/static default); auth, RBAC, ar payment writes strictly fail-closed.
- **Test fallbacks continuously:** Untested fallback code outage er din nijederi notun outage create kore; chaos drills e regularly exercise korun.
- **Hedge only idempotent reads:** Hedge delay downstream er **p95 latency** te set korun, max **5% hedge budget** cap rakhen, ar winner ashlei loser cancel korun.
- **Instrument every resilience event:** `circuit_state`, `bulkhead_rejected_total`, `retry_attempts_total`, ar `fallback_served_total` metrics chara silent degradation dhora jabe na.
