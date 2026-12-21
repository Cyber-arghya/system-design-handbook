---
title: "Search Engines & Elasticsearch"
description: "Inverted indexes, analyzers, BM25 scoring, distributed shards, near-real-time refresh, DB-to-search sync via CDC, and Elasticsearch vs OpenSearch."
---

# Search Engines & Elasticsearch

> Relational database e `LIKE '%iphone%'` chalale 10 million row full-table scan kore CPU 100% kore dey — ar typo, synonym, ba relevance ranking to durer kotha. Ei module e amra shikbo search engine er bhitore inverted index, BM25 scoring, distributed sharding, near-real-time refresh, CDC sync, ar OpenSearch kivabe kaj kore.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce marketplace banachen jekhane 15 million product ache. Ekjon user search bar e likhlo: `"wireless nois cancel headphone under 5000"`. Ekhon apnar PostgreSQL database ke bolun ei result ta 50 millisecond er moddhe dite:

1. `"nois"` ekta typo — user ashole `"noise"` khujche.
2. `"cancel"` ar `"cancelling"` ba `"cancellation"` ek-i root word.
3. `"headphone"` ar `"earphone"` ba `"headset"` related synonym hote pare.
4. Result gulo shudhu match holei hobe na — **relevance** onujayi rank korte hobe, jate exact title match sobar upore ashe ar description er moddhe ekbar mention thaka product niche thake.
5. Shobar sathe sidebar e **faceted counts** lagbe: Brand (`Sony: 42`, `Anker: 31`), Rating (`4+ stars: 88`), Price bucket (`0-2000: 19`, `2000-5000: 54`).

Jodi apni eta standard relational B-Tree index diye korte jan, tahole system instantly bhenge porbe. B-Tree index prefix lookup (`LIKE 'wireless%'`) fast korte pare, kintu leading wildcard (`LIKE '%headphone%'`) dile database puro table scan kore — 15 million row te p99 latency 40ms theke 8 second e jump kore, ar 200 concurrent user aslei database CPU 100% e freeze hoye jay. Even PostgreSQL er built-in `tsvector` + GIN index chhoto-majhari dataset e bhalo kaaj korleo, multi-terabyte scale, complex typo tolerance, custom synonym pipelines, distributed faceted aggregations, ar horizontal shard scaling e dedicated search engine chara upay nai.

**Simple analogy:** Bhebe dekhun ekta 800-page er textbook. Jodi apnake boli "ei boi-er kon kon page e 'BM25' ar 'sharding' shobdo ache?", apni ki page 1 theke page 800 porjonto line by line porben? Na — ota holo **forward scan** (relational full-table scan). Tar bodole apni boi-er ekdom shesher **Index page** e jaben, 'B' er niche `BM25: p.142, p.310, p.505` ar 'S' er niche `sharding: p.88, p.310, p.612` dekhben, ar duitar intersection `p.310` 2 second e ber kore felben. Search engine er core data structure — **Inverted Index** — thik ei kaaj tai kore, kintu billion-document scale e millisecond er moddhe.

Real-world system e dedicated search engine (primarily **Elasticsearch** ar tar Apache 2.0 fork **OpenSearch**, pashapashi Apache Solr, Meilisearch, Typesense) chara modern product kolpona kora kothin:

- **Product & catalog search:** Amazon, Daraz, Shopify — full-text search, typo tolerance, boosting, ar faceted filtering.
- **Log analytics & observability:** ELK / OpenSearch stack e daily terabytes of application logs index kore millisecond e error grep ar aggregation ([Logging at Scale](/track-13-observability/02-logging)).
- **Document & enterprise search:** Slack messages, GitHub code search, Notion pages, job boards.
- **Geo + text + vector hybrid search:** Uber Eats ba Airbnb er moto "sushi near Gulshan open now" — text relevance, geospatial filter ([Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing)), ar semantic vector similarity ([Vector Databases & Semantic Search](/track-06-nosql-specialized-stores/10-vector-databases)) ekshathe.

Ekta golden rule shuru tei mathay gethhe nin: **Elasticsearch ba OpenSearch holo ekta specialized secondary read store, primary source of truth database na.** Apnar primary transactional data thakbe PostgreSQL, MySQL, ba DynamoDB te, ar search engine shei data ke async bhabe sync kore search-optimized format e serve korbe.

## 2. Architecture & Visual Diagram

Production e kono boro application kokhono user er write request directly Elasticsearch e diye khanto hoy na. Primary database e write commit hoy, tarpor ekta reliable **Change Data Capture (CDC)** pipeline shei change gulo ke search cluster e bulk-index kore. Ar search request ashe alada read path diye, jekhane coordinating node distributed shards er upor **Query-then-Fetch** chalay.

```mermaid
flowchart LR
  subgraph WritePath["Write and Sync Path (Source of Truth to Search)"]
    APP["Application API"] --> PG[("PostgreSQL Primary")]
    PG -. "WAL stream" .-> DEB["Debezium CDC"]
    DEB --> KFK["Kafka Topic (products.cdc)"]
    KFK --> IDX["Search Indexer Worker"]
  end

  subgraph ReadPath["Search Read Path"]
    USER["Client (Web / Mobile)"] --> SAPI["Search Service API"]
  end

  subgraph Cluster["Elasticsearch / OpenSearch Cluster"]
    COORD["Coordinating Node"]
    P0[("Primary Shard 0 (Lucene)")]
    P1[("Primary Shard 1 (Lucene)")]
    R0[("Replica Shard 0")]
    R1[("Replica Shard 1")]
    CM["Cluster Manager / Master Nodes (3x)"]

    COORD --> P0
    COORD --> P1
    P0 -. "sync replication" .-> R0
    P1 -. "sync replication" .-> R1
    COORD -. "read fan-out" .-> R0
    COORD -. "read fan-out" .-> R1
    CM -. "cluster state" .-> COORD
  end

  IDX -- "_bulk API (external version)" --> COORD
  SAPI -- "Search DSL query" --> COORD
```

**Diagram walkthrough:**

- **PostgreSQL Primary** holo single source of truth. Protiti product create, update, ba price change ACID transaction e ekhane commit hoy.
- **Debezium CDC + Kafka** PostgreSQL er Write-Ahead Log (WAL) tail kore protiti row-level change ke durable event stream e publish kore ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
- **Search Indexer Worker** Kafka theke message batch kore (e.g., 500–2,000 doc per batch), denormalized search document build kore, ar Elasticsearch/OpenSearch er `_bulk` API te pathay.
- **Coordinating Node** holo stateless traffic router. Write request ashle document ID hash kore exact **Primary Shard** e pathay; search request ashle protiti shard er ekta copy (primary ba replica) te query fan-out kore result merge kore.
- **Primary & Replica Shards** holo independent Apache Lucene instance. Write age primary te jay, tarpor parallel e sob in-sync replica te replicate hoy. Read traffic primary ar replica duitai serve kore — tai replica barale read throughput ar high availability duitai bare.
- **Cluster Manager (Master) Nodes** (typically 3 dedicated node quorum e) cluster metadata manage kore: kon shard kon node e ache, index mapping ki, ar kon node alive. Era data hold kore na ba heavy search query execute kore na.

## 3. Deep Dive & Working Mechanism

### 3.1 Under the Hood of an Inverted Index

Elasticsearch ar OpenSearch duitai internally **Apache Lucene** er upor cholche. Ekta shard mane basically ekta complete Lucene index. Document index korar shomoy Lucene shudhu raw JSON save kore na — field type onujayi ekadhik specialized data structure build kore:

1. **Inverted Index (for full-text search):** Protiti unique term (token) ke tar corresponding **Postings List** e map kore. Postings list e thake:
   - **Document IDs** (sorted integers, delta-encoded ar Frame-of-Reference compressed) — fast set intersection (`AND`) ar union (`OR`) er jonno.
   - **Term Frequency (TF)** — oi document e term ta kotobar esheche (BM25 scoring er jonno).
   - **Positions & Offsets** — document er koto number position e term ta ache. Eta chhara phrase query (`"noise cancelling"`) ba highlight snippet kaaj korbe na.
2. **Term Dictionary + FST (Finite State Transducer):** Million million term er moddhe exact term khujte Lucene disk e full sorted term dictionary rakhe, ar RAM e ekta tiny prefix-compressed index (**FST**) rakhe. FST dekhe Lucene exact byte offset jene ekbar disk seek ei postings list load korte pare — binary search er cheye onek kom memory lage.
3. **Doc Values (Columnar Store):** Inverted index "term → doc" lookup e champion, kintu `ORDER BY price ASC` ba `GROUP BY brand` (aggregations) korte gele inverted index slow hoye jay. Tai Lucene index time ei ekta on-disk **columnar structure** (Doc Values) toiri kore, ja "doc → field value" mapping rakhe. Eta OS page cache theke read hoy, tai JVM heap explode kore na.
4. **BKD Trees (Block K-Dimensional Trees):** Numeric range (`price >= 1000 AND price <= 5000`), date range, IP address, ar geo-point query er jonno Lucene inverted index use kore na — multi-dimensional BKD tree use kore, ja range lookup ke microseconds e niye ashe.
5. **Stored Fields (`_source`):** Original JSON document ta compressed chunk (LZ4 ba DEFLATE) hisebe disk e stored thake, jate search sheshe user ke full JSON return kora jay.

Chhoto ekta concrete example dekhi. Dhorun amar kache 3 ta document ache:
- `Doc 1`: `"Sony wireless headphones"`
- `Doc 2`: `"Budget wireless earbuds"`
- `Doc 3`: `"Sony noise cancelling headphones"`

Analysis er por inverted index er structure hobe erokom:

| Term | Doc Freq | Postings List `(doc_id, tf, [positions])` |
|---|---|---|
| `budget` | 1 | `(2, 1, [0])` |
| `cancel` | 1 | `(3, 1, [2])` |
| `earbud` | 1 | `(2, 1, [2])` |
| `headphon` | 2 | `(1, 1, [2])`, `(3, 1, [3])` |
| `nois` | 1 | `(3, 1, [1])` |
| `soni` | 2 | `(1, 1, [0])`, `(3, 1, [0])` |
| `wireless` | 2 | `(1, 1, [1])`, `(2, 1, [1])` |

Ekhon user jokhon `"Sony headphones"` search kore, query analyzer etake `["soni", "headphon"]` e convert kore. Engine duita postings list intersect kore — `(1, 3)` instantly peye jay, `Doc 2` touch-i korte hoy na!

### 3.2 Analyzers & Tokenizers: Text Analysis Pipeline

Keno `"Headphones!"` ar `"headphone"` match korlo? Karon index time ar search time duitatei text ekta **Analyzer** pipeline er moddhe diye jay. Ekta analyzer er 3 ta ordered stage thake:

1. **Character Filters (0 or more):** Raw string tokenize howar age character level e clean kore. Example: `html_strip` (`<b>Sony</b>` → `Sony`), `mapping` (`&` → `and`).
2. **Tokenizer (exactly 1):** String ke individual token er stream e bhange ar protiti token er start/end character offset track kore. Common tokenizers:
   - `standard`: Unicode word boundaries onujayi bhange, punctuation fele dey (default).
   - `whitespace`: Shudhu space e bhange — SKU ba hyphenated code (`WH-1000XM5`) bhangte na chaile useful.
   - `keyword`: Puro string ke ekta single exact token hisebe rakhe (IDs, status enum, exact brand filter er jonno).
   - `edge_ngram`: Prefix token banay (`"sony"` → `["s", "so", "son", "sony"]`) — search-as-you-type autocomplete er jonno ([Design Search Autocomplete (Typeahead)](/track-15-case-studies/07-search-autocomplete)).
3. **Token Filters (0 or more):** Token stream modify, add, ba remove kore:
   - `lowercase`: Case-insensitive matching er jonno mandatory.
   - `asciifolding`: Accented character normalize kore (`café` → `cafe`).
   - `snowball` / `porter_stem`: Stemming kore (`"running"`, `"runs"`, `"ran"` → `"run"`).
   - `synonym_graph`: Multi-word synonym expand kore (`"ny"` ↔ `"new york"`, `"earphone"` ↔ `"headphone"`).
   - `stop`: High-frequency filler word (`the`, `is`, `of`) drop kore — kintu modern BM25 e IDF already common word er weight komiye dey, tai onek team stop-word removal off rakhe jate `"to be or not to be"` er moto phrase search na bhange.

**Critical rule: Index-time vs Search-time Analyzer.** Sadharonoto index time ar search time e **same analyzer** use kora hoy jate token match kore. Kintu duita famous exception ache:
- **Edge n-grams (autocomplete):** Index time e `edge_ngram` use korun (`"sony"` → `["s", "so", "son", "sony"]`), kintu search time e `standard` analyzer (`search_analyzer`) use korun! Jodi search time eo `edge_ngram` chalan, tahole `"son"` query ta `"s"` token generate kore sob `'s'` diye shuru word match kore relevance destroy kore dibe.
- **Synonyms:** Search time e `synonym_graph` dile apni synonym dictionary update korte parben index rebuild charai (just reload search analyzers API call kore).

Ar ekti best practice holo **Multi-fields**: ekta field ke `text` (analyzed, full-text search er jonno) ar tar sub-field `.keyword` (unanalyzed, exact filter, sorting, ar aggregations er jonno) duibhabei index kora — jemon `title` (text) + `title.keyword` (keyword).

### 3.3 Relevance Scoring: From TF-IDF to Okapi BM25

Match pawa matro half the job — baki half holo **ranking**. Keno ekta document `#1` e ashbe ar onnota `#47` e?

Purono search engine (Lucene 5 er age) **TF-IDF** (Term Frequency × Inverse Document Frequency) use korto:
- **TF:** Term ta document e joto bar ache, score toto beshi (`sqrt(tf)`).
- **IDF:** Term ta puro collection e joto rare, tar weight toto beshi (`log(N / df)`). `"bluetooth"` 1 million product e thakle kom weight pabe, `"xm5"` 12 ta product e thakle onek beshi weight pabe.

**TF-IDF er problem:** Term frequency unbound bhabe barte thake. Ekta spammy product description jodi `"iphone"` 50 bar repeat kore, TF-IDF take artificially upore tule dey. Ar boro document e naturally shob word beshi bar thake, tai chhoto crisp title unfairly penalize hoy.

Modern Lucene, Elasticsearch, ar OpenSearch default hisebe **Okapi BM25** (Best Matching 25) use kore. Protiti query term `q` er jonno document `D` er score holo:

```text
BM25(D, q) = IDF(q) * ( tf * (k1 + 1) ) / ( tf + k1 * (1 - b + b * (|D| / avgdl)) )

where:
  tf     = term frequency of q in document D
  |D|    = length of document D (in tokens)
  avgdl  = average document length across the shard
  IDF(q) = ln( 1 + (N - df + 0.5) / (df + 0.5) )
```

Ekhane duto tunable parameter magic ta kore:

1. **Term Frequency Saturation (`k1`, default `1.2`):** `"headphone"` 1 bar theke 3 bar hole score bhalo bare, kintu 5 bar theke 50 bar hole score asymptotically saturate hoye jay — keyword stuffing ar kaaj kore na!
2. **Document Length Normalization (`b`, default `0.75`, range `0` to `1`):** `|D| / avgdl` dekhe document ta average length er cheye boro naki chhoto. Ekta 5-word title e `"sony"` ekbar thaka, ar 500-word description e `"sony"` ekbar thakar moddhe 5-word title ta significantly beshi score pabe. `b = 0` dile length normalization off hoye jay.

**Query Context vs Filter Context (massive performance lever):**
Elasticsearch er `bool` query te duto distinct execution mode ache:
- **Query context (`must`, `should`):** Protiti matching document er jonno BM25 score calculate kore. Result cache hoy na (karon score context-dependent).
- **Filter context (`filter`, `must_not`):** Binary yes/no check (`in_stock: true`, `price <= 5000`, `category: "audio"`). **Kono BM25 score calculate kore na**, ar Lucene frequently used filter gulo ke memory te **Roaring Bitset** hisebe cache kore rakhe. Exact match ar range condition shobshomoy `filter` e rakhle query latency 3x–10x kome jay.

### 3.4 Shards, Replicas & Distributed Execution

Single node e 50 TB data ba 20,000 QPS handle kora shombhob na. Tai ekta logical **Index** ke multiple **Primary Shards** e horizontally partition kora hoy ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)), ar protiti primary shard er 1 ba er beshi **Replica Shard** different physical node e rakha hoy.

#### Document Routing Formula

Jokhon kono document write ba `GET /products/_doc/123` kora hoy, coordinating node exact shard ber kore ei deterministic formula diye:

```text
shard_num = hash(_routing) % number_of_primary_shards
```

Default bhabe `_routing` holo document er `_id`. Ei modulo formula er ekta huge operational consequence ache: **index create korar por `number_of_primary_shards` shohoje change kora jay na.** Primary shard count 5 theke 10 korle modulo value bodle jabe ar purono document ar khuje pawa jabe na — full reindex (ba `_split` / `_shrink` API diye notun index build) korte hobe. Onnodike `number_of_replicas` jekono shomoy dynamically 0 theke 1, 2, ba 5 kora jay downtime charai.

#### Distributed Write Flow

1. Client write request pathay jekono node e (sheta sei request er **Coordinating Node** hoye jay).
2. Coordinating node `hash(_id) % num_primaries` calculate kore request ta exact **Primary Shard** er node e forward kore.
3. Primary shard locally operation validate o execute kore (in-memory buffer + translog).
4. Primary shard parallel e sob **In-Sync Replica (ISR)** shard e write operation replicate kore (sequence number ar primary term shoho).
5. Sob in-sync replica confirm korle (by default `wait_for_active_shards=1` mane primary check, kintu replication sob in-sync copy te sync bhabe chole) primary coordinating node ke ACK dey, ar coordinating node client ke `201 Created` return kore.

#### Distributed Read Flow: Query-then-Fetch

Full-text search e amra jani na matching document kon shard e ache — tai coordinating node **scatter-gather** chalay duto phase e:

```mermaid
sequenceDiagram
  participant C as Client
  participant CN as Coordinating Node
  participant S0 as Shard 0 (Primary/Replica)
  participant S1 as Shard 1 (Primary/Replica)
  participant S2 as Shard 2 (Primary/Replica)

  C->>CN: GET /products/_search (size=10, query="sony headphone")
  Note over CN: Phase 1 - Query (Scatter-Gather)
  par Fan-out to all shards
    CN->>S0: Run query, return top 10 doc IDs + BM25 scores
    CN->>S1: Run query, return top 10 doc IDs + BM25 scores
    CN->>S2: Run query, return top 10 doc IDs + BM25 scores
  end
  S0-->>CN: 10 (doc_id, score) pairs
  S1-->>CN: 10 (doc_id, score) pairs
  S2-->>CN: 10 (doc_id, score) pairs
  Note over CN: Merge 30 entries via priority queue, pick global top 10

  Note over CN: Phase 2 - Fetch (Only winning shards)
  par Fetch full _source for winners
    CN->>S0: Multi-GET 4 winning doc IDs
    CN->>S2: Multi-GET 6 winning doc IDs
  end
  S0-->>CN: 4 full JSON documents
  S2-->>CN: 6 full JSON documents
  CN-->>C: 200 OK (Top 10 ranked hits + aggregations)
```

- **Why two phases?** Jodi protiti shard 10 ta full 5 KB document pathato 50-shard cluster e, coordinating node ke 2.5 MB unnecessary payload receive kore 98% fele dite hoto. Phase 1 e shudhu lightweight `(doc_id, float_score)` pairs ashe; Phase 2 e shudhu final winning K ta document fetch hoy.
- **Deep Pagination Trap (`from + size`):** Jodi client chay `from=10000, size=10`, tahole protiti shard ke **10,010** ta result sort kore coordinating node e pathate hoy! 20 shard thakle coordinating node 200,200 entry merge kore matro 10 ta rakhbe — CPU ar heap crash korbe. Ei karone Elasticsearch default `index.max_result_window = 10000` limit diye rakhe. Deep pagination er jonno `search_after` (cursor-based, Point-in-Time / PIT token shoho) use korte hoy.
- **Local IDF Skew & `dfs_query_then_fetch`:** Default bhabe protiti shard nijer local document frequency diye IDF calculate kore. Boro index e (millions of uniformly hashed docs) statistical distribution pray identical thake, kintu chhoto index e (e.g., 5,000 docs across 5 shards) local IDF skew hoye bhul ranking ashte pare. Tokhon `search_type=dfs_query_then_fetch` use korle ekta extra pre-flight round-trip e global term frequencies aggregate kore exact score dey (ba aro better: chhoto index e matro 1 ta primary shard rakhun!).

#### Shard Sizing & Node Roles (Production Rules of Thumb)

- **Target shard size:** Search workloads er jonno **10 GB – 30 GB** per shard; log/time-series workloads er jonno **30 GB – 50 GB**. 50 GB er beshi hole shard recovery (node failure er por network copy) ghontar por ghonta ney; 100 MB er chhoto hajar hajar shard thakle ("oversharding") Lucene segment overhead ar cluster state metadata JVM heap kheye fele.
- **Shard-to-heap ratio:** Maximum **20 shards per 1 GB of JVM heap** (30 GB heap node e hard ceiling ~600 shards; sweet spot 200–400).
- **JVM Heap Cap:** Kokhono **31 GB** er beshi JVM heap diben na! 32 GB cross korle JVM compressed object pointers (Compressed OOPs) haray, jar fole 48 GB heap o 31 GB er cheye kom effective memory dey. Baki 50% machine RAM **OS Filesystem Page Cache** er jonno chhere din — Lucene er real speed shei OS cache thekei ashe!
- **Dedicated Node Roles:** Production cluster e (6+ nodes) 3 ta dedicated **Master / Cluster Manager** node rakhun (small CPU/RAM, quorum via Raft-like Zen2/Cluster Coordination, [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)), baki **Data nodes** (Hot/Warm/Cold tiers), ar heavy aggregation/ML workloads e dedicated **Coordinating nodes**.

### 3.5 Near-Real-Time (NRT) Refresh, Translog & Segment Merging

Ekta classic interview proshno: *"Elasticsearch e document write korar sathe sathe `201 Created` pelam, kintu 100ms por search korle document ta pelam na — keno?"*

Uttar ta Lucene er immutable segment architecture e lukano ache. Lucene er inverted index files **immutable** — disk e lekhar por ar in-place update kora jay na (LSM-Tree er SSTable er moto, [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)). Protiti single write e disk e `fsync` kore notun inverted index open korle throughput 50 docs/sec e neme jaito. Tai Elasticsearch **Near-Real-Time (NRT)** pipeline use kore:

```mermaid
flowchart TD
  REQ["Index / Update / Delete Request"] --> BUF["In-Memory Indexing Buffer"]
  REQ --> TL["Append-Only Translog (fsync per request)"]
  BUF -- "Every refresh_interval (default 1s)" --> SEG["New Immutable Lucene Segment (OS Page Cache)"]
  SEG --> SEARCH["Immediately Searchable!"]
  SEG -- "Background Flush (every 30m or 512MB translog)" --> DISK["fsync Segments to Disk + Truncate Translog"]
  SEG -- "Background Tiered Merge Policy" --> MERGE["Merged Larger Segment (Reclaim Soft Deletes)"]
  MERGE --> DISK
```

Step-by-step lifecycle:

1. **Buffer + Translog (Durability):** Write ashle document duijaygay jay — (a) **In-Memory Indexing Buffer** (ekhono searchable na), ar (b) **Translog** (Write-Ahead Log). Default `index.translog.durability = request` setting e protiti request ack dewar age translog disk e `fsync` hoy. Node crash korle restart er shomoy translog replay hoye uncommitted document recover hoy.
2. **Refresh (Searchability — default every 1 second):** Protiti 1 second por background refresh task in-memory buffer er document gulo diye ekta lightweight **Immutable Lucene Segment** build kore **OS Filesystem Page Cache** e likhe dey — expensive disk `fsync` charai! Segment OS cache e asha matroi Lucene reader ota open kore ar document **searchable** hoye jay. Ei 1-second delay tar karonei etake **Near-Real-Time (NRT)** bole. (Bulk initial data load er shomoy `refresh_interval: "-1"` kore load sesh hole `1s` e firiye anle indexing speed 3x–5x bare.)
3. **Flush (Lucene Commit — default every 30 min or 512 MB translog):** Background flush task OS cache er sob segment disk e `fsync` kore, Lucene commit point write kore, ar purono translog truncate kore space free kore.
4. **Updates & Deletes (Soft Deletes):** Jehetu segments immutable, document delete korle disk theke muche na — ekta `.del` bitset file e doc ID ke "deleted" mark kore. Update mane internally **soft-delete old doc + index new doc**. Search er shomoy deleted docs filter out hoye jay.
5. **Segment Merging:** Protiti second e ekta kore chhoto segment toiri hole file descriptor ar search latency (protiti segment alada query korte hoy) bere jabe. Tai background **TieredMergePolicy** chhoto segment gulo ke merge kore boro segment banay, ar merge er shomoy soft-deleted document permanently disk theke purge kore.

### 3.6 Keeping Search in Sync with the Primary DB: Dual Write vs CDC

Apnar primary DB (PostgreSQL) ar search index (Elasticsearch/OpenSearch) er moddhe data sync rakha system design er onnotomo tricky problem. Ekhane 3 ta main pattern ache:

#### Pattern 1: Application Dual Write (Anti-Pattern)

Application code age PostgreSQL e `UPDATE products SET price = 4500`, tarpor direct `esClient.index(...)` call kore.

- **Keno fail kore?**
  1. **Partial failure:** Postgres commit holo, ES network timeout khailo — ekhon DB te price 4,500, search e 5,500 forever!
  2. **Race condition (out-of-order writes):** Request A (`price=4500`) ar Request B (`price=4200`) concurrent e ashlo. Postgres e B pore commit holo (final price 4,200), kintu network jitter e Request A er ES call B er pore pouchalo — search index e stale 4,500 overwrite hoye gelo!

#### Pattern 2: Transactional Outbox + Relay Worker

PostgreSQL er same ACID transaction e business table ar ekta `outbox_events` table e event insert kora hoy. Background worker outbox poll kore search cluster e bulk-index kore. Eta partial failure solve kore, kintu extra table maintenance ar polling overhead thake (details: [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

#### Pattern 3: Change Data Capture (CDC) + Kafka + Idempotent Bulk Indexer (Gold Standard)

1. **Debezium** PostgreSQL er logical replication slot theke WAL stream pore — application code e kono extra dual-write logic lage na.
2. Protiti change event (`before`, `after`, `op`, `version`/`updated_at`) **Kafka** topic e publish hoy, partition key hisebe `product_id` diye ([Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).
3. **Indexer Consumer** Kafka theke batch pull kore (e.g., 500 events or every 500ms), needed join/enrichment kore, ar `_bulk` API diye Elasticsearch/OpenSearch e pathay.
4. **Out-of-order Protection via External Versioning:** Bulk request e `version: doc.version` ar `version_type: "external"` pathale Elasticsearch strictly check kore: *notun version > existing indexed version* holei kebol overwrite korbe, nahole stale event ta `409 Conflict` diye safely ignore korbe!
5. **Full Reindexing & Zero-Downtime Mapping Changes:** Search mapping e ekta field er analyzer change korte chaile existing index in-place edit kora jay na. Production pattern holo **Index Aliases**: application kokhono physical index name (`products_v1`) query kore na — shobshomoy logical alias (`products_read`) query kore. Schema change lagle `products_v2` create korun, CDC snapshot/replay ba `_reindex` API diye backfill korun, tarpor single atomic `_aliases` API call e `products_read` ke `v1` theke `v2` te swap kore din — **zero downtime**.

### 3.7 OpenSearch vs Elasticsearch: Architecture, Licensing & Ecosystem

2021 shaler January te Elastic N.V. Elasticsearch ar Kibana er license **Apache 2.0** theke dual **SSPL (Server Side Public License) / Elastic License v2** e change kore — mainly cloud provider der (especially AWS) Elasticsearch ke managed service hisebe offer kora thekate. Response e AWS Elasticsearch `7.10.2` (last Apache 2.0 version) fork kore **OpenSearch** ar **OpenSearch Dashboards** launch kore. 2024 e AWS OpenSearch project ke **Linux Foundation** er under e **OpenSearch Software Foundation** e donate kore (vendor-neutral governance), ar onnodike Elastic 2024 er August e Elasticsearch e **AGPLv3** open-source license option add kore.

Dui engine-i Apache Lucene er upor based, API syntax 85–90% similar, kintu 2025+ e tara distinct path e evolve koreche:

| Dimension | Elasticsearch (8.x / 9.x) | OpenSearch (2.x / 3.x) |
|---|---|---|
| **License & Governance** | Elastic License v2 / SSPL / AGPLv3 (Elastic N.V. controlled) | Apache 2.0 (OpenSearch Software Foundation / Linux Foundation) |
| **Security & Alerting** | Basic TLS/RBAC free; SAML/OIDC SSO, field-level security, ML paid tier | Full security (RBAC, SAML, OIDC, audit logs, alerting, anomaly detection) 100% free built-in |
| **Storage & Query Engine** | Lucene + ES\|QL (piped query language) + BBQ (Better Binary Quantization) vectors | Lucene + PPL/SQL + pluggable k-NN engines (Faiss, NMSLIB, Lucene HNSW) + Segment Replication |
| **Replication Model** | Document replication (primary indexes, replicas re-index independently) | Supports **Segment Replication** (primary builds Lucene segment once, copies binary segment to replicas — up to 40% lower replica CPU) |
| **Client SDKs** | Official Elastic clients refuse to connect to OpenSearch clusters (product check) | Dedicated `@opensearch-project/opensearch` & `opensearch-go` clients |
| **Managed Cloud** | Elastic Cloud (AWS/GCP/Azure), Elastic Cloud Serverless | Amazon OpenSearch Service (Provisioned & Serverless), Aiven, Instaclustr |

**Practical rule:** Apni jodi AWS ecosystem e thaken, permissive Apache 2.0 license chan, ba enterprise SSO/RBAC/alerting er jonno Elastic Platinum license pay korte na chan — **OpenSearch** strong default. Ar jodi Elastic er latest Lucene optimizations, ES\|QL, Elastic Observability/SIEM suite, ba Elastic Cloud Serverless chan — **Elasticsearch** battle-tested leader.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Index Mapping, Custom Analyzer & Hybrid Bool Query

Nicher JSON ta ekta e-commerce product index (`products_v2`) er production-ready setup. Ekhane index-time vs search-time analyzer separation, `text` + `keyword` multi-fields, explicit `dynamic: "strict"` (mapping explosion atkate), ar ekta fast `bool` query (BM25 `must` + cached `filter` + faceted `aggs`) dekhano holo.

Index creation request (`PUT /products_v2`):

```json
{
  "settings": {
    "number_of_shards": 6,
    "number_of_replicas": 1,
    "refresh_interval": "1s",
    "analysis": {
      "filter": {
        "english_stemmer": {
          "type": "stemmer",
          "language": "english"
        },
        "autocomplete_edge_ngram": {
          "type": "edge_ngram",
          "min_gram": 2,
          "max_gram": 15
        },
        "product_synonyms": {
          "type": "synonym_graph",
          "synonyms": [
            "earphone, earbud, headphone, headset",
            "tv, television",
            "laptop, notebook"
          ]
        }
      },
      "analyzer": {
        "product_index_analyzer": {
          "type": "custom",
          "char_filter": ["html_strip"],
          "tokenizer": "standard",
          "filter": ["lowercase", "asciifolding", "english_stemmer"]
        },
        "product_search_analyzer": {
          "type": "custom",
          "tokenizer": "standard",
          "filter": ["lowercase", "asciifolding", "product_synonyms", "english_stemmer"]
        },
        "autocomplete_index_analyzer": {
          "type": "custom",
          "tokenizer": "standard",
          "filter": ["lowercase", "asciifolding", "autocomplete_edge_ngram"]
        }
      }
    }
  },
  "mappings": {
    "dynamic": "strict",
    "properties": {
      "product_id": { "type": "keyword" },
      "title": {
        "type": "text",
        "analyzer": "product_index_analyzer",
        "search_analyzer": "product_search_analyzer",
        "fields": {
          "keyword": { "type": "keyword", "ignore_above": 256 },
          "autocomplete": {
            "type": "text",
            "analyzer": "autocomplete_index_analyzer",
            "search_analyzer": "standard"
          }
        }
      },
      "description": {
        "type": "text",
        "analyzer": "product_index_analyzer",
        "search_analyzer": "product_search_analyzer"
      },
      "brand": { "type": "keyword" },
      "category": { "type": "keyword" },
      "price_bdt": { "type": "integer" },
      "rating": { "type": "scaled_float", "scaling_factor": 10 },
      "in_stock": { "type": "boolean" },
      "updated_at": { "type": "date" }
    }
  }
}
```

Ekhon ei index e ekta real search query (`POST /products_read/_search`) chalano jak — jekhane `title` ke `description` er cheye 3x boost dewa hoyeche, typo tolerance (`fuzziness: "AUTO"`) enable kora, exact condition gulo cached `filter` context e rakha, ar sidebar facets `aggs` diye tola hocche:

```json
{
  "size": 20,
  "track_total_hits": 10000,
  "query": {
    "bool": {
      "must": [
        {
          "multi_match": {
            "query": "wireless nois cancel headphone",
            "fields": ["title^3", "description"],
            "type": "best_fields",
            "fuzziness": "AUTO",
            "prefix_length": 1,
            "operator": "and"
          }
        }
      ],
      "filter": [
        { "term": { "in_stock": true } },
        { "range": { "price_bdt": { "lte": 5000 } } }
      ]
    }
  },
  "aggs": {
    "brands": { "terms": { "field": "brand", "size": 10 } },
    "price_ranges": {
      "range": {
        "field": "price_bdt",
        "ranges": [
          { "key": "under_2000", "to": 2000 },
          { "key": "2000_to_5000", "from": 2000, "to": 5000 }
        ]
      }
    }
  }
}
```

Lokkho korun: `dynamic: "strict"` dewar karone kono developer accidentally arbitrary nested JSON field push korle request reject hobe — silent mapping explosion hobe na. Ar `track_total_hits: 10000` dewar karone Lucene Block-Max WAND optimization use kore millions of document skip kore top 20 return korte pare, jate p99 latency 180ms theke 15ms e neme ashe.

### 4.2 Idempotent CDC-to-Search Bulk Indexer (TypeScript)

Production e CDC event (Kafka theke asha Debezium message) ekta ekta kore index korle cluster choke kore jay. Tar bodole amra events batch kore `_bulk` API te pathai, **external versioning** diye out-of-order events guard kori, ar individual item failure (e.g., `409 version_conflict` vs `400 mapper_parsing_exception`) alada bhabe handle kori.

```ts
// cdc-bulk-indexer.ts — Idempotent Kafka CDC consumer -> Elasticsearch/OpenSearch _bulk writer.
// Works identically against Elasticsearch 8+ and OpenSearch 2+ HTTP _bulk endpoints.

const SEARCH_ENDPOINT = process.env.SEARCH_ENDPOINT ?? 'http://localhost:9200';
const WRITE_ALIAS = 'products_write';
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_BATCH_SIZE = 500;

interface ProductCdcEvent {
  readonly op: 'c' | 'u' | 'd'; // Debezium create, update, delete
  readonly productId: string;
  readonly version: number; // Monotonic DB sequence or epoch_ms from PostgreSQL
  readonly payload?: {
    readonly title: string;
    readonly description: string;
    readonly brand: string;
    readonly category: string;
    readonly price_bdt: number;
    readonly rating: number;
    readonly in_stock: boolean;
    readonly updated_at: string;
  };
}

interface BulkResponseItem {
  index?: { _id: string; status: number; error?: { type: string; reason: string } };
  delete?: { _id: string; status: number; error?: { type: string; reason: string } };
}

interface BulkResponse {
  errors: boolean;
  items: BulkResponseItem[];
}

interface BatchResult {
  indexed: number;
  skippedStale: number;
  failedIds: string[];
}

/**
 * Builds an NDJSON payload for the _bulk API using external versioning.
 * Out-of-order CDC messages with older version numbers safely return 409 and are ignored.
 */
function buildNdjsonBulkBody(events: readonly ProductCdcEvent[]): string {
  const lines: string[] = [];

  for (const event of events) {
    if (!event.productId || event.version <= 0) {
      throw new Error(`Invalid CDC event metadata: ${JSON.stringify(event)}`);
    }

    if (event.op === 'd') {
      lines.push(
        JSON.stringify({
          delete: {
            _index: WRITE_ALIAS,
            _id: event.productId,
            version: event.version,
            version_type: 'external',
          },
        }),
      );
      continue;
    }

    if (!event.payload) {
      throw new Error(`Missing payload for upsert event productId=${event.productId}`);
    }

    lines.push(
      JSON.stringify({
        index: {
          _index: WRITE_ALIAS,
          _id: event.productId,
          version: event.version,
          version_type: 'external',
        },
      }),
    );
    lines.push(JSON.stringify({ product_id: event.productId, ...event.payload }));
  }

  // _bulk NDJSON strictly requires a trailing newline
  return `${lines.join('\n')}\n`;
}

export async function flushCdcBatch(events: readonly ProductCdcEvent[]): Promise<BatchResult> {
  if (events.length === 0) {
    return { indexed: 0, skippedStale: 0, failedIds: [] };
  }
  if (events.length > MAX_BATCH_SIZE) {
    throw new Error(`Batch size ${events.length} exceeds MAX_BATCH_SIZE=${MAX_BATCH_SIZE}`);
  }

  const body = buildNdjsonBulkBody(events);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${SEARCH_ENDPOINT}/_bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      // Cluster-level error (429 Too Many Requests / 503 Unavailable) -> caller retries with backoff
      throw new Error(`Bulk HTTP failure status=${response.status} body=${await response.text()}`);
    }

    const result = (await response.json()) as BulkResponse;
    let indexed = 0;
    let skippedStale = 0;
    const failedIds: string[] = [];

    for (const item of result.items) {
      const action = item.index ?? item.delete;
      if (!action) continue;

      if (action.status >= 200 && action.status < 300) {
        indexed += 1;
      } else if (action.status === 409) {
        // External version conflict: a newer version is already indexed; safe to drop
        skippedStale += 1;
      } else if (action.status === 404 && item.delete) {
        // Delete for a document not present in search is idempotently complete
        skippedStale += 1;
      } else {
        // Hard error (e.g., 400 mapping error, 429 shard rejection) -> route to DLQ or retry
        console.error(`Bulk item failed id=${action._id} status=${action.status}`, action.error);
        failedIds.push(action._id);
      }
    }

    return { indexed, skippedStale, failedIds };
  } finally {
    clearTimeout(timer);
  }
}
```

Ei pattern er duto subtle production detail lokkho korun:
1. `_bulk` HTTP status `200 OK` ashleo response body er `errors: true` hote pare (ekta batch e 498 ta doc pass korlo, 2 ta mapping error khailo). Shudhu `response.ok` check korle silent data loss hobe — protiti `item` iterate kore check kora mandatory.
2. `409 Conflict` mane kono error na — `version_type: "external"` er karone purono stale event ke engine safely discard koreche, jate out-of-order Kafka redelivery kokhono latest price overwrite na kore!

### 4.3 Zero-Downtime Reindexing & Atomic Alias Swap

Dhorun apnake `products_v1` theke `products_v2` te migrate korte hobe (notun analyzer ba primary shard count 3 theke 6 korar jonno) 1 second o downtime chara. Nicher operational script ta exact production sequence dekhay:

```bash
#!/usr/bin/env bash
# zero-downtime-reindex.sh — Rebuild index with new mapping/shards and swap read alias atomically.
set -euo pipefail

ES_URL="${ES_URL:-http://localhost:9200}"

# Step 1: Create new index with refresh disabled for 3x-5x faster initial backfill
curl -fsS -X PUT "${ES_URL}/products_v2" \
  -H "Content-Type: application/json" \
  -d '{
    "settings": {
      "number_of_shards": 6,
      "number_of_replicas": 0,
      "refresh_interval": "-1"
    },
    "mappings": { "dynamic": "strict", "properties": { "title": { "type": "text" } } }
  }'

# Step 2: Reindex existing data asynchronously with throttling to protect live search latency
TASK_ID=$(curl -fsS -X POST "${ES_URL}/_reindex?wait_for_completion=false&requests_per_second=5000" \
  -H "Content-Type: application/json" \
  -d '{
    "source": { "index": "products_v1", "size": 1000 },
    "dest":   { "index": "products_v2", "version_type": "external" }
  }' | jq -r '.task')

echo "Reindex task started: ${TASK_ID} (poll GET /_tasks/${TASK_ID} until completed=true)"

# Step 3: After backfill completes and CDC dual-write catches up, restore replicas & refresh
curl -fsS -X PUT "${ES_URL}/products_v2/_settings" \
  -H "Content-Type: application/json" \
  -d '{
    "index": {
      "number_of_replicas": 1,
      "refresh_interval": "1s"
    }
  }'

# Wait for cluster green on products_v2 before cutover
curl -fsS "${ES_URL}/_cluster/health/products_v2?wait_for_status=green&timeout=120s" > /dev/null

# Step 4: Atomic alias swap — zero downtime, zero split-brain reads
curl -fsS -X POST "${ES_URL}/_aliases" \
  -H "Content-Type: application/json" \
  -d '{
    "actions": [
      { "remove": { "index": "products_v1", "alias": "products_read" } },
      { "add":    { "index": "products_v2", "alias": "products_read" } }
    ]
  }'
```

Ekhane `number_of_replicas: 0` ar `refresh_interval: "-1"` diye backfill korle primary shard fast bulk-index kore, ar cutover er age replica restore kore cluster health `green` verify kora hoy. `_aliases` API call ta cluster state e single atomic transaction hisebe execute hoy — kono user kokhono half-empty index ba duplicate result dekhe na.

## 5. System Designer's Trade-offs

Search engine choose korar shomoy sobcheye boro bhul holo *"search lagbe = Elasticsearch"* blind decision neya. Dataset size, latency budget, operational team size, ar query complexity onujayi option compare korun:

| Dimension | Elasticsearch / OpenSearch | PostgreSQL FTS (`tsvector` + `pg_trgm`) | Meilisearch / Typesense | Managed SaaS (Algolia) |
|---|---|---|---|---|
| **Sweet-spot scale** | 10M – 10B+ docs (multi-TB, distributed) | Up to ~5M–10M docs (single DB node) | Up to ~50M docs (RAM-heavy) | Up to ~100M records (SaaS limits) |
| **Relevance & Typo Quality** | High (customizable BM25, synonyms, hybrid vector) | Basic (ts_rank, limited typo via trigrams) | Excellent out-of-the-box typo tolerance | Best-in-class out-of-the-box merchandising |
| **Aggregations & Analytics** | World-class (multi-level facets, histograms, logs) | SQL `GROUP BY` (slow on large text matches) | Basic faceting only | Good faceting, weak general analytics |
| **DB Sync Complexity** | High (needs CDC / Outbox + reindex pipelines) | **Zero** (same ACID transaction as primary DB) | Medium (CDC / webhook sync needed) | Medium (CDC / SDK sync needed) |
| **Operational Overhead** | High (JVM tuning, shard sizing, merges, upgrades) | Zero extra infra (reuse existing Postgres) | Low (single binary, minimal tuning) | Zero (fully managed SaaS) |
| **Cost at High Scale** | Moderate–High (self-hosted or cloud cluster) | Lowest | Low–Moderate (needs enough RAM) | Expensive per 1,000 search operations |

### When to use Elasticsearch / OpenSearch

- Apnar **10M+ searchable documents** ba multi-terabyte log/event data ache ja single-node database e fit kore na.
- Complex relevance tuning dorkar: field boosting, multi-language stemming, custom synonyms, fuzzy typo matching, ar **hybrid BM25 + vector search**.
- Real-time **faceted navigation** ar analytical aggregations (`terms`, `date_histogram`, percentiles) millisecond latency te serve korte hobe.
- Log analytics, APM, ar security event search (SIEM) er jonno high-ingestion append-only store dorkar.

### When NOT to use Elasticsearch / OpenSearch

- **As a primary transactional database:** Kono ACID multi-document transaction nai, NRT refresh lag ache, ar split-brain / translog edge case e data integrity PostgreSQL er moto guaranteed na.
- **Small catalog (< 1M rows) with simple search:** PostgreSQL er `tsvector` + GIN index + `pg_trgm` zero extra infrastructure ar zero sync bug diye 90% requirement solve kore dey.
- **High-frequency in-place updates on the same documents:** Protiti update mane soft-delete + re-index + expensive background segment merging. Counter update (e.g., `view_count++` 5,000 times/sec) search engine e korle I/O thrash kore cluster mara jabe — Redis ba primary DB te rakhun, periodically batch sync korun.
- **Complex relational joins:** Search engine denormalized flat document er jonno bana; `nested` ba `join` (parent-child) types memory ar CPU kill kore.

### Pros

- Sub-50ms full-text search, typo tolerance, ar multi-facet aggregation billions of document er upor.
- Horizontally scalable read throughput (replica add korlei QPS bare) ar storage capacity (shards).
- Rich ecosystem: BM25, geospatial queries, k-NN vector search, log pipelines, Dashboards/Kibana.

### Cons

- **Eventual consistency & sync tax:** Primary DB er shathe CDC pipeline, versioning, ar reindex runbook maintain korte hoy ([Consistency Models](/track-09-distributed-systems/03-consistency-models)).
- **Heavy resource footprint:** JVM heap + OS page cache + disk I/O tuning na janle cluster silently degrade kore.
- **Rigid primary shard topology:** Bhul shard count dile live cluster e full reindex korte hoy.

### Alternatives

- **PostgreSQL Full-Text Search (`tsvector` + `pg_trgm` + `pgvector`):** Zero sync overhead; chhoto-majhari app er jonno best starting point.
- **Typesense / Meilisearch:** Ultra-fast, typo-tolerant site/e-commerce search with almost zero tuning (C++/Rust, no JVM GC pauses).
- **Algolia:** Managed SaaS search with merchandising UI; small team er jonno fastest time-to-market, kintu high traffic e cost rapidly bare.
- **ClickHouse / Grafana Loki:** Jodi use case shudhu high-volume log/event analytics hoy (rich BM25 relevance scoring dorkar na), ClickHouse ba Loki Elasticsearch er cheye 3x–5x kom storage ar RAM e chole ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Oversharding (The "Thousand Tiny Shards" Death Spiral).**
  *Symptom:* Cluster e matro 50 GB data, kintu JVM heap 90% full, GC pause 5 second, ar cluster state update timeout khacche.
  *Root cause:* Daily time-based index e default 5 primary + 1 replica diye 1 bochore 3,650 ta 15 MB shard toiri hoyeche — protiti shard overhead memory ar Lucene file handle dhore rakhe.
  *Fix:* Target 10–50 GB per shard; monthly index ba ILM/ISM rollover (`max_primary_shard_size: "30gb"`) use korun, ar 20 shards per GB of heap limit strictly enforce korun.

- **Mapping Explosion (Unbounded Dynamic Fields).**
  *Symptom:* Cluster suddenly unresponsive, master node OOM crash, ar notun document index fail korche (`Limit of total fields [1000] has been exceeded`).
  *Root cause:* Default `dynamic: true` thakay kono service user-generated JSON keys (jemon `metadata.user_849201_flag`) index kore 50,000 unique field mapping cluster state e dhukiye diyeche.
  *Fix:* Production index e `dynamic: "strict"` (ba unknown field ke `flattened` type e rakha) set korun, ar schema evolution controlled CI pipeline diye manage korun.

- **Deep Pagination with `from + size` OOM.**
  *Symptom:* Bot ba scraper `?page=5000` hit korar shathe shathe coordinating node er JVM heap spike kore `CircuitBreakingException` ba full node crash.
  *Root cause:* `from=50000, size=20` bolle protiti shard 50,020 doc sort kore coordinating node e pathay, ja quadratic memory ar CPU consume kore.
  *Fix:* `index.max_result_window` default 10,000 e rakhun; UI te deep pagination block korun, ar programmatic export/scroll er jonno Point-in-Time (PIT) + `search_after` cursor use korun.

- **JVM Heap Over-Allocation (> 31 GB) Starving OS Page Cache.**
  *Symptom:* 64 GB RAM machine e 48 GB JVM heap dilam "aro performance pabo" bhebe, kintu search p99 latency aro kharap hoye 800ms e chole gelo ar stop-the-world GC pause bere gelo.
  *Root cause:* 32 GB er upore JVM Compressed OOPs off hoye pointer size double hoy, ar Lucene er segment files cache korar jonno OS Page Cache e porjapto RAM thake na — protiti query disk I/O hit kore.
  *Fix:* JVM heap 50% of RAM e rakhun with a hard cap of **30–31 GB** (`-Xms30g -Xmx30g`), baki 50%+ OS filesystem cache er jonno chhere din.

- **Dual-Write Drift & Silent `_bulk` Partial Failures.**
  *Symptom:* E-commerce site e out-of-stock product search e "In Stock" dekhacche, ba price change howar 2 ghonta por-o purono price dekhacche.
  *Root cause:* App code DB ar ES e dual write korchilo (partial failure + out-of-order race), othoba bulk worker shudhu HTTP `200 OK` dekhe response body er `errors: true` ignore koreche.
  *Fix:* Primary DB theke CDC (Debezium + Kafka) diye sync korun, `version_type: "external"` use korun, ar `_bulk` response er protiti item inspect kore failed doc DLQ/retry te pathan.

- **Updating Hot Fields (e.g., View Counts) Directly in Search.**
  *Symptom:* Disk I/O 100%, indexing queue rejections (`429 es_rejected_execution_exception`), ar search latency spike.
  *Root cause:* Protiti page view e search document update koray hajar hajar soft-deleted doc ar relentless background Lucene segment merging trigger hocche.
  *Fix:* Rapidly changing counters Redis ba primary DB te accumulate korun, ar 5–15 minute por por batch kore search index e sync korun (ba query time e side-lookup merge korun).

### 1-Minute Cheat Sheet

- **Inverted Index** maps `term -> postings list (doc_ids, tf, positions)` — leading-wildcard full-text search ke seconds theke milliseconds e ane.
- **Doc Values** (columnar on-disk) sorting ar aggregations handle kore; **BKD Trees** numeric/date/geo range queries fast kore.
- **Analysis pipeline:** `Char Filters -> Tokenizer -> Token Filters`. Autocomplete e index-time `edge_ngram` + search-time `standard` use korun; multi-fields (`text` + `.keyword`) use korun.
- **Okapi BM25** TF-IDF ke improve kore term frequency saturation (`k1 = 1.2`) ar length normalization (`b = 0.75`) diye. Exact constraints shobshomoy **Filter context** e rakhun (cached bitsets, zero scoring cost).
- **Routing:** `shard = hash(_routing) % num_primaries` — primary shard count immutable (reindex lage), replica count dynamically changeable.
- **Query-then-Fetch:** Phase 1 scatter-gather returns `(doc_id, score)`; Phase 2 fetches `_source` only for global top K. Deep pagination e `search_after` + PIT use korun, `from + size` na.
- **Near-Real-Time (NRT):** Write -> In-memory buffer + fsynced **Translog** (durability) -> **Refresh** every `1s` creates immutable Lucene segment in OS page cache (searchable!) -> **Flush** fsyncs to disk & truncates translog -> **Segment Merge** reclaims soft deletes.
- **Shard & Memory rules:** 10–50 GB per shard, max 20 shards per GB heap, JVM heap max **31 GB** (baki 50% RAM OS Page Cache er jonno).
- **DB Sync:** Search engine is a **secondary read store**, never source of truth. Avoid dual writes — use **CDC (Debezium -> Kafka) + `_bulk` API + `version_type: "external"`**, ar schema change e **Index Alias atomic swap**.
- **OpenSearch vs Elasticsearch:** OpenSearch is Apache 2.0 (Linux Foundation) with free built-in security/alerting and Segment Replication; Elasticsearch offers ES\|QL, latest Elastic features, and Elastic Cloud — pick based on licensing, cloud ecosystem, and feature needs.
