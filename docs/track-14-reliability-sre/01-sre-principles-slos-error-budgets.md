---
title: "SRE Principles, SLOs & Error Budgets"
description: "Quantify reliability with SLIs, SLOs, SLAs, error budget policies, burn-rate alerts, and toil reduction to balance stability and feature velocity."
---

# SRE Principles, SLOs & Error Budgets

> Protita production system kokhono na kokhono fail korbe — ei module e shikhben kibhabe Site Reliability Engineering (SRE), SLO, ar Error Budget diye "koto-tuku reliability enough" ta mathematically define kore fast feature shipping ar rock-solid stability duitai maintain kora jay.

**Prerequisites:** [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) · [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) · [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)

## 1. Core Intuition & Problem Statement

Chinta korun apnar e-commerce platform er kotha. Product team proti shoptah e 15 ta notun feature ship korte chay — checkout discount, instant wallet, recommendation widget. Onno dike Operations team chay kono release na hok, karon proti Friday deploy er por rat 2 tay pager baje ar database CPU 98% e chole jay. Product team bole, "Ops team innovation slow kore dichhe." Ops team bole, "Dev team broken code prod e throw kore chole jay."

Ei classic **Dev vs Ops incentive mismatch** holo traditional software delivery er shobcheye boro problem. Ekhane keu-i objectively bolte pare na system "sufficiently reliable" kina. Keu chay 100% uptime, abar keu chay zero release friction. Google ei conflict solve korar jonno **Site Reliability Engineering (SRE)** discipline introduce kore — jekhane operations ke ekta software engineering problem hishebe treat kora hoy, ar reliability ke gut-feeling er bodole strict math diye measure kora hoy.

### Simple Analogy: Airline Safety & Fuel Budget

Ekta commercial airline chinta korun. Flight 100% zero-risk korte chaile kono plane-i runway theke urbe na. Abar kono safety limit na rakhle accident hobe. Tai aviation industry strict numerical thresholds set kore — engine inspection interval, reserve fuel margin, ar acceptable weather minimums. Reserve fuel jodi threshold er niche neme jay, pilot detour cancel kore straight safe airport e land kore.

Software e **SLO (Service Level Objective)** holo apnar target reliability bar, ar **Error Budget** holo sei reserve margin. Budget thakle apni risky feature launch, database migration, ba [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) experiment chalate parben. Budget shesh hoye gele feature release pause kore reliability work prioritize korte hobe.

### What Breaks Without SRE & Error Budgets

1. **The 100% Reliability Fallacy:** 99.9% theke 99.99% uptime e jete infrastructure ar engineering cost pray 10x bere jay. Ar user ra nijeder mobile network ba ISP er karone kokhono-i 100% availability experience kore na (consumer internet reliability around 99.5%–99.9%). Excess reliability build korte giye team business features ship korar shomoy haray.
2. **Alert Fatigue & Pager Burnout:** Clear user-impacting SLO na thakle team CPU 80% ba disk 75% er moto noisy infra metric e alert set kore. Engineer ra dine 40 ta false-positive page peye real outage ignore kore fele.
3. **Endless Toil:** Manual restart, ticket-driven config update, ar ad-hoc log grep korte korte ops team er 80% time noshto hoy — system grow korar sathe sathe linear headcount barate hoy.
4. **Political Release Battles:** Outage hole "deploy freeze koro" bole emotional decision neya hoy, kintu kokhon freeze lift hobe tar kono objective rule thake na.

Real-world production systems e Google Search, Stripe Payment APIs, Cloudflare Edge, ar AWS DynamoDB shobai explicit SLIs, internal SLOs, ar automated error-budget burn-rate alerting use kore feature velocity ar reliability balance kore.

## 2. Architecture & Visual Diagram

SRE kono one-time document na — eta ekta continuous **closed-loop control system**. Production traffic theke raw telemetry ashbe, shekhan theke user-centric SLI compute hobe, SLO target er sathe compare kore remaining Error Budget ar Burn Rate calculate hobe, ar shei signal automatically decide korbe CI/CD pipeline feature ship korbe naki team reliability sprint e dhukbe.

```mermaid
flowchart TD
    Traffic["Production User Traffic"] --> Edge["Load Balancer & API Gateway"]
    Edge --> App["Backend Services"]
    Edge --> Telemetry["Metrics & Telemetry Pipeline (Prometheus)"]
    App --> Telemetry

    Telemetry --> SLI["SLI Calculation (Good Events / Valid Events)"]
    SLI --> Eval["SLO & Error Budget Evaluator (30-Day Rolling Window)"]

    Eval --> BurnAlert["Multi-Window Burn Rate Alerting"]
    Eval --> PolicyGate["Error Budget Policy Engine"]

    BurnAlert -->|"High Burn (14.4x)"| OnCall["Page On-Call Engineer"]
    BurnAlert -->|"Slow Burn (1x - 3x)"| Ticket["Create Engineering Ticket"]

    PolicyGate -->|"Budget > 20% Remaining"| Ship["Normal Feature Velocity & Experiments"]
    PolicyGate -->|"Budget Exhausted (<= 0%)"| Freeze["Feature Freeze & P0 Reliability Sprint"]

    OnCall --> Postmortem["Blameless Postmortem & Action Items"]
    Freeze --> ToilAuto["Toil Automation & Resilience Hardening"]
    Postmortem --> ToilAuto
    ToilAuto --> App
    Ship --> App
```

### Diagram Walkthrough

1. **Measurement Layer (`Edge` & `App` → `Telemetry`):** Request latency ar status code load balancer ba edge layer theke collect kora hoy, jate app crash kore request drop korleo telemetry miss na hoy. Metrics collection er details [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) e cover kora hoyeche.
2. **SLI & SLO Evaluation (`SLI` → `Eval`):** Raw counter guloke `good_events / valid_events` ratio te convert kore 30-day rolling window er SLO target (jemon 99.9%) er against e evaluate kora hoy.
3. **Dual Action Paths (`BurnAlert` & `PolicyGate`):**
   - **Fast operational loop:** Burn rate spike korle (jemon 1 hour e 2% monthly budget shesh) on-call engineer ke page pathay, jate budget purata burn hoyar agey incident mitigate kora jay.
   - **Strategic governance loop:** Remaining error budget policy engine e feed hoy. Budget healthy thakle CI/CD release smoothly chole; budget exhaust hoye gele non-critical feature release pause hoy ar team P0 reliability fix ar toil elimination e focus kore.
4. **Feedback Closure (`Postmortem` & `ToilAuto` → `App`):** Incident theke pawa action items ([Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)) ar resilience patterns ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)) directly backend e deploy hoy, ja future burn rate komay.

## 3. Deep Dive & Working Mechanism

### 3.1 SLI Selection: Measuring What Users Actually Feel

Ekta **Service Level Indicator (SLI)** holo service er reliability er ekta carefully defined quantitative measurement. Sob SLI ke standardized ratio te express kora best practice:

```text
SLI = (Number of Good Events / Number of Valid Events) * 100%
```

Keno ratio, ar keno raw average na? Karon average latency outlier hide kore fele (99 ta request 20ms ar 1 ta request 10,000ms hole average matro 119ms dekhay, kintu p99 user 10 second wait korche). Ratio-based SLI cleanly aggregate kora jay multiple clusters ar time windows across e.

#### Core SLI Archetypes by System Type

| System Type | Primary SLIs | Example Good Event Definition |
|---|---|---|
| Request-Driven APIs (REST/gRPC) | Availability, Latency, Quality | HTTP response not `5xx` AND latency `<= 300ms` |
| Data Processing Pipelines | Freshness, Coverage, Correctness | Partition processed within `15 minutes` with valid schema |
| Storage Systems (DB / Object Store) | Availability, Latency, Durability | Written bytes readable without corruption on subsequent GET |
| Async Queues & Workers | Throughput, Delivery Latency | Job dequeued and completed within `60 seconds` of enqueue |

#### 4 Rules for Choosing High-Signal SLIs

1. **Measure as close to the user as possible:** Server-side metric dekhaite pare 100% success, kintu load balancer TLS handshake drop korche ba DNS resolve hochhe na. Best measurement hierarchy: **Client-side instrumentation** (RUM / mobile SDK) → **Synthetic external probes** → **Edge / Load Balancer logs** ([Load Balancing](/track-02-networking/06-load-balancing)) → **Application server metrics**.
2. **Exclude invalid events carefully:** Client-side bad input (`400 Bad Request`, `401 Unauthorized`, `404 Not Found`) user bug, server reliability failure na — tai eguloke `5xx` error hishebe count kora jabe na. Health-check endpoints (`/healthz`) ar bot traffic o valid user events theke exclude korte hobe, nahole artificial high traffic apnar availability inflate kore dibe.
3. **Keep 3 to 5 SLIs per critical user journey (CUJ):** 25 ta SLI track korle kono ektao actionable thake na. Ekta e-commerce checkout CUJ er jonno 2 ta SLI-i enough: Checkout Availability ar Checkout Latency.
4. **Use histograms, never averages:** Latency SLI er jonno Prometheus histogram buckets (`le="0.3"`) use korun jate exact fraction of requests under 300ms count kora jay.

### 3.2 Writing Effective SLOs

**Service Level Objective (SLO)** holo ekta SLI er upor set kora target value plus ekta specific time window:

```text
SLO = Target % of Good Events over Compliance Window
Example: 99.9% of valid /v1/checkout POST requests succeed (non-5xx) over a rolling 30-day window.
```

#### The Math of "Nines" (Downtime & Error Allowances)

Availability targets er basics [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) e discuss kora hoyeche; SRE perspective e amra etake monthly ar quarterly **Error Budget** e translate kori:

| SLO Target | Error Budget % | Max Downtime / 30 Days | Max Bad Requests per 10M Requests | Typical Use Case |
|---|---|---|---|---|
| 99.0% (2 nines) | 1.0% | 7 hours 12 minutes | 100,000 | Internal admin tools, dev portals |
| 99.9% (3 nines) | 0.1% | 43 minutes 12 seconds | 10,000 | Standard SaaS APIs, e-commerce browsing |
| 99.95% (3.5 nines) | 0.05% | 21 minutes 36 seconds | 5,000 | Checkout APIs, B2B production workloads |
| 99.99% (4 nines) | 0.01% | 4 minutes 19 seconds | 1,000 | Payment gateways, auth services, core infra |
| 99.999% (5 nines) | 0.001% | 25.9 seconds | 100 | Global DNS, telecom core, multi-region active-active |

#### Rolling Window vs Calendar Window

- **Rolling Window (e.g. trailing 28 or 30 days):** Engineering operations er jonno best. 28 days (4 full weeks) prefer kora hoy karon protita window e exact 4 ta weekend ar 20 ta weekday thake — traffic seasonality distortion hoy na. Rolling window e month-end cliff nei.
- **Calendar Window (e.g. 1st to 30th of month):** Legal SLA ar billing credit calculation er jonno use hoy. Problem holo: 29 tarikh e boro outage holeo 1 tarikh sokale budget magically 100% reset hoye jay, ja false sense of security dey.

#### Composite SLOs & Dependency Math

Apnar Checkout Service jodi serial-e 3 ta downstream dependency call kore — Auth (99.95%), Inventory DB (99.95%), ar Payment Provider (99.9%) — tahole kono resilience pattern chara apnar theoretical ceiling holo:

```text
Composite Availability = 0.9995 * 0.9995 * 0.999 = 0.9980 (99.80%)
```

Apni kokhono-i apnar critical synchronous dependency er cheye higher SLO promise korte parben na — unless apni fallback, caching, async queuing, ba multi-provider failover add koren ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns), [High Availability & DR](/track-14-reliability-sre/04-high-availability-disaster-recovery)).

### 3.3 SLAs and Financial Penalties

**Service Level Agreement (SLA)** holo apnar company ar paying customer er moddhe ekta legally binding contract. Ekhane specify thake: jodi agreed reliability miss hoy, tahole ki **consequence** hobe (generally service credits, refund, ba contract termination right).

Key relationship: **SLA must ALWAYS be strictly looser than your internal SLO.**

- **Internal SLO:** 99.95% (21.6 min/month budget) — engineering team ekhane react kore.
- **External SLA:** 99.9% (43.2 min/month allowance) — legal contract ekhane trigger hoy.

Ei 0.05% buffer zone apnake breathing room dey. Internal SLO breach holeo apni customer ke penalty deyar agei system fix korte parben.

Typical enterprise cloud SLA credit schedule (AWS/GCP style):
- Monthly uptime `< 99.9%` but `>= 99.0%`: **10% service credit**
- Monthly uptime `< 99.0%` but `>= 95.0%`: **25% service credit**
- Monthly uptime `< 95.0%`: **100% service credit**

**Important legal & engineering detail:** SLA te measurement rules crystal clear thakte hoy — scheduled maintenance windows exclude hobe kina, customer-induced rate-limit (`429`) ba DDoS excluded kina, ar credit auto-applied hobe naki customer ke 30 diner moddhe claim submit korte hobe. Engineers define SLIs and SLOs; Product and Legal own SLAs.

### 3.4 Error Budgets, Burn Rates & Governance Policies

**Error Budget** holo `100% - SLO`. Jodi 30-day availability SLO hoy 99.9% ar monthly valid traffic hoy 100,000,000 requests, tahole apnar Error Budget holo **100,000 failed requests**.

#### Burn Rate Math: Detecting Fast Bleeding Early

Error budget ekti slow lagging metric jodi apni shudhu total remaining % dekhen. Dhorun apnar site ekhon 100% down. 99.9% monthly SLO te apnar 43.2 min budget ache. Apni jodi budget 0% hobar jonno wait koren, tahole 43 minute por page paben — tokhon already puro masher budget shesh!

Ei problem solve kore **Burn Rate** — apni apnar allowed rate er tulonay koto gun faster error budget khoroch korchen:

```text
Burn Rate = Observed Error Rate / (1 - SLO Target)
```

Example: SLO = `99.9%` (allowed error rate = `0.001` or `0.1%`).
- Observed error rate `0.1%` → Burn Rate = **1x** (30 din e 100% budget shesh hobe).
- Observed error rate `1.44%` → Burn Rate = **14.4x** (matro 50 hour e 100% budget shesh, ar **1 hour e 2% budget shesh**).
- Observed error rate `0.6%` → Burn Rate = **6x** (6 hour e **5% budget shesh**).

Google SRE Workbook er industry-standard **Multi-Window, Multi-Burn-Rate (MWMBR)** alerting table:

| Severity | Budget Consumed | Burn Rate | Long Window | Short Window (1/12th) | Action |
|---|---|---|---|---|---|
| Page (Critical) | 2% | 14.4x | 1 hour | 5 minutes | Immediate PagerDuty wake-up |
| Page (High) | 5% | 6x | 6 hours | 30 minutes | Immediate PagerDuty wake-up |
| Ticket (Warning) | 10% | 3x | 1 day | 2 hours | Next-business-day Jira ticket |
| Ticket (Slow Leak) | 10% | 1x | 3 days | 6 hours | Backlog investigation |

**Keno Dual Window (Long + Short)?** Short window (jemon 5m) check kore problem ta *ekhono active ache kina*. Jodi 45 minute age 2 minute er ekta brief spike hoye already resolve hoye giye thake, tahole 1h window high thakleo 5m window clean thakbe — tai false-positive page bondho hoy ar alert fast auto-resolve hoy.

#### Error Budget Policy State Machine

Ekta Error Budget meaningless jodi sheta exhaust hole kono real organizational action na neya hoy. Product Lead, Engineering Manager, ar SRE Lead milito bhabe ekta written **Error Budget Policy** sign-off kore:

```mermaid
stateDiagram-v2
    [*] --> Healthy: "Remaining > 50%"
    Healthy --> Caution: "Remaining <= 50% or 6x Burn"
    Caution --> Healthy: "30-Day Window Recovers > 50%"
    Caution --> Frozen: "Remaining <= 0%"
    Healthy --> Frozen: "Catastrophic Incident (> 20% Burn in 1 Event)"
    Frozen --> RecoveryAudit: "Postmortem Completed & P0 Fixes Deployed"
    RecoveryAudit --> Caution: "Budget > 0% & Burn Rate < 1x"
```

1. **Healthy (`> 50%` remaining):** Full feature velocity. Canary deploys, A/B experiments, schema migrations, ar scheduled chaos experiments allowed.
2. **Caution (`1%–50%` remaining):** Extra scrutiny on risky changes. Mandatory canary rollout with automated rollback ([Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies)), ar engineering capacity er 20%–30% reliability debt e shift hoy.
3. **Frozen (`<= 0%` remaining):** Non-critical feature launches paused. Shudhu P0 security patches, rollback commits, ar reliability-improving PRs merge hote parbe. Single incident e jodi `> 20%` monthly budget burn hoy, tahole mandatory blameless postmortem with at least 1 P0 preventative action item required.
4. **Escalation Path:** Jodi Product Leadership business deadline er karone frozen state e release korte chay, tahole VP/CTO level explicit risk sign-off lagbe — jate tradeoff ta hidden na theke transparent hoy.

### 3.5 Toil Reduction: Engineering Over Manual Labor

SRE er core philosophy holo: **treat operations as a software engineering problem**. Ekhane **Toil** bolte shudhu "boring kaj" bujhay na — toil er 6 ta strict technical property ache:

1. **Manual:** Human keyboard/click execution lage (jemon script manually run kora).
2. **Repetitive:** Bar bar korte hoy (ekbar notun cluster setup kora toil na; proti shoptah e manually tenant onboard kora toil).
3. **Automatable:** Human judgment lage na; software diye reliably kora possible.
4. **Tactical / Interrupt-Driven:** Reactive kaj (alerts handle kora, manual cache flush) ja planned engineering work interrupt kore.
5. **No Enduring Value:** Kaj ta korar por system ager cheye bhalo hoy na — shudhu status quo maintain hoy.
6. **O(n) Scaling:** Traffic, service count, ba customer 2x barle ei kaj o 2x bare.

#### The 50% Engineering Cap

Google SRE er golden rule: **SRE team er maximum 50% time operations ar toil e jabe; minimum 50% time oboshshoi software engineering project e jete hobe** (automation, self-service tooling, capacity planning, observability improvements). Jodi kono team er toil 50% cross kore, tahole excess operational load back to the product development team e shift kora hoy (jemon pager rotation share kora) jotokkhon na root cause automate hoy.

Real-world toil elimination examples:
- Manual Kubernetes pod restart on OOM → Memory leak fix + automated HPA/VPA tuning + graceful [Load Shedding](/track-14-reliability-sre/03-load-shedding-backpressure).
- Manual SSL certificate renewal tickets → cert-manager / ACME automated rotation.
- Manual database shard rebalancing → Self-service GitOps workflow ([CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines)).

### 3.6 Balancing Reliability vs Feature Velocity

Reliability ar Feature Velocity kono enemies na — tara ek-i coin er dui pash. Error budget holo tader **shared currency**.

- **Over-spending error budget (too fast):** Users churn kore, on-call engineers burn out hoy, ar tech debt compound hoye future velocity zero te namiye ane.
- **Under-spending error budget (too cautious):** Apnar SLO jodi 99.9% hoy kintu past 6 month e apnar actual uptime 99.999% thake, eta always bhalo khobor na! Etar mane hoy apni unnecessarily slow release korchen (competitors egiye jachhe), othoba downstream consumers apnar unwritten 99.999% behavior er upor depend kore felche (**implicit contract trap**). Google Chubby lock service er famous example: Chubby eto beshi reliable chilo je dependent teams failure handling code likha bondho kore diyechilo — tai SRE ra intentionally planned downtime inject kore tader actual SLO enforce korto!

**Healthy SRE target:** Protita quarter e error budget er **30%–70%** purposefully spend korun — rapid deployments, database upgrades, load tests ([Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing)), ar controlled experiments er madhyome.

## 4. Practical Examples (Code / SQL / Config)

<SloBurnRateCalculator />

### 4.1 Prometheus Multi-Window Multi-Burn-Rate SLO Rules

Production e raw metric theke direct alert query chalale Prometheus slow hoye jay. Best practice holo age **recording rules** diye multi-window error ratios pre-compute kora, tarpor **alerting rules** e dual-window burn rate check kora. Niche Checkout API (`99.9%` availability SLO, allowed error ratio `0.001`) er production-ready Prometheus YAML config deya holo:

```yaml
# prometheus-slo-rules.yaml
# Service: checkout-api | Availability SLO: 99.9% (30-day rolling window)
# Allowed error budget ratio = 1 - 0.999 = 0.001
groups:
  - name: checkout_api_sli_recordings
    interval: 30s
    rules:
      # Pre-compute 5m, 30m, 1h, and 6h error ratios (5xx / valid requests)
      # Excludes /healthz probes and counts only server-side 5xx as bad events
      - record: sli:checkout_api:error_ratio:5m
        expr: |
          sum(rate(http_requests_total{service="checkout-api",path!="/healthz",status=~"5.."}[5m]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api",path!="/healthz"}[5m])), 1e-9)

      - record: sli:checkout_api:error_ratio:30m
        expr: |
          sum(rate(http_requests_total{service="checkout-api",path!="/healthz",status=~"5.."}[30m]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api",path!="/healthz"}[30m])), 1e-9)

      - record: sli:checkout_api:error_ratio:1h
        expr: |
          sum(rate(http_requests_total{service="checkout-api",path!="/healthz",status=~"5.."}[1h]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api",path!="/healthz"}[1h])), 1e-9)

      - record: sli:checkout_api:error_ratio:6h
        expr: |
          sum(rate(http_requests_total{service="checkout-api",path!="/healthz",status=~"5.."}[6h]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api",path!="/healthz"}[6h])), 1e-9)

      # Remaining 30-day error budget fraction (1.0 = 100% left, 0.0 = exhausted, <0 = overspent)
      - record: slo:checkout_api:error_budget_remaining:30d
        expr: |
          1 - (
            (
              sum(increase(http_requests_total{service="checkout-api",path!="/healthz",status=~"5.."}[30d]))
              /
              clamp_min(sum(increase(http_requests_total{service="checkout-api",path!="/healthz"}[30d])), 1)
            )
            / 0.001
          )

  - name: checkout_api_slo_alerts
    rules:
      # Critical Page: 14.4x burn rate consumes 2% of 30d budget in 1 hour
      # Dual window (1h AND 5m) prevents paging on already-recovered spikes
      - alert: CheckoutApiFastBurnCritical
        expr: |
          (
            sli:checkout_api:error_ratio:1h > (14.4 * 0.001)
            and
            sli:checkout_api:error_ratio:5m > (14.4 * 0.001)
          )
        for: 2m
        labels:
          severity: page
          service: checkout-api
          slo: availability-99.9
        annotations:
          summary: "Checkout API burning error budget at >14.4x rate (2% monthly budget/hr)"
          runbook_url: "https://runbooks.internal/checkout-api/availability-fast-burn"

      # High Page: 6x burn rate consumes 5% of 30d budget in 6 hours
      - alert: CheckoutApiSustainedBurnHigh
        expr: |
          (
            sli:checkout_api:error_ratio:6h > (6 * 0.001)
            and
            sli:checkout_api:error_ratio:30m > (6 * 0.001)
          )
        for: 5m
        labels:
          severity: page
          service: checkout-api
          slo: availability-99.9
        annotations:
          summary: "Checkout API burning error budget at >6x rate (5% monthly budget in 6h)"
          runbook_url: "https://runbooks.internal/checkout-api/availability-sustained-burn"
```

**Kibhabe kaj kore:** Ekhane `clamp_min(..., 1e-9)` zero-traffic shomoye `NaN` (division by zero) prevent kore. `CheckoutApiFastBurnCritical` rule ta tokhoni page korbe jokhon last 1 hour *ebong* last 5 minute duitai `1.44%` error rate cross korbe. Incident fix korar 5 minute er moddhei alert automatically resolve hoye jabe.

### 4.2 Automated Error Budget CI/CD Release Gate (TypeScript)

Error budget policy jodi shudhu wiki page e thake, tahole keu follow kore na. Production teams eta directly CI/CD deployment pipeline e enforce kore. Niche ekta TypeScript CLI gate deya holo ja deploy korar age Prometheus query kore decide kore: normal deploy allow korbe, canary-only mode e pathabe, naki feature deploy block korbe (emergency reliability fixes chara):

```ts
// scripts/error-budget-gate.ts (Node.js 20+, strict TypeScript)

const PROMETHEUS_TIMEOUT_MS = 5_000;
const CAUTION_BUDGET_THRESHOLD = 0.20; // 20% remaining error budget
const MAX_ALLOWED_ACTIVE_BURN_RATE = 6.0; // Block deploys during active 6x burn

type ReleaseDecision = "ALLOW_DEPLOY" | "CANARY_ONLY" | "FREEZE_NON_CRITICAL";

interface GateConfig {
  prometheusUrl: string;
  serviceName: string;
  sloTarget: number; // e.g., 0.999 for 99.9%
  isEmergencyFix: boolean;
}

interface GateResult {
  decision: ReleaseDecision;
  remainingBudgetPct: number;
  activeBurnRate1h: number;
  reason: string;
}

interface PromVectorResponse {
  status: "success" | "error";
  data?: {
    result: Array<{ value: [number, string] }>;
  };
  error?: string;
}

async function queryPrometheusScalar(baseUrl: string, promql: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROMETHEUS_TIMEOUT_MS);

  try {
    const url = new URL("/api/v1/query", baseUrl);
    url.searchParams.set("query", promql);

    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Prometheus HTTP ${response.status} for query: ${promql}`);
    }

    const body = (await response.json()) as PromVectorResponse;
    if (body.status !== "success" || !body.data || body.data.result.length === 0) {
      throw new Error(`No metric data returned for query: ${promql}`);
    }

    const parsed = Number.parseFloat(body.data.result[0].value[1]);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Non-finite metric value for query: ${promql}`);
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export async function evaluateReleaseGate(config: GateConfig): Promise<GateResult> {
  const allowedErrorRatio = 1 - config.sloTarget;
  if (allowedErrorRatio <= 0 || allowedErrorRatio >= 1) {
    throw new Error(`Invalid SLO target: ${config.sloTarget}`);
  }

  // Fetch 30-day remaining budget and current 1h error ratio in parallel
  const [remainingBudgetRatio, errorRatio1h] = await Promise.all([
    queryPrometheusScalar(
      config.prometheusUrl,
      `slo:${config.serviceName}:error_budget_remaining:30d`,
    ),
    queryPrometheusScalar(
      config.prometheusUrl,
      `sli:${config.serviceName}:error_ratio:1h`,
    ),
  ]);

  const activeBurnRate1h = errorRatio1h / allowedErrorRatio;
  const remainingBudgetPct = Math.round(remainingBudgetRatio * 10_000) / 100;

  // Emergency P0 fixes and rollbacks always bypass the freeze
  if (config.isEmergencyFix) {
    return {
      decision: "ALLOW_DEPLOY",
      remainingBudgetPct,
      activeBurnRate1h,
      reason: "Emergency reliability/security fix bypasses error budget freeze.",
    };
  }

  // Active severe incident: never pile new feature deploys onto a burning service
  if (activeBurnRate1h >= MAX_ALLOWED_ACTIVE_BURN_RATE) {
    return {
      decision: "FREEZE_NON_CRITICAL",
      remainingBudgetPct,
      activeBurnRate1h,
      reason: `Active 1h burn rate (${activeBurnRate1h.toFixed(2)}x) exceeds limit (${MAX_ALLOWED_ACTIVE_BURN_RATE}x).`,
    };
  }

  // Budget exhausted over 30-day window
  if (remainingBudgetRatio <= 0) {
    return {
      decision: "FREEZE_NON_CRITICAL",
      remainingBudgetPct,
      activeBurnRate1h,
      reason: "30-day error budget exhausted. Prioritize reliability work and postmortem actions.",
    };
  }

  // Low budget zone: restrict to progressive canary with automated rollback
  if (remainingBudgetRatio < CAUTION_BUDGET_THRESHOLD) {
    return {
      decision: "CANARY_ONLY",
      remainingBudgetPct,
      activeBurnRate1h,
      reason: `Remaining budget (${remainingBudgetPct}%) is below 20% caution threshold.`,
    };
  }

  return {
    decision: "ALLOW_DEPLOY",
    remainingBudgetPct,
    activeBurnRate1h,
    reason: `Healthy error budget (${remainingBudgetPct}% remaining, ${activeBurnRate1h.toFixed(2)}x burn).`,
  };
}
```

**Kibhabe kaj kore:** GitHub Actions ba ArgoCD pre-sync hook ei function call kore. Jodi `FREEZE_NON_CRITICAL` return hoy, pipeline non-zero exit code diye feature PR deploy block kore dey — kintu `isEmergencyFix: true` (labeled `p0-reliability` ba `rollback`) thakle fix deploy korar rasta khola rakhe. Timeout handling (`AbortController`) nishchit kore je Prometheus down thakle pipeline indefinitely hang korbe na.

### 4.3 PostgreSQL Toil Cap & Error Budget Attribution Ledger

Toil jodi measure na koren, tahole kokhono komate parben na. Niche ekta PostgreSQL 16 schema ar analytical query deya holo ja weekly SRE work log theke check kore kon team 50% toil ceiling cross korche, ar kon operational category shobcheye beshi engineering hours khachhe:

```sql
-- toil_ledger.sql (PostgreSQL 16)
CREATE TABLE sre_work_entries (
    entry_id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    team_name       TEXT NOT NULL,
    service_name    TEXT NOT NULL,
    work_type       TEXT NOT NULL CHECK (work_type IN ('engineering', 'toil', 'incident_response')),
    toil_category   TEXT, -- e.g., 'manual_cert_rotation', 'noisy_alert_triage', 'db_failover'
    hours_spent     NUMERIC(5, 2) NOT NULL CHECK (hours_spent > 0 AND hours_spent <= 24),
    logged_date     DATE NOT NULL
);

CREATE INDEX idx_sre_work_team_date ON sre_work_entries (team_name, logged_date);

-- Weekly Toil Ratio Report: Flags any team exceeding Google's 50% operational work cap
WITH weekly_totals AS (
    SELECT
        team_name,
        DATE_TRUNC('week', logged_date)::DATE AS week_start,
        SUM(hours_spent) AS total_hours,
        SUM(hours_spent) FILTER (WHERE work_type IN ('toil', 'incident_response')) AS ops_hours,
        SUM(hours_spent) FILTER (WHERE work_type = 'engineering') AS eng_hours
    FROM sre_work_entries
    WHERE logged_date >= CURRENT_DATE - INTERVAL '28 days'
    GROUP BY team_name, DATE_TRUNC('week', logged_date)
),
top_toil_driver AS (
    SELECT DISTINCT ON (team_name)
        team_name,
        COALESCE(toil_category, 'uncategorized') AS biggest_toil_source,
        SUM(hours_spent) AS category_hours
    FROM sre_work_entries
    WHERE work_type = 'toil'
      AND logged_date >= CURRENT_DATE - INTERVAL '28 days'
    GROUP BY team_name, toil_category
    ORDER BY team_name, category_hours DESC
)
SELECT
    w.team_name,
    w.week_start,
    w.total_hours,
    w.ops_hours,
    w.eng_hours,
    ROUND((w.ops_hours / NULLIF(w.total_hours, 0)) * 100, 1) AS ops_toil_pct,
    CASE
        WHEN (w.ops_hours / NULLIF(w.total_hours, 0)) > 0.50 THEN 'BREACH_50PCT_CAP'
        WHEN (w.ops_hours / NULLIF(w.total_hours, 0)) > 0.40 THEN 'WARNING_NEAR_CAP'
        ELSE 'HEALTHY'
    END AS toil_cap_status,
    t.biggest_toil_source
FROM weekly_totals w
LEFT JOIN top_toil_driver t ON t.team_name = w.team_name
ORDER BY w.week_start DESC, ops_toil_pct DESC;
```

**Kibhabe kaj kore:** Protita week e `ops_toil_pct` compute hoy `toil + incident_response` hours ke total hours diye bhag kore. `BREACH_50PCT_CAP` dekha dile SRE lead immediately `biggest_toil_source` pick kore next sprint e automation ticket prioritize kore, ar dorkar hole temporary on-call overflow product dev team er sathe share kore.

## 5. System Designer's Trade-offs

Sob service er jonno same SLO model ba measurement strategy fit kore na. Niche 5 ta common reliability governance approach compare kora holo:

| Approach | Measurement Unit | Detection Speed | Operational Overhead | Best Suited For | Main Limitation |
|---|---|---|---|---|---|
| Request-Based Rolling SLO + MWMBR Alerts | `good_requests / valid_requests` (28d–30d rolling) | Fast (2–5 min for severe burns) | Medium (recording rules + policy setup) | High-traffic user-facing APIs, microservices | Low-traffic APIs e 1–2 ta failed request e false spike hoy |
| Time-Based Good-Minutes SLO | `good_minutes / total_minutes` (e.g., minute good if `<1%` errors) | Medium (5–15 min) | Low (simple Prometheus/SQL queries) | Low-traffic B2B APIs, background cron schedulers | High-traffic burst outage ar low-traffic night outage ke equal weight dey |
| Calendar-Month Contractual SLA Tracking | Monthly uptime % (1st to end of month) | Slow (reactive, end-of-month reporting) | Low | Enterprise legal compliance, customer billing credits | Month boundary cliff resets budget artificially; unusable for daily engineering ops |
| Synthetic Blackbox Probing Only | External probe success % every 30s–60s | Fast (1–3 min) | Very Low | Simple marketing sites, DNS/CDN reachability, low-RPS endpoints | Real user edge cases, auth paths, ar payload-specific bugs miss kore |
| Traditional Static Infra Thresholds (CPU/RAM) | Host CPU `>85%`, memory `>90%` | Instant (often noisy) | Low setup, Very High on-call toil | Capacity planning hints, bare-metal hardware failure | Zero correlation with user pain; massive alert fatigue |

### When to Use

- **Request-Based SLOs + MWMBR Alerting:** Jokhon service e steady traffic thake (minimum `>= 10 RPS`, ar ideal `>= 100 RPS`) ebong multiple product squads weekly deploy kore.
- **Time-Based Good-Minutes SLOs:** Jokhon traffic khub kom (jemon internal finance tool jekhane 5 requests/minute ashe) othoba periodic batch job schedule kora hoy.
- **Formal Error Budget Freeze Policy:** Jokhon Dev ar Ops er moddhe release speed vs stability niye recurring conflict hoy ar leadership written policy support korte ready thake.

### When NOT to Use

- **Early-Stage Pre-PMF Startups:** 10 jon user er MVP te complex multi-window burn-rate YAML ar error budget freeze policy build korle unnecessary overhead baray. Simple uptime monitor + basic `5xx` alert enough.
- **Life-Safety or Regulatory Hard-Compliance Systems:** Medical device firmware, aviation control, ba core banking ledger integrity te "0.1% acceptable data corruption budget" bole kichu nei — correctness must be invariant (`100%` consistency via formal checks), shudhu availability/latency te error budget apply hoy.
- **Without Executive Buy-In:** Product leadership jodi kokhono-i feature freeze honor na kore, tahole fake error budget policy team er morale aro noshto korbe.

### Pros

- **Objective Conflict Resolution:** "Release korbo naki fix korbo" ei debate emotional opinion theke math e shift hoy.
- **Dramatically Lower Alert Fatigue:** Symptom-based burn-rate alerts noisy infra pages 70%–90% porjonto komiye dey.
- **Right-Sized Infrastructure Cost:** Over-engineering (unnecessary 5-nines active-active setups) bondho kore real business requirement onujayi budget spend kora jay.
- **Sustainable On-Call Culture:** 50% toil cap engineers ke burnout theke bachay ar system ke protita quarter e more self-healing kore tole.

### Cons

- **Upfront Instrumentation Cost:** Clean SLIs define korte proper HTTP status taxonomy, histogram buckets, ar edge telemetry pipeline lagbe.
- **Low-Traffic Statistical Noise:** Low-RPS endpoints e 1 ta single failed request 5-minute window e 50% error rate dekhaye false burn-rate alert trigger korte pare (solution: synthetic probes ba minimum traffic volume guard).
- **Gaming Risk:** Teams error budget bachanor jonno real `500` error ke `200 OK` response with an `"error": true` JSON payload e hide korte pare — ja user experience destroy kore kintu SLI green rakhe.

### Alternatives

- **DORA Metrics (Deployment Frequency, Lead Time, Change Failure Rate, MTTR):** Engineering delivery health track korar jonno SRE SLO er complementary framework — shudhu reliability na, puro delivery pipeline er velocity measure kore.
- **Chaos-First Resilience Verification:** Error budget reactive measurement dey; [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) proactive fault injection diye hidden failure modes agei dhora fele.
- **Traditional ITIL / Change Advisory Board (CAB):** Manual weekly approval board ja strict regulated legacy enterprises e use hoy, kintu modern continuous delivery r jonno khub slow ar toil-heavy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Choosing Unrealistically Tight SLOs ("Just Make It 99.99%")

- **Symptom:** Team launch er shomoy vanity target hishebe 99.99% SLO set kore (matro 4.32 min/month budget). Protita minor deploy glitch e budget burn hoye permanent feature freeze chole, ar team alert ignore kora shuru kore.
- **Root cause:** Target set korar age historical baseline ba upstream dependency SLO check kora hoyni (jemon single-region cloud DB er nijero SLA 99.95%).
- **Fix:** Start with your **current observed reliability** minus a small buffer, ar user happiness correlate korun. Jodi 99.9% e customer complaints zero thake, tahole 99.99% chase korben na. Tighter SLO always requires explicit budget for multi-region HA, automated failover, ar zero-downtime migrations.

### Pitfall 2: Measuring Server-Side Metrics Only (The "Green Dashboard, Angry Users" Trap)

- **Symptom:** Backend Prometheus dashboard 99.99% availability dekhachhe, kintu Twitter ar support ticket e user ra complain korche "site load hochhe na."
- **Root cause:** SLI shudhu application pod er `/metrics` theke collect hochhilo. CDN misconfiguration, expired TLS certificate, ba Load Balancer `502 Bad Gateway` timeout request guloke app pod porjonto pouchatei deyni — tai app er total request count e oigulo record-i hoyni.
- **Fix:** Primary availability ar latency SLI always **edge/load balancer layer** ba **client-side Real User Monitoring (RUM)** theke measure korun, ar external multi-region synthetic probes diye DNS + TLS reachability verify korun.

### Pitfall 3: Low-Traffic False-Positive Burn Rate Pages

- **Symptom:** Rat 3 tay low-traffic admin API te matro 2 ta request ashe, tar moddhe 1 ta transient network blip e fail kore (50% error rate). 14.4x burn-rate alert on-call engineer ke ghum theke tule dey, jodio puro monthly budget er matro 0.01% khoy hoyeche.
- **Root cause:** Request-based burn rate formula assumes high enough request volume je short window (5m) statistically representative hoy.
- **Fix:** Alert expression e minimum absolute error count threshold add korun (jemon last 1 hour e at least 5 ta `5xx` error thakte hobe), othoba low-traffic services e request-based er bodole **time-based good-minutes SLO** + **synthetic traffic probes** use korun.

### Pitfall 4: Retries Masking Real User Pain (or Inflating Error Counts)

- **Symptom:** Client SDK failed request automatically 3 bar retry kore ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)). Ekta failing backend call server-side SLI te 3 ta `500` error count hoye budget 3x fast burn kore — athoba onno khetre successful retry er karone error SLI green thake kintu user 6 second latency suffer kore.
- **Root cause:** Server-side per-attempt SLI ar user-perceived end-to-end journey SLI er moddhe disconnect.
- **Fix:** Availability SLI er sathe always **End-to-End Latency SLI** pair korun (jate retry-induced slowness dhora pore), ar retry storm prevent korte bounded retries with exponential backoff + jitter apply korun.

### Pitfall 5: Paper-Only Error Budget Policies (Zero Enforcement)

- **Symptom:** Error budget 3 mash dhore `-400%` e pore ache, kintu product team protita sprint e notun feature ship korei jachhe; SRE team firefighting korte korte attrition e bhugche.
- **Root cause:** Error budget policy engineering team nijera likheche, kintu VP of Product ar CTO sign-off koreni, ar CI/CD pipeline e kono automated visibility/gate nei.
- **Fix:** Policy executive level e co-sign korun, SLO burn dashboards weekly product review meeting e dekhan, ar gradual enforcement shuru korun (first month: PR warning banner, second month: canary-only gate, third month: automated non-critical freeze).

### 1-Minute Cheat Sheet

- **SLI = `good_events / valid_events * 100%`:** Always use ratios and histogram buckets, never raw averages; exclude client `4xx` errors and `/healthz` probes.
- **100% is the wrong target:** Extra nines cost exponentially more (`99.9%` = 43.2m/mo, `99.95%` = 21.6m/mo, `99.99%` = 4.32m/mo) and kill feature velocity.
- **SLO vs SLA buffer:** Always keep internal SLO strictly tighter than external contractual SLA (e.g., 99.95% internal SLO for a 99.9% customer SLA) to create a safety buffer before financial credits trigger.
- **Composite dependency ceiling:** Serial dependencies multiply (`0.999 * 0.999 = 0.998`); you cannot promise a higher SLO than a hard synchronous dependency without fallbacks or redundancy.
- **Error Budget = `100% - SLO`:** Treat it as a shared currency between Product and SRE — spend 30%–70% intentionally on fast launches, migrations, and chaos tests.
- **Multi-Window Multi-Burn-Rate (MWMBR) alerting:** Page on `14.4x` burn (1h + 5m windows = 2% budget/hr) and `6x` burn (6h + 30m windows = 5% budget/6h); ticket on `3x` or `1x` slow burns.
- **Short window prevents stale pages:** Pairing a 1/12th short window with the long window confirms the outage is still happening right now and auto-resolves alerts fast.
- **Rolling 28-day windows beat calendar months:** 28 days always covers exactly 4 weekends and 20 weekdays with zero month-end budget reset cliffs.
- **50% Toil Cap:** Toil is manual, repetitive, automatable, tactical, devoid of enduring value, and scales O(n) with growth; cap ops/toil at 50% so SREs spend at least 50% time on permanent engineering fixes.
- **Enforce budgets in tooling, not wikis:** Wire remaining error budget directly into CI/CD release gates with an explicit bypass path for P0 reliability and security fixes.
