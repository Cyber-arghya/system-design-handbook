---
title: "Performance: Latency, Throughput & Percentiles"
description: "Latency vs throughput vs bandwidth, latency numbers every engineer should know, percentiles, tail latency amplification, Little's Law, and queueing curves."
---

# Performance: Latency, Throughput & Percentiles

> "Average latency 45ms, sob green!" — production e ei ekta kotha onek outage lukiye rakhe. Ei module e amra shikhbo latency, throughput, bandwidth er asol tofat, keno average mithya bole, fan-out e tail latency kivabe explode kore, ar Little's Law o queueing theory diye performance predict korar engineering math.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design) · [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout API er monitoring dashboard dekhacche: **Average response time = 48ms**. Manager khushi, alert silence, sob graph shobuj. Kintu customer support e protidin shoto shoto ticket ashche: *"Pay Now button click korle 3–4 second dhore ghure, majhe majhe timeout hoye jay!"*

Emon ta holo kivabe? Apni raw request log khule dekhlen:

- 100 ta request er moddhe 95 ta Redis cache hit kore **15ms** e return korche.
- 4 ta request database theke complex promo-code join kore **120ms** nicche.
- Baki 1 ta request GC pause ba database lock contention e pore **2,900ms** (2.9 second) nicche.

Average hishab korun: `(95 * 15 + 4 * 120 + 1 * 2900) / 100 = 48.05ms`. Average dekhale mone hoy system rocket er moto fast. Kintu bastobe protiti 100 ta request e ekjon user prai 3 second wait korche — ar ekta user jodi checkout flow te 15 ta API call kore, tar slow experience pawar chance prai 14%!

Performance bujhar jonno ekta simple **highway analogy** dhori:

- **Latency:** Ekta gari Dhaka theke Chattogram jete koto somoy lage (e.g., 5 ghonta). Eita holo **single trip er duration**.
- **Throughput:** Ek ghontay toll plaza diye koyta gari par hocche (e.g., 1,200 cars/hour). Eita holo **work completed per unit time**.
- **Bandwidth:** Highway te maximum koyta lane ache ebong theoretical max rate koto (e.g., 4-lane highway te max 4,000 cars/hour). Eita holo **pipe er maximum capacity**.

Highway te 4 ta lane barale throughput bare (beshi gari ekshathe jete pare), kintu ekta gari Dhaka theke Chattogram jete 5 ghontai lagbe — latency kombe na! Abar rush hour e highway 90% full hoye gele hothat traffic jam lege jay, ar ekta garir trip time 5 ghonta theke 11 ghontay jump kore. Distributed system eo thik same jinish ghote.

Ei concept gulo na bujhle production e ki bhenge pore?

1. **Wrong metric track kora:** Average dekhe bhabben system healthy, jokhon apnar power user ra (jara shobcheye beshi request pathay) slow tail latency te frustration niye chole jacche.
2. **Microservice fan-out collapse:** Protiti service individually 99% fast thakleo ekta page 40 ta service call korle 33% user slow response pabe.
3. **Utilization cliff:** Cost bachate server 85% CPU te chalaile chhoto traffic spike ei queueing delay 10x–20x bere puro system timeout e pore.
4. **Connection pool starvation:** Database e chhoto slowdown hole Little's Law onujayi concurrency limit hit kore throughput 20x drop kore.

Real world e ei engineering math shob jaygay critical — Google Search e 100ms er bhitore result dewa, Amazon er product page e 100+ microservice call aggregate kora, bKash ba Stripe er checkout latency SLO maintain kora, ba high-frequency ad auction e 20ms er moddhe bid return kora.

## 2. Architecture & Visual Diagram

Ekta client request jokhon backend e ashe, tokhon user je **response time** feel kore ta shudhu code execution time na — tar bhitore network RTT, queue wait time, ebong downstream fan-out er shobcheye slow branch (straggler) shob jog hoy.

```mermaid
flowchart LR
  CLIENT["Client (Mobile / Web)"] -->|"Network RTT (20ms)"| GW["API Gateway (L7)"]
  GW --> Q["Worker Queue (Wait Wq)"]
  Q --> SVC["Aggregator Service (Service Time S)"]
  SVC -->|"Call 1: 12ms"| D1["User Service"]
  SVC -->|"Call 2: 18ms"| D2["Inventory Service"]
  SVC -->|"Call 3: 15ms"| D3["Pricing Service"]
  SVC -->|"Call 4: 380ms (GC Pause)"| D4["Promo Service (Straggler)"]
  SVC -.->|"Record Duration Bucket"| PROM["Prometheus Histogram"]
  D4 -.->|"Sets Total E2E Latency = 420ms"| GW
```

**Diagram walkthrough:**

- **Client → API Gateway:** Prothom overhead holo network round-trip time (RTT), jeta physical distance ar protocol handshake ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)) er upor depend kore.
- **Worker Queue (`Wq`):** Jodi shob worker thread ba connection busy thake, request ke queue te boshe wait korte hoy. Utilization 75% cross korle ei `Wq` exponentially barte thake.
- **Aggregator Service (`S`):** Actual CPU/code execution time (service time). User er perceived **Response Time = Network RTT + `Wq` + `S` + Downstream Wait**.
- **Parallel Fan-Out & The Straggler:** Aggregator ekshathe 4 ta downstream service call korlo. Prothom 3 ta 12–18ms e shesh holo, kintu `Promo Service` e garbage collection pause er karone 380ms laglo. Jehetu response build korte shob data lagbe, tai puro request ke 380ms wait korte holo — ekta slow node puro user experience dictate korlo.
- **Prometheus Histogram:** Protiti request er duration fixed bucket e record hoy, jate cluster-wide true `p50`, `p95`, ar `p99` accurately calculate kora jay ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

## 3. Deep Dive & Working Mechanism

### 3.1 Latency vs Throughput vs Bandwidth

Interview ebong architecture review te ei tin ta term bar bar mix up hoy. Protiti term er strict engineering definition clear thaka dorkar:

| Metric | Definition | Typical Units | Highway Analogy | Key Rule |
|---|---|---|---|---|
| **Latency** | Ekta single operation shuru theke shesh porjonto somoy | `ns`, `us`, `ms`, `s` | Ekta garir trip duration | Lower is better |
| **Response Time** | Client er perspective e total time (`Queue Wait + Service Time + Network`) | `ms`, `s` | Toll line e wait + drive time | Client always feels this, not pure service time |
| **Throughput** | Unit time e successfully completed work er poriman | `QPS`, `RPS`, `TPS`, `MB/s` | Ghontay toll par howa gari | Actual achieved rate; higher is better |
| **Bandwidth** | Network ba storage channel er theoretical max transfer rate | `Mbps`, `Gbps`, `GB/s` | Highway er max lane capacity | Hard ceiling; `Throughput <= Bandwidth` |

**Service Time vs Response Time:** Onek engineer application code er bhitore timer lagiye bole "amar API latency 8ms." Kintu request ta jodi Nginx queue ba thread pool e 250ms boshe thake, user feel korbe **258ms**. Tai performance measure korte hoy client er kachakachi (load balancer ba client SDK theke) — jekhane queueing time included thake.

**Latency ar Throughput er relationship:** Era same jinish na, borong onek somoy **inverse trade-off** e thake:

- **Batching increases throughput, hurts latency:** Dhorun apni Kafka producer e protiti event immediately pathanor bodole `linger.ms = 20` set kore 500 ta event ekshathe compress kore pathalen. Throughput 10x bere jabe (network syscall ar header overhead kome), kintu prothom event tar latency 20ms bere gelo.
- **Parallelism increases throughput, leaves latency unchanged:** 1 ta server jodi 50ms e 1 ta request process kore (20 RPS), tahole 10 ta server dile throughput hobe 200 RPS — kintu ekta single request er latency ekhono 50ms-i thakbe.

### 3.2 Latency Numbers Every Engineer Should Know

System design e intuition build korar shobcheye bhalo upay holo hardware er speed hierarchy mukhosto rakha. Jeff Dean ar Peter Norvig er classic table ta 2025+ modern hardware (DDR5 RAM, NVMe SSD, 10–25GbE datacenter network) er jonno update kore dewa holo. Real scale bujhar jonno last column e `1 ns = 1 second` hisebe human analogy dewa ache:

| Operation | Modern Latency (2025+) | Relative Scale (`1 ns = 1 s`) | Design Implication |
|---|---|---|---|
| L1 CPU cache reference | `~1 ns` | 1 second | CPU register er pashei; practically free |
| Branch mispredict | `~3–5 ns` | 4 seconds | Tight hot-loop e data-oriented layout matter kore |
| L2 CPU cache reference | `~4–7 ns` | 5 seconds | Still tiny; cache-friendly data structure fast |
| Uncontended mutex lock/unlock | `~15–25 ns` | 20 seconds | Cheap, kintu contention hole microseconds e jay |
| Main memory (RAM) reference | `~100 ns` | 1.7 minutes | L1 theke 100x slow, kintu network theke 5,000x fast |
| Compress 1 KB with LZ4 / Snappy | `~1–2 us` | 25 minutes | Network call er cheye compression onek sosta |
| Send 2 KB over 10 Gbps LAN | `~10–20 us` | 4 hours | Modern cloud VPC network khub fast |
| Random 4 KB read from NVMe SSD | `~20–100 us` | 14 hours | Old HDD theke 100x faster; index lookup cheap |
| Sequential 1 MB read from RAM | `~50–100 us` | 20 hours | In-memory scan extremely fast |
| Round trip within same AZ / datacenter | `~0.5 ms` (`500 us`) | 6 days | Same-AZ Redis call ~0.5–1ms lagbe |
| Sequential 1 MB read from NVMe SSD | `~0.2–0.5 ms` | 4 days | Sequential I/O (WAL, Kafka log) flies on SSD |
| Cross-AZ round trip (same region) | `~1–2 ms` | 2 weeks | Sync replication across AZ adds 1–2ms per write |
| Legacy HDD random seek | `~5–10 ms` | 3 months | Avoid random I/O on spinning disks |
| Cross-continent RTT (Singapore ↔ Frankfurt) | `~150–180 ms` | 5 years | Speed of light in fiber; cannot be coded away |
| Cross-continent TCP + TLS 1.3 handshake | `~300–360 ms` | 10 years | Connection reuse ar CDN/Edge mandatory |

**Ei table theke 3 ta golden rule:**

1. **Network hop holo asli enemy:** RAM access (`100 ns`) er cheye same-AZ network RTT (`500,000 ns`) prai **5,000x slow**. Tai ekta page render korte 50 ta sequential SQL query (N+1 problem) kora mane 50 ta network round-trip — shudhu network ei 25–50ms noshto.
2. **Speed of light cheat kora jay na:** Fiber optic e alor goti vacuum er ~67% (`~200 km/ms`). Singapore theke US East (~15,000 km) ekta packet giye firte physics onujayi minimum ~150ms lagbei. Eita komanor ekmatro upay data user er kache ana — [CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge) ar multi-region read replicas.
3. **Compression beats network:** 1 KB compress korte `~1.5 us` lage, kintu same-AZ network e pathate `~500 us` ar mobile 4G te `~40 ms` lage. Tai payload compress kora (gzip, Brotli, zstd) prai shob somoy latency komay.

### 3.3 Percentiles (p50, p95, p99, p999) & Why Averages Lie

Percentile mane khub simple: shob request er latency chhoto theke boro sajale, `pX` holo shei value jar niche `X%` request shesh hoyeche.

- **p50 (Median):** Ordhek (50%) request er latency er niche, baki ordhek er upore. "Typical user" er baseline.
- **p95:** 95% request er cheye fast; shobcheye slow 5% (protiti 20 ta request e 1 ta) er cheye slow.
- **p99:** 99% request er cheye fast; shobcheye slow 1% (protiti 100 te 1 ta) er cheye slow. Industry standard SLO target.
- **p99.9 (p999):** Protiti 1,000 request e 1 ta slow outlier. High-scale systems (payment, search, trading) e critical.

**Keno average (mean) dangerous?**

1. **Real latency multimodal ebong right-skewed:** Normal bell curve na! Real production e apnar latency distribution e multiple peak thake — cache hit er peak 5ms e, cache miss + DB query er peak 60ms e, ar cold start / GC pause / TCP retransmit er long tail 800ms–3,000ms e. Mean ei peak gulor majhkhaner khali jaygay pore, ja ekjon user er experience o reflect kore na.
2. **Power users hit the tail most often:** Je user din e 1 bar app khole tar p99 hit korar chance 1%. Kintu apnar shobcheye valuable enterprise customer ba active shopper jodi ek session e 100 ta request kore, tar at least ekbar p99 latency face korar chance `1 - 0.99^100 = 63.4%`! Mane apnar best customer ra-i shobcheye baje experience pacche.
3. **Percentiles are NOT additive or averageable:** Dhorun apnar 10 ta API pod ache. 9 ta pod er `p99 = 40ms`, ar 1 ta degraded pod er `p99 = 2,000ms`. Apni jodi dashboard e `avg(p99)` lekhen, dekhabe `(9 * 40 + 2000) / 10 = 236ms` — ja completely bhul! Shothik poddhoti holo raw **histogram bucket** gulo shob pod theke sum kore tarpor percentile ber kora (Section 4.2 e PromQL example dekhun).

### 3.4 Tail Latency Amplification Under Fan-Out

Modern microservice architecture e ekta user request rarely ekta server e shesh hoy. Ekta home page ba search result render korte gateway hoyto 10, 20, ba 100 ta downstream leaf service ke parallel call (fan-out) kore.

Jeff Dean ar Luiz Andre Barroso tader iconic Google paper *"The Tail at Scale"* e dekhiechen: protiti leaf service independent hole ebong protiti service er slow howar probability `p` hole (dhorun `p = 0.01`, mane 99% fast ar 1% slow), `N` ta service fan-out korle **overall request slow howar probability**:

```text
P(at least 1 slow branch) = 1 - (1 - p)^N
```

Number gulo dekhle chokh kopale uthbe (jokhon protiti single service er `p99 = 1%` slow):

| Fan-Out Count (`N`) | Probability ALL `N` Are Fast (`0.99^N`) | Probability User Gets Slow Response | Real-World Meaning |
|---|---|---|---|
| `N = 1` | `99.0%` | `1.0%` | 1 in 100 users slow |
| `N = 5` | `95.1%` | `4.9%` | ~1 in 20 users slow |
| `N = 10` | `90.4%` | `9.6%` | ~1 in 10 users slow |
| `N = 25` | `77.8%` | `22.2%` | Over 1 in 5 users slow |
| `N = 50` | `60.5%` | `39.5%` | ~4 in 10 users slow |
| `N = 100` | `36.6%` | `63.4%` | Nearly 2 in 3 users slow! |

Eita-i **tail latency amplification**. Protiti team bolche "amar service er p99 50ms, amar SLO green!" — kintu 50 ta service fan-out korle user er **p60** latency-i 50ms cross kore jacche!

```mermaid
sequenceDiagram
  participant Client as Client
  participant GW as API Gateway
  participant S1 as User Service
  participant S2 as Feed Service
  participant S3 as Ads Service
  Client->>GW: GET /home
  par Parallel Fan-Out
    GW->>S1: Fetch profile
    GW->>S2: Fetch timeline
    GW->>S3: Fetch ads
  end
  S1-->>GW: 200 OK (14ms)
  S2-->>GW: 200 OK (22ms)
  Note over S3: Minor GC pause + disk flush (310ms)
  S3-->>GW: 200 OK (310ms)
  GW-->>Client: 200 OK (Total 318ms - blocked by S3)
```

**Tail latency komanor 4 ta battle-tested technique:**

1. **Hedged Requests (Backup Requests):** Idempotent read request er khetre, primary replica theke `p95` somoyer moddhe (dhorun 25ms) reply na ashle second replica te same request pathan. Je age reply dey tar result nin, onno ta cancel korun. Shudhu **5% extra traffic** khoroch korei `p99.9` latency 50%–90% komano jay! (Critical warning: non-idempotent write e kokhono blind hedging korben na.)
2. **Tied Requests:** Hedging er advanced version — dui replica ke ekshathe request pathano hoy onno replica er ID shoho. Ekjon processing shuru korlei onnojon ke message diye tar queue theke request drop kore dey, jate duplicate work na hoy.
3. **Graceful Degradation & Partial Results:** `Ads Service` ba `Recommendations` jodi 80ms budget er moddhe reply na dey, puro page block na kore shei widget skip kore ba cached fallback diye page return korun ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).
4. **Reduce Fan-Out Depth:** 40 ta chhoto chatty RPC er bodole read-optimized materialized view, BFF aggregation, ba [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) diye hop koman.

### 3.5 Little's Law (`L = lambda * W`)

Queueing theory er shobcheye powerful ar universal formula holo **Little's Law**:

```text
L = lambda * W
```

Ekhane:

- **`L` (Concurrency / In-Flight Work):** System er bhitore ekta nirdishto muhurte gor-porsha koyta request active ache (queue + processing milie).
- **`lambda` (Throughput / Arrival Rate):** Stable state e per second koyta request ashche ebong complete hocche (`req/sec`).
- **`W` (Average Response Time / Latency):** Ekta request system e dhoka theke ber howa porjonto gor somoy (`seconds`).

Ei formula ta kono specific probability distribution er upor nirbhor kore na — arrival bursty hok ba smooth, database hok ba coffee shop, jekono stable system e `L = lambda * W` 100% shotti!

**Worked Example 1 — Worker / Connection Pool Sizing:**
Dhorun apnar payment service peak e `lambda = 1,500 req/s` handle korbe, ar average response time `W = 40ms` (`0.04 s`). Tahole ekshathe koto gulo concurrent request in-flight thakbe?

```text
L = 1,500 req/s * 0.04 s = 60 concurrent requests
```

Mane apnar thread pool ba worker concurrency minimum 60+ (plus burst headroom, say 100–120) hote hobe.

**Worked Example 2 — The Concurrency Death Spiral:**
Dhorun apnar PostgreSQL connection pool fixed `L_max = 100` connections ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

- Normal state: query latency `W = 10ms` (`0.01 s`). Max throughput `lambda = L / W = 100 / 0.01 = 10,000 QPS`.
- Incident state: Ekta unindexed migration ba table lock er karone query latency `W` bere `250ms` (`0.25 s`) holo.
- Ekhon same 100-connection pool diye max throughput: `lambda = 100 / 0.25 = 400 QPS` — **25x throughput collapse!**
- Incoming traffic jodi 2,000 QPS hoy, tahole protiti second e 1,600 ta notun request queue te joma hobe. `L` unboundedly barte thakbe, memory fill hobe, ar latency second theke minute e chole jabe.

**Lesson:** Latency bere gele fixed-concurrency system e throughput automatically dhosh name. Tai latency optimization ar throughput capacity planning alada jinish na — Little's Law tader ek shuthay bedhe rakhe ([Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)).

### 3.6 Queueing Basics & The Utilization vs Latency Curve

On-call engineer ra prai bole: *"CPU 70% chilo, sob thik chilo; traffic matro 20% barlo ar latency 15x jump korlo!"* Ei "hockey stick" behavior ta random magic na — eta basic queueing math.

Simplest model holo **M/M/1 Queue** (random Poisson arrivals at rate `lambda`, exponential service rate `mu`, 1 server):

- **Mean service time:** `S = 1 / mu`
- **Utilization:** `rho = lambda / mu` (must satisfy `0 <= rho < 1`; jodi `rho >= 1` hoy, queue infinitely barte thake)
- **Expected total response time:**

```text
W = S / (1 - rho)
Queue wait time: Wq = W - S = S * (rho / (1 - rho))
```

Dhorun ekta request process korte base service time `S = 10ms`. Utilization barle response time kivabe change hoy dekhun:

| Utilization (`rho`) | `1 - rho` | Queue Wait (`Wq`) | Total Response Time (`W`) | Slowdown Multiplier | Operating Zone |
|---|---|---|---|---|---|
| `20%` (`0.20`) | `0.80` | `2.5 ms` | `12.5 ms` | `1.25x` | Under-utilized (cost heavy) |
| `50%` (`0.50`) | `0.50` | `10.0 ms` | `20.0 ms` | `2.0x` | Comfortable sweet spot |
| `70%` (`0.70`) | `0.30` | `23.3 ms` | `33.3 ms` | `3.3x` | Knee of the curve begins |
| `80%` (`0.80`) | `0.20` | `40.0 ms` | `50.0 ms` | `5.0x` | Warning zone for latency SLO |
| `90%` (`0.90`) | `0.10` | `90.0 ms` | `100.0 ms` | `10.0x` | Danger zone (p99 explodes) |
| `95%` (`0.95`) | `0.05` | `190.0 ms` | `200.0 ms` | `20.0x` | Near-collapse |
| `99%` (`0.99`) | `0.01` | `990.0 ms` | `1,000.0 ms` | `100.0x` | Outage / timeout storm |

**3 ta critical queueing insight ja protiti senior engineer er jana uchit:**

1. **Variance makes queues much worse (Kingman's Formula):** Real traffic smooth na — bursty. Service time o uniform na (cache hit 2ms, DB miss 80ms). Arrival ar service variance jotota beshi, queue wait `Wq` toto beshi bare — even at 60% utilization!
2. **One shared queue beats many isolated queues (M/M/c vs c × M/M/1):** Bank e 4 ta counter er jonno 4 ta alada line thakle apnar samner loker 20 minute lagle apni atke thakben, jodio pasher counter khali! Kintu ekta single shared line theke 4 ta counter feed korle average ar tail wait time drastically kome. Load balancing e **Least Connections** ba **Power of Two Choices (P2C)** ei karonei naive Round Robin theke better tail latency dey ([Load Balancing](/track-02-networking/06-load-balancing)).
3. **Unbounded queues destroy systems:** Queue jodi infinite hoy, overload er somoy protiti request 30 second wait kore client timeout howar por process hoy — mane server 100% CPU khoroch korche *expired* request er jonno ("goodput = 0"). Solution: **bounded queue + fast load shedding (HTTP 503)**, jate system healthy traffic serve korte pare ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

## 4. Practical Examples (Code / SQL / Config)

<AvailabilityTailCalculator />

### 4.1 Hedged Reads with Strict Cancellation in TypeScript (Node.js 20+)

Tail latency amplification atkanor ekta classic production pattern holo **hedged requests** (idempotent read er jonno). Nicher TypeScript code ta prothom replica te call kore; jodi `HEDGE_DELAY_MS` (e.g., p95 = 30ms) er moddhe response na ashe, second replica te backup request pathay, je age respond kore tar data ney, ar losing request ke `AbortController` diye cancel kore dey.

```ts
// hedged-fetch.ts — Idempotent read hedging to cut p99/p999 tail latency.
// Run with Node.js 20+ (native fetch & AbortSignal.timeout).

const HEDGE_DELAY_MS = 30; // Trigger backup request if primary exceeds p95 threshold
const TOTAL_DEADLINE_MS = 250; // Hard end-to-end budget to protect caller SLO

interface HedgeResult<T> {
  data: T;
  servedBy: string;
  usedHedge: boolean;
  elapsedMs: number;
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Upstream ${url} failed with HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function hedgedGet<T>(
  primaryUrl: string,
  secondaryUrl: string,
): Promise<HedgeResult<T>> {
  const start = performance.now();
  const primaryAbort = new AbortController();
  const secondaryAbort = new AbortController();
  const deadlineTimer = setTimeout(() => {
    primaryAbort.abort(new Error('Request deadline exceeded'));
    secondaryAbort.abort(new Error('Request deadline exceeded'));
  }, TOTAL_DEADLINE_MS);

  let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
  let hedgeFired = false;

  try {
    // Launch primary request immediately
    const primaryPromise = fetchJson<T>(primaryUrl, primaryAbort.signal).then((data) => ({
      data,
      servedBy: primaryUrl,
      winner: 'primary' as const,
    }));

    // Launch secondary request only if primary is still slow after HEDGE_DELAY_MS
    const secondaryPromise = new Promise<{ data: T; servedBy: string; winner: 'secondary' }>(
      (resolve, reject) => {
        hedgeTimer = setTimeout(() => {
          hedgeFired = true;
          fetchJson<T>(secondaryUrl, secondaryAbort.signal)
            .then((data) => resolve({ data, servedBy: secondaryUrl, winner: 'secondary' }))
            .catch(reject);
        }, HEDGE_DELAY_MS);
      },
    );

    // Promise.any succeeds as soon as the FIRST healthy replica responds
    const result = await Promise.any([primaryPromise, secondaryPromise]);

    // Cancel the slower in-flight request to avoid wasting downstream resources
    if (result.winner === 'primary') {
      secondaryAbort.abort();
    } else {
      primaryAbort.abort();
    }

    return {
      data: result.data,
      servedBy: result.servedBy,
      usedHedge: hedgeFired,
      elapsedMs: Math.round(performance.now() - start),
    };
  } finally {
    clearTimeout(deadlineTimer);
    if (hedgeTimer) clearTimeout(hedgeTimer);
  }
}
```

Ekhane 3 ta production detail lokkho korun: (1) `Promise.any` use kora hoyeche `Promise.race` er bodole, jate primary fast error (500) dileo secondary theke healthy answer pawa jay; (2) winner resolve howar sathe sathei `abort()` call kore loser cancel kora hoyeche, jate downstream CPU/socket waste na hoy; (3) `TOTAL_DEADLINE_MS` ensure kore slow outage e caller indefinitely hang na kore.

### 4.2 Accurate Cluster-Wide Percentiles & Little's Law in Prometheus (PromQL)

Production e onek team bhul kore pod-level percentile average kore. Nicher Prometheus recording rules ar PromQL queries dekhaiche kivabe histogram buckets aggregate kore accurate `p50`/`p95`/`p99` ber korte hoy, ebong Little's Law (`L = lambda * W`) diye live concurrency track korte hoy.

```yaml
# prometheus-performance-rules.yml — Accurate percentile aggregation & queueing telemetry
groups:
  - name: api_performance_sli
    interval: 15s
    rules:
      # 1. Throughput (lambda): total requests per second across all pods
      - record: api:http_requests:rate5m
        expr: sum(rate(http_request_duration_seconds_count{service="checkout"}[5m]))

      # 2. Correct cluster-wide p50, p95, p99 from raw histogram buckets
      # NEVER do avg(p99_per_pod) — always sum buckets by `le` first!
      - record: api:http_request_duration_seconds:p50
        expr: >
          histogram_quantile(
            0.50,
            sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout"}[5m]))
          )

      - record: api:http_request_duration_seconds:p95
        expr: >
          histogram_quantile(
            0.95,
            sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout"}[5m]))
          )

      - record: api:http_request_duration_seconds:p99
        expr: >
          histogram_quantile(
            0.99,
            sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout"}[5m]))
          )

      # 3. Mean latency (W) = total duration sum / total count
      - record: api:http_request_duration_seconds:mean5m
        expr: >
          sum(rate(http_request_duration_seconds_sum{service="checkout"}[5m]))
          /
          sum(rate(http_request_duration_seconds_count{service="checkout"}[5m]))

      # 4. Little's Law Concurrency Estimate (L = lambda * W)
      # Sudden spikes in L warn of queue buildup before OOM or timeout storms hit.
      - record: api:http_inflight_estimated:littles_law
        expr: >
          api:http_requests:rate5m * api:http_request_duration_seconds:mean5m
```

Ei recording rule gulo use korle apnar Grafana dashboard fast load hobe ebong cluster er 50 ta pod er moddhe 1 ta degraded holeo `api:http_request_duration_seconds:p99` sheta sathe sathei dhorbe. Ar `api:http_inflight_estimated:littles_law` graph ta apnar configured connection pool limit er kache ashte thaklei apni alert paben.

### 4.3 Bounded Queue & Load Shedding Middleware in Go (1.22+)

Queueing theory amader shekhay: utilization 90%+ e giye queue unbounded hole p99 collapse kore. Nicher Go HTTP middleware ta **concurrency cap + bounded queue timeout** enforce kore — limit exceed korle immediately `503 Service Unavailable` return kore jate healthy request gulor p99 protected thake.

```go
// concurrency_limiter.go — Bounded concurrency & fast load shedding to protect p99 latency.
package middleware

import (
	"context"
	"net/http"
	"time"
)

const (
	// MaxInFlight caps L in Little's Law (L = lambda * W) based on worker capacity.
	MaxInFlight = 100
	// MaxQueueWait caps Wq so requests fail fast instead of sitting in an unbounded queue.
	MaxQueueWait = 25 * time.Millisecond
)

type ConcurrencyLimiter struct {
	sem chan struct{}
}

func NewConcurrencyLimiter(maxInFlight int) *ConcurrencyLimiter {
	if maxInFlight <= 0 {
		maxInFlight = MaxInFlight
	}
	return &ConcurrencyLimiter{
		sem: make(chan struct{}, maxInFlight),
	}
}

func (l *ConcurrencyLimiter) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		queueCtx, cancel := context.WithTimeout(r.Context(), MaxQueueWait)
		defer cancel()

		// Try to acquire a concurrency slot within MaxQueueWait
		select {
		case l.sem <- struct{}{}:
			defer func() { <-l.sem }()
			next.ServeHTTP(w, r)
		case <-queueCtx.Done():
			// Shed excess load early instead of letting queueing delay ruin p99 for all users
			w.Header().Set("Retry-After", "1")
			http.Error(w, "service overloaded, please retry shortly", http.StatusServiceUnavailable)
		}
	})
}
```

Ei pattern ta dekhte chhoto, kintu high-traffic Go backend e life-saver. `MaxInFlight = 100` ar `MaxQueueWait = 25ms` set korar mane holo: kono request kokhonoi 25ms er beshi queue te boshe thakbe na. Excess traffic 503 peye fast fail korbe, ar baki 100 ta in-flight request 40ms er bhitore cleanly finish hobe — puro cluster hang howar bodole gracefully degrade korbe.

## 5. System Designer's Trade-offs

Performance optimization kokhonoi "free" na — ekta metric improve korte gele prai onno ekta metric (cost, freshness, throughput, ba complexity) e compromise korte hoy.

| Optimization Lever | Primary Win | Primary Cost / Trade-off | Best Fit Workload | Avoid When |
|---|---|---|---|---|
| **Hedged Requests** | Cuts p99 / p99.9 by 50%–90% | +5%–10% extra backend load; cancellation complexity | Idempotent reads (search, catalog, cache) | Non-idempotent writes (payments, ledger) |
| **Request Batching** | 5x–20x higher throughput; lower CPU/network | Higher p50/p99 latency (wait window) | Analytics ingestion, Kafka logs, billing | Interactive UI clicks, real-time gaming |
| **Lower Utilization Target (50–60%)** | Predictable p99; absorbs bursts cleanly | 30%–50% higher compute spend | User-facing APIs with strict latency SLOs | Offline batch jobs where completion time is flexible |
| **Bounded Queue + Load Shedding** | Protects p99 for accepted traffic; prevents OOM | Rejects burst traffic with 429/503 | Latency-sensitive APIs, checkout, auth | Async durable queues (SQS/Kafka) where buffering is desired |
| **Precomputation / Caching** | Sub-millisecond reads (`< 5ms`) | Stale data risk, invalidation bugs, write amplification | Read-heavy feeds, product pages, configs | High-write, strict real-time consistency data |
| **Reduce Fan-Out (Denormalize)** | Eliminates tail amplification across services | Data duplication, schema coupling across teams | High-traffic aggregate pages (homepage, feed) | Rapidly evolving domains with low traffic |

### When to use aggressive tail-latency optimizations (hedging, low utilization, strict SLAs)

- Apnar service user-facing critical path e ache (checkout, search, login, feed load) jekhane protiti 100ms delay conversion ba retention komay.
- Request flow te deep fan-out (`N >= 10` downstream calls) ache, jekhane 1% leaf slowdown 10%–40% user ke hit korche.
- Explicit latency SLO commit kora ache (e.g., `p99 < 150ms`) ar violation korle financial penalty ba customer churn hoy ([SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)).

### When NOT to use them

- **Offline batch ba async background jobs:** Report generation, email campaign, nightly ETL — ekhane throughput ar cost efficiency matter kore, p99 latency na. Server 85%–90% utilization e chalano ekdom thik ache.
- **Early-stage low-traffic product:** 50 RPS er service e hedging ar complex adaptive concurrency limiter lagano premature optimization; ekta missing DB index fix korlei 10x bhalo result paben.
- **Non-idempotent write endpoints:** Duplicate payment ba double booking er risk thakle hedging kokhonoi use korben na.

### Pros

- Tail latency engineering (p99 focus + queueing caps) system ke traffic spike e predictable ar resilient rakhe.
- Little's Law ar hardware latency numbers diye code lekhar agei capacity ar bottleneck accurately estimate kora jay.
- Power user der experience dramatic bhabe improve hoy, ja direct business revenue protect kore.

### Cons

- **Infrastructure cost:** 60% utilization target mane 90% er tulonay 1.5x beshi server bill.
- **Operational complexity:** Hedged requests, histogram bucket tuning, adaptive concurrency limit — egulo misconfigure korle retry storm ba cascading failure trigger korte pare.
- **Diminishing returns:** p99 500ms theke 100ms e ana easy win; 20ms theke 5ms e ante engineering effort 10x bere jay.

### Alternatives

- **Asynchronous decoupling:** Slow non-critical kaaj (invoice PDF, analytics, webhook) synchronous request path theke ber kore message queue te pathiye din ([Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)).
- **Vertical optimization first:** Architecture change korar age profiler chaliye N+1 query, missing index, ba lock contention fix korun ([Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging)).
- **Edge caching & stale-while-revalidate:** Origin ke optimize korar cheye static ba semi-static response CDN edge theke serve korle network RTT-i gayeb hoye jay.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Pod-level percentile average kora (`avg(p99)`).**
  *Symptom:* Dashboard dekhaiche cluster p99 = 140ms, kintu ekta availability zone er user ra 2.5 second timeout khacche.
  *Root cause:* 19 ta healthy pod er 40ms ar 1 ta broken pod er 2,000ms average kore dashboard problem ta hide kore feleche.
  *Fix:* Shob pod theke raw Prometheus histogram buckets `sum by (le)` kore tarpor `histogram_quantile(0.99, ...)` calculate korun, ba OpenTelemetry exponential histograms use korun.

- **Load test e Coordinated Omission bug.**
  *Symptom:* Staging load test bollo 5,000 RPS e p99 = 30ms; production e 3,000 RPS ei p99 1.8 second e jump korlo.
  *Root cause:* Closed-loop load generator (100 virtual users running in a loop) ekta slow response er jonno wait kore porer request pathay — tai slow pause er somoy je request gulo queue te boshe thakar kotha chilo, shegulo generate-i hoy nai!
  *Fix:* Open-loop arrival-rate load testing use korun (k6 `constant-arrival-rate` executor ba `wrk2`) jekhane backend slow holeo fixed rate e notun request ashte thake ([Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing)).

- **Cost bachate latency-critical service 85%–95% utilization e chalano.**
  *Symptom:* Shara din system smooth chilo; marketing email pathanor por traffic matro 15% barlo, ar p99 latency 12x jump kore cascading timeout shuru holo.
  *Root cause:* M/M/1 curve er hockey-stick knee (`rho -> 1`) e queue wait time `S / (1 - rho)` asymptotically infinity er dike jay.
  *Fix:* Latency-sensitive service er autoscaling trigger 55%–65% CPU/concurrency te set korun, jate sudden burst absorb korar headroom thake.

- **Unbounded queue + blind retry storm.**
  *Symptom:* Database 8 second er jonno slow holo, kintu puro API fleet OOM crash kore 20 minute down thaklo.
  *Root cause:* `L = lambda * W` onujayi latency 10x baray in-flight requests 10x barlo; tar upor client gulo timeout kheye immediately 3x retry koray `lambda` aro 3x bere gelo — queue infinitely grow kore RAM shesh kore dilo.
  *Fix:* Protiti queue ar thread pool bounded rakhun, fast load shedding (503) implement korun, ebong client retry te exponential backoff with jitter + retry budget enforce korun ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).

- **Coarse histogram buckets diye fake percentile dekha.**
  *Symptom:* Grafana bolche API p99 fixed `500ms`, jodio actual latency 110ms theke 480ms er moddhe fluctuate korche.
  *Root cause:* Histogram bucket boundary chilo `[0.1, 0.5, 1.0]`; `histogram_quantile` 100ms–500ms er wide bucket e linear interpolation kore misleading number diyeche.
  *Fix:* Apnar SLO target er ashpashe fine-grained bucket boundary define korun (e.g., `0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.5`) othoba Prometheus native histograms enable korun.

- **Fan-out er moddhe non-critical dependency te strict timeout na dewa.**
  *Symptom:* Checkout page er "Recommended Items" microservice down, ar tai customer ra payment complete korte parchena.
  *Root cause:* Aggregator service shob fan-out call er jonno same 30s default timeout rekheche ebong kono fallback nai.
  *Fix:* Protiti downstream call er jonno explicit latency budget set korun (e.g., critical payment call 500ms, optional recommendation widget 60ms with empty-list fallback).

### 1-Minute Cheat Sheet

- **Latency** = duration of one operation (`ms`); **Throughput** = completed operations per unit time (`RPS/QPS`); **Bandwidth** = maximum theoretical capacity (`Gbps`).
- **Response Time = Network RTT + Queue Wait (`Wq`) + Service Time (`S`)** — client shob somoy response time feel kore, shudhu code execution time na.
- **Hardware hierarchy:** L1 cache `~1 ns` → RAM `~100 ns` → NVMe SSD `~50 us` → Same-AZ network `~0.5 ms` → Cross-AZ `~1–2 ms` → Cross-continent `~150 ms`. Network hop ar speed of light holo boro bottleneck.
- **Averages lie:** Latency distributions are skewed and multimodal; track **p50, p95, p99, p999** — ar kokhono pod-level percentiles average korben na (`sum` histogram buckets first).
- **Tail latency amplification:** `N` ta independent fan-out call e protiti service 1% slow hole overall slow chance `1 - 0.99^N` (`N = 50` e ~40% user slow!).
- **Cut tail latency** with **hedged requests** (idempotent reads only), strict per-hop deadlines, graceful degradation, ar shallower fan-out.
- **Little's Law (`L = lambda * W`):** Concurrency = Throughput × Latency. Fixed connection pool (`L`) e latency (`W`) 10x barle throughput (`lambda`) automatically 10x drop kore.
- **Queueing hockey-stick curve (`W = S / (1 - rho)`):** Utilization 70%–75% er upore uthle latency exponentially explode kore; latency-sensitive service 55%–65% target e scale korun.
- **Shared queue > isolated queues:** Ekta shared worker pool (ba Least Connections LB) multiple isolated queue er cheye onek bhalo tail latency dey.
- **Load shedding beats infinite queues:** Unbounded queue overload e memory crash ar zero goodput ane; bounded queue + fast `503` healthy traffic bachay.
