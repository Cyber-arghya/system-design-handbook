---
title: "Batch Processing & Data Pipelines"
description: "Design scalable batch pipelines with MapReduce, Spark, ETL vs ELT, Airflow orchestration, idempotent writes, data quality gates, and backfills."
---

# Batch Processing & Data Pipelines

> Ei module e apni shikhben kivabe terabytes of raw data reliably, cheaply, ar idempotently process korte hoy — MapReduce theke Apache Spark, ETL vs ELT, Airflow orchestration, data quality gates, ar historical backfills shob ek sathe.

**Prerequisites:** [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) · [Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3) · [Columnar & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e protidin 500 million clickstream events ar 15 million order rows generate hoy — roughly 250 GB compressed data daily. Finance team chay protidin shokal 7 tay accurate merchant payout report, growth team chay 30-day cohort retention metrics, ar ML team chay updated user-feature tables recommendation model train korar jonno.

Jodi apni ei heavy analytical queries gulo direct apnar primary OLTP PostgreSQL database e chalan, ki hobe? Ekta 30-day `GROUP BY` scan shared buffer pool flush kore dibe, disk IOPS 100% e hit korbe, ar live customer checkout er p99 latency 45ms theke 4.2s e jump korbe. Ar jodi ekta single Node.js ba Python script likhe 250 GB CSV process korte jan, server memory exhaust hoye OOM crash korbe.

**Simple analogy:** Ekta busy restaurant er kotha bhabun. Live customer order serve kora holo OLTP ar real-time streaming — ekta ekta dish hot serve korte hoy low latency te. Kintu ratre dokan bondho howar por manager jokhon puro diner invoice, stock wastage, ar supplier ledger reconcile kore, tokhon she ektaekta item niye douray na; she shob receipts ek sathe pile kore, category onujayi sort kore, ar ekbare bulk calculation kore. Batch processing thik ei kajtai kore — bounded dataset er upor high-throughput, cost-efficient bulk computation.

Proper batch pipeline architecture na thakle production e charta major problem dekha dey:
- **Silent data corruption:** Network blip e ekta job 70% complete hoye fail korlo; naive retry chalale oi 70% rows abar insert hoye revenue double-count hoye jay.
- **Fragile cron spaghetti:** 40 ta ad-hoc cron script raat 2 tay ek sathe chole — ekta upstream script 15 minute delay korle downstream 10 ta job half-baked data diye dashboard update kore dey.
- **Unreproducible history:** Tax calculation er bug dhora porlo 3 mash por; apnar pipeline jodi raw history preserve na kore ar backfill support na kore, tahole purono 90 diner data fix kora nightmare hoye daray.
- **Runaway cloud bills:** Unpartitioned full-table scans protidin terabytes data reread kore unnecessary compute bill baray.

Real-world systems e batch pipelines everywhere thake: Stripe er nightly settlement ledger, Uber er driver payout reconciliation, Netflix er ML feature generation, Google er web-index builds, ar large-scale reporting systems jemon [Ad Click Aggregator](/track-15-case-studies/14-ad-click-aggregator).

## 2. Architecture & Visual Diagram

Modern production batch architecture storage ar compute ke completely decouple kore. Raw data immutable object storage e land kore, workflow orchestrator dependency order maintain kore distributed compute trigger kore, ar data quality gate verify korar por e sudhu clean data production tables e publish hoy.

```mermaid
flowchart LR
    subgraph Sources["Upstream Data Sources"]
        OLTP["OLTP DB (CDC Snapshots)"]
        Kafka["Event Bus (Kafka Topics)"]
        ExtAPI["Partner APIs (Billing/Ads)"]
    end

    subgraph Storage["Data Lakehouse Storage (S3 + Iceberg)"]
        Bronze["Bronze Layer (Immutable Raw Parquet)"]
        Staging["Staging Partition (Unpublished)"]
        Gold["Gold Layer (Curated Analytics Tables)"]
        Quarantine["Quarantine Bucket (Failed Audit)"]
    end

    subgraph Control["Orchestration & Compute"]
        Airflow["Apache Airflow (Scheduler & DAGs)"]
        Spark["Apache Spark Cluster (Silver/Gold Jobs)"]
        Warehouse["OLAP Warehouse (ELT SQL Engine)"]
        WAP["Data Quality Gate (WAP Audit)"]
    end

    subgraph Consumers["Downstream Consumers"]
        BI["BI Dashboards & Finance"]
        ML["ML Feature Store & Training"]
        ReverseETL["Billing & CRM Sync"]
    end

    OLTP --> Bronze
    Kafka --> Bronze
    ExtAPI --> Bronze

    Airflow --> Spark
    Airflow --> Warehouse
    Airflow --> WAP

    Bronze --> Spark
    Spark --> Staging
    Staging --> WAP
    WAP -->|"Audit Pass (Atomic Swap)"| Gold
    WAP -->|"Audit Fail (Circuit Break)"| Quarantine

    Gold --> Warehouse
    Warehouse --> BI
    Gold --> ML
    Gold --> ReverseETL
```

**Diagram Walkthrough:**
1. **Ingestion to Bronze:** CDC streams ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)), Kafka consumers, ar external API extractors raw records ke append-only Parquet files hishebe **Bronze Layer** e dump kore — kono destructive transformation charai.
2. **Orchestrated Compute:** **Apache Airflow** schedule ar upstream readiness check kore **Apache Spark** ba **OLAP Warehouse** compute jobs trigger kore, protita run ke exact date partition (`logical_date`) pass kore.
3. **Write-Audit-Publish (WAP):** Compute job direct Gold tables touch kore na. Age **Staging Partition** e lekhe, tarpor **Data Quality Gate** schema, null rate, uniqueness, ar row-count anomaly check kore.
4. **Atomic Publish or Circuit Break:** Shob assertion pass korle atomic metadata swap diye partition **Gold Layer** e visible hoy. Kono check fail korle bad data **Quarantine** e jay ar alert fire hoy — BI dashboards ar billing systems corrupt data dekhei na.

## 3. Deep Dive & Working Mechanism

### 3.1 The MapReduce Model (Foundations of Distributed Batch)

2004 e Google er MapReduce paper modern big-data batch processing er blueprint toiri kore. Ajke direct Hadoop MapReduce kom use hoy, kintu tar core distributed execution primitives — split parallelism, hash-partitioned shuffles, ar deterministic task retries — aaj o Spark, Trino, ar BigQuery er bhetore cholche.

MapReduce ekta massive computation ke 5 ta step e bhag kore:

1. **Input Splits:** 1 TB input dataset ke fixed-size chunks e bhag kora hoy (typically 128 MB HDFS blocks ba S3 Parquet row groups). 1 TB mane roughly 8,000 independent splits, ja hundreds of worker nodes e parallel e process hoy.
2. **Map Phase:** Protita Mapper worker ekta split pore, filter/parse kore, ar intermediate `(key, value)` pairs emit kore. Mapper tasks completely independent — kono cross-node coordination lage na.
3. **Combiner (Optional Local Pre-Aggregation):** Network bandwidth bachanor jonno Mapper node er bhetorei ekta mini-reducer chole. Jemon word count ba daily revenue sum e 1 million local events merge hoye matro 500 aggregated keys hoye jay — network traffic 60% theke 90% porjonto kome.
4. **Shuffle & Sort:** Framework protita key er upor `hash(key) mod R` (jekhane `R` holo Reducer count) apply kore key gulo ke target Reducer nodes e pathay. Reducer side e incoming data disk-backed external merge sort diye key onujayi grouped hoy.
5. **Reduce Phase:** Protita Reducer ekta key er shob values ek sathe pay (`key -> list of values`), final aggregation run kore, ar output partition file object storage e lekhe.

**Why MapReduce hit a wall:** MapReduce fault tolerance achieve kore protita Map ar Reduce step er output disk e (HDFS with 3x replication) write kore. Ekta 10-stage pipeline ba iterative ML job e data 10 bar serialize hoye disk e lekha ar network diye replicate hoy. Ei disk I/O bottleneck er karonei in-memory DAG engines jemon Apache Spark dominate kore.

### 3.2 Apache Spark Internals: RDDs, DataFrames, DAGs & Shuffles

Apache Spark MapReduce er rigid 2-step (Map then Reduce) disk-heavy model ke replace kore ekta general-purpose in-memory **DAG (Directed Acyclic Graph)** execution engine diye.

**RDDs vs DataFrames:**
- **RDD (Resilient Distributed Dataset):** Spark er foundational abstraction — ekta immutable, partitioned collection of JVM objects. Fault tolerance er jonno intermediate data 3x replicate na kore Spark **lineage graph** mone rakhe. Kono executor node crash korle Spark sudhu lost partition ta parent lineage theke recompute kore.
- **DataFrames & Datasets:** Production e ajke 95%+ workloads DataFrames (ba Spark SQL) use kore. DataFrames schema-aware, jar karone duita massive optimization unlock hoy:
  - **Catalyst Optimizer:** Logical query plan analyze kore automatic **predicate pushdown** (Parquet file porar agei irrelevant row groups skip kora), **column pruning** (100 column er table theke sudhu 4 ta column pora), ar optimal join ordering kore.
  - **Tungsten Engine:** Heavy JVM objects ar Garbage Collection (GC) pause avoid korar jonno binary data off-heap memory te compactly store kore ar whole-stage bytecode generate kore CPU cache efficiency baray.

**Lazy Evaluation, Narrow vs Wide Transformations & Shuffles:**
Spark e transformations (`filter`, `select`, `map`, `groupBy`, `join`) **lazy** — egulo call korle kono computation hoy na, sudhu logical plan build hoy. Jokhon ekta **Action** (`write.parquet`, `count`, `collect`) call kora hoy, tokhon Driver er **DAG Scheduler** plan take **Stages** e bhag kore.

Stage boundary toiri hoy **Transformation type** onujayi:
- **Narrow Transformations (`filter`, `map`, `select`, `union`):** Child partition er data exactly ekta parent partition theke ashe. Spark multiple narrow transformations ke ekta single stage er bhetore pipeline kore in-memory run kore — zero network transfer.
- **Wide Transformations (`groupBy`, `join`, `distinct`, `repartition`):** Ekta child partition build korte multiple parent partitions theke data collect korte hoy. Ekhanei **Shuffle** trigger hoy: Stage 1 er Map tasks partitioned shuffle files local NVMe/SSD disk e write kore, ar Stage 2 er Reduce tasks HTTP/Netty diye network cross kore oi blocks fetch kore.

```mermaid
flowchart LR
    subgraph Stage1["Stage 1: Narrow Pipeline (In-Memory)"]
        P0["Parquet Split 0"] --> F0["Filter + Project"]
        P1["Parquet Split 1"] --> F1["Filter + Project"]
        P2["Parquet Split 2"] --> F2["Filter + Project"]
    end

    subgraph Shuffle["Shuffle Boundary (Disk Write + Network Exchange)"]
        SW0["Shuffle Write 0"]
        SW1["Shuffle Write 1"]
        SW2["Shuffle Write 2"]
    end

    subgraph Stage2["Stage 2: Wide Aggregation & Output"]
        R0["Reduce Partition 0 (Hash 0)"] --> W0["Write Parquet Part-0"]
        R1["Reduce Partition 1 (Hash 1)"] --> W1["Write Parquet Part-1"]
    end

    F0 --> SW0
    F1 --> SW1
    F2 --> SW2

    SW0 --> R0
    SW0 --> R1
    SW1 --> R0
    SW1 --> R1
    SW2 --> R0
    SW2 --> R1
```

**Shuffle mechanics ar Modern Spark 3.x+ AQE:**
Shuffles batch pipelines er #1 performance killer: network saturation, disk spill (executor memory full hoye gele intermediate sort buffers disk e spill kore, 5x–10x slowdown hoy), ar data skew. Spark 3.2+ er **Adaptive Query Execution (AQE)** runtime statistics dekhe execution plan dynamically rewrite kore:
1. **Coalescing Post-Shuffle Partitions:** Default `spark.sql.shuffle.partitions` holo 200. Choto job e 200 ta tiny task overhead toiri kore; AQE empty ar tiny shuffle partitions merge kore target size (e.g., 64 MB–128 MB) e niye ashe.
2. **Dynamic Broadcast Hash Join:** Join er ek side filter korar por jodi runtime e choto hoye jay (e.g., under 10 MB–100 MB), AQE costly Sort-Merge Join cancel kore oi choto table ta shob executor e broadcast kore dey — shuffle completely eliminate hoy.
3. **Skew Join Optimization:** Kono ekta key (e.g., `merchant_id = 1` ba `NULL`) jodi median partition er cheye 5x boro ar 256 MB er beshi hoy, AQE automatically oi skewed partition ke multiple sub-partitions e split kore parallel e process kore.

### 3.3 ETL vs ELT and the Medallion Lakehouse Pattern

Data pipeline design e ekta core architectural shift ghoteche **ETL** theke **ELT** te:

- **Traditional ETL (Extract → Transform → Load):** Extract korar por data ekta dedicated external cluster (Spark, Informatica, custom Go/Java service) e transform hoy, tarpor cleaned schema te OLAP warehouse e load hoy. Eita ekhono mandatory jokhon strict compliance thake — jemon raw PII (SSN, credit card tokens) analytics warehouse e dhokar agei mask ba tokenize korte hobe, othoba unstructured binary/audio/log files parse korte hobe ja SQL diye kora jay na.
- **Modern ELT (Extract → Load → Transform):** Cheap object storage ([Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3)) ar elastic columnar engines ([Columnar & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)) jemon Snowflake, BigQuery, ClickHouse, ar Databricks SQL compute ke affordable koreche. Tai raw data directly lakehouse e load hoy, ar SQL-based frameworks (dbt, Spark SQL) warehouse er bhetorei transformation chalay. Biggest advantage: business logic change korle ba bug fix korle source system abar hit na korei raw layer theke re-transform kora jay.

Most mature data teams **Medallion Architecture** follow kore:
- **Bronze (Raw):** Append-only, exact copy of source payload + ingestion timestamp + source metadata. Partitioned by ingestion date. Never mutated in place.
- **Silver (Conformed):** Deduplicated, typed, null-handled, PII-masked, ar standard UTC timestamps e converted. Engineering teams debug ar ML pipelines build korte Silver use kore.
- **Gold (Business Aggregates):** Denormalized fact/dimension tables (`daily_merchant_revenue`, `user_ltv_30d`) with strict SLAs, schema contracts, ar BI tool permissions.

### 3.4 Workflow Orchestration with Apache Airflow

Simple background tasks er jonno cron ba job queues ([Background Jobs & Distributed Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling)) bhalo kaj kore, kintu 200 ta interdependent data pipeline er jonno cron disaster. Task B jodi Task A er output er upor depend kore, ar Task A 40 minute slow hoy, cron blind bhabe Task B chaliye empty ba stale table produce korbe.

**Apache Airflow** pipelines ke code-defined **DAGs (Directed Acyclic Graphs)** hishebe orchestrate kore:
- **Scheduler:** DAG files parse kore, schedule intervals ar upstream dependencies evaluate kore, ar runnable Task Instances **Metadata DB** (PostgreSQL) te queue kore.
- **Executor & Workers:** Production e **KubernetesExecutor** (protita task ekta isolated Pod e run hoy — zero dependency conflict, auto-scaling) othoba **CeleryExecutor** (warm worker pool — low task startup latency, under 2 seconds) use hoy.
- **Triggerer & Deferrable Operators:** Purono Airflow Sensors (e.g., waiting 2 hours for an S3 file to arrive) ekta puro worker process occupy kore boshe thakto. Modern **Deferrable Operators** lightweight asyncio loop e **Triggerer** process e wait kore — ekta Triggerer pod thousands of waiting sensors handle korte pare without burning worker slots.

**The Golden Rule of `logical_date`:**
Airflow e kono daily DAG jokhon `2026-03-01` er jonno schedule hoy, sheta actually run hoy `2026-03-02 00:00 UTC` te — jokhon `2026-03-01` er shob 24 ghontar data complete hoye geche. Airflow protita task ke `data_interval_start` (`2026-03-01T00:00:00Z`) ar `data_interval_end` (`2026-03-02T00:00:00Z`) inject kore. Pipeline code e kokhonoi `NOW()` ba `CURRENT_DATE` use korben na; always `data_interval_start` parameterize korben jate 6 mash por rerun korleo exact oi diner output produce hoy.

**XComs & Control Plane Hygiene:** Airflow ekta *orchestrator*, data processing engine noy. Task gulo XCom (Cross-Communication) diye sudhu tiny metadata pass korbe (S3 path, partition date, row count — under 48 KB). Gigabytes of dataframes Airflow worker memory te load korle OOM crash ar Metadata DB bloat nishchit. Heavy compute always external Spark cluster, Kubernetes pod, ba OLAP warehouse e pushdown korte hoy.

### 3.5 Data Quality Gates & Idempotent Pipelines

Distributed batch systems e retries normal — spot instance preempt hoy, network socket reset hoy, ba operator manual rerun dey. Tai protita pipeline **idempotent** ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)) hote hobe: same partition 1 bar chalale ja output ashe, 5 bar chalaleo exact same output thakte hobe.

Tinta proven idempotent write patterns:
1. **Partition Overwrite (Delete-Write):** Target table date-partitioned (`dt = '2026-03-01'`). Pipeline single transaction e purono `dt = '2026-03-01'` rows delete kore notun rows insert kore (ba Spark/Iceberg e dynamic partition overwrite chalay). Simple, fast, ar zero duplicate risk.
2. **Deterministic Upsert (`MERGE INTO`):** Mutable entities (e.g., order status `pending -> shipped -> refunded`) er jonno natural primary key (`order_id`) er upor `MERGE` chalano hoy — existing row update hoy, new row insert hoy.
3. **Write-Audit-Publish (WAP):** Gold layer protect korar gold-standard pattern:
   - **Write:** Job output direct production table e na likhe ekta isolated staging table ba Apache Iceberg branch e lekhe.
   - **Audit:** Automated quality gate staging data verify kore:
     - *Completeness:* Zero nulls in primary/foreign keys.
     - *Uniqueness:* Primary key duplicate count equals 0.
     - *Volume anomaly:* Row count 7-day rolling median er plus/minus 25% er moddhe ache kina (silent upstream drop dhorar jonno).
     - *Domain invariants:* `gross_revenue >= 0`, `refund_amount <= order_total`, valid ISO currency codes.
     - *Freshness:* Max event timestamp expected SLA window er bhetore ache kina.
   - **Publish:** Shob check green hole atomic swap (PostgreSQL transaction / Iceberg fast-forward merge) diye production table update hoy. Ekta check red hole pipeline fail kore, staging data quarantine e thake, ar PagerDuty/Slack alert fire hoy ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).

### 3.6 Backfills & Historical Reprocessing

Production e backfills inevitable. Ekta VAT calculation bug 45 din dhore live chilo, ba product team notun `first_touch_channel` column add korlo last 1 year er jonno. Naive backfill chalale production warehouse jam hoye jay ar live morning SLAs miss hoy.

Safe backfill engineering er 5 ta rules:
1. **Pure Functional Partitioning:** Partition `D` compute korte jodi sudhu immutable Bronze partitions (e.g., `D` plus bounded lookback `D-7..D`) lage, tahole 365 diner backfill parallel e independently chalano jay.
2. **Bounded Concurrency (Pools & Queues):** Kokhonoi 365 ta historical day ek sathe trigger korben na. Airflow **Pools** (e.g., `warehouse_backfill_pool = 4 slots`) ar `max_active_runs = 4` set korun jate live daily DAGs always priority pay.
3. **Chunked Date Windows:** Large backfills (90–365 days) ke 7–14 day chunks e run korun ar protita chunk er por row-count reconciliation verify korun.
4. **Late-Arriving Data Strategy:** Mobile clients offline thakle events 48–72 hours pore arrive kore. Protidin sudhu `T-1` reprocess na kore rolling 3-day window (`T-3` to `T-1`) idempotently overwrite korun — 99.5% late arrivals automatic heal hoye jay without manual backfill.
5. **Side-Effect Isolation:** Backfill runs er shomoy external webhooks, customer emails, ar Slack summary bots disable rakhte hobe (`is_backfill = true` flag), na hole 365 ta purono invoice email customer der inbox flood kore dibe.

### 3.7 Batch vs Streaming Decision Guide

[Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) sob problem er answer noy, abar Batch o sob jaygay fit kore na. Decision ta 4 ta concrete axis e nite hoy:

- **Latency SLA:** Fraud scoring (under 200ms), dynamic surge pricing (seconds), ba real-time inventory lock er jonno **Streaming** mandatory. Daily finance reconciliation, weekly cohort analytics, monthly billing, ar ML model training er jonno **Batch** 5x–10x cheaper ar simpler.
- **Cost & Resource Utilization:** Streaming clusters 24/7 running thake peak load handle korar headroom niye. Batch clusters ephemeral — spot/preemptible instances ([Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)) spin up kore, 20 minute e full compression er sathe terabytes crunch kore, tarpor terminate hoye $0 idle cost dey.
- **Global Joins & Completeness:** 90-day user session stitching ba multi-table global ranking streaming e huge RocksDB state stores ar complex watermarks require kore. Batch e bounded snapshot er upor global sort/join trivial ar exact.
- **Reprocessing & Architecture Convergence:** Purono **Lambda Architecture** e same business logic duibar likhte hoto (Flink for speed layer + Spark for batch layer), jar fole logic drift ar double maintenance hoto. Ajker industry standard holo **Kappa** (replayable Kafka + Flink) for low-latency domains, ar **Unified Lakehouse Micro-Batch** (Spark Structured Streaming writing to Apache Iceberg every 1–5 minutes, plus scheduled batch compaction/backfills) for analytics — single codebase, both near-real-time freshness ar cheap historical reprocessing.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Idempotent ELT Pipeline with Write-Audit-Publish (PostgreSQL 16 SQL)

Ei SQL script ta dekhaiche kivabe ekta backfill-safe, idempotent daily revenue ELT pipeline build korte hoy using staging table, automated data quality gates, ar atomic partition swap inside a single transaction. Kono quality gate fail korle transaction rollback hoy — Gold table untouched thake.

```sql
-- Daily idempotent ELT job: Bronze events -> Gold daily_merchant_revenue
-- Parameterized by target_date (injected from Airflow data_interval_start)
-- Safe to rerun N times for the same date or during historical backfills.

CREATE OR REPLACE PROCEDURE publish_daily_merchant_revenue(
    p_target_date DATE,
    p_min_expected_rows INT DEFAULT 100
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_stage_rows       INT;
    v_null_key_rows    INT;
    v_negative_rows    INT;
    v_median_7d_rows   NUMERIC;
    v_drop_ratio       NUMERIC;
BEGIN
    -- 1. WRITE PHASE: Build results in a transaction-scoped temporary staging table
    CREATE TEMP TABLE stg_daily_merchant_revenue (
        revenue_date   DATE NOT NULL,
        merchant_id    BIGINT NOT NULL,
        currency       CHAR(3) NOT NULL,
        order_count    INT NOT NULL,
        gross_cents    BIGINT NOT NULL,
        refund_cents   BIGINT NOT NULL,
        net_cents      BIGINT NOT NULL,
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    ) ON COMMIT DROP;

    INSERT INTO stg_daily_merchant_revenue (
        revenue_date, merchant_id, currency, order_count, gross_cents, refund_cents, net_cents
    )
    SELECT
        p_target_date AS revenue_date,
        o.merchant_id,
        UPPER(o.currency) AS currency,
        COUNT(DISTINCT o.order_id)::INT AS order_count,
        COALESCE(SUM(o.gross_amount_cents), 0) AS gross_cents,
        COALESCE(SUM(o.refund_amount_cents), 0) AS refund_cents,
        COALESCE(SUM(o.gross_amount_cents - o.refund_amount_cents), 0) AS net_cents
    FROM bronze_orders o
    -- Strictly bound on logical date window (never use NOW() or CURRENT_DATE)
    WHERE o.event_time >= p_target_date::TIMESTAMPTZ
      AND o.event_time <  (p_target_date + INTERVAL '1 day')::TIMESTAMPTZ
      AND o.status IN ('captured', 'refunded')
    GROUP BY o.merchant_id, UPPER(o.currency);

    -- 2. AUDIT PHASE: Automated data quality gates before touching Gold
    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE merchant_id IS NULL OR currency IS NULL),
        COUNT(*) FILTER (WHERE gross_cents < 0 OR refund_cents < 0 OR refund_cents > gross_cents)
    INTO v_stage_rows, v_null_key_rows, v_negative_rows
    FROM stg_daily_merchant_revenue;

    IF v_null_key_rows > 0 THEN
        RAISE EXCEPTION 'DQ_FAIL [null_keys]: % rows with NULL merchant_id/currency on %',
            v_null_key_rows, p_target_date;
    END IF;

    IF v_negative_rows > 0 THEN
        RAISE EXCEPTION 'DQ_FAIL [domain_invariant]: % rows with invalid amounts on %',
            v_negative_rows, p_target_date;
    END IF;

    IF v_stage_rows < p_min_expected_rows THEN
        RAISE EXCEPTION 'DQ_FAIL [min_volume]: got % rows, minimum expected % on %',
            v_stage_rows, p_min_expected_rows, p_target_date;
    END IF;

    -- Volume anomaly check against trailing 7-day median (guard against silent upstream drop)
    SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY daily_cnt)
    INTO v_median_7d_rows
    FROM (
        SELECT revenue_date, COUNT(*) AS daily_cnt
        FROM gold_daily_merchant_revenue
        WHERE revenue_date >= p_target_date - INTERVAL '7 days'
          AND revenue_date <  p_target_date
        GROUP BY revenue_date
    ) trailing;

    IF v_median_7d_rows IS NOT NULL AND v_median_7d_rows > 0 THEN
        v_drop_ratio := v_stage_rows / v_median_7d_rows;
        IF v_drop_ratio < 0.70 OR v_drop_ratio > 1.50 THEN
            RAISE EXCEPTION 'DQ_FAIL [volume_anomaly]: % rows vs 7d median % (ratio %) on %',
                v_stage_rows, v_median_7d_rows, ROUND(v_drop_ratio, 2), p_target_date;
        END IF;
    END IF;

    -- 3. PUBLISH PHASE: Atomic partition-scoped overwrite (100% idempotent)
    DELETE FROM gold_daily_merchant_revenue
    WHERE revenue_date = p_target_date;

    INSERT INTO gold_daily_merchant_revenue (
        revenue_date, merchant_id, currency, order_count, gross_cents, refund_cents, net_cents, updated_at
    )
    SELECT
        revenue_date, merchant_id, currency, order_count, gross_cents, refund_cents, net_cents, updated_at
    FROM stg_daily_merchant_revenue;
END;
$$;
```

**Banglish Explanation:** Ekhane tinti subtle production detail kheyal korun. Prothomoto, `WHERE o.event_time >= p_target_date` ar `< p_target_date + 1 day` use kora hoyeche — `CURRENT_DATE` noy — tai 60 din ager partition backfill korleo exact oi diner data e process hobe. Ditiyoto, `ON COMMIT DROP` temp staging table e shob audit checks (nulls, domain invariants, ar 7-day rolling median volume anomaly) pass korar porei sudhu `DELETE` + `INSERT` execute hoy. Tritiyoto, puro procedure ta single PostgreSQL transaction er bhetore cholay BI readers kokhonoi half-deleted empty partition dekhbe na ([Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)).

### Example 2: Production Apache Spark on Kubernetes Manifest (AQE & Shuffle Tuning)

Boro terabyte-scale jobs jekhane warehouse SQL expensive ba unstructured log parsing lage, shekhane Spark on Kubernetes industry standard. Niche ekta production-hardened `SparkApplication` manifest dewa holo ja AQE skew-join handling, dynamic partition overwrite, off-heap Tungsten memory, ar spot executor cost optimization configure kore.

```yaml
apiVersion: sparkoperator.k8s.io/v1beta2
kind: SparkApplication
metadata:
  name: silver-clickstream-enricher
  namespace: data-pipelines
spec:
  type: Scala
  mode: cluster
  image: registry.internal/data/spark-jobs:3.5.3-v42
  imagePullPolicy: IfNotPresent
  mainClass: com.acme.pipelines.ClickstreamEnricherJob
  mainApplicationFile: local:///opt/spark/jars/clickstream-enricher.jar
  arguments:
    - "--logical-date=2026-03-01"
    - "--input-path=s3a://acme-lake-bronze/clickstream/dt=2026-03-01/"
    - "--output-table=lakehouse.silver.enriched_clickstream"
  sparkVersion: "3.5.3"
  restartPolicy:
    type: OnFailure
    onFailureRetries: 2
    onFailureRetryInterval: 30
    onSubmissionFailureRetries: 3
    onSubmissionFailureRetryInterval: 20
  sparkConf:
    # Enable Adaptive Query Execution (AQE) for runtime skew & partition coalescing
    "spark.sql.adaptive.enabled": "true"
    "spark.sql.adaptive.coalescePartitions.enabled": "true"
    "spark.sql.adaptive.advisoryPartitionSizeInBytes": "134217728" # 128 MB target files
    "spark.sql.adaptive.skewJoin.enabled": "true"
    "spark.sql.adaptive.skewJoin.skewedPartitionFactor": "5"
    "spark.sql.adaptive.skewJoin.skewedPartitionThresholdInBytes": "268435456" # 256 MB
    "spark.sql.autoBroadcastJoinThreshold": "52428800" # 50 MB broadcast threshold

    # Idempotent dynamic partition overwrite (never wipes unrelated dates)
    "spark.sql.sources.partitionOverwriteMode": "dynamic"

    # Shuffle compression, off-heap memory, and fast Parquet commits
    "spark.shuffle.compress": "true"
    "spark.io.compression.codec": "zstd"
    "spark.memory.offHeap.enabled": "true"
    "spark.memory.offHeap.size": "4g"
    "spark.hadoop.mapreduce.fileoutputcommitter.algorithm.version": "2"

    # Dynamic allocation: scale executors down when stages finish
    "spark.dynamicAllocation.enabled": "true"
    "spark.dynamicAllocation.shuffleTracking.enabled": "true"
    "spark.dynamicAllocation.minExecutors": "4"
    "spark.dynamicAllocation.maxExecutors": "40"
    "spark.dynamicAllocation.executorIdleTimeout": "60s"
  driver:
    cores: 2
    memory: "4g"
    memoryOverhead: "1g"
    serviceAccount: spark-pipeline-runner
  executor:
    cores: 4
    instances: 8
    memory: "12g"
    memoryOverhead: "3g" # Prevents K8s OOMKilled (Exit 137) during heavy shuffles
    # Schedule executors on cheaper Spot nodes; keep Driver on On-Demand
    nodeSelector:
      workload-tier: batch-spot
```

**Banglish Explanation:** Ekhane charta critical production tuning ache. Prothomoto, `advisoryPartitionSizeInBytes: 134217728` (128 MB) set koray AQE small files problem prevent kore. Ditiyoto, `skewJoin.enabled: true` single hot key er karone straggler executor crash howa thekay. Tritiyoto, `partitionOverwriteMode: dynamic` ensure kore rerun sudhu `dt=2026-03-01` overwrite korbe, baki 364 din safe thakbe. Choturthoto, Driver On-Demand node e thakbe (Driver crash korle puro job fail hoy), kintu Executors cheap Spot nodes e run hobe (`memoryOverhead: 3g` diye off-heap Tungsten + Python/JVM overhead cover kore) — compute cost 60%–70% porjonto kome.

### Example 3: Partition-Aware Backfill Orchestrator with Bounded Concurrency (TypeScript)

Airflow DAG ba standalone CLI theke historical backfill run korar shomoy uncontrolled parallelism production warehouse choke kore dey. Ei TypeScript orchestrator ti dekhaiche kivabe deterministic date range generate kore, bounded concurrency pool enforce kore, per-partition timeout apply kore, ar partial failures gracefully report kore.

```ts
// Backfill runner with bounded concurrency, per-partition timeouts, and idempotent retries.
export interface PartitionJobResult {
  logicalDate: string;
  status: "published" | "failed" | "skipped";
  rowsPublished: number;
  durationMs: number;
  errorMessage?: string;
}

export interface BackfillConfig {
  startDate: string; // Inclusive YYYY-MM-DD (UTC)
  endDate: string; // Inclusive YYYY-MM-DD (UTC)
  maxConcurrency: number; // Pool cap to protect live SLA workloads
  partitionTimeoutMs: number;
  dryRun: boolean;
}

export type PartitionExecutor = (
  logicalDate: string,
  signal: AbortSignal
) => Promise<{ rowsPublished: number }>;

const MS_PER_DAY = 86_400_000;
const MAX_ALLOWED_CONCURRENCY = 8;

/** Generate deterministic UTC date strings [startDate .. endDate]. */
export function buildDateRange(startDate: string, endDate: string): string[] {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) {
    throw new Error(`Invalid backfill range: ${startDate} to ${endDate}`);
  }

  const dates: string[] = [];
  for (let current = startMs; current <= endMs; current += MS_PER_DAY) {
    dates.push(new Date(current).toISOString().slice(0, 10));
  }
  return dates;
}

/** Execute a historical backfill with strict concurrency limits and circuit breaking. */
export async function runBoundedBackfill(
  config: BackfillConfig,
  executePartition: PartitionExecutor
): Promise<PartitionJobResult[]> {
  if (config.maxConcurrency < 1 || config.maxConcurrency > MAX_ALLOWED_CONCURRENCY) {
    throw new Error(
      `maxConcurrency must be between 1 and ${MAX_ALLOWED_CONCURRENCY}, got ${config.maxConcurrency}`
    );
  }

  const dates = buildDateRange(config.startDate, config.endDate);
  const results: PartitionJobResult[] = [];
  let cursor = 0;
  let consecutiveFailures = 0;
  const MAX_CONSECUTIVE_FAILURES = 3; // Circuit breaker: stop burning compute on broken SQL

  async function worker(): Promise<void> {
    while (cursor < dates.length) {
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        return;
      }

      const idx = cursor++;
      const logicalDate = dates[idx];
      const startedAt = Date.now();

      if (config.dryRun) {
        results.push({ logicalDate, status: "skipped", rowsPublished: 0, durationMs: 0 });
        continue;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.partitionTimeoutMs);

      try {
        const { rowsPublished } = await executePartition(logicalDate, controller.signal);
        consecutiveFailures = 0;
        results.push({
          logicalDate,
          status: "published",
          rowsPublished,
          durationMs: Date.now() - startedAt,
        });
      } catch (err: unknown) {
        consecutiveFailures += 1;
        const message = err instanceof Error ? err.message : String(err);
        results.push({
          logicalDate,
          status: "failed",
          rowsPublished: 0,
          durationMs: Date.now() - startedAt,
          errorMessage: `Partition ${logicalDate} failed: ${message}`,
        });
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const workerCount = Math.min(config.maxConcurrency, dates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results.sort((a, b) => a.logicalDate.localeCompare(b.logicalDate));
}
```

**Banglish Explanation:** Ei code ta real production backfill er tinta biggest failure mode handle kore. Prothomoto, `MAX_ALLOWED_CONCURRENCY` ar bounded worker pool ensure kore je ekjon engineer bhule `maxConcurrency: 100` pass korleo warehouse overload hobe na. Ditiyoto, `AbortController` protita partition e strict timeout enforce kore jate ekta hung query worker slot forever block na kore. Tritiyoto, `MAX_CONSECUTIVE_FAILURES = 3` circuit breaker hishebe kaj kore — jodi SQL bug ba missing upstream table er karone por por 3 ta partition fail kore, tahole baki 362 ta partition run kore compute bill nosto na korei backfill stop hoye jay.

## 5. System Designer's Trade-offs

Batch processing ar tar alternative paradigms er majhe right architecture choose kora pure engineering trade-off:

| Dimension | Distributed Batch (Spark) | Warehouse ELT (SQL / dbt) | Micro-Batch (Structured Streaming) | True Streaming (Flink / Kafka Streams) | Simple Cron + App Worker |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **End-to-End Latency** | Minutes to hours | Minutes to hours | 10 seconds to 5 minutes | 10 ms to 2 seconds | Minutes to hours |
| **Compute Cost per TB** | Very low (Spot nodes + bulk compression) | Medium (elastic warehouse credits) | Low to medium | High (24/7 stateful cluster) | Low (small data only, under 10 GB) |
| **Complex Joins & Global Sort** | Excellent (petabyte-scale shuffle) | Excellent (columnar vectorized SQL) | Good (bounded windows) | Hard (state size & watermark limits) | Poor (single-node RAM limit) |
| **Historical Backfill Ease** | Very high (re-run date partitions) | Highest (SQL over Bronze/Silver) | High (unified engine + Iceberg) | Medium (topic retention or hybrid replay) | Low (manual scripting) |
| **Operational Complexity** | Medium to high (JVM/shuffle tuning) | Low (managed warehouse compute) | Medium | High (checkpointing, state migrations) | Very low |
| **Best Use Cases** | Unstructured ETL, ML features, huge joins | BI marts, finance reporting, star schemas | Near-real-time lakehouse dashboards | Fraud detection, live pricing, alerts | Small internal reports, nightly cleanup |

**When to use Batch Processing & Data Pipelines:**
- Latency tolerance minutes theke hours (e.g., hourly dashboards, nightly payouts, daily ML retraining).
- Massive datasets (hundreds of GBs to petabytes) jekhane bulk columnar compression ar spot-instance compute 5x–10x cost bachay.
- Global aggregations, multi-way joins across months of history, ba deterministic financial reconciliation jekhane 100% completeness mandatory.
- Frequent schema evolution ar historical reprocessing (backfills) expected.

**When NOT to use Batch Processing:**
- User-facing request path ba sub-second freshness dorkar (e.g., live payment fraud blocking, real-time chat moderation, stock ticker alerts).
- Data volume tiny (under a few gigabytes daily) ar single PostgreSQL materialized view ba lightweight background worker ei cleanly solve hoy — Spark cluster deploy kora pure over-engineering.
- Strict event-by-event low-latency reactions jekhane 5-minute batch delay business loss toiri kore.

**Pros:**
- **Maximum throughput per dollar:** Amortized disk/network I/O, vectorized columnar scans, ar ephemeral spot compute.
- **Simple mental model for correctness:** Bounded inputs mane kono complex watermark/late-event state management nei; deterministic reruns guaranteed.
- **Trivial auditing & compliance:** Immutable Bronze + WAP staging audits financial regulators der jonno full lineage provide kore.

**Cons:**
- **Inherent freshness lag:** Data consumers schedule interval + job runtime porjonto stale data dekhe.
- **Resource spikes:** Midnight UTC te hundreds of daily DAGs ek sathe trigger hole cluster thundering herd toiri hoy.
- **Shuffle & skew sensitivity:** Unbounded wide transformations petabyte scale e careful partitioning ar memory tuning chara fail kore.

**Alternatives:**
- **True Stream Processing ([Stream Processing](/track-08-async-messaging-streaming/08-stream-processing)):** Apache Flink ba Kafka Streams jokhon sub-second event latency required.
- **CDC + Incremental Materialized Views:** Debezium ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) feeding ClickHouse, Materialize, ba RisingWave for continuously refreshed SQL views without managing separate batch DAGs.
- **Serverless Event Triggers:** AWS Lambda / Cloud Run triggered on S3 object creation for lightweight, low-volume file ingestion under a few thousand files per hour.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

**1. The Small Files Problem (S3 / Lakehouse Metadata Explosion)**
- **Symptom:** Ekta 20 GB daily query ja 15 seconds e shesh howar kotha, sheta 18 minutes lagche, ar S3 LIST/GET API costs unexpected jump korche.
- **Root Cause:** Micro-batch ingestion ba over-partitioned Spark writes (e.g., partitioning by `date/hour/country/device_type`) protidin 100,000+ tiny 200 KB Parquet files toiri koreche. Distributed engines actual data porar cheye 95% time file metadata open ar S3 HTTP round-trips e burn kore.
- **Fix:** Partition keys coarse rakhun (`dt` or `dt/hour`), AQE `coalescePartitions` enable korun targeting 128 MB–512 MB output files, ar Apache Iceberg/Delta Lake er scheduled nightly **compaction** (`OPTIMIZE` / `rewrite_data_files`) run korun.

**2. Data Skew & Single-Straggler Executor OOM**
- **Symptom:** Spark stage e 199 out of 200 tasks 40 seconds e finish hoy, kintu task #200 25 minutes dhore stuck thake ar sheshe Kubernetes `OOMKilled (Exit Code 137)` hoye job crash kore.
- **Root Cause:** Hash partitioning e ekta hot key (jemon `user_id = NULL`, guest traffic, ba top 1% enterprise merchant) total data er 40% own kore — puro load ekta single executor e giye pore ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
- **Fix:** Spark 3.x+ e `spark.sql.adaptive.skewJoin.enabled = true` on korun, join er age `NULL` keys filter ba separate path e handle korun, ar extreme skew e **key salting** apply korun (hot key er sathe random `0..N-1` suffix add kore partial aggregate korar por final aggregate kora).

**3. Non-Idempotent Reruns & Silent Double-Counting**
- **Symptom:** Nightly billing pipeline network timeout e 1 bar retry hoye green dekhay, kintu Monday morning finance team dekhe merchant payouts 1.7x inflated.
- **Root Cause:** Pipeline blind `INSERT INTO gold_payouts` ba S3 `mode("append")` use koreche; first attempt crash howar age 70% rows commit kore giyechilo, ar retry abar 100% rows append koreche.
- **Fix:** Append-only mode sudhu immutable Bronze layer e limit rakhun. Silver ar Gold e strictly **partition-scoped overwrite** (dynamic partition overwrite / transactional `DELETE + INSERT`), deterministic `MERGE INTO`, ar **Write-Audit-Publish** pattern enforce korun.

**4. Non-Deterministic `NOW()` Queries Breaking Backfills**
- **Symptom:** Last month er revenue bug fix korar jonno 30-day backfill chalano holo, kintu shob 30 ta historical partition e identical today's data overwrite hoye gelo.
- **Root Cause:** SQL/Spark code e `WHERE created_at >= CURRENT_DATE - 1` ba `NOW()` hardcode kora chilo, orchestrator er passed `logical_date` ignore kore.
- **Fix:** Pipeline code completely pure function banan — shob date filter, output partition path, ar lookback window strictly Airflow `data_interval_start` ar `data_interval_end` parameters theke drive korun. CI linter diye pipeline SQL e bare `NOW()` / `CURRENT_DATE` flag korun.

**5. Unbounded Backfill Starving Live Production SLAs**
- **Symptom:** Morning executive dashboards 8:00 AM SLA miss kore 11:30 AM e update hoy; Airflow scheduler queue lag spike kore.
- **Root Cause:** Ekjon engineer 180-day historical backfill trigger koreche kono concurrency cap charai — 180 ta concurrent Spark/warehouse jobs shared compute pool saturate kore live daily DAGs ke queue te block kore rekheche.
- **Fix:** Backfills er jonno dedicated Airflow **Pools** ar separate warehouse compute queues allocate korun, `max_active_runs` cap korun (typically 2–6), ar heavy historical recomputations off-peak window te chunk kore chalaben.

### 1-Minute Cheat Sheet

- **MapReduce Legacy:** Input splits → Map → Combiner (local pre-agg) → Shuffle & Sort → Reduce. High fault tolerance via disk, kintu multi-stage disk I/O bottleneck er karone modern workloads e replaced.
- **Spark Core Mechanics:** DataFrames + Catalyst Optimizer + Tungsten off-heap engine use korun (raw RDDs avoid korun). Narrow transformations pipeline in-memory; Wide transformations trigger network **Shuffles** (new Stage).
- **AQE Is Non-Negotiable:** Spark 3.x+ e always Adaptive Query Execution enable korun — runtime e small partitions coalesce kore, Sort-Merge ke Broadcast Join e convert kore, ar skewed partitions auto-split kore.
- **ETL vs ELT:** Compliance/PII masking ar unstructured parsing e **ETL**; analytics lakehouse e **ELT** (Bronze raw → Silver conformed → Gold aggregates) jate raw history always replayable thake.
- **Orchestration Hygiene:** Airflow control plane — heavy compute external Spark/warehouse e pushdown korun. Blocking sensors er bodole **Deferrable Operators** use korun ar XComs under a few KB rakhun.
- **Idempotency Law:** Rerunning any partition N times must yield the exact same table state. Use atomic partition overwrite or `MERGE INTO` — never bare `INSERT`/`append` on curated tables.
- **Write-Audit-Publish (WAP):** Write to staging → assert null rates, uniqueness, domain invariants, and 7-day volume bounds → atomic swap to Gold (or circuit-break to Quarantine).
- **Backfill Discipline:** Always parameterize queries on `data_interval_start` / `logical_date` (never `NOW()`), cap concurrency with Pools, and disable external notifications/webhooks during historical runs.
- **Small Files Rule:** Target 128 MB–512 MB Parquet files; schedule automated Iceberg/Delta compaction to prevent S3 metadata and query planning blowups.
- **Batch vs Streaming:** Latency SLA under 1 minute hole Streaming/Micro-batch; minutes to hours hole Batch — 5x–10x cheaper on Spot compute with trivial global joins and backfills.
