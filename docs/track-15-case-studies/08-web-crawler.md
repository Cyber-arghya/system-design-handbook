---
title: "Design a Web Crawler"
description: "End-to-end distributed web crawler design covering URL frontier, politeness, DNS caching, Bloom filter dedup, and freshness."
---

# Design a Web Crawler

> Internet er billion-billion web pages ke politely, fast ar duplicate chara fetch kore search engine ba AI training index bananor distributed architecture.

**Prerequisites:** [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) · [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) · [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures) · [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)

## 1. Core Intuition & Problem Statement

Ekta search engine (Google, Bing) ba LLM pre-training pipeline (Common Crawl) chalate hole prothom kaj holo puro web theke pages download kora. Simple ekta `curl` loop die 100 ta page download kora jay, kintu jokhon target hoy **1 billion pages per month**, tokhon naive script crash kore, target website-er server down kore dey (accidental DDoS), ar same page bar-bar download kore bandwidth nosto kore.

Real-world analogy bhabun: apni ekta library catalog banachen jekhane protidin notun boi ashe, purano boi update hoy, ar ekta librarian ekshathe ekta shelf theke shob boi tene nile baki reader-ra birokto hobe. Tai apnake ekta queue maintain korte hobe, prottek publisher-er rule (`robots.txt`) mante hobe, ar kon boi age pora hoye geche sheta check kore skip korte hobe.

### Functional & Non-Functional Requirements

**Functional Requirements:**
- **Seed & Discover:** Seed URLs theke shuru kore HTML parse kore notun links extract kora ebong crawl graph expand kora.
- **Politeness & Compliance:** Prottek domain-er `robots.txt` ebong `Crawl-delay` directive mene chola, jate kono origin server overwhelm na hoy.
- **Deduplication:** URL-level ebong content-level duplicate (exact ebong near-duplicate) detect kore skip kora.
- **Freshness (Recrawl):** Frequently change howa pages (news, stock prices) age recrawl kora, ar static pages (archives) kom frequency-te check kora.
- **Extensible Storage:** Raw HTML, extracted text, ebong metadata downstream indexing pipeline-er jonno store kora.

**Non-Functional Requirements:**
- **Scale & Throughput:** Monthly 1 billion pages crawl kora (~400 pages/sec average, ~1,200 pages/sec peak).
- **Politeness Guarantee:** Ekta single host-e concurrent connections 1-2 tar beshi na, ebong consecutive requests-er majhe minimum delay (e.g., 1-5 seconds) maintain kora.
- **Fault Tolerance & Extensibility:** Worker crash korle state lose na howa; future-e PDF ba image parser plug-in kora jawa.
- **Robustness:** Spider traps (infinite URL loops like calendar pages), malformed HTML, ebong slow/hanging servers handle kora.

**Out of Scope:**
- Full-text search indexing, inverted index building, ba PageRank ranking calculation (eta downstream Search Indexer-er kaj).
- JavaScript-heavy SPA rendering (headless browser farm alada specialized tier hishebe treat kora hoy, ekhane primary focus HTTP HTML crawling).

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) rules use kore capacity hisheb kori:

- **Monthly Crawl Volume:** 1 billion ($10^9$) pages per month.
- **Average QPS:** $10^9 / (30 \times 86,400) \approx 385 \text{ pages/sec} \approx 400 \text{ pages/sec}$.
- **Peak QPS (3x average):** $400 \times 3 = 1,200 \text{ pages/sec}$.
- **Average Page Size:** 500 KB (compressed HTML + headers ~100 KB, uncompressed ~500 KB).
- **Monthly Storage (Uncompressed):** $10^9 \times 500 \text{ KB} = 500 \text{ TB/month}$.
- **5-Year Storage:** $500 \text{ TB} \times 12 \times 5 = 30 \text{ PB}$ (object storage e.g. S3/GCS with Zstd compression use korle ~6-10 PB).
- **Network Bandwidth (Ingress):** $400 \text{ pages/sec} \times 500 \text{ KB} = 200 \text{ MB/sec} = 1.6 \text{ Gbps}$ average (~4.8 Gbps peak).
- **URL Frontier & Metadata:** Prottek URL average 100 bytes; 10 billion discovered URLs-er jonno $10^{10} \times 100 \text{ bytes} = 1 \text{ TB}$ metadata storage.
- **Bloom Filter Memory (10B URLs, 1% false positive rate):** $m \approx 9.6 \text{ bits/item} \rightarrow 10^{10} \times 9.6 \text{ bits} \approx 12 \text{ GB RAM}$.

## 2. Architecture & Visual Diagram

Distributed web crawler-er core philosophy holo **crawl scheduling (URL Frontier)** ke **fetching (Workers)** ebong **parsing/dedup** theke decouple kora. Niche high-level architecture ebong primary crawl flow dewa holo:

```mermaid
flowchart TB
    Seeds["Seed URLs / Recrawl Scheduler"] --> Frontier["URL Frontier (Front + Back Queues)"]
    Frontier -->|"Polite Dispatch"| Workers["Distributed Fetcher Workers"]
    Workers <-->|"Resolve Host"| DNSCache["Local + Distributed DNS Cache"]
    Workers <-->|"Check Rules"| RobotsCache["robots.txt Cache (Redis)"]
    Workers -->|"HTTP GET"| Web["Target Web Servers"]
    Workers -->|"Raw HTML"| ObjStore["Object Storage (S3 / GCS)"]
    Workers -->|"Content Stream"| Parser["HTML Parser & Link Extractor"]
    Parser --> ContentDedup["Content Dedup (SHA-256 / SimHash)"]
    ContentDedup -->|"Unique Links"| URLNorm["URL Normalizer & Filter"]
    URLNorm --> URLDedup["URL Dedup (Bloom Filter + RocksDB)"]
    URLDedup -->|"New URLs"| Frontier
```

**Architecture Walkthrough:**
1. **URL Frontier** host-wise politeness ebong priority manage kore. Worker-ra directly random URL pull kore na; Frontier guarantee dey je ekta domain-e ekshathe multiple workers hit korbe na.
2. **Fetcher Workers** stateless async workers (Go/Rust/Node.js) jara **DNS Cache** ar **robots.txt Cache** check kore target server theke HTML fetch kore.
3. **Storage & Dedup Pipeline:** Raw content [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)-te save hoy, ar **Content Dedup** check kore page-ta age dekha geche kina. Notun extract kora links **URL Normalizer** diye clean hoye **URL Dedup** (Bloom Filter + persistent KV) pass kore abar Frontier-e dhuke.

### Primary Crawl Request Flow

```mermaid
sequenceDiagram
    participant F as URL Frontier
    participant W as Fetcher Worker
    participant R as Robots Cache
    participant D as DNS Cache
    participant S as Target Server
    participant P as Parser and Dedup

    F->>W: Lease URL with host token
    W->>R: Check robots.txt for host
    alt robots.txt cache miss
        W->>S: GET /robots.txt
        S-->>W: 200 OK rules and Crawl-delay
        W->>R: Store rules with 24h TTL
    end
    W->>D: Resolve hostname to IP
    alt DNS cache miss
        D-->>W: Query async DNS resolver and cache IP
    end
    W->>S: HTTP GET target path with timeout
    S-->>W: 200 OK HTML body
    W->>P: Emit HTML and metadata
    P->>P: Compute SimHash and check Bloom Filter
    P-->>F: Enqueue unseen normalized URLs
```

**Sequence Walkthrough:**
Prottek fetch cycle-e worker age `robots.txt` ebong `DNS` cache check kore jate external network call minimize hoy. Server response ashar por content hash (SimHash/SHA-256) compute hoy ebong shudhu unseen, valid URLs abar Frontier-e back-pressure safe vabe enqueue hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 URL Frontier (Priority + Politeness Engine)

URL Frontier holo crawler-er brain. Shudhu ekta simple FIFO queue (e.g., standard RabbitMQ) use korle duita boro problem hoy:
1. **No Politeness:** Ekta popular domain (like `en.wikipedia.org`) theke 50,000 link extract hole queue-er shamne shob Wikipedia URL chole ashbe, ar 100 ta worker ekshathe Wikipedia-te DDoS kore dibe.
2. **No Priority:** High-value news page ar random forum signature page same priority pabe.

Tai production crawler (Mercator / Google-style) **Two-Level Queue Architecture** use kore:

1. **Front Queues (Priority Tier):**
   - $K$ ta priority queue ($P_1 \dots P_K$) thake. Prioritizer module URL-er PageRank, update frequency, ba domain authority dekhe take $P_1$ (high) theke $P_K$ (low) queue-te rakhe.
   - Ekta biased selector high-priority queue theke beshi frequently URL pick kore, kintu low-priority queue-o starve hoy na.

2. **Back Queues (Politeness Tier):**
   - Prottek active host (`example.com`) er jonno ekta dedicated **Back Queue** ($B_1 \dots B_M$) thake, ar ekta **Host-to-Queue Mapping Table** thake.
   - Ekta **Min-Heap (Priority Queue by `next_fetch_time`)** shob Back Queue-er head track kore.
   - Jokhon ekta worker free hoy, se Min-Heap theke emon ekta Back Queue pop kore jar `next_fetch_time <= now()`.
   - Fetch shesh hole, worker oi host-er `Crawl-delay` (or adaptive RTT $\times 10$ rule) add kore notun `next_fetch_time = now() + delay` set kore heap-e push kore.

**Scaling the Frontier:**
Single machine-e 10B URLs memory-te rakha impossible. Tai host-er domain name hash kore ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) Frontier ke $N$ ta shard-e bhag kora hoy. Prottek Frontier shard tar nijossho subset of domains-er politeness state memory/RocksDB-te maintain kore, fole ekta domain-er shob URL always same shard-e thake.

### 3.2 Politeness & `robots.txt` Compliance

Internet-e polite crawler howar 3 ta strict rule ache:
1. **`robots.txt` Parsing:** Kono host-er path fetch korar age `https://<host>/robots.txt` fetch kore parse korte hobe. `User-agent: *` ba crawler-er nijossho `User-agent` (e.g., `MyBot/1.0`) er `Disallow`, `Allow`, ebong `Crawl-delay` rules cache korte hobe (Redis-e 24-hour TTL diye).
2. **Adaptive Rate Limiting:** Jodi `robots.txt`-te `Crawl-delay` na thake, tobe server-er response latency dekhe delay set korun. Example: server jodi response dite `200ms` ney, tobe next request `10 * 200ms = 2 seconds` por pathan. Server `429 Too Many Requests` ba `503 Service Unavailable` dile exponential backoff (`2x`, `4x`, `8x`) apply korun.
3. **Max Concurrent Connections per Host:** Ekta IP ba hostname-e ekshathe maximum 1 ta (ba strictly bounded 2 ta) active TCP connection rakha, jate origin server-er worker pool exhaust na hoy.

### 3.3 DNS Caching & Resolution Bottleneck

Prottek HTTP request-er age DNS lookup korte hoy. [DNS Deep Dive](/track-02-networking/03-dns-deep-dive)-e amra dekhechi standard OS `getaddrinfo()` synchronous ebong blocking — eta crawler-er thread pool lock kore dey.

**Production DNS Strategy:**
- **Dedicated Local DNS Cache:** Prottek worker node-e ekta local in-memory DNS cache (with TTL respect + stale-while-revalidate) thake, backed by cluster-wide caching resolvers (e.g., Unbound / CoreDNS).
- **Async Non-Blocking Resolution:** Go-er pure-Go DNS resolver ba C-ares (`libcares`) use kore non-blocking UDP/TCP DNS queries chalano hoy.
- **Prefetching:** URL Frontier jokhon kono URL dispatch korar jonno ready kore, tar 1-2 second age background-e DNS resolve kore cache warm kore rakha jay.
- **DNS Cache Hit Rate:** Jehetu millions of URLs relatively kom shongkhok (tens of millions) domains-e thake, ekta properly sized DNS cache easily **95%+ hit rate** dey.

### 3.4 Deduplication: Bloom Filters & Content Hashing

Web-e ~30% content duplicate ba near-duplicate (mirrors, trailing slashes, UTM tracking params, session IDs). Duita layer-e dedup korte hoy:

1. **URL Normalization & URL Dedup:**
   - Prothome URL normalize korun: scheme/host lowercase kora, default port (`:80`, `:443`) remove kora, fragment (`#section`) bad dewa, query params sort kora, tracking params (`utm_source`, `fbclid`) strip kora.
   - Tarpor **Bloom Filter** ([Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)) check korun. Bloom filter-e `false` mane 100% unseen URL. `true` mane *probably* seen — tokhon false positive avoid korte **RocksDB / Cassandra** ([Wide-Column Stores](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)) te exact URL hash lookup korun.
   - 10B URLs-er jonno 1% false positive rate-e Bloom filter matro ~12 GB RAM ney, ja sharding kore easily RAM-e rakha jay.

2. **Content Dedup (Exact + Near-Duplicate):**
   - **Exact Dedup:** Downloaded body-er `SHA-256` hash compute kore content-hash store-e check korun. Match korle body store korben na, shudhu metadata pointer update korun.
   - **Near-Duplicate (SimHash / MinHash):** Same article-e shudhu timestamp ba ad banner change hole SHA-256 completely change hoye jay. Tai HTML boilerplate strip kore **64-bit SimHash** compute kora hoy. Duto document-er SimHash-er **Hamming distance <= 3 bits** hole tara near-duplicate — ekhane bitwise XOR + popcount diye microsecond-e detect kora jay.

### 3.5 Distributed Workers, Parsing & Spider Traps

- **Stateless Fetcher Workers:** Workers Kubernetes pods hishebe auto-scale hoy. Tara Frontier shard theke batch lease ney (e.g., 50 URLs from 50 different hosts). Connection pooling (`http.Transport` with `MaxIdleConnsPerHost: 2`, strict `DialTimeout: 5s`, `ResponseHeaderTimeout: 10s`, max body read limit `10 MB`) must enforce korte hobe jate infinite streaming response worker OOM na kore.
- **Spider Traps Defense:** Dynamic calendars (`/calendar/2099/12/31`), infinite query permutations (`?sort=asc&filter=a&filter=b...`), ba symbolic directory loops (`/a/b/a/b/a/b`) crawler ke trap kore. Defense rules:
  - Max URL length limit (e.g., 2,048 chars).
  - Max crawl depth per domain (e.g., depth <= 15).
  - Path segment repetition detector (same segment 3+ times repeat hole drop).
  - Per-domain daily URL quota.

### 3.6 Freshness & Recrawl Scheduling

Static crawl once-and-done hole index stale hoye jay. Freshness maintain korte **Recrawl Scheduler** lage:
- **Change Frequency Estimation:** Prottek URL-er metadata-te `last_crawled_at`, `content_hash`, ebong `change_count` rakha hoy.
- **Adaptive Recrawl Interval:**
  - Crawl korar por `new_hash == old_hash` hole `recrawl_interval = min(MAX_INTERVAL, current_interval * 1.5)` (e.g., up to 30 days).
  - `new_hash != old_hash` hole `recrawl_interval = max(MIN_INTERVAL, current_interval * 0.5)` (e.g., down to 15 minutes for breaking news).
- **Consistency Model:** URL Frontier-er lease state strong consistency chaye na — **at-least-once delivery** ([Delivery Semantics](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)) enough, karon worker crash korle lease expire hoye retry hobe, ar idempotent content-hash dedup duplicate storage prevent korbe.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 URL Frontier & Politeness Scheduler (Go)

Ei Go implementation-ta **Two-Level Politeness Queue** (Host-mapped queues + Min-Heap by `nextFetchTime`) ebong thread-safe lease dispatch dekhay:

```go
package frontier

import (
	"container/heap"
	"errors"
	"sync"
	"time"
)

const (
	DefaultCrawlDelay = 2 * time.Second
	MaxQueuePerHost   = 10000
)

var ErrNoReadyURL = errors.New("no host ready for polite fetch")

type CrawlTask struct {
	URL       string
	Host      string
	Priority  int
	Depth     int
	CreatedAt time.Time
}

type hostQueue struct {
	host          string
	tasks         []CrawlTask
	nextFetchTime time.Time
	crawlDelay    time.Duration
	index         int // heap index for O(log N) updates
}

// minHeap orders hostQueues by earliest nextFetchTime.
type minHeap []*hostQueue

func (h minHeap) Len() int           { return len(h) }
func (h minHeap) Less(i, j int) bool { return h[i].nextFetchTime.Before(h[j].nextFetchTime) }
func (h minHeap) Swap(i, j int) {
	h[i], h[j] = h[j], h[i]
	h[i].index, h[j].index = i, j
}
func (h *minHeap) Push(x any) {
	q := x.(*hostQueue)
	q.index = len(*h)
	*h = append(*h, q)
}
func (h *minHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	item.index = -1
	*h = old[:n-1]
	return item
}

type PolitenessFrontier struct {
	mu    sync.Mutex
	hosts map[string]*hostQueue
	heap  minHeap
}

func NewPolitenessFrontier() *PolitenessFrontier {
	f := &PolitenessFrontier{hosts: make(map[string]*hostQueue)}
	heap.Init(&f.heap)
	return f
}

// Enqueue adds a normalized URL to its host-specific back queue.
func (f *PolitenessFrontier) Enqueue(task CrawlTask, customDelay time.Duration) bool {
	f.mu.Lock()
	defer f.mu.Unlock()

	hq, exists := f.hosts[task.Host]
	if !exists {
		delay := customDelay
		if delay <= 0 {
			delay = DefaultCrawlDelay
		}
		hq = &hostQueue{
			host:          task.Host,
			nextFetchTime: time.Now(),
			crawlDelay:    delay,
		}
		f.hosts[task.Host] = hq
		heap.Push(&f.heap, hq)
	}
	if len(hq.tasks) >= MaxQueuePerHost {
		return false // backpressure: drop or spill to disk
	}
	hq.tasks = append(hq.tasks, task)
	return true
}

// NextReady pops a task only if its host politeness window has elapsed.
func (f *PolitenessFrontier) NextReady(now time.Time) (CrawlTask, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	if f.heap.Len() == 0 {
		return CrawlTask{}, ErrNoReadyURL
	}
	top := f.heap[0]
	if top.nextFetchTime.After(now) {
		return CrawlTask{}, ErrNoReadyURL
	}

	hq := heap.Pop(&f.heap).(*hostQueue)
	if len(hq.tasks) == 0 {
		delete(f.hosts, hq.host)
		return CrawlTask{}, ErrNoReadyURL
	}

	task := hq.tasks[0]
	hq.tasks = hq.tasks[1:]
	// Push host back with updated politeness timestamp if more tasks remain.
	if len(hq.tasks) > 0 {
		hq.nextFetchTime = now.Add(hq.crawlDelay)
		heap.Push(&f.heap, hq)
	} else {
		delete(f.hosts, hq.host)
	}
	return task, nil
}
```

**Explanation:** Ekhane `minHeap` prottek host-ke `nextFetchTime` onujayi sort kore rakhe. Jokhon worker `NextReady()` call kore, top host-er timer expire na hole `ErrNoReadyURL` return hoy — fole ekta single host-e kokhonoi rate limit break hoy na.

### 4.2 SimHash Near-Duplicate Detector & URL Normalizer (TypeScript)

URL normalize kora ar 64-bit SimHash compute kore Hamming distance check korar production-style TypeScript utility:

```ts
import { createHash } from "node:crypto";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "fbclid",
  "gclid",
]);

const MAX_HAMMING_DISTANCE = 3;

export function normalizeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = ""; // strip #fragments
    parsed.hostname = parsed.hostname.toLowerCase();

    // Remove default ports
    if (
      (parsed.protocol === "http:" && parsed.port === "80") ||
      (parsed.protocol === "https:" && parsed.port === "443")
    ) {
      parsed.port = "";
    }

    // Strip tracking params and sort remaining query keys deterministically
    const cleanParams = new URLSearchParams();
    const keys = Array.from(parsed.searchParams.keys()).sort();
    for (const key of keys) {
      if (!TRACKING_PARAMS.has(key.toLowerCase())) {
        for (const val of parsed.searchParams.getAll(key)) {
          cleanParams.append(key, val);
        }
      }
    }
    parsed.search = cleanParams.toString();
    return parsed.toString();
  } catch {
    return null;
  }
}

// Compute 64-bit SimHash from extracted plain text tokens.
export function computeSimHash(text: string): bigint {
  const weights = new Int32Array(64);
  const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);

  for (const token of tokens) {
    const digest = createHash("sha256").update(token).digest();
    const hash64 = digest.readBigUInt64BE(0);
    for (let bit = 0; bit < 64; bit++) {
      const mask = 1n << BigInt(bit);
      weights[bit] += (hash64 & mask) !== 0n ? 1 : -1;
    }
  }

  let simhash = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (weights[bit] > 0) {
      simhash |= 1n << BigInt(bit);
    }
  }
  return simhash;
}

export function isNearDuplicate(a: bigint, b: bigint): boolean {
  let xor = a ^ b;
  let distance = 0;
  while (xor > 0n) {
    distance += Number(xor & 1n);
    if (distance > MAX_HAMMING_DISTANCE) return false;
    xor >>= 1n;
  }
  return true;
}
```

**Explanation:** `normalizeUrl` tracking parameters ar `#fragment` bad diye query keys sort kore, jate `?b=2&a=1` ar `?a=1&b=2` same URL hishebe detect hoy. `computeSimHash` text-er prottek word-er 64-bit hash vectorize kore ekta single `bigint` fingerprint banay, jar Hamming distance `<= 3` hole page-ta near-duplicate hishebe mark hoy.

### 4.3 Crawl Metadata & Recrawl State Schema (PostgreSQL 16)

Distributed metadata tier-er jonno sharded PostgreSQL / CockroachDB schema, jekhane URL hash primary key ebong adaptive recrawl schedule index ache:

```sql
CREATE TABLE crawled_urls (
    url_hash          BYTEA PRIMARY KEY,          -- SHA-256 of normalized URL (32 bytes)
    normalized_url    TEXT NOT NULL,
    host              TEXT NOT NULL,
    last_status_code  SMALLINT NOT NULL,
    content_hash      BYTEA,                      -- SHA-256 of raw body
    simhash           BIGINT,                     -- 64-bit SimHash for near-dedup
    s3_object_key     TEXT,                       -- Pointer to compressed HTML in Object Storage
    recrawl_interval  INTERVAL NOT NULL DEFAULT '7 days',
    next_crawl_at     TIMESTAMPTZ NOT NULL,
    last_crawled_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    change_count      INTEGER NOT NULL DEFAULT 0
);

-- Covering index for the Recrawl Scheduler to pick due URLs efficiently
CREATE INDEX idx_crawled_urls_next_crawl
    ON crawled_urls (next_crawl_at)
    WHERE last_status_code BETWEEN 200 AND 299;

-- Per-host politeness & robots.txt metadata
CREATE TABLE host_policies (
    host              TEXT PRIMARY KEY,
    robots_txt_body   TEXT,
    crawl_delay_ms    INTEGER NOT NULL DEFAULT 2000,
    is_blocked        BOOLEAN NOT NULL DEFAULT FALSE,
    robots_fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

**Explanation:** `url_hash` ke `BYTEA` (32 bytes) primary key rakha hoyeche karon long `TEXT` URL index korle B-Tree bloat hoy. Partial index `idx_crawled_urls_next_crawl` shudhu `2xx` successful pages-ke recrawl queue-te index kore, jate `404` ba `410` dead pages scheduler scan-e overhead na baray.

## 5. System Designer's Trade-offs

Web crawler design-e protyek layer-e architectural trade-off thake. Niche major components-er comparison table dewa holo:

| Component | Chosen Design | Alternative | Pros of Chosen | Cons / Trade-offs |
|---|---|---|---|---|
| **URL Dedup** | In-memory Bloom Filter + RocksDB | Pure SQL `UNIQUE` index | O(1) RAM lookup, 12 GB for 10B URLs | ~1% false positive requires disk fallback |
| **Content Dedup** | 64-bit SimHash + SHA-256 | Full MinHash / Jaccard | Single `BIGINT` comparison, fast | Less accurate on very short pages (< 50 words) |
| **URL Frontier** | Sharded Two-Level (Front + Back Heap) | Single Kafka Topic | Strict per-host politeness, zero DDoS | Complex state recovery on shard crash |
| **Storage Tier** | S3/GCS (HTML) + Sharded KV (Metadata) | Storing HTML in PostgreSQL | Cheap PB-scale storage, high throughput | Two-phase write (S3 first, then metadata) |
| **Rendering** | Async HTTP Fetcher (Go/Rust) | Headless Chrome (Playwright) | 100x cheaper CPU/RAM, 1000+ QPS/node | Cannot execute client-side JS SPAs |

### Explicit Design Decision Guide: Two-Level Politeness Frontier vs. Standard Message Queue

- **When to use (Two-Level Politeness Frontier):** Jokhon apni open web crawl korchen (millions of unknown domains) ebong strict per-host rate limiting, priority scheduling, ebong `Crawl-delay` enforcement mandatory.
- **When NOT to use:** Jokhon apni shudhu nijossho internal microservices ba 5-10 ta whitelisted partner APIs scrape korchen — tokhon simple [Message Queues (RabbitMQ / SQS)](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) + per-host token bucket enough.
- **Pros:** Target server-er sathe zero accidental DDoS, priority starvation prevent kore, ebong domain-level backpressure easily handle kore.
- **Cons:** Stateful shard management korte hoy; node restart hole heap rebuild korte disk checkpointing (WAL / RocksDB) lage.
- **Alternatives:** [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) partitioned by `hash(host)` — kintu Kafka consumer ekta partition-er shob host-ke serial kore dey, fole ekta slow host baki 1,000 ta fast host-er head-of-line blocking toiri kore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

1. **Head-of-Line Blocking in Host Partitioning**
   - **Symptom:** Crawler throughput hothat 80% drop kore, worker CPU idle, kintu queue backlog barche.
   - **Root cause:** Consistent hashing-er ekta shard-e ekta ultra-slow target server (`10s` per response) pore geche ebong worker threads/goroutines wait korche, ba Kafka partition-e ekta slow host baki host-der block korche.
   - **Fix:** Per-host **Back Queue** alada rakhen, strict HTTP `ResponseHeaderTimeout` (e.g., 10s) set korun, ebong slow hosts-er `crawl_delay` dynamically baraben jate fast hosts starve na hoy.

2. **Spider Traps & Infinite URL Explosion**
   - **Symptom:** Bloom filter ebong Frontier memory rapidly fill hoye OOM crash kore, ar 90% crawled URLs same domain-er `/calendar/2045/...` type path.
   - **Root cause:** Dynamic URL generators infinite unique links create koreche, ja URL dedup-ke bypass kore.
   - **Fix:** Max URL length (2048 chars), max crawl depth (15), path segment repetition limit, ebong per-domain daily URL cap enforce korun.

3. **Unbounded Body Read & Malicious Gzip Bombs**
   - **Symptom:** Fetcher worker pods random intervals-e OOMKilled hoy.
   - **Root cause:** Target server 50 KB compressed gzip response pathay ja decompress korle 5 GB hoy (zip bomb), ba infinite chunked HTTP stream open rakhe.
   - **Fix:** `io.LimitReader(resp.Body, 10 * 1024 * 1024)` diye strict 10 MB decompressed body limit ebong total request deadline (`context.WithTimeout` 30s) enforce korun.

4. **DNS Resolver Saturation & Port Exhaustion**
   - **Symptom:** Network bandwidth kom thakleo worker nodes `dial tcp: lookup failed: i/o timeout` error dey.
   - **Root cause:** Prottek request-e uncached external DNS lookup koray local ephemeral UDP ports (`32768-60999`) exhaust hoye geche ebong upstream DNS server rate-limit koreche.
   - **Fix:** Local in-memory DNS cache + cluster-wide Unbound/CoreDNS tier deploy korun, ar `TCP_TW_REUSE` / connection pooling tune korun.

### Scaling Bottlenecks at 10x Load (4,000+ Pages/Sec)

10x load-e (10B pages/month) prothom bottleneck hoy **Centralized Bloom Filter / Dedup KV Lookup** ebong **DNS Resolution**:
- Single-node 12 GB Bloom filter 10x scale-e 120 GB RAM chabe — eta **Consistent Hashing** diye shard kore shudhu local host-partitioned Bloom filters-e shift korte hobe (each Frontier shard owns Bloom filters for its assigned hosts).
- **Network Egress & NAT Gateway:** Cloud NAT gateway 4,000+ concurrent outbound connections-e port exhaustion-e pore. Multiple egress IPs / NAT gateways attach korte hobe ebong IPv6 enable korte hobe.

### 1-Minute Cheat Sheet

- **Scale Math:** 1B pages/month $\approx 400$ QPS avg, $1,200$ QPS peak; 500 KB/page $\approx 500$ TB/month raw HTML.
- **URL Frontier = Front + Back Queues:** Front queues manage **priority** (PageRank/freshness); Back queues + Min-Heap manage **politeness** (1 host = 1 queue, sorted by `next_fetch_time`).
- **Politeness First:** Always fetch & cache `robots.txt` (24h TTL), honor `Crawl-delay`, max 1-2 concurrent connections per host, and back off on `429`/`503`.
- **DNS Must Be Cached:** Standard OS DNS calls block threads; use async non-blocking resolvers + local cache for 95%+ hit rate.
- **Two-Layer Dedup:** URL Dedup via **Normalized URL + Bloom Filter (~12 GB for 10B URLs)** + disk KV; Content Dedup via **SHA-256** (exact) + **64-bit SimHash** (near-duplicate, Hamming distance $\le 3$).
- **Spider Trap Defense:** Cap URL length (2048), depth (15), repeated path segments, and per-domain daily quotas.
- **Safety Limits:** Enforce strict `DialTimeout` (5s), `ReadTimeout` (10s), and `10 MB` max decompressed body size to survive slowloris and zip bombs.
- **Adaptive Freshness:** Increase recrawl interval (`1.5x`) when `content_hash` is unchanged; decrease (`0.5x`) when content changes frequently.
