---
title: "Availability, Reliability & Durability"
description: "The nines and downtime budgets, MTBF/MTTR, series vs parallel availability, redundancy, durability vs availability, and intro to SLI/SLO/SLA."
---

# Availability, Reliability & Durability

> Fast server banano ek kotha, kintu raat 3 tay ekta disk crash ba datacenter outage holeo system cholte thakbe ar ekta taka ba ekta order-o harabe na — sheta puro onno level er engineering. Ei module e amra availability, reliability, ar durability er core math ar building blocks shikhbo.

**Prerequisites:** [What Is System Design?](/track-01-foundations/01-what-is-system-design) · [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) · [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta online pharmacy run korchen. App super fast — p99 latency 80ms, load test eo 5,000 QPS handle kore. Kintu ek shokale tin ta alada incident ghotlo:

1. **Incident A:** Cloud provider er ekta Availability Zone (AZ) e power trip korlo. Shob server ekta AZ te chilo, tai 45 minute puro site `503 Service Unavailable` dekhailo.
2. **Incident B:** Site 100% up chilo, protiti request 50ms e `200 OK` dise — kintu pricing bug er karone 1,000 takar medicine 10 taka charge hoyeche ar prescription bhul user er account e save hoyeche.
3. **Incident C:** Primary database er disk corrupt holo, ar last 6 ghontar kono backup chilo na. Site 1 ghonta por abar up holo, kintu shokaler 1,200 ta confirmed order chirodiner jonno harai gelo.

Ei tintai failure — kintu tara tin ta alada quality attribute break koreche:

- **Availability** (Incident A): System ta ki ekhon reachable ar request accept korche?
- **Reliability** (Incident B): System ta ki **shothik kaaj ta** consistently korche, silent bug ba corruption chhara?
- **Durability** (Incident C): Ekbar data write confirm korar por, sheta ki disk crash ba datacenter failure holeo **kokhono harabe na**?

Ekta simple bank analogy bhabun: branch shokal 9 ta theke rat 9 ta khola thaka holo **availability**; 5,000 taka deposit korle apnar account e thik 5,000 taka-i joma howa holo **reliability**; ar branch e agun lagleo fireproof off-site vault e apnar balance shurokkhito thaka holo **durability**.

**Ei tin ta attribute independent.** Ekta system highly available kintu unreliable hote pare (fast `200 OK` diye bhul data return korche). Abar offline archive ba Amazon S3 Glacier ultra-durable kintu low-availability (data bochorer por bochor thakbe, kintu read korte ghonta lage). Ar persistence-chhara Redis cache highly available kintu low-durability — server restart holei data gayeb.

Real world e protiti boro system ei tin ta alada bhabe tune kore: payment gateway (Stripe, bKash) durability te zero compromise kore, Netflix playback availability prioritize kore, ar AWS S3 11 nines durability er shathe 4 nines availability alada guarantee dey.

## 2. Architecture & Visual Diagram

Single Point of Failure (SPOF) shorano ar Multi-AZ redundancy kivabe availability ar durability eksathe baray, ta nicher architecture diagram e dekhano holo.

```mermaid
flowchart TB
  U["Users (Web / Mobile)"] --> DNS["Geo-Aware DNS (Health Checks)"]
  DNS --> LB1["Load Balancer (AZ-A, Active)"]
  DNS --> LB2["Load Balancer (AZ-B, Active)"]

  subgraph AZA["Availability Zone A"]
    LB1 --> APIA1["API Server A1"]
    LB1 --> APIA2["API Server A2"]
    APIA1 --> DBPrimary[("PostgreSQL Primary")]
    APIA2 --> DBPrimary
  end

  subgraph AZB["Availability Zone B"]
    LB2 --> APIB1["API Server B1"]
    LB2 --> APIB2["API Server B2"]
    APIB1 --> DBPrimary
    APIB2 --> DBPrimary
    DBPrimary -. "synchronous WAL replication" .-> DBStandby[("PostgreSQL Sync Standby")]
  end

  subgraph DUR["Durable Storage Layer"]
    DBPrimary -. "continuous WAL archiving" .-> OBJ[("Multi-AZ Object Storage (S3)")]
    OBJ -. "cross-region replication" .-> DR[("Remote Region Backup Vault")]
  end

  APIA1 -. "metrics / SLI" .-> MON["Observability & Alerting"]
  APIB1 -. "metrics / SLI" .-> MON
```

**Diagram walkthrough:**

- **DNS with Health Checks:** User request prothom e DNS e jay ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)). Jodi AZ-A er load balancer respond na kore, health check automated bhabe traffic AZ-B er load balancer e shift kore dey.
- **Redundant Load Balancers (Active-Active):** Ekta single load balancer thakle sheta nijei SPOF hoye jeto. Dui AZ te duita load balancer eksathe traffic serve kore ([Load Balancing](/track-02-networking/06-load-balancing)).
- **Stateless API Tier across AZs:** Protiti AZ te multiple stateless API server ache (`A1`, `A2`, `B1`, `B2`). Ekta machine ba puro ekta AZ mara geleo baki AZ traffic absorb kore.
- **Database Primary + Synchronous Standby:** Write gulo `PostgreSQL Primary` te jay, kintu commit confirm korar age synchronous replication diye AZ-B er `PostgreSQL Sync Standby` te WAL (Write-Ahead Log) write hoy ([Replication](/track-05-database-internals-scaling/02-replication)). Primary crash korle standby data loss chharai promote hote pare.
- **Durable Backup Layer:** Continuous WAL archiving ar daily snapshot Multi-AZ Object Storage e jay, ar shekhan theke remote region e copy hoy — jate puro ekta region disaster ba accidental `DROP TABLE` thekeo data recover kora jay ([Backup, Recovery & Point-in-Time Restore](/track-05-database-internals-scaling/04-backup-recovery-pitr)).
- **Observability & Alerting:** Protiti tier SLI metric emit kore jate problem hole detection time (MTTD) minute er bodole second e namiye ana jay.

## 3. Deep Dive & Working Mechanism

### 3.1 The "Nines" and Downtime Budgets

Availability percentage diye bola hoy, ar decimal e koyta `9` ache sheta diye shorthand daka hoy — **"the nines."** Standard hishabe 1 bochor = 365 din = 525,600 minute, 1 mash = 30 din = 43,200 minute.

| Availability | Shorthand | Downtime / Year | Downtime / 30-Day Month | Downtime / Week | Typical Use Case |
|---|---|---|---|---|---|
| 99% | Two nines | 3.65 days | 7.20 hours | 1.68 hours | Internal admin tool, staging |
| 99.9% | Three nines | 8.76 hours | 43.2 minutes | 10.1 minutes | Standard SaaS, e-commerce |
| 99.95% | Three and a half nines | 4.38 hours | 21.6 minutes | 5.04 minutes | Mature B2B SaaS, ride-sharing |
| 99.99% | Four nines | 52.56 minutes | 4.32 minutes | 1.01 minutes | Payment API, core auth, cloud DB |
| 99.999% | Five nines | 5.26 minutes | 25.9 seconds | 6.05 seconds | Telecom backbone, global DNS |

Protiti extra "nine" allowed downtime **10x komay**, kintu infra cost ar complexity **3x–10x baray**:

- **99.9% (43.2 min/month):** On-call engineer alert peye manual failover korleo budget er bhitore thaka jay.
- **99.99% (4.32 min/month):** Laptop kholar agei budget shesh — **automated failover, zero-downtime deploy, ar multi-AZ redundancy mandatory**.
- **99.999% (25.9 sec/month):** Multi-region active-active, automated canary rollback, ar strict fault isolation lage. User er nijer mobile internet ~99%–99.5% available, tai business need chhara five nines kena waste.

### 3.2 MTBF, MTTR, MTTD, and How Availability Is Measured

Availability nirbhor kore duita metric er upor — system koto gheno gheno fail kore, ar fail korle koto druto recover hoy:

- **MTTF (Mean Time To Failure):** Non-repairable hardware (jemon ekta SSD) fail howar age average lifespan.
- **MTBF (Mean Time Between Failures):** Repairable system e duita failure er moddhe average time gap.
- **MTTD (Mean Time To Detect):** Failure ghotar por alert/monitoring e dhora porte joto shomoy lage.
- **MTTR (Mean Time To Recovery):** Failure theke system abar healthy obosthay firte joto shomoy lage.

```text
Availability = MTBF / (MTBF + MTTR)
```

Dhorun apnar service 30 din por por fail kore (`MTBF = 43,200 min`) ar recover korte 1 ghonta lage (`MTTR = 60 min`):
`Availability = 43,200 / (43,200 + 60) = 99.86%` (three nines er niche!).

- **MTBF double korle** (`86,400 min`, `MTTR = 60 min`): `86,400 / 86,460 = 99.93%`.
- **MTTR 60 min → 3 min korle** (automated failover + rollback, same `MTBF = 43,200 min`): `43,200 / 43,203 = 99.993%` (four nines!).

**Key insight:** Failure zero kora jay na — tai top SRE team gulo **MTTR komanor** (fast detection, automated failover, instant rollback) upor beshi invest kore.

#### Time-Based vs Request-Based Availability

Time-based uptime (`Uptime / Total Time`) peak vs off-peak bujhe na: raat 4 tay 5 QPS e 10 min outage (3,000 failed req) ar dupur 1 tay 10,000 QPS e 1 min outage (600,000 failed req) — time-based metric e raater ta 10x kharap dekhabe, jodio dupure **200x beshi user affected**. Tai modern system e **request-based availability (yield)** use hoy:

```text
Request Availability = Successful Valid Requests / Total Valid Requests
```

Client error (`400`, `404`) bad diye `2xx`/`3xx` = good, ar `5xx` / timeout = bad dhora hoy.

### 3.3 Availability in Series vs Parallel

Real system onek component er series chain ar parallel pool diye toiri. Ei duitar math completely ulta behavior dekhay.

```mermaid
flowchart LR
  subgraph SER["Series Chain (AND Logic — Any Failure Breaks Path)"]
    direction LR
    S1["Gateway (99.9%)"] --> S2["Auth Service (99.9%)"] --> S3["Order API (99.9%)"] --> S4["Payment API (99.9%)"] --> S5["Primary DB (99.9%)"]
  end

  subgraph PAR["Parallel Pool (OR Logic — Survives Node Failure)"]
    direction LR
    IN["Load Balancer"] --> P1["API Node 1 (99.9%)"]
    IN --> P2["API Node 2 (99.9%)"]
    P1 --> SHARED[("Shared DB — Hidden SPOF!")]
    P2 --> SHARED
  end
```

#### Components in Series (Multiplication Shrinks Availability)

`N` ta component shob gulo up thakle tobei request succeed kore (AND logic):

```text
A_series = A_1 * A_2 * ... * A_n
```

5 ta microservice (protiti 99.9%) sync chain e boshale: `(0.999)^5 = 99.50%` (downtime 43 min/month theke bere **3.6 hours/month**!). 20 ta service hole `0.999^20 = 98.02%`. Tai sync call chain chhoto rakha, non-critical dependency te graceful degradation, ar async queue use kora critical ([Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)).

#### Components in Parallel (Redundancy Multiplies Availability)

`N` ta independent node parallel e thakle jekono ekta up thaklei traffic serve hoy (OR logic):

```text
A_parallel = 1 - (1 - A_1) * (1 - A_2) * ... * (1 - A_n)
```

Duita 99.9% node parallel e boshale: `1 - (0.001)^2 = 99.9999%` (six nines theoretically).

#### Reality Check: Correlated (Common-Mode) Failures

Real production e duita 99.9% node kokhono six nines dey na, karon failure gulo **independent na**: same buggy deploy duitakei crash koray, same AZ power outage duitakei down kore, ar diagram er `Shared DB` mara gele 100 ta API node thakleo system down. Parallel math tokhoni kaaj kore jokhon **fault domain isolate** (multi-AZ, staggered rollout, DB failover) kora hoy.

### 3.4 Redundancy Patterns & Eliminating SPOFs

**Single Point of Failure (SPOF)** holo emon ekta component jeta mara gele puro critical path down hoy. Common hidden SPOF: single NAT Gateway, primary DB without failover, fallback-chhara single Redis, ekta DNS provider, ba mandatory config service.

Redundancy pattern dui dhoroner:

1. **Active-Active:** Shob node eksathe live traffic serve kore (e.g., stateless API servers behind LB). Capacity te **N+1** (1 node failure buffer) ba **N+2** (maintenance + sudden failure buffer) rakha hoy.
2. **Active-Passive (Failover):** Primary traffic handle kore; Standby tin dhoroner — **Cold** (off, backup restore, RTO hours), **Warm** (scaled-down sync replica, RTO 5–30 min), ar **Hot** (full-size sync replica, RTO 15–60 sec, RPO ≈ 0).

Stateful DB failover ar multi-region DR er full deep dive [High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery) module e ache.

### 3.5 Durability vs Availability (and RPO / RTO)

AWS S3 er example diye difference ta clear hoy: S3 Standard dey **99.99% availability** (four nines — bochore ~52 min unreachable hote pare) kintu **99.999999999% durability** (11 nines — 10M file store korle 10,000 bochore 1 ta file haranor statistical chance).

High durability 5 ta layer diye build kora hoy:

1. **WAL & `fsync`:** Client ke `OK` dewar age commit disk e flush kora, jate power cut e data na haray.
2. **Multi-AZ Replication:** Ontokoto 3 ta separate Availability Zone e copy rakha.
3. **Erasure Coding:** Data chunk + parity block (e.g., Reed-Solomon `10 + 4` shards) — 4 ta disk fail holeo 100% data recover hoy, full 3x copy er cheye kom cost e ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)).
4. **Checksums & Scrubbing:** Background job CRC32/SHA-256 verify kore silent disk corruption ("bit rot") dhora matroi healthy replica theke auto-heal kore.
5. **Immutable Off-Site Backups (PITR):** Replication accidental `DELETE` o 1ms e shob replica te copy kore; tai Point-in-Time Recovery ar immutable vault mandatory.

Recovery target duita standard metric e likha hoy:
- **RPO (Recovery Point Objective):** Disaster hole **koto shomoyer data harano acceptable** (`RPO = 0` mane zero data loss via sync replication).
- **RTO (Recovery Time Objective):** Disaster er por **koto shomoyer bhitore system abar online hote hobe** (`RTO = 1 min` mane hot failover; `4 hours` mane cold restore).

### 3.6 Intro to SLI, SLO, and SLA (and Error Budgets)

Vague reliability goal ke measurable korte Google SRE tin ta layer define koreche:

1. **SLI (Service Level Indicator):** User experience measure korar exact ratio — e.g., last 5m e `/api/v1/checkout` e non-5xx request er percentage, ba 250ms er niche complete howa request er percentage.
2. **SLO (Service Level Objective):** SLI er upor internal target + time window — e.g., *"Rolling 30-day window te 99.95% valid checkout request succeed korbe."*
3. **SLA (Service Level Agreement):** Customer er sathe legal contract (breach hole refund/credit). **Golden Rule:** SLA shobshomoy SLO er cheye **looser** hobe (jemon SLA = `99.9%`, internal SLO = `99.95%`) jate penalty howar onek agei team alert peye fix korte pare.

**Error Budget = `1 - SLO`:** 99.9% 30-day SLO mane **0.1% error budget** (43.2 min downtime ba 10M request e 10,000 failed request). Budget baki thakle team fast feature ship kore; budget shesh hole feature freeze kore reliability fix e focus kore. Burn-rate alert ar SRE governance er full deep dive [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) module e ache.

## 4. Practical Examples (Code / SQL / Config)

<AvailabilityTailCalculator />

### 4.1 Composite Availability, MTBF/MTTR & Error Budget Calculator (TypeScript)

Design review te amra pray-i guess kori "3 ta service eksathe 99.9% thakbe." Guess na kore exact math run kora uchit. Nicher TypeScript utility ta series availability, parallel availability (realistic **common-mode failure** factor shoho), MTBF/MTTR calculation, ar 30-day SLO error budget compute kore.

```ts
// availability-math.ts — compute series/parallel availability, MTBF/MTTR, and SLO error budgets.
// Run: npx tsx availability-math.ts

const MINUTES_PER_30_DAY_MONTH = 30 * 24 * 60; // 43,200 minutes
const MINUTES_PER_YEAR = 365 * 24 * 60;        // 525,600 minutes

function assertProbability(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new RangeError(`${label} must be strictly between 0 and 1, got ${value}`);
  }
}

/** Availability from Mean Time Between Failures and Mean Time To Recovery (same time unit). */
function availabilityFromMtbfMttr(mtbfMinutes: number, mttrMinutes: number): number {
  if (mtbfMinutes <= 0 || mttrMinutes < 0) {
    throw new RangeError('mtbfMinutes must be > 0 and mttrMinutes must be >= 0');
  }
  return mtbfMinutes / (mtbfMinutes + mttrMinutes);
}

/** Total availability when every component in a sequential chain must succeed (AND logic). */
function seriesAvailability(components: readonly number[]): number {
  if (components.length === 0) throw new Error('components cannot be empty');
  return components.reduce((acc, a, idx) => {
    assertProbability(a, `series[${idx}]`);
    return acc * a;
  }, 1);
}

/**
 * Total availability for redundant nodes in parallel (OR logic), adjusted for
 * common-mode failure probability (e.g., bad deploy, shared AZ power, shared DB).
 */
function parallelAvailability(
  replicas: readonly number[],
  commonModeFailureProb = 0,
): number {
  if (replicas.length === 0) throw new Error('replicas cannot be empty');
  if (commonModeFailureProb < 0 || commonModeFailureProb >= 1) {
    throw new RangeError(`commonModeFailureProb must be in [0, 1), got ${commonModeFailureProb}`);
  }

  const independentAllDownProb = replicas.reduce((acc, a, idx) => {
    assertProbability(a, `replica[${idx}]`);
    return acc * (1 - a);
  }, 1);

  // System fails if common-mode failure happens OR all independent replicas fail together
  const totalFailureProb =
    commonModeFailureProb + (1 - commonModeFailureProb) * independentAllDownProb;
  return 1 - totalFailureProb;
}

interface ErrorBudgetReport {
  availabilityPct: string;
  downtimeMinPer30Days: number;
  downtimeMinPerYear: number;
  allowedFailedRequestsPer10M: number;
}

function computeErrorBudget(availability: number): ErrorBudgetReport {
  assertProbability(availability, 'availability');
  const errorRatio = 1 - availability;
  return {
    availabilityPct: `${(availability * 100).toFixed(4)}%`,
    downtimeMinPer30Days: Number((errorRatio * MINUTES_PER_30_DAY_MONTH).toFixed(2)),
    downtimeMinPerYear: Number((errorRatio * MINUTES_PER_YEAR).toFixed(2)),
    allowedFailedRequestsPer10M: Math.floor(errorRatio * 10_000_000),
  };
}

// 1) MTBF vs MTTR impact: 30-day MTBF with 60m vs 3m recovery
const slowRecovery = availabilityFromMtbfMttr(43_200, 60);
const fastRecovery = availabilityFromMtbfMttr(43_200, 3);

// 2) Series chain: 5 microservices each at 99.9%
const fiveServiceChain = seriesAvailability([0.999, 0.999, 0.999, 0.999, 0.999]);

// 3) Parallel pool: 2x 99.9% API nodes, naive vs realistic (0.0002 common-mode failure)
const naiveParallel = parallelAvailability([0.999, 0.999], 0);
const realisticParallel = parallelAvailability([0.999, 0.999], 0.0002);

// 4) Full checkout path: LB (99.99%) -> API Pool (realistic) -> Multi-AZ DB (99.95%)
const checkoutEndToEnd = seriesAvailability([0.9999, realisticParallel, 0.9995]);

console.table({
  slowRecovery_60m: computeErrorBudget(slowRecovery),
  fastRecovery_3m: computeErrorBudget(fastRecovery),
  fiveServiceChain: computeErrorBudget(fiveServiceChain),
  naiveParallel_2x999: computeErrorBudget(naiveParallel),
  realisticParallel_2x999: computeErrorBudget(realisticParallel),
  checkoutEndToEnd: computeErrorBudget(checkoutEndToEnd),
});
```

Ei script run korle chokher shamne reality clear hoye jay: `naiveParallel_2x999` dekhabe `99.9999%` (0.04 min/month downtime), kintu matro `0.02%` common-mode failure risk jog korlei (`realisticParallel_2x999`) sheta neme ashbe `99.9799%` e. Ar shetake `99.95%` Multi-AZ database er shathe series e boshale puro checkout path er ceiling hoy `99.92%` (~34.6 min/month). Mane database er availability na barale API server 2 ta theke 20 ta korleo apni 99.99% paben na.

### 4.2 Multi-AZ High Availability & Safe Maintenance in Kubernetes (YAML)

Stateless tier e true redundancy mane shudhu `replicas: 3` likha na — jodi 3 ta pod-i ekta node ba ekta Availability Zone e schedule hoy, tahole ekta AZ down holei 100% outage! Nicher Kubernetes manifest ta **Topology Spread Constraints** (AZ isolation), **Readiness/Liveness probes** (fast failure detection → low MTTR), ar **PodDisruptionBudget** (planned maintenance e zero downtime) eksathe enforce kore ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)).

```yaml
# checkout-ha.yaml — Multi-AZ redundant Deployment + PodDisruptionBudget for 99.95%+ availability
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-api
  namespace: production
spec:
  replicas: 3 # N+1 redundancy across 3 Availability Zones
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0 # never drop below desired healthy count during deploys
      maxSurge: 1
  selector:
    matchLabels:
      app: checkout-api
  template:
    metadata:
      labels:
        app: checkout-api
    spec:
      terminationGracePeriodSeconds: 30 # allow in-flight requests to drain cleanly
      topologySpreadConstraints:
        - maxSkew: 1 # spread pods evenly across AZs (1 per AZ for 3 replicas)
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: checkout-api
      containers:
        - name: api
          image: registry.example.com/checkout-api:2.4.1
          ports:
            - containerPort: 8080
          readinessProbe:
            httpGet:
              path: /health/ready # checks DB pool & critical dependencies
              port: 8080
            periodSeconds: 5
            timeoutSeconds: 2
            failureThreshold: 2 # pull pod out of LB within ~10s of failure
          livenessProbe:
            httpGet:
              path: /health/live # checks process deadlock only (never external DB!)
              port: 8080
            periodSeconds: 10
            timeoutSeconds: 2
            failureThreshold: 3
          resources:
            requests:
              cpu: "500m"
              memory: "512Mi"
            limits:
              memory: "1Gi"
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: checkout-api-pdb
  namespace: production
spec:
  minAvailable: 2 # cluster upgrades / node drains must keep at least 2 pods serving
  selector:
    matchLabels:
      app: checkout-api
```

Ekhane tin ta crucial production detail lokkho korun:
1. `topologySpreadConstraints` enforce kore jate protiti AZ te exactly 1 ta pod thake — ekta AZ crash korleo baki 2 ta pod live thakbe.
2. `livenessProbe` kokhono database check korbe na! Karon database 5 second hang hole liveness probe shob API pod restart loop e fele dibe, ja outage ke aro boro kore. External dependency check shobshomoy `readinessProbe` e thakbe.
3. `PodDisruptionBudget` (`minAvailable: 2`) cloud cluster auto-upgrade er shomoy ek shathe shob node drain howa atkay — planned maintenance theke accidental downtime bondho hoy.

### 4.3 Measuring Request-Based Availability SLI & Error Budget in PromQL

SLI/SLO ke kagoje likhe rakhle kaaj hoy na — real-time Prometheus metrics theke compute korte hoy ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)). Nicher PromQL recording rule gulo 30-day rolling request-based availability SLI, remaining error budget percentage, ar fast burn-rate alert expression define kore.

```promql
# 1) Good vs total valid requests ratio over a 5-minute window (Availability SLI)
# Excludes 4xx client errors from failure count; only 5xx counts as server unavailability.
sum(rate(http_requests_total{service="checkout-api", status!~"5.."}[5m]))
/
sum(rate(http_requests_total{service="checkout-api"}[5m]))

# 2) Rolling 30-day availability SLI (compare directly against 0.9995 SLO)
1 - (
  sum(increase(http_requests_total{service="checkout-api", status=~"5.."}[30d]))
  /
  sum(increase(http_requests_total{service="checkout-api"}[30d]))
)

# 3) Remaining 30-day Error Budget fraction (1.0 = 100% left, 0.0 = exhausted, <0 = breached)
# Target SLO = 99.95% -> allowed error ratio = 0.0005
1 - (
  (
    sum(increase(http_requests_total{service="checkout-api", status=~"5.."}[30d]))
    /
    sum(increase(http_requests_total{service="checkout-api"}[30d]))
  )
  / 0.0005
)

# 4) Fast-burn page alert: firing if 1h error rate burns 30-day budget 14.4x faster than normal
# (at 14.4x burn rate, 2% of the entire monthly budget is gone in 1 hour -> page on-call!)
(
  sum(rate(http_requests_total{service="checkout-api", status=~"5.."}[1h]))
  /
  sum(rate(http_requests_total{service="checkout-api"}[1h]))
) > (14.4 * 0.0005)
```

Ei pattern ta classic "CPU > 80%" alert er cheye onek beshi intelligent. CPU 90% holeo jodi protiti user request succeed kore, raat 3 tay on-call engineer ke ghum theke tolar dorkar nai. Kintu error budget jodi 14.4x speed e purte thake (mane 2 dinei puro masher budget shesh hoye jabe), tokhon alert fire hoy ar team shathe shathe action ney.

## 5. System Designer's Trade-offs

High availability ar durability free te ashe na — protiti level extra infrastructure cost, replication latency, ar operational complexity niye ashe. Nicher table e 6 ta redundancy tier compare kora holo:

| Architecture Tier | Typical Availability | Target RTO | Target RPO | Infra Cost | Operational Complexity |
|---|---|---|---|---|---|
| Single Instance (No Redundancy) | 99.0% – 99.5% | Hours | Last daily backup (up to 24h) | 1x | Very low |
| Active-Passive (Cold Standby) | 99.5% – 99.9% | 1 – 4 hours | 15 min – 24 hours | 1.1x – 1.3x | Low |
| Active-Passive (Warm Standby) | 99.9% | 5 – 30 minutes | 1 – 15 minutes | 1.5x – 1.8x | Medium |
| Active-Passive (Hot Standby, Multi-AZ) | 99.95% – 99.99% | 15 – 60 seconds | 0 (sync) or seconds (async) | 2.0x – 2.5x | Medium-High |
| Active-Active (Multi-AZ, Single Region) | 99.99% | Near-zero (seconds) | 0 (sync DB / quorum) | 2.2x – 3.0x | High |
| Active-Active (Multi-Region) | 99.995% – 99.999% | Near-zero | 0 – seconds (conflict trade-off) | 3.5x – 5.0x+ | Very high (CAP / geo-routing) |

Ei trade-off er pichone ekta fundamental distributed systems law kaj kore: **CAP theorem** ([CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)). Multi-AZ ba Multi-Region e synchronous replication korle durability ar consistency (`RPO = 0`) bhalo hoy, kintu cross-AZ ba cross-region network round-trip er jonno **write latency bare** ar network partition hole write block hote pare.

### When to use high-availability & multi-AZ redundancy

- **Revenue-critical flows:** Checkout, payment, auth, booking — protiti minute downtime direct revenue ar trust noshto kore.
- **Strict durability:** Financial ledger, medical/legal records, user uploads (`RPO = 0` + immutable PITR backups).
- **Contractual SLAs:** Customer ke 99.9%+ SLA dite hole internal architecture 99.95%–99.99% target korte hoy.
- **24/7 global traffic:** Jokhon maintenance window newar kono off-peak shomoy nai.

### When NOT to use high-availability & multi-AZ redundancy

- **Internal tools & batch jobs:** Office-hour tool e 10 minute restart cholbe; 99%–99.5% + daily backup enough.
- **Early-stage MVP:** Product-market fit er age multi-region banale velocity ar runway duitai shesh hoy.
- **Hard 99.9% upstream dependency:** Third-party API nijer SLA 99.9% hole fallback chhara nijer backend e 99.999% baniye labh nai.

### Pros

- Hardware crash, AZ outage, ar OS patching er shomoy user zero downtime dekhe.
- SLI/SLO + Error Budget data-driven release velocity allow kore.
- WAL, erasure coding, ar tested PITR backups catastrophic data loss theke bachay.
- Low-MTTR automation on-call burnout komay.

### Cons

- **Exponential cost:** 99.9% → 99.99% cost 2x–3x bare; 99.99% → 99.999% 5x–10x barate pare (cross-region traffic expensive).
- **Write latency overhead:** Sync cross-AZ replication 1–3ms jog kore; cross-region consensus ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) 50–150ms jog korte pare.
- **Operational complexity:** Failover automation nijei split-brain ba flapping health-check bug toiri korte pare.

### Alternatives

- **Graceful Degradation & Circuit Breakers:** Critical path isolate kore non-critical feature (recommendations, reviews) fail hole cached fallback dekhan ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).
- **Asynchronous Queuing:** Downstream down hole write reject na kore durable queue te buffer korun.
- **Managed Cloud Services:** Self-hosted HA er bodole RDS Multi-AZ, Cloud SQL HA, ar S3 use korun.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Hidden SPOF inside a "Multi-AZ" architecture.**
  *Symptom:* API 3 AZ te cholleo AZ-A down hole puro site fail kore.
  *Root cause:* Common-mode dependency — shob AZ ekta single NAT Gateway ba single Redis cluster share korchilo.
  *Fix:* Protiti AZ te isolated NAT Gateway rakhun ar Chaos Engineering drill diye AZ blackhole test korun ([Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering)).

- **Schrödinger's backup (untested durability).**
  *Symptom:* DB corrupt howar por backup restore korte giye dekha gelo file empty ba encryption key missing.
  *Root cause:* Backup job run check chilo, kintu real restore kokhono test kora hoy nai.
  *Fix:* Staging e automated monthly restore drill chalay row count, checksum, ar actual RTO verify korun.

- **Green dashboards during an active outage (time-based vs request-based SLI trap).**
  *Symptom:* Monitoring dekhacche "100% Host Uptime," kintu user ra checkout korte parche na.
  *Root cause:* Availability `/ping` uptime diye mapa hoyeche, actual request success rate diye na.
  *Fix:* Edge/LB theke request-based SLI (`non-5xx / total valid requests`) ar synthetic transaction probe track korun.

- **Ignoring series availability math across microservices.**
  *Symptom:* 10 ta microservice protiti 99.9% pass korche, kintu end-to-end app availability 98.9%.
  *Root cause:* Sync chain e availability multiply hoy (`0.999^10 = 99.0%`) ar retry storm thread pool block kore ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).
  *Fix:* Sync chain 2–3 hop e limit korun, non-critical call async/fallback e nin, ar strict timeout + circuit breaker bosan.

- **Split-brain during automated DB failover.**
  *Symptom:* Network blip e standby primary promote holo, kintu purono primary o 20s write nilo — data conflict holo.
  *Root cause:* Ping-based failover e fencing ba quorum consensus chilo na.
  *Fix:* Quorum-based leader election (Patroni + etcd ba managed Multi-AZ RDS) use korun jate ek shomoye ekjon-i write lease pay.

- **Setting customer SLA equal to internal SLO.**
  *Symptom:* 45-minute incident e SLO ar SLA eksathe breach hoye customer der service credit refund dite holo.
  *Root cause:* Internal target ar legal commitment er moddhe buffer chilo na.
  *Fix:* Internal SLO shobshomoy SLA er cheye tighter rakhun (SLA `99.9%` → SLO `99.95%`), ar postmortem diye root cause fix korun ([Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)).

### 1-Minute Cheat Sheet

- **Availability** (online), **Reliability** (correctness over time), **Durability** (data never lost) — tin ta independent attribute.
- **The Nines:** `99.9%` = 43.2 min/mo, `99.95%` = 21.6 min/mo, `99.99%` = 4.32 min/mo, `99.999%` = 25.9 sec/mo. Extra nine = 10x less downtime, 3x–10x more cost.
- **MTBF vs MTTR:** `Availability = MTBF / (MTBF + MTTR)`. Automation diye **MTTR** komano failure zero korar chesteer cheye onek effective.
- **Request-based SLI > Time-based uptime:** Peak hour er 1 min outage off-peak er 10 min er cheye 100x boro; `Good Valid Requests / Total Valid Requests` mapun.
- **Series shrinks availability:** `A_total = A_1 * ... * A_n` (`0.999^5 = 99.5%`). Sync chain chhoto rakhun.
- **Parallel multiplies availability (until common-mode hits):** `1 - (1 - A_1)(1 - A_2)` shudhu independent fault domain (multi-AZ, staggered deploy) hole kaaj kore.
- **Eliminate SPOFs:** Stateless tier e Multi-AZ Active-Active (`N+1`/`N+2`); stateful tier e automated failover + fault isolation.
- **Durability != Replication:** Replication `DELETE` o copy kore. True durability = WAL/`fsync` + Multi-AZ/erasure coding + checksums + **tested** PITR backups.
- **RPO vs RTO:** `RPO` = max tolerable data loss; `RTO` = max tolerable recovery time.
- **SLI / SLO / SLA:** SLI = metric, SLO = internal target (`Error Budget = 1 - SLO`), SLA = customer legal contract (always looser than SLO).
