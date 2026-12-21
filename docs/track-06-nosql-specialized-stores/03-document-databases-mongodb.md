---
title: "Document Databases & MongoDB"
description: "Document modeling (embed vs reference), schema validation, ESR indexing, aggregation pipelines, replica sets, sharded clusters, and ACID transactions."
---

# Document Databases & MongoDB

> Relational table er rigid column ar 6-ta table JOIN er jhamela chhara jokhon nested, evolving data ke fast read-write korte hoy, tokhon document database shine kore. Ei module e amra MongoDB er data modeling, indexing, aggregation, replication, sharding, ar ACID transaction er bhitore dhuke production-ready design shikhbo.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Replication](/track-05-database-internals-scaling/02-replication) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce marketplace banacchen — ekhane laptop, t-shirt, ar refrigerator ekshathe bikri hoy. Laptop er attribute holo `ramGb`, `cpuModel`, `gpu`, `screenHz`. T-shirt er attribute holo `size`, `fabric`, `color`. Refrigerator er attribute holo `capacityLiters`, `energyRating`, `compressorWarranty`.

Jodi apni eta traditional normalized relational database ([The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization)) e rakhen, tahole tin-ta awkward rasta shamne ashe:

1. **Sparse wide table:** Ekta `products` table e 180 ta nullable column — 90% cell `NULL` thake, notun category add korlei `ALTER TABLE` migration lagbe.
2. **Entity-Attribute-Value (EAV) table:** `product_attributes(product_id, key, value)` — ekta product page load korte 25 ta row fetch kore application e assemble korte hoy, ar range filter (`ramGb >= 16 AND price <= 80000`) likha nightmare hoye jay.
3. **Too many JOINs:** Product + variants + images + shipping rules + seller summary — ekta product detail page render korte 6-ta table JOIN korte hocche. Peak sale e 20,000 QPS ashle database CPU 95% cross kore, p99 latency 40ms theke 1.4s e jump kore.

Ekta simple analogy bhabun: relational database holo ekta **Excel workbook**, jekhane ekta order er header thake Sheet 1 e, item list thake Sheet 2 te, shipping address thake Sheet 3 te, ar payment receipt thake Sheet 4 e. Protibar order dekhte hole 4-ta sheet khule ID miliye dekhte hoy. Onnodike, **Document Database** holo ekta **physical manila folder** — ekta order er shob information (header, line items, shipping address, status timeline) ekta self-contained JSON-like document er bhitore rakha thake. Folder ta ber korlei ek single disk read e puro order haate chole ashe.

Eta-i **object-relational impedance mismatch** er solution. Application code (TypeScript, Go, Java) e apni object graph niye kaaj koren, kintu SQL e take tukro tukro kore flat row te bhangte hoy. Document database (MongoDB, Couchbase, AWS DocumentDB, Firestore) oi object graph ta ke direct **document** hisebe store kore — binary JSON (**BSON**) format e.

Real-world production system e document database kothay use hoy?

- **Product catalogs & CMS:** Polymorphic schema jekhane protiti category ba content block er shape alada (Shopify storefront metadata, Forbes CMS, eBay catalog slices).
- **User profiles, preferences, & IoT device state:** Nested config, feature flags, ar rapid schema evolution without downtime migrations.
- **Order snapshots & event logs:** Ekta placed order er immutable snapshot (item price, tax, discount, address) ek document e rakhle pore product price change holeo historical order corrupt hoy na.
- **Gaming leaderboards & player inventories:** Ekta player er inventory, quests, ar stats single atomic document update e modify kora jay.

Kintu ekta critical warning shuru thekei mone rakhun: MongoDB ke **"schemaless SQL replacement"** bhebe use korle production e catastrophe hoy. Schema-on-read mane schema nai ta na — schema ta apnar application ar validation rules e explicitly design korte hoy, access pattern onujayi.

## 2. Architecture & Visual Diagram

Choto app e MongoDB ekta 3-node **Replica Set** e chole. Kintu data size jokhon terabyte cross kore ba write throughput single primary er limit (generally 15k–40k complex writes/sec per shard) chhariye jay, tokhon amra **Sharded Cluster** deploy kori. Nicher diagram ta ekta production MongoDB Sharded Cluster er full architecture dekhacche:

```mermaid
flowchart TB
  APP1["App Service A (MongoDB Driver)"] --> MS1["mongos Router 1"]
  APP2["App Service B (MongoDB Driver)"] --> MS2["mongos Router 2"]

  MS1 -. "cached routing metadata" .-> CSRS["Config Server Replica Set (CSRS - 3 nodes)"]
  MS2 -. "cached routing metadata" .-> CSRS

  subgraph S1["Shard 1 (Replica Set A)"]
    S1P[("Primary (WiredTiger)")]
    S1R1[("Secondary 1")]
    S1R2[("Secondary 2")]
    S1P -. "oplog replication" .-> S1R1
    S1P -. "oplog replication" .-> S1R2
  end

  subgraph S2["Shard 2 (Replica Set B)"]
    S2P[("Primary (WiredTiger)")]
    S2R1[("Secondary 1")]
    S2R2[("Secondary 2")]
    S2P -. "oplog replication" .-> S2R1
    S2P -. "oplog replication" .-> S2R2
  end

  MS1 --> S1P
  MS1 --> S2P
  MS2 --> S1P
  MS2 --> S2P
```

**Diagram walkthrough:**

- **MongoDB Driver (Application Tier):** Connection pool maintain kore (typically 50–100 connections per service instance), topology discovery chalay, ar retryable writes handle kore.
- **`mongos` Routers:** Stateless query router process. Client direct shard er shathe kotha bole na; `mongos` shard key dekhe decide kore query ta ekta specific shard e jabe (**targeted query**) naki shob shard e pathiye result merge korte hobe (**scatter-gather query**).
- **Config Server Replica Set (CSRS):** 3-node dedicated replica set ja cluster er metadata dhore rakhe — kon shard key range (**chunk**) kon shard e ache, balancer state, ar user roles. `mongos` ei metadata memory te cache kore, tai protiti query te CSRS e network hop lage na.
- **Shards (Independent Replica Sets):** Protiti shard nijer moddhe ekta full 3-node Replica Set (1 Primary + 2 Secondaries). Protiti node **WiredTiger** storage engine use kore (B-Tree indexes + document-level concurrency + Snappy/Zstd compression). Primary write receive kore, `local.oplog.rs` e log likhe, ar Secondaries asynchronously oplog tail kore replicate kore.

## 3. Deep Dive & Working Mechanism

### 3.1 BSON Internals & Document Constraints

MongoDB disk ar wire protocol e plain text JSON store kore na — store kore **BSON (Binary JSON)**. Keno?

1. **Rich data types:** JSON e shudhu number, string, boolean, array, object ache. BSON native `Date`, `ObjectId`, `Int32`, `Int64`, `Decimal128` (financial money calculation e floating-point rounding bug avoid korte critical), ar `BinData` support kore.
2. **Length-prefixed traversal:** Protiti embedded document ar string er shuru te byte length thake. Tai MongoDB ekta field skip korte puro JSON parse kore na — byte offset jump kore sidha target field e chole jay.
3. **16 MB hard document limit:** Ekta single BSON document konodin 16 MB er beshi hote parbe na. Eta accidental restriction na — network frame size ar WiredTiger memory buffer predictable rakhar jonno intentional guard rail. Jodi 16 MB er boro binary file (video, PDF) rakhte hoy, tahole [Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) use korun ar MongoDB te shudhu S3 URL + metadata rakhun (MongoDB GridFS shudhu niche on-prem cases e dorkar hoy).

Protiti document er default primary key `_id` usually ekta **12-byte `ObjectId`**:

- **Bytes 0–3 (4 bytes):** Unix timestamp in seconds (roughly time-ordered!).
- **Bytes 4–8 (5 bytes):** Random value unique to machine + process.
- **Bytes 9–11 (3 bytes):** Incrementing counter initialized to a random value.

Rough time-ordering bhalo karon recent inserts B-Tree er right edge e append hoy, kintu range-sharded cluster e eta hot-shard problem toiri kore (section 3.7 e detail dekhbo). Distributed ID generation er aro deep mechanics er jonno dekhun [Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation).

### 3.2 Document Modeling: Embed vs Reference

MongoDB modeling er golden rule holo: **"Data that is accessed together should be stored together."** Relational database e amra prothome data normalize kori, tarpor query likhi. MongoDB te ulto — prothome access pattern list kori (QPS, read/write ratio, latency budget), tarpor decide kori **embed** korbo naki **reference** korbo.

```mermaid
flowchart TD
  Q1{"Read together in 80%+ queries?"} -->|No| REF["Reference (Separate Collection)"]
  Q1 -->|Yes| Q2{"Cardinality bounded (< 100 items)?"}
  Q2 -->|No| Q3{"Time/event stream or massive list?"}
  Q2 -->|Yes| Q4{"Mutated independently by many writers?"}
  Q4 -->|No| EMB["Embed Directly Inside Parent"]
  Q4 -->|Yes| EXT["Extended Reference / Subset Pattern"]
  Q3 -->|Yes| BKT["Bucket Pattern or Child-to-Parent Reference"]
  Q3 -->|No| REF
```

Relationship cardinality onujayi concrete decision framework:

1. **One-to-One (1:1):** Default e **Embed** korun (jemon `user` er bhitore `kycProfile`). Shudhu tokhon-i separate collection e nen jokhon child part ta onek boro (jemon 500 KB raw audit JSON) ar 95% read e lagbe na.
2. **One-to-Few (1:Few — typically 2 to 50 items):** **Embed** korun. Example: ekta user er 3–5 ta shipping address, ba ekta order er 5–20 ta line item. Single read e pura data ashe, ar single-document atomic write pawa jay.
3. **One-to-Many (1:Many — hundreds to low thousands):** **Reference** + **Subset Pattern** use korun. Example: ekta product er 2,000 review thakte pare. Product page e prothom 10 ta top review dekhanor jonno product document e `topReviews` array te shudhu 10 ta embed korun, ar baki shob review separate `reviews` collection e `productId` reference diye rakhun.
4. **One-to-Squillions (1:Millions):** **NEVER embed an array** inside the parent. Example: ekta IoT sensor theke 50 million log event ba ekta viral post e 1 million comment. Parent document e push korte thakle array unbounded grow korbe, document disk e bar bar relocate hobe, WiredTiger cache thrash hobe, ar eventually 16 MB limit hit kore crash korbe. Ekhane child document e `parentId` store korun (**Child-to-Parent Referencing**).
5. **Many-to-Many (M:N):** **Extended Reference Pattern** use korun. Example: `orders` ar `customers`. Protiti order e shudhu `customerId` rakhle order list page e protibar `$lookup` lagbe. Tar bodole order document e frequently-read, rarely-changing fields duplicate korun (`customer: { id, name, email }`). Trade-off: customer name update hole background job diye recent orders sync korte hobe — kintu historical order snapshot er khetre purono naam thakai actually desired behavior!

**Two bonus production patterns:**

- **Bucket Pattern:** IoT/telemetry ba chat message history te protiti event ke alada document korle 100M document er index RAM kheye fele. Tar bodole 1 hour er ba 100 ta message ke ekta bucket document e group korun (`{ sensorId, bucketStart, count: 100, readings: [...] }`). Index size 100x kome jay! (Dedicated time-series workload er jonno dekhun [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases).)
- **Outlier Pattern:** 99.9% user er 50 tar kom follower thake, kintu celebrity der 1M thake. Normal user er jonno embed/small list rakhun, ar celebrity document e flag rakhun `hasOverflow: true` jate application overflow collection theke baki page fetch kore.

### 3.3 Schema Validation & Evolution

"MongoDB te kono schema nai" — ei kotha ta junior-level misconception. Reality holo: **schema-on-read**. Database default e apnake kono badha dey na, tai Service A `price: 500` (int) likhlo ar Service B `price: "500.00"` (string) likhlo — dutoi silently insert hoye jabe, ar pore aggregation pipeline `$sum` korte giye silent wrong revenue calculate korbe!

Production e MongoDB **JSON Schema Validation (`$jsonSchema`)** enforce kora mandatory:

- **`validationLevel: "strict"` (default):** Protiti insert ar update validate hoy.
- **`validationLevel: "moderate"`:** Shudhu valid existing document er update ar new insert validate hoy — legacy invalid documents touch na kore gradual cleanup korar jonno life-saver.
- **`validationAction: "error"` vs `"warn"`:** Notun rule production e roll out korar shomoy age `"warn"` mode e 7 din chalaben jate MongoDB log e violations dekha jay without breaking live traffic. Violations zero hole `"error"` e switch korun.

**Zero-downtime schema evolution:** Relational database er moto giant `ALTER TABLE` lock lage na. Protiti document e `schemaVersion: 1` field rakhun. Jokhon v2 schema deploy korben, application code both v1 ar v2 read korte parbe, write korar shomoy v2 likhbe, ar ekta throttled background worker (say 500 docs/sec) diye purono v1 document gulo v2 te migrate kore debe.

### 3.4 Indexes & The ESR Rule

MongoDB WiredTiger storage engine **B-Tree** index use kore ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)). Index chara query korle MongoDB **Collection Scan (`COLLSCAN`)** chalay — 10 million document thakle 10 million document disk theke pore memory te load kore, CPU spike kore, ar working set evict hoye pura cluster slow hoye jay.

**Key Index Types in MongoDB:**

1. **Compound Index:** Multiple fields ekshathe (`{ tenantId: 1, status: 1, createdAt: -1 }`). Left-prefix rule follow kore: ei index `{ tenantId }` ar `{ tenantId, status }` query accelerate korbe, kintu shudhu `{ status }` query te kaaj korbe na.
2. **Multikey Index:** Jodi indexed field ekta array hoy (jemon `tags: ["electronics", "sale", "laptop"]`), MongoDB automatically protiti array element er jonno ekta alada B-Tree entry banay. **Critical constraint:** Ekta compound index e **shorboccho ekta** array field thakte parbe — duto array field ekshathe index korle Cartesian product explosion hoto, tai MongoDB create kortei dey na (`cannot index parallel arrays`).
3. **Partial Index:** `partialFilterExpression` diye shudhu subset of documents index kora. Example: apnar 50M orders er moddhe shudhu 2% order `status: "PENDING"` ache. Partial index `{ createdAt: 1 }` with `{ status: "PENDING" }` korle index size 5 GB theke 100 MB te neme ashe! Always prefer **Partial** over legacy **Sparse** indexes.
4. **TTL Index:** Single `Date` field er upor `expireAfterSeconds` set korle MongoDB er background thread (protiti **60 seconds** e chole) expired documents auto-delete kore. Session tokens, OTPs, ar temporary audit logs er jonno ideal. Note: deletion exact millisecond e hoy na; 60s+ lag thakte pare, tai app logic eo `expiresAt > now` check korte hoy.
5. **Wildcard Index (`"attributes.$**": 1`):** Dynamic e-commerce attributes jekhane user je kono unknown key te filter korte pare. Trade-off: write amplification high ar compound ESR optimization limited — tai core predictable fields e regular compound index rakhun ar dynamic tail attributes e wildcard use korun.
6. **Geospatial (`2dsphere`) & Text Indexes:** Basic nearby query (`$nearSphere`) ba simple keyword search er jonno ok, kintu heavy relevance-ranked full-text search er jonno [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) (ba Atlas Search / Lucene) ar high-scale proximity er jonno [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing) use korun.

**The ESR Rule (Equality → Sort → Range):**

Compound index er field order bhul hole index thakar poreo query slow hoy. Order ta shobshomoy **E → S → R** rakhben:

1. **E (Equality):** Exact match fields (`status: "PAID"`, `tenantId: "t_42"`). Egulo search space ke ekta narrow contiguous block e niye ashe.
2. **S (Sort):** Sort field (`createdAt: -1`). Equality er por sort field thakle index keys already sorted order e pawa jay — MongoDB ke in-memory `SORT` stage chalate hoy na (jeita 100 MB memory limit hit korle query fail kore!).
3. **R (Range):** Range filters (`totalAmount: { $gte: 1000, $lte: 5000 }`, `$gt`, `$in` with many values). Range field age rakhle B-Tree er bhitor multiple subtree merge korte hoy, jar fole sort order bhenge jay ar blocking in-memory sort lage.

**Verification via `explain("executionStats")`:** Production e kono query deploy korar age 3-ta metric check korun:
- `winningPlan.stage`: `IXSCAN` hote hobe (`COLLSCAN` hole red alert!).
- `totalKeysExamined / nReturned`: Ideal ratio `<= 1.5`. Jodi 50,000 keys examine kore 10 ta doc return kore, tahole index order (ESR) bhul ache.
- `totalDocsExamined`: Jodi `0` hoy, tar mane **Covered Query** — puro result shudhu index thekei serve hoyeche, main disk document touch-i hoy nai!

### 3.5 Aggregation Pipeline

MongoDB er **Aggregation Pipeline** holo Unix pipe (`grep | sort | uniq`) er database equivalent. Documents ekta stage theke porer stage e stream hoye transform hoy:

1. **`$match`:** Documents filter kore. **Always place `$match` as Stage 1** — tahole eta B-Tree index use kore 10M doc theke 5,000 doc e namiye anbe baki stages shuru howar agei.
2. **`$project` / `$unset`:** Unnecessary fields (jemon 20 KB description text) early drop kore memory footprint komay.
3. **`$unwind`:** Array field ke deconstruct kore protiti element er jonno ekta document banay (analytics e `lineItems` sum korar jonno essential).
4. **`$group`:** SQL `GROUP BY` er equivalent (`$sum`, `$avg`, `$push`, `$addToSet`). Blocking stage — shob input consume na kora porjonto output dey na.
5. **`$sort` + `$limit`:** MongoDB query optimizer jokhon `$sort` er thik porei `$limit: N` dekhe, tokhon puro dataset sort na kore ekta **top-N min-heap** maintain kore — RAM usage O(N) theke O(limit) e neme ashe!
6. **`$lookup`:** Left outer join onno collection er shathe. **Performance trap:** `foreignField` e index na thakle protiti input document er jonno target collection e `COLLSCAN` chalabe (O(N * M) disaster!). Sharded collection e `$lookup` cross-shard network hop toiri kore, tai high-QPS hot path e `$lookup` avoid korun ar data model (embedding / extended reference) fix korun.
7. **`$facet`:** Ek single input stream theke multiple parallel sub-pipelines run kore — jemon e-commerce search page e ek round-trip e paginated items + total count + brand counts ber kora.
8. **`$merge`:** Pipeline er output incrementally ekta target collection e upsert kore — pre-computed **on-demand materialized views** bananor jonno superb.

**Memory limit:** Protiti blocking pipeline stage (`$group`, `$sort`) default e **100 MB RAM** limit enforce kore. Large analytics aggregation e `allowDiskUse: true` enable korte hoy jate overflow temporary files e spill kore crash na kore. Tobe heavy OLAP/BI analytics er jonno MongoDB te `$group` na chaliye [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) e CDC diye data sync kora uchit.

### 3.6 Replica Sets, Elections, Write & Read Concerns

High availability ar durability er jonno MongoDB **Replica Set** use kore — minimum **3 data-bearing nodes** (1 Primary, 2 Secondaries). Odd number (3, 5, 7) lagbe karon consensus election e strict majority (`floor(N/2) + 1`) dorkar.

```mermaid
sequenceDiagram
  participant Client as App Driver
  participant Pri as Primary Node
  participant Sec1 as Secondary 1
  participant Sec2 as Secondary 2

  Client->>Pri: insertOne(order, w="majority", j=true)
  Pri->>Pri: Apply to WiredTiger + append oplog + fsync journal
  par Async Oplog Replication
    Sec1->>Pri: Pull oplog entry
    Sec1->>Sec1: Apply oplog + fsync journal
    Sec1-->>Pri: Ack oplog timestamp T1
  and
    Sec2->>Pri: Pull oplog entry
    Sec2->>Sec2: Apply oplog + fsync journal
    Sec2-->>Pri: Ack oplog timestamp T1
  end
  Note over Pri: Majority reached (Primary + Sec1 = 2 of 3)
  Pri-->>Client: Write Acknowledged (commit point T1)
```

**Failover & Election Mechanics:**
- Replica set members protiti **2 seconds** e heartbeat exchange kore.
- Primary jodi `electionTimeoutMillis` (default **10 seconds**) er moddhe respond na kore, eligible Secondary Raft-inspired protocol ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) diye election trigger kore.
- Je Secondary er **oplog timestamp shobcheye fresh** ar priority highest, shei majority vote peye new Primary hoy. Total failover window generally **2 to 12 seconds**. Ei shomoy writes pause hoy, kintu driver e `retryWrites=true` (default) thakle transient write automatically new primary te retry hoye succeed kore.
- **Avoid PSA (Primary-Secondary-Arbiter) in production:** Arbiter node kono data rakhe na, shudhu vote dey. Ekta data node down hole `w: "majority"` writes block hoye jay karon 2 data-bearing node er majority (2) ar pawa jay na, ar WiredTiger cache pressure bere giye primary freeze hote pare. Always run **PSS (3 full data nodes)**.

**Tuning Durability vs Latency: Write Concern & Read Concern**

| Setting | Behavior | Latency Impact | Data Loss / Rollback Risk |
|---|---|---|---|
| `w: 1, j: false` | Primary RAM e write korlei ack | Lowest (~1ms) | High — primary crash korle un-replicated write rollback hoy |
| `w: 1, j: true` | Primary WiredTiger journal fsync kore ack | Low (~2–4ms) | Medium — primary disk destroy hole ba network partition e rollback possible |
| `w: "majority", j: true` | Majority voting nodes apply + journal fsync | Moderate (~4–15ms) | Zero rollback — committed write kono failover eo harabe na |
| `readConcern: "local"` | Node er current data return kore | Lowest | Dirty read possible — un-majority-acked write rollback hote pare |
| `readConcern: "majority"` | Shudhu majority-committed snapshot read kore | Same as local (reads from local committed snapshot!) | Zero rollback — monotonic safe reads |
| `readConcern: "linearizable"` | Primary verify kore she ekhono majority primary, tarpor read dey | Highest (+1 RTT to secondaries) | Real-time strongly consistent single-doc read ([Consistency Models](/track-09-distributed-systems/03-consistency-models)) |

**Important insight:** `w: "majority"` ekai apnake rollback theke bachay na jodi apnar read path `readConcern: "local"` use kore! Payment, inventory, ba auth token er jonno always pair **`w: "majority"` + `readConcern: "majority"`**.

**Read Preference & Causal Consistency:** Default read preference holo `primary`. Analytics/reporting read off-load korte `secondaryPreferred` use kora jay, kintu secondary te replication lag (typically 5ms–500ms, load spike e seconds) thakay **read-your-own-writes** break hote pare. Solution: **Causal Consistency Sessions** — driver protiti response theke `operationTime` ar `clusterTime` track kore ar porer secondary read e `afterClusterTime` pathay, jate secondary oi timestamp porjonto catch up kore tarpor data return kore.

### 3.7 Sharded Clusters & Shard Key Design

Vertical scaling (bigger CPU/RAM) ekta point e giye shesh hoy — jemon 2 TB active working set ba 50,000+ writes/sec. Tokhon **Horizontal Sharding** dorkar ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).

MongoDB collection data ke **Chunks** (default **128 MB** since MongoDB 6.0; purono version e 64 MB chilo) e bhag kore shard key range onujayi. Background **Balancer** monitor kore kono shard e chunk beshi hoye gele onno shard e live migrate kore.

**Shard Key Selection — The Most Expensive Decision in MongoDB:**

Ekta bhalo shard key er 3-ta property lagbe:
1. **High Cardinality:** Onek unique value thakte hobe. `country` (say 10 values) ba `status` (4 values) shard key dile chunk split kora jabe na -> **Jumbo Chunk** toiri hoy ja balancer move korte pare na!
2. **Low Frequency (Uniform Distribution):** Kono ekta single value jeno 40% data hold na kore (jemon B2B SaaS e ekta enterprise tenant er 50M rows ar choto tenant der 100 rows).
3. **Non-Monotonic Growth (for Writes):** `_id` (`ObjectId`) ba `createdAt` er upor **range sharding** korle shob new insert shobshomoy **shobcheye shesher chunk** (ekta single shard) e giye pore! 10-ta shard kineo write throughput 1-ta shard er shoman thakbe (**Hot Shard**).

**Sharding Strategies Compared:**
- **Hashed Sharding (`{ orderId: "hashed" }`):** MD5 hash kore writes evenly shob shard e spread kore — hot shard eliminate hoy. Trade-off: range query (`orderId` between X and Y) shob shard e **scatter-gather** korbe.
- **Range Sharding (`{ tenantId: 1, createdAt: 1 }`):** Targeted range query super fast! Ekta tenant er shob recent data eki shard e thake. High write volume er jonno monotonically increasing `createdAt` ekai hot shard banabe na jodi thousands of active `tenantId` concurrently write kore.
- **Zone Sharding (Data Locality / Compliance):** EU user der chunks shudhu Frankfurt shards e pin kora ar US user der chunks Virginia shards e pin kora — GDPR compliance ar low regional latency er jonno built-in feature.

**Online Resharding:** Purono MongoDB te shard key immutable chilo (change korte full dump-restore downtime lagto). MongoDB 5.0+ e `reshardCollection` online resharding support kore — background e data clone kore + oplog tail kore tarpor brief write-blocking cutover (typically 1–2 seconds) kore. Tobe 10 TB collection reshard korte extra storage ar heavy I/O lage, tai first-time shard key bhebe-chinte select korai best.

### 3.8 Multi-Document ACID Transactions

MongoDB te **single-document write shobshomoy ACID atomic** — ekta document er bhitore 5-ta nested field ar 2-ta array update ekshathe commit hobe na hoy purotai rollback hobe. Good document modeling er 80% kaj-i holo related entities embed kore multi-document transaction avoid kora.

Tobe kichu business invariant ek document e fit hoy na — jemon **Double-Entry Ledger** (Account A debit + Account B credit) ba **Order Placement + Inventory Stock Decrement** across separate collections. MongoDB **Multi-Document ACID Transactions** (Replica Set e 4.0+, Sharded Cluster e 4.2+) full **Snapshot Isolation** provide kore ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)):

- **How it works under the hood:** Transaction start hole WiredTiger ekta consistent MVCC read timestamp pin kore ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). Shob write memory/WiredTiger cache e stage hoy. Commit call korle replica set e atomic oplog entries apply hoy; sharded cluster hole ekta **Coordinator Shard** Two-Phase Commit (**2PC**) run kore (`prepare` on all participant shards -> `commit` decision persisted -> `commit` broadcast; details in [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).
- **Hard limits & costs:**
  - Default **`transactionLifetimeLimitSeconds` = 60 seconds** — er beshi hole transaction abort hoy. Long-running transaction WiredTiger cache pin kore rakhe, jar fole cache eviction thomke giye latency spike kore.
  - Optimistic conflict detection: Duto concurrent transaction eki document modify korle ekta **`WriteConflict` (TransientTransactionError)** pay. Client code e **must** retry logic thakte hobe (MongoDB driver er `session.withTransaction()` helper eta automatically handle kore!).
  - Performance overhead: Sharded 2PC transaction regular single-doc write er cheye **3x–5x slower** ar lock contention baray.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Schema Validation, ESR Compound Index & Partial Index (TypeScript)

Nicher Node.js 20+ TypeScript script ta dekhaacche kivabe production e `orders` collection bootstrap korte hoy: `$jsonSchema` strict validation (integer cents money field, bounded items), ESR-compliant compound index, ar pending orders er jonno lightweight **Partial Index**.

```ts
import { Db, MongoClient } from 'mongodb';

const MAX_LINE_ITEMS = 100;
const CONNECT_TIMEOUT_MS = 5_000;
const SOCKET_TIMEOUT_MS = 15_000;

/**
 * Bootstraps the orders collection with strict JSON Schema validation
 * and ESR-optimized indexes. Idempotent for startup migrations.
 */
export async function setupOrdersCollection(db: Db): Promise<void> {
  const existing = await db.listCollections({ name: 'orders' }).toArray();

  const validator = {
    $jsonSchema: {
      bsonType: 'object',
      required: ['tenantId', 'orderNumber', 'status', 'customer', 'items', 'totalCents', 'schemaVersion', 'createdAt'],
      additionalProperties: false,
      properties: {
        _id: { bsonType: 'objectId' },
        tenantId: { bsonType: 'string', minLength: 1 },
        orderNumber: { bsonType: 'string', pattern: '^ORD-[0-9]{8,}$' },
        status: { enum: ['PENDING', 'PAID', 'SHIPPED', 'CANCELLED'] },
        // Extended Reference Pattern: snapshot of read-heavy customer fields
        customer: {
          bsonType: 'object',
          required: ['customerId', 'fullName', 'email'],
          properties: {
            customerId: { bsonType: 'string' },
            fullName: { bsonType: 'string' },
            email: { bsonType: 'string' },
          },
        },
        // Embedded 1:Few bounded array (never let arrays grow unbounded)
        items: {
          bsonType: 'array',
          minItems: 1,
          maxItems: MAX_LINE_ITEMS,
          items: {
            bsonType: 'object',
            required: ['sku', 'qty', 'unitPriceCents'],
            properties: {
              sku: { bsonType: 'string' },
              qty: { bsonType: 'int', minimum: 1 },
              unitPriceCents: { bsonType: 'int', minimum: 0 },
            },
          },
        },
        // Integer cents (or Decimal128) avoids IEEE-754 floating-point drift
        totalCents: { bsonType: 'int', minimum: 0 },
        idempotencyKey: { bsonType: 'string' },
        schemaVersion: { bsonType: 'int', minimum: 1 },
        createdAt: { bsonType: 'date' },
        expiresAt: { bsonType: 'date' },
      },
    },
  };

  if (existing.length === 0) {
    await db.createCollection('orders', {
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
  } else {
    // Use 'moderate' during live schema upgrades so legacy docs do not block unrelated writes
    await db.command({
      collMod: 'orders',
      validator,
      validationLevel: 'moderate',
      validationAction: 'error',
    });
  }

  const orders = db.collection('orders');

  // 1. Unique index for idempotency & orderNumber lookup per tenant
  await orders.createIndex(
    { tenantId: 1, idempotencyKey: 1 },
    { unique: true, partialFilterExpression: { idempotencyKey: { $exists: true } }, name: 'ux_tenant_idempotency' },
  );

  // 2. ESR Compound Index:
  //    Equality (tenantId, status) -> Sort (createdAt desc) -> Range (totalCents)
  await orders.createIndex(
    { tenantId: 1, status: 1, createdAt: -1, totalCents: 1 },
    { name: 'ix_esr_tenant_status_created_total' },
  );

  // 3. Partial Index: indexes only ~2% active PENDING orders for timeout sweeper jobs
  await orders.createIndex(
    { createdAt: 1 },
    {
      partialFilterExpression: { status: 'PENDING' },
      name: 'ix_partial_pending_created',
    },
  );
}

export async function createMongoClient(uri: string): Promise<MongoClient> {
  const client = new MongoClient(uri, {
    maxPoolSize: 80,
    minPoolSize: 10,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    socketTimeoutMS: SOCKET_TIMEOUT_MS,
    retryWrites: true,
    retryReads: true,
    writeConcern: { w: 'majority', j: true, wtimeoutMS: 5_000 },
    readConcernLevel: 'majority',
  });
  await client.connect();
  return client;
}
```

**Explanation:** Ekhane 3-ta production detail kheyal korun. Prothome, `items` array te `maxItems: 100` cap deya hoyeche jate accidental unbounded growth 16 MB limit hit na kore. Dwitiyo, `ix_esr_tenant_status_created_total` index ta strictly **ESR order** follow korche — `tenantId` ar `status` (Equality), tarpor `createdAt: -1` (Sort), tarpor `totalCents` (Range). Tritiyo, `ix_partial_pending_created` shudhu `PENDING` order index kore, jar fole 98% completed orders er jonno index RAM waste hoy na.

### 4.2 Multi-Document ACID Transaction with Retryable `withTransaction()` (TypeScript)

Order place korar shomoy duto collection ekshathe update korte hoy: `inventory` theke stock komano ar `orders` e notun order insert kora. Duto operation er majhe crash hole overselling hobe! Nicher code ta `session.withTransaction()` use kore automatic `WriteConflict` retry ar snapshot isolation ensure korche.

```ts
import { ClientSession, Db, MongoClient, ObjectId } from 'mongodb';

interface CheckoutItem {
  readonly sku: string;
  readonly qty: number;
  readonly unitPriceCents: number;
}

interface PlaceOrderInput {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly customer: { customerId: string; fullName: string; email: string };
  readonly items: readonly CheckoutItem[];
}

interface PlaceOrderResult {
  readonly orderId: string;
  readonly totalCents: number;
}

const TX_MAX_COMMIT_MS = 5_000;

/**
 * Atomically decrements inventory stock and creates an order document.
 * Uses MongoDB's withTransaction helper to automatically retry TransientTransactionError
 * (e.g., WriteConflict) and UnknownTransactionCommitResult.
 */
export async function placeOrderTransactional(
  client: MongoClient,
  db: Db,
  input: PlaceOrderInput,
): Promise<PlaceOrderResult> {
  if (input.items.length === 0) {
    throw new Error('Order must contain at least one item');
  }

  const totalCents = input.items.reduce((sum, item) => sum + item.qty * item.unitPriceCents, 0);
  const session: ClientSession = client.startSession();

  try {
    let result: PlaceOrderResult | undefined;

    await session.withTransaction(
      async () => {
        const inventoryCol = db.collection('inventory');
        const ordersCol = db.collection('orders');

        // Step 1: Idempotency guard inside the snapshot transaction
        const existing = await ordersCol.findOne(
          { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey },
          { session, projection: { _id: 1, totalCents: 1 } },
        );
        if (existing) {
          result = { orderId: existing._id.toHexString(), totalCents: existing.totalCents as number };
          return;
        }

        // Step 2: Conditional atomic stock deduction for every SKU
        for (const item of input.items) {
          const updateRes = await inventoryCol.updateOne(
            { tenantId: input.tenantId, sku: item.sku, availableQty: { $gte: item.qty } },
            { $inc: { availableQty: -item.qty, reservedQty: item.qty }, $set: { updatedAt: new Date() } },
            { session },
          );

          if (updateRes.modifiedCount !== 1) {
            // Throwing inside withTransaction aborts and rolls back all previous decrements
            throw new Error(`INSUFFICIENT_STOCK: sku=${item.sku}, requested=${item.qty}`);
          }
        }

        // Step 3: Insert the order document with embedded line items
        const orderId = new ObjectId();
        await ordersCol.insertOne(
          {
            _id: orderId,
            tenantId: input.tenantId,
            orderNumber: `ORD-${Date.now()}`,
            status: 'PENDING',
            customer: input.customer,
            items: input.items,
            totalCents,
            idempotencyKey: input.idempotencyKey,
            schemaVersion: 1,
            createdAt: new Date(),
          },
          { session },
        );

        result = { orderId: orderId.toHexString(), totalCents };
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority', j: true },
        readPreference: 'primary',
        maxCommitTimeMS: TX_MAX_COMMIT_MS,
      },
    );

    if (!result) {
      throw new Error('Transaction completed without producing an order result');
    }
    return result;
  } finally {
    await session.endSession();
  }
}
```

**Explanation:** Kheyal korun protiti read/write e `{ session }` pass kora hoyeche — jodi ekta call eo `session` bhule jan, oi operation ta transaction er baire execute hobe ar rollback hobe na! Ar `availableQty: { $gte: item.qty }` filter ta race condition atkay; jodi 2nd item out-of-stock hoy, error throw korlei 1st item er stock decrement automatically roll back hoye jabe.

### 4.3 Faceted Aggregation Pipeline & Shard Key Configuration

E-commerce admin dashboard e ek single database round-trip e paginated orders + status-wise revenue breakdown ber korte `$facet` use kora hoy. Niche TypeScript aggregation ar `mongosh` sharding config deya holo:

```ts
import { Db } from 'mongodb';

const AGGREGATION_TIMEOUT_MS = 8_000;

export async function getTenantOrderDashboard(
  db: Db,
  tenantId: string,
  sinceDate: Date,
  pageSize: number,
  skipCount: number,
) {
  const orders = db.collection('orders');

  const pipeline = [
    // Stage 1: Always filter first using the ESR compound index
    {
      $match: {
        tenantId,
        status: { $in: ['PAID', 'SHIPPED'] },
        createdAt: { $gte: sinceDate },
      },
    },
    // Stage 2: Drop heavy unused fields before branching into $facet
    {
      $project: {
        orderNumber: 1,
        status: 1,
        totalCents: 1,
        createdAt: 1,
        customerName: '$customer.fullName',
      },
    },
    // Stage 3: Execute paginated list and revenue summary in one server pass
    {
      $facet: {
        items: [
          { $sort: { createdAt: -1 } },
          { $skip: skipCount },
          { $limit: pageSize },
        ],
        summaryByStatus: [
          {
            $group: {
              _id: '$status',
              orderCount: { $sum: 1 },
              grossRevenueCents: { $sum: '$totalCents' },
            },
          },
        ],
      },
    },
  ];

  // allowDiskUse prevents 100 MB stage RAM crash on large tenant windows
  const [dashboard] = await orders
    .aggregate(pipeline, { allowDiskUse: true, maxTimeMS: AGGREGATION_TIMEOUT_MS })
    .toArray();

  return dashboard;
}
```

```bash
# mongosh: Configure compound shard key on a sharded cluster
# Step 1: Enable sharding on the target database
sh.enableSharding("commerce_prod")

# Step 2: Create the supporting index before sharding an existing collection
# Compound key { tenantId: 1, _id: 1 } gives targeted per-tenant reads
# AND prevents jumbo chunks when one enterprise tenant grows huge
db.getSiblingDB("commerce_prod").orders.createIndex({ tenantId: 1, _id: 1 })

# Step 3: Shard the collection using the compound shard key
sh.shardCollection("commerce_prod.orders", { tenantId: 1, _id: 1 })

# Step 4: Inspect chunk distribution across shards
sh.status()
```

**Explanation:** Sharding command e `{ tenantId: 1, _id: 1 }` compound shard key deyar karon holo: `tenantId` query gulo ke specific shard e target kore (scatter-gather bondho kore), ar `_id` high cardinality add kore jate ekta massive tenant er data multiple chunk e split hoye different shard e balance hote pare. Always `maxTimeMS` set korun jate runaway aggregation query database CPU lock kore na fele.

## 5. System Designer's Trade-offs

Kon database choose korben? Document DB (MongoDB) ke relational PostgreSQL (JSONB shoho), Key-Value DynamoDB, ar Wide-Column Cassandra er shathe compare kore dekhi:

| Dimension | MongoDB (Document) | PostgreSQL 16 (Relational + JSONB) | DynamoDB ([Key-Value](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb)) | Cassandra ([Wide-Column](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)) |
|---|---|---|---|---|
| **Data Model** | Hierarchical BSON documents (nested objects, arrays) | Normalized tables + optional `JSONB` columns | Partition key + optional sort key items (400 KB max) | Partition key + clustering columns wide rows |
| **Query Flexibility** | Rich secondary indexes, ESR, Aggregation Pipeline, ad-hoc filters | Unmatched: complex multi-table JOINs, CTEs, window functions | Strict: access patterns must be pre-designed via PK/SK + GSIs | Very strict: query-per-table design; no ad-hoc filtering |
| **Transactions & Consistency** | Single-doc ACID; multi-doc Snapshot ACID (higher cost on shards) | Full multi-table ACID with Serializable/Repeatable Read | TransactWriteItems (up to 100 items / 4 MB); tunable read | Tunable quorum; Lightweight Transactions (Paxos) very slow |
| **Horizontal Write Scaling** | Built-in range/hashed sharding via `mongos` + CSRS | Vertical first; manual sharding or Citus/NewSQL needed | Seamless serverless partitioning to millions of RPS | Masterless ring; linear horizontal write throughput |
| **Schema Governance** | Schema-on-read + optional `$jsonSchema` validation | Strict schema-on-write with foreign key constraints | Schemaless non-key attributes | Rigid column types per table |
| **Best Fit Workload** | Product catalogs, CMS, user profiles, nested aggregates | Financial ledgers, ERP, complex relational reporting | Predictable ultra-low-latency KV lookups at massive scale | High-volume append-only writes, telemetry, messaging logs |

### When to use

- **Nested, polymorphic domain objects:** Product catalog, CMS page builder, dynamic forms, ba configuration profiles jekhane protiti entity er structure alada ar evolve korche.
- **High-read aggregate workloads:** Jokhon ekta entity ar tar child items 90% shomoy ekshathe read hoy (order + line items, blog post + recent comments) ar JOIN overhead eliminate kore single-digit millisecond p99 lagbe.
- **Built-in horizontal scaling with rich queries:** Jokhon PostgreSQL single-primary write limit cross kore jacche, kintu DynamoDB/Cassandra er strict query limitation accept kora possible na — secondary indexes ar aggregation dorkar.
- **Rapid iteration with controlled validation:** Early-to-growth stage products jekhane schema frequent change hoy, kintu `$jsonSchema` + `schemaVersion` diye safety maintain kora hoy.

### When NOT to use

- **Complex many-to-many relational graphs & heavy ad-hoc JOINs:** Jodi apnar business logic e 6–8 ta normalized entity te arbitrary cross-entity JOIN ar referential integrity (foreign key cascade) core requirement hoy — PostgreSQL win korbe.
- **High-contention multi-entity ACID workloads:** Core banking ledger, double-entry accounting, ba airline seat inventory jekhane protiti transaction multiple tables/records lock kore — relational DB ba Distributed SQL ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)) better fit.
- **Ultra-high-volume append-only time-series or pure analytics:** Million events/sec sensor ingestion ba petabyte-scale BI queries e MongoDB storage cost ar RAM footprint expensive — [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases) ba [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) use korun.
- **Tiny team already running PostgreSQL with simple JSON needs:** Jodi shudhu 1–2 ta flexible metadata column lagbe ar scale < 500 GB / < 5,000 QPS, tahole PostgreSQL `JSONB` + GIN index use korun — polyglot operational overhead baraben na!

### Pros

- Natural mapping to application objects — development velocity fast ar read path e JOIN-free low latency.
- Powerful secondary indexing (compound ESR, multikey, partial, TTL, wildcard) plus expressive Aggregation Pipeline.
- Native Replica Sets (automatic failover) ar native Sharded Clusters (horizontal write scaling + Zone Sharding).
- Change Streams (built on oplog) real-time event-driven architecture ar CDC ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) er jonno out-of-the-box ready.

### Cons

- High RAM appetite — WiredTiger working set (indexes + hot docs) RAM e fit na korle performance cliff-edge e drop kore (p99 10ms theke 800ms+).
- No database-enforced foreign keys — denormalized data sync (Extended Reference updates) application code ba async worker e handle korte hoy.
- Multi-document transactions across shards incur 2PC overhead ar 60s lifetime constraints.
- Poor shard key choice silently degrades cluster into scatter-gather or hot-shard bottleneck.

### Alternatives

- **PostgreSQL with `JSONB`:** Jodi 80% data relational ar 20% semi-structured hoy; zero extra database to operate.
- **Amazon DynamoDB:** Serverless, zero-ops horizontal scale jodi access patterns 100% predictable hoy ([Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb)).
- **Couchbase:** Document DB with built-in memory-first caching ar SQL++ (N1QL) query language.
- **AWS DocumentDB / Azure Cosmos DB (MongoDB API):** Cloud-managed MongoDB-compatible options (note: wire-protocol compatibility 100% identical na — aggregation operators ar transaction limits carefully verify korte hoy).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Production e MongoDB incidents er 90% e niche deya 6-ta recurring mistake theke ashe:

- **Pitfall 1 — Unbounded Array Growth (The 16 MB Time Bomb):**
  - *Symptom:* Shuru te app fast chilo, kintu 6 mash por popular user ba viral post er write latency 5ms theke 600ms e uthe gelo, WiredTiger cache dirty ratio 20%+ cross korlo, ar ekdin `Document exceeds maximum allowed bson size of 16777216 bytes` error e write crash korlo.
  - *Root cause:* Parent document er bhitore `$push` diye unlimited comments, activity logs, ba notifications embed kora hoyeche. Protibar array barle document rewrite hoy, oplog size bloat hoy, ar multikey index e thousands of keys update hoy.
  - *Fix:* Array size strictly cap korun (`$slice` + `$jsonSchema` `maxItems`), ar 1:Many / 1:Squillions data ke Child-to-Parent Reference ba **Bucket Pattern** e model korun.

- **Pitfall 2 — Breaking the ESR Rule (In-Memory Sort Limit Crash):**
  - *Symptom:* Traffic barar shathe shathe query fail hocche `Sort exceeded memory limit of 104857600 bytes`, othoba p99 latency 2 seconds cross korche jokhon index exist kore.
  - *Root cause:* Compound index e Range field (`createdAt`) ke Sort ba Equality field er age rakha hoyeche (e.g., `{ createdAt: -1, status: 1 }` jokhon query kore `status = "PAID" AND createdAt >= X SORT BY totalCents`). MongoDB index diye sort korte na pere shob matching docs RAM e load kore sort korche.
  - *Fix:* Always order compound indexes as **Equality → Sort → Range**, ar deployment er age `explain("executionStats")` e verify korun `SORT` stage absent ar `totalKeysExamined / nReturned <= 2`.

- **Pitfall 3 — Default `w: 1` & `readConcern: "local"` Data Rollback:**
  - *Symptom:* Primary failover er por kichu customer complain korlo tader "Payment Confirmed" dekhiyeo order database theke gayeb hoye geche.
  - *Root cause:* Legacy driver config e `w: 1` chilo — primary RAM e write ack kore diechilo kintu secondary te replicate howar agei primary crash kore. New primary elect howar por old primary rejoin korle un-replicated writes rollback hoye disk e rollback file e chala jay.
  - *Fix:* Connection URI ba client options e explicitly `w: "majority"`, `j: true`, ar `readConcernLevel: "majority"` enforce korun, ar PSA (Arbiter) topology avoid kore 3 full data-bearing nodes (PSS) run korun.

- **Pitfall 4 — Monotonic Shard Key Creating a Hot Shard:**
  - *Symptom:* 6-shard cluster e CPU graph e Shard 6 er CPU 98% ar disk IOPS maxed out, kintu Shard 1 theke Shard 5 shudhu 8% CPU te idle boshe ache.
  - *Root cause:* Range-sharded collection e shard key hisebe `_id` (`ObjectId`) ba `createdAt` choose kora hoyeche. Protiti new document er value strictly increasing howay shob write shobshomoy highest-range chunk (ekta single shard) e giye pore.
  - *Fix:* Write-heavy workloads e **Hashed Shard Key** (`{ orderId: "hashed" }`) othoba high-cardinality non-monotonic **Compound Shard Key** (`{ tenantId: 1, _id: 1 }`) use korun.

- **Pitfall 5 — Working Set Exceeding WiredTiger RAM Cache:**
  - *Symptom:* Slow gradual degradation — ek mash age p99 chilo 12ms, ekhon 450ms, disk read IOPS skyrocket koreche, kintu kono slow query change hoy nai.
  - *Root cause:* Unused redundant indexes ar growing hot collection size WiredTiger cache (`50% of (RAM - 1 GB)`) chhariye geche, jar fole protiti query te page fault hoye disk read lagche.
  - *Fix:* `$indexStats` run kore zero-access redundant indexes drop korun, cold subset er jonno **Partial Indexes** use korun, old data archive/TTL korun, ar scale out (add shards) othoba RAM upgrade korun.

- **Pitfall 6 — Treating MongoDB Like a Normalized SQL DB (`$lookup` Everywhere):**
  - *Symptom:* API endpoint e 4-ta `$lookup` aggregation pipeline cholar fole p95 latency 900ms, ar sharded cluster e cross-shard network bandwidth saturated.
  - *Root cause:* Relational 3NF schema direct MongoDB te copy kora hoyeche without access-pattern modeling, plus `$lookup` er `foreignField` e index miss hoyeche.
  - *Fix:* Hot-path read entities ke Embed ba **Extended Reference Pattern** e redesign korun; jekhane `$lookup` unavoidable, shekhane `foreignField` e guaranteed index rakhun — ar jodi 80% queries multi-collection JOIN lage, honestly PostgreSQL e migrate korun.

### 1-Minute Cheat Sheet

- **Golden Modeling Rule:** Data accessed together should be stored together — embed for 1:1 and 1:Few (bounded), reference for 1:Many and 1:Squillions.
- **Hard Limits to Remember:** 16 MB max BSON document size; 100 MB per-stage aggregation RAM limit (use `allowDiskUse: true`); 60s default multi-doc transaction lifetime; max 1 array field per compound multikey index.
- **Schema Safety:** Never run production truly schemaless — enforce `$jsonSchema` validation (`warn` first, then `error`), store money as integer cents or `Decimal128`, and version documents with `schemaVersion`.
- **ESR Indexing Rule:** Compound index field order must be **Equality → Sort → Range**; verify every query with `explain("executionStats")` (zero `COLLSCAN`, low `keysExamined / nReturned`).
- **Shrink Index RAM:** Use **Partial Indexes** (`partialFilterExpression`) for skewed subsets and **TTL Indexes** for expiring data; audit unused indexes with `$indexStats`.
- **Aggregation Best Practices:** Put `$match` first to use indexes, `$project` early to trim payload, set `maxTimeMS` on every pipeline, and never run unindexed `$lookup` on hot paths.
- **Safe Durability Pair:** Always pair `w: "majority"` (+ `j: true`) with `readConcern: "majority"` on a 3+ data-node Replica Set (PSS, avoid Arbiters) to eliminate rollback anomalies.
- **Shard Key Formula:** High cardinality + even write distribution + query isolation — prefer compound keys like `{ tenantId: 1, _id: 1 }` or hashed keys; never range-shard on monotonic `_id` or `createdAt`.
- **Transactions Discipline:** Rely on single-document atomicity first; use multi-document `session.withTransaction()` (automatic `WriteConflict` retries) only for true cross-collection invariants.
- **WiredTiger Health Check:** Keep active indexes + hot working set inside WiredTiger cache (`~50% RAM`) — once page faults spike, latency degrades non-linearly.
