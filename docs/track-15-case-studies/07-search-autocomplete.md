---
title: "Design Search Autocomplete (Typeahead)"
description: "End-to-end design of a low-latency search autocomplete system with top-K Trie caching, streaming data pipelines, sharding, debouncing, and edge caching."
---

# Design Search Autocomplete (Typeahead)

> User jokhon search box e ekta letter type kore, tokhon 50 millisecond er moddhe relevant top 5–10 ta query suggestion dekhate hoy — ei module e amra Google ba Amazon er moto billion-scale Search Autocomplete system end-to-end design kora shikhbo.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) · [CDN and Edge](/track-02-networking/08-cdn-and-edge)

## 1. Core Intuition & Problem Statement

Apni jokhon Google, YouTube, ba Amazon e giye `"sys"` type koren, sathe sathe niche `"system design"`, `"system design interview"`, `"system restore"` er moto suggestion list chole ashe. Eke **Search Autocomplete** ba **Typeahead** system bole. Dekhte simple mone holeo, etar pichone ekta extreme engineering challenge ache: normal search er cheye autocomplete e **5x theke 10x beshi QPS** (Queries Per Second) ashe, karon user ekta 10-character er query type korle prottek keystroke e request pathay.

Etar core intuition holo **read path ar write path ke completely decouple kora**. User er keystroke read path e kono database query ba disk I/O korte parbe na — shob kichu RAM e thakte hobe, ar shekhane **Trie (Prefix Tree) with pre-computed Top-K caching** holo hero data structure. Onno dike, user ra ki search korche sheta real-time e count kore Trie update kora holo write path, ja asynchronous streaming pipeline diye chole.

### Functional Requirements

1. **Prefix Matching (Top-K Suggestions):** User kono prefix type korle (e.g., `"sys"`), system oi prefix diye shuru howa top `K` (usually `K = 5` ba `10`) popular query return korbe.
2. **Popularity & Freshness Ranking:** Suggestion gulo shudhu alphabetical order e na, borong search frequency, recency (trending queries), ar basic personalization/geo-location onujayi rank hobe.
3. **Spelling Tolerance & Multi-word Support:** Minor typo (e.g., `"sytem"`) handle kora ar space-separated multi-word prefix (e.g., `"system des"`) match kora.
4. **Content Filtering:** Offensive, adult, ba banned query gulo suggestion list theke exclude kora.

### Non-Functional Requirements

1. **Ultra-Low Latency:** End-to-end p99 latency `< 100 ms` (server-side processing `< 15–20 ms`), jate typing experience silky-smooth thake.
2. **High Availability:** Read path `99.99%` available thakte hobe. Jodio autocomplete down hole main search kaj korbe, tobuo UX khub kharap hoy.
3. **Eventual Consistency:** Notun kono trending topic (e.g., breaking news ba cricket match score) Trie te reflect hote `5–15 minutes` (or near-real-time `1 minute`) delay holeo cholbe — strong consistency lagbe na.
4. **High Throughput:** Billion-scale daily active users handle korar moto horizontal scalability.

### Out-of-Scope

- Full-text document indexing ebong search result ranking (sheta [Search Engines (Elasticsearch)](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) er kaj).
- Deep ML-based personalized query rewriting per user session.
- Voice-to-text ba image-based search suggestion.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er standard formula use kore scale hisab kori. Dhori amader system e **100 million Daily Active Users (DAU)** ache.

- **Queries Per Second (QPS):**
  - Prottek user dine average `10` ta search kore.
  - Prottek search query te average `4` ta word (approx `20` characters) thake.
  - Client-side debouncing (200 ms) ar minimum 2-character threshold er karone prottek search e average `5` ta autocomplete API call jay (prottek keystroke e noy).
  - Daily autocomplete requests = `100M * 10 * 5 = 5 billion requests/day`.
  - Average QPS = `5 * 10^9 / 86,400 ≈ 58,000 QPS`.
  - **Peak QPS** (assuming 3x peak-to-average ratio) = `58,000 * 3 ≈ 175,000 QPS`.
  - Debouncing na thakle (prottek character e call gele) eta `700,000+ QPS` hoto!

- **Storage Estimation (Trie + Frequency Table):**
  - Dhori daily unique search queries `100 million`, ar active vocabulary (ja frequency threshold cross kore) holo `50 million` unique phrases.
  - Average phrase length = `20 bytes`.
  - Raw phrase storage = `50M * 20 bytes = 1 GB`.
  - Trie node overhead (pointers, frequency integer, pre-computed Top-10 list of phrase IDs/strings per node): prottek phrase average `15` ta unique prefix node create korle `750M` nodes toiri hote pare, kintu prefix sharing er karone realistic node count `~200 million`.
  - Prottek node e Top-10 list (pointers/integers + scores) rakhle average `~200 bytes` per node lage.
  - Total Trie RAM footprint = `200M * 200 bytes = 40 GB`.
  - Mane ekta single machine e 40 GB RAM e rakha possible holeo, `175,000 QPS` ar high availability er jonno amader Trie ke **shard ar replicate** korte hobe.

- **Bandwidth Estimation:**
  - Request size: `~100 bytes` (URL + query param + headers).
  - Response size: Top 10 suggestions (`~250 bytes` compressed JSON).
  - Peak egress bandwidth = `175,000 * 250 bytes ≈ 44 MB/s` (`~350 Mbps`), ja CDN ar edge caching chara origin server er jonno easily manageable, ar CDN er por origin bandwidth aro `70%` kome jabe.

## 2. Architecture & Visual Diagram

Search Autocomplete architecture duita alada plane e bhag kora: **Read Path (Query Service)** ja milliseconds e answer dey, ebong **Write Path (Data Collection & Trie Builder)** ja asynchronous bhabe search logs collect kore ranking update kore.

```mermaid
flowchart TD
    Client["Client Browser / Mobile App (Debouncer + Local Cache)"]
    CDN["CDN / Edge Cache (Cloudflare / CloudFront)"]
    LB["Load Balancer (L7)"]
    QuerySvc["Autocomplete Query Service (Stateless)"]
    TrieCluster["Sharded Trie Cluster (In-Memory Read Replicas)"]
    SearchSvc["Main Search Service"]
    Kafka["Event Bus (Kafka)"]
    StreamProc["Stream Processor (Flink / Spark Streaming)"]
    AggStore["Aggregated Frequency DB (Cassandra / Redis)"]
    TrieBuilder["Trie Builder & Ranker (Batch / Micro-batch)"]
    ObjStore["Object Storage (S3 Trie Snapshots)"]
    ZK["ZooKeeper / etcd (Shard Routing Map)"]

    Client -->|"1. GET /suggest?q=sys"| CDN
    CDN -->|"Cache Miss"| LB
    LB --> QuerySvc
    QuerySvc -->|"Lookup prefix"| TrieCluster
    QuerySvc -.->|"Watch shard map"| ZK

    Client -->|"2. User submits search"| SearchSvc
    SearchSvc -->|"Log query event"| Kafka
    Kafka --> StreamProc
    StreamProc -->|"Time-decayed counts"| AggStore
    AggStore -->|"Build & prune Top-K"| TrieBuilder
    TrieBuilder -->|"Upload snapshot"| ObjStore
    ObjStore -->|"Blue-green hot swap"| TrieCluster
```

### Primary Request Flow (Sequence Diagram)

Nicher `sequenceDiagram` e dekha jacche user jokhon `"sys"` type kore tokhon client debouncing, local cache, CDN, ar sharded Trie server kivabe ekshathe kaj kore:

```mermaid
sequenceDiagram
    participant U as User
    participant C as Client Debouncer & Cache
    participant E as CDN Edge
    participant Q as Query Service
    participant T as Trie Shard (RAM)

    U->>C: Types "s"
    Note over C: Below min length (2 chars) - skip API call
    U->>C: Types "sy" (within 80ms)
    Note over C: Debounce timer (200ms) resets
    U->>C: Types "sys" and pauses 200ms
    C->>C: Check browser local cache for "sys"
    alt Local cache hit
        C-->>U: Render cached suggestions (< 1ms)
    else Local cache miss
        C->>E: GET /v1/suggest?q=sys
        alt CDN Edge hit
            E-->>C: 200 OK + Top-10 JSON (Cache-Control max-age=3600)
            C-->>U: Render suggestions (~15ms)
        else CDN Edge miss
            E->>Q: Forward request
            Q->>Q: Hash/Route prefix "sy" to Shard 3
            Q->>T: GetTopK("sys")
            T-->>Q: Return pre-computed Top-10 list (< 2ms)
            Q-->>E: 200 OK + Cache headers
            E-->>C: Cache & return response
            C-->>U: Store in local cache & render (< 50ms)
        end
    end
```

### Architecture Walkthrough

1. **Client Layer:** User prottek keystroke korle browser direct network call dey na. Ekta **200ms debouncer** ar **in-memory LRU browser cache** repeat prefix gulo (e.g., backspace diye `"syst"` theke `"sys"` e phire asha) instant serve kore.
2. **Edge & Gateway Layer:** Short, high-frequency prefixes (jemon `"a"`, `"am"`, `"sys"`) [CDN and Edge](/track-02-networking/08-cdn-and-edge) layer ei cache hoye jay. Eti origin load `60%–80%` komiye dey.
3. **Query Service & Sharded Trie Cluster:** Cache miss hole request L7 [Load Balancing](/track-02-networking/06-load-balancing) diye stateless Query Service e ashe. Query Service [ZooKeeper / etcd](/track-09-distributed-systems/06-leader-election-distributed-locks) theke shard routing map dekhe correct **In-Memory Trie Shard** theke `O(L)` time e (ekhane `L` = prefix length) pre-computed Top-K list niye ashe.
4. **Async Data Collection & Trie Rebuild:** User jokhon actually search submit kore, tokhon shei query event [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) te push hoy. Stream processor (Flink) aggregation ar time-decay apply kore, ar Trie Builder periodic snapshots toiri kore [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) te rakhe. Trie shards zero-downtime hot-swap er madhyome notun snapshot load kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Trie with Top-K Caching

Normal Trie te kono prefix `"sys"` khuje ber korar por, tar niche thaka shob child subtree traverse kore sobcheye beshi frequency-wala 10 ta word ber korte hoy. Jodi `"a"` er niche `5 million` words thake, tahole prottek bar `"a"` type korle `5M` nodes traverse korte `100+ ms` lege jabe — ja completely unacceptable.

Etar solution holo **Pre-computed Top-K Caching at Every Trie Node**:

1. Prottek Trie node er moddhe shudhu `children` map ar `isEndOfWord` flag thakbe na, borong ekta `topK` array o thakbe (e.g., max `10` ta `{query, score}` pair).
2. Jokhon Trie build kora hoy, tokhon bottom-up ba insertion time e prottek ancestor node er `topK` list update hoye jay.
3. Query time e jokhon user `"sys"` pathay:
   - Server root theke `'s'` -> `'y'` -> `'s'` (matro 3 step!) traverse kore.
   - Oi node e pouchhei direct `node.topK` return kore dey.
   - **Time Complexity:** `O(L)` where `L` is prefix length (typically `L <= 20`). Subtree traversal `O(1)`!

**Memory Optimization (Compressed Trie / Radix Tree):**
Plain Trie te `"system_design"` er moto long word er jonno jodi kono branching na thake, tobuo `13` ta alada node toiri hoy. **Radix Tree (Compressed Trie)** use korle single-child chain gulo ekta node e merge hoye jay (e.g., `"s"` -> `"ystem_design"`), jate memory footprint `40%–60%` kome jay. Echaro `topK` te puro string copy na kore `uint32` query IDs rakhle ar query strings ekta flat string arena te rakhle RAM aro bache.

### 3.2 Client Debouncing & Browser Caching

Network call bachanor prothom line of defense holo client itself:

1. **Debouncing (`150ms–250ms`):** User fast type korle (e.g., `60 WPM` = 5 chars/sec), prottek keystroke e 200ms er moddhe arekta keystroke ashe. Debouncer ager timer cancel kore notun timer set kore. Tai `"system"` type korte 6 ta request er bodole 1–2 ta request jay.
2. **Minimum Query Length:** `1` character er prefix e suggestions khub generic hoy ar huge traffic generate kore. Tai onek system `minLength = 2` set kore (athoba 1-char suggestions app startup ei preload kore ney).
3. **In-Flight Request Cancellation (`AbortController`):** Jodi `"sys"` er request pathanor por network slow hoy ar user `"syst"` type kore fele, client ager `"sys"` HTTP request abort kore dey jate stale response ese UI flicker na kore (out-of-order response bug prevention).
4. **Client LRU Cache:** Session er moddhe user backspace press korle (e.g., `"syst"` -> `"sys"`), browser er local `Map` (TTL 5 minutes) theke instant result dekhano hoy.

### 3.3 CDN & HTTP Edge Caching

Autocomplete er response shob user er jonno (non-personalized tier e) almost identical. Tai [HTTP and Edge Caching](/track-07-caching/06-http-and-edge-caching) ekhane game-changer:

- **Zipf's Law Advantage:** Search queries follow Zipf's distribution — top `10%` prefixes (`"a"`, `"am"`, `"yo"`, `"we"`, `"fa"`) total traffic er `70%+` generate kore.
- **Cache-Control Headers:** Query Service response e `Cache-Control: public, max-age=3600, stale-while-revalidate=600` set kore.
- **Cache Key Normalization:** Edge e cache hit ratio baranor jonno query parameter normalize korte hoy — lowercase kora, leading/trailing whitespace trim kora, ar multiple spaces collapse kora (`"  Sys  Tem "` -> `"sys tem"`).
- **Geo-Aware Caching:** `Vary: CloudFront-Viewer-Country` ba region prefix (`/v1/suggest?region=BD&q=cri`) use korle local trending queries (e.g., Bangladesh e `"cricket"` vs US e `"crypto"`) edge ei alada cache hoy.

### 3.4 Data Collection Pipeline & Time-Decayed Ranking

User ki search korche sheta collect korar jonno synchronous database write kora jabe na. Amra [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) use kori:

1. **Event Ingestion:** User jokhon Search button press kore (ba ekta autocomplete suggestion click kore), Search Service Kafka topic `search-query-events` e `{query, user_id, region, timestamp}` event publish kore.
2. **Sampling at High Scale:** `100,000+` search QPS hole prottek event process korar dorkar nei. `10%` random sampling korleo statistical distribution (top-K rankings) almost exact thake, ar compute cost `90%` kome jay.
3. **Noise & Profanity Filtering:** Stream processor (Flink) invalid queries, bot traffic (rate-limited by IP/session), ar profanity/blocklist words drop kore.
4. **Ranking Formula (Frequency + Recency):**
   Shudhu all-time count rakhle purono viral query (e.g., `"world cup 2022"`) sara jibon top e thakbe. Tai **Exponential Time Decay** use kora hoy:

   $$\text{Score}(q, t) = \text{Score}(q, t_{\text{prev}}) \times e^{-\lambda (t - t_{\text{prev}})} + w_{\text{new}}$$

   Ekhane $\lambda$ decay constant (e.g., half-life = `7 days`), ar $w_{\text{new}}$ notun search er weight. Trending topic detect korte short-window velocity (last 1 hour count / 7-day average) add kora hoy, jate breaking news instant boost pay.

5. **Trie Rebuild & Hot-Swap (Zero Downtime):**
   Prottek `15 minutes` (or hourly) Trie Builder aggregated counts niye notun immutable Trie snapshot build kore, S3 te upload kore. Read nodes background e notun snapshot RAM e load kore, atomic pointer swap kore purono Trie garbage-collect kore dey. Ete read latency te kono spike ashe na!

### 3.5 Sharding the Trie

Jokhon Trie `40 GB` ba `100 GB` hoye jay, ba write throughput ekta node e fit hoy na, tokhon [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) lagbe.

1. **Naive Prefix Sharding (26 Shards by First Letter):**
   - `'a'` diye shuru shob query Shard 1 e, `'b'` Shard 2 te.
   - **Problem:** Massive **Hot Partition (Data Skew)**! `'s'`, `'c'`, `'p'` diye shuru howa English word onek beshi, ar `'x'`, `'z'`, `'q'` khub kom. Shard `'s'` overload hoye crash korbe jokhon Shard `'z'` idle thakbe.

2. **Dynamic Range-Based Sharding (Prefix Ranges):**
   - Traffic ar query distribution analyze kore prefix range bhag kora hoy: e.g., Shard 1: `["a" - "am"]`, Shard 2: `["an" - "az"]`, Shard 3: `["b" - "c"]`, Shard 4: `["x" - "z"]`.
   - Shard mapping table choto (`< 1 MB`), tai **ZooKeeper / etcd** te rakha hoy ar Query Service locally cache kore.
   - **Benefit:** Balanced RAM ar QPS per shard. Kono single range hot hole (e.g., `"covid"` ba `"cricket"`), shetake split kore `["cra" - "crh"]` ar `["cri" - "crz"]` te bhag kora jay.

3. **Consistent Hashing on Normalized Prefix (Alternative):**
   - Jodi shudhu `2-char` or `3-char` prefix hash kore [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) use kora hoy, tahole uniform distribution pawa jay, kintu prefix `"sy"` ar `"sys"` alada shard e jabe — jar mane prottek node e independent sub-trie thakbe ar duplication bar-be. Tai **Dynamic Range-Based Sharding + Read Replicas per Shard** industry standard.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 API Contract (HTTP + Cache Headers)

```http
GET /v1/suggest?q=sys&region=US&limit=8 HTTP/1.1
Host: api.example.com
Accept: application/json
Accept-Encoding: gzip, br

HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Cache-Control: public, max-age=3600, stale-while-revalidate=600
Vary: Accept-Encoding
X-Trie-Version: 2026-12-21T10:00:00Z
X-Shard-Id: shard-14

{
  "query": "sys",
  "suggestions": [
    { "text": "system design", "score": 98420 },
    { "text": "system design interview", "score": 76100 },
    { "text": "system restore windows 11", "score": 54320 },
    { "text": "system of a down", "score": 49100 }
  ],
  "tookMs": 3
}
```

**Banglish Explanation:** API ta stateless `GET` request ney jate CDN ar browser easily cache korte pare. `Cache-Control: public, max-age=3600, stale-while-revalidate=600` mane edge 1 hour cache korbe, ar expire howar por aro 10 minute purono cache serve kore background e refresh korbe — user kono latency spike feel korbe na.

### 4.2 In-Memory Trie with Top-K Caching (TypeScript)

Nicher TypeScript implementation e dekha jacche kivabe thread-safe (immutable snapshot style) Trie build kora hoy, prottek node e Top-K pre-compute kora hoy, ar `O(L)` time e prefix lookup kora hoy:

```typescript
export interface Suggestion {
  readonly text: string;
  readonly score: number;
}

class TrieNode {
  public readonly children: Map<string, TrieNode> = new Map();
  // Pre-computed top-K suggestions rooted at this prefix, sorted descending by score
  public topK: Suggestion[] = [];
}

export class AutocompleteTrie {
  private readonly root: TrieNode = new TrieNode();
  private readonly maxSuggestions: number;

  constructor(maxSuggestions = 10) {
    if (maxSuggestions <= 0 || maxSuggestions > 50) {
      throw new Error("maxSuggestions must be between 1 and 50");
    }
    this.maxSuggestions = maxSuggestions;
  }

  /**
   * Inserts or updates a query and propagates its score up the prefix path.
   * Time complexity: O(L * K log K) where L is query length and K is maxSuggestions.
   */
  public insert(rawQuery: string, score: number): void {
    const query = AutocompleteTrie.normalize(rawQuery);
    if (query.length === 0 || score <= 0) return;

    let current = this.root;
    for (const ch of query) {
      let nextNode = current.children.get(ch);
      if (!nextNode) {
        nextNode = new TrieNode();
        current.children.set(ch, nextNode);
      }
      current = nextNode;
      this.updateTopK(current, { text: query, score });
    }
  }

  /**
   * Returns pre-computed top-K suggestions for a given prefix in O(L) time.
   */
  public suggest(rawPrefix: string, limit = this.maxSuggestions): Suggestion[] {
    const prefix = AutocompleteTrie.normalize(rawPrefix);
    if (prefix.length === 0) return [];

    let current: TrieNode | undefined = this.root;
    for (const ch of prefix) {
      current = current.children.get(ch);
      if (!current) {
        return []; // Prefix not found
      }
    }

    const cappedLimit = Math.min(Math.max(limit, 1), this.maxSuggestions);
    return current.topK.slice(0, cappedLimit);
  }

  private updateTopK(node: TrieNode, candidate: Suggestion): void {
    const existingIdx = node.topK.findIndex((item) => item.text === candidate.text);
    if (existingIdx !== -1) {
      // Update score in place if query already exists in top-K
      node.topK[existingIdx] = candidate;
    } else {
      node.topK.push(candidate);
    }

    // Keep sorted descending by score and trim to K
    node.topK.sort((a, b) => b.score - a.score);
    if (node.topK.length > this.maxSuggestions) {
      node.topK.length = this.maxSuggestions;
    }
  }

  public static normalize(input: string): string {
    return input.trim().toLowerCase().replace(/\s+/g, " ");
  }
}
```

**Banglish Explanation:** Ekhane `insert()` korar shomoy prottek character node e `updateTopK()` call hoy, jar fole `"system design"` insert korle `'s'`, `'sy'`, `'sys'` shob node ei tar rank update hoye jay. Read path e `suggest()` kono sorting ba DFS traversal kore na — shudhu `prefix.length` step walk kore `current.topK.slice()` return kore, ja sub-millisecond e execute hoy.

### 4.3 Aggregated Query Frequency Schema (PostgreSQL / Cassandra Style)

Stream processor theke aggregated counts store korar jonno amra ekta partitioned table use kori, ja theke Trie Builder periodic snapshot toiri kore:

```sql
-- PostgreSQL 16 schema for regional query frequency aggregation
-- Partitioned by region for fast regional Trie snapshot generation
CREATE TABLE query_frequencies (
    region          VARCHAR(8) NOT NULL,
    normalized_text VARCHAR(128) NOT NULL,
    decayed_score   DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    hourly_hits     BIGINT NOT NULL DEFAULT 0,
    is_blocked      BOOLEAN NOT NULL DEFAULT FALSE,
    last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (region, normalized_text)
) PARTITION BY LIST (region);

-- Regional partitions (example for US and Global)
CREATE TABLE query_frequencies_us PARTITION OF query_frequencies FOR VALUES IN ('US');
CREATE TABLE query_frequencies_global PARTITION OF query_frequencies FOR VALUES IN ('GLOBAL');

-- Partial covering index for Trie Builder: skip blocked and low-score tail queries
CREATE INDEX idx_trie_build_candidates
    ON query_frequencies (region, decayed_score DESC)
    INCLUDE (normalized_text)
    WHERE is_blocked = FALSE AND decayed_score >= 10.0;
```

**Banglish Explanation:** `PARTITION BY LIST (region)` use koray US ba onno kono region er Trie build korar shomoy shudhu oi partition scan hoy. `idx_trie_build_candidates` ekta partial covering index — er mane `is_blocked = TRUE` (banned words) ba `decayed_score < 10.0` (long-tail typo/one-off queries) index ei dhuke na, jar fole Trie Builder index-only scan kore fast snapshot build korte pare.

### 4.4 Client-Side Debouncer with `AbortController` (TypeScript)

```typescript
export function createAutocompleteClient(endpoint: string, debounceMs = 200) {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  const localCache = new Map<string, { data: Suggestion[]; expiresAt: number }>();

  return function fetchSuggestions(
    rawInput: string,
    onResult: (suggestions: Suggestion[]) => void
  ): void {
    const query = rawInput.trim().toLowerCase();
    if (query.length < 2) {
      onResult([]);
      return;
    }

    // 1. Serve immediately from browser cache if fresh
    const cached = localCache.get(query);
    if (cached && cached.expiresAt > Date.now()) {
      onResult(cached.data);
      return;
    }

    // 2. Reset debounce timer on every keystroke
    if (timerId) clearTimeout(timerId);

    timerId = setTimeout(async () => {
      // 3. Cancel any previous in-flight HTTP request to prevent stale UI updates
      if (activeController) activeController.abort();
      activeController = new AbortController();

      try {
        const url = `${endpoint}?q=${encodeURIComponent(query)}&limit=8`;
        const res = await fetch(url, { signal: activeController.signal });
        if (!res.ok) return;

        const payload = (await res.json()) as { suggestions: Suggestion[] };
        localCache.set(query, {
          data: payload.suggestions,
          expiresAt: Date.now() + 5 * 60_000, // 5 min TTL
        });
        onResult(payload.suggestions);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          // Degrade silently: autocomplete failure must never break the search box
          onResult([]);
        }
      }
    }, debounceMs);
  };
}
```

**Banglish Explanation:** Ei client utility te 3 ta critical guard ache: minimum 2-char check, `localCache` hit check, ar `AbortController` diye purono slow HTTP request cancel kora. Error holeo UI crash kore na — gracefully empty list dekhay.

## 5. System Designer's Trade-offs

Autocomplete system design e prottek layer ei latency, memory cost, ar freshness er moddhe trade-off korte hoy.

| Design Choice | Option A | Option B | Pros (Chosen Approach) | Cons | Alternatives |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Core Data Structure** | In-Memory Trie + Top-K Cache | PostgreSQL `LIKE 'sys%'` / Elasticsearch | `O(L)` sub-millisecond read; zero disk I/O | High RAM cost; periodic rebuild needed | Redis Sorted Sets (`ZRANGEBYLEX`), FST (Finite State Transducer) |
| **Sharding Strategy** | Dynamic Range-Based Sharding | First-Letter Hash (`a-z`) | Prevents hot-shard skew (`s`, `c` vs `x`, `z`) | Needs ZooKeeper/etcd routing map & rebalancing | Consistent hashing on 2-char prefix |
| **Trie Update Model** | Batch / Micro-batch Snapshot Swap | Real-Time In-Place Trie Mutation | Lock-free reads; zero read-write contention | `5–15 min` staleness for brand-new trends | Hybrid: Batch Trie + small Redis trending overlay |
| **Client Request Control** | `200ms` Debounce + Local Cache | Send on every keystroke | Cuts QPS by `70%–80%`; saves mobile battery | Slight `200ms` perceived delay on fast typing | Adaptive debounce (`100ms` desktop, `250ms` mobile) |

### Explicit Decision Matrix

- **When to use In-Memory Trie + Top-K:** Jokhon prefix-based autocomplete `10,000+ QPS` ar `< 20 ms` server p99 latency lage (e.g., Google, Amazon, YouTube).
- **When NOT to use In-Memory Trie:** Jodi apnar total dataset `< 500,000` queries hoy ar QPS `< 500` hoy — shekhane ekta simple Redis `ZSET` ba Elasticsearch `completion` suggester use korai KISS principle onujayi best; custom sharded Trie over-engineering hobe.
- **Pros:** Deterministic `O(L)` latency, lock-free reads via immutable snapshot swap, massive QPS absorption via CDN + debouncing.
- **Cons:** High RAM footprint (`~40 GB`+ per replica set), operational complexity of snapshot distribution ar range-shard rebalancing, ar `5–15 minute` update lag.
- **Alternatives:**
  - **Finite State Transducers (FST):** Lucene/Elasticsearch e use hoy; Trie er cheye `5x–10x` kom RAM ney kintu build korte slow ar update kora complex.
  - **Hybrid Trending Overlay:** Main Trie `15 min` e update hobe, kintu breaking news er jonno ekta choto real-time Redis cache query merge kora hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

1. **Hot Shard Skew on Popular Prefixes (e.g., `"a"`, `"how"`, `"weather"`):**
   - **Symptom:** Ekta specific Trie shard CPU `100%` hit kore ar p99 latency `500 ms` e chole jay, jokhon onno shard gulo `10%` CPU te thake.
   - **Root cause:** First-letter sharding ba unsplit range sharding use korle popular prefix shob ek shard e pore.
   - **Fix:** CDN edge caching e short prefixes (`1–3 chars`) `max-age=3600` diye absorb korun, ar hotspot range gulo split kore extra read replicas add korun.

2. **Out-of-Order Responses Causing UI Flicker:**
   - **Symptom:** User `"system"` type kore feleche, kintu screen e `"sys"` er suggestion dekhacche.
   - **Root cause:** Network jitter er karone `"sys"` er earlier HTTP request `"system"` er por eshe UI overwrite kore diyeche.
   - **Fix:** Client side e `AbortController` diye previous in-flight request cancel korun, ar response check korun jeno `response.query === currentInput` hoy.

3. **Garbage Collection (GC) Pause / Stop-the-World During Trie Swap:**
   - **Symptom:** Prottek 15 minute por por Trie shard e `2–5 second` latency spike hoy.
   - **Root cause:** 40 GB Trie ekshathe dereference korle JVM/Node/Go GC massive heap sweep shuru kore, athoba in-place mutation korle lock contention hoy.
   - **Fix:** Canary/blue-green node rotation use korun (load balancer theke node drain kore snapshot load korun, tarpor traffic back korun), athoba off-heap / Rust / C++ memory-mapped (`mmap`) Trie file use korun.

4. **Search Box Poisoning & Offensive Autocomplete Leaks:**
   - **Symptom:** Bot attack ba coordinated spam er karone abusive ba nonsensical query top-K suggestion e chole ashe.
   - **Root cause:** Raw Kafka search logs kono spam filter ba minimum unique-user threshold charai Trie te insert hoyeche.
   - **Fix:** Stream processor e **per-user/IP deduplication** (use [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures) like HyperLogLog for unique user count per query), profanity blocklist filter, ar sudden-spike anomaly quarantine add korun.

5. **10x Load Bottleneck — Origin Thundering Herd on Cache Expiry:**
   - **Symptom:** CDN cache TTL expire howar shathe shathe origin Trie cluster e `10x` traffic spike eshe cascade failure hoy.
   - **Root cause:** Popular prefixes er `max-age` ekshathe expire hoye shob edge POP origin e hit kore.
   - **Fix:** `stale-while-revalidate` header use korun, jittered TTL add korun, ar Query Service e [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) enable korun (overload hole `503` na diye empty/graceful fallback return korun).

### 1-Minute Cheat Sheet

- **Core Data Structure:** In-memory **Trie (or Compressed Radix Tree)** where every node caches its **pre-computed Top-K** list — read complexity is `O(L)` (prefix length), zero subtree traversal at query time.
- **Read vs Write Separation:** Read path is 100% in-memory and stateless; write path is async via **Kafka + Flink + S3 Snapshot**.
- **Client Optimization:** Always use **200ms debouncing**, `minLength = 2`, **browser LRU cache**, and **`AbortController`** to cut QPS by `70%–80%` and stop UI flicker.
- **Edge Caching:** Zipf's law means top `10%` prefixes serve `70%+` traffic — cache aggressively at **CDN edge** with `stale-while-revalidate`.
- **Sharding:** Never shard by first letter alone (`a-z` skews heavily); use **dynamic prefix range sharding** stored in ZooKeeper/etcd + read replicas.
- **Ranking:** Combine **historical frequency with exponential time decay** plus short-window velocity for trending queries.
- **Zero-Downtime Updates:** Build immutable Trie snapshots offline/in-batch, upload to S3, and **hot-swap** (or drain-and-reload) on read replicas.
- **Graceful Degradation:** Autocomplete is non-critical — if latency exceeds SLO (`> 100ms`), shed load and return empty suggestions instead of blocking the main search bar.
