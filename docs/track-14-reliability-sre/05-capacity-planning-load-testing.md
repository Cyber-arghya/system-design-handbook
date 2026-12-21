---
title: "Capacity Planning & Load Testing"
description: "Forecast demand, plan N+1/N+2 headroom, run k6 load, stress, soak, and spike tests, locate the knee of the curve, and design safe autoscaling policies."
---

# Capacity Planning & Load Testing

> Traffic 5x hobar agei kivabe bujhben apnar system kothay bhangbe, koto extra capacity rakha dorkar, ar k6 diye realistic load test chalaye bottleneck khuje ber korben — ei module e shetai deep-dive korbo.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) · [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout service normal dine 800 RPS handle kore ebong p99 latency thake 140ms. Marketing team declare korlo Eid flash sale e raat 12:00 tay 5x traffic ashbe — mane 4,000 RPS. Apni bollen, "Problem nai, Kubernetes HPA lagano ache, scale hoye jabe!" Raat 12:00:05 e traffic hit korlo. 12:00:18 er moddhei p99 latency 140ms theke 9.4 seconds e jump korlo, checkout API `503 Service Unavailable` ferot dite laglo, ar HPA jokhon notun pods spin up korlo 2 minute pore, tokhon PostgreSQL connection pool already exhausted ebong retry storm puro cluster ke down kore diyeche.

Simple ekta bridge er analogy bhabun: civil engineer bridge bananor age estimate kore daily koto ton truck cholbe (**demand forecasting**), extra structural margin rakhe jate ekta pillar damage holeo bridge na bhange (**N+1/N+2 headroom**), ebong open korar age heavy truck diye stress test kore dekhe kothay deflection shuru hoy (**knee of the curve**). Software engineering e onekei ei tin-ta step skip kore "autoscaler dekhbe" bole hope kore — ar hope kono reliability strategy na.

Capacity planning ar load testing chara tinti jinish bhange:

1. **Silent Latency Cliffs:** System 65% CPU te smooth chole, kintu 75% cross korlei queueing delay exponential hoye p99 10x jump kore. Age test na korle ei cliff kothay ache jante parben na.
2. **Hidden Downstream Bottlenecks:** App pods 10x scale korleo jodi Redis single thread, NAT Gateway port ceiling, ba PostgreSQL `max_connections` 2,000 RPS e choke kore, extra compute kine labh nei.
3. **Blind Over-Provisioning vs Outages:** Quantitative model na thakle team hoy 3x besi cloud bill dey, noyto peak sale er din revenue haray.

Stripe payment gateways, Netflix control planes, Amazon flash sales, ar ride-sharing dispatch engines prottek quarter e structured capacity reviews chalay ebong automated load tests run kore. Capacity planning holo apnar [SLO & Error Budget](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) protect korar engineering discipline.

## 2. Architecture & Visual Diagram

Modern capacity engineering ekta **closed-loop feedback system** — business forecast, distributed load generation, telemetry analysis, ar autoscaling validation continuously eksathe kaj kore.

```mermaid
flowchart LR
    Forecast["Business Forecast (Organic + Events)"] --> Model["Capacity Model (Headroom + N+1/N+2)"]
    Model --> Provision["Cluster Provisioning & HPA/KEDA"]
    Provision --> Target["System Under Test (API, Cache, DB)"]
    K6["Distributed k6 Runners (Open Model)"] -->|"Load / Stress / Soak / Spike"| Target
    Target --> Telemetry["Prometheus RED/USE + Profiling"]
    Telemetry --> Knee["Knee-of-Curve Analysis (p99 vs RPS)"]
    Knee -->|"Bottleneck Found / Tune Limits"| Model
    Knee -->|"SLO Verified"| SignOff["Production Launch Sign-Off"]
```

Diagram flow walkthrough:

1. **Forecast to Capacity Model:** Business metrics (DAU, orders/min, campaign spikes) translate hoy technical units e — RPS, IOPS, bandwidth, memory, ebong N+1/N+2 headroom.
2. **Provisioning & Policies:** Ei model theke baseline pods, DB connection pool size, cache RAM, ar HPA/KEDA policies configure hoy.
3. **Isolated Load Generation:** External distributed k6 runners target cluster er baire theke open-model traffic pathay, jate generator er CPU/network contention test distort na kore.
4. **Telemetry & Feedback Loop:** Prometheus RED/USE metrics ar profiling diye knee of the curve identify kore bottleneck fix kora hoy, jotokkhon na target peak plus failure headroom clean SLO pass kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Demand Forecasting: Business Metrics to System Load

Demand forecasting dui bhage bibhokto:

- **Organic Demand:** Normal week-over-week growth, diurnal curves (raat 3 tay low, shondha 8 tay peak), ar seasonality (salary week, winter sales). Last 6–12 months er time-series data te linear regression ba Holt-Winters seasonal modeling chalaye eta ber kora hoy.
- **Inorganic (Event-Driven) Demand:** Flash sales, World Cup finals, marketing push notifications, ba boro enterprise onboarding. Historical curves eta predict kore na — tai product ar marketing er shathe monthly capacity intake sync dorkar.

Forecast ke actionable korte **Business-to-Resource Translation** korun. Example (food delivery app):

1. Marketing forecast: Friday peak e `15,000 orders/min` (`250 orders/sec`).
2. Fan-out mapping: Protita order trigger kore `12` menu reads, `3` cart mutations, `1` checkout write, `2` payment webhooks, ar `4` tracking polls = `22` backend requests.
3. Aggregate load: `250 x 22 = 5,500 RPS` (`4,500 read`, `1,000 write`).
4. Measured unit capacity: Benchmark e ekta app pod (2 vCPU, 4 GB RAM) 60% CPU te `350 RPS` handle kore. Baseline minimum `N = ceil(5,500 / 350) = 16 pods`.

Quick sizing conversions er jonno [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) dekhun.

### 3.2 Headroom and N+1 / N+2 Planning

`16 pods` holo zero-margin minimum (`N`). Production e hardware fail kore, AZ degrade hoy, rolling deploy te pods drain hoy, ar forecast 15–20% off hote pare. Tai amra **Headroom** ar **N+1 / N+2 Redundancy** jog kori:

- **Utilization Ceiling:** Stateless CPU-bound services ke peak e **60%–70%** er niche rakha standard, karon tar upore queueing delay sharp jump kore.
- **N+1 Redundancy:** Cluster jodi **N** ta failure domain (nodes, AZs, regions) e peak handle kore, **N+1** mane 1 ta extra domain rakha jate 1 ta completely fail holeo baki domains full peak serve kore zero SLO breach e.
  - **3-AZ math:** 1 AZ fail korle baki `2` ta AZ ke `100%` load nite hobe — mane normal peak e protita AZ max `50%` capacity use korte parbe (`50%` overhead). `N = 16` hole 2 surviving AZs e `16` pods lagbe (`8/AZ`), tai total = `24 pods`.
  - **4-AZ math:** 1 AZ fail korle `3` ta bache, tai overhead kome `33%` hoy.
- **N+2 Redundancy:** Tier-0 systems (payments, auth, DNS) e duita simultaneous failure handle korte use hoy — e.g., **1 planned maintenance/deploy + 1 unplanned AZ outage**. Eta normally 4+ AZs ba active-active multi-region e deploy hoy ([High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery)).

Sizing formula:

```text
Required_Pods     = ceil((Peak_RPS * Growth_Buffer) / Safe_RPS_Per_Pod)
AZ_Resilient_Pods = ceil(Required_Pods * (Total_AZs / (Total_AZs - Tolerated_Failures)))
```

With `Peak_RPS = 5,500`, `Growth_Buffer = 1.2`, `Safe_RPS_Per_Pod = 350`, `Total_AZs = 3`, `Tolerated_Failures = 1`:
`Required_Pods = ceil(6,600 / 350) = 19` -> `AZ_Resilient_Pods = ceil(19 * 3 / 2) = 29` (round up to `30 pods`, `10 pods/AZ`).

### 3.3 Load vs Stress vs Soak vs Spike Tests

Char-ta distinct test type alada class er bug dhore:

| Test Type | Traffic Profile | Duration | Primary Goal | Failure Modes Uncovered |
|---|---|---|---|---|
| **Load Test** | Steady ramp to 1x expected peak | 15–60 min | Verify p95/p99 latency and error SLOs at peak | Slow SQL queries, missing indexes, bad timeouts, sizing errors |
| **Stress Test** | Stepwise ramp beyond peak (1.5x, 2x, 3x) then ramp down | 30–90 min | Locate breaking point (knee & cliff) and verify recovery | Pool exhaustion, thread starvation, OOM crashes, failed recovery |
| **Soak Test** | Sustained 70%–85% peak load continuously | 6–72 hours | Catch slow resource degradation over uptime | Memory/goroutine/FD leaks, DB connection leaks, disk fill, GC drift |
| **Spike Test** | Vertical jump (1x to 5x–10x in under 30s), short hold, drop | 5–20 min | Validate elasticity, buffering, and overload protection | Autoscaler cold-start lag, cache thundering herd, retry storms |

Ekta service Load Test pass korleo 8-hour Soak Test e dekha jete pare unbounded map er karone heap prottek ghontay 45 MB barche, ba Spike Test e [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) chara database lock up hoye jacche.

### 3.4 Finding the Knee of the Curve

Load test er shobcheye critical graph holo **Throughput (RPS) vs Latency (p99)**:

```text
Latency (p99)
  ^
  |                                          * (Cliff: timeouts, 5xx)
  |                                       *
  |                                   *  <-- Knee of the Curve (saturation)
  |                            *  *
  |   *  *  *  *  *  *  *  *
  +-------------------------------------------------> Load (RPS)
      |<-- Linear Zone -->|<-- Knee -->|<-- Thrashing Zone -->|
```

**Queueing Theory** (M/M/1 approximation) dekhaiche keno latency hothat skyrocket kore:

`Total Response Time = Service Time / (1 - Utilization)`

Dhorun pure `Service Time = 10ms`:
- `50%` utilization -> `20ms` (2x)
- `70%` utilization -> `33ms` (3.3x)
- `80%` utilization -> `50ms` (5x)
- `90%` utilization -> `100ms` (10x)
- `95%` utilization -> `200ms` (20x)
- `99%` utilization -> `1,000ms` (100x!)

70%–80% utilization e curve sharp upward bend ney — oitai **Knee of the Curve**. Tar pore **Little's Law** (`L = lambda * W`) brutal hoye othe: latency `W` barle same arrival rate `lambda` te in-flight requests `L` multiply hoy, memory/sockets/DB connections bhorti hoye throughput ulto **kome jay** (retrograde scaling).

**Knee khujar 4-step process:**

1. Step-load test chalan: 200 RPS theke prottek 3 min e +200 RPS kore baran breaking point porjonto.
2. Prottek step er last 2-min steady window theke `RPS`, `p95`, `p99`, `5xx rate` plot korun.
3. Je step e `p99` steep bend kore ba SLO (`250ms`) break kore, tar ager stable step tai **Max Safe Capacity**.
4. Same timestamp e **USE Method** (Utilization, Saturation, Errors) check korun:
   - App CPU 92% + high run-queue -> Compute bound ([Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging)).
   - App CPU 25% kintu p99 2s -> Downstream bound! Check PostgreSQL pools/locks ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)), Redis latency, ba external APIs.

### 3.5 Open-Model vs Closed-Model Load Testing & k6 Internals

- **Closed-Model (`ramping-vus`):** Fixed Virtual Users loop kore: request -> wait -> sleep -> repeat. Server slow hoye 5s nile VUs kom request pathay — load generator server ke accidentally "doya" kore traffic komiye dey. Ekei bole **Coordinated Omission**; result artificially clean dekhay.
- **Open-Model (`ramping-arrival-rate`):** Real users backend slow holeo click thamay na — fixed RPS e ashte thake. Open-model executor target RPS dhore rakhte notun VUs spawn kore (up to `maxVUs`), tai real queueing collapse accurately dhora pore.

Public APIs er jonno **always `ramping-arrival-rate` or `constant-arrival-rate`** use korun.

### 3.6 Autoscaling Policies and Their Limits

Autoscaling ekta **reactive control loop** jar built-in latency ache:

```mermaid
sequenceDiagram
    participant Traffic as Incoming Spike (5x RPS)
    participant App as Existing Pods (10 Pods)
    participant Prom as Metrics Server / Prometheus
    participant HPA as Kubernetes HPA
    participant CA as Cluster Autoscaler / Karpenter
    participant Kube as New App Pod

    Traffic->>App: T+0s: Sudden 5x spike hits
    App-->>App: T+5s: CPU 95%, p99 jumps 150ms to 3s
    Prom->>App: T+15s: Scrape collects pod metrics
    HPA->>Prom: T+30s: HPA sync evaluates target
    HPA->>CA: T+35s: Requests 25 pods (Pending)
    CA->>CA: T+45s to T+105s: Boots VM + joins cluster
    CA->>Kube: T+110s: Pulls container image (600MB)
    Kube->>Kube: T+135s: App warm-up + readiness passes
    Traffic->>Kube: T+145s: New pods serve live traffic
```

**T+0s theke T+145s (~2.5 minutes)** existing 10 ta pod eka 5x load shamlay — ei gap ei queue overflow ar retry storm outage kore dey.

**Key Autoscaling Tools & Policies:**

1. **HPA (Horizontal Pod Autoscaler):** CPU, memory, ba custom metrics (RPS/pod, active requests) e scale kore. **Asymmetric tuning mandatory:** scale-up fast (`stabilizationWindowSeconds: 0–15`), scale-down slow (`300s`, max 10%/min) jate flapping na hoy.
2. **KEDA (Event-Driven Autoscaling):** Async workers er jonno CPU baje signal — Kafka consumer lag ba SQS queue depth dekhe KEDA scale kore.
3. **Node Provisioning:** Cluster Autoscaler node boot e 2–4 min ney; **Karpenter** 45–60s e launch kore, ar **low-priority placeholder pause pods** spare warm nodes reserve rakhle new app pods 10s ei schedule hoy.

**Hard Limits of Autoscaling:**

- **Vertical Flash Spikes:** 10s e 10x traffic e reactive HPA always late. Use **Scheduled Pre-Warming** (15–30 min age `minReplicas` barano) + [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure).
- **Stateful Tiers (DBs & Caches):** App pods 30s e 5x hote pare, kintu primary PostgreSQL resize downtime ney ar read replica add korte 15–45 min lage. Pooling chara app autoscaling DB ke DDoS kore.
- **Cold Starts & Cloud Quotas:** Heavy images, slow JVM warm-up, VPC subnet IP exhaustion, ba NAT Gateway 55k connection limit scaling thamaye dey. Production cluster tuning er jonno [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) ar [Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization) dekhun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Open-Model k6 Multi-Profile Script (TypeScript)

Ei production-grade k6 script ta `TEST_PROFILE` (`load`, `stress`, `soak`, `spike`) diye open-model (`ramping-arrival-rate`) load generate kore, Zipf-like skewed keys use kore, ar strict SLO thresholds enforce kore:

```ts
import http from "k6/http";
import { check } from "k6";
import { Rate, Trend } from "k6/metrics";
import { Options, Scenario } from "k6/options";

const BASE_URL = __ENV.TARGET_URL || "https://staging-api.example.internal";
const AUTH_TOKEN = __ENV.LOAD_TEST_TOKEN || "";
const TEST_PROFILE = (__ENV.TEST_PROFILE || "stress") as "load" | "stress" | "soak" | "spike";
const REQUEST_TIMEOUT = "3s";
const P99_SLO_MS = 250;
const MAX_ERROR_RATE = 0.01; // 1% max allowed error rate

// Custom business-path metrics
const checkoutLatency = new Trend("checkout_duration_ms", true);
const serverErrorRate = new Rate("checkout_5xx_rate");

// Open-model scenarios prevent coordinated omission when target slows down
const SCENARIOS: Record<string, Record<string, Scenario>> = {
  load: {
    baseline_peak: {
      executor: "ramping-arrival-rate",
      startRate: 100,
      timeUnit: "1s",
      preAllocatedVUs: 200,
      maxVUs: 1000,
      stages: [
        { target: 800, duration: "5m" },
        { target: 800, duration: "20m" },
        { target: 0, duration: "2m" },
      ],
    },
  },
  stress: {
    find_knee: {
      executor: "ramping-arrival-rate",
      startRate: 200,
      timeUnit: "1s",
      preAllocatedVUs: 400,
      maxVUs: 3000,
      stages: [
        { target: 400, duration: "3m" },
        { target: 800, duration: "3m" },
        { target: 1200, duration: "3m" },
        { target: 1600, duration: "3m" },
        { target: 2000, duration: "3m" }, // Push past expected knee
        { target: 400, duration: "5m" },  // Verify clean post-overload recovery
      ],
    },
  },
  spike: {
    flash_sale_burst: {
      executor: "ramping-arrival-rate",
      startRate: 200,
      timeUnit: "1s",
      preAllocatedVUs: 500,
      maxVUs: 4000,
      stages: [
        { target: 200, duration: "2m" },
        { target: 2500, duration: "20s" }, // 12.5x vertical burst
        { target: 2500, duration: "3m" },
        { target: 200, duration: "5m" },   // Observe recovery
      ],
    },
  },
  soak: {
    endurance_8h: {
      executor: "constant-arrival-rate",
      rate: 650, // ~80% peak sustained to surface leaks
      timeUnit: "1s",
      duration: "8h",
      preAllocatedVUs: 250,
      maxVUs: 1000,
    },
  },
};

export const options: Options = {
  scenarios: SCENARIOS[TEST_PROFILE] || SCENARIOS.stress,
  thresholds: {
    checkout_duration_ms: [`p(95)<150`, `p(99)<${P99_SLO_MS}`],
    checkout_5xx_rate: [`rate<${MAX_ERROR_RATE}`],
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
  },
};

// Skewed 80/20 key distribution avoids artificial 100% cache-hit mirage
const SKU_POOL = Array.from({ length: 5000 }, (_, i) => `SKU-${10000 + i}`);
function pickZipfLikeSku(): string {
  const limit = Math.random() < 0.8 ? 500 : SKU_POOL.length;
  return SKU_POOL[Math.floor(Math.random() * limit)];
}

export default function (): void {
  const payload = JSON.stringify({ sku: pickZipfLikeSku(), quantity: 1, currency: "USD" });
  const res = http.post(`${BASE_URL}/v1/checkout`, payload, {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${AUTH_TOKEN}`,
      "Idempotency-Key": `load-${__VU}-${__ITER}-${Date.now()}`,
      "X-Load-Test": "true",
    },
    timeout: REQUEST_TIMEOUT,
    tags: { endpoint: "checkout_create", profile: TEST_PROFILE },
  });

  checkoutLatency.add(res.timings.duration);
  serverErrorRate.add(res.status >= 500 || res.status === 0);

  check(res, {
    "status is 201 or 429 shed": (r) => r.status === 201 || r.status === 429,
    "valid orderId on 201": (r) =>
      r.status !== 201 || (typeof r.body === "string" && r.body.includes("orderId")),
  });
}
```

**Keno eta effective:** `ramping-arrival-rate` coordinated omission bondho kore, `pickZipfLikeSku()` real hot/cold cache ratio simulate kore, ar `stress` er sheshe `400 RPS` ramp-down prove kore system overload er por clean recover korte pare kina.

### 4.2 Production Kubernetes HPA + PDB + KEDA Config

Nicher YAML e API er jonno multi-metric HPA (CPU + RPS/pod) with asymmetric stabilization ar PDB, ebong async workers er jonno Kafka-lag KEDA `ScaledObject` configure kora hoyeche:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: checkout-api-hpa
  namespace: commerce
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkout-api
  minReplicas: 30   # N+1 baseline: 3 AZs x 10 pods
  maxReplicas: 120  # Safety cap: 120 x 15 DB conns = 1,800 (< 2,000 pool limit)
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 60 # Stay below knee of the curve
    - type: Pods
      pods:
        metric:
          name: http_requests_per_second
        target:
          type: AverageValue
          averageValue: "350"    # Empirically measured safe ceiling per pod
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0
      selectPolicy: Max
      policies:
        - type: Percent
          value: 100
          periodSeconds: 30
    scaleDown:
      stabilizationWindowSeconds: 300 # Prevent flapping on traffic waves
      selectPolicy: Min
      policies:
        - type: Percent
          value: 10
          periodSeconds: 60
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: checkout-api-pdb
  namespace: commerce
spec:
  minAvailable: 80%
  selector:
    matchLabels:
      app: checkout-api
---
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: order-worker-scaler
  namespace: commerce
spec:
  scaleTargetRef:
    name: order-fulfillment-worker
  pollingInterval: 15
  cooldownPeriod: 300
  minReplicaCount: 6
  maxReplicaCount: 80
  triggers:
    - type: kafka
      metadata:
        bootstrapServers: kafka.messaging.svc:9092
        consumerGroup: order-fulfillment-cg
        topic: orders.created
        lagThreshold: "500" # Scale up when lag exceeds 500 msgs per worker
```

**Key insight:** Dual metrics (`cpu: 60%` + `http_requests_per_second: 350`) rakhay HPA maximum required replica pick kore — downstream slowness e CPU low thakleo RPS trigger scale kore. Ar `maxReplicas: 120` database connection pool ke runaway scaling theke bachay.

### 4.3 PromQL Queries for Headroom, Knee Detection & Forecasting

Continuous capacity monitoring ar load test dashboards er jonno ei PromQL queries use korun:

```text
# 1. N+1 AZ Survival Ratio (> 1.0 means losing 1 of 3 AZs breaches 70% CPU knee)
sum(rate(container_cpu_usage_seconds_total{namespace="commerce", pod=~"checkout-api-.*"}[5m]))
/
(
  sum(kube_pod_container_resource_limits{namespace="commerce", pod=~"checkout-api-.*", resource="cpu"})
  * (2 / 3) * 0.70
)

# 2. Knee-of-Curve Latency: Correlate p99 against cluster RPS during k6 step load
histogram_quantile(
  0.99,
  sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout-api"}[2m]))
)

# 3. Downstream Saturation: PgBouncer Pool Utilization (alert > 0.80)
sum(pgbouncer_pools_client_active_connections{database="orders"})
/
sum(pgbouncer_config_max_client_conn{database="orders"})

# 4. 30-Day Disk Runway Forecast: Alert if PostgreSQL disk drops below 15% free
predict_linear(
  node_filesystem_avail_bytes{mountpoint="/var/lib/postgresql"}[14d],
  30 * 86400
) / node_filesystem_size_bytes{mountpoint="/var/lib/postgresql"} < 0.15
```

Ei charta query eksathe AZ survival headroom, live knee detection, DB pool saturation, ar 30-day storage runway monitor kore proactive capacity ticket trigger kore.

## 5. System Designer's Trade-offs

Traffic pattern, latency budget, ar cloud cost er upor depend kore scaling & capacity strategy select korte hoy:

| Strategy | Spike Response | Cost Efficiency | Ops Complexity | Best Traffic Pattern | Primary Risk |
|---|---|---|---|---|---|
| **Static N+1/N+2 Provisioning** | Instant (0s) | Low (idle off-peak) | Low | Flat high-RPS or Tier-0 low-latency APIs | High cloud bill; still breaks above N+2 |
| **Reactive HPA (CPU / RPS)** | Slow (60s–180s) | High (tracks diurnal curve) | Medium | Gradual daily/weekly ramps (10+ min) | Fails on vertical spikes; metric lag & flapping |
| **Queue-Driven Scaling (KEDA)** | Fast for async (15s–45s) | Very High (scales to min) | Medium | Async workers, webhooks, batch pipelines | Uncapped workers overwhelm downstream DB |
| **Scheduled Pre-Warming** | Instant (pre-scaled) | High (pay only for event) | Medium-High | Known events (flash sales, market open) | Misses unexpected viral spikes |
| **Placeholder Pods + Karpenter** | Very Fast (10s–20s) | Medium-High (10–15% buffer) | High | Unpredictable spiky APIs needing fast elasticity | Exhausts if burst exceeds warm placeholder pool |
| **Serverless (Lambda / Cloud Run)** | Sub-second to 3s | Very High for bursty loads | Low infra | Irregular webhooks, low-duty APIs | Cold-start p99 spikes, DB conn storms, costly at steady high RPS |

### When to use Capacity Planning & Automated Load Testing
- Revenue-critical Tier-0/Tier-1 paths (checkout, payments, auth, search) where SLO breach directly loses revenue.
- Before major architectural changes: DB migrations, cache redesigns, runtime upgrades, or traffic re-routing.
- Ahead of predictable spikes like flash sales or live broadcasts ([Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale)).
- Quarterly reviews whenever organic traffic grows over 20% quarter-over-quarter.

### When NOT to use Heavy Capacity Modeling & Distributed Load Testing
- Early-stage MVPs under 50 RPS — managed DB + basic autoscaling + lightweight smoke test enough; premature N+2 design wastes engineering time.
- Low-priority internal admin tools or retryable back-office batch scripts without strict latency SLOs.
- Shared staging clusters where unisolated load tests starve other teams or hit paid third-party SaaS APIs without mocks.

### Pros
- **Empirical certainty:** Replaces guesses with measured `RPS/pod`, exact knee of the curve, and verified overload recovery.
- **Early regression catch:** Automated baseline load runs detect N+1 queries and memory leaks pre-production.
- **Right-sized cloud spend:** Eliminates blind 3x over-provisioning while proving genuine N+1 resilience.

### Cons
- **Environment parity cost:** Maintaining production-scale or proportionally scaled staging datasets requires budget and automation.
- **Script maintenance:** Schema and auth changes require keeping k6 scripts and seed generators synchronized.
- **False confidence hazard:** Flawed tests (closed-model, tiny DB, uniform keys) give green lights that fail in production.

### Alternatives & Complementary Defenses
- **Traffic Shadowing / Replay:** Mirroring real read traffic asynchronously (e.g., via Envoy) to canary clusters gives 100% realistic payloads, though write paths require strict side-effect isolation.
- **Chaos Engineering & GameDays:** Load testing validates volume; [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) injects real AZ kills and latency faults to prove N+1 headroom actually holds.
- **Adaptive Load Shedding:** No capacity plan absorbs a 50x viral surge or DDoS — always pair capacity limits with [Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Coordinated Omission (The Closed-Model Illusion)
- **Symptom:** k6 load test showed `p99 = 180ms` with 0% errors, yet production hit `p99 = 4.5s` and timeouts at the same RPS.
- **Root cause:** Script used closed-model `vus: 200` with `sleep(1)`, or the load generator itself saturated CPU/ephemeral ports. When the target slowed down, VUs slowed their request rate automatically, hiding real queue buildup.
- **Fix:** Use open-model `ramping-arrival-rate` with generous `maxVUs`, assert `dropped_iterations == 0` on k6 runners, and distribute runners outside the target cluster.

### Pitfall 2: Staging Parity Lie (Tiny Tables & 100% Cache Hit Mirage)
- **Symptom:** Staging passed `5,000 RPS` easily, but production database hit 100% CPU and froze at `1,800 RPS`.
- **Root cause:** Staging PostgreSQL had `50,000 rows` (fully resident in OS RAM) and the script queried only `10` product IDs (99.9% Redis hit). Production had `180M rows` with Zipf long-tail misses causing real disk I/O and deep B-tree scans.
- **Fix:** Seed staging with production-scale row counts, use Zipf 80/20 key distributions, and maintain strict proportional scaling (e.g., 1/4th pods, 1/4th DB pools, 1/4th target RPS) when staging is smaller.

### Pitfall 3: Autoscaling App Pods Straight Into a Database Meltdown
- **Symptom:** Traffic surge scaled HPA from 20 to 100 pods, and immediately the entire site returned `500` (`remaining connection slots are reserved`).
- **Root cause:** Stateless pods scaled 5x, each opening `25` PostgreSQL connections (`2,500` total) — exceeding `max_connections = 1,000` and triggering a context-switching collapse.
- **Fix:** Put transaction-mode PgBouncer / RDS Proxy in front of PostgreSQL, set HPA `maxReplicas` strictly within downstream connection budgets, and pair with pool saturation alerts.

### Pitfall 4: Flash-Sale Collapse From Cold Starts & Unwarmed Dependencies
- **Symptom:** Scheduled push notification spiked traffic 8x in 15 seconds; HPA scaled 2 minutes later, but 70% of users already dropped and retry storms blocked recovery.
- **Root cause:** End-to-end reactive scaling lag (~140s: scrape + HPA sync + VM boot + 1 GB image pull + app warm-up) plus an unwarmed cloud ALB could not absorb a vertical spike.
- **Fix:** Pre-scale `minReplicas` 15–30 minutes before known campaigns, keep container images lean (`< 150 MB`), maintain placeholder warm nodes, pre-warm ALBs for huge bursts, and enforce `429` load shedding with client jittered backoff.

### Pitfall 5: Ignoring N+1 Failover Headroom Until an AZ Goes Dark
- **Symptom:** Cluster ran smoothly at 62% CPU across 3 AZs, then one AZ degraded and drained — within 30 seconds the remaining 2 AZs hit 95%+ CPU and caused a global outage.
- **Root cause:** Capacity was sized for `N` instead of `N+1`. Losing 1 of 3 AZs sends `1.5x` load to survivors (`62% * 1.5 = 93%`), pushing them straight past the knee of the curve.
- **Fix:** Track automated N+1 survival ratios in Prometheus, keep normal 3-AZ peak utilization under ~47% so 1-AZ loss stays below 70%, and run quarterly AZ-evacuation GameDays.

### 1-Minute Cheat Sheet

- **Translate business to infra:** Convert business drivers (DAU, orders/min, request fan-out) into RPS, IOPS, bandwidth, and DB connections before sizing servers.
- **Size for N+1 (N+2 for Tier-0):** In 3 AZs, losing 1 AZ adds `1.5x` load to survivors — keep normal peak CPU under ~47% per AZ so failover stays below the 70% knee.
- **Use all 4 test types:** **Load** proves SLOs at peak; **Stress** finds the breaking point & recovery; **Soak** (6–72h) catches leaks; **Spike** tests elasticity & shedding.
- **Respect Queueing Theory:** Latency grows as `ServiceTime / (1 - Utilization)` — the **knee of the curve** hits near 70%–80% utilization and thrashes past 85%.
- **Always use Open-Model load tests:** Prefer k6 `ramping-arrival-rate` over `ramping-vus` to eliminate **Coordinated Omission**.
- **Mirror production data shape:** Seed realistic table volumes and Zipf 80/20 key skew; small tables and uniform keys lie.
- **Diagnose with RED + USE:** Combine Rate/Errors/Duration with Utilization/Saturation/Errors to isolate CPU vs DB pool vs lock vs network bottlenecks.
- **Account for autoscaling lag:** HPA + VM boot takes 60–180s; handle vertical spikes with scheduled pre-warming, placeholder pods, and load shedding.
- **Tune HPA asymmetrically & cap it:** Fast scale-up (`0–15s`), slow scale-down (`300s`), and hard-cap `maxReplicas` inside downstream DB connection limits.
- **Keep capacity a closed loop:** Run baseline load benchmarks on major releases and verify N+1 failover headroom in GameDays before real traffic tests it for you.
