# Master Interactive Platform Plan — Validation & Full Implementation Blueprint

> **Status:** VALIDATED & READY FOR APPROVAL — combines your 3-part proposal (6 UX features + 7 Calculators + 12 Simulators) with first-principles filtering so nothing bloats or duplicates.

---

## 1. Honest Validation (Brutal Truth Filter on Your Proposal)

Apnar proposal ta onek strong—especially **Chaos Preset buttons** ar **domain-specific simulators** (B+Tree vs LSM, Kafka Rebalancing, Raft, News Feed Fan-out). Tobe sob kichu ek sathe blind-ly banale maintenance ar UX heavy hoye jabe. Tai niche honest verdict dilam:

| Proposed Feature | Verdict | Technical Rationale |
|---|---|---|
| **7 Calculators & Decision Wizards** | ✅ **KEEP ALL 7** | Protiti calculation-heavy module-e direct value dey; pure reactive Vue components, fast to build, zero maintenance headache. |
| **12 Visual Simulators + Chaos Presets** | ✅ **KEEP ALL 12** | Protiti simulator ekta core distributed/backend concept ("Kill Leader", "Trigger Celebrity Hot Key", "500ms Latency") live prove kore. `Quorum (R+W>N)` visualizer-ke calculator-er sathe merge kore 1-ta unified component banabo (DRY). |
| **Quick / Interview Mode Toggle** | ✅ **KEEP** | Module page-e ekta clean floating/top toggle ("Full Mode" vs "5-Min Interview Mode") jeta CSS diye Section 1, 2, 5, 6 highlight/focus korbe—132-ta module rewrite korte hobe na! |
| **Mermaid Click-to-Fullscreen + Zoom/Pan** | ✅ **KEEP (CRITICAL UX)** | Wide Mermaid diagrams center column-e chepe jay; je kono diagram-e click korle fullscreen modal-e Zoom (`+`/`-`/wheel) & Pan kora jabe (`MermaidLightbox.vue`). |
| **Sidebar & "On this page" Hide/Unhide** | ✅ **KEEP (CRITICAL UX)** | Left Sidebar + Right Outline hide/unhide + 1-click **Focus Mode** toggle (`localStorage`-e saved) jate reading area ar diagrams full-width jayga pay. |
| **Visual Roadmap + Progress Tracker** | ✅ **KEEP** | `curriculum.json` + `localStorage` diye 16-track / 132-module interactive skill tree & completion tracker (`/roadmap`). Zero backend! |
| **"What Breaks First?" Outage Mini-Game** | ✅ **KEEP (10 Scenarios)** | Single JSON-driven Vue component (`/outage-lab`) with 10 real outage scenarios (Connection Pool exhaustion, Retry Storm, Cache Stampede, Split-Brain, Celebrity Fan-out). |
| **Single-Page Visual Wall Posters** | ✅ **KEEP (`/posters`)** | Pre-interview 5-minute glance page with 6 visual comparison matrices (DBs, Consistency, Queues/Streams, Caching, Protocols/LB, Resilience). |
| **Interactive Step-by-Step Storyboard ("Comic / Slide Mode")** | ❌ **DROP / DEFER** | 132-ta module-er jonno alada slide storyboard banano massive duplication (Section 2 Mermaid + Section 3 walkthrough already ache) ebong future-e module edit korle sync broken hobe. |
| **132 Animated Mermaid Diagrams** | ❌ **DROP** | Static Mermaid + 12 real interactive simulators onek beshi effective; 132-ta diagram animate korte gele page slow hobe. |

---

## 2. Architecture (`docs/.vitepress/theme/`)

100% client-side Vue 3 + TypeScript + SVG/CSS — **$0 Cloudflare cost**, works offline, VitePress dark/light theme native (`--vp-c-brand-1`, `--vp-c-bg-soft`, `--vp-c-border`).

```text
docs/
├── .vitepress/
│   ├── config.mts                      # Navbar: Interactive Lab dropdown (Tools, Roadmap, Outage Lab, Wall Posters)
│   └── theme/
│       ├── index.ts                    # Extends DefaultTheme; global component registration + Quick Mode slot
│       ├── custom.css                  # Quick Mode styles + shared simulator/calculator UI primitives
│       └── components/
│           ├── QuickModeBar.vue        # Top-of-doc bar: Full/Interview Mode + Sidebar/Outline/Focus toggles
│           ├── MermaidLightbox.vue     # Click any Mermaid diagram -> Fullscreen Zoom & Pan modal
│           ├── RoadmapTracker.vue      # Visual 16-track Skill Tree + localStorage progress tracker
│           ├── OutageQuiz.vue          # "What Breaks First?" 10-scenario interactive outage game
│           ├── calculators/
│           │   ├── CapacityCalculator.vue
│           │   ├── AvailabilityTailCalculator.vue
│           │   ├── PgPoolCalculator.vue
│           │   ├── DatabasePickerWizard.vue
│           │   ├── ApiMessagingWizard.vue
│           │   ├── BloomHllCalculator.vue
│           │   └── SloBurnRateCalculator.vue
│           └── simulators/
│               ├── LoadBalancerSimulator.vue
│               ├── RateLimiterSimulator.vue
│               ├── StorageEngineSimulator.vue
│               ├── ReplicationFailoverSimulator.vue
│               ├── CacheStampedeSimulator.vue
│               ├── KafkaRebalanceSimulator.vue
│               ├── RaftElectionSimulator.vue
│               ├── ConsistentHashingSimulator.vue
│               ├── QuorumVisualizer.vue
│               ├── DeploymentRolloutSimulator.vue
│               ├── CircuitBreakerSimulator.vue
│               └── NewsFeedFanoutSimulator.vue
├── tools.md                            # /tools — Interactive Lab (all 7 calculators + 12 simulators)
├── roadmap.md                          # /roadmap — Visual Skill Tree & Progress Tracker
├── outage-lab.md                       # /outage-lab — "What Breaks First?" Mini-Game
└── posters.md                          # /posters — Pre-Interview Visual Wall Posters
```

---

## 3. Complete Component & Placement Inventory

### A. 7 Interactive Calculators & Decision Wizards

| # | Component | Inputs → Live Outputs | Embedded In |
|---|---|---|---|
| 1 | `CapacityCalculator.vue` | DAU, writes/user/day, read:write ratio, peak multiplier, row size, retention → **Avg/Peak QPS, 5-yr Storage, Ingress/Egress Bandwidth, 80/20 Cache RAM, App Server count**. | `track-01-foundations/05-back-of-the-envelope-estimation.md` & `track-16-interview-prep/02-requirements-estimation-drills.md` |
| 2 | `AvailabilityTailCalculator.vue` | Series/Parallel component nines + fan-out service count `K` + single-node `p99` → **Composite Availability, Downtime/year, Tail Latency Amplification (`1 - 0.99^K`)**. | `track-01-foundations/03-performance-latency-throughput.md` & `04-availability-reliability-basics.md` |
| 3 | `PgPoolCalculator.vue` | DB CPU cores, disk spindles/SSD type, app replicas, avg query ms → **Optimal Postgres `max_connections`, per-pod pool size, PgBouncer transaction pool sizing**. | `track-04-relational-databases/07-connection-management-pooling.md` |
| 4 | `DatabasePickerWizard.vue` | 5 workload questions (ACID vs BASE, access pattern, data model, write scale, query flexibility) → **Recommended DB (Postgres / DynamoDB / Mongo / Cassandra / ES / ClickHouse / S3 / Vector)** + trade-offs. | `track-06-nosql-specialized-stores/01-nosql-landscape.md` & `track-16-interview-prep/03-building-blocks-decision-guide.md` |
| 5 | `ApiMessagingWizard.vue` | Sync vs Async, latency, fan-out, schema strictness, browser vs service → **REST / GraphQL / gRPC / SSE / WebSockets / RabbitMQ / Kafka** choice. | `track-03-api-design/01-rest-api-design.md` & `track-08-async-messaging-streaming/01-async-processing-fundamentals.md` |
| 6 | `BloomHllCalculator.vue` | Expected items `n` + false-positive rate `p` (or HLL precision `b`) → **Exact Bloom RAM (MB/KB), optimal hash functions `k`, HLL memory & standard error**. | `track-09-distributed-systems/12-probabilistic-data-structures.md` |
| 7 | `SloBurnRateCalculator.vue` | SLO target (e.g. `99.95%`) + window (30d) → **Error Budget (minutes & failed requests) + Multi-Window Burn-Rate Alert thresholds (`14.4x`, `6x`, `1x`)**. | `track-14-reliability-sre/01-sre-principles-slos-error-budgets.md` & `track-13-observability/05-alerting-and-dashboards.md` |

### B. 12 Interactive Visual Simulators (Every One Has "Break It / Chaos" Presets)

| # | Component | Live Visualization + Chaos Presets | Embedded In |
|---|---|---|---|
| 1 | `LoadBalancerSimulator.vue` | Round Robin vs Least Conn vs P2C across 4 servers. **Chaos:** `"Kill Server 2"`, `"Inject 500ms Latency"`, `"10x Traffic"`. | `track-02-networking/06-load-balancing.md` |
| 2 | `RateLimiterSimulator.vue` | Token Bucket vs Sliding Window Counter with live bucket/window SVG & `200` vs `429` stream. **Chaos:** `"Send 20x Burst"`, `"Sustained DDoS"`. | `track-03-api-design/06-rate-limiting.md` |
| 3 | `StorageEngineSimulator.vue` | Insert/Read step animation: B+Tree (page split) vs LSM-Tree (Memtable → SSTable → Compaction + Bloom Filter skip). **Chaos:** `"100% Random Writes"`, `"Range Scan"`. | `track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm.md` |
| 4 | `ReplicationFailoverSimulator.vue` | Primary → 2 Replicas with replication lag slider + read-your-writes toggle. **Chaos:** `"Kill Primary"`, `"Spike Lag to 5s"`. | `track-05-database-internals-scaling/02-replication.md` |
| 5 | `CacheStampedeSimulator.vue` | 40 concurrent requests hitting Redis + Postgres; toggle Naive vs Single-Flight Lock vs TTL Jitter. **Chaos:** `"Expire Hot Key Now"`. | `track-07-caching/05-distributed-caching-failure-modes.md` |
| 6 | `KafkaRebalanceSimulator.vue` | 6 Partitions vs N Consumers in a Consumer Group: add/remove consumers, watch partition ownership & consumer lag. **Chaos:** `"Kill Consumer 2"`, `"Poison Pill Message"`. | `track-08-async-messaging-streaming/03-kafka-deep-dive.md` |
| 7 | `RaftElectionSimulator.vue` | 5-node Raft cluster with term counter, heartbeat timers, majority quorum bar. **Chaos:** `"Kill Leader"`, `"Network Partition (2 vs 3)"`. | `track-09-distributed-systems/05-consensus-raft-paxos.md` |
| 8 | `ConsistentHashingSimulator.vue` | SVG Hash Ring with Virtual Nodes slider (`1` vs `100`), live key migration `%` vs `hash % N`. **Chaos:** `"Add Node"`, `"Kill Node (Hotspot Check)"`. | `track-09-distributed-systems/10-consistent-hashing.md` |
| 9 | `QuorumVisualizer.vue` | Unified `N, W, R` sliders + live node state (`v1` vs `v2` stale) showing read/write overlap (`R + W > N`). **Chaos:** `"Kill 2 Nodes"`, `"Stale Replica Read"`. | `track-09-distributed-systems/09-quorums-gossip-failure-detection.md` & `track-15-case-studies/12-distributed-key-value-store.md` |
| 10 | `DeploymentRolloutSimulator.vue` | Rolling vs Blue-Green vs Canary traffic slider + live pod health & error rate. **Chaos:** `"Deploy Buggy v2 (20% 500s)"` → Auto-Rollback. | `track-11-devops-cloud/06-deployment-strategies.md` |
| 11 | `CircuitBreakerSimulator.vue` | Retry Storm vs Jittered Backoff + Circuit Breaker FSM (`Closed → Open → Half-Open`). **Chaos:** `"Slow Down DB (2s)"`, `"Recover DB"`. | `track-14-reliability-sre/02-resilience-patterns.md` |
| 12 | `NewsFeedFanoutSimulator.vue` | Normal User (500 followers) vs Celebrity (50M followers); toggle Fan-out on Write vs Hybrid. **Chaos:** `"Trigger Celebrity Post"`. | `track-15-case-studies/02-news-feed.md` |

---

## 4. Phased Implementation Plan (Zero Regressions)

- **Phase 1 — Theme Foundation & UX Pages:**
  - `docs/.vitepress/theme/index.ts` & `custom.css`
  - `QuickModeBar.vue` (Full vs 5-Min Interview Mode + Sidebar / "On this page" / Focus Mode toggles, persisted in `localStorage`)
  - `MermaidLightbox.vue` (Click any `.mermaid` SVG across all 132 modules → Fullscreen modal with Zoom `+`/`-`/wheel, drag-to-pan, and `Esc` close)
  - `RoadmapTracker.vue` + `docs/roadmap.md`
  - `OutageQuiz.vue` + `docs/outage-lab.md`
  - `docs/posters.md` + `docs/tools.md` + Navbar update in `docs/.vitepress/config.mts`
- **Phase 2 — Build & Embed 7 Calculators/Wizards:**
  - Build all 7 `.vue` calculators under `docs/.vitepress/theme/components/calculators/`
  - Embed each in its target `.md` module(s) & `/tools`
  - Gate: `npm run validate -- --strict` + `npm run docs:build`
- **Phase 3 — Build & Embed 12 Visual Simulators (2 batches of 6):**
  - Batch 3A: `LoadBalancer`, `RateLimiter`, `StorageEngine`, `ReplicationFailover`, `CacheStampede`, `KafkaRebalance`
  - Batch 3B: `RaftElection`, `ConsistentHashing`, `QuorumVisualizer`, `DeploymentRollout`, `CircuitBreaker`, `NewsFeedFanout`
  - Embed each in its target `.md` module(s) & `/tools`
  - Gate: `npm run validate -- --strict` + `npm run docs:build`
- **Phase 4 — Final Verification, Git Push & Live Deploy:**
  - `npm run validate -- --strict` + `npm run deploy` → live on `https://handbook.arghya.bond`
  - `git add . && git commit && git push origin main`
