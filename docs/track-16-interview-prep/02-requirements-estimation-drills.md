---
title: "Requirements & Estimation Drills"
description: "Timed practice drills, clarifying checklists, and sanity-check heuristics to scope vague system design prompts in under 5 minutes."
---

# Requirements & Estimation Drills

> Interviewer jokhon bole "Design Instagram" ba "Design Uber", tokhon prothom 5 minute e apni ki proshno koren ar kivabe rough numbers ber koren — shetai decide kore apni Senior ba Staff level e pass korben kina.

**Prerequisites:** [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [System Design Framework](/track-01-foundations/06-system-design-framework) · [How System Design Interviews Are Evaluated](/track-16-interview-prep/01-how-interviews-are-evaluated)

## 1. Core Intuition & Problem Statement

System design interview te sobcheye boro trap holo **vague prompt**. Interviewer jokhon bole, *"Design a notification system"* ba *"Design a ride-sharing service"*, tokhon tara expect kore na je apni prothom second e Kafka ba PostgreSQL er diagram aka shuru korben. Tara dekhte chay apni ambiguity handle korte paren kina.

Ektu chinta korun: apni jodi ekjon contractor ke bolen *"Amar jonno ekta bari banan"*, ar shey jodi plot size, floor count, budget, ba family member kotojon eta na jene-i 20-story building er foundation khura shuru kore, tahole ki hobe? Hoy budget sesh hoye jabe, noyto 2-tola barir jonno 20-tolar khoroch korbe. Software architecture o thik erokom.

[System Design Framework](/track-01-foundations/06-system-design-framework) e amra dekhechi je ekta 45-minute interview te Requirements ar Estimation er jonno total budget matro **5 theke 7 minute**. Kintu real interview te candidates ra duita common vul kore:

1. **Zero Scoping (The Cowboy Jump):** Proshno na korei bole dey *"Amra microservices ar Kafka use korbo"*. Ete interviewer bujhe ney apni business constraint charai buzzword-driven design korchen.
2. **Math Paralysis (The Spreadsheet Trap):** 15 minute dhore exact CPU instruction, disk sector size, ar TCP header overhead calculate kore. Er fole core architecture ar deep-dive er jonno shomoy thake na.

Ei module er goal holo ei prothom 5–7 minute ke **muscle memory** te convert kora: kivabe 90 second e sharp clarifying questions korben, vague prompt ke concrete scope e anben, 90 second e 3-ta key number (QPS, Storage, Bandwidth) ber korben, ar 30 second e shegulo sanity-check kore architecture er sathe connect korben.

## 2. Architecture & Visual Diagram

Prothom 5 minute er workflow ke ekta strict **timeboxed pipeline** hishebe chinta korun. Protita stage er ekta fixed time budget ar ekta concrete output thakbe.

```mermaid
flowchart LR
    A["Vague Prompt (0:00)"] --> B["6-Axis Clarifying Checklist (0:00 - 1:30)"]
    B --> C["Scoped FR, NFR & Out-of-Scope (1:30 - 2:30)"]
    C --> D["3-Number Estimation: QPS, Storage, Bandwidth (2:30 - 4:00)"]
    D --> E["Sanity Check & Bottleneck Tag (4:00 - 4:30)"]
    E -- "Numbers Realistic" --> F["Architecture Anchor (4:30+)"]
    E -- "Unit / Scale Mismatch" --> D
```

Ei diagram er flow ta khub simple kintu disciplined:

1. **Clarifying Checklist (90s):** Shudhu oi proshnogulo korun jegulo architecture change korbe (scale, latency, consistency, read/write ratio).
2. **Scoped Requirements (60s):** Functional Requirements (FR), Non-Functional Requirements (NFR), ar **Out-of-Scope** list board e likhun jate interviewer bujhe apni ki banachen ar ki bad dicchen.
3. **3-Number Estimation (90s):** Shudhu QPS (average ar peak), Storage (1-year ba 5-year), ar Bandwidth (ingress/egress) ber korun.
4. **Sanity Check & Bottleneck Tag (30s):** Numbers gulo physical hardware ceiling (single server, single Redis, 10 Gbps NIC) er sathe compare korun. Jodi kono number unrealistic lage (jemon 50,000 servers for an MVP), sathe sathe unit check korun.
5. **Architecture Anchor:** Estimate er last line diye-i high-level design shuru korun (e.g., *"12k peak read QPS ar 3 TB storage dekhe bojha jacche ekta Postgres primary + read replicas + Redis cache diyei shuru kora jabe"*).

## 3. Deep Dive & Working Mechanism

### 3.1 The 6-Axis Clarifying-Question Checklist (90 Seconds Max)

Interview te 10-ta random proshno korar cheye ei 6-ta axis theke **4 theke 5-ta targeted proshno** kora onek beshi effective. Protita proshner sathe ekta **proposed default** rakhun, jate interviewer passive thakleo apni atke na jan.

1. **Users & Scale:** *"Amra ki global consumer scale (e.g., 100M DAU) target korchi, naki regional B2B scale (e.g., 100k DAU)? Ami 10M DAU dhore niye agabo ki?"*
2. **Read vs. Write Ratio:** *"System ta ki read-heavy (jemon URL shortener ba news feed, 100:1) naki write-heavy (jemon IoT telemetry ba driver location ping, 1:10)?"*
3. **Latency & Freshness SLO:** *"Read ar write er p99 latency budget koto? Feed ba search index ki sub-second e update hote hobe, naki 5–10 second eventual consistency acceptable?"*
4. **Data Shape & Retention:** *"Payload ki choto text/JSON (under 1 KB) naki boro media (images, video)? Data ki 1 year rakhbo naki 5–10 years?"*
5. **Consistency & Durability:** *"Financial ledger er moto strong ACID consistency dorkar, naki social like counter er moto eventual consistency cholbe? Zero data loss ki mandatory?"*
6. **Core MVP Boundary:** *"Prothom 35 minute er jonno ami core flow (e.g., post + feed generation) design kori, ar auth, billing, admin analytics out-of-scope rakhi — eta ki thik ache?"*

### 3.2 Turning Vague Prompts into Scoped Requirements

Vague prompt ke concrete FR, NFR, ar Out-of-Scope e convert korar 3-ta real example dekhun:

#### Example A: "Design a URL Shortener"
- **Functional (FR):** Long URL theke 7-char short code generate kora; short URL e hit korle HTTP 301/302 redirect kora; optional custom alias ar expiration TTL support kora.
- **Non-Functional (NFR):** Read-heavy (100:1); 100M new URLs/month; p99 redirect latency under 50ms; 99.99% availability; high durability (short link kokhono harabe na).
- **Out-of-Scope:** User accounts, billing, click analytics dashboard, spam/phishing ML classifier.

#### Example B: "Design a Chat Application"
- **Functional (FR):** 1:1 real-time messaging; group chat (up to 200 members); online/offline presence indicator; message delivery receipts (sent, delivered, read).
- **Non-Functional (NFR):** 500M DAU; p99 message delivery under 200ms; strict per-conversation message ordering; offline message sync up to 30 days.
- **Out-of-Scope:** Voice/video calling, end-to-end encryption key rotation UI, disappearing media stories.

#### Example C: "Design a Ride-Sharing Backend"
- **Functional (FR):** Driver location stream ingest kora; rider request korle nearby drivers match kora; trip lifecycle manage kora (requested, accepted, started, completed).
- **Non-Functional (NFR):** 1M active drivers sending GPS every 4 seconds; match latency under 3 seconds; strong consistency on trip acceptance (ekta ride duijon driver ke assign hobe na).
- **Out-of-Scope:** Driver onboarding/KYC, dynamic surge pricing ML model, payment gateway settlement.

---

### 3.3 8 Timed Estimation Drills with Worked Answers

Nicher protita drill er jonno apni **90 second** timer set kore nijeke test korben, tarpor worked answer er sathe milaben. Shortcut hishebe amra $1\text{ day} = 86{,}400\text{ sec} \approx 10^5\text{ sec}$ (exact calculation e $8.64 \times 10^4$) use korbo. Peak factor default **3x** dhorbo.

#### Drill 1: URL Shortener
- **Prompt Assumptions:** 100M new URLs/month; Read:Write = 100:1; avg record size = 500 bytes; retention = 5 years.
- **Worked Math:**
  - Writes/sec: $100\text{M} / (30 \times 86{,}400) \approx 100\text{M} / 2.6\text{M} \approx 38 \approx \mathbf{40\text{ writes/s}}$ (Peak: **120 writes/s**).
  - Reads/sec: $40 \times 100 = \mathbf{4{,}000\text{ reads/s}}$ (Peak: **12,000 reads/s**).
  - Storage (5 years): $100\text{M/mo} \times 12 \times 5 = 6\text{B records}$. $6\text{B} \times 500\text{ B} = \mathbf{3\text{ TB}}$.
- **Architectural Implication:** 40 writes/s ar 3 TB storage single Postgres primary te easily fit hoy; 12k peak reads Redis cache (top 20% hot URLs = ~600 GB ba tar kom) diye handle kora jay.

#### Drill 2: Social News Feed (Twitter / X)
- **Prompt Assumptions:** 200M DAU; avg user posts 2 tweets/day, follows 200 accounts, loads timeline 10 times/day; tweet metadata = 500 bytes (ignore media blob size).
- **Worked Math:**
  - Write QPS: $(200\text{M} \times 2) / 86{,}400 \approx 400\text{M} / 10^5 = \mathbf{4{,}000\text{ writes/s}}$ (exact ~4.6k, Peak: **14k writes/s**).
  - Read QPS: $(200\text{M} \times 10) / 86{,}400 \approx 2\text{B} / 10^5 = \mathbf{20{,}000\text{ reads/s}}$ (exact ~23k, Peak: **70k reads/s**).
  - Fan-out Write Amplification: $4{,}600\text{ tweets/s} \times 200\text{ followers} = \mathbf{920{,}000\text{ timeline pushes/s}}$.
- **Architectural Implication:** 920k fan-out writes/s synchronous kora jabe na; async queue lagbe, ar celebrity users (1M+ followers) der jonno hybrid fan-out-on-read use korte hobe.

#### Drill 3: 1:1 Chat Messaging (WhatsApp Scale)
- **Prompt Assumptions:** 500M DAU; avg user sends 40 messages/day; avg message = 200 bytes; 10% users concurrent at peak.
- **Worked Math:**
  - Daily messages: $500\text{M} \times 40 = 20\text{B messages/day}$.
  - Write/Delivery QPS: $20\text{B} / 86{,}400 \approx \mathbf{230{,}000\text{ msgs/s}}$ (Peak: **700k msgs/s**).
  - Daily text storage: $20\text{B} \times 200\text{ B} = \mathbf{4\text{ TB/day}}$ (30-day offline buffer / history = **120 TB**).
  - Concurrent WebSockets: $500\text{M} \times 10\% = \mathbf{50\text{M concurrent connections}}$.
- **Architectural Implication:** Ekta tuned Linux server ~50k–100k WebSockets rakhle 500–1,000 stateful gateway nodes lagbe; storage er jonno sharded wide-column DB (Cassandra/ScyllaDB) dorkar.

#### Drill 4: Video Streaming Platform (YouTube Scale)
- **Prompt Assumptions:** 50M DAU; 5% upload 1 raw video/day (500 MB avg); avg user watches 10 videos/day (50 MB streamed per view).
- **Worked Math:**
  - Uploads/day: $50\text{M} \times 5\% = 2.5\text{M videos/day} \approx \mathbf{30\text{ uploads/s}}$.
  - Upload Ingress Bandwidth: $30\text{ uploads/s} \times 500\text{ MB} = 15\text{ GB/s} = \mathbf{120\text{ Gbps}}$.
  - Daily Raw Storage: $2.5\text{M} \times 500\text{ MB} = \mathbf{1.25\text{ PB/day}}$ (transcoding ladders add ~2x = **2.5 PB/day**).
  - Streaming Egress: $50\text{M} \times 10 \times 50\text{ MB} = 25\text{ PB/day} \approx 290\text{ GB/s} = \mathbf{2.3\text{ Tbps}}$.
- **Architectural Implication:** 2.3 Tbps egress origin server theke serve kora impossible — global [CDN and Edge](/track-02-networking/08-cdn-and-edge) caching mandatory, ar transcoding async distributed worker pool e korte hobe.

#### Drill 5: Ride-Sharing Driver Location Ingestion
- **Prompt Assumptions:** 1M active drivers on the road concurrently; each sends GPS ping every 4 seconds; payload = 100 bytes.
- **Worked Math:**
  - Location Write QPS: $1\text{M} / 4\text{ s} = \mathbf{250{,}000\text{ QPS}}$ (steady, peak maybe **400k QPS**).
  - Network Ingress: $250{,}000 \times 100\text{ B} = \mathbf{25\text{ MB/s}}$ (~200 Mbps).
  - Active Geo Index RAM: $1\text{M drivers} \times 100\text{ B} = \mathbf{100\text{ MB}}$.
- **Architectural Implication:** 250k QPS writes relational DB te disk I/O saturate korbe, kintu total active state matro 100 MB — tai sharded in-memory store (Redis GeoHash ba in-memory QuadTree) easily handle korbe.

#### Drill 6: Search Autocomplete (Typeahead)
- **Prompt Assumptions:** 100M DAU; avg 10 searches/day; avg 4 keystrokes trigger autocomplete per search; top 10M unique query prefixes cached.
- **Worked Math:**
  - Daily autocomplete requests: $100\text{M} \times 10 \times 4 = 4\text{B requests/day}$.
  - Read QPS: $4\text{B} / 86{,}400 \approx \mathbf{46{,}000\text{ QPS}}$ (Peak: **140k QPS**).
  - Trie Memory (10M queries, avg 30 bytes + pointers ~100 B/entry): $10\text{M} \times 100\text{ B} = \mathbf{1\text{ GB}}$.
- **Architectural Implication:** 1 GB Trie protita application server er local RAM ei rakhajay (zero network hop to DB during keystroke!), ar background batch job hourly Trie rebuild kore push korbe.

#### Drill 7: Distributed API Rate Limiter
- **Prompt Assumptions:** 50,000 API QPS across 100 API gateway nodes; 10M daily active API users; fixed/sliding window counter = 64 bytes per user in Redis.
- **Worked Math:**
  - Redis Ops/sec: Protita API call e 1-ta atomic Lua script (read + increment) = **50,000 ops/s** (Peak: **150k ops/s**).
  - Memory Footprint: $10\text{M users} \times 64\text{ B} = \mathbf{640\text{ MB}}$.
- **Architectural Implication:** 640 MB memory ekta single Redis node ei fit hoy, kintu 150k peak ops/s single-threaded Redis er ceiling (100k ops/s) cross kore — tai 3–4 shard er small Redis Cluster ba gateway-level local batching lagbe.

#### Drill 8: Ad-Click Stream Aggregator
- **Prompt Assumptions:** 1B ad clicks/day; each click event = 1 KB JSON; aggregated in 1-minute tumbling windows.
- **Worked Math:**
  - Write QPS: $1\text{B} / 86{,}400 \approx \mathbf{11{,}500\text{ QPS}}$ (Peak: **35,000 QPS**).
  - Network/Kafka Ingress: $11{,}500 \times 1\text{ KB} = \mathbf{11.5\text{ MB/s}}$ (Peak: **35 MB/s**).
  - Daily Raw Events: $1\text{B} \times 1\text{ KB} = \mathbf{1\text{ TB/day}}$.
- **Architectural Implication:** 35 MB/s ingest ekta 3-broker Kafka cluster easily handle kore; 1 TB/day raw events S3 Data Lake e archive kore aggregated counts OLAP/ClickHouse e rakha jay.

---

### 3.4 Sanity-Checking Numbers (The 4 BS-Detectors)

Calculation sesh korar por 30 second diye nicher 4-ta check chalan:

1. **The 10x Order-of-Magnitude Rule:** Apnar estimate 4,000 QPS naki 4,629 QPS sheta matter kore na. Kintu 4,000 vs 40,000 matter kore. Protita step e power-of-10 rounding use korun: $86{,}400 \approx 10^5$, $1\text{M/day} \approx 12\text{ QPS}$, $1\text{B/day} \approx 11{,}500\text{ QPS}$.
2. **Hardware Ceiling Check:**
   - Single PostgreSQL primary: ~5k–15k simple writes/sec, ~20k–50k indexed reads/sec.
   - Single Redis instance: ~100k ops/sec, practical RAM limit ~50–100 GB.
   - Single 10 Gbps NIC: ~1.25 GB/s theoretical, ~800 MB/s practical.
   - Single Kafka broker: ~100 MB/s–500 MB/s sustained throughput.
3. **Bits vs. Bytes Trap:** Network bandwidth always **bits/sec** (Mbps, Gbps, Tbps) e bola hoy, ar storage/payload **Bytes** (KB, MB, GB, TB) e. Convert korar shomoy always $1\text{ Byte} = 8\text{ bits}$ (ba header overhead shoho $\times 10$) gun korte vulben na.
4. **Cost & Physical Reality Check:** Jodi apnar math bole ekta chat app er jonno 100 PB/day text lagbe, tahole bujhben kothao $10^3$ factor vul hoyeche (e.g., KB ke MB dhorechen).

### 3.5 Presenting Estimates Concisely

Interviewer ke apnar mental arithmetic er protita step shonaben na. **3-Sentence Pitch** format use korun:

1. **Sentence 1 (Traffic):** *"Assuming 100M DAU and 10 reads per user, we have roughly 12,000 average read QPS and 36,000 peak read QPS, with around 400 peak write QPS."*
2. **Sentence 2 (Storage & Bandwidth):** *"At 500 bytes per record, 5-year storage is about 3 TB, and peak egress bandwidth is roughly 18 MB/s (150 Mbps)."*
3. **Sentence 3 (Architectural Link):** *"Because writes are low and total dataset is 3 TB, a single Postgres primary with read replicas handles durability, while Redis absorbs the 36k peak read QPS."*

## 4. Practical Examples (Code / SQL / Config)

<CapacityCalculator />

Practice korar shomoy nijeder estimation check korar jonno ar mock interview te score korar jonno nicher 3-ta concrete artifact use korte paren.

### 4.1 TypeScript Estimation & Sanity-Check Calculator

Ei TypeScript utility ta apnar input assumptions theke QPS, storage, bandwidth calculate kore ebong automatically single-node hardware ceilings (Postgres, Redis, 10 Gbps NIC) cross korle warning dey.

```ts
// estimator.ts — Back-of-the-envelope capacity & hardware sanity checker
export interface WorkloadInput {
  readonly name: string;
  readonly dau: number;
  readonly writesPerUserPerDay: number;
  readonly readsPerUserPerDay: number;
  readonly avgPayloadBytes: number;
  readonly peakMultiplier: number; // Typical: 3x to 5x
  readonly retentionDays: number;
}

export interface CapacityReport {
  readonly avgWriteQps: number;
  readonly peakWriteQps: number;
  readonly avgReadQps: number;
  readonly peakReadQps: number;
  readonly totalStorageTb: number;
  readonly peakEgressGbps: number;
  readonly warnings: string[];
}

const SECONDS_PER_DAY = 86_400;
const BYTES_PER_TB = 1_000_000_000_000;
const BITS_PER_BYTE = 8;
const SINGLE_PG_WRITE_CEILING = 10_000;
const SINGLE_REDIS_OPS_CEILING = 100_000;
const SINGLE_NIC_GBPS_CEILING = 10;

export function estimateCapacity(input: WorkloadInput): CapacityReport {
  if (input.dau <= 0 || input.avgPayloadBytes <= 0 || input.peakMultiplier < 1) {
    throw new Error(`Invalid estimation input for ${input.name}`);
  }

  const dailyWrites = input.dau * input.writesPerUserPerDay;
  const dailyReads = input.dau * input.readsPerUserPerDay;

  const avgWriteQps = Math.ceil(dailyWrites / SECONDS_PER_DAY);
  const peakWriteQps = avgWriteQps * input.peakMultiplier;

  const avgReadQps = Math.ceil(dailyReads / SECONDS_PER_DAY);
  const peakReadQps = avgReadQps * input.peakMultiplier;

  const totalStorageBytes = dailyWrites * input.avgPayloadBytes * input.retentionDays;
  const totalStorageTb = Number((totalStorageBytes / BYTES_PER_TB).toFixed(2));

  const peakEgressBytesPerSec = peakReadQps * input.avgPayloadBytes;
  const peakEgressGbps = Number(
    ((peakEgressBytesPerSec * BITS_PER_BYTE) / 1_000_000_000).toFixed(3)
  );

  const warnings: string[] = [];
  if (peakWriteQps > SINGLE_PG_WRITE_CEILING) {
    warnings.push(`Peak writes (${peakWriteQps} QPS) exceed single Postgres ceiling; shard or buffer via Kafka.`);
  }
  if (peakReadQps > SINGLE_REDIS_OPS_CEILING) {
    warnings.push(`Peak reads (${peakReadQps} QPS) exceed single Redis node; use Redis Cluster or local L1 cache.`);
  }
  if (peakEgressGbps > SINGLE_NIC_GBPS_CEILING) {
    warnings.push(`Peak egress (${peakEgressGbps} Gbps) exceeds 10 Gbps NIC; CDN or horizontal edge nodes required.`);
  }

  return {
    avgWriteQps,
    peakWriteQps,
    avgReadQps,
    peakReadQps,
    totalStorageTb,
    peakEgressGbps,
    warnings,
  };
}
```

**Banglish Explanation:** Ei `estimateCapacity` function ta mock drill practice er shomoy apnar mental math verify korar jonno use korte paren. Ekhane `SECONDS_PER_DAY = 86_400`, `SINGLE_PG_WRITE_CEILING = 10_000`, ar `SINGLE_NIC_GBPS_CEILING = 10` named constant hishebe ache. Input invalid hole eta fast fail kore, ar output e automatic `warnings` array return kore jate apni sathe sathe bujhte paren kon tier e sharding, caching, ba CDN lagbe.

### 4.2 Interview Scoping & Estimation Scoring Rubric (JSON)

Mock interview te nijeke ba peer partner ke grade korar jonno ei structured rubric ta use korun.

```json
{
  "rubricVersion": "2026.1",
  "phase": "Requirements & Estimation (Minutes 0-7)",
  "totalTimeBudgetSeconds": 420,
  "criteria": [
    {
      "id": "clarification",
      "weight": 0.25,
      "timeBudgetSeconds": 90,
      "passSignal": "Asks 4-5 architecture-shaping questions and proposes concrete defaults.",
      "failSignal": "Jumps into database selection immediately or asks irrelevant UI questions."
    },
    {
      "id": "scoping",
      "weight": 0.25,
      "timeBudgetSeconds": 60,
      "passSignal": "Lists 3-4 FRs, measurable NFRs (p99, availability), and explicit Out-of-Scope items.",
      "failSignal": "Leaves scope open-ended; tries to design auth, billing, and ML alongside core."
    },
    {
      "id": "estimation_math",
      "weight": 0.20,
      "timeBudgetSeconds": 90,
      "passSignal": "Computes Avg/Peak QPS, Storage, and Bandwidth using clean power-of-10 rounding.",
      "failSignal": "Spends >4 minutes on arithmetic, or mixes up bits vs bytes by 8x."
    },
    {
      "id": "sanity_and_translation",
      "weight": 0.30,
      "timeBudgetSeconds": 60,
      "passSignal": "Translates numbers directly into architectural choices (e.g., single DB vs sharding, CDN).",
      "failSignal": "Leaves orphan numbers on the board without connecting them to component decisions."
    }
  ],
  "passingThreshold": 0.75
}
```

**Banglish Explanation:** Ei JSON rubric ta dekhaiche je interviewer ra shudhu exact math dekhe na — shobcheye beshi weight (30%) thake **Sanity & Translation** e, mane apni numbers gulo ke architecture decision e convert korte parlen kina.

### 4.3 5-Minute Whiteboard & Verbal Script Template

Real interview te time waste na kore smoothly first 5 minute deliver korar jonno ei template ta follow korun:

```text
[0:00 - 1:30] CLARIFY WITH DEFAULTS
"Before drawing boxes, let me clarify scope with a few quick assumptions:
1. Scale: Should we design for ~50M DAU, or a smaller/larger tier?
2. Workload: Is this read-heavy (e.g., 50:1) or write-heavy?
3. Latency & Consistency: Is p99 < 200ms with eventual consistency okay for feeds,
   while keeping strong consistency for core state transitions?
4. Out of Scope: Can I skip user auth, billing, and analytics dashboards today?"

[1:30 - 2:30] LOCK SCOPE ON BOARD
FR:  1) Core write action   2) Core read/query action   3) Real-time/async side effect
NFR: p99 < 200ms | 99.95% availability | 5-year durability | Peak 3x traffic
OOS: Auth, Admin UI, Billing, Recommendation ML

[2:30 - 4:30] 3-NUMBER PITCH + ARCHITECTURAL LINK
"Based on 50M DAU:
- Traffic: ~6k avg read QPS (18k peak) and ~600 avg write QPS (1.8k peak).
- Storage: At 1 KB/event, 5 years is ~90 TB total.
- Bandwidth: Peak egress is ~18 MB/s (~150 Mbps), well within standard app servers.
Implication: 1.8k peak writes fit on a single Postgres primary (or 2-4 shards for 90 TB),
and Redis easily absorbs the 18k peak read QPS."
```

**Banglish Explanation:** Ei script ta follow korle apni 4.5 minute er moddhei clean scope ar numbers niye High-Level Design e dhukte parben. Proshno korar shomoy default value bole dile interviewer jodi busy thake ba *"You decide"* bole, apni zero hesitation e samne agate parben.

## 5. System Designer's Trade-offs

Interview er shuru te estimation ar scoping kivabe korben tar 4-ta approach er comparison niche deya holo:

| Approach | Time Cost | Precision | Best Signal Shown | Primary Risk |
|---|---|---|---|---|
| **3-Number Heuristic (QPS, Storage, Bandwidth)** | 90 seconds | Order of magnitude (10x) | Pragmatic engineering judgment | Misses extreme CPU/memory skew if unverified |
| **Full Bottom-Up Modeling (CPU, RAM, IOPS, NIC)** | 6–10 minutes | High (exact hardware count) | Deep infra/capacity planning skill | Burns interview time before reaching architecture |
| **Rule-of-Thumb Tiering (Small / Medium / Large)** | 30 seconds | Coarse buckets | Fast prioritization in product rounds | Can feel hand-wavy to infra-focused interviewers |
| **Zero-Estimation (Jump to Architecture)** | 0 seconds | None | Speed on trivial CRUD prompts | Looks careless; leads to over- or under-engineering |

- **When to use (3-Number Heuristic):** 90% of system design interviews (backend, full-stack, distributed systems) jekhane apnake 45 minute er moddhe end-to-end architecture ar 2-ta deep dive sesh korte hobe.
- **When NOT to use:** Specialized capacity-planning rounds, ML inference hardware sizing, ba low-level storage engine interviews jekhane exact IOPS, PCIe lanes, ar memory page alignment core topic.
- **Pros:** Fast, interviewer-friendly, directly highlights bottlenecks (e.g., CDN lagbe kina, sharding lagbe kina) without drowning in arithmetic.
- **Cons:** Peak-to-average multiplier (3x vs 10x flash sale) vul dhorle capacity bottleneck miss hote pare.
- **Alternatives:** Jodi prompt ta pure concurrency/algorithm heavy hoy (e.g., Distributed Lock ba Rate Limiter logic), tahole Rule-of-Thumb Tiering use kore 30 second e estimation sesh kore core protocol e chole jan.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real interview ebong production capacity planning e shobcheye beshi dekha jay emon 5-ta pitfall:

1. **The 15-Minute Math Trap**
   - **Symptom:** Interview er 20 minute sesh, kintu white-board e ekhono ekta database ba API box o aka hoyni.
   - **Root cause:** CPU clock cycles, exact B-tree depth, ba TCP packet fragmentation calculate kora.
   - **Fix:** Strictly 90 second timer set korun. Shudhu Avg/Peak QPS, Storage, ar Bandwidth ber kore-i thamen.

2. **Bits vs. Bytes & Unit Drift**
   - **Symptom:** Apni bolchen *"10 MB/s network lagbe"* kintu server sizing korchen 10 Mbps link er jonno, ba $10^6$ (MB) ar $10^9$ (GB) gulie fela.
   - **Root cause:** Storage (Bytes) ar Network (bits) er unit mental math e mix kore fela.
   - **Fix:** Shob calculation age **Bytes** e korun, tarpor bandwidth dekhanor shomoy explicitly $\times 8$ (ba $\times 10$ for header overhead) kore **bps / Mbps / Gbps** e convert korun.

3. **Orphan Numbers (The "So What?" Problem)**
   - **Symptom:** Apni QPS ar TB calculate kore chup hoye jan, ar interviewer awkward silence er por bole *"Okay, so how does this affect your design?"*
   - **Root cause:** Numbers gulo ke architectural decision er sathe link na kora.
   - **Fix:** Protita estimation pitch er last sentence e *"Which means..."* add korun (e.g., *"90 TB means we need partitioning; 2.3 Tbps egress means CDN is mandatory"*).

4. **Ignoring Peak-to-Average & Celebrity Skew**
   - **Symptom:** Average 2,000 QPS dekhe single DB design kora, kintu 9 PM peak ba flash sale e system crash kora.
   - **Root cause:** Traffic uniform dhore neya ($24\text{ hours}$ flat) ebong hot-key skew ignore kora.
   - **Fix:** Always minimum **3x peak multiplier** apply korun (live events ba flash sales er jonno 10x), ar read-heavy/fan-out system e hot-key mitigation mention korun.

5. **Passive Clarifying Questions**
   - **Symptom:** *"What is the expected DAU?"* jiggesh korle interviewer bole *"What do you think?"* ar candidate confuse hoye jay.
   - **Root cause:** Open-ended question kora kono baseline assumption charai.
   - **Fix:** Protita clarifying question e ekta concrete default propose korun: *"Should we target 10M DAU, or a different scale?"*

### 1-Minute Cheat Sheet

- **Timebox:** First 5–7 minutes total — 90s Clarify, 60s Scope, 90s Estimate, 30s Sanity Check.
- **Magic Day Constant:** $1\text{ day} = 86{,}400\text{ sec} \approx 10^5\text{ sec}$ ($1\text{M req/day} \approx 12\text{ QPS}$; $1\text{B req/day} \approx 11{,}500\text{ QPS}$).
- **Peak Factor:** Default **3x** average QPS; flash sales or live sports er jonno **10x**.
- **6-Axis Checklist:** Scale (DAU), Read:Write ratio, Latency/Freshness SLO, Payload/Retention, Consistency, MVP Out-of-Scope.
- **Always Propose Defaults:** Open-ended question na kore *"I will assume X unless you prefer Y"* bolun.
- **Hardware Ceilings:** Postgres primary ~10k writes/s; Redis ~100k ops/s; 10 Gbps NIC ~1 GB/s; Kafka broker ~200 MB/s.
- **Unit Rule:** Storage in Bytes (KB, MB, GB, TB, PB); Network in bits ($\text{Bytes/s} \times 8 = \text{bps}$).
- **Never Leave Orphan Numbers:** Protita estimate er sheshe bolun eta DB sharding, caching, naki CDN trigger korche.
