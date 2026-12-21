---
title: "Alerting & Dashboards"
description: "Design low-noise alerting with symptom-based rules, SLO burn rates, Alertmanager routing, dashboard hierarchies, and actionable runbooks."
---

# Alerting & Dashboards

> Metrics ar logs thaklei system observable hoy na — jodi raat 3tay bhul alert on-call engineer ke ghum theke tole ba incident er somoy dashboard dekhe 15 minute dhore root cause khujte hoy, tahole observability fail koreche. Ei module e shikhben kivabe signal-to-noise ratio high rekhe SLO burn-rate alerting, Alertmanager routing, tiered dashboard hierarchy, ar actionable runbooks design korte hoy.

**Prerequisites:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) · [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) · [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout service e 40 ta microservice ar 200 ta Kubernetes pod chole. Apni Prometheus setup korechen, protita CPU core, memory byte, disk IOPS, ar HTTP status code scrape korchen. Ekhon team decide korlo: "CPU 80% cross korlei alert dao, memory 75% holei Slack e ping dao, pod restart holei PagerDuty call dao."

Prothom soptah e ki hobe? Protidin on-call engineer 45 ta alert pabe. Batch analytics job rat 2tay CPU 85% e niye gelo — checkout latency ek millisecond o bare nai, kintu pager beje uthlo. Ekta pod OOM restart holo, Kubernetes 4 second e notun pod spin-up kore traffic serve kore dilo — user kichui bujhe nai, kintu engineer er ghum bhenge gelo. Tin soptah por engineer ra alert dekha bondho kore debe. Ar thik tokhon e jokhon payment gateway silent failure e 3% checkout drop korbe (CPU matro 22%!), oi critical alert tao 50 ta noisy alert er bhire hariye jabe.

Ei phenomenon ke bole **Alert Fatigue**. Eta kono hypothetical problem na — production outages er boro ekta ongsho ghote karon team ra *too many alerts* ar *unreadable dashboards* niye chole.

Ekta simple hospital ICU analogy bhabun:
- **Bad alerting (cause-based noise):** Patient er room er temperature 1 degree barlei, ba nurse haat naralei loud siren baje. Doctor ra siren ignore korte shuru korbe.
- **Good alerting (symptom-based):** Patient er heart rate drop korle ba blood oxygen 92% er niche namlei emergency alarm baje. Room temperature, IV drip rate, ar ECG history monitor e thake (dashboards) — alarm baje na, kintu doctor ashle 10 second e cause khuje ber kore.

Alerting ar dashboards er kaj alada:
1. **Alerting** apnake bole *kokhon* manush er immediate intervention dorkar — specifically jokhon user experience kharap hocche ba kharap howar pothe.
2. **Dashboards** apnake bole *keno* kharap hocche — structured top-down drill-down diye 2 minute er moddhe blast radius ar root cause isolate korte help kore.

Real production systems (Stripe checkout pipelines, Uber dispatch services, Shopify storefront APIs) e ei duto layer eksathe kaj kore: alerting user-visible symptoms dhoray (often via SLO burn rates), Alertmanager duplicate storm thamiye right team ke route kore, alert payload e thake exact **runbook link** ar **dashboard link**, ar on-call engineer tiered dashboard dekhe mitigation kore. Alerting o dashboard kharap hole Mean Time to Detect (MTTD) ar Mean Time to Resolve (MTTR) dutoi 5x–10x bere jay, ar on-call burnout er karone senior engineers team chere chole jay.

## 2. Architecture & Visual Diagram

Production alerting pipeline muloto charta stage e bhag thake: **Metric Evaluation** (Prometheus / Mimir / Thanos), **Alert Aggregation & Routing** (Alertmanager), **Notification & Incident Dispatch** (PagerDuty / Opsgenie / Slack), ar **Human Triage** (Dashboards + Runbooks + Traces/Logs).

```mermaid
flowchart LR
    Apps["Services and Exporters"] --> Prom["Prometheus (Scrape and Recording Rules)"]
    Prom --> Eval["Alert Rule Evaluator (SLO Burn Rates)"]
    Eval --> AM["Alertmanager Cluster"]

    subgraph Pipeline["Alertmanager Processing Pipeline"]
        AM --> Dedup["Deduplicate (Fingerprint)"]
        Dedup --> Group["Group (group_by, group_wait)"]
        Group --> Inhibit["Inhibit and Silence"]
        Inhibit --> Route["Routing Tree (team, severity)"]
    end

    Route -->|"severity=page"| PD["PagerDuty or Opsgenie"]
    Route -->|"severity=ticket"| Ticket["Jira or Slack Triage"]
    PD --> OnCall["On-Call Engineer"]
    OnCall --> Runbook["Runbook URL (Step-by-Step Mitigation)"]
    OnCall --> L1["L1 SLO Overview Dashboard"]
    L1 --> L2["L2 Service RED Dashboard"]
    L2 --> L3["L3 Dependency and USE Dashboard"]
    L3 --> Deep["Logs, Traces, and Profiles"]
```

### Diagram Walkthrough

1. **Scrape & Recording Rules:** Applications metrics expose kore, ja Prometheus scrape kore. Heavy PromQL calculations (jemon 5m, 1h, 6h error ratios) agei **Recording Rules** diye pre-compute kore rakha hoy jate alert evaluation ar dashboard rendering fast thake (details covered in [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).
2. **Alert Rule Evaluator:** Pre-computed error ratios er upor multi-window burn-rate rules run hoy. Condition true hole Prometheus alert fire kore Alertmanager e pathay.
3. **Alertmanager Processing Pipeline:** Ekta database outage hole 120 ta pod eksathe alert pathate pare. Alertmanager protita alert er label set theke fingerprint baniye **deduplicate** kore, related alerts ke ekta notification e **group** kore, parent outage active thakle child alerts ke **inhibit** (suppress) kore, scheduled maintenance e **silence** apply kore, ar routing tree diye right receiver e pathay.
4. **Actionable Human Triage:** Page er sathei engineer pay exact `runbook_url` ar `dashboard_url`. Engineer L1 (SLO/business impact) theke shuru kore L2 (service RED signals) ar L3 (database/cache/infra USE signals) e drill-down kore, dorkar hole [Logging at Scale](/track-13-observability/02-logging), [Distributed Tracing](/track-13-observability/04-distributed-tracing), ba [Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging) e jump kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Symptom-Based vs Cause-Based Alerts

Alerting er shobcheye boro design shift holo **cause-based** theke **symptom-based** alerting e jawa.

- **Symptom** holo *what is broken* from the user's perspective: "Checkout HTTP 5xx error rate 2%," "Search p99 latency 1.4 seconds," "Order processing queue lag 12 minutes."
- **Cause** holo *why it might be broken* internally: "Node CPU 92%," "PostgreSQL active connections 180/200," "Redis cache hit ratio dropped to 60%."

Keno cause-based alerting page-worthy na?
1. **High False Positive Rate:** CPU 95% howa mane problem na jodi latency 40ms e thake ar throughput smoothly serve hoy. Actually, well-tuned autoscaling ba batch workloads CPU 85%–90% utilize korar jonnoi design kora hoy.
2. **Incomplete Coverage:** Apni konodin shob possible cause age theke predict korte parben na. DNS resolver glitch, TLS certificate mismatch, upstream payment vendor slowdown, ba subtle deadlock er jonno CPU 5% e thakleo user traffic 100% fail korte pare.
3. **Alert Storms:** Ekta root cause (jemon Redis primary failover) 15 ta alada cause alert trigger kore (high DB CPU, high app threads, high memory, slow GC).

**Golden Rule:**
- **Page on symptoms** (user-facing availability, latency, freshness, correctness).
- **Debug with causes** (CPU, memory, disk I/O, connection pools, lock contention — dashboards e rakhun, ba rare predictable exhaustion er jonno ticket-level warning din).

Matro duto exception e cause-based alert acceptable (usually `severity=ticket`, rarely `page`):
1. **Imminent hard-limit exhaustion (predictable cliff):** Disk space 4 hours er moddhe 100% full hoye jabe (`predict_linear(node_filesystem_avail_bytes[6h], 4*3600) < 0`), TLS certificate 7 days e expire hobe, ba database primary key `INT4` sequence 85% full. Ekhane wait korle catastrophic outage hobe.
2. **Redundancy loss:** 3-node etcd ba database cluster e 1 node down — user ekhono impact pacche na, kintu ar ekta node gele quorum harabe. Eta low-urgency ticket ba business-hours alert hishebe pathano uchit.

### 3.2 SLO Burn-Rate Alerting (Multi-Window, Multi-Burn-Rate)

Static threshold alerting er ekta hidden flaw ache. Dhorun apni rule dilen: `error_rate > 1% for 5m`.
- Jodi apnar service er monthly SLO **99.9%** hoy, tahole apnar total monthly **Error Budget** holo `0.1%` (30 days e matro `43.2 minutes` of 100% downtime).
- Jodi apnar error rate `0.8%` e 12 hours dhore chole, static `> 1%` rule kokhonoi fire korbe na — kintu apni already monthly error budget er 133% burn kore felechen!
- Ulto dike, jodi error rate `1.5%` e 6 minute thake ar nijei recover kore, apni budget er matro 0.2% burn korechen, kintu raat 3tay pager beje gelo.

Ei problem solve kore **SLO Burn-Rate Alerting** (Google SRE Workbook er gold standard; SLO ar error budget er fundamentals [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) e detail e ache).

**Burn Rate Formula:**

```text
Burn Rate = Observed Error Rate / (1 - SLO)
```

Example: SLO = `99.9%` (allowed error rate = `0.001` or `0.1%`).
- Burn rate `1x`: Error rate `0.1%`. Exact 30 days (720 hours) e 100% error budget sesh hobe.
- Burn rate `14.4x`: Error rate `1.44%`. Matro **50 hours** e 100% budget sesh hobe — mane **1 hour e 2% monthly budget** burn hocche!
- Burn rate `6x`: Error rate `0.6%`. **6 hours e 5% monthly budget** burn hocche.
- Burn rate `1x` (or `3x`): Slow burn — pager dorkar nai, ticket create kore next working day te fix korlei hobe.

#### Why Multi-Window, Multi-Burn-Rate (MWMBR)?

Shudhu ekta long window (jemon `1h` window te `burn_rate > 14.4`) use korle **reset time khub slow hoy**: dhorun 5 minute massive spike hoye error rate 20% gelo, tarpor issue fixed. Kintu 1-hour sliding window te ager 5 minute er errors thakar karone alert agami 55 minute dhore firing thakbe!

Tai industry standard holo **Short Window + Long Window** pair (typically `short = long / 12`):

```mermaid
flowchart TD
    Metrics["HTTP Request Metrics"] --> W1["Fast Burn Tier (14.4x): 5m AND 1h"]
    Metrics --> W2["Medium Burn Tier (6x): 30m AND 6h"]
    Metrics --> W3["Slow Burn Tier (3x): 2h AND 24h"]
    Metrics --> W4["Very Slow Burn Tier (1x): 6h AND 72h"]

    W1 -->|"2% budget in 1h"| Page1["Page Immediately (P1)"]
    W2 -->|"5% budget in 6h"| Page2["Page Immediately (P2)"]
    W3 -->|"10% budget in 24h"| Ticket1["Create Ticket (Business Hours)"]
    W4 -->|"10% budget in 3d"| Ticket2["Create Ticket (Backlog Triage)"]
```

Standard 30-day SLO MWMBR table (99.9% SLO example):

| Tier | Budget Consumed | Long Window | Short Window | Burn Rate | Error Rate (99.9% SLO) | Action |
|---|---|---|---|---|---|---|
| Fast Burn | 2% | 1h | 5m | 14.4x | 1.44% | Page (Critical) |
| Medium Burn | 5% | 6h | 30m | 6x | 0.60% | Page (High) |
| Slow Burn | 10% | 24h | 2h | 3x | 0.30% | Ticket / Slack |
| Very Slow Burn | 10% | 72h | 6h | 1x | 0.10% | Ticket / Weekly Review |

Short window check (`AND`) duita superpower dey:
1. **Fast Detection:** Massive outage hole 2–5 minute er moddhei 1h average 1.44% cross kore jay ar 5m window o high thake — instant page.
2. **Fast Auto-Resolve:** Incident resolve howar 5 minute por short window drop kore 0% e chole ashe, tai long window ekhono high thakleo alert automatically resolve hoye jay. No stale pages.

**Low-Traffic Edge Case:** Jodi kono endpoint e matro 5 requests/minute ashe, 5 minute e 25 requests er moddhe matro 1 ta failed request error rate 4% (burn rate 40x) kore debe! Ei noise thamate production rules e minimum traffic guard (`sum(rate(http_requests_total[1h])) > 1`) ba longer minimum windows + synthetic blackbox probes use korte hoy.

### 3.3 Alert Routing, Grouping, Deduplication & Inhibition (Alertmanager)

Prometheus stateless evaluation kore — protita evaluation interval (e.g., 15s–30s) e firing alerts Alertmanager e push kore. High-availability setup e 2 ta identical Prometheus instance eksathe same alert Alertmanager e pathay. Ekhane Alertmanager er 5 ta core mechanism kaj kore:

1. **Deduplication (Fingerprinting):**
   Alertmanager protita alert er exact label key-value pairs (`alertname`, `service`, `env`, `cluster`, `severity`) hash kore ekta 64-bit fingerprint banay. Duto HA Prometheus instance theke same alert ashle Alertmanager ekta single active alert maintain kore.
2. **Grouping (`group_by`, `group_wait`, `group_interval`):**
   Dhorun `us-east-1` availability zone e network partition holo ar 80 ta `checkout-api` pod alert fire korlo.
   - `group_by: ['cluster', 'service', 'alertname']` shob 80 ta alert ke **ekta group** e dhokabe.
   - `group_wait: 30s` — notun group create hole Alertmanager 30 second wait kore jate aro related pod alerts ese same batch e dhukte pare. 80 ta phone call er bodole on-call engineer pabe **1 ta consolidated notification** ("80 instances firing").
   - `group_interval: 5m` — same group e notun kono alert add hole (e.g., 85th pod fail korlo), ager notification er minimum 5 minute por update pathabe.
   - `repeat_interval: 4h` — alert resolve na hole ar kono change na thakle 4 hours por abar reminder pathabe (paging receiver e repeat_interval beshi rakha hoy jate PagerDuty escalation policy conflict na kore).
3. **Routing Tree (`route`):**
   Alertmanager ekta hierarchical tree match kore. Root route default receiver set kore. Child routes label matcher (`team="payments"`, `severity="page"`) dekhe alert ke specific team er PagerDuty service ba Slack channel e pathay. `continue: false` (default) hole prothom matching branch e giye routing shesh hoy; `continue: true` dile sibling routes o check kore (e.g., PagerDuty teo pathao ar audit webhook eo pathao).
4. **Inhibition (`inhibit_rules`):**
   Root cause active thakle dependent noisy alerts auto-mute kora.
   - Example 1: `severity="critical"` firing for `service="checkout"` hole same service er `severity="warning"` alerts inhibit koro.
   - Example 2: `alertname="ClusterDown"` for `cluster="prod-us-east"` firing hole oi cluster er shob pod-level ar node-level alerts inhibit koro.
5. **Silencing:**
   Planned maintenance window te (jemon PostgreSQL major version upgrade) specific label matchers (`cluster="prod-db"`, `service="orders"`) diye time-bound silence create kora hoy. Silence expired hole alerts automatic resume hoy.

Alertmanager nijei **Gossip protocol** (mesh over TCP/UDP port 9094, gossip fundamentals [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection) e ache) use kore 3-node HA cluster e silence ar notification log sync kore, jate ekta Alertmanager node crash korleo duplicate page na jay ar silence na haray.

### 3.4 Alert Fatigue: Causes, Metrics & Engineering Hygiene

Alert fatigue manush er weakness na — eta ekta **broken feedback loop** er result. Jokhon alerting system e noise bere jay, on-call engineers cognitive overload e bhoge ar real incidents miss kore.

**Alert Fatigue er 4 ta root cause:**
1. **Unactionable alerts:** Alert ashe, kintu engineer er korar kichu nai ("CPU 82%", "Kafka consumer lag briefly spiked and recovered").
2. **Flapping alerts:** Threshold er kachakachi metric up-down korche — `for` duration nai ba hysteresis nai, tai 1 hour e 12 bar fire-resolve hocche.
3. **Missing ownership:** Alert shared `#alerts-all` channel e pore (Bystander Effect — shobai bhabe onno keu dekhche).
4. **Stale / orphan alerts:** 6 month age deprecated ekta service ba staging environment er alert ekhono production on-call ke page korche.

**Measurable Alert Hygiene KPIs (Weekly On-Call Review e track korben):**
- **Pages per on-call shift (7 days):** Target `<= 2` off-hours pages per week per team. `> 10` pages/week mane system unhealthy — feature work pause kore alert cleanup sprint nite hobe.
- **Actionable Alert Ratio:** `(Alerts requiring human action) / (Total alerts)`. Target `>= 85%`. Kono alert 2 bar false positive dile take tune, downgrade to ticket, othoba delete korte hobe.
- **Alert-to-Incident Ratio:** Koto gulo alert actually real incident create korlo.
- **No-Runbook Percentage:** `0%` for paging alerts. Runbook chara kono `severity=page` alert CI/CD te merge hote dewa uchit na.

### 3.5 Dashboard Design Hierarchy (Top-Down Drill-Down)

Beshirbhag engineering team er Grafana te 400 ta random dashboard thake, ar protita dashboard e 60 ta colorful pie chart ar stacked graph. Incident er somoy raat 3tay oi 60 ta graph dekhe kichui bojha jay na.

Effective dashboarding **Information Hierarchy** follow kore — user impact theke infra internals e progressively zoom in kora:

| Level | Dashboard Type | Audience | Metrics Framework | Target Time-to-Insight |
|---|---|---|---|---|
| **L1** | Executive / System SLO Overview | Leadership, Incident Commander, On-Call entry | SLO compliance, Error Budget remaining, Burn Rate, Key Business KPIs (orders/min) | `< 15 seconds` |
| **L2** | Service Overview | Service Owners, On-Call Engineer | **RED Method** (Rate, Errors, Duration: p50/p95/p99) + Deployment annotations | `< 30 seconds` |
| **L3** | Resource & Dependency Drill-Down | SRE, Backend/DB Engineers | **USE Method** (Utilization, Saturation, Errors) for CPU, Memory, DB pools, Redis, Kafka lag | `< 2 minutes` |
| **L4** | Deep Inspection & Correlation | Debugging Engineer | Exemplars linking metric spikes to Distributed Traces, Structured Logs, Continuous Profiles | `< 5 minutes` |

**Concrete Dashboard Design Rules:**
1. **Row Ordering (Top-to-Bottom Story):** Top row = big single-stat KPIs (Current Error Rate, p99 Latency, Error Budget Remaining, Active Alerts). Middle rows = RED time-series graphs with deployment vertical markers (dekhlei bojha jay 14:02 er deploy er por latency bereche!). Bottom rows = dependencies (DB query latency, Redis hit rate, downstream HTTP calls).
2. **Consistent Axes & Units:** Shob latency graph e same unit (`ms`), `0`-based Y-axis (auto-zoom korle 10ms theke 12ms change ke catastrophic cliff mone hoy!). Log scale shudhu extreme multi-order-of-magnitude distributions e use korun.
3. **Avoid Cardinality Explosion in Panels:** Ekta panel e 500 ta pod er individual line plot korle browser freeze hoy ar Prometheus OOM mare. Show top-5 worst offenders (`topk(5, ...)`) othoba aggregate percentiles (`histogram_quantile`) with template variables (`$cluster`, `$service`, `$instance`).
4. **Exemplars & Deep Links:** Prometheus histogram buckets e trace IDs (**Exemplars**) attach korun. Latency spike e ekta dot click korlei direct Jaeger/Tempo trace open hobe — dashboard theke trace e zero-friction jump!
5. **Dashboards as Code:** UI te click kore dashboard banale drift hoy ar accidental delete hole haray. Grafana JSON / Jsonnet (Grafonnet) / Terraform diye Git e version-control korun.

### 3.6 Runbook Links & Actionable Incident Context

Ekta page alert er 30 second er moddhe on-call engineer ke 3 ta prosner uttor dite hobe:
1. **What is broken?** (Exact service, region, symptom, current value vs SLO)
2. **What is the impact?** (Customer checkout failing? Internal batch delayed?)
3. **What do I do right now?** (Immediate mitigation steps — rollback, traffic shift, scale up, feature flag disable)

Ei 3rd question er uttor dey **Runbook** (playbook). Protita alert rule er `annotations` e mandatory `runbook_url` ar `dashboard_url` thakte hobe.

**Anatomy of a High-Signal Runbook (Markdown in Git, linked per alert):**
- **Alert Summary & Impact:** 2 lines explaining user impact.
- **Quick Triage Checklist (First 2 Minutes):**
  - Check recent deployments (link to CI/CD / ArgoCD history).
  - Check L2 Service Dashboard (pre-filtered URL with `var-service` and `var-env`).
  - Check dependency status (DB, Redis, third-party payment provider).
- **Copy-Pasteable Diagnostic Commands:** Exact `kubectl`, `psql`, or PromQL queries — raat 3tay kauke syntax Google korte hobe na.
- **Safe Mitigation Playbook:** Step-by-step rollback, traffic drain, circuit breaker toggle, or read-only degradation steps with blast-radius warnings.
- **Escalation Path:** If mitigation fails after 15 minutes, who to page next (DB SME, Payment Vendor support channel, Incident Commander — see [Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)).

Runbook stale hoye jawa khub common problem. Solution: protita incident postmortem e action item rakhun — "Did the runbook help? Update it in the same PR before closing the postmortem."

## 4. Practical Examples (Code / SQL / Config)

<SloBurnRateCalculator />

### Example 1: Prometheus Multi-Window, Multi-Burn-Rate SLO Rules

Nicher Prometheus rule file ta `checkout-api` er jonno **99.9% availability SLO** (30-day error budget = 0.1%) implement kore. Prothome recording rules diye error ratios pre-compute kora hoyeche (jate dashboard ar alerts fast thake), tarpor multi-window burn-rate alerting rules define kora hoyeche with mandatory `runbook_url` ar `dashboard_url` annotations.

```yaml
# prometheus/rules/checkout-slo-alerts.yaml
# Target SLO: 99.9% availability over 30 days (error budget = 0.001)
groups:
  # Stage 1: Recording rules pre-compute error ratios across standard burn windows.
  # This avoids repeating expensive histogram/counter rate queries during every alert eval.
  - name: checkout_slo_recording_rules
    interval: 30s
    rules:
      - record: slo:checkout_http_error_ratio:rate5m
        expr: |
          sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[5m]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api"}[5m])), 1)

      - record: slo:checkout_http_error_ratio:rate30m
        expr: |
          sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[30m]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api"}[30m])), 1)

      - record: slo:checkout_http_error_ratio:rate1h
        expr: |
          sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[1h]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api"}[1h])), 1)

      - record: slo:checkout_http_error_ratio:rate6h
        expr: |
          sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[6h]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api"}[6h])), 1)

      - record: slo:checkout_http_error_ratio:rate24h
        expr: |
          sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[24h]))
          /
          clamp_min(sum(rate(http_requests_total{service="checkout-api"}[24h])), 1)

  # Stage 2: Multi-window, multi-burn-rate alerting rules.
  - name: checkout_slo_alert_rules
    rules:
      # Fast Burn (14.4x): 2% of 30-day error budget consumed in 1 hour.
      # Requires BOTH 1h and 5m windows above threshold for fast detection & fast reset.
      # Minimum traffic guard (> 2 req/s) prevents low-volume false pages at night.
      - alert: CheckoutAvailabilityFastBurn
        expr: |
          (
            slo:checkout_http_error_ratio:rate1h > (14.4 * 0.001)
            and
            slo:checkout_http_error_ratio:rate5m > (14.4 * 0.001)
          )
          and
          sum(rate(http_requests_total{service="checkout-api"}[5m])) > 2
        for: 2m
        labels:
          severity: page
          team: payments
          service: checkout-api
          slo: availability
          burn_tier: fast
        annotations:
          summary: "Checkout API fast error budget burn (14.4x)"
          description: "Checkout 5xx error ratio is {{ $value | humanizePercentage }} over 1h (>1.44%). 2% monthly error budget will exhaust within 1 hour."
          runbook_url: "https://runbooks.internal.example.com/payments/checkout-availability-burn"
          dashboard_url: "https://grafana.internal.example.com/d/checkout-l2-red?var-service=checkout-api&from=now-1h&to=now"

      # Medium Burn (6x): 5% of 30-day error budget consumed in 6 hours.
      - alert: CheckoutAvailabilityMediumBurn
        expr: |
          (
            slo:checkout_http_error_ratio:rate6h > (6 * 0.001)
            and
            slo:checkout_http_error_ratio:rate30m > (6 * 0.001)
          )
          and
          sum(rate(http_requests_total{service="checkout-api"}[30m])) > 2
        for: 5m
        labels:
          severity: page
          team: payments
          service: checkout-api
          slo: availability
          burn_tier: medium
        annotations:
          summary: "Checkout API sustained error budget burn (6x)"
          description: "Checkout 5xx error ratio is {{ $value | humanizePercentage }} over 6h (>0.60%). 5% monthly error budget consumed."
          runbook_url: "https://runbooks.internal.example.com/payments/checkout-availability-burn"
          dashboard_url: "https://grafana.internal.example.com/d/checkout-l2-red?var-service=checkout-api&from=now-6h&to=now"

      # Slow Burn (3x): 10% budget in 24h -> ticket only, do not wake up on-call.
      - alert: CheckoutAvailabilitySlowBurn
        expr: |
          (
            slo:checkout_http_error_ratio:rate24h > (3 * 0.001)
            and
            slo:checkout_http_error_ratio:rate1h > (3 * 0.001)
          )
        for: 15m
        labels:
          severity: ticket
          team: payments
          service: checkout-api
          slo: availability
          burn_tier: slow
        annotations:
          summary: "Checkout API slow error budget burn (3x)"
          description: "Checkout 5xx error ratio averaged >0.30% over 24h. Investigate during business hours."
          runbook_url: "https://runbooks.internal.example.com/payments/checkout-availability-burn"
          dashboard_url: "https://grafana.internal.example.com/d/checkout-l2-red?var-service=checkout-api&from=now-24h&to=now"
```

**Keno eta production-ready?**
- `clamp_min(..., 1)` zero-traffic er somoy division-by-zero `NaN` prevent kore.
- `sum(rate(...)) > 2` raat 4tay low-traffic e 1–2 ta failed request er jonno false page thamay.
- `for: 2m` ar short-window `AND` condition eksathe flapping ar slow-reset dutoi solve kore.
- Protita alert e pre-filtered Grafana URL (`from=now-1h`) ar exact runbook link dewa ache.

### Example 2: Alertmanager Routing, Grouping & Inhibition Configuration

Nicher `alertmanager.yml` config dekhaiche kivabe team-based routing, storm grouping, duplicate suppression, ar hierarchical inhibition (fast burn active thakle slow burn mute, cluster down thakle service alerts mute) configure korte hoy.

```yaml
# alertmanager/alertmanager.yml
global:
  resolve_timeout: 5m
  # Secrets injected via environment/mounted files, never hardcoded in Git
  pagerduty_url: "https://events.pagerduty.com/v2/enqueue"

# Root routing tree: catches unmatched alerts and routes by team + severity
route:
  receiver: "platform-triage-slack"
  # Group related alerts by cluster, team, service, and alertname to stop alert storms
  group_by: ["cluster", "team", "service", "alertname"]
  # Wait 30s before sending the first notification so simultaneous pod failures batch together
  group_wait: 30s
  # Wait 5m before sending updates when new alerts join an active group
  group_interval: 5m
  # Re-notify every 4h if an alert remains unresolved
  repeat_interval: 4h

  routes:
    # Dead-man's switch (Watchdog): routes to external heartbeat monitor every 1m
    - matchers:
        - alertname = "Watchdog"
      receiver: "deadmans-snitch-heartbeat"
      group_wait: 0s
      group_interval: 1m
      repeat_interval: 1m

    # Payments team critical pages -> PagerDuty + Slack visibility channel
    - matchers:
        - team = "payments"
        - severity = "page"
      receiver: "payments-pagerduty"
      group_wait: 15s
      repeat_interval: 4h
      continue: true

    - matchers:
        - team = "payments"
        - severity = "page"
      receiver: "payments-incidents-slack"

    # Payments team non-urgent tickets -> Slack / Jira webhook during business hours
    - matchers:
        - team = "payments"
        - severity = "ticket"
      receiver: "payments-tickets-slack"
      group_wait: 2m
      repeat_interval: 24h
      active_time_intervals:
        - business_hours_utc

# Suppress downstream noise when higher-severity or parent outage alerts are firing
inhibit_rules:
  # 1. If an entire Kubernetes cluster is unreachable, silence all service/pod alerts inside it
  - source_matchers:
      - alertname = "ClusterUnreachable"
    target_matchers:
      - alertname != "ClusterUnreachable"
    equal: ["cluster"]

  # 2. If a fast-burn page alert is firing for a service SLO, suppress medium/slow burn alerts
  - source_matchers:
      - burn_tier = "fast"
    target_matchers:
      - burn_tier =~ "medium|slow"
    equal: ["cluster", "service", "slo"]

  # 3. If a critical page is active for a service, suppress ticket-level warnings for that service
  - source_matchers:
      - severity = "page"
    target_matchers:
      - severity = "ticket"
    equal: ["cluster", "service"]

time_intervals:
  - name: business_hours_utc
    time_intervals:
      - weekdays: ["monday:friday"]
        times:
          - start_time: "08:00"
            end_time: "18:00"

receivers:
  - name: "payments-pagerduty"
    pagerduty_configs:
      - routing_key_file: "/etc/alertmanager/secrets/payments_pd_key"
        severity: "critical"
        description: "{{ .CommonAnnotations.summary }}"
        details:
          service: "{{ .CommonLabels.service }}"
          cluster: "{{ .CommonLabels.cluster }}"
          firing_count: "{{ len .Alerts.Firing }}"
          runbook: "{{ .CommonAnnotations.runbook_url }}"
          dashboard: "{{ .CommonAnnotations.dashboard_url }}"

  - name: "payments-incidents-slack"
    slack_configs:
      - api_url_file: "/etc/alertmanager/secrets/slack_webhook_url"
        channel: "#payments-incidents"
        send_resolved: true
        title: "[{{ .Status | toUpper }}] {{ .CommonAnnotations.summary }}"
        text: "Runbook: {{ .CommonAnnotations.runbook_url }}\nDashboard: {{ .CommonAnnotations.dashboard_url }}"

  - name: "payments-tickets-slack"
    slack_configs:
      - api_url_file: "/etc/alertmanager/secrets/slack_webhook_url"
        channel: "#payments-triage"
        send_resolved: false
        title: "[TICKET] {{ .CommonAnnotations.summary }}"
        text: "{{ .CommonAnnotations.description }}\nRunbook: {{ .CommonAnnotations.runbook_url }}"

  - name: "platform-triage-slack"
    slack_configs:
      - api_url_file: "/etc/alertmanager/secrets/slack_webhook_url"
        channel: "#platform-unrouted-alerts"
        send_resolved: true

  - name: "deadmans-snitch-heartbeat"
    webhook_configs:
      - url_file: "/etc/alertmanager/secrets/watchdog_heartbeat_url"
        send_resolved: false
```

**Key highlights ei config e:**
- **`Watchdog` (Dead-Man's Switch):** Prometheus always-firing ekta `vector(1)` alert pathay external heartbeat service (e.g., Dead Man's Snitch / PagerDuty Heartbeat) e. Jodi Prometheus ba Alertmanager nijei crash kore, external service 3 minute heartbeat na peye engineer ke page korbe — "Who watches the watchmen?" problem er exact solution.
- **`active_time_intervals`:** Slow-burn tickets shudhu business hours e deliver hobe, raat 2tay Slack noise korbe na.
- **Zero Hardcoded Secrets:** `routing_key_file` ar `api_url_file` use kora hoyeche jate secrets Kubernetes Secret / Vault mount theke ashe.

### Example 3: CI Policy Gate for Alert Hygiene & Runbook Validation (TypeScript)

Boro engineering org e manual code review diye alert hygiene maintain kora jay na. Nicher TypeScript CI validator script ta protita Pull Request e Prometheus rule files parse kore enforce kore: (1) protita alert er owner `team` label ache kina, (2) protita `severity: page` alert e valid HTTPS `runbook_url` ar `dashboard_url` ache kina, (3) raw cause-based CPU/memory metrics diye keu paging alert banacche kina, ar (4) flapping avoid korar jonno `for` duration ache kina.

```typescript
// scripts/validate-alert-rules.ts
import { readFileSync } from "node:fs";
import yaml from "js-yaml";

interface AlertRule {
  alert?: string;
  record?: string;
  expr: string;
  for?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

interface RuleGroup {
  name: string;
  rules: AlertRule[];
}

interface PrometheusRuleFile {
  groups: RuleGroup[];
}

interface Violation {
  alertName: string;
  severity: string;
  message: string;
}

const VALID_SEVERITIES = new Set(["page", "ticket", "info"]);
const RUNBOOK_HOST_PREFIX = "https://runbooks.internal.example.com/";
const DASHBOARD_HOST_PREFIX = "https://grafana.internal.example.com/";
// Disallow paging directly on raw infrastructure cause metrics without user symptoms
const FORBIDDEN_PAGE_CAUSE_PATTERNS: readonly RegExp[] = [
  /node_cpu_seconds_total/i,
  /container_cpu_usage_seconds_total/i,
  /node_memory_MemAvailable_bytes/i,
];

function isValidHttpsUrl(value: string | undefined, expectedPrefix: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && value.startsWith(expectedPrefix);
  } catch {
    return false;
  }
}

export function validateAlertFile(filePath: string): Violation[] {
  const raw = readFileSync(filePath, "utf-8");
  const doc = yaml.load(raw) as PrometheusRuleFile | undefined;

  if (!doc || !Array.isArray(doc.groups)) {
    throw new Error(`Invalid Prometheus rule file structure: ${filePath}`);
  }

  const violations: Violation[] = [];

  for (const group of doc.groups) {
    for (const rule of group.rules) {
      // Skip recording rules; only audit alerting rules
      if (!rule.alert) continue;

      const alertName = rule.alert;
      const labels = rule.labels ?? {};
      const annotations = rule.annotations ?? {};
      const severity = labels.severity ?? "missing";

      if (!VALID_SEVERITIES.has(severity)) {
        violations.push({
          alertName,
          severity,
          message: `Invalid or missing labels.severity (allowed: page, ticket, info).`,
        });
      }

      if (!labels.team || labels.team.trim().length === 0) {
        violations.push({
          alertName,
          severity,
          message: `Missing labels.team owner; unowned alerts cause bystander fatigue.`,
        });
      }

      // Strict checks for paging alerts that wake up on-call engineers
      if (severity === "page") {
        if (!isValidHttpsUrl(annotations.runbook_url, RUNBOOK_HOST_PREFIX)) {
          violations.push({
            alertName,
            severity,
            message: `Paging alert must include annotations.runbook_url starting with ${RUNBOOK_HOST_PREFIX}.`,
          });
        }

        if (!isValidHttpsUrl(annotations.dashboard_url, DASHBOARD_HOST_PREFIX)) {
          violations.push({
            alertName,
            severity,
            message: `Paging alert must include annotations.dashboard_url starting with ${DASHBOARD_HOST_PREFIX}.`,
          });
        }

        if (!rule.for) {
          violations.push({
            alertName,
            severity,
            message: `Paging alert must specify a non-zero 'for' duration to prevent flapping.`,
          });
        }

        for (const pattern of FORBIDDEN_PAGE_CAUSE_PATTERNS) {
          if (pattern.test(rule.expr)) {
            violations.push({
              alertName,
              severity,
              message: `Cause-based metric (${pattern.source}) cannot trigger severity=page. Alert on user symptoms/SLO burn rate or downgrade to ticket.`,
            });
          }
        }
      }
    }
  }

  return violations;
}

// CLI entry point for CI pipelines (e.g., GitHub Actions)
function main(): void {
  const targetFiles = process.argv.slice(2);
  if (targetFiles.length === 0) {
    console.error("Usage: tsx scripts/validate-alert-rules.ts <rule-file.yaml>...");
    process.exit(2);
  }

  let totalViolations = 0;
  for (const file of targetFiles) {
    const violations = validateAlertFile(file);
    for (const v of violations) {
      console.error(`[FAIL] ${file} :: ${v.alertName} (${v.severity}) -> ${v.message}`);
    }
    totalViolations += violations.length;
  }

  if (totalViolations > 0) {
    console.error(`Alert hygiene gate failed with ${totalViolations} violation(s).`);
    process.exit(1);
  }

  console.log(`PASS: All ${targetFiles.length} alert rule file(s) passed hygiene checks.`);
}

main();
```

**Kivabe eta alert fatigue komay?**
PR merge howar agei CI pipeline broken alerts block kore dey. Kono engineer jodi raat 3tay CPU spike e page korar rule add kore ba runbook link chara critical alert merge korte chay, build fail korbe — policy enforcement human memory er upor depend korbe na.

## 5. System Designer's Trade-offs

Alerting strategy choose kora ekta classic precision vs recall trade-off: beshi sensitive korle false positives (alert fatigue), beshi conservative korle slow detection (missed outages).

### Alerting Strategy Comparison

| Strategy | Detection Speed | False Positive Rate | Setup Complexity | Coverage of Unknown Failures | Best Fit |
|---|---|---|---|---|---|
| **Cause-Based Static Thresholds** (CPU `> 80%`) | Fast for known causes | Very High | Very Low | Poor (misses silent failures) | Hard resource cliffs (disk full, cert expiry) as tickets |
| **Symptom-Based Static Thresholds** (5xx `> 1% for 5m`) | Fast (2–5m) | Moderate (ignores traffic/budget) | Low | High | Early-stage services without formal SLOs |
| **Single-Window Error Budget** (1h burn `> 14.4x`) | Fast (5–10m) | Low | Medium | High (poor auto-reset time) | Simple SLO setups with infrequent spikes |
| **Multi-Window, Multi-Burn-Rate (MWMBR)** | Very Fast (2–5m) + Slow burn catch | Very Low | Medium–High | Very High | Production Tier-1 user-facing services |
| **ML / Anomaly Detection** (seasonal z-score) | Moderate (5–15m) | High during deploys & holidays | High | Medium (catches traffic drops) | Business KPI drops (orders/min, ad clicks) |

### Decision Guide: Multi-Window SLO Burn-Rate Alerting

- **When to use:**
  - Request-driven production services (APIs, web backends, checkout, auth) jekhane steady traffic ache (`>= 1–5 req/s`) ar clear user-facing SLIs (availability, latency) define kora jay.
  - Multi-team orgs jekhane on-call fatigue komano ar error budget governance critical.
- **When NOT to use:**
  - Ultra-low-traffic services (jemon 10 requests/hour internal admin API) — 1 ta error e burn rate skyrocket korbe; ekhane synthetic probes + simple count-based thresholds better.
  - Periodic batch jobs / nightly ETL pipelines — ekhane freshness/completion deadlines ("job did not succeed in last 26 hours") ar dead-man's switch better fit.
  - Hard capacity cliffs (disk 95% full, SSL cert expiry) — direct `predict_linear` ba expiry threshold use korun.
- **Pros:**
  - Directly ties pages to customer pain ar remaining error budget.
  - Catches both sudden catastrophic spikes (14.4x) ar silent slow degradation (3x/1x).
  - Short-window confirmation ensures alerts auto-resolve within minutes after recovery.
- **Cons:**
  - Requires upfront work to define accurate SLIs/SLOs and maintain Prometheus recording rules.
  - Harder for junior engineers to intuit than `"5xx > 5%"` until documented clearly in runbooks.
  - Sensitive to denominator bugs (e.g., health-check endpoints `/healthz` inflating total request counts and hiding real errors!).
- **Alternatives:**
  - **Symptom-based static thresholds** for early startups moving fast before formal SLO adoption.
  - **Synthetic / Blackbox Monitoring** (Datadog Synthetics, Prometheus Blackbox Exporter, Pingdom) from external regions to detect DNS/CDN/TLS failures that internal app metrics never even receive.
  - **Composite / Multi-Signal Alerts** (e.g., error rate spike AND traffic drop) for asynchronous or event-driven consumers (see [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) for consumer lag patterns).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Health Checks Polluting SLO Denominators
- **Symptom:** Checkout users 15% error pacche, kintu SLO burn-rate alert fire korche na — dashboard e error rate dekhacche matro `0.4%`.
- **Root cause:** Kubernetes liveness/readiness probes (`/healthz`) ar load balancer pings every 2 seconds 200 OK return korche, ja `http_requests_total` denominator e count hoye real user traffic ke dilute kore diyeche.
- **Fix:** Health-check routes, metrics scrape endpoints (`/metrics`), ar internal synthetic probes ke explicitly exclude korun (`route!~"/healthz|/readyz|/metrics"`) shob SLI recording rules theke.

### Pitfall 2: Silent Monitoring Failure (No Dead-Man's Switch)
- **Symptom:** Major database outage er somoy 40 minute dhore kono alert ashe nai; customer support Twitter theke outage report korlo.
- **Root cause:** Je network partition ba Kubernetes node failure production service ke down koreche, same cluster e host kora Prometheus/Alertmanager pod gulo o crash koreche — tai alerts evaluate ba dispatch hoy nai.
- **Fix:** Monitoring stack ke production workload cluster theke isolated cluster/account e run korun, ar ekta always-firing `Watchdog` alert (`expr: vector(1)`) configure korun ja external SaaS heartbeat monitor e protita minute ping pathay. Ping 3 minute miss holei external pager fire korbe.

### Pitfall 3: Alert Storm During Regional or Dependency Outage
- **Symptom:** Primary PostgreSQL failover e 2 minute er moddhe on-call engineer 140 ta PagerDuty notifications ar 600 ta Slack messages pelo; important root-cause alert noise er niche chapa pore gelo.
- **Root cause:** Alertmanager `group_by` e `instance` ba `pod` label included chilo (tai protita pod alada notification pathacche) ar kono `inhibit_rules` chilo na.
- **Fix:** `group_by` high-level dimensions e rakhun (`['cluster', 'team', 'service', 'alertname']`), `group_wait: 30s` set korun, ar parent-to-child `inhibit_rules` configure korun (cluster/DB down alerts service warning alerts ke suppress korbe).

### Pitfall 4: Dashboard Query Explosion (High-Cardinality PromQL)
- **Symptom:** Incident er shobcheye critical somoy Grafana L2 dashboard khulte 45 second lagche ar tarpor `504 Gateway Timeout` dicche; Prometheus memory spike kore OOM kill hocche.
- **Root cause:** Dashboard panels raw high-cardinality labels (`user_id`, `request_id`, `pod_uid`) er upor 7-day range e unaggregated `rate()` ar `histogram_quantile()` run korche without recording rules.
- **Fix:** High-cardinality labels metrics theke bad din (logs ar traces e rakhun; details in [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)), dashboard panels pre-computed recording rules er upor point korun, ar default time range `Last 1 hour` set korun.

### Pitfall 5: Stale Runbooks & Broken Dashboard Links
- **Symptom:** Raat 3tay alert ashlo, engineer runbook link e click kore dekhlo `404 Not Found` othoba 18 month purono Docker Swarm command lekha ache jokhon system ekhon Kubernetes e chole.
- **Root cause:** Architecture migrate howar por runbooks update kora hoy nai, ar CI pipeline e `runbook_url` validity check chilo na.
- **Fix:** Runbooks ke service code er sathei same Git repo te (`docs/runbooks/`) rakhun jate architecture PR er sathei update hoy, CI te automated URL/policy check chalan, ar protita postmortem e runbook accuracy verify korun.

### 1-Minute Cheat Sheet

- **Page on symptoms, debug with causes:** User-visible availability, latency, ar freshness er upor page korun; CPU/memory/GC/pool saturation dashboards e rakhun (except predictable hard cliffs like disk full or cert expiry).
- **Use Multi-Window, Multi-Burn-Rate (MWMBR) SLO alerts:** Pair long + short windows (`1h` + `5m` at `14.4x` for fast page, `6h` + `30m` at `6x` for medium page, `24h` + `1h` at `3x` for ticket) to get both rapid detection and rapid auto-resolution.
- **Guard low-traffic SLO rules:** Minimum RPS guard (`> 1–2 req/s`) ar `clamp_min` denominator use korun jate nighttime 1-request hiccups false page na dey.
- **Tame storms in Alertmanager:** Deduplicate via fingerprints, batch via `group_by` + `group_wait: 30s`, mute child noise via `inhibit_rules`, ar route non-urgent tickets via `active_time_intervals` (business hours only).
- **Watch the watchmen:** Always run a `Watchdog` (`vector(1)`) dead-man's switch to an external heartbeat service so a dead Prometheus/Alertmanager still pages you.
- **Fight alert fatigue with data:** Track off-hours pages/week (target `<= 2`) and actionable alert ratio (target `>= 85%`); ruthlessly delete or downgrade any noisy alert that fires twice without needing action.
- **Build a 4-tier dashboard hierarchy:** L1 Executive/SLO Overview (`<15s`) -> L2 Service RED + Deploy Markers (`<30s`) -> L3 Infra/Dependency USE (`<2m`) -> L4 Exemplars jumping directly to Traces, Logs, and Profiles.
- **Zero-based axes & recording rules:** Dashboard graphs e consistent units + 0-based Y-axis rakhun, ar heavy queries recording rules diye pre-compute korun jate incident er somoy Grafana timeout na mare.
- **Every page needs a runbook:** Enforce `team`, `severity`, `runbook_url`, `dashboard_url`, ar `for` duration in CI — runbook chara kono paging alert merge hote diben na.
- **Exclude health probes from SLIs:** `/healthz` ar `/metrics` traffic SLO denominator theke filter out korun, nahole real user errors hide hoye jabe.
