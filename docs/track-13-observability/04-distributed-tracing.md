---
title: "Distributed Tracing"
description: "Track requests across microservices with OpenTelemetry, W3C Trace Context, head vs tail sampling, Jaeger, Grafana Tempo, and log-metric exemplars."
---

# Distributed Tracing

> Ekta user checkout click korar por 12 ta microservice, 2 ta database ar Kafka queue cross kore — kothay 850ms haralo ta second er moddhe khuje ber korar jonno Distributed Tracing apnar X-ray machine.

**Prerequisites:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) · [Logging at Scale](/track-13-observability/02-logging) · [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) · [Monolith vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)

## 1. Core Intuition & Problem Statement

Monolithic app e kono request slow hole stack trace ar profiler dekhei bole deya jeto kon function bottleneck. Kintu apni jokhon [Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) architecture e jan, tokhon ekta `POST /checkout` request API Gateway theke Auth Service, Order Service, Inventory Service, Payment Gateway adapter, Redis, PostgreSQL ar Kafka consumer porjonto choriye pore.

Dhorun production e checkout endpoint er p99 latency hothat 180ms theke 1.4s e jump korlo. [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) apnake bolbe *je* latency bereche, ar [Logging at Scale](/track-13-observability/02-logging) protita service e alada alada log line dekhabe. Kintu ei 12 ta service er moddhe kon hop e 1.1s noshto hocche, ba Retry loop er karone Payment Service 3 bar call hocche kina — seta alada log grep kore ber korte on-call engineer er 45 minute theke 2 ghonta lege jay.

### Real-World Analogy: Courier Tracking Receipt

Parcel tracking er kotha bhabun. Apni Dhaka theke Chattogram e ekta parcel pathalen. Parcel tar ekta unique **Tracking ID** (`trace_id`) thake. Protita checkpoint — pickup hub, sorting center, highway truck, delivery van — oi eki Tracking ID scan kore nijer entry ar exit timestamp record kore (egulo holo **Spans**). Parcel late hole apni ek nojore dekhte paren sorting center e 14 ghonta atke chilo, highway te na. Distributed tracing thik ei kajtai network request er jonno kore.

### What Breaks Without Distributed Tracing

- **Blame-game during incidents:** Order team bole tader pod healthy, Inventory team bole tader DB fast — keu bujhte pare na je Order Service serial loop e Inventory ke 40 bar N+1 RPC call korche.
- **Hidden fan-out & retry storms:** Downstream service slow hole upstream timeout ar retry trigger kore; tracing chara cascaded retry amplification chokkhe pore na.
- **Blind async pipelines:** Request HTTP 202 return kore Kafka te event pathiye dey; 8 second pore consumer crash korle original HTTP request er sathe oi failure er link khuje pawa jay na.
- **Unexplained tail latency:** Average latency 90ms thakleo p99 2.5s keno hocche — cache miss, cold connection pool, naki GC pause — ta isolate kora jay na.

Production systems jemon Uber, Stripe, Shopify ar Netflix e distributed tracing chara 100+ service operate kora practically impossible.

## 2. Architecture & Visual Diagram

Modern distributed tracing architecture e 2025+ industry standard holo **OpenTelemetry (OTel)** — vendor-neutral API, SDK, ar Collector pipeline. Application code kakhono direct Jaeger ba Tempo er proprietary client library use kore na; sob service **OTLP (OpenTelemetry Protocol)** over gRPC ba HTTP diye OpenTelemetry Collector e span pathay.

```mermaid
flowchart LR
    Client["Client Request"] --> GW["API Gateway (Kong / Envoy)"]
    GW -->|"traceparent header"| Order["Order Service (Node.js OTel SDK)"]
    Order -->|"gRPC + traceparent"| Pay["Payment Service (Go OTel SDK)"]
    Order -->|"Kafka Header"| Worker["Fulfillment Worker (Go)"]
    Order -.->|"OTLP gRPC :4317"| Agent["OTel Collector Agent (DaemonSet)"]
    Pay -.->|"OTLP gRPC :4317"| Agent
    Worker -.->|"OTLP gRPC :4317"| Agent
    Agent -->|"Trace-ID Consistent Route"| Tail["OTel Collector Gateway (Tail Sampling)"]
    Tail -->|"Sampled Spans"| Tempo["Trace Backend (Grafana Tempo / Jaeger)"]
    Tail -->|"RED Metrics + Exemplars"| Prom["Prometheus / Mimir"]
    Order -.->|"JSON Logs with trace_id"| Loki["Log Store (Loki / OpenSearch)"]
    Tempo --> UI["Grafana UI (Unified Correlation)"]
    Prom --> UI
    Loki --> UI
```

### Diagram Walkthrough

1. **Ingress & Context Creation:** Client request jokhon [API Gateway](/track-02-networking/07-proxies-and-api-gateways) te dhoke, gateway notun `trace_id` ar root `span_id` generate kore `traceparent` HTTP header e inject kore.
2. **Context Propagation:** Order Service (Node.js) header ta extract kore nijer child span banay, ar downstream Payment Service (Go) e [gRPC](/track-03-api-design/03-grpc-and-protobuf) metadata hisebe ar [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) message header hisebe forward kore.
3. **Local Collection:** Protita app non-blocking `BatchSpanProcessor` diye local OTel Collector Agent (Kubernetes DaemonSet ba sidecar) e OTLP gRPC (port `4317`) diye span flush kore.
4. **Tail Sampling Gateway:** Agent gulo `loadbalancing` exporter use kore consistent hashing diye eki `trace_id` er sob span eki Gateway Collector instance e pathay, jate gateway pura trace dekhe sampling decision nite pare.
5. **Unified Backend & Correlation:** Sampled trace jay Jaeger ba Grafana Tempo te, `spanmetrics` connector trace theke RED metrics ar exemplars banay Prometheus e pathay, ar structured logs `trace_id` soho Loki te jay — Grafana UI te ek click e metric spike theke trace, ar trace theke exact log line e jump kora jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Traces, Spans, Attributes, Events, and Links

Distributed tracing er data model khub porishkar ekta **Directed Acyclic Graph (DAG)** — beshirbhag khetre ekta tree:

- **Trace:** Ekta end-to-end transaction er sompurno golpo, jake unique 128-bit **Trace ID** (32 hex chars, e.g. `4bf92f3577b34da6a3ce929d0e0e4736`) diye identify kora hoy.
- **Span:** Trace er ekta single unit of work (e.g. HTTP handler, SQL query, Redis GET, Kafka publish). Protita span e thake:
  1. `trace_id` (16 bytes) ebong unique `span_id` (8 bytes / 16 hex chars)
  2. `parent_span_id` (root span e empty thake)
  3. Operation `name` (low-cardinality hote hobe, e.g. `GET /orders/:id`, kakhono `GET /orders/98421` na)
  4. `kind`: `SERVER`, `CLIENT`, `PRODUCER`, `CONSUMER`, ba `INTERNAL`
  5. `start_time` ebong `end_time` (nanosecond precision timestamps)
  6. `status`: `UNSET`, `OK`, ba `ERROR` (sathe optional description)
- **Attributes:** Span er upor key-value metadata, jemon `http.response.status_code=503`, `db.system=postgresql`, `order.currency=BDT`. OpenTelemetry **Semantic Conventions** follow korle Jaeger/Tempo auto-detect kore database latency ar HTTP error rate chart banate pare.
- **Resource Attributes:** Pura service/host describe kore (e.g. `service.name`, `service.version`, `deployment.environment`, `k8s.pod.name`). Protita span e repeat na kore OTLP batch er resource level e pathano hoy, fole bandwidth bache.
- **Span Events:** Span er vitore timestamped micro-log — jemon `cache.miss`, `retry.attempt`, ba `exception` (stack trace soho).
- **Span Links:** Jokhon ekta consumer batch e 50 ta Kafka message eksathe process kore, tokhon parent-child tree kaj kore na (ekta span er 50 ta parent thakte pare na). Tokhon consumer span ta 50 ta producer span er sathe **Span Links** diye causal relationship rakhe.

Note that distributed nodes e physical clock drift thakte pare ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) dekhun) — tai child span er `start_time` kokhono kokhono parent er age dekha jete pare. Jaeger/Tempo UI clock skew adjustment algorithm chalaye parent-child waterfall thik kore.

### 3.2 W3C Trace Context Propagation

Ager dine Zipkin er `X-B3-TraceId`, Jaeger er `uber-trace-id`, ar AWS X-Ray er `X-Amzn-Trace-Id` alada alada chilo, fole multi-vendor service mesh e trace bhenge jeto. Ekhon **W3C Trace Context** universal standard. Eta duto HTTP header define kore:

1. **`traceparent`** (mandatory, fixed 55-character format):
   `version-trace-id-parent-id-trace-flags`
   Example: `00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`
   - `00`: spec version (hex)
   - `4bf92f3577b34da6a3ce929d0e0e4736`: 16-byte Trace ID (all-zero invalid)
   - `00f067aa0ba902b7`: 8-byte Parent Span ID (caller er span ID)
   - `01`: 8-bit flags — least significant bit `01` mane caller trace ta **sampled** koreche; `00` mane sampled na.
2. **`tracestate`** (optional, vendor-specific key-value pairs):
   Example: `congo=t61rcWkgMzE,rojo=00f067aa0ba902b7`
   Multi-vendor setup e (e.g. Cloudflare edge + internal OTel Collector) vendor metadata preserve korte eta use hoy.
3. **`baggage`** (W3C Baggage, separate header):
   Example: `baggage: tenant_id=enterprise_42,canary=true`
   Cross-service key-value data propagate kore jeta trace sampling ba business routing e kaje lage. Caution: Baggage protita downstream hop e network header size baray, tai sensitive PII ba boro payload kakhono baggage e rakha jabe na.

```mermaid
sequenceDiagram
    participant C as Client
    participant O as Order Service (Node.js)
    participant P as Payment Service (Go)
    participant K as Kafka Broker
    participant W as Fulfillment Worker

    C->>O: POST /checkout (no traceparent)
    Note over O: Root Span A (trace=4bf9..36, span=11aa..01, sampled=01)
    O->>P: gRPC Charge (traceparent 00-4bf9..36-11aa..01-01)
    Note over P: Child Span B (parent=11aa..01, span=22bb..02)
    P-->>O: 200 OK (120ms)
    O->>K: Publish order.paid (header traceparent 00-4bf9..36-11aa..01-01)
    O-->>C: 201 Created (185ms)
    K->>W: Consume order.paid (extract traceparent)
    Note over W: Child Span C (parent=11aa..01, span=33cc..03)
```

Asynchronous messaging (Kafka, RabbitMQ, SQS) e HTTP header nei — tai OTel instrumentation `traceparent` string ta message header/attribute map e **inject** kore, ar consumer side e **extract** kore notun `CONSUMER` span start kore.

### 3.3 OpenTelemetry Instrumentation: Node.js vs Go Internals

OpenTelemetry **API** (interface, zero overhead if no SDK attached) ar **SDK** (batching, sampling, OTLP export) ke alada rakhe. Duto popular backend language e context propagation er internal mechanics alada:

- **Node.js (Single-threaded Event Loop):** Node e explicit context object protita function e pass kora painful. Tai `@opentelemetry/context-async-hooks` Node.js er native `AsyncLocalStorage` use kore implicit active span track kore. Jokhon `http`, `pg`, `ioredis`, ba `undici` call hoy, auto-instrumentation monkey-patching (ba ESM loader hooks) diye automatically active span pick kore child span banay. Caveat: `require-in-the-middle` / ESM hooks load howar **age** OTel SDK initialize korte hoy (`node --import ./tracing.mjs app.mjs`), noyto Express/PG patch hoy na ar trace faka ashe.
- **Go (Explicit `context.Context`):** Go te kono thread-local storage ba monkey-patching nei — sob kichu explicit. Protita function signature e `ctx context.Context` pass korte hoy (`tracer.Start(ctx, "charge.card")`). HTTP middleware (`otelhttp`), gRPC interceptor (`otelgrpc`), ar SQL driver (`otelsql`) `ctx` theke active span ber kore. Kono goroutine spawn korar somoy `ctx` pass korte bhule `context.Background()` dilei trace chain chire jay!

**BatchSpanProcessor & Backpressure:** Production e kakhono `SimpleSpanProcessor` use korben na (eta protita span synchronously network e pathay ar request latency baraye dey). `BatchSpanProcessor` memory te ring buffer (default `maxQueueSize=2048`, `maxExportBatchSize=512`, `scheduledDelayMillis=5000`) rakhe. Backend down hole queue full hoye gele span **drop** kore — app kakhono block ba OOM hoy na.

### 3.4 Head-Based vs Tail-Based Sampling

10,000 RPS er system e protita request jodi average 15 ta span generate kore, tahole per second `150,000` spans toiri hoy. Protita span ~1 KB dhorle:
- Raw ingest: `150 MB/s` = `13 TB/day` = ~`390 TB/month`!
- Eto trace store korar khoroch production app server er khoroch er cheyeo beshi hoye jabe. Tai **Sampling** mandatory.

#### Head-Based Sampling
Trace er ekdom shurute (root span create korar somoy) decision neya hoy — "ei trace ta rakhbo naki drop korbo?".
- **Strategies:** `TraceIdRatioBased(0.05)` (5% random traffic keep), `ParentBased` (caller er `traceparent` flag `01` thakle child o sample korbe, noyto korbe na — eta broken partial trace bondho kore), ebong rate-limiting sampler (max 100 traces/sec).
- **Fundamental limitation:** Root span shuru howar somoy apni janen na 400ms pore Payment Service HTTP 500 throw korbe kina ba DB deadlock hobe kina! 1% head sampling e 99% rare production error ar p99 latency spike **haraye jay**.

#### Tail-Based Sampling
Sob service 100% span OTel Collector Gateway te pathay. Collector pura trace ta ekta in-memory buffer e hold kore (e.g. `decision_wait: 10s` — trace er sob span ashar jonno wait kore). Tarpor policy evaluate kore:
1. Trace er jekono span e `status == ERROR` thakle -> **100% keep**
2. Pura trace er duration `500ms` er beshi hole -> **100% keep**
3. Specific VIP tenant (`tenant.tier == enterprise`) hole -> **100% keep**
4. Baki healthy fast trace gulor -> **2% to 5% probabilistic keep** (baseline traffic visibility r jonno)

**The Hard Distributed Problem in Tail Sampling:** Apnar jodi 10 ta Gateway Collector replica thake, ar Order Service er span Collector-1 e jay ar Payment Service er span Collector-7 e jay, tahole kono Collector-i pura trace dekhbe na! Er solution holo **Two-Tier Collector Architecture**: Tier-1 Agent/Router Collector `loadbalancingexporter` (internally [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) on `trace_id`) use kore garanti dey je eki `trace_id` er sob span always eki Tier-2 Tail-Sampling Collector pod e jabe.

### 3.5 Tracing Backends: Jaeger vs Grafana Tempo

Sampled spans ekhon kothay store ar query korben? Duita dominant open-source backend holo **Jaeger (v2)** ar **Grafana Tempo**:

1. **Jaeger (Traditional Indexed Search & v2 OTel-Native):**
   - Jaeger v1 separate collector, ingester (Kafka), query service use korto; **Jaeger v2** directly OpenTelemetry Collector framework er upor built, tai native OTLP ingest ar processor support kore.
   - Storage hisebe [Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) / OpenSearch ba Cassandra use kore. Protita span er attributes inverted index e lekha hoy — tai `service=payment AND http.status_code=500 AND user.tier=gold` query fast hoy, kintu index storage overhead raw data r 2x–3x, ar Elasticsearch cluster manage kora expensive ar memory-hungry.
2. **Grafana Tempo (Index-Free Object Storage Architecture):**
   - Tempo radically different philosophy ney: **no external index database**. Sob trace data Apache Parquet columnar blocks hisebe direct [Object Storage (S3 / GCS / MinIO)](/track-06-nosql-specialized-stores/08-object-storage-s3) e write kore (10x–20x cheaper storage cost).
   - Recent traces (last 30–60 min) ingester er memory te thake ar compact hoye S3 te flush hoy. Search er jonno Tempo **TraceQL** (PromQL-inspired trace query language, e.g. `{ resource.service.name="payment" && status=error && duration > 500ms }`) use kore — distributed Querier worker gulo Parquet column pruning ar Bloom filters diye S3 blocks parallel scan kore second er moddhe result dey.
   - Trace ID diye direct lookup (exemplar ba log theke click korle) Bloom filter + block index diye millisecond e S3 range-GET kore trace tene ane.

### 3.6 Linking Traces with Logs and Metrics (The Three Pillars Connected)

Tracing ekla thakle half-powerful. Real incident debugging workflow holo **Metrics -> Traces -> Logs** (ar dorkar hole [Continuous Profiling](/track-13-observability/06-profiling-performance-debugging)):

1. **Metrics -> Traces via Exemplars:**
   Prometheus histogram apnake bole p99 latency `1.2s`, kintu kon specific request ta `1.2s` nilo ta histogram bucket e thake na (high cardinality explosion hobe). **Exemplars** (OpenMetrics / Prometheus 2.43+ native feature) protita histogram bucket er sathe ekta lightweight sample pointer attach kore:
   `http_request_duration_seconds_bucket{le="1.5"} 42 # {trace_id="4bf92f3577b34da6a3ce929d0e0e4736"} 1.24 1734740000.123`
   Grafana latency graph e choto diamond dot hisebe exemplar dekha jay — dot e click korlei oi exact `1.24s` slow request er full trace waterfall open hoye jay!
2. **Traces -> Metrics via SpanMetrics Connector:**
   OTel Collector er `spanmetrics` connector incoming 100% spans (tail sampling er age!) theke automatically RED metrics (Request rate, Error rate, Duration histogram) + exemplars generate kore Prometheus e pathay. Fole protita microservice e alada kore HTTP/gRPC histogram instrumentation lekhar dorkar pore na.
3. **Traces <-> Logs via Structured Context Injection:**
   App logger (Pino in Node.js, `slog` in Go) protita JSON log line e active span er `trace_id` ar `span_id` inject kore. Grafana te kono trace span e click korle Tempo automatic Loki query chalaye oi exact `trace_id` er sob service er log chronological order e dekhiye dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Node.js (TypeScript) OpenTelemetry Setup + Manual Span + Log Correlation

Production Node.js service e OTel SDK must app entry point er sobar age load korte hoy (`--import ./dist/tracing.js`). Niche graceful shutdown, W3C propagation, manual child span with exception recording, ar Pino logger e `trace_id` injection dekhano holo.

```ts
// tracing.ts — Load FIRST via: node --import ./dist/tracing.js ./dist/server.js
import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { trace, SpanKind, SpanStatusCode, context } from '@opentelemetry/api';
import pino from 'pino';

const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://otel-agent:4317';
const SERVICE_NAME = 'order-service';
const SERVICE_VERSION = process.env.APP_VERSION ?? '2.4.1';

// Export spans asynchronously in batches so tracing never blocks the event loop
const traceExporter = new OTLPTraceExporter({
  url: OTLP_ENDPOINT,
  timeoutMillis: 5_000,
});

const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    [ATTR_SERVICE_NAME]: SERVICE_NAME,
    [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
    'deployment.environment.name': process.env.NODE_ENV ?? 'production',
  }),
  spanProcessors: [
    new BatchSpanProcessor(traceExporter, {
      maxQueueSize: 4096,
      maxExportBatchSize: 512,
      scheduledDelayMillis: 2_000,
      exportTimeoutMillis: 10_000,
    }),
  ],
  textMapPropagator: new W3CTraceContextPropagator(),
  instrumentations: [
    getNodeAutoInstrumentations({
      // Disable noisy fs instrumentation that explodes span count on disk reads
      '@opentelemetry/instrumentation-fs': { enabled: false },
    }),
  ],
});

sdk.start();

// Flush in-flight spans before Kubernetes SIGTERM kills the pod
const shutdown = async (): Promise<void> => {
  await sdk.shutdown();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });

// Structured logger that automatically attaches trace_id and span_id to every JSON log
export const logger = pino({
  mixin() {
    const activeSpan = trace.getSpan(context.active());
    if (!activeSpan) return {};
    const { traceId, spanId, traceFlags } = activeSpan.spanContext();
    return {
      trace_id: traceId,
      span_id: spanId,
      trace_sampled: (traceFlags & 1) === 1,
    };
  },
});

const tracer = trace.getTracer(SERVICE_NAME, SERVICE_VERSION);

export async function reserveInventory(orderId: string, sku: string, qty: number): Promise<void> {
  // Create a manual child span for domain-critical logic with semantic attributes
  await tracer.startActiveSpan(
    'inventory.reserve',
    {
      kind: SpanKind.CLIENT,
      attributes: {
        'order.id': orderId,
        'inventory.sku': sku,
        'inventory.quantity': qty,
      },
    },
    async (span) => {
      try {
        span.addEvent('inventory.lock.acquired', { 'lock.ttl_ms': 3000 });
        logger.info({ orderId, sku }, 'Reserving inventory stock');

        const res = await fetch(`http://inventory-service:8080/v1/reserve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId, sku, qty }),
          signal: AbortSignal.timeout(2_500),
        });

        span.setAttribute('http.response.status_code', res.status);
        if (!res.ok) {
          throw new Error(`Inventory reservation failed with HTTP ${res.status}`);
        }
        span.setStatus({ code: SpanStatusCode.OK });
      } catch (err) {
        // Record stack trace as a span event and mark span status as ERROR for tail sampling
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
        logger.error({ err, orderId }, 'Inventory reservation failed');
        throw err;
      } finally {
        // Always end the span in finally to prevent memory leaks and zombie spans
        span.end();
      }
    }
  );
}
```

Ekhane tinti production detail lokkho korun: (1) `@opentelemetry/instrumentation-fs` off kora hoyeche, karon file read protibar span banale trace 500+ garbage span e bhore jay; (2) `span.setStatus(ERROR)` set kora khub important, noyto Tail Sampling Collector bujhbe na span ta fail koreche; (3) Pino `mixin()` protita log line e `trace_id` add kore, fole logs ar traces 100% linked thake.

### 4.2 Go OpenTelemetry SDK + W3C Propagation + Prometheus Exemplar

Go te context propagation explicit — `otelhttp` incoming `traceparent` parse kore `r.Context()` e dhukay, ar amra sei `ctx` theke `trace_id` niye Prometheus histogram observation e **Exemplar** attach kori.

```go
package tracing

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"
)

const (
	serviceName    = "payment-service"
	serviceVersion = "1.9.0"
	exportTimeout  = 5 * time.Second
)

// InitTracer configures an OTLP gRPC TracerProvider with W3C TraceContext + Baggage propagation.
func InitTracer(ctx context.Context, otlpEndpoint string) (func(context.Context) error, error) {
	exporter, err := otlptracegrpc.New(ctx,
		otlptracegrpc.WithEndpoint(otlpEndpoint),
		otlptracegrpc.WithInsecure(), // Use TLS in cross-cluster/public links
		otlptracegrpc.WithTimeout(exportTimeout),
	)
	if err != nil {
		return nil, fmt.Errorf("create otlp trace exporter: %w", err)
	}

	res, err := resource.New(ctx,
		resource.WithAttributes(
			semconv.ServiceName(serviceName),
			semconv.ServiceVersion(serviceVersion),
		),
	)
	if err != nil {
		return nil, fmt.Errorf("build otel resource: %w", err)
	}

	// AlwaysSample at the SDK when delegating tail-sampling to the OTel Collector Gateway
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exporter,
			sdktrace.WithMaxQueueSize(4096),
			sdktrace.WithMaxExportBatchSize(512),
			sdktrace.WithBatchTimeout(2*time.Second),
		),
		sdktrace.WithResource(res),
		sdktrace.WithSampler(sdktrace.AlwaysSample()),
	)

	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{},
		propagation.Baggage{},
	))

	return tp.Shutdown, nil
}

// ChargeHandler wraps business logic with a child span and records a Prometheus Exemplar.
func ChargeHandler(durationHist prometheus.ObserverVec) http.Handler {
	tracer := otel.Tracer(serviceName)

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		ctx, span := tracer.Start(r.Context(), "payment.charge_card",
			trace.WithSpanKind(trace.SpanKindInternal),
			trace.WithAttributes(attribute.String("payment.provider", "stripe")),
		)
		defer span.End()

		statusCode := http.StatusOK
		if err := chargeCard(ctx); err != nil {
			span.RecordError(err)
			span.SetStatus(codes.Error, err.Error())
			statusCode = http.StatusBadGateway
			http.Error(w, "payment provider error", statusCode)
		} else {
			span.SetStatus(codes.Ok, "")
			w.WriteHeader(statusCode)
		}

		// Attach trace_id as a Prometheus Exemplar so Grafana links latency spikes directly to Tempo
		elapsed := time.Since(start).Seconds()
		obs := durationHist.WithLabelValues("/v1/charge", fmt.Sprintf("%d", statusCode))
		sc := trace.SpanFromContext(ctx).SpanContext()
		if eo, ok := obs.(prometheus.ExemplarObserver); ok && sc.IsSampled() {
			eo.ObserveWithExemplar(elapsed, prometheus.Labels{
				"trace_id": sc.TraceID().String(),
			})
		} else {
			obs.Observe(elapsed)
		}
	})

	// otelhttp automatically extracts incoming W3C traceparent and creates the SERVER span
	return otelhttp.NewHandler(handler, "POST /v1/charge")
}

func chargeCard(ctx context.Context) error {
	// Downstream HTTP client using otelhttp.NewTransport propagates traceparent automatically
	client := &http.Client{
		Transport: otelhttp.NewTransport(http.DefaultTransport),
		Timeout:   3 * time.Second,
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.stripe.example/v1/charges", nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 {
		return fmt.Errorf("upstream returned %d", resp.StatusCode)
	}
	return nil
}
```

Ei Go implementation e dekhen: `otelhttp.NewHandler` server-side span banay, `otelhttp.NewTransport` outgoing HTTP call e `traceparent` inject kore, ar `ObserveWithExemplar` Prometheus OpenMetrics endpoint e `trace_id` attach kore. Note: Prometheus scrape config e `enable_exemplar_storage` ar `--enable-feature=exemplar-storage` flag on thakte hobe.

### 4.3 OpenTelemetry Collector Gateway: Tail Sampling + SpanMetrics + Grafana Tempo

Production cluster e Tier-2 Gateway Collector er realistic config niche deya holo. Eta (1) memory leak protect kore `memory_limiter` diye, (2) 100% spans theke `spanmetrics` diye RED metrics + exemplars banay, ar (3) `tail_sampling` diye error, slow trace, ebong 5% healthy trace Tempo te pathay.

```yaml
# otel-collector-gateway.yaml — Tier-2 Gateway receiving trace-ID-routed spans
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: "0.0.0.0:4317"
      http:
        endpoint: "0.0.0.0:4318"

processors:
  # Always place memory_limiter first to prevent OOM kills under traffic bursts
  memory_limiter:
    check_interval: 1s
    limit_percentage: 75
    spike_limit_percentage: 20

  tail_sampling:
    # Wait up to 10s for all spans of a trace to arrive before deciding
    decision_wait: 10s
    num_traces: 100000
    expected_new_traces_per_sec: 5000
    policies:
      - name: keep-errors
        type: status_code
        status_codes: [ERROR]
      - name: keep-slow-traces
        type: latency
        latency:
          threshold_ms: 500
      - name: keep-vip-tenants
        type: string_attribute
        string_attribute:
          key: tenant.tier
          values: [enterprise]
      - name: baseline-probabilistic
        type: probabilistic
        probabilistic:
          sampling_percentage: 5

  batch:
    send_batch_size: 1024
    timeout: 2s

connectors:
  # Derive RED metrics (calls, errors, duration) + exemplars from 100% of unsampled spans
  spanmetrics:
    histogram:
      explicit:
        buckets: [5ms, 25ms, 100ms, 250ms, 500ms, 1s, 2.5s, 5s]
    dimensions:
      - name: http.request.method
      - name: http.response.status_code
    exemplars:
      enabled: true

exporters:
  otlp/tempo:
    endpoint: "tempo-distributor.observability.svc:4317"
    tls:
      insecure: true
    sending_queue:
      enabled: true
      num_consumers: 16
      queue_size: 5000
    retry_on_failure:
      enabled: true
      initial_interval: 1s
      max_interval: 30s

  prometheusremotewrite:
    endpoint: "http://prometheus.observability.svc:9090/api/v1/write"

service:
  pipelines:
    # Pipeline 1: Raw unsampled spans -> spanmetrics connector for accurate RED metrics
    traces/metrics:
      receivers: [otlp]
      processors: [memory_limiter]
      exporters: [spanmetrics]

    # Pipeline 2: Raw spans -> tail sampling -> Grafana Tempo
    traces/sampled:
      receivers: [otlp]
      processors: [memory_limiter, tail_sampling, batch]
      exporters: [otlp/tempo]

    # Pipeline 3: Derived RED metrics + exemplars -> Prometheus
    metrics/spanmetrics:
      receivers: [spanmetrics]
      processors: [memory_limiter, batch]
      exporters: [prometheusremotewrite]
```

Khub critical architecture trick lokkho korun: `traces/metrics` pipeline `tail_sampling` er **age** `spanmetrics` chalay! Jodi `tail_sampling` er pore `spanmetrics` lagaten, tahole error traces 100% thakto ar healthy traces 5% thakto — fole apnar calculated error rate 20x beshi bhul dekhato!

## 5. System Designer's Trade-offs

Distributed tracing design e duto boro architectural decision nite hoy: (1) **Sampling strategy** (Head vs Tail), ar (2) **Storage backend** (Indexed like Jaeger+Elasticsearch vs Object-Storage like Grafana Tempo vs Managed APM).

| Dimension | Head Sampling | Tail Sampling (2-Tier OTel) | Jaeger + Elasticsearch | Grafana Tempo + S3 | Managed APM (Datadog / Honeycomb) |
|---|---|---|---|---|---|
| **Error & p99 Capture** | Low (misses 95–99% at 1–5% rate) | Near 100% (keeps all errors & slow traces) | Depends on collector sampling | Depends on collector sampling | High (built-in adaptive/tail sampling) |
| **Infra & Operational Cost** | Very low (stateless agents) | Medium-High (stateful RAM buffer + routing tier) | High (ES JVM heap, 2x–3x index bloat) | Very low (Parquet on S3, 10x cheaper storage) | Expensive at scale (\$1–\$3 per million spans) |
| **Collector RAM Footprint** | Negligible (~100 MB/pod) | High (holds 10s of 100% traces in RAM) | Moderate | Moderate (ingester WAL + ring) | Offloaded to SaaS vendor |
| **Ad-hoc Tag Search Speed** | N/A (sampling layer) | N/A (sampling layer) | Very fast (inverted index) | Fast with TraceQL + Parquet (seconds) | Sub-second (columnar/high-cardinality DB) |
| **Async / Long-Lived Traces** | Works cleanly via `traceparent` | Tricky if trace exceeds `decision_wait` | Supports arbitrary span arrival | Supports block compaction across windows | Strong out-of-the-box correlation |

### When to Use

- **Head Sampling:** High-throughput stateless APIs (`50,000+` RPS) jekhane network egress ar Gateway Collector RAM budget tight, ba initial rollout er shurute simplicity dorkar.
- **Tail Sampling:** Critical business workflows (payments, checkout, auth) jekhane single 500 error ba 1-in-10,000 latency spike miss kora cholbe na.
- **Grafana Tempo + OTel:** Modern cloud-native teams (2025+ default choice) jara already Prometheus + Loki + Grafana stack chalay ar minimum storage bill e 30–90 day trace retention chay.
- **Jaeger v2:** Teams jara already OpenSearch/Elasticsearch cluster maintain kore ar ultra-fast arbitrary tag filtering chay minimal query latency te.

### When NOT to Use

- **Simple Monolith with 1 Database:** Ekta single Rails/Go/Node monolith ar ekta PostgreSQL DB thakle full 2-tier OTel + Tempo cluster banano over-engineering. Structured logging, [Query Optimization](/track-04-relational-databases/05-query-optimization) (`pg_stat_statements`), ar [Profiling](/track-13-observability/06-profiling-performance-debugging) onek beshi ROI dibe.
- **Replacing Metrics or Logs with Traces:** Tracing kakhono aggregate alerting er jonno Prometheus metrics ke replace kore na (sampled data diye accurate SLO error budget calculate kora jay na — [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards) dekhun).
- **Tight Hot-Loop Micro-Functions:** Per-request 10,000 iteration loop er vitore span start korben na — protita span allocation ~1–5 microseconds CPU ar ~1 KB memory khoroch kore, fole app nijei slow hoye jabe.

### Pros & Cons of Distributed Tracing

**Pros:**
- End-to-end critical path visualization: kon downstream service, DB query, ba lock wait latency r 80% niche ta 10 second e dhora jay.
- Service dependency topology auto-discovery: real production traffic theke service map toiri hoy, stale architecture diagram er upor depend korte hoy na.
- Zero vendor lock-in with OpenTelemetry: ekbar OTel SDK diye instrument korle backend Tempo theke Jaeger ba Honeycomb e migrate korte app code ek line o change korte hoy na.

**Cons:**
- Network, CPU, ar memory overhead: unoptimized auto-instrumentation 2%–8% CPU ar high network egress add korte pare.
- Broken propagation blind spots: 12 ta service er moddhe ekta legacy service `traceparent` header drop korlei pura trace du-tukro hoye jay.
- High operational complexity for Tail Sampling: consistent-hash routing, collector autoscaling, ar `decision_wait` tuning carefully manage korte hoy.

### Alternatives

- **eBPF Zero-Code Tracing (Grafana Beyla / Cilium Tetragon / OTel eBPF):** Kernel level e HTTP/gRPC/SQL socket call trace kore code change charai. Legacy binary ba polyglot fleet er jonno darun starting point, kintu domain-specific attributes (e.g. `order.id`, `tenant.tier`) ar internal function spans dey na.
- **Service Mesh Tracing (Envoy / Istio):** [Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) sidecar proxy automatically hop-to-hop spans emit kore, tobe app code ke still incoming `traceparent` header outgoing request e forward korte hoy — mesh proxy magic kore request-to-downstream correlation korte pare na.
- **Correlation IDs in Structured Logs Only:** Simple systems (3–5 services) e `X-Request-Id` propagate kore JSON logs e rakhlei 70% debugging value pawa jay, kintu waterfall latency breakdown ar critical-path visualization miss hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Broken Traces Due to Tail Sampling Without Trace-ID Routing
- **Symptom:** Grafana Tempo te trace khulle shudhu Order Service er span dekha jay, athoba orphan Payment Service span dekha jay jar parent missing (`invalid parent span ID`).
- **Root cause:** 5 ta Tail-Sampling Collector replica Kubernetes Service (round-robin load balancer) er pichone rakha hoyeche. Eki trace er span gulo random collector pod e giye poreche — ekta pod error dekhe sample koreche, arekta pod healthy bhebe drop koreche!
- **Fix:** Two-tier collector architecture deploy korun. Tier-1 Collector e `loadbalancing` exporter (`routing_key: traceID`) configure korun jate consistent hashing diye eki `trace_id` er sob span always eki Tier-2 Tail-Sampling pod e jay.

### Pitfall 2: High-Cardinality Span Names Exploding Metrics and Storage
- **Symptom:** `spanmetrics` connector chalanor 20 minute er moddhe Prometheus OOM crash kore, ar Jaeger/Tempo operation dropdown e 500,000+ unique operation name dekha jay.
- **Root cause:** HTTP framework route template (`/users/:id`) er bodole raw URL path (`/users/84729103/orders/99123`) span name hisebe set kora hoyeche.
- **Fix:** Span name always low-cardinality route template rakhen (`GET /users/:id`), ar high-cardinality ID gulo (`user.id`, `order.id`) span **attributes** e rakhen (not in span name, and never in `spanmetrics` dimensions).

### Pitfall 3: Context Loss Across Goroutines, Message Queues, and Node.js Callbacks
- **Symptom:** HTTP request er 150ms trace dekha jay, kintu background worker ba Kafka consumer er kaj completely alada `trace_id` niye notun root trace hisebe ashe.
- **Root cause:** Go te background goroutine `context.Background()` diye launch kora hoyeche, Node.js e custom thread pool/callback `AsyncLocalStorage` context harieche, athoba Kafka producer message header e `otel.GetTextMapPropagator().Inject()` call koreni.
- **Fix:** Go te request-scoped `ctx` (or `trace.ContextWithSpanContext(context.Background(), trace.SpanContextFromContext(ctx))` when decoupling HTTP cancellation) pass korun; Kafka/SQS producer-consumer wrapper e mandatory W3C `Inject`/`Extract` middleware add korun.

### Pitfall 4: OTel SDK Initialized Too Late in Node.js (Empty Traces)
- **Symptom:** Node.js app kono error charai chole, manual spans Tempo te ashe, kintu Express HTTP routes, PostgreSQL queries, ar Redis calls er kono auto-instrumented span ashe na.
- **Root cause:** `tracing.ts` import kora hoyeche `express` ba `pg` import korar pore — fole OTel er module loader hooks library gulo patch korar agei load hoye geche.
- **Fix:** Application start command e `--import ./dist/tracing.js` (ESM) ba `-r ./dist/tracing.js` (CJS) flag diye OTel SDK sobar age load korun, ar startup smoke test e auto-instrumented HTTP span verify korun.

### Pitfall 5: Sampling Bias Corrupting Derived Metrics
- **Symptom:** On-call dashboard e Error Rate hothat 1% theke 18% dekha jacche, kintu actual customer traffic healthy ar real error rate 0.9%.
- **Root cause:** `spanmetrics` connector ke `tail_sampling` processor er **pore** bosano hoyeche. Tail sampling 100% error trace ar matro 5% success trace rakhay derived metrics e error ratio 20x inflated hoye geche.
- **Fix:** OTel Collector pipeline e `spanmetrics` connector always raw 100% unsampled span stream theke feed korun (tail sampling pipeline er parallel e), ar sampled traces alada pipeline diye Tempo/Jaeger e pathan.

### Pitfall 6: PII Leakage and Collector OOM from Unbounded Span Attributes
- **Symptom:** Security audit e customer credit card number ba JWT token Tempo trace viewer e plain text e pawa jay, athoba large JSON body attribute e save koray Collector pods crash loop kore.
- **Root cause:** Developer debugging er jonno `http.request.body` ba `sql.statement` (raw bind parameters soho) span attribute e log koreche.
- **Fix:** SQL queries always parameterized/obfuscated form e record korun (`SELECT * FROM users WHERE id = ?`), Collector e `attributes` / `redaction` processor diye PII keys (`authorization`, `password`, `ssn`) strip korun, ar `max_attribute_value_length` (e.g. `1024` chars) limit enforce korun.

### 1-Minute Cheat Sheet

- **Trace vs Span:** Trace = full end-to-end request DAG (`128-bit trace_id`); Span = single timed unit of work (`64-bit span_id`, `parent_span_id`, attributes, events, links, status).
- **W3C Trace Context:** Always propagate `traceparent` (`00-traceid-spanid-flags`) and `tracestate` across HTTP, gRPC, and async queue headers (Kafka/RabbitMQ/SQS).
- **OpenTelemetry First:** Instrument apps with vendor-neutral OTel SDK + `BatchSpanProcessor` exporting OTLP/gRPC (`:4317`) to a local OTel Collector — never couple app code to Jaeger/Tempo clients.
- **Node.js vs Go Gotcha:** Load Node.js OTel SDK before all imports (`--import`); in Go, thread `context.Context` explicitly through every RPC, DB call, and goroutine.
- **Head vs Tail Sampling:** Head sampling is cheap and stateless but drops 95–99% of rare errors; Tail sampling keeps 100% of errors and slow traces (`500ms+`) but requires a 2-tier Collector with trace-ID consistent-hash routing.
- **Jaeger vs Tempo:** Jaeger + Elasticsearch gives instant inverted-index tag search at high RAM/storage cost; Grafana Tempo stores Parquet blocks on S3 at 10x lower cost and queries via TraceQL.
- **Three-Pillar Glue:** Attach `trace_id` to Prometheus histograms via **Exemplars**, inject `trace_id`/`span_id` into JSON logs, and compute RED metrics from 100% unsampled spans via `spanmetrics` before tail sampling.
- **Span Hygiene:** Use low-cardinality route templates as span names (`GET /orders/:id`), call `span.end()` in `finally`/`defer`, mark failures with `StatusCode.ERROR`, and strip PII at the Collector.
- **Graceful Shutdown:** Always flush `BatchSpanProcessor` (`sdk.shutdown()`) on `SIGTERM` so the final spans of crashing or scaling-down pods are not lost.
- **Never Over-Instrument Hot Loops:** Trace network boundaries, DB calls, queue hops, and key domain milestones — not tight in-memory CPU loops (use continuous profiling for CPU hot paths).
