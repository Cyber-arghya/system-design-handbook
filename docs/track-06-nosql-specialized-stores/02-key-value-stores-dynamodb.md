---
title: "Key-Value Stores & DynamoDB"
description: "Partition and sort keys, single-table design, GSIs/LSIs, capacity modes, hot partitions, conditional writes, ACID transactions, TTL, and Streams."
---

# Key-Value Stores & DynamoDB

> Jokhon apnar database e 100 terabyte data ar 1 million request per second ashe, kintu p99 latency ekhono 10ms er niche rakhte hoy — tokhon relational JOIN chhere key-value store ar DynamoDB er access-pattern-first design e ashte hoy.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Consistency Models](/track-09-distributed-systems/03-consistency-models)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta boro e-commerce platform er shopping cart, session store, ar order status service chalacchen. Normal dine 5,000 requests per second (RPS) thake, kintu Eid ba Black Friday flash sale shuru holei 10 second er moddhe traffic 250,000 RPS e jump kore. Apni jodi ekta traditional single-primary relational database e ei workload rakhen, tahole tinti jinish eksathe bhenge pore:

- **Connection pool exhaustion ar CPU spike:** 250,000 concurrent request e B-tree index traversal, MVCC visibility check, ar multi-table JOIN korte giye primary database er CPU 100% e atke jay.
- **Unpredictable tail latency:** Table e 100 million row thakle ar 10 billion row thakle query planner er behavior ar buffer pool hit ratio change hoye jay — p99 latency 15ms theke 2.4s e chole jay.
- **Painful manual sharding:** Scale korar jonno apnake manual sharding logic likhte hoy, cross-shard rebalancing korte hoy, ar schema migration e downtime risk nite hoy.

Ei problem er solution holo **Key-Value (KV) Store** — jekhane data store kora hoy ekta giant distributed hash map er moto: apni ekta unique **key** diben, database O(1) lookup e tar **value** ferot dibe. Kono ad-hoc JOIN nai, kono full-table query planner surprise nai.

Ekta real-world analogy dei: ekta boro airport er luggage cloakroom bhabun. Apni bag joma dile apnake ekta token number (`PK = "BAG#84920"`) dey. Pherot newar shomoy apni bolen na "lal rong er bag ta khuje din jeta 2 ghonta age rekhechilam" (eta relational ad-hoc query). Apni direct token number den, staff exact shelf e giye 3 second e bag ber kore dey — cloakroom e 50 ta bag thakuk ba 50,000 ta bag thakuk, shomoy same thake.

**Amazon DynamoDB** holo ei key-value paradigm er production-grade, fully managed serverless evolution. Pure key-value store (jemon simple Memcached ba basic key-blob lookup) er theke DynamoDB ek dhap egiye: eti **key-value + wide-column / document hybrid** model dey, jekhane ekta partition key er niche sorted items rakha jay, secondary indexes banano jay, ACID transaction kora jay, ar automatic partitioning diye single-digit millisecond latency maintain kora jay — apnar table 10 MB hok ba 100 TB hok.

Real-world e Amazon.com nijer Prime Day e DynamoDB te 100M+ requests per second handle kore single-digit millisecond latency te. Duolingo billions of learner progress records, Lyft ride-tracking state, ar Disney+ user watchlists DynamoDB te chalay — karon tader access patterns predictable ar scale massive.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay kivabe ekta DynamoDB API call (Read ba Write) client theke Request Router hoye exact Storage Partition e pouchay, ar kivabe replication, GSI updates, ar Streams kaj kore.

```mermaid
flowchart LR
  CLIENT["App Service (AWS SDK)"] --> ROUTER["Request Router Fleet (Stateless)"]
  ROUTER -. "lookup partition map" .-> META["Partition Metadata Service (Cached)"]
  ROUTER -. "check quota" .-> GAC["Global Admission Control (GAC)"]
  ROUTER --> P1L["Partition 1 Leader (AZ-1 B-Tree + WAL)"]
  P1L --> P1R2["Partition 1 Replica (AZ-2)"]
  P1L --> P1R3["Partition 1 Replica (AZ-3)"]
  ROUTER --> P2L["Partition 2 Leader (AZ-2 B-Tree + WAL)"]
  P2L --> P2R1["Partition 2 Replica (AZ-1)"]
  P2L --> P2R3["Partition 2 Replica (AZ-3)"]
  P1L -. "async replication" .-> GSI["GSI Partitions (Separate Storage)"]
  P1L -. "ordered CDC log" .-> STREAM["DynamoDB Streams (24h Shard Log)"]
  STREAM --> LAMBDA["Lambda / EventBridge Consumers"]
```

**Diagram walkthrough:**

- **Request Router Fleet:** Client kono database connection pool open kore na — HTTPS over REST API te stateless Request Router fleet e request pathay. Router authentication (IAM SigV4) ar authorization check kore.
- **Partition Metadata Service:** Router partition key ke hash kore cached metadata table theke ber kore kon physical partition (ar tar leader storage node kon AZ te) ei key ta own kore. Metadata cache hit rate 99.9%+ hoy, tai routing overhead sub-millisecond thake.
- **Global Admission Control (GAC):** Table-level throughput budget (RCU/WCU) token-bucket system diye centrally coordinate kore, jate burst traffic handle hoy ar runaway cost ba noisy neighbor problem na hoy.
- **Storage Nodes (3-AZ Replication):** Protiti physical partition tinti Availability Zone (AZ) e replicated thake. Protiti partition er ekta **Paxos-elected Leader** thake ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)). Write request age Leader er Write-Ahead Log (WAL) ar B-tree e lekha hoy, tarpor at least ekta follower AZ confirm korle (2 out of 3 quorum) client ke `200 OK` ferot dey.
- **Read Consistency Path:** Strongly consistent read shobshomoy **Leader** theke serve hoy. Eventually consistent read jekono ekti replica (Leader ba Follower) theke randomly serve hoy — tai khoroch ordhek (0.5 RCU) ar read throughput beshi.
- **Async Fan-out (GSI & Streams):** Base partition e write commit howar por background e asynchronously **Global Secondary Index (GSI)** partitions update hoy ar **DynamoDB Streams** shard e change event append hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Partition Key, Sort Key, and Item Collections

DynamoDB te kono fixed table schema nai — shudhu **Primary Key** upfront define korte hoy. Baki attribute gulo protiti item e alada hote pare (schemaless attributes, max item size **400 KB**). Primary key dui dhoroner:

1. **Simple Primary Key (`PK` only):** Pure key-value model. Protiti item ekta unique Partition Key diye identify hoy (jemon `PK = "SESSION#9a8f2c"`). Shudhu exact lookup (`GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`) kora jay.
2. **Composite Primary Key (`PK` + `SK`):** Partition Key (`PK`) + Sort Key (`SK`). Ekoi `PK` er under e onek gulo item thakte pare, jader unique identity holo `(PK, SK)` pair. Ei group of items ke **Item Collection** bole.

Under the hood, jokhon apni ekta item write koren:

1. DynamoDB apnar `PK` er upor ekta internal hash function chalay (`hash(PK)`).
2. Hash output decide kore kon **physical storage partition** (max **10 GB** data, max **3,000 RCU**, max **1,000 WCU**) e item ta jabe.
3. Oi partition er bhitore items gulo `SK` onujayi **B-tree** te sorted order e store hoy ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

Ei B-tree sorting er karonei apni ekta `PK` er bhitore ultra-fast **Range Queries** (`Query` API) chalate paren:
- `SK = "PROFILE"` (exact match)
- `SK begins_with("ORDER#2026-")` (prefix match — hierarchical data er jonno gold)
- `SK BETWEEN "2026-01-01" AND "2026-01-31"` (time range)
- `ScanIndexForward: false` + `Limit: 20` (latest 20 orders in reverse order)

**`Query` vs `Scan` — golden rule:**
- `Query` shobshomoy exact `PK` diye **ekta** physical partition e hit kore — O(log N + k) time, predictable single-digit ms latency.
- `Scan` table er **protiti physical partition** er protiti item pore. 500 GB table e `Scan` chalale apnar RCU budget seconds e shesh hoye jabe ar onno production request throttle hobe. Production online request path e `Scan` kokhono use korben na.

### 3.2 Single-Table Design

Relational database e amra data normalize kori (`users`, `orders`, `order_items` alada table) ar read time e `JOIN` kori. Kintu DynamoDB e server-side `JOIN` nai — karon distributed shards er moddhe arbitrary JOIN korle single-digit millisecond guarantee bhenge jay.

Tar bodole, DynamoDB e **access-pattern-first modeling** ([The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape)) use kore **Single-Table Design** kora hoy: multiple related entity type ke **ekta table** e rakha hoy, generic key names (`PK`, `SK`) ar entity-prefixed values diye, jate related items gulo **ekoi Item Collection** e physically pashapashi store hoy ("pre-joined on disk").

Dhorun e-commerce app e amader 3 ta access pattern ache:
1. Fetch customer profile + tader recent orders (ekta request e).
2. Fetch specific order + tar shob line items (ekta request e).
3. Fetch all orders by status (`PENDING`, `SHIPPED`) sorted by timestamp.

Single-table layout ta dekhte erokom hobe:

| Entity | `PK` | `SK` | `GSI1PK` | `GSI1SK` | Domain Attributes |
|---|---|---|---|---|---|
| Customer | `CUST#u101` | `PROFILE` | — | — | `name`, `email`, `tier` |
| Order | `CUST#u101` | `ORDER#2026-12-19#o55` | `STATUS#PENDING` | `2026-12-19T10:15:00Z#o55` | `totalCents`, `currency` |
| Order Item | `ORDER#o55` | `ITEM#sku-88` | — | — | `qty`, `unitPriceCents` |
| Order Header (dup/ptr) | `ORDER#o55` | `METADATA` | — | — | `customerId`, `status` |

Ekhon dekhun magic ta:
- **Access Pattern 1:** `Query(PK = "CUST#u101")` — ekta single partition read e customer er `PROFILE` + shob `ORDER#...` items eksathe chole ashe, p99 5ms e!
- **Access Pattern 2:** `Query(PK = "ORDER#o55")` — ekta query te order er `METADATA` + shob `ITEM#...` line items chole ashe.
- **Access Pattern 3:** `Query(IndexName = "GSI1", GSI1PK = "STATUS#PENDING", ScanIndexForward = true)` — pending orders chronological order e chole ashe.

**Inverted Index pattern (Many-to-Many):** Dhorun Students ar Courses er many-to-many relation ache. Base table e `PK = "STUDENT#s1"`, `SK = "COURSE#c9"` rakhle apni 1 student er shob course pete paren. Ar `GSI1` e key ulte dile (`GSI1PK = "COURSE#c9"`, `GSI1SK = "STUDENT#s1"`) 1 course er shob student pete paren — ekta extra table chharai!

**Kobe Single-Table Design korben NA?** Single-table design silver bullet na. Microservices architecture e alada bounded context (jemon Billing service ar Notification service) er jonno alada table rakha bhalo — jate IAM permission, backup policy, cost attribution, ar independent deployment clean thake. Single-table best kaaj kore **ekta service er bhitore** tightly coupled entities pre-join korar jonno.

### 3.3 Secondary Indexes: GSIs vs LSIs

Base table er `(PK, SK)` shudhu ekta primary access pattern support kore. Onno attribute diye query korte gele **Secondary Index** lage. DynamoDB dui dhoroner index dey:

| Feature | Local Secondary Index (LSI) | Global Secondary Index (GSI) |
|---|---|---|
| Partition Key | Base table er **same `PK`** must | **Jekono attribute** `PK` hote pare |
| Sort Key | Different `SK` | Optional, different `SK` |
| Creation & Deletion | Shudhu **table creation er shomoy** (pore change kora jay na) | Jekono shomoy add ba delete kora jay |
| Max Count per Table | 5 | 20 (soft limit, support ticket diye barano jay) |
| Consistency | **Strongly Consistent** ar Eventually Consistent dutoi | **Shudhu Eventually Consistent** (async replication) |
| Throughput Billing | Base table er RCU/WCU share kore | Separate provisioned WCU/RCU (ba On-Demand per-request) |
| Item Collection Limit | **Hard 10 GB cap** per `PK` value | Kono 10 GB item collection limit nai |

**Tinti critical GSI internals ja production e jantei hobe:**

1. **Sparse Indexes:** DynamoDB shudhu oi items gulokei GSI te copy kore jader moddhe GSI er key attributes present ache. Dhorun apnar 50 million order er moddhe matro 12,000 order `"DISPUTED"` state e ache. Apni jodi shudhu disputed order gulotei `disputedAt` attribute set koren ar tar upor GSI banan, tahole GSI te shudhu 12,000 item thakbe (99.97% storage ar write cost save!).
2. **Attribute Projections:** GSI bananor shomoy `KEYS_ONLY` (shobcheye sosta), `INCLUDE` (specific attributes), ba `ALL` (puro item copy — double storage cost) choose kora jay. `KEYS_ONLY` use kore pore base table theke `BatchGetItem` korle extra round-trip ar RCU lage — tai frequent queries e `INCLUDE` best balance dey.
3. **GSI Backpressure (Write Stalling):** GSI base table theke asynchronously replicate hoy, kintu tader majhe ekta finite internal buffer ache. Jodi GSI er provisioned WCU base table er write rate er theke kom hoy, tahole buffer full hoye jay ar DynamoDB **base table er writes o throttle kore dey**! Ei jonno Provisioned mode e GSI er WCU base table er projection-adjusted write rate er soman ba beshi rakhte hoy.

**Modern recommendation:** 95% production use case e **GSI** use korun, **LSI avoid korun** — karon LSI er 10 GB item collection hard limit ekbar hit korle oi `PK` te ar kono write ney na, ar LSI pore drop kora jay na. Shudhu tokhon-i LSI nin jokhon same `PK` te alternate sort order e **strongly consistent read** strictly mandatory ar apni 100% sure je item collection kokhono 10 GB cross korbe na.

### 3.4 Capacity Modes, Billing Math & Adaptive Capacity

DynamoDB te throughput measure kora hoy **Read Capacity Units (RCU)** ar **Write Capacity Units (WCU)** diye (On-Demand mode e eder **RRU** ar **WRU** bole):

- **1 WCU / WRU** = 1 standard write per second, item size up to **1 KB** (rounded up; 1.2 KB item = 2 WCU). Transactional write = **2 WCU per KB**.
- **1 RCU / RRU** = 1 strongly consistent read per second up to **4 KB**, OR **2 eventually consistent reads** per second up to 4 KB (0.5 RCU each). Transactional read = **2 RCU per 4 KB**.
- **Query/Scan billing catch:** Billing hoy **read kora total raw bytes** er upor, `FilterExpression` apply howar **age**. Ekta `Query` jodi 400 KB data pore ar `FilterExpression` diye shudhu 2 KB item return kore, apnake **100 RCU** (strongly consistent) ba **50 RCU** (eventually consistent) pay korte hobe!

**Dui ta Capacity Mode:**

1. **Provisioned Mode (+ Auto Scaling):** Apni upfront WCU/RCU reserve koren. Predictable, steady workload er jonno cheapest (Reserved Capacity kinle up to 53%–76% discount). Unused capacity up to **5 minutes (300 seconds)** burst bucket e joma thake short spike absorb korar jonno.
2. **On-Demand Mode:** Pay-per-request, kono capacity planning nai. Unpredictable ba spiky traffic er jonno best. Historically On-Demand er ekta trap chilo: instantaneous traffic 2x previous peak er beshi jump korle throttling hoto (up to 30 min lagto scale korte). Modern DynamoDB te **Warm Throughput** feature eshe gese — apni table create korar shomoy ba flash sale er age explicit pre-warm throughput (jemon 100,000 RRU / 50,000 WRU) set korte paren jate instant traffic spike e zero throttling hoy. Pasapashi **Max Throughput** guardrail set kore runaway billing atkano jay.

**Adaptive Capacity & Split-for-Heat:**
Ager diner DynamoDB te 10,000 WCU ke 10 ta partition e soman bhabe 1,000 WCU kore bhag kora hoto ("throughput dilution"). Ekhon DynamoDB te **instant Adaptive Capacity** ar **Split-for-Heat** built-in ache:

- Jodi table e 10,000 WCU thake ar 100 ta partition thake (average 100 WCU per partition), kintu Partition 7 hothat 900 WCU traffic pay, Adaptive Capacity **instantly** unused table capacity borrow kore Partition 7 ke 900 WCU porjonto serve korte dey — kono throttling chharai.
- Jodi Partition 7 e sustained high traffic thake ar multiple `PK` values oi partition share kore, DynamoDB background e automatically Partition 7 ke **split-for-heat** kore 2 ta physical partition e bhag kore dey, jate protiti partition abar 1,000 WCU / 3,000 RCU ceiling pay.

### 3.5 Hot Partitions & Write Sharding

Adaptive capacity ar split-for-heat er ekta **physical ceiling** ache: **ekta single Partition Key (`PK`) value kokhono split kora jay na.** Ekta single `PK` shobshomoy ekta physical partition ei thakbe, jar hard limit:
- **Max 1,000 WCU** per second (1 KB items)
- **Max 3,000 RCU** per second (4 KB strongly consistent items, ba 6,000 eventually consistent)

Jodi ekta single `PK` ei limit cross kore — jemon flash sale e 15,000 user eksathe `PK = "PRODUCT#iphone17"` update korche, ba sob logs `PK = "DATE#2026-12-19"` e write hocche — tahole apni `ProvisionedThroughputExceededException` (hot partition throttling) khaben, jodio apnar table e 90% capacity unused thake!

```mermaid
flowchart TD
  W["10,000 writes/sec for Item X"] --> SHARD["Write Sharding Logic (suffix 0..15)"]
  SHARD --> S0["PK: ITEM#X#0 (Partition A - 625 WCU)"]
  SHARD --> S1["PK: ITEM#X#1 (Partition B - 625 WCU)"]
  SHARD --> S15["PK: ITEM#X#15 (Partition P - 625 WCU)"]
  S0 -. "DynamoDB Streams" .-> AGG["Async Aggregator Worker"]
  S1 -. "DynamoDB Streams" .-> AGG
  S15 -. "DynamoDB Streams" .-> AGG
  AGG --> SUM["PK: ITEM#X#TOTAL (Summary Item)"]
```

**Hot Partition Mitigation Strategies:**
1. **High-Cardinality Partition Key:** Low-cardinality key (`status`, `country`, `date`) kokhono `PK` banaben na. Use `userId`, `orderId`, ba `tenantId#deviceId`.
2. **Write Sharding (Random or Calculated Suffix):** Ekta hot key ke `N` ta logical shard e bhag korun (`VOTE#candidateA#0` theke `VOTE#candidateA#15`). 16 ta shard mane 16,000 WCU capacity! Read time e scatter-gather kore 16 ta shard sum korte paren, athoba DynamoDB Streams diye asynchronously ekta summary item update korte paren.
3. **Read Caching for Hot Reads:** Celebrity profile ba homepage config er moto read-heavy hot key te **DAX (DynamoDB Accelerator)** ba **ElastiCache Redis** ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)) boshan. Cache hit ratio 99% hole 100,000 RPS read DynamoDB te matro 1,000 RPS hoye pouchay.
4. **Detection:** **CloudWatch Contributor Insights for DynamoDB** enable korun — eta real-time e dekhay exactly kon `PK` values gulo shobcheye beshi traffic ar throttling create korche.

### 3.6 Conditional Writes & ACID Transactions

Distributed database e race condition atkanor jonno lock na niyei DynamoDB dui ta powerful atomic mechanism dey:

**1. Conditional Writes (Single-Item Compare-and-Swap):**
`PutItem`, `UpdateItem`, ba `DeleteItem` er sathe `ConditionExpression` dile DynamoDB leader storage node item ta atomically evaluate kore ar condition true holei write apply kore:
- **Prevent duplicates / Idempotency:** `ConditionExpression: "attribute_not_exists(PK)"` ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
- **Optimistic Concurrency Control (OCC):** `ConditionExpression: "version = :expected"` + `UpdateExpression: "SET balance = :newBal, version = version + :one"`. Dui ta concurrent worker same version porle ekjon succeed korbe, onno jon `ConditionalCheckFailedException` peye retry korbe.
- **Guardrail Decrement:** `ConditionExpression: "availableStock >= :qty"` + `UpdateExpression: "SET availableStock = availableStock - :qty"`. Stock kokhono negative hobe na.

Note: Failed conditional write o **WCU consume kore** (item size onujayi), karon leader storage node ke disk theke item read kore condition evaluate korte hoy. Ar simple `ADD count :inc` (Atomic Counter) idempotent **na** — network timeout e SDK retry korle counter dui bar increment hoye jabe! Financial ba inventory logic e atomic counter er bodole idempotency key + conditional write/transaction use korun.

**2. DynamoDB Transactions (`TransactWriteItems` & `TransactGetItems`):**
Jokhon multiple item (ba multiple table) eksathe all-or-nothing ACID guarantee te update korte hoy — jemon Wallet A theke debit + Wallet B te credit + Ledger entry insert ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)) — tokhon `TransactWriteItems` use kora hoy.

Under the hood, DynamoDB ekta **Two-Phase Commit (2PC)** transaction coordinator chalay:
- **Phase 1 (Prepare):** Coordinator protiti target partition leader ke prepare request pathay. Leader gulo condition check kore ar item e ongoing transaction reservation mark kore. Kono ekta condition fail korle ba concurrent transaction conflict hole puro transaction abort hoy (`TransactionCanceledException` with `CancellationReasons` array).
- **Phase 2 (Commit):** Shob partition prepare confirm korle coordinator commit request pathay ar write finalize hoy.

```mermaid
sequenceDiagram
  participant App as Order Service
  participant Coord as Transaction Coordinator
  participant InvP as Inventory Partition
  participant OrdP as Order Partition

  App->>Coord: TransactWriteItems (ClientRequestToken)
  Coord->>InvP: Phase 1 Prepare (check stock >= qty)
  Coord->>OrdP: Phase 1 Prepare (check order not exists)
  InvP-->>Coord: Prepared OK
  OrdP-->>Coord: Prepared OK
  Coord->>InvP: Phase 2 Commit (decrement stock)
  Coord->>OrdP: Phase 2 Commit (insert order)
  InvP-->>Coord: Committed
  OrdP-->>Coord: Committed
  Coord-->>App: 200 OK
```

**Transaction Limits & Cost:**
- Max **100 items** ba **4 MB** total data per transaction (same AWS region & account).
- Cost: **2x WCU / 2x RCU** (prepare + commit dui phase er jonno) ar single-item call er cheye ~2x latency.
- Built-in idempotency: `ClientRequestToken` pass korle 10 minute er bhitore same request retry hole DynamoDB duplicate execute na kore original success response ferot dey.
- Cross-service long-running workflows er jonno DynamoDB transaction er bodole Saga pattern use korun ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

### 3.7 TTL (Time to Live) & DynamoDB Streams

**Time to Live (TTL):**
Session token, OTP, idempotency record, ba 90-day old audit event automatic delete korar jonno table e ekta numeric epoch-seconds attribute (jemon `expiresAt = 1798761600`) ke TTL attribute hisebe configure kora jay.
- **Cost:** TTL deletion **completely free (0 WCU)**!
- **Critical caveat:** TTL background e best-effort asynchronous sweep kore — AWS SLA onujayi expired item typically minutes theke **up to 48 hours** (kono kono khetre koyek din) pore delete hoy. Tai expired item query result e ashte pare! Application code e `expiresAt > now` check ba `FilterExpression` rakha mandatory.
- **Bonus pattern:** TTL delete event DynamoDB Stream e `REMOVE` event hisebe emit hoy (`userIdentity.principalId = "dynamodb.amazonaws.com"`). Eta use kore serverless **delayed job scheduler** banano jay (jemon "order unpaid hole 15 minute por auto-cancel") — jodio timing precision minute-level, sub-second na.

**DynamoDB Streams (Built-in CDC):**
DynamoDB Streams holo table er protiti item-level mutation (`INSERT`, `MODIFY`, `REMOVE`) er ekta strictly ordered, shard-based **Change Data Capture (CDC)** log ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

- **Retention:** Exactly **24 hours**.
- **Stream View Types:** `KEYS_ONLY`, `NEW_IMAGE` (post-write item), `OLD_IMAGE` (pre-write item), `NEW_AND_OLD_IMAGES` (diff ber korar jonno best).
- **Ordering & Delivery:** Ekoi item key er jonno events strictly write order e ashe. Delivery holo **at-least-once** — tai consumer (Lambda / EventBridge Pipes) ke oboshshoi **idempotent** hote hobe.
- **Consumer Limit:** Ekta DynamoDB Stream shard e max **2 ta concurrent consumer** read korte pare (throttling avoid korte). Apnar jodi 2 er beshi independent consumer lage ba 24 hours er beshi retention (up to 365 days) lage, tahole DynamoDB er native **Kinesis Data Streams integration** enable korun.

Real-world e DynamoDB Streams diye amra dual-write bug chharai:
1. Search engine sync kori (DynamoDB → Stream → Lambda → OpenSearch/Elasticsearch, [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)).
2. Analytics pipeline e data pathai (Stream → EventBridge Pipes / Firehose → S3 Parquet).
3. Sharded counters aggregate kori ar real-time notifications trigger kori.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Terraform Configuration: Production Single-Table Schema

Nicher Terraform (`hcl`) config ta ekta production-ready single-table DynamoDB setup define kore — jekhane composite primary key (`PK`, `SK`), ekta inverted/status GSI (`GSI1`), On-Demand billing with Warm Throughput + Max Throughput cost guardrail, TTL, DynamoDB Streams, ar Point-in-Time Recovery (PITR) configured ache.

```hcl
# dynamodb.tf — Production single-table DynamoDB with Warm Throughput, GSI, TTL, and Streams.

resource "aws_dynamodb_table" "commerce_core" {
  name             = "commerce-core-prod"
  billing_mode     = "PAY_PER_REQUEST" # On-Demand mode for spiky e-commerce traffic
  hash_key         = "PK"
  range_key        = "SK"
  stream_enabled   = true
  stream_view_type = "NEW_AND_OLD_IMAGES" # Needed for CDC diffing and audit trails

  # Pre-warm partitions before flash sales to avoid cold-start throttling
  warm_throughput {
    read_units_per_second  = 12000
    write_units_per_second = 4000
  }

  # Cost guardrail: cap runaway loops or DDoS amplification in On-Demand mode
  on_demand_throughput {
    max_read_request_units  = 50000
    max_write_request_units = 20000
  }

  # Only key attributes (base table + GSIs) are declared in DynamoDB schema
  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  attribute {
    name = "GSI1PK"
    type = "S"
  }

  attribute {
    name = "GSI1SK"
    type = "S"
  }

  # Sparse GSI: only items containing GSI1PK/GSI1SK are indexed (e.g., open orders)
  global_secondary_index {
    name            = "GSI1"
    hash_key        = "GSI1PK"
    range_key       = "GSI1SK"
    projection_type = "INCLUDE"
    non_key_attributes = [
      "customerId",
      "totalCents",
      "orderStatus",
      "createdAt"
    ]
  }

  # Free background cleanup for idempotency keys and ephemeral holds
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }

  # Continuous backups for 35 days (restore to any second)
  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled = true # AWS-owned or KMS CMK encryption at rest
  }

  tags = {
    Service     = "commerce-core"
    Environment = "production"
  }
}
```

**Banglish explanation:** Dekhun `attribute` block e shudhu `PK`, `SK`, `GSI1PK`, ar `GSI1SK` declare kora hoyeche — non-key attributes (`totalCents`, `email`) DynamoDB te upfront declare kora jay na. `warm_throughput` flash sale er age partitions pre-split kore rakhe, ar `on_demand_throughput` accidental infinite-loop bug theke USD 50,000 unexpected AWS bill atkay. `GSI1` e `projection_type = "INCLUDE"` use kora hoyeche jate `ALL` er moto storage double na hoy kintu order dashboard er shob field extra lookup chharai chole ashe.

### 4.2 TypeScript: Single-Table Query & Atomic ACID Checkout Transaction

Nicher TypeScript code ta AWS SDK v3 (`@aws-sdk/lib-dynamodb`) diye dui ta real production flow dekhae:
1. Ekta single `QueryCommand` e customer er `PROFILE` + tar recent orders fetch kora (item collection pre-join).
2. Ekta `TransactWriteCommand` diye atomically inventory decrement, order record insert, ar idempotency key lock kora — `ConditionExpression` ar `ClientRequestToken` shoho.

```ts
// order-repository.ts — Production DynamoDB single-table query & ACID transaction.
import { DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';

const TABLE_NAME = process.env.COMMERCE_TABLE_NAME ?? 'commerce-core-prod';
const REQUEST_TIMEOUT_MS = 2_000;
const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60; // 24 hours

const baseClient = new DynamoDBClient({
  region: process.env.AWS_REGION ?? 'ap-southeast-1',
  maxAttempts: 3, // Built-in exponential backoff with jitter
  requestHandler: {
    requestTimeout: REQUEST_TIMEOUT_MS,
  },
});

const docClient = DynamoDBDocumentClient.from(baseClient, {
  marshallOptions: { removeUndefinedValues: true },
});

export interface CustomerOverview {
  profile: Record<string, unknown> | null;
  recentOrders: Record<string, unknown>[];
}

export interface PlaceOrderInput {
  idempotencyKey: string;
  orderId: string;
  customerId: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

/**
 * Single-table pre-join: fetches customer profile + latest orders in 1 partition query.
 * Key layout:
 *   PK = CUST#<customerId>, SK = PROFILE
 *   PK = CUST#<customerId>, SK = ORDER#<isoDate>#<orderId>
 */
export async function getCustomerWithRecentOrders(
  customerId: string,
  maxItems = 25,
): Promise<CustomerOverview> {
  const result = await docClient.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: {
        ':pk': `CUST#${customerId}`,
      },
      // Descending SK puts "PROFILE" (alphabetically > "ORDER#") first, followed by newest orders
      ScanIndexForward: false,
      Limit: maxItems,
      ConsistentRead: false, // Eventually consistent = 0.5x RCU cost
    }),
  );

  const items = result.Items ?? [];
  let profile: Record<string, unknown> | null = null;
  const recentOrders: Record<string, unknown>[] = [];

  for (const item of items) {
    if (item.SK === 'PROFILE') {
      profile = item;
    } else if (typeof item.SK === 'string' && item.SK.startsWith('ORDER#')) {
      recentOrders.push(item);
    }
  }

  return { profile, recentOrders };
}

/**
 * Atomic checkout across 3 items using DynamoDB 2PC Transactions:
 *  1) Lock idempotency key (fails if already processed)
 *  2) Decrement SKU stock conditionally (fails if stock < quantity)
 *  3) Write order item (with sparse GSI1 keys for open-order tracking)
 */
export async function placeOrderAtomically(input: PlaceOrderInput): Promise<void> {
  const nowIso = new Date().toISOString();
  const expiresAtEpoch = Math.floor(Date.now() / 1000) + IDEMPOTENCY_TTL_SECONDS;
  const totalCents = input.quantity * input.unitPriceCents;

  try {
    await docClient.send(
      new TransactWriteCommand({
        // Guarantees idempotency on network retries for up to 10 minutes
        ClientRequestToken: input.idempotencyKey,
        TransactItems: [
          {
            Put: {
              TableName: TABLE_NAME,
              Item: {
                PK: `IDEMP#${input.idempotencyKey}`,
                SK: 'LOCK',
                orderId: input.orderId,
                createdAt: nowIso,
                expiresAt: expiresAtEpoch, // Auto-cleaned by DynamoDB TTL for 0 WCU
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          {
            Update: {
              TableName: TABLE_NAME,
              Key: {
                PK: `SKU#${input.sku}`,
                SK: 'INVENTORY',
              },
              UpdateExpression:
                'SET availableStock = availableStock - :qty, updatedAt = :now',
              ConditionExpression: 'availableStock >= :qty',
              ExpressionAttributeValues: {
                ':qty': input.quantity,
                ':now': nowIso,
              },
            },
          },
          {
            Put: {
              TableName: TABLE_NAME,
              Item: {
                PK: `CUST#${input.customerId}`,
                SK: `ORDER#${nowIso}#${input.orderId}`,
                GSI1PK: 'STATUS#PENDING', // Populated only while order is open (sparse GSI)
                GSI1SK: `${nowIso}#${input.orderId}`,
                entityType: 'ORDER',
                orderId: input.orderId,
                customerId: input.customerId,
                sku: input.sku,
                quantity: input.quantity,
                totalCents,
                orderStatus: 'PENDING',
                createdAt: nowIso,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
        ],
      }),
    );
  } catch (error: unknown) {
    if (error instanceof TransactionCanceledException) {
      const reasons = error.CancellationReasons ?? [];
      if (reasons[0]?.Code === 'ConditionalCheckFailed') {
        throw new Error(`Duplicate request detected for key: ${input.idempotencyKey}`);
      }
      if (reasons[1]?.Code === 'ConditionalCheckFailed') {
        throw new Error(`Insufficient inventory for SKU: ${input.sku}`);
      }
      throw new Error(
        `Checkout transaction cancelled: ${reasons.map((r) => r.Code).join(', ')}`,
      );
    }
    throw error;
  }
}
```

**Banglish explanation:** `getCustomerWithRecentOrders` e ekta smart sort-key trick dekha jacche: ASCII order e `"P"` (`PROFILE`) `"O"` (`ORDER#`) er pore ashe, tai `ScanIndexForward: false` dile prothom item tai hoy customer er `PROFILE`, ar tar thik porei thake shobcheye recent `ORDER#2026-...` items — kono JOIN chharai ekta single network call e! Ar `placeOrderAtomically` e `CancellationReasons` array index exactly `TransactItems` er order match kore: index `0` fail hole duplicate request, index `1` fail hole stock shesh — jate API caller ke exact 409 Conflict ba 422 Out-of-Stock error dewa jay.

### 4.3 TypeScript: Write Sharding & Idempotent DynamoDB Streams Consumer

Jokhon ekta single product ba campaign e 10,000+ votes/clicks per second ashe, tokhon ekta `PK` throttle khabe. Nicher code ta dekhay kivabe write sharding kore load 16 ta partition e spread korte hoy ar kivabe ekta DynamoDB Streams Lambda consumer partial batch failures handle kore TTL deletes ke safely ignore kore.

```ts
// stream-consumer.ts — Write sharding helper + idempotent DynamoDB Streams handler.
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const SHARD_COUNT = 16; // Supports up to 16,000 WCU/sec for a single logical counter
const TTL_PRINCIPAL_ID = 'dynamodb.amazonaws.com';

interface DynamoDBStreamRecord {
  eventID: string;
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE';
  userIdentity?: { type?: string; principalId?: string };
  dynamodb?: {
    NewImage?: Record<string, AttributeValue>;
    OldImage?: Record<string, AttributeValue>;
  };
}

interface DynamoDBStreamEvent {
  Records: DynamoDBStreamRecord[];
}

interface StreamBatchResponse {
  batchItemFailures: Array<{ itemIdentifier: string }>;
}

/**
 * Spreads high-velocity writes across SHARD_COUNT partitions to prevent hot partition throttling.
 */
export async function recordShardedCampaignClick(
  docClient: DynamoDBDocumentClient,
  tableName: string,
  campaignId: string,
  clickEventId: string,
): Promise<void> {
  // Deterministic shard from clickEventId so retries hit the exact same shard
  let hash = 0;
  for (let i = 0; i < clickEventId.length; i += 1) {
    hash = (hash * 31 + clickEventId.charCodeAt(i)) >>> 0;
  }
  const shardIndex = hash % SHARD_COUNT;

  await docClient.send(
    new UpdateCommand({
      TableName: tableName,
      Key: {
        PK: `CAMPAIGN#${campaignId}#SHARD#${shardIndex}`,
        SK: 'METRICS',
      },
      UpdateExpression: 'ADD clickCount :one',
      ExpressionAttributeValues: { ':one': 1 },
    }),
  );
}

/**
 * Lambda handler for DynamoDB Streams with ReportBatchItemFailures enabled.
 * Processes order events for downstream search/analytics while filtering TTL deletes.
 */
export async function handleDynamoStreamBatch(
  event: DynamoDBStreamEvent,
  syncToSearchIndex: (orderId: string, payload: Record<string, unknown>) => Promise<void>,
): Promise<StreamBatchResponse> {
  const batchItemFailures: Array<{ itemIdentifier: string }> = [];

  for (const record of event.Records) {
    try {
      // Distinguish automatic TTL expiration from user-initiated deletes
      const isTtlDeletion =
        record.eventName === 'REMOVE' &&
        record.userIdentity?.principalId === TTL_PRINCIPAL_ID;

      if (isTtlDeletion) {
        continue; // Skip ephemeral lock cleanup; do not propagate to search index
      }

      if (record.eventName === 'INSERT' || record.eventName === 'MODIFY') {
        const rawImage = record.dynamodb?.NewImage;
        if (!rawImage) {
          continue;
        }
        const item = unmarshall(rawImage);
        if (item.entityType === 'ORDER' && typeof item.orderId === 'string') {
          // Downstream sync MUST be idempotent (upsert by orderId + version/updatedAt)
          await syncToSearchIndex(item.orderId, item);
        }
      }
    } catch (err: unknown) {
      // Return only the failed record's sequence/event ID so succeeded records are not reprocessed
      console.error(`Failed processing stream record ${record.eventID}:`, err);
      batchItemFailures.push({ itemIdentifier: record.eventID });
    }
  }

  return { batchItemFailures };
}
```

**Banglish explanation:** Ekhane dui ta crucial production pattern ache. Prothomoto, `recordShardedCampaignClick` e random suffix er bodole `clickEventId` theke deterministic hash (`hash % 16`) neya hoyeche — jate load 16 ta partition e soman bhabe bhag hoy. Ditiyoto, Lambda Streams consumer e `batchItemFailures` return kora hoyeche: ekta batch e 100 ta record thakle ar 99 ta succeed kore 1 ta fail korle, shudhu failed record theke retry hobe — puro batch retry hoye poison pill loop toiri hobe na. Ar `userIdentity.principalId === "dynamodb.amazonaws.com"` check kore TTL cleanup ar real user delete alada kora hoyeche.

## 5. System Designer's Trade-offs

Kon database select korben ta depend kore apnar access patterns, consistency requirements, ar operational team size er upor. Nicher table ta DynamoDB ke major alternatives er sathe compare kore:

| Dimension | DynamoDB | PostgreSQL (RDS / Aurora) | Redis (ElastiCache) | Cassandra / ScyllaDB | MongoDB Atlas |
|---|---|---|---|---|---|
| Data Model | Key-Value + Wide-Column / Document | Relational (Tables, Foreign Keys) | In-Memory Key-Value + Data Structures | Wide-Column (Partition + Clustering Key) | Flexible Document (BSON) |
| Query Flexibility | Low (PK/SK + GSIs only; no JOINs) | Very High (Full SQL, JOINs, CTEs, ad-hoc) | Low (Key/structure lookup; optional Search) | Low (Query-first partition tables) | High (Rich indexes, Aggregation Pipeline) |
| Latency at 100 TB | Predictable 2–10ms p99 | Degrades without manual sharding | Sub-millisecond (RAM bound) | Predictable 2–15ms p99 | 5–30ms (depends on index/working set) |
| Scaling Model | Fully serverless, automatic partitioning | Vertical first; manual sharding / Citus | Cluster sharding; RAM cost ceiling | Linear horizontal ring scaling | Horizontal sharding (config servers + mongos) |
| ACID Transactions | Up to 100 items / 4 MB (2x cost) | Full multi-row, multi-table ACID | Single-shard Lua / `MULTI` (no rollback) | Lightweight Transactions (Paxos, slow) | Multi-doc ACID (higher overhead sharded) |
| Ops Overhead | Zero (no servers, patching, connections) | Medium (vacuum, pooling, failovers) | Low–Medium (memory eviction tuning) | High (compaction, tombstones, repairs) | Low–Medium (managed Atlas clusters) |
| Cost Profile | Pay-per-request / RCU-WCU; expensive for scans | Predictable instance-hour pricing | Expensive per GB (RAM) | Cheaper at massive sustained write scale | Instance-based; cheaper for flexible queries |

### When to use DynamoDB

- Apnar **access patterns age thekei known ar bounded** (shopping cart, user profile, session store, order state, gaming leaderboard state, IoT device shadow, metadata store).
- Apnar **massive or spiky scale** dorkar (10k to 1M+ RPS) ebong data size terabytes e jete pare, kintu latency p99 single-digit millisecond e thakte hobe.
- Apnar **serverless / Lambda-heavy** architecture ache jekhane traditional TCP connection pooling (PostgreSQL) manage kora painful.
- Apni **zero database administration** (no vacuuming, no OS patching, no shard rebalancing) ar built-in multi-region active-active replication (**Global Tables**) chan.

### When NOT to use DynamoDB

- Apnar **ad-hoc analytics, reporting, ba unpredictable multi-filter search** dorkar (jemon admin panel jekhane user 12 ta column e icchamoto filter ar sort korbe) — ekhane PostgreSQL ba [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) use korun.
- Product early-stage e ache ar **data model protiti sprint e change hocche** — DynamoDB e notun unexpected query pattern add korte gele expensive backfill migration ba notun GSI lagte pare.
- Protiti item er size **400 KB er beshi** (jemon boro JSON blobs, PDFs, images) — binary ba large payload [Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) e rekhe DynamoDB te shudhu S3 pointer rakhun.
- Complex multi-entity **transactional invariants** (100+ items per transaction ba heavy relational integrity) dorkar — PostgreSQL ba NewSQL better fit.

### Pros

- **Predictable O(1) performance at any size:** 1 GB table ar 50 TB table e `GetItem` latency prai identical (3–8ms).
- **True serverless scaling & durability:** 3-AZ automatic replication, zero connection pool limits (HTTP API), On-Demand + Warm Throughput diye instant elasticity.
- **Rich event-driven primitives:** Native TTL (0 WCU), DynamoDB Streams (CDC), Point-in-Time Recovery (35 days), ar Global Tables (multi-region active-active with ~1s replication).
- **Fine-grained IAM security:** Item-level (`LeadingKeys`) ar attribute-level IAM policy diye multi-tenant isolation direct AWS IAM e enforce kora jay.

### Cons

- **Strict modeling discipline required:** Bhul `PK` design korle hot partition throttle khaben, ar notun query pattern add korte gele data backfill kore GSI populate korte hoy.
- **High cost for large items & frequent writes at massive scale:** Protiti 1 KB e WCU count hoy; 50 KB item ekbar update korle 50 WCU lage (jodio apni shudhu ekta boolean field update koren!). High sustained write volume (e.g., 500k WCU 24/7) e self-managed ScyllaDB ba Cassandra significantly sosta hote pare.
- **AWS vendor lock-in:** DynamoDB API proprietary (jodio ScyllaDB Alternator ba LocalStack partial compatibility dey, Global Tables ar Streams exact drop-in na).
- **Hard limits everywhere:** 400 KB max item size, 1 MB max `Query` page size (pagination mandatory), 100 items / 4 MB transaction cap, 10 GB LSI item collection cap.

### Alternatives

- **PostgreSQL / Aurora:** Default choice when relational flexibility, JOINs, ad-hoc queries, ar evolving schema matter more than infinite auto-sharding.
- **Apache Cassandra / ScyllaDB:** Open-source, cloud-agnostic wide-column alternative with lower TCO at massive sustained write throughput ([Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)).
- **Redis / Valkey:** Sub-millisecond in-memory KV store for ephemeral caching, rate limiting, leaderboards, ar pub/sub ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).
- **MongoDB:** Better choice when you need flexible document querying, rich secondary indexing, ar aggregation pipelines without rigid single-table key gymnastics ([Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb)).
- **Cloud Spanner / CockroachDB:** When you need global horizontal scale PLUS full SQL and distributed ACID transactions ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Low-cardinality Partition Key causing Hot Partition Throttling.**
  *Symptom:* Table er overall WCU utilization matro 15%, kintu API te `ProvisionedThroughputExceededException` (HTTP 400) spike korche ar latency 2s+ e chole jacche.
  *Root cause:* Partition key hisebe date (`2026-12-19`), status (`ACTIVE`), ba celebrity/tenant ID use kora hoyeche, fole shob traffic ekta physical partition er 1,000 WCU / 3,000 RCU hard limit hit korche — adaptive capacity ekta single `PK` ke split korte pare na.
  *Fix:* High-cardinality `PK` use korun; unavoidable hot keys e write sharding (`PK#0`..`PK#N`) apply korun, read-heavy hot keys e DAX/Redis cache boshan, ar CloudWatch Contributor Insights diye hot keys monitor korun.

- **Using `Scan` or Relying on `FilterExpression` to Save Cost.**
  *Symptom:* Chhoto result set (matro 10 ta item) return korar poro monthly DynamoDB bill 8x bere gese ar query latency 1.5s.
  *Root cause:* DynamoDB `FilterExpression` apply kore storage theke data **read korar por**. Tai 2 MB data read kore 5 KB return korleo apnake puro 2 MB er RCU pay korte hoy, ar `Scan` puro table sweep kore.
  *Fix:* `Scan` ke online request path theke ban korun. Filter korar attribute guloke composite `SK` er prefix hisebe design korun athoba ekta sparse GSI create korun jate `KeyConditionExpression` diye exact slice read hoy.

- **GSI Write Throttling Causing Base Table Outage (Backpressure).**
  *Symptom:* Base table e prochur provisioned WCU baki thaka shotteo `PutItem` ar `UpdateItem` calls throttle khacche ar checkout fail hocche.
  *Root cause:* Base table er ekta GSI (Provisioned mode e) under-provisioned chilo ba hot GSI partition key (jemon `GSI1PK = "STATUS#PAID"`) er karone throttle khacchilo. Internal replication buffer full hoye base table e backpressure push koreche.
  *Fix:* GSI er provisioned WCU base table er projected write rate er soman ba beshi rakhun (ba On-Demand mode use korun), ar GSI partition key teo high cardinality (ba sharded suffix like `STATUS#PAID#0..9`) ensure korun.

- **Trusting TTL for Instant Expiration of Security-Sensitive Data.**
  *Symptom:* User logout korar por ba OTP 5 minute expire howar poro 3 ghonta dhore oi token valid hisebe accept hocche.
  *Root cause:* DynamoDB TTL background asynchronous sweep e kaj kore — deletion guarantee up to 48 hours, instant na.
  *Fix:* Application read logic e (athoba `FilterExpression` e) oboshshoi `expiresAt > currentEpochSeconds` verify korun; TTL ke shudhu storage cleanup optimization hisebe treat korun, authorization boundary hisebe na.

- **Non-Idempotent Atomic Counters (`ADD`) Causing Double-Counting.**
  *Symptom:* Wallet balance ba ticket count actual events er cheye 0.5%–2% beshi/kom dekhacche, specially network glitch er shomoy.
  *Root cause:* `UpdateExpression: "ADD balance :amount"` idempotent na. Server write commit kore response pathanor age network timeout hole AWS SDK auto-retry kore ar abar `:amount` jog kore dey.
  *Fix:* Financial, billing, ba inventory mutation e `ADD` er bodole idempotency key + `TransactWriteItems` (with `ClientRequestToken` ar `attribute_not_exists` lock item) use korun.

- **Updating Tiny Attributes on Huge Items (Write Amplification).**
  *Symptom:* Ekta 200 KB user document e shudhu `lastSeenAt` timestamp update korchen, kintu WCU consumption skyrocket korche.
  *Root cause:* DynamoDB WCU calculate hoy **puro item size** (before ar after er max) er upor, shudhu modified attribute er size er upor na — tai 200 KB item e 8-byte timestamp update korleo **200 WCU** kate!
  *Fix:* Frequently mutated small fields (jemon `lastSeenAt`, `unreadCount`) ke alada lightweight item (`PK = USER#123`, `SK = PRESENCE`, size < 1 KB = 1 WCU) e split korun, ar large static blobs S3 te move korun.

### 1-Minute Cheat Sheet

- **Key-Value + Sorted Item Collections:** `PK` hash kore physical partition (max 10 GB, 1,000 WCU, 3,000 RCU) select kore; `SK` oi partition er bhitore B-tree te sort kore range queries enable kore.
- **Query vs Scan:** Shobshomoy `GetItem` ba `Query` (single partition) use korun; `Scan` production online traffic e anti-pattern.
- **Single-Table Design:** Related entities ke ekoi `PK` (item collection) e pre-join kore ekta query te fetch korun; kintu alada microservice bounded contexts er jonno alada table cleaner.
- **GSI vs LSI:** 95% case e **GSI** use korun (any `PK`, sparse index, add/delete anytime, eventually consistent only). **LSI** avoid korun (hard 10 GB `PK` limit, creation-time only) unless same-`PK` strong consistency strictly required.
- **Billing Math:** 1 WCU = 1 KB/s write; 1 RCU = 4 KB/s strongly consistent read (ba 2x eventually consistent reads). Transactions cost **2x**. `FilterExpression` read korar **por** apply hoy — RCU save kore na.
- **Capacity Modes:** Spiky/unpredictable traffic e **On-Demand + Warm Throughput + Max Throughput guardrail**; steady predictable traffic e **Provisioned + Auto Scaling (+ Reserved Capacity)**.
- **Hot Partitions:** Adaptive capacity + split-for-heat ekta single `PK` ke split korte pare na (1,000 WCU / 3,000 RCU hard cap). Fix: high-cardinality `PK`, write sharding (`PK#0..N`), ar DAX/Redis read caching.
- **Conditional Writes & Transactions:** Single-item atomic CAS (`ConditionExpression`) zero lock overhead e OCC ar idempotency dey; multi-item ACID (`TransactWriteItems`) up to 100 items / 4 MB via 2PC (2x cost, pass `ClientRequestToken`).
- **TTL:** Free (0 WCU) background cleanup, kintu deletion instant na (up to 48h) — read path e always `expiresAt > now` check korun.
- **DynamoDB Streams:** 24-hour ordered per-item CDC log (max 2 concurrent readers/shard, at-least-once delivery); search sync, outbox/CDC, ar async aggregations er jonno ideal (more consumers/retention lagle Kinesis Data Streams integrate korun).
