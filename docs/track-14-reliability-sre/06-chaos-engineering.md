---
title: "Chaos Engineering"
description: "Learn Chaos Engineering principles, steady-state hypotheses, blast radius control, fault injection, game days, and Chaos Mesh, Litmus, and AWS FIS."
---

# Chaos Engineering

> Production e system kivabe break kore sheta 3 AM outage er agei controlled experiment diye khuje ber korar discipline holo Chaos Engineering — jeno real failure holeo user kono downtime ter na pay.

**Prerequisites:** [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) · [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) · [High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery) · [Observability Fundamentals](/track-13-observability/01-observability-fundamentals)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e 40 ta microservice ache, shob unit test green, ar staging load test e 10,000 RPS smoothly handle hoyeche. Kintu Black Friday rat 3:15 AM e ekta Redis shard e 800ms network latency create holo, ar 90 second er moddhe puro checkout down hoye gelo. Keno? Karon recommendation service er Redis timeout chilo 5s, 8 mash dhore unexecuted fallback code null-pointer throw korlo, ar API gateway retry korte korte thread pool starve kore dilo.

Unit ar integration test shudhu *known* input verify kore. Distributed system e real outage ashe *unknown unknowns* theke — partial network partition, asymmetric packet loss, DNS spike, slow disk I/O, ba cascading retry storm. Chaos Engineering er core intuition simple: **system ke accident e fail hote dewar cheye, amra nijei controlled failure inject kore dekhi amader resilience mechanism gulo ashole kaj kore kina.**

### Real-World Analogy: Vaccine ar Flight Simulator

Vaccine body te controlled dose e weakened pathogen introduce kore jeno immune system real infection ashle instantly fight korte pare. Thik temni, commercial airline crew shudhu emergency manual pore na — tara regular **flight simulator** e engine failure practice kore. Chaos Engineering holo apnar distributed system er jonno oi vaccine ar flight simulator.

### Chaos Engineering Chara Ki Break Kore

- **Untested Fallback Paths:** Cache down hole DB fallback er code 6 mash run na howay ekta schema migration shetake silently break kore diyeche.
- **Misconfigured Timeouts & Retry Storms:** Downstream slow hole aggressive retries healthy node gulokeo 3x–5x traffic diye crash koray.
- **Hidden SPOFs:** Multi-AZ design thakleo ekta internal library hardcoded primary region call korche — AZ failover holei app down.
- **Alert Blindness & Stale Runbooks:** Customer checkout korte parchen na kintu dashboard green; on-call runbook er purano command ar kaj korche na.

### Real Systems e Chaos Engineering

Netflix 2011 e **Chaos Monkey** (pore **Simian Army**, **FIT**, **ChAP**) diye production EC2 instance randomly terminate kora shuru kore — jar fole major AWS outage eo tara online chilo. Google regular **DiRT** (Disaster Recovery Testing) chalay, Amazon **GameDays** run kore, ar modern fintech platform gulo [High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery) continuous fault injection diye verify kore.

## 2. Architecture & Visual Diagram

Chaos Engineering kono random server bondho korar kaj na — eti ekta scientific, closed-loop control system.

```mermaid
flowchart TD
    Plan["1. Hypothesis & Experiment Spec"] --> Gate["2. Error Budget & Safety Gate"]
    Gate -->|"Budget Healthy"| Ctrl["3. Chaos Controller (Chaos Mesh / Litmus / AWS FIS)"]
    Gate -->|"Budget Exhausted"| Hold["Block Experiment & Alert SRE"]

    Ctrl -->|"Scoped Target (1 Pod / 1% Traffic)"| Agent["4. Fault Injector (DaemonSet / Sidecar / Cloud API)"]
    Agent -->|"Inject Latency, Error, Kill, Partition"| Target["5. Target Workload (Production / Canary)"]

    Target -->|"Metrics, Logs, Traces"| Obs["6. Observability Stack (Prometheus / CloudWatch)"]
    Obs -->|"Evaluate Steady-State SLIs every 10s"| Guard["7. Automated Guardrail & Abort Engine"]

    Guard -->|"SLI Breach Detected"| Abort["Immediate Rollback & Fault Cleanup"]
    Abort --> Ctrl
    Guard -->|"Steady State Held until TTL"| Cleanup["Graceful Fault Removal"]
    Cleanup --> Learn["8. Post-Experiment Analysis & Hardening"]
    Abort --> Learn
```

### Architecture Walkthrough

1. **Hypothesis & Experiment Spec:** Declarative manifest e steady-state SLI, exact fault, blast radius, ar abort threshold define kora hoy.
2. **Error Budget & Safety Gate:** [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) healthy thakle (e.g., monthly error budget at least 25% remaining) tobei experiment allow hoy.
3. **Chaos Controller:** Central orchestrator (Chaos Mesh, LitmusChaos, AWS FIS) target select kore ar blast radius enforce kore.
4. **Fault Injector:** Privileged DaemonSet (`tc` / `iptables` / eBPF), L7 Envoy sidecar, ba cloud API actual fault apply kore.
5. **Observability & Automated Guardrail:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) er telemetry real-time e poll kore SLI evaluate kora hoy; breach hole 15–30s er moddhei rollback signal pathano hoy.
6. **Post-Experiment Learning:** Pass ba abort jai hok, missing circuit breaker, slow failover, ba alert gap ticket hishebe track hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Principles & Steady-State Hypothesis

Chaos Engineering er 5 ta core principle:

1. **Build a Hypothesis Around Steady-State Behavior:** Internal CPU/RAM er cheye user-facing **SLI** measure korun. Udoharon: *"Checkout success rate 99.95% er upore, p99 latency 250ms er niche, ar throughput 450 orders/min er 5% variance er moddhe thakbe."*
2. **Vary Real-World Events:** Shudhu server crash na — latency spike, DNS timeout, expired TLS cert, clock skew, dependency HTTP 503, ar packet loss simulate korun.
3. **Run Experiments in Production:** Staging er traffic, data size, ar cache hit ratio production er 100% replica hoy na. Staging e validate kore tight blast radius niye production e run korun.
4. **Automate Continuously:** Ekbar manually test korle 2 shoptaho pore notun deploy resilience break korte pare. Scheduled CI/CD chaos regression dhore fele.
5. **Minimize Blast Radius:** Prottekta experiment e strict target limit ar instant rollback thakte hobe.

#### 4-Phase Scientific Execution Loop

1. **Baseline (Pre-Chaos):** 5–10 minute dhore normal SLI record (e.g., error rate `0.04%`, p99 `140ms`).
2. **Control vs Experimental Group:** 99% traffic unmodified **Control Group** e ar 1% traffic ba 1 ta canary pod **Experimental Group** e fault pay — jate external traffic spike theke chaos impact alada kora jay.
3. **Hypothesis Check (During Chaos):** Fault active thakakalin every 10–15s SLI threshold check kora hoy.
4. **Recovery Validation (Post-Chaos):** Fault remove korar 2–5 minute por baseline e fire ashe kina verify kora hoy (stuck connection pool ba open circuit breaker dhorar jonno).

### 3.2 Blast Radius Control & Safety Guardrails

#### Progressive Blast Radius Ladder

1. **Level 1 — Dev / Staging:** k6 / Locust load diye basic timeout, retry, ar circuit breaker verify.
2. **Level 2 — Synthetic Prod Traffic:** Production cluster e shudhu `x-chaos-canary: true` header matching probe traffic e fault (0% customer impact).
3. **Level 3 — Single Pod / 1% Canary:** 20 ta replica er moddhe 1 ta pod (`mode: fixed`, `value: "1"`) ba 1% traffic.
4. **Level 4 — Single Availability Zone:** Ekta full AZ drain/blackhole kore multi-AZ failover ar [Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure) verify.
5. **Level 5 — Regional Failover:** Multi-region isolation ar DR switchover drill.

#### Containment Guardrails

- **Strict Label & Fixed-Count Scoping:** Wildcard selector avoid kore namespace + deployment label + `mode: fixed` use korun.
- **L7 Header Routing:** [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) (Envoy/Istio) diye shudhu synthetic test header e fault route korun.
- **Automated Stop Conditions:** Prometheus Alertmanager ba CloudWatch Alarm breach (e.g., `5xx` above 1% for 30s) holei automatic abort trigger hoy.
- **Hard TTL & Local Lease:** Fault duration (`duration: 120s`) daemon side e enforced thake — controller crash korleo lease expire holei kernel rule flush hoy.

### 3.3 Fault Injection Taxonomy & Under-the-Hood Mechanics

#### 1. Latency Injection (The Silent Killer)

Hard crash er cheye **slowness** beshi dangerous. Server crash korle load balancer 5s e node remove kore; kintu downstream 150ms er jaygay 2,500ms nile upstream thread pool ar DB connection pool fill hoye puro tier freeze hoye jay.

- **Kernel Layer:** Linux `tc` (Traffic Control) `netem` qdisc target container er network namespace (`eth0` via `nsenter`) e attach hoye delay (`250ms`), jitter (`50ms`), ar correlation (`25%`) inject kore.
- **L7 Proxy Layer:** Envoy `envoy.filters.http.fault` specific route (`/v1/payments/charge`) ba header e delay add kore.
- **Verifies:** [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) er timeout budget, retry jitter, ar bulkhead isolation.

#### 2. Error / Fault Response Injection

Proxy ba middleware layer e specific percentage request e HTTP `500`, `503`, `429`, ba gRPC `UNAVAILABLE` / `DEADLINE_EXCEEDED` return korano hoy (Istio VirtualService, Chaos Mesh `HTTPChaos` via `tproxy`). Eta [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) er circuit breaker trip threshold, graceful degradation, ar exponential backoff verify kore.

#### 3. Node, Pod & Process Kill

- **`SIGTERM` vs `SIGKILL` (`kill -9`):** `SIGTERM` graceful shutdown (in-flight request drain, Kafka offset commit) test kore; `SIGKILL` sudden power loss (WAL recovery, lock TTL expiration) test kore.
- **Verifies:** `PodDisruptionBudget` (PDB), [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) readiness probes, autoscaler recovery time, ar [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks) er failover latency (under 3s).

#### 4. Network Partition & Packet Manipulation

Target container namespace e `iptables` / `nftables` `DROP` (silent TCP hang) vs `REJECT` (instant `ECONNREFUSED`), packet loss (`5%–15%`), ba bandwidth cap (`1Mbps`) inject kora hoy. Asymmetric partition (A→B works, B→A drops) real switch failure simulate kore ar [CAP & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) / split-brain fencing verify kore.

#### 5. Resource Exhaustion (CPU, Memory, Disk I/O)

`stress-ng` / cgroup quota diye CPU throttling ar OOMKill simulate kora hoy, ar FUSE filesystem (`IOChaos`) diye `/var/lib/postgresql/data` te `read`/`write` latency ba `ENOSPC` (disk full) error inject kora hoy.

```mermaid
sequenceDiagram
    participant Ops as Chaos Controller
    participant Daemon as Chaos Daemon (Linux tc)
    participant App as Checkout Service Pod
    participant Prom as Prometheus Metrics

    Ops->>Prom: Query baseline SLI (5m window)
    Prom-->>Ops: Error rate 0.03 percent, p99 135ms

    Ops->>Daemon: Apply netem delay 250ms +/- 50ms (TTL 120s)
    Daemon->>App: Attach tc qdisc to pod eth0 namespace
    Daemon-->>Ops: Fault active

    loop Every 10s during experiment
        Ops->>Prom: Evaluate steady-state hypothesis
        Prom-->>Ops: Error rate 1.8 percent, p99 980ms (BREACH)
    end

    Ops->>Daemon: Immediate Abort - flush tc qdisc
    Daemon->>App: Remove netem rule from eth0
    Daemon-->>Ops: Cleanup verified

    Ops->>Prom: Verify post-abort recovery (2m window)
    Prom-->>Ops: Error rate 0.04 percent, p99 142ms
```

### 3.4 Game Days: People, Process & Execution

**Game Day** holo ekta scheduled, time-boxed (2–4 hour) live team drill jekhane system er shathe **manush, runbook, dashboard, ar communication** test kora hoy.

1. **Preparation (1–2 Weeks Prior):** High-risk scenario select korun (e.g., *"Primary PostgreSQL AZ failure"*), written charter e hypothesis + blast radius + abort criteria likhun, [Alerting and Dashboards](/track-13-observability/05-alerting-and-dashboards) verify korun, ar Support/Product ke inform korun.
2. **Roles:** **Experiment Lead** (fault inject + abort control), **Incident Commander** (response coordinate kore [Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems) follow kore), **Scribe** (timeline + MTTD log kore), **Responders** ([Distributed Tracing](/track-13-observability/04-distributed-tracing) ar metrics diye diagnose kore).
3. **Execution (60–90 Min):** Baseline check → Fault inject → Alert timing & runbook effectiveness observe → Mitigate → Rollback & recovery confirm.
4. **Blameless Debrief (Within 48h):** Gap gulo (late alert, stale IAM permission, missing dashboard panel) ticket kore fix deploy er por **automated continuous chaos test** e convert korun.

### 3.5 Modern Tooling Landscape (Chaos Mesh, LitmusChaos, AWS FIS)

- **Chaos Mesh (CNCF Incubating):** Kubernetes-native. `chaos-controller-manager` CRD watch kore ar privileged `chaos-daemon` DaemonSet Linux `nsenter`, `tc`, `iptables`, FUSE, ar eBPF diye Pod, Network, IO, Stress, HTTP, DNS, Time, ar JVM fault inject kore. `Workflow` CRD serial/parallel pipelines ar hard deadlines support kore.
- **LitmusChaos (CNCF Incubating):** K8s + multi-cloud (AWS, GCP, Azure, VMware, bare-metal) via ChaosCenter ar ChaosHub. Er killer feature holo declarative **Resilience Probes** (`httpProbe`, `cmdProbe`, `promProbe`, `k8sProbe`) ja `SOT`, `Continuous`, ar `EOT` phase e steady state evaluate kore `Resilience Score` (0–100%) dey.
- **AWS Fault Injection Service (AWS FIS):** Fully managed AWS-native cloud fault injector — EC2 stop/terminate, RDS/Aurora Multi-AZ failover, EKS node disruption, EBS I/O pause, ar **AZ Power Interruption**. Native IAM scoping ar CloudWatch Alarm stop conditions built-in thake.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Chaos Mesh: Scoped Network Latency Workflow (Kubernetes YAML)

Ei manifest ta `payments` namespace er `payment-gateway` canary tier er **shudhu 1 ta pod** (`mode: fixed`, `value: "1"`) theke `fraud-engine` egress traffic e `250ms +/- 50ms` delay inject kore exactly `2m` er jonno, then 1m cooldown window dey.

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: Workflow
metadata:
  name: payment-fraud-latency-drill
  namespace: chaos-testing
  labels:
    owner: reliability-sre
    blast-radius: single-pod
spec:
  entry: run-latency-and-verify
  templates:
    - name: run-latency-and-verify
      templateType: Serial
      deadline: 5m
      children:
        - inject-fraud-service-latency
        - post-recovery-cooldown

    # Inject 250ms (+/- 50ms jitter) outbound delay on exactly 1 canary pod
    - name: inject-fraud-service-latency
      templateType: NetworkChaos
      deadline: 2m
      networkChaos:
        action: delay
        mode: fixed
        value: "1"
        selector:
          namespaces:
            - payments
          labelSelectors:
            app: payment-gateway
            tier: canary
        delay:
          latency: "250ms"
          jitter: "50ms"
          correlation: "25"
        # Scope delay strictly to egress traffic toward fraud-engine
        direction: to
        target:
          mode: all
          selector:
            namespaces:
              - risk
            labelSelectors:
              app: fraud-engine

    # Explicit cooldown window for connection pools and metrics to stabilize
    - name: post-recovery-cooldown
      templateType: Suspend
      deadline: 1m
```

**Production safety:** `mode: fixed` + `tier: canary` blast radius 1 pod e cap kore, `direction: to` Kubernetes liveness probe o Prometheus scrape ke untouched rakhe, ar `deadline: 2m` automatic cleanup guarantee kore.

### 4.2 AWS FIS: RDS Failover & EC2 Stop with CloudWatch Guardrail (Terraform HCL)

Ei Terraform config ta RDS Multi-AZ failover trigger kore ar opt-in tagged (`ChaosEligible = true`) EC2 instance gulo theke `COUNT(1)` instance 3 minute er jonno stop kore. Checkout 5xx alarm breach holei AWS FIS experiment abort kore dey.

```hcl
# Automated stop condition: abort if ALB target 5xx count exceeds threshold
resource "aws_cloudwatch_metric_alarm" "checkout_slo_guardrail" {
  alarm_name          = "chaos-guardrail-checkout-5xx-breach"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  metric_name         = "HTTPCode_Target_5XX_Count"
  namespace           = "AWS/ApplicationELB"
  period              = 60
  statistic           = "Sum"
  threshold           = 25
  treat_missing_data  = "notBreaching"

  dimensions = {
    TargetGroup = var.checkout_target_group_arn_suffix
  }
}

resource "aws_fis_experiment_template" "az_resilience_drill" {
  description = "Verify checkout survives RDS Multi-AZ failover and 1 EC2 worker stop"
  role_arn    = aws_iam_role.fis_experiment_role.arn

  stop_condition {
    source = "aws:cloudwatch:alarm"
    value  = aws_cloudwatch_metric_alarm.checkout_slo_guardrail.arn
  }

  target {
    name           = "CheckoutWorkerSingleInstance"
    resource_type  = "aws:ec2:instance"
    selection_mode = "COUNT(1)"

    resource_tag {
      key   = "Service"
      value = "checkout-api"
    }
    resource_tag {
      key   = "ChaosEligible"
      value = "true"
    }
    filter {
      path   = "State.Name"
      values = ["running"]
    }
  }

  target {
    name           = "CheckoutPrimaryRDS"
    resource_type  = "aws:rds:db"
    selection_mode = "ALL"
    resource_arns  = [var.checkout_rds_instance_arn]
  }

  action {
    name      = "FailoverPrimaryDatabase"
    action_id = "aws:rds:reboot-db-instances"
    parameter {
      key   = "forceFailover"
      value = "true"
    }
    target {
      key   = "DBInstances"
      value = "CheckoutPrimaryRDS"
    }
  }

  action {
    name        = "StopSingleCheckoutWorker"
    action_id   = "aws:ec2:stop-instances"
    start_after = ["FailoverPrimaryDatabase"]
    parameter {
      key   = "startInstancesAfterDuration"
      value = "PT3M"
    }
    target {
      key   = "Instances"
      value = "CheckoutWorkerSingleInstance"
    }
  }
}
```

**Production safety:** Explicit `ChaosEligible = true` opt-in tag, `COUNT(1)` cap, `startInstancesAfterDuration = "PT3M"` auto-start, ar CloudWatch `stop_condition` combined bhabe unintended blast radius prevent kore.

### 4.3 Fail-Closed Steady-State Hypothesis Guardrail Runner (TypeScript)

Automated chaos e Prometheus query kore steady-state check korar Node.js 20+ TypeScript runner. SLI breach hole ba telemetry blind hoye gele (fail-closed) immediately abort webhook fire kore.

```ts
const PROMETHEUS_URL = process.env.PROMETHEUS_URL ?? "http://prometheus.monitoring.svc:9090";
const CHAOS_ABORT_WEBHOOK = process.env.CHAOS_ABORT_WEBHOOK ?? "";
const QUERY_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 10_000;
const MAX_TELEMETRY_ERRORS = 2;

interface SteadyStateRule {
  readonly name: string;
  readonly promql: string;
  readonly maxAllowed: number;
}

interface PromResult {
  readonly status: "success" | "error";
  readonly data?: { readonly result: ReadonlyArray<{ readonly value: readonly [number, string] }> };
  readonly error?: string;
}

const CHECKOUT_RULES: readonly SteadyStateRule[] = [
  {
    name: "Checkout 5xx Ratio",
    promql: 'sum(rate(http_requests_total{service="checkout",status=~"5.."}[1m])) / clamp_min(sum(rate(http_requests_total{service="checkout"}[1m])), 1)',
    maxAllowed: 0.005, // 0.5% cap
  },
  {
    name: "Checkout p99 Latency (s)",
    promql: 'histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket{service="checkout"}[1m])) by (le))',
    maxAllowed: 0.35, // 350ms cap
  },
];

async function queryProm(promql: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS);
  try {
    const url = new URL("/api/v1/query", PROMETHEUS_URL);
    url.searchParams.set("query", promql);
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Prometheus HTTP ${res.status}`);

    const body = (await res.json()) as PromResult;
    if (body.status !== "success" || !body.data) {
      throw new Error(`PromQL failed: ${body.error ?? "unknown"}`);
    }
    const raw = body.data.result[0]?.value[1];
    if (raw === undefined) return 0;

    const value = Number.parseFloat(raw);
    if (!Number.isFinite(value)) throw new Error(`Invalid sample: ${raw}`);
    return value;
  } finally {
    clearTimeout(timer);
  }
}

async function abortExperiment(experimentId: string, reason: string): Promise<void> {
  if (!CHAOS_ABORT_WEBHOOK) {
    console.error(`[ABORT] Manual rollback required for ${experimentId}: ${reason}`);
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS);
  try {
    const res = await fetch(CHAOS_ABORT_WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ experimentId, reason, abortedAt: new Date().toISOString() }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Abort webhook HTTP ${res.status}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function runGuardrail(experimentId: string, durationMs: number): Promise<boolean> {
  const deadline = Date.now() + durationMs;
  let telemetryErrors = 0;

  while (Date.now() < deadline) {
    try {
      for (const rule of CHECKOUT_RULES) {
        const value = await queryProm(rule.promql);
        if (value > rule.maxAllowed) {
          await abortExperiment(experimentId, `${rule.name} breached: ${value.toFixed(4)} > ${rule.maxAllowed}`);
          return false;
        }
      }
      telemetryErrors = 0;
    } catch (err: unknown) {
      telemetryErrors += 1;
      // Fail-closed: abort immediately if observability goes blind
      if (telemetryErrors >= MAX_TELEMETRY_ERRORS) {
        const msg = err instanceof Error ? err.message : String(err);
        await abortExperiment(experimentId, `Telemetry blind (${telemetryErrors} failures): ${msg}`);
        return false;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return true;
}
```

**Fail-closed guarantee:** Prometheus unreachable hole `MAX_TELEMETRY_ERRORS` (2 consecutive poll = 20s) porei experiment abort hoye jay — blind obosthay chaos cholte dey na.

## 5. System Designer's Trade-offs

### Tooling & Approach Comparison

| Dimension | Chaos Mesh | LitmusChaos | AWS FIS | Service Mesh (Istio / Envoy) | Manual Game Day Scripts |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Failure Layer** | K8s Pods, Network (`tc`/`iptables`), Disk I/O, DNS, Clock, JVM | K8s Pods, Nodes, Multi-Cloud APIs, Bare Metal | AWS Resources (EC2, RDS, EKS, EBS, AZ Power) | L7 HTTP/gRPC (delay, status codes, headers) | Custom cross-layer scenarios |
| **Steady-State Checks** | External (Prometheus/Alertmanager or Workflow step) | Native declarative Probes (`promProbe`, `httpProbe`, `k8sProbe`) | Native CloudWatch Alarm stop conditions | External dashboards / Prometheus | Human observation + dashboards |
| **Blast Radius Control** | Pod count/%, namespace, labels, egress target | Pod/node %, namespace, ChaosEngine scope | ARN, opt-in tags, `COUNT(n)` / `PERCENT(n)` | Per-route, per-header (`x-chaos-canary`), per-user % | High human error risk |
| **Operational Overhead** | Medium (CRDs + privileged DaemonSet) | Medium-High (ChaosCenter UI + MongoDB + Agents) | Low (fully managed AWS service) | Low if mesh exists; High to adopt mesh | Low setup, high manual effort |
| **Best Fit** | K8s-first teams wanting deep kernel/IO/network faults | Enterprises needing GitOps ChaosHub + resilience scoring | AWS-heavy teams testing RDS/AZ/EC2 failovers | Zero-impact L7 fault testing on synthetic prod traffic | Early teams building incident muscle memory |

### When to Use

- Distributed multi-service architecture (microservices, caches, queues, multi-AZ DB) jekhane cascading failure predict kora kothin.
- Solid [Observability Fundamentals](/track-13-observability/01-observability-fundamentals), CI/CD, ar core [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) already production e running ache.
- Strict availability SLO (`99.9%` ba tar upore — monthly error budget under 43 min) ar multi-region DR failover verify kora dorkar.

### When NOT to Use

- **Missing Observability:** Normal steady state ba p99 latency na janle chaos chalano dangerous; age [Metrics and Prometheus](/track-13-observability/03-metrics-and-prometheus) setup korun.
- **Unstable System:** Error budget already exhausted thakle ba known P1 bug unresolved thakle age stability fix korun.
- **Simple Single-Node Monolith:** Early startup er single DB + single API server e chaos overkill; age backup ar basic HA build korun.
- **No Instant Rollback:** Automated stop condition ar verified rollback path chara prod e fault inject korben na.

### Pros

- Business hour e team ready thaka obosthay unknown unknowns (retry storms, broken fallbacks, stale DNS, split-brain) expose kore.
- Regular Game Days on-call MTTR dramatically komay (often 45+ min theke under 10 min) ar runbook fresh rakhe.
- Continuous automated chaos future deploy e resilience regression prevent kore.

### Cons

- Misconfigured blast radius ba broken abort path real customer outage create korte pare.
- Dedicated SRE bandwidth lage workflows, probes, ar Game Days maintain korte.
- Shudhu pod-kill test korle false confidence create hoy jokhon network latency ba DNS failure untested theke jay.

### Alternatives & Complements

- **[Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing):** Normal condition e throughput saturation test kore; chaos tests *failure under load* — duita complementary.
- **[Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies) (Canary & Shadow Traffic):** Release risk komay; chaos adopt korar age mandatory prerequisite.
- **Deterministic Simulation Testing (DST):** FoundationDB, TigerBeetle, ar Antithesis er moto single-process deterministic simulator fixed random seed diye 100% reproducible distributed protocol testing dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Running Chaos Without Business SLIs ("Flying Blind")

- **Symptom:** Redis node kill korar por kono alert fire koreni tai team experiment "passed" declare korlo, kintu 20 minute por 150 ta customer ticket ashlo je promo code kaj korche na.
- **Root Cause:** Steady-state check shudhu HTTP `200 OK` rate dekhchilo; service silently empty discount fallback return korchilo ar `promo_redemption_rate` monitor chilo na.
- **Fix:** Hypothesis e always business SLI (checkout conversion, orders/min) + RED metrics add korun ar guardrail fail-closed configure korun.

### Pitfall 2: Orphaned Kernel Fault Rules After Controller Crash

- **Symptom:** 2-minute network partition experiment cancel korar poro duita service 45 minute dhore unreachable chilo.
- **Root Cause:** Chaos controller OOMKill hoyechilo ba engineer `kubectl delete --force --grace-period=0` run korechilo, tai CRD finalizer run hoyni ar target node e `iptables` / `tc netem` rule stuck hoye royeche.
- **Fix:** Kokhonoi Chaos CRD force-delete korben na; daemon-side local hard TTL configure korun ar runbook e manual emergency flush (`tc qdisc del dev eth0 root` / `iptables -F`) ready rakhun.

### Pitfall 3: Retry-Storm Amplification Turning 1% Fault Into 100% Outage

- **Symptom:** 10 ta pod er moddhe shudhu 1 ta pod e `800ms` latency inject korar 2 minute por baki 9 ta healthy pod o crash kore puro service down hoye gelo.
- **Root Cause:** Upstream gateway timeout `500ms` ar 3 retries without jitter/backoff chilo — slow pod er request retry hoye healthy pod gulote 3x extra load pathiye thread pool saturate kore dilo.
- **Fix:** Latency chaos er age [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) er retry budget (max 10% retry cap) ar circuit breaker verify korun; prothome synthetic header traffic diye test korun.

### Pitfall 4: Trusting Staging Failover Numbers for Production

- **Symptom:** Staging e RDS failover 18 second e pass korechilo, kintu production AZ outage e failover nite 4.5 minute laglo ar app reconnect korlo na.
- **Root Cause:** Staging e 2 GB data chilo vs production e 1.4 TB (WAL replay 15x slower), ar production JVM permanent DNS caching (`networkaddress.cache.ttl`) purano primary IP dhore rekhechilo.
- **Fix:** Staging e shudhu mechanics test korun; real failover timing, DNS TTL (30s or lower), ar connection pool eviction scoped production Game Day te verify korun.

### Pitfall 5: Ignoring Error Budgets & Causing Chaos Fatigue

- **Symptom:** Product leadership production chaos ban kore dilo.
- **Root Cause:** Dui-ta real outage howa bad week eo automated weekly chaos cron Friday afternoon e run hoye user-visible latency blip create korlo.
- **Fix:** Chaos scheduler ke [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) er error budget API diye gate korun — budget 25% er niche namle ba active SEV-1/SEV-2 cholle auto-pause.

### 1-Minute Cheat Sheet

- **Core Goal:** Controlled experiment diye production er unknown unknowns agei khuje ber kora — random server destruction na.
- **Steady-State First:** Always measurable user-facing SLI hypothesis (error rate, p99 latency, business throughput) diye start korun, shudhu CPU/RAM diye na.
- **Blast Radius Ladder:** Staging → Synthetic prod header (`x-chaos-canary`) → Single canary pod (`mode: fixed`, `value: "1"`) → Single AZ → Multi-Region.
- **Fail-Closed Guardrails:** Automated stop condition (Prometheus / CloudWatch Alarm) 15–30s e breach dhorlei abort korbe; telemetry blind holeo abort korbe.
- **Latency Beats Crashes:** Hard `SIGKILL` er cheye `tc netem` latency injection beshi dangerous failure mode (thread starvation, retry storm, connection pool exhaustion) expose kore.
- **5 Fault Types:** Latency (`tc netem` / Envoy), HTTP/gRPC Errors, Pod/Node Kill (`SIGTERM` vs `SIGKILL`), Network Partition (`iptables` `DROP` vs `REJECT`), ar Resource Stress (CPU/Memory/FUSE Disk I/O).
- **Game Days Test Humans:** 2–4 hour drills with Experiment Lead, Incident Commander, Scribe, ar Responders verify runbooks, alert MTTD, ar team coordination.
- **Tool Selection:** K8s deep kernel/network/IO → **Chaos Mesh**; K8s + declarative steady-state Probes & scoring → **LitmusChaos**; AWS EC2/RDS/AZ infra → **AWS FIS**; zero-impact prod L7 → **Istio/Envoy**.
- **Error Budget Gate:** Error budget exhausted, active incident, ba incomplete observability thakle chaos run korben na.
- **Automate Learnings:** Game Day te pawa bug fix kore continuous automated chaos regression suite e add korun.
