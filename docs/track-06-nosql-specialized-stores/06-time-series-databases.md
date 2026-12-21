---
title: "Time-Series Databases"
description: "Time-series workloads, TimescaleDB hypertables, InfluxDB and Prometheus TSDB, Gorilla compression, downsampling, retention, and cardinality control."
---

# Time-Series Databases

> Jokhon protiti second e lakho sensor, server, ba financial tick theke timestamped data ashe, tokhon traditional RDBMS er B-Tree ar random disk I/O bhenge pore — Time-Series Database (TSDB) ei append-heavy, time-ordered workload er jonno specialized architecture dey.

**Prerequisites:** [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape)

## 1. Core Intuition & Problem Statement

Dhorun apnar company ekta fleet monitoring platform chalay: 50,000 ta IoT GPS tracker ar 10,000 ta backend container. Protiti device proti 10 second e matro 5 ta metric pathay — CPU, memory, temperature, battery, ar latency. Hishab ta dekhun:

- Total ingestion rate: `(60,000 × 5) / 10 = 30,000 data points/sec`
- Ek dine: `30,000 × 86,400 = 2.59 billion rows/day`
- Ek mash e: **77.7 billion rows**

Apni jodi ei data ekta plain PostgreSQL table e rakhen (`CREATE TABLE metrics (ts TIMESTAMPTZ, device_id TEXT, metric TEXT, value DOUBLE PRECISION)`), prothom 2–3 din shob smooth lagbe. Kintu 1 shoptaho por system e 4 ta catastrophe ekshathe nambe:

1. **The B-Tree I/O Cliff:** Protiti insert er jonno `(device_id, metric, ts)` B-Tree index update korte hoy ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)). Index size jotokkhon RAM (`shared_buffers`) er bhitore thake, insert speed thake ~40,000 rows/sec. Jei muhurte index RAM cross kore disk e spill kore, protiti random leaf-page update e disk seek lage — write throughput hothat **40,000/sec theke 2,000/sec e** dhosh name.
2. **Storage Explosion:** Plain PostgreSQL e protiti row er 23-byte tuple header + alignment + index overhead mile ~100–130 bytes jayga ney. 2.59 billion rows/day mane protidin ~300 GB raw disk — ek bochore **100+ TB**, jekhane actual numeric payload chilo matro 16 bytes/row (8-byte timestamp + 8-byte float64).
3. **Expensive Time-Range Scans:** Dashboard jokhon "last 7 days er p95 latency per 5-minute bucket" query kore, row-oriented database ke millions of rows er shob column disk theke porte hoy, jodio query er dorkar shudhu `ts` ar `value`.
4. **The `DELETE` & Vacuum Storm:** 30 din purono data delete korte `DELETE FROM metrics WHERE ts < NOW() - INTERVAL '30 days'` chalale billion rows dead tuple hoye jay ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). Autovacuum disk I/O 100% dokhol kore fele, table bloat hoy, ar production queries timeout khay.

Ekta shohoj analogy bhabun: **CCTV security camera footage**. CCTV te apni kokhono 3 din ager ekta single frame edit koren na. Notun footage shobshomoy sheshe sequentially append hoy (timestamp onujayi). Apni jokhon footage dekhen, tokhon "kal rat 10ta theke 11ta" time-range scan koren. Ar 30 din hoye gele apni ekta ekta kore frame erase koren na — puro **ek diner video file ta ek jhatkay delete** kore den, ba low-resolution archive e convert koren.

**Time-Series Database (TSDB)** holo thik ei workload er jonno banano specialized data store. Real world e TSDB prai shob boro engineering organization e ache:

- **Infrastructure & APM observability:** Prometheus, Datadog, Grafana Mimir (server CPU, HTTP latency, error rates).
- **IoT & Industrial telemetry:** Smart meters, connected vehicles, factory sensors, wind turbines.
- **Financial market data:** Stock/crypto tick-by-tick order books, OHLCV candlestick aggregations.
- **Product & billing analytics:** Real-time API usage metering, energy consumption billing, user activity heartbeats.

## 2. Architecture & Visual Diagram

Modern TSDB gulo (TimescaleDB, Prometheus TSDB, InfluxDB, VictoriaMetrics) implementation e bhinno holeo tader core architectural pipeline ek-i philosophy follow kore: **append-optimized hot ingestion, time-partitioned immutable blocks, specialized columnar compression, background downsampling, ar metadata-level expiration**.

```mermaid
flowchart LR
  subgraph INGEST["Ingestion Sources"]
    S1["IoT Sensors / Edge"]
    S2["App Exporters / OTel"]
    S3["Market Tick Feeds"]
  end

  subgraph WRITE["Hot Write Path (In-Memory + WAL)"]
    ROUTER["Ingestion Router / Batcher"]
    WAL["Write-Ahead Log (Sequential Disk)"]
    HEAD["Active Head Block / Hot Chunk"]
    INV["Inverted Label Index (Series -> IDs)"]
  end

  subgraph STORAGE["Tiered Immutable Storage"]
    COMP["Compressor (Gorilla / Columnar)"]
    WARM[("Warm Immutable Blocks (SSD)")]
    ROLLUP["Downsampling Engine (1m / 1h Rollups)"]
    COLD[("Cold Archive (S3 Parquet / Blocks)")]
    RET["Retention Policy (O1 Block Drop)"]
  end

  subgraph QUERY["Read & Query Path"]
    QENG["Query Engine (SQL / PromQL)"]
    PRUNE["Time-Range Partition Pruning"]
    DASH["Dashboards & Alerting"]
  end

  S1 --> ROUTER
  S2 --> ROUTER
  S3 --> ROUTER
  ROUTER --> WAL
  ROUTER --> HEAD
  ROUTER --> INV
  HEAD -- "flush window (2h - 24h)" --> COMP
  COMP --> WARM
  WARM --> ROLLUP
  ROLLUP --> WARM
  WARM -- "age > 14d" --> COLD
  WARM -. "age > retention" .-> RET
  DASH --> QENG
  QENG --> PRUNE
  PRUNE --> INV
  PRUNE --> HEAD
  PRUNE --> WARM
  PRUNE --> COLD
```

**Diagram walkthrough:**

- **Ingestion Router & WAL:** Protiti incoming batch age sequential **Write-Ahead Log (WAL)** e likha hoy durability er jonno, ar tarpor in-memory **Active Head Block** (Prometheus/InfluxDB) ba **Hot Chunk** (TimescaleDB) e insert hoy. Sequential append howay disk seek prai zero.
- **Inverted Label Index:** Series metadata (jemn `service="checkout", region="ap-south-1"`) ekta inverted index e thake, jate query korar shomoy million series theke shudhu matching series ID gulo millisecond e khuje ber kora jay.
- **Flush & Compression:** Time window sesh hole (e.g., Prometheus e 2 ghonta, TimescaleDB e 1 din) hot block ta immutable hoye jay. Background compressor **Delta-of-Delta** ar **Gorilla XOR** (ba columnar Parquet) diye data 10x–20x chhoto kore SSD te **Warm Immutable Blocks** hisebe save kore.
- **Downsampling & Cold Tiering:** Raw high-resolution data theke background job 1-minute ba 1-hour rollup banay. Purono block gulo cheap [Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) te move hoy, ar retention period shesh hole **Retention Policy** puro file/chunk ekbare drop kore dey.
- **Partition Pruning on Read:** Query engine age time-range check kore irrelevant chunk/block gulo completely skip kore, tarpor inverted index diye series filter kore shudhu relevant time slices scan kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Time-Series Workload Characteristics

Keno general-purpose OLTP database TSDB er shathe pare na, sheta bujhte hole workload er 5 ta fundamental property dekhte hobe:

1. **Time as the Primary Axis:** Protiti record er ekta mandatory timestamp thake (`(timestamp, tags/labels, fields/value)`). 95%+ insert recent time e ashe (monotonically increasing, occasional late-arriving data with bounded out-of-order window).
2. **Append-Mostly, Rarely Mutated:** Ekbar ekta sensor reading ba metric record hole sheta ar update hoy na. Concurrency conflict ba row-level locking prai lage na.
3. **High Write-to-Read Ratio:** Typical web app e read:write ratio 100:1. TSDB te eta ulto — write volume massive (100k–10M points/sec), ar read volume comparatively kom (dashboards every 15–60s, alert rules every 30s).
4. **Windowed Analytical Queries:** Single timestamp lookup (`WHERE ts = '2026-12-19 10:00:01'`) prai kokhono hoy na. Queries shobshomoy time interval + aggregation (`rate()`, `time_bucket('5m', ts)`, `percentile_disc(0.99)`, moving averages, gap-filling).
5. **Data Value Decays Over Time:** Last 1 ghontar 1-second resolution data incident debugging er jonno critical. 6 mash ager data er 1-second precision karo lagbe na — 1-hour average-i enough. Tai **automatic tiering ar bulk expiration** mandatory feature.

### 3.2 TimescaleDB Hypertables

**TimescaleDB** ekta smart architectural bet koreche: notun database engine scratch theke na baniye **PostgreSQL er upore extension** hisebe TSDB build kora. Er fole apni full SQL, ACID transactions, foreign keys, ar relational metadata table er shathe `JOIN` (e.g., `metrics JOIN devices ON ...`) pan — ja Prometheus ba InfluxDB te kora jay na.

TimescaleDB er core abstraction holo **Hypertable**:

- User dekhe ekta normal table (`sensor_telemetry`), kintu internally TimescaleDB table ta ke time-based child tables e bhag kore, jader **Chunks** bole.
- Protiti chunk ekta specific time range hold kore — `chunk_time_interval` (default 7 days, high-volume system e 1 day ba 6 hours). Chaile secondary **space partitioning** (hash on `device_id`) o add kora jay multi-disk parallelism er jonno.
- **How Hypertables kill the B-Tree I/O Cliff:** Protiti chunk er nijer independent B-Tree indexes thake. Insert jokhon current timestamp e ashe, tokhon shudhu **latest active chunk** er index touch hoy. Purono 364 ta chunk er index disk e ghumiye thake, RAM e load-i hoy na! Golden rule: active chunk(s) + tader index size jeno total server RAM er **25% er niche** thake.

```mermaid
flowchart TD
  HT["Hypertable: sensor_telemetry (Virtual Table)"]
  HT --> C1["Chunk 1 (Dec 01 - Dec 07) | Compressed Columnar (94% smaller)"]
  HT --> C2["Chunk 2 (Dec 08 - Dec 14) | Compressed Columnar (94% smaller)"]
  HT --> C3["Chunk 3 (Dec 15 - Dec 21) | Hot Row-Oriented (In RAM / SSD)"]
  C3 --> IDX["Active B-Tree Indexes (Fits in shared_buffers)"]
```

**Hybrid Row-Columnar Storage (Compression):**
Recent chunk row-oriented format e thake jate single-row/batch `INSERT` fast hoy. 7 din por compression policy chunk ta ke **columnar format** e convert kore:

1. Rows gulo `segmentby` column (e.g., `device_id`) diye group hoy ar `orderby` (`time DESC`) onujayi sort hoy.
2. Protiti ~1,000 rows er ekta batch ke ekta single compressed PostgreSQL TOAST row e pack kora hoy, jekhane protiti column alada compressed array (timestamp e Delta-of-Delta + Simple-8b, float e Gorilla, integers e Delta + RLE, repeated strings e Dictionary encoding).
3. Result: **10x–20x storage reduction** (90%–95% disk savings), ar analytical queries (e.g., `AVG(temp)`) shudhu `temp` column decompress kore — query latency 5x–10x kome jay!

**O(1) Retention via `drop_chunks()`:** Purono data delete korte `DELETE` chalano hoy na. TimescaleDB shudhu `DROP TABLE _timescaledb_internal._hyper_1_42_chunk` chalay — metadata lock niye millisecond e billion rows clean, zero VACUUM overhead!

### 3.3 Prometheus TSDB & InfluxDB Internals

Relational SQL dorkar na hole purpose-built TSDB engines (LSM-inspired) aro kom memory ar CPU te lakho metrics ingest korte pare.

#### Prometheus TSDB Architecture

PromQL, scraping, ar alerting workflows amra [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) module e cover korechi; ekhane amra tar **storage engine internals** dekhbo:

- **Data Model:** Protiti time series uniquely identify hoy metric name ar sorted key-value label set diye: `http_requests_total{service="pay", method="POST", status="200"}`. Protiti sample holo ekta `(int64 timestamp_ms, float64 value)` pair.
- **Head Block (In-Memory, 2-hour window):** Incoming samples age disk er sequential **WAL** (`wal/00000001`) e append hoy, tarpor in-memory Head Block e dhoke. Protiti series er samples 120-sample XOR-compressed chunks e joma hoy. Memory bachate recent closed chunks **m-mapped** (memory-mapped) file e disk e flush hoy (`chunks_head/`).
- **Inverted Index (Postings):** Head block e ekta in-memory inverted index thake: `label_name=label_value -> sorted list of SeriesIDs`. Query `http_requests_total{service="pay", status="500"}` hole Prometheus postings lists intersect kore millisecond e matching SeriesIDs ber kore.
- **Block Compaction:** Proti 2 ghontay Head Block ekta immutable on-disk directory (ULID name, e.g., `01JFQ...`) e flush hoy, jar bhitore thake `chunks/` (512 MB segment files), `index` (on-disk inverted index), `meta.json`, ar `tombstones`. Background compactor chhoto 2h blocks merge kore boro block banay (6h -> 18h -> up to 31 days), deleted series clean kore ar cross-block lookup overhead komay.
- **Horizontal Scaling:** Single Prometheus node ekta machine e ~1–5 million active series handle korte pare (RAM dependent). Multi-year retention ba global federation er jonno **Thanos** ba **Grafana Mimir** Prometheus er 2-hour immutable blocks S3 te upload kore ar stateless query layer diye horizontally scale kore.

#### InfluxDB: TSM (v1/v2) vs Apache Arrow/Parquet (v3)

InfluxDB er Line Protocol format industry-wide popular:

```text
cpu_usage,host=web-01,region=us-east usage_user=42.5,usage_system=3.1 1734604800000000000
```

Ekhane `cpu_usage` holo **measurement**, `host` ar `region` holo **tags** (indexed string metadata), `usage_user` ar `usage_system` holo **fields** (unindexed numeric values), ar sheshe nanosecond timestamp.

- **InfluxDB v1 & v2 (TSM — Time-Structured Merge Tree):** Classic LSM-Tree er time-series specialization ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)). Writes jay `WAL -> In-Memory Cache -> Immutable .tsm columnar files`, ar tag lookup er jonno disk-backed **TSI (Time Series Index)** thake. Limitation: TSI index still series cardinality er shathe grow kore — 10M+ unique tag combinations hole RAM pressure ar compaction lag dekha dey.
- **InfluxDB 3.0 (IOx Architecture — 2024/2025+ standard):** InfluxData Rust e engine ta completely rewrite koreche **FDAP stack** er upore:
  1. **Apache Arrow:** In-memory columnar buffers for zero-copy ingestion & vectorized query execution.
  2. **Apache DataFusion:** Full SQL + InfluxQL query planner/executor.
  3. **Apache Parquet:** Immutable columnar files stored directly in S3 / Object Storage.
  4. **No Inverted Series Index:** Instead of tracking every unique series combination in RAM, InfluxDB 3.0 partitions Parquet files by time + table and uses **Parquet row-group min/max statistics, Bloom filters, and dictionary encoding**. Er fole **virtually unlimited cardinality** (even `trace_id` ba `user_id` column!) shombhob hoy, memory explosion charai.

### 3.4 Compression Deep Dive: Delta-of-Delta & Gorilla XOR

Plain uncompressed format e ekta `(int64 timestamp, float64 value)` sample ney **16 bytes (128 bits)**. Facebook tader 2015 **Gorilla** paper e dekhay kivabe real-world monitoring metrics ke lossless bhabe matro **1.37 bytes (11 bits) per sample** e compress kora jay — **~12x compression**! Ajke Prometheus, TimescaleDB, InfluxDB, ar VictoriaMetrics shobai ei algorithm ba er variant use kore.

#### Step 1: Timestamp Compression (Delta-of-Delta Encoding)

Monitoring metrics regular interval e ashe (e.g., every 60s), occasional 1–2s clock jitter shoho. Tai duita consecutive timestamp er difference (**delta**) prai constant, ar delta er difference (**delta-of-delta**) prai shobshomoy `0`!

Formula:
- Header e block start timestamp `t_0` (64 bits) store hoy.
- First sample er delta `d_1 = t_1 - t_0` (14 bits) store hoy.
- Protiti next sample `n >= 2` er jonno: `D = (t_n - t_{n-1}) - (t_{n-1} - t_{n-2})`.

Gorilla variable-length bit encoding for `D`:

| Delta-of-Delta `D` Range | Control Prefix | Value Bits | Total Bits Used |
|---|---|---|---|
| `D == 0` | `0` | 0 | **1 bit** |
| `[-63, 64]` | `10` | 7 | **9 bits** |
| `[-255, 256]` | `110` | 9 | **12 bits** |
| `[-2047, 2048]` | `1110` | 12 | **16 bits** |
| Outside `[-2047, 2048]` | `1111` | 32 (or 64) | **36–68 bits** |

**Concrete Walkthrough (60-second scrape interval):**

| Sample | Timestamp (s) | Delta (`t_n - t_{n-1}`) | Delta-of-Delta `D` | Encoded Bits | Bit Count |
|---|---|---|---|---|---|
| `t0` | `1700000000` | — | — | 64-bit base | 64 bits |
| `t1` | `1700000060` | `60` | — | 14-bit delta | 14 bits |
| `t2` | `1700000120` | `60` | `0` | `0` | **1 bit** |
| `t3` | `1700000181` | `61` | `+1` | `10` + `0000001` | **9 bits** |
| `t4` | `1700000240` | `59` | `-2` | `10` + `1111110` | **9 bits** |
| `t5` | `1700000300` | `60` | `+1` | `10` + `0000001` | **9 bits** |
| `t6` | `1700000360` | `60` | `0` | `0` | **1 bit** |

Facebook er production dataset e **96% timestamps matro 1 bit** e encode hoyeche!

#### Step 2: Floating-Point Value Compression (XOR Encoding)

IEEE-754 64-bit float (`1 sign bit + 11 exponent bits + 52 mantissa bits`) e duita kachakachi number (jemn `24.0` ar `24.5`, ba CPU `41.2%` ar `41.3%`) er sign, exponent, ar leading mantissa bits exact same thake. Tader bitwise **XOR** korle samne ar pichone onek `0` bit ashe, ar majhkhane shudhu koyekta meaningful non-zero bit thake.

Algorithm steps:
1. First value `v_0` full 64 bits e likho.
2. Protiti next value `v_n` er jonno `xorVal = bits(v_n) XOR bits(v_{n-1})` ber koro.
3. **Case A (`xorVal == 0`):** Value exact same! Shudhu ekta `0` bit likho (**1 bit total** — Prometheus production metrics e ~51% consecutive values identical!).
4. **Case B (`xorVal != 0`):** Age ekta `1` bit likho, tarpor check koro:
   - **Sub-case B1 (Fits in previous window):** Jodi `xorVal` er leading zeros >= previous leading zeros AND trailing zeros >= previous trailing zeros, tahole control bit `0` likhe shudhu previous window er center meaningful bits likho (header overhead zero!).
   - **Sub-case B2 (New window):** Control bit `1` likho, tarpor **5 bits** e leading zeros count (capped at 31), **6 bits** e meaningful bits length, ar tarpor meaningful bits gulo likho.

```mermaid
flowchart LR
  IN["Incoming Sample (t_n, v_n)"] --> TS["Timestamp: Compute D = d_n - d_prev"]
  IN --> VAL["Value: Compute X = bits(v_n) XOR bits(v_prev)"]
  TS --> TS0{"D == 0 ?"}
  TS0 -- "Yes" --> B1["Emit 1 bit: 0"]
  TS0 -- "No" --> B2["Emit bucket prefix + offset bits (9-36 bits)"]
  VAL --> V0{"X == 0 ?"}
  V0 -- "Yes" --> VB1["Emit 1 bit: 0"]
  V0 -- "No" --> VW{"Fits prev XOR window?"}
  VW -- "Yes" --> VB2["Emit 10 + center meaningful bits"]
  VW -- "No" --> VB3["Emit 11 + 5b lead + 6b len + meaningful bits"]
```

Integer columns (counters, status codes) er jonno engines **Delta + ZigZag + Simple-8b** ba **Run-Length Encoding (RLE)** use kore, ar repeated string tags er jonno **Dictionary Encoding** (string ke integer ID te map kora).

### 3.5 Downsampling & Retention Policies

High-resolution raw data (1s–10s) bochor er por bochor rakha financially suicidal ar query-wise slow. Ekta realistic capacity calculation dekhun:

- Ingestion: 50,000 samples/sec = 4.32B samples/day.
- Compressed at ~2 bytes/sample (including index/metadata) = **~8.6 GB/day** -> **~3.1 TB/year** raw.
- Multi-tier retention + downsampling apply korle:
  - **Tier 1 (Raw 10s resolution):** Keep **14 days** = `14 × 8.6 GB = 120 GB` (fast SSD).
  - **Tier 2 (1-minute rollup, 6x fewer points):** Keep **90 days** = `90 × 1.43 GB ≈ 129 GB` (SSD).
  - **Tier 3 (1-hour rollup, 360x fewer points):** Keep **3 years** = `1095 × 24 MB ≈ 26 GB` (SSD/S3).
  - **Total active storage:** **~275 GB** instead of 9.3 TB (for 3 years) — **97% storage reduction!**

**The Math Trap in Downsampling (Why `AVG` of `AVG` Is Wrong):**
Dhorun 1-minute bucket A te 10 ta sample er average `100ms`, ar bucket B te 1,000 ta sample er average `10ms`. Apni jodi 1-hour rollup banate `AVG(1m_avg)` koren, answer ashbe `(100 + 10) / 2 = 55ms`. Kintu true average holo `(10×100 + 1000×10) / 1010 = 10.89ms` — **5x bhul!**

Shothik downsampling schema te protiti rollup bucket e **composable aggregates** store korte hoy:
- Store `sum`, `count`, `min`, `max` -> true average later compute korun `SUM(sum) / SUM(count)`.
- Percentiles (`p95`, `p99`) er jonno scalar float average kora jay na — store **mergeable sketches** like **t-digest**, **DDSketch**, **HDR Histogram**, ba Prometheus **native/classic histogram buckets** ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)).

### 3.6 High-Cardinality Problems

TSDB production outages er #1 reason holo **High Cardinality**.

**Cardinality** mane total unique time series count — ortath protiti indexed tag/label er unique values er Cartesian product:

```text
Total Series = count(metric_name) × count(label_1) × count(label_2) × ... × count(label_k)
```

Ekta concrete example dekhun:

- **Safe cardinality:** `http_request_duration_seconds` with `service` (20) × `method` (4) × `status_class` (5) × `region` (3) = **1,200 series**. Prometheus memory usage: ~5 MB.
- **Cardinality explosion:** Ekjon developer debug korte giye `user_id` (500,000 active users) ba `request_id` (unbounded UUID) label add korlo!
  - `1,200 × 500,000 = 600,000,000 series`!
  - Prometheus e protiti active series Head Block + postings list e roughly **3 KB – 8 KB RAM** ney.
  - Even 10 million active series = **30 GB – 80 GB RAM** -> Prometheus container minute er bhitore **OOMKilled**, alerting blind hoye jay!

**The Hidden Killer — Series Churn:**
Dhorun apnar cluster e concurrent pod matro 500 ta (`pod` label cardinality = 500). Kintu apni din e 20 bar deploy den, ba ekta service CrashLoopBackOff e pore ghontay 200 notun pod name generate kore. Ekta 24-hour query window te `500 + (200 × 24) = 5,300` series index e jome thake. Large Kubernetes cluster e (5,000 pods, frequent autoscaling) **series churn** active series count ke 10x–50x inflate kore dey — compaction freeze hoy ar PromQL regex query (`{pod=~"checkout-.*"}`) 30s timeout khay.

**How to Control Cardinality in Production:**
1. **Strict Label Budget:** Metric label e shudhu **bounded, low-cardinality enums** rakhun (`service`, `env`, `region`, `http_route_template`, `status_class`). Kokhono `user_id`, `order_id`, `email`, `ip_address`, `trace_id`, ba unnormalized URL (`/api/users/849201`) label e diben na.
2. **Route Normalization:** HTTP middleware e URL template normalize korun (`/api/users/:id` instead of `/api/users/849201`).
3. **Use the Right Pillar:** High-cardinality per-request debugging data metrics e na rekhe **structured logs** ([Logging at Scale](/track-13-observability/02-logging)) ba **distributed traces** ([Distributed Tracing](/track-13-observability/04-distributed-tracing)) e pathan.
4. **Hard Ingestion Guardrails:** Prometheus e `sample_limit`, `label_limit`, ar `metric_relabel_configs` diye bad labels ingest howar agei drop korun.
5. **Switch Storage Architecture if High Cardinality Is the Core Requirement:** Jodi business requirement-i hoy "query telemetry across 50M distinct IoT devices or users", tahole inverted-index TSDB (Prometheus / InfluxDB v2) chhere **InfluxDB 3.0 (Parquet)**, **ClickHouse** ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)), ba **TimescaleDB** (with properly tuned B-Tree + `segmentby`) use korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 TimescaleDB Hypertable: Compression, Continuous Aggregates & Retention (PostgreSQL 16)

Ei production SQL setup ta ekta IoT fleet er raw telemetry ingest kore, 7 din por columnar Gorilla compression chalay, 1-hour composable rollup incrementally maintain kore, ar 30 din por O(1) chunk drop diye raw data clean kore.

```sql
-- Requires TimescaleDB extension installed on PostgreSQL 16+
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- 1. Create base telemetry table (composite PK includes the time partitioning column)
CREATE TABLE sensor_telemetry (
    time          TIMESTAMPTZ      NOT NULL,
    device_id     TEXT             NOT NULL,
    region        TEXT             NOT NULL,
    temperature_c DOUBLE PRECISION NOT NULL,
    battery_pct   SMALLINT         NOT NULL CHECK (battery_pct BETWEEN 0 AND 100),
    PRIMARY KEY (device_id, time)
);

-- Convert into a hypertable with 1-day chunks (keeps active chunk index inside RAM)
SELECT create_hypertable(
    relation            => 'sensor_telemetry',
    time_column_name    => 'time',
    chunk_time_interval => INTERVAL '1 day'
);

-- Secondary index for region-wide dashboards over recent windows
CREATE INDEX idx_sensor_region_time ON sensor_telemetry (region, time DESC);

-- 2. Configure native columnar compression (segment by entity, order by time DESC)
ALTER TABLE sensor_telemetry SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'device_id',
    timescaledb.compress_orderby   = 'time DESC'
);

-- Automatically compress chunks older than 7 days (typically 90-95% disk savings)
SELECT add_compression_policy('sensor_telemetry', INTERVAL '7 days');

-- 3. Create a Continuous Aggregate (1-hour downsampling with composable sum/count)
CREATE MATERIALIZED VIEW sensor_telemetry_hourly
WITH (timescaledb.continuous) AS
SELECT
    time_bucket(INTERVAL '1 hour', time) AS bucket,
    device_id,
    region,
    COUNT(*)                             AS sample_count,
    SUM(temperature_c)                   AS temp_sum,
    MIN(temperature_c)                   AS temp_min,
    MAX(temperature_c)                   AS temp_max,
    MIN(battery_pct)                     AS battery_min
FROM sensor_telemetry
GROUP BY bucket, device_id, region
WITH NO DATA;

-- Refresh hourly rollups every 30 minutes, tolerating up to 3 hours of late-arriving data
SELECT add_continuous_aggregate_policy(
    'sensor_telemetry_hourly',
    start_offset      => INTERVAL '3 hours',
    end_offset        => INTERVAL '10 minutes',
    schedule_interval => INTERVAL '30 minutes'
);

-- 4. Automated O(1) retention: drop raw chunks after 30 days, keep hourly rollups 2 years
SELECT add_retention_policy('sensor_telemetry', INTERVAL '30 days');
SELECT add_retention_policy('sensor_telemetry_hourly', INTERVAL '730 days');

-- Example query: compute exact daily average across devices using composable sum/count
SELECT
    time_bucket(INTERVAL '1 day', bucket) AS day,
    region,
    ROUND((SUM(temp_sum) / NULLIF(SUM(sample_count), 0))::numeric, 2) AS exact_avg_temp_c,
    MAX(temp_max) AS peak_temp_c
FROM sensor_telemetry_hourly
WHERE bucket >= NOW() - INTERVAL '90 days'
GROUP BY day, region
ORDER BY day DESC, region;
```

Ekhane 3 ta production detail khub important: (1) `PRIMARY KEY (device_id, time)` e `time` column thaka mandatory, nahole TimescaleDB globally unique index enforce korte pare na. (2) Continuous aggregate e amra `AVG(temperature_c)` store na kore `SUM` ar `COUNT` store korechi, jate daily/weekly rollup e exact weighted average ber kora jay. (3) `add_retention_policy` raw chunks 30 din e drop kore dey, kintu `sensor_telemetry_hourly` continuous aggregate er materialized chunks untouched thake 2 bochor porjonto!

### 4.2 Gorilla Delta-of-Delta & Float64 XOR Compressor (Go 1.22+)

TSDB compression black-box mone hote pare — nicher compact, runnable Go code ta Facebook Gorilla paper er core bit-level compression (`delta-of-delta` for timestamps + `XOR` for IEEE-754 floats) implement kore dekhaiche kivabe 16 bytes/sample prai 1.5 bytes/sample e neme ashe.

```go
// gorilla_compress.go — Minimal Gorilla timestamp (delta-of-delta) + float64 XOR encoder.
// Run: go run gorilla_compress.go
package main

import (
	"errors"
	"fmt"
	"math"
	"math/bits"
)

const (
	uncompressedSampleBytes = 16 // 8-byte int64 timestamp + 8-byte float64 value
	maxLeadingZerosBits     = 31 // 5-bit field caps leading zeros at 31
)

// bitWriter packs arbitrary bit lengths sequentially into a byte slice.
type bitWriter struct {
	buf    []byte
	curr   byte
	bitPos uint8 // number of bits currently filled in curr (0..7)
}

func (bw *bitWriter) writeBit(bit uint64) {
	bw.curr = (bw.curr << 1) | byte(bit&1)
	bw.bitPos++
	if bw.bitPos == 8 {
		bw.buf = append(bw.buf, bw.curr)
		bw.curr = 0
		bw.bitPos = 0
	}
}

func (bw *bitWriter) writeBits(val uint64, count uint8) {
	for i := int(count) - 1; i >= 0; i-- {
		bw.writeBit((val >> uint(i)) & 1)
	}
}

func (bw *bitWriter) totalBits() int {
	return len(bw.buf)*8 + int(bw.bitPos)
}

// GorillaEncoder compresses a single monotonic time series chunk.
type GorillaEncoder struct {
	bw           bitWriter
	count        int
	prevTs       int64
	prevDelta    int64
	prevValBits  uint64
	prevLeading  uint8
	prevTrailing uint8
}

func (e *GorillaEncoder) Append(ts int64, val float64) error {
	valBits := math.Float64bits(val)

	// First sample: store raw 64-bit timestamp and 64-bit float value.
	if e.count == 0 {
		e.bw.writeBits(uint64(ts), 64)
		e.bw.writeBits(valBits, 64)
		e.prevTs = ts
		e.prevValBits = valBits
		e.prevLeading = math.MaxUint8 // sentinel: no prior XOR window
		e.count++
		return nil
	}

	if ts < e.prevTs {
		return errors.New("out-of-order timestamp rejected by monotonic Gorilla chunk")
	}

	delta := ts - e.prevTs
	if e.count == 1 {
		// Second sample: store initial delta in 14 bits (supports intervals up to ~4.5h in seconds).
		e.bw.writeBits(uint64(delta), 14)
	} else {
		// Subsequent samples: Gorilla delta-of-delta bucketing.
		dod := delta - e.prevDelta
		switch {
		case dod == 0:
			e.bw.writeBit(0) // 1 bit total
		case dod >= -63 && dod <= 64:
			e.bw.writeBits(0b10, 2)
			e.bw.writeBits(uint64(dod)&0x7F, 7) // 9 bits total
		case dod >= -255 && dod <= 256:
			e.bw.writeBits(0b110, 3)
			e.bw.writeBits(uint64(dod)&0x1FF, 9) // 12 bits total
		case dod >= -2047 && dod <= 2048:
			e.bw.writeBits(0b1110, 4)
			e.bw.writeBits(uint64(dod)&0xFFF, 12) // 16 bits total
		default:
			e.bw.writeBits(0b1111, 4)
			e.bw.writeBits(uint64(dod), 32) // 36 bits total
		}
	}
	e.prevDelta = delta
	e.prevTs = ts

	// Float64 XOR compression.
	xorVal := valBits ^ e.prevValBits
	if xorVal == 0 {
		e.bw.writeBit(0) // Identical value: 1 bit total
	} else {
		e.bw.writeBit(1)
		leading := uint8(bits.LeadingZeros64(xorVal))
		if leading > maxLeadingZerosBits {
			leading = maxLeadingZerosBits
		}
		trailing := uint8(bits.TrailingZeros64(xorVal))

		// Reuse previous XOR window if meaningful bits fit inside it.
		if e.prevLeading != math.MaxUint8 && leading >= e.prevLeading && trailing >= e.prevTrailing {
			e.bw.writeBit(0)
			meaningfulLen := 64 - e.prevLeading - e.prevTrailing
			e.bw.writeBits(xorVal>>e.prevTrailing, meaningfulLen)
		} else {
			e.bw.writeBit(1)
			meaningfulLen := 64 - leading - trailing
			e.bw.writeBits(uint64(leading), 5)
			e.bw.writeBits(uint64(meaningfulLen-1), 6) // 1..64 mapped to 0..63
			e.bw.writeBits(xorVal>>trailing, meaningfulLen)
			e.prevLeading = leading
			e.prevTrailing = trailing
		}
	}
	e.prevValBits = valBits
	e.count++
	return nil
}

func main() {
	enc := &GorillaEncoder{}
	baseTs := int64(1734604800)

	// Simulate 120 samples (2 hours at 60s interval) of realistic server CPU telemetry.
	values := []float64{42.5, 42.5, 42.75, 42.75, 43.0, 42.75, 42.5, 42.5}
	for i := 0; i < 120; i++ {
		jitter := int64(0)
		if i%17 == 0 && i > 0 {
			jitter = 1 // occasional 1-second scrape jitter
		}
		ts := baseTs + int64(i)*60 + jitter
		if err := enc.Append(ts, values[i%len(values)]); err != nil {
			panic(err)
		}
	}

	rawBytes := enc.count * uncompressedSampleBytes
	compressedBytes := float64(enc.bw.totalBits()) / 8.0
	fmt.Printf("Samples: %d | Raw: %d B | Compressed: %.1f B (%.2f B/sample, %.1fx ratio)\n",
		enc.count, rawBytes, compressedBytes, compressedBytes/float64(enc.count), float64(rawBytes)/compressedBytes)
}
```

Ei example ta chalale dekha jabe 120 ta sample (raw **1,920 bytes**) compress hoye matro **~120–180 bytes** (~1.1–1.5 bytes/sample, **10x–15x compression**) hoye gese! Lokkho korun: out-of-order timestamp (`ts < e.prevTs`) dile encoder reject kore — ei jonnoi production TSDB te out-of-order writes expensive, karon chunk rewrite ba separate out-of-order buffer lage.

### 4.3 Prometheus Cardinality Guardrails & Downsampling Recording Rules (YAML)

Production Prometheus cluster ke rogue developer deploy theke banchate scrape-level cardinality guardrails ar pre-aggregated recording rules mandatory.

```yaml
# prometheus.yml — Scrape config with hard cardinality guardrails
global:
  scrape_interval: 15s
  evaluation_interval: 30s

rule_files:
  - /etc/prometheus/rules/http_recording_rules.yml

scrape_configs:
  - job_name: "checkout-api"
    kubernetes_sd_configs:
      - role: pod
    # Hard safety caps: reject a noisy target rather than OOM-killing Prometheus
    sample_limit: 10000
    label_limit: 25
    label_name_length_limit: 128
    label_value_length_limit: 256

    metric_relabel_configs:
      # 1. Drop known high-cardinality labels before ingestion into the Head Block
      - action: labeldrop
        regex: "(user_id|request_id|session_token|pod_ip)"

      # 2. Collapse raw UUIDs or numeric IDs inside route labels into placeholders
      - source_labels: [route]
        regex: "/api/v1/orders/[0-9a-f-]+"
        target_label: route
        replacement: "/api/v1/orders/:id"

      # 3. Drop debug/go-runtime metrics that are never queried in dashboards
      - source_labels: [__name__]
        regex: "go_gc_pauses_.*|debug_.*"
        action: drop
```

```yaml
# http_recording_rules.yml — Pre-aggregate high-cardinality pod metrics into service rollups
groups:
  - name: http_service_rollups
    interval: 1m
    rules:
      # Roll up per-pod counters into service+route level rates (drops pod/instance labels)
      - record: job:http_requests:rate5m
        expr: sum by (job, route, status_class) (rate(http_requests_total[5m]))

      # Pre-compute error ratio for fast SLO dashboards and alerting
      - record: job:http_error_ratio:rate5m
        expr: |
          sum by (job) (rate(http_requests_total{status_class="5xx"}[5m]))
          /
          clamp_min(sum by (job) (rate(http_requests_total[5m])), 1)

      # Preserve histogram buckets at service level so p95/p99 remain accurate
      - record: job_le:http_request_duration_seconds_bucket:rate5m
        expr: sum by (job, route, le) (rate(http_request_duration_seconds_bucket[5m]))
```

Ekhane `sample_limit: 10000` ekta circuit breaker hisebe kaaj kore: ekta misbehaving pod jodi bhule `user_id` diye 50,000 series expose kore, tahole shudhu oi pod er scrape fail hobe (alert trigger hobe), kintu puro company er observability cluster OOMKill howa theke beche jabe. Ar `http_recording_rules.yml` pod-level cardinality drop kore service-level pre-computed series banay, jate Grafana dashboards 20ms e load hoy ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).

## 5. System Designer's Trade-offs

Protiti time-series workload er jonno ek-i TSDB best na. Storage engine, query language, relational join need, ar cardinality profile dekhe choice korte hoy:

| Database / Engine | Data Model & Query Language | Storage Architecture | Cardinality Tolerance | Compression Ratio | Best Fit |
|---|---|---|---|---|---|
| **TimescaleDB** | Relational tables + hypertables, full **PostgreSQL SQL** | Row chunks (hot) -> Columnar compressed segments (warm) | High (B-Tree + chunking, no RAM inverted index) | 10x–20x (90–95%) | IoT, fintech, billing, apps needing SQL JOINs & ACID with metadata |
| **Prometheus TSDB (+ Thanos / Mimir)** | Metric + sorted labels, **PromQL** | WAL + 2h Head Block + Inverted Index + Immutable Blocks (S3 via Thanos/Mimir) | Low–Medium (1M–5M active series/node; churn sensitive) | ~10x–12x (~1.4 B/sample) | Kubernetes, microservices infrastructure metrics & SLO alerting |
| **InfluxDB 3.0 (IOx)** | Measurements, tags, fields; **SQL + InfluxQL** | Rust + Apache Arrow (RAM) + DataFusion + **Parquet on S3** | Very High / Virtually Unbounded (no series index) | 10x–20x (Parquet + Dict + RLE) | High-cardinality telemetry, unified metrics + events + traces |
| **VictoriaMetrics** | Prometheus-compatible labels, **MetricsQL** | LSM-style MergeTree + optimized inverted index | Medium–High (2x–5x lower RAM than Prometheus) | 12x–25x (often < 1 B/sample) | Drop-in high-efficiency Prometheus replacement at lower hardware cost |
| **ClickHouse** | Wide columnar tables, **SQL** | MergeTree sorted columnar parts on disk/S3 ([Columnar OLAP](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)) | Extremely High (billions of distinct keys) | 10x–30x (ZSTD + Gorilla/Delta codecs) | High-cardinality analytics, ad-tech, log/event/trace warehouses |
| **Plain PostgreSQL (Partitioned)** | Relational tables, **SQL** | Manual/pg_partman B-Tree partitions | High | 1x–3x (no native Gorilla/columnar) | Small scale (< 5k writes/sec, < 500 GB) where zero new infra is preferred |

### When to use a Time-Series Database

- Apnar data inherently **timestamp-indexed** ar write volume sustained **10,000+ points/sec** ba daily billions of rows.
- Queries mostly **time-range aggregations**, rolling windows, rate calculations, gap-filling, ar downsampling.
- Data er clear **aging lifecycle** ache (hot recent high-res, cold compressed/downsampled, automatic retention drop).
- Storage cost matter kore — 10x–20x lossless compression direct cloud bill 80%+ komiye dey.

### When NOT to use a Time-Series Database

- **Transactional OLTP workloads:** Frequent random `UPDATE` / `DELETE` by primary key, complex multi-table foreign-key transactions (use PostgreSQL or MySQL).
- **Low-volume append logs:** Protidin matro 1 million rows (~12 writes/sec) hole ekta plain partitioned PostgreSQL table enough — alada TSDB cluster operate korar operational overhead justify hoy na.
- **Full-text search or unstructured documents:** Log body search ba product catalog filtering er jonno [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) ba [Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb) use korun.
- **Unbounded high-cardinality event analytics with ad-hoc GROUP BY:** User funnel analysis ba clickstream analytics er jonno Prometheus/InfluxDB v2 bhalo na — [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) (ClickHouse / BigQuery) use korun.

### Pros

- **Massive write throughput:** Sequential WAL + in-memory buffering + time partitioning diye single node ei 100k–1M+ samples/sec ingest kora jay.
- **Extreme storage efficiency:** Delta-of-delta + Gorilla XOR + columnar encoding storage footprint 10x–20x komay.
- **Zero-pain data lifecycle:** Automated downsampling, S3 tiering, ar O(1) chunk/block drop (no VACUUM or tombstone storms).
- **Purpose-built time analytics:** Native `time_bucket`, `rate()`, `irate()`, `LOCF` (last observation carried forward), linear interpolation, ar anomaly detection functions.

### Cons

- **High-cardinality fragility (inverted-index TSDBs):** Ekta bhul tag (`user_id`, `request_id`) puro monitoring cluster OOMKill kore dite pare.
- **Painful updates & backfills:** Compressed immutable blocks/chunks e historical row modify ba out-of-order backfill kora expensive (decompression -> merge -> recompression).
- **Limited relational joins (non-SQL TSDBs):** Prometheus ba InfluxDB v2 te user/billing metadata er shathe join kora jay na — application layer e stitch korte hoy.
- **Clock skew sensitivity:** Client device er clock bhul thakle (future timestamps ba hours-old timestamps) chunk routing ar compression efficiency noshto hoy ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).

### Alternatives

- **PostgreSQL + `pg_partman`:** Native declarative range partitioning by day/week without installing TimescaleDB — good up to moderate scale, kintu columnar Gorilla compression ar continuous aggregates paben na.
- **Apache Cassandra / ScyllaDB:** Wide-column store with time-bucketed partition keys `(device_id, day)` and clustering key `ts DESC` ([Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)) — linear multi-region write scale, kintu weaker ad-hoc aggregation ar lower numeric compression than specialized TSDBs.
- **ClickHouse / Apache Druid:** Real-time OLAP columnar stores — stronger than traditional TSDBs for billions of high-cardinality events and ad-hoc slice-and-dice analytics.
- **Stream Processing + S3 Parquet:** Kafka -> Flink windowed rollups ([Stream Processing](/track-08-async-messaging-streaming/08-stream-processing)) -> Iceberg/Parquet on S3 for pure batch/analytical historical telemetry.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Cardinality Explosion from Unbounded Labels.**
  *Symptom:* Prometheus ba InfluxDB RAM usage linear bhabe barte barte OOMKill hoy; scraping gaps toiri hoy; dashboards `504 Gateway Timeout` dey.
  *Root cause:* Developer metric label e `user_id`, `email`, `trace_id`, ba raw URL path (`/orders/982341`) add koreche, jar fole active series 50k theke 10M+ e jump koreche.
  *Fix:* Code review + CI linter e metric label allowlist enforce korun; URL routes normalize korun; Prometheus e `sample_limit` ar `metric_relabel_configs` (`labeldrop`) configure korun. High-cardinality per-request context logs/traces e pathan.

- **Oversized Hypertable Chunks Triggering the B-Tree I/O Cliff.**
  *Symptom:* TimescaleDB prothom 2 shoptaho 50,000 rows/sec ingest korlo, tarpor hothat disk IOPS 100% ar insert latency 5ms theke 800ms e uthe gelo.
  *Root cause:* `chunk_time_interval` default 7 days rakha hoyeche, kintu high write volume e ekta 7-day chunk + tar index size 64 GB RAM er server e 40 GB cross kore disk e swap korche.
  *Fix:* `chunk_time_interval` chhoto korun (e.g., `INTERVAL '1 day'` ba `'6 hours'`) jate active chunk + indexes total RAM er **<= 25%** er bhitore thake.

- **Out-of-Order & Backfilled Writes Shattering Compression.**
  *Symptom:* Storage size expected er 3x beshi, CPU persistently high, ar compressed chunk e insert latency erratic.
  *Root cause:* Offline IoT devices 10 din por reconnect kore purono timestamp er data dump korche, ba client clocks skewed — jar fole already-compressed immutable chunks bar bar decompress-merge-recompress hocche (ba Prometheus out-of-order window reject korche).
  *Fix:* Compression policy delay baran (e.g., compress after 14 days instead of 2 days if devices stay offline up to 10 days), server-side ingestion timestamp validate/clamp korun, ar large historical backfills batch kore dedicated maintenance window e run korun.

- **Averaging Averages & Corrupted Percentiles in Rollups.**
  *Symptom:* 1-year executive SLA dashboard e reported average latency 180ms dekhay, jekhane raw data check korle actual average 45ms; p99 rollup completely meaningless.
  *Root cause:* Downsampling job `AVG(avg_1m)` ar `AVG(p99_1m)` compute koreche — unequal traffic volume across minutes weight bias toiri kore, ar percentiles mathematically non-additive.
  *Fix:* Rollup tables e `sum` + `count` + `min` + `max` store korun (`SUM(sum) / SUM(count)` for exact mean), ar percentiles er jonno histogram buckets ba mergeable sketches (t-digest / DDSketch) store korun.

- **Row-by-Row `DELETE` Instead of Chunk/Block Retention Drops.**
  *Symptom:* Disk usage 90% e atke thake even after deleting old data; database CPU autovacuum e 100% busy; query p99 latency 10x spike kore.
  *Root cause:* Cron job `DELETE FROM metrics WHERE time < NOW() - INTERVAL '30 days'` chalacche instead of time-partition drop.
  *Fix:* Always use native partition-level expiration (`add_retention_policy` / `drop_chunks()` in TimescaleDB, block retention in Prometheus/Thanos, shard-group TTL in InfluxDB) for O(1) metadata-only deletion.

- **Unbounded High-Resolution Dashboard Queries.**
  *Symptom:* Ekjon user Grafana date picker e "Last 1 Year" select korlo ar puro TSDB cluster CPU 100% hoye alert evaluation fail korlo.
  *Root cause:* Dashboard query raw 10-second table/series ke 365 days er jonno scan korche (~3.1M points per series × 500 series = 1.5B points) without routing to downsampled rollups.
  *Fix:* Query timeouts (`statement_timeout` / `--query.timeout`), max-samples limits (`--query.max-samples`), ar automatic rollup routing (TimescaleDB hierarchical continuous aggregates ba Thanos downsampled 5m/1h blocks) enforce korun.

### 1-Minute Cheat Sheet

- **Workload signature:** Append-mostly, monotonically increasing timestamps, massive write-to-read ratio, windowed aggregations, ar time-based data aging.
- **Why plain RDBMS fails:** B-Tree index RAM cross korle random I/O cliff, ~100+ B/row storage overhead, ar `DELETE` vacuum storms.
- **TimescaleDB:** PostgreSQL extension; **Hypertables** automatically partition into time **chunks** (keep active chunk + indexes `<= 25%` RAM), compress older chunks into columnar segments (90–95% savings), ar O(1) `drop_chunks()`.
- **Prometheus TSDB:** WAL + 2h in-memory **Head Block** + **Inverted Label Index** -> immutable on-disk blocks -> background compaction -> Thanos/Mimir for S3 long-term scaling.
- **InfluxDB evolution:** v1/v2 used LSM-based **TSM + TSI** (cardinality-limited); **InfluxDB 3.0 (IOx)** uses Rust + **Apache Arrow + DataFusion + Parquet on S3** for near-unlimited cardinality.
- **Gorilla compression:** Timestamps use **Delta-of-Delta** (1 bit when interval is steady); float64 values use **XOR** (1 bit when value is unchanged) -> achieves **~1.37 bytes/sample** (~12x lossless compression).
- **Downsampling rule:** Never average averages or average percentiles — store composable `sum`, `count`, `min`, `max`, and mergeable histogram/t-digest sketches.
- **Retention rule:** Never row-by-row `DELETE` old time-series data — always drop whole time chunks/blocks in O(1).
- **Cardinality rule:** `Total Series = product of unique label values`; never put unbounded IDs (`user_id`, `trace_id`, raw URLs) in metric labels; enforce `sample_limit` and relabeling guardrails.
- **Engine selection shortcut:** Need SQL JOINs + ACID -> **TimescaleDB**; K8s/infra metrics + PromQL -> **Prometheus / VictoriaMetrics (+ Mimir/Thanos)**; Extreme cardinality + analytical slice-and-dice -> **InfluxDB 3.0 / ClickHouse**.
