---
title: "What Is System Design?"
description: "Functional vs non-functional requirements, quality attributes, the design lifecycle, and how to read an architecture diagram."
---

# What Is System Design?

> System design mane shudhu boxes ar arrows aka na — eta holo requirements ke ekta reliable, scalable, maintainable system e convert korar engineering discipline. Ei module e amra shei mindset ta build korbo.

**Prerequisites:** None — ei handbook er starting point eta.

## 1. Core Intuition & Problem Statement

Dhorun apni ekta chhoto food delivery app banalen. Prothom mash e 200 jon user, ekta server, ekta PostgreSQL database — shob kichu smooth. Tarpor ekta viral marketing campaign er por ek raate 50,000 jon user eshe porlo. Ki hobe?

- Database er CPU 100% e chole gelo, karon protiti order page e 12 ta query hocche.
- Payment confirm hoyeche kintu order create hoy nai — karon order service timeout e mara gese, ar keu retry handle kore nai.
- Ekta server restart dile puro app 3 minute down, karon kono redundancy nai.
- Notun feature add korte gele ek jaygay change korle onno jaygay bug ber hocche, karon shob code ekta tangled jumble.

Ei problem gulor kono ta-i "coding bug" na. Egulo **design problem**. Code thik thakleo system fail korte pare, jodi structure ta load, failure, ar change er jonno design kora na hoy.

**System design** holo ei proshner uttor dewar process:

1. **Ki** banate hobe? (requirements)
2. **Koto boro** scale e kaaj korte hobe? (users, data, traffic)
3. **Ki ki fail korte pare** ar tokhon ki hobe? (reliability)
4. **Kon kon component** dorkar ar tara kivabe kotha bolbe? (architecture)
5. **Kon trade-off** gulo accept korchi ar keno? (decisions)

Ekta analogy dei: ekta building banate gele mistri (developer) ita-shimenter kaaj jaane, kintu architect (system designer) thik kore kototola building, foundation koto gobhir, fire exit kothay, lift koyta. Bhul foundation diye 2 tola building e 20 tola tola jay na — rebuild korte hoy. Software eo same: bhul data model ba bhul communication pattern diye shuru korle scale er shomoy rewrite korte hoy, ja onek beshi expensive.

Real world e system design shob jaygay ache — Netflix kivabe 200M+ user ke video stream kore, bKash kivabe peak hour e lakh lakh transaction process kore, Google Search kivabe 100ms er bhitore result dey. Interview te o eta core round, karon senior engineer er kaaj-i holo ambiguous problem ke clear, defensible design e convert kora.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta typical modern web system er "reference architecture" — ei handbook er prai protiti track ei diagram er kono na kono box er gobhire jabe.

```mermaid
flowchart LR
  U["Users (Web / Mobile)"] --> DNS["DNS"]
  U --> CDN["CDN (static assets)"]
  DNS --> LB["Load Balancer"]
  LB --> API1["API Server 1"]
  LB --> API2["API Server 2"]
  API1 --> CACHE[("Redis Cache")]
  API2 --> CACHE
  API1 --> DB[("PostgreSQL Primary")]
  API2 --> DB
  DB -. "async replication" .-> REPLICA[("Read Replica")]
  API1 --> MQ["Message Queue"]
  API2 --> MQ
  MQ --> WORKER["Background Workers"]
  WORKER --> BLOB[("Object Storage (S3)")]
  API1 -. "logs / metrics / traces" .-> OBS["Observability Stack"]
  WORKER -. "logs / metrics / traces" .-> OBS
```

**Diagram walkthrough:**

- **DNS** user ke shothik load balancer er IP te pathay ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)).
- **CDN** static file (image, JS, CSS) user er kachakachi edge server theke serve kore, origin er load komay.
- **Load Balancer** traffic ke multiple **stateless API server** e bhag kore dey — ekta server mara gele onno ta kaaj chalay.
- **Redis cache** hot data memory te rakhe, jate protiti request e database e jete na hoy.
- **PostgreSQL primary** holo source of truth; **read replica** read traffic share kore.
- **Message queue + workers** slow kaaj (email pathano, image resize) request path theke shoriye async kore dey.
- **Object storage** boro file (photo, video) rakhe; database e binary rakha hoy na.
- **Observability stack** dekhay system er bhitore ki hocche — eta chhara production e andhar e gun chalano.

## 3. Deep Dive & Working Mechanism

### 3.1 Functional vs Non-Functional Requirements

Protiti design shuru hoy requirements diye. Requirements dui dhoroner:

**Functional requirements (FR)** — system **ki kore**. User er dik theke behavior.

- "User ekta short URL create korte parbe."
- "User onno user ke follow korte parbe ar tader post feed e dekhbe."
- "Driver er location protiti 4 second e update hobe."

**Non-functional requirements (NFR)** — system **kototuku bhalo bhabe** kore. Egulo-i architecture decide kore.

- "Feed load p99 latency 300ms er niche thakbe."
- "System 99.95% available thakbe."
- "Kono confirmed payment kokhono harabe na (durability)."
- "100M daily active user support korbe."

Mone rakhun: **same FR, different NFR = completely different architecture.** Ekta to-do app 100 jon user er jonno ekta single server e chole. Same to-do app 100M user, multi-region, offline sync shoho chaile apnar lagbe sharding, conflict resolution, CDN, ar global replication. Feature same, design akash-patal tofat.

### 3.2 Quality Attributes (The "-ilities")

NFR gulo ke amra quality attribute hisebe group kori. Ei handbook er track gulo eder upor-i organized:

| Attribute | Proshno ta ki | Typical metric | Deep dive kothay |
|---|---|---|---|
| Scalability | Load barle ki system cholbe? | Max QPS, users per node | [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) |
| Performance / Latency | Protiti request koto druto? | p50 / p99 latency | [Latency & Percentiles](/track-01-foundations/03-performance-latency-throughput) |
| Availability | System koto shomoy up thake? | 99.9%, 99.99% | [Availability Basics](/track-01-foundations/04-availability-reliability-basics) |
| Reliability | Shothik kaaj ta consistently kore ki? | Error rate, SLO | [SRE & SLOs](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) |
| Durability | Data ki kokhono harabe? | 11 nines (S3) | [Object Storage](/track-06-nosql-specialized-stores/08-object-storage-s3) |
| Consistency | Shob user ki same data dekhe? | Staleness window | [Consistency Models](/track-09-distributed-systems/03-consistency-models) |
| Security | Unauthorized access atkano jay ki? | Vulnerabilities, audit findings | [Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) |
| Maintainability | Change kora koto shohoj? | Lead time, change failure rate | [Clean Architecture](/track-10-architecture-patterns/03-clean-hexagonal-architecture) |
| Observability | Problem hole ki bujhte parbo? | MTTD (mean time to detect) | [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) |
| Cost efficiency | Koto taka khoroch per request? | Cost per 1M requests | [Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization) |

Gurutto purno kotha: ei attribute gulo **eke oporer shathe conflict kore**. Strong consistency chaile latency bare. High availability chaile cost bare. Eta-i system design er moja — kono "perfect" design nai, ache shudhu **context er jonno shothik trade-off**.

### 3.3 The Design Lifecycle

Real world e system design ekta one-time event na; eta ekta loop:

1. **Discover requirements** — product manager, stakeholder, ar existing data theke FR + NFR ber kora. Proshno korun: "Peak traffic koto? Kon data harano ekdom cholbe na? Latency budget koto?"
2. **Estimate scale** — DAU theke QPS, storage, bandwidth hishab kora ([Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)). Ei number gulo-i decide kore ekta database enough naki sharding lagbe.
3. **Define interfaces** — API contract (REST/gRPC) ar event schema age thik kora, jate team gulo parallel e kaaj korte pare.
4. **Model data** — entity, relationship, access pattern. Database choice ekhan thekei ashe.
5. **High-level design** — component, data flow, synchronous vs asynchronous path.
6. **Deep dive & risk analysis** — bottleneck, single point of failure, failure scenario ("Redis down hole ki hobe?").
7. **Document decisions** — Architecture Decision Record (ADR) e likhe rakha: ki decide korlam, keno, ar ki alternative reject korlam.
8. **Build, measure, iterate** — production metrics dekhe design revisit kora. Assumption bhul proman hole design change kora.

### 3.4 Real-World Design vs Interview Design

| Dimension | Interview design (45–60 min) | Real-world design (weeks–months) |
|---|---|---|
| Goal | Thinking process ar trade-off reasoning dekhano | Working, maintainable system deliver kora |
| Requirements | Interviewer er sathe 5 minute e clarify | Stakeholder interview, data analysis, changing requirements |
| Depth | 1–2 component er deep dive | Protiti component, migration plan, runbook |
| Constraints | Mostly technical | Budget, team skill, deadline, legacy system, compliance |
| Output | Whiteboard diagram + verbal explanation | Design doc, ADR, API spec, capacity plan |
| Success signal | Clear communication, justified trade-offs | SLO meet kora, incident kom, team velocity |

Interview te "perfect answer" khuja hoy na. Dekha hoy apni ki **ambiguous problem ke structure korte paren**, **number diye justify korte paren**, ar **trade-off clearly bolte paren**. Puro framework ta [A Repeatable System Design Framework](/track-01-foundations/06-system-design-framework) module e ache.

### 3.5 How to Read an Architecture Diagram

Diagram dekhle ei 6 ta proshno nijeke korun:

1. **Request path ta ki?** User theke database porjonto ekta read request ar ekta write request trace korun.
2. **Kon gulo stateful?** Database, cache, queue — egulo scale ar failover kora kothin. Stateless API server shohoje scale hoy.
3. **Single point of failure kothay?** Jodi ekta box mara gele puro system down hoy, sheta SPOF.
4. **Synchronous vs asynchronous kon arrow?** Solid arrow usually sync call (caller wait kore); dotted arrow ba queue async.
5. **Data kothay copy hocche?** Cache, replica, search index — protiti copy mane consistency problem.
6. **Trust boundary kothay?** Internet-facing component kon gulo, private network e kon gulo.

Upor er diagram e apply kori: write path holo `User → LB → API → PostgreSQL primary`. Primary ekta SPOF (jodi automatic failover na thake). Replica te async replication mane replica theke read korle stale data ashte pare — eta-i [replication lag](/track-05-database-internals-scaling/02-replication) problem.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Requirements as Code: A Typed Design Spec

Bhalo team gulo requirements ke shudhu Google Doc e rakhe na — machine-readable spec banay jate review, diff, ar automated check kora jay. Nicher TypeScript example ta ekta URL shortener er design spec model kore, ar NFR theke basic capacity number derive kore.

```ts
// design-spec.ts — a typed, reviewable system design specification.
// Run: npx tsx design-spec.ts

type Priority = 'must' | 'should' | 'could';

interface FunctionalRequirement {
  id: string;
  description: string;
  priority: Priority;
}

interface NonFunctionalRequirements {
  dailyActiveUsers: number;
  writesPerUserPerDay: number;
  readToWriteRatio: number; // e.g. 100 reads for every write
  peakToAverageRatio: number; // traffic spikes vs daily average
  p99LatencyMs: number;
  availabilityTarget: number; // 0.999 = "three nines"
  retentionYears: number;
  avgRecordBytes: number;
}

interface DesignSpec {
  name: string;
  functional: readonly FunctionalRequirement[];
  nonFunctional: NonFunctionalRequirements;
  outOfScope: readonly string[];
}

const SECONDS_PER_DAY = 86_400;
const MINUTES_PER_YEAR = 525_600;
const BYTES_PER_TB = 1e12;

const urlShortener: DesignSpec = {
  name: 'URL Shortener',
  functional: [
    { id: 'FR-1', description: 'Create a short URL for a long URL', priority: 'must' },
    { id: 'FR-2', description: 'Redirect short URL to the original URL', priority: 'must' },
    { id: 'FR-3', description: 'Custom alias for a short URL', priority: 'should' },
    { id: 'FR-4', description: 'Click analytics per short URL', priority: 'could' },
  ],
  nonFunctional: {
    dailyActiveUsers: 10_000_000,
    writesPerUserPerDay: 0.1,
    readToWriteRatio: 100,
    peakToAverageRatio: 3,
    p99LatencyMs: 50,
    availabilityTarget: 0.9995,
    retentionYears: 5,
    avgRecordBytes: 500,
  },
  outOfScope: ['User accounts and billing', 'Link preview generation'],
};

interface CapacityEstimate {
  avgWriteQps: number;
  avgReadQps: number;
  peakReadQps: number;
  storageTb: number;
  allowedDowntimeMinutesPerYear: number;
}

function estimateCapacity(nfr: NonFunctionalRequirements): CapacityEstimate {
  if (nfr.dailyActiveUsers <= 0) throw new Error('dailyActiveUsers must be positive');
  if (nfr.availabilityTarget <= 0 || nfr.availabilityTarget >= 1) {
    throw new Error(`availabilityTarget must be between 0 and 1, got ${nfr.availabilityTarget}`);
  }

  const writesPerDay = nfr.dailyActiveUsers * nfr.writesPerUserPerDay;
  const avgWriteQps = writesPerDay / SECONDS_PER_DAY;
  const avgReadQps = avgWriteQps * nfr.readToWriteRatio;
  const totalRecords = writesPerDay * 365 * nfr.retentionYears;

  return {
    avgWriteQps: Math.ceil(avgWriteQps),
    avgReadQps: Math.ceil(avgReadQps),
    peakReadQps: Math.ceil(avgReadQps * nfr.peakToAverageRatio),
    storageTb: Number(((totalRecords * nfr.avgRecordBytes) / BYTES_PER_TB).toFixed(2)),
    allowedDowntimeMinutesPerYear: Math.round((1 - nfr.availabilityTarget) * MINUTES_PER_YEAR),
  };
}

const estimate = estimateCapacity(urlShortener.nonFunctional);
console.table(estimate);
// avgWriteQps ≈ 12, avgReadQps ≈ 1158, peakReadQps ≈ 3473, storageTb ≈ 0.91,
// allowedDowntimeMinutesPerYear ≈ 263
```

Ei output theke-i design decision ashe: ~3,500 peak read QPS ekta well-tuned PostgreSQL + Redis cache comfortably handle korte pare, ar 5 bochore ~1 TB data — mane **day one e sharding dorkar nai**. Number chhara amra hoyto overkill distributed database niye shuru kortam.

### 4.2 Architecture Decision Record (ADR)

Design decision likhe rakhar industry-standard format holo ADR. Eta repository te `docs/adr/` folder e Markdown hisebe thake, code er moto review hoy.

```markdown
# ADR-0003: Use PostgreSQL + Redis instead of DynamoDB for URL mappings

- Status: Accepted
- Date: 2026-12-19
- Deciders: Platform team

## Context
Peak read load is ~3.5k QPS, writes ~12 QPS, total data ~1 TB over 5 years.
The team has deep PostgreSQL experience and no DynamoDB production experience.

## Decision
Store mappings in PostgreSQL 16 (primary + 1 read replica) and cache hot
mappings in Redis with a 24h TTL. Revisit if peak reads exceed 50k QPS.

## Alternatives considered
1. DynamoDB on-demand — near-infinite scale, but higher cost at steady load
   and no team experience.
2. Cassandra — operational overhead not justified at this scale.

## Consequences
+ Simple operations, strong consistency for writes, cheap at current scale.
- Vertical limits on the primary; sharding work needed beyond ~50k write QPS.
```

ADR er shobcheye boro value holo **"keno"** ta record thake. 2 bochor por notun engineer jokhon jiggesh kore "DynamoDB keno use korlam na?", uttor ta document e ache — kono "tribal knowledge" er upor nirbhor korte hoy na.

### 4.3 The Reference Architecture as Docker Compose

Upor er diagram er core part ta local machine e chalanor ekta minimal but realistic Compose file. Ei pattern ta pore onek module e reuse hobe.

```yaml
# docker-compose.yml — local reference architecture: LB -> 2 API replicas -> Redis + Postgres
services:
  lb:
    image: nginx:1.27-alpine
    ports:
      - "8080:80"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
    depends_on:
      - api

  api:
    build: ./api
    deploy:
      replicas: 2 # two stateless instances behind the load balancer
    environment:
      DATABASE_URL: postgres://app:app@db:5432/app
      REDIS_URL: redis://cache:6379
    depends_on:
      db:
        condition: service_healthy
      cache:
        condition: service_started

  cache:
    image: redis:7.4-alpine
    command: ["redis-server", "--maxmemory", "256mb", "--maxmemory-policy", "allkeys-lru"]

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: app # local only; real secrets come from a secret manager
      POSTGRES_DB: app
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app"]
      interval: 5s
      retries: 10
    volumes:
      - pgdata:/var/lib/postgresql/data

volumes:
  pgdata:
```

Ekhane lokkho korun: `api` service er kono local state nai, tai `replicas: 2` diye shohojei scale kora jay. Kintu `db` ar `cache` stateful — tader scale korte replication, persistence, failover niye bhabte hoy. Ei stateless vs stateful distinction ta-i scalability er mul chabi.

## 5. System Designer's Trade-offs

Prai protiti design decision kono na kono dimension e "something for something" exchange. Shobcheye common trade-off gulo:

| Trade-off | Option A | Option B | Kokhon A | Kokhon B |
|---|---|---|---|---|
| Consistency vs Availability | Strong consistency (CP) | High availability (AP) | Payment, inventory, bank balance | Social feed, like count, view count |
| Latency vs Consistency | Read from primary | Read from replica / cache | Read-your-own-write must hole | Slightly stale data cholle |
| Simplicity vs Scalability | Monolith + single DB | Microservices + sharded DB | Early stage, chhoto team | Proven scale need, onek team |
| Cost vs Performance | Fewer, bigger machines | Over-provisioned, multi-region | Budget tight, regional users | Global users, strict latency SLO |
| Build vs Buy | Self-host (Kafka, Postgres on VM) | Managed service (MSK, RDS) | Deep expertise, cost at massive scale | Chhoto team, fast delivery |
| Sync vs Async | Direct API call | Queue / event | User ke immediate result dekhate hobe | Slow ba retry-able kaaj |

### When to use formal system design (design docs, ADRs, estimation)

- Notun service, notun data store, ba public API introduce korchen.
- Change ta reverse kora expensive (data model, database choice, protocol).
- Multiple team ba service affected hobe.
- Scale, latency, ba compliance requirement critical.

### When NOT to use heavy upfront design

- Chhoto, reversible change ("two-way door" decision) — just build, measure, iterate.
- Prototype / experiment jekhane learning-i goal.
- Requirement ekhono clear na — age spike ba proof of concept kore uncertainty komano bhalo.

### Pros of deliberate system design

- Expensive rewrite ar outage age thekei atkano jay.
- Team er moddhe shared understanding ar vocabulary toiri hoy.
- Trade-off gulo conscious ar documented thake.

### Cons / risks

- **Over-engineering:** 1,000 user er jonno Kubernetes + Kafka + 12 microservice — operational cost product ke mere fele.
- **Analysis paralysis:** design doc e mash kete jay, kintu real user feedback ashe na.
- **Stale design:** document likhe update na korle sheta misleading hoye jay.

### Alternatives to big upfront design

- **Evolutionary architecture:** simple shuru, fitness function (latency, error rate) diye guide kore dhire dhire evolve.
- **Spike / prototype first:** risky assumption ta age chhoto code diye test.
- **Lightweight RFC process:** 1–2 page proposal + async review, full design doc er bodole.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **NFR na jene design kora.**
  *Symptom:* launch er por p99 latency 3s, ar keu jaane na target ki chilo.
  *Root cause:* shudhu feature list chilo, latency/availability target chilo na.
  *Fix:* design review te protiti critical flow er jonno explicit SLO ar peak QPS likhte hobe.

- **Resume-driven architecture (over-engineering).**
  *Symptom:* 3 jon er team 15 ta microservice, protiti deploy e 2 ghonta, debug korte distributed tracing lage.
  *Root cause:* "Netflix kore" bole same architecture copy kora, nijer scale na bhebe.
  *Fix:* estimation diye justify korun; modular monolith diye shuru, proven pain point e split korun.

- **Hidden single point of failure.**
  *Symptom:* "highly available" cluster thakar poreo ekta shared NFS server ba ekta DNS provider down hoye puro system down.
  *Root cause:* diagram e shudhu application tier dekha hoyeche, dependency gulo na.
  *Fix:* request path er protiti dependency (DNS, secret store, config server, third-party API) list kore failure scenario review korun.

- **Data model ke afterthought bhaba.**
  *Symptom:* 6 mash por protiti notun query er jonno expensive join, ar migration korte downtime lage.
  *Root cause:* UI theke shuru kore database pore "jeta lagbe" add kora.
  *Fix:* access pattern (kon query koto bar chole) age list kore tar upor data model ar index design korun.

- **Decision document na kora.**
  *Symptom:* team bar bar same debate kore; notun engineer purono bhul repeat kore.
  *Root cause:* "keno" ta karo matha-y chilo, sheta chole gese.
  *Fix:* protiti irreversible decision er jonno 1-page ADR.

- **Failure ke edge case bhaba.**
  *Symptom:* downstream service slow hole puro system freeze, karon kono timeout nai.
  *Root cause:* design e shudhu happy path chilo.
  *Fix:* protiti network call e timeout, retry policy, ar fallback design er part hisebe define korun ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

### 1-Minute Cheat Sheet

- **System design = requirements → constraints → components → trade-offs**, shudhu diagram na.
- **FR** bole system ki kore; **NFR** (latency, availability, scale, durability) architecture decide kore.
- Same feature, different NFR = completely different architecture.
- Quality attribute gulo conflict kore — perfect design nai, ache context-appropriate trade-off.
- Lifecycle: discover → estimate → interfaces → data model → high-level → deep dive → document → measure & iterate.
- Diagram porar shomoy: request path, stateful component, SPOF, sync vs async, data copy, trust boundary — ei 6 ta check korun.
- **Stateless** component shohoje scale hoy; **stateful** component (DB, cache, queue) niyei asol kaaj.
- Estimation chhara scale niye kotha bolben na — number decision ke justify kore.
- Irreversible decision ADR e document korun; reversible decision e druto build korun.
- Interview e goal holo structured thinking ar clear trade-off communication, "perfect" answer na.
