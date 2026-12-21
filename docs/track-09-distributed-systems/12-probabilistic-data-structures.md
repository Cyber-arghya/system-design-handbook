---
title: "Probabilistic Data Structures"
description: "Trade exactness for sub-linear memory using Bloom, Cuckoo, Count-Min Sketch, HyperLogLog, Top-K HeavyKeeper, and MinHash with sizing math."
---

# Probabilistic Data Structures

> Jokhon 100 million user er unique count, click frequency, ba duplicate URL check korte exact HashMap er jonno terabyte RAM lage, tokhon Probabilistic Data Structures 1% controllable error er binimoye memory 1000x komiye kilobyte-megabyte e niye ashe.

**Prerequisites:** [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [Storage Engines: B-Tree vs LSM-Tree](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive) · [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) · [Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta ad-analytics platform ba high-traffic API gateway run korchen jekhane protidin 200 million unique user ashe ebong per second 500,000 events generate hoy. Product team apnake char-ta simple question jiggesh korlo:

1. Ei URL ki amader web crawler agey crawl koreche? (Set Membership)
2. Ei IP address last 5 minute e koto bar request pathiyeche? (Frequency Estimation)
3. Ei campaign e ajke kotojon unique user click koreche? (Cardinality Estimation)
4. Last 1 ghontay sobcheye beshi search howa Top-100 product ki ki? (Heavy Hitters)

Apni jodi egulo exact data structure diye solve korte chan — jemon `HashSet`, `HashMap`, ba SQL `COUNT(DISTINCT user_id)` — tahole back-of-the-envelope math dekhlei matha ghure jabe. 200 million 16-byte UUID ekta standard hash set e rakhte hash table overhead shoho minimum 6.4 GB RAM lage — shudhu **ekta** campaign er jonno. Apnar platform e jodi 10,000 active campaign thake, tahole exact counting er jonno 64 TB RAM lagbe. Stream processor OOM-killed hoye crash korbe, database query p99 latency 20ms theke 18 seconds e jump korbe, ar cloud bill akash chuye jabe.

**Simple Analogy:** Imagine korun ekta concert stadium e 100,000 manush dhukche. Exact count rakhte hole prottek visitor er National ID scan kore ekta giant ledger e likhte hobe ebong prottek notun manush ashle pura ledger search korte hobe. Etar bodole apni jodi shudhu lokjon er ticket serial number er shuru-te koyta `0` ache sheta kheyal koren — jodi kauke dekhen jar serial number `000000000014` (10-ta leading zero), apni statistically bujhe jaben stadium e probable crowd size `2^10` theke onek boro range e pouche geche. Apni exact 99,412 bolte parben na, kintu ~100,000 bolte parben matro ekta choto notebook e koyekta number likhe!

Probabilistic Data Structures (PDS) thik ei tradeoff-tai formalize kore: **amra 100% mathematical exactness chere diyi, ar binimoye pai sub-linear ba constant memory `O(1)`, predictable bounded error (jemon 0.81% ba 1%), ebong lightning-fast `O(1)` lookup.**

Ei concept na janle production e ki ki bhange?
- **LSM-Tree Read Amplification:** Cassandra ba RocksDB te Bloom filter na thakle ekta non-existent key khujte 10-15 ta on-disk SSTable scan korte hoto, jate disk IOPS saturate hoye jeto (detail in [Storage Engines: B-Tree vs LSM-Tree](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).
- **Cache Penetration:** Attacker random non-existent user ID pathale cache miss hoye sob query direct PostgreSQL e hit kore (detail in [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
- **Analytics Explosion:** Ad-click pipeline e exact distinct-user aggregation korle Flink ba Spark state backend terabyte e chole jay (see [Ad Click Aggregator](/track-15-case-studies/14-ad-click-aggregator)).
- **Crawler Duplication:** Billion-page web crawler e duplicate content detect korte pairwise comparison korle compute `O(N^2)` hoye impossible hoye pore (see [Web Crawler](/track-15-case-studies/08-web-crawler)).

Real-world production systems e PDS sob jaygay lukiye ache: RocksDB ar Apache Cassandra te SSTable Bloom filter, Redis Stack e `BF` / `CF` / `CMS` / `PFADD` / `TOPK`, Google BigQuery er `APPROX_COUNT_DISTINCT` (HyperLogLog++), Cloudflare DDoS analytics e Count-Min Sketch, ebong Google News / search engine e near-duplicate detection er jonno MinHash.

## 2. Architecture & Visual Diagram

Real distributed system e kono ekta single probabilistic structure sob problem solve kore na. Instead, edge ingestion theke stream analytics porjonto prottek query pattern er jonno alada specialized sketch pipeline e boshano hoy — ebong eder sobcheye boro superpower holo **distributed mergeability** (prottek Kafka partition nijeder local sketch maintain kore, pore coordinator seguloke network er upor matro koyek kilobyte pathiye merge kore fele).

```mermaid
flowchart LR
    Client["Client Traffic (500k req/s)"] --> Edge["API Gateway & Edge Filter"]
    Edge --> Cuckoo["Bloom / Cuckoo Filter (Cache Penetration Guard)"]
    Cuckoo -- "Definitely Absent" --> Fast404["Return 404 (0 DB Hits)"]
    Cuckoo -- "Maybe Present" --> Storage["Cache + Primary DB"]

    Edge --> Kafka["Kafka Event Stream (Partitioned)"]
    Kafka --> Worker["Stream Processor Shards"]

    Worker --> HLL["HyperLogLog (12 KB / metric, Unique Users)"]
    Worker --> CMS["Count-Min Sketch (Frequency per Key)"]
    Worker --> TopK["HeavyKeeper + MinHeap (Real-Time Top-K)"]
    Worker --> MinHash["MinHash + LSH Index (Near-Duplicate Docs)"]

    HLL --> Agg["Sketch Merger (Element-Wise Max / Sum)"]
    CMS --> Agg
    TopK --> Agg
    Agg --> Dash["Real-Time Analytics & Alerting API"]
    MinHash --> Dedup["Content Dedup & Anti-Spam Service"]
```

**Diagram Walkthrough:**
1. **Synchronous Read Path (Top):** Incoming API request prothom e edge layer er in-memory Bloom ba Cuckoo Filter check kore. Filter jodi bole `"Definitely Absent"`, tahole request database porjonto jay-i na — instant 404 return hoy. Shudhu `"Maybe Present"` case e request cache ebong primary storage e forward hoy.
2. **Asynchronous Analytics Path (Bottom):** Every valid event Kafka partition e publish hoy. Prottek Stream Processor shard nijer local RAM e char-ta compact sketch update kore — **HyperLogLog** unique user count rakhe (matro 12 KB), **Count-Min Sketch** per-IP ba per-key hit count track kore, **HeavyKeeper** trending Top-K item maintain kore, ar **MinHash + LSH** incoming text/document er similarity signature index kore.
3. **Distributed Merge Step:** Periodically (jemon prottek 10 second e) shard-gulo raw gigabyte event na pathiye shudhu nijeder kilobyte-sized sketch coordinator er kache pathay. HyperLogLog element-wise `max` kore ebong Count-Min Sketch element-wise `sum` kore global exact-equivalent sketch toiri hoy.

## 3. Deep Dive & Working Mechanism

Ekhon amra prottek core probabilistic data structure er bhetorer mechanism, step-by-step algorithm, edge case, ebong exact sizing math bujhbo.

### 3.1 Bloom Filters, Counting Bloom Filters, and Cuckoo Filters

#### Standard Bloom Filter
Bloom filter ekta `m`-bit er array (shurute sob bit `0`) ebong `k`-ta independent hash function `h1, h2, ..., hk` niye toiri.

1. **Insert(`x`):** Key `x` ke `k`-ta hash function diye pass kore `k`-ta bit index ber kora hoy (`h_i(x) mod m`), ebong oi sob bit ke `1` set kora hoy.
2. **Query(`x`):** Key `x` er jonno shei same `k`-ta bit position check kora hoy. Jodi **ekta bit-o `0`** thake, tahole `x` 100% guaranteed set e nai (**Zero False Negatives**). Jodi **sob `k`-ta bit `1`** hoy, tahole `x` set e *thakte pare* — karon onno koyekta key er bit-gulo overlap kore oi `k`-ta position ke `1` kore dite pare (**False Positive** possible).
3. **Kirsch-Mitzenmacher Optimization:** Production e 7 ba 10 ta alada cryptographic hash run kora slow. Mathematical proof ache je matro 2-ta fast non-cryptographic hash (`h1(x)` ar `h2(x)`, jemon MurmurHash3 ba xxHash64) diyei `k`-ta effective hash generate kora jay kono FPR loss chara: `g_i(x) = (h1(x) + i * h2(x)) mod m`.
4. **Why Deletion Fails:** Apni jodi `x` delete korte giye tar `k`-ta bit ke `0` kore den, tahole onno valid key `y` jodi oi bit share kore thake, `y` er lookup false negative hoye jabe. Tai standard Bloom filter append-only.

#### Counting Bloom Filter (CBF)
Deletion support korte hole prottek 1-bit slot er bodole ekta choto integer counter (usually **4-bit**, range `0..15`) rakha hoy.
- **Insert(`x`):** `k`-ta counter `+1` kora hoy.
- **Delete(`x`):** `k`-ta counter `-1` kora hoy.
- **Query(`x`):** Sob `k`-ta counter `> 0` kina check kora hoy.
- **Trade-offs & Edge Case:** 4-bit counter use koray memory straight **4x bere jay**. Arekta critical edge case holo **counter overflow** — jodi kono slot 15 bar hash collision khay, counter wrap-around kore `0` hoye gele false negative create hobe. Production implementation e counter max value `15` e **saturate (freeze)** kore dewa hoy — mane sheta ar increment ba decrement hoy na.

#### Cuckoo Filter
Cuckoo Filter (Fan et al., 2014) holo modern Bloom alternative ja **deletion support kore** ebong low false-positive rate (`p < 3%`) e Bloom filter er cheyeo kom memory khay.

Ekhane bit array er bodole ekta hash table thake jekhane prottek **bucket** e `b`-ta slot thake (standard `b = 4`), ebong prottek slot e puro key na rekhe shudhu key-tar ekta compact `f`-bit **fingerprint** (`fp = fingerprint(x)`) store kora hoy.

```mermaid
flowchart TD
    Key["Input Key x"] --> FP["Compute f-bit Fingerprint fp"]
    Key --> B1["Bucket i1 = hash(x)"]
    FP --> B2["Bucket i2 = i1 XOR hash(fp)"]
    B1 --> Check{"Empty Slot in i1 or i2?"}
    B2 --> Check
    Check -- "Yes" --> Store["Store fp in Empty Slot"]
    Check -- "No" --> Kick["Pick Random Entry e in i1/i2, Swap with fp"]
    Kick --> Reloc["Move e to Alt Bucket: curr XOR hash(e)"]
    Reloc --> Loop{"Kicks <= MAX_KICKS (500)?"}
    Loop -- "Yes" --> Check
    Loop -- "No" --> Full["Insertion Failed (Table Full / Resize)"]
```

- **Partial-Key Cuckoo Hashing Trick:** Cuckoo filter er genius holo second bucket er formula: `i2 = i1 XOR hash(fp)`. Notice korun, `i2` ber korte original key `x` lage na — shudhu `i1` ar `fp` janiyei `i2` ber kora jay. Ebong `XOR` self-inverse howay `i1 = i2 XOR hash(fp)`. Tai jokhon duita bucket-i full thake ebong ekta purono fingerprint `e` ke kick kore tar alternate bucket e pathate hoy, amader original key store kore rakhar dorkar pore na!
- **Lookup & Delete:** `i1` ar `i2` — matro 2-ta cache-line friendly bucket check korlei hoy (`O(1)` worst-case memory access, jekhane Bloom e `k = 10` random bit check korte hoy). Delete korte `i1` ba `i2` theke ekta matching `fp` remove korlei hoy (warning: non-existent key delete korle unrelated key er same fingerprint delete hoye false negative hote pare).
- **Load Factor & Limits:** `b = 4` bucket size e Cuckoo filter ~95.5% load factor porjonto fill hoy. Edge case: same key `> 2 * b` (mane 8 bar er beshi) insert korle duita candidate bucket full hoye infinite kick loop trigger hoy.

### 3.2 Count-Min Sketch (Frequency Estimation)

Bloom filter shudhu "ache kina" bole; kintu apni jodi jante chan ekta key stream e **koto bar** esheche (jemon rate limiting, DDoS source IP tracking, ba ad-impression counting), tokhon **Count-Min Sketch (CMS)** lage.

CMS holo `d`-ta row ebong `w`-ta column er ekta 2D integer matrix (`uint32` ba `uint64`), jekhane prottek row `j` er nijossho pairwise-independent hash function `h_j` ache.

1. **Increment(`x, count`):** Prottek row `j = 0..d-1` er jonno `matrix[j][h_j(x) mod w] += count`.
2. **Estimate(`x`):** Prottek row `j` theke `matrix[j][h_j(x) mod w]` read kore tader **minimum** return kora hoy: `min_j(matrix[j][h_j(x) mod w])`.
3. **Why Minimum?** Hash collision shob somoy counter ke **baray**, kokhonoi komay na (assuming non-negative increments). Tai prottek row er value `>= true_count`. Sobcheye choto value-tai sobcheye kom collision khawa row — mane true count er sobcheye kachakachi! Er mane CMS er error **one-sided overestimate only** (kono under-counting nai).
4. **Conservative Update Optimization:** Standard CMS e sob `d`-ta counter increment kora hoy. **Conservative Update** (Estan & Varghese) e agey current minimum `m = min_j(matrix[j][h_j(x)])` ber kora hoy, tarpor target `new_val = m + count` set kore shudhu shei counter-gulokei update kora hoy jegulo `new_val` er cheye choto: `matrix[j][idx] = max(matrix[j][idx], new_val)`. Ete overestimation error 2x theke 10x porjonto kome jay zero extra RAM e. Trade-off: conservative update use korle decrement (`count < 0`) kora jay na ebong exact additive merge property loose hoy.

### 3.3 HyperLogLog (Cardinality Estimation)

Exact distinct count (`COUNT(DISTINCT user_id)`) distributed system er sobcheye expensive query. **HyperLogLog (HLL)** matro **12 KB** fixed memory te `2^64` porjonto unique element count korte pare matro **0.81% standard error** e.

Mechanism-ta 5-ta clear step e kaj kore:

1. **Uniform Hashing:** Prottek element `x` ke ekta 64-bit uniform hash function (jemon MurmurHash3 / SipHash / xxHash64) diye 64-bit binary string e convert kora hoy.
2. **Stochastic Averaging (Bucketing):** Hash er prothom `p` bit (Redis e `p = 14`) diye `m = 2^p` (`16,384`) ta register er moddhe ekta bucket index `idx` select kora hoy. Keno? Shudhu ekta max leading-zero track korle ekta lucky hash puro estimate 10x corrupt kore dito; `16,384` ta independent bucket e bhag kore average korle variance dramatic bhabe kome jay.
3. **Leading Zero Count (`rho`):** Baki `64 - p` (50) bit er moddhe prothom `1` bit koto number position e ache (mane leading zeros + 1) sheta count kora hoy. Example: `000101...` er `rho = 4`.
4. **Register Update:** `registers[idx] = max(registers[idx], rho)`. Prottek register max 51 store korbe, tai **6 bit** per register-i jothesto (`16,384 * 6 bits = 12,288 bytes = 12 KB`).
5. **Harmonic Mean & Bias Correction:** Arithmetic mean outliers dwara skewed hoy, tai HLL **Harmonic Mean** use kore: raw estimate `E = alpha_m * m^2 / sum(2^(-registers[j]))`. Ekhane `alpha_m` ekta bias-correction constant (`m >= 128` er jonno `alpha_m = 0.7213 / (1 + 1.079 / m)`).
6. **Small-Range & Sparse Optimizations (HLL++):** Cardinality jokhon choto (`E <= 2.5 * m`) ebong `V > 0` ta register ekhono `0` thake, tokhon HLL **Linear Counting** formula `m * ln(m / V)` e switch kore — ete choto set e accuracy onno level e chole jay. Modern **HyperLogLog++** (Google BigQuery, Redis) 64-bit hash use kore (purono 32-bit HLL er 140M er upore hash-collision bug fix kore) ebong choto set er jonno **sparse encoding** (run-length encoded non-zero registers, matro koyek hundred bytes) rakhe, cardinality barle automatic 12 KB dense array te promote hoy.
7. **CRDT Mergeability:** Duita HLL merge korte shudhu prottek register index `j` er jonno `M_merged[j] = max(M_1[j], M_2[j])` korte hoy. Ei operation commutative, associative, ebong idempotent — mane HyperLogLog ekta genuine state-based CRDT (see [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

### 3.4 Top-K & Heavy Hitters (Space-Saving & HeavyKeeper)

Count-Min Sketch apnake ekta specific key er count dite pare, kintu stream e "sobcheye beshi frequency wala 100-ta key ki ki?" ei question er answer CMS eka dite pare na — karon sob distinct key memory te na rakhle apni janben na kon key query korben. Etar jonno amra Heavy Hitter algorithms use kori:

1. **CMS + Min-Heap (Size `K`):** Prottek event e CMS update kore tar estimated count dekha hoy. Jodi key-ta agey thekei size-`K` min-heap e thake, tar count update hoy; na thakle ebong tar count heap er root (minimum) theke boro hole root evict kore notun key push kora hoy. Simple, kintu CMS collision er karone occasionally false heavy hitter heap e dhuke pore.
2. **Space-Saving (Misra-Gries Variant):** Fixed `m`-slot er ekta summary table rakha hoy (typically `m = 10 * K`). Event `x` ashle:
   - Jodi `x` table e thake, `count[x]++`.
   - Jodi table e faka jayga thake, `x` ke `count = 1, error = 0` diye insert kora hoy.
   - Jodi table full thake, sobcheye choto count wala item `y` ke evict kore shei slot e `x` boshano hoy `count = count[y] + 1` ebong `error = count[y]` diye.
   - **Guarantee:** Total stream length `N` hole, je kono true item jar frequency `> N / m` sheta guaranteed table e thakbe!
3. **HeavyKeeper (Redis Stack `TOPK` Engine):** Space-Saving er ekta weakness holo stream e huge number of one-off "mouse" items (jemon bot traffic) ashle constantly minimum slot churn hoy. HeavyKeeper (Yang et al., USENIX ATC 2018) er **count-with-exponential-decay** strategy ei problem solve kore:
   - Eta `d x w` table e prottek bucket e `(fingerprint, count)` pair rakhe, shathe ekta size-`K` Min-Heap.
   - Jokhon kono item `x` er bucket e onno fingerprint `y` boshe thake, HeavyKeeper `y` er count `C` ke probabilistically `-1` kore probability `b^(-C)` diye (standard `b = 1.08`).
   - Math-ta kheyal korun: `y` jodi ekta mouse flow hoy (`C = 2`), decay probability `1.08^(-2) = 85.7%` — khub taratari decay hoye `0` hoye replace hoye jay. Kintu `y` jodi ekta elephant flow hoy (`C = 500`), decay probability `1.08^(-500) = 1.9 * 10^(-17)` — practically zero! Elephant flows protected thake ar mouse flows automatic evaporate hoye jay.

### 3.5 MinHash & LSH for Similarity Detection

Search engine, plagiarism checker, ba news aggregator e apnake millions of documents er moddhe near-duplicate khujte hoy (jemon same news article shudhu footer ad alada). Duita document er similarity mapar standard metric holo **Jaccard Similarity**:

`J(A, B) = |A intersect B| / |A union B|`

Prothome prottek document ke overlapping word/character chunks (**k-shingles**, jemon 5-word window) er set e convert kora hoy. Kintu 10 million document pairwise compare korte `5 * 10^13` comparison lagbe — totally infeasible.

**Step 1 — MinHash Compression:**
Dhorun amra `k`-ta independent hash function `h_1, ..., h_k` (jemon `k = 128` ba `256`) ni. Prottek document set `A` er sob shingle ke `h_i` diye hash kore tader **minimum hash value** rakhbo: `sig_A[i] = min(h_i(s) for s in A)`.
- **MinHash Theorem:** Duita set `A` ar `B` er jonno `Pr[min(h(A)) == min(h(B))] = J(A, B)`. Keno? Union `A union B` er sobcheye choto hash value-ta `A intersect B` theke ashar probability exact `|A intersect B| / |A union B|`.
- Er fole ekta 50 KB web page compress hoye matro `128 * 4 bytes = 512 bytes` fixed signature hoye jay. Duita signature e koyta position match korlo sheta `k` diye bhag korlei `J(A, B)` er unbiased estimate pawa jay!

**Step 2 — Locality-Sensitive Hashing (LSH) Banding:**
512-byte signature thakleo 10M signature pairwise compare kora `O(N^2)`. Ekhane **LSH Banding** ashe:
- `k`-length signature ke `b`-ta **band** e bhag kora hoy, prottek band e `r`-ta row (`k = b * r`).
- Prottek band er `r`-ta integer ke hash kore ekta band-specific hash table bucket e rakha hoy.
- Duita document ke **candidate pair** dhora hoy jodi tara **at least 1-ta band e exact match kore**.
- **S-Curve Math:** Duita document er true Jaccard similarity `s` hole:
  - Ekta specific band er sob `r`-ta row match korar probability = `s^r`.
  - Ekta band match na korar probability = `1 - s^r`.
  - Kono band-i match na korar probability = `(1 - s^r)^b`.
  - **At least 1 band match korar probability = `1 - (1 - s^r)^b`**.
- Ei function ekta steep **S-curve** toiri kore jar inflection threshold `t ~= (1 / b)^(1 / r)`. Example: `k = 128` ke `b = 16` band, `r = 8` row korle threshold `t ~= (1/16)^(1/8) = 0.707`. Mane `s = 0.85` wala near-duplicate pair candidate howar chance `99.4%`, ar `s = 0.30` wala unrelated document candidate howar chance matro `0.1%`!

### 3.6 Error-Bound Math & Production Sizing Formulas

Interview ar production capacity planning e sizing math bhul korle puro data structure useless hoye jay. Niche sob core structure er exact formulas ebong real worked examples dewa holo:

```text
1. BLOOM FILTER (n = expected items, p = target false positive rate)
   Bits needed:        m = -(n * ln(p)) / (ln(2))^2   ~= 1.44 * n * log2(1 / p)
   Optimal hashes:     k = (m / n) * ln(2)            ~= 0.693 * (m / n)
   Example (n = 100M, p = 0.01 / 1% FPR):
     m = -(1e8 * ln(0.01)) / 0.48045 = 958,505,838 bits ~= 114.3 MB (9.58 bits/item)
     k = 9.585 * 0.693 = 6.64 -> round to 7 hashes
   Example (n = 100M, p = 0.001 / 0.1% FPR):
     m = 14.38 bits/item ~= 171.4 MB, k = 10 hashes

2. CUCKOO FILTER (b = entries/bucket = 4, alpha = max load factor ~= 0.955)
   Fingerprint bits:   f >= ceil(log2(2 * b / p))
   Effective bits/key: (f / alpha)  [+ ~3 bits when p is very small]
   Example (n = 100M, p = 0.001, b = 4):
     f = ceil(log2(8 / 0.001)) = ceil(12.97) = 13 bits
     Effective memory ~= (13 / 0.955) = 13.61 bits/item ~= 162.3 MB (smaller than Bloom + deletes!)

3. COUNT-MIN SKETCH (epsilon = additive error factor, delta = failure prob, N = total stream count)
   Guarantee:          Pr[est(x) <= true(x) + epsilon * N] >= 1 - delta
   Width (columns):    w = ceil(e / epsilon)          [e ~= 2.71828]
   Depth (rows):       d = ceil(ln(1 / delta))
   Example (epsilon = 0.001 / 0.1% of stream, delta = 0.01 / 99% confidence):
     w = ceil(2.71828 / 0.001) = 2,719 columns
     d = ceil(ln(100)) = 5 rows
     Memory (uint32):  2,719 * 5 * 4 bytes = 54,380 bytes (~53.1 KB fixed!)

4. HYPERLOGLOG (p = precision bits, m = 2^p registers)
   Standard error:     sigma ~= 1.04 / sqrt(m)
   Dense memory:       m * 6 bits (with 64-bit hash)
   Example (Redis default p = 14):
     m = 16,384 registers -> 16,384 * 6 / 8 = 12,288 bytes (12 KB)
     sigma = 1.04 / 128 = 0.8125%
   Rule of thumb:      Halving error requires 4x memory (p = 16 -> 48 KB -> 0.406% error)

5. MINHASH + LSH (k = signature length, b = bands, r = rows, k = b * r)
   Jaccard std error:  sigma <= 1 / (2 * sqrt(k))     [worst case at J = 0.5]
   LSH threshold:      t ~= (1 / b)^(1 / r)
   Example (k = 200 uint32 hashes, b = 25, r = 8):
     Memory per doc:   200 * 4 bytes = 800 bytes
     std error <= 3.54%, LSH threshold t ~= (1/25)^(1/8) = 0.669
```

## 4. Practical Examples (Code / SQL / Config)

<BloomHllCalculator />

Ekhon amra production-style code ar config dekhbo: prothom e TypeScript e ekta **Count-Min Sketch (with Conservative Update & Distributed Merge)**, tarpor Go te ekta **Bloom Filter (Kirsch-Mitzenmacher Double Hashing)**, ebong sheshe **Redis Stack + PostgreSQL** production commands.

### Example 1: TypeScript — Count-Min Sketch with Conservative Update & Merge

Nicher TypeScript implementation-ta zero external dependency niye strict sizing formulas (`w = ceil(e/epsilon)`, `d = ceil(ln(1/delta))`), deterministic 32-bit FNV-1a + Murmur finalizer hashing, **Conservative Update**, ebong multi-shard distributed `merge()` support kore. Stream analytics ba API rate-limit anomaly detector e eta directly drop-in kora jay.

```ts
// Count-Min Sketch with deterministic double hashing, conservative updates, and shard merging.
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const MAX_UINT32 = 0xffffffff;

export interface SketchConfig {
  readonly epsilon: number; // Error factor (e.g., 0.001 = 0.1% of total count)
  readonly delta: number;   // Failure probability (e.g., 0.01 = 99% confidence)
}

export class CountMinSketch {
  public readonly width: number;
  public readonly depth: number;
  private readonly table: Uint32Array;
  private totalCount = 0;

  constructor(config: SketchConfig) {
    if (config.epsilon <= 0 || config.epsilon >= 1) {
      throw new RangeError(`epsilon must be in (0, 1), got ${config.epsilon}`);
    }
    if (config.delta <= 0 || config.delta >= 1) {
      throw new RangeError(`delta must be in (0, 1), got ${config.delta}`);
    }

    this.width = Math.ceil(Math.E / config.epsilon);
    this.depth = Math.ceil(Math.log(1 / config.delta));
    this.table = new Uint32Array(this.width * this.depth);
  }

  // Deterministic pair of 32-bit hashes for Kirsch-Mitzenmacher row indexing.
  private hashPair(key: string): [number, number] {
    let h1 = FNV_OFFSET_BASIS;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < key.length; i++) {
      const code = key.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, FNV_PRIME);
      h2 = Math.imul(h2 ^ code, 0x85ebca6b);
    }
    // Final avalanche mix to eliminate correlated bits across rows.
    h1 ^= h1 >>> 16;
    h1 = Math.imul(h1, 0x85ebca6b);
    h1 ^= h1 >>> 13;
    h2 ^= h2 >>> 16;
    h2 = Math.imul(h2, 0xc2b2ae35);
    h2 ^= h2 >>> 16;
    return [h1 >>> 0, (h2 >>> 0) | 1];
  }

  // Standard additive increment: preserves exact linear mergeability across shards.
  public increment(key: string, amount = 1): void {
    if (amount <= 0 || !Number.isInteger(amount)) {
      throw new RangeError(`amount must be a positive integer, got ${amount}`);
    }
    const [h1, h2] = this.hashPair(key);
    for (let row = 0; row < this.depth; row++) {
      const col = ((h1 + Math.imul(row, h2)) >>> 0) % this.width;
      const idx = row * this.width + col;
      // Saturate at MAX_UINT32 to prevent wrap-around corruption.
      const next = this.table[idx] + amount;
      this.table[idx] = next > MAX_UINT32 ? MAX_UINT32 : next;
    }
    this.totalCount += amount;
  }

  // Conservative update: drastically cuts overestimation on skewed traffic (single-node use).
  public incrementConservative(key: string, amount = 1): void {
    if (amount <= 0 || !Number.isInteger(amount)) {
      throw new RangeError(`amount must be a positive integer, got ${amount}`);
    }
    const [h1, h2] = this.hashPair(key);
    const indices = new Uint32Array(this.depth);
    let minVal = MAX_UINT32;

    for (let row = 0; row < this.depth; row++) {
      const col = ((h1 + Math.imul(row, h2)) >>> 0) % this.width;
      const idx = row * this.width + col;
      indices[row] = idx;
      if (this.table[idx] < minVal) {
        minVal = this.table[idx];
      }
    }

    const target = minVal + amount > MAX_UINT32 ? MAX_UINT32 : minVal + amount;
    for (let row = 0; row < this.depth; row++) {
      const idx = indices[row];
      if (this.table[idx] < target) {
        this.table[idx] = target;
      }
    }
    this.totalCount += amount;
  }

  public estimate(key: string): number {
    const [h1, h2] = this.hashPair(key);
    let minVal = MAX_UINT32;
    for (let row = 0; row < this.depth; row++) {
      const col = ((h1 + Math.imul(row, h2)) >>> 0) % this.width;
      const val = this.table[row * this.width + col];
      if (val < minVal) {
        minVal = val;
      }
    }
    return minVal;
  }

  // Merge another identically sized shard sketch in O(w * d) time.
  public merge(other: CountMinSketch): void {
    if (this.width !== other.width || this.depth !== other.depth) {
      throw new Error("Cannot merge sketches with different dimensions");
    }
    for (let i = 0; i < this.table.length; i++) {
      const sum = this.table[i] + other.table[i];
      this.table[i] = sum > MAX_UINT32 ? MAX_UINT32 : sum;
    }
    this.totalCount += other.totalCount;
  }

  public memoryBytes(): number {
    return this.table.byteLength;
  }

  public getTotalCount(): number {
    return this.totalCount;
  }
}
```

**Keno eta production-ready?** Prothomoto, flat `Uint32Array` allocate koray JS object/GC overhead zero ebong CPU cache locality high. Dwitiyoto, saturating addition (`MAX_UINT32` cap) overflow-induced wrap-around thekay. Tritiyoto, distributed shard merge dorkar hole `increment()` use korben, ar single-node high-skew traffic (jemon Zipfian API keys) e tighter accuracy chaile `incrementConservative()` use korben.

### Example 2: Go — Optimal Bloom Filter with Double Hashing & Merge

Go backend service e (jemon cache penetration guard ba SSTable reader) ekta compact, deterministic, concurrency-safe Bloom filter kibhabe banate hoy sheta niche dekhano holo. Ekhane standard `hash/fnv` diye 128-bit digest theke `h1` ar `h2` split kore Kirsch-Mitzenmacher double hashing apply kora hoyeche.

```go
package probfilter

import (
	"encoding/binary"
	"errors"
	"hash/fnv"
	"math"
	"sync"
)

const (
	minExpectedItems = 1
	maxFalsePosRate  = 0.5
)

// BloomFilter is a thread-safe, fixed-size probabilistic set membership filter.
type BloomFilter struct {
	mu      sync.RWMutex
	bits    []uint64
	numBits uint64
	numHash uint64
}

// NewBloomFilter calculates optimal m (bits) and k (hashes) for target (n, p).
func NewBloomFilter(expectedItems uint64, falsePositiveRate float64) (*BloomFilter, error) {
	if expectedItems < minExpectedItems {
		return nil, errors.New("expectedItems must be >= 1")
	}
	if falsePositiveRate <= 0 || falsePositiveRate >= maxFalsePosRate {
		return nil, errors.New("falsePositiveRate must be in (0, 0.5)")
	}

	ln2 := math.Ln2
	mFloat := -float64(expectedItems) * math.Log(falsePositiveRate) / (ln2 * ln2)
	numBits := uint64(math.Ceil(mFloat))
	numHash := uint64(math.Max(1, math.Round((float64(numBits)/float64(expectedItems))*ln2)))

	numWords := (numBits + 63) / 64
	return &BloomFilter{
		bits:    make([]uint64, numWords),
		numBits: numBits,
		numHash: numHash,
	}, nil
}

// hashPair derives two independent 64-bit hashes from a single FNV-1a 128-bit pass.
func hashPair(key []byte) (uint64, uint64) {
	h := fnv.New128a()
	_, _ = h.Write(key)
	sum := h.Sum(nil)
	h1 := binary.BigEndian.Uint64(sum[0:8])
	h2 := binary.BigEndian.Uint64(sum[8:16])
	if h2 == 0 {
		h2 = 0x9e3779b97f4a7c15 // Prevent zero stride in double hashing
	}
	return h1, h2
}

// Add inserts a key into the filter.
func (bf *BloomFilter) Add(key []byte) {
	h1, h2 := hashPair(key)
	bf.mu.Lock()
	defer bf.mu.Unlock()

	for i := uint64(0); i < bf.numHash; i++ {
		pos := (h1 + i*h2) % bf.numBits
		bf.bits[pos/64] |= 1 << (pos % 64)
	}
}

// MightContain returns false if key is definitely absent, true if possibly present.
func (bf *BloomFilter) MightContain(key []byte) bool {
	h1, h2 := hashPair(key)
	bf.mu.RLock()
	defer bf.mu.RUnlock()

	for i := uint64(0); i < bf.numHash; i++ {
		pos := (h1 + i*h2) % bf.numBits
		if (bf.bits[pos/64] & (1 << (pos % 64))) == 0 {
			return false
		}
	}
	return true
}

// Merge performs bitwise OR with an identically configured filter (CRDT union).
func (bf *BloomFilter) Merge(other *BloomFilter) error {
	if bf.numBits != other.numBits || bf.numHash != other.numHash {
		return errors.New("cannot merge bloom filters with mismatched parameters")
	}
	bf.mu.Lock()
	defer bf.mu.Unlock()
	other.mu.RLock()
	defer other.mu.RUnlock()

	for i := range bf.bits {
		bf.bits[i] |= other.bits[i]
	}
	return nil
}
```

**Keno eta important:** Go te `hash/maphash` use korle prottek process startup e random seed thake — tai ek pod er Bloom filter arek pod e merge kora jabe na. Ekhane deterministic `fnv.New128a()` use koray microservice replicas er moddhe `Merge()` (bitwise `OR`) 100% safe ebong reproducible.

### Example 3: Redis Stack & PostgreSQL — Production Commands Without Hand-Rolling

Majority production team nijeder custom sketch na likhe **Redis Stack** (RedisBloom + core HyperLogLog) ebong **PostgreSQL** (`pg_trgm` / `postgresql-hll`) use kore. Niche ekta complete production setup script dewa holo:

```bash
# 1. Bloom Filter: 10M expected URLs with 0.1% false positive rate (NONSCALING fails fast instead of chaining)
redis-cli BF.RESERVE crawler:seen_urls 0.001 10000000
redis-cli BF.ADD crawler:seen_urls "https://example.com/article/42"
redis-cli BF.EXISTS crawler:seen_urls "https://example.com/article/42"

# 2. Cuckoo Filter: 5M active session tokens with deletion support (bucket size 4, max 500 kicks)
redis-cli CF.RESERVE auth:revoked_jti 5000000 BUCKETSIZE 4 MAXITERATIONS 500
redis-cli CF.ADD auth:revoked_jti "jti_9f83a1c2"
redis-cli CF.DEL auth:revoked_jti "jti_9f83a1c2"

# 3. Count-Min Sketch: epsilon = 0.001 (0.1% error), delta = 0.01 (99% confidence -> 1 - 0.99 = 0.01)
redis-cli CMS.INITBYPROB rate:ip_hits:20261221 0.001 0.01
redis-cli CMS.INCRBY rate:ip_hits:20261221 "203.0.113.10" 1 "198.51.100.4" 5
redis-cli CMS.QUERY rate:ip_hits:20261221 "203.0.113.10"

# 4. HyperLogLog: 12 KB fixed per metric; PFMERGE computes multi-day DAU -> WAU in microseconds
redis-cli PFADD dau:2026-12-20 "usr_101" "usr_102" "usr_103"
redis-cli PFADD dau:2026-12-21 "usr_102" "usr_104"
redis-cli PFMERGE wau:2026-w51 dau:2026-12-20 dau:2026-12-21
redis-cli PFCOUNT wau:2026-w51

# 5. Top-K HeavyKeeper: track top 50 trending search terms (width=2000, depth=7, decay=0.925)
redis-cli TOPK.RESERVE search:trending:1h 50 2000 7 0.925
redis-cli TOPK.ADD search:trending:1h "iphone 17" "system design" "iphone 17"
redis-cli TOPK.LIST search:trending:1h WITHCOUNT
```

PostgreSQL 16 e jodi analytical rollup table e hourly HyperLogLog sketch store korte chan (`postgresql-hll` extension use kore), tahole 100 million raw event row delete kore diyeo apni 7-day ba 30-day unique user count instant millisecond e query korte parben:

```sql
-- Rollup table storing compact 1.2 KB - 12 KB HLL sketches per campaign per hour
CREATE TABLE campaign_hourly_uniques (
    campaign_id BIGINT NOT NULL,
    bucket_hour TIMESTAMPTZ NOT NULL,
    users_hll   hll NOT NULL,
    PRIMARY KEY (campaign_id, bucket_hour)
);

-- Merge 168 hourly HLL sketches into an exact-equivalent 7-day unique user count
SELECT
    campaign_id,
    ROUND(hll_cardinality(hll_union_agg(users_hll))) AS approx_7d_unique_users
FROM campaign_hourly_uniques
WHERE campaign_id = 4092
  AND bucket_hour >= NOW() - INTERVAL '7 days'
GROUP BY campaign_id;
```

## 5. System Designer's Trade-offs

Kon scenario te kon probabilistic structure choose korben, ar kokhon exact data structure e thaka uchit — shetar clear engineering breakdown niche dewa holo.

| Data Structure | Query Type | Typical Memory (100M Items) | Error Guarantee | Supports Delete? | Distributed Merge | Primary Production Use Case |
|---|---|---|---|---|---|---|
| **Bloom Filter** | Set Membership | ~114 MB (1% FPR) / ~171 MB (0.1% FPR) | False positive only; 0% false negative | No | Bitwise `OR` (exact) | LSM-Tree SSTable guard, cache penetration, crawler seen-URLs |
| **Counting Bloom** | Set Membership | ~457 MB (1% FPR, 4-bit counters) | False positive (overflow risks false neg) | Yes | Element-wise `SUM` | Dynamic membership sets where elements expire frequently |
| **Cuckoo Filter** | Set Membership | ~162 MB (0.1% FPR, `b=4`, `f=13`) | False positive only (unless bad delete) | Yes | Rebuild / re-insert | Revoked token lists, dynamic cache filters needing deletes |
| **Count-Min Sketch** | Item Frequency | ~53 KB (`eps=0.001, delta=0.01`) | Overestimate only (`<= true + eps*N`) | Only w/o conservative update | Element-wise `SUM` | DDoS IP tracking, ad-impression rate monitoring, heavy flows |
| **HyperLogLog** | Distinct Count | 12 KB fixed (regardless of N) | ~0.81% std error (`p=14`, 2-sided) | No | Element-wise `MAX` (CRDT) | DAU/MAU analytics, unique visitors per URL, query planner stats |
| **HeavyKeeper / Top-K** | Heavy Hitters | ~50–150 KB (`K=100`, `2000x7`) | Approximate rank + count (biased to elephants) | No (time-window rotate) | Merge top-K lists | Trending hashtags, hot-key detection in caches, top queries |
| **MinHash + LSH** | Set Similarity | ~512 B–800 B per document | Jaccard std error `<= 1/(2*sqrt(k))` | Remove from LSH buckets | Union of LSH buckets | Web crawler near-dedup, spam/plagiarism detection, news grouping |

### When to use
- **Massive Cardinality or Stream Volume:** Jokhon distinct item count 10 million theke billion scale e jay ebong exact `HashSet`/`HashMap` RAM budget ba network bandwidth cross kore fele.
- **Latency-Critical Negative Lookups:** Jokhon 80–99% lookup non-existent key hoy (jemon LSM-Tree SSTables ba cache-penetration defense) ar disk/DB trip banchate hoy.
- **Multi-Shard Aggregation:** Jokhon 50-ta Kafka consumer pod ba regional POP er analytics metric low-bandwidth e merge korte hoy (`PFMERGE`, CMS `SUM`, Bloom `OR`).
- **Analytics & Heuristics Where 1% Error Is Invisible:** Dashboard DAU/MAU, trending feed, recommendation deduplication, anomaly detection, ar approximate query optimization.

### When NOT to use
- **Financial, Billing, or Compliance Exactness:** Payment deduplication ledger, invoice billing count, ad-billing final settlement (approximate real-time dashboard e HLL/CMS cholbe, kintu customer invoice e exact batch reconciliation lagbe).
- **Zero-Tolerance Security Allowlists:** Permission check ba RBAC allowlist e Bloom filter dile 1% false positive er karone unauthorized user access peye jabe! (Reverse case — *blocklist/revocation* guard hishebe Bloom/Cuckoo use kore positive match hole DB verify korle safe.)
- **Small Datasets (Less Than 100k Keys):** 50,000 integer key ekta standard hash set ba Roaring Bitmap e matro koyek hundred KB ney; okhane probabilistic error introduce kora unnecessary complexity.

### Pros
- **100x to 100,000x Memory Reduction:** 100 million user er unique count 3.2 GB theke 12 KB te neme ashe.
- **Deterministic `O(1)` Latency:** Hash lookup ar register update sob somoy constant-time, memory allocation spike ba GC pause nai.
- **Zero-Coordination Distributed Merging:** HLL (`max`), Bloom (`OR`), ar CMS (`sum`) network partition er moddheo merge kora jay conflict charai.

### Cons
- **Irreversible Compression:** Apni sketch theke original raw keys recover korte parben na (exception: Top-K heap e shudhu top `K` key thake).
- **Fixed Capacity Planning:** Bloom ba Cuckoo filter agey theke `n` estimate kore allocate korte hoy; unexpected 5x traffic growth hole filter saturate hoye accuracy collapse kore.
- **Weak Set Operations:** HyperLogLog union (`A union B`) exact-error e kore, kintu intersection (`A intersect B`) inclusion-exclusion formula te error amplify kore unusable hoye jay.

### Alternatives
- **Roaring Bitmaps:** Jokhon keys dense 32-bit/64-bit integer ID hoy (jemon sequential user IDs) ebong apnar **100% exact** membership, intersection (`AND`), union (`OR`), ar cardinality lagbe. ClickHouse, Elasticsearch, ar Apache Lucene e massively used.
- **Exact OLAP Engines:** Jokhon real-time sub-millisecond latency dorkar nai ebong columnar storage e exact `COUNT(DISTINCT)` chalano affordable (see [Columnar OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).
- **Dense Vector Embeddings + HNSW:** MinHash shudhu **lexical/token overlap** (Jaccard) dhore; apni jodi **semantic similarity** ("car" vs "automobile") chan, tahole embedding + ANN index use korte hobe (see [Vector Databases](/track-06-nosql-specialized-stores/10-vector-databases)).
- **Redis Sorted Sets (`ZSET`):** Choto cardinality (< 100k items) er exact Top-K leaderboard er jonno HeavyKeeper er bodole `ZSET` better ebong simpler (see [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Bloom Filter Saturation & Silent FPR Collapse
- **Symptom:** Shurute DB read load 95% kom chilo, kintu 6 mash por hothat PostgreSQL CPU 90% e uthe geche ebong Bloom filter er false positive rate 1% theke 45% hoye geche — kono error log charai.
- **Root Cause:** Filter-ta `n = 10M` item er jonno sized chilo, kintu product grow kore 35M item insert hoye geche. Bit array 85%+ `1` hoye jawate almost prottek query `"Maybe Present"` return korche.
- **Fix:** Always monitor fill ratio (set bits / total bits) via Prometheus metric — fill ratio 50% cross korlei alert fire korun. Dynamically growing dataset er jonno **Scalable Bloom Filter** (Redis `BF.RESERVE` default auto-scaling chain of progressively tighter filters) ba periodic time-window rotation use korun.

### Pitfall 2: Count-Min Sketch Overestimation on Long-Running Streams
- **Symptom:** Ekta API endpoint jekhane IP `203.0.113.5` matro 2 bar hit koreche, rate-limiter CMS report korche sheta 18,000 bar hit koreche — innocent user block hoye jacche.
- **Root Cause:** CMS er error bound holo `epsilon * N`, jekhane `N` holo **total cumulative events** since sketch creation. Sketch-ta 3 din dhore reset na koray `N = 200M` hoye geche; `epsilon = 0.0001` holeo error budget `20,000`! Plus `uint32` counter overflow hole value wrap-around kore `0` hoye jete pare.
- **Fix:** CMS kokhonoi unbounded infinite stream e run korben na. Time-windowed sketches use korun (jemon prottek 1-minute ba 5-minute e notun CMS key create kore old key expire kora), heavy-tail Zipfian workload e **Conservative Update** enable korun, ebong high-rate stream e `uint64` counters use korun.

### Pitfall 3: HyperLogLog Set Intersection Fallacy
- **Symptom:** Product team duita HLL (`users_saw_ad` = 10M, `users_bought_item` = 200k) theke conversion overlap ber korte inclusion-exclusion chalalo (`|A| + |B| - |A union B|`), ar result ashlo `-42,000` (negative users!) ba 3x off.
- **Root Cause:** HLL er 0.81% standard error 10M er upor `+/- 81,000` noise toiri kore. Jokhon apni `|A| + |B| - |A union B|` biyog koren, tokhon ei 81k noise 200k er choto intersection ke completely drown kore dey.
- **Fix:** Duita set er intersection lagle HLL inclusion-exclusion use korben na. Instead, **Theta Sketch** (Apache DataSketches) ba **MinHash / KMV sketch** use korun jegulo intersection support kore, othoba integer user IDs er jonno exact **Roaring Bitmap** use korun.

### Pitfall 4: Cuckoo Filter Insertion Failure & Multiset Overflow
- **Symptom:** Production auth revocation service e 92% memory usage e thaka obosthay `CF.ADD` hothat `ERR Filter is full` throw korte shuru korlo, ebong ekta duplicate token 9 bar insert howay crash korlo.
- **Root Cause:** Cuckoo filter e kono key maximum `2 * b` (bucket size 4 hole max 8) bar duplicate insert kora jay — tar beshi hole duita candidate bucket full hoye 500-kick loop exhaust hoye jay. Charao load factor 95% er kache gele random kick chain fail hote pare.
- **Fix:** Duplicate insert thakate `CF.ADDNX` (add-if-not-exists) use korun, capacity 80% cross korlei proactive scaling trigger korun, ebong insertion fail hole fallback chain (scalable Cuckoo filter) ba secondary filter e route korun.

### Pitfall 5: Non-Deterministic Hash Seeds Breaking Distributed Merges
- **Symptom:** 12-ta Kubernetes pod nijeder local Bloom filter ar CMS calculate kore central aggregator e merge korlo, kintu merged sketch er false positive rate 80% ar frequency counts completely garbage.
- **Root Cause:** Pod-gulo language default hash (`hash/maphash` in Go, built-in `hash()` in Python 3 with `PYTHONHASHSEED=random`, ba Rust default `RandomState`) use korechilo. Prottek pod alada random seed generate koray same key alada bit/column e map hoyeche, tai `OR`/`SUM` merge korle pura sketch corrupt hoye geche.
- **Fix:** Distributed mergeable sketches e **always deterministic hash functions with pinned constant seeds** (MurmurHash3, xxHash64, FNV-1a, ba SipHash with shared static key) use korun ebong sketch serialization header e `(version, hash_algo, seed, m, k)` metadata include kore merge time e validate korun.

### 1-Minute Cheat Sheet

- **Core Trade-off:** Exactness chere controllable error (0.1%–1%) nile memory gigabyte theke kilobyte/megabyte e name ebong latency deterministic `O(1)` hoy.
- **Bloom Filter Rule:** Zero false negatives, possible false positives, no deletion. Sizing: **~10 bits/item** for 1% FPR (`k = 7`), **~14.4 bits/item** for 0.1% FPR (`k = 10`).
- **Deletion Needed?** Use **Cuckoo Filter** (not Counting Bloom) when FPR `< 3%` — better space efficiency than Bloom, supports `DEL`, only 2 bucket lookups, max ~95.5% load factor.
- **Frequency Estimation:** Use **Count-Min Sketch** (`w = ceil(e/eps)`, `d = ceil(ln(1/delta))`). Error is **overestimate-only** (`<= true + eps * N`). Rotate sketches by time window so `N` stays bounded.
- **Conservative Update:** CMS e shudhu minimum-value counters update korle overestimation 2x–10x kome, kintu arbitrary deletes ar exact linear shard merges bondho hoy.
- **Distinct Count (Cardinality):** Use **HyperLogLog** — Redis default `p = 14` (`16,384` registers) takes **12 KB fixed** for up to `2^64` items with **0.81% std error**. Halving error costs **4x memory**.
- **HLL Mergeability vs Intersection:** `PFMERGE` (element-wise `max`) is a lossless CRDT union; never use inclusion-exclusion on HLL for small intersections — use Theta Sketch or Roaring Bitmaps instead.
- **Real-Time Top-K:** CMS alone cannot list top keys. Pair CMS with a Min-Heap, use **Space-Saving**, or deploy **HeavyKeeper** (exponential decay `b^(-C)` protects elephant flows from mouse-flow churn).
- **Near-Duplicate Similarity:** Convert docs to `k`-shingles, compress via **MinHash** (`Pr[match] = Jaccard`), then index with **LSH Banding** (`b` bands x `r` rows, threshold `t ~= (1/b)^(1/r)`) to avoid `O(N^2)` comparisons.
- **Distributed Invariant:** Never use per-process randomized hash seeds across shards; pin deterministic hash algorithms and validate `(dimensions, hash, seed)` before merging sketches.
