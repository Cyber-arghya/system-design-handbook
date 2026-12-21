---
title: "Columnar Storage & OLAP Warehouses"
description: "OLTP vs OLAP, row vs columnar storage, compression, vectorized execution, star/snowflake schemas, modern OLAP warehouses, Parquet, and Iceberg lakehouses."
---

# Columnar Storage & OLAP Warehouses

> Production database e ekta heavy reporting query chalaile keno puro checkout system freeze hoye jay, ar billion-row analytics kivabe 200ms e run hoy? Ei module e amra columnar storage, modern OLAP warehouse, ar open lakehouse architecture er bhetor theke shob mechanics shikhbo.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekta PostgreSQL 16 database ache. `orders` table e 80 million row, ar protiti row te 45 ta column (`order_id`, `customer_id`, `shipping_address`, `metadata_json`, `total_amount`, `country_code`, `created_at` — total ~500 bytes per row). Checkout flow e jokhon user nijeder order dekhe (`SELECT * FROM orders WHERE order_id = 9842110`), B-Tree index use kore query ta 2ms e shesh hoy. Shob kichu darun cholche.

Shokal 10 tay finance team ar CEO ekta quarterly dashboard khullo. Dashboard er background e ei query ta chollo:

```sql
SELECT country_code, DATE_TRUNC('month', created_at), SUM(total_amount), COUNT(*)
FROM orders
WHERE created_at >= '2025-01-01'
GROUP BY 1, 2;
```

30 second er moddhe production e aagun lege gelo:

- PostgreSQL er `shared_buffers` (RAM cache) purono analytical page diye bhorti hoye gelo — hot checkout page gulo cache theke evict hoye gelo.
- Disk IOPS 100% e saturated, karon PostgreSQL ke 40 GB er puro table scan korte hocche shudhu 3 ta column (`country_code`, `created_at`, `total_amount`) jog korar jonno.
- Checkout API er p99 latency 35ms theke 4.8 second e jump korlo, ar connection pool exhaust hoye 503 error shuru holo.

Keno emon holo? Karon PostgreSQL holo ekta **OLTP (Online Transaction Processing)** row-oriented database. Eta design kora hoyeche hajar hajar chhoto, fast, point-lookup transaction handle korar jonno — billion-row aggregation er jonno na. Read replica add korleo problem ta shudhu delay hoy, solve hoy na: replica teo data row-by-row store kora, tai ekta 40 GB scan ekhono 40–90 second ney ar CPU-disk dhongsho kore.

Ekta real-world analogy dei: dhorun ekta office e 100,000 customer er physical file folder ache. Protiti folder e 40 ta page (name, photo, address, ID copy, invoice history, total spend). Apni jodi shudhu ekjon customer er shob info chan, ekta folder khulei peye jaben — eta **row-oriented storage**. Kintu apni jodi jante chan "shob customer mile total koto taka spend koreche?", tahole apnake 100,000 ta bhari folder tule protiti folder er 37 number page khujte hobe. Er bodole jodi alada ekta patla notebook e shudhu shob customer er `total_spend` porpor lekha thakto, apni 2 minute e jog kore felten — eta-i **columnar storage**.

**OLAP (Online Analytical Processing)** warehouse ar columnar storage ei problem tar fundamental engineering solution. Real-world system e egulo charidike:

- **Shopify / Stripe / Uber** billion-row transaction data theke real-time merchant revenue ar fraud dashboard serve kore.
- **Cloudflare / Datadog** protiti second e million million HTTP log ar telemetry event ingest kore sub-second analytics query chalay.
- **Ad-tech platforms** click ar impression event aggregate kore campaign ROI calculate kore ([Design an Ad Click Event Aggregator](/track-15-case-studies/14-ad-click-aggregator)).

## 2. Architecture & Visual Diagram

Production e OLTP ar OLAP workload kokhono ek-i database e rakha hoy na. Modern data platform e operational database theke data asynchronously stream ba batch hoye ekta columnar warehouse ba open lakehouse e jay.

```mermaid
flowchart LR
  APP["App Services (Checkout / Orders)"] --> OLTP[("PostgreSQL (OLTP Row Store)")]
  OLTP -. "WAL / CDC (Debezium)" .-> KAFKA["Apache Kafka (Event Bus)"]
  APP -. "Click / Telemetry Events" .-> KAFKA

  KAFKA --> STREAM["Stream Processor (Flink / Consumer)"]
  KAFKA --> BATCH["Batch / Micro-Batch Loader"]

  STREAM --> CH[("ClickHouse (Real-Time OLAP)")]
  BATCH --> LAKE[("S3 Object Storage (Parquet + Iceberg)")]

  LAKE --> WH["Cloud Warehouse (Snowflake / BigQuery / Redshift)"]
  LAKE --> QUERY["Federated Engine (Trino / DuckDB)"]

  CH --> USERDASH["User-Facing Analytics (p99 < 100ms)"]
  WH --> BI["Internal BI & Finance Dashboards"]
  QUERY --> DS["Data Science & Ad-Hoc SQL"]
```

**Diagram walkthrough:**

- **PostgreSQL (OLTP)** shudhu low-latency transactional read/write handle kore. Kono heavy `GROUP BY` query ekhane chole na.
- **CDC (Change Data Capture)** WAL log theke database change gulo capture kore **Kafka** te publish kore, application er write path slow na korei ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc), [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).
- **Hot Path (Real-Time OLAP):** User-facing analytics (jemon merchant dashboard jekhane p99 latency 100ms er niche lagbe) er jonno stream consumer micro-batch kore **ClickHouse** e write kore.
- **Cold / Analytical Path (Lakehouse + Warehouse):** Shob raw ar curated historical data cheap, durable **Object Storage (S3)** te **Apache Parquet** file ar **Apache Iceberg** metadata format e store hoy ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)).
- **Decoupled Query Engines:** Internal BI team **Snowflake / BigQuery / Redshift** diye scheduled report chalay, ar data scientist ra **Trino** ba **DuckDB** diye direct Iceberg table query kore — data duplicate na korei ([Batch Processing & Data Pipelines](/track-08-async-messaging-streaming/09-batch-processing-data-pipelines)).

## 3. Deep Dive & Working Mechanism

### 3.1 OLTP vs OLAP Workload Characteristics

Database engine choose korar age access pattern clear thaka dorkar. OLTP ar OLAP er physics sampurno ulto:

| Dimension | OLTP (PostgreSQL, MySQL, DynamoDB) | OLAP (ClickHouse, BigQuery, Snowflake) |
|---|---|---|
| Typical query | Point lookup, 1–50 rows (`WHERE id = ?`) | Full/range scan, millions–billions of rows (`SUM`, `GROUP BY`) |
| Columns touched | Almost all columns of a row (`SELECT *`) | 2–6 columns out of 50–200 columns |
| Concurrency | 1,000–100,000 QPS, tiny transactions | 5–500 concurrent heavy queries (ClickHouse can reach 1,000+ QPS on pre-aggregated data) |
| Latency target | 1–20ms p99 | 100ms–30s (depends on real-time OLAP vs BI warehouse) |
| Write pattern | Random single-row `INSERT` / `UPDATE` / `DELETE` | Large append-only batches (10k–1M rows per batch) |
| Data modeling | Normalized (3NF) to avoid update anomalies | Denormalized (Star Schema or One Big Table) |
| Data retention | Active operational dataset (GBs to few TBs) | Multi-year historical archive (TBs to PBs) |

Kichu modern database (jemon TiDB, AlloyDB, SingleStore) **HTAP (Hybrid Transactional/Analytical Processing)** offer kore — ora primary row-store er pashe async columnar replica maintain kore. Chhoto-majhari scale e HTAP convenient, kintu petabyte scale e decoupled OLAP warehouse ar lakehouse ekhono gold standard, karon compute isolation ar cost control onek beshi clean.

### 3.2 Row vs Column Storage & I/O Math

Disk theke data porar shomoy storage engine single byte pore na — minimum 4 KB to 64 KB block (page) pore. Ekhane-i row ar column layout er massive difference toiri hoy.

```mermaid
flowchart TD
  subgraph ROW["Row-Oriented Storage (PostgreSQL / MySQL)"]
    R1["Page 1: (101, US, 49.99, json...) | (102, BD, 19.50, json...)"]
    R2["Page 2: (103, US, 85.00, json...) | (104, UK, 12.00, json...)"]
  end

  subgraph COL["Column-Oriented Storage (Parquet / ClickHouse)"]
    C1["order_id.col: [101, 102, 103, 104]"]
    C2["country.col: [US, BD, US, UK]"]
    C3["amount.col: [49.99, 19.50, 85.00, 12.00]"]
    C4["metadata.col: [json1, json2, json3, json4]"]
  end
```

Ebar concrete math dekhi. Dhorun ekta table e **100 million rows**, **40 columns**, ar average row size **500 bytes**:

1. **Total uncompressed table size:** `100,000,000 * 500 B = 50 GB`.
2. **Analytical query:** `SELECT country_code, SUM(amount) FROM orders GROUP BY country_code` (touching only 2 columns: 4-byte `country_code` + 8-byte `amount` = 12 bytes/row).
3. **Row store disk I/O:** Protiti 8 KB page e shob 40 ta column mix thake. Tai 2 ta column porte holeo row store ke puro **50 GB** disk theke read korte hobe. Ekta NVMe SSD 500 MB/s sustained scan dile shudhu disk I/O tei lagbe **100 seconds** (ar OS page cache puro dhongsho).
4. **Column store disk I/O:** Column store shudhu `country_code.col` (400 MB) ar `amount.col` (800 MB) file touch kore — raw **1.2 GB** (97.6% data skip!). Er upor columnar compression (average 6x–8x) apply thakle actual disk read matro **~180 MB**. Same NVMe SSD te 180 MB porte shomoy lage **0.36 seconds** — hampir **270x faster**.

**Late Materialization:** Aro ekta smart trick ache. Dhorun query holo `SELECT SUM(amount) FROM orders WHERE country_code = 'BD'`. Engine age shudhu `country_code.col` scan kore ekta boolean bitmask (or matching row-ID list) banay. Jodi shudhu 2% row `'BD'` hoy, tahole `amount.col` er 98% block/value read ba decompress korai lage na — engine shudhu matching position gulo materialize kore.

**Ulto dik ta o bujhun:** Jodi apni single row fetch korte chan (`SELECT * FROM orders WHERE order_id = 102`), row store 1 ta B-Tree lookup e 1 ta 8 KB page porei shob 40 ta column peye jay (1 disk seek). Column store ke 40 ta alada column file e jump kore 40 ta block decompress korte hobe. Single-row `UPDATE` aro kharap — 40 ta compressed column file modify korte hoy. Ei karonei columnar store e **point write/update slow**, ar writes gulo memory buffer e jomiye boro immutable batch e flush kora hoy ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

### 3.3 Column Compression & Vectorized Execution

Columnar storage er speed shudhu kom column porar jonno na — aro duita superpower ache: **extreme compression** ar **CPU-friendly vectorized execution**.

#### Why Columns Compress 5x–20x Better

Row store e ekta page er bhitore integer, timestamp, UTF-8 address, JSON blob shob ekshathe mishano thake — general compressor (LZ4/gzip) beshi pattern khuje pay na (usually 2x–3x compression). Kintu column store e ekta block e **ek-i data type** er value thake, ar table sort kora thakle pashapashi value gulo prai identical hoy. OLAP engine gulo specialized lightweight encoding use kore:

1. **Dictionary Encoding:** Low-cardinality string column (jemon `country_code`, `status`, `currency`) te protiti unique string ke ekta chhoto integer ID (1–2 bytes) diye replace kora hoy. `"Bangladesh"` (10 bytes) 10 million bar store na kore ekbar dictionary te rekhe 10 million bar `1` (1 byte) store kora hoy.
2. **Run-Length Encoding (RLE):** Table jodi `(country_code, created_at)` diye sorted thake, tahole `country_code` column e 2 million bar `"BD"` porpor thakbe. RLE purota store kore matro ekta pair hisebe: `("BD", 2_000_000)` — 20 MB data 12 bytes e neme ashe!
3. **Delta & Delta-of-Delta Encoding:** Monotonic timestamp (`1710000001`, `1710000003`, `1710000005`) ba auto-increment ID te full 8-byte integer store na kore shudhu pashapashi difference (`+2`, `+2`) store kora hoy ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)).
4. **Bit-Packing & Frame-of-Reference (FOR):** Jodi ekta block e shob integer 10,000 theke 10,250 er moddhe thake, base value `10,000` rekhe baki offset gulo (0–250) matro 8 bit e pack kora hoy (64-bit integer er jaygay 8x saving).
5. **General-Purpose Codec Layer:** Ei encoding gulor upor **LZ4** (ultra-fast decompression, ~3–4 GB/s per core) ba **ZSTD** (higher compression ratio, ~1 GB/s decompression) apply kora hoy.

#### Zone Maps & Granule Pruning

Protiti columnar block (ClickHouse e **granule**, Snowflake e **micro-partition**, Parquet e **row group**) er header/metadata te protiti column er `min`, `max`, ar `null_count` save thake. Eke **Zone Map** (ba min-max index) bole.

Query jokhon bole `WHERE created_at BETWEEN '2026-06-01' AND '2026-06-02'`, engine disk e data porar agei metadata check kore: jodi kono block er `max_created_at < '2026-06-01'`, puro block ta skip! B-Tree er moto billion-row pointer index maintain korte hoy na — matro koyek megabyte sparse metadata diyei 95–99% disk I/O eliminate hoy.

#### Vectorized Execution & SIMD

Disk theke data RAM e anar por bottleneck shift hoy **CPU** te. Traditional OLTP engine gulo **Volcano (iterator / tuple-at-a-time)** model follow kore:

1. `Aggregate` operator `Filter.next()` call kore ekta single row anar jonno.
2. `Filter` operator `Scan.next()` call kore.
3. 100 million row er jonno 300 million virtual function call! Protiti call e CPU instruction cache miss ar branch misprediction hoy.

Modern OLAP engine (ClickHouse, DuckDB, Snowflake, Velox/Presto) **Vectorized Execution** use kore:

1. Protiti operator ekta single row na, ekta contiguous array — **vector** (typically **1,024 to 65,536 values**) pass kore.
2. Ekta 4,096-element `Int64` vector = `32 KB` — purata CPU er **L1 cache** er bhitore fit hoye jay!
3. Virtual function call overhead 4,096x kome jay.
4. Tight loop cholar karone modern CPU er **SIMD (Single Instruction, Multiple Data — AVX2 / AVX-512)** instruction ek-i clock cycle e 8 theke 16 ta number eksathe compare ba add kore.
5. Aro bhalo kotha: onek engine **compressed data er uporei direct execution** kore — jemon dictionary ID te `GROUP BY` chaliye sheshe string lookup kore, ba RLE block er `(value, count)` direct `SUM` e multiply kore decompress na korei!

### 3.4 Dimensional Modeling: Star Schema, Snowflake Schema & OBT

OLTP te amra 3rd Normal Form (3NF) follow kori jate ekta customer er email change korle ek jaygay update korlei hoy ([The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization)). Kintu OLAP e 12 ta normalized table join kora mane massive network shuffle ar slow query. Tai Ralph Kimball er **Dimensional Modeling** standard hoyeche.

Ekhane table dui dhoroner:

- **Fact Table:** Business event ba measurement record kore (jemon `fact_orders`, `fact_ad_clicks`). Ete foreign key (surrogate key) ar numeric additive metric (`amount`, `quantity`, `tax`) thake. Row count billions, append-only, ar khub narrow. Protiti fact table er ekta clear **grain** thakte hobe (e.g., "one row per order line item").
- **Dimension Table:** Fact ke context dey — *who, what, where, when* (`dim_customer`, `dim_product`, `dim_date`, `dim_store`). Row count relatively chhoto (thousands to few millions), descriptive text attributes thake.

```mermaid
erDiagram
  FACT_ORDERS }o--|| DIM_DATE : "date_key"
  FACT_ORDERS }o--|| DIM_CUSTOMER : "customer_sk"
  FACT_ORDERS }o--|| DIM_PRODUCT : "product_sk"
  FACT_ORDERS }o--|| DIM_STORE : "store_sk"

  FACT_ORDERS {
    bigint order_id
    int date_key
    bigint customer_sk
    bigint product_sk
    int store_sk
    decimal amount_usd
    int quantity
  }
  DIM_DATE {
    int date_key PK
    date full_date
    int quarter
    int fiscal_year
  }
  DIM_CUSTOMER {
    bigint customer_sk PK
    bigint customer_id
    string country_code
    string tier
    date valid_from
    date valid_to
  }
  DIM_PRODUCT {
    bigint product_sk PK
    string sku
    string category
    string brand
  }
  DIM_STORE {
    int store_sk PK
    string region
    string channel
  }
```

#### Slowly Changing Dimensions (SCD)

Dhorun customer `"Rahim"` 2025 e `"Free"` tier e chilo, 2026 e `"Enterprise"` tier e upgrade korlo. 2025 er revenue report e Rahim ke kon tier e dekhabe?

- **SCD Type 1 (Overwrite):** Purono row update kore `"Enterprise"` kore dewa. Simple, kintu historical accuracy haray.
- **SCD Type 2 (Versioned History):** Purono row close kore (`valid_to = '2026-01-14'`, `is_current = false`) notun surrogate key (`customer_sk`) diye notun row insert kora (`valid_from = '2026-01-15'`, `valid_to = '9999-12-31'`). Fact table `customer_sk` point kore, tai 2025 er order automatically `"Free"` tier e report hoy.

#### Star vs Snowflake vs One Big Table (OBT)

1. **Star Schema:** Majhe ekta fact table, charpashe denormalized dimension table (shob join 1-hop). BI tools (Tableau, Looker, Metabase) er jonno clean, ar broadcast join er karone cloud warehouse e khub fast.
2. **Snowflake Schema:** Dimension table gulokeo aro normalize kora hoy (jemon `dim_product` -> `dim_subcategory` -> `dim_category`). 1990s e disk expensive chilo bole eta storage bachato. Ajker columnar warehouse e dictionary/RLE compression repeated category string ke prai free kore dey, tai Snowflake schema er extra join cost beshirbhag khetre unnecessary.
3. **One Big Table (OBT):** Fact ar shob dimension join kore ekta single wide denormalized table (100+ columns) baniye rakha. ClickHouse ar BigQuery te eta khub popular — query te **zero join** lage, p99 latency 3x–10x kome. Trade-off holo kono dimension attribute retroactively change korte hole boro historical partition backfill korte hoy.

### 3.5 Modern OLAP Engines Compared: ClickHouse, BigQuery, Snowflake, Redshift

Char-ta dominant production OLAP engine er internal architecture bhalo bhabe bojha interview ar real system design duitar jonnoi critical:

#### 1. ClickHouse (Real-Time OLAP & High-QPS Analytics)

ClickHouse holo C++ e lekha open-source columnar engine, core storage engine er naam **MergeTree**.

- **Storage & Indexing:** Protiti batch insert ekta immutable sorted **Part** toiri kore (LSM-Tree philosophy). Background thread chhoto part guloke merge kore boro part banay. Primary key traditional B-Tree na — eta ekta **sparse index** ja protiti **8,192 rows** (1 **granule**) er shudhu prothom value ta RAM e rakhe. 1 billion row table er sparse index matro ~122,000 entry (~2 MB RAM)!
- **Materialized Views:** ClickHouse er materialized view PostgreSQL er moto cron-refreshed view na — eta **insert trigger**. Notun batch insert holei incremental aggregate state (`AggregatingMergeTree` ba `SummingMergeTree`) update hoye jay. Tai billion-row dashboard query 5–30ms e return kore.
- **Architecture:** Traditional self-hosted ClickHouse **shared-nothing** (local NVMe + ClickHouse Keeper for replication). Modern ClickHouse Cloud **SharedMergeTree** use kore compute ke S3 storage theke decouple kore.
- **Weakness:** Large table-to-table distributed join weak (right-hand table RAM e load korte hoy hash join er jonno) ar row-level `UPDATE`/`DELETE` asynchronous mutation hisebe heavy.

#### 2. Google BigQuery (Serverless Petabyte-Scale Warehouse)

BigQuery puro serverless — kono VM, cluster size, ba disk provision korte hoy na.

- **Decoupled Architecture:** Compute engine (**Dremel** multi-level execution tree, dynamically allocated **Slots**) ar storage (**Colossus** distributed filesystem e **Capacitor** columnar format) sampurno alada, ar eder majhe ache Google er **Jupiter** petabit-bisection network.
- **Execution:** Ekta SQL query asle Root server kaj ta Mixer layer hoye hajar hajar Leaf node e distribute kore. Protiti leaf node Colossus theke shudhu dorkari column shard scan kore partial aggregate pathay.
- **Pricing & Ops:** On-demand model e **per-TB scanned** bill hoy ($6.25/TB list price — tai `SELECT *` bhoyonkor expensive!), othoba **BigQuery Editions** e autoscale slot capacity kinte hoy. Partitioning + clustering (up to 4 columns) automatically background e re-cluster hoy.

#### 3. Snowflake (Multi-Cluster Shared-Data Warehouse)

Snowflake cloud-native warehouse architecture pioneer koreche **3-tier decoupled design** diye:

1. **Storage Layer:** Compressed, encrypted immutable **micro-partitions** (50–500 MB uncompressed data each) direct AWS S3, GCS, ba Azure Blob e store hoy.
2. **Compute Layer (Virtual Warehouses):** Independent stateless MPP compute cluster (XS theke 6XL). Finance team er heavy ETL er jonno alada XL warehouse, BI dashboard er jonno alada auto-scaling Medium warehouse — ekta arektake slow kore na! Local NVMe SSD cache hot micro-partition rakhe; idle hole 60 second e auto-suspend hoye compute bill $0 e name.
3. **Cloud Services Layer:** Global brain — SQL parsing, query optimizer, metadata catalog (every micro-partition er min/max stats), ACID transaction manager, ar access control.
- **Killer Features:** Metadata-only **Zero-Copy Cloning** (10 TB prod database 2 second e staging e clone kora, kono extra storage cost charai) ar **Time Travel** (up to 90 days purono state query/restore).

#### 4. Amazon Redshift (MPP Evolved to Managed Storage)

Redshift shuru hoyechilo PostgreSQL-derived **shared-nothing MPP (Massively Parallel Processing)** engine hisebe: ekta **Leader Node** query plan kore ar multiple **Compute Nodes** (divided into **Slices**) parallel e execute kore.

- **Data Distribution:** Old Redshift e `DISTKEY` (hash-distribute rows across slices to co-locate joins), `DISTSTYLE ALL` (replicate small dimension tables to every node), ar `SORTKEY` (zone map pruning) manually tune korte hoto ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
- **Modern Redshift (RA3 & Serverless):** Modern production e **RA3 nodes** compute ar storage decouple kore — hot data local NVMe cache e thake, cold data S3-backed Redshift Managed Storage (RMS) e auto-tier hoy. **Redshift Serverless** auto-scales RPU (Redshift Processing Units), ar AWS-native teams **Zero-ETL** diye Aurora/DynamoDB theke near-real-time data sync korte pare, plus **Redshift Spectrum** diye direct S3 Parquet/Iceberg query kora jay.

### 3.6 Data Lakes & Lakehouses: Apache Parquet & Apache Iceberg

Cloud warehouse (Snowflake/BigQuery/Redshift) darun, kintu ekta boro problem ache: **vendor lock-in**. Apnar 500 TB data jodi Snowflake er proprietary format e thake, tahole PyTorch ML training job ba Spark/Flink pipeline shei data direct read korte pare na — export korte hoy, egress bill ar copy delay bare.

Alternative hisebe company gulo raw **Apache Parquet** file S3 te rakha shuru korlo (**Data Lake**). Kintu raw data lake druto **Data Swamp** e porinoto hoy:

- Kono **ACID transaction** nai: Spark job crash korle half-written Parquet file reader der corrupt result dekhay ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)).
- GDPR delete (`DELETE FROM events WHERE user_id = 42`) korte gele hajar hajar Parquet file manually rewrite korte hoy.
- S3 directory listing (`s3://bucket/year=2026/month=05/day=12/...`) millions of file hole query planning ei 30 second nosto kore.
- Column rename ba type change korle purono file er sathe schema clash kore.

Ei duitar best-of-both-worlds holo **Data Lakehouse**: cheap, open **Parquet** files on S3 + an **Open Table Format** like **Apache Iceberg** (alternatives: Delta Lake, Apache Hudi) providing ACID transactions and warehouse semantics.

#### Apache Parquet File Internals

Ekta Parquet file (ideal size **128 MB–512 MB**) tin-ta hierarchy te bhag kora:

1. **Row Groups (128–256 MB):** Horizontal slice of rows (e.g., 1 million rows). Parallel reader ra alada row group independent thread e read kore.
2. **Column Chunks & Data Pages (1 MB):** Protiti row group er bhitore protiti column alada chunk e thake, ar chunk gulo ~1 MB compressed page e bhag hoy (RLE, Dictionary, Delta + ZSTD/Snappy). Nested JSON/struct handle korte Parquet Google Dremel er **Repetition Level** ar **Definition Level** store kore.
3. **Footer Metadata:** File er ekdom sheshe thake — schema, protiti row group er byte offset, ar protiti column chunk er `min`/`max`/`null_count` stats. Query engine age shudhu 1 ta S3 Range GET diye footer pore, tarpor dorkari column chunk er exact byte range fetch kore!

#### Apache Iceberg Architecture

Iceberg S3 file listing er upor nirbhor kore na — eta ekta immutable **snapshot tree** maintain kore:

```mermaid
flowchart TD
  CAT["Iceberg Catalog (REST / Glue / Nessie) - Atomic Pointer"] --> META["Metadata File (v2.metadata.json) - Schema & Snapshots"]
  META --> MLIST["Manifest List (snap-20260601.avro) - Partition Stats"]
  MLIST --> MF1["Manifest File 1 (.avro) - Parquet Paths & Min/Max Bounds"]
  MLIST --> MF2["Manifest File 2 (.avro) - MoR Delete File Paths"]
  MF1 --> PQ1["part-0001.parquet (Row Groups)"]
  MF1 --> PQ2["part-0002.parquet (Row Groups)"]
  MF2 --> DEL1["pos-del-0001.parquet (Deleted Row Positions)"]
```

Iceberg kivabe 5 ta hardest lakehouse problem solve kore:

1. **ACID Commits via Optimistic Concurrency:** Writer notun Parquet file, manifest file, manifest list, ar `v3.metadata.json` S3 te likhe. Shob sheshe Catalog e ekta atomic **Compare-And-Swap (CAS)** kore pointer `v2` theke `v3` te update kore. Jodi arek writer er majhe `v3` commit kore thake, second writer conflict detect kore retry kore. Reader ra kokhono partial write dekhe na.
2. **Hidden Partitioning & Partition Evolution:** User ke ar `WHERE event_date = '2026-06-01' AND event_ts >= ...` redundant filter likhte hoy na. Iceberg `days(event_ts)` transform metadata te rakhe, tai `WHERE event_ts >= '2026-06-01'` likhlei automatic partition prune hoy. Traffic 10x barle daily theke hourly partitioning e switch kora jay **ekta purono file rewrite na korei** — old data old spec e thake, new data new spec e!
3. **Schema Evolution via Field IDs:** Protiti column er unique integer ID thake (not name or position). Column rename, reorder, ba drop kora 100% metadata-only operation.
4. **Copy-on-Write (CoW) vs Merge-on-Read (MoR):**
   - **CoW (default):** Ekta row update/delete korle puro Parquet file rewrite hoy. Read ultra-fast (zero merge overhead), kintu frequent small update expensive.
   - **MoR:** Update/delete er shomoy purono 256 MB Parquet file rewrite na kore ekta chhoto **Positional Delete** ba **Equality Delete** file likha hoy. Write ultra-fast (streaming CDC er jonno ideal), kintu reader ke read time e delete apply korte hoy — tai background **Compaction** job periodically run korte hoy.
5. **Multi-Engine Interoperability:** Flink streaming CDC write korbe Iceberg e, Snowflake/BigQuery/ClickHouse direct Iceberg table query korbe, ar Python team DuckDB/Spark diye ML feature build korbe — single source of truth on S3, zero vendor lock-in.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 ClickHouse MergeTree Table & Real-Time Materialized View

Nicher ClickHouse DDL ta ekta production e-commerce analytics pipeline dekhaiche. Lokkho korun kivabe `ORDER BY` low-to-high cardinality order follow korche, compression codec explicit dewa hoyeche, ar `MATERIALIZED VIEW` insert-time e hourly revenue pre-aggregate korche.

```sql
-- 1. Raw events table optimized for columnar compression and granule pruning.
-- Rule of thumb for ORDER BY: low-cardinality filter columns first, time bucket next, high-cardinality ID last.
CREATE TABLE analytics.order_events
(
    tenant_id      UInt32 CODEC(Delta, ZSTD(3)),
    country_code   LowCardinality(String),            -- Dictionary encoded internally (1-2 bytes per row)
    category       LowCardinality(String),
    event_time     DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(3)),
    order_id       UUID,
    customer_id    UInt64 CODEC(T64, ZSTD(3)),
    amount_cents   Int64 CODEC(T64, ZSTD(3)),
    status         Enum8('created' = 1, 'paid' = 2, 'refunded' = 3)
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(event_time)                     -- Monthly partitions for easy TTL drop; avoid daily unless > 100GB/day
ORDER BY (tenant_id, country_code, toStartOfHour(event_time), order_id)
TTL toDateTime(event_time) + INTERVAL 365 DAY DELETE  -- Auto-expire raw rows after 1 year
SETTINGS index_granularity = 8192;                    -- Sparse primary index stores 1 mark per 8,192 rows

-- 2. Target table holding incremental pre-aggregated hourly metrics.
CREATE TABLE analytics.hourly_revenue_agg
(
    tenant_id      UInt32,
    country_code   LowCardinality(String),
    hour_bucket    DateTime('UTC'),
    gross_revenue  AggregateFunction(sum, Int64),
    unique_buyers  AggregateFunction(uniqCombined64, UInt64), -- HyperLogLog-style sketch for fast DISTINCT
    order_count    AggregateFunction(count, UInt64)
)
ENGINE = AggregatingMergeTree()
PARTITION BY toYYYYMM(hour_bucket)
ORDER BY (tenant_id, country_code, hour_bucket);

-- 3. Materialized View acts as an insert trigger: updates aggregates on every inserted block.
CREATE MATERIALIZED VIEW analytics.hourly_revenue_mv
TO analytics.hourly_revenue_agg
AS
SELECT
    tenant_id,
    country_code,
    toStartOfHour(event_time)          AS hour_bucket,
    sumState(amount_cents)             AS gross_revenue,
    uniqCombined64State(customer_id)   AS unique_buyers,
    countState()                       AS order_count
FROM analytics.order_events
WHERE status = 'paid'
GROUP BY tenant_id, country_code, hour_bucket;

-- 4. Sub-10ms dashboard query reading pre-aggregated state (always use -Merge combinators).
SELECT
    country_code,
    toStartOfDay(hour_bucket)          AS day,
    sumMerge(gross_revenue) / 100.0    AS revenue_usd,
    uniqCombined64Merge(unique_buyers) AS distinct_buyers,
    countMerge(order_count)            AS paid_orders
FROM analytics.hourly_revenue_agg
WHERE tenant_id = 42
  AND hour_bucket >= now() - INTERVAL 30 DAY
GROUP BY country_code, day
ORDER BY day DESC;
```

**Keno eta production-ready:**

- `LowCardinality(String)` internally dictionary encoding use kore — `"US"`, `"BD"` er moto repeated string e 80%+ storage bachay ar `GROUP BY` accelerate kore.
- `DoubleDelta` codec timestamp er jonno delta-of-delta compression apply kore.
- `AggregatingMergeTree` + `uniqCombined64State` use koray 500 million row er `COUNT(DISTINCT customer_id)` query 15 second theke **8ms** e neme ashe, karon raw row scan korai lage na.
- `PARTITION BY toYYYYMM(event_time)` rakhay partition count controlled thake (12 per year); daily ba per-tenant partition dile ClickHouse e "too many parts" crash hoy.

### 4.2 Apache Iceberg Lakehouse DDL, Star Schema Query & Maintenance

Nicher SQL ta Trino / Spark SQL compatible Apache Iceberg table setup, SCD Type 2 dimensional join, Time Travel audit query, ar compulsory background compaction dekhaiche.

```sql
-- 1. Create an Iceberg v2 fact table on S3 with hidden partitioning and Merge-on-Read deletes.
CREATE TABLE lakehouse.sales.fact_orders (
    order_id          BIGINT,
    tenant_id         INT,
    customer_sk       BIGINT,         -- Surrogate key referencing SCD Type 2 dim_customers
    product_sk        BIGINT,
    country_code      VARCHAR,
    amount_usd        DECIMAL(12, 2),
    order_ts          TIMESTAMP(6) WITH TIME ZONE
)
WITH (
    format = 'PARQUET',
    format_version = 2,
    location = 's3://company-lakehouse-prod/sales/fact_orders/',
    partitioning = ARRAY['day(order_ts)', 'bucket(tenant_id, 16)'], -- Hidden partitioning: no extra partition column needed
    sorted_by = ARRAY['tenant_id', 'country_code', 'order_ts'],     -- Maximizes Parquet min/max pruning & RLE
    write_delete_mode = 'merge-on-read',                            -- Fast CDC/GDPR deletes via delete files
    write_target_file_size_bytes = 268435456                        -- 256 MB target Parquet file size
);

-- 2. Star schema query joining fact_orders with versioned SCD Type 2 dim_customers.
-- Notice: filtering on order_ts automatically prunes Iceberg daily partitions (hidden partitioning).
SELECT
    d.fiscal_quarter,
    c.customer_tier,
    p.category,
    COUNT(*)                AS total_orders,
    SUM(f.amount_usd)       AS total_revenue_usd
FROM lakehouse.sales.fact_orders f
JOIN lakehouse.sales.dim_customers c
  ON f.customer_sk = c.customer_sk
JOIN lakehouse.sales.dim_products p
  ON f.product_sk = p.product_sk
JOIN lakehouse.sales.dim_date d
  ON CAST(f.order_ts AS DATE) = d.full_date
WHERE f.order_ts >= TIMESTAMP '2026-01-01 00:00:00 UTC'
  AND f.order_ts <  TIMESTAMP '2026-04-01 00:00:00 UTC'
  AND f.tenant_id = 42
GROUP BY d.fiscal_quarter, c.customer_tier, p.category
ORDER BY total_revenue_usd DESC;

-- 3. Iceberg Time Travel: reproduce yesterday's exact numbers after a bad ETL job.
SELECT SUM(amount_usd) AS audited_revenue
FROM lakehouse.sales.fact_orders
FOR TIMESTAMP AS OF TIMESTAMP '2026-05-31 23:59:59 UTC'
WHERE tenant_id = 42;

-- 4. Mandatory Lakehouse hygiene (run via Airflow / Dagster daily):
-- Compact tiny Parquet files + merge MoR delete files into clean 256 MB files.
ALTER TABLE lakehouse.sales.fact_orders
EXECUTE optimize(file_size_threshold => '128MB')
WHERE order_ts >= CURRENT_TIMESTAMP - INTERVAL '7' DAY;

-- Expire snapshots older than 7 days so S3 storage bill does not grow forever.
ALTER TABLE lakehouse.sales.fact_orders
EXECUTE expire_snapshots(retention_threshold => '7d');
```

**Ekhane key engineering point gulo:**

- `partitioning = ARRAY['day(order_ts)', 'bucket(tenant_id, 16)']` holo Iceberg er **Hidden Partitioning** — query writer shudhu normal `order_ts` ar `tenant_id` filter korlei Iceberg manifest metadata check kore 99% irrelevant Parquet file skip kore.
- `sorted_by` Parquet row group gulo ke sort kore lekhe, tai compression ratio ar min-max skipping duitai peak performance dey.
- `optimize` ar `expire_snapshots` schedule na korle Merge-on-Read delete file jome query slow hobe ar old snapshot S3 cost 3x–5x bariye debe.

### 4.3 Production Micro-Batch Ingester for Columnar Stores (TypeScript)

Columnar store (ClickHouse, BigQuery Storage Write API, Iceberg) e kokhono HTTP request proti 1 ta row insert korben na — protiti insert ekta notun part/file create kore cluster crash koray. Nicher TypeScript batcher ta production pattern follow kore: memory te buffer kore, `MAX_BATCH_SIZE` ba `FLUSH_INTERVAL_MS` reach korle gzip-compressed batch pathay, timeout ar retry handle kore, ar shutdown e gracefully drain kore.

```ts
// clickhouse-batch-ingester.ts — micro-batching writer for columnar OLAP ingestion.
import { gzipSync } from 'node:zlib';

export interface OrderEvent {
  readonly tenant_id: number;
  readonly country_code: string;
  readonly category: string;
  readonly event_time: string; // ISO-8601 UTC string
  readonly order_id: string;
  readonly customer_id: number;
  readonly amount_cents: number;
  readonly status: 'created' | 'paid' | 'refunded';
}

interface BatcherConfig {
  readonly endpointUrl: string;      // e.g. https://ch.internal:8443
  readonly table: string;            // e.g. analytics.order_events
  readonly authHeader: string;       // Loaded from env / secret manager
  readonly maxBatchSize: number;     // 10_000 - 100_000 rows recommended
  readonly flushIntervalMs: number;  // 1_000 - 5_000 ms
  readonly requestTimeoutMs: number; // 10_000 ms
  readonly maxRetries: number;       // 3
}

const MAX_BUFFER_CAP = 200_000; // Hard backpressure limit to prevent OOM

export class ClickHouseBatchIngester {
  private buffer: OrderEvent[] = [];
  private timer: NodeJS.Timeout | null = null;
  private inflightFlush: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly config: BatcherConfig) {
    this.timer = setInterval(() => {
      void this.flush().catch((err) => {
        console.error('[CH-Ingester] Scheduled flush failed:', err);
      });
    }, config.flushIntervalMs);
    this.timer.unref();
  }

  public async enqueue(event: OrderEvent): Promise<void> {
    if (this.closed) {
      throw new Error('Ingester is closed; cannot enqueue new events');
    }
    if (this.buffer.length >= MAX_BUFFER_CAP) {
      // Apply backpressure instead of letting heap grow unbounded.
      throw new Error(`Backpressure: buffer reached hard cap (${MAX_BUFFER_CAP})`);
    }

    this.buffer.push(event);
    if (this.buffer.length >= this.config.maxBatchSize) {
      await this.flush();
    }
  }

  public async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    if (this.inflightFlush) {
      await this.inflightFlush;
      return;
    }

    // Swap buffer atomically so new incoming events do not block during network I/O.
    const batch = this.buffer;
    this.buffer = [];

    this.inflightFlush = this.sendWithRetry(batch).finally(() => {
      this.inflightFlush = null;
    });
    await this.inflightFlush;
  }

  public async shutdown(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
  }

  private async sendWithRetry(batch: readonly OrderEvent[]): Promise<void> {
    // JSONEachRow is newline-delimited JSON; gzip cuts wire payload by ~80%.
    const ndjson = batch.map((row) => JSON.stringify(row)).join('\n');
    const compressedPayload = gzipSync(Buffer.from(ndjson, 'utf8'));
    const query = encodeURIComponent(`INSERT INTO ${this.config.table} FORMAT JSONEachRow`);
    const url = `${this.config.endpointUrl}/?query=${query}`;

    for (let attempt = 1; attempt <= this.config.maxRetries; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: this.config.authHeader,
            'Content-Type': 'application/x-ndjson',
            'Content-Encoding': 'gzip',
          },
          body: compressedPayload,
          signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        });

        if (response.ok) return;

        const errBody = await response.text();
        const isRetryable = response.status === 429 || response.status >= 500;
        if (!isRetryable || attempt === this.config.maxRetries) {
          throw new Error(`ClickHouse HTTP ${response.status}: ${errBody}`);
        }
      } catch (err) {
        if (attempt === this.config.maxRetries) {
          // Re-queue failed batch to front (or route to a Dead Letter Queue in production).
          this.buffer.unshift(...batch);
          throw err;
        }
      }

      const backoffMs = 200 * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
}
```

**Keno ei pattern ta zaruri:**

- **Batching = columnar survival:** 50,000 events/sec jodi 1-row insert hoy, ClickHouse 50,000 parts/sec banate giye 10 second ei crash korbe (`Too many parts`). 10,000-row batch korle matro 5 parts/sec create hoy, ja background merge thread aramse handle kore.
- **Buffer swap + backpressure:** `const batch = this.buffer; this.buffer = []` non-blocking swap ensure kore, ar `MAX_BUFFER_CAP` memory leak (OOM) atkay jodi downstream OLAP cluster slow hoy.
- **Gzip over HTTP:** Columnar batch e repeated JSON key ar value thake, tai wire e gzip 75–85% network bandwidth bachay.

## 5. System Designer's Trade-offs

Kon analytics engine niben sheta nirbhor kore 4 ta jinisher upor: **query latency SLO**, **concurrency (QPS)**, **join complexity**, ar **vendor lock-in / budget**.

| Engine | Architecture | Query Latency (p95) | Concurrency | Join Strength | Ops & Cost Model | Best Fit |
|---|---|---|---|---|---|---|
| **PostgreSQL (OLTP Row)** | Single primary + replicas, B-Tree row pages | 1–10ms (point), 10s–10m (100M scan) | Very high (OLTP) | Excellent | Low ops, cheap up to ~2 TB | Operational app transactions, small reporting (< 50M rows) |
| **ClickHouse** | MergeTree columnar (shared-nothing or SharedMergeTree on S3) | 10ms–500ms | High (100–2,000+ QPS) | Weak–Moderate (avoid huge many-to-many joins) | Cheapest compute/TB; moderate ops if self-hosted | Real-time user-facing dashboards, logs, observability, ad-tech |
| **BigQuery** | Serverless decoupled (Dremel slots + Colossus/Capacitor) | 1s–15s | Moderate–High (auto-scaled slots) | Strong (distributed shuffle) | Zero ops; pay-per-TB scanned or slot reservations | Ad-hoc petabyte BI, bursty analytics, GCP-native teams |
| **Snowflake** | 3-tier decoupled (Virtual Warehouses + S3 micro-partitions) | 500ms–10s | High (multi-cluster auto-scale) | Very Strong | Low ops; per-second compute + S3 storage | Enterprise BI, multi-team workload isolation, governance |
| **Amazon Redshift** | MPP RA3 (local NVMe cache + S3 managed storage) / Serverless | 500ms–10s | Moderate–High (WLM / Concurrency Scaling) | Very Strong | Medium ops; predictable reserved pricing | AWS-heavy stacks, Zero-ETL from Aurora/DynamoDB |
| **Iceberg Lakehouse (S3 + Trino/Spark/DuckDB)** | Open Parquet + Iceberg metadata on S3, pluggable engines | 1s–30s (Trino), ms on DuckDB (< 500 GB) | Engine-dependent | Strong (Trino/Spark) | Higher engineering ops; lowest storage cost, zero lock-in | Multi-engine AI/ML + BI on single PB-scale S3 copy |

### When to use Columnar Storage & OLAP Warehouses

- Apnar query gulo **millions to billions of rows** scan kore `SUM`, `COUNT`, `AVG`, `PERCENTILE`, ba `GROUP BY` compute kore.
- Protiti query table er 50–200 ta column er moddhe shudhu **3–8 ta column** touch kore.
- Analytical reporting traffic ke operational OLTP database theke physically isolate korte chan jate production checkout ba API p99 affect na hoy.
- Multi-year historical data (TBs to PBs) cost-effectively retain korte chan (5x–15x compression + cheap S3 storage).

### When NOT to use Columnar Storage & OLAP Warehouses

- **Transactional OLTP workloads:** High-frequency single-row `INSERT`, `UPDATE`, `DELETE`, ba `SELECT * WHERE id = ?` — row-oriented PostgreSQL/MySQL/DynamoDB 10x–100x better ([The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape)).
- **Small datasets (< 50 GB / < 20M rows):** Ekta properly indexed PostgreSQL read replica ba materialized view diyei kaj chole — extra ETL pipeline, CDC lag, ar second database maintain korar dorkar nai.
- **Full-text relevance search:** Fuzzy keyword search, stemming, ar BM25 ranking er jonno Elasticsearch/OpenSearch use korun ([Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)).
- **Strict read-your-own-write transactional consistency:** OLAP pipeline e CDC/micro-batch lag (1s to 15m) normal; financial ledger balance check OLAP e korben na.

### Pros

- **10x–100x faster analytical scans:** Column pruning, zone maps, compression, ar SIMD vectorized execution eksathe kaj kore.
- **5x–20x storage reduction:** Homogeneous sorted columns extreme compression ratio dey.
- **Decoupled compute & storage (modern cloud OLAP & lakehouses):** Storage PB scale e barleo compute bill idle thakle $0 e namano jay ([Cloud Cost Optimization (FinOps)](/track-11-devops-cloud/09-cloud-cost-optimization)).
- **Workload isolation:** Finance BI query ba ML feature scan production OLTP app ke kokhono slow kore na.

### Cons

- **Eventual freshness (data lag):** OLTP -> CDC/Kafka -> Warehouse pipeline e seconds theke minutes lag thake.
- **Expensive point mutations:** Single-row `UPDATE`/`DELETE` columnar block ba Parquet file rewrite trigger kore (write amplification).
- **Operational & ETL complexity:** Schema sync, CDC monitoring, backfill, compaction, ar data quality testing manage korte hoy.
- **Surprise cloud bills:** Unbounded `SELECT *` on BigQuery ba auto-suspend bhule jawa Snowflake XL warehouse ek weekend e $10,000+ burn korte pare.

### Alternatives

- **PostgreSQL Read Replica + Materialized Views + `pg_partman`:** Startup ba < 100 GB data scale e zero new infrastructure diye 80% reporting need solve hoy.
- **DuckDB (Embedded In-Process OLAP):** 1 GB–500 GB Parquet/Iceberg dataset er jonno distributed cluster charai single modern VM (e.g., 32 vCPU, 128 GB RAM) e vectorized columnar SQL chalay — onek khetre Snowflake/BigQuery er cheye 10x sosta ar faster!
- **TimescaleDB / Prometheus TSDB:** Pure sensor/metric monitoring workload er jonno specialized time-series store bhalo fit ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Single-row inserts ("Too many parts" & Small Files Problem).**
  *Symptom:* ClickHouse throw kore `DB::Exception: Too many parts (300)` ar writes reject hoy; othoba Iceberg/Trino query 50 GB data scan korte 4 minute ney karon S3 te 500,000 ta 100 KB Parquet file jome gese.
  *Root cause:* Application microservice direct protiti HTTP request e 1 row insert korche, kono batching ba compaction chara.
  *Fix:* Writes always micro-batch korun (10,000–100,000 rows per flush, ClickHouse `async_insert` ba Kafka/batcher buffer use kore) ar Iceberg e daily `optimize` compaction job chalun jate target file size 128–512 MB thake.

- **Running `SELECT *` on columnar warehouses (Bill Shock).**
  *Symptom:* Ekta chhoto ad-hoc debug query BigQuery te 12 TB scan kore $75 kete nilo, ar dashboard latency 20x bere gelo.
  *Root cause:* Columnar store e `SELECT *` shob 150 ta column (including multi-KB JSON payload) disk theke read ar decompress kore — columnar advantage puro destroy hoye jay.
  *Fix:* Shobshomoy explicit column list likhun, `LIMIT` shudhu output komay (scan komay na!), BigQuery te `maximum_bytes_billed` guardrail set korun, ar partition filter mandatory (`require_partition_filter = true`) korun.

- **Wrong `ORDER BY` / Clustering Key order.**
  *Symptom:* 500 GB table e `WHERE tenant_id = 42 AND event_time >= ...` query 90% granule scan korche ar 8 second nicche.
  *Root cause:* Engineer `ORDER BY (event_time, tenant_id)` diyeche — millisecond timestamp high-cardinality howay protiti granule e `tenant_id = 42` chhoriye gese, zone map kono block prune korte parche na.
  *Fix:* `ORDER BY` / clustering key te **frequently filtered low-cardinality column age, time bucket majhe, high-cardinality ID sheshe** rakhun — e.g., `(tenant_id, toStartOfHour(event_time), order_id)`.

- **Treating an OLAP warehouse like OLTP with frequent row-level `UPDATE` / `DELETE`.**
  *Symptom:* ClickHouse background mutation queue 5,000+ pending job e stuck, CPU 100%, disk full; othoba Snowflake credit consumption 4x jump koreche.
  *Root cause:* Order status change (`pending` -> `paid` -> `shipped`) handle korar jonno protiti event e `UPDATE orders SET status = ... WHERE order_id = ?` chalano hocche.
  *Fix:* Append-only event pattern follow korun. ClickHouse e `ReplacingMergeTree(updated_at)` ba versioned insert use korun; Iceberg e `merge-on-read` + scheduled compaction use korun; Snowflake/BigQuery te hourly batch `MERGE` chalun.

- **Unbounded Iceberg snapshots & Snowflake Time Travel storage bloat.**
  *Symptom:* Active table size 5 TB, kintu monthly S3 storage bill ashche 45 TB er.
  *Root cause:* Protiti minute e streaming commit notun snapshot create korche, ar purono Parquet/delete file expire ba orphan-cleanup kora hoy nai.
  *Fix:* Automated daily `expire_snapshots` (e.g., 7-day retention) ar weekly `remove_orphan_files` job setup korun; Snowflake e high-churn staging table gulo `TRANSIENT` banan (Time Travel 0–1 day, zero Fail-safe cost).

- **High-cardinality distributed shuffle joins in OLAP.**
  *Symptom:* Dui-ta 1 billion row fact table join korte giye ClickHouse OOM crash korlo ba Trino/Redshift query 15 minute dhore network shuffle e atke roilo.
  *Root cause:* 3NF OLTP mindset niye warehouse design kora hoyeche — runtime e billion-row fact-to-fact join chalano hocche.
  *Fix:* ETL/dbt pipeline e age thekei **Star Schema** (chhoto dimension table broadcast join) ba **One Big Table (OBT)** build korun; ClickHouse e frequent lookup er jonno in-memory **Dictionaries** ba **Materialized Views** use korun ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)).

### 1-Minute Cheat Sheet

- **OLTP vs OLAP:** OLTP = fast point read/write on few rows (B-Tree, row store); OLAP = heavy scan/aggregation on billions of rows (columnar store). Never run BI queries on your OLTP primary.
- **Columnar I/O advantage:** 40-column table er 2 ta column query korle 95%+ disk I/O skip hoy; **Late Materialization** matching row-ID chara baki column decompress-i kore na.
- **Compression superpowers:** Homogeneous + sorted column values enable **Dictionary Encoding**, **RLE**, **Delta-of-Delta**, ar **Bit-Packing** -> 5x–20x storage reduction.
- **Vectorized Execution + SIMD:** Volcano tuple-at-a-time model er bodole 1,024–65,536 element er vector L1/L2 CPU cache e niye AVX2/AVX-512 SIMD diye parallel process kore.
- **Zone Maps (Min-Max Indexes):** Protiti granule / micro-partition / row group er `min`/`max` metadata diye 95–99% irrelevant block disk e touch na korei skip hoy.
- **Dimensional Modeling:** **Star Schema** (Fact + 1-hop Dimensions + SCD Type 2 for history) standard BI choice; **OBT** maximizes ClickHouse/BigQuery speed; **Snowflake Schema** er extra join ajkal kom dorkar.
- **Engine cheat-pick:** Real-time user-facing analytics (p99 < 100ms, high QPS) -> **ClickHouse**; zero-ops serverless PB BI -> **BigQuery**; multi-team enterprise isolation -> **Snowflake**; AWS/Aurora Zero-ETL -> **Redshift**; zero vendor lock-in multi-engine -> **Parquet + Iceberg Lakehouse**.
- **Parquet + Iceberg:** Parquet = Row Groups (128–256 MB) + Column Chunks + Footer stats; Iceberg = atomic Catalog CAS commits, Hidden Partitioning, Partition/Schema Evolution, Time Travel, CoW vs MoR.
- **Golden ingestion rule:** Always batch writes (10k–100k rows) — single-row inserts kill ClickHouse ("Too many parts") and Iceberg (small files).
- **Golden query rule:** Never run `SELECT *` on columnar stores, filter on partition/sort keys, and schedule Iceberg `optimize` + `expire_snapshots` maintenance.
