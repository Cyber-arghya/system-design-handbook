---
title: "Metrics & Prometheus"
description: "Master Prometheus architecture, metric types, PromQL, recording rules, cardinality control, and long-term storage with Thanos and Mimir."
---

# Metrics & Prometheus

> Ei module e apni shikhben kivabe numeric time-series metrics diye production system-er health real-time e track kora hoy, Prometheus kivabe pull-based scraping o TSDB storage chalay, ar high-cardinality OOM crash theke bachte kivabe Thanos ba Mimir diye multi-year scale achieve korben.

**Prerequisites:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) · [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout service-e raat 2 tay flash sale cholche. Traffic hothat 500 RPS theke 8,000 RPS e jump korlo, ar user-ra complain korche je payment page 6 second dhore ghurche. Apnar kache jodi sudhu structured logs thake ([Logging at Scale](/track-13-observability/02-logging)), tahole oi 10 minute-e 4.8 million log lines generate hoyeche — segulo parse kore "p99 latency 180ms theke 4.2s e kobe uthlo" ba "error rate 0.1% theke 7% holo kina" ber korte apnar log cluster-ei 45 second lagbe ar bill akash chhuye jabe.

Eikhanei **Metrics** ashe. Metric holo ekta compact numeric measurement ja fixed time interval-e aggregate hoye store hoy — jemon `(timestamp, float64_value)` pair. Ekta single HTTP request-er log line hoyto 800 bytes jayga ney, kintu 10,000 request-er latency summary Prometheus-e store korte matro 15–20 bytes lagte pare compression-er por.

Simple ekta analogy bhabun: ekta airplane-er **cockpit dashboard** holo metrics, ar **black-box flight recorder** holo logs. Pilot flight chalanor shomoy protita bolt-er transcript pore na; shey altitude, airspeed, fuel pressure, ar engine temperature gauge dekhe instant decision ney. Kono gauge red zone-e gele tokhon shey deeper diagnostic ([Distributed Tracing](/track-13-observability/04-distributed-tracing) ba logs) khule root cause khoje.

Metrics chara production system-e tin-ta boro problem dekha dey:

1. **Blind Scaling & Capacity Planning:** CPU saturation, DB connection pool exhaustion, ba memory leak agey theke bujhte parben na; server crash korar por customer ticket theke janben.
2. **Slow Incident Detection:** Log search diye real-time SLI/SLO burn rate calculate kora slow o expensive; 15-second granularity-te error spike dhora impossible hoye jay.
3. **Uncontrolled Cost Explosion:** Protita event raw log hishebe retain korle storage linearly traffic-er sathe bare, kintu metrics-er storage size traffic volume-er opor depend kore na — depend kore unique time-series count-er opor.

Real-world system-e metrics protita layer-e thake: Kubernetes node CPU/memory (`node_exporter`), Go/Node.js runtime GC pauses, API Gateway RED signals (Rate, Errors, Duration), PostgreSQL active connections, Kafka consumer lag, ar business KPIs (orders per minute, payment failure rate). Cloud-native ecosystem-e **Prometheus** (CNCF graduated project) holo ei metrics pipeline-er de facto standard.

## 2. Architecture & Visual Diagram

Prometheus-er core philosophy holo **pull-based scraping** combined with a local **Time-Series Database (TSDB)**. Application pod-gulo HTTP `/metrics` endpoint-e plain-text (ba OpenMetrics) format-e nijeder current metric values expose kore. Prometheus server Service Discovery (Kubernetes API, Consul, EC2 tags) theke active target list pay, protita target-ke fixed interval-e (usually 15s) HTTP GET kore scrape kore, local disk-e compressed block hishebe store kore, ar Alertmanager ba Grafana-ke feed dey. Multi-cluster ba multi-year retention dorkar hole Prometheus data-ke **Thanos** (sidecar + object storage) ba **Grafana Mimir** (remote write) e ship kore.

```mermaid
flowchart LR
    SD["Service Discovery (K8s / Consul)"] --> PROM["Prometheus Server"]
    APP1["Order Service (/metrics)"] --> PROM
    APP2["Payment Service (/metrics)"] --> PROM
    JOB["Short-Lived Batch Job"] --> PGW["Pushgateway (/metrics)"]
    PGW --> PROM

    subgraph PROM_CORE["Prometheus Internals"]
        PROM --> SCRAPE["Scraper & Relabeler"]
        SCRAPE --> TSDB["Local TSDB (Head + WAL + Blocks)"]
        TSDB --> RULES["Rule Engine (Recording & Alert Rules)"]
        TSDB --> PROMQL["PromQL Query Engine"]
    end

    RULES --> AM["Alertmanager"]
    PROMQL --> GRAFANA["Grafana Dashboards"]

    TSDB -->|"Sidecar Upload (2h Blocks)"| OBJ["Object Storage (S3 / GCS)"]
    TSDB -->|"Remote Write (Streaming)"| MIMIR["Grafana Mimir / Thanos Receiver"]
    MIMIR --> OBJ
    OBJ --> QUERY["Global Querier (Thanos / Mimir)"]
    QUERY --> GRAFANA
```

Diagram-tir data flow step-by-step kheyal korun:

1. **Discovery & Scrape:** Service Discovery ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)) Prometheus-ke dynamic Pod IP list dey. Prometheus scraper protita target-e HTTP GET `/metrics` pathay ebong `relabel_configs` / `metric_relabel_configs` chaliye unnecessary label drop kore.
2. **Batch Job Exception:** Cron job ba short-lived worker process scrape interval-er agei exit kore felte pare. Segulo metric push kore **Pushgateway**-te, ar Prometheus Pushgateway-ke scrape kore.
3. **Local TSDB & Rules:** Scraped sample-gulo in-memory Head block ebong disk-er Write-Ahead Log (WAL)-e lekha hoy. Every 2 hours, Head block immutable disk block-e flush hoy. Rule Engine periodically heavy PromQL pre-compute kore **Recording Rules** hishebe TSDB-tei save kore, ebong threshold breach hole **Alertmanager**-e alert fire kore ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).
4. **Long-Term Scale:** Single Prometheus disk normally 15–30 din data rakhe. Multi-year retention ar global multi-cluster query-r jonno either Thanos Sidecar 2-hour block-gulo [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)-te upload kore, othoba Prometheus `remote_write` diye streaming sample pathay Grafana Mimir cluster-e.

## 3. Deep Dive & Working Mechanism

### 3.1 The Four Metric Types: Counters, Gauges, Histograms, and Summaries

Prometheus client library-te char dhoroner core metric type ache. Vul metric type choose korle apnar dashboard ar alert duitai misleading number dekhabe.

1. **Counter (Monotonically Increasing Total):**
   Sudhu bare, kokhono kome na — ekmatro process restart hole `0`-te reset hoy. Total HTTP requests (`http_requests_total`), total errors, total bytes sent, ba completed background jobs track korte use hoy. Raw counter value nije kono kajer na; Prometheus-e amra `rate()` ba `increase()` function chaliye per-second rate ber kori, ja automatic counter reset detect o compensate kore.

2. **Gauge (Point-in-Time Snapshot):**
   Barbeo, kombeo — current state represent kore. Active goroutines, current memory usage (`process_resident_memory_bytes`), database connection pool active count, queue depth, ba CPU temperature holo classic gauge. Gauge-er opor kokhono `rate()` chalaben na; `avg_over_time()`, `max_over_time()`, ba `deriv()` use korun.

3. **Histogram (Client-Side Bucketed Distribution):**
   Request duration ba payload size-er moto distribution measure korar best way. Client predefined cumulative buckets (`le="0.05"`, `le="0.1"`, `le="0.25"`, `le="0.5"`, `le="1.0"`, `le="+Inf"`) maintain kore. Protita observation-e matching bucket counter-gulo increment hoy, plus `_sum` (total observed value) ar `_count` (total observations) export hoy.
   - **Boro shubidha (Aggregatable):** Apnar 20-ta pod thakle Prometheus server-side e shob pod-er bucket sum kore global p95 ba p99 (`histogram_quantile(0.99, sum by (le) (...))`) ber korte pare.
   - **Limitation & Native Histograms:** Classic histogram-e protita bucket ekta separate time series (12 bucket × 100 routes = 1,200 series) ebong bucket boundary agei guess korte hoy. Prometheus 2.40+ / 3.0-e **Native Histograms** (exponential sparse buckets) introduced hoyeche, jekhane ekta single time series-er bhitorei dynamic high-resolution bucket thake — cardinality 10x kome ar predefined bucket guessing lage na.

4. **Summary (Client-Side Streaming Quantiles):**
   Client nijeri sliding time window-te exact quantiles (e.g., `quantile="0.5"`, `0.9`, `0.99`) calculate kore export kore (CKMS ba t-digest algorithm use kore).
   - **Fatal Flaw in Distributed Systems:** Pre-calculated quantiles **mathematically non-aggregatable**. 10-ta pod-er p99 latency average korle fleet-er true p99 pawa jay na (ekta pod 10 RPS-e 500ms ar arekta 1,000 RPS-e 20ms hole average p99 totally bhul ashbe). Tai multi-instance microservice-e latency-r jonno almost always **Histogram** use korun, Summary noy.

### 3.2 Pull vs Push Model: How Data Reaches Prometheus

Observability architecture-e ekta classic debate holo **Pull (Prometheus)** vs **Push (StatsD, Graphite, OpenTelemetry Push)**.

**Pull Model-er Working Mechanism:**
1. Prometheus target discovery theke active endpoint list (e.g., `10.0.1.14:8080/metrics`) collect kore.
2. Protita `scrape_interval` (say 15s) e Prometheus HTTP GET request pathay `Accept: application/openmetrics-text` header shoho.
3. Target unreachable hole Prometheus automatic `up` metric-er value `0` set kore (target alive thakle `1`). Ete free health check pawa jay!
4. Backpressure natural: Prometheus overloaded hole shey scrape slow korte ba drop korte pare, application-ke crash koray na.

**Kobe Push dorkar hoy?**
1. **Short-lived batch jobs / CronJobs:** Ekta backup script 4 second run kore exit korlo; 15s scrape interval ota miss korbe. Ekhane **Pushgateway** use hoy — script exit-er agey metric Pushgateway-te HTTP PUT kore. Warning: Pushgateway metrics expire kore na jotokkhon na delete kora hoy, tai stale metrics theke jete pare; ar Pushgateway-ke service-level metrics-er proxy banaben na.
2. **NAT / Firewall / Edge / Serverless (AWS Lambda):** Target-er kono reachable HTTP port nai. Ekhane **Prometheus Remote Write** ba **OTLP HTTP Push** (OpenTelemetry Collector -> Mimir / Prometheus OTLP receiver) use kora hoy.

### 3.3 TSDB Internals: Head Block, WAL, Gorilla Compression & Compaction

Prometheus-er local storage engine ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)) LSM-like time-partitioned TSDB. Etar internal lifecycle bujhle memory tuning easy hoye jay:

```mermaid
flowchart TD
    IN["Incoming Scraped Samples"] --> HEAD["In-Memory Head Block (Active 2h Window)"]
    IN --> WAL["Write-Ahead Log (WAL Segments on Disk)"]
    HEAD -->|"Every 2 Hours"| COMPACT["Compactor (Gorilla XOR + Delta-of-Delta)"]
    COMPACT --> BLK["Immutable Disk Block (Chunks + Inverted Index)"]
    BLK -->|"Background Merge"| MERGED["Larger Compacted Blocks (Up to 10% Retention)"]
    MERGED -->|"Past Retention (e.g. 15d)"| DEL["Block Deletion"]
```

1. **Write-Ahead Log (WAL):** Protita sample RAM-e jawar agey sequential disk WAL-e append hoy (`wal/` folder, 128MB segments). Prometheus crash korle restart-e WAL replay kore last 2–3 hours-er data recover kore.
2. **In-Memory Head Block & Inverted Index:** Active series-gulo RAM-e 120-sample XOR-compressed chunks hishebe thake. Label lookup fast korar jonno Prometheus ekta **Inverted Index** (posting lists) maintain kore — e.g., `status="500"` -> `[series_id_12, series_id_49, ...]`.
3. **Gorilla Compression:** Timestamp-gulo **delta-of-delta** encoding (15s interval hole delta-of-delta `0`, matro 1 bit!) ar float64 values **XOR** compression use kore. Result: average **1.37 to 2.0 bytes per sample** on disk! 1 million active series 15s scrape-e per second ~66,667 samples ingest kore — disk write rate matro ~130 KB/sec, kintu RAM consumption ~3–4 GB (approx 3–4 KB per active series Head + Index overhead).
4. **Compaction:** Protita 2-hour block immutable. Background compactor choto block-gulo merge kore boro block banay (e.g., 2h -> 6h -> 18h) ebong retention window paar hole purono block directory-ta single `rm` operation-e delete kore (zero fragmentation).

### 3.4 PromQL Essentials: Vectors, Rates, Quantiles, and Matching

PromQL holo functional query language ja char dhoroner data type niye kaj kore: **Instant Vector** (protita series-er ekta latest value), **Range Vector** (last `N` minutes-er raw samples array, e.g. `[5m]`), **Scalar** (single float), ebong **String**.

Key mechanics jeigulo protita engineer-er jana mandatory:

- **`rate(metric[5m])` vs `irate(metric[5m])` vs `increase(metric[5m])`:**
  - `rate()` range window-er first o last sample-er moddhe per-second average rate calculate kore (counter reset adjust kore + boundary extrapolation kore). Alerting ar slow-moving trends-er jonno `rate()` standard. Rule of thumb: range window must be **at least 4x `scrape_interval`** (15s scrape -> minimum `[1m]`, recommended `[5m]`), jate ekta scrape fail korleo minimum 2-ta sample thake.
  - `irate()` (instant rate) sudhu range-er **last 2 samples** dekhe. Fast-moving spiky dashboard-e bhalo, kintu **alerting-e kokhono `irate()` use korben na** — short spike miss korte pare ba noisy false page debe.
  - `increase(m[1h])` holo `rate(m[1h]) * 3600` — total count increase ber korte (extrapolation-er karone fractional number like `4.23` dekhte paren, ja normal).
- **`histogram_quantile(0.99, ...)`:**
  Always `sum by (le, service) (rate(http_request_duration_seconds_bucket[5m]))` korar por `histogram_quantile` chalaben. `le` label drop kore dile query NaN ba empty return korbe! Mind it: histogram quantile linear interpolation kore bucket boundary-r moddhe — tai bucket boundary jodi `[0.1, 1.0]` hoy ar shob request 150ms-e shesh hoy, p99 overestimate hoye ~990ms dekhabe!
- **Vector Matching (`on`, `ignoring`, `group_left`, `group_right`):**
  Duta vector divide korte (jemon error rate = 5xx / total requests) label set exactly match korte hoy. Extra metadata join korte (jemon `kube_pod_info` theke `node` label ana) `on(pod) group_left(node)` use kora hoy many-to-one join-er jonno.

### 3.5 Recording Rules: Pre-Computing Expensive Queries

Dhorun apnar Grafana SLO dashboard-e 12-ta panel ache, ar protita panel 50,000 histogram series-er opor `histogram_quantile(0.99, sum by (le, service) (rate(...[5m])))` chalay. 20 jon engineer incident-er shomoy dashboard khulle Prometheus-e 240-ta heavy query ekshathe hit korbe ar CPU 100% e chole jabe.

**Recording Rules** holo pre-computed PromQL queries ja Prometheus background-e every `evaluation_interval` (e.g. 15s or 30s) run kore result-take notun time series hishebe TSDB-te save kore rakhe.

Official Prometheus naming convention holo `level:metric:operations`:
- `level`: Aggregation level (e.g., `job`, `namespace`, `service_route`)
- `metric`: Original metric name (e.g., `http_requests`)
- `operations`: Applied functions separated by underscores (e.g., `rate5m`, `p99_latency`)

Example: `service:http_request_duration_seconds:p99_5m`. Dashboard tokhon 50,000 raw series scan na kore sudhu 10-ta pre-computed series read kore — query time **8 seconds theke 12 milliseconds**-e neme ashe!

### 3.6 Label Cardinality Control: Preventing OOM Death

**Cardinality** holo ekta metric-er shob unique label combination-er total count. Protita unique label set Prometheus-e ekta separate time series create kore.

Math-ta dekhen:
```text
http_requests_total labels:
  method (4 values: GET, POST, PUT, DELETE)
  status_code (6 values: 200, 201, 400, 401, 404, 500)
  route (30 normalized paths)
  pod (50 replicas)

Total series = 4 * 6 * 30 * 50 = 36,000 series  --> Healthy (~120 MB RAM)
```
Ebar jodi kono developer bhule `user_id` (1,000,000 users) ba raw URL `/users/982341/orders` label hishebe add kore:
```text
Total series = 4 * 6 * 1,000,000 * 50 = 1,200,000,000 series --> Instant OOM Crash!
```
Emonki series-gulo ekbar-i scrape holeo Head block-e 2–3 ghonta RAM dhore rakhe (**cardinality churn**). High churn (jemon ephemeral container IDs ba trace IDs label-e deya) inverted index bloat kore ebong garbage collection freeze koray.

**Four-Layer Cardinality Defense Strategy:**
1. **Bounded Labels Only:** Label value domain always bounded o small hote hobe (HTTP status class `2xx/4xx/5xx`, normalized route template `/api/v1/orders/:id`, region, tier). Unbounded values (`user_id`, `request_id`, `ip_address`, `email`, raw SQL query) belong in **Logs** or **Traces** (or Prometheus **Exemplars**), never in metric labels.
2. **Route Normalization at Instrumentation:** HTTP router-er matched pattern (`/orders/:id`) use korun, raw `req.URL.Path` kokhono noy. Unmatched 404 scanner bots (`/wp-admin`, `/.env`) sob `route="UNMATCHED"` e collapse korun.
3. **Ingestion-Time Guardrails (`metric_relabel_configs` & `sample_limit`):** Prometheus scrape config-e `sample_limit: 20000` set korun — kono buggy pod 20k+ series expose korle oi target-er scrape fail hobe, kintu baki pura Prometheus server OOM theke bachbe.
4. **Continuous Cardinality Monitoring:** Prometheus TSDB status endpoint (`/api/v1/status/tsdb`) o `prometheus_tsdb_head_series` metric-e alert set korun jate sudden series spike 5 minute-er moddhei dhora pore.

### 3.7 Long-Term Storage: Thanos vs Grafana Mimir

Single Prometheus instance vertically scale kore comfortably ~5–10 million active series porjonto (64–128 GB RAM). Kintu enterprise scale-e tin-ta problem ashe: (1) Single server failure mane gap in data (HA dorkar), (2) 50-ta Kubernetes cluster-er global view dorkar, (3) 1–3 bochorer historical compliance/capacity data rakhte hobe.

Ei problem solve kore duta dominant open-source architecture: **Thanos** ebong **Grafana Mimir** (Cortex-er successor).

**1. Thanos (Pull-First, Sidecar Architecture):**
- Protita existing Prometheus pod-er sathe ekta **Thanos Sidecar** container chole.
- Sidecar protita 2-hour TSDB block S3/GCS object storage-e upload kore ebong recent 2-hour data-r jonno gRPC StoreAPI expose kore.
- **Thanos Querier** stateless query layer: Grafana-r query ashle shey live Sidecars (recent data) + **Thanos Store Gateway** (historical S3 blocks) theke parallel fetch kore, HA Prometheus replica pair-er duplicate sample **deduplicate** kore result dey.
- **Thanos Compactor** background-e S3 blocks compact o **downsample** kore (raw 15s -> 5m resolution after 40 days -> 1h resolution after 180 days), jate 1-year range query 2 second-e chole.
- *Best for:* Existing Prometheus fleet-e minimal architecture disruption, pull model maintain kore global view & S3 retention add kora.

**2. Grafana Mimir (Push-First, Horizontally Scalable Microservices):**
- Local Prometheus servers lightweight agent mode-e (`--enable-feature=agent`) chole — local TSDB block store na kore WAL theke **`remote_write`** diye Mimir cluster-e stream kore.
- Mimir microservices-e split kora: **Distributor** (validates, rate-limits, enforces per-tenant cardinality limits, hashes series via [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)), **Ingester** (holds 2h Head blocks in memory with replication factor 3, flushes to S3), **Compactor** (merges S3 blocks), **Store-Gateway** & **Query-Frontend** (splits long queries into parallel day-sized shards + caches results in Memcached/Redis).
- *Best for:* Massive scale (100M+ to 1B+ active series), strict multi-tenancy (SaaS or multi-team isolation with per-tenant `max_global_series_per_user`), and sub-second parallelized long-range queries.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Go HTTP Instrumentation with Cardinality-Safe Labels & Custom Buckets

Nicher Go production middleware-tite `prometheus/client_golang` use kore RED metrics (Counter, Gauge, Histogram) instrument kora hoyeche. Kheyal korun kivabe `chi.RouteContext` diye raw URL path-er poriborte normalized route template neya hoyeche, unmatched 404 paths `"UNMATCHED"` e collapse kora hoyeche, ebong `/metrics` endpoint-e timeout-shoho separate admin server chalano hoyeche jate public internet theke metrics scrape na hoy.

```go
package observability

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

const (
	metricsNamespace     = "checkout"
	metricsReadTimeout   = 5 * time.Second
	metricsWriteTimeout  = 10 * time.Second
	unmatchedRouteLabel  = "UNMATCHED"
)

// Custom SLO-aligned histogram buckets (in seconds) covering 5ms to 5s.
// Avoid default buckets if your SLO target (e.g., 250ms) falls wide between boundaries.
var httpDurationBuckets = []float64{
	0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0,
}

type HTTPMetrics struct {
	requestsTotal   *prometheus.CounterVec
	requestDuration *prometheus.HistogramVec
	inFlightGauge   prometheus.Gauge
}

func NewHTTPMetrics(reg prometheus.Registerer) *HTTPMetrics {
	factory := promauto.With(reg)
	return &HTTPMetrics{
		requestsTotal: factory.NewCounterVec(prometheus.CounterOpts{
			Namespace: metricsNamespace,
			Name:      "http_requests_total",
			Help:      "Total number of HTTP requests partitioned by method, route template, and status class.",
		}, []string{"method", "route", "status_code"}),

		requestDuration: factory.NewHistogramVec(prometheus.HistogramOpts{
			Namespace: metricsNamespace,
			Name:      "http_request_duration_seconds",
			Help:      "HTTP request latency distribution in seconds.",
			Buckets:   httpDurationBuckets,
		}, []string{"method", "route"}),

		inFlightGauge: factory.NewGauge(prometheus.GaugeOpts{
			Namespace: metricsNamespace,
			Name:      "http_requests_in_flight",
			Help:      "Current number of HTTP requests actively being processed.",
		}),
	}
}

type statusRecorder struct {
	http.ResponseWriter
	statusCode int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.statusCode = code
	sr.ResponseWriter.WriteHeader(code)
}

// Middleware instruments incoming requests while strictly bounding label cardinality.
func (m *HTTPMetrics) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		m.inFlightGauge.Inc()
		defer m.inFlightGauge.Dec()

		rec := &statusRecorder{ResponseWriter: w, statusCode: http.StatusOK}
		next.ServeHTTP(rec, r)

		// Extract normalized route pattern (e.g. "/v1/orders/{id}"), never raw r.URL.Path.
		routePattern := unmatchedRouteLabel
		if rctx := chi.RouteContext(r.Context()); rctx != nil {
			if pattern := rctx.RoutePattern(); pattern != "" {
				routePattern = pattern
			}
		}

		duration := time.Since(start).Seconds()
		status := strconv.Itoa(rec.statusCode)

		m.requestsTotal.WithLabelValues(r.Method, routePattern, status).Inc()
		m.requestDuration.WithLabelValues(r.Method, routePattern).Observe(duration)
	})
}

// StartMetricsServer exposes /metrics on an internal-only port (e.g. "127.0.0.1:9091").
func StartMetricsServer(ctx context.Context, addr string, reg *prometheus.Registry) *http.Server {
	mux := http.NewServeMux()
	mux.Handle("/metrics", promhttp.HandlerFor(reg, promhttp.HandlerOpts{
		MaxRequestsInFlight: 5,
		Timeout:             metricsWriteTimeout,
	}))

	srv := &http.Server{
		Addr:         addr,
		Handler:      mux,
		ReadTimeout:  metricsReadTimeout,
		WriteTimeout: metricsWriteTimeout,
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	return srv
}
```

Ei pattern-e tin-ta production detail kheyal korun:
- `prometheus.Registerer` inject kora hoyeche global default registry hardcode na kore — ete unit test-e duplicate metric registration panic hoy na.
- `httpDurationBuckets` explicit vabe SLO boundary (`0.25s`, `0.5s`) er kachakachi dense rakha hoyeche, jate `histogram_quantile` interpolation error kom hoy.
- `status_code` sudhu `requestsTotal` counter-e ache, `requestDuration` histogram-e noy — karon histogram-e 10 buckets × 6 status codes korle cardinality 6x bere jeto bina proyojone.

### Example 2: Prometheus Scrape Config, Cardinality Guardrails, Recording Rules & Remote Write

Nicher YAML config-e dekhen kivabe Kubernetes pod discovery, `sample_limit` protection, unwanted high-cardinality label drop (`metric_relabel_configs`), recording rules, ebong Mimir `remote_write` production-e configure kora hoy.

```yaml
# prometheus.yml — Production scrape, cardinality guardrails, and remote write
global:
  scrape_interval: 15s
  scrape_timeout: 10s
  evaluation_interval: 15s
  external_labels:
    cluster: "prod-ap-south-1"
    env: "production"

rule_files:
  - "/etc/prometheus/rules/checkout-recording-rules.yml"

scrape_configs:
  - job_name: "checkout-api"
    # Hard safety cap: reject scrape if a single buggy pod emits > 15,000 series
    sample_limit: 15000
    target_limit: 500
    label_limit: 30
    label_value_length_limit: 128

    kubernetes_sd_configs:
      - role: pod
        namespaces:
          names: ["checkout"]

    relabel_configs:
      # Only scrape pods explicitly annotated with prometheus.io/scrape: "true"
      - source_labels: [__meta_kubernetes_pod_annotation_prometheus_io_scrape]
        action: keep
        regex: "true"
      # Preserve clean service & pod labels for PromQL grouping
      - source_labels: [__meta_kubernetes_pod_label_app]
        target_label: service
      - source_labels: [__meta_kubernetes_pod_name]
        target_label: pod

    metric_relabel_configs:
      # Drop overly verbose Go runtime metrics not needed in dashboards
      - source_labels: [__name__]
        regex: "go_gc_heap_.*"
        action: drop
      # Defensive guard: strip accidental high-cardinality labels if a dev ships one
      - regex: "(user_id|session_id|request_id|trace_id)"
        action: labeldrop

remote_write:
  - url: "https://mimir-gateway.internal.example.com/api/v1/push"
    remote_timeout: 30s
    headers:
      X-Scope-OrgID: "checkout-team"
    queue_config:
      capacity: 10000
      max_shards: 50
      min_shards: 4
      max_samples_per_send: 2000
      batch_send_deadline: 5s
      min_backoff: 30ms
      max_backoff: 5s
```

Ebar companion recording rules file (`/etc/prometheus/rules/checkout-recording-rules.yml`), ja expensive histogram ar error-rate calculation-gulo every 15 seconds pre-compute kore rakhe:

```yaml
# checkout-recording-rules.yml — Pre-aggregated RED metrics following level:metric:operations
groups:
  - name: checkout_red_aggregations
    interval: 15s
    rules:
      # 1. Request Rate per service and route (5m smoothing window)
      - record: service_route:checkout_http_requests:rate5m
        expr: |
          sum by (service, route) (
            rate(checkout_http_requests_total[5m])
          )

      # 2. 5xx Error Ratio per service (returns 0.0 to 1.0, safe against division by zero via clamp_min)
      - record: service:checkout_http_errors:ratio5m
        expr: |
          sum by (service) (
            rate(checkout_http_requests_total{status_code=~"5.."}[5m])
          )
          /
          clamp_min(
            sum by (service) (
              rate(checkout_http_requests_total[5m])
            ),
            1e-9
          )

      # 3. Pre-aggregated Histogram Bucket Rates (preserves 'le' for downstream quantiles)
      - record: service_route:checkout_http_duration_seconds_bucket:rate5m
        expr: |
          sum by (le, service, route) (
            rate(checkout_http_request_duration_seconds_bucket[5m])
          )

      # 4. Pre-computed p99 Latency per service and route
      - record: service_route:checkout_http_duration_seconds:p99_5m
        expr: |
          histogram_quantile(
            0.99,
            service_route:checkout_http_duration_seconds_bucket:rate5m
          )
```

Kheyal korun Rule #3 ebong Rule #4 kivabe layered kora hoyeche: protome bucket-level rate pre-aggregate hoy (`le` label preserve kore), tarpor oi pre-computed series theke p99 calculate hoy. Ete p50, p95, ar p99 tintai fast compute kora jay without re-scanning raw pod-level buckets.

### Example 3: Production PromQL Query Pack (RED, SLO Burn Rate & Cardinality Audit)

Nicher PromQL queries-gulo incident debugging ebong TSDB health audit-e everyday kaaje lage:

```text
# 1. Global p95 and p99 latency across all pods for POST /v1/orders (using raw histogram)
histogram_quantile(
  0.99,
  sum by (le) (
    rate(checkout_http_request_duration_seconds_bucket{route="/v1/orders/{id}", method="POST"}[5m])
  )
)

# 2. 5xx Error Percentage using pre-computed recording rule (instant query, < 10ms)
100 * service:checkout_http_errors:ratio5m{service="checkout-api"}

# 3. Multi-Window SLO Error Budget Burn Rate (99.9% SLO -> 0.001 error budget)
# Fires when 1-hour burn rate > 14.4x AND 5-minute burn rate > 14.4x (burns 2% monthly budget in 1h)
(
  sum(rate(checkout_http_requests_total{status_code=~"5.."}[1h]))
  /
  sum(rate(checkout_http_requests_total[1h]))
) > (14.4 * 0.001)
and
(
  sum(rate(checkout_http_requests_total{status_code=~"5.."}[5m]))
  /
  sum(rate(checkout_http_requests_total[5m]))
) > (14.4 * 0.001)

# 4. Join Pod CPU usage with Kubernetes Node metadata via group_left
sum by (pod, node) (
  rate(container_cpu_usage_seconds_total{namespace="checkout"}[5m])
  * on (pod) group_left (node)
  kube_pod_info{namespace="checkout"}
)

# 5. Cardinality Audit: Top 10 metrics creating the most active time series in TSDB
topk(10, count by (__name__) ({__name__=~".+"}))

# 6. Target Health Audit: List all scrape targets currently down for more than 2 minutes
up == 0 and (up offset 2m == 0)
```

Query #3 holo Google SRE workbook-er multi-window burn rate pattern ([SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)): short window (`5m`) ensure kore incident-ta ekhono active ache, ar long window (`1h`) ensure kore transient 10-second blip-e on-call engineer raat 3 tay wake up hobe na. Query #5 apnake 2 second-e bole debe kon metric-ta apnar Prometheus RAM kheye felche.

## 5. System Designer's Trade-offs

Metrics architecture choose korar shomoy apnake operational simplicity, horizontal scalability, retention cost, ar query latency-r moddhe balance korte hoy.

| Dimension | Standalone Prometheus | Prometheus + Thanos Sidecar | Prometheus Agent + Grafana Mimir | Managed Metrics (Datadog / AMP) |
|---|---|---|---|---|
| **Ingestion Model** | Pull (HTTP scrape) | Pull + 2h S3 block upload | Pull locally + Push via `remote_write` | Push / Agent / Remote Write |
| **Max Active Series** | ~5M–10M per node (vertical) | 10M–100M+ across clusters | 100M–1B+ (horizontal sharding) | Virtually unlimited (quota-based) |
| **Retention Horizon** | 15–30 days (local SSD) | Multi-year (S3 + downsampling) | Multi-year (S3 + compaction) | 13–15 months typical |
| **HA & Deduplication** | Pair of identical Proms (no unified view) | Built-in Querier deduplication | Built-in Distributor/Ingester HA (RF=3) | Fully managed HA |
| **Multi-Tenancy** | None (single namespace) | Soft (via Receiver / labels) | Strict native (`X-Scope-OrgID` + per-tenant limits) | Built-in orgs/RBAC |
| **Operational Complexity** | Low (single binary) | Medium (Sidecar, Store, Compactor, Querier) | High (microservices + Memcached + S3) | Minimal (SaaS / Cloud managed) |
| **Cost Profile** | Lowest (compute + SSD only) | Low (cheap S3 storage) | Medium (compute + S3, great cost at huge scale) | High (custom metric cardinality fees) |

### When to use Prometheus (and its ecosystem)
- Cloud-native, Kubernetes, ba dynamic microservice infrastructure jekhane pods/containers frequently scale up-down hoy ebong service discovery automatic target track korte pare.
- Real-time alerting, SLO burn-rate tracking, infrastructure/runtime monitoring, ebong RED/USE dashboards dorkar.
- Predictable infrastructure cost chan — open-source Prometheus + Thanos/Mimir S3 storage cost SaaS vendor-er custom metric pricing-er 1/5th to 1/10th hoy.

### When NOT to use Prometheus
- **100% Exact Billing or Financial Accounting:** Prometheus scraping eventual o lossy (ekta scrape timeout hole ba counter reset extrapolate korle 0.1% variance hote pare). Revenue/billing event ledger-e store korun (PostgreSQL / Kafka), Prometheus-e noy.
- **High-Cardinality Per-User Analytics:** "User ID 849201 last week koyta button click korche" — ei dhoroner unbounded-dimension query OLAP warehouse (ClickHouse / BigQuery) ba structured logs-er kaj.
- **Sub-Second High-Frequency Trading Telemetry:** Microsecond-level tick data-r jonno 15s scrape interval too coarse; specialized ring-buffer telemetry use korun.

### Pros
- **Pull-based Resilience:** Target down hole automatic `up == 0` detection; monitoring system slow hole app crash kore na.
- **Ultra-Efficient Storage:** Gorilla XOR + delta-of-delta compression-e ~1.5–2 bytes/sample.
- **Expressive PromQL:** Time-series algebra, label matching, histogram quantiles, ar recording rules ekta single language-e.
- **Ecosystem Ubiquity:** Kubernetes, Envoy, PostgreSQL, Redis, Kafka, Nginx — sobar official exporter o native `/metrics` support ache.

### Cons
- **Cardinality Fragility:** Ekta rogue unbounded label pura Prometheus instance OOM-kill kore dite pare if guardrails missing.
- **Single-Node Scalability Ceiling:** Local Prometheus horizontally shard hoy na out-of-the-box; boro scale-e Thanos ba Mimir-er operational complexity nite hoy.
- **Classic Histogram Precision vs Cost:** Beshi bucket dile cardinality bare, kom bucket dile quantile interpolation inaccurate hoy (Native Histograms eta solve korche, kintu migration lagbe).

### Alternatives
- **VictoriaMetrics:** Drop-in Prometheus-compatible TSDB (Go-te lekha) ja often 2–4x kom RAM o disk use kore ebong cluster mode-e Mimir-er cheye operationally simpler.
- **OpenTelemetry Metrics + OTLP Backends:** Vendor-neutral push/pull SDK jeta metrics, traces, ar logs ekta unified pipeline-e pathay (Prometheus 3.0 natively OTLP ingestion support kore).
- **Datadog / New Relic / AWS Managed Prometheus (AMP):** Team size choto hole ba dedicated observability SRE na thakle managed service operational burden komay — tobe custom metric cardinality bill strictly monitor korte hobe.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Unbounded Label Cardinality Explosion (OOMKill Loop)
- **Symptom:** Prometheus pod bar-bar `OOMKilled` (exit code 137) hoye restart hocche, WAL replay korte 15 minute lagche, ebong query latency 30s+ e chole geche.
- **Root Cause:** Kono developer HTTP middleware-e `user_id`, `order_id`, ba raw URL path (`/users/12345`) label hishebe add koreche, jeta 20,000 series theke hothat 8,000,000 active series create kore RAM Head block ar Inverted Index fill kore feleche.
- **Fix:** Application-e route template normalize korun (`/users/:id`), Prometheus scrape config-e `sample_limit` o `metric_relabel_configs` (`labeldrop`) enforce korun, ebong `prometheus_tsdb_head_series` sudden growth-e alert bosan.

### Pitfall 2: Using `irate()` for Alerting or Too-Small `rate()` Windows
- **Symptom:** High-severity error-rate alerts either silent thakche major outage-er shomoy, othoba 15 second por por flapping (firing -> resolved -> firing) korche.
- **Root Cause:** `irate()` sudhu last 2 scrape sample dekhe (so ekta transient spike-e false page dey, abar scrape jitter hole real trend miss kore). Onnodike `rate(metric[15s])` with `15s` scrape interval-e window-te sudhu 1-ta sample porle PromQL empty result return kore!
- **Fix:** Alerting-e always `rate()` use korun ebong range window **at least 4x `scrape_interval`** rakhun (15s scrape -> `[1m]` minimum, `[5m]` standard). Alert rules-e `for: 2m` ba multi-window burn rate add korun.

### Pitfall 3: Averaging Pre-Calculated Quantiles or Misconfigured Histogram Buckets
- **Symptom:** Users complain korche checkout 3 second lagche, kintu Grafana dashboard-e "Average p99 latency = 320ms" green dekhacche; othoba sob request 150ms holeo p99 950ms dekhacche.
- **Root Cause:** (a) Summary metric-er `quantile="0.99"` pod-gulo across `avg()` kora hoyeche (mathematically invalid). (b) Classic histogram-er bucket boundary `[0.1, 1.0, 5.0]` rakha hoyeche, tai 150ms request `le="1.0"` bucket-e porle `histogram_quantile` linearly interpolate kore ~990ms estimate korche.
- **Fix:** Multi-pod service-e Summary bad diye Histogram use korun, `sum by (le)` kore server-side `histogram_quantile` chalaben, ebong bucket boundaries apnar SLO threshold-er ashepashe dense rakhun (ba Prometheus Native Histograms enable korun).

### Pitfall 4: Pushgateway Abuse for Microservices & Stale Ghost Metrics
- **Symptom:** Ekta batch job 3 din agey fail hoyechilo, ekhon ar cholche na, kintu "Job Failed" alert 3 din dhore continuously fire korche; othoba 50-ta microservice Pushgateway-te push koray Pushgateway bottleneck hoye geche.
- **Root Cause:** Pushgateway metrics memory-te forever hold kore rakhe jotokkhon na explicit HTTP `DELETE` kora hoy — shey pod down hole `up == 0` o janate pare na.
- **Fix:** Pushgateway strictly short-lived batch/cron jobs-er jonno limit korun; job completion timestamp (`job_last_success_unixtime`) export kore `time() - job_last_success_unixtime > 3600` diye staleness alert banan. Always-running services-e direct pull scraping ba OTLP/Remote Write use korun.

### Pitfall 5: Heavy Unbounded Grafana Queries Crashing Prometheus
- **Symptom:** Kono engineer Grafana-te time picker "Last 30 days" select korlo ar 15-ta panel ekshathe reload holo — sathe sathe Prometheus query engine freeze hoye alert evaluation miss korlo.
- **Root Cause:** Raw pod-level histogram series-er opor 30-day range query chalale millions of chunks disk theke decompress korte hoy without pre-aggregation.
- **Fix:** Frequently queried SLO/RED panels-er jonno **Recording Rules** create korun, Prometheus startup flags-e `--query.max-samples=50000000` o `--query.timeout=30s` set korun, ebong long-range historical queries Thanos/Mimir Query-Frontend (query splitting + caching) diye serve korun.

### 1-Minute Cheat Sheet

- **Metrics vs Logs:** Metrics = compact numeric aggregates (`~1.5–2 bytes/sample` compressed) for real-time health, alerting, and trends; storage scales with **unique series count**, not traffic volume.
- **4 Metric Types:** **Counter** (only increases, use `rate()`/`increase()`), **Gauge** (goes up & down, current snapshot), **Histogram** (aggregatable buckets for fleet p95/p99), **Summary** (client-side quantiles, NEVER average across pods).
- **Pull vs Push:** Default to Prometheus **Pull** (auto `up` health check + natural backpressure); use **Pushgateway** only for short-lived batch jobs, and **Remote Write / OTLP** for NAT/edge/serverless or Mimir ingestion.
- **TSDB Memory Rule:** Budget ~3–4 KB RAM per active time series for Head block + Inverted Index; WAL protects recent 2h data before immutable 2h disk block compaction.
- **PromQL Rate Rule:** Always use `rate()` (not `irate()`) in alerts, with a window **at least 4x `scrape_interval`** (e.g., `[5m]` for 15s scrapes).
- **Histogram Quantile Rule:** Always preserve the `le` label inside `sum by (le, ...)` before calling `histogram_quantile(0.99, ...)`, and align bucket edges tightly around your SLO targets (or adopt Native Histograms).
- **Recording Rules:** Pre-compute expensive multi-pod aggregations following `level:metric:operations` naming to drop dashboard latency from seconds to milliseconds.
- **Cardinality Defense:** Never put `user_id`, `request_id`, IP, or raw URL paths in labels; normalize routes at middleware and enforce `sample_limit` + `metric_relabel_configs` at Prometheus ingestion.
- **Thanos vs Mimir:** Pick **Thanos Sidecar** to add S3 retention, downsampling, and global deduplicated views onto existing Prometheus servers with minimal churn; pick **Grafana Mimir** for 100M+ series, strict multi-tenancy, and horizontally sharded `remote_write` scale.
- **Never Use Metrics for Exact Billing:** Scraping is best-effort and extrapolation-based; use transactional databases or durable event logs for financial accounting.
