---
title: "Serverless Architecture"
description: "Master FaaS execution internals, cold starts, event triggers, concurrency limits, state management, cost math vs containers, and serverless anti-patterns."
---

# Serverless Architecture

> Server provision, OS patching, ar idle capacity-r bill chhara ki bhabe event-driven backend build korben — ar kokhon serverless apnar architecture-ke slow ba expensive kore dibe, ei module-e tar full engineering breakdown paben.

**Prerequisites:** [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) · [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture) · [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform-e protidin bhor 3-tay order thake 2 request/sec, kintu rat 9-tay flash sale shuru holei traffic 10 second-er moddhe 8,000 request/sec-e jump kore. Traditional VM ba container cluster-e ei workload handle korte gele duita kharap option-er ekta nite hoy: hoy peak load-er jonno 50-ta server 24/7 chaliye rakha (jokhon 90% somoy CPU 5%-e bose thake ar taka puure), na hoy auto-scaling-er opor bhorosha kora (jekhane notun VM/container boot hote 45–120 second lage, ar tar agei traffic spike apnar service crash kore dey).

Er baireo ekta hidden operational tax ache: Linux kernel patching, runtime upgrade, cluster bin-packing, load balancer target group tuning, ar idle container memory manage kora. Small-to-medium backend team-er engineering time-er boro ekta ongsho business logic-er bodole infrastructure babysit kortei chole jay.

**Real-world analogy:** Traditional server holo nijer gari kena — gari garage-e pore thakleo parking, insurance, ar maintenance-er mashik khoroch dite hoy. Containers holo monthly car lease — ektu flexible, kintu minimum commitment ache. **Serverless** holo ride-hailing service (Uber/Pathao): jokhon ride dorkar, 1 second-e gari eshe hajir; joto kilometer cholen, thik toto tukur bhara den; ride shesh hole gari disappear kore. Tobe protidin jodi 14 ghonta Uber choren, tahole nijer gari kenar cheye Uber onek beshi expensive hoye jabe — serverless-er cost math-o thik ek-i bhabe kaj kore.

Serverless mane "server nai" na. Server obosshoi cloud provider-er data center-e ache. **Serverless** mane duita jinish-er combination:
- **FaaS (Function as a Service):** Apni shudhu single-purpose stateless code deploy koren (AWS Lambda, Google Cloud Run Functions, Azure Functions). Cloud provider micro-second granularity-te compute allocate kore, request-to-zero scale kore, ar idle thakle zero charge kore.
- **BaaS (Backend as a Service):** Managed, auto-scaling primitives jemon [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3), [DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb), [SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs), EventBridge, ar Auth0/Cognito — jekhane apni node count ba cluster size manage koren na.

Real production systems-e serverless kothay dekha jay? Image/video thumbnail pipeline (S3 upload trigger), webhook ingestion ar asynchronous payment receipt processing, scheduled cron jobs, bursty SaaS APIs, IoT telemetry ingestion, ar real-time log transformation-e serverless standard choice. Kintu vul workload-e serverless use korle p99 latency 100ms theke 3 second-e jump kore, database connection pool crash kore, ar cloud bill container cluster-er cheye 3x–5x beshi aste pare.

## 2. Architecture & Visual Diagram

Serverless system-er heart holo **event-driven control plane**, ja incoming event-ke decoupled microVM execution pool-e route kore ar kono local state na rekhe managed BaaS layer-e data persist kore.

```mermaid
flowchart LR
    subgraph Sources["Event Sources and Triggers"]
        Sync["API Gateway or ALB (Sync)"]
        Async["S3 or EventBridge (Async)"]
        Poll["SQS, Kafka, or Kinesis (Poll)"]
    end

    subgraph ControlPlane["FaaS Control Plane"]
        Router["Invoke Router and Auth"]
        AsyncQ["Internal Retry Queue"]
        Poller["Event Source Mapping Poller"]
        Scaler["Placement and Concurrency Manager"]
    end

    subgraph DataPlane["Execution Plane (MicroVM Pool)"]
        Warm1["Warm MicroVM 1 (Idle Reuse)"]
        Warm2["Warm MicroVM 2 (Busy)"]
        Cold["Cold MicroVM 3 (Init + Invoke)"]
    end

    subgraph StateAndBaaS["External State and Managed BaaS"]
        DDB["DynamoDB (State and Idempotency)"]
        Proxy["RDS Proxy or PgBouncer"]
        PG["PostgreSQL Primary"]
        S3Out["Object Storage (S3)"]
        SFN["Workflow Orchestrator (Step Functions)"]
        DLQ["Dead-Letter Queue (DLQ)"]
    end

    Sync --> Router
    Async --> AsyncQ
    AsyncQ --> Router
    Poll --> Poller
    Poller --> Router

    Router --> Scaler
    Scaler --> Warm1
    Scaler --> Warm2
    Scaler --> Cold

    Warm1 --> DDB
    Warm1 --> Proxy
    Proxy --> PG
    Warm2 --> S3Out
    Cold --> SFN

    AsyncQ -.->|"Exhausted retries"| DLQ
    Poller -.->|"Poison pill batch"| DLQ
```

**Diagram walkthrough:**
1. **Three Event Ingestion Paths:** Synchronous callers (`API Gateway` ba `ALB`) direct `Invoke Router`-e hit kore ar response-er jonno wait kore. Asynchronous emitters (`S3`, `EventBridge`, `SNS`) age provider-managed `Internal Retry Queue`-te event rekhe 202 Accepted ferot dey. Stream/queue sources (`SQS`, `Kafka`, `Kinesis`) pull-based `Event Source Mapping Poller` diye batch akare read hoy.
2. **Concurrency & Placement:** `Placement and Concurrency Manager` check kore account-er concurrency quota ache kina. Jodi idle **Warm MicroVM** thake, 1–5ms-er moddhe request assign hoy. Jodi sob warm instance busy thake, scaler notun **Cold MicroVM** spin up kore (sandbox boot + runtime load + user init).
3. **Stateless Compute, Externalized State:** Kono function local disk ba memory-te permanent state rakhe na. Fast key-value lookup ar idempotency-r jonno `DynamoDB`, relational database-er jonno `RDS Proxy` (connection storm thekate), boro payload-er jonno `S3`, ar multi-step workflow-er jonno `Step Functions` use hoy. Failed async events `Dead-Letter Queue (DLQ)`-te land kore jate data harie na jay.

## 3. Deep Dive & Working Mechanism

### 3.1 FaaS Execution Model & MicroVM Internals

Production FaaS platforms (jemon AWS Lambda) bare-metal EC2 host-er opor **Firecracker microVMs** (lightweight KVM virtualization) chalay. Traditional VM boot hote 20–40 second lagleo, Firecracker microVM boot hoy **under 125ms**-e, memory overhead matro ~5 MB, ar hardware-level isolation dey (multi-tenant host-e ek customer-er memory onno customer read korte pare na).

Prottek execution environment-er lifecycle 3-ta phase-e bhag kora:

1. **INIT Phase (Cold Start):**
   - Control plane worker host select kore microVM create kore.
   - Function deployment package (ZIP ba OCI container image, chunk-level lazy loading diye) mount hoy.
   - Language runtime (Node.js, Go binary, Python, JVM) start hoy.
   - Handler function-er **bairer** (global/module scope) sob code execute hoy — database SDK client, TLS connection setup, config load.
   - AWS Lambda-e INIT phase-er maximum time limit 10 second (standard) ar 130 second (Provisioned Concurrency/SnapStart).

2. **INVOKE Phase (Warm Execution):**
   - Runtime API (`GET /runtime/invocation/next`) theke event payload pull kore handler run kore.
   - **Strict 1-request-per-environment isolation:** Ekta microVM ek somoye shudhu **ekta** request process kore (classic FaaS model; Cloudflare Workers-er V8 Isolates ba Google Cloud Run-er concurrent container model er theke alada, jekhane ek instance-e 80–1,000 concurrent request chole).
   - Handler return korar sathe sathe microVM-er CPU **freeze** (cgroups freezer) kore dewa hoy. Background thread, `setTimeout`, ba un-awaited async promise freeze hoye jay ar porer invocation-e unexpectedly resume hote pare.

3. **SHUTDOWN Phase:**
   - Environment ~5–15 minute idle thakle (provider internal heuristic, guaranteed na) ba host reclaim hole runtime `SIGTERM` signal pay.
   - Lambda Extensions-ke 300ms–2,000ms grace period dewa hoy buffered logs, OpenTelemetry traces, ba metrics flush korar jonno; tarpor microVM destroy hoye jay.

### 3.2 Cold Starts: Anatomy & Mitigation Strategies

Jokhon traffic burst kore ba notun version deploy hoy, tokhon kono idle warm microVM pawa jay na — etai **Cold Start**. Cold start latency p50-te pray dekha jay na (karon 98%+ traffic warm container-e hit kore), kintu **p99 ar p99.9 latency** direct destroy kore dey (for tail latency fundamentals, see [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput)).

```mermaid
sequenceDiagram
    participant Client
    participant Router as Invoke Router
    participant Worker as MicroVM Host
    participant Handler as Function Runtime
    participant DB as RDS Proxy

    Note over Client,DB: Cold Start Path (Total ~650ms for Node.js)
    Client->>Router: POST /orders
    Router->>Worker: Allocate new microVM (~120ms)
    Worker->>Handler: Start runtime and global init (~380ms)
    Handler->>DB: Establish TLS connection (~90ms)
    Handler->>DB: INSERT order (~25ms)
    DB-->>Handler: OK
    Handler-->>Router: 201 Created (~35ms serialization)
    Router-->>Client: 201 Created

    Note over Client,DB: Warm Start Path (Total ~32ms)
    Client->>Router: POST /orders
    Router->>Handler: Reuse idle microVM (~3ms)
    Handler->>DB: Reuse pooled socket + INSERT (~24ms)
    DB-->>Handler: OK
    Handler-->>Router: 201 Created (~5ms)
    Router-->>Client: 201 Created
```

**Cold start latency by runtime (typical 512 MB–1,024 MB memory, 2025 benchmarks):**
- **Go / Rust (compiled native binary):** 40ms–120ms (no VM/interpreter warmup).
- **Node.js 20+ / Python 3.12 (lean bundle):** 150ms–400ms (heavy `node_modules` thakle 1.5s+ hoye jay).
- **Java (JVM) / .NET (without AOT/SnapStart):** 800ms–3,500ms (classloading ar JIT compilation overhead).
- **Java with AWS Lambda SnapStart / GraalVM Native Image:** 120ms–300ms (initialized Firecracker memory snapshot restore kore).

**VPC myth vs reality:** 2019-er age VPC-attached Lambda-r cold start 10+ second chilo karon prottek container-e dedicated ENI attach hoto. Ekhon AWS Hyperplane managed NAT/ENI pre-warmed tunnel use kore, tai VPC attachment-er extra cold-start overhead pray zero (~20–50ms).

**Proven Cold Start Mitigations:**
1. **Bundle Trimming & Tree-Shaking:** `esbuild` ba `tsup` diye code bundle kore minified single file banan. Shudhu specific SDK v3 client (`@aws-sdk/client-dynamodb`) import korun, puro monolith SDK na. 50 MB zip-er jaygay 2 MB zip download + parse time 300ms+ komay.
2. **Memory = CPU Allocation:** AWS Lambda-e apni direct vCPU select koren na; memory barale proportionally CPU bare (1,769 MB = 1 full vCPU, 3,008 MB = 2 vCPU). 128 MB theke 1,024 MB-e memory barale cold start init time 3x–4x kome jay, ar duration kome jawar karone total bill onek somoy **kom** ba same thake.
3. **Provisioned Concurrency:** Critical synchronous APIs-er jonno `N` number of microVM age thekei INIT kore warm rekhe dewa (zero cold start, kintu idle fee dite hoy). Scheduled scaling diye peak hour-er 5 minute age Provisioned Concurrency barano jay.
4. **SnapStart / Checkpoint-Restore:** JVM/Python/.NET-er jonno INIT phase deploy-er somoy run kore encrypted Firecracker memory/disk snapshot save kore rakha; scale-out-e snapshot restore kore (note: PRNG seeds ar pre-opened network sockets snapshot restore-er pore refresh korte hoy via CRaC hooks).
5. **ARM64 (Graviton):** `arm64` architecture ~20% cheaper ar onek workload-e 10–15% faster startup dey.
6. **Avoid "Pinger" Cron Hacks:** Prottek 5 minute-e dummy event pathiye function warm rakha shudhu **ekta** microVM warm rakhe; traffic 10 concurrent request hole baki 9-ta thik-i cold start khabe.

### 3.3 Event Sources & Trigger Models

Serverless architecture-e trigger bujha critical, karon failure handling ar retry behavior purotai invocation model-er opor depend kore:

| Invocation Model | Examples | Error & Retry Behavior | Caller Waits? |
|---|---|---|---|
| **Synchronous (Push)** | API Gateway, ALB, CloudFront, Direct SDK invoke | No automatic retry by FaaS platform. Caller gets HTTP 4xx/5xx immediately and owns retry logic. | Yes (hard timeout, e.g. API GW 29s) |
| **Asynchronous (Push)** | S3 PutObject, SNS, EventBridge, SES | Platform buffers in internal queue, retries **2 times** (after 1 min and 2 min) with jitter, then routes to DLQ or On-Failure Destination. | No (caller gets 202 Accepted) |
| **Poll-Based (Event Source Mapping)** | SQS, Kinesis, DynamoDB Streams, Kafka (MSK) | Platform poller reads batches and invokes function synchronously. Behavior splits between Queue (SQS) vs Ordered Stream (Kinesis/Kafka). | Poller waits |

**Deep dive on Poll-Based triggers (the trickiest in production):**
- **SQS (Queue):** Poller batch size 1–10 (standard) ba up to 10,000 (with batching window) niye invoke kore. Function error throw korle message delete hoy na; visibility timeout shesh hole message abar queue-te fire ashe. **Must-use feature:** `ReportBatchItemFailures` — jodi 10-ta message-er 1-ta fail kore, shudhu oi 1-tar ID return korun, noile baki 9-ta healthy message-o duplicate process hobe (see [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).
- **Kinesis / DynamoDB Streams / Kafka (Ordered Streams):** Prottek shard/partition-e strict ordering maintain korar jonno poison-pill message puro shard-ke block kore rakhte pare joto khon na record expire hoy (24 hours+). **Must-use features:** `BisectBatchOnFunctionError` (batch ordhek kore binary search kore faulty record isolate kore), `MaximumRetryAttempts` (infinite retry bondho kore), ar `DestinationOnFailure` (failed record metadata SQS/SNS-e pathay).

### 3.4 Concurrency Limits, Scaling & Throttling

Concurrency holo kono ek muhurte kotogulo microVM actively request execute korche. Little's Law onujayi:

`Concurrency = Requests per Second (RPS) * Average Execution Duration (seconds)`

Example: 500 RPS traffic ar 200ms (0.2s) average duration hole apnar dorkar `500 * 0.2 = 100` concurrent execution environments. Kintu downstream database slow hoye duration jodi 200ms theke **4 second**-e jump kore, tahole exact same 500 RPS-e concurrency lagbe `500 * 4 = 2,000` — ar sathe sathe apni throttling wall-e dhakka khaben!

**Four Critical Concurrency Controls:**
1. **Account-Level Unreserved Pool:** Default AWS account limit 1,000 concurrent executions per region (quota increase request diye tens of thousands kora jay). Sob function ei same pool share kore.
2. **Per-Function Scaling Rate:** Modern AWS Lambda prottek function-ke independent-ly **+1,000 concurrent environments every 10 seconds** rate-e scale korte dey (account limit porjonto). Ete rapid flash-sale traffic handle hoy, kintu unprotected downstream service seconds-er moddhe DDoS hoye jete pare.
3. **Reserved Concurrency (Dual Purpose):** Ekta function-e `reserved = 50` set korle duita jinish ghote: (a) account pool theke 50-ta slot oi function-er jonno guarantee thake (noisy neighbor starves korte pare na), ar (b) oi function **kokhonoi 50-er beshi scale korte parbe na** — eta downstream DB ba third-party API-r jonno hard circuit breaker hishebe kaj kore. Setting `reserved = 0` acts as an instant emergency kill switch.
4. **SQS Maximum Concurrency:** Reserved concurrency SQS consumer-e use korle throttled poller messages DLQ-te fele dite pare (visibility timeout exhaust kore). Tai SQS Event Source Mapping-e separate `MaximumConcurrency` (2 to 1,000) set kora best practice — ete poller nijei polling slow down kore throttling chhara (for broader backpressure patterns, see [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

### 3.5 State Management & Workflow Orchestration

Jehetu FaaS compute ephemeral ar stateless, state management-er rules strict:
- **Execution environment reuse is an optimization, never a guarantee.** Module-level memory cache (e.g. JWKS public keys, feature flags, DB client pools) ba `/tmp` directory (up to 10 GB ephemeral SSD) warm invocation-e reuse hote pare, kintu user session, shopping cart, ba transaction progress okhane rakha jabe na.
- **Fast Transactional State:** [DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) (HTTP-based, IAM auth, single-digit ms latency, zero TCP connection limit headache) ba serverless [Redis](/track-07-caching/04-redis-deep-dive) (Upstash / ElastiCache Serverless) serverless compute-er natural companion.
- **Relational State (PostgreSQL/MySQL):** Direct Lambda-to-Postgres connection bad practice karon 1,000 microVM mane 1,000–5,000 TCP connections ar Postgres `max_connections` (typically 200–500) instant exhaust hoye jay. Always put **RDS Proxy** or **PgBouncer** in transaction pooling mode in front of Postgres (see [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)), or use HTTP-based serverless Postgres drivers (Neon/Aurora Data API).
- **Multi-Step Orchestration (Sagas):** Function A jodi Function B-ke call kore wait kore, tahole apni double compute bill dicchen ar timeout risk barachen. Long-running stateful workflows (payment -> inventory reserve -> shipping -> rollback on failure) **AWS Step Functions**, Azure Durable Functions, ba Temporal-e delegate korun (see [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)). Step Functions 1 year porjonto wait korte pare zero idle compute cost-e.

### 3.6 Cost Model vs Containers (Real Numbers)

Serverless-er pricing duto metric-er opor: **Request Count** (`$0.20 per 1M requests` in AWS Lambda) + **Compute Duration** (`$0.0000166667 per GB-second` on x86, `$0.0000133334` on ARM64). Containers (AWS Fargate / ECS / Kubernetes) charge kore **allocated vCPU-hour + GB-hour** 24/7, traffic thakuk ba na thakuk.

Duto concrete scenario tulona kori (ARM64 pricing, 1 GB RAM = ~0.58 vCPU):

**Scenario A — Bursty / Low-Utilization SaaS API (5M requests/month, avg 200ms duration, 1 GB RAM):**
- **Serverless (Lambda ARM64):**
  - Requests: `5 * $0.20 = $1.00`
  - Compute: `5,000,000 * 0.2s * 1 GB = 1,000,000 GB-sec` -> `1,000,000 * $0.00001333 = $13.33`
  - Total compute: **~$14.33/month** (free tier baad dile aro kom).
- **Always-on Containers (2x Fargate tasks for HA, 0.5 vCPU + 1 GB RAM each, 730 hrs/mo):**
  - Per task ~`$14.80/mo` -> 2 tasks = **~$29.60/mo** + ALB fixed cost (`~$18/mo`) = **~$47.60/mo**.
- **Verdict:** Serverless **3.3x cheaper**.

**Scenario B — Steady High-Throughput API (500 RPS 24/7 = 1.3B requests/month, avg 150ms duration, 1 GB RAM):**
- **Serverless (Lambda ARM64):**
  - Requests: `1,300 * $0.20 = $260/mo`
  - Compute: `1,300,000,000 * 0.15s * 1 GB = 195,000,000 GB-sec` -> `~$2,600/mo`
  - API Gateway (HTTP API `$1.00/M`): `+$1,300/mo` (REST API hole `+$4,550/mo`!)
  - Total: **~$4,160/month** (REST API hole **~$7,410/mo**).
- **Containers (ECS/Fargate or EKS with Savings Plans, ~8 tasks of 1 vCPU / 2 GB RAM handling 65 RPS each):**
  - Compute: `8 * ~$28/mo = ~$224/mo` (Compute Savings Plan-e `~$155/mo`)
  - ALB + LCU: `~$85/mo`
  - Total: **~$310/month**.
- **Verdict:** Steady high-RPS workload-e Containers **10x–15x cheaper**!

**Rule of Thumb (The Crossover Point):** Jokhon apnar workload-er steady utilization **30%–40%** cross kore, ba API Gateway-er request volume 50M–100M+/month par hoye jay, tokhon serverless compute + surrounding managed glue (API Gateway, CloudWatch Logs ingestion `$0.50/GB`, NAT Gateway `$0.045/GB`, Step Functions Standard `$25 per 1M state transitions`) containers-er cheye rapidly expensive hoye jay (more cost tactics in [Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)).

### 3.7 Serverless Anti-Patterns

1. **Lambda Pinball (Synchronous Chaining):** Function A synchronously invokes Function B, which invokes Function C. Apni 3-ta function-er duration eksathe pay korchen jokhon A ar B shudhu I/O-te bose wait korche; failure propagation ar debugging nightmare hoye jay. **Fix:** Async queue (SQS/EventBridge) ba Step Functions use korun.
2. **Fat Lambda / Distributed Monolith:** Ekta single Express/NestJS monolith 100-ta route ar 180 MB dependencies niye ekta Lambda-te deploy kora. Cold start 2–4 second hoy, least-privilege IAM impossible hoye jay (ek function-er sob table-e write permission thake), ar ek route-er bug puro API-r concurrency khaie fele. **Fix:** Domain-aligned cohesive functions (ba monolith rakhle Cloud Run/Fargate-e deploy korun).
3. **Wait-Inside-Function:** Function-er bhitore `sleep(30000)` kore external webhook ba job status poll kora. Apni idle wall-clock time-er jonno GB-second pay korchen ar concurrency slot block korchen. **Fix:** Step Functions Callback Pattern (`waitForTaskToken`) ba EventBridge Scheduler.
4. **Shared Database Connection Per Invocation:** Handler-er bhitore prottekbar `new Pool()` create kore close na kora — cold/warm container milie minute-er moddhe Postgres crash koray. **Fix:** Global scope-e single pool with `max: 1` + RDS Proxy/PgBouncer.
5. **Recursive Trigger Loop:** Lambda S3 bucket `uploads/` theke trigger hoye processed file abar same `uploads/` prefix-e write kore — infinite loop-e 10 minute-e $5,000 bill uthe jay. **Fix:** Separate source/destination buckets (ba distinct prefix filters) + AWS Lambda Recursive Loop Detection enabled rakha.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production TypeScript SQS Worker (Warm Reuse, Idempotency & Partial Batch Failures)

Nicher Node.js 20+ TypeScript handler-ta 4-ta critical production pattern ekshathe enforce kore: (1) AWS SDK client global scope-e init kora jate warm microVM-e TCP/TLS socket reuse hoy, (2) DynamoDB conditional write diye strict idempotency (see [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), (3) explicit per-record timeout budget, ar (4) `SQSBatchResponse` return kora jate batch-er 10-ta message-er 1-ta fail korle shudhu oi 1-tai retry hoy.

```ts
import type { SQSEvent, SQSBatchResponse, SQSBatchItemFailure, Context } from "aws-lambda";
import { DynamoDBClient, PutItemCommand, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";

// Constants avoid magic numbers and tune timeouts below Lambda's hard limit
const IDEMPOTENCY_TABLE = process.env.IDEMPOTENCY_TABLE ?? "order_idempotency";
const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const MIN_REMAINING_TIME_MS = 3_000; // Stop starting new work with <3s left
const DOWNSTREAM_TIMEOUT_MS = 4_000;

// Initialize clients in module (INIT) scope so warm microVMs reuse keep-alive connections
const ddbClient = new DynamoDBClient({
  maxAttempts: 2,
});

interface OrderCreatedPayload {
  orderId: string;
  userId: string;
  amountCents: number;
}

async function claimIdempotencyKey(orderId: string): Promise<boolean> {
  const expiresAt = Math.floor(Date.now() / 1000) + IDEMPOTENCY_TTL_SECONDS;
  try {
    await ddbClient.send(
      new PutItemCommand({
        TableName: IDEMPOTENCY_TABLE,
        Item: {
          pk: { S: `ORDER#${orderId}` },
          status: { S: "PROCESSING" },
          expiresAt: { N: String(expiresAt) },
        },
        // Atomic guard: fails if another retry already claimed this orderId
        ConditionExpression: "attribute_not_exists(pk)",
      })
    );
    return true;
  } catch (err: unknown) {
    if (err instanceof ConditionalCheckFailedException) {
      return false; // Duplicate delivery detected safely
    }
    throw err;
  }
}

async function chargePaymentGateway(payload: OrderCreatedPayload): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(process.env.PAYMENT_API_URL as string, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": payload.orderId,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Payment gateway rejected order ${payload.orderId}: HTTP ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export const handler = async (
  event: SQSEvent,
  context: Context
): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    // Guard against Lambda hard timeout mid-batch: requeue remaining records cleanly
    if (context.getRemainingTimeInMillis() < MIN_REMAINING_TIME_MS) {
      batchItemFailures.push({ itemIdentifier: record.messageId });
      continue;
    }

    try {
      const payload = JSON.parse(record.body) as OrderCreatedPayload;
      if (!payload.orderId || payload.amountCents <= 0) {
        // Malformed poison-pill payload: log and drop (or send to audit store), do not infinite-retry
        console.error("Invalid payload dropped", { messageId: record.messageId });
        continue;
      }

      const claimed = await claimIdempotencyKey(payload.orderId);
      if (!claimed) {
        console.info("Duplicate SQS message skipped", { orderId: payload.orderId });
        continue;
      }

      await chargePaymentGateway(payload);
    } catch (err: unknown) {
      console.error("Record processing failed; marking for SQS retry", {
        messageId: record.messageId,
        error: err instanceof Error ? err.message : String(err),
      });
      // Report ONLY failed item so healthy sibling records are deleted from SQS
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};
```

Ei pattern-ta production-e duita common disaster thekay: prothomoto, `context.getRemainingTimeInMillis()` check koray Lambda mid-batch timeout kheye crash kore na; dwitiyoto, `batchItemFailures` return koray SQS healthy message-gulo delete kore dey ar shudhu failed record retry kore.

### Example 2: Low-Cold-Start Go 1.22 Lambda HTTP Handler with Context Deadline

Synchronous user-facing APIs-e sub-100ms cold start ar predictable p99 latency dorkar hole Go compiled binary (`provided.al2023` on `arm64`) best choice. Ekhane `init()` phase-e HTTP client setup kora hoyeche ar incoming Lambda `ctx` deadline theke 500ms buffer rekhe downstream call cancel kora hoyeche jate clean HTTP 504 return kora jay.

```go
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
)

const (
	downstreamSafetyMargin = 500 * time.Millisecond
	defaultDownstreamLimit = 2 * time.Second
)

var (
	logger     *slog.Logger
	httpClient *http.Client
	pricingURL string
)

// init runs once per microVM cold start; connections stay pooled across warm invocations
func init() {
	logger = slog.New(slog.NewJSONHandler(os.Stdout, nil))
	pricingURL = os.Getenv("PRICING_SERVICE_URL")
	httpClient = &http.Client{
		Transport: &http.Transport{
			MaxIdleConns:        10,
			MaxIdleConnsPerHost: 10,
			IdleConnTimeout:     90 * time.Second,
		},
	}
}

type QuoteResponse struct {
	SKU       string `json:"sku"`
	PriceCent int64  `json:"price_cent"`
}

func handleQuote(ctx context.Context, req events.APIGatewayV2HTTPRequest) (events.APIGatewayV2HTTPResponse, error) {
	sku := req.PathParameters["sku"]
	if sku == "" {
		return jsonResp(http.StatusBadRequest, map[string]string{"error": "missing sku"}), nil
	}

	// Derive a tighter deadline than Lambda's hard timeout so we return a clean 504
	callCtx, cancel := withBoundedTimeout(ctx, defaultDownstreamLimit, downstreamSafetyMargin)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodGet, pricingURL+"/quotes/"+sku, nil)
	if err != nil {
		return jsonResp(http.StatusInternalServerError, map[string]string{"error": "request build failed"}), nil
	}

	resp, err := httpClient.Do(httpReq)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			logger.WarnContext(ctx, "pricing upstream timed out", "sku", sku)
			return jsonResp(http.StatusGatewayTimeout, map[string]string{"error": "upstream timeout"}), nil
		}
		logger.ErrorContext(ctx, "pricing upstream failed", "sku", sku, "err", err)
		return jsonResp(http.StatusBadGateway, map[string]string{"error": "upstream unavailable"}), nil
	}
	defer resp.Body.Close()

	var quote QuoteResponse
	if err := json.NewDecoder(resp.Body).Decode(&quote); err != nil {
		return jsonResp(http.StatusBadGateway, map[string]string{"error": "invalid upstream json"}), nil
	}
	return jsonResp(http.StatusOK, quote), nil
}

func withBoundedTimeout(parent context.Context, maxDur, margin time.Duration) (context.Context, context.CancelFunc) {
	if deadline, ok := parent.Deadline(); ok {
		remaining := time.Until(deadline) - margin
		if remaining > 0 && remaining < maxDur {
			maxDur = remaining
		}
	}
	return context.WithTimeout(parent, maxDur)
}

func jsonResp(status int, body any) events.APIGatewayV2HTTPResponse {
	raw, _ := json.Marshal(body)
	return events.APIGatewayV2HTTPResponse{
		StatusCode: status,
		Headers:    map[string]string{"Content-Type": "application/json"},
		Body:       string(raw),
	}
}

func main() {
	lambda.Start(handleQuote)
}
```

Ei Go binary-ta `GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -tags lambda.norpc -o bootstrap` diye compile korle size hoy matro ~8 MB, ar cold start 60–90ms-er moddhe shesh hoy.

### Example 3: Terraform (HCL) Concurrency Guardrails, Provisioned Concurrency & SQS Mapping

Code bhalo likhleo infrastructure configuration vul hole serverless system production-e crash kore. Nicher Terraform config-e dekha jacche ki bhabe `arm64`, SQS `maximum_concurrency` (throttling-free backpressure), Dead-Letter Queue (DLQ), ar Provisioned Concurrency alias configure korte hoy.

```hcl
# Dead-Letter Queue captures poison-pill messages after 3 failed receive attempts
resource "aws_sqs_queue" "orders_dlq" {
  name                      = "orders-events-dlq"
  message_retention_seconds = 1209600 # 14 days for incident replay
}

resource "aws_sqs_queue" "orders_queue" {
  name                       = "orders-events"
  # Visibility timeout MUST be >= 6x Lambda timeout to prevent duplicate concurrent reads
  visibility_timeout_seconds = 180
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.orders_dlq.arn
    maxReceiveCount     = 3
  })
}

resource "aws_lambda_function" "order_worker" {
  function_name = "order-payment-worker"
  role          = aws_iam_role.order_worker_exec.arn
  runtime       = "nodejs20.x"
  architectures = ["arm64"] # ~20% cheaper and faster cold start on Graviton2
  handler       = "index.handler"
  filename      = "dist/order-worker.zip"
  publish       = true # Required for immutable versioned aliases

  memory_size = 1024 # Proportional vCPU boost cuts duration and cold start
  timeout     = 30   # Matches 1/6 of SQS visibility_timeout_seconds

  # Prevent this worker from starving other functions in the same AWS account
  reserved_concurrent_executions = 100

  environment {
    variables = {
      IDEMPOTENCY_TABLE = aws_dynamodb_table.idempotency.name
      PAYMENT_API_URL   = "https://payments.internal.example.com/v1/charges"
    }
  }
}

# Event Source Mapping uses scaling_config instead of relying on Lambda throttling
resource "aws_lambda_event_source_mapping" "orders_sqs_trigger" {
  event_source_arn                   = aws_sqs_queue.orders_queue.arn
  function_name                      = aws_lambda_function.order_worker.arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 2
  function_response_types            = ["ReportBatchItemFailures"]

  scaling_config {
    # Caps concurrent pollers cleanly without generating HTTP 429 throttle errors
    maximum_concurrency = 50
  }
}

# Alias + Provisioned Concurrency for a latency-critical synchronous API function
resource "aws_lambda_alias" "quote_api_live" {
  name             = "live"
  function_name    = aws_lambda_function.quote_api.function_name
  function_version = aws_lambda_function.quote_api.version
}

resource "aws_lambda_provisioned_concurrency_config" "quote_api_warm_pool" {
  function_name                     = aws_lambda_function.quote_api.function_name
  qualifier                         = aws_lambda_alias.quote_api_live.name
  provisioned_concurrent_executions = 15 # Keeps 15 microVMs pre-initialized (zero cold start)
}
```

Ekta subtle detail lokkho korun: `visibility_timeout_seconds = 180` ar Lambda `timeout = 30` (exact 6x ratio). Visibility timeout jodi Lambda timeout-er soman ba kom hoy, tahole ekta slow invocation shesh howar agei onno ekta microVM same message pull kore double-charge korbe.

## 5. System Designer's Trade-offs

Compute platform choose korar somoy shudhu "serverless vs server" bhabbena — modern cloud-e 4-ta distinct tier ache: **FaaS (AWS Lambda)**, **Serverless Containers (Cloud Run / Fargate)**, **Kubernetes (EKS / GKE)**, ar **Edge Isolates (Cloudflare Workers / Fastly Compute)**.

| Dimension | FaaS (AWS Lambda) | Serverless Containers (Cloud Run / Fargate) | Kubernetes (EKS / GKE) | Edge Isolates (Cloudflare Workers) |
|---|---|---|---|---|
| **Cold Start Latency** | 50ms (Go) to 2s+ (JVM); 0ms with Provisioned | 300ms–3s (Cloud Run); 20–40s (Fargate task) | 0ms (pre-warmed pods); 15–60s node scale-out | Under 5ms (V8 Isolates, no VM boot) |
| **Max Execution Time** | Hard limit 15 minutes (API GW 29s) | Up to 60 min (Cloud Run) / Unlimited (Fargate) | Unlimited (long-lived daemons, WebSockets) | 30s–5 min CPU time (Workers Unbound) |
| **Concurrency per Unit** | 1 request per microVM | 80–1,000 concurrent requests per container | Unlimited (governed by app event loop/threads) | Thousands per host via V8 isolates |
| **Scale to Zero** | Native, instant | Native on Cloud Run; manual/KEDA on Fargate | Needs KEDA/Knative; control plane still billed | Native, global |
| **Cost Profile** | Cheapest for bursty / low-duty-cycle workloads | Balanced middle ground for steady medium load | Cheapest at high sustained scale (500+ RPS) | Ultra-cheap for lightweight I/O & routing |
| **Networking & State** | Stateless; needs RDS Proxy for RDBMS | Standard TCP/gRPC/WebSockets; easier pooling | Full L4/L7 control, StatefulSets, service mesh | HTTP/WebSockets; limited raw TCP sockets |
| **Operational Overhead** | Lowest (zero OS/cluster management) | Low (manage Dockerfile, no cluster nodes) | Highest (upgrades, autoscalers, ingress, RBAC) | Lowest, but strict runtime/size limits (10 MB) |

### When to use
- **Bursty, unpredictable, or intermittent traffic:** Flash sales, webhook receivers, daily/hourly ETL batch triggers, internal admin tools jekhane idle time 70%+.
- **Event-driven glue & async pipelines:** S3 file processing (thumbnails, virus scan, PDF extraction), DynamoDB Streams CDC fan-out, SQS/EventBridge workers.
- **Small teams shipping fast:** Jokhon team-e dedicated SRE/Platform engineer nai ar infrastructure maintenance-er cheye product velocity beshi important.

### When NOT to use
- **Steady, high-throughput workloads (300+ RPS 24/7):** Containers/Kubernetes 5x–15x cheaper hoy ar latency variance thake na.
- **Strict sub-10ms p99 latency SLAs:** Cold starts ar VPC/API Gateway overhead tail latency budget bhenge dey (unless Provisioned Concurrency nen, jekhane pay-per-use benefit harie jay).
- **Long-running compute, stateful protocols, or GPU workloads:** Video transcoding (15 min+ duration), persistent [WebSockets](/track-02-networking/09-real-time-communication) chat servers, in-memory ML inference, ba heavy shared in-memory caches.
- **High-fan-out relational DB apps without a proxy:** Direct RDBMS connections from hundreds of Lambdas database crash korabe.

### Pros
- **True scale-to-zero economics:** Dev, staging, preview environments, ar off-peak production hours-e compute cost $0.
- **Near-instant horizontal scaling:** +1,000 microVMs every 10 seconds with zero capacity planning or cluster node bin-packing.
- **Zero OS/runtime patching burden:** Cloud provider hypervisor, Linux kernel, ar base runtime security patch automatically apply kore.
- **Fine-grained blast radius & IAM:** Prottek function-er alada minimal IAM role, memory profile, ar timeout thakte pare.

### Cons
- **Cold-start tail latency (p99/p99.9 spikes):** Unpredictable spikes on scale-out, new deployments, or low-traffic endpoints.
- **Vendor lock-in on event glue:** Function logic portable holeo, EventBridge rules, Step Functions ASL, IAM policies, ar DynamoDB Streams trigger cloud-specific.
- **Hard platform quotas:** 15-minute execution limit, 6 MB sync payload limit (AWS Lambda), 10 GB `/tmp` cap, ar account-wide concurrency pool.
- **Harder local debugging & distributed tracing:** Multi-function async chains locally reproduce kora kothin; production-e [Distributed Tracing](/track-13-observability/04-distributed-tracing) (OpenTelemetry / X-Ray) chara root cause khuje pawa mushkil.

### Alternatives
- **Google Cloud Run / AWS App Runner:** Best hybrid — apni standard Docker container deploy koren (zero vendor lock-in, full language freedom, 80+ concurrent requests per instance) ar scale-to-zero-o pan.
- **Kubernetes + KEDA / Karpenter:** High-scale organizations-er jonno jekhane steady baseline traffic container-e chole ar event-driven burst pod-e scale hoy (see [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)).
- **Edge Compute (Cloudflare Workers / Fastly):** Auth validation, A/B routing, rate limiting, ar lightweight API aggregation-er jonno jekhane global sub-20ms latency dorkar (see [CDN & Edge](/track-02-networking/08-cdn-and-edge)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Relational Database Connection Exhaustion Storm
- **Symptom:** Traffic spike ashlei PostgreSQL/MySQL error throw kore: `FATAL: sorry, too many clients already`, ar baki sob microservice-o database access haray.
- **Root cause:** Prottek Lambda microVM alada OS process. 400-ta concurrent Lambda jodi protteke 5-connection pool khole, tahole 2,000 TCP connection database-e hit kore (standard RDS instance-er limit ~200–500).
- **Fix:** Lambda ar Postgres-er majhe **RDS Proxy** ba **PgBouncer** (transaction pooling mode) boshan, function-er bhitore pool size `max = 1` set korun, module scope-e client reuse korun, ar function-e `reserved_concurrent_executions` cap diye database protect korun.

### Pitfall 2: Runaway Recursive Trigger Loop (Denial-of-Wallet)
- **Symptom:** Ek ghontay millions of Lambda invocations, account concurrency limit 100% saturated, ar AWS billing alarm sudden $3,000+ spike dekhay.
- **Root cause:** Function ekta S3 bucket-er `ObjectCreated` event theke trigger hoye processed file same bucket/prefix-e write kore, ba SQS consumer nijer input queue-te error message republish kore — infinite feedback loop create hoy.
- **Fix:** Input ar output-er jonno alada S3 bucket (ba strictly non-overlapping prefix filters) use korun, AWS Lambda **Recursive Loop Detection** (`Terminate`) enable rakhun, ar non-critical functions-e `reserved_concurrent_executions` cap ar AWS Budgets anomaly alerts configure korun.

### Pitfall 3: Account-Wide Concurrency Starvation (Noisy Neighbor)
- **Symptom:** Ekta non-critical analytics batch Lambda hothat scale up korar pore apnar critical `/checkout` API HTTP 429 (`TooManyRequestsException`) return kora shuru kore.
- **Root cause:** Region-er sob Lambda function same unreserved concurrency pool (default 1,000) share kore. Batch job 950-ta slot dokhol kore felle synchronous checkout API scale korte pare na.
- **Fix:** Critical user-facing functions-e **Reserved Concurrency** allocate kore slot guarantee korun, batch/background workers-e tight concurrency cap set korun, ar production workload isolate korte alada AWS account (e.g. `prod-core` vs `prod-analytics`) use korun.

### Pitfall 4: Silent Message Drops & Duplicate Side Effects in SQS Consumers
- **Symptom:** Customer complain kore tara 2-bar charge hoyeche, othoba failed order kono alert charai vanish hoye geche.
- **Root cause:** (a) `ReportBatchItemFailures` enable na koray batch-er 1-ta record fail hole baki 9-ta healthy record abar retry hoyeche (idempotency chara double charge); (b) SQS `visibility_timeout` Lambda `timeout`-er cheye kom chilo; ba (c) DLQ configure kora chilo na tai retry shesh howar por message drop hoyeche.
- **Fix:** Always `ReportBatchItemFailures` enable korun, `visibility_timeout >= 6 * lambda_timeout` enforce korun, DynamoDB/Postgres conditional write diye strict **idempotency** implement korun, ar every async/SQS trigger-e DLQ + CloudWatch alarm (`ApproximateNumberOfMessagesVisible > 0`) attach korun.

### Pitfall 5: Hidden Cloud Bill Explosion from Surrounding Glue
- **Symptom:** Lambda compute cost matro $80/month, kintu total serverless bill esheche $1,400/month.
- **Root cause:** High-volume workloads-e REST API Gateway (`$3.50/M` requests vs HTTP API `$1.00/M`), verbose `DEBUG` logging into CloudWatch Logs (`$0.50/GB` ingest), NAT Gateway data processing (`$0.045/GB` for VPC Lambdas calling S3/DynamoDB without Gateway Endpoints), ar Standard Step Functions state transitions (`$25/M`) compute cost-ke 10x chapiye jay.
- **Fix:** REST API-r bodole **HTTP API** ba **ALB** use korun, VPC-te free **Gateway VPC Endpoints** (S3 & DynamoDB) add korun jate NAT Gateway bypass hoy, structured `WARN`/`ERROR` sampling logging korun, ar high-volume short workflows-er jonno **Express Step Functions** use korun.

### 1-Minute Cheat Sheet
- **Execution Model:** Firecracker microVMs run 3 phases (`INIT -> INVOKE -> SHUTDOWN`) with strict **1 request per microVM**; CPU freezes immediately after handler return (never rely on background timers).
- **Concurrency Formula:** `Concurrency = RPS * Avg Duration (sec)`. Downstream slowdown multiplies concurrency linearly and triggers HTTP 429 throttling.
- **Cold Start Reality:** Matters most for **p99/p99.9** on synchronous APIs. Mitigate with small bundles (`esbuild`), compiled runtimes (Go/Rust), higher memory (more vCPU), ARM64, SnapStart (JVM), or Provisioned Concurrency.
- **Trigger Semantics:** Sync = caller retries; Async (S3/EventBridge) = 2 platform retries + DLQ; SQS = `ReportBatchItemFailures` + `maximum_concurrency`; Streams (Kinesis/Kafka) = `BisectBatchOnFunctionError` + max retries + DLQ.
- **SQS Visibility Rule:** Always keep `SQS visibility_timeout >= 6 * Lambda timeout` to prevent duplicate in-flight executions.
- **State Rule:** Compute is ephemeral (`/tmp` and globals are cache optimizations only). Persist state in DynamoDB/S3/Redis, put **RDS Proxy / PgBouncer** in front of Postgres, and use **Step Functions** instead of chaining Lambdas synchronously.
- **Cost Crossover:** Serverless wins big on bursty, event-driven, low-utilization workloads (under 30% duty cycle); containers/Kubernetes win by 5x–15x on steady high-RPS traffic (300+ RPS 24/7).
- **Guardrails Mandatory:** Isolate critical APIs with Reserved Concurrency, cap background workers, enable Recursive Loop Detection, and watch non-compute glue costs (API Gateway, NAT Gateway, CloudWatch Logs).
