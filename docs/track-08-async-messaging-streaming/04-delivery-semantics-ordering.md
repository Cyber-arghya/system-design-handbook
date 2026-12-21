---
title: "Delivery Semantics & Ordering"
description: "Master at-most-once, at-least-once, effectively-exactly-once processing, idempotent consumers, partition ordering, poison messages, retry topics, and DLQs."
---

# Delivery Semantics & Ordering

> Distributed messaging e kono message kokhono duibar ashbe, kokhono out-of-order ashbe, abar kokhono ekta corrupted payload pura consumer ke crash korabe — ei module e amra shikhbo kivabe data loss, double-charge, ar Head-of-Line blocking chara bulletproof async pipeline build korte hoy.

**Prerequisites:** [Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals) · [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) · [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekjon user 2,500 BDT diye ekta order place korlo. Payment service Stripe ba bKash theke success peye `order.paid` event publish korlo apnar message broker e. Ebar consumer service oi event consume kore user er wallet theke balance katar por broker ke `ACK` pathanor thik 2 millisecond age pod ta OOMKilled hoye crash korlo. Broker `ACK` pay ni — tai 30 second por broker oi same `order.paid` event abar arekta consumer instance ke deliver korlo. Result? User er account theke 2,500 BDT duibar kete gelo!

Ebar ulto scenario ta bhabun. Ekta order er duita event ber holo: prothome `OrderCreated` (status: `PENDING`), 40 millisecond por `OrderCancelled` (status: `CANCELLED`). Kintu consumer pool e 4 ta worker concurrent bhabe message process korchilo. Worker B `OrderCancelled` age finish kore database e `CANCELLED` likhlo, tarpor Worker A slow network er karone `OrderCreated` finish kore status overwrite kore `PENDING` baniye dilo. Cancelled order abar dispatch hoye gelo!

Real-life analogy diye bujhi: apni ekjon courier ke urgent cash envelope pathalen. Network unreliable — courier rastay phone off hoye jete pare. Apni jodi confirmation call na peye abar arekta courier pathan, receiver duibar taka peye jete pare (duplicate delivery). Ar apni jodi kono din-i second courier na pathan, prothom courier haraye gele taka ar kokhono pouchabe na (message loss). Ar jodi dui alada courier ke "Prothome account khulun" ar "Tarpor account close korun" duita chithi den, second courier shortcut niye age pouchale pura state corrupt hoye jabe (out-of-order execution).

Ekhane ekta fundamental distributed systems truth ache: **unreliable network er upor pure "exactly-once delivery" mathematically impossible** (Two Generals' Problem er direct corollary). Broker kokhonoi 100 percent confirm korte parbe na je consumer process koreche kintu `ACK` packet ta network e drop hoyeche, naki consumer process korar agei crash hoyeche. Tai real-world production systems — jemon Stripe payment ledger, Uber trip state machine, LinkedIn activity feed, ba Shopify webhook pipeline — "exactly-once delivery" er pichone na chhute **at-least-once delivery + idempotent consumer** diye **effectively-exactly-once processing** achieve kore, ar global ordering er bodole **per-entity (per-key) ordering** enforce kore.

Ei guarantee gulo thikmoto design na korle ja ja break kore:
- **Financial & inventory corruption:** Double-charging, duplicate refunds, negative stock count.
- **Phantom state transitions:** Out-of-order events (`Paid` before `Created`, `Updated` after `Deleted`) database ke invalid state e feliye dey.
- **Consumer starvation (Head-of-Line blocking):** Ekta malformed "poison message" bar bar crash kore retry loop toiri kore, jar fole oi partition er pichoner 500,000 valid message atke thake ar consumer lag hours porjonto bere jay.

## 2. Architecture & Visual Diagram

Production-grade messaging pipeline e delivery semantics, key-based ordering, idempotency, ar failure isolation eksathe kivabe kaj kore ta niche diagram e dekhano holo.

```mermaid
flowchart LR
    P["Producer (Key = order_id)"] -->|"Hash(key) mod N"| K["Broker Partition P0..P7"]
    K -->|"Ordered Poll"| C["Stateless Consumer Worker"]
    C -->|"1. Begin ACID Tx"| DB["PostgreSQL (Domain + Dedup Table)"]
    DB -->|"Duplicate event_id"| SKIP["Skip & Commit Offset"]
    DB -->|"New event_id + Valid Version"| OK["Commit Tx & Commit Offset"]
    C -->|"Transient Error (503 / Timeout)"| R1["Retry Topic (10s Delay)"]
    R1 -->|"Still Failing"| R2["Retry Topic (60s Delay)"]
    R2 -->|"Max Retries Exceeded"| DLQ["Dead Letter Queue (DLQ)"]
    C -->|"Poison / Schema Error"| DLQ
    DLQ -->|"Alert + Fix + Triage"| REP["Replay Tool"]
    REP -->|"Re-inject with Original Key"| K
```

Ei architecture tar flow ta step by step dekhi:
1. **Partition Routing:** Producer protita message e ekta deterministic partition key (jemon `order_id` ba `user_id`) attach kore. Broker `hash(key) mod N` compute kore same entity er shob event ek-i partition e append kore, jar fole same key er ordering preserve hoy.
2. **Atomic Idempotent Processing:** Consumer message read kore ekta single database transaction e duita kaj eksathe kore — `processed_events` dedup table e `event_id` insert kore ebong main domain table update kore. `event_id` agei thakle unique constraint conflict dhore consumer message ta safely skip kore ar offset commit kore.
3. **Failure Classification & Isolation:** Transient error (downstream timeout, HTTP 503, DB deadlock) hole consumer message ta non-blocking Retry Topic chain (`10s` -> `60s`) e pathiye main partition er offset commit kore dey, jate pichoner healthy messages atke na thake. Ar permanent/poison error (invalid JSON, schema mismatch, business invariant violation) hole retry waste na kore direct **Dead Letter Queue (DLQ)** e pathay.
4. **Controlled Replay:** On-call engineer DLQ alert peye bug fix korar por Replay Tool diye fixed messages gulo original partition key shoho main topic e re-inject kore.

## 3. Deep Dive & Working Mechanism

### 3.1 The Three Delivery Semantics Under the Hood

Message delivery semantics holo producer, broker, ar consumer er moddhe ekta end-to-end contract. Shudhu broker er config change korle ei guarantee ashe na — duipashe (produce + consume) coordination lagbe.

#### 1. At-Most-Once Delivery ("Fire and Forget")
Message **0 bar ba 1 bar** deliver hobe — kokhono duplicate hobe na, kintu message harano possible.
- **Producer side:** Kafka te `acks=0` set korle producer TCP socket e bytes write korei success dhore ney; broker crash hole ba packet drop hole message silently lost hoy.
- **Consumer side:** Consumer message receive korar sathe sathe (business logic run korar agei) offset commit kore ba RabbitMQ te `auto_ack=true` chalay. Processing er majhkhan e consumer crash korle broker bhabe message done hoye geche — ar retry kore na.
- **Real numbers:** Throughput highest (single Kafka broker easily 100k–300k msg/sec push korte pare minimal latency `1–3 ms` p99 e), kintu crash window te 0.01 percent theke 1 percent porjonto event loss hote pare.
- **Best fit:** High-volume telemetry, clickstream metrics, IoT sensor pings (ekta temperature reading 5 second por abar ashbei), real-time ad impressions jekhane ek-adhta miss hole business impact negligible.

#### 2. At-Least-Once Delivery (The Industry Default)
Message **1 bar ba tar beshi bar** deliver hobe — message loss hobe na, kintu duplicate delivery inevitable.
- **Producer side:** Kafka te `acks=all` (ba `-1`) ar `min.insync.replicas=2` (3-replica cluster e) use korle broker leader + ISR followers disk e append na kora porjonto ACK dey na. Producer timeout hole retry kore. Jodi leader write kore ACK pathanor age network cut hoy, producer retry kore same message duibar append korte pare (jodi producer idempotence off thake).
- **Consumer side:** Consumer age business logic execute kore, DB commit kore, **tarpor** manual offset commit (Kafka) ba `basicAck` (RabbitMQ) ba `DeleteMessage` (SQS) call kore. Business logic commit howar por ar `ACK` broker e pouchonor age crash hole — ba SQS visibility timeout (default 30s) expire hoye gele — broker message ta redeliver kore.
- **Real numbers:** Production systems er 90 percent+ at-least-once e chole. Latency ektu bare (`5–15 ms` p99 `acks=all` er karone), kintu durability guarantee rock-solid.

#### 3. Effectively-Exactly-Once Processing
Network e exact-once delivery impossible holeo, **side-effect** (database state, ledger entry, external call) exact-once kora possible. Formula ta khub simple:

```text
Effectively-Exactly-Once = At-Least-Once Delivery + Idempotent Consumer (Atomic Dedup)
```

Duita alada layer ache jeta onek engineer guliyefelen:
- **Broker-internal EOS (Kafka Transactions):** Kafka te `enable.idempotence=true` (Kafka 3.0+ e default) producer ke ekta `ProducerId (PID)` ar per-partition monotonic `SequenceNumber` dey. Broker duplicate sequence number dekhle discard kore — tai producer-to-broker duplicate bondho hoy. Tar sathe Kafka Transactional API (`transactional.id` + consumer `isolation.level=read_committed`) use korle **Kafka-to-Kafka** stream processing (read topic A -> transform -> write topic B + commit offset atomically) truly atomic hoy.
- **End-to-end EOS with External Databases:** Jodi apnar consumer Kafka theke pore PostgreSQL, Redis, ba Stripe API te write kore, tahole **Kafka Transactions ekla apnake bachate parbe na**! Karon Kafka ar PostgreSQL er moddhe distributed two-phase commit (2PC) nei. Ekhane apnake consumer side e **Inbox / Dedup Table** pattern chalate hobe (same PostgreSQL ACID transaction e business mutation + dedup row insert). Ar producer side e DB write + event publish atomic korte hole [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) use korte hoy.

```mermaid
sequenceDiagram
    participant P as Producer
    participant B as Broker (Kafka)
    participant C as Consumer
    participant DB as PostgreSQL

    P->>B: Produce(event_id=evt_99, key=ord_42)
    B-->>P: ACK (offset=501)
    B->>C: Deliver(event_id=evt_99, offset=501)
    C->>DB: BEGIN TX + INSERT dedup(evt_99) + UPDATE wallet
    DB-->>C: COMMIT OK
    Note over C,B: Consumer crashes BEFORE offset commit!
    B->>C: Re-deliver(event_id=evt_99, offset=501) to new worker
    C->>DB: BEGIN TX + INSERT dedup(evt_99) ON CONFLICT DO NOTHING
    DB-->>C: 0 rows affected (Duplicate detected)
    C->>DB: ROLLBACK (Skip wallet update)
    C->>B: Commit Offset 501
```

Ei sequence diagram ta dekhen: crash er por broker `offset=501` duibar deliver korlo (at-least-once), kintu PostgreSQL er `UNIQUE(event_id)` constraint second attempt e `0 rows affected` return koray wallet update skip holo. Final result: user exact ekbar-i charged holo!

### 3.2 Idempotent Consumers & Dedup Store Architecture

Consumer ke idempotent bananor 3 ta practical pattern ache:

1. **Natural Idempotency (State-based / Upsert):**
   Jodi operation ta inherently idempotent hoy — jemon `UPDATE users SET email = 'a@b.com' WHERE id = 42` ba `SET status = 'SHIPPED'` — tahole alada dedup table na lagleo chole (shudhu stale out-of-order overwrite guard lagbe, ja section 3.3 e dekhbo). Kintu `balance = balance - 2500` natural idempotent noy; duibar run korle 5,000 kata jabe!
2. **RDBMS Dedup / Inbox Table (Gold Standard for Financial & Core Domain):**
   Domain database (PostgreSQL) ei ekta `processed_events(event_id UUID PRIMARY KEY, processed_at TIMESTAMPTZ)` table rakhun. Same ACID transaction e (see [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)) prothome `INSERT INTO processed_events ... ON CONFLICT DO NOTHING` chalaben; jodi row insert hoy, kebol tokhon-i domain table update korben.
   - **Storage & Pruning math:** Daily 10 million events process korle, protita row ~64 bytes (UUID + timestamp + B-tree index overhead ~120 bytes total) = ~1.2 GB/day. 30 din retain korle ~36 GB. **Daily range partitioning** (`PARTITION BY RANGE (processed_at)`) korle 30 din purono partition `DROP TABLE` diye millisecond e free kora jay — expensive `DELETE` ar PostgreSQL autovacuum bloat avoid hoy.
3. **Redis Dedup Store (High-Throughput / Non-Transactional):**
   Jodi downstream database ACID transaction support na kore (jemon Elasticsearch, S3, ba external email API), tokhon [Redis](/track-07-caching/04-redis-deep-dive) e `SET dedup:evt_99 1 NX EX 86400` use kora jay.
   - **Critical caveat:** Redis check ar downstream call atomic noy! Jodi `SET NX` pass hoy, tarpor external email call fail hoy, ar key delete korte crash kore — tahole retry holeo Redis bolbe "already processed" ar email kokhono jabe na. Solution: 2-phase status (`PROCESSING` with short lease TTL 60s -> `DONE` with 7d TTL), athoba downstream API er nijoshho `Idempotency-Key` header (jemon Stripe supports 24h idempotency keys; detail er jonno dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
   - High-scale systems (100k+ events/sec) majhe majhe Redis/DB lookup komanor jonno fast in-memory [Bloom Filter](/track-09-distributed-systems/12-probabilistic-data-structures) first-tier pre-filter hishebe rakhe: Bloom filter "definitely not seen" bolle direct write, "maybe seen" bolle exact dedup table check.

### 3.3 Ordering Guarantees: Per-Partition / Per-Key vs Global

Onek junior engineer design interview te bole boshe, "Amader shob event globally ordered hote hobe." **Global strict ordering distributed system e scalability killer.** Keno? Global order enforce korte hole pura topic e shudhu **1 ta partition ar 1 ta consumer thread** rakhte hobe — throughput ekta single core/disk e cap hoye jabe (maybe 5k–20k msg/sec), horizontal scaling impossible.

Real systems e amader global order lage na — amader lage **causal / per-entity order**. Order `#101` er events (`Created` -> `Paid` -> `Shipped`) order e thaklei holo; Order `#101` ar Order `#205` er moddhe ke age process holo tate kichu jay ashe na.

#### How Per-Key Ordering Works Across Brokers
- **Apache Kafka:** Partition assignment formula `murmur2(key) % num_partitions`. Ekta partition at any time consumer group er **ekmatro consumer instance** e assign thake. Fole same `order_id` er shob message sequentially write hoy ebong sequentially read hoy.
  - **Producer gotcha:** Jodi `retries > 0` thake ar `enable.idempotence=false` hoy, ar `max.in.flight.requests.per.connection > 1` (default 5), tahole Batch 1 fail hoye retry hote hote Batch 2 broker e age append hoye order bhenge jete pare! **Fix:** `enable.idempotence=true` rakhun — tokhon Kafka `max.in.flight.requests.per.connection <= 5` er moddhei broker side e sequence number diye exact order preserve kore throughput na komiyei.
  - **Partition count expansion gotcha:** Jodi apni topic er partition 8 theke 16 e baran, `hash(key) % 16` notun partition e map korbe! Migration window te same `order_id` er purono event Partition 3 e ar notun event Partition 11 e giye parallel e process hoye order bhangte pare. Tai production e shuru thekei over-partition (e.g., 32 ba 64 partitions) kore rakha hoy, ba dual-topic drain strategy use kora hoy.
- **AWS SQS FIFO:** Standard SQS kono ordering dey na (best-effort). **SQS FIFO** e `MessageGroupId` (jemon `order_42`) diye per-key strict ordering pawa jay. SQS guarantee kore same `MessageGroupId` er second message kono consumer ke dewa hobe na jotokkhon na first message deleted hoy (visibility lock). Limit: standard FIFO throughput 300 msg/sec per API action (batching e 3,000 msg/sec), high-throughput FIFO mode e up to 70,000+ msg/sec across distinct `MessageGroupId`s.
- **RabbitMQ:** Classic single queue te multiple consumers thakle prefetch + concurrent processing er karone order bhenge jay. Ordering lagle **Single Active Consumer** (1 consumer per queue) + **Consistent Hash Exchange** (multiple sharded queues by routing key) pattern use korte hoy.

#### Defense-in-Depth: Monotonic Sequence Numbers / Versioning
Even with partition keys, ordering bhangte pare — jemon non-blocking retry topic use korle, ba partition rebalance/expansion hole, ba multi-producer clock skew thakle (see [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Tai critical domain tables e ekta **monotonic `entity_version`** (integer 1, 2, 3...) rakha best practice. Producer protita event e `version` pathabe. Consumer DB update korbe conditional clause diye:

```sql
UPDATE orders
SET status = $2, version = $3, updated_at = NOW()
WHERE order_id = $1 AND version < $3;
```

Jodi stale `OrderCreated (version=1)` pore ashe jokhon DB te already `OrderCancelled (version=2)` ache, `version < 1` false hobe ar stale event ta harmlessly ignore hobe!

### 3.4 Poison Messages, Retry Topics & Dead Letter Queues (DLQ)

Dhorun apnar consumer partition 4 theke message `offset=10042` porlo, jekhane ekta corrupt UTF-8 payload ba missing required field ache. Consumer JSON parse korte giye exception throw korlo, offset commit korlo na, ar restart hoye abar `offset=10042` porlo. Ekei bole **Poison Message (Poison Pill)**.

#### Blocking Retry vs Non-Blocking Retry Topics
1. **In-Memory / Blocking Retry (Partition Pause):**
   Consumer short transient error (jemon 100ms DB blip) er jonno exponential backoff with jitter diye 2–3 bar local retry kore (e.g., 200ms -> 500ms -> 1,500ms).
   - **Pro:** Strict partition ordering 100 percent intact thake.
   - **Con:** Downstream service 5 minute down thakle pura partition 5 minute frozen thakbe — consumer lag skyrocket korbe, ar Kafka `max.poll.interval.ms` (default 5 min) exceed korle consumer group rebalance storm shuru hobe!
2. **Non-Blocking Tiered Retry Topics (Uber / Confluent Pattern):**
   Local 2–3 fast retries fail korle consumer message ta **Retry Topic** e produce kore (`orders.retry.10s` -> `orders.retry.60s` -> `orders.retry.600s`) ar main topic er offset commit kore agay jay! Protita retry topic er dedicated consumer thake je message header e `x-retry-after` timestamp dekhe delay enforce kore (consumer partition `pause()` kore timer sesh hole `resume()` kore, thread sleep na kore heartbeat alive rekhe).
   - **Ordering Trade-off:** Retry topic use korle **per-key ordering temporarily break hote pare!** Karon `order_42` er `Event 1` retry topic e gelo, kintu `order_42` er `Event 2` main topic diye age process hoye jete pare. Jodi strict order mandatory hoy, tahole either (a) `entity_version` guard use korte hobe, (b) `Event 2` dekhe `order_42` currently retry te ache (Redis/DB pending-retry set) so `Event 2` keo retry topic e park korte hobe (Uber's **Consumer Proxy** pattern), athoba (c) SQS FIFO use korte hobe jekhane shudhu oi ekta `MessageGroupId` block hoy, onno 10,000 `MessageGroupId` smoothly chole!

#### Dead Letter Queue (DLQ) Design
Message jokhon permanent error dey (deserialization failure, `400 Bad Request`, schema validation error) athoba max retry budget (e.g., 5 attempts across 15 minutes) shesh hoy, tokhon setake **DLQ** (`orders.dlq`) e pathano hoy.
- **Metadata enrichment:** DLQ te shudhu raw payload dile debug kora impossible. Always header/envelope e attach korun: `original_topic`, `original_partition`, `original_offset`, `original_key`, `error_class`, `error_message`, `stack_trace_hash`, `retry_count`, `first_failed_at`, `consumer_version`.
- **Broker specifics:**
  - **AWS SQS:** Built-in `RedrivePolicy` (`maxReceiveCount: 5`, `deadLetterTargetArn`). 5 bar visibility timeout expire hole SQS automatically DLQ te move kore. AWS Console/API te built-in **DLQ Redrive** ache.
  - **RabbitMQ:** Queue arguments `x-dead-letter-exchange` + `x-dead-letter-routing-key`. Consumer `basicNack(requeue=false)` korle message DLX e jay; RabbitMQ `x-death` header e retry count track kore.
  - **Kafka:** Built-in DLQ nei — application framework (Spring Kafka `@RetryableTopic`, KafkaJS/Franz-go wrapper, Confluent Dead Letter Queue) e explicit DLQ producer likhte hoy.
- **DLQ is NOT a trash can:** DLQ te ekta message dhuklei metric (`dlq_messages_total`) increment hoye alert fire korte hobe (see [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)). Retention kompokkhe 14–30 din rakhun, ar ekta safe **Replay CLI / Admin Endpoint** thakte hobe jeta rate-limited bhabe (e.g., 200 msg/sec) DLQ theke original topic e re-publish kore — nile 500k DLQ message eksathe replay korle production DB DDoS hoye jabe!

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Atomic Idempotency & Out-of-Order Version Guard

Ei SQL schema ar transaction pattern ta dekhay kivabe ekta single ACID transaction e **deduplication** ar **out-of-order stale event protection** eksathe implement kora jay. `processed_events` table ke daily range-partitioned rakha hoyeche jate purono dedup rows `DROP TABLE` diye zero-bloat cleanup kora jay.

```sql
-- 1. Range-partitioned deduplication table (Inbox pattern)
-- Partitioned by immutable event_day (from event payload, NOT NOW()) so
-- retries hours or days later still hit the exact same (consumer_grp, event_id, event_day) key.
CREATE TABLE processed_events (
    event_id     UUID        NOT NULL,
    consumer_grp TEXT        NOT NULL,
    event_day    DATE        NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (consumer_grp, event_id, event_day)
) PARTITION BY RANGE (event_day);

-- Daily partition; in production, pg_partman auto-creates partitions 7 days ahead
-- and drops partitions older than 30 days via instant DROP TABLE (zero vacuum bloat).
CREATE TABLE processed_events_2026_12_21
    PARTITION OF processed_events
    FOR VALUES FROM ('2026-12-21') TO ('2026-12-22');

-- 2. Domain table with monotonic entity_version to reject stale out-of-order events
CREATE TABLE orders (
    order_id       UUID           PRIMARY KEY,
    customer_id    UUID           NOT NULL,
    status         TEXT           NOT NULL,
    amount_cents   BIGINT         NOT NULL CHECK (amount_cents >= 0),
    entity_version BIGINT         NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

-- 3. Atomic Effectively-Exactly-Once consumer handler (single ACID transaction)
-- Parameters: $1=consumer_grp, $2=event_id, $3=event_day (UTC date from event),
--             $4=order_id, $5=customer_id, $6=new_status, $7=amount_cents, $8=event_version
BEGIN;

WITH dedup AS (
    INSERT INTO processed_events (consumer_grp, event_id, event_day)
    VALUES ($1, $2, $3)
    ON CONFLICT (consumer_grp, event_id, event_day) DO NOTHING
    RETURNING event_id
)
INSERT INTO orders (order_id, customer_id, status, amount_cents, entity_version, updated_at)
SELECT $4, $5, $6, $7, $8, NOW()
FROM dedup
ON CONFLICT (order_id) DO UPDATE
SET status         = EXCLUDED.status,
    amount_cents   = EXCLUDED.amount_cents,
    entity_version = EXCLUDED.entity_version,
    updated_at     = NOW()
WHERE orders.entity_version < EXCLUDED.entity_version;

COMMIT;
```

Ekhane tinte subtle senior-level detail kaj korche:
1. `WITH dedup AS (...)` CTE ta jodi duplicate `event_id` dekhe, tahole `RETURNING event_id` khali return kore — jar fole `SELECT ... FROM dedup` zero rows produce kore ar domain `INSERT/UPDATE` ekebarei execute hoy na!
2. Partition key hishebe `NOW()` use na kore event payload er immutable `event_day` (UTC date) use kora hoyeche. Keno? PostgreSQL partitioned table e partition key PRIMARY KEY te thakte hoy — `NOW()` dile 30 second por retry hole notun timestamp create hoye conflict miss korto! Immutable `event_day` dile retry 3 din por ashleo exact same partition ar exact same PK te conflict dhore.
3. Jodi event notun hoy kintu out-of-order hoy (dhorun `event_version = 2` pore ashlo jokhon DB te `entity_version = 3` already saved), tahole `WHERE orders.entity_version < EXCLUDED.entity_version` stale overwrite ta block kore dey.

### 4.2 TypeScript Kafka Consumer: Idempotent Processing, Error Classification & Retry/DLQ Routing

Ei TypeScript (Node.js 20+) consumer worker ta real production pipeline er core loop dekhay: manual offset commit (`autoCommit: false`), PostgreSQL atomic dedup transaction, transient vs poison error classification, ar tiered Retry Topic + DLQ routing.

```ts
import { Kafka, EachMessagePayload, Producer } from 'kafkajs';
import { Pool } from 'pg';

const CONSUMER_GROUP = 'billing-order-projector-v1';
const MAIN_TOPIC = 'orders.events';
const RETRY_TOPICS = ['orders.events.retry.10s', 'orders.events.retry.60s', 'orders.events.retry.600s'] as const;
const DLQ_TOPIC = 'orders.events.dlq';
const DB_STATEMENT_TIMEOUT_MS = 3_000;

interface OrderEvent {
  eventId: string;
  occurredAt: string; // ISO-8601 UTC timestamp from producer
  orderId: string;
  customerId: string;
  status: 'CREATED' | 'PAID' | 'SHIPPED' | 'CANCELLED';
  amountCents: number;
  version: number;
}

class PoisonMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PoisonMessageError';
  }
}

function parseAndValidateEvent(raw: Buffer | null): OrderEvent {
  if (!raw || raw.length === 0) {
    throw new PoisonMessageError('Empty message payload');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new PoisonMessageError('Malformed JSON payload');
  }

  const evt = parsed as Partial<OrderEvent>;
  if (
    !evt.eventId ||
    !evt.occurredAt ||
    !evt.orderId ||
    typeof evt.version !== 'number' ||
    evt.version < 1
  ) {
    throw new PoisonMessageError('Missing required schema fields: eventId, occurredAt, orderId, or version');
  }
  return evt as OrderEvent;
}

async function applyEventAtomically(pool: Pool, evt: OrderEvent): Promise<'APPLIED' | 'DUPLICATE'> {
  const client = await pool.connect();
  const eventDay = evt.occurredAt.slice(0, 10); // Deterministic YYYY-MM-DD partition key
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${DB_STATEMENT_TIMEOUT_MS}`);

    // Atomic dedup insert inside the same transaction as domain state mutation
    const dedupRes = await client.query(
      `INSERT INTO processed_events (consumer_grp, event_id, event_day)
       VALUES ($1, $2, $3)
       ON CONFLICT (consumer_grp, event_id, event_day) DO NOTHING
       RETURNING event_id`,
      [CONSUMER_GROUP, evt.eventId, eventDay],
    );

    if (dedupRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return 'DUPLICATE';
    }

    // Apply domain update guarded by monotonic entity_version
    await client.query(
      `INSERT INTO orders (order_id, customer_id, status, amount_cents, entity_version, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (order_id) DO UPDATE
       SET status = EXCLUDED.status,
           amount_cents = EXCLUDED.amount_cents,
           entity_version = EXCLUDED.entity_version,
           updated_at = NOW()
       WHERE orders.entity_version < EXCLUDED.entity_version`,
      [evt.orderId, evt.customerId, evt.status, evt.amountCents, evt.version],
    );

    await client.query('COMMIT');
    return 'APPLIED';
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function routeFailedMessage(
  producer: Producer,
  payload: EachMessagePayload,
  err: unknown,
): Promise<void> {
  const { topic, partition, message } = payload;
  const currentRetry = Number(message.headers?.['x-retry-count']?.toString() ?? '0');
  const isPoison = err instanceof PoisonMessageError;
  const nextTopic = !isPoison && currentRetry < RETRY_TOPICS.length ? RETRY_TOPICS[currentRetry] : DLQ_TOPIC;

  // Preserve original key so ordering stays aligned on replay
  await producer.send({
    topic: nextTopic,
    acks: -1,
    messages: [
      {
        key: message.key,
        value: message.value,
        headers: {
          ...message.headers,
          'x-original-topic': message.headers?.['x-original-topic'] ?? topic,
          'x-original-partition': String(partition),
          'x-original-offset': message.offset,
          'x-retry-count': String(currentRetry + 1),
          'x-error-type': err instanceof Error ? err.name : 'UnknownError',
          'x-error-message': (err instanceof Error ? err.message : String(err)).slice(0, 500),
          'x-failed-at': new Date().toISOString(),
        },
      },
    ],
  });
}

export async function startOrderConsumer(kafka: Kafka, pool: Pool): Promise<void> {
  const producer = kafka.producer({ idempotent: true, maxInFlightRequests: 5 });
  const consumer = kafka.consumer({ groupId: CONSUMER_GROUP, sessionTimeout: 30_000 });

  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: MAIN_TOPIC, fromBeginning: false });

  await consumer.run({
    autoCommit: false,
    eachMessage: async (payload) => {
      const { topic, partition, message } = payload;
      try {
        const evt = parseAndValidateEvent(message.value);
        await applyEventAtomically(pool, evt);
      } catch (err) {
        // Poison or transient failure: durably route BEFORE committing main offset
        await routeFailedMessage(producer, payload, err);
      }

      // Commit next offset only AFTER DB commit OR durable retry/DLQ handoff
      await consumer.commitOffsets([
        { topic, partition, offset: (BigInt(message.offset) + 1n).toString() },
      ]);
    },
  });
}
```

Ei implementation tar koyekta subtle engineering detail kheyal korun:
- **`autoCommit: false` + explicit `offset + 1n` commit:** Offset commit shobshomoy **hoy DB transaction commit howar por, nahoy Retry/DLQ produce (`acks: -1`) succeed howar por** hoy. Majhkhan e pod crash korle message harabe na — at-least-once intact thakbe.
- **Poison vs Transient split:** `PoisonMessageError` (corrupt JSON, missing fields) retry topics e giye 3 bar fail korar kono mane nei — direct `DLQ_TOPIC` e giye main partition free kore dey.
- **`idempotent: true` on the retry producer:** Retry/DLQ producer e `idempotent: true` set koray broker retry teo duplicate retry message create hoy na.

### 4.3 Go 1.22+ Safe Rate-Limited DLQ Replay Tool

DLQ build kora shohoj, kintu production incident er por 100,000 DLQ message safely replay korar shomoy onnek team database down kore fele. Ei Go 1.22+ worker ta dekhay kivabe token-bucket rate limiting (`rate.NewLimiter`), dry-run mode, ar replay-loop guard (`x-replay-count`) diye safe DLQ redrive build korte hoy.

```go
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
	"golang.org/x/time/rate"
)

const (
	dlqTopic           = "orders.events.dlq"
	maxReplayAttempts  = 3
	replayRatePerSec   = 200 // Protect downstream DB from thundering herd
	replayBurst        = 25
	produceTimeout     = 5 * time.Second
)

type ReplayConfig struct {
	Brokers []string
	DryRun  bool
	Limit   int
}

func headerValue(headers []kgo.RecordHeader, key string) string {
	for _, h := range headers {
		if h.Key == key {
			return string(h.Value)
		}
	}
	return ""
}

func replayDLQ(ctx context.Context, cfg ReplayConfig, logger *slog.Logger) error {
	client, err := kgo.NewClient(
		kgo.SeedBrokers(cfg.Brokers...),
		kgo.ConsumerGroup("orders-dlq-replayer"),
		kgo.ConsumeTopics(dlqTopic),
		kgo.DisableAutoCommit(),
		kgo.RequiredAcks(kgo.AllISRAcks()), // Equivalent to acks=all
		kgo.RecordPartitioner(kgo.StickyKeyPartitioner(nil)),
	)
	if err != nil {
		return fmt.Errorf("create kafka client: %w", err)
	}
	defer client.Close()

	limiter := rate.NewLimiter(rate.Limit(replayRatePerSec), replayBurst)
	replayed := 0

	for replayed < cfg.Limit {
		fetches := client.PollFetches(ctx)
		if errs := fetches.Errors(); len(errs) > 0 {
			return fmt.Errorf("poll dlq error: %v", errs[0].Err)
		}
		if fetches.Empty() {
			logger.Info("DLQ drained", "replayed", replayed)
			return nil
		}

		for iter := fetches.RecordIter(); !iter.Done() && replayed < cfg.Limit; {
			rec := iter.Next()
			targetTopic := headerValue(rec.Headers, "x-original-topic")
			if targetTopic == "" {
				logger.Error("skipping DLQ record without x-original-topic", "offset", rec.Offset)
				continue
			}

			replayCount, _ := strconv.Atoi(headerValue(rec.Headers, "x-replay-count"))
			if replayCount >= maxReplayAttempts {
				logger.Warn("max replay limit reached, manual intervention needed", "offset", rec.Offset)
				continue
			}

			if err := limiter.Wait(ctx); err != nil {
				return fmt.Errorf("rate limiter cancelled: %w", err)
			}

			if cfg.DryRun {
				logger.Info("dry-run would replay", "target", targetTopic, "key", string(rec.Key), "offset", rec.Offset)
				replayed++
				continue
			}

			outRec := &kgo.Record{
				Topic: targetTopic,
				Key:   rec.Key, // Keep original partition key intact
				Value: rec.Value,
				Headers: []kgo.RecordHeader{
					{Key: "x-replay-count", Value: []byte(strconv.Itoa(replayCount + 1))},
					{Key: "x-replayed-from-offset", Value: []byte(strconv.FormatInt(rec.Offset, 10))},
					{Key: "x-retry-count", Value: []byte("0")}, // Reset retry budget for fresh attempt
				},
			}

			pCtx, cancel := context.WithTimeout(ctx, produceTimeout)
			res := client.ProduceSync(pCtx, outRec)
			cancel()
			if err := res.FirstErr(); err != nil {
				return fmt.Errorf("produce replay record offset=%d: %w", rec.Offset, err)
			}

			if err := client.CommitRecords(ctx, rec); err != nil && !errors.Is(err, context.Canceled) {
				return fmt.Errorf("commit dlq offset=%d: %w", rec.Offset, err)
			}
			replayed++
		}
	}
	return nil
}
```

Ei replay utility ta production ops e huge difference kore: `DryRun` diye age inspect kora jay kon topic e ki re-inject hobe, `rate.NewLimiter` downstream DB ke 200 msg/sec er upore overwhelm hote dey na, ar `x-replay-count` infinite DLQ-to-main-to-DLQ ping-pong loop atkay.

## 5. System Designer's Trade-offs

Kon delivery semantics ar ordering guarantee choose korben ta apnar domain er correctness requirement ar throughput budget er upor depend kore. Niche production-grade comparison dewa holo:

| Strategy | Delivery Guarantee | Ordering Scope | Typical Throughput (per partition/queue) | Added Latency & Complexity | Best Fit Use Cases |
|---|---|---|---|---|---|
| At-Most-Once (`acks=0`, auto-ack) | 0 or 1 time (loss possible) | Per-partition (with gaps) | 100k–300k msg/sec | Minimal (`1–3 ms`), very low complexity | Metrics, logs, IoT telemetry, real-time click pings |
| At-Least-Once (no dedup) | 1 or more times (duplicates possible) | Per-partition / key | 30k–100k msg/sec | Low (`5–15 ms`), low complexity | Naturally idempotent cache invalidations, search index upserts |
| At-Least-Once + Idempotent Consumer (DB Dedup) | Effectively-exactly-once (end-to-end) | Per-key + `entity_version` guard | 5k–25k msg/sec (DB-bound) | Moderate (`10–40 ms`), medium complexity (dedup table + pruning) | Payments, ledgers, order state machines, inventory, webhooks |
| Kafka Native EOS (Transactions + `read_committed`) | Effectively-exactly-once (Kafka-to-Kafka only) | Strict per-partition | 10k–50k msg/sec (20–40% overhead) | High (`20–100 ms` commit interval), high complexity | Kafka Streams / Flink ETL, real-time financial aggregations inside Kafka |
| AWS SQS FIFO (`MessageGroupId` + DedupId) | Effectively-exactly-once within 5-min dedup window | Strict per `MessageGroupId` | 300 msg/sec standard / 70k msg/sec high-throughput mode | Moderate (`15–40 ms`), low ops complexity (fully managed) | Ordered workflow commands, per-tenant SaaS job queues |

### When to use
- **At-Least-Once + Idempotent Consumer:** Apnar default architectural choice howa uchit jekono state-changing business event er jonno (payments, billing, orders, notifications, inventory; see [Payment System](/track-15-case-studies/10-payment-system)).
- **Per-Key Partitioning + Monotonic Version:** Jokhon ekta entity er lifecycle transitions (`Created` -> `Paid` -> `Refunded`) sequential hote hobe kintu alada entities parallel e scale korte hobe.
- **Non-Blocking Retry Topics + DLQ:** Jokhon apnar high-throughput stream e 1 ta failing customer er karone baki 99,999 customer er event delay kora unacceptable.

### When NOT to use
- **Do NOT use Kafka Transactions (EOS)** jodi apnar consumer PostgreSQL, MongoDB, ba external HTTP API te write kore — etar overhead pay korben kintu end-to-end atomicity paben na.
- **Do NOT force Global Ordering (1 partition)** kono high-scale service e unless strict global ledger serialization legally required (tokhon single-writer log / [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos) ba sequencer service dorkar).
- **Do NOT use SQS FIFO 5-minute deduplication** apnar only idempotency layer hishebe — 6 minute por retry ashle duplicate dhukbei; consumer side e permanent dedup lagbei.

### Pros
- **End-to-end correctness without distributed 2PC:** Local ACID transaction (domain + dedup table) fast, reliable, ar coordinator SPOF charai kaj kore.
- **Horizontal scalability with ordering:** 64 partitions diye 64 consumer instances parallel e order preserve kore high throughput dey.
- **Blast-radius containment:** Poison messages DLQ te isolate hoy, jar fole onno healthy partitions ar customers unaffected thake.

### Cons
- **Dedup storage & lifecycle overhead:** High-volume inbox table manage korte partitioning, retention policy, ar index maintenance dorkar.
- **Retry vs Ordering tension:** Non-blocking retry topic throughput bachay kintu same-key event er order bhangte pare — extra versioning ba key-parking logic likhte hoy.
- **Operational burden of DLQ:** DLQ build korar por monitoring, triage runbook, ar rate-limited replay tooling maintain korte hoy.

### Alternatives
- **Transactional Outbox + Debezium CDC:** Producer side e DB write ar broker publish atomic korar jonno (see [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
- **Saga Pattern with Compensating Transactions:** Multi-service workflows jekhane single ACID transaction possible noy (see [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).
- **CRDTs (Conflict-Free Replicated Data Types):** Jodi apnar data model commutative & associative hoy (e.g., distributed counters, shopping cart sets), tahole ordering ar duplicates dutoi mathematically irrelevant hoye jay (see [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

#### 1. The "Auto-Commit Silent Data Loss" Trap
- **Symptom:** Production deployment ba pod eviction er por 0.5 percent theke 2 percent order event mysteriously missing, kintu kono error log ba DLQ entry nei.
- **Root cause:** Kafka consumer e `enable.auto.commit=true` (default every 5s) chalu chilo, athoba consumer message receive kore background goroutine/Promise e handoff korei offset commit kore diyechilo. Worker processing sesh korar age pod `SIGTERM` peye exit koray uncommitted work haraye geche, kintu broker offset already advance kore feleche.
- **Fix:** Always `autoCommit: false` set korun. Processing completely finish howar por (DB commit ba DLQ produce succeed howar por) synchronously offset commit korun, ar graceful shutdown hook e in-flight batch drain kore tarpor exit korun.

#### 2. Kafka Rebalance Storm Caused by Blocking Retries
- **Symptom:** Downstream API slow holei consumer group bar bar rebalance hoy, consumer lag exponentially bare, ar same message 10–20 bar duplicate process hoy.
- **Root cause:** Consumer handler er bhetore `sleep(60s)` kore retry kora hocchilo. Total batch processing time `max.poll.interval.ms` (default 5 min) exceed koray Kafka Group Coordinator bhabe consumer mara geche — partition revoke kore onno worker ke dey, je abar same slow message peye same sleep e atke jay!
- **Fix:** Local in-memory retry 2–3 second er beshi korben na. Long backoff lagle non-blocking Retry Topic e offload korun, athoba batch size (`max.poll.records`) choto rakhun (e.g., 50 instead of 500) jate protita poll `max.poll.interval.ms` er onek niche shesh hoy.

#### 3. Hot Partition Key Skew Breaking Per-Key Throughput
- **Symptom:** 32-partition Kafka topic e 31 ta partition idle (lag = 0), kintu Partition 17 e 2 million lag jome ache ar CPU 100 percent.
- **Root cause:** Partition key hishebe `tenant_id` ba `merchant_id` use kora hoyechilo, ar ekta enterprise whale tenant (e.g., 45 percent of total traffic) ekta single partition e map hoyeche. Ekta partition e ekjon consumer-i kaj korte pare, tai horizontally scale kora jacche na.
- **Fix:** Finer-grained natural ordering key choose korun (`order_id` ba `user_id` instead of `tenant_id`). Jodi tenant-level key chara upay na thake, whale tenants der jonno composite key (`tenant_id + "_" + hash(entity_id) % 8`) ba dedicated topic/tier allocate korun.

#### 4. Non-Atomic Redis Dedup Causing Phantom Drops or Double-Writes
- **Symptom:** Redis failover ba consumer crash er por ekta payment webhook kokhono process-i holo na ("dropped"), athoba TTL expire hoye jawar por DLQ replay e user double-charged holo.
- **Root cause:** Developer prothome Redis e `SET dedup:evt_1 1 NX EX 3600` (1 hour TTL) chalalo, tarpor DB write korar age pod crash korlo — Redis e key theke gelo tai retry skip holo. Abar 2 ghonta por DLQ replay korle Redis TTL expire hoye jawar karone duplicate check pass kore double-charge korlo!
- **Fix:** Core transactional state er jonno dedup record ke **same RDBMS ACID transaction** e rakhun (never separate Redis key). Redis shudhu non-critical/best-effort deduplication e use korun, ar dedup TTL always maximum replay + DLQ retention window er cheye boro rakhun (e.g., 30 days).

#### 5. The Forgotten DLQ & Replay Thundering Herd
- **Symptom:** 3 soptaho por customer support complain kore 40,000 invoice pathano hoy ni; engineering team DLQ te giye dekhe 40,000 message jome ache, tarpor sob eksathe replay koray production PostgreSQL CPU 100 percent hoye outage hoy.
- **Root cause:** DLQ te kono alerting chilo na ("write-only graveyard"), ar replay script e rate limiting chilo na.
- **Fix:** `dlq_messages_total > 0` alert configure korun (Slack warning for low rate, PagerDuty for spike). Always rate-limited replay CLI (Section 4.3 er moto `200 msg/sec` token bucket) + dry-run mode + `x-replay-count` loop breaker maintain korun.

### 1-Minute Cheat Sheet

- **No magic exactly-once delivery:** Unreliable network e pure exactly-once delivery impossible; real systems achieve **effectively-exactly-once processing** via `At-Least-Once Delivery + Idempotent Consumer`.
- **At-most-once (`acks=0` / auto-ack):** Zero duplicates, message loss acceptable — shudhu metrics, logs, ar non-critical telemetry te use korun.
- **At-least-once (`acks=all` + manual ACK after work):** Production default; always assume every consumer WILL receive duplicates.
- **Atomic dedup beats Redis dedup:** Financial ba state-changing consumers e `processed_events` table ar domain update **same PostgreSQL ACID transaction** e commit korun, ar dedup table daily range-partition kore `DROP TABLE` diye prune korun.
- **Kafka EOS scope limit:** `enable.idempotence=true` + Kafka Transactions shudhu **Kafka-to-Kafka** pipeline e atomic; external DB/HTTP side effects er jonno consumer-side dedup mandatory.
- **Per-key ordering, not global ordering:** Global order (1 partition) scalability destroy kore. Entity ID (`order_id`, `user_id`) partition key hishebe use korun ar `enable.idempotence=true` on rakhun jate retries e batch reorder na hoy.
- **Version guard for out-of-order safety:** Domain table e monotonic `entity_version` rekhe `WHERE entity_version < EXCLUDED.entity_version` diye stale overwrite block korun.
- **Classify errors immediately:** Transient failures (503, timeout, deadlock) -> short local backoff -> tiered non-blocking Retry Topics (`10s` -> `60s` -> `600s`). Permanent/poison failures (bad JSON, schema violation) -> direct to DLQ.
- **Never block a partition long:** `max.poll.interval.ms` exceed korle rebalance storm shuru hoy — slow retries retry topic e offload korun.
- **Treat DLQ as a first-class pipeline:** Always attach failure metadata headers, alert on non-zero ingestion, retain 14–30 days, ar rate-limited replay tool ready rakhun.
