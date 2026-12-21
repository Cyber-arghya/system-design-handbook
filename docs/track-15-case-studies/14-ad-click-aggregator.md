---
title: "Design an Ad Click Event Aggregator"
description: "End-to-end architecture for high-volume ad click ingestion, stream windowing, exactly-once deduplication, OLAP storage, and batch reconciliation."
---

# Design an Ad Click Event Aggregator

> Real-time ad tech e protiti click er pichone taka thake — ekta event lose hole revenue loss, ar double count hole advertiser trust noshto. Ei module e amra dekhbo kivabe million-QPS click stream ke exactly-once accuracy shoho aggregate ar reconcile korte hoy.

**Prerequisites:** [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) · [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering) · [Columnar & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) · [Batch Processing & Data Pipelines](/track-08-async-messaging-streaming/09-batch-processing-data-pipelines)

## 1. Core Intuition & Problem Statement

Digital advertising (Meta Ads, Google Ads, TikTok Ads) e jokhon ekjon user ekta ad e click kore, tokhon dui ta jinish eksathe ghotte hoy:
1. User ke instantaneously target landing page e redirect korte hoy (latency < 50 ms).
2. Oi click event ta record, deduplicate, ar minute-level window e aggregate korte hoy jate advertiser dashboard e real-time metrics dekha jay ebong billing accurate thake.

Ekta simple analogy bhabun: airport er baggage scanner er kotha. Protiti bag (click event) fast conveyer belt diye par hoy, kintu tar sathe barcode scan kore count update korte hoy. Jodi belt slow hoy, passenger (user) atke jabe. Jodi scanner ekta bag duibar count kore, airline er hisab bhul hobe. Tai amra user redirect path ar analytics aggregation path ke completely decouple kori.

### Functional Requirements
- **Click Ingestion & Redirect:** User ad click korle HTTP 302 redirect diye target URL e pathano ebong click event asynchronously capture kora.
- **Real-Time Aggregation:** Last N minutes (e.g., 1-minute, 5-minute, 1-hour tumbling windows) e per-ad, per-campaign, ebong per-geo click count compute kora.
- **Top-K / Dashboard Queries:** Advertiser ra dashboard e last 24 hours er click trends, CTR breakdown, ebong top-performing ads filter kore query korte parbe.
- **Late Event Handling:** Mobile network offline thakar karone click jodi 5-30 minute pore pouchay, shetao accurate window e count hote hobe.
- **Billing Reconciliation:** Protidin sheshe (T+1) batch pipeline diye raw click logs reconcile kore billing-grade exact numbers publish kora.

### Non-Functional Requirements
- **Scale & Throughput:** Average 500,000 clicks/sec, peak traffic (flash sales, Black Friday) e 1,500,000 clicks/sec.
- **Low Latency:** Redirect latency p99 < 50 ms; dashboard freshness (event-to-queryable lag) < 60 seconds.
- **Accuracy (Exactly-Once Semantics):** Real-time dashboard e 99.9%+ accuracy, ebong batch reconciliation er por 100% exactly-once billing accuracy.
- **High Availability:** Ingestion tier 99.99% available — kono click drop kora jabe na even if downstream OLAP cluster slow hoy.
- **Durability:** Raw click events minimum 90 days S3/object storage e immutable bhabe thakte hobe audit er jonno.

### Out of Scope
- Ad auction, bidding engine, ar ad targeting/ranking algorithms.
- Deep ML-based bot/fraud scoring (amra shudhu deterministic duplicate click filtering cover korbo, ML fraud model separate async pipeline e chole).
- Advertiser invoicing, payment gateway integration, ebong tax calculation.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er standard formula use kore concrete numbers ber kori:

- **Traffic Volume:**
  - Average QPS = 500,000 clicks/sec
  - Peak QPS (3x burst) = 1,500,000 clicks/sec
  - Daily total clicks = 500,000 × 86,400 sec = **43.2 billion clicks/day**
- **Event Payload Size:**
  - Ekta raw click event (Protobuf serialized: `click_id` 16B, `ad_id` 8B, `campaign_id` 8B, `user_id` 8B, `timestamp` 8B, `ip` 16B, `user_agent` + `geo` + `referrer` ~180B) ≈ **250 bytes** (JSON hole ~600 bytes hoto).
- **Ingestion Bandwidth:**
  - Average ingress = 500,000 × 250 B = **125 MB/sec** (1 Gbps)
  - Peak ingress = 1,500,000 × 250 B = **375 MB/sec** (3 Gbps)
  - Kafka replication factor 3 dhorle internal cluster network bandwidth = 375 × 3 = **1.125 GB/sec**.
- **Raw Storage (Kafka + S3):**
  - Daily raw volume = 43.2B × 250 B = **10.8 TB/day** uncompressed.
  - Snappy/Zstd compression (3x ratio) er por S3 Parquet e daily raw storage = **~3.6 TB/day**.
  - 90-day raw retention = 3.6 TB × 90 = **~324 TB**.
  - Kafka 3-day retention (RF=3) = 3.6 TB × 3 × 3 = **~32.4 TB** cluster disk.
- **Aggregated OLAP Storage:**
  - Suppose 10 million active ads, 1-minute granularity te protidin 1,440 buckets. Kintu sob ad protiti minute e click pay na — dhori average 5% active per minute = 500,000 rows/min = **720 million aggregated rows/day**.
  - Protiti aggregated row (`window_start`, `ad_id`, `campaign_id`, `country`, `device_type`, `click_count`) ≈ 64 bytes raw, columnar Zstd compression (5x) er por ~13 bytes/row → **~9.4 GB/day** (~3.4 TB/year).
- **Query QPS:**
  - 100,000 advertisers dashboard open korle peak read QPS ≈ 5,000–10,000 queries/sec, ja OLAP cluster + Redis cache easily handle korte pare.

## 2. Architecture & Visual Diagram

Real-time freshness ar financial-grade accuracy eksathe pawar jonno modern ad tech systems **Kappa-with-Batch-Reconciliation** architecture follow kore. Click ingestion edge theke Kafka te jay, ekhan theke dual-path e data flow hoy: ekta fast path (Apache Flink + ClickHouse) real-time dashboard er jonno, ar ekta cold path (S3 Parquet + Spark) daily exact reconciliation er jonno.

```mermaid
flowchart LR
    U["User Client (Browser / App)"] -->|"1. GET /click"| Edge["Edge Load Balancer (Anycast)"]
    Edge -->|"2. 302 Redirect + Async Log"| Ing["Click Ingestion Service (Go)"]
    Ing -->|"3. Produce (Protobuf)"| K1["Kafka Raw Topic (click-events)"]

    K1 -->|"4a. Stream Consume"| Flink["Apache Flink (Window + Dedup)"]
    Flink -->|"5a. State Checkpoint"| S3State["Object Storage (Flink Checkpoints)"]
    Flink -->|"6a. Upsert / Append"| OLAP["ClickHouse OLAP Cluster"]
    Flink -->|"6b. Late / DLQ"| KDLQ["Kafka Late Events Topic"]

    K1 -->|"4b. Sink (Kafka Connect)"| S3Raw["S3 Data Lake (Iceberg / Parquet)"]
    S3Raw -->|"7. Daily T+1 Batch"| Spark["Apache Spark Reconciliation Job"]
    Spark -->|"8. Corrected Partitions"| OLAP
    Spark -->|"9. Billing Totals"| PG["PostgreSQL Billing Ledger"]

    Adv["Advertiser Dashboard"] -->|"10. Query API"| QAPI["Analytics Query Service"]
    QAPI -->|"Cache Hit"| Redis["Redis Query Cache"]
    QAPI -->|"Cache Miss"| OLAP
```

Nicher sequence diagram ta dekhay ekta single user click kivabe edge theke redirect hoy, Kafka te land kore, Flink e aggregate hoy, ar dashboard e reflect hoy:

```mermaid
sequenceDiagram
    participant User as User Browser
    participant Ing as Ingestion Service
    participant Kafka as Kafka Raw Topic
    participant Flink as Flink Aggregator
    participant CH as ClickHouse OLAP
    participant Dash as Advertiser Dashboard

    User->>Ing: GET /v1/click?ad_id=101&click_id=uuid-99
    Ing->>Ing: Validate HMAC signature and extract geo
    Ing-->>User: HTTP 302 Location target_url (under 20ms)
    Ing->>Kafka: Async Produce key=ad_id acks=1
    Kafka-->>Ing: Ack offset committed
    Flink->>Kafka: Poll batch of click events
    Flink->>Flink: Check RocksDB dedup state for click_id
    Flink->>Flink: Assign 1-min event-time tumbling window
    Flink->>CH: Batch INSERT aggregated counts on watermark
    Dash->>CH: SELECT sum(clicks) WHERE ad_id=101
    CH-->>Dash: Return 1-min rolled-up metrics
```

### Architecture Walkthrough
1. **Non-blocking Edge Ingestion:** Ingestion service user ke `302 Found` redirect fire kore dey memory buffer e event enqueue korei, jate Kafka network jitter user experience kharap na kore.
2. **Partitioned Kafka Backbone:** `ad_id` diye partition korar fole same ad er sob click same Flink task slot e jay, ja local RocksDB deduplication ar window aggregation ke ultra-fast kore.
3. **Dual Sink Pattern:** Same immutable Kafka log ekdike Flink ke real-time feed dey, onnodike Kafka Connect S3 Sink diye Parquet format e data lake e dump kore.
4. **Reconciliation Loop:** Protidin midnight e Spark job S3 er raw data scan kore exact count ber kore ebong ClickHouse er real-time partition ke atomic `REPLACE PARTITION` diye overwrite kore dey, jate kono drift thakle fix hoye jay.

## 3. Deep Dive & Working Mechanism

### 3.1 High-Volume Ingestion with Kafka

500k–1.5M QPS handle korar jonno ingestion tier stateless hote hobe ebong [Load Balancing](/track-02-networking/06-load-balancing) er niche horizontally scale korbe.

1. **Zero-Copy & Async Producer Batching:** Go ba Rust ingestion service HTTP request pawar por signed URL token (`ad_id`, `campaign_id`, `timestamp`, `hmac`) verify kore. User ke immediately `302` redirect pathiye background goroutine e ring-buffer ba local batch channel e event push kore. Producer batching (`linger.ms = 10`, `batch.size = 131072` bytes, `compression.type = lz4`) use korle network syscalls 100x kome jay.
2. **Partitioning Strategy (`ad_id` vs Hot-Key Salting):** Normal case e `partition_key = ad_id` use korle same ad er sob event ekta partition e jay — etay downstream Flink e network shuffle lage na. Kintu Super Bowl ba mega-sale e ekta single viral ad total traffic er 20% nite pare (hot partition problem). Er solution holo **Dynamic Key Salting**: hot `ad_id` gulo detect kore key ke `ad_id + "_" + (hash(click_id) % N)` (e.g., `N = 16`) te split kora. Downstream e Flink two-phase aggregation (partial count per salted key, then global sum per `ad_id`) kore.
3. **Broker Sizing & `acks` Trade-off:** Ingestion tier e `acks=1` use korle leader broker write holei ack pawa jay (low latency, high throughput). Jodi strict zero-loss dorkar hoy tobe `acks=all` + `min.insync.replicas=2` use kora hoy ebong ingestion service e local disk WAL (Write-Ahead Log) fallback rakha hoy jate Kafka broker unreachable holeo event disk e save thake. Bistarito [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) e dekhun.
4. **Backpressure & Load Shedding:** Traffic 10x spike korle ring buffer fill hoye jete pare. Memory OOM thekate bounded queue + [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) pattern use kore: buffer 85% full hole non-critical metadata strip kora hoy ba disk spill-over trigger hoy, kintu redirect path kokhono block hoy na.

### 3.2 Stream Aggregation Windows & Event Time

Stream processing e shobcheye boro bhul hoy **Processing Time** use korle. Mobile network lag ba client retry er karone ekta click 10:01:00 e ghotleo server e 10:03:15 e pouchate pare. Billing ar reporting always **Event Time** (click generation timestamp) er upor base kore hote hobe.

1. **Tumbling Windows:** Fixed-size, non-overlapping windows (e.g., 1 minute: `[10:00:00, 10:01:00)`). Protiti event tar `event_timestamp` onujayi exact 1-minute bucket e map hoy. Real-time dashboard er jonno 1-minute tumbling window sweet spot — eta theke query time e 5-min, 1-hour, ba 1-day rollups easily sum kora jay.
2. **Watermarks (`BoundedOutOfOrderness`):** Stream engine kivabe bujhbe je `10:00` window er ar kono event ashbe na ebong window ta close kore ClickHouse e flush kora jay? Eta **Watermark** diye decide hoy.
   - Formula: `Watermark(t) = max_event_time_seen - allowed_out_of_order_delay`.
   - Amra jodi 30 seconds delay allow kori, tahole `10:01:30` er event ashar por watermark `10:01:00` cross kore, ebong `[10:00, 10:01)` window trigger hoye result emit kore.
   - Watermark mechanics ar clock skew niye aro jante [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) ar [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing) dekhun.
3. **Sliding Windows (Fraud & Burst Detection):** Real-time click-burst detect korar jonno (e.g., "last 5 minutes e same IP theke > 50 clicks, evaluated every 10 seconds") sliding windows use hoy. Etay memory beshi lage karon protiti event multiple overlapping panes e thake; tai dashboard counts er jonno tumbling window ar anomaly detection er jonno sliding window use kora best practice.

### 3.3 Exactly-Once Counting & Deduplication

"Exactly-once" mane ei na je network e packet ekbar-i travel korbe — network always at-least-once. Exactly-once mane **state update er final effect ta exactly ekbar hobe**. Ekhane dui level er duplication thake:

1. **User/Client-Level Duplicate Clicks:** User double-click korle ba browser retry korle same `click_id` (impression token theke generated UUID) duibar ashe.
   - **Solution:** Flink e **Keyed State Deduplication**. Protiti key (`ad_id` ba `click_id`) er jonno Flink er embedded **RocksDB** state backend e `seen_clicks` map/set rakha hoy with TTL (e.g., 1 hour).
   - **Memory Optimization:** 500k QPS e 1 hour er sob `click_id` (1.8 billion IDs × 16 bytes ≈ 28.8 GB raw, RocksDB overhead shoho ~60 GB) cluster er 30-60 ta task manager e distributed thakle easily RAM + NVMe SSD te fit hoy. Aro memory komate chaile [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures) (Scalable Bloom Filter / Cuckoo Filter) use kora jay real-time path e (~10x kom memory, < 0.1% false positive rate), ar exact dedup batch reconciliation e chere dewa jay.
2. **Pipeline-Level Exactly-Once (Flink Checkpointing + Idempotent Sink):**
   - Flink periodic **Chandy-Lamport distributed snapshots** (checkpoint every 30s) S3 te save kore. Crash hole Flink last checkpoint e rewind hoy ebong Kafka offset reset kore replay kore.
   - Replay er somoy same window result duibar ClickHouse e jete pare. Eta handle korar dui ta upay:
     - **Option A (Upsert / ReplacingMergeTree):** ClickHouse e `(window_start, ad_id, country, device)` primary key te `ReplacingMergeTree` use kore final count overwrite kora.
     - **Option B (Two-Phase Commit Sink):** Kafka transactional sink ba JDBC XA transaction use kora. High-throughput OLAP e Option A (idempotent upsert) beshi scalable karon lock contention hoy na. Bistarito [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) e dekhun.

### 3.4 Handling Late Events

Watermark pass hoye jawar por jodi kono event ashe (e.g., user subway te tunnel e chilo, 15 minute por app sync kore event pathalo), sheta **Late Event**.

1. **Allowed Lateness Window:** Flink window state trigger howar poro state ta delete na kore extra `allowedLateness = 15 minutes` (ba 1 hour) hold kore rakhe. Ei somoyer moddhe late event ashle Flink window re-fire kore updated total emit kore, ar ClickHouse `ReplacingMergeTree` purono row ke newer version diye replace kore.
2. **Side Output for Extreme Late Events:** 1 hour er beshi late event (e.g., 6 hours late) stream state e rakhle RocksDB bloat hobe. Tai Flink egulo ke **Side Output** diye `kafka-late-events` topic e pathiye dey. Ei events direct S3 raw archive e append hoy, ebong raater batch reconciliation job egulo ke pick kore final billing e add kore dey.

### 3.5 OLAP Storage & Query Serving

PostgreSQL ba MySQL er moto row-oriented OLTP database 720M rows/day insert ebong multi-dimensional `GROUP BY` analytics (country, OS, campaign, hour) handle korte pare na. Ekhane **Columnar OLAP Database** (ClickHouse, Apache Druid, ba Apache Pinot) dorkar.

1. **Why Columnar:** Query jokhon shudhu `SUM(click_count)` ar `ad_id` chay, columnar store shudhu oi 2 ta column disk theke read kore, baki 10 ta column skip kore. Ete I/O 10x–50x kome jay ebong Zstd compression ratio khub bhalo hoy.
2. **Partitioning & Sorting Key:** ClickHouse table ke `PARTITION BY toYYYYMMDD(window_start)` ebong `ORDER BY (campaign_id, ad_id, window_start, country, device_type)` e rakhle advertiser dashboard er query (`WHERE campaign_id = X AND window_start >= now() - INTERVAL 7 DAY`) milliseconds e execute hoy.
3. **Materialized Rollups:** 1-minute table theke automatic `MaterializedView` diye 1-hour ar 1-day rollup tables maintain kora hoy, jate 90-day trend queries < 100 ms e serve hoy.
4. **Query Caching:** Frequently polled dashboard views (last 1 hour, last 24 hours) Redis e 15–30 second TTL diye cache kora hoy jate advertiser auto-refresh OLAP cluster ke overwhelm na kore.

### 3.6 Reconciliation with Batch (Lambda/Kappa Hybrid)

Stream processing fast kintu distributed state, late arrivals (> 1 hr), schema bugs, ba Flink job restart er karone chhoto discrepancy (0.01%–0.1%) thakte pare. Ad billing e 0.1% error mane millions of dollars mismatch.

1. **Source of Truth (Immutable Data Lake):** Kafka Connect S3 Sink protiti raw click event ke hourly partitioned **Apache Iceberg / Parquet** files hishebe S3 te write kore.
2. **Daily T+1 Spark Reconciliation:** Protidin UTC 02:00 te Apache Spark batch job ager diner (`T-1` + late arrivals up to `T-2`) raw Parquet files read kore:
   - Exact global deduplication kore (`SELECT DISTINCT click_id` / window function `ROW_NUMBER() OVER (PARTITION BY click_id ORDER BY event_time)`).
   - Deterministic fraud/bot rules apply kore (known datacenter IPs, invalid signatures).
   - Exact 1-minute ar 1-hour aggregates compute kore.
3. **Atomic Partition Replacement:** Spark job computed exact data ClickHouse er staging table e write kore ebong `ALTER TABLE ad_clicks_1m REPLACE PARTITION '20261220' FROM ad_clicks_1m_staging` chalay. Eta instantaneous metadata swap — dashboard zero downtime e exact corrected numbers dekhte pay. Simultaneously billing totals PostgreSQL ledger e commit hoy.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Click Ingestion API Contract & Go Service

Nicher Go service ta high-throughput click redirect ar non-blocking Kafka ingestion implement kore. User ke 302 redirect pathanor age bounded channel e event enqueue kore, jate Kafka latency user ke impact na kore.

```go
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

const (
	MaxQueueSize    = 100_000
	BatchSize       = 500
	FlushInterval   = 10 * time.Millisecond
	RedirectTimeout = 20 * time.Millisecond
)

type ClickEvent struct {
	ClickID    string `json:"click_id"`
	AdID       uint64 `json:"ad_id"`
	CampaignID uint64 `json:"campaign_id"`
	EventTime  int64  `json:"event_time_ms"`
	ClientIP   string `json:"client_ip"`
	UserAgent  string `json:"user_agent"`
}

type IngestionServer struct {
	eventQueue chan ClickEvent
	hmacSecret []byte
}

func NewIngestionServer(secret string) *IngestionServer {
	return &IngestionServer{
		eventQueue: make(chan ClickEvent, MaxQueueSize),
		hmacSecret: []byte(secret),
	}
}

func (s *IngestionServer) verifySignature(clickID, adID, sig string) bool {
	mac := hmac.New(sha256.New, s.hmacSecret)
	mac.Write([]byte(clickID + ":" + adID))
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(sig))
}

func (s *IngestionServer) HandleClick(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	clickID := q.Get("click_id")
	adIDStr := q.Get("ad_id")
	campIDStr := q.Get("campaign_id")
	targetURL := q.Get("redirect")
	sig := q.Get("sig")

	adID, err1 := strconv.ParseUint(adIDStr, 10, 64)
	campID, err2 := strconv.ParseUint(campIDStr, 10, 64)
	if clickID == "" || targetURL == "" || err1 != nil || err2 != nil {
		http.Error(w, "invalid click parameters", http.StatusBadRequest)
		return
	}

	if !s.verifySignature(clickID, adIDStr, sig) {
		http.Error(w, "invalid signature", http.StatusForbidden)
		return
	}

	event := ClickEvent{
		ClickID:    clickID,
		AdID:       adID,
		CampaignID: campID,
		EventTime:  time.Now().UnixMilli(),
		ClientIP:   r.RemoteAddr,
		UserAgent:  r.UserAgent(),
	}

	// Non-blocking enqueue: shed load to local fallback log if channel is full
	select {
	case s.eventQueue <- event:
	default:
		log.Printf("WARN: click queue full, spilling click_id=%s to fallback", clickID)
	}

	// Immediately redirect user without waiting for Kafka ack
	http.Redirect(w, r, targetURL, http.StatusFound)
}

func (s *IngestionServer) StartKafkaFlusher(ctx context.Context) {
	ticker := time.NewTicker(FlushInterval)
	defer ticker.Stop()
	batch := make([]ClickEvent, 0, BatchSize)

	flush := func() {
		if len(batch) == 0 {
			return
		}
		// In production: serialize batch as Protobuf and call kafkaWriter.WriteMessages(ctx, ...)
		log.Printf("Flushed %d click events to Kafka", len(batch))
		batch = batch[:0]
	}

	for {
		select {
		case <-ctx.Done():
			flush()
			return
		case ev := <-s.eventQueue:
			batch = append(batch, ev)
			if len(batch) >= BatchSize {
				flush()
			}
		case <-ticker.C:
			flush()
		}
	}
}

func main() {
	srv := NewIngestionServer(os.Getenv("CLICK_HMAC_SECRET"))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go srv.StartKafkaFlusher(ctx)

	mux := http.NewServeMux()
	mux.HandleFunc("/v1/click", srv.HandleClick)

	httpSrv := &http.Server{
		Addr:         ":8080",
		Handler:      mux,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	}

	go func() {
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP server error: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutdownCtx)
}
```

Ei Go service e duita critical production pattern ache: ek, HMAC verification diye fake/tampered click URL reject kora; dui, `select` with `default` diye non-blocking enqueue kora jate Kafka backpressure kokhono user redirect ke slow na kore.

### 4.2 Stream Deduplication & Windowed Aggregator (TypeScript)

Nicher TypeScript implementation ta stream worker er core logic dekhay: event-time tumbling window assignment, bounded-out-of-orderness watermark tracking, late-event detection, ar TTL-based `click_id` deduplication.

```ts
export interface RawClickEvent {
  clickId: string;
  adId: number;
  campaignId: number;
  country: string;
  eventTimeMs: number;
}

export interface AggregatedWindow {
  windowStartMs: number;
  adId: number;
  campaignId: number;
  country: string;
  clickCount: number;
  version: number; // Monotonic timestamp for ReplacingMergeTree upsert
}

const WINDOW_SIZE_MS = 60_000;          // 1-minute tumbling window
const WATERMARK_DELAY_MS = 30_000;      // 30s out-of-order tolerance
const ALLOWED_LATENESS_MS = 900_000;    // 15m late event window
const DEDUP_TTL_MS = 3_600_000;         // 1h deduplication state retention

export class StreamClickAggregator {
  private maxEventTimeMs = 0;
  private watermarkMs = 0;
  // In production Flink, these maps live in RocksDB keyed state
  private seenClicks = new Map<string, number>();
  private windowCounts = new Map<string, AggregatedWindow>();
  private lateEventDLQ: RawClickEvent[] = [];

  public processEvent(event: RawClickEvent): AggregatedWindow[] {
    const now = Date.now();

    // 1. Exactly-once deduplication by clickId
    if (this.seenClicks.has(event.clickId)) {
      return [];
    }
    this.seenClicks.set(event.clickId, event.eventTimeMs + DEDUP_TTL_MS);

    // 2. Advance watermark based on max observed event time
    if (event.eventTimeMs > this.maxEventTimeMs) {
      this.maxEventTimeMs = event.eventTimeMs;
      this.watermarkMs = this.maxEventTimeMs - WATERMARK_DELAY_MS;
    }

    // 3. Calculate tumbling window start boundary
    const windowStartMs = Math.floor(event.eventTimeMs / WINDOW_SIZE_MS) * WINDOW_SIZE_MS;
    const windowEndMs = windowStartMs + WINDOW_SIZE_MS;

    // 4. Route extreme late events to side-output DLQ for batch reconciliation
    if (windowEndMs + ALLOWED_LATENESS_MS < this.watermarkMs) {
      this.lateEventDLQ.push(event);
      return [];
    }

    // 5. Update window state
    const stateKey = `${windowStartMs}:${event.adId}:${event.country}`;
    const existing = this.windowCounts.get(stateKey);
    if (existing) {
      existing.clickCount += 1;
      existing.version = now;
    } else {
      this.windowCounts.set(stateKey, {
        windowStartMs,
        adId: event.adId,
        campaignId: event.campaignId,
        country: event.country,
        clickCount: 1,
        version: now,
      });
    }

    // 6. Emit windows that have crossed watermark (or re-emit updated late windows)
    return this.flushTriggeredWindows(stateKey, windowEndMs);
  }

  private flushTriggeredWindows(currentKey: string, currentEndMs: number): AggregatedWindow[] {
    const emitted: AggregatedWindow[] = [];

    // Re-emit immediately if this was a late update within allowedLateness
    if (currentEndMs <= this.watermarkMs) {
      const updated = this.windowCounts.get(currentKey);
      if (updated) {
        emitted.push({ ...updated });
      }
      return emitted;
    }

    // Otherwise emit all closed windows whose end <= watermark
    for (const [key, win] of this.windowCounts.entries()) {
      const winEnd = win.windowStartMs + WINDOW_SIZE_MS;
      if (winEnd <= this.watermarkMs) {
        emitted.push({ ...win });
        // Evict state only after allowedLateness expires
        if (winEnd + ALLOWED_LATENESS_MS < this.watermarkMs) {
          this.windowCounts.delete(key);
        }
      }
    }
    return emitted;
  }

  public evictExpiredDedupKeys(currentTimeMs: number): number {
    let evicted = 0;
    for (const [clickId, expiresAt] of this.seenClicks.entries()) {
      if (expiresAt <= currentTimeMs) {
        this.seenClicks.delete(clickId);
        evicted += 1;
      }
    }
    return evicted;
  }

  public drainLateEvents(): RawClickEvent[] {
    const drained = [...this.lateEventDLQ];
    this.lateEventDLQ = [];
    return drained;
  }
}
```

Ekhan theke clear hoy kivabe `watermarkMs` window closing control kore ebong `ALLOWED_LATENESS_MS` er moddhe late event ashle window state purono count er sathe add hoye `version` bump kore re-emit hoy.

### 4.3 ClickHouse OLAP Schema & PostgreSQL Billing Ledger

Real-time aggregates ClickHouse e `ReplacingMergeTree(version)` engine use kore, jate Flink late-event re-emission duplicate row toiri na kore latest count diye replace kore.

```sql
-- 1. ClickHouse: Real-time 1-minute aggregated clicks table
CREATE TABLE IF NOT EXISTS ad_clicks_1m (
    window_start DateTime('UTC'),
    campaign_id  UInt64,
    ad_id        UInt64,
    country      LowCardinality(String),
    click_count  UInt64,
    version      UInt64
) ENGINE = ReplacingMergeTree(version)
PARTITION BY toYYYYMMDD(window_start)
ORDER BY (campaign_id, ad_id, window_start, country)
TTL window_start + INTERVAL 90 DAY;

-- 2. ClickHouse: Advertiser dashboard query (uses FINAL or argMax for exact deduped read)
SELECT
    toStartOfHour(window_start) AS hour_bucket,
    ad_id,
    sum(latest_clicks) AS total_clicks
FROM (
    SELECT
        window_start,
        ad_id,
        country,
        argMax(click_count, version) AS latest_clicks
    FROM ad_clicks_1m
    WHERE campaign_id = 42001
      AND window_start >= now() - INTERVAL 24 HOUR
    GROUP BY window_start, ad_id, country
)
GROUP BY hour_bucket, ad_id
ORDER BY hour_bucket ASC;

-- 3. PostgreSQL 16: Daily reconciled billing ledger (populated by Spark T+1 job)
CREATE TABLE daily_ad_billing_ledger (
    billing_date  DATE NOT NULL,
    campaign_id   BIGINT NOT NULL,
    ad_id         BIGINT NOT NULL,
    valid_clicks  BIGINT NOT NULL CHECK (valid_clicks >= 0),
    fraud_clicks  BIGINT NOT NULL DEFAULT 0,
    reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (billing_date, campaign_id, ad_id)
);
```

Notice korun: ClickHouse query te `FINAL` keyword er bodole `argMax(click_count, version)` subquery use kora hoyeche. Production ClickHouse e `FINAL` single-threaded merge kore query slow kore dey, kintu `argMax` parallel e run hoye 5x–10x fast result dey.

## 5. System Designer's Trade-offs

Ad click aggregator design korar somoy engineer der koyekta major architectural choice nite hoy. Nicher table e protiti critical decision er trade-offs dewa holo:

| Dimension | Option A (Chosen) | Option B (Alternative) | Pros of Chosen | Cons of Chosen |
| :--- | :--- | :--- | :--- | :--- |
| **Architecture** | Kappa + Daily Batch Reconciliation | Pure Lambda (Parallel Storm + Hadoop) | Single real-time codebase; batch shudhu T+1 audit ar partition swap kore | T+1 porjonto real-time e minor (< 0.1%) drift thakte pare |
| **Kafka Partitioning** | `ad_id` with Dynamic Hot-Key Salting | Round-robin (no key) | Co-located state in Flink; zero network shuffle for normal ads | Hot-key detection ar 2-phase aggregation logic maintain korte hoy |
| **Dedup State** | Flink RocksDB (Exact) + Bloom Filter (Optional) | Redis Cluster `SETNX` | Zero external network hop per event; scales linearly with Flink tasks | RocksDB compaction CPU overhead; checkpoint size boro hoy |
| **OLAP Engine** | ClickHouse (`ReplacingMergeTree`) | Apache Druid / PostgreSQL | Extreme compression (5x+), sub-100ms scans, easy partition swap | `ReplacingMergeTree` background merge async; read time e `argMax` lage |
| **Ingestion Ack** | `acks=1` + Local Disk Spillover | `acks=all` synchronously | Redirect p99 < 20ms; high ingestion throughput | Leader broker crash before replication hole tiny window te loss risk |

- **When to use this architecture:** Jokhon apnar system e 100k+ QPS click/impression stream thake, advertiser ra sub-minute real-time dashboard chay, kintu billing er jonno 100% auditable exactness mandatory.
- **When NOT to use this architecture:** Jodi apnar traffic < 5,000 QPS hoy ebong real-time dashboard 5–15 minute delay tolerate korte pare, tahole Flink + ClickHouse overkill. Tokhon simple Kafka → S3 → hourly/15-min batch SQL (DuckDB / BigQuery / Postgres partitioned table) onek sosta ar easy to maintain.
- **Pros:** Decoupled redirect path (user never waits), horizontal scaling at every tier, exact T+1 billing reconciliation, ebong immutable S3 audit trail.
- **Cons:** Operational complexity beshi (Kafka + Flink + ClickHouse + Spark 4 ta distributed system manage korte hoy), ebong RocksDB checkpointing tune kora tricky.
- **Alternatives:**
  - **Managed Serverless Stack:** AWS Kinesis Data Streams + AWS Managed Service for Apache Flink + Amazon Redshift / Snowflake (ops kom, kintu 500k+ QPS e cloud cost 3x–5x beshi).
  - **Apache Pinot + Kafka:** Pinot native upsert ar real-time Kafka ingestion support kore, jodi team already JVM/Pinot ecosystem e expert hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Hot Partition Skew (Celebrity / Viral Ad Crash):**
   - **Symptom:** Ekta single Kafka partition lag million e pouche jay, ekta Flink task manager 100% CPU te OOM crash kore, baki 49 ta task manager idle boshe thake.
   - **Root cause:** `partition_key = ad_id` use korar fole ekta mega-campaign (e.g., IPL final ba Black Friday ad) total clicks er 30% ekta single partition e pathay.
   - **Fix:** Hot `ad_id` threshold monitor kore dynamic key salting (`ad_id + "_" + (hash(click_id) % 16)`) enable kora ebong Flink e two-stage pre-aggregation + global sum use kora.

2. **RocksDB Checkpoint Timeout During State Growth:**
   - **Symptom:** Flink checkpoints bar bar timeout hoye fail hoy, job restart loop e pore jay, ebong dashboard data 10–15 minute stale hoye jay.
   - **Root cause:** Deduplication state er `click_id` map e TTL configure na kora ba compaction slow howar karone RocksDB state terabytes e pouche jay.
   - **Fix:** Strict State TTL (`1 hour`) enforce kora, incremental checkpointing enable kora (full snapshot na kore shudhu delta upload), ar state size beshi hole exact map er bodole per-window Bloom filter use kora.

3. **ClickHouse `Too Many Parts` Error:**
   - **Symptom:** ClickHouse writes fail hoy `Too many parts (300+)` exception diye, Flink backpressure create hoye Kafka consumer lag bere jay.
   - **Root cause:** Flink protiti event ba tiny 10-row batch e ClickHouse e `INSERT` korche, jar fole background merge thread parts merge kore sesh korte parche na.
   - **Fix:** Flink sink e batching buffer (`flush.max-rows = 50000` or `flush.interval = 5s`) set kora jate protiti `INSERT` boro block toiri kore.

4. **Clock Skew & Client Timestamp Manipulation:**
   - **Symptom:** Future timestamp (`2099-01-01`) wala click event watermark ke instantaneously future e jump koray, jar fole baki sob valid current-time windows premature close hoye drop hoye jay.
   - **Root cause:** Client-supplied `timestamp` trust kore Flink watermark advance kora.
   - **Fix:** Watermark always server-side ingestion timestamp (`ingestion_time` set at Edge/Ingestor) ba bounded-clamped `event_time` er upor base kora, ebong future timestamps (> `now() + 5m`) reject/clamp kora.

5. **10x Scale Bottlenecks:**
   - 500k QPS theke 5M QPS (10x) e gele **Kafka cross-AZ network transfer cost** ar **S3 small-file problem** primary bottleneck hoy. Solution: Edge POPs e local pre-aggregation/compression kora, Kafka e rack-aware consumer fetching (`follower.fetching`) use kora jate cross-AZ cost kome, ar Kafka Connect S3 Sink e `flush.size` bariye 256 MB Parquet files write kora.

### 1-Minute Cheat Sheet

- **Decouple Redirect & Analytics:** User ke < 50 ms e `302 Redirect` diye background async batching e Kafka te event pathan; user kokhono Kafka ack er jonno wait korbe na.
- **Ingestion Scale:** 500k avg / 1.5M peak QPS, ~250B Protobuf event → ~375 MB/sec peak ingress, ~3.6 TB/day compressed S3 Parquet logs.
- **Hot-Key Protection:** `ad_id` diye partition korun, kintu viral ad detect hole `ad_id + salt` diye split kore 2-phase aggregation chalun.
- **Event Time + Watermarks:** Billing ar reporting always event-time tumbling window (1-min) te hobe; `Watermark = max_event_time - 30s`.
- **Exactly-Once Formula:** Flink RocksDB TTL dedup (`click_id`) + incremental checkpoints + ClickHouse `ReplacingMergeTree(version)` idempotent upsert.
- **Late Events Strategy:** 15 min porjonto `allowedLateness` diye window re-fire korun; tarporer events side-output diye S3 te pathan batch reconciliation er jonno.
- **OLAP Read Optimization:** ClickHouse queries e `FINAL` avoid kore `argMax(click_count, version)` use korun ebong dashboard queries Redis e 15–30s cache korun.
- **Billing Source of Truth:** Real-time dashboard Kappa path theke serve hoy, kintu daily T+1 Spark job S3 raw logs reconcile kore atomic `REPLACE PARTITION` diye ClickHouse exact kore dey.
