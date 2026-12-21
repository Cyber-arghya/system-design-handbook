---
title: "Asynchronous Processing Fundamentals"
description: "Learn sync vs async request handling, producer-consumer queues, shock absorption, back-pressure, point-to-point vs pub/sub, and temporal decoupling."
---

# Asynchronous Processing Fundamentals

> Request-response model kothay bhenge pore, ar message queue, back-pressure, ar temporal decoupling diye kivabe resilient high-throughput system banano jay — shob core mental model ei module e shikhben.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekjon user "Place Order" button e click korlo. Apnar checkout API jodi shob kaj ekta single synchronous HTTP request er moddhe sequentially kore, tahole latency breakdown kemon hobe dekhen:

1. Inventory reserve kora (PostgreSQL write): `30ms`
2. Payment gateway charge kora (Stripe/SSLCommerz HTTP call): `400ms`
3. PDF invoice generate kora (CPU-heavy rendering): `650ms`
4. Order confirmation email pathano (external SMTP/SendGrid API): `500ms`
5. Analytics pipeline e event push kora: `200ms`

Total user-facing latency: `1,780ms` — ar sheta best-case scenario! Ekhon bhabun, Eid flash sale er shomoy traffic hothat 10x bere gelo, ar SendGrid hothat 8 second kore response dicche ba completely down hoye geche. Synchronous flow e ki ghotbe?

- **Latency explosion:** Puro checkout API er p99 latency `1.8s` theke jump kore `10s+` e chole jabe.
- **Resource exhaustion:** Prottekta blocked HTTP request ekta web worker thread, memory buffer, ar open socket dhore rakhbe. 500 concurrent checkout aslei server er thread pool ar database connection pool exhausted hoye jabe (details in [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
- **Cascading failure:** Ekta non-critical dependency (email provider) down howar karone apnar core revenue-generating checkout service-o `504 Gateway Timeout` diye fail korbe. User money charge hoye gelo ki na bujhte parbe na, abar retry button press korbe, ar system aro crush hobe.

### The Restaurant Kitchen Analogy

Ekta busy restaurant er kotha bhabun. Waiter (apnar API server) jodi customer er kach theke burger er order niye kitchen e giye grill er shamne 12 minute dariye thakto burger ready howa porjonto, tahole pura restaurant e shudhu 3-4 ta table serve kora jeto — dorjar baire customer er line pore jeto.

Real restaurant e eta hoy na. Waiter order ta paper ticket e likhe kitchen counter er rail (message queue) e clip kore dey, customer ke immediately bole "Order confirmed, 12 minute e ashche" (`HTTP 202 Accepted`), ar next table serve korte chole jay. Kitchen er chef-ra (background workers) nijer pace e ticket tule ranna kore. Waiter ar chef duijon e mutually decoupled.

### Where Asynchronous Processing Shows Up in Real Systems

Production systems e asynchronous processing pray shob scale-sensitive flow te thake:

- **E-commerce & Fintech:** Order confirmation emails, PDF invoice generation, fraud scoring, accounting ledger reconciliation, webhook delivery.
- **Media Platforms:** YouTube ba Instagram e video upload howar por 1080p, 720p, ar 480p transcoding, thumbnail extraction, content moderation.
- **Notifications & Feeds:** Push notifications, SMS OTP dispatch, news feed fan-out to millions of followers.
- **Data Infrastructure:** Search index updates (PostgreSQL to Elasticsearch sync), audit log ingestion, billing usage aggregation.

Core insight ekta-i: **User ke shudhu shei kajer jonno wait koran jeta order confirm korar jonno strictly mandatory** (inventory reserve + payment authorization). Baki shob kaj background e asynchronously move korun.

## 2. Architecture & Visual Diagram

Nicher diagram e duita approach side-by-side dekha jacche: ekta tightly coupled synchronous chain, arekta asynchronous decoupled architecture jekhane broker shock absorber hishebe kaj kore, point-to-point worker pool heavy task process kore, ar pub/sub topic independent downstream services e event fan-out kore.

```mermaid
flowchart LR
    subgraph SyncFlow["Synchronous Coupled Chain (Fragile)"]
        direction LR
        C1["Client"] -->|"POST /orders (1800ms)"| API1["Checkout API"]
        API1 -->|"400ms"| PAY1["Payment API"]
        API1 -->|"650ms"| PDF1["PDF Generator"]
        API1 -->|"500ms"| MAIL1["Email Provider"]
    end

    subgraph AsyncFlow["Asynchronous Decoupled Architecture (Resilient)"]
        direction LR
        C2["Client"] -->|"POST /orders (430ms -> 202)"| API2["Checkout API"]
        API2 -->|"Sync Critical Path"| PAY2["Payment + DB"]
        API2 -->|"Publish Event (5ms)"| BROKER["Message Broker / Queue"]

        BROKER -->|"Point-to-Point"| W1["Invoice Worker 1"]
        BROKER -->|"Point-to-Point"| W2["Invoice Worker 2"]

        BROKER -->|"Pub/Sub Fan-Out"| S1["Email Service"]
        BROKER -->|"Pub/Sub Fan-Out"| S2["Analytics Pipeline"]
        BROKER -->|"Pub/Sub Fan-Out"| S3["Fraud Scoring Service"]
    end
```

### Diagram Walkthrough

1. **Critical Path Stays Short:** Asynchronous architecture e `Checkout API` shudhu `Payment + DB` (mandatory critical path) synchronously complete kore, tarpor `Message Broker` e ekta lightweight event (`OrderPlaced`, ~1 KB JSON) publish kore `5ms` er moddhe client ke response fireye dey.
2. **Buffer & Shock Absorption:** Flash sale e 10x traffic asle `Checkout API` smoothly event publish korte thakbe, ar `Message Broker` oi burst ta disk-backed queue te buffer kore rakhbe — downstream services crush hobe na.
3. **Dual Consumption Patterns:** Heavy stateless work (invoice PDF rendering) competing workers (`Invoice Worker 1`, `Invoice Worker 2`) er moddhe point-to-point bhabe bhag hoye jay. Ar ek-i `OrderPlaced` event pub/sub fan-out diye `Email Service`, `Analytics Pipeline`, ar `Fraud Scoring Service` shobar kache independent copy hishebe pouchay.
4. **Failure Isolation:** `Email Service` jodi 20 minute down thake, checkout latency 1 millisecond-o barbe na. Email events broker e safely wait korbe, ar service up holei drain hoye jabe.

## 3. Deep Dive & Working Mechanism

### 3.1 Synchronous vs. Asynchronous Request Handling

Onek junior engineer **non-blocking I/O** (Node.js event loop, Go goroutines, Python `asyncio`) ar **architectural asynchronous processing** ke guliye felen. Duita alada layer er concept:

- **Process-level async (Non-blocking I/O):** Single server process er bhitore OS thread block na kore thousands of concurrent sockets handle kora (see [Backend Concurrency Models](/track-10-architecture-patterns/07-backend-concurrency-models)). Kintu client ekhono HTTP response er jonno wait korche — caller ar callee ekhono temporally coupled.
- **Architectural async (Decoupled execution):** Client request pathiye immediate acknowledgment pay (`HTTP 202 Accepted`), ar actual work onno process ba service pore execute kore.

Ekta standard async HTTP job lifecycle 6 ta step e chole:

1. **Request Submission:** Client `POST /v1/exports` pathay ekta unique `Idempotency-Key` header shoho jate network retry te duplicate job create na hoy.
2. **Validation & Durable State Creation:** API server request schema validate kore, database e ekta `jobs` row insert kore status `PENDING` diye, ar broker e message enqueue kore.
3. **Fast Acknowledgment (`202 Accepted`):** API `15ms–30ms` er moddhe `202 Accepted` return kore, response body te `job_id` ar header e `Location: /v1/exports/<job_id>` diye dey.
4. **Asynchronous Execution:** Background worker queue theke message pull kore, heavy computation (e.g., 500,000-row CSV export to S3) complete kore, ar `jobs` table e status `COMPLETED` update kore.
5. **Outcome Delivery:** Client result pabar jonno tintar ekta mechanism use kore:
   - **Short Polling:** Client prottek 2–5 second por `GET /v1/exports/<job_id>` call kore (with `Retry-After` header guidance).
   - **Webhooks:** Server job shesh hole client er registered callback URL e signed `POST` request pathay (see [Webhooks](/track-03-api-design/08-webhooks)).
   - **Push Channels:** Browser/mobile app er jonno Server-Sent Events (SSE) ba WebSockets diye live update push kora (see [Real-Time Communication](/track-02-networking/09-real-time-communication)).
6. **Cleanup & Expiration:** Completed job artifacts ar metadata ekta fixed TTL (e.g., 24 hours) por auto-expire hoy.

```mermaid
sequenceDiagram
    participant Client
    participant API as Export API
    participant Queue as Job Queue
    participant Worker as Export Worker
    participant Store as Job Store (DB + S3)

    Client->>API: POST /v1/exports (Idempotency-Key)
    API->>Store: INSERT job status PENDING
    API->>Queue: Enqueue job_id message
    API-->>Client: 202 Accepted (job_id, Location)

    Worker->>Queue: Pull message (visibility timeout 60s)
    Worker->>Store: Generate CSV and upload to S3
    Worker->>Store: UPDATE job status COMPLETED
    Worker->>Queue: ACK message (delete from queue)

    Client->>API: GET /v1/exports/job_123
    API->>Store: SELECT job status and download URL
    API-->>Client: 200 OK (COMPLETED, signed S3 URL)
```

### 3.2 The Producer / Consumer Model

Asynchronous messaging er heart holo **Producer -> Broker -> Consumer** pipeline. Prottek component er strict responsibility ache:

- **Producer:** Business event ba command create kore ekta structured envelope er moddhe wrap kore: `message_id`, `schema_version`, `created_at`, `trace_id`, `idempotency_key`, ar `payload`. Producer jane na ke message ta consume korbe ba kotojon worker currently alive ache.
- **Broker:** Durable intermediary (like RabbitMQ, Amazon SQS, or Apache Kafka). Broker message receive kore disk-backed log ba queue te write kore (replicated across Availability Zones for durability), tarpor producer ke `ACK` dey.
- **Consumer:** Worker process jeta broker theke message niye business logic run kore.

#### Push vs. Pull Delivery Inside the Consumer Model

Consumer kivabe broker theke message ney tar upor throughput ar stability directly depend kore:

- **Push Model (Broker -> Consumer):** Broker message pawa matro open TCP connection diye consumer e push kore (e.g., RabbitMQ basic consume). Advantage: sub-millisecond delivery latency. Danger: consumer jodi slow hoy, broker uncontrolled rate e message pathiye consumer er RAM fill kore OOM crash ghotate pare — tai push model e mandatory prefetch cap (`basic.qos`) lagate hoy.
- **Pull Model (Consumer -> Broker):** Consumer nije ready hole broker ke ask kore "amake next 10 ta message dao" (e.g., Kafka `poll()`, SQS `ReceiveMessage`). Advantage: built-in flow control ar natural batching; slow consumer shudhu nije joto tuku parbe toto tukui pull korbe. Trade-off: empty queue te polling overhead thake, jeta **long polling** (e.g., SQS `WaitTimeSeconds=20`) diye solve kora hoy.

#### Acknowledgments & Visibility Timeouts

Worker message pull korar sathe sathei broker message ta delete kore na. Queue systems e (details in [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)) message ta **invisible** hoye jay ekta `VisibilityTimeout` (e.g., 60 seconds) er jonno.

- Worker kaj shesh kore explicit `ACK` pathale broker message permanently remove kore.
- Worker majhpothe crash korle ba `60s` er moddhe `ACK` na pathale timeout expire hoy, message abar visible hoy, ar onno healthy worker sheta retry kore.
- Ei karonei **at-least-once delivery** default guarantee hoy, ar consumer logic oboshshoi **idempotent** hote hoy (full deep dive in [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).

### 3.3 Queues as Buffers and Shock Absorbers (Load Leveling)

Real-world traffic kokhonoi flat thake na. Lunchtime food delivery, IPL match er last over, ba flash sale countdown e traffic 5x–50x spike korte pare. Synchronous system e apnake database ar downstream microservices **peak load** er jonno provision korte hoy — jar 90% capacity din er baki 23 ghonta idle pore thake.

Queue ekhane **shock absorber** (load-leveling buffer) hishebe kaj kore. Queueing theory er basic formula diye eta easily bujha jay:

- `lambda` = Message arrival rate (producers generating messages/sec)
- `mu` = Message service rate (all consumers combined processing messages/sec)
- `L` = Current queue depth (backlog size)
- `W` = Average wait time in queue (Little's Law: `L = lambda * W`, so `W = L / lambda`)

Ekta concrete capacity math dekhi:

- **Normal traffic:** `lambda = 400 msg/s`, consumer capacity `mu = 1,000 msg/s`. Utilization = `40%`, queue depth near `0`, end-to-end wait time under `50ms`.
- **Flash spike (60 seconds):** Traffic jumps to `lambda = 5,000 msg/s`. Consumers steady `1,000 msg/s` e DB write korte thake (DB CPU stays safe at 60%).
- **Peak backlog absorbed by queue:** `(5,000 - 1,000) msg/s * 60s = 240,000 messages`. Prottek message `1 KB` hole total buffer lagbe matro `~240 MB`!
- **Recovery / Drain time:** Spike shesh hoye `lambda` abar `400 msg/s` e namle net drain rate hoy `1,000 - 400 = 600 msg/s`. Total drain time: `240,000 / 600 = 400 seconds` (~6.7 minutes).

Notice the magic: apni `5,000 TPS` database provision na korei (`5x` cost bachaye) `5,000 TPS` traffic burst zero-error e handle korlen — shudhu latency slightly smooth kore.

**The Golden Stability Law:** Queue shudhu **temporary** bursts absorb korte pare jekhane time-averaged `lambda < mu`. Jodi sustained arrival rate `lambda >= mu` hoye jay, tahole queue depth `L` unbounded bhabe barbei, wait time `W` minutes theke hours e chole jabe, ar eventually broker disk ba RAM exhausted hoye puro system halt korbe. Queue throughput baray na — sheta throughput mismatch ke time er upor spread kore.

### 3.4 Back-pressure Mechanisms

Jokhon downstream consumer sustained load handle korte pare na (`lambda > mu`), tokhon blindly message accept korte thakle system collapse korbe. **Back-pressure** holo downstream er kach theke upstream e signal pathano jate incoming flow slow down ba shed hoy before queues overflow (deep dive in [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

Production systems e 4 ta layer e back-pressure enforce kora hoy:

1. **Bounded Buffers Everywhere:** In-memory worker queue, broker queue, ar connection pool — shob jaygay strict upper limit (`max_length`, `max_memory_bytes`) set korun. Unbounded queue mane holo crash ta 10 minute pore hobe, aro boro data loss niye.
2. **Consumer Concurrency & Prefetch Caps:** Prottek consumer instance ekshathe maximum `N` ta message in-flight rakhbe (e.g., `prefetch = 16` in RabbitMQ or a bounded semaphore in Go/Node). Ete ekta slow downstream query consumer process er memory exhaust korte parbe na.
3. **Explicit Upstream Rejection (`429` / `503`):** Queue depth high-watermark (e.g., `80%` full) cross korle ingress API new non-critical requests reject korbe `429 Too Many Requests` ba `503 Service Unavailable` plus `Retry-After` header diye (see [Rate Limiting](/track-03-api-design/06-rate-limiting)). Fast fail kora 10x bhalo silently 45 minute queue te message atke rakhar cheye.
4. **Autoscaling on Lag, Not Just CPU:** Worker fleet ke shudhu CPU utilization dekhe scale korle delay hoy (I/O-bound workers 20% CPU teo saturated thakte pare). Queue depth ba oldest-message-age dekhe worker pods autoscale korun (e.g., Kubernetes KEDA).

### 3.5 Point-to-Point (Work Queues) vs. Pub/Sub (Topics)

Messaging systems duita primary routing topology follow kore:

#### Point-to-Point (Work Queue / Competing Consumers)

- **Mechanics:** Multiple producers ekta queue te message push kore. Multiple worker instances (competing consumers) oi same queue theke message pull kore. Prottek message **exactly one** consumer receive kore.
- **Scaling:** Backlog barle aro worker instance add korun — workload automatically horizontally distribute hoye jabe.
- **Intent:** Command execution ("Resize this image", "Generate invoice #441"). Producer jane kon exact kaj ta hote hobe.

#### Publish / Subscribe (Topics / Broadcast Fan-Out)

- **Mechanics:** Producer ekta **Topic** e domain event publish kore (e.g., `OrderPaid`). Ekadhik independent subscriber service oi topic e subscribe kore thake. Broker prottek subscriber ke event er **nijessho copy** deliver kore.
- **Scaling & Extensibility:** Kal jodi apni notun `LoyaltyPointsService` add korte chan, `OrderService` er ek line code-o change korte hobe na — shudhu topic e notun subscription add korlei hobe (full patterns in [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)).
- **Intent:** Fact broadcast ("Order #441 was paid"). Producer jane na, ar care-o kore na, koyta service ei fact niye ki korbe.

#### The Modern Hybrid: Fan-Out + Competing Consumers

Real production systems e duita pattern eksathe use hoy:

- **AWS SNS + SQS:** `OrderPaid` event SNS Topic e publish hoy -> SNS fan-out kore `email-queue`, `fraud-queue`, ar `analytics-queue` (3 ta alada SQS queue) e -> Prottek queue er pichone competing workers horizontally scale kore.
- **Apache Kafka Consumer Groups:** Single topic er multiple partitions thake. Different services alada `group.id` niye pub/sub fan-out pay, ar ek-i `group.id` er bhitore multiple instances point-to-point bhabe partitions share kore (see [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).

### 3.6 Temporal Decoupling

Synchronous RPC te producer ar consumer ke duibhabe coupled thakte hoy:

- **Spatial coupling:** Caller ke callee er network address/endpoint jante hoy (partially solved by load balancers / service discovery).
- **Temporal coupling:** Caller request pathanor **thik oi muhurte** callee ke online ar healthy thakte hoy. Callee 30 second er jonno restart nilei caller fail korbe.

Durable message broker **temporal decoupling** introduce kore:

- Producer ajke 2:00 PM e message publish kore exit hoye jete pare.
- Consumer 2:15 PM e deployment sesh kore online eshe oi message safely process korbe.
- Scheduled maintenance, rolling restarts, ar transient third-party outages zero failed user requests e survive kora jay.

**Hidden cost of temporal decoupling:** Apni immediate consistency chere **eventual consistency** accept korchen (see [Consistency Models](/track-09-distributed-systems/03-consistency-models)). User order place korar 200ms por "My Orders" page refresh korle jodi async consumer ekhono read-replica ba secondary projection update na kore thake, user nijer order dekhte pabe na (read-your-own-writes violation). Tai temporal decoupling er shathe message TTL (stale job discard kora) ar optimistic UI state design korte hoy.

### 3.7 When Async Makes Things Worse

Async processing shob shomoy "better architecture" na. Experienced engineers janen kothay synchronous rakha mandatory. Ei 5 ta situation e async add korle system actually kharap hoy:

1. **User needs an immediate answer on the critical path:** Login authentication, real-time seat lock check, search autocomplete, ba ATM balance verification. Ekhane async queue boshale user ke polling loop e bosiye rakhte hobe — network hops, serialization, ar poll delay miliye p99 latency `50ms` theke `600ms` e bere jabe.
2. **Synchronous validation & business errors matter to UX:** User checkout korar shomoy coupon invalid hole ba stock out hole take *tokhoni* HTTP `409 Conflict` dekhaite hobe. Request `202 Accepted` diye accept kore 2 minute por email e bola "Sorry, your order failed" terrible user experience.
3. **Low-scale, fast-dependency CRUD services:** Apnar internal dashboard jodi 20 RPS receive kore ar Postgres query 4ms ney, shekhane RabbitMQ ba Kafka dhokale apni dual-write bugs ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)), broker patching, schema versioning, ar DLQ monitoring er massive operational tax kine nilen zero business gain er binimoye.
4. **Debugging & Observability Tax:** Sync HTTP call er error stack trace ar logs ek jaigay pawa jay. Async pipeline e request 4 ta queue ar 6 ta worker diye ghure — `traceparent` context propagation ([Distributed Tracing](/track-13-observability/04-distributed-tracing)), correlation IDs, ar dead-letter replay tooling chara production bug debug kora nightmare hoye jay.
5. **Masking chronic capacity problems:** Queue short-term spike absorb kore, kintu consumer slow hole team weeks dhore notice kore na jotokkhon na backlog gigabytes e pouchay ar SLA quietly violate hoy.

## 4. Practical Examples (Code / SQL / Config)

<ApiMessagingWizard />

### 4.1 Async Ingestion API with Bounded Back-Pressure (TypeScript / Node.js 20+)

Nicher TypeScript example e ekta production-style `POST /v1/exports` ingestion handler dekha jacche. Eta synchronous critical validation kore, idempotency check kore, bounded queue high-watermark check kore back-pressure signal (`503 Service Unavailable` + `Retry-After`) dey, ar accepted job er jonno `202 Accepted` return kore.

```ts
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_QUEUE_DEPTH = 1_000;
const HIGH_WATERMARK_RATIO = 0.85;
const RETRY_AFTER_SECONDS = 15;
const ENQUEUE_TIMEOUT_MS = 1_500;

interface ExportJobPayload {
  readonly tenantId: string;
  readonly reportType: "orders" | "invoices" | "audit_logs";
  readonly fromDate: string;
  readonly toDate: string;
}

interface JobRecord {
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  readonly createdAt: string;
}

interface QueueBroker {
  getApproximateDepth(queueName: string): Promise<number>;
  publish(queueName: string, message: string, options: { timeoutMs: number }): Promise<void>;
}

interface JobRepository {
  findByIdempotencyKey(key: string): Promise<JobRecord | null>;
  createPending(record: JobRecord): Promise<void>;
}

export async function handleCreateExport(
  req: IncomingMessage,
  res: ServerResponse,
  body: ExportJobPayload,
  deps: { broker: QueueBroker; repo: JobRepository }
): Promise<void> {
  const idempotencyKey = req.headers["idempotency-key"];
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8) {
    sendJson(res, 400, { error: "Missing or invalid Idempotency-Key header" });
    return;
  }

  // 1. Return existing job if this is a client retry (idempotent ingestion)
  const existing = await deps.repo.findByIdempotencyKey(idempotencyKey);
  if (existing) {
    res.setHeader("Location", `/v1/exports/${existing.jobId}`);
    sendJson(res, 202, { jobId: existing.jobId, status: existing.status });
    return;
  }

  // 2. Enforce explicit back-pressure before accepting new work
  const currentDepth = await deps.broker.getApproximateDepth("exports.jobs");
  if (currentDepth >= Math.floor(MAX_QUEUE_DEPTH * HIGH_WATERMARK_RATIO)) {
    res.setHeader("Retry-After", String(RETRY_AFTER_SECONDS));
    sendJson(res, 503, {
      error: "Export pipeline overloaded; apply backoff and retry",
      queueDepth: currentDepth,
    });
    return;
  }

  // 3. Persist PENDING state and enqueue message with a strict publish timeout
  const job: JobRecord = {
    jobId: `exp_${randomUUID()}`,
    idempotencyKey,
    status: "PENDING",
    createdAt: new Date().toISOString(),
  };

  try {
    await deps.repo.createPending(job);
    await deps.broker.publish(
      "exports.jobs",
      JSON.stringify({ jobId: job.jobId, payload: body, enqueuedAt: job.createdAt }),
      { timeoutMs: ENQUEUE_TIMEOUT_MS }
    );
  } catch (err) {
    // Log structured context for alerting; never swallow broker failures
    console.error("Failed to enqueue export job", { jobId: job.jobId, err });
    sendJson(res, 503, { error: "Temporary enqueue failure; safe to retry with same Idempotency-Key" });
    return;
  }

  res.setHeader("Location", `/v1/exports/${job.jobId}`);
  sendJson(res, 202, { jobId: job.jobId, status: job.status });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}
```

**Keno eta production-ready:** Prothomoto, client network timeout kheye same request retry korleo `Idempotency-Key` check duplicate heavy export prevent kore. Ditiyoto, queue depth `85%` (`850` messages) cross korlei API fast-fail kore `503` + `Retry-After: 15` return kore — ete broker overload howar agei client-side backoff trigger hoy. Note: ultra-strict atomicity lagle DB insert ar broker publish er majhe dual-write avoid korte Transactional Outbox use korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

### 4.2 Bounded Worker Pool Consumer with Retries & Dead-Letter Routing (Go 1.22+)

Ekhon consumer side dekhi. Ei Go worker pool bounded concurrency enforce kore (back-pressure at consumer level), prottek job e strict `context.WithTimeout` lagay, transient error e exponential backoff diye retry kore, ar poison pill message `MaxRetries` cross korle Dead-Letter Queue (DLQ) te pathiye dey jate queue block na hoy.

```go
package worker

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"sync"
	"time"
)

const (
	MaxConcurrentJobs = 8
	JobTimeout        = 30 * time.Second
	MaxRetries        = 3
	BaseBackoff       = 500 * time.Millisecond
)

type Message struct {
	ID         string
	Payload    []byte
	Attempt    int
	EnqueuedAt time.Time
	MaxAge     time.Duration
}

type Broker interface {
	Receive(ctx context.Context) (Message, error)
	Ack(ctx context.Context, id string) error
	RequeueWithDelay(ctx context.Context, msg Message, delay time.Duration) error
	SendToDLQ(ctx context.Context, msg Message, reason string) error
}

type HandlerFunc func(ctx context.Context, msg Message) error

// RunPool pulls messages from the broker and caps in-flight work using a semaphore.
func RunPool(ctx context.Context, broker Broker, handler HandlerFunc, logger *slog.Logger) {
	sem := make(chan struct{}, MaxConcurrentJobs)
	var wg sync.WaitGroup

	for {
		// Acquire a worker slot BEFORE pulling from the broker (pull-based back-pressure)
		select {
		case <-ctx.Done():
			logger.Info("shutdown signal received, draining in-flight jobs")
			wg.Wait()
			return
		case sem <- struct{}{}:
		}

		msg, err := broker.Receive(ctx)
		if err != nil {
			<-sem // Release slot on receive error or shutdown
			if errors.Is(err, context.Canceled) {
				wg.Wait()
				return
			}
			logger.Error("broker receive failed", "err", err)
			time.Sleep(250 * time.Millisecond)
			continue
		}

		wg.Add(1)
		go func(m Message) {
			defer wg.Done()
			defer func() { <-sem }()
			processSingle(ctx, broker, handler, m, logger)
		}(msg)
	}
}

func processSingle(ctx context.Context, broker Broker, handler HandlerFunc, msg Message, logger *slog.Logger) {
	// Drop stale messages whose business SLA already expired (temporal decoupling guard)
	if msg.MaxAge > 0 && time.Since(msg.EnqueuedAt) > msg.MaxAge {
		logger.Warn("dropping expired message to DLQ", "msg_id", msg.ID, "age", time.Since(msg.EnqueuedAt))
		_ = broker.SendToDLQ(ctx, msg, "message_ttl_exceeded")
		_ = broker.Ack(ctx, msg.ID)
		return
	}

	jobCtx, cancel := context.WithTimeout(ctx, JobTimeout)
	defer cancel()

	if err := handler(jobCtx, msg); err != nil {
		if msg.Attempt >= MaxRetries {
			logger.Error("max retries exceeded, routing poison pill to DLQ", "msg_id", msg.ID, "err", err)
			_ = broker.SendToDLQ(ctx, msg, err.Error())
			_ = broker.Ack(ctx, msg.ID)
			return
		}

		// Exponential backoff: 500ms, 1s, 2s
		delay := time.Duration(float64(BaseBackoff) * math.Pow(2, float64(msg.Attempt)))
		msg.Attempt++
		logger.Warn("job failed, requeuing with backoff", "msg_id", msg.ID, "attempt", msg.Attempt, "delay", delay)
		_ = broker.RequeueWithDelay(ctx, msg, delay)
		_ = broker.Ack(ctx, msg.ID)
		return
	}

	if err := broker.Ack(ctx, msg.ID); err != nil {
		logger.Error("failed to ack completed message", "msg_id", msg.ID, "err", err)
	}
}
```

**Keno eta important:** Kheyal korun `sem <- struct{}{}` line ta `broker.Receive(ctx)` er **age** bosano hoyeche. Mane 8 ta worker slot busy thakle ei process broker theke notun message pull-i korbe na — etai true pull-based back-pressure. Pashapashi `MaxAge` check stale OTP ba expired notification execute howa theke bachay, ar `wg.Wait()` graceful shutdown e in-flight job finish kore exit hoy.

### 4.3 Lag-Driven Consumer Autoscaling (Kubernetes KEDA YAML)

Worker pods ke CPU-based HPA diye scale korle slow reaction hoy karon I/O-bound consumers low CPU teo backlog build kore. Nicher KEDA `ScaledObject` queue depth (messages per worker) dekhe smoothly 2 theke 40 pods e autoscale kore, ar stabilization window diye flapping bondho kore.

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: export-worker-scaler
  namespace: production
spec:
  scaleTargetRef:
    name: export-worker-deployment
  pollingInterval: 15          # Check queue depth every 15 seconds
  cooldownPeriod: 300          # Wait 5 minutes before scaling down after a burst
  minReplicaCount: 2           # Keep baseline workers warm for low p95 wait time
  maxReplicaCount: 40          # Hard upper cap to protect downstream PostgreSQL pool
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleUp:
          stabilizationWindowSeconds: 0
          policies:
            - type: Percent
              value: 100
              periodSeconds: 30
        scaleDown:
          stabilizationWindowSeconds: 300
          policies:
            - type: Percent
              value: 20
              periodSeconds: 60
  triggers:
    - type: aws-sqs-queue
      metadata:
        queueURL: "https://sqs.ap-southeast-1.amazonaws.com/123456789012/exports-jobs"
        queueLength: "50"      # Target 50 queued messages per worker pod
        awsRegion: "ap-southeast-1"
      authenticationRef:
        name: keda-aws-irsa-auth
```

**Config breakdown:** Ekhane `maxReplicaCount: 40` khub crucial — jodi unbounded autoscale den, flash sale e 200 worker pod uthe apnar PostgreSQL database er connection pool crush kore dibe! `cooldownPeriod: 300` ar gradual `scaleDown` (`20%` per minute) ensure kore jeno burst er majhkhane worker prematurely kill na hoy.

## 5. System Designer's Trade-offs

Kon communication pattern choose korben ta depend kore latency SLA, coupling tolerance, ar operational budget er upor.

| Pattern | Caller Latency | Spatial & Temporal Coupling | Burst Shock Absorption | Operational Complexity | Best Use Case |
|---|---|---|---|---|---|
| **Synchronous RPC (HTTP / gRPC)** | Lowest for single hop (`10–100ms`), spikes on slow dependencies | Tightly coupled (both must be online now) | None — downstream absorbs full spike | Low (no broker to operate) | Auth checks, read queries, immediate checkout validation |
| **In-Process Async (Goroutine / Worker Thread)** | Immediate (`< 5ms`) | Tightly coupled to same process lifecycle | Minimal (RAM-bound; lost on crash) | Very Low | Fire-and-forget metrics, non-critical local cache warmups |
| **Point-to-Point Queue (SQS / RabbitMQ)** | Fast enqueue (`5–20ms`) + deferred completion | Temporally & spatially decoupled | High (disk-backed load leveling) | Medium (broker, DLQ, worker fleet) | PDF generation, image resizing, transactional emails, billing jobs |
| **Pub/Sub Event Broker (Kafka / SNS+SQS)** | Fast publish (`5–15ms`) | Fully decoupled; supports multiple independent consumers | Very High (partitioned log, replayable) | High (schema registry, lag monitoring, ordering) | Order lifecycle events, analytics fan-out, microservice integration |
| **Async Request-Reply (202 + Poll / Webhook)** | Fast initial ack (`20ms`), total completion seconds–minutes | Decoupled execution, client tracks job state | High | Medium-High (job state store, status API, webhook retries) | Large CSV exports, AI/ML batch inference, video transcoding |

### When to use

- Work takes longer than your HTTP latency budget (typically over `300ms–500ms`) and the user does not need the final output immediately.
- Traffic has unpredictable spikes (flash sales, cron bursts, webhook floods) that would overwhelm downstream databases or third-party APIs.
- Multiple independent downstream teams need to react to the same business event without modifying the producer service.
- Downstream dependencies are flaky or have strict rate limits (e.g., third-party SMS, payment, or shipping APIs).

### When NOT to use

- The caller strictly needs the computed answer before rendering the next UI state (login, search results, live price calculation, inventory lock).
- Immediate business rule validation errors must be returned synchronously to the user.
- System throughput is small (under `50–100 RPS`) with fast, reliable local DB operations where a broker adds unnecessary operational risk.
- You lack basic observability (correlation IDs, queue lag alerts, DLQ monitoring) — flying blind with async queues causes silent data loss.

### Pros

- **Dramatically lower user-facing p99 latency:** API layer returns immediately after persisting and enqueuing.
- **Fault isolation & resilience:** Slow or crashed consumers do not take down upstream APIs; temporal decoupling absorbs downtime.
- **Cost-efficient scaling:** Provision downstream databases for average throughput rather than 10x peak bursts.
- **Independent team velocity:** Pub/sub lets new services subscribe to domain events without coordinating changes with producer teams.

### Cons

- **Eventual consistency complexity:** UI must handle pending states, optimistic updates, and read-your-own-writes gaps.
- **Harder debugging & tracing:** Stack traces break across queue boundaries; distributed tracing (`traceparent`) becomes mandatory.
- **Duplicate & out-of-order handling:** At-least-once delivery forces idempotent consumers and careful state transitions.
- **Extra infrastructure to operate:** Brokers, DLQs, consumer lag alerts, poison-pill replay pipelines, and schema evolution.

### Alternatives

- **Cron / Distributed Job Schedulers:** For periodic deferred work (nightly billing, weekly digests) rather than event-triggered work — see [Background Jobs & Distributed Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling).
- **Stream Processing Engines (Flink / Kafka Streams):** When you need stateful windowed aggregations and joins over unbounded event streams — see [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing).
- **Batch Pipelines:** For massive multi-terabyte offline analytics where minutes-to-hours latency is acceptable — see [Batch Processing & Data Pipelines](/track-08-async-messaging-streaming/09-batch-processing-data-pipelines).
- **Circuit Breakers & Bulkheads:** When calls must remain synchronous but still need failure isolation — see [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Unbounded Queues Causing Silent OOM Crashes

- **Symptom:** Traffic spike er shomoy API server ba broker 15 minute bhalo cholche, tarpor hothat OOM-killed hoye crash kore ar memory te joma shob in-flight messages permanently haraye jay.
- **Root cause:** In-memory queue (e.g., unbuffered/huge slice, unbounded Node array, ba RabbitMQ queue without `x-max-length` / lazy mode) e kono upper cap chilo na. Arrival rate `lambda > mu` howay queue RAM consume korte korte container limit cross koreche.
- **Fix:** Shob queue te explicit capacity bound (`max_length` or `max_bytes`) ar disk-backed persistence set korun. High-watermark (e.g., `80%`) hit korlei upstream e back-pressure (`429` / `503`) return korun.

### Pitfall 2: Retry Storms Amplifying an Outage

- **Symptom:** Downstream payment API 2 minute er jonno slow holo, kintu API recover howar por-o system 45 minute dhore down thaklo ar queue depth 10x bere gelo.
- **Root cause:** Workers immediate retry (zero backoff, no jitter) korchilo, ar upstream clients-o timeout kheye same request abar enqueue korchilo. Ete `1,000 msg/s` traffic exponentially multiply hoye `10,000 msg/s` retry storm e convert hoyeche.
- **Fix:** Consumer retry te mandatory **exponential backoff with full jitter**, strict `MaxRetries` cap (typically 3–5), ar downstream circuit breaker use korun jate degraded dependency ke hammered na kora hoy.

### Pitfall 3: Poison Pill Messages Starving the Worker Pool

- **Symptom:** Worker fleet CPU `100%`, throughput drop kore `0 msg/s` hoye geche, ar logs e ek-i malformed JSON payload ba null-pointer error bar bar print hocche.
- **Root cause:** Ekta corrupted ba unexpected schema message ("poison pill") worker ke crash koracche `ACK` dewar agei. Visibility timeout sesh hole broker same message abar onno worker e dichhe — infinite crash loop e shob worker threads blocked hoye jacche.
- **Fix:** Broker-level `maxReceiveCount` / `x-delivery-limit` configure kore `3–5` failed attempts er por message ta automatically **Dead-Letter Queue (DLQ)** te route korun, DLQ depth > 0 hole PagerDuty/Slack alert pathan, ar replay tool ready rakhun.

### Pitfall 4: Dual-Write Phantom Jobs (DB + Queue Out of Sync)

- **Symptom:** Database e order record save hoyeche kintu customer kokhono email ba invoice pay ni; othoba worker queue theke `order_id` pelo kintu DB te `SELECT` kore row khuje pacche na (`OrderNotFoundError`).
- **Root cause:** Application code ekta DB transaction commit kore tarpor separate network call e broker e publish korche. Duita operation atomic na: (a) DB commit hoye broker call fail korle silent lost event, (b) DB commit howar agei publish korle worker uncommitted row read korte giye fail kore.
- **Fix:** Critical workflows e **Transactional Outbox Pattern** ba Change Data Capture (CDC) use korun jate DB state change ar event record single ACID transaction e commit hoy (deep dive in [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

### Pitfall 5: Executing Stale Messages After a Backlog (Missing TTL)

- **Symptom:** SMS gateway 1 ghonta down chilo; up howar por thousands of users midnight e 40 minute age expire hoye jawa login OTP SMS peye confuse hoye support ticket khulche.
- **Root cause:** Temporal decoupling er karone queue te message safely wait koreche, kintu message e kono `expires_at` / TTL chilo na. Worker blindness er karone time-sensitive message 1 ghonta poreo execute koreche.
- **Fix:** Time-sensitive jobs (OTPs, flash-sale alerts, real-time bids) e broker-level message TTL ar worker-side `enqueued_at` age validation enforce korun; expired messages drop kore metric increment korun.

### 1-Minute Cheat Sheet

- **Golden rule of async:** Synchronous critical path e shudhu mandatory steps rakhun; slow, flaky, ba fan-out work background queue te offload korun (`HTTP 202 Accepted`).
- **Non-blocking I/O != Architectural Async:** Event loops ar goroutines single-process thread blocking solve kore; message brokers service-to-service failure isolation ar temporal decoupling dey.
- **Load leveling formula:** Steady state e `lambda < mu` hotei hobe. Queue temporary burst (`lambda > mu`) absorb korte pare, kintu chronic under-provisioning fix korte pare na.
- **Little's Law for lag:** Queue wait time `W = L / lambda`. Monitor **oldest message age (consumer lag)**, shudhu queue count na — 10,000 messages at `5,000 msg/s` is `2s` lag, kintu `10 msg/s` e `16.6 minutes` lag!
- **Back-pressure is non-negotiable:** Always bound queue sizes, cap worker concurrency/prefetch, and return `429`/`503` with `Retry-After` before memory explodes.
- **Point-to-Point vs. Pub/Sub:** Ekta kaj ekbar execute korate **Point-to-Point Queue** (competing consumers); ekta event multiple independent services e broadcast korate **Pub/Sub Topic** (fan-out).
- **Idempotency is mandatory:** At-least-once delivery te network glitch ba worker crash e same message 2+ bar ashbei — consumer ke duplicate-safe banan.
- **Always pair queues with a DLQ:** Poison pills ke 3–5 retries er por Dead-Letter Queue te isolate korun ar DLQ growth e alert boshan.
- **Guard against stale execution:** Time-sensitive messages e TTL set korun jate outage recovery er por outdated actions fire na hoy.
- **Know when to stay synchronous:** User immediate answer chay, immediate validation error dekhaite hoy, ba low-RPS simple CRUD hole async avoid korun — simplicity wins.
