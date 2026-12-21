---
title: "Deployment & Release Strategies"
description: "Master zero-downtime deployment patterns: recreate, rolling, blue-green, automated canary, feature flags, dark launches, rollbacks, and safe DB migrations."
---

# Deployment & Release Strategies

> Code production e push kora ar user er kache safe vabe release kora duita alada jinish — ei module e amra shikhbo kivabe downtime, error spike ar database lock charai daily 100 bar deploy kora jay.

**Prerequisites:** [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) · [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines) · [Load Balancing](/track-02-networking/06-load-balancing) · [Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout service protidin 500 requests per second (RPS) handle kore. Apni ekta notun discount feature baniyechen, unit test ar staging environment e sob green. Friday evening e peak traffic er majhe apni purano server stop kore notun binary start korlen. Ki holo? 45 second er jonno `502 Bad Gateway` error, 22,500 ta request fail, ar koyeksho customer er payment katlo kintu order create holo na. Aro boro bipod: notun code e ekta subtle memory leak chilo, 10 minute por sob pod crash korlo, ar rollback korte giye dekhen database migration already purano column ta `DROP` kore diyeche.

Ei scenario tai modern backend engineering er sobcheye common production outage er karon. Deployment mane shudhu ekta artifact server e copy kora na; eta holo **live traffic er niche engine change kora**.

Ekta simple analogy bhabun: ekta commercial airplane 35,000 feet upore urche ar tar engine upgrade korte hobe. Apni engine bondho kore replace korle plane crash korbe (**Recreate**). Jekhane 4 ta engine ache, apni ekta kore engine bondho kore replace korte paren baki 3 ta chalu rekhe (**Rolling Update**). Aro safe upay holo pashapashi arekta notun plane ready rakha ar ek second e passenger shift kora (**Blue-Green**). Ar sobcheye cautious approach holo prothom 1% passenger ke notun engine er flight e pathiye telemetry dekha — kono vibration na thakle 5%, 25%, 100% e shift kora (**Canary**).

Ei strategies gulo chara real production systems e char dhoroner disaster hoy:

1. **Hard downtime during every release:** Purano process kill howar ar notun process ready howar majher gap e active TCP connections drop hoy.
2. **100% blast radius:** Kono hidden bug thakle shudhu 1% user na, shobai eksathe broken version pay.
3. **Slow Mean Time to Recovery (MTTR):** Rebuild kore redeploy korte 15–30 minute lagle apnar monthly 99.95% SLO error budget (matro 21.6 minute) ekta incident ei shesh hoye jay.
4. **Irreversible schema breakage:** Application code ar database schema tightly coupled thakle rollback kora impossible hoye pore.

Boro scale er real system — Netflix, Stripe, Amazon, Shopify — prottekdin hajar bar deploy kore kono maintenance window charai. Tara **Deployment** (artifact running in production) ar **Release** (exposing behavior to live users) ke completely alada kore fele. Ei separation er upor base korei modern progressive delivery architecture gorhe utheche.

## 2. Architecture & Visual Diagram

<DeploymentRolloutSimulator />

Modern production deployment architecture e traffic routing layer, progressive delivery controller, observability metrics, ar feature flag control plane ekshathe kaj kore. Nicher diagram e ekta Automated Canary + Feature Flag release pipeline er complete flow dekhano holo.

```mermaid
flowchart TB
    Client["Client Traffic (100%)"] --> Ingress["Ingress / Load Balancer (Nginx / Envoy)"]

    Ingress -->|"95% weight"| StableRS["Stable ReplicaSet (v1.4 - 10 pods)"]
    Ingress -->|"5% weight"| CanaryRS["Canary ReplicaSet (v1.5 - 1 pod)"]
    Ingress -.->|"Async mirror (Shadow)"| DarkRS["Dark Launch Service (v1.6 - no response)"]

    StableRS --> FlagSDK["Feature Flag SDK (In-memory cache)"]
    CanaryRS --> FlagSDK
    FlagSDK --> FlagCP["Flag Control Plane (LaunchDarkly / Unleash)"]

    StableRS --> DB[("PostgreSQL Primary (N & N-1 Compatible)")]
    CanaryRS --> DB

    StableRS --> Prom["Prometheus Metrics"]
    CanaryRS --> Prom

    Prom -->|"Query p99 & 5xx rate"| Controller["Rollout Controller (Argo Rollouts / Flagger)"]
    Controller -->|"Pass: 5% -> 25% -> 100%"| Ingress
    Controller -->|"Fail: 0% & Abort"| Ingress
```

Ei architecture tar char ta key part kheyal korun:

1. **Traffic Splitter (Ingress / Service Mesh):** Layer-7 proxy (Envoy, Nginx, AWS ALB) weighted routing kore — jemon 95% traffic `v1.4` (Stable) e ar 5% traffic `v1.5` (Canary) e pathay. Dark launch er jonno same request asynchronously mirror kore `v1.6` e pathano jay, kintu response discard kora hoy.
2. **Automated Rollout Controller:** Argo Rollouts ba Flagger continuously [Prometheus metrics](/track-13-observability/03-metrics-and-prometheus) poll kore. Canary pod er `5xx` error rate ba `p99` latency threshold cross korle human intervention charai traffic weight 0% e namiye rollback kore.
3. **Feature Flag Decoupling:** Code deploy howar poro notun feature default `OFF` thake. Flag Control Plane theke real-time rules push kore specific user cohort er jonno feature enable ba instant kill kora jay kono pod restart charai.
4. **Backward-Compatible Data Layer:** Stable (`v1.4`) ar Canary (`v1.5`) duita version ekshathe same PostgreSQL database e read/write kore. Tai schema sobshomoy at least N ar N-1 duita app version support korte hoy.

## 3. Deep Dive & Working Mechanism

Prottekta deployment strategy er niche alada operational mechanics, resource cost, ar failure mode kaj kore. Ekhon amra prottekta strategy step-by-step deep dive korbo.

### 3.1 Recreate Deployment

Recreate holo sobcheye simple strategy: prothom step e purano version er sob instance terminate kora hoy, tarpor notun version start kora hoy.

**Working mechanism:**
1. Orchestrator purano ReplicaSet scale down kore 0 e namey (`replicas: 0`).
2. Sob old pod `SIGTERM` pay ebong graceful shutdown complete kore.
3. Purano sob pod disappear howar por orchestrator notun ReplicaSet create kore target replica count e scale up kore.
4. Notun pod gulo `readinessProbe` pass korle load balancer abar traffic pathano shuru kore.

**Numbers & Limits:** Container image pull (5–15s) + application cold start (5–30s) + readiness check (5–10s) milie prottek deploy e guaranteed **15–60 second hard downtime** hoy. Kintu kono dual-version coexistence thake na. Eta shudhu dev/staging environments, internal batch workers, ba legacy singleton services (jekhane single write-lock file ba exclusive hardware device dhore rakhte hoy) er jonno valid.

### 3.2 Rolling Update

Kubernetes `Deployment` er default strategy holo Rolling Update. Eta purano pods ekta ekta (ba batch e) replace kore jate service sobshomoy available thake.

**Working mechanism (with Kubernetes knobs):**
Duita parameter rollout pace control kore:
- `maxSurge`: Desired replica count er upore koyta extra pod temporarily create kora jabe (e.g., `25%` ba `1`).
- `maxUnavailable`: Rollout cholakalin koyta pod unavailable thakte parbe (e.g., `0` ba `25%`).

Zero-downtime rolling update er jonno production standard holo `maxUnavailable: 0` ar `maxSurge: 25%`. Dhorun apnar 8 ta replica ache:
1. Controller 2 ta notun `v2` pod create kore (total 10 ta pod running).
2. Notun pod `startupProbe` ar `readinessProbe` pass korle Kubernetes EndpointSlice update hoy ar load balancer traffic pathano shuru kore.
3. Ebar controller 2 ta purano `v1` pod terminate korte `SIGTERM` pathay.
4. **Critical Race Condition:** Pod termination ar kube-proxy / Ingress endpoint removal asynchronous vabe chole. Pod jodi `SIGTERM` peyei immediately socket close kore, tahole in-flight requests `502`/`504` fail korbe. Tai `preStop` lifecycle hook e `sleep 10` (ba `sleep 15`) diye endpoint propagation er shomoy dite hoy, tarpor app graceful shutdown (draining active HTTP requests within `terminationGracePeriodSeconds: 60`) complete kore. Details er jonno [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) dekhun.
5. Ei cycle cholte thake jotokkhon na sob 8 ta pod `v2` hoye jay.

**Limitation:** Rolling update e fine-grained traffic control nei. 8 ta pod er moddhe 1 ta `v2` pod ready holei automatically ~12.5% (1/8) traffic `v2` te chole jay. 1% traffic test korte chaile apnake 100 ta replica chalate hobe, ja practical na. Ar rollback korte geleo abar rolling update cycle run korte hoy, jate 2–5 minute lagte pare.

### 3.3 Blue-Green Deployment

Blue-Green e duita identical production environment thake: **Blue** (current live `v1`) ar **Green** (idle/staging `v2`).

**Working mechanism:**
1. Live 100% traffic load balancer diye Blue environment e jacche.
2. Pipeline Green environment provision kore (same instance count, same config, same autoscaling bounds) ar `v2` deploy kore.
3. Automated smoke tests ar synthetic checks Green er internal preview endpoint e run kora hoy (kono real user traffic charai).
4. Sob green hole load balancer listener rule (AWS ALB Target Group weight, Kubernetes Service selector switch, ba Nginx upstream swap) ek shot e **Blue 0% / Green 100%** e flip kora hoy.
5. Blue environment 30–60 minute warm standby rakha hoy. Kono critical bug dhora porle ek click e traffic abar **Blue 100%** e revert kora jay — MTTR matro **1–5 second**.
6. Stability confirm hole Blue environment teardown kora hoy cost bachate.

**DNS vs Load Balancer Switch:** Kokhono pure [DNS](/track-02-networking/03-dns-deep-dive) record update kore Blue-Green cutover korben na. Even `TTL=60` dileo ISP resolvers ar JVM/Go DNS caches old IP 5–30 minute dhore rakhe, fole duita environment e unpredictable mixed traffic jete thake. Cutover sobshomoy Layer-4/Layer-7 [Load Balancer](/track-02-networking/06-load-balancing) ba Service Mesh level e korte hoy.

**Cost & State Challenges:** Cutover window te **2x compute capacity** (200% cost) lage. Stateful connection jemon WebSockets ba sticky sessions instantly break hoye reconnection storm (thundering herd) create korte pare.

### 3.4 Canary Deployment with Automated Analysis

Canary deployment holo progressive delivery er gold standard. Notun version (`v2`) ke prothom 100% traffic na diye choto ekta slice e expose kora hoy, real production metrics measure kora hoy, tarpor step-by-step traffic barano hoy.

**Step-by-step progression:**
1. **Canary creation:** Stable `v1` 10 ta pod e 100% traffic handle korche. Rollout controller `v2` er 1 ta canary pod deploy kore.
2. **Traffic shifting:** Ingress ba [Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) (Istio, Linkerd, Envoy Gateway) header/weight rule diye exactly **5%** traffic `v2` te route kore — pod count er upor depend na kore.
3. **Bake time & Automated Canary Analysis (ACA):** Controller 5–10 minute wait kore ebong Prometheus/Datadog theke Golden Signals collect kore:
   - HTTP 5xx error rate (`< 0.5%`)
   - p99 latency (`<= 1.15x` of baseline or `< 300ms`)
   - CPU/memory saturation ar application-specific business metrics (e.g., checkout conversion rate).
4. **Statistical comparison (Kayenta / Mann-Whitney U):** Simple static threshold onek shomoy false positive dey (e.g., diurnal traffic spike e baseline ar canary duitar e latency 20% barlo). Mature ACA engines (Netflix Kayenta, Argo Rollouts with baseline comparison) ekta dedicated **Baseline pod** (`v1`, same fresh uptime & cold cache as Canary) run kore ebong Mann-Whitney U non-parametric test diye Canary vs Baseline distribution compare kore. Ete cold-start cache miss bias eliminate hoy.
5. **Progressive promotion or auto-abort:**
   - Pass: Traffic step up hoy `5% -> 20% -> 50% -> 100%`, prottek dhape automated analysis run kore.
   - Fail: Metric breach hole controller immediately canary weight `0%` kore, canary pods scale down kore, ar Slack/PagerDuty te alert pathay.

**Traffic volume math:** Canary analysis statistically valid hote minimum sample size dorkar. Jodi apnar service e total traffic matro 2 RPS hoy, tahole 5% canary mane 0.1 RPS — 5 minute e matro 30 ta request! 30 ta request e 1 ta random timeout holei 3.3% error rate dekhiye false abort hobe. Low-traffic services (< 20 RPS) er jonno canary window barate hoy (15–30 min) othoba higher starting weight (10–20%) nite hoy.

### 3.5 Feature Flags & Dark Launches

Deployment ar Release ke 100% decouple korar sobcheye powerful mechanism holo **Feature Flags** (Feature Toggles) ar **Dark Launches**.

**Feature Flag Mechanics:**
Code merge hoye 100% production pods e deploy hoye jay, kintu notun code path ekta conditional runtime flag er bhitore guard kora thake.
1. **Deterministic Hashing (Sticky Bucketing):** Random `Math.random() < 0.05` use korle same user refresh korlei kokhono old UI kokhono new UI dekhbe. Production SDK gulo `SHA-256(flagKey + ":" + userId) % 10000` compute kore. Ete same user sobshomoy same bucket e pore, ar rollout `5% -> 25% -> 100%` barale purano 5% users new experience e thake (monotonicity).
2. **Targeting Hierarchy:** Evaluation order sadharonoto: (1) Kill switch (`enabled: false`), (2) Explicit allowlist (internal QA / staff emails), (3) Segment rules (e.g., `plan == "enterprise"` and `region == "ap-southeast"`), (4) Percentage rollout hash.
3. **Local Evaluation & Resilience:** Flag evaluation kokhono live request path e synchronous network call kore na. SDK startup e rules fetch kore local memory te cache kore ebong SSE/polling diye background e sync kore. Control plane down holeo SDK last-known-good state ba hardcoded safe default return kore (`< 0.1ms` latency).
4. **Flag Categories:**
   - *Release toggles:* Short-lived (remove within 2–4 weeks after 100% rollout).
   - *Operational / Kill switches:* Long-lived circuit breakers (e.g., disable expensive ML recommendations during flash sale load shedding).
   - *Experimentation toggles:* A/B testing with analytics telemetry.

**Dark Launches & Traffic Shadowing (Mirroring):**
Dark launch mane user ke kono visible UI change na dekhiye production traffic diye backend er notun code path test kora.
- **Shadowing / Mirroring:** Envoy ba Nginx live production request clone kore asynchronously notun `v2` service e pathay. `v2` er response client e pathano hoy na — log/diff tool (e.g., Diffy) diye `v1` ar `v2` response compare kora hoy ar `v2` er latency/memory under real load measure kora hoy.
- **Critical rule for shadowing:** Shudhu **read-only / idempotent** requests shadow korun, ba downstream write/payment gateway mock/stub korun. Checkout `POST /charge` blind vabe shadow korle customer er card duibar charge hoye jabe!

### 3.6 Rollback Strategies

Good deployment pipeline er ashol test holo apni kotota druto ar safely **undo** korte paren.

**Fast Revert vs Roll-Forward:**
- **Immediate Rollback (Default during Sev-1):** Error rate spike korle prothom goal holo bleeding bondho kora, root cause debug kora na. Immutable container image digest (`sha256:...`) use kore previous known-good revision e revert korun. Tag `:latest` kokhono use korben na, karon tag mutable ar rollback e kon build cholbe tar guarantee nei.
- **GitOps Rollback:** Apni jodi Argo CD ba Flux use koren ([IaC & GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops)), tahole manually `kubectl rollout undo` dile GitOps controller 30 second por Git state er sathe sync kore abar broken version deploy kore debe! GitOps e rollback mane `git revert <commit>` kore Git e push kora (ba Argo CD auto-sync pause kore revert PR merge kora).
- **Roll-Forward:** Kokhono kokhono rollback possible hoy na (jemon security hotfix for an actively exploited vulnerability, ba irreversible external side effect). Tokhon fast CI pipeline (< 5 min) diye forward fix ship korte hoy.

**Hidden Rollback Hazards:**
1. **Cache Poisoning:** `v2` jodi Redis e notun JSON/Protobuf field format write kore ar apni `v1` e rollback koren, tahole `v1` deserializer crash korte pare. Fix: cache key te schema version include korun (`user:v2:<id>`) — details in [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution) and [Eviction & Invalidation](/track-07-caching/03-eviction-and-invalidation).
2. **Async Queue Poison Pills:** `v2` producer jodi Kafka/SQS e notun event type publish kore, rollback er por `v1` consumer sei unknown event dekhe crash loop e pore jabe. Consumer sobshomoy unknown fields/events gracefully ignore ba dead-letter queue te pathabe.

### 3.7 Coupling Deployments with DB Migrations Safely

Zero-downtime deployment er sobcheye tough part holo relational database schema change. Application deploy ar destructive DB migration eksathe run korle guaranteed downtime ba broken rollback hoy.

**Core Rule: N and N-1 Version Compatibility**
Rolling update, Blue-Green, Canary, ar Rollback — prottekta khetre `v1` ar `v2` application instances ekshathe live database access kore. Tai database schema sobshomoy purano (`v1`) ebong notun (`v2`) duita code version er sathe compatible hote hobe.

**The Expand-and-Contract (Parallel Change) Pattern:**
Dhorun apnar `users` table e `full_name` column ke split kore `first_name` ar `last_name` korte hobe, ba `price_dollars` ke `price_cents` e rename korte hobe. Directly `ALTER TABLE RENAME COLUMN` dile sob running `v1` pods instantly SQL error throw korbe. Er bodole 4-phase Expand-and-Contract flow follow korun:

```mermaid
flowchart LR
    P1["Phase 1: Expand (Add nullable column & index concurrently)"] --> P2["Phase 2: Migrate (Deploy v2 dual-write & async backfill)"]
    P2 --> P3["Phase 3: Switch Reads (Deploy v3 reading new col & validate constraint)"]
    P3 --> P4["Phase 4: Contract (Deploy v4 stop old write & drop old col later)"]
```

1. **Phase 1 — Expand (Backward-Compatible DDL):**
   - Notun column `price_cents BIGINT NULL` add korun. PostgreSQL 11+ e nullable column ba non-volatile `DEFAULT` add kora metadata-only operation (< 5ms), table rewrite hoy na.
   - Index lagle `CREATE INDEX CONCURRENTLY` use korun jate table write lock na hoy.
   - Migration job app deploy er *age* run hobe (e.g., CI pre-deploy job ba Kubernetes Job), ar always `SET lock_timeout = '3s'` diben jate long-running query thakle migration lock queue block na kore fail-fast kore.
2. **Phase 2 — Dual-Write & Backfill:**
   - App `v2` deploy korun: notun write korar shomoy `price_dollars` ar `price_cents` **duitatei** write korbe, kintu read korbe ekhono `price_dollars` theke.
   - Ekta background throttled batch job (e.g., 5,000 rows per batch with `100ms` sleep) diye purano historical rows backfill korun jate WAL bloat ar replication lag na bare.
   - Ei phase e `v2` theke `v1` e rollback 100% safe!
3. **Phase 3 — Validate & Switch Reads:**
   - Data consistency verify korar por `ADD CONSTRAINT ... NOT VALID` diye tarpor `VALIDATE CONSTRAINT` run korun (eta `SHARE UPDATE EXCLUSIVE` lock ney, read/write block kore na).
   - App `v3` deploy korun: read switch kore `price_cents` e nin, kintu write ekhono duitatei rakhun (rollback safety er jonno).
4. **Phase 4 — Contract (Cleanup):**
   - `v3` production e 24–72 hour stable thakar por (rollback window par howar por), `v4` deploy korun ja shudhu `price_cents` read/write korbe.
   - Tarpor separate ekta migration e `DROP COLUMN price_dollars` run korun.

**Never run migrations inside app container startup (`entrypoint.sh`)!** 20 ta pod ekshathe start hole 20 ta parallel migration process database lock er jonno fight korbe, crashloop hobe, ar startup probe timeout hoye pod kill hoye jabe. Migration sobshomoy dedicated idempotent job (e.g., Argo CD `PreSync` hook ba CI job with advisory lock) hishebe run korun.

## 4. Practical Examples (Code / SQL / Config)

Ekhon amra 3 ta production-grade implementation dekhbo: (1) Argo Rollouts Automated Canary with Prometheus Analysis, (2) TypeScript Deterministic Feature Flag & Safe Dark-Launch Shadowing Client, ebong (3) PostgreSQL 16 Safe Expand-and-Contract Migration Script.

### 4.1 Argo Rollouts Canary with Automated Prometheus Analysis

Nicher YAML manifest e ekta Kubernetes Rollout define kora hoyeche ja Envoy/Nginx Ingress diye `5% -> 25% -> 50% -> 100%` traffic shift kore. Prottek step e `AnalysisTemplate` Prometheus theke HTTP 5xx error rate ar p99 latency check kore — duibar failure hole automatic abort ar instant rollback kore.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: checkout-api
  namespace: production
spec:
  replicas: 10
  revisionHistoryLimit: 5
  selector:
    matchLabels:
      app: checkout-api
  template:
    metadata:
      labels:
        app: checkout-api
    spec:
      terminationGracePeriodSeconds: 60
      containers:
        - name: checkout-api
          # Always pin immutable digest, never mutable :latest tag
          image: ghcr.io/acme/checkout-api@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
          ports:
            - containerPort: 8080
          readinessProbe:
            httpGet:
              path: /healthz/ready
              port: 8080
            initialDelaySeconds: 5
            periodSeconds: 5
            failureThreshold: 3
          lifecycle:
            preStop:
              # Allow Ingress/kube-proxy endpoints to propagate before closing sockets
              exec:
                command: ["/bin/sh", "-c", "sleep 15"]
  strategy:
    canary:
      canaryService: checkout-api-canary
      stableService: checkout-api-stable
      trafficRouting:
        nginx:
          stableIngress: checkout-api-ingress
      analysis:
        # Run continuous background analysis starting at step 1
        startingStep: 1
        templates:
          - templateName: checkout-slo-gate
        args:
          - name: service-name
            value: checkout-api-canary
      steps:
        - setWeight: 5
        - pause: { duration: 5m }
        - setWeight: 25
        - pause: { duration: 10m }
        - setWeight: 50
        - pause: { duration: 10m }
---
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: checkout-slo-gate
  namespace: production
spec:
  args:
    - name: service-name
  metrics:
    - name: success-rate
      interval: 1m
      count: 5
      # Require >= 99.5% non-5xx responses; abort after 2 failed intervals
      successCondition: result[0] >= 0.995
      failureLimit: 2
      provider:
        prometheus:
          address: http://prometheus-operated.monitoring:9090
          query: |
            sum(rate(http_requests_total{service="{{args.service-name}}",status!~"5.."}[2m]))
            /
            clamp_min(sum(rate(http_requests_total{service="{{args.service-name}}"}[2m])), 1)
    - name: p99-latency-ms
      interval: 1m
      count: 5
      # Require p99 latency <= 350ms; abort if canary degrades tail latency
      successCondition: result[0] <= 350
      failureLimit: 2
      provider:
        prometheus:
          address: http://prometheus-operated.monitoring:9090
          query: |
            histogram_quantile(
              0.99,
              sum(rate(http_request_duration_ms_bucket{service="{{args.service-name}}"}[2m])) by (le)
            )
```

Ei config e koyekta production best practice kheyal korun: `clamp_min(..., 1)` Prometheus division-by-zero (`NaN`) prevent kore jokhon low-traffic canary te kono request ashe na. `failureLimit: 2` ekta single transient network blip e false rollback atkay, ar `preStop: sleep 15` termination er shomoy zero dropped connections guarantee kore.

### 4.2 Deterministic Feature Flag Evaluator & Safe Dark-Launch Shadowing (TypeScript)

Nicher Node.js 20+ TypeScript module ta duita critical release capability implement kore: (1) SHA-256 deterministic percentage bucketing with instant kill switch ar allowlist, ebong (2) non-blocking dark-launch shadowing ja strict timeout diye read-only traffic mirror kore ebong main user latency te 0ms impact fele.

```ts
import { createHash } from "node:crypto";

export interface FlagRule {
  readonly key: string;
  readonly enabled: boolean; // Global kill switch
  readonly rolloutBasisPoints: number; // 0..10000 (500 = 5.00%)
  readonly allowUsers: ReadonlySet<string>;
}

export interface EvalContext {
  readonly userId: string;
  readonly requestId: string;
}

const MAX_BASIS_POINTS = 10_000;
const SHADOW_TIMEOUT_MS = 300;

/**
 * Deterministic sticky bucketing using SHA-256.
 * Guarantees the same user always lands in the same bucket for a given flag,
 * and increasing rolloutBasisPoints is strictly monotonic.
 */
export function evaluateFlag(rule: FlagRule | undefined, ctx: EvalContext): boolean {
  if (!rule || !rule.enabled) {
    return false;
  }

  if (rule.allowUsers.has(ctx.userId)) {
    return true;
  }

  if (rule.rolloutBasisPoints <= 0) {
    return false;
  }
  if (rule.rolloutBasisPoints >= MAX_BASIS_POINTS) {
    return true;
  }

  const digest = createHash("sha256")
    .update(`${rule.key}:${ctx.userId}`)
    .digest();

  // Read unsigned 32-bit integer from first 4 bytes to avoid modulo bias at scale
  const bucket = digest.readUInt32BE(0) % MAX_BASIS_POINTS;
  return bucket < rule.rolloutBasisPoints;
}

/**
 * Fire-and-forget dark launch traffic shadowing for read-only endpoints.
 * Never throws into the primary request path and enforces a tight timeout.
 */
export function dispatchShadowRequest(
  shadowUrl: string,
  payload: Readonly<Record<string, unknown>>,
  ctx: EvalContext,
  onMetric: (status: "ok" | "mismatch" | "error", durationMs: number) => void,
  primaryResultHash: string,
): void {
  const startedAt = performance.now();

  void fetch(shadowUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shadow-traffic": "true", // Downstream disables side effects on this header
      "x-request-id": ctx.requestId,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(SHADOW_TIMEOUT_MS),
  })
    .then(async (res) => {
      if (!res.ok) {
        onMetric("error", performance.now() - startedAt);
        return;
      }
      const shadowBody = await res.text();
      const shadowHash = createHash("sha256").update(shadowBody).digest("hex");
      const status = shadowHash === primaryResultHash ? "ok" : "mismatch";
      onMetric(status, performance.now() - startedAt);
    })
    .catch(() => {
      // Swallow shadow failures completely; never degrade live user response
      onMetric("error", performance.now() - startedAt);
    });
}
```

Ekhane `rolloutBasisPoints` (`0..10000`) use koray `0.01%` precision e canary flag rollout kora jay (jemon 10 million user e 0.1% mane 10,000 user). Ar `dispatchShadowRequest` e `x-shadow-traffic: true` header downstream ke signal dey jate email, webhook, ba payment side effects suppress kora hoy, ebong `AbortSignal.timeout(300)` slow shadow service er karone Node.js socket pool exhaust howa thekay.

### 4.3 Zero-Downtime Expand-and-Contract Migration (PostgreSQL 16)

Dhorun `orders` table e legacy `total_amount NUMERIC(10,2)` theke integer `total_cents BIGINT` e migrate korte hobe zero downtime e. Nicher SQL steps gulo lock timeout, concurrent indexing, batched backfill, ar non-blocking constraint validation er exact production pattern dekhay.

```sql
-- ============================================================================
-- PHASE 1: EXPAND (Run BEFORE deploying v2; 100% compatible with v1)
-- ============================================================================
-- Fail fast instead of queueing behind long queries and blocking all traffic
SET lock_timeout = '3s';
SET statement_timeout = '30s';

-- Nullable column add is a fast metadata-only operation in PostgreSQL 11+
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS total_cents BIGINT;

-- Build index without blocking concurrent INSERT/UPDATE/DELETE
-- Note: CREATE INDEX CONCURRENTLY cannot run inside a transaction block
RESET statement_timeout;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_total_cents
  ON orders (total_cents)
  WHERE total_cents IS NOT NULL;

-- ============================================================================
-- PHASE 2: BACKFILL (Run AFTER v2 dual-write is live on 100% of pods)
-- Execute repeatedly in a worker loop with 100ms sleep between batches
-- ============================================================================
WITH batch AS (
  SELECT id, ROUND(total_amount * 100)::BIGINT AS computed_cents
  FROM orders
  WHERE total_cents IS NULL
  ORDER BY id
  LIMIT 5000
  FOR UPDATE SKIP LOCKED
)
UPDATE orders AS o
SET total_cents = b.computed_cents
FROM batch AS b
WHERE o.id = b.id;

-- ============================================================================
-- PHASE 3: NON-BLOCKING NOT-NULL VALIDATION (Before v3 switches reads)
-- Avoids full-table ACCESS EXCLUSIVE scan lock of SET NOT NULL
-- ============================================================================
SET lock_timeout = '3s';

-- Step 3a: Add check constraint without scanning existing rows (fast metadata lock)
ALTER TABLE orders
  ADD CONSTRAINT chk_orders_total_cents_not_null
  CHECK (total_cents IS NOT NULL) NOT VALID;

-- Step 3b: Validate existing rows using SHARE UPDATE EXCLUSIVE lock
-- Concurrent reads and writes continue uninterrupted
RESET statement_timeout;
ALTER TABLE orders
  VALIDATE CONSTRAINT chk_orders_total_cents_not_null;

-- Step 3c: In PostgreSQL 12+, SET NOT NULL sees the validated CHECK constraint
-- and skips the full-table scan completely (sub-millisecond lock)
SET lock_timeout = '3s';
ALTER TABLE orders
  ALTER COLUMN total_cents SET NOT NULL;

ALTER TABLE orders
  DROP CONSTRAINT chk_orders_total_cents_not_null;
```

Ekhane `FOR UPDATE SKIP LOCKED` backfill worker ke live user update er sathe deadlock korte dey na. Ar Phase 3 er `NOT VALID` + `VALIDATE CONSTRAINT` trick ta senior PostgreSQL engineers er sobcheye important weapon: direct `ALTER COLUMN SET NOT NULL` 100 million row er table e 40 second er jonno `ACCESS EXCLUSIVE` lock dhore pura site down kore dito, kintu validated check constraint er karone PostgreSQL full scan skip kore 2 millisecond e `NOT NULL` apply kore!

## 5. System Designer's Trade-offs

Kon deployment strategy select korben ta depend kore apnar availability SLO, budget, traffic volume, ar stateful requirements er upor. Nicher matrix ta sob core strategies er trade-off summarize kore.

| Strategy | Downtime | Extra Compute Cost | Blast Radius | Rollback Speed | DB Schema Requirement | Best For |
|---|---|---|---|---|---|---|
| **Recreate** | High (15–60s+) | 0% (1x) | 100% | Slow (redeploy) | None (no dual version) | Dev/staging, internal batch jobs, singleton hardware locks |
| **Rolling Update** | Zero (with proper probes) | Low (10–25%) | Medium (1/N pods) | Medium (2–5 min) | N and N-1 compatible | Default stateless microservices with moderate SLO |
| **Blue-Green** | Zero | High (100% / 2x) | 100% after switch | Instant (1–5s) | N and N-1 compatible | High-risk major upgrades, regulated releases needing instant cutover |
| **Canary (Automated)** | Zero | Very Low (5–10%) | Tiny (1–5%) | Fast (5–30s) | N and N-1 compatible | High-traffic (> 20 RPS) Tier-1 APIs with mature Prometheus SLOs |
| **Feature Flags & Dark Launch** | Zero | Low (flag infra + shadow) | Targeted (1 user to 100%) | Instant (< 1s) | N and N-1 compatible | Product experiments, risky algorithm rewrites, business-controlled launches |

### Decision Guide

**When to use each approach:**
- **Rolling Update:** Default starting point for 80% backend services. Zero extra infra complexity, built right into Kubernetes, ECS, ar Cloud Run.
- **Blue-Green:** Jokhon instant 100% rollback critical (jemon payment gateway runtime upgrade ba major framework version jump) ar duita version eksathe real user traffic share kora risky (e.g., frontend asset hash mismatch without sticky routing).
- **Automated Canary:** Jokhon apnar Tier-1 service e sufficient traffic (> 20 RPS) ar solid [observability & SLO metrics](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) ache. Ete bug 1–5% user er moddhei automatically catch hoye abort hoy.
- **Feature Flags + Dark Launches:** Jokhon code merge frequency high (trunk-based development), product team marketing launch time control korte chay, ba notun recommendation/search engine er accuracy real traffic e silently benchmark korte hoy.

**When NOT to use:**
- **Canary** use korben na low-traffic (< 5 RPS) service e ba jekhane reliable error/latency metrics nei — statistical noise e continuous false rollbacks hobe ar engineering velocity noshto hobe.
- **Blue-Green** use korben na massive GPU/RAM-heavy stateful clusters e jekhane temporary 2x capacity cloud quota ba FinOps budget cross kore.
- **Feature Flags** use korben na core infrastructure changes (jemon OS kernel patch, TLS library upgrade, container base image swap) er jonno — oigulo Canary/Blue-Green diye handle korte hoy.

**Pros of Progressive Delivery (Canary + Flags):**
- Blast radius 100% theke 1–5% e namiye ane.
- Error budget protection: automated analysis manush ghumiye thakleo faulty deploy abort kore.
- Engineering velocity bare: developers confident thake je mistake holeo 1 second e kill switch off kora jabe.

**Cons:**
- Higher operational complexity: Ingress/Service Mesh weight routing, Prometheus metrics hygiene, ar flag governance maintain korte hoy.
- Longer total rollout duration: ekta canary deploy 5m + 10m + 10m = 25+ minute nite pare, fole fast emergency hotfix er jonno explicit "fast-track / skip-analysis" escape hatch rakhte hoy.
- Combinatorial testing explosion: 15 ta active feature flag mane 32,768 ta possible runtime state! Regular flag cleanup enforce na korle codebase unmaintainable hoye jay.

**Alternatives:**
- **Cell-Based / Ring Deployments (AWS / Azure style):** Global scale e single cluster canary enough na. Deployment prothom internal employees (Ring 0), tarpor single small region/cell (Ring 1, e.g., `ap-southeast-3`), tarpor remaining regions e staged bake time (2–12 hours) diye roll out kora hoy jate global outage impossible hoy.
- **Immutable VM / AMI Replacement (AWS ASG Instance Refresh):** Kubernetes chara EC2 fleet e Packer diye pre-baked AMI banano hoy ar Auto Scaling Group rolling/blue-green refresh chalano hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real production outage postmortems e deployment pipeline er je 5 ta mistake sobcheye beshi dekha jay, segulo niche symptom theke fix porjonto breakdown kora holo.

### Pitfall 1: Zero-Downtime Rolling Update Still Drops 502 Errors
- **Symptom:** Prottek rolling deploy e 10–50 ta HTTP `502 Bad Gateway` ba `ECONNRESET` error spike kore, jodio `maxUnavailable: 0` ar `readinessProbe` configured ache.
- **Root cause:** Kubernetes pod delete korle `SIGTERM` pathano ar Ingress/kube-proxy er routing table theke pod IP remove howa parallel e (asynchronously) hoy. App `SIGTERM` peye 50ms e server close kore dey, kintu load balancer aro 2–5 second oi pod e notun request pathate thake.
- **Fix:** Container e `preStop` hook (`sleep 10` ba `sleep 15`) add korun jate app `SIGTERM` pawar agei load balancer endpoint drain hoye jay. Sathe app e graceful shutdown implement korun ja active keep-alive connections finish kore exit korbe (`terminationGracePeriodSeconds` > `preStop` + max request timeout).

### Pitfall 2: Destructive Migration Breaks Emergency Rollback
- **Symptom:** `v2` deploy er 8 minute por checkout error rate 4% e uthe gelo. On-call engineer `v1` e rollback korlo, kintu error rate komar bodole **100%** e jump korlo (`ERROR: column "discount_code" does not exist`).
- **Root cause:** `v2` release er sathei `ALTER TABLE DROP COLUMN` ba column rename run kora hoyechilo. Rollback korar por `v1` purano column query korte giye crash korche.
- **Fix:** Strictly **Expand-and-Contract** enforce korun. Kono destructive DDL (`DROP COLUMN`, `RENAME`, `ALTER TYPE`) kokhono app release er same PR ba same week e run korben na. CI pipeline e migration linter (jemon Squawk ba Strong Migrations) add korun ja unsafe DDL merge block korbe.

### Pitfall 3: Long-Running Query + DDL Lock Queue Outage
- **Symptom:** Ekta tiny `ALTER TABLE orders ADD COLUMN foo TEXT;` (ja 5ms lagar kotha) run korar 30 second por pura production database freeze hoye gelo ebong connection pool 100% exhausted.
- **Root cause:** Ekta analytics query `orders` table e 10 minute dhore `ACCESS SHARE` lock dhore chilo. `ALTER TABLE` `ACCESS EXCLUSIVE` lock er jonno wait queue te daralo — ar PostgreSQL lock queue FIFO howay tar pore asha **sob normal `SELECT`/`INSERT`/`UPDATE`** query queue er pichone atke gelo!
- **Fix:** Sob DDL migration script er shurute `SET lock_timeout = '3s';` set korun. Lock na pele migration safely fail hobe ar retry loop e 30 second por abar try korbe — production traffic kokhono queue-block hobe na.

### Pitfall 4: Canary False Rollbacks & Metric Blindness
- **Symptom:** Canary deployment bar bar randomly abort hocche even when code e kono bug nei — othoba ulto dike bug thaka shotteo canary 100% promote hoye jacche.
- **Root cause:** Low-traffic endpoint e 5% canary te matro 15 ta request ashe (1 ta client timeout = 6.6% error rate -> false abort). Ar onno dike shudhu HTTP `200 OK` status check korle business logic bug (jemon HTTP 200 with empty JSON `[]` or payment decline spike) dhora pore na.
- **Fix:** Canary traffic minimum sample count enforce korun (e.g., `sum(rate(...)) > 50` na hole analysis extend/skip). HTTP 5xx ar p99 latency er pashe at least 1–2 ta **business SLI** (checkout success rate, non-empty search results) add korun.

### Pitfall 5: Feature Flag Zombie Debt & Accidental Flag Reuse
- **Symptom:** Ekta 8-month purano feature flag accidental toggle howay production er purano dead code path activate hoye data corruption korlo.
- **Root cause:** Release flags 100% rollout howar por codebase theke remove kora hoy ni. Purano code path testing o hoy ni, ar keu dashboard theke purano flag disable koray dead branch live hoye geche.
- **Fix:** Prottek release flag create korar shomoy **expiration date (max 30 days)** ar owner tag mandatory korun. Automated CI/Jira bot diye expired flag cleanup ticket auto-create korun, ar permanent operational kill switches ke release toggles theke alada namespace e rakhun.

### 1-Minute Cheat Sheet

- **Decouple Deploy from Release:** Code deploy (infra event) ar user feature exposure (business event) ke feature flags diye alada rakhun.
- **Recreate vs Rolling:** Recreate = guaranteed downtime (only dev/singletons); Rolling = zero downtime with `maxUnavailable: 0`, `readinessProbe`, ar `preStop` sleep.
- **Blue-Green Cutover:** Instant 1–5s rollback dey kintu 2x compute cost lage; cutover sobshomoy Load Balancer/Ingress level e korun, DNS TTL er bhoroshay na.
- **Automated Canary:** 1–5% traffic diye shuru kore Prometheus Golden Signals (5xx, p99, business SLI) check kore progressively `5% -> 25% -> 50% -> 100%` promote ba auto-abort korun.
- **Deterministic Bucketing:** Feature flag percentage rollout e `SHA-256(flagKey + ":" + userId) % 10000` use korun jate user experience sticky ar monotonic thake.
- **Safe Dark Launches:** Shudhu read-only/idempotent requests shadow korun, `x-shadow-traffic` header diye downstream side effects disable korun, ar strict timeout diye live latency protect korun.
- **Immutable Artifacts & GitOps:** Sobshomoy image digest (`@sha256:...`) deploy korun; GitOps cluster e `kubectl rollout undo` na kore `git revert` diye rollback korun.
- **N and N-1 Compatibility:** Live DB schema, Redis cache keys (`v2:key`), ar Kafka/SQS event payloads sobshomoy eksathe current ar previous version support korte hobe.
- **Expand-and-Contract DB Migrations:** 4 dhape schema change korun — Expand (nullable/concurrent index) -> Dual-write & throttled backfill -> Validate (`NOT VALID` + `VALIDATE CONSTRAINT`) & switch reads -> Contract (drop old column later).
- **PostgreSQL Lock Safety:** Prottek DDL migration e `SET lock_timeout = '3s'` ar `CREATE INDEX CONCURRENTLY` mandatory korun, ar kokhono app pod startup script theke migration run korben na.
