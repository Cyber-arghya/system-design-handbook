---
title: "Observability Fundamentals"
description: "Learn monitoring vs observability, logs, metrics, traces, profiles, cardinality costs, Golden Signals, RED/USE methods, and OpenTelemetry architecture."
---

# Observability Fundamentals

> Production system jokhon raat 3tay slow hoye jay, tokhon shudhu "CPU 90%" dekhe root cause khuje pawa jay na — ei module e apni shikhben kivabe modern observability design kore unknown failure guloke minute er moddhe diagnose kora jay.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) · [Monolith vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce checkout platform chalachen jekhane 18 ta microservice eksathe kaj kore: API Gateway, Auth, Cart, Pricing, Inventory, Payment, ar Notification. Ekdin Friday night flash sale er shomoy user ra complain korlo je "Pay Now" button e click korle 12 second hang hoye thake ar majhe majhe HTTP 504 timeout dey. Apni dashboard khule dekhlen CPU usage 42%, memory 55%, disk healthy, ar overall error rate matro 0.4%. Traditional monitoring bole dicche "shob green, kono alert fire hoy ni." Kintu apnar VIP customer ra taka pay korte parche na — proti minute e USD 15,000 revenue loss hocche.

Eikhanei **Monitoring** ar **Observability** er moddhe ashol parthokko dhora pore.

### Simple Analogy: Car Dashboard vs Airplane Flight Recorder

Ekta car er dashboard holo **Monitoring**. Oita apnake predefined kichu warning light dekhay: engine hot, low fuel, check battery. Apni age thekei janen ei failure gula hote pare ("known unknowns"), tai egular jonno gauge lagano ache. Kintu jodi car ta shudhu 70 km/h speed e barishal highway er kharap rastay left turn newar shomoy weird noise kore, dashboard er kono light e apnake bolte parbe na keno hocche.

Onnodike **Observability** holo modern airplane er black-box telemetry plus diagnostic port. Protita sensor high-resolution event emit kore — altitude, rudder angle, hydraulic pressure, engine vibration — ja diye engineer ra airplane khule na dekheo baire theke arbitrary question jiggesh korte pare: "Shudhu cold weather e, jokhon flap 15 degree te thake, tokhon fuel pressure drop korche kina?" Control theory theke asha definition onujayi, kono system er external output dekhe tar internal state koto bhalo bhabe bujha jay, shetai tar observability.

### What Breaks Without Proper Observability?

- **Endless War Rooms (High MTTR):** Engineer ra 3 ghonta dhore SSH kore random container er log grep kore, kintu bujhte pare na kon downstream service latency add korche. Mean Time to Recovery (MTTR) 10 minute theke 4 ghontay chole jay.
- **Alert Fatigue Without Context:** Threshold alert baje ("p99 latency above 1s"), kintu kon tenant, kon API version, ba kon database shard affected sheta na janay on-call engineer ra blind thake.
- **Hidden Tail Latency & Partial Outages:** Average latency 80ms thakleo ekta specific payment gateway ba single availability zone er p99 4.5s e chole jete pare, ja coarse aggregate metric e dhaka pore jay.
- **Runaway Telemetry Bills:** Planning chara shob log ar high-cardinality metric ingest korle observability bill production compute bill er 30%–50% e pouche jay.

Real-world distributed system — Stripe payment pipeline, Netflix playback engine, ba Uber dispatch — te observability optional add-on na; eta core architectural layer.

## 2. Architecture & Visual Diagram

Modern observability pipeline app code ke direct vendor backend er sathe tightly couple kore na. Tar bodole **OpenTelemetry (OTel)** standard use kore application theke telemetry emit kora hoy, tarpor ekta decoupled **OpenTelemetry Collector** layer oi data receive, filter, sample, ar enrich kore specialized storage backend e pathay.

```mermaid
flowchart LR
    subgraph Apps["Application Services"]
        SvcA["Checkout API (OTel SDK)"]
        SvcB["Payment Service (OTel SDK)"]
        SvcC["Inventory Worker (OTel SDK)"]
    end

    subgraph AgentLayer["Node Agent Layer"]
        Agent["OTel Collector Agent (DaemonSet)"]
    end

    subgraph GatewayLayer["Central Telemetry Pipeline"]
        GW["OTel Collector Gateway (Auto-Scaled)"]
        Proc["Processors (Memory Limiter, Batch, Tail Sampling)"]
        GW --> Proc
    end

    subgraph Storage["Specialized Telemetry Backends"]
        TSDB["Metrics Store (Prometheus / Mimir)"]
        LogStore["Log Store (Loki / Elasticsearch)"]
        TraceStore["Trace Store (Tempo / Jaeger)"]
        ProfStore["Profile Store (Pyroscope / Parca)"]
    end

    UI["Unified Query & Dashboards (Grafana)"]

    SvcA -- "OTLP gRPC" --> Agent
    SvcB -- "OTLP gRPC" --> Agent
    SvcC -- "OTLP gRPC" --> Agent
    Agent -- "Compressed OTLP" --> GW
    Proc -- "Remote Write" --> TSDB
    Proc -- "HTTP Push" --> LogStore
    Proc -- "OTLP gRPC" --> TraceStore
    Proc -- "Pprof / OTLP" --> ProfStore
    TSDB --> UI
    LogStore --> UI
    TraceStore --> UI
    ProfStore --> UI
```

### Architecture Walkthrough

1. **Application Services (OTel SDK):** Protita service vendor-neutral OpenTelemetry API/SDK use kore logs, metrics, traces, ar continuous profiles emit kore. Request ek service theke arek service e jawar shomoy HTTP header e W3C `traceparent` propagate hoy.
2. **Node Agent Layer (DaemonSet):** Protita Kubernetes node ba VM e ekta lightweight local OTel Collector Agent chole. App process local `127.0.0.1:4317` port e OTLP data pathiyei free hoye jay — network latency ba backend downtime app ke block kore na. Agent local host metadata (node name, pod IP, AZ) attach kore.
3. **Gateway Collector Layer:** Centralized, horizontally scaled Collector pool shob node theke data collect kore. Eikhane heavy kaaj hoy: PII redaction, cardinality filtering, tail-based trace sampling (jate ekta trace er shob span same collector instance e pouchay), ar batch compression.
4. **Specialized Backends & Unified UI:** Protita telemetry signal tar optimal storage engine e jay — metrics jay Time-Series DB te, logs jay indexed ba label-based log store e, traces jay distributed trace store e, ar profiles jay flamegraph store e. Query layer e `trace_id` ar **exemplars** diye engineer ra ek click e spike metric theke exact slow trace, log line, ar CPU flamegraph e jump korte pare.

## 3. Deep Dive & Working Mechanism

### 3.1 Monitoring vs Observability: Known Unknowns vs Unknown Unknowns

Monitoring ar observability ekta arektar replacement na — dutoi dorkar, kintu tader scope alada:

- **Monitoring** answer kore: *"System ki healthy ache?"* Eta pre-aggregated dashboard ar threshold alert er upor chole. Apni age thekei janen disk 90% full hole ba error rate 1% cross korle problem hobe. Eta **known unknowns** detect korar jonno best.
- **Observability** answer kore: *"System keno eirokom behavior korche?"* Eta high-dimensional, rich-context telemetry data ke ad-hoc slice ar dice korte dey. Apni jodi age theke predict na-o koren je "iOS app v4.2 er users jara bKash diye 5000+ BDT order dicche tader request Redis lock contention e atkacche", tao apni live data query kore 2 minute e root cause ber korte parben. Eta **unknown unknowns** debug korar jonno built.

Black-box monitoring (bahir theke synthetic HTTP probe ba `/health` check) user perspective dey, ar white-box observability (service er bhetor theke emitted metrics, spans, logs, profiles) internal execution visibility dey.

### 3.2 The Four Telemetry Signals (Logs, Metrics, Traces, Profiles)

Traditional "three pillars" model ekhon **four signals** e evolve hoyeche, karon continuous profiling production bottleneck khuje pete game-changer:

1. **Metrics (Aggregatable Numbers Over Time):** Fixed interval e (e.g., 15s) numeric measurement store kore — Counter (monotonic count), Gauge (point-in-time value), Histogram (latency distribution buckets). Extremely cheap to store ar query, alerting er jonno ideal. Kintu individual request context thake na. Deep mechanics er jonno dekhun [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) ebong [Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases).
2. **Logs (Timestamped Discrete Events):** Application er bhetore ghotona gulo structured JSON record hishebe emit hoy (`timestamp`, `level`, `service`, `trace_id`, `user_id`, `error_code`). Rich debugging detail thake, kintu high traffic e volume explode kore (10,000 RPS e 1 KB log/req mane ~864 GB/day raw data). Production log pipeline er jonno dekhun [Logging at Scale](/track-13-observability/02-logging).
3. **Traces (End-to-End Request Lifecycle):** Ekta user request jokhon 15 ta microservice, message queue, ar DB call cross kore, tokhon ekta unique `trace_id` shob hop ke jure dey. Protita operation ekta **Span** (`span_id`, `parent_span_id`, `start_time`, `duration`, `attributes`, `status`). Distributed latency bottleneck khujte indispensable. Bistarito dekhun [Distributed Tracing](/track-13-observability/04-distributed-tracing).
4. **Continuous Profiles (Code-Level Resource Attribution):** Trace bole dey `PaymentService.Charge()` 850ms niyeche, kintu bolte pare na kon function line e CPU spin korche ba kon object heap memory leak korche. Low-overhead eBPF ba runtime profiler (1%–2% CPU overhead) protita 10ms e stack trace sample kore flamegraph banay. Bistarito dekhun [Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging).

**Signal Correlation Mechanism:** Alada silo te thakle ei 4 ta signal er value half hoye jay. Correlation er glue holo **Trace Context + Exemplars**:
- Metric histogram bucket e ekta **Exemplar** attach thake (ekta sample `trace_id` jei request oi slow bucket e poreche).
- Dashboard e p99 spike dekhle exemplar e click kore direct oi slow **Trace** open kora jay.
- Trace viewer e span er `trace_id` ar `span_id` diye filter korle exact oi request er **Logs** ar **Profile** span-level flamegraph eksathe dekhay.

### 3.3 Cardinality and Telemetry Cost Math

Observability architecture e shobcheye boro silent killer holo **High Cardinality** — specially metrics e.

**Cardinality** mane holo ekta metric er shob label (dimension) er unique value combination er total shonkha (Cartesian product).

```text
Active Time Series = Metric Count x (Unique Values of Label 1) x (Unique Values of Label 2) x ... x (Unique Values of Label N)
```

Ekta concrete math dekhi. Dhorun apnar ekta HTTP latency histogram ache `http_server_request_duration_seconds` jar 12 ta latency bucket ache:

- **Safe Low-Cardinality Design:**
  - `service` (10 values) x `method` (4 values) x `route` (20 normalized templates like `/orders/:id`) x `status_class` (5 values) x 12 buckets
  - Total active series = `10 x 4 x 20 x 5 x 12 = 48,000` series.
  - Prometheus memory footprint (~3 KB per active series) = **~144 MB RAM**. Completely healthy.

- **Disastrous Unbounded-Cardinality Design:**
  - Konojon bhul kore `route` er jaygay raw URL path (`/orders/ord_998123`) othoba `user_id` (500,000 active users) label add korlo.
  - Total active series = `10 x 4 x 500,000 x 5 x 12 = 1,200,000,000` (1.2 billion) series!
  - Memory required = **~3.6 TB RAM** — apnar Prometheus/TSDB minutes er moddhe OOM crash korbe, ar SaaS vendor (Datadog/Grafana Cloud) use korle monthly bill USD 2,000 theke USD 80,000+ e jump korbe.

**Golden Rule of Cardinality Placement:**
- **Metrics:** Strictly low-cardinality (bounded sets like `service`, `env`, `http_route`, `status_class`, `region`). Keep unique combinations per metric under 10,000–50,000.
- **Traces & Structured Logs (Wide Events):** High-cardinality fields (`user_id`, `order_id`, `tenant_id`, `request_id`, `db_query_fingerprint`) ekhane rakhen. Trace store ar columnar log store (ClickHouse, Tempo, Loki structured metadata) high-cardinality filtering er jonno optimized.

### 3.4 Frameworks for What to Measure: Golden Signals, RED, and USE

Ki metric track korben sheta guess korar dorkar nai. Industry te 3 ta battle-tested method ache, ar protitar alada layer ache:

1. **Four Golden Signals (Google SRE — User-Facing Systems):**
   - **Latency:** Request serve korte koto time lagche. *Crucial:* Successful request latency ar failed request latency alada track korun (fast 500 error average latency komiye misleading graph banate pare). Track p50, p95, p99 — never rely solely on average.
   - **Traffic:** System e koto demand asche (HTTP RPS, gRPC calls/sec, Kafka messages/sec).
   - **Errors:** Explicit failures (HTTP 5xx, uncaught exceptions) ebong implicit failures (HTTP 200 with empty/wrong payload, policy violation).
   - **Saturation:** System tar capacity limit er koto kache ("how full" is the bottleneck resource — CPU run queue length, DB connection pool waiting count, thread pool queue depth). Performance cliff saturation 75%–85% cross korlei shuru hoy.

2. **RED Method (Tom Wilkie — Request-Driven Microservices):**
   - **Rate:** Requests per second served by the service.
   - **Errors:** Number or ratio of failed requests per second.
   - **Duration:** Distribution (histogram) of request processing time.
   - RED holo Golden Signals er microservice-focused subset — protita service er API boundary te uniform dashboard ar SLO bananor jonno ideal. See [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) ebong [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards).

3. **USE Method (Brendan Gregg — Hardware & Infrastructure Resources):**
   - **Utilization:** Resource koto percent time busy ache (e.g., CPU 82% busy, NVMe IOPS 70% utilized).
   - **Saturation:** Resource handle korte na pere koto extra work queue te jome ache (Linux load average > cores, TCP SYN backlog drops, memory swap-in rate).
   - **Errors:** Hardware/OS level error events (NIC packet drops, disk read retries, OOM kills).
   - **How RED + USE work together:** RED apnake bole *"Checkout API er p99 latency 1.8s e uthe geche"* (symptom). USE apnake bole *"DB node er NVMe disk utilization 99% ar I/O queue depth 64"* (infrastructure root cause).

### 3.5 Instrumentation Strategy

Production system instrument korar shomoy blind auto-instrumentation ba shob manually likha — konotai optimal na. Best practice holo **Layered Hybrid Strategy**:

1. **Step 1 — Auto-Instrumentation First (Baseline Coverage in Hours):**
   - OTel zero-code agents ba framework hooks (HTTP server/client, gRPC, PostgreSQL driver, Redis client, Kafka producer/consumer) enable korun. Eta 80% boilerplate coverage dey: W3C `traceparent` header propagation, standard RED metrics, ar DB/HTTP client spans.
2. **Step 2 — Semantic Conventions Standardization:**
   - OpenTelemetry Semantic Conventions follow korun (`http.request.method`, `http.route`, `db.system`, `service.name`, `deployment.environment.name`). Standardized attribute name na thakle cross-team dashboard ar generic alert rule kaj korbe na.
3. **Step 3 — Manual Business-Domain Instrumentation (High-Signal Context):**
   - Critical business flow (checkout, fraud check, ledger transfer) e custom span ar low-cardinality metric add korun (`checkout.payment.attempts`, `inventory.reservation.duration`). High-cardinality business ID (`order.id`, `payment.provider`, `tenant.tier`) active span attribute hishebe attach korun.
4. **Step 4 — Sampling Strategy & Overhead Budget:**
   - **Overhead Budget:** Instrumentation CPU overhead `< 2%` ar memory overhead `< 5%` er niche rakhun. Never run synchronous network exports on the request hot path.
   - **Head-Based Sampling:** Trace shuru howar shomoy (root service e) decision neya hoy — e.g., 5% random traffic keep koro. Very cheap, kintu 95% rare error trace haray jete pare.
   - **Tail-Based Sampling:** Collector Gateway te purapuri trace finish howar por decision neya hoy — "100% error trace keep koro, 100% latency > 500ms trace keep koro, ar healthy fast traffic er matro 2% keep koro." Memory cost beshi (trace buffer korte hoy), kintu debugging value 10x better.

### 3.6 OpenTelemetry Architecture Internals

OpenTelemetry (CNCF graduated/de-facto industry standard) vendor lock-in shesh koreche. Tar architecture 4 ta strict building block e bhag kora:

```mermaid
flowchart LR
    Code["App Code (OTel API Only)"] --> SDK["OTel SDK (TracerProvider, MeterProvider, LoggerProvider)"]
    SDK --> Batch["BatchSpanProcessor / PeriodicMetricReader"]
    Batch -- "OTLP/gRPC (Protobuf over HTTP/2)" --> Recv["Collector Receivers (otlp, prometheus, filelog)"]
    Recv --> Mem["Processor: memory_limiter"]
    Mem --> Redact["Processor: transform / attributes"]
    Redact --> Sample["Processor: tail_sampling / batch"]
    Sample --> Exp["Collector Exporters (otlp, prometheusremotewrite, loki)"]
```

1. **Strict API vs SDK Separation:**
   - Library author ar business code shudhu **OTel API** import kore (zero heavy dependency, no-op implementation by default).
   - Application entrypoint (`main.go` ba `instrumentation.ts`) e **OTel SDK** wire kora hoy, ja sampling, resource detection, batching, ar exporter configure kore.
2. **Context & Propagation Layer:**
   - In-process context (`AsyncLocalStorage` in Node.js, `context.Context` in Go) current active span track kore.
   - Cross-service boundary te W3C Trace Context (`traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`) ar `baggage` header propagate hoy — even across async Kafka message headers ([Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).
3. **OTLP Wire Protocol:**
   - OpenTelemetry Protocol (OTLP) default hishebe **gRPC over HTTP/2 with Protobuf** (`port 4317`) ba **HTTP/Protobuf** (`port 4318`) use kore ([gRPC & Protobuf](/track-03-api-design/03-grpc-and-protobuf)). Payload compact, strongly typed, ar zstd/gzip compressed.
4. **OpenTelemetry Collector Pipeline:**
   - **Receivers:** Data ingest kore (push via `otlp`, pull via `prometheus` scrape, tail files via `filelog`).
   - **Processors:** Sequential chain e data transform kore. Order matter kore! Always put `memory_limiter` **first** (backpressure create kore OOM prevent korte) ar `batch` **last** (network round-trips komate).
   - **Exporters:** Processed batch ke ek ba ekadhik destination e pathay — dual-write kore zero-downtime e Datadog theke Grafana stack e migrate kora possible.
   - **Connectors & Extensions:** Connectors ek pipeline er output ke arek pipeline er input banay (e.g., `spanmetrics` connector trace span theke automatically RED metrics generate kore!). Extensions health check (`health_check`), zPages, ar auth handle kore.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: TypeScript OpenTelemetry SDK Setup + Bounded-Cardinality RED Instrumentation

Ei TypeScript example ta dekhay kivabe ekta Node.js 20+ production service e OpenTelemetry SDK bootstrap korte hoy — OTLP gRPC exporter, graceful shutdown timeout, custom RED metric (explicit histogram buckets + safe route template), ar trace context correlation shoho.

```ts
// src/observability/telemetry.ts
import { metrics, trace, SpanStatusCode } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import type { IncomingMessage, ServerResponse } from 'node:http';

const OTEL_COLLECTOR_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://127.0.0.1:4317';
const METRIC_EXPORT_INTERVAL_MS = 15_000;
const EXPORT_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Explicit latency buckets in seconds aligned with SLO thresholds (50ms to 5s)
const HTTP_DURATION_BUCKETS_SEC = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0];

let sdkInstance: NodeSDK | null = null;

export function initTelemetry(serviceName: string, version: string): void {
  if (sdkInstance) {
    return;
  }

  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_SERVICE_VERSION]: version,
    'deployment.environment.name': process.env.NODE_ENV ?? 'production',
  });

  const traceExporter = new OTLPTraceExporter({
    url: OTEL_COLLECTOR_ENDPOINT,
    timeoutMillis: EXPORT_TIMEOUT_MS,
  });

  const metricReader = new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: OTEL_COLLECTOR_ENDPOINT,
      timeoutMillis: EXPORT_TIMEOUT_MS,
    }),
    exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
    exportTimeoutMillis: EXPORT_TIMEOUT_MS,
  });

  sdkInstance = new NodeSDK({
    resource,
    traceExporter,
    metricReader,
  });

  sdkInstance.start();
}

export async function shutdownTelemetry(): Promise<void> {
  if (!sdkInstance) {
    return;
  }
  // Flush buffered spans and metrics within a strict deadline on SIGTERM
  const timeoutPromise = new Promise<void>((_, reject) =>
    setTimeout(() => reject(new Error('OTel shutdown timed out')), SHUTDOWN_TIMEOUT_MS),
  );
  try {
    await Promise.race([sdkInstance.shutdown(), timeoutPromise]);
  } catch (err) {
    console.error('Failed to flush telemetry cleanly:', err);
  }
}

// RED instrumentation helper with strict cardinality bounds
const meter = metrics.getMeter('checkout-http-meter', '1.0.0');
const tracer = trace.getTracer('checkout-http-tracer', '1.0.0');

const httpRequestsTotal = meter.createCounter('http_server_requests_total', {
  description: 'Total HTTP requests processed by route template and status class',
});

const httpRequestDuration = meter.createHistogram('http_server_request_duration_seconds', {
  description: 'HTTP server request duration in seconds',
  unit: 's',
  advice: { explicitBucketBoundaries: HTTP_DURATION_BUCKETS_SEC },
});

export async function handleWithRedObservability(
  req: IncomingMessage,
  res: ServerResponse,
  routeTemplate: string, // Normalized route like "/api/v1/orders/:id", NEVER raw URL
  handler: () => Promise<void>,
): Promise<void> {
  const startNs = process.hrtime.bigint();
  const method = req.method ?? 'UNKNOWN';

  await tracer.startActiveSpan(`${method} ${routeTemplate}`, async (span) => {
    try {
      span.setAttribute('http.request.method', method);
      span.setAttribute('http.route', routeTemplate);
      await handler();
      if (res.statusCode >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${res.statusCode}` });
      }
    } catch (error) {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'Unhandled request error' });
      res.statusCode = 500;
      throw error;
    } finally {
      const durationSec = Number(process.hrtime.bigint() - startNs) / 1e9;
      const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
      // Bounded labels keep cardinality predictable: method x routeTemplate x statusClass
      const metricAttrs = {
        'http.request.method': method,
        'http.route': routeTemplate,
        'http.response.status_class': statusClass,
      };
      httpRequestsTotal.add(1, metricAttrs);
      httpRequestDuration.record(durationSec, metricAttrs);
      span.setAttribute('http.response.status_code', res.statusCode);
      span.end();
    }
  });
}
```

**Keno eta production-ready?** Prothomei lokkho korun `routeTemplate` parameter e amra raw URL (`/api/v1/orders/ord_8812`) na pathiye normalized route (`/api/v1/orders/:id`) ar `status_class` (`2xx`, `5xx`) use korechi — jar fole metric cardinality bounded thake. Ditiyoto, `SIGTERM` e pod terminate howar age `shutdownTelemetry()` 10-second deadline diye buffered span ar metric flush kore, jate crash ba rolling deploy er last request gulo haray na jay.

### Example 2: Production OpenTelemetry Collector Gateway Configuration

Nicher `otel-collector-config.yaml` ta ekta central Gateway Collector setup dekhay: eta OTLP ingest kore, `memory_limiter` diye OOM thekay, PII scrub kore, `tail_sampling` diye shob error ar slow trace rakhay, `spanmetrics` connector diye trace theke RED metrics auto-generate kore, ar batch kore Prometheus/Tempo/Loki te export kore.

```yaml
# otel-collector-config.yaml
extensions:
  health_check:
    endpoint: 0.0.0.0:13133

receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
        max_recv_msg_size_mib: 16
      http:
        endpoint: 0.0.0.0:4318

processors:
  # MUST be first: applies backpressure before collector pod hits OOMKill
  memory_limiter:
    check_interval: 1s
    limit_mib: 3200
    spike_limit_mib: 800

  # Strip sensitive PII and unbounded cardinality attributes from spans/logs
  attributes/scrub_pii:
    actions:
      - key: http.request.header.authorization
        action: delete
      - key: user.email
        action: hash
      - key: credit_card.number
        action: delete

  # Keep 100% errors, 100% slow traces (> 500ms), and 5% baseline healthy traffic
  tail_sampling:
    decision_wait: 10s
    num_traces: 100000
    expected_new_traces_per_sec: 2000
    policies:
      - name: errors-policy
        type: status_code
        status_code:
          status_codes: [ERROR]
      - name: slow-traces-policy
        type: latency
        latency:
          threshold_ms: 500
      - name: probabilistic-baseline
        type: probabilistic
        probabilistic:
          sampling_percentage: 5.0

  # MUST be near the end: reduces network syscalls and improves compression
  batch:
    send_batch_size: 4096
    send_batch_max_size: 8192
    timeout: 5s

connectors:
  # Derives RED metrics directly from unsampled spans before tail_sampling drops them
  spanmetrics:
    histogram:
      explicit:
        buckets: [10ms, 50ms, 100ms, 250ms, 500ms, 1s, 2.5s, 5s]
    dimensions:
      - name: http.request.method
      - name: http.route
      - name: http.response.status_code
    dimensions_cache_size: 10000
    metrics_flush_interval: 15s

exporters:
  otlp/tempo:
    endpoint: tempo-distributor.observability.svc:4317
    compression: zstd
    timeout: 10s
    retry_on_failure:
      enabled: true
      initial_interval: 2s
      max_interval: 30s
      max_elapsed_time: 120s
    sending_queue:
      enabled: true
      num_consumers: 8
      queue_size: 2000

  prometheusremotewrite:
    endpoint: http://mimir-distributor.observability.svc:8080/api/v1/push
    timeout: 10s
    resource_to_telemetry_conversion:
      enabled: false

  otlphttp/loki:
    endpoint: http://loki-gateway.observability.svc/otlp
    timeout: 10s

service:
  extensions: [health_check]
  pipelines:
    # Fan-out 1: 100% unsampled spans feed spanmetrics for accurate RED counters/histograms
    traces/metrics:
      receivers: [otlp]
      processors: [memory_limiter, attributes/scrub_pii]
      exporters: [spanmetrics]
    # Fan-out 2: tail_sampling filters traces before exporting to Tempo (no duplicate writes)
    traces/sampled:
      receivers: [otlp]
      processors: [memory_limiter, attributes/scrub_pii, tail_sampling, batch]
      exporters: [otlp/tempo]
    metrics:
      receivers: [otlp, spanmetrics]
      processors: [memory_limiter, batch]
      exporters: [prometheusremotewrite]
    logs:
      receivers: [otlp]
      processors: [memory_limiter, attributes/scrub_pii, batch]
      exporters: [otlphttp/loki]
```

**Important architectural detail:** Ei config e ekta classic subtlety ache — `spanmetrics` connector ke oboshshoi **tail_sampling er age** (100% unsampled spans er upor) chalate hoy. Jodi sampled traces theke RED metric banan, tahole traffic rate ar error percentage bhul ashbe. Ar `sending_queue` plus `retry_on_failure` thakay temporary backend restart e telemetry drop hoy na.

### Example 3: Go Structured Logging with Trace Correlation & Panic Recovery

Go backend service e `log/slog` er sathe OpenTelemetry context theke `trace_id` ar `span_id` inject korle log ar trace er moddhe instant correlation toiri hoy.

```go
// internal/observability/http_middleware.go
package observability

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
)

const tracerName = "payment-service/http"

type statusRecorder struct {
	http.ResponseWriter
	statusCode int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.statusCode = code
	sr.ResponseWriter.WriteHeader(code)
}

// LoggerFromContext enriches slog with active trace_id and span_id for cross-signal jumps.
func LoggerFromContext(ctx context.Context, base *slog.Logger) *slog.Logger {
	spanCtx := trace.SpanContextFromContext(ctx)
	if !spanCtx.IsValid() {
		return base
	}
	return base.With(
		slog.String("trace_id", spanCtx.TraceID().String()),
		slog.String("span_id", spanCtx.SpanID().String()),
		slog.Bool("trace_sampled", spanCtx.IsSampled()),
	)
}

// InstrumentHandler wraps an HTTP handler with span lifecycle, panic safety, and correlated logs.
func InstrumentHandler(routePattern string, logger *slog.Logger, next http.Handler) http.Handler {
	tracer := otel.Tracer(tracerName)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		ctx, span := tracer.Start(r.Context(), r.Method+" "+routePattern,
			trace.WithSpanKind(trace.SpanKindServer),
			trace.WithAttributes(
				attribute.String("http.request.method", r.Method),
				attribute.String("http.route", routePattern),
			),
		)
		defer span.End()

		rec := &statusRecorder{ResponseWriter: w, statusCode: http.StatusOK}
		reqLogger := LoggerFromContext(ctx, logger)

		defer func() {
			if recovered := recover(); recovered != nil {
				span.SetStatus(codes.Error, "panic recovered")
				rec.WriteHeader(http.StatusInternalServerError)
				reqLogger.Error("http handler panicked",
					slog.Any("panic", recovered),
					slog.String("route", routePattern),
				)
			}
		}()

		next.ServeHTTP(rec, r.WithContext(ctx))

		durationMs := float64(time.Since(start).Microseconds()) / 1000.0
		span.SetAttributes(attribute.Int("http.response.status_code", rec.statusCode))
		if rec.statusCode >= http.StatusInternalServerError {
			span.SetStatus(codes.Error, http.StatusText(rec.statusCode))
			reqLogger.Error("request failed",
				slog.String("route", routePattern),
				slog.Int("status", rec.statusCode),
				slog.Float64("duration_ms", durationMs),
			)
			return
		}

		reqLogger.Info("request completed",
			slog.String("route", routePattern),
			slog.Int("status", rec.statusCode),
			slog.Float64("duration_ms", durationMs),
		)
	})
}
```

Eikhane `LoggerFromContext` helper ta protita JSON log line e `trace_id` ar `span_id` add kore dey. Fole production e kono panic ba HTTP 500 log dekhlei engineer shorashori oi `trace_id` copy kore Tempo/Jaeger e paste kore upstream caller theke downstream SQL query porjonto purapuri call tree dekhte pare.

## 5. System Designer's Trade-offs

### Comparing Telemetry Signals

| Signal | Primary Question Answered | Cardinality Tolerance | Storage & Cost Profile | Typical Storage Engine | Primary Use Case |
| --- | --- | --- | --- | --- | --- |
| **Metrics** | Is the system healthy? What is the trend or SLO burn rate? | Low (strictly bounded labels) | Cheapest (~1–2 bytes/sample compressed) | Prometheus, Mimir, VictoriaMetrics | Alerting, autoscaling, SLO dashboards, RED/USE |
| **Structured Logs** | What exact event or error state occurred inside this component? | High (arbitrary JSON fields) | Expensive at scale (text + index size) | Loki, Elasticsearch, ClickHouse | Audit trails, exact error payload, business events |
| **Distributed Traces** | Where did time go across service hops for this request? | High (span attributes) | Moderate–High (requires sampling at scale) | Tempo, Jaeger, Honeycomb | Cross-service latency debugging, dependency maps |
| **Continuous Profiles** | Which exact function line consumes CPU, heap, or lock time? | Medium (label-scoped stacks) | Low–Moderate (1%–2% CPU overhead) | Pyroscope, Parca | Memory leak hunts, hot-loop CPU optimization |
| **Wide Events** | Why did this specific user/tenant fail on this request? | Very High (50–200 fields/event) | Moderate (columnar compression + sampling) | ClickHouse, Honeycomb | High-dimensional exploratory debugging (unknown unknowns) |

### Full OpenTelemetry + Collector Stack vs Lightweight / Vendor-Native Agents

- **When to use (Full OTel + Collector Architecture):**
  - Multi-service distributed systems (5+ services or polyglot stack: Go, Node.js, Python, Java).
  - High traffic jekhane tail-based sampling, PII scrubbing, ar cost control central pipeline e dorkar.
  - Vendor lock-in avoid korte chan (future e Datadog theke self-hosted Grafana LGTM ba ClickHouse e switch korar flexibility).
  - Multi-team organization jekhane unified semantic conventions enforce kora mandatory.

- **When NOT to use (Keep It Simple):**
  - Early-stage MVP ba single monolith with 1 database ar < 50 RPS traffic — ekhane complex 2-tier OTel Collector cluster chalano over-engineering. Direct structured logs + single Prometheus scrape + managed APM enough.
  - Ultra-low-latency trading kernel (< 100 microsecond budget) jekhane standard SDK allocation overhead o unacceptable (sekhane lock-free ring buffers ba out-of-band eBPF telemetry use hoy).

- **Pros of OpenTelemetry Standard:**
  - Zero vendor lock-in: SDK instrumentation ekbar likhle backend switch korte shudhu Collector YAML er exporter change korlei hoy.
  - Unified correlation model (`Resource`, `Context`, `trace_id`) across all 4 signals.
  - Collector pipeline decouples app stability from telemetry backend outages.

- **Cons of OpenTelemetry Standard:**
  - Operational overhead: Gateway Collector scaling, tail-sampling load balancing (trace-ID-aware routing lagbe jate same trace er shob span ek collector e jay), ar memory tuning manage korte hoy.
  - Maturity asymmetry: Traces ar Metrics rock-solid, Logs stable, kintu OTel Profiles spec ekhono comparatively newer ecosystem (2025–2026 e rapid adoption cholche).

- **Alternatives:**
  - **Proprietary Vendor Agents (Datadog Agent, New Relic, Dynatrace):** Faster Day-1 setup, polished out-of-the-box UI, kintu high recurring cost ar strong vendor lock-in.
  - **eBPF Zero-Instrumentation Tools (Grafana Beyla, Pixie, Cilium Hubble):** Kernel level theke HTTP/gRPC/SQL RED metrics ar basic traces collect kore code touch na korei — legacy binary ba third-party service er jonno awesome, kintu custom business attributes (like `tenant_tier` ba `order_id`) capture korte pare na.
  - **Service Mesh Telemetry (Istio / Envoy):** Network hop metrics ar trace headers automatically emit kore ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)), kintu internal application logic, async workers, ar in-process bottlenecks dekhte pare na.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Unbounded High-Cardinality Metric Labels (TSDB OOM & Billing Explosion)
- **Symptom:** Prometheus pod bar-bar `OOMKilled` hocche, Grafana dashboard query timeout dicche, othoba monthly observability invoice 10x jump koreche.
- **Root cause:** Kono developer HTTP metric e raw URL path (`/users/883921/orders`), `user_id`, `request_id`, ba raw exception message ke label hishebe attach koreche, jar fole millions of ephemeral time series toiri hoyeche.
- **Fix:** Metric labels strictly bounded set e limit korun (`route_template`, `status_class`, `method`). High-cardinality attributes shudhu trace spans ba structured logs e rakhun. Collector e cardinality cap ar CI te metric lint check add korun.

### Pitfall 2: Running Tail Sampling Behind a Round-Robin Load Balancer
- **Symptom:** Distributed trace gulo bhanga-chora (orphan spans), missing root spans, ar error trace gulo intermittently drop hoye jacche despite `status_code: ERROR` tail-sampling policy.
- **Root cause:** Tail sampling er jonno ekta trace er **shob span** eki Gateway Collector instance er memory te joma hote hoy. Standard round-robin Kubernetes Service spans guloke random collector pods e choriye dey, tai kono pod e complete trace dekhte pay na.
- **Fix:** Two-tier Gateway topology use korun: prothome ekta stateless Collector layer **Load Balancing Exporter** (`routing_key: traceID`) diye consistent hashing kore same `trace_id` er shob span ke exact same downstream tail-sampling Collector instance e route korbe.

### Pitfall 3: Missing `memory_limiter` Processor in OTel Collector
- **Symptom:** Traffic spike ba downstream backend slow-down er shomoy OTel Collector pods crash-loop e pore, ar app memory buffer fill hoye telemetry silently drop hoy.
- **Root cause:** Export backend slow hole Collector er sending queue RAM e grow korte thake. `memory_limiter` processor na thakle Go runtime GC adjust korar agei Kubernetes OOM killer process mere fele.
- **Fix:** Protita pipeline er **first processor** hishebe `memory_limiter` configure korun (`limit_mib` = 80% of container memory limit, `spike_limit_mib` = 20%). Sathe `GOMEMLIMIT` env variable set korun ar Collector er own internal metrics monitor korun.

### Pitfall 4: Uncorrelated Telemetry Silos (Orphaned Logs & Metrics)
- **Symptom:** Alert fire hoyeche ("Checkout p99 > 2s"), kintu on-call engineer ke 3 ta alada tool e timestamp milie manually log ar trace khujte 40 minute lagche.
- **Root cause:** Metrics e Exemplars enable kora nei, ar application logger e `trace_id` / `span_id` inject kora hoy ni. Ar service name ek tool e `checkout-api`, arek tool e `checkout_svc`.
- **Fix:** OTel Semantic Conventions diye universal `service.name` enforce korun, protita structured log line e `trace_id` + `span_id` inject korun, ar Prometheus histogram e OpenMetrics **Exemplars** enable korun jate 1-click drilldown kaj kore.

### Pitfall 5: Synchronous Telemetry Export on the Request Hot Path
- **Symptom:** Observability vendor ba internal collector e 2-second latency spike hole production API er p99 latency-o 2 second bere jay, even though business logic fast.
- **Root cause:** Application code e `SimpleSpanProcessor` ba synchronous HTTP log shipping use kora hoyeche, ja request finish korar age remote endpoint er ACK er jonno wait kore.
- **Fix:** Production e shobshomoy `BatchSpanProcessor` / async buffered exporter use korun, strict timeout (2s–5s) set korun, ar local Node Agent (`127.0.0.1:4317`) e offload korun — observability failure kokhonoi production request fail korbe na.

### 1-Minute Cheat Sheet

- **Monitoring vs Observability:** Monitoring = "Is it broken?" (known unknowns via alerts/thresholds). Observability = "Why is it behaving this way?" (unknown unknowns via high-dimensional slicing).
- **4 Signals & Their Roles:** **Metrics** (cheap trends & alerting), **Logs** (discrete rich events), **Traces** (cross-service latency paths), **Profiles** (code-level CPU/memory flamegraphs).
- **Correlation Glue:** Always propagate W3C `traceparent`, inject `trace_id` + `span_id` into structured JSON logs, and enable Prometheus **Exemplars** on latency histograms.
- **Cardinality Law:** Metrics = strictly low cardinality (normalized route `/orders/:id`, status class `5xx`). Traces & logs = high cardinality (`user_id`, `order_id`, `tenant_id`).
- **Golden Signals (User-Facing):** Latency (separate success vs error, track p95/p99), Traffic, Errors, Saturation.
- **RED vs USE:** Use **RED** (Rate, Errors, Duration) on every microservice boundary; use **USE** (Utilization, Saturation, Errors) on every hardware/infra resource (CPU, memory, disk, NIC, DB pool).
- **Sampling Trade-off:** Head-based sampling is cheap but misses rare errors; **tail-based sampling** keeps 100% errors + slow traces + 1%–5% healthy traffic, requiring trace-ID-aware routing across collectors.
- **OpenTelemetry Pipeline Order:** Always wire `memory_limiter` **first**, scrubbing/sampling in the middle, and `batch` **last**; compute `spanmetrics` **before** tail sampling.
- **Instrumentation Rule:** Start with auto-instrumentation for baseline coverage and context propagation, then add manual spans/attributes only for high-value business logic.
- **Failure Isolation Invariant:** Telemetry exports must always be asynchronous, bounded in memory, and fail-open — an observability outage must never degrade customer traffic.
