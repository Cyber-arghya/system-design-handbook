---
title: "Logging at Scale"
description: "Design high-throughput structured logging pipelines with correlation IDs, Fluent Bit, Loki or Elasticsearch, sampling, retention tiers, and PII redaction."
---

# Logging at Scale

> Ei module e apni shikhben kivabe unstructured `console.log` theke beriye production-grade structured JSON logging, distributed correlation IDs, centralized Fluent Bit pipelines, smart sampling, retention tiering, ar automated PII redaction design korte hoy — jate 100k RPS e apnar logging stack crash na kore abong cloud bill 10x na bare.

**Prerequisites:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) · [Search Engines: Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) · [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) · [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun raat 3 tay apnar checkout service e payment failure rate 0.1% theke hothat 8% e jump korlo. Apni incident bridge e dhuke dekhen production e 120 ta Kubernetes pod choltese, ar ekta single checkout request API Gateway theke shuru kore Auth, Cart, Inventory, Payment, ar Notification — mot 6 ta microservice touch kore. Ekhon jodi apni SSH kore protita container e `grep "payment failed" /var/log/app.log` chalate jan, tahole 3 ta boro somoshya hobe: prothomoto, auto-scaling er karone je pod tay error hoisilo sheta hoyto 5 minute agei terminate hoye geche; ditiyoto, plain-text string log e kon user, kon order, ar kon request er sathe error ta linked sheta khuje pawa impossible; tritiyoto, 120 ta node e grep korte korte apnar MTTR (Mean Time to Recovery) 5 minute theke 2 ghontay chole jabe.

Ekta simple analogy bhabun. Ekta international airport e protidin 200,000 baggage move kore. Jodi baggage handler ra protita bag er opor hater lekha chithi lagato ("Rahim er lal bag, flight delay hoise"), tahole kono bag hariye gele khuje ber korte din par hoye jeto. Tar poriborte airport ki kore? Protita bag e ekta standardized machine-readable barcode tag (structured schema) lagay jekhane unique bag ID (correlation ID) thake, protita checkpoint e automated scanner sheta central conveyor belt (log pipeline) diye central database e pathay, ar sensitive passenger details barcode er baire open rakhe na (PII redaction).

Small startup stage e jokhon matro 2 ta server ar 50 RPS thake, tokhon plain-text logging ba direct disk e write kora chole jay. Kintu scale barle ei naive approach 4 bhabe bhenge pore:

- **Unparseable text chaos:** Regex diye unstructured log parse kora CPU-heavy ebong brittle. Ekjon developer log message er phrasing change korlei apnar alerting dashboard bhenge jay.
- **Lost request lineage:** Microservices ar async queue er moddhe ekta user request 15 ta hop cross kore. Correlation ID na thakle apni duita concurrent request er interleaved log lines alada korte parben na.
- **Runaway storage and ingest cost:** Bhebe dekhun — apnar system e 50,000 RPS traffic, ar protita request jodi average 4 ta log line generate kore (protita 500 bytes, mane request proti 2 KB), tahole ingest rate daray `50,000 * 2 KB = 100 MB/sec`, ja dine **8.64 TB/day** ebong mashe **259 TB/month**! Full-text index korle storage overhead aro 1.5x–2x bare. Emon onek company ache jader observability bill tader core production compute bill er cheye beshi hoye jay.
- **Compliance and security disasters:** Ekjon engineer debugging er jonno `logger.info("User payload:", req.body)` likhe dilo, ar shekhane password, credit card PAN, national ID, ba JWT token clear-text e log hoye gelo. Ei log gulo 90 din dhore third-party log vendor ba S3 bucket e thakle seta direct GDPR, PCI-DSS, ar SOC 2 violation.

Real-world systems e — jemon Stripe, Shopify, Uber, ba Netflix — logging shudhu debugging er tool na; eta ekta high-throughput, fault-tolerant data pipeline ja application er hot path ke slow na korei billions of events/day process kore. Metric diye apni janen *something is broken* ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)), trace diye janen *where time was spent* ([Distributed Tracing](/track-13-observability/04-distributed-tracing)), ar structured logs apnake bole *exactly why it broke* with full domain context.

## 2. Architecture & Visual Diagram

Production-grade centralized logging pipeline e application code kokhonoi direct Elasticsearch, Loki, ba external SaaS endpoint e synchronous HTTP call kore log pathay na. Karon network blip ba log backend slow hole apnar user-facing API latency spike korbe ba thread pool exhaust hoye jabe. Tar poriborte amra decoupled, multi-stage pipeline use kori: **App stdout → Node Agent (Fluent Bit) → Durable Buffer (Kafka) → Log Aggregator/Router → Tiered Storage (Hot/Warm/Cold)**.

```mermaid
flowchart LR
    subgraph Node["Kubernetes Worker Node"]
        AppA["Order Service (JSON stdout)"]
        AppB["Payment Service (JSON stdout)"]
        CRI["Container Runtime Logs (/var/log/pods)"]
        FB["Fluent Bit DaemonSet (Parse + Redact + Buffer)"]
        AppA --> CRI
        AppB --> CRI
        CRI --> FB
    end

    subgraph Buffer["Ingestion Buffer Tier"]
        Kafka["Kafka Cluster (logs.raw topic)"]
        Agg["Log Router (Vector / OTel Collector)"]
        FB --> Kafka
        Kafka --> Agg
    end

    subgraph Storage["Query and Retention Tier"]
        Loki["Grafana Loki (Hot 7d - Labels + Chunks)"]
        ES["Elasticsearch / OpenSearch (Hot 14d - Full-Text)"]
        S3["Object Storage S3 (Cold Parquet 1y-7y)"]
        Agg -->|"High-volume app logs"| Loki
        Agg -->|"Security and audit logs"| ES
        Agg -->|"Compliance archive"| S3
    end

    UI["Grafana / Kibana UI (Query + Alerts)"]
    Loki --> UI
    ES --> UI
    S3 -->|"Ad-hoc Athena / Trino"| UI
```

### Architecture Walkthrough

1. **Decoupled Emission (Node Layer):** Protita microservice containerized environment e single-line JSON format e `stdout` ebong `stderr` e log write kore ([Docker & Containers](/track-11-devops-cloud/02-docker-and-containers)). Container runtime (`containerd` ba `CRI-O`) automatically log rotation manage kore `/var/log/pods/` e file write kore. Application process log shipping er kono responsibility ney na.
2. **Lightweight Collection (DaemonSet Agent):** Protita Kubernetes worker node e ekta lightweight agent — jemon **Fluent Bit** (C te lekha, ~15–30 MB RAM) ba **Vector** (Rust te lekha) — DaemonSet hishebe chole ([Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)). Eta node er pod log files tail kore, Kubernetes metadata (`namespace`, `pod_name`, `container_name`) enrich kore, defensive PII redaction chalay, ar disk-backed filesystem buffer use kore downstream e batch push kore.
3. **Shock Absorber (Kafka Buffer):** Sudden traffic spike ba incident storm e (jokhon protita request error throw korche ar log volume 10x bere geche), direct storage e push korle Elasticsearch ba Loki crash korbe. Majhkhane [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) rakhle spike absorb hoy, ar log backend maintenance er somoy 24–72 hours porjonto logs safely durable thake.
4. **Routing, Sampling & Tiered Storage:** Aggregator tier (Vector ba OpenTelemetry Collector) logs ke content onujayi route kore: high-volume operational logs low-cost **Grafana Loki** te jay, rich full-text search dorkar emon security/audit logs **Elasticsearch/OpenSearch** e jay, ar compliance er jonno 100% raw-redacted archive Parquet format e **S3** te dump hoy.

## 3. Deep Dive & Working Mechanism

Ekhon cholun protita core subtopic er bhitorer engineering mechanics, real numbers, ar edge cases step-by-step bujhi.

### 3.1 Structured Logging (JSON) & Canonical Log Lines

Plain-text logging (`2026-04-12 10:15:02 ERROR Failed to charge user 4821 for order 9921 amount 49.99: timeout`) manush er porar jonno bhalo, kintu machine query er jonno disaster. Structured logging e protita event ekta typed key-value JSON object hishebe single line (NDJSON — Newline Delimited JSON) e emit hoy.

Ekhane 3 ta critical engineering rule follow korte hoy:

1. **Consistent Schema & Field Naming:** Team A jodi `userId`, Team B `user_id`, ar Team C `uid` lekhe, tahole cross-service query kora nightmare hoye jay. Industry standard hishebe **OpenTelemetry Log Data Model** ba **Elastic Common Schema (ECS)** follow korun: fixed top-level fields (`timestamp` in RFC 3339 UTC with millisecond precision, `level`, `service`, `env`, `trace_id`, `span_id`, `request_id`, `msg`, `error.type`, `error.message`).
2. **Strict Type Stability:** Elasticsearch er moto inverted-index store e kono field (`order_id`) jodi ekta service integer `12345` ar arekta service string `"12345"` pathay, tahole **mapping conflict** hoye document drop hoye jay! Tai schema linting ba typed logger wrapper diye field types lock rakhun (numeric IDs o string hishebe pathano onek somoy safer, especially 64-bit Snowflake IDs er khetre jeta JS `Number` precision haray).
3. **Canonical Log Lines (Wide Events):** Ekta HTTP request handle korte giye 12 ta alada `INFO` log line emit korar poriborte ("Request received", "Auth passed", "DB queried", "Cache hit", "Response sent"), Stripe er popularized pattern **Canonical Log Line** (ba **Wide Event**) use korun. Request shesh howar thik age **ekta** rich JSON event emit hoy jekhane `http_method`, `route`, `status_code`, `duration_ms`, `db_query_count`, `db_time_ms`, `cache_hit`, `user_tier`, `error_code` shob thake. Ete log volume 5x–10x kome, ar `SELECT p99(duration_ms) WHERE user_tier='enterprise' AND cache_hit=false` er moto high-cardinality analytical query instant hoy.

**Performance Reality Check:** Synchronous `JSON.stringify` + `console.log` high-RPS service e event loop block korte pare. Node.js e **Pino** (asynchronous sonic-boom buffered stdout writes, ~5x faster than Winston) ar Go te standard library **`log/slog`** ba **`zerolog`** (zero heap allocations per log call) use korle 50,000 logs/sec emit korte 2% er o kom CPU lage.

### 3.2 Log Levels & What to Log

Log level ke jodi discipline diye use na kora hoy, tahole `WARN` noise e bhore jay ar `ERROR` alert fatigue create kore. Production system e protita level er strict contract thaka uchit:

| Level | Exact Meaning | Production Default | What Belongs Here |
|---|---|---|---|
| `TRACE` | Ultra-fine loop/byte-level execution | Disabled (dev/local only) | Wire payloads, parser state transitions, SQL bind params (never in prod) |
| `DEBUG` | Diagnostic flow details for developers | Disabled (toggleable per pod/tenant) | Branch decisions, cache key misses, intermediate state transitions |
| `INFO` | Normal, expected lifecycle and business milestones | Enabled (prefer canonical wide events) | Server startup/shutdown, config loaded, canonical request summary, job completed |
| `WARN` | Recoverable anomaly; request succeeded or degraded gracefully | Enabled (100% kept) | Retry succeeded on attempt 2, fallback to stale cache, approaching rate limit, deprecated API hit |
| `ERROR` | Operation failed for user/job; requires investigation | Enabled (100% kept, drives alerts) | Unhandled exception, DB timeout after retries exhausted, payment gateway 5xx, corrupt message sent to DLQ |
| `FATAL` | Unrecoverable process-level failure; process will exit | Enabled (100% kept, immediate page) | Missing required startup secret, corrupted local state, inability to bind listening port |

**Critical Anti-Patterns to Avoid:**

- **Log-and-Throw Duplication:** Jodi Repository layer e error log kore abar throw koren, Service layer e catch kore abar log kore throw koren, ar HTTP middleware e abar log koren — tahole 1 ta failure 3 ta `ERROR` log create kore! Rule: **wrap errors with context on the way up, log exactly once at the system boundary** (HTTP/gRPC handler ba background worker root).
- **Logging Expected 4xx as `ERROR`:** User vul password dile (`401`) ba invalid email dile (`400`) sheta client error, apnar server er bug na. Egulo `INFO` (or `WARN` on brute-force spike) hishebe log korun; `ERROR` shudhu `5xx` ba server-side invariant violation er jonno rakhun.
- **Dynamic Runtime Level Toggling:** Production e kono specific service ba tenant e bug dhora porle code deploy kore `DEBUG` on kora slow ebong risky. Go er `slog.LevelVar` ba admin-only internal endpoint / feature flag use kore restart charai 10 minute er jonno `DEBUG` enable kore abar auto-revert korar mechanism rakhun.

### 3.3 Correlation & Request IDs Across Distributed Systems

Ekta user jokhon "Place Order" click kore, tokhon request ta API Gateway → Order Service → Kafka → Payment Worker → Notification Worker diye jay. Shob service er log ke eksathe stitch korar jonno **Correlation Context Propagation** dorkar.

```mermaid
sequenceDiagram
    participant Client as Mobile Client
    participant GW as API Gateway
    participant Order as Order Service
    participant Bus as Kafka Topic
    participant Pay as Payment Worker

    Client->>GW: POST /orders (no trace header)
    Note over GW: Generate request_id and W3C traceparent
    GW->>Order: POST /orders (X-Request-ID, traceparent)
    Note over Order: Bind IDs to AsyncLocalStorage / context.Context
    Order->>Bus: Produce OrderCreated (headers: traceparent, request_id)
    Order-->>GW: 202 Accepted (X-Request-ID echoed)
    GW-->>Client: 202 Accepted (X-Request-ID)
    Bus->>Pay: Consume OrderCreated (extract headers)
    Note over Pay: Log payment failure with same trace_id and request_id
```

Mechanism ta 4 ta step e kaj kore:

1. **Edge Generation & Sanitization:** [API Gateway](/track-02-networking/07-proxies-and-api-gateways) (Nginx, Envoy, Kong) incoming request e check kore valid `X-Request-ID` ba W3C `traceparent` header ache kina. External untrusted client theke asha header blindly trust korben na (log injection ba spoofing attack hote pare) — external boundary te fresh UUIDv7 / ULID ([Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation)) generate korun, ba client-supplied ID ke alada `client_request_id` field e rakhun.
2. **In-Process Context Propagation:** Request handler er shuru tei ei IDs gulo implicit request-scoped context e bind korun — Node.js e `AsyncLocalStorage`, Go te `context.Context`, Java te SLF4J `MDC` (careful with thread pools / reactive chains!). Ete protita helper function e manual `requestId` parameter pass korte hoy na; logger automatically current context theke `request_id`, `trace_id`, ar `span_id` inject kore ney.
3. **Cross-Service & Async Boundary Propagation:** Outbound HTTP client (Axios/Undici/Go `http.RoundTripper`) ar gRPC interceptor automatically `traceparent` ebong `X-Request-ID` header attach kore. Async messaging e (Kafka, RabbitMQ, SQS) ei IDs gulo **message headers** (not just payload) e serialize korte hoy, jate consumer process start howar sathe sathei context restore korte pare.
4. **Log-to-Trace Correlation:** W3C Trace Context standard (`traceparent: 00-<32-hex-trace-id>-<16-hex-span-id>-01`) use korar biggest advantage holo Grafana ba Datadog e ekta `ERROR` log line e click korlei direct tar distributed flamegraph trace open hoye jay ([Distributed Tracing](/track-13-observability/04-distributed-tracing)).

### 3.4 Centralized Pipelines: Fluent Bit → Kafka → Loki vs Elasticsearch

Container stdout theke queryable storage porjonto journey tay throughput, memory safety, ar indexing architecture shobcheye critical.

**Step 1 — Node Agent Internals (Fluent Bit):**
Fluent Bit `inotify` (Linux kernel file watcher) use kore `/var/log/containers/*.log` tail kore ebong SQLite checkpoint DB (`tail.db`) e protita file er inode + byte offset store kore. Agent pod restart holeo shey exact offset theke resume kore — zero log duplication ba silent loss (provided container log rotation er age read complete hoy).

**Step 2 — Backpressure & Disk Buffering:**
By default Fluent Bit memory te chunks rakhe (`Mem_Buf_Limit 50MB`). Downstream Kafka ba Loki 5 minute er jonno unreachable hole memory buffer full hoye agent tailing pause kore dey; ei somoy Docker/containerd log file rotate kore delete kore dile **permanent log loss** hoy. Solution holo hybrid filesystem buffering (`storage.type filesystem`, `storage.total_limit_size 2G`) enable kora, jate memory pressure barle chunks local node NVMe te spill kore ebong downstream recover korle gracefully drain hoy ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

**Step 3 — Indexing Model: Elasticsearch vs Grafana Loki vs ClickHouse:**
Log storage engine choose korar aage tader under-the-hood indexing difference bujha mandatory:

- **Elasticsearch / OpenSearch (Full Inverted Index):** Protita log line er *protita word ar field* tokenize kore Lucene inverted index e rakhe. Er fole arbitrary substring ba complex boolean search (`"timeout" AND region:ap-south-1 AND latency_ms:>500`) millisecond e execute hoy. Kintu price ta heavy: raw log 1 TB hole inverted index + replicas miliye disk e **2.5 TB – 3.5 TB** jayga lage, ar indexing e massive JVM heap + CPU burn hoy.
- **Grafana Loki (Label-Only Index + Compressed Chunks):** Loki Prometheus er philosophy follow kore — shey log body index kore **na**! Shudhu low-cardinality stream labels (`service`, `env`, `namespace`, `level`) index kore, ar raw log lines ke gzip/snappy/zstd compress kore immutable **chunks** (1–2 MB blocks) hishebe direct S3/GCS Object Storage e save kore. Storage footprint Elasticsearch er cheye **5x–10x kom** (~15–20% of raw size after compression). Query korar somoy Loki age labels diye stream filter kore, tarpor S3 theke matching chunks parallel querier workers diye stream kore brute-force grep/JSON-parse kore (`LogQL`).
  - *Loki Golden Rule:* Kokhonoi high-cardinality values (`user_id`, `request_id`, `ip_address`) ke Loki **label** banaben na! Protita unique label combination ekta new stream create kore, ja index explosion ar tiny uncompressible chunks er karone Loki ingester OOM crash koray. High-cardinality fields JSON body te rakhun (or Loki 3.0+ **Structured Metadata** te rakhun ja index bloat charai fast filtering dey).
- **ClickHouse (Columnar Compression + Bloom Filters):** Modern 2025+ observability stacks (jemon SigNoz, HyperDX, Uber's internal logging) increasingly ClickHouse use korche. Columnar storage + ZSTD compression e JSON fields 8x–12x compress hoy, ar `trace_id`/`request_id` er opor **Bloom filter skip indexes** thakay Elasticsearch er kachakachi point-lookup speed dey Loki-level storage cost e.

### 3.5 Sampling, Rate-Limiting & Retention Tiering

50,000 RPS system e shob log 90 din hot NVMe te rakha economically suicidal. Smart logging architecture volume ke dui jaygay control kore: **before storage (sampling/filtering)** ebong **over time (tiered retention)**.

**1. Smart Sampling Strategies:**

- **Never blind-sample errors or audit logs:** `ERROR`, `FATAL`, `WARN`, security auth events, ebong financial audit trails shobshomoy **100% retain** korte hobe.
- **Head-based & Probabilistic Sampling for noisy `INFO`:** High-volume health checks (`/healthz`, `/metrics`) completely drop korun pipeline level e. Repetitive `200 OK` read endpoints (jemon `GET /catalog/items`) er canonical log lines ke 5%–10% e sample korun — kintu **deterministic sampling on `trace_id`** (`hash(trace_id) % 100 < 10`) use korun jate ekta sampled request er *shob* microservice er logs eksathe thake (partial request logs useless!).
- **Tail-based / Dynamic Error-Triggered Sampling:** Aggregator (OpenTelemetry Collector / Vector) short memory window te (e.g., 15–30 seconds) recent `DEBUG`/`INFO` logs buffer kore. Jodi oi `trace_id` te kono `ERROR` ba `latency_ms > 2000` dekha jay, tahole purata request er 100% logs flush hoy; otherwise `DEBUG` drop hoye shudhu 5% `INFO` save hoy.
- **Per-Signature Deduplication / Rate Limiting:** Kono bug loop e porle ekta service 1 minute e 2 million identical `"Redis connection refused"` error emit korte pare (log storm). Collector level e token-bucket rate limiter (e.g., max 100 identical log signatures per pod per minute, emitting a summary count `"suppressed 48,900 duplicate events"`) thakle downstream cluster safe thake.

**2. Hot / Warm / Cold / Frozen Retention Lifecycle:**

Capacity math dekhun: dhorun sampling ar compression er por apnar daily ingest **2 TB/day raw** (~400 GB/day compressed).

| Tier | Age Window | Storage Medium | Query Latency | Relative Cost/GB | Use Case |
|---|---|---|---|---|---|
| **Hot** | 0 – 7 days | NVMe SSD (Loki / ES Hot nodes) | < 2 sec | 1.0x (baseline) | Live incident triage, dashboards, real-time alerts |
| **Warm** | 8 – 30 days | HDD / gp3 EBS (read-only indices) | 2 – 15 sec | ~0.35x | Post-incident root-cause analysis, weekly trend debugging |
| **Cold** | 31 – 90 days | S3 Standard / S3 IA (Parquet / Loki chunks) | 15 – 90 sec | ~0.08x | Customer dispute investigation, security forensics |
| **Frozen / Archive** | 91 days – 7 years | S3 Glacier Deep Archive | Minutes – Hours | ~0.01x | SOC 2, PCI-DSS, HIPAA, tax & legal compliance audits |

Hot tier 90 din theke 7 din e namale ebong 8–90 din S3 te offload korle apnar total logging infrastructure cost **70%–85% kome jay** without losing compliance coverage.

### 3.6 PII Redaction & Security Compliance

Logs are often the **widest-access data store** in an organization — dozens of engineers, support staff, contractors, and CI tools can query logs, whereas production databases are tightly locked down ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)). Tai kono PII (Personally Identifiable Information) ba secret jodi log e leak hoy, sheta blast radius 100x bariye dey.

Production e **Defense-in-Depth (Two-Layer) Redaction** mandatory:

1. **Layer 1 — Application-Level Allow-Listing & Serializer Masking (Primary Defense):**
   - **Allow-list over Deny-list:** Kokhonoi `logger.info(req.headers)` ba `logger.info(userObject)` korben na. Shudhu explicit safe fields (`user_id`, `plan_tier`, `country_code`) pick kore log korun.
   - **Serializer Redaction Paths:** Logger configuration e explicit forbidden paths (`*.password`, `*.authorization`, `*.creditCard`, `*.ssn`, `*.token`, `*.cookie`) configure korun jate kono developer accident-e object dump korleo serializer `[REDACTED]` boshiye dey.
   - **Deterministic Pseudonymization (HMAC):** Support debugging er jonno jodi jante hoy "ei duita failed login ki ek e email theke ashche?", raw email log na kore `HMAC-SHA256(email, rotating_secret_key)` er first 12 hex chars (`email_hash: "a94f1c20b81e"`) log korun. Ete correlation possible, kintu reverse-lookup impossible without the key.
2. **Layer 2 — Collector/Pipeline-Level Scrubbing (Safety Net):**
   - Third-party libraries, database drivers, ba legacy services app-level redaction bypass korte pare. Tai Fluent Bit / Vector pipeline e regex + Luhn-check filters chalate hoy ja email addresses, Bearer JWTs (`eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+`), AWS keys (`AKIA[0-9A-Z]{16}`), ar 16-digit PAN numbers detect kore mask kore dey *before* data leaves the Kubernetes cluster.
   - **Performance warning:** Catastrophic backtracking regex (ReDoS) collector CPU 100% spike koriye dite pare. Shobshomoy linear-time regex engines (RE2 / Rust `regex` in Vector) use korun ar regex gulo ke benchmark korun.

## 4. Practical Examples (Code / SQL / Config)

Niche 3 ta production-grade implementation dewa holo: prothomti Node.js (TypeScript) e correlation ID + PII redaction + canonical wide-event logging; ditiyoti Go 1.22+ e zero-dependency `log/slog` handler with dynamic log levels; tritiyoti Kubernetes er jonno full Fluent Bit pipeline config with disk buffering, redaction, ar Loki/Kafka routing.

### Example 1: TypeScript Structured Logger, AsyncLocalStorage Correlation & PII Redaction

Ei TypeScript module ta `pino` ebong Node.js native `AsyncLocalStorage` use kore. Protita HTTP request e automatically `request_id` ar W3C `trace_id` propagate hoy, sensitive fields serializer level ei `[REDACTED]` hoye jay, ar request shesh hole ekta **canonical wide event** emit hoy.

```ts
// logger.ts — Production Pino logger with PII redaction and AsyncLocalStorage context
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import pino, { type Logger } from "pino";

export interface LogContext {
  request_id: string;
  trace_id: string;
  span_id: string;
  tenant_id?: string;
}

const CONTEXT_STORE = new AsyncLocalStorage<LogContext>();
const PII_HMAC_SECRET = process.env.LOG_HMAC_SECRET ?? "dev-only-rotate-in-prod";
const SERVICE_NAME = process.env.SERVICE_NAME ?? "order-service";
const ENV_NAME = process.env.NODE_ENV ?? "production";

// Strict deny-list paths scrubbed before JSON serialization hits stdout
const REDACT_PATHS: string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-api-key']",
  "*.password",
  "*.token",
  "*.access_token",
  "*.refresh_token",
  "*.card_number",
  "*.cvv",
  "*.ssn",
  "user.email",
  "user.phone",
];

// Deterministic pseudonym for safe correlation without storing raw PII
export function hashPii(rawValue: string): string {
  return createHmac("sha256", PII_HMAC_SECRET)
    .update(rawValue.trim().toLowerCase())
    .digest("hex")
    .slice(0, 12);
}

const baseLogger: Logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  timestamp: pino.stdTimeFunctions.isoTime,
  messageKey: "msg",
  formatters: {
    level: (label) => ({ level: label }), // Emit string "error" instead of numeric 50
    bindings: () => ({ service: SERVICE_NAME, env: ENV_NAME }),
  },
  redact: {
    paths: REDACT_PATHS,
    censor: "[REDACTED]",
  },
  // Automatically attach correlation IDs from the active async execution context
  mixin: () => CONTEXT_STORE.getStore() ?? {},
});

export function getLogger(): Logger {
  return baseLogger;
}

// Parse W3C traceparent header: "00-<32-hex-trace-id>-<16-hex-span-id>-<flags>"
function parseTraceParent(headerValue?: string): { traceId: string; spanId: string } {
  const parts = headerValue?.split("-");
  if (parts && parts.length === 4 && /^[0-9a-f]{32}$/i.test(parts[1]) && /^[0-9a-f]{16}$/i.test(parts[2])) {
    return { traceId: parts[1].toLowerCase(), spanId: parts[2].toLowerCase() };
  }
  return {
    traceId: randomUUID().replaceAll("-", ""),
    spanId: randomUUID().replaceAll("-", "").slice(0, 16),
  };
}

// Express middleware: binds context and emits one canonical wide event on response finish
export function canonicalRequestLogger(req: Request, res: Response, next: NextFunction): void {
  const startNs = process.hrtime.bigint();
  const incomingReqId = req.header("x-request-id");
  const requestId = incomingReqId && /^[a-zA-Z0-9_-]{8,64}$/.test(incomingReqId)
    ? incomingReqId
    : randomUUID();
  const { traceId, spanId } = parseTraceParent(req.header("traceparent"));

  res.setHeader("x-request-id", requestId);

  const ctx: LogContext = {
    request_id: requestId,
    trace_id: traceId,
    span_id: spanId,
    tenant_id: req.header("x-tenant-id") ?? undefined,
  };

  CONTEXT_STORE.run(ctx, () => {
    res.on("finish", () => {
      // Drop noisy health probes unless they fail
      if (req.path === "/healthz" && res.statusCode < 500) return;

      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";

      baseLogger[level](
        {
          event: "http_request_completed",
          http_method: req.method,
          http_route: req.route?.path ?? req.path,
          http_status: res.statusCode,
          duration_ms: Number(durationMs.toFixed(2)),
        },
        "canonical request summary"
      );
    });

    next();
  });
}
```

**Keno eta production-ready:**
- `mixin()` protita log call e silently `AsyncLocalStorage` theke `request_id` ar `trace_id` inject kore — kono deep repository function e manually ID pass korte hoy na.
- Incoming `x-request-id` strict regex diye validate kora hoise jate attacker newline/control characters diye log forging korte na pare.
- `hashPii()` raw email/phone log na korei consistent 12-char token dey jate support team user journey track korte pare.

### Example 2: Go 1.22+ `log/slog` Context Handler with Dynamic Log Level & PII Scrubbing

Go 1.22+ er built-in `log/slog` zero-dependency ebong ultra-fast. Ei example e amra `slog.LevelVar` diye runtime e restart charai log level toggle kora, `context.Context` theke `trace_id`/`request_id` auto-extract kora, ar sensitive attribute key detect kore scrub kora dekhachi.

```go
// logging.go — Go 1.22+ structured JSON logger with context propagation and dynamic levels
package logging

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
)

type ctxKey string

const (
	RequestIDKey ctxKey = "request_id"
	TraceIDKey   ctxKey = "trace_id"
)

var sensitiveKeys = map[string]struct{}{
	"password":      {},
	"authorization": {},
	"token":         {},
	"credit_card":   {},
	"ssn":           {},
	"api_key":       {},
}

// ContextHandler wraps slog.JSONHandler to inject correlation IDs from context.Context.
type ContextHandler struct {
	slog.Handler
}

func (h *ContextHandler) Handle(ctx context.Context, r slog.Record) error {
	if reqID, ok := ctx.Value(RequestIDKey).(string); ok && reqID != "" {
		r.AddAttrs(slog.String("request_id", reqID))
	}
	if traceID, ok := ctx.Value(TraceIDKey).(string); ok && traceID != "" {
		r.AddAttrs(slog.String("trace_id", traceID))
	}
	return h.Handler.Handle(ctx, r)
}

// NewLogger builds a JSON logger with a mutable LevelVar for zero-downtime level toggles.
func NewLogger(serviceName string) (*slog.Logger, *slog.LevelVar) {
	levelVar := new(slog.LevelVar)
	levelVar.Set(slog.LevelInfo)

	opts := &slog.HandlerOptions{
		Level: levelVar,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			// Scrub any known secret key regardless of casing
			if _, blocked := sensitiveKeys[strings.ToLower(a.Key)]; blocked {
				return slog.String(a.Key, "[REDACTED]")
			}
			// Rename default "time" field to "timestamp" for ECS/OTel consistency
			if a.Key == slog.TimeKey {
				a.Key = "timestamp"
			}
			return a
		},
	}

	jsonHandler := slog.NewJSONHandler(os.Stdout, opts)
	wrapped := &ContextHandler{Handler: jsonHandler}
	logger := slog.New(wrapped).With(
		slog.String("service", serviceName),
		slog.String("env", os.Getenv("APP_ENV")),
	)
	return logger, levelVar
}

// AdminLevelHandler exposes an internal-only endpoint (bind to 127.0.0.1 or admin mesh)
// to flip log level between DEBUG and INFO at runtime without restarting the pod.
func AdminLevelHandler(levelVar *slog.LevelVar) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var target slog.Level
		if err := target.UnmarshalText([]byte(r.URL.Query().Get("level"))); err != nil {
			http.Error(w, "invalid level; use DEBUG, INFO, WARN, or ERROR", http.StatusBadRequest)
			return
		}
		levelVar.Set(target)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("log level updated to " + target.String()))
	}
}
```

**Keno eta production-ready:**
- `slog.LevelVar` atomic integer use kore — concurrency-safe ebong zero lock contention e live pod e `DEBUG` mode on/off kora jay.
- `ReplaceAttr` hook JSON encode howar aagei sensitive keys intercept kore `[REDACTED]` replace kore, tai kono third-party library `slog` use korleo secret leak prevent hoy.

### Example 3: Fluent Bit Production Pipeline (Kubernetes → PII Scrub → Kafka / Loki)

Ei Fluent Bit configuration ta Kubernetes DaemonSet hishebe run hoy. Eta disk-backed buffering (`storage.type filesystem`) enable kore jate downstream outage e log loss na hoy, Kubernetes pod metadata enrich kore, defensive regex redaction chalay, health checks drop kore, ar logs ke parallel e **Grafana Loki** ebong **Kafka** (cold archive + audit pipeline) e ship kore.

```yaml
# fluent-bit.yaml — Production DaemonSet configuration (Fluent Bit 3.x YAML format)
service:
  flush: 2
  log_level: info
  http_server: on
  http_listen: 0.0.0.0
  http_port: 2020
  # Hybrid disk buffering prevents OOM kills and log loss during downstream outages
  storage.path: /var/log/flb-storage/
  storage.sync: normal
  storage.checksum: off
  storage.max_chunks_up: 128
  storage.backlog.mem_limit: 50M

pipeline:
  inputs:
    - name: tail
      tag: kube.*
      path: /var/log/containers/*.log
      exclude_path: /var/log/containers/*fluent-bit*.log
      parser: cri
      db: /var/log/flb-storage/tail-offsets.db
      db.sync: normal
      mem_buf_limit: 50MB
      storage.type: filesystem
      skip_long_lines: on
      refresh_interval: 5

  filters:
    # 1. Enrich container logs with pod, namespace, and label metadata from kube-apiserver
    - name: kubernetes
      match: kube.*
      merge_log: on
      keep_log: off
      k8s-logging.parser: on
      k8s-logging.exclude: on
      buffer_size: 32k

    # 2. Drop noisy Kubernetes liveness/readiness probe logs to cut volume by 15-25%
    - name: grep
      match: kube.*
      exclude: http_route ^/(healthz|readyz|metrics)$

    # 3. Safety-net PII redaction in case an app bypassed serializer scrubbing
    - name: modify
      match: kube.*
      remove: authorization
      remove: password

    - name: lua
      match: kube.*
      script: /fluent-bit/scripts/redact_pii.lua
      call: scrub_record

  outputs:
    # Primary hot-tier operational logs -> Grafana Loki (low-cardinality labels only!)
    - name: loki
      match: kube.*
      host: loki-gateway.observability.svc.cluster.local
      port: 3100
      labels: job=fluentbit, env=production
      label_keys: $kubernetes['namespace_name'],$kubernetes['container_name'],$level
      auto_kubernetes_labels: off
      line_format: json
      compress: gzip
      retry_limit: 5
      storage.total_limit_size: 2G

    # Durable stream -> Kafka for Elasticsearch audit indexing and S3 Parquet cold archive
    - name: kafka
      match: kube.*
      brokers: kafka-0.messaging.svc:9092,kafka-1.messaging.svc:9092,kafka-2.messaging.svc:9092
      topics: logs.app.v1
      timestamp_key: timestamp
      rdkafka.compression.codec: zstd
      rdkafka.request.required.acks: 1
      rdkafka.queue.buffering.max.kbytes: 65536
      storage.total_limit_size: 2G
```

**Critical Detail Notice Korun:** Loki output e `auto_kubernetes_labels: off` set kore explicitly shudhu 3 ta low-cardinality `label_keys` (`namespace_name`, `container_name`, `level`) dewa hoise. Jodi `auto_kubernetes_labels: on` rakhten, tahole dynamic `pod_name` ar `pod_template_hash` label hishebe chole jeto ar protita deployment e Loki er stream count explode korto!

## 5. System Designer's Trade-offs

Log storage backend ebong pipeline architecture choose kora ekta classic **Query Flexibility vs Storage Cost vs Operational Complexity** trade-off. Niche 4 ta major production option compare kora holo:

| Dimension | Elasticsearch / OpenSearch | Grafana Loki | ClickHouse (Log Store) | Managed SaaS (Datadog / New Relic) |
|---|---|---|---|---|
| **Indexing Model** | Full inverted index on all fields | Label-only index + compressed object chunks | Columnar ZSTD + Bloom filter skip indexes | Managed inverted index + live tail |
| **Storage Efficiency (1 TB raw)** | ~2.5 – 3.5 TB (with index + replica) | ~150 – 250 GB (on S3/GCS) | ~100 – 200 GB (on NVMe/S3) | Priced per GB ingested + indexed |
| **Ad-Hoc Full-Text Search** | Fastest (< 500ms on arbitrary terms) | Slower (parallel chunk scan over time range) | Fast (1–3s with Bloom filters & tokenizers) | Fast (< 1s) |
| **Analytical Aggregations** | Moderate (heavy JVM heap on high-cardinality) | Good for recent windows; slow on multi-week scans | Best-in-class (SQL aggregations over billions of rows) | Good, but costly at high cardinality |
| **Operational Overhead** | High (shard sizing, JVM GC, ILM, mapping conflicts) | Low-Medium (stateless components + S3 backend) | Medium (MergeTree tuning, partitioning, backups) | Very Low (fully managed) |
| **Monthly Cost at 2 TB/day** | High (compute + NVMe SSDs + eng time) | Lowest (object storage dominated) | Low-Medium (high compression + modest RAM) | Very High (often \$30k–\$80k+/month) |

### When to Use What

- **When to use Grafana Loki:** Apnar team already Prometheus + Grafana ecosystem e ache, high-volume application logs (1 TB–50 TB/day) kom khoroche store korte chan, ar 90% debugging time apni known `service` + `namespace` + time window filter kore logs dekhen.
- **When to use Elasticsearch / OpenSearch:** Security Operations (SIEM), compliance forensics, ba complex ad-hoc full-text search dorkar jekhane apni janen na kon service e kon exact phrase ghoteche ebong sub-second faceted search lagbe.
- **When to use ClickHouse:** Apni wide-event / canonical logging pattern follow koren ar logs er opor SQL analytics (p99 latency by `tenant_id`, error breakdown by `app_version` across 30 days) chalate chan Loki-like storage cost e.
- **When NOT to use Self-Hosted Pipelines (use Managed SaaS):** Apni 5–15 jon er early-stage startup (< 50 GB/day logs) — self-hosted Elasticsearch ba Kafka cluster maintain korte giye 1–2 jon senior engineer er somoy nosto korar cheye managed SaaS use kore product ship kora onek beshi high-ROI.
- **When NOT to use Kafka in the Log Pipeline:** Jodi apnar log volume < 200 GB/day hoy ar occasional 5-minute ingest lag acceptable hoy, tahole Fluent Bit → Loki/ES direct push (with local disk buffer) onek simpler. Kafka shudhu tokhonoi add korun jokhon multiple downstream consumers (hot search + SIEM + S3 data lake) ba massive bursty traffic absorb korte hobe.

### Summary of Pros, Cons & Alternatives

- **Pros of Centralized Structured Logging:** Sub-minute incident triage across hundreds of ephemeral pods; deterministic log-to-trace correlation; predictable cost control via sampling and S3 tiering; automated compliance via collector-level PII scrubbing.
- **Cons:** Schema discipline enforce na korle mapping conflicts ba unqueryable blobs toiri hoy; poorly configured agents node CPU/disk saturate kore production workload ke hurt korte pare; distributed tracing ar metrics er alternative hishebe logs use korle cost exponentially bare.
- **Alternatives:** Real-time quantitative alerting er jonno logs parse na kore direct [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) emit korun; latency bottleneck khujte logs e manual timestamp diff na kore [Distributed Tracing](/track-13-observability/04-distributed-tracing) use korun; CPU/memory hotspots er jonno [Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging) bebohar korun.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Production e logging infrastructure nijerai onek somoy outage er root cause hoye daray. Niche 5 ta classic battle-tested failure mode ebong tader exact fix dewa holo:

### Pitfall 1: The Logging Storm / Cascading Self-DDoS
- **Symptom:** Downstream database 30 second er jonno slow hoy; sathe sathe application pod gulor CPU 100% e spike kore, Elasticsearch/Loki crash kore, ar database recover korar poro API slow theke jay.
- **Root cause:** Protita failed DB query 15 KB stack trace + retry loop e `ERROR` log emit korche. Log volume 50x jump kore Fluent Bit er CPU/disk I/O saturate kore dey, ebong synchronous stdout pipe block howay application worker threads freeze hoye jay.
- **Fix:** Asynchronous buffered loggers (Pino / Go `slog`) use korun; collector e per-pod rate limiting / duplicate error collapsing add korun; Kubernetes container logging e non-blocking mode ebong Fluent Bit pod e strict CPU/memory resource limits set korun jate agent kokhonoi app pod ke starve na kore.

### Pitfall 2: High-Cardinality Label Explosion in Loki
- **Symptom:** Grafana Loki ingesters bar bar OOMKill hocche, query latency 2s theke 45s e chole geche, ar S3 PUT API bill hothat 10x bere geche.
- **Root cause:** Keu `user_id`, `request_id`, ba `client_ip` ke Loki **stream label** hishebe configure koreche. Millions of unique label combinations millions of tiny 2 KB chunks create korche, ja memory index exhaust kore ar object storage request quota udiye dey.
- **Fix:** Loki labels strictly low-cardinality infrastructure dimensions e limit korun (`env`, `cluster`, `namespace`, `service`, `level` — total active streams < 10,000 per tenant). `request_id` ar `user_id` JSON body ba Loki Structured Metadata te rakhun.

### Pitfall 3: Elasticsearch Dynamic Mapping Explosion & Type Conflicts
- **Symptom:** Specific microservice er logs Kibana te silently missing hocche, ar Elasticsearch cluster state slow hoye master node unstable hoye porche.
- **Root cause:** Application arbitrary user-generated JSON keys (jemon `metadata.<random_uuid>`) top-level e log korche, fole Elasticsearch index e 1,000+ field limit cross kore (`index.mapping.total_fields.limit`), othoba ekta service `amount: "100"` (string) ar arekta `amount: 100` (float) pathachche.
- **Fix:** Elasticsearch index template e `dynamic: strict` (ba controlled flattened object type `flattened` for arbitrary metadata) enable korun, centralized schema guidelines follow korun, ar CI/CD te logger field types test korun.

### Pitfall 4: Silent Log Loss During Container Log Rotation
- **Symptom:** Incident er thik peak 2 minute er logs missing, kintu Fluent Bit kono crash error dekhay ni.
- **Root cause:** Container runtime default 10 MB × 5 files rotation policy te chole. Traffic burst e ekta pod 60 MB/min log korle, downstream backpressure er karone Fluent Bit slow thakle containerd purano file rotate kore unlink kore dey agent ta read korar aagei.
- **Fix:** Container runtime `containerLogMaxSize` (e.g., `100Mi`) ebong `containerLogMaxFiles` (e.g., `5`) baran, Fluent Bit e `storage.type filesystem` (local NVMe spill buffer) on korun, ar Fluent Bit er `fluentbit_input_bytes_total` vs `fluentbit_output_dropped_records_total` metric e alert set korun ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).

### Pitfall 5: Accidental PII & Secret Leakage into Long-Term Archives
- **Symptom:** Security audit e dhora pore 6 mash ager S3 cold log archive e customer email, phone number, ar OAuth refresh token plain text e pore ache — ar S3 Parquet files immutable howay specific rows delete kora extremely painful.
- **Root cause:** Ekjon developer third-party HTTP client er verbose debug interceptor enable kore deploy koreche jeta full request headers ar response body log koreche, ar pipeline e kono collector-level redaction filter chilo na.
- **Fix:** Two-layer defense enforce korun — app serializer allow-listing/redaction + Fluent Bit/Vector regex scrubber before leaving the cluster. CI pipeline e automated PII canary test add korun ja synthetic credit card / JWT log emit kore verify kore output e `[REDACTED]` ashche kina ([Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance)).

### 1-Minute Cheat Sheet

- **Always log structured NDJSON to `stdout`/`stderr`:** Let the container runtime handle rotation and a node DaemonSet (Fluent Bit / Vector) handle shipping — never write directly to remote log servers from app code.
- **Prefer Canonical Log Lines (Wide Events):** Emit one rich JSON summary per request with timing, status, DB counts, and business attributes instead of 10 fragmented `INFO` lines.
- **Propagate W3C `traceparent` and `X-Request-ID` everywhere:** Bind them into `AsyncLocalStorage` (Node.js) or `context.Context` (Go) and forward them across HTTP, gRPC, and Kafka message headers.
- **Respect log level contracts:** `INFO` for lifecycle/wide events, `WARN` for recoverable anomalies, `ERROR` strictly for server-side failures (never expected `4xx`), and log-once at system boundaries (avoid log-and-throw).
- **Protect against backpressure:** Use disk-backed buffers (`storage.type filesystem`) in Fluent Bit and insert Kafka as a shock absorber when daily volume exceeds ~500 GB/day or feeds multiple consumers.
- **Match storage engine to query pattern:** Use **Grafana Loki** for low-cost label-filtered operational logs (keep labels low-cardinality!), **Elasticsearch** for full-text SIEM/audit search, and **ClickHouse** for high-cardinality SQL analytics over wide events.
- **Sample smartly, never blindly:** Keep 100% of `ERROR`, `WARN`, and audit logs; drop noisy `/healthz` probes; apply deterministic `trace_id` sampling (5%–10%) to repetitive `200 OK` reads.
- **Tier retention aggressively:** Keep 7 days Hot (SSD), 30 days Warm, 90 days Cold (S3), and 1–7 years Frozen (S3 Glacier) to cut logging spend by 70%–85%.
- **Enforce two-layer PII redaction:** Allow-list fields and scrub secrets in the application serializer, plus run a safety-net collector scrubber before logs leave the VPC; use keyed HMAC hashes when correlation is needed without raw PII.
- **Monitor your logging pipeline itself:** Alert on Fluent Bit dropped chunks, Kafka consumer lag, Loki ingester errors, and sudden > 2x daily ingest spikes before your monthly bill alerts you.
