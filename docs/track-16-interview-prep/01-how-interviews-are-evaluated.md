---
title: "How System Design Interviews Are Evaluated"
description: "Understand interview formats, 4-axis grading rubrics, Junior vs Senior vs Staff signals, 45-minute pacing, and critical red flags."
---

# How System Design Interviews Are Evaluated

> System design interview kono right-or-wrong coding test na — eta holo ambiguity handle korar, trade-off justify korar, ar 45 minute e production-grade architecture communicate korar ekta structured signal-extraction exercise.

**Prerequisites:** [System Design Framework](/track-01-foundations/06-system-design-framework) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)

## 1. Core Intuition & Problem Statement

Dhorun apni ekjon candidate hishebe ekta 45-minute System Design round e dhuklen, ar interviewer apnake bollo: *"Design a notification system"* ba *"Design a distributed rate limiter."* Apni jodi coding interview er moto shuru thekei "perfect solution" khujte thaken, tahole 15 minute er moddhei rasta hariye felben. Karon system design e kono single correct answer nei — ekhane interviewer apnar **decision-making process** ar **engineering maturity** map korche.

Ekta simple analogy bhabun: ekjon architect ke jodi bola hoy *"Amar jonno ekta bridge design korun"*, shey prothomei concrete ar steel er calculation shuru korbe na. Shey age jiggesh korbe: bridge ta ki pedestrian der jonno naki freight train er jonno? Nodi koto chora? Budget koto? Earthquake zone kina? Tarpor shey high-level blueprint ankbey, critical pillar gulo niye deep dive korbe, ar cost vs durability trade-off explain korbe. System design interview thik erokom e.

Ekhane ki bhange jodi apni evaluation mechanics na bujhen?
- **Over-engineering trap:** Junior ba mid-level candidate ra prayshoi simple ekta CRUD app er jonno [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive), [Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra), ar multi-region active-active replication niye ashe — ja interviewer er kache "buzzword bingo" hishebe dhora pore.
- **Time misallocation:** Requirements clarify na korei 10 minute database schema likhte giye sheshe scaling, failure modes, ba bottlenecks cover korar somoy thake na.
- **Level mismatch:** Apni Senior ba Staff role er jonno apply korchen, kintu apnar answer e shudhu happy-path boxes ar arrows thakle apnake Junior/Mid-level e down-level kora hoy.

Real engineering organizations (Meta, Google, Stripe, Uber, Netflix) e interview er por interviewer ekta standardized **hiring packet** write kore. Ei packet e 4 ta core axis e evidence thakte hoy: **Problem Navigation**, **Solution Design**, **Technical Depth**, ar **Communication**. [System Design Framework](/track-01-foundations/06-system-design-framework) e amra 4-step structure shikhechi; ei module e amra dekhbo interviewer oi 45 minute er moddhe exact kon **signals** khujen, level onujayi expectations kivabe change hoy, ar kon red flags instantly "No Hire" trigger kore.

## 2. Architecture & Visual Diagram

Interviewer er mathay 45 minute er interview ta ekta **Signal Extraction Pipeline** hishebe kaj kore. Protiti time block e apnar kotha ar whiteboard diagram theke interviewer specific signals collect kore 4 ta rubric dimension e map kore.

```mermaid
flowchart LR
    P["Prompt (Ambiguous)"] --> T1["0-5m: Scope & Constraints"]
    T1 --> T2["5-15m: High-Level Architecture"]
    T2 --> T3["15-35m: Deep Dives & Trade-offs"]
    T3 --> T4["35-42m: Bottlenecks & Failure Modes"]
    T4 --> T5["42-45m: Wrap-up & Q&A"]

    T1 --> S1["Signal: Problem Navigation"]
    T2 --> S2["Signal: Solution Design"]
    T3 --> S3["Signal: Technical Depth"]
    T4 --> S3
    T5 --> S4["Signal: Communication & Ownership"]

    S1 --> R["Hiring Committee Rubric (1-4 Scale)"]
    S2 --> R
    S3 --> R
    S4 --> R
```

Ei flow ta kheyal korun:
1. **0–5 minute (Scope & Constraints):** Interviewer dekhe apni ambiguity kivabe narrow down korchen. Functional requirements, non-functional requirements (latency, availability, consistency), ar quick [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) ekhane **Problem Navigation** signal dey.
2. **5–15 minute (High-Level Architecture):** Ekhane apni end-to-end happy path (Client → Gateway → Service → DB/Cache) dekhaben. Eta **Solution Design** signal dey — apni ki clean, working system assemble korte paren?
3. **15–35 minute (Deep Dives & Trade-offs):** Ei 20 minute hocche interview er heart. Interviewer 2–3 ta critical area te push korbe (jemon sharding key, idempotency, backpressure, consistency model). Ekhane **Technical Depth** test hoy.
4. **35–42 minute (Bottlenecks & Failure Modes):** Single point of failure, cascading retry storm, monitoring, ar operational readiness nie kotha bolle Senior/Staff signal strong hoy.
5. **42–45 minute (Wrap-up):** Apni nijei recap korben ki ki trade-off niyechen ar kon open risks roye geche.

Niche arekta diagram e dekha jacche kivabe **3 ta distinct interview format** — Product Design, Infrastructure Design, ar API Design — same 45-minute clock e different focus area te shift hoy:

```mermaid
flowchart TD
    Root["45-Min System Design Round"] --> F1["Product Design"]
    Root --> F2["Infrastructure Design"]
    Root --> F3["API Design"]

    F1 --> F1D["Focus: User Flows, Data Model, Read/Write Paths, Caching, Feed/Search"]
    F2 --> F2D["Focus: Storage Internals, Consensus, Replication, Tail Latency, Failures"]
    F3 --> F3D["Focus: Contracts, Pagination, Versioning, Idempotency, Rate Limits, Auth"]
```

## 3. Deep Dive & Working Mechanism

Interviewers kivabe apnar performance score kore ebong level calibrate kore, tar mechanism gulo ekhon step-by-step venge dekhi.

### 3.1 The Three Interview Formats

Shob system design interview ek rokom hoy na. Company ar role onujayi format change hoy, ar apnar preparation o shei onujayi adapt korte hobe:

1. **Product System Design (Most Common):**
   - *Examples:* [URL Shortener](/track-15-case-studies/01-url-shortener), [News Feed](/track-15-case-studies/02-news-feed), [Ride-Sharing Service](/track-15-case-studies/06-ride-sharing-service), [Chat Messaging System](/track-15-case-studies/03-chat-messaging-system).
   - *Interviewer ki dekhe:* Apni user-facing product requirements bujhen kina, read vs write ratio (jemon 100:1 vs 1:1) distinguish korte paren kina, ar right building blocks (CDN, Redis cache, SQL vs NoSQL, async queue) connect korte paren kina.
   - *Trap:* Shudhu UI features niye golpo kora, ba backend data flow skip kore frontend state niye pore thaka.

2. **Infrastructure / Distributed Systems Design:**
   - *Examples:* [Distributed Key-Value Store](/track-15-case-studies/12-distributed-key-value-store), [Ad Click Aggregator](/track-15-case-studies/14-ad-click-aggregator), Distributed Lock Service, Message Queue, [Rate Limiting](/track-03-api-design/06-rate-limiting) engine.
   - *Interviewer ki dekhe:* Storage engine internals ([B-Tree vs LSM-Tree](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)), [Consensus (Raft/Paxos)](/track-09-distributed-systems/05-consensus-raft-paxos), [Quorums & Gossip](/track-09-distributed-systems/09-quorums-gossip-failure-detection), disk I/O, network partitions, ar tail latency (p99/p999).
   - *Trap:* "Ami ekta Redis ba Kafka boshiye dibo" bola — jokhon question tai holo Redis ba Kafka er moto system *nijera* banano!

3. **API & Platform Design:**
   - *Examples:* Payment Gateway API, Webhook Delivery Platform, Multi-tenant SaaS Billing API, GraphQL vs REST Federation.
   - *Interviewer ki dekhe:* [REST API Design](/track-03-api-design/01-rest-api-design), [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries), cursor vs offset pagination, [API Contracts & Versioning](/track-03-api-design/07-api-contracts-versioning), [Webhooks](/track-03-api-design/08-webhooks) security (HMAC signatures), ar backward compatibility.
   - *Trap:* HTTP status codes, error schemas, ar rate-limit headers (`Retry-After`, `X-RateLimit-Remaining`) ignore kore shudhu database boxes anka.

### 3.2 The 4-Axis Evaluation Rubric

Big Tech ar top-tier startups generally 4-point scale (1 = Strong No Hire, 2 = No Hire / Below Bar, 3 = Hire / Meets Bar, 4 = Strong Hire / Exceeds Bar) use kore 4 ta axis e:

1. **Problem Navigation (15–20% weight):**
   - Candidate ki ambiguous prompt theke clear functional ar non-functional requirements ber korte pare?
   - Kono irrelevant feature (jemon admin analytics dashboard) politely out-of-scope rakhte pare kina?
   - Estimation ki realistic ar design decision e use hoyeche (naki shudhu math kore fele rekheche)?

2. **Solution Design (25–30% weight):**
   - High-level architecture ki end-to-end kaj kore?
   - Data model, APIs, ar storage choices ki access patterns er sathe match kore?
   - Component boundaries ki clean, naki monolithic spaghetti?

3. **Technical Depth (35–40% weight):**
   - Candidate ki specific bottleneck identify korte pare (hot partition, thundering herd, replication lag)?
   - Trade-off discussion ki concrete numbers ar mechanisms diye backed (jemon "Read-heavy 100:1 tai read replicas + Redis cache-aside with 60s TTL, kintu eventual consistency accept korchi")?
   - Failure modes (node crash, network split, queue backlog) handle korar clear plan ache kina?

4. **Communication & Collaboration (15–20% weight):**
   - Candidate ki interviewer er hint pickup kore course-correct korte pare?
   - Kotha ki structured ("First X, second Y, and the trade-off is Z") naki scattered?
   - Time management ki nijeder haate ache, naki interviewer ke bar bar push korte hocche?

### 3.3 Junior vs Senior vs Staff Signals

Same question e (jemon *"Design a Payment System"*) ekjon Junior, Senior, ar Staff engineer er answer e ki difference thake?

| Signal Dimension | Junior / Mid (L3–L4) | Senior (L5) | Staff / Principal (L6+) |
|---|---|---|---|
| **Requirements** | Functional list kore; NFRs interviewer bolle add kore | Proactive NFRs (p99 < 200ms, 99.99% availability) ar constraints define kore | Business SLA, compliance (PCI-DSS), cost envelope, ar blast-radius scope kore |
| **Architecture** | Happy-path monolith ba basic 3-tier app | Clean separation of read/write paths, caching, async queues, stateless workers | Multi-region topology, cell-based isolation, control plane vs data plane split |
| **Data & Consistency** | Single SQL DB; ACID bole thame | Sharding key, replication lag, idempotency keys, outbox pattern | Distributed transactions vs Saga, fencing tokens, clock skew, linearizability cost |
| **Trade-offs** | "Redis fast tai Redis nibo" (no downsides) | 2 ta option compare kore pros/cons dey | Quantified trade-off: latency vs cost vs operational complexity + migration path |
| **Failures & Ops** | Happy path e thame; retry bolte pare | Circuit breakers, DLQs, rate limiting, basic metrics/alerts | Cascading failure prevention, load shedding, chaos testing, graceful degradation |
| **Driving the Room** | Interviewer ke follow kore; hints lage | 45 minute nije drive kore; check-ins kore | Peer-level debate; interviewer ke proactively deep-dive options propose kore |

### 3.4 The 45-Minute Time Plan (Minute-by-Minute)

Ekta 45-minute interview te timing fail kora mane half rubric empty thaka. Ei strict budget ta follow korun:

1. **Minute 0–5: Clarify & Scope**
   - 3–4 ta functional requirement confirm korun ("Are we supporting group chat or only 1:1?").
   - 2–3 ta non-functional requirement lock korun (DAU, QPS, latency target, consistency vs availability).
   - Explicitly out-of-scope list bolun ("Auth UI ar billing analytics out of scope rakhchi").
2. **Minute 5–10: Back-of-the-Envelope & API/Data Sketch**
   - Quick QPS (Read vs Write), storage per day/year, ar peak multiplier (3x–5x average) ber korun.
   - 2–3 core API endpoints (`POST /v1/events`, `GET /v1/feed?cursor=...`) ar primary entities likhun.
3. **Minute 10–18: High-Level Design (End-to-End)**
   - Core boxes ankun (Client → LB/API Gateway → Services → Cache/DB/Queue).
   - Ekta write path ar ekta read path step-by-step trace korun.
   - Interviewer ke jiggesh korun: *"Ei high-level flow ta ki solid lagche, naki kono specific part e deep dive korbo?"*
4. **Minute 18–36: Deep Dives (2–3 Focus Areas)**
   - Protiti deep dive e 6–8 minute din.
   - Concrete mechanism bolun: sharding key selection, [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing), [Transactional Outbox](/track-08-async-messaging-streaming/06-transactional-outbox-cdc), cache stampede protection, ba [Load Shedding](/track-14-reliability-sre/03-load-shedding-backpressure).
5. **Minute 36–42: Bottlenecks, Failure Modes & Observability**
   - Single points of failure check korun (DB primary failover, cache eviction storm, third-party timeout).
   - Mention 3 key metrics (p99 latency, error rate, queue lag) ar alerting thresholds.
6. **Minute 42–45: Summary & Trade-offs Recap**
   - 60 second e summarize korun apnar main architecture, key trade-off, ar 10x scale hole next ki change korben.

### 3.5 Red Flags Interviewers Watch For

Kichu mistakes ache jegulo good architecture ke-o "No Hire" e convert kore dey:

- **Silent Designing:** 4 minute chup chap whiteboard e box anka kono narration chara. Interviewer apnar thought process dekhte chay, silent art na.
- **Buzzword Bingo:** Explain korte na pere "Kubernetes + Kafka + Cassandra + GraphQL" bola. Interviewer *"Keno Cassandra, Postgres keno na?"* jiggesh korlei candidate atke jay.
- **Ignoring Interviewer Hints:** Interviewer bolche *"What happens if 1 million users follow one celebrity?"* ar candidate bolche *"We'll just add an index."* Hint ignore kora mane collaboration signal zero.
- **Hand-waving Consistency & Failures:** *"Database will handle it"* ba *"Network never fails here"* bola. Distributed systems e partial failure default state.
- **Premature Microservices:** 1,000 QPS er system ke 14 ta microservices e vag kora kono team-boundary justification chara.

## 4. Practical Examples (Code / SQL / Config)

Interview evaluation kono abstract black box na — amra etake ekta structured **rubric engine** ar **timed drill artifact** hishebe formalize korte pari. Niche 3 ta practical artifact dewa holo ja apni nijeder mock interview score korte ar practice automate korte use korte parben.

### Example 1: Interview Rubric & Level Calibration Engine (TypeScript)

Ei TypeScript module ta ekta strict, type-safe evaluation scorer implement kore. Eta mock interview er por apnar 4 ta axis er score, red flags, ar target level (Junior / Senior / Staff) calibrate kore deterministic hiring decision generate kore.

```typescript
// rubric-evaluator.ts
// Evaluates a system design mock interview against level-calibrated thresholds.

export type TargetLevel = "junior" | "senior" | "staff";
export type InterviewFormat = "product" | "infra" | "api";

export interface RubricScores {
  readonly problemNavigation: 1 | 2 | 3 | 4;
  readonly solutionDesign: 1 | 2 | 3 | 4;
  readonly technicalDepth: 1 | 2 | 3 | 4;
  readonly communication: 1 | 2 | 3 | 4;
}

export interface RedFlag {
  readonly code:
    | "SILENT_DESIGN"
    | "BUZZWORD_BINGO"
    | "IGNORED_HINT"
    | "NO_FAILURE_HANDLING"
    | "TIME_MISALLOCATION";
  readonly severity: "warning" | "blocker";
  readonly note: string;
}

export interface EvaluationResult {
  readonly weightedScore: number;
  readonly decision: "STRONG_HIRE" | "HIRE" | "NO_HIRE" | "STRONG_NO_HIRE";
  readonly levelFit: TargetLevel | "below_bar";
  readonly blockingReasons: string[];
}

const AXIS_WEIGHTS: Record<keyof RubricScores, number> = {
  problemNavigation: 0.15,
  solutionDesign: 0.3,
  technicalDepth: 0.35,
  communication: 0.2,
};

const LEVEL_MIN_DEPTH: Record<TargetLevel, number> = {
  junior: 2,
  senior: 3,
  staff: 4,
};

export function evaluateInterview(
  scores: RubricScores,
  targetLevel: TargetLevel,
  format: InterviewFormat,
  redFlags: readonly RedFlag[]
): EvaluationResult {
  const blockingReasons: string[] = [];

  // Validate that no blocker red flags were triggered during the session.
  for (const flag of redFlags) {
    if (flag.severity === "blocker") {
      blockingReasons.push(`Blocker [${flag.code}]: ${flag.note}`);
    }
  }

  // Infra interviews require stronger technical depth than standard thresholds.
  const requiredDepth =
    format === "infra" && targetLevel !== "staff"
      ? LEVEL_MIN_DEPTH[targetLevel] + 0.5
      : LEVEL_MIN_DEPTH[targetLevel];

  if (scores.technicalDepth < requiredDepth) {
    blockingReasons.push(
      `Technical depth (${scores.technicalDepth}) below ${targetLevel} ${format} bar (${requiredDepth})`
    );
  }

  const weightedScore = Number(
    (
      scores.problemNavigation * AXIS_WEIGHTS.problemNavigation +
      scores.solutionDesign * AXIS_WEIGHTS.solutionDesign +
      scores.technicalDepth * AXIS_WEIGHTS.technicalDepth +
      scores.communication * AXIS_WEIGHTS.communication
    ).toFixed(2)
  );

  // Determine final hiring decision and calibrated level fit.
  let decision: EvaluationResult["decision"] = "NO_HIRE";
  if (blockingReasons.length === 0 && weightedScore >= 3.6) {
    decision = "STRONG_HIRE";
  } else if (blockingReasons.length === 0 && weightedScore >= 3.0) {
    decision = "HIRE";
  } else if (weightedScore < 2.2 || blockingReasons.length >= 2) {
    decision = "STRONG_NO_HIRE";
  }

  const levelFit: EvaluationResult["levelFit"] =
    decision === "STRONG_HIRE" || decision === "HIRE"
      ? targetLevel
      : scores.technicalDepth >= 2
      ? "junior"
      : "below_bar";

  return {
    weightedScore,
    decision,
    levelFit,
    blockingReasons,
  };
}
```

Ekhane `AXIS_WEIGHTS` kheyal korun: **Technical Depth (35%)** ar **Solution Design (30%)** mile 65% weight carry kore. Ar `infra` format e technical depth bar automatic 0.5 point beshi set kora hoyeche — karon infra round e superficial box-drawing diye pass kora jay na.

### Example 2: Structured 45-Minute Interview Rubric & Signal Config (JSON)

Mock interview partner ba self-review er somoy ei JSON schema ta checklist hishebe use kora jay. Protiti phase e exact time budget, expected signals, ar automatic fail triggers define kora ache.

```json
{
  "interviewDurationMinutes": 45,
  "formats": ["product", "infra", "api"],
  "phases": [
    {
      "id": "scope_and_constraints",
      "windowMinutes": [0, 5],
      "goal": "Narrow ambiguity and lock measurable SLOs",
      "expectedSignals": [
        "Asks 3-4 clarifying functional questions before drawing",
        "Defines explicit non-functional targets (QPS, p99 latency, availability)",
        "Declares out-of-scope features to protect time budget"
      ],
      "redFlags": ["Starts drawing database schema at minute 1"]
    },
    {
      "id": "estimation_and_api",
      "windowMinutes": [5, 10],
      "goal": "Connect traffic math to concrete APIs and data models",
      "expectedSignals": [
        "Computes read/write QPS and 3x peak load multiplier",
        "Defines core API endpoints with pagination or idempotency keys"
      ],
      "redFlags": ["Calculates storage to 4 decimal places and never uses the number"]
    },
    {
      "id": "high_level_design",
      "windowMinutes": [10, 18],
      "goal": "Deliver working end-to-end architecture",
      "expectedSignals": [
        "Traces both write path and read path cleanly",
        "Asks interviewer for alignment before deep diving"
      ],
      "redFlags": ["Introduces 10+ microservices without domain boundaries"]
    },
    {
      "id": "deep_dives",
      "windowMinutes": [18, 36],
      "goal": "Demonstrate production-grade depth on 2-3 hard problems",
      "expectedSignals": [
        "Explains exact mechanism (e.g., shard key, outbox, consistent hashing)",
        "Quantifies trade-offs with latency, consistency, and cost numbers"
      ],
      "redFlags": ["Says 'Redis/Kafka solves this' without explaining failure modes"]
    },
    {
      "id": "bottlenecks_and_wrapup",
      "windowMinutes": [36, 45],
      "goal": "Identify SPOFs, failure recovery, and 10x scaling path",
      "expectedSignals": [
        "Addresses cascading failures, backpressure, and key alerting metrics",
        "Summarizes trade-offs proactively in final 3 minutes"
      ],
      "redFlags": ["Leaves zero time for failure modes or Q&A"]
    }
  ]
}
```

Ei JSON artifact ta apnar practice tracker e import kore protiti mock session er por phase-by-phase audit korte parben — kon phase e apni time waste korchen sheta instantly dhora porbe.

### Example 3: 45-Minute Timed Drill Script & Self-Check Template (Text)

Mock interview practice korar somoy stopwatch chaliye ei exact script ta follow korun. Eta apnake "silent designing" ar "time overrun" theke bachabe:

```text
=== 45-MINUTE SYSTEM DESIGN DRILL SCRIPT ===

[00:00 - 05:00] SCOPE & CONSTRAINTS
- Say: "Before I draw anything, let me confirm 3 core flows and 2 scale constraints."
- Write on board:
  * Functional (3 bullets max)
  * Out of Scope (2 bullets)
  * NFRs: DAU, Read:Write ratio, p99 target, Consistency vs Availability

[05:00 - 10:00] MATH & CONTRACTS
- Compute: Avg QPS -> Peak QPS (3x) -> 5-Year Storage -> Bandwidth.
- Say: "Since peak write is ~X QPS and read is ~Y QPS, a single DB won't hold reads."
- Sketch 2-3 API endpoints + primary table/document keys.

[10:00 - 18:00] HIGH-LEVEL ARCHITECTURE
- Draw: Client -> LB/Gateway -> App Tier -> Cache / Queue -> Primary Store.
- Trace Write Path (1-2-3) and Read Path (1-2-3) out loud.
- Check-in: "Does this baseline match what you want, or should we adjust scope?"

[18:00 - 36:00] DEEP DIVES (2-3 AREAS, ~7 MIN EACH)
- Pick or ask interviewer to pick:
  1) Data partitioning / Hot key mitigation
  2) Consistency / Idempotency / Async reliability
  3) Tail latency / Caching invalidation
- For every choice, state: Option A vs Option B -> Why A -> Downside of A.

[36:00 - 42:00] FAILURE MODES & OBSERVABILITY
- Audit: Single points of failure, retry storms, queue lag, regional outage.
- Name 3 SLI metrics + 1 load-shedding strategy.

[42:00 - 45:00] WRAP-UP
- Summarize: "To recap, we optimized for X over Y; at 10x scale, first change is Z."
```

Ei script ta 5–6 bar stopwatch diye practice korle 45-minute pacing apnar muscle memory hoye jabe.

## 5. System Designer's Trade-offs

Interview e apnar format ar target level onujayi approach change korte hoy. Ek size shob interview te fit hoy na:

| Interview Format | Primary Evaluation Focus | Typical Pitfall | Key Signal for Senior+ | Best Prep Track |
|---|---|---|---|---|
| **Product Design** | End-to-end user flows, read/write scaling, caching | Over-focusing on UI or skipping data model | Justifying eventual vs strong consistency per feature | [Track 15 Case Studies](/track-15-case-studies/01-url-shortener) |
| **Infrastructure Design** | Storage internals, consensus, tail latency, failure recovery | Treating Kafka/Redis as magic black boxes | Explaining disk I/O, Raft/quorums, and backpressure | [Track 09 Distributed Systems](/track-09-distributed-systems/01-distributed-systems-fundamentals) |
| **API & Platform Design** | Contracts, versioning, idempotency, rate limits, auth | Ignoring HTTP semantics, pagination, and abuse cases | Designing backward-compatible evolution and SLA tiers | [Track 03 API Design](/track-03-api-design/01-rest-api-design) |
| **Data / Streaming Pipeline** | Throughput, ordering, windowing, exactly-once semantics | Confusing batch latency with stream processing | Handling late-arriving data, watermarking, and replays | [Track 08 Async & Streaming](/track-08-async-messaging-streaming/08-stream-processing) |

- **When to use deep-dive driven pacing (10m HLD, 25m Deep Dive):** Jokhon apni Senior ba Staff role er jonno interview dicchen ebong prompt ta broad (jemon "Design Instagram" ba "Design Uber"). Interviewer apnar breadth janan, shey depth dekhte chay.
- **When NOT to use deep-dive driven pacing:** Jokhon prompt ta khub narrow API design hoy ba interviewer explicitly bole *"Just walk me through the full schema and all endpoints first."* Tokhon contract completeness priority pay.
- **Pros of structured 45-minute time-boxing:** Zero panic at minute 38; guaranteed coverage of failure modes; interviewer easily hiring packet likhte pare.
- **Cons of rigid time-boxing:** Jodi interviewer kono ekta topic e 15 minute dhore probe korte chay, ar apni jor kore clock dekhe topic change koren, tahole collaboration signal kharap hoy. Clock holo guardrail, handcuff na.
- **Alternatives:** *Breadth-first iterative deepening* — prothome 8 minute e ultra-simple working monolith anka, tarpor interviewer er sathe mile 3 ta iteration e scale kora (10K → 1M → 100M users). Eta Staff interviews e khub effective.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Interview room e candidates je common mistakes gulo kore ebong kivabe shegulo fix korte hoy:

1. **Pitfall 1: The Premature Microservices Explosion**
   - **Symptom:** Minute 12 tei candidate whiteboard e 12 ta microservices, 3 ta message bus, ar service mesh enke fele ekta 500 QPS system er jonno.
   - **Root cause:** Candidate mone kore "beshi boxes = beshi senior", kintu operational complexity ar network latency cost ignore kore.
   - **Fix:** Shob somoy modular monolith ba 2–3 logical services diye shuru korun; traffic ba team-scaling bottleneck proof korar por split korun.

2. **Pitfall 2: Estimation Theater (Disconnected Math)**
   - **Symptom:** Candidate 6 minute dhore byte-by-byte storage ar bandwidth calculate kore, kintu pore architecture e oi number ekbaro mention kore na.
   - **Root cause:** Checklist follow korar jonno math kora, design decision drive korar jonno na.
   - **Fix:** Protiti number er sathe ekta decision link korun — *"Write QPS 50K, tai single Postgres primary bottleneck hobe — amra user_id diye shard korbo."*

3. **Pitfall 3: Black-Box Magic ("Just Put Redis/Kafka There")**
   - **Symptom:** Bottleneck ashlei candidate bole *"Ekhane ekta Redis cache / Kafka queue boshiye dibo"*, kintu eviction, cache stampede, consumer lag, ba partition ordering niye kichu bole na.
   - **Root cause:** Surface-level familiarity; internal mechanics ar failure modes na jana.
   - **Fix:** Jekono component add korar sathe sathe bolun: *"Ami Redis cache-aside use korchi 60s TTL shoho; stampede thekate single-flight lock rakhbo ar DB failover hole stale-while-revalidate serve korbo."*

4. **Pitfall 4: Ignoring the Interviewer's Steering**
   - **Symptom:** Interviewer duibar *"How do we prevent double-charging if the network times out?"* jiggesh korar poreo candidate sharding niye kotha bolte thake.
   - **Root cause:** Memorized script follow kora ar active listening na thaka.
   - **Fix:** Interviewer kotha bollei thamun, paraphrase kore confirm korun (*"Great point, let's zoom into idempotency for payment retries"*), ar straight oi problem solve korun.

5. **Pitfall 5: Happy-Path Only Architecture**
   - **Symptom:** Minute 40 e-o kono timeout, retry, circuit breaker, dead-letter queue, ba monitoring metric nei.
   - **Root cause:** System ke static diagram bhabha, live production system hishebe na dekha.
   - **Fix:** Minute 36 e alarm set korun (mentally) ar last 6 minute dedicate korun failure modes, [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns), ar observability metrics e.

### 1-Minute Cheat Sheet

- **Interview goal:** Right answer ber kora na — ambiguity scope kora, trade-off justify kora, ar level-appropriate depth dekhano.
- **3 Formats:** Product (user flows + read/write scaling), Infra (storage/consensus/tail latency), API (contracts + idempotency + versioning).
- **4 Rubric Axes:** Problem Navigation (15%), Solution Design (30%), Technical Depth (35%), Communication (20%).
- **45-Min Clock:** 0–5m Scope, 5–10m Math & API, 10–18m High-Level, 18–36m Deep Dives, 36–42m Failures/Ops, 42–45m Wrap-up.
- **Junior vs Senior vs Staff:** Junior draws happy-path boxes; Senior handles failures and quantified trade-offs; Staff aligns architecture with SLA, cost, and blast radius.
- **Every choice needs a downside:** Kono technology "best" na — bolun *"We pick X over Y because of Z, accepting downside W."*
- **Check-in habit:** Protiti 8–10 minute por interviewer ke jiggesh korun kon area te deep dive korte chan.
- **Top Red Flags:** Silent drawing, buzzword bingo, estimation theater, ignoring hints, ar zero failure-mode thinking.
