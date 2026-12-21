---
title: "Vector Databases & Semantic Search"
description: "Embeddings, distance metrics, HNSW and IVF ANN indexes, pgvector, hybrid BM25+vector search with RRF, and production RAG retrieval architecture."
---

# Vector Databases & Semantic Search

> Traditional search engine shudhu word match korte pare, kintu user jokhon likhe "amar card e unknown charge katse" ar apnar help doc e lekha thake "unauthorized billing dispute", tokhon keyword search zero result dey. Ei module e amra shikbo vector embedding, distance metric, HNSW/IVF ANN index, pgvector, hybrid search, ar production RAG retrieval architecture kivabe kaj kore.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta SaaS company er customer support knowledge base ar AI assistant banachen, jekhane 5 million help article, ticket transcript, ar engineering runbook ache. Ekjon user search bar e likhlo: `"how to stop monthly auto-renewal on my corporate card"`. Apnar database er shobcheye relevant help article er title holo: `"Canceling Recurring Subscription Payments and Updating Billing Methods"`.

Ekhon ekta shadharon SQL query ba even ekta tuned BM25 keyword search engine ([Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)) diye ei duita text match korar cheshta korun. Ki hobe?

- User er query te ache: `stop`, `monthly`, `auto-renewal`, `corporate`, `card`.
- Article er title e ache: `canceling`, `recurring`, `subscription`, `payments`, `billing`, `methods`.
- Ekta exact word-o match korlo na! Lexical search engine er chokhe ei duita document er moddhe kono relation nai — result page blank ba irrelevant article diye bhora.

Same problem aro kothin hoy jokhon data ar shudhu text thake na:
1. **Multimodal search:** Ekta red leather jacket er photo upload kore similar style er product khuja — ekhane kono keyword-i nai.
2. **Cross-lingual search:** User Banglish ba Bangla te query korlo, ar apnar documentation English e lekha.
3. **Code & log similarity:** Ekta stack trace diye past incident report khuje ber kora, jekhane variable name ar line number completely alada kintu root cause eki.
4. **LLM grounding (RAG):** Large Language Model (LLM) er knowledge cutoff thake ar private company data shey jaane na. Right context fetch kore prompt e na dile LLM confidently hallucinate kore.

**Simple analogy:** Traditional inverted index holo ekta dictionary er alphabetical index — apni exact spelling jaanle tar page number paben, spelling ba word alada hole kichu paben na. Ar **Vector Database** holo ekta massive multi-dimensional **library map**, jekhane boi gulo alphabetical order e na, borong **meaning (concept)** onujayi shajano. "Stop auto-renewal" ar "Cancel recurring subscription" ei map e ekdom pashapashi shelf e thakbe, karon tader meaning prai identical. Query ashle amra oi map e query er coordinate ber kori, ar tar shobcheye kacher point gulo (**Nearest Neighbors**) tule ani.

Kintu ekhane ekta boro systems engineering challenge ache: ei "map" ta 2D ba 3D na — modern neural model gulo protiti text chunk ke **768 theke 3,072 dimensional** floating-point coordinate e map kore. 10 million document er moddhe protiti query te 1,536-dimensional distance exact bhabe calculate korte gele protiti search e ~60 GB memory scan korte hobe — latency hobe 3 theke 8 second, ar CPU 100% e choke kore jabe. Ei problem solve korar jonno-i specialized **Approximate Nearest Neighbor (ANN)** index (HNSW, IVF) ar **Vector Database** (pgvector, Qdrant, Milvus, Pinecone, Weaviate) toiri hoyeche.

Real-world production system e vector search ajkal core infrastructure:
- **Retrieval-Augmented Generation (RAG):** Notion AI, Intercom Fin, GitHub Copilot Workspace — private enterprise docs theke relevant chunk retrieve kore LLM ke accurate, cited answer dite shahajjo kore.
- **E-commerce & media discovery:** Spotify podcast search, Pinterest visual search, Amazon semantic product matching.
- **Fraud & duplicate detection:** Support ticket deduplication, near-duplicate image moderation, anomalous transaction pattern clustering.
- **Recommendations:** User embedding ar item embedding same vector space e project kore millisecond e candidate retrieval.

## 2. Architecture & Visual Diagram

Production semantic search ba RAG system kokhono shudhu ekta standalone vector database na. Er duita tightly-governed pipeline thake: ekta **Offline / Async Ingestion Pipeline** (document change hole parse, chunk, embed, ar index sync kore) ar ekta **Online Retrieval & Generation Pipeline** (user query ke ACL-enforced hybrid search + reranking diye fast, accurate answer e convert kore).

```mermaid
flowchart TB
  subgraph Ingest["Offline / Async Ingestion Pipeline"]
    SRC["Sources (S3 / DB CDC / Wiki)"] --> PARSE["Parser & Cleaner"]
    PARSE --> CHUNK["Chunker (Parent-Child / Overlap)"]
    CHUNK --> HASH["Content Hash Dedup & Metadata"]
    HASH --> EMB1["Embedding Service (Batch API)"]
  end

  subgraph Store["Hybrid Search & Storage Tier"]
    VEC[("Vector Index (HNSW / IVF)")]
    LEX[("Lexical Index (BM25 / tsvector)")]
    META[("Doc Store & ACL Metadata")]
  end

  subgraph Online["Online Query & RAG Pipeline"]
    USER["User Request + Auth Token"] --> API["Retrieval API Gateway"]
    API --> AUTH["ACL Filter Resolver"]
    API --> CACHE[("Redis Query / Embed Cache")]
    API --> EMB2["Embedding Service (Query)"]
    EMB2 --> HSEARCH["Hybrid Search Coordinator"]
    AUTH --> HSEARCH
    HSEARCH --> RRF["Reciprocal Rank Fusion (RRF)"]
    RRF --> RERANK["Cross-Encoder Reranker"]
    RERANK --> PACK["Context Packer (Token Budget)"]
    PACK --> LLM["LLM Generator (Streaming)"]
    LLM --> USER
  end

  EMB1 -- "upsert chunks + vectors" --> VEC
  HASH -- "index tokens" --> LEX
  HASH -- "store parent text & ACLs" --> META
  HSEARCH -- "ANN top-50 (with ACL filter)" --> VEC
  HSEARCH -- "BM25 top-50 (with ACL filter)" --> LEX
  RRF -- "top-40 candidate IDs" --> META
  META -- "chunk & parent text" --> RERANK
```

**Diagram walkthrough:**

- **Sources to Parser & Chunker:** Raw PDF, Markdown, HTML, ba primary database er CDC stream ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) theke text extract hoy. Boro document ke straight embed korle meaning diluted hoye jay, tai etake chhoto semantic **chunks** (typically 256–512 tokens) e bhag kora hoy.
- **Content Hash Dedup & Batch Embedding:** Protiti chunk er SHA-256 hash check kore shudhu notun ba changed chunk gulo batch e **Embedding Service** e pathano hoy — eta embedding API cost 60–90% komay ar pipeline ke idempotent rakhe.
- **Hybrid Search & Storage Tier:** Vector representation jay **Vector Index** e, raw tokenized text jay **Lexical Index** e, ar full parent text + tenant/permission metadata thake **Doc Store** e. (PostgreSQL + `pgvector` use korle ei tinta ek-i ACID database e thakte pare; massive scale e Qdrant/Milvus + Elasticsearch/OpenSearch + S3 alada thake.)
- **Online ACL Filter Resolver:** Query run howar age user er `tenant_id` ar `allowed_roles` resolve kora hoy ([Authorization Models](/track-12-security/05-authorization-models)), jate kono unauthorized document kokhono LLM er context window te dhukte na pare.
- **Redis Query / Embed Cache:** Frequent user query er embedding vector ba final retrieval result Redis e cache thake ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)), ja 20–50ms embedding inference call bachay.
- **Two-Stage Hybrid Retrieval (RRF + Reranker):** Vector ANN top-50 ar BM25 top-50 parallel e fetch kore **Reciprocal Rank Fusion (RRF)** diye merge kora hoy. Tarpor ekta slower kintu smarter **Cross-Encoder Reranker** top-40 candidate ke re-score kore shobcheye accurate top-5 theke top-8 chunk **Context Packer** e pathay.
- **Context Packer & LLM:** Duplicate chunk bad diye, token budget (e.g., 4,000 tokens) maintain kore, citation ID shoho prompt build kore LLM theke streaming response pathano hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Embeddings: Meaning ke Geometry te Convert Kora

Ekta **Embedding** holo fixed-length floating-point number er array — jemon `[0.0182, -0.0441, 0.0913, ..., -0.0074]`. Ekta neural encoder model (transformer-based **Bi-Encoder**, jemon OpenAI `text-embedding-3-small`, Cohere `embed-v3`, BGE-M3, ba multimodal CLIP) contrastive learning diye trained hoy: semantically similar pair (jemon question ar tar right answer) ke vector space e kachakachi push kore, ar unrelated pair ke dure thele dey.

System designer hisebe embedding niye 4 ta critical engineering fact mathay rakhte hoy:

1. **Memory Math (Capacity Planning):** Dimension `D` ar precision `B` bytes hole ekta raw vector er size `D * B` bytes ([Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)):
   - `1,536 dims` × `float32 (4 bytes)` = `6,144 bytes` (~6 KB) per vector.
   - 10 million vectors = **~60 GB raw vector data**.
   - Er upore HNSW graph edges ar metadata rakhle total RAM requirement easily **1.5x to 2x** hoye jay — mane **90–120 GB RAM**!
2. **Quantization & Matryoshka Truncation:** RAM cost komanor duto modern weapon:
   - **Scalar Quantization (`float16` / `int8`):** `float32` ke `float16` (`halfvec` in pgvector) korle memory **50% kome** ar recall loss prai zero (< 0.1%). `int8` korle **4x kome** (~1–2% recall drop).
   - **Binary Quantization (`1 bit` per dim):** Protiti float ke `0` (negative) ba `1` (positive) korle `1,536 dims` hoye jay matro **192 bytes (32x compression!)**. First pass e binary index diye top-100 fetch kore original `float16`/`float32` vector diye rescore korle 95%+ recall pawa jay fraction of RAM e.
   - **Matryoshka Representation Learning (MRL):** Modern models (`text-embedding-3-large`, `nomic-embed-text-v1.5`) shuru er dimension gulote beshi semantic information pack kore. Apni `3,072-dim` vector ke truncate kore `512` ba `1,024` dim e rakhle ar re-normalize korle 3x–6x memory bachate paren minimal accuracy loss e.
3. **Bi-Encoder vs Cross-Encoder:**
   - **Bi-Encoder:** Query ar Document **alada bhabe** encode kore. Document vector age thekei offline e compute kore index e rakha jay → search super fast (milliseconds). Kintu query ar document token-by-token interact korte pare na, tai subtle nuance miss korte pare.
   - **Cross-Encoder (Reranker):** `[Query + Document]` ekshathe transformer e feed kore full cross-attention chalay → accuracy onek beshi, kintu offline pre-compute kora jay na. 10 million doc er upor chalano impossible, kintu top-40 candidate er upor chalate matro 30–80ms lage!
4. **Vector Space Lock-in:** Duto alada embedding model (jemon `text-embedding-ada-002` ar `text-embedding-3-small`) er vector space completely incompatible — coordinate gulo compare korle pure garbage result ashbe. Model upgrade korte hole shob document re-embed kore notun index build korte hoy.

### 3.2 Distance Metrics: Kothay Kon Formula Use Korben

Duto vector `A` ar `B` kotota kachakachi ta mapar jonno 4 ta primary metric use hoy:

| Metric | Formula Intuition | Magnitude Sensitive? | Typical Use Case | pgvector Operator |
|---|---|---|---|---|
| **Cosine Distance** | `1 - (A · B) / (‖A‖ ‖B‖)` (angle between vectors) | No (only direction) | Text embeddings, document similarity, RAG | `<=>` |
| **Inner Product (Dot)** | `A · B` (projection length) | Yes (direction + norm) | Recommendations (MIPS), or unit-normalized vectors (fastest!) | `<#>` (negative dot) |
| **Euclidean (L2)** | `sqrt(sum((A_i - B_i)^2))` (straight line distance) | Yes | Image/audio features, spatial embeddings, clustering | `<->` |
| **Hamming Distance** | Count of differing bits (`popcount(A XOR B)`) | N/A (binary bits) | Binary-quantized vectors (32x compressed fast pass) | `<~>` |

**Golden Optimization Trick:** Jodi apnar embedding model unit-normalized vector output dey (mane `‖A‖ = 1` ar `‖B‖ = 1`, ja OpenAI ar Cohere models default e kore), tahole:
- `Cosine Similarity(A, B) = A · B` (division ar square root lagbei na!).
- `L2_distance(A, B)^2 = 2 - 2 * (A · B)` — mane Euclidean, Cosine, ar Dot Product tinta-i **exact same top-K ranking** dibe!
- Tai unit-normalized vectors e **Inner Product** use kora CPU er jonno shobcheye fast (single SIMD AVX-512 / NEON fused multiply-add loop).

Tobe shobshomoy **model card check korun**: jodi model ta cosine loss diye train hoye thake kintu non-normalized vector dey, tahole dot product use korle long/high-norm documents unfairly dominate korbe.

### 3.3 Exact KNN vs Approximate Nearest Neighbor (ANN) & The Curse of Dimensionality

Proshno ashte pare: "PostgreSQL e to B-Tree ar R-Tree achei, tahole vector search er jonno notun index lagbe keno?"

Uttor holo **The Curse of Dimensionality**. B-Tree 1D ordered scalar value er jonno kaj kore. KD-Tree ba R-Tree 2D–10D space (jemon GPS lat/lng) e darun kaj kore, karon hyper-rectangle diye space ke neatly prune kora jay. Kintu dimension jokhon `D = 1,536` hoye jay, tokhon 2 ta weird mathematical phenomenon ghote:
1. **Distance Concentration:** High-dimensional space e shob point prai ek-i distance e thake; nearest neighbor ar average point er distance ratio 1 er kache chole ashe.
2. **Bounding Box Explosion:** Ekta query sphere prai shob tree node er bounding box ke intersect kore fele — fole tree pruning completely fail kore ar search degrade hoye **full linear scan** e porinoto hoy.

Ekhon compare korun **Exact KNN** vs **ANN**:

- **Exact KNN (Flat Scan):** Protiti query te sob `N` ta vector er sathe distance calculate kore exact top-K ber kore.
  - Complexity: `O(N * D)`.
  - Recall: guaranteed **100%**.
  - Reality check: `N = 20,000` vectors (`D = 1,536`) → 120 MB scan → SIMD diye ~5–15ms. Ekdom fine! Kintu `N = 10,000,000` vectors → 60 GB scan per query → ~2,000–5,000ms latency, maximum 2–5 QPS per machine. Completely unusable for online search.
- **ANN (Approximate Nearest Neighbor):** Index structure build kore search space er 99.9% skip kore, shudhu promising 0.1% candidate examine kore.
  - Complexity: typically `O(log N * D)` ba sub-linear.
  - Trade-off: **Recall@10** hoyto 100% theke 97% e nambe (mane true top-10 er moddhe 9.7 ta paben), kintu latency **5,000ms theke 6ms** e neme ashbe (**~800x speedup**)!

System designer hisebe apni ANN index tune korar shomoy ekta 3-way trade-off triangle balance koren: **Recall@k** vs **p99 Latency** vs **Memory Footprint (RAM)**.

### 3.4 Inside HNSW (Hierarchical Navigable Small World)

Ajker dine HNSW holo default production champion (used by `pgvector`, Qdrant, Weaviate, Milvus, Elasticsearch, Redis). Etake bujhar shobcheye shohoj upay holo **Skip List + Road Network** analogy: Dhaka theke New York jete apni goli-r rasta diye hata shuru koren na — age international flight (Layer 2) nen, tarpor highway (Layer 1) dhoren, ar sheshe local street (Layer 0) diye exact bashay pouchhan.

```mermaid
flowchart TB
  subgraph L2["Layer 2 (Sparse Express Highways)"]
    E2["Entry Node A"] --- N2["Node M"]
  end

  subgraph L1["Layer 1 (Regional Hubs)"]
    A1["Node A"] --- B1["Node F"] --- M1["Node M"] --- P1["Node R"]
  end

  subgraph L0["Layer 0 (All Vectors - Local Neighborhood)"]
    A0["Node A"] --- D0["Node D"] --- F0["Node F"] --- K0["Node K"] --- M0["Node M"] --- Q0["Target Q*"] --- R0["Node R"]
  end

  E2 -. "drop down" .-> A1
  N2 -. "drop down" .-> M1
  M1 -. "drop down" .-> M0
  M0 == "greedy local hops" ==> Q0
```

**HNSW Search Step-by-Step:**
1. Search shuru hoy shobcheye uporer layer er fixed **Entry Point** (`Node A`) theke.
2. Current layer e **greedy routing** chole: current node er neighbor gulo check kore jodi kono neighbor query vector er aro kache hoy, shekhane jump kore. Kono closer neighbor na thakle local minimum e thame (`Node M`).
3. Oi node theke ek layer niche drop kore (`Layer 2 → Layer 1`) ar same greedy step repeat kore.
4. Shobar nicher layer (`Layer 0`, jekhane 100% vector ache) e eshe single-path greedy search er bodole **beam search** chalay: ekta priority queue te best `ef_search` ta candidate maintain kore tader neighbors explore kore, jotokkhon na queue er shobcheye kacher unvisited node best `ef_search`-th result er cheye dure hoy.
5. Shesh e top-`k` nearest vector return kore.

**3 ta Critical HNSW Knobs:**
- **`M` (Build-time, default 16, range 8–64):** Protiti node maximum koyta neighbor er sathe connected thakbe (Layer 0 e `2 * M`). `M` barale high-dimensional space e graph better connected hoy (higher recall), kintu RAM usage ar index build time duitai bare (`M = 16` → ~128–256 bytes graph overhead per vector; `M = 64` → 4x edge overhead).
- **`ef_construction` (Build-time, default 64, range 64–400):** Insert korar shomoy best neighbor khujar jonno dynamic candidate list size. Barale graph quality ar recall bare, build time linearly bare, **query-time RAM bare na**.
- **`ef_search` (Query-time, default 40, range 40–500):** Query korar shomoy beam width. Eta **per-query dynamically tune kora jay**! Normal query te `ef_search = 64` (5ms, 95% recall), critical query te `ef_search = 200` (18ms, 99% recall).

**HNSW Limitations:**
- **RAM Hungry:** Fast graph traversal random memory access kore — puro graph ar vector RAM e na fit korle random disk I/O latency ke 5ms theke 300ms+ e pathiye dey.
- **Deletes are Hard:** Graph theke node delete korle shortcut path bhenge jay. Most engines deleted node ke **tombstone** mark kore skip kore — onek update/delete hole graph fragmented hoye recall ar speed duitai kome, periodic compaction/vacuum ba rebuild lage.

### 3.5 Inside IVF (IVFFlat & IVF-PQ) and DiskANN

Jodi apnar 100 million vector thake kintu 1 TB RAM kinar budget na thake, tokhon **IVF (Inverted File Index)** ba disk-backed graph (**DiskANN / Vamana**) ashbe picture e.

**IVFFlat Working Mechanism:**
1. **Training Phase:** Index build korar shomoy dataset er sample er upor **k-means clustering** chaliye `nlist` ta cluster centroid toiri kora hoy (space ke `nlist` ta Voronoi cell e bhag kore).
2. **Assignment Phase:** Protiti vector ke tar closest centroid er **inverted list** e assign kora hoy.
3. **Query Phase:** Query vector ashle age `nlist` ta centroid er sathe distance calculate kore shobcheye kacher **`nprobe`** ta centroid select kore. Tarpor shudhu oi `nprobe` ta cluster er vector gulo linearly scan kore.

Concrete numbers: `N = 1,000,000` vectors, `nlist = 1,000` (avg 1,000 vectors per list), `nprobe = 20`:
- Centroid comparisons: `1,000`.
- Candidate vector comparisons: `20 * 1,000 = 20,000`.
- Total comparisons: `21,000` instead of `1,000,000` (**~48x fewer computations!**).
- Rule of thumb: `nlist ≈ sqrt(N)` (1M+ rows e `4 * sqrt(N)`), ar `nprobe ≈ sqrt(nlist)`.

**IVF-PQ (Product Quantization) — Extreme Compression:**
IVFFlat shudhu scan space komay, RAM komay na (full float32 vectors thake). **Product Quantization (PQ)** memory crush kore:
1. Ekta `1,536-dim` vector ke `m = 96` ta equal sub-vector e kete fele (protiti `16-dim`).
2. Protiti subspace e alada k-means chaliye `256` ta mini-centroid (`1 byte` ID: `0–255`) shikhe.
3. Protiti vector ekhon 96 ta centroid ID hisebe store hoy: `96 bytes` instead of `6,144 bytes` (**64x compression!** 100M vectors fits in ~10 GB RAM!).
4. Query time e **Asymmetric Distance Computation (ADC)** kore: query er 96 ta sub-vector theke 256 ta centroid er distance precompute kore ekta tiny `96 x 256` lookup table banay, tarpor protiti candidate vector er distance shudhu 96 ta array lookup + integer addition!
5. Trade-off: PQ lossy compression, tai recall drop kore (often 75–85%). Production e **IVF-PQ + Rerank (Oversampling)** use hoy: PQ diye top-200 candidate ber kore, disk/SSD theke shudhu oi 200 tar exact full vector read kore exact distance diye top-10 sort kore.

**DiskANN (Vamana Graph):** Microsoft Research er disk-native graph algorithm. RAM e shudhu PQ-compressed vectors rakhe, ar NVMe SSD te full vectors + graph adjacency list colocate kore — fole single 64 GB RAM machine e **1 billion vectors** sub-20ms latency te serve kora jay (used in Azure Cosmos DB, Milvus DiskANN, Qdrant mmap/on-disk modes).

### 3.6 Metadata Filtering: Pre-Filter vs Post-Filter vs Single-Stage

Production e keu-i pure global vector search chalay na. Real query dekhte erokom:
`"find top 10 similar docs WHERE tenant_id = 'acme' AND status = 'published' AND created_at > '2025-01-01'"`.

Ekhane metadata filter ar ANN index kivabe combine korben sheta massive architectural trap:

1. **Post-Filtering (Dangerous Default):** Age ANN theke global top-`K` (e.g., top-50) niye ashe, tarpor `WHERE tenant_id = 'acme'` filter kore.
   - **Catastrophe:** Jodi `'acme'` puro dataset er matro 0.5% hoy, tahole global top-50 te `'acme'` er ekta-o document thakbe na — apni **0 results** return korben, jodio `'acme'` er 50,000 relevant document ache!
2. **Naive Pre-Filtering:** Age B-Tree index diye `tenant_id = 'acme'` er shob row ber kore, tarpor tader upor exact brute-force scan chalay.
   - **Problem:** Jodi `'acme'` chhoto tenant hoy (2,000 rows), eta blazingly fast (2ms, 100% recall). Kintu jodi `'acme'` ekta enterprise tenant hoy jar 3 million rows ache, tahole exact brute-force scan 1.5 second niye timeout korbe!
3. **Single-Stage Filterable ANN / Iterative Scan (Modern Production Standard):**
   - **Qdrant / Milvus / Lucene ACORN:** Filter bitmap age build kore, tarpor HNSW graph traverse korar shomoy non-matching node gulo ke bridge hisebe traverse korleo result set e add kore na; selective filter er jonno payload-aware extra edges maintain kore.
   - **pgvector 0.8+ Iterative Index Scans:** `SET LOCAL hnsw.iterative_scan = relaxed_order;` on korle Postgres automatically HNSW graph theke candidate stream korte thake jotokkhon na `WHERE` clause pass kore `LIMIT 10` full hoy (up to `hnsw.max_scan_tuples`, default 20,000)!
   - **Tenant Partitioning:** Multi-tenant SaaS e boro tenant der jonno Postgres declarative table partitioning (`PARTITION BY LIST (tenant_id)`) ba Qdrant tenant-aware sharding use korle protiti boro tenant er nijoshsho clean HNSW index thake — zero cross-tenant noise ([Multi-Tenancy & SaaS Architecture](/track-10-architecture-patterns/08-multi-tenancy-saas)).

### 3.7 pgvector Deep Dive: PostgreSQL as a Vector Engine

Onek team prothom din-ei ekta notun distributed vector database deploy kore boro bhul kore — fole dual-write sync bug, extra infra cost, ar distributed transaction pain toiri hoy. 2025+ e **PostgreSQL + `pgvector` (0.7 / 0.8+)** 90% application (up to ~10M–50M vectors) er jonno shockingly capable:

- **Native Data Types:**
  - `vector(1536)`: `float32`, indexable up to 2,000 dimensions.
  - `halfvec(1536)`: `float16` (50% memory/storage savings), indexable up to **4,000 dimensions** (covers `text-embedding-3-large` 3072-dim!).
  - `bit(1536)`: binary quantization (32x smaller), indexable up to **64,000 dimensions** with Hamming distance `<~>`.
  - `sparsevec`: SPLADE ba lexical sparse embeddings er jonno.
- **ACID Consistency & Joins:** Vector column ar apnar relational metadata (`tenant_id`, `acl_role`, `is_deleted`, `updated_at`) ek-i table e thake! Document delete korle same transaction e vector-o delete hoy — zero CDC lag, zero stale ghost document!
- **Index Build Memory Rule:** `CREATE INDEX ... USING hnsw` chalale `maintenance_work_mem` oboshshoi graph size er cheye boro rakhte hobe (e.g., `SET maintenance_work_mem = '4GB';`). Graph jodi `maintenance_work_mem` e fit na kore, pgvector disk-spill mode e chole jay ar build time 10 minute theke 6 ghontay chole jay!
- **pgvectorscale (StreamingDiskANN):** Disk-backed DiskANN index + Statistical Binary Quantization (SBQ) lagle open-source `pgvectorscale` extension Postgres er bhitor-ei 50M+ vector cost-effectively serve korte pare.

### 3.8 Hybrid Search: Lexical (BM25) + Dense Vector + Reranking

Pure vector search ekta subtle kintu deadly weakness niye ashe: **exact lexical matching e shey kacha**. User jodi search kore:
- Error code: `ERR_SSL_PROTOCOL_ERROR`
- Product SKU: `WH-1000XM5`
- Exact customer name or rare acronym: `ZKP-2025`

Dense embedding model ei unseen token gulo ke blurry subword average e convert kore fele — fole `WH-1000XM4` ba random Bluetooth headset upore chole ashte pare, karon semantic space e tara prai eki jaygay! Onno dike BM25 exact token `WH-1000XM5` ke laser precision e #1 e niye ashe.

Tai production search system e gold standard holo **Hybrid Search**: parallel e **Lexical (BM25 / Postgres FTS)** ar **Dense Vector (ANN)** chalano, tarpor duitar ranked list fuse kora.

**Keno Raw Score Add Kora Jay Na?**
BM25 score unbounded (`0.0` theke `42.7` porjonto jete pare, query length onujayi vary kore), ar Cosine Similarity bounded (`0.0` theke `1.0`, ar real text embeddings prayi `0.70–0.92` er moddhe clustered thake). Straight add korle BM25 shobshomoy vector score ke drown kore dibe.

**Solution: Reciprocal Rank Fusion (RRF):**
Raw score ignore kore shudhu **rank position** (1st, 2nd, 3rd...) use kore:

```text
RRF_score(doc) = 1 / (k + rank_bm25(doc)) + 1 / (k + rank_vector(doc))
```

Ekhane `k = 60` holo battle-tested smoothing constant (Cormac et al. paper theke).
- Jodi ekta document BM25 e Rank #1 ar Vector e Rank #3 hoy: `1/(60+1) + 1/(60+3) = 0.01639 + 0.01587 = 0.03226`.
- Jodi ekta document shudhu Vector e Rank #1 hoy kintu BM25 e top-50 te na thake: `0.01639`.
- Result: Duto signal-ei bhalo kora document naturally top e uthe, kono score normalization hack ba dataset-specific tuning charai!
- Optional tuning: weighted RRF (`w_vec / (k + rank_vec) + w_lex / (k + rank_lex)`) diye domain onujayi semantic vs keyword bias adjust kora jay (e.g., e-commerce SKU search e `w_lex = 1.3`, conceptual Q&A te `w_vec = 1.5`).

**Stage 2: Cross-Encoder Reranking:**
RRF fast (~1ms) kintu still blind to fine-grained query-document interaction. RRF er top-40 candidate ke ekta **Cross-Encoder Reranker** (Cohere Rerank 3.5, BGE-Reranker-v2-M3, ba FlashRank) e pathale shey protiti `(query, chunk)` pair ekshathe pore calibrated `[0, 1]` relevance score dey. Industry benchmark e **Hybrid + RRF + Cross-Encoder** consistently pure vector search er cheye **+15% to +30% NDCG@10** improvement dey — ar latency budget e jog hoy matro 40–90ms.

### 3.9 RAG Retrieval Architecture Deep Dive

RAG er quality 80% depend kore **Retrieval** er upor, LLM er upor na ("Garbage In, Hallucinated Garbage Out"). Production RAG build korte ei 5 ta architectural pillar thik rakhte hoy:

1. **Chunking Strategy (Make-or-Break Decision):**
   - **Too small (50 tokens):** Context haray (`"He approved it yesterday"` — ke? ki approve korlo?).
   - **Too large (2,000 tokens):** Multiple topic mix hoye vector representation diluted hoye jay, ar LLM context window waste hoy.
   - **Production sweet spot:** Structure-aware recursive splitting (Markdown heading, paragraph, sentence boundary) targeting **256–512 tokens** with **10–15% overlap** (40–60 tokens), ar protiti chunk er shurute **contextual header prepend** kora (e.g., `"Doc: Billing FAQ > Section: Refunds > ..."` — Anthropic Contextual Retrieval pattern).
   - **Parent-Child (Small-to-Big) Retrieval:** Small 200-token child chunks embed kore search precision maximize korun, kintu retrieval er por tar surrounding 800-token **parent section** LLM ke din jate complete reasoning context thake!
2. **Query Transformation (Optional, Latency-Budgeted):**
   - Multi-turn chat e user bolte pare `"ar eta cancel korle taka ferot pabo?"` — standalone embed korle `"eta"` mane ki vector model bujhbe na! Fast lightweight LLM (e.g., Gemini Flash / GPT-4o-mini, ~150ms) diye conversation history theke **Standalone Query Rewrite** kore tarpor search chalate hoy.
   - Ambiguous query te **Multi-Query Expansion** (2–3 sub-queries generate kore parallel retrieval + RRF) recall onek baray.
3. **Context Assembly & Lost-in-the-Middle Mitigation:**
   - Research dekhay LLM prompt er ekdom shurute ar sheshe thaka context bhalo attend kore, majhkhaner context miss kore ("Lost in the Middle"). Tai highest-ranked chunks ke context er top e rakhun, near-duplicate chunks (> 0.95 cosine similarity) deduplicate korun, ar strict token budget enforce korun (e.g., max 4,000–6,000 context tokens jate TTFT — Time To First Token — fast thake).
   - Protiti chunk e stable citation marker (`[1]`, `[2]`) attach korun jate UI clickable source link dekhate pare.
4. **Incremental Sync & Tombstone Hygiene:**
   - Document edit hole shudhu notun chunk insert korle cholbe na — purono chunk gulo **version ID ba document_id** diye atomic transaction e delete/replace korte hobe, noyto RAG outdated policy ar notun policy duitai eksathe fetch kore contradict korbe.
5. **Evaluation Pipeline (Measure Before Tuning):**
   - Golden evaluation dataset (100–500 real user query + expected source chunk ID) maintain korun.
   - **Retrieval metrics** alada measure korun: **Recall@10** (right chunk ki top-10 e ashlo?), **MRR (Mean Reciprocal Rank)** (koto number position e ashlo?), **NDCG@10**.
   - **Generation metrics** alada measure korun: **Faithfulness** (answer ki retrieved context e supported, naki hallucinated?) ar **Answer Relevance**. Retrieval fail korle prompt engineering kore kono labh nai — chunking, hybrid search, ba reranker fix korte hobe.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 + pgvector 0.8: Production Hybrid Search (BM25/FTS + HNSW + RRF + ACL)

Nicher SQL schema ta ekta production-ready multi-tenant knowledge base setup kore. Ekhane `halfvec(1536)` use kora hoyeche RAM 50% bachanor jonno, `tsvector` generated column rakha hoyeche lexical search er jonno, ar ekta single atomic CTE query te **ACL-filtered Vector HNSW (with pgvector 0.8 iterative scan) + Full-Text Search** ke **Reciprocal Rank Fusion (`k = 60`)** diye combine kora hoyeche.

```sql
-- 01_schema_and_indexes.sql (PostgreSQL 16+ with pgvector 0.8+)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE knowledge_chunks (
  chunk_id        BIGSERIAL PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  document_id     TEXT NOT NULL,
  doc_version     INT NOT NULL DEFAULT 1,
  chunk_index     INT NOT NULL,
  content_hash    TEXT NOT NULL,                     -- SHA-256 for idempotent re-indexing
  acl_groups      TEXT[] NOT NULL DEFAULT ARRAY['public'],
  title           TEXT NOT NULL,
  chunk_text      TEXT NOT NULL,                     -- Small child chunk (256-512 tokens)
  parent_text     TEXT NOT NULL,                     -- Surrounding section for LLM context
  source_url      TEXT NOT NULL,
  -- float16 cuts vector RAM & disk by 50% with negligible recall loss (<0.1%)
  embedding       halfvec(1536) NOT NULL,
  -- Generated tsvector stays automatically in sync with title + chunk_text
  fts_vector      tsvector GENERATED ALWAYS AS (
                    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                    setweight(to_tsvector('english', coalesce(chunk_text, '')), 'B')
                  ) STORED,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_id, doc_version, chunk_index)
);

-- B-Tree & GIN indexes for tenant isolation, ACL checks, and lexical search
CREATE INDEX idx_chunks_tenant_doc ON knowledge_chunks (tenant_id, document_id);
CREATE INDEX idx_chunks_acl_gin    ON knowledge_chunks USING GIN (acl_groups);
CREATE INDEX idx_chunks_fts_gin    ON knowledge_chunks USING GIN (fts_vector);

-- CRITICAL: Give Postgres enough RAM so HNSW graph builds in memory (avoid 20x disk spill slowdown)
SET maintenance_work_mem = '4GB';
SET max_parallel_maintenance_workers = 4;

-- HNSW index using halfvec cosine ops; m=16, ef_construction=128 is a strong production baseline
CREATE INDEX idx_chunks_embedding_hnsw
  ON knowledge_chunks
  USING hnsw (embedding halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 128);
```

```sql
-- 02_hybrid_rrf_query.sql — Executed inside a read transaction with per-query tuning
-- Parameters: $1 = tenant_id, $2 = user_acl_groups (TEXT[]), $3 = query_embedding (halfvec), $4 = query_text
BEGIN READ ONLY;

-- Dynamic recall tuning & pgvector 0.8 iterative scan to prevent selective filter starvation
SET LOCAL hnsw.ef_search = 100;
SET LOCAL hnsw.iterative_scan = relaxed_order;
SET LOCAL hnsw.max_scan_tuples = 20000;

WITH vector_candidates AS (
  SELECT
    chunk_id,
    ROW_NUMBER() OVER (ORDER BY embedding <=> $3::halfvec(1536)) AS vec_rank,
    1.0 - (embedding <=> $3::halfvec(1536)) AS cosine_similarity
  FROM knowledge_chunks
  WHERE tenant_id = $1
    AND acl_groups && $2::TEXT[]                     -- Array overlap: user belongs to >= 1 allowed group
  ORDER BY embedding <=> $3::halfvec(1536)
  LIMIT 50
),
lexical_candidates AS (
  SELECT
    chunk_id,
    ROW_NUMBER() OVER (
      ORDER BY ts_rank_cd(fts_vector, websearch_to_tsquery('english', $4)) DESC
    ) AS lex_rank
  FROM knowledge_chunks
  WHERE tenant_id = $1
    AND acl_groups && $2::TEXT[]
    AND fts_vector @@ websearch_to_tsquery('english', $4)
  ORDER BY ts_rank_cd(fts_vector, websearch_to_tsquery('english', $4)) DESC
  LIMIT 50
),
rrf_fused AS (
  SELECT
    COALESCE(v.chunk_id, l.chunk_id) AS chunk_id,
    -- Standard RRF formula with k = 60; semantic slightly weighted (1.2 vs 1.0)
    COALESCE(1.2 / (60.0 + v.vec_rank), 0.0) +
    COALESCE(1.0 / (60.0 + l.lex_rank), 0.0) AS rrf_score,
    v.cosine_similarity
  FROM vector_candidates v
  FULL OUTER JOIN lexical_candidates l ON v.chunk_id = l.chunk_id
)
SELECT
  c.chunk_id,
  c.document_id,
  c.title,
  c.chunk_text,
  c.parent_text,
  c.source_url,
  r.rrf_score,
  r.cosine_similarity
FROM rrf_fused r
JOIN knowledge_chunks c ON c.chunk_id = r.chunk_id
ORDER BY r.rrf_score DESC
LIMIT 40;                                            -- Feed top-40 into Stage 2 Cross-Encoder Reranker

COMMIT;
```

**Keno ei SQL pattern ta production e bhalo kaj kore:**
1. **`SET LOCAL`** shudhu current transaction e `ef_search` ar `iterative_scan` apply kore, connection pool er onno query affect kore na.
2. **`acl_groups && $2`** (array overlap) duita CTE tei enforced — unauthorized data vector scan ba lexical scan konota diyei leak hobe na.
3. **`FULL OUTER JOIN`** ensure kore je exact error code match (shudhu lexical e paowa) ar conceptual match (shudhu vector e paowa) duitai survive korbe, ar duitatei match kora chunk top e uthbe.

### 4.2 TypeScript Production Two-Stage RAG Retrieval & Reranking Service

Nicher TypeScript service ta query embedding, Postgres hybrid RRF retrieval, Cross-Encoder reranking (with strict timeout + graceful degradation), ar token-budget-aware parent context packing implement kore.

```ts
// rag-retriever.ts — Production Two-Stage Hybrid Retrieval + Reranking + Context Packing
// Node.js 20+ (native fetch + AbortSignal.timeout)

import type { Pool } from 'pg';

const EMBED_TIMEOUT_MS = 2_500;
const RERANK_TIMEOUT_MS = 1_200;
const MAX_RERANK_CANDIDATES = 40;
const DEFAULT_TOP_K = 6;
const MAX_CONTEXT_TOKENS = 4_000;
const CHARS_PER_TOKEN_ESTIMATE = 4; // Conservative English/Banglish approximation
const MIN_RERANK_SCORE = 0.25;      // Abstain / filter out irrelevant noise chunks

export interface RetrievalRequest {
  tenantId: string;
  userAclGroups: readonly string[];
  query: string;
  topK?: number;
}

interface HybridRow {
  chunk_id: string;
  document_id: string;
  title: string;
  chunk_text: string;
  parent_text: string;
  source_url: string;
  rrf_score: number;
}

export interface GroundedChunk {
  citationIndex: number;
  documentId: string;
  title: string;
  sourceUrl: string;
  contextText: string;
  relevanceScore: number;
}

export interface RetrievalResult {
  chunks: readonly GroundedChunk[];
  degradedReranker: boolean;
  totalEstimatedTokens: number;
}

interface RetrieverDeps {
  db: Pool;
  embedApiUrl: string;
  embedApiKey: string;
  rerankApiUrl: string;
  rerankApiKey: string;
}

export class RagRetriever {
  constructor(private readonly deps: RetrieverDeps) {}

  async retrieve(req: RetrievalRequest): Promise<RetrievalResult> {
    const cleanQuery = req.query.trim();
    if (!cleanQuery) {
      throw new Error('Retrieval query must be non-empty');
    }
    if (!req.tenantId || req.userAclGroups.length === 0) {
      throw new Error('Missing tenantId or ACL groups: refusing unauthenticated retrieval');
    }

    const topK = req.topK ?? DEFAULT_TOP_K;

    // Step 1: Embed query (in production, check Redis cache keyed by model+sha256(query) first)
    const queryVector = await this.embedQuery(cleanQuery);
    const pgVectorLiteral = `[${queryVector.join(',')}]`;

    // Step 2: Execute Stage-1 Hybrid Search (Vector HNSW + Lexical FTS + RRF) with ACL filter
    const candidates = await this.runHybridSql(
      req.tenantId,
      req.userAclGroups,
      pgVectorLiteral,
      cleanQuery,
    );
    if (candidates.length === 0) {
      return { chunks: [], degradedReranker: false, totalEstimatedTokens: 0 };
    }

    // Step 3: Stage-2 Cross-Encoder Reranking with graceful fallback to RRF order on timeout
    let degradedReranker = false;
    let ranked: Array<{ row: HybridRow; score: number }>;

    try {
      ranked = await this.rerankCandidates(cleanQuery, candidates.slice(0, MAX_RERANK_CANDIDATES));
      ranked = ranked.filter((item) => item.score >= MIN_RERANK_SCORE);
    } catch (err) {
      console.warn('[RagRetriever] Reranker unavailable; falling back to Stage-1 RRF order', {
        tenantId: req.tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
      degradedReranker = true;
      ranked = candidates.map((row) => ({ row, score: row.rrf_score }));
    }

    // Step 4: Deduplicate parent sections and pack within strict LLM token budget
    return this.packContext(ranked, topK, degradedReranker);
  }

  private async embedQuery(text: string): Promise<number[]> {
    const res = await fetch(this.deps.embedApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.deps.embedApiKey}`,
      },
      body: JSON.stringify({ model: 'text-embedding-3-small', input: text, dimensions: 1536 }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`Embedding service failed with HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    const vector = payload.data?.[0]?.embedding;
    if (!vector || vector.length !== 1536) {
      throw new Error('Unexpected embedding vector dimension from provider');
    }
    return vector;
  }

  private async runHybridSql(
    tenantId: string,
    aclGroups: readonly string[],
    pgVectorLiteral: string,
    queryText: string,
  ): Promise<HybridRow[]> {
    const client = await this.deps.db.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL hnsw.ef_search = 100');
      await client.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
      await client.query('SET LOCAL hnsw.max_scan_tuples = 20000');

      const sql = `
        WITH vector_candidates AS (
          SELECT chunk_id, ROW_NUMBER() OVER (ORDER BY embedding <=> $3::halfvec(1536)) AS vec_rank
          FROM knowledge_chunks
          WHERE tenant_id = $1 AND acl_groups && $2::TEXT[]
          ORDER BY embedding <=> $3::halfvec(1536)
          LIMIT 50
        ),
        lexical_candidates AS (
          SELECT chunk_id,
                 ROW_NUMBER() OVER (ORDER BY ts_rank_cd(fts_vector, websearch_to_tsquery('english', $4)) DESC) AS lex_rank
          FROM knowledge_chunks
          WHERE tenant_id = $1 AND acl_groups && $2::TEXT[]
            AND fts_vector @@ websearch_to_tsquery('english', $4)
          ORDER BY ts_rank_cd(fts_vector, websearch_to_tsquery('english', $4)) DESC
          LIMIT 50
        ),
        rrf AS (
          SELECT COALESCE(v.chunk_id, l.chunk_id) AS chunk_id,
                 COALESCE(1.2 / (60.0 + v.vec_rank), 0.0) + COALESCE(1.0 / (60.0 + l.lex_rank), 0.0) AS rrf_score
          FROM vector_candidates v
          FULL OUTER JOIN lexical_candidates l ON v.chunk_id = l.chunk_id
        )
        SELECT c.chunk_id::TEXT, c.document_id, c.title, c.chunk_text, c.parent_text, c.source_url, r.rrf_score
        FROM rrf r
        JOIN knowledge_chunks c ON c.chunk_id = r.chunk_id
        ORDER BY r.rrf_score DESC
        LIMIT 40
      `;

      const { rows } = await client.query<HybridRow>(sql, [
        tenantId,
        [...aclGroups],
        pgVectorLiteral,
        queryText,
      ]);
      await client.query('COMMIT');
      return rows;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async rerankCandidates(
    query: string,
    candidates: readonly HybridRow[],
  ): Promise<Array<{ row: HybridRow; score: number }>> {
    const res = await fetch(this.deps.rerankApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.deps.rerankApiKey}`,
      },
      body: JSON.stringify({
        model: 'rerank-v3.5',
        query,
        documents: candidates.map((c) => `${c.title}\n${c.chunk_text}`),
        top_n: candidates.length,
      }),
      signal: AbortSignal.timeout(RERANK_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`Reranker returned HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      results: Array<{ index: number; relevance_score: number }>;
    };

    return payload.results
      .map((item) => ({ row: candidates[item.index], score: item.relevance_score }))
      .filter((entry): entry is { row: HybridRow; score: number } => Boolean(entry.row))
      .sort((a, b) => b.score - a.score);
  }

  private packContext(
    ranked: readonly { row: HybridRow; score: number }[],
    topK: number,
    degradedReranker: boolean,
  ): RetrievalResult {
    const seenParents = new Set<string>();
    const packed: GroundedChunk[] = [];
    let usedTokens = 0;

    for (const item of ranked) {
      if (packed.length >= topK) break;

      // Small-to-Big: deduplicate if two child chunks share the same parent section
      const parentKey = `${item.row.document_id}:${item.row.parent_text.slice(0, 120)}`;
      if (seenParents.has(parentKey)) continue;

      const estimatedTokens = Math.ceil(item.row.parent_text.length / CHARS_PER_TOKEN_ESTIMATE);
      if (usedTokens + estimatedTokens > MAX_CONTEXT_TOKENS) continue;

      seenParents.add(parentKey);
      usedTokens += estimatedTokens;
      packed.push({
        citationIndex: packed.length + 1,
        documentId: item.row.document_id,
        title: item.row.title,
        sourceUrl: item.row.source_url,
        contextText: item.row.parent_text,
        relevanceScore: Number(item.score.toFixed(4)),
      });
    }

    return { chunks: packed, degradedReranker, totalEstimatedTokens: usedTokens };
  }
}
```

**Production engineering details to notice:**
- **Fail-Closed Auth Guard:** `tenantId` ba `userAclGroups` empty hole retrieval start howar agei throw kore — misconfigured caller kokhono cross-tenant data tulte parbe na.
- **Graceful Degradation:** Reranker API jodi 1.2s er beshi ney ba 503 dey, puro search crash kore na — `degradedReranker: true` flag set kore Stage-1 RRF order diye smoothly continue kore.
- **Small-to-Big Deduplication:** Ek-i parent section theke 3 ta child chunk match korle, `seenParents` set duplicate parent text LLM prompt e 3 bar dhoka thekay, token budget bachay.

### 4.3 Idempotent Chunking & Atomic Document Sync Worker (TypeScript)

RAG system er shobcheye common bug holo stale chunk — ekta policy doc edit holo, kintu purono chunk vector DB te theke gelo. Nicher worker ta content-hash diffing ar atomic SQL transaction use kore document re-indexing ke 100% idempotent kore.

```ts
// ingest-worker.ts — Idempotent Parent-Child Chunker & Atomic Vector Sync
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

const CHILD_CHUNK_CHARS = 1_400; // ~350 tokens
const CHUNK_OVERLAP_CHARS = 200; // ~50 tokens overlap to preserve boundary meaning
const EMBED_BATCH_SIZE = 64;

export interface SourceDocument {
  tenantId: string;
  documentId: string;
  version: number;
  title: string;
  sourceUrl: string;
  aclGroups: readonly string[];
  sections: readonly { heading: string; body: string }[];
}

interface PreparedChunk {
  chunkIndex: number;
  contentHash: string;
  chunkText: string;
  parentText: string;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

// Split each logical section into overlapping child chunks while preserving parent context
function buildParentChildChunks(doc: SourceDocument): PreparedChunk[] {
  const results: PreparedChunk[] = [];
  let globalIndex = 0;

  for (const section of doc.sections) {
    const parentText = `${doc.title} — ${section.heading}\n\n${section.body.trim()}`;
    const body = section.body.trim();
    if (!body) continue;

    let cursor = 0;
    while (cursor < body.length) {
      const slice = body.slice(cursor, cursor + CHILD_CHUNK_CHARS).trim();
      // Prepend contextual header so isolated chunk retains document + section meaning
      const contextualChunk = `Document: ${doc.title} | Section: ${section.heading}\n${slice}`;

      results.push({
        chunkIndex: globalIndex++,
        contentHash: sha256(contextualChunk),
        chunkText: contextualChunk,
        parentText,
      });

      if (cursor + CHILD_CHUNK_CHARS >= body.length) break;
      cursor += CHILD_CHUNK_CHARS - CHUNK_OVERLAP_CHARS;
    }
  }
  return results;
}

export async function syncDocumentToVectorStore(
  db: Pool,
  doc: SourceDocument,
  embedBatch: (texts: readonly string[]) => Promise<number[][]>,
): Promise<{ embedded: number; reused: number; deletedOld: number }> {
  const prepared = buildParentChildChunks(doc);

  // 1. Fetch existing chunk embeddings by content_hash to avoid paying to re-embed unchanged text
  const existingHashes = await db.query<{ content_hash: string; embedding_text: string }>(
    `SELECT DISTINCT ON (content_hash) content_hash, embedding::TEXT AS embedding_text
     FROM knowledge_chunks
     WHERE tenant_id = $1 AND document_id = $2`,
    [doc.tenantId, doc.documentId],
  );
  const cachedVectors = new Map(existingHashes.rows.map((r) => [r.content_hash, r.embedding_text]));

  // 2. Embed only truly new or modified chunks in bounded batches
  const toEmbed = prepared.filter((c) => !cachedVectors.has(c.contentHash));
  for (let i = 0; i < toEmbed.length; i += EMBED_BATCH_SIZE) {
    const batch = toEmbed.slice(i, i + EMBED_BATCH_SIZE);
    const vectors = await embedBatch(batch.map((b) => b.chunkText));
    batch.forEach((chunk, idx) => {
      cachedVectors.set(chunk.contentHash, `[${vectors[idx].join(',')}]`);
    });
  }

  // 3. Atomic swap inside a single transaction: readers never see partial or mixed doc versions
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const delRes = await client.query(
      `DELETE FROM knowledge_chunks
       WHERE tenant_id = $1 AND document_id = $2 AND doc_version <> $3`,
      [doc.tenantId, doc.documentId, doc.version],
    );

    for (const chunk of prepared) {
      const vecLiteral = cachedVectors.get(chunk.contentHash);
      if (!vecLiteral) throw new Error(`Missing embedding for chunk ${chunk.chunkIndex}`);

      await client.query(
        `INSERT INTO knowledge_chunks
           (tenant_id, document_id, doc_version, chunk_index, content_hash,
            acl_groups, title, chunk_text, parent_text, source_url, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::halfvec(1536))
         ON CONFLICT (tenant_id, document_id, doc_version, chunk_index)
         DO UPDATE SET
           acl_groups = EXCLUDED.acl_groups,
           updated_at = now()`,
        [
          doc.tenantId,
          doc.documentId,
          doc.version,
          chunk.chunkIndex,
          chunk.contentHash,
          [...doc.aclGroups],
          doc.title,
          chunk.chunkText,
          chunk.parentText,
          doc.sourceUrl,
          vecLiteral,
        ],
      );
    }

    await client.query('COMMIT');
    return {
      embedded: toEmbed.length,
      reused: prepared.length - toEmbed.length,
      deletedOld: delRes.rowCount ?? 0,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
```

Ei worker ta duibar run korle second run e `embedded: 0`, `reused: N` hobe — **100% idempotent**, zero wasted embedding API cost, ar atomic transaction er karone kono user half-updated document dekhbe na!

## 5. System Designer's Trade-offs

Vector search infrastructure choose korar shomoy sobcheye boro bhul holo hype dekhe dedicated vector database niye newa, ba ulto dike 500M vector ekta single Postgres node e dhokano. Nicher matrix ta clear architectural boundary dekhay:

| Dimension | PostgreSQL + `pgvector` (0.8+) | Dedicated Self-Hosted (Qdrant / Milvus / Weaviate) | Managed Serverless (Pinecone / Turbopuffer) | Search Engine kNN (Elasticsearch / OpenSearch) | Exact Brute-Force (Flat / In-Memory) |
|---|---|---|---|---|---|
| **Sweet-Spot Scale** | 10K – 30M vectors (up to 100M+ with `pgvectorscale` + partitioning) | 10M – 1B+ vectors across distributed shards | 1M – 1B+ vectors with elastic burst workloads | 1M – 200M docs when heavy BM25 + aggregations already live here | < 50K vectors (or small per-tenant subsets) |
| **p99 Latency (10M vecs)** | 15–50ms (tuned HNSW + `halfvec`) | 5–15ms (Rust/C++ SIMD + filterable HNSW) | 15–40ms (includes network hop) | 20–60ms (Lucene HNSW + shard fan-out) | 2,000–5,000ms (unusable at 10M) |
| **ACID Joins & Metadata** | Native SQL joins, RLS, ACID transactions — zero sync lag | Payload filtering fast, kintu primary DB theke async CDC sync lagbe | Metadata filter fast, kintu primary DB theke sync lagbe | Rich aggregations & BM25, kintu primary DB theke CDC sync lagbe | N/A (embedded in app or DB table) |
| **Hybrid Search (BM25 + Vec)** | Built-in (`tsvector` or ParadeDB `pg_search` BM25 + RRF) | Built-in (Qdrant sparse SPLADE/BM25 + dense RRF; Weaviate native) | Hybrid sparse+dense supported; less customizable than Lucene | Industry-best BM25 + analyzers + facets + vector RRF | Manual in-app implementation |
| **Operational Overhead** | Zero new database if you already run Postgres | Medium–High (cluster sizing, sharding, upgrades, backups) | Very Low (fully managed, pay per storage/query) | Medium–High (JVM heap tuning, shard management) | Minimal |
| **Cost Profile at 50M Vecs** | Moderate (RAM-bound unless using `halfvec` / binary / DiskANN) | Cost-efficient at scale (binary quantization + mmap on NVMe) | Predictable start, can get expensive at high QPS / heavy writes | High RAM/compute footprint for large dense vectors | Very cheap at small scale; impossible at 50M |

**HNSW vs IVF-Flat vs IVF-PQ vs DiskANN Quick Decision:**
- **HNSW:** Default choice for online search (< 50M vectors per node) when sub-20ms p99 latency ar 95%+ recall priority, ar RAM affordable.
- **IVF-Flat:** Jokhon index build time fast rakhte hobe ar RAM moderate, kintu latency budget 30–80ms tolerate kore (e.g., batch analytics, moderate QPS).
- **IVF-PQ:** Massive scale (100M–1B+ vectors) with tight RAM budget; oboshshoi oversampling + full-vector reranking er sathe use korte hobe.
- **DiskANN / On-Disk Quantized HNSW:** 50M–1B+ vectors jekhane pure-RAM HNSW cost-prohibitive — NVMe SSD + RAM-resident compressed vectors diye 5x–10x infrastructure cost komay.

### When to use Vector Databases & Semantic Search
- User query te natural language intent, synonym, paraphrase, ba conceptual similarity ache (Q&A, RAG, customer support, semantic product discovery).
- Multimodal search (image-to-image, text-to-image, audio/video clip retrieval) lagche.
- Recommendation candidate generation ba semantic deduplication/clustering dorkar.

### When NOT to use Vector Databases & Semantic Search
- Exact lookup, structured filtering, transactional queries, ba numeric aggregations (`SELECT SUM(amount) WHERE order_id = 123`) — relational B-Tree ba OLAP use korun.
- Pure exact-match code, log grep, SKU lookup, ba strict compliance keyword audit — lexical inverted index (BM25) faster, cheaper, ar deterministic.
- Small static FAQ (< 20 pages / < 30K tokens) — ajker 128K–1M context-window LLM er prompt caching e puro doc directly pathano RAG bananor cheye simpler, cheaper, ar higher accuracy!

### Pros
- Vocabulary mismatch solve kore: exact word na millo-o conceptual intent bujhe relevant result ane.
- Modality-agnostic: text, image, audio, code, user behavior shob ek-i geometric space e search kora jay.
- LLM hallucination drastically komay: private, real-time, verifiable facts retrieval time e inject kora jay (RAG).

### Cons
- **High memory & compute cost:** Dense vectors ar HNSW graphs relational B-Tree er cheye 10x–50x beshi RAM khay.
- **Non-deterministic & opaque debugging:** BM25 e apni `explain` kore bolte paren kon exact word match korlo; vector space e 1,536 float keno 0.81 score dilo ta human-interpretable na.
- **Model coupling & re-indexing pain:** Embedding model change korle puro corpus re-embed ar re-index korte hoy.

### Alternatives
- **Long-Context LLM + Prompt Caching:** Total corpus < 100K tokens hole vector DB skip kore full corpus prompt cache e rakhun (90% input token discount, zero chunking bugs).
- **Pure BM25 + Synonym/Query Expansion:** E-commerce catalog ba log search e curated synonym dictionary + BM25 onek khetre vector infra charai 90% value dey ([Search Engines & Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch)).
- **GraphRAG / Knowledge Graphs:** Multi-hop relational reasoning ("Which suppliers of Company A also share a board member with Company B?") e vector similarity fail kore — graph database ([Graph Databases](/track-06-nosql-specialized-stores/07-graph-databases)) ba hybrid Graph + Vector dorkar.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Filtered Vector Search Starvation (Empty Results on Selective Queries)
- **Symptom:** Global search e 10 ta result ashe, kintu chhoto tenant ba specific date filter dile query 0–2 ta result return kore, jodio database e hajar hajar matching document ache.
- **Root Cause:** Engine post-filtering korche — HNSW index theke age global top-`ef_search` (e.g., 40) ta vector tule tarpor `WHERE tenant_id = 'small_co'` apply korche. Oi global top-40 e `'small_co'` er kono vector chilo na!
- **Fix:** `pgvector 0.8+` e `SET LOCAL hnsw.iterative_scan = relaxed_order;` enable korun; Qdrant/Milvus e payload index create kore single-stage filterable HNSW use korun; ar enterprise multi-tenant SaaS e boro tenant der jonno table partitioning / tenant-aware sharding use korun.

### Pitfall 2: Silent Embedding Model Drift & Mixed Vector Spaces
- **Symptom:** Notun model deploy korar koyek din por theke search quality aste aste baje hoye jacche — purono document gulo notun query te ar rank-i korche na, kintu kono error log nai!
- **Root Cause:** Team embedding model `v1` theke `v2` te upgrade koreche (ba same dimension `1536` er onno model e switch koreche) kintu shudhu notun document gulo `v2` diye embed kore purono index ei insert koreche. Duto model er coordinate geometry completely alada.
- **Fix:** Protiti vector record ba table e explicit `embedding_model_version` track korun. Model change korle zero-downtime **shadow column / dual-index migration** chalann: notun column (`embedding_v2`) e full corpus backfill korun, eval suite diye Recall@10 verify korun, tarpor read traffic atomically switch kore purono column drop korun.

### Pitfall 3: RAM Explosion & OOM Kills from Unquantized HNSW Graphs
- **Symptom:** 2 million vector e latency chilo 8ms; 8 million vector cross korar por p99 latency 8ms theke 650ms e jump korlo, tarpor database node OOM-kill hoye restart nicche.
- **Root Cause:** `8M × 1,536 × 4 bytes` = 49 GB raw vectors + HNSW graph overhead (~30 GB) = ~80 GB. Machine e 64 GB RAM thakay HNSW working set RAM theke spill kore random SSD page fault shuru korlo!
- **Fix:** First-day capacity math korun. `float32` theke `float16` (`halfvec`) e switch kore immediately 50% RAM bachan; 20M+ scale e **Scalar (`int8`) ba Binary Quantization + Oversampling/Rescoring** ba **DiskANN** use korun. Always keep HNSW index size comfortably below 70% of available RAM (leaving headroom for OS page cache and query execution).

### Pitfall 4: Stale & Orphaned Chunks Causing Contradictory RAG Answers
- **Symptom:** Company refund policy 30 days theke 14 days e change hoyeche, kintu AI assistant user ke ekbar "30 days" ar ekbar "14 days" bolche.
- **Root Cause:** Ingestion pipeline document update hole notun chunks upsert koreche, kintu ager version er chunk gulo (especially jodi notun version e chunk count kome jay, e.g., 12 chunk theke 8 chunk) delete kore nai — fole chunk #9–#12 orphan hisebe purono policy niye index e beche ache!
- **Fix:** Protiti chunk e `document_id` ar `doc_version` store korun. Update er shomoy atomic transaction (ba CDC delete-before-insert) diye `doc_version <> current_version` shob chunk purge korun. Deleted source docs er jonno hard-delete event propagate korun.

### Pitfall 5: ACL & Permission Leakage in Multi-Tenant RAG
- **Symptom:** Ekjon intern AI assistant ke jiggesh korlo `"What is the Q4 executive salary band?"` ar LLM confidential HR doc theke exact figure quote kore dilo!
- **Root Cause:** Vector database e company-wide shob doc ek-i flat index e dump kora hoyeche, kono per-document ACL metadata store kora hoy nai, ba ACL check shudhu UI layer e chilo — retrieval layer e na.
- **Fix:** **Security trimming retrieval-time e database layer ei korte hobe**, LLM prompt e "don't share secret info" bole kokhono security hoy na! Protiti chunk e `tenant_id` ar `acl_groups` store korun, source permission change hole CDC diye chunk ACL sync korun, ar fail-closed query filter enforce korun.

### Pitfall 6: Slow HNSW Builds & Write-Induced Latency Spikes
- **Symptom:** Bulk backfill (e.g., 500K notun doc import) cholar shomoy live search p99 latency 15ms theke 900ms e uthe jay, ar `CREATE INDEX` 5 ghonta dhore atke thake.
- **Root Cause:** HNSW graph insertion CPU-intensive (protiti insert e multi-layer graph search + neighbor rewiring lage), ar PostgreSQL e `maintenance_work_mem` default 64 MB thakle index build constantly disk e spill kore.
- **Fix:** Bulk backfill korar shomoy write rate throttle korun, batch size tune korun, ar large initial load e age data insert kore tarpor high `maintenance_work_mem` (e.g., 4–16 GB) diye HNSW index build korun. Heavy continuous write workload e read replica te search offload korun ba dedicated vector DB (Qdrant/Milvus) er background segment merging architecture use korun.

### 1-Minute Cheat Sheet

- **Embeddings = Geometry of Meaning:** Neural bi-encoders text/image/audio ke `384–3,072`-dim dense float vector e map kore; similar meaning = small geometric distance.
- **Match Metric to Model:** Text embeddings er jonno **Cosine Distance** (`<=>`) default; unit-normalized vectors e **Inner Product** (`<#>`) exact same ranking dey kintu faster; binary vectors e **Hamming** (`<~>`).
- **Why ANN Exists:** B-Tree/R-Tree fail in high dimensions (**Curse of Dimensionality**). Exact KNN (`O(N * D)`) works under ~50K vectors; scale e **ANN** 1–3% recall trade kore 100x–1000x speedup dey.
- **HNSW vs IVF:** **HNSW** (multi-layer proximity graph; tune `M`, `ef_construction`, `ef_search`) wins on sub-20ms latency & recall kintu RAM-hungry. **IVF / IVF-PQ** (k-means clusters + subspace compression) ar **DiskANN** wins when RAM budget tight at 100M+ scale.
- **RAM Math Formula:** `N × D × 4 bytes` (float32) × `~1.7x` HNSW overhead. `halfvec` (`float16`) cuts RAM 2x with ~0% recall loss; binary quantization cuts RAM **32x** (pair with oversampling + rescoring).
- **Start with `pgvector`:** 10M–30M vectors porjonto PostgreSQL + `pgvector 0.8+` (`halfvec`, HNSW, `iterative_scan`, ACID joins, `tsvector`) alada vector DB er sync complexity charai production e champion. Dedicated vector DB (Qdrant/Milvus/Pinecone) nen jokhon 50M+ vectors, multi-node sharding, ba < 10ms high-QPS SLA lagbe.
- **Always Hybrid Search:** Pure vector fails on exact SKUs, error codes, ar names; pure BM25 fails on synonyms & paraphrases. Combine both with **Reciprocal Rank Fusion (`1 / (60 + rank)`)** — score-scale-invariant, zero magic normalization.
- **Two-Stage Retrieval + Reranking:** Stage 1 fast hybrid search fetches top-40 → Stage 2 **Cross-Encoder Reranker** scores `(query, chunk)` jointly for +15–30% accuracy boost; always wrap reranker in a strict timeout with fallback to RRF order.
- **RAG Chunking & Freshness:** Use structure-aware **256–512 token chunks** with 10–15% overlap, prepend doc/section headers, use **Parent-Child (Small-to-Big)** retrieval for precision + context, and atomically purge old chunks on document edit/delete.
- **Enforce ACLs at Retrieval Time & Measure Separately:** Never rely on LLM prompts for permissions — inject `tenant_id` + `acl_groups` filters inside the index query. Debug RAG by measuring **Retrieval (Recall@k, MRR, NDCG)** separately from **Generation (Faithfulness)**.
