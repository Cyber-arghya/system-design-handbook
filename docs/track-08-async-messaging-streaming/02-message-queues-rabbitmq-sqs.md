---
title: "Message Queues: RabbitMQ & SQS"
description: "Deep dive into RabbitMQ AMQP routing, acknowledgements, prefetch, DLQs, delayed/priority queues, and AWS SQS Standard vs FIFO with visibility timeout."
---

# Message Queues: RabbitMQ & SQS

> Synchronous HTTP call jekhane traffic spike e crush kore, message queue shekhane shock absorber hishebe kaj kore — ei module e amra production-grade RabbitMQ (AMQP) ar AWS SQS er vitore ki bhabe routing, delivery guarantee, ar failure recovery kaj kore sheta deep dive korbo.

**Prerequisites:** [Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce checkout service build korchen. Jokhon ekjon user "Place Order" click kore, apnar system ke 4 ta kaj korte hoy: PostgreSQL e order save kora, payment charge kora, PDF invoice generate kore email pathano, ar warehouse inventory service ke notify kora. Jodi ei shob kaj synchronous HTTP call diye ekta request er vitorei koren, tahole 3 ta boro problem hoy:

1. **Latency cascade:** Invoice generation e 1.2s lagle ar email SMTP provider 800ms nile, user er checkout p99 latency 2.5s cross kore jay.
2. **Temporal coupling:** Email service 5 minute er jonno down thakle, user er order placement fail hoye jay — jodio order ar payment duitai valid chilo.
3. **Burst amplification:** Flash sale er shomoy traffic 500 req/s theke hothat 15,000 req/s e jump korle downstream worker ar database connection pool saturate hoye cascade failure hoy.

Ekhane **Message Queue** (jemon **RabbitMQ** ba **AWS SQS**) ekta durable buffer hishebe majhe daray. Simple ekta analogy bhabun: ekta busy restaurant e waiter (producer) direct chef (consumer) er pashe dariye thake na jotokkhon na ranna shesh hoy. Waiter order slip ta kitchen counter er rail (queue) e pin kore diye porer table e chole jay. Chef nijeder capacity onujayi ekta ekta slip niye ranna kore; ranna shesh hole slip ta dustbin e fele dey (acknowledgement). Jodi ekta chef sick hoye jay, onno chef shei slip tule nite pare — order haray na.

Ei pattern ta real-world production systems e protita jaygay thake: [Notification Systems](/track-15-case-studies/04-notification-system) e SMS/push/email fan-out, [Payment Systems](/track-15-case-studies/10-payment-system) e webhook ar ledger reconciliation, video transcoding pipelines, ar e-commerce order fulfillment.

Kintu shudhu "queue te message pathiye dilam" bollei kaaj shesh hoy na. Production e real engineering shuru hoy jokhon apni jiggesh koren:
- Ekta message multiple downstream service e routing korbo ki bhabe?
- Worker message process korar majhkhane crash korle message ta harabe naki arekjon pabe?
- Ekta corrupted payload bar-bar crash korale puro queue jeno freeze na hoy (poison pill)?
- 100 ta consumer thakle ekjon fast consumer jeno shob message niye OOM na hoy?

Ei shob proshner answer ditei amra duto industry-standard workhorse — **RabbitMQ** (broker-managed smart routing over AMQP 0-9-1) ar **AWS SQS** (cloud-managed pull-based queue) — er mechanics deeply bujhbo.

## 2. Architecture & Visual Diagram

RabbitMQ ar AWS SQS duitai message queue holeo tader architecture model completely alada. RabbitMQ push-based smart broker model follow kore jekhane producer direct queue te likhe na — borong **Exchange** e publish kore, ar exchange **Binding** rules dekhe target queue te route kore. Onno dike, AWS SQS holo serverless pull-based HTTP queue jekhane consumer poll kore message ney ar **Visibility Timeout** lease er maddhome message lock kore rakhe.

```mermaid
flowchart LR
    P["Order Service (Producer)"] -->|Publish routing_key: order.paid.bd| EX["RabbitMQ Topic Exchange"]
    EX -->|"Binding: order.paid.*"| Q1["Quorum Queue: billing.invoice"]
    EX -->|"Binding: order.#"| Q2["Quorum Queue: analytics.audit"]
    Q1 -->|"Push (prefetch=20)"| W1["Invoice Worker"]
    W1 -->|"ACK (success)"| Q1
    W1 -->|"NACK requeue=false"| DLX["Dead-Letter Exchange (DLX)"]
    DLX --> DLQ["Dead-Letter Queue (billing.dlq)"]
    Q2 -->|"Push (prefetch=50)"| W2["Audit Worker"]
```

**Diagram Walkthrough:**
1. **Producer decoupling:** `Order Service` kono queue er naam jane na; she shudhu `order.paid.bd` routing key shoho `RabbitMQ Topic Exchange` e message publish kore.
2. **Routing via Bindings:** Exchange pattern match kore: `order.paid.*` match howay ekta copy jay `billing.invoice` queue te, ar `order.#` match howay arekta copy jay `analytics.audit` queue te.
3. **Controlled Push & Prefetch:** RabbitMQ `Invoice Worker` ke ekshathe maximum 20 ta unacknowledged message push kore (`prefetch=20`), jate worker overload na hoy.
4. **Failure Isolation (DLX/DLQ):** Processing succeed hole worker `ACK` pathay ar broker message delete kore. Permanent failure (jemon invalid JSON ba max retry exceed) hole worker `NACK (requeue=false)` pathay — RabbitMQ automatically message ta `Dead-Letter Exchange (DLX)` diye `billing.dlq` te move kore dey.

Ebar dekhun AWS SQS er pull-based lease lifecycle ki bhabe alada bhabe kaj kore:

```mermaid
sequenceDiagram
    participant Prod as Producer
    participant SQS as AWS SQS Queue
    participant Cons as Worker Consumer
    participant DLQ as SQS Dead-Letter Queue

    Prod->>SQS: SendMessage (body, DelaySeconds=0)
    SQS-->>Prod: 200 OK (MessageId)
    Cons->>SQS: ReceiveMessage (WaitTimeSeconds=20, MaxNumberOfMessages=10)
    SQS-->>Cons: Message + ReceiptHandle (VisibilityTimeout=30s starts)
    Note over SQS: Message is IN-FLIGHT (invisible to other workers)
    alt Processing succeeds within 30s
        Cons->>SQS: DeleteMessage (ReceiptHandle)
        SQS-->>Cons: 200 OK (Removed permanently)
    else Processing needs more time
        Cons->>SQS: ChangeMessageVisibility (+30s heartbeat)
        SQS-->>Cons: 200 OK (Lease extended)
    else Worker crashes before DeleteMessage
        Note over SQS: VisibilityTimeout expires -> ReceiveCount increments
        SQS-->>Cons: Redelivered to another worker
        Note over SQS,DLQ: If ReceiveCount exceeds maxReceiveCount
        SQS->>DLQ: Automatic Redrive to DLQ
    end
```

## 3. Deep Dive & Working Mechanism

### 3.1 AMQP Model: Exchanges, Bindings, and Queues

AMQP 0-9-1 protocol er core philosophy holo **routing logic broker er bhitore rakha**, jate producer ar consumer loose-coupled thake. Ekhane 3 ta building block kaj kore:

1. **Exchange:** Producer er entry point. Exchange nije kono message store kore na; she message er metadata (`routing_key`, `headers`) dekhe decision ney kon queue te copy korbe. Kono queue bound na thakle message silently drop hoy (jodi na `mandatory=true` flag ba Alternate Exchange set kora thake).
2. **Binding:** Exchange ar Queue er majhe ekta declarative routing rule. Ekta queue multiple exchange er shathe bound thakte pare, abar ekta exchange theke 50 ta queue te binding thakte pare.
3. **Queue:** Actual FIFO storage buffer jekhane messages consumer er jonno wait kore.

Modern RabbitMQ (3.12+ / 4.x) e **Quorum Queues** production standard (legacy Classic Mirrored Queues 4.0 e remove kora hoyeche). Quorum Queue Raft consensus protocol ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) use kore 3 ba 5 node er moddhe message replicate kore — tai leader node crash korleo zero data loss e instant failover hoy, split-brain chhara.

### 3.2 RabbitMQ Exchange Types

AMQP te 4 ta built-in exchange type ache — protitar routing algorithm ar CPU cost alada:

1. **Direct Exchange:** Exact string match on `routing_key == binding_key`. O(1) hash lookup. Point-to-point task distribution ba severity-based routing (`error`, `warn`, `info`) er jonno best.
2. **Topic Exchange:** Dot-delimited wildcard pattern matching on `routing_key` (max 255 bytes).
   - `*` (star) match kore **exact 1 ta word** (jemon `order.*.bd` match korbe `order.paid.bd`, kintu `order.paid.express.bd` na).
   - `#` (hash) match kore **0 ba tar beshi word** (jemon `order.#` match korbe `order`, `order.paid`, `order.paid.bd`).
   - Multi-tenant ba domain-event routing e shobcheye popular.
3. **Fanout Exchange:** `routing_key` completely ignore kore shob bound queue te message broadcast kore. Pub/Sub pattern er jonno fastest (e.g., user signup hole ekshathe Welcome Email queue, CRM Sync queue, ar Fraud Check queue te pathano).
4. **Headers Exchange:** Routing key er bodole message er `headers` dictionary match kore (`x-match: all` mane AND, `x-match: any` mane OR). Complex multi-attribute routing e kaje lage, kintu Direct/Topic er cheye matching overhead beshi.

### 3.3 Acknowledgements, Publisher Confirms, and Prefetch

Reliable delivery er jonno queue er **duipashei** (producer side + consumer side) acknowledgement dorkar hoy:

1. **Publisher Confirms (Producer → Broker):** Normal AMQP publish asynchronous — socket e write holei client bhabte pare message gechhe, kintu broker disk e fsync korar agei crash korte pare. **Publisher Confirms** (`confirmSelect`) enable korle broker jokhon message ta Quorum Queue er majority nodes e fsync kore, tokhon producer ke `basic.ack` pathay. Throughput bhalo rakhte production e pipelined confirms (batch of 50–100 unconfirmed messages) use kora hoy. Note: Database write ar broker publish atomically korte hole [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) pattern lagbe.
2. **Consumer Acknowledgements (Consumer → Broker):**
   - **Auto-ack (`noAck: true`):** Broker TCP socket e message write korei queue theke delete kore dey. Worker crash korle message forever lost. Production critical workloads e eta **kokhonoi** use korben na.
   - **Manual `basic.ack`:** Worker business logic ar DB commit complete korar por `deliveryTag` shoho `ack` pathay. Tarpor broker message delete kore.
   - **Manual `basic.nack` / `basic.reject`:** Failure hole worker `requeue: true` (queue er head e fire jabe — careful, infinite loop risk!) athoba `requeue: false` (discard ba Dead-Letter Exchange e pathano) bolte pare.
   - **Consumer Delivery Timeout:** RabbitMQ default `consumer_timeout` holo **30 minutes** (1,800,000 ms). Kono worker 30 minute er moddhe ack na korle broker channel close kore message onno worker ke redeliver kore.
3. **Prefetch (`basic.qos`):** RabbitMQ push-based howay, apni jodi `prefetchCount` set na koren (default `0` = unlimited), tahole broker ekta consumer ke 100,000 message ekshathe RAM e push kore debe! Er fole:
   - Consumer OOM (Out of Memory) hoye crash korbe.
   - Ekta slow worker shob message hoard kore rakhbe, bakira idle boshe thakbe (load imbalance).
   - **Tuning Rule:** CPU-bound slow task (e.g., PDF/video rendering) er jonno `prefetch = 1` to `5`. I/O-bound fast task (10–50ms DB/HTTP call) er jonno Little's Law onujayi `prefetch = 20` to `100` (jate network RTT hide hoy, kintu RAM safe thake). Backpressure er aro detail [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) e ache.

### 3.4 Dead-Letter Queues (DLQ) & Poison Pill Handling

Jokhon ekta malformed payload ba bug-triggering message bar-bar worker crash koray, take **Poison Pill** bole. Retry limit na thakle ei ekta message infinite loop e worker er CPU 100% burn kore ar valid messages starve kore.

- **RabbitMQ DLX Mechanism:** Queue declare korar shomoy `x-dead-letter-exchange` ar optional `x-dead-letter-routing-key` argument set kora hoy. Ekta message 3 ta karone dead-lettered hoy:
  1. Consumer `basic.nack` ba `basic.reject` kore with `requeue: false`.
  2. Message er per-message ba per-queue **TTL (Time-To-Live)** expire hoy.
  3. Queue `x-max-length` limit exceed korle oldest message evict hoy (default `drop-head`).
  Quorum Queues e built-in `x-delivery-limit` argument ache (e.g., `x-delivery-limit: 5`): 5 bar redeliver howar por RabbitMQ automatic message take DLX e pathiye dey — custom retry counter track korte hoy na.
- **AWS SQS DLQ & Redrive Policy:** Source queue er `RedrivePolicy` te `deadLetterTargetArn` ar `maxReceiveCount` (e.g., `5`) configure kora hoy. Protibar message receive hoye visibility timeout expire hole `ApproximateReceiveCount` 1 bare. Count `maxReceiveCount` exceed korlei SQS automatically message ta DLQ te move kore. Bug fix korar por SQS er built-in **DLQ Redrive** API (`StartMessageMoveTask`) diye controlled rate e (e.g., 50 msg/sec) messages original queue te replay kora jay.

### 3.5 Priority and Delayed Messages

Shob job soman urgent na, ar shob job ekhoni run korar dorkar nei (jemon exponential backoff retry, ba order placement er 15 minute por unpaid order cancel kora).

1. **Priority Queues:**
   - **RabbitMQ Classic Queue:** `x-max-priority` (recommended `1` to `5`, max `255` — beshi priority levels mane protita level er jonno internal sub-queue, CPU ar memory overhead bare). Publisher `priority: 4` set korle higher-priority message backlog thakle age deliver hoy. Note: Queue khali thakle ar consumer free thakle priority effect dekhay na, karon message ashlei instant deliver hoye jay.
   - **RabbitMQ Quorum Queues:** Native arbitrary `x-max-priority` nei; RabbitMQ 4.0+ e high/normal 2-tier priority support ache, ba production e cleanest pattern holo **separate queues per tier** (`jobs.critical`, `jobs.default`, `jobs.bulk`) with dedicated worker pools jate low-priority bulk job kokhonoi high-priority job ke starve na kore.
   - **AWS SQS:** Native priority queue nei. Ekhaneo dedicated queues (`orders-high`, `orders-low`) baniye consumer weighted polling kore (e.g., 4:1 ratio te high queue age poll kore).
2. **Delayed Messages:**
   - **RabbitMQ Pattern A — TTL + DLX (Wait Queue):** Ekta delay queue (`retry.wait.30s`) banano hoy jar kono consumer nei, `x-message-ttl: 30000`, ar `x-dead-letter-exchange` point kore main exchange e. 30 second por message expire hoye main queue te fire ashe. **Gotcha:** Per-message TTL use korle head-of-line blocking hoy! Karon RabbitMQ shudhu queue er head er message er expiration check kore — head e 60s TTL thakle tar pichoner 5s TTL message ta 60s wait korbe. Tai always **fixed-bucket per-queue TTL** (`retry.10s`, `retry.60s`, `retry.300s`) use korun.
   - **RabbitMQ Pattern B — Delayed Message Exchange Plugin:** `x-delayed-message` exchange type + `x-delay` header arbitrary millisecond delay dey, kintu eta local Mnesia/Khepri table e store hoy, shob message single node e bottleneck kore, ar large backlog (millions of delayed jobs) e RAM pressure toiri kore. Massive scheduled workloads er jonno [Background Jobs & Distributed Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling) pattern better.
   - **AWS SQS Delay:** Per-message `DelaySeconds` ba queue-level `DelaySeconds` **0 to 900 seconds (max 15 minutes)** support kore. 15 minute er beshi delay dorkar hole AWS EventBridge Scheduler ba DynamoDB TTL + Streams use korte hoy.

### 3.6 AWS SQS Standard vs FIFO

SQS duto distinct queue type offer kore — design time e choose korte hoy (pore convert kora jay na):

1. **SQS Standard Queue:**
   - **Throughput:** Nearly unlimited transactions per second (TPS) across distributed partitions.
   - **Ordering:** Best-effort ordering. Multiple partitions theke serve howay messages occasionally out-of-order ashte pare.
   - **Delivery:** **At-least-once delivery.** Distributed replication er karone occasionally ekta message 2 bar deliver hote pare — tai consumer MUST be idempotent ([Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).
   - **In-flight limit:** Maximum **120,000** in-flight messages per queue.
2. **SQS FIFO Queue (`.fifo` suffix mandatory):**
   - **Ordering:** Strict FIFO ordering **within the same `MessageGroupId`** (e.g., `MessageGroupId = "order-98421"`). Alada `MessageGroupId` gulo parallel e process hoy!
   - **Deduplication (Exactly-Once Processing Window):** SQS **5-minute deduplication window** er moddhe duplicate `MessageDeduplicationId` (explicitly passed or SHA-256 `ContentBasedDeduplication`) drop kore dey.
   - **Throughput Limits:**
     - **Default FIFO:** 300 API calls/sec (batching 10 messages per call = 3,000 msg/s).
     - **High-Throughput FIFO Mode** (`DeduplicationScope = messageGroup`, `FifoThroughputLimit = perMessageGroupId`): Per-region quota onujayi **up to 70,000+ msg/s** (with batching) across multiple message groups — tobe single `MessageGroupId` ekhono strictly serialized!
   - **In-flight limit:** Maximum **20,000** in-flight messages per FIFO queue.
   - **Payload Limit:** Standard ar FIFO duitatei max message size **256 KB** (256 KB er boro payload hole S3 te upload kore SQS e S3 pointer pathano hoy — AWS Extended Client Library pattern, details in [Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3)).

### 3.7 SQS Visibility Timeout & Long Polling

SQS e broker consumer er TCP connection dhore rakhe na (HTTP stateless API). Tai worker crash korle SQS bujhbe ki bhabe? Ei problem solve kore **Visibility Timeout**.

1. **How the Lease Works:** Worker jokhon `ReceiveMessage` call kore, SQS message ta delete kore na. Borong message ta **In-Flight** state e niye jay ar ekta timer start kore (default **30 seconds**, configurable **0 seconds to 12 hours**). Ei somoy onno kono worker `ReceiveMessage` korle oi message ta dekhbe na.
2. **Completion vs Failure:**
   - Processing shesh hole worker `DeleteMessage(ReceiptHandle)` pathay — message permanently deleted.
   - Worker crash korle ba network drop hole `DeleteMessage` ashe na. Visibility Timeout expire howar shathe shathe message abar visible hoye jay ar onno healthy worker sheta receive kore.
3. **Heartbeat Extension (`ChangeMessageVisibility`):** Dhorun video thumbnail generation majhe majhe 10s lage, abar boro file e 3 minute lage. Visibility Timeout 10 minute set korle worker crash korle 10 minute wait korte hobe recovery er jonno! Smart solution holo: base Visibility Timeout kom rakha (e.g., `30s`), ar worker background e ekta timer diye protita 15s por por `ChangeMessageVisibility(VisibilityTimeout: 30)` call kore lease renew kora. Worker crash korlei heartbeat bondho hoy, ar max 30s er moddhe onno worker job ta pickup kore.
4. **Long Polling vs Short Polling:**
   - **Short Polling (`WaitTimeSeconds = 0`):** SQS randomly subset of servers query kore instant response dey — queue te kom message thakle empty response ashbe, API cost barbe, ar false empty read hobe.
   - **Long Polling (`WaitTimeSeconds = 20`):** SQS connection 20 second open rakhe; message ashlei immediately return kore, na ashle 20s por empty return kore. Empty receives 95%+ komay, AWS bill komay, ar latency improve kore. Production e **always** `WaitTimeSeconds = 20` set korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 RabbitMQ Quorum Queue Producer & Consumer with DLX, Confirms, and Prefetch (TypeScript)

Nicher Node.js 20+ TypeScript code e amra production-grade RabbitMQ topology setup korchi: ekta Topic Exchange, ekta Raft-backed Quorum Queue (`x-queue-type: 'quorum'`) jar built-in `x-delivery-limit: 3` ache, ekta Dead-Letter Exchange + DLQ, Publisher Confirms, ar controlled `prefetch = 20` shoho manual `ack`/`nack`.

```ts
import amqp, { ConfirmChannel, ConsumeMessage } from "amqplib";

const RABBIT_URL = process.env.RABBITMQ_URL ?? "amqp://guest:guest@localhost:5672";
const MAIN_EXCHANGE = "orders.events";
const DLX_EXCHANGE = "orders.dlx";
const INVOICE_QUEUE = "billing.invoice.v1";
const INVOICE_DLQ = "billing.invoice.dlq";
const PREFETCH_COUNT = 20;
const MAX_DELIVERY_ATTEMPTS = 3;

interface OrderPaidEvent {
  orderId: string;
  userId: string;
  amountCents: number;
  currency: string;
}

/**
 * Declares idempotent AMQP topology using Quorum Queues for durability
 * and an explicit DLX/DLQ pair for poison-pill isolation.
 */
async function setupTopology(channel: ConfirmChannel): Promise<void> {
  await channel.assertExchange(MAIN_EXCHANGE, "topic", { durable: true });
  await channel.assertExchange(DLX_EXCHANGE, "direct", { durable: true });

  // Dead-letter queue where exhausted or rejected messages land for triage
  await channel.assertQueue(INVOICE_DLQ, {
    durable: true,
    arguments: { "x-queue-type": "quorum" },
  });
  await channel.bindQueue(INVOICE_DLQ, DLX_EXCHANGE, "invoice.failed");

  // Main Quorum Queue with native delivery-limit before dead-lettering
  await channel.assertQueue(INVOICE_QUEUE, {
    durable: true,
    arguments: {
      "x-queue-type": "quorum",
      "x-dead-letter-exchange": DLX_EXCHANGE,
      "x-dead-letter-routing-key": "invoice.failed",
      "x-delivery-limit": MAX_DELIVERY_ATTEMPTS,
    },
  });
  await channel.bindQueue(INVOICE_QUEUE, MAIN_EXCHANGE, "order.paid.*");
}

/**
 * Publishes a persistent message and awaits broker fsync quorum confirmation.
 */
async function publishOrderPaid(
  channel: ConfirmChannel,
  region: string,
  payload: OrderPaidEvent
): Promise<void> {
  const routingKey = `order.paid.${region}`;
  const body = Buffer.from(JSON.stringify(payload), "utf-8");

  await new Promise<void>((resolve, reject) => {
    channel.publish(
      MAIN_EXCHANGE,
      routingKey,
      body,
      {
        persistent: true, // Delivery mode 2: persist to disk
        contentType: "application/json",
        messageId: payload.orderId, // Used downstream for idempotency
        timestamp: Date.now(),
      },
      (err) => (err ? reject(err) : resolve())
    );
  });
}

async function processInvoice(event: OrderPaidEvent): Promise<void> {
  if (!event.orderId || event.amountCents <= 0) {
    throw new Error("INVALID_PAYLOAD");
  }
  // Idempotent invoice generation and email dispatch goes here
}

async function startWorker(): Promise<void> {
  const conn = await amqp.connect(RABBIT_URL, { heartbeat: 30 });
  const channel = await conn.createConfirmChannel();

  await setupTopology(channel);

  // Critical: cap unacked messages per consumer to prevent OOM and hot workers
  await channel.prefetch(PREFETCH_COUNT);

  await channel.consume(
    INVOICE_QUEUE,
    async (msg: ConsumeMessage | null) => {
      if (!msg) return;
      try {
        const event = JSON.parse(msg.content.toString("utf-8")) as OrderPaidEvent;
        await processInvoice(event);
        channel.ack(msg);
      } catch (err) {
        const isPermanent = err instanceof SyntaxError || (err as Error).message === "INVALID_PAYLOAD";
        // Permanent errors skip retries and go straight to DLX (requeue=false).
        // Transient errors requeue until x-delivery-limit moves them to DLX.
        channel.nack(msg, false, !isPermanent);
      }
    },
    { noAck: false }
  );
}
```

**Keno eta production-ready:**
- `createConfirmChannel()` + callback guarantee kore je message Raft majority node e write na howa porjonto producer success return korbe na.
- Permanent error (`SyntaxError`, invalid payload) e `requeue: false` diye direct DLQ te pathano hoyeche jate retry budget waste na hoy; transient network/DB error e `requeue: true` kore `x-delivery-limit: 3` er opor rely kora hoyeche.
- `channel.prefetch(20)` worker er memory footprint bounded rakhe.

### 4.2 AWS SQS FIFO Consumer with Long Polling & Visibility Heartbeat (TypeScript)

Ei example e dekha jacche ki bhabe ekta SQS worker `WaitTimeSeconds: 20` diye long-poll kore, ar processing jodi 30s er beshi shomoy ney tahole background heartbeat interval `ChangeMessageVisibilityCommand` pathiye lease extend kore — jate duplicate processing na hoy.

```ts
import {
  SQSClient,
  ReceiveMessageCommand,
  DeleteMessageCommand,
  ChangeMessageVisibilityCommand,
  Message,
} from "@aws-sdk/client-sqs";

const QUEUE_URL = process.env.SQS_FIFO_QUEUE_URL!;
const VISIBILITY_TIMEOUT_SEC = 30;
const HEARTBEAT_INTERVAL_MS = 15_000; // Renew at 50% of visibility timeout
const LONG_POLL_WAIT_SEC = 20;
const MAX_BATCH_SIZE = 10;

const sqs = new SQSClient({ region: process.env.AWS_REGION ?? "ap-southeast-1" });

/**
 * Runs a handler while periodically extending the SQS visibility timeout
 * so long-running jobs are never redelivered prematurely to another worker.
 */
async function executeWithVisibilityHeartbeat(
  receiptHandle: string,
  work: () => Promise<void>
): Promise<void> {
  let active = true;
  const timer = setInterval(async () => {
    if (!active) return;
    try {
      await sqs.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: QUEUE_URL,
          ReceiptHandle: receiptHandle,
          VisibilityTimeout: VISIBILITY_TIMEOUT_SEC,
        })
      );
    } catch (err) {
      // Log and let outer timeout/retry handle if receipt handle expired
      console.error("Failed to extend visibility timeout:", err);
    }
  }, HEARTBEAT_INTERVAL_MS);

  try {
    await work();
  } finally {
    active = false;
    clearInterval(timer);
  }
}

async function handleMessage(msg: Message): Promise<void> {
  if (!msg.ReceiptHandle || !msg.Body) return;

  await executeWithVisibilityHeartbeat(msg.ReceiptHandle, async () => {
    const payload = JSON.parse(msg.Body!) as { orderId: string };
    // Perform idempotent business work (DB upsert using orderId as key)
    console.log(`Processing order=${payload.orderId} msgId=${msg.MessageId}`);
  });

  // Delete only after durable side-effects have committed
  await sqs.send(
    new DeleteMessageCommand({
      QueueUrl: QUEUE_URL,
      ReceiptHandle: msg.ReceiptHandle,
    })
  );
}

export async function pollLoop(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const response = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: QUEUE_URL,
        MaxNumberOfMessages: MAX_BATCH_SIZE,
        WaitTimeSeconds: LONG_POLL_WAIT_SEC,
        VisibilityTimeout: VISIBILITY_TIMEOUT_SEC,
        MessageSystemAttributeNames: ["ApproximateReceiveCount", "MessageGroupId"],
      }),
      { abortSignal: signal }
    );

    const messages = response.Messages ?? [];
    // Process distinct MessageGroupIds concurrently; handle errors per message
    await Promise.allSettled(
      messages.map(async (msg) => {
        try {
          await handleMessage(msg);
        } catch (err) {
          console.error(`Message ${msg.MessageId} failed, will retry after timeout`, err);
        }
      })
    );
  }
}
```

**Key Detail:** `Promise.allSettled` use koray batch er 10 ta message er moddhe 1 ta fail korleo baki 9 ta message safely processed o deleted hoy; failed message ta delete na howay visibility timeout por retry hobe ar `maxReceiveCount` cross korle DLQ te jabe.

### 4.3 Production SQS FIFO + High-Throughput Mode + DLQ (Terraform HCL)

Infrastructure-as-Code diye AWS SQS FIFO queue ar tar DLQ, KMS encryption, ar High-Throughput FIFO mode configure korar real Terraform template:

```hcl
resource "aws_sqs_queue" "payments_dlq" {
  name                        = "payments-settlement-dlq.fifo"
  fifo_queue                  = true
  message_retention_seconds   = 1209600 # 14 days retention for incident triage
  kms_master_key_id           = "alias/aws/sqs"
  kms_data_key_reuse_period_seconds = 300
}

resource "aws_sqs_queue" "payments_main" {
  name                        = "payments-settlement.fifo"
  fifo_queue                  = true
  content_based_deduplication = false # Prefer explicit idempotency keys as MessageDeduplicationId

  # Enable High-Throughput FIFO (per-group partitioning instead of queue-wide lock)
  deduplication_scope         = "messageGroup"
  fifo_throughput_limit       = "perMessageGroupId"

  visibility_timeout_seconds  = 30
  receive_wait_time_seconds   = 20      # Enforce Long Polling at queue level
  message_retention_seconds   = 345600  # 4 days

  kms_master_key_id           = "alias/aws/sqs"
  kms_data_key_reuse_period_seconds = 300

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.payments_dlq.arn
    maxReceiveCount     = 5
  })
}

# Restrict redrive permissions so only the main queue can route into this DLQ
resource "aws_sqs_queue_redrive_allow_policy" "payments_dlq_allow" {
  queue_url = aws_sqs_queue.payments_dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.payments_main.arn]
  })
}
```

**Keno ei settings gulo crucial:**
- `deduplication_scope = "messageGroup"` ar `fifo_throughput_limit = "perMessageGroupId"` chara FIFO queue 300 API calls/sec e cap hoye thake. Ei duita enable korle scale 100x+ bare.
- `message_retention_seconds = 1209600` (14 days) DLQ te set kora hoyeche jate weekend incident holeo Monday te team replay korar age message expire na hoy.

## 5. System Designer's Trade-offs

System design interview ar real architecture review te shobcheye common question: **"RabbitMQ nibo, AWS SQS nibo, naki Kafka nibo?"** Niche 4 ta option er direct engineering comparison deya holo (Kafka er full internals dekhun [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) e):

| Dimension | RabbitMQ (Quorum Queues) | AWS SQS Standard | AWS SQS FIFO | Apache Kafka (Log) |
|---|---|---|---|---|
| **Delivery Model** | Push (AMQP persistent TCP) | Pull (HTTP long polling) | Pull (HTTP long polling) | Pull (consumer offset) |
| **Routing Power** | Rich (Direct, Topic, Fanout, Headers) | None (pair with AWS SNS for fan-out) | None (pair with SNS FIFO) | Topic + Partition key only |
| **Ordering Guarantee** | FIFO per queue (single consumer / single active consumer) | Best-effort (out-of-order possible) | Strict FIFO per `MessageGroupId` | Strict FIFO per partition |
| **Message Retention** | Deleted immediately on ACK | Deleted immediately on Delete (max 14d unread) | Deleted immediately on Delete (max 14d unread) | Retained by time/size (replayable!) |
| **Typical Throughput** | 20k–100k msg/s per cluster | Virtually unlimited TPS | 300 TPS default; 70k+ msg/s High-Throughput | 100k–1M+ msg/s per cluster |
| **End-to-End Latency** | Ultra-low (1–5 ms p99) | Moderate (15–50 ms p99) | Moderate (20–60 ms p99) | Low (5–20 ms p99) |
| **Ops & Scaling Overhead** | High (cluster, Erlang VM, disk alarms, upgrades) | Zero (fully serverless, pay-per-request) | Zero (fully serverless) | High (brokers, KRaft, partition rebalancing) |
| **Max Message Size** | Practical limit ~1–16 MB (hard cap 128 MB) | 256 KB (use S3 claim-check above) | 256 KB (use S3 claim-check above) | 1 MB default (configurable) |

### When to Use

- **Use RabbitMQ** jokhon apnar complex routing rules dorkar (topic wildcards, multi-tenant fan-out), sub-5ms low latency dorkar, on-premise / cloud-agnostic deployment lagbe, ba competing worker pools er jonno per-message `ack`/`nack` ar granular `prefetch` control chai.
- **Use AWS SQS Standard** jokhon apni AWS e achen, zero ops overhead chan, unpredictable burst traffic (0 to 50,000 msg/s) handle korte chan, ar consumers already idempotent (order matter kore na).
- **Use AWS SQS FIFO** jokhon serverless simplicity chan PLUS per-entity strict ordering dorkar (jemon per-account ledger updates ba per-order state transitions) ar 5-minute deduplication window helpful.

### When NOT to Use

- **Avoid RabbitMQ & SQS** jokhon apnar **event replay** dorkar (e.g., notun analytics microservice deploy kore last 30 diner shob event abar read kora), massive multi-consumer event streaming (100k+ msg/s sustained), ba stateful stream joins/windowing korte chan. Shekhane RabbitMQ/SQS destructive read kore (ack holei message gone) — shei case e [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) ar [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture) use korun.
- **Avoid RabbitMQ** jokhon choto team er dedicated SRE/DevOps nei ar AWS native stack use korchen — Erlang memory watermark ar cluster partition debug korar cheye managed SQS + SNS onek beshi pragmatic.
- **Avoid SQS FIFO** jokhon apnar shob message ekta single global order e lagbe >3,000 msg/s e — single `MessageGroupId` vertical bottleneck toiri korbe.

### Pros

- **RabbitMQ:** Expressive AMQP routing (no extra SNS glue needed), ultra-low latency over persistent TCP, native Raft durability via Quorum Queues, per-queue `x-delivery-limit`, and rich management UI/Prometheus metrics.
- **AWS SQS:** Zero server patching or capacity planning, automatic multi-AZ replication, seamless Lambda Event Source Mapping & Auto Scaling integration, native DLQ redrive UI/API, and pay-as-you-go pricing (\$0.40 per million requests for Standard).

### Cons

- **RabbitMQ:** Operational burden (memory/disk alarms, Erlang GC spikes, cluster upgrades), queue backlog memory pressure if consumers stall for hours, and no native replay after ACK.
- **AWS SQS:** No built-in routing/fan-out (requires SNS + SQS fan-out pattern), 256 KB payload ceiling, 15-minute max native delay, higher p99 latency than persistent TCP brokers, and AWS vendor lock-in.

### Alternatives

- **AWS SNS + SQS Fan-Out:** RabbitMQ Topic/Fanout Exchange er cloud-native equivalent — SNS topic e publish koren, filter policy diye multiple SQS queue te fan-out hoy.
- **Apache Kafka / Redpanda / AWS Kinesis:** Durable, replayable distributed commit log — high-throughput streaming ar multiple independent consumer groups er jonno.
- **NATS JetStream:** Lightweight Go-based broker, ultra-low latency ar simpler ops than RabbitMQ for cloud-native microservices.
- **Redis Streams / BullMQ:** Low-latency lightweight job queues jodi already Redis cluster run korchen ar strict financial durability critical na hoy ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Unbounded RabbitMQ Prefetch Causing Worker OOM & Starvation

- **Symptom:** Traffic spike e 10 ta worker er moddhe 1–2 ta worker pod OOMKilled hoy, baki 8 ta pod 5% CPU te idle boshe thake, ar queue depth komte chay na.
- **Root Cause:** AMQP consumer e `channel.prefetch(N)` set kora hoyni (default `0` = infinite). RabbitMQ notun connect howa prothom worker ke 50,000 message ekshathe TCP buffer ar Node/JVM heap e push kore diyeche.
- **Fix:** Always explicit `channel.prefetch(N)` set korun (I/O tasks e 20–50, heavy CPU tasks e 1–5). Per-channel (`global: false`) prefetch use korun jate protita consumer fair share pay.

### Pitfall 2: SQS Visibility Timeout Shorter Than Actual Processing Time (Duplicate Storm)

- **Symptom:** Database e duplicate charge ba duplicate email jacche, ar SQS CloudWatch metric `ApproximateNumberOfMessagesNotVisible` ar `NumberOfMessagesReceived` abnormal bhabe spike korche even when producer rate steady.
- **Root Cause:** Queue er `VisibilityTimeout` 30s set kora chilo, kintu external payment API slow hoye p99 processing time 45s hoye geche. 30s por SQS bhebheche worker crash koreche, tai message arek worker ke redeliver kore diyeche — ekhon 2 ta worker ekshathe same order process korche, ar prothom worker 45s por `DeleteMessage` call korle `ReceiptHandleIsInvalid` ba wrong delivery delete hoy.
- **Fix:** Base `VisibilityTimeout` ke p99 processing time er at least 2x–3x rakhun, long-running jobs e `ChangeMessageVisibility` heartbeat pattern use korun, ar downstream handler ke strictly idempotent banan ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).

### Pitfall 3: Poison Pill Infinite Requeue Loop Without DLQ

- **Symptom:** Queue depth flat (e.g., 10 messages stuck), worker CPU 100%, log storage gigabytes of identical stack traces e bhore jacche, ar healthy new messages delay hocche.
- **Root Cause:** Consumer exception catch kore blind `channel.nack(msg, false, true)` (`requeue: true`) korche ar queue te kono `x-delivery-limit` ba DLQ nei. Same broken JSON message millisecond er moddhe 500 bar redeliver hoye worker loop jam kore dicche.
- **Fix:** RabbitMQ Quorum Queue te `x-delivery-limit` (e.g., 3–5) + `x-dead-letter-exchange` mandatory korun; permanent validation error e `requeue: false` pathan. SQS e always `RedrivePolicy` (`maxReceiveCount: 3–5`) + DLQ depth CloudWatch alarm (`ApproximateNumberOfMessagesVisible > 0`) configure korun.

### Pitfall 4: RabbitMQ Memory/Disk High Watermark Blocking All Publishers

- **Symptom:** Order API sudden hang hoye timeout (504 Gateway Timeout) dicche; RabbitMQ CPU low kintu kono new message publish hocche na.
- **Root Cause:** Consumer 2 ghonta down thakay queue depth 5 million e pouchheche, RabbitMQ disk free space alarm (default `< 50 MB`) ba memory high watermark (default 40% RAM) trigger hoyeche. RabbitMQ data corruption thekate **shob publishing connection flow-control (TCP backpressure) diye freeze** kore dey.
- **Fix:** Production e `disk_free_limit.relative = 1.5` (RAM er 1.5x free disk) set korun, Quorum Queues use korun (disk-backed, predictable RAM footprint), `x-max-length` + `overflow: reject-publish` ba DLX diye runaway queue cap korun, ar queue depth + memory alarm e PagerDuty alert lagan.

### Pitfall 5: SQS FIFO Head-of-Line Blocking on Coarse `MessageGroupId`

- **Symptom:** High-Throughput FIFO mode enabled thaka sotteo worker fleet 90% idle, ar queue age (latency) 10 minute e pouchheche.
- **Root Cause:** Engineer shob order er jonno static `MessageGroupId = "orders"` diye diyechen! SQS FIFO ekta `MessageGroupId` theke ekshathe maximum ekta in-flight batch (10 messages) release kore; ekta slow ba failed message oi puro group ke block kore rakhe.
- **Fix:** High-cardinality entity key ke `MessageGroupId` banan (e.g., `customerId` ba `orderId`) jate hazar hazar independent group parallel e scale korte pare, ar failed message shudhu tar nijer entity ke affect kore — puro system ke na.

### 1-Minute Cheat Sheet

- **AMQP Core Flow:** Producer → **Exchange** (routing brain) → **Binding** (rule) → **Queue** (durable buffer) → Consumer. Producer never talks directly to a queue.
- **4 RabbitMQ Exchanges:** `direct` (exact match), `topic` (`*` = 1 word, `#` = 0+ words), `fanout` (broadcast), `headers` (attribute match).
- **RabbitMQ Durability Standard:** Always use **Quorum Queues** (Raft-replicated), `persistent: true`, **Publisher Confirms**, and **manual ACK** (`noAck: false`).
- **Prefetch Rule:** Never leave RabbitMQ `prefetch = 0` (unlimited) in production — tune `1–5` for heavy CPU jobs and `20–100` for fast I/O jobs.
- **DLQ Is Mandatory:** Configure RabbitMQ `x-dead-letter-exchange` + `x-delivery-limit`, or SQS `RedrivePolicy` (`maxReceiveCount: 3–5`) + alert on DLQ depth > 0.
- **Delayed Jobs Trap:** Avoid per-message TTL in RabbitMQ (causes head-of-line blocking); use fixed-TTL wait queues (`10s`, `60s`, `300s`). SQS native `DelaySeconds` maxes out at **15 minutes (900s)**.
- **SQS Standard vs FIFO:** Standard = unlimited TPS, best-effort order, at-least-once, 120k in-flight. FIFO = strict order per `MessageGroupId`, 5-min dedup window, 20k in-flight, enable **High-Throughput FIFO** for scale.
- **SQS Visibility Timeout:** Lease (default 30s, max 12h) that hides an in-flight message. Extend via `ChangeMessageVisibility` heartbeats for variable-duration jobs; never set it blindly short.
- **Always Long Poll SQS:** Set `WaitTimeSeconds = 20` on SQS queues/consumers to eliminate empty polls, cut AWS costs, and reduce delivery latency.
- **Queue vs Log:** Both RabbitMQ and SQS delete messages on ACK/Delete (destructive read). If you need multi-consumer replay or event streaming, switch to Kafka.
