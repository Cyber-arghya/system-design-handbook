---
title: "Stream Processing"
description: "Event-time windowing, watermarks, late data, stateful checkpoints, Kafka Streams vs Apache Flink, and Lambda vs Kappa architectures."
---

# Stream Processing

> Real-time data jokhon continuous flow hishebe ashe — jemon payment fraud detection ba live ad-click aggregation — tokhon batch job er jonno ghontar por ghonta wait kora jay na; ei module e amra shikhbo kivabe unbounded event streams ke sub-second latency te accurately ar fault-tolerantly process korte hoy.

**Prerequisites:** [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering) · [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)

## 1. Core Intuition & Problem Statement

Dhorun apnar fintech platform e proti second e 50,000 card transaction ashe. Fraud detection team ekta simple rule chai: *"Kono user er card diye last 5 minute e 3 tar beshi different country theke transaction hole card ta 2 second er moddhe block koro."*

Apni jodi traditional [Batch Processing](/track-08-async-messaging-streaming/09-batch-processing-data-pipelines) use koren — dhorun proti 15 minute e ekta cron job PostgreSQL ba data warehouse scan kore — tahole fraudster already 14 minute dhore taka tule palay jabe. Ar apni jodi raw database e proti transaction e `SELECT COUNT(DISTINCT country) FROM transactions WHERE card_id = $1 AND created_at > NOW() - INTERVAL '5 minutes'` query chalan, tahole 50,000 writes/sec plus 50,000 range-scan reads/sec e database CPU 100% e choke hoye p99 latency 15ms theke 4 second e jump korbe.

Ekhanei **Stream Processing** er proyojon hoy.

### Bounded vs. Unbounded Data

Data engineering e sob dataset ke dui bhage bhag kora jay:

- **Bounded data:** Jar ekta clear start ar end ache — jemon "January 2026 er sob invoice" ba ekta 50 GB Parquet file. Batch engine jane sob data already disk e ache, tai she ekbare sort, join ar aggregate kore exact result dite pare.
- **Unbounded data:** Jar kono shesh nei — user clicks, IoT sensor readings, payment events, ride GPS pings. Ei data infinite timeline dhore continuously aste thake.

Ekta simple analogy bhabun: **Batch processing** holo ekta swimming pool er pani mug diye mepe count kora — pani sthir, apni shuru theke shesh porjonto mapte parben. **Stream processing** holo cholonto nodir (river) pani mapar moto — pani kokhono thambe na, tai apnake ekta fixed frame (jemon "proti 1 minute e koto liter pani cross korlo") dhore continuous calculation korte hobe.

### Stream Processing Chara Ki Break Kore?

1. **High detection latency:** Fraud, DDoS spike, ba payment gateway failure 30 minute pore batch job e dhora porle business impact already hoye geche.
2. **Out-of-order data corruption:** Mobile app offline thakle event 10 minute pore server e pouchate pare. Simple in-memory counter server arrival time dhorle bhul 5-minute window te count korbe.
3. **Crash hole state loss:** Apni jodi ekta stateless consumer e RAM er moddhe last 5 minute er transaction map rakhen, pod restart holei puro aggregation state gayeb hoye jabe ar duplicate ba missed alert trigger hobe.

Real production systems e stream processing use hoy Uber er dynamic surge pricing, Stripe er real-time fraud scoring, Netflix er playback QoS monitoring, ar [Ad Click Aggregator](/track-15-case-studies/14-ad-click-aggregator) er billable click pipeline e.

## 2. Architecture & Visual Diagram

Production-grade stateful stream processing architecture e tinti core layer thake: ekta durable event log (jemon Kafka), ekta distributed stream processing engine (jemon Apache Flink ba Kafka Streams) local embedded state backend shoho, ar downstream serving stores ba analytical sinks.

```mermaid
flowchart LR
    Producers["Event Producers (Apps / CDC)"] --> Kafka["Kafka Topic (Partitioned Log)"]
    Kafka --> Source["Stream Source (Watermark Gen)"]
    Source --> KeyBy["Keyed Partitioning (hash by key)"]
    KeyBy --> WindowOp["Stateful Window Operator"]
    WindowOp <--> RocksDB["Local State Backend (RocksDB)"]
    WindowOp -- "Async Snapshot" --> S3["Checkpoint Store (S3 / GCS)"]
    WindowOp -- "On-Time Results" --> SinkTopic["Output Topic / Serving DB"]
    WindowOp -- "Late Events (Side Output)" --> LateSink["Late Data Topic / Audit Table"]
```

### Architecture Walkthrough

1. **Durable Log Ingestion:** Upstream services ba [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) connectors raw events ke Kafka partitions e publish kore. Kafka replayable buffer hishebe kaj kore.
2. **Source & Watermark Generation:** Stream engine er source operators parallel e partitions read kore ar event payload er timestamp theke **watermarks** emit kore, ja downstream operators ke bole event-time koto dur egiyeche.
3. **Keyed Routing (`keyBy`):** Events gulo partition key (jemon `card_id` ba `campaign_id`) hash kore specific worker task e route hoy, jate ekta key er sob events always same local state shard e jay.
4. **Local State + Remote Checkpoints:** Operator tar running window counts local **RocksDB** (disk-backed LSM-tree) e microsecond latency te read/write kore. Background e periodically asynchronous checkpoint snapshots [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) e upload hoy jate worker crash korle state recover kora jay.
5. **Dual Output Path:** Window close hole valid aggregates downstream serving database (Redis, PostgreSQL, ba [Columnar OLAP Warehouse](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)) e jay. Watermark ar allowed lateness cross kore asha extreme late events gulo drop na kore **side output** diye separate audit topic e pathano hoy.

## 3. Deep Dive & Working Mechanism

Stream processing bujhte hole 6 ta foundational mechanism clear bhabe jante hobe: time domains, windowing semantics, watermarks, stateful checkpointing, engine internals (Kafka Streams vs. Flink), ar architectural topologies (Lambda vs. Kappa).

### 3.1 Event Time vs. Processing Time

Distributed systems e clock kokhono perfectly synchronized thake na (details dekhen [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Stream processing e tinti distinct time notion ache:

1. **Event Time:** Event ta actually jokhon user device ba source system e ghote (e.g., payload field `occurred_at = 10:00:05Z`).
2. **Ingestion Time:** Event ta jokhon Kafka broker e append hoy (`LogAppendTime = 10:00:07Z`).
3. **Processing Time:** Stream processor machine er local wall-clock time jokhon operator event ta read kore (`10:00:42Z`).

**Keno Event Time default choice?**
Dhorun 10:00 AM e network blip er karone apnar Flink job 5 minute pause hoye gelo, ba apni kal raat er 24-hour data replay (backfill) korchen. Processing time use korle 24 ghontar data 10 minute er window te dhuke jabe — apnar revenue graph e ekta fake 100x spike dekhabe! Event time use korle results **deterministic ar reproducible** hoy: ajke run korleo ja result paben, 1 month pore Kafka theke replay korleo same result paben. Processing time shudhu tokhon i acceptable jokhon ultra-low latency monitoring chai ar exact historical reproducibility matter kore na.

### 3.2 Windowing Strategies

Unbounded stream e `SUM()` ba `COUNT()` korte hole stream ke finite chunks e bhag korte hoy — etake **Windowing** bole.

#### 1. Tumbling Windows (Fixed, Non-Overlapping)
Proti event thik **ekta** window te pore. Example: 5-minute tumbling windows `[10:00, 10:05)`, `[10:05, 10:10)`, `[10:10, 10:15)`.
- **Use case:** Hourly billing reports, per-minute ad click counts, 1-minute metric rollups.
- **State overhead:** Lowest — proti key er jonno ek somoy e ekta active bucket thake.

#### 2. Sliding (Hopping) Windows (Fixed Size, Overlapping)
Dui ta parameter thake: **window size** (e.g., 10 minutes) ar **slide/hop interval** (e.g., 1 minute). Proti event `size / slide` (ekhane `10 / 1 = 10`) ta window er part hoy.
- **Use case:** Moving averages, rolling fraud velocity ("last 10 minutes e failed logins, updated every 1 minute").
- **State overhead:** `size / slide` times beshi memory/state lagbe jodi naive implementation hoy. Production engines (Flink/Kafka Streams) **pane optimization** use kore — 1-minute sub-panes aggregate kore pore 10 ta pane merge kore, jate CPU ar state duitai bache.

#### 3. Session Windows (Dynamic, Activity-Driven)
Fixed length nei; ekta **inactivity gap** (e.g., 30 minutes) define kora hoy. Ekjon user jotokkhon active thakbe window boro hote thakbe; 30 minute kono event na ashle session close hoye jabe.
- **Use case:** E-commerce user checkout funnel, web session analytics, game match telemetry.
- **Tricky internal:** Out-of-order event jodi duita alada session er majhe bridge toiri kore, tahole stream engine ke existing duita session window **merge** korte hoy. Eijonno session windows e non-merging windows er cheye beshi CPU ar state mutation cost thake.

### 3.3 Watermarks & Handling Late Data

Event time use korar sobcheye boro challenge holo: *engine kivabe janbe `[10:00, 10:05)` window er sob events already chole esheche, ar kono delayed mobile event rastay nei?*

Real world e 100% guarantee pawa possible na, tai stream engines **Watermarks** use kore. Watermark `W(t)` holo ekta monotonically increasing timestamp assertion: *"Ami expect korchi event time `t` er aager ar kono event ashbe na."*

#### Heuristic Watermark Generation
Sobcheye common strategy holo **Bounded-Out-Of-Orderness**:
`Watermark = max_observed_event_time - max_out_of_orderness_delay`

Example dhorun `max_out_of_orderness_delay = 10 seconds`:
1. Event ashe `t = 10:04:58` -> Watermark = `10:04:48`. Window `[10:00, 10:05)` ekhono open.
2. Event ashe `t = 10:05:09` -> Watermark = `10:04:59`. Window ekhono open.
3. Event ashe `t = 10:05:11` -> Watermark = `10:05:01`. Watermark `10:05:00` cross koreche! Engine window `[10:00, 10:05)` trigger kore result emit kore.

#### Multi-Partition Watermark Alignment
Ekta operator jokhon 16 ta Kafka partition theke data pore, tokhon operator er global watermark holo sob active input channel er watermarks er **minimum**: `W_global = min(W_p0, W_p1, ..., W_p15)`. Karon kono ekta slow partition e jodi ekhono `10:04:30` er data thake, tahole `10:05:00` er window prematurely close kora jabe na.

#### Late Data Handling (3-Tier Defense)
Watermark cross korar poreo jodi `t = 10:04:20` er ekta late event ashe (dhorun user underground metro te chilo), amra tinbhabe handle kori:
1. **Drop (Default):** Metric dashboard er jonno 0.01% late event ignore kora acceptable hole drop kora hoy.
2. **Allowed Lateness:** Window fire korar poreo tar state aro `L` somoy (e.g., 5 minutes) RocksDB te dhore rakha hoy. Ei somoyer moddhe late event ashle engine state update kore ekta **retraction/updated result** emit kore (downstream sink idempotent upsert support korte hobe).
3. **Side Output:** Allowed lateness o par hoye gele (e.g., 2 ghonta por event elo) event ta main stream e na dhukiye ekta dedicated side-output Kafka topic e route kora hoy, jekhan theke daily reconciliation job ba dead-letter auditor data fix kore.

### 3.4 Stateful Processing & Distributed Checkpointing

Stateless filter (`amount > 100`) khub easy, kintu real stream processing 90% **stateful**: windowed sums, stream-stream joins (joining `orders` with `payments` within 15 minutes), deduplication caches, ar pattern detection (CEP).

#### Local State Backends (RocksDB)
State jodi external Redis ba PostgreSQL e rakha hoy, tahole 100,000 events/sec e network round-trip bottleneck hoye jabe (1ms RTT = 1000 ops/sec per thread). Tai Flink ar Kafka Streams **embedded local state** use kore — specifically **RocksDB** (ekta disk-backed LSM-tree; mechanics dekhen [Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).
- Hot keys RAM block cache e microsecond latency te serve hoy.
- Terabytes of state JVM heap er baire local NVMe SSD te thake, tai Java Garbage Collection (GC) pause hoy na.

#### Asynchronous Barrier Snapshotting (Chandy-Lamport)
Local SSD crash korle state kivabe bachbe? Apache Flink **Chandy-Lamport algorithm** er ekta tailored variant (Asynchronous Barrier Snapshotting / ABS) use kore — job stop na korei consistent global snapshot ney:

```mermaid
sequenceDiagram
    participant JM as "JobManager (Coordinator)"
    participant Src as "Kafka Source Task"
    participant Op as "Window Operator (RocksDB)"
    participant S3 as "Object Storage (S3)"

    JM->>Src: Trigger Checkpoint ID 42
    Src->>Src: Record Kafka partition offsets
    Src->>Op: Inject Barrier 42 into data stream
    Op->>Op: Align barriers across input channels
    Op->>Op: Pause brief metadata snapshot on RocksDB
    Op-->>S3: Async upload incremental SST files
    S3-->>Op: Upload ACK
    Op->>JM: Acknowledge Checkpoint 42 complete
    JM->>S3: Write _metadata commit file
```

Step-by-step mechanics:
1. **Barrier Injection:** Checkpoint Coordinator (JobManager) periodically (e.g., every 30s) sob source tasks ke checkpoint barrier `n` inject korte bole. Source nijer current Kafka offsets record kore.
2. **Barrier Alignment:** Ekta downstream operator multiple upstream channels theke data pay. Prothom channel e barrier `n` ashle she oi channel er data buffer kore jotokkhon na baki sob channels thekeo barrier `n` ashe. Ete guarantee hoy je snapshot e barrier `n` er aager sob events included, porer ektao na.
3. **Incremental Async Upload:** RocksDB SST files immutable, tai Flink puro 500 GB state abar upload kore na — shudhu last checkpoint er por create howa notun SST delta files (e.g., 40 MB) background thread e S3 te upload kore. Operator normal event processing continue kore.
4. **Unaligned Checkpoints (High Backpressure Fix):** Heavy backpressure e barrier align korte minutes lege jete pare. Unaligned checkpoints e barrier in-flight network buffers ke overtake kore ar oi buffered records gulo keo checkpoint e save kore — checkpoint time 5 minute theke 2 second e neme ashe (disk footprint ektu bare).
5. **Checkpoints vs. Savepoints:** **Checkpoints** automatic, engine-managed, incremental, ar crash recovery er jonno optimized. **Savepoints** manually triggered, canonical format e thake, ar code upgrade, parallelism scaling, ba cluster migration er jonno use hoy.

#### End-to-End Exactly-Once
Checkpoints guarantee kore **internal state exactly-once** (crash hole Kafka offset ar RocksDB state eksathe checkpoint `n` e rollback hoy). Kintu external sink (Kafka topic ba PostgreSQL) e duplicate write atkate hole duita approach lagbe:
- **Idempotent Sink (Recommended):** Primary key based `UPSERT` (`INSERT ... ON CONFLICT DO UPDATE`), jeta simple ar low-latency (dekhen [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
- **Two-Phase Commit (2PC) Sink:** Flink checkpoint `n` shuru hole Kafka transactional producer open kore, data pre-commit kore, ar JobManager jokhon sob tasks theke ACK pay tokhon transaction commit kore. Trade-off: downstream consumer (`read_committed`) checkpoint interval porjonto (e.g., 10-30s) latency delay dekhe.

### 3.5 Kafka Streams vs. Apache Flink

2025+ production backends e duita engine dominate kore — kintu eder operational model completely different:

- **Kafka Streams (JVM Library):** Kono separate cluster lagbe na! Eta ekta standard Java/Kotlin library ja apnar microservice JAR er bhitorei run hoy. Scaling mane just Kubernetes Deployment e replicas barano — Kafka consumer group protocol automatic partition rebalance kore. Local state RocksDB te thake ar fault tolerance er jonno **Kafka changelog topics** e backed up hoy. Standby replicas (`num.standby.replicas=1`) failover time minutes theke seconds e namaye.
- **Apache Flink (Distributed Compute Engine):** Dedicated cluster (JobManager + TaskManagers, usually managed via Flink Kubernetes Operator). Arbitrary sources/sinks (Kafka, Kinesis, Iceberg, PostgreSQL CDC, Pulsar) support kore. Petabyte-scale state, complex event-time watermarks, dynamic session windows, Flink SQL, ar sub-10ms latency with millions of events/sec handle korte pare.

### 3.6 Lambda vs. Kappa Architecture

Large-scale data platforms historically kivabe real-time ar historical accuracy balance korbe ta niye duita architectural pattern evolve hoyeche:

1. **Lambda Architecture (Nathan Marz, 2011):**
   - **Batch Layer:** Immutable master dataset (S3/HDFS) er upor Spark/MapReduce job chaliye accurate historical views banay (latency: hours).
   - **Speed Layer:** Stream processor recent data (last few hours) niye approximate real-time views banay (latency: seconds).
   - **Serving Layer:** Query time e batch view ar speed view merge kore result dey.
   - **Problem:** Apnake **same business logic dui bar likhte ar maintain korte hoy** — ekbar Spark/SQL e, ekbar Flink/Kafka Streams e. Subtle semantic drift (e.g., rounding, timezone, null handling) debugging nightmare toiri kore.

2. **Kappa Architecture (Jay Kreps, 2014):**
   - Batch layer purotai bad diye **everything is a stream** model ney.
   - Ekta long-retention immutable log (Kafka with Tiered Storage in S3, ba Apache Iceberg streaming tables) single source of truth hishebe thake.
   - Code change ba bug fix korle apni notun version er stream job spin up koren, offset `0` (ba 30 days ago) theke replay kore notun serving table populate koren, then traffic cutover kore purono job shut down koren.
   - **Modern 2025+ Reality (Unified Batch + Stream):** Apache Flink (unified bounded/unbounded API) ar **Apache Iceberg / Apache Paimon** Lakehouse tables use kore engineering teams ekhon single Flink SQL / DataStream codebase diyei live Kafka stream pore ar historical S3 Iceberg table backfill kore — Kappa er single-codebase simplicity pawa jay without paying Kafka retention costs for 5 years of raw logs.

## 4. Practical Examples (Code / SQL / Config)

Niche tinta production-style example dewa holo: prothomti TypeScript e event-time tumbling window + watermark + late data engine er exact internal mechanics dekhay; ditiyoti production Apache Flink SQL pipeline; ar tritiyoti Kubernetes e RocksDB incremental checkpointing er configuration.

### Example 1: Event-Time Tumbling Window Engine with Watermarks & Side Output (TypeScript)

Stream processing framework er bhitore watermark advancement, allowed lateness, ar state eviction ashole kivabe kaj kore ta bujhar jonno niche ekta strict, self-contained TypeScript implementation dewa holo.

```ts
// Strict event-time tumbling window aggregator with watermark tracking,
// allowed lateness, late-data side output, and bounded state eviction.

export interface PaymentEvent {
  readonly eventId: string;
  readonly cardId: string;
  readonly amountCents: number;
  readonly eventTimeMs: number; // Event time generated at source (UTC epoch ms)
}

export interface WindowAggregate {
  readonly cardId: string;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly txCount: number;
  readonly totalAmountCents: number;
  readonly isLateUpdate: boolean;
}

interface WindowState {
  txCount: number;
  totalAmountCents: number;
  emittedOnce: boolean;
}

export interface EngineConfig {
  readonly windowSizeMs: number;        // e.g. 60_000 (1 minute)
  readonly maxOutOfOrdernessMs: number; // e.g. 10_000 (10s watermark delay)
  readonly allowedLatenessMs: number;   // e.g. 300_000 (5m grace period)
  readonly onEmit: (agg: WindowAggregate) => void;
  readonly onLateSideOutput: (event: PaymentEvent, watermarkMs: number) => void;
}

export class EventTimeWindowEngine {
  private maxObservedEventTimeMs = 0;
  private currentWatermarkMs = 0;
  // Key format: `${cardId}::${windowStartMs}`
  private readonly stateStore = new Map<string, WindowState>();

  constructor(private readonly config: EngineConfig) {
    if (config.windowSizeMs <= 0) {
      throw new Error("windowSizeMs must be positive");
    }
    if (config.maxOutOfOrdernessMs < 0 || config.allowedLatenessMs < 0) {
      throw new Error("Watermark delay and allowed lateness must be non-negative");
    }
  }

  public process(event: PaymentEvent): void {
    const windowStartMs =
      Math.floor(event.eventTimeMs / this.config.windowSizeMs) *
      this.config.windowSizeMs;
    const windowEndMs = windowStartMs + this.config.windowSizeMs;

    // 1. Check if event is past watermark + allowed lateness -> route to side output
    const evictionDeadlineMs = windowEndMs + this.config.allowedLatenessMs;
    if (this.currentWatermarkMs >= evictionDeadlineMs) {
      this.config.onLateSideOutput(event, this.currentWatermarkMs);
      return;
    }

    // 2. Update local keyed window state
    const stateKey = `${event.cardId}::${windowStartMs}`;
    const existing = this.stateStore.get(stateKey) ?? {
      txCount: 0,
      totalAmountCents: 0,
      emittedOnce: false,
    };

    existing.txCount += 1;
    existing.totalAmountCents += event.amountCents;
    this.stateStore.set(stateKey, existing);

    // 3. If window already fired once (within allowed lateness), emit updated retraction
    if (existing.emittedOnce) {
      this.config.onEmit({
        cardId: event.cardId,
        windowStartMs,
        windowEndMs,
        txCount: existing.txCount,
        totalAmountCents: existing.totalAmountCents,
        isLateUpdate: true,
      });
    }

    // 4. Advance watermark monotonically based on max observed event time
    if (event.eventTimeMs > this.maxObservedEventTimeMs) {
      this.maxObservedEventTimeMs = event.eventTimeMs;
      const nextWatermark =
        this.maxObservedEventTimeMs - this.config.maxOutOfOrdernessMs;
      if (nextWatermark > this.currentWatermarkMs) {
        this.currentWatermarkMs = nextWatermark;
        this.triggerAndEvictWindows();
      }
    }
  }

  private triggerAndEvictWindows(): void {
    for (const [stateKey, state] of this.stateStore.entries()) {
      const separatorIdx = stateKey.lastIndexOf("::");
      const cardId = stateKey.slice(0, separatorIdx);
      const windowStartMs = Number(stateKey.slice(separatorIdx + 2));
      const windowEndMs = windowStartMs + this.config.windowSizeMs;

      // Fire window once watermark crosses windowEndMs
      if (!state.emittedOnce && this.currentWatermarkMs >= windowEndMs) {
        state.emittedOnce = true;
        this.config.onEmit({
          cardId,
          windowStartMs,
          windowEndMs,
          txCount: state.txCount,
          totalAmountCents: state.totalAmountCents,
          isLateUpdate: false,
        });
      }

      // Evict window state once watermark passes windowEnd + allowedLateness
      if (this.currentWatermarkMs >= windowEndMs + this.config.allowedLatenessMs) {
        this.stateStore.delete(stateKey);
      }
    }
  }
}
```

**Banglish Explanation:**
Ei class ta thik sei kajtai korche ja Flink er `EventTimeTrigger` ar RocksDB timer service under the hood kore. Proti event er `eventTimeMs` diye tar exact tumbling bucket ber kora hocche. Watermark jokhon `windowEndMs` cross kore, window ta first time emit hoy (`isLateUpdate: false`). Kintu state ta tokhoni delete kora hoy na — `allowedLatenessMs` (5 minute) dhore rakha hoy jate minor late events ashle updated aggregate emit kora jay. Watermark jokhon `windowEndMs + allowedLatenessMs` o par hoye jay, tokhon memory leak atkate state evict kora hoy ar er porer extreme late events `onLateSideOutput` callback e chole jay.

### Example 2: Real-Time Fraud Velocity Pipeline in Apache Flink SQL

Production e most analytics ar velocity rules Java boilerplate na likhe **Flink SQL** diye lekha hoy. Niche ekta complete pipeline dekhano holo ja Kafka theke transactions pore, 10-second out-of-order watermark define kore, 5-minute sliding (HOP) window te multi-country card velocity compute kore, ar idempotent upsert diye PostgreSQL alert table e lekhe.

```sql
-- 1. Define Kafka source table with event-time attribute and bounded-out-of-orderness watermark
CREATE TABLE card_transactions (
    event_id        STRING,
    card_id         STRING,
    country_code    STRING,
    amount_cents    BIGINT,
    event_time      TIMESTAMP_LTZ(3),
    -- Watermark trails max observed event_time by 10 seconds to tolerate network jitter
    WATERMARK FOR event_time AS event_time - INTERVAL '10' SECOND
) WITH (
    'connector'                     = 'kafka',
    'topic'                         = 'payments.transactions.v1',
    'properties.bootstrap.servers'  = 'kafka-broker-1:9092,kafka-broker-2:9092',
    'properties.group.id'           = 'flink-fraud-velocity-v1',
    'scan.startup.mode'             = 'group-offsets',
    -- Prevent idle partitions from stalling global watermarks after 30s of silence
    'scan.watermark.idle-timeout'   = '30 s',
    'format'                        = 'avro-confluent',
    'avro-confluent.url'            = 'http://schema-registry:8081'
);

-- 2. Define PostgreSQL upsert sink (PRIMARY KEY guarantees idempotent writes on retry)
CREATE TABLE fraud_velocity_alerts (
    card_id             STRING,
    window_start        TIMESTAMP_LTZ(3),
    window_end          TIMESTAMP_LTZ(3),
    distinct_countries  BIGINT,
    total_amount_cents  BIGINT,
    PRIMARY KEY (card_id, window_start, window_end) NOT ENFORCED
) WITH (
    'connector'                  = 'jdbc',
    'url'                        = 'jdbc:postgresql://pg-primary:5432/risk_db',
    'table-name'                 = 'fraud_velocity_alerts',
    'sink.buffer-flush.max-rows' = '500',
    'sink.buffer-flush.interval' = '1 s',
    'sink.max-retries'           = '5'
);

-- 3. Continuous 5-minute hopping window updated every 1 minute using TVF syntax
INSERT INTO fraud_velocity_alerts
SELECT
    card_id,
    window_start,
    window_end,
    COUNT(DISTINCT country_code) AS distinct_countries,
    SUM(amount_cents)            AS total_amount_cents
FROM TABLE(
    HOP(
        TABLE card_transactions,
        DESCRIPTOR(event_time),
        INTERVAL '1' MINUTE, -- Hop / slide interval
        INTERVAL '5' MINUTE  -- Window size
    )
)
GROUP BY card_id, window_start, window_end
HAVING COUNT(DISTINCT country_code) >= 3;
```

**Banglish Explanation:**
Dui ta subtle production detail kheyal korun: prothomoto, `'scan.watermark.idle-timeout' = '30 s'` set kora hoyeche jate kono quiet Kafka partition global watermark atke na rakhe. Ditiyoto, sink table e `PRIMARY KEY (card_id, window_start, window_end) NOT ENFORCED` dewa hoyeche — ete JDBC connector automatic `INSERT ... ON CONFLICT DO UPDATE` generate kore, tai Flink job crash kore checkpoint theke replay korleo PostgreSQL e duplicate alert row create hoy na.

### Example 3: Production Flink Kubernetes Deployment with Incremental RocksDB Checkpoints (YAML)

Local dev e in-memory state chole, kintu production e terabyte-scale job run korte hole RocksDB state backend, incremental S3 checkpoints, unaligned checkpoint fallback, ar fixed-delay restart strategy configure korte hoy.

```yaml
apiVersion: flink.apache.org/v1beta1
kind: FlinkDeployment
metadata:
  name: fraud-velocity-pipeline
  namespace: streaming-prod
spec:
  image: registry.internal/streaming/fraud-velocity:1.19.1
  flinkVersion: v1_19
  serviceAccount: flink-worker-sa
  flinkConfiguration:
    # State backend: disk-backed RocksDB with incremental S3 uploads
    state.backend.type: rocksdb
    state.backend.incremental: "true"
    state.checkpoints.dir: s3://prod-flink-state/fraud-velocity/checkpoints
    state.savepoints.dir: s3://prod-flink-state/fraud-velocity/savepoints
    state.backend.local-recovery: "true"

    # Checkpointing: every 30s, exactly-once, tolerate 3 consecutive failures
    execution.checkpointing.interval: "30 s"
    execution.checkpointing.mode: EXACTLY_ONCE
    execution.checkpointing.timeout: "5 min"
    execution.checkpointing.min-pause: "10 s"
    execution.checkpointing.tolerable-failed-checkpoints: "3"
    # Switch to unaligned checkpoints if barrier alignment stalls > 15s under backpressure
    execution.checkpointing.unaligned.enabled: "true"
    execution.checkpointing.aligned-checkpoint-timeout: "15 s"
    # Keep last checkpoint on S3 even if job is cancelled so operators can recover
    execution.checkpointing.externalized-checkpoint-retention: RETAIN_ON_CANCELLATION

    # State TTL & RocksDB memory tuning to prevent OOMKills
    table.exec.state.ttl: "24 h"
    state.backend.rocksdb.memory.managed: "true"
    taskmanager.memory.managed.fraction: "0.45"

    # Restart strategy with exponential backoff
    restart-strategy.type: exponential-delay
    restart-strategy.exponential-delay.initial-backoff: "5 s"
    restart-strategy.exponential-delay.max-backoff: "2 min"
  jobManager:
    resource:
      memory: "2048m"
      cpu: 1
  taskManager:
    resource:
      memory: "8192m"
      cpu: 4
  job:
    jarURI: local:///opt/flink/usrlib/fraud-velocity.jar
    parallelism: 16
    upgradeMode: savepoint
```

**Banglish Explanation:**
Ekhane `upgradeMode: savepoint` khub crucial: apni jokhon notun code deploy korben, Flink Kubernetes Operator automatic ekta clean savepoint niye old pods stop korbe ar notun version ta thik sei exact state ar Kafka offset theke resume korbe — zero data loss. Ar `taskmanager.memory.managed.fraction: "0.45"` 8 GB container memory er 45% off-heap RocksDB cache/write-buffers er jonno reserve kore jate Linux OOM killer pod kill na kore.

## 5. System Designer's Trade-offs

Stream processing engine ar architectural style choose korar shomoy apnar team size, state size, latency SLA, ar operational maturity dekhe decision nite hobe.

### Stream Processing Engines & Approaches Comparison

| Dimension | Kafka Streams | Apache Flink | Spark Structured Streaming | Stateless Consumer + DB |
|---|---|---|---|---|
| **Execution Model** | True record-at-a-time (JVM library) | True record-at-a-time (Distributed cluster) | Micro-batch (default) / Continuous (limited) | Event-by-event consumer group |
| **Typical End-to-End Latency** | 5ms – 50ms | 5ms – 100ms | 500ms – 5s (micro-batch overhead) | 10ms – 100ms (DB RTT bound) |
| **State Capacity & Backend** | GBs per instance (Embedded RocksDB + Kafka changelog) | TBs – PBs across cluster (RocksDB + S3 checkpoints) | TBs (HDFS/S3 RocksDB state store) | External DB capacity (network bottleneck) |
| **Event-Time & Windowing** | Good (tumbling, hopping, session, grace period) | Best-in-class (custom triggers, side outputs, Flink SQL) | Good (tumbling, sliding, session, limited multi-stream) | Manual (error-prone custom code) |
| **Operational Footprint** | Zero extra cluster (deploys inside microservice) | High (JobManager, TaskManagers, K8s Operator, S3) | High (Spark cluster / Databricks) | Low (reuses existing app stack) |
| **Source / Sink Ecosystem** | Strictly Kafka-in, Kafka-out | Broad (Kafka, Pulsar, CDC, Iceberg, JDBC, S3) | Broad (Delta/Iceberg, Kafka, S3, JDBC) | Anything app supports |

### Lambda vs. Kappa Architecture Comparison

| Dimension | Lambda Architecture | Kappa Architecture |
|---|---|---|
| **Codebases Maintained** | 2 (Batch engine + Stream engine) | 1 (Unified stream/replay engine) |
| **Historical Reprocessing** | Fast via columnar batch scan (Parquet/Iceberg) | Slower via log replay unless paired with Lakehouse tables |
| **Operational Complexity** | High (dual pipelines + serving layer merge logic) | Medium (single pipeline, requires careful retention & versioned cutover) |
| **Data Consistency Risk** | High (logic drift between batch and speed layers) | Low (single execution path) |

### When to Use Stream Processing
- **Sub-second to few-second freshness requirement:** Fraud detection, dynamic pricing, real-time inventory reservation, live anomaly alerting, SLA breach detection.
- **Stateful temporal logic:** Sliding windows, sessionization, multi-stream joins (e.g., matching ad impressions with clicks within 30 minutes).
- **High event volume (10k–1M+ events/sec):** Jekhane database e per-event range query chalano economically ar physically impossible.

### When NOT to Use Stream Processing
- **Daily/hourly reporting with no freshness urgency:** End-of-day finance reconciliation ba weekly BI dashboards er jonno [Batch Processing & Data Pipelines](/track-08-async-messaging-streaming/09-batch-processing-data-pipelines) (Spark, dbt, DuckDB) onek sosta ar simple.
- **Purely stateless transformations:** Just JSON parse kore webhook pathano ba email trigger korar jonno dedicated Flink cluster overkill — ekta simple [Message Queue](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) ba stateless Kafka consumer group e enough.
- **Complex ad-hoc full-table joins:** Global graph traversals ba 5-year historical joins jeigulo unbounded stream e finite window e fit kore na.

### Pros
- **Low latency at scale:** Millisecond response time even at millions of events/sec thanks to local RocksDB state.
- **Deterministic replayability:** Event-time semantics ar Kafka/Iceberg replay er karone bug fix kore history clean bhabe recompute kora jay.
- **Decoupled pipelines:** Producers ar downstream consumers independent bhabe evolve korte pare (dekhen [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)).

### Cons
- **Steep operational & debugging curve:** Watermark stalls, RocksDB compaction spikes, checkpoint timeouts, ar state schema migrations handle korte experienced infra engineers lage.
- **Cost of 24/7 compute:** Batch jobs kaj shesh kore cluster shut down kore; stream jobs 24/7 memory ar CPU hold kore rakhe (even during low-traffic night hours unless autoscaling is tuned).
- **Eventual completeness:** Late-arriving data mane downstream consumers ke retractions/upserts handle korte shikhate hoy.

### Alternatives
- **Materialized Views in Streaming Databases (RisingWave, Materialize):** Apni jodi Java/Flink cluster manage na kore pure PostgreSQL-compatible SQL diye incremental materialized views chan.
- **Micro-batch ETL (Spark Structured Streaming / dbt incremental models):** Jokhon 1–5 minute latency acceptable ar team already Spark/SQL warehouse stack e comfortable.
- **Real-Time OLAP (ClickHouse / Apache Pinot / Apache Druid):** Jokhon apnar stateful stream-stream join lagbe na, shudhu raw Kafka events fast ingest kore query-time e sub-second `GROUP BY` aggregations korte chan.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Stream processing systems dev environment e shundor chole, kintu production scale e giye silent correctness bugs ar cascading backpressure e pore. Niche 5 ta real production pitfall dewa holo.

### Pitfall 1: Unbounded State Growth & Silent OOM / Disk Exhaustion
- **Symptom:** Job prothom 2 week smooth chole, tarpor checkpoint duration 2s theke 4 minute e bere jay, RocksDB disk 100% full hoye TaskManager crash loop e pore.
- **Root cause:** Stateful operator (jemon deduplication `MapState`, stream-stream join, ba non-windowed `GROUP BY user_id`) e kono **State TTL** set kora hoyni. Proti notun `user_id` forever RocksDB te joma hoye state 10 GB theke 2 TB hoye geche.
- **Fix:** Sob non-windowed stateful operators e explicit State TTL (`table.exec.state.ttl` ba `StateTtlConfig`) configure korun, ar window operators e finite `allowedLateness` rakhun. Exact deduplication lagle bloom filter ba bounded time-window dedup use korun (dekhen [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)).

### Pitfall 2: Idle Partitions Stalling Global Watermarks
- **Symptom:** Real-time alerts ar tumbling window outputs hothat completely bondho hoye jay, jodio Kafka te traffic thikmoto asche ar consumer lag 0.
- **Root cause:** Operator sob input partitions er `min(watermark)` ney. Apnar topic e 32 ta partition ache, tar moddhe 1 ta partition (e.g., low-traffic region key) e last 2 ghontay kono event asheni. Oi ekta idle partition er watermark 2 ghonta pichone atke thakay global watermark advance korche na — tai kono window i fire hocche na!
- **Fix:** Source configuration e **watermark idleness detection** enable korun (Flink e `withIdleness(Duration.ofSeconds(30))` ba Flink SQL e `'scan.watermark.idle-timeout' = '30 s'`). Idle partition ke temporary watermark calculation theke exclude korle baki 31 ta active partition smoothly window close korte parbe.

### Pitfall 3: Hot Key Data Skew Causing Checkpoint Timeouts & Backpressure
- **Symptom:** 16 ta TaskManager er moddhe 15 ta CPU 10% e idle, kintu 1 ta TaskManager 100% CPU te choke hoye backpressure create korche; aligned checkpoint 5 minute timeout hoye bar bar fail hocche.
- **Root cause:** `keyBy(merchant_id)` e ekta giant merchant (ba null/default key `"unknown"`) total traffic er 40% generate korche. Sob events single hash slot e giye queue build-up korche, fole checkpoint barrier oi congested channel diye paar hote parche na (dekhen [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).
- **Fix:** (1) Null/garbage keys filter ba isolate korun. (2) **Two-stage (salted) aggregation** use korun: prothom stage e key er sathe random salt `0..9` (`merchant_id + "_" + salt`) add kore local partial sum ber korun, ditiyo stage e salt fele final global sum merge korun (Flink SQL e `table.optimizer.agg-phase-strategy: TWO_PHASE`). (3) Emergency safety net hishebe `unaligned checkpoints` enable rakhun.

### Pitfall 4: Historical Backfill Flooding External Sinks & Corrupting Processing-Time Logic
- **Symptom:** Bug fix korar por 7 diner Kafka data replay (backfill) start korlei downstream PostgreSQL database connection exhaustion e crash kore, ar alert timestamps sob "today 03:00 AM" dekha jay.
- **Root cause:** Replay korar shomoy Kafka theke stream engine normal production rate er 20x–50x speed e data read kore (e.g., 500k events/sec), ja external JDBC/HTTP sink handle korte pare na. Sathe kono operator e `System.currentTimeMillis()` (processing time) use kora thakle 7 diner purono events ajker timestamp peye jay.
- **Fix:** Business logic e strictly **event time** use korun. Backfill job e source rate-limiting (`scan.rate-limit`) apply korun, bulk sink batching enable korun, ba Kappa cutover er moto isolated staging sink table e backfill complete kore atomic table swap korun.

### Pitfall 5: Breaking State Schema Evolution on Savepoint Restore
- **Symptom:** Production e minor code refactor deploy korar por job savepoint theke start hote fail kore `StateMigrationException` ba `Operator UID mismatch` error diye.
- **Root cause:** Developer operator chain change koreche kintu explicit static `uid("fraud-window-v1")` assign koreni (Flink auto-generated hash change hoye geche), othoba Java POJO/Avro state class e field type incompatibly change koreche.
- **Fix:** Production Flink topology te **proti stateful operator e immutable explicit `.uid("...")` assign korun**. State serialization er jonno Java default serialization avoid kore schema-evolution-friendly **Avro** ba **Protobuf** use korun (dekhen [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)), ar deploy er aage CI pipeline e production savepoint clone diye restore dry-run korun.

### 1-Minute Cheat Sheet

- **Bounded vs. Unbounded:** Bounded data finite (batch); unbounded data infinite (streaming). Batch is just a special case of streaming with a known end.
- **Always Default to Event Time:** Processing time breaks on backfills, retries, and network outages; event time gives deterministic, reproducible windows.
- **Window Selection Rule:** Tumbling = fixed non-overlapping buckets; Sliding/Hopping = overlapping moving averages; Session = user-activity windows split by an inactivity gap.
- **Watermark Formula:** `Watermark = max_event_time - out_of_orderness_delay`. Across partitions, `global_watermark = min(all_active_partition_watermarks)`.
- **Handle Late Data in 3 Layers:** Watermark delay absorbs normal jitter, `allowedLateness` emits corrective updates, and **Side Outputs** capture extreme late events without stalling state eviction.
- **State Lives Locally, Durability Lives Remotely:** Keep hot state in embedded **RocksDB** (zero network RTT per event) and persist incremental **Chandy-Lamport checkpoints** asynchronously to S3/GCS.
- **Checkpoints vs. Savepoints:** Checkpoints = automatic, incremental crash recovery; Savepoints = manual, portable snapshots for code upgrades and parallelism changes.
- **Kafka Streams vs. Apache Flink:** Pick **Kafka Streams** for Kafka-to-Kafka microservice enrichment with zero extra cluster ops; pick **Apache Flink** for TB-scale state, Flink SQL, multi-source pipelines, and complex event-time windows.
- **Lambda vs. Kappa:** Avoid maintaining duplicate batch + stream codebases (Lambda); prefer **Kappa** or a unified **Flink + Iceberg/Paimon** architecture with one codebase for live streams and historical backfills.
- **Top 3 Production Guardrails:** Set **State TTL** to stop unbounded growth, enable **Watermark Idleness Timeout** so quiet partitions do not freeze windows, and assign explicit **Operator UIDs** before your first deploy.
