---
title: "Dual Writes, Transactional Outbox & CDC"
description: "Eliminate dual-write bugs using the transactional outbox pattern, Postgres WAL CDC with Debezium, consumer inbox deduplication, and safe event replay."
---

# Dual Writes, Transactional Outbox & CDC

> Ekta microservice jokhon nijer database update kore sathe sathe Kafka te event publish kore, tokhon crash ba network timeout e state ar event silent vabe out-of-sync hoye jay — ei module e shikhben kivabe Transactional Outbox, Debezium CDC, ar Consumer Inbox diye dual-write bug permanently solve kora jay.

**Prerequisites:** [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation) · [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering) · [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout e `OrderService` ke duita kaj korte hoy: PostgreSQL er `orders` table e row insert kora (`status = 'CONFIRMED'`), ar Apache Kafka er `order.events` topic e `OrderCreated` publish kora jate `InventoryService` stock reserve kore ar `PaymentService` charge capture kore.

Ekta single business action er jonno duita independent distributed system e alada write korakei **dual-write problem** bole.

### Simple Analogy: Cash Box ar Courier Slip

Ekta dokan bhabun jekhane cashier cash box e 5,000 BDT rakhe (Database), tarpor pashei thaka courier tray te delivery slip fele (Message Broker). Taka rakhar por slip felar thik age current chole gele customer er taka kete jabe, kintu parcel kokhono jabe na. Ar age slip fele tarpor card decline dekhle taka charai product ship hoye jabe.

### Dual Write Keno Inevitably Break Kore

PostgreSQL ar Kafka er majhe kono shared local ACID transaction nei. Je order ei write korun, ekta failure window thakbei:

- **DB-first, then Broker:** DB commit holo, kintu `kafka.send()` er age pod OOM-kill holo ba broker 500ms unreachable thaklo. Result: **silent lost event** — order DB te `CONFIRMED`, kintu inventory reserve hoy na.
- **Broker-first, then DB:** Kafka publish succeed korlo, kintu DB `COMMIT` unique constraint ba failover e rollback holo. Result: **ghost event** — downstream service emon order process kore jar astittoi DB te nei.
- **Publish inside open DB transaction:** `BEGIN` -> `INSERT` -> `kafka.send()` -> `COMMIT` korleo `COMMIT` fail korle ghost event jay, ar Kafka er 50ms–200ms network RTT purata somoy Postgres connection ar row lock hold kore traffic spike e p99 latency 40ms theke 2.5s e tule dey.

### Real-World Systems Where This Appears

Dual write jekhanei duita independent store sync korte hoy shekhanei thake: primary DB + [Payment System](/track-15-case-studies/10-payment-system) ledger events, Postgres + [Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) search index, DB + Redis cache invalidation, ar microservice [Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas).

**Two-Phase Commit (2PC / XA)** modern microservices e blocking locks ar Kafka-r XA support na thakay impractical. Proven solution holo **Transactional Outbox**: ekta single ACID database kei source of truth banano, ar shekhan theke asynchronously Polling Publisher ba CDC Log Tailing diye event relay kora.

## 2. Architecture & Visual Diagram

Application code kokhonoi directly Kafka te write kore na. Business table (`orders`) ar `outbox_events` table ekta **single PostgreSQL ACID transaction** e commit hoy. Debezium CDC Postgres Write-Ahead Log (WAL) theke committed outbox inserts tail kore Kafka te pathay, ar consumer side e **Inbox pattern** duplicate delivery prevent kore.

```mermaid
flowchart LR
    Client["Client Request"] --> OrderSvc["Order Service"]
    subgraph PrimaryDB["PostgreSQL 16 (Single ACID Transaction)"]
        OrdersTbl["orders table"]
        OutboxTbl["outbox_events table"]
        WAL["Postgres WAL (wal_level = logical)"]
        OrdersTbl -.-> WAL
        OutboxTbl --> WAL
    end
    OrderSvc -->|"1. BEGIN + INSERT both + COMMIT"| PrimaryDB
    WAL -->|"2. Logical Replication Slot (pgoutput)"| Debezium["Debezium Kafka Connect"]
    Debezium -->|"3. Outbox EventRouter SMT"| Kafka["Kafka Topic (order.events)"]
    Kafka -->|"4. At-Least-Once Delivery"| InvSvc["Inventory Service"]
    subgraph ConsumerDB["Consumer PostgreSQL (Single ACID Transaction)"]
        InboxTbl["inbox_events table (PK: event_id)"]
        StockTbl["inventory_reservations table"]
    end
    InvSvc -->|"5. INSERT inbox + UPDATE stock + COMMIT"| ConsumerDB
```

### Architecture Walkthrough

1. **Atomic Local Write:** `Order Service` ekta Postgres transaction e `orders` ar `outbox_events` eksathe insert kore `COMMIT` dey — dual-write window zero.
2. **WAL Capture:** Debezium `pgoutput` logical replication slot diye shudhu `outbox_events` er committed `INSERT` records WAL theke real-time stream kore, primary DB te kono polling query na chaliyei.
3. **Outbox EventRouter SMT:** Debezium raw row unwrap kore `aggregate_id` ke Kafka partition key, `id` ke message header, ar `aggregate_type` onujayi target topic (`order.events`) e route kore.
4. **At-Least-Once Delivery:** Crash ba offset-commit failure hole Debezium same WAL LSN theke event redeliver korte pare.
5. **Consumer Inbox:** `Inventory Service` same ACID transaction e `inbox_events` (`PRIMARY KEY (event_id)`) insert ar stock update kore — duplicate event PK conflict e safe vabe skip hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 The Transactional Outbox Pattern

Outbox pattern database er local ACID atomicity borrow kore messaging reliability guarantee kore:

1. Service connection pool theke connection niye `BEGIN` start kore.
2. Business state update kore (`INSERT INTO orders ...`).
3. Oi same transaction e `outbox_events` table e ekta row insert kore 6 ta core field diye:
   - `id` (`UUID`, ideally UUIDv7 for B-tree write locality) — global event ID for consumer deduplication.
   - `aggregate_type` (`TEXT`, e.g. `order`) — target topic routing er jonno.
   - `aggregate_id` (`TEXT`, e.g. `ord_9912`) — Kafka partition key, jate same entity er sob event same partition e jay.
   - `event_type` (`TEXT`, e.g. `OrderCreated`) — event header / schema discriminator.
   - `payload` (`JSONB` or `BYTEA` for Protobuf/Avro) — domain event body.
   - `created_at` (`TIMESTAMPTZ`) — lag monitoring ar partition pruning er jonno.
4. `COMMIT` kore ekta single WAL commit record `fsync` kore.

**Cleanup Strategy:** CDC use korle same transaction e `INSERT` er por immediate `DELETE` korleo WAL e `INSERT` capture hoy, kintu eta heavy MVCC dead tuples toiri kore `autovacuum` pressure baray. Production best practice holo `outbox_events` ke **daily range partition** kora — 7–14 din retention rekhe purono partition `DROP TABLE` diye millisecond e drop kora (zero vacuum bloat).

### 3.2 Polling Publisher vs Log Tailing

Outbox rows Kafka te relay korar duita main mechanism ache:

#### Polling Publisher

Background worker periodic interval e (100ms–500ms) unpublished rows query kore:

1. `SELECT ... FROM outbox_events WHERE published_at IS NULL ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED` ([Concurrency Control, MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
2. Kafka te batch produce kore (`acks=all`).
3. Broker ACK pawar por `UPDATE outbox_events SET published_at = now() WHERE id = ANY($1)` commit kore.

**Numbers & Limits:** 200ms poll interval e typical latency p50 ~110ms, p99 ~250ms. Poll interval 10ms korle idle obosthay 100 QPS wasted query per worker hit kore. Protita event e 2 ta DB write (`INSERT` + `UPDATE`) lage (2x write amplification & dead tuples). Practical ceiling ~1,000–5,000 events/sec per Postgres primary.

#### Transaction Log Tailing (CDC)

SQL query na kore CDC connector directly database er transaction log (Postgres WAL, MySQL Binlog, MongoDB Change Streams) stream kore.

1. Application shudhu `INSERT` kore — kono `published_at` update ba polling SELECT nei.
2. Connector Postgres streaming replication protocol e committed WAL records read kore ar offset (LSN) Kafka Connect er `__connect_offsets` topic e checkpoint kore.

**Numbers & Limits:** End-to-end DB commit to Kafka latency **5ms–30ms (p99 < 80ms)**; primary DB overhead shudhu 2%–5% logical decoding CPU; single Postgres slot easily **20,000–50,000+ events/sec** sustain kore.

### 3.3 Debezium CDC from Postgres WAL Under the Hood

PostgreSQL 10+ er logical replication stack ([Replication](/track-05-database-internals-scaling/02-replication)) 5 ta step e kaj kore:

1. **`wal_level = logical`:** Physical page bytes er pashe catalog metadata log kore jate SQL-level row changes decode kora jay (restart required; WAL size ~10%–20% bare).
2. **Publication:** `CREATE PUBLICATION debezium_outbox_pub FOR TABLE outbox_events WITH (publish = 'insert', publish_via_partition_root = true)` shudhu outbox inserts filter kore; onno 50 ta table er heavy updates decode korar CPU bache.
3. **Logical Replication Slot (`pgoutput`):** Persistent slot Debezium er `confirmed_flush_lsn` track kore ebong tar porer WAL segments disk e retain kore jate connector crash korleo kono event na haray.
4. **Outbox EventRouter SMT:** `io.debezium.transforms.outbox.EventRouter` raw CDC envelope unwrap kore `aggregate_type` diye topic route kore, `aggregate_id` ke Kafka key, `id` + `event_type` ke headers, ar `payload` ke message value set kore.
5. **Heartbeat Query:** Outbox table low-traffic thakle kintu onno table e 50 GB WAL generate hole slot LSN advance hoy na. `heartbeat.interval.ms = 10000` + `heartbeat.action.query` choto ekta `debezium_heartbeat` table update kore slot LSN advance rakhe, jate Postgres purono WAL recycle korte pare.

```mermaid
sequenceDiagram
    participant App as Order Service
    participant PG as Postgres Primary (WAL)
    participant DBZ as Debezium Connect
    participant KFK as Kafka (order.events)
    participant Inv as Inventory Consumer (Inbox)

    App->>PG: BEGIN + INSERT orders + INSERT outbox_events + COMMIT
    PG-->>App: Commit OK (LSN 0/1A4F20)
    PG->>DBZ: Stream WAL INSERT (pgoutput slot)
    DBZ->>KFK: Produce EventRouter msg (key=ord_9912, header id=evt_7)
    KFK-->>DBZ: Broker ACK (acks=all)
    DBZ->>PG: Standby Status Update (confirmed_flush_lsn=0/1A4F20)
    KFK->>Inv: Deliver evt_7 (attempt 1)
    Inv->>Inv: BEGIN + INSERT inbox_events(evt_7) + UPDATE stock + COMMIT
    Note over KFK,Inv: Consumer crashes before committing Kafka offset
    KFK->>Inv: Redeliver evt_7 (attempt 2)
    Inv->>Inv: INSERT inbox_events(evt_7) ON CONFLICT DO NOTHING (0 rows)
    Inv-->>KFK: Skip duplicate business logic + Commit Kafka offset
```

### 3.4 The Inbox Pattern for Consumers

Outbox + CDC **at-least-once delivery** dey ([Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)). Debezium offset commit er age crash korle ba consumer DB commit er por Kafka offset commit er age restart hole duplicate event asha guaranteed. Blindly `stock = stock - 2` chalale double deduction hoy.

**Inbox Pattern** producer Outbox er exact mirror (compare with API idempotency in [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)):

1. Consumer DB te `inbox_events (event_id UUID PRIMARY KEY, ...)` thake.
2. Message ashle consumer single ACID transaction start kore (`BEGIN`).
3. Prothome `INSERT INTO inbox_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id` chalay.
4. `0 rows` return korle event agei processed -> business logic skip kore Kafka offset commit kore.
5. `1 row` return korle oi **same transaction** e business mutation kore `COMMIT` dey, tarpor Kafka offset commit kore.

Duita concurrent worker same `event_id` niye race korle Postgres PK lock second worker ke block kore; first commit korle second `0 rows` pay, first rollback korle second cleanly proceed kore — **effectively-once state transition**.

### 3.5 Ordering and Replay

#### Ordering Guarantees

- **Debezium CDC:** Postgres WAL strict LSN commit order maintain kore; Debezium single-threaded slot reader `aggregate_id` ke Kafka key set kore. Kafka producer e `enable.idempotence = true` (default in Kafka 3.0+) thakle same `aggregate_id` er sob event (`OrderCreated` -> `OrderPaid` -> `OrderShipped`) same partition e exact commit order e jay.
- **Polling Publisher Trap:** Multiple workers parallel e `FOR UPDATE SKIP LOCKED` chalale Worker A `OrderCreated` ar Worker B `OrderPaid` claim kore out-of-order publish korte pare. **Fix:** Single leader worker (Postgres advisory lock) othoba worker-level hash sharding (`WHERE hashtext(aggregate_id) % $total = $worker_id`).

#### Replay Mechanics

1. **Kafka Topic Replay:** 7–30 days retained topic e notun consumer group `auto.offset.reset = earliest` diye bootstrap kore, ba existing group `--reset-offsets --to-datetime` chalay. **Inbox caveat:** Existing consumer e bug fix kore replay korle `inbox_events` purono `event_id` dekhe sob skip korbe — replay er age affected time window er `inbox_events` clear korte hobe.
2. **Debezium Incremental Snapshot:** Kafka retention expire hoye gele Postgres `debezium_signal` table e `execute-snapshot` row insert kore primary-key chunks (e.g., 1,024 rows) e lock-free backfill kora jay, real-time WAL stream er sathe deduplicated vabe ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).
3. **Outbox Partition Replay:** Daily partitioned `outbox_events` 14–30 days rakhle emergency te specific date range er rows dedicated script diye Kafka te re-publish kora jay.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Schema: Partitioned Outbox, Publication, Polling Query & Inbox

Ei SQL setup producer DB te `orders`, daily-partitioned `outbox_events`, `debezium_heartbeat`, `debezium_signal`, ar `PUBLICATION` create kore, sathe Polling Publisher fallback query ar consumer DB er `inbox_events` schema dekhay.

```sql
-- ============================================================================
-- PRODUCER DB (PostgreSQL 16: wal_level = logical, max_replication_slots >= 10)
-- ============================================================================
CREATE TABLE orders (
    id          UUID PRIMARY KEY,
    customer_id UUID NOT NULL,
    total_cents BIGINT NOT NULL CHECK (total_cents > 0),
    status      TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'PAID', 'CANCELLED')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Daily range partition avoids VACUUM bloat and supports fast DROP TABLE retention
CREATE TABLE outbox_events (
    id             UUID NOT NULL,
    aggregate_type TEXT NOT NULL,   -- Routes to Kafka topic, e.g. 'order'
    aggregate_id   TEXT NOT NULL,   -- Kafka partition key for per-entity ordering
    event_type     TEXT NOT NULL,   -- Event discriminator, e.g. 'OrderCreated'
    payload        JSONB NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at   TIMESTAMPTZ,     -- Only populated if using Polling Publisher
    PRIMARY KEY (created_at, id)
) PARTITION BY RANGE (created_at);

CREATE TABLE outbox_events_2026_12_21
    PARTITION OF outbox_events
    FOR VALUES FROM ('2026-12-21 00:00:00+00') TO ('2026-12-22 00:00:00+00');

-- Partial index + sharded polling query (ONLY needed if using Polling Publisher)
CREATE INDEX idx_outbox_unpublished
    ON outbox_events (created_at, id) WHERE published_at IS NULL;

-- Polling worker query: shard by aggregate_id to preserve per-entity ordering
-- SELECT id, aggregate_type, aggregate_id, event_type, payload
-- FROM outbox_events
-- WHERE published_at IS NULL AND abs(hashtext(aggregate_id)) % $1 = $2
-- ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED;

-- Heartbeat keeps replication slot advancing; signal table triggers incremental snapshots
CREATE TABLE debezium_heartbeat (id INT PRIMARY KEY, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
INSERT INTO debezium_heartbeat (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE debezium_signal (id VARCHAR(42) PRIMARY KEY, type VARCHAR(32) NOT NULL, data VARCHAR(2048));

-- publish_via_partition_root = true emits child partition inserts under 'public.outbox_events'
CREATE PUBLICATION debezium_outbox_pub
    FOR TABLE outbox_events, debezium_heartbeat, debezium_signal
    WITH (publish = 'insert, update', publish_via_partition_root = true);

-- ============================================================================
-- CONSUMER DB (Inventory Service — Transactional Inbox)
-- ============================================================================
CREATE TABLE inbox_events (
    event_id     UUID PRIMARY KEY,  -- Matches outbox_events.id (Kafka header 'id')
    event_type   TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE inventory_reservations (
    order_id   UUID PRIMARY KEY,
    sku        TEXT NOT NULL,
    quantity   INT NOT NULL CHECK (quantity > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Banglish Explanation:** `PARTITION BY RANGE (created_at)` purono outbox rows `DROP TABLE` diye millisecond e clean korte dey. `publish_via_partition_root = true` Postgres 13+ e mandatory jate child partition inserts parent `outbox_events` name e Debezium e jay. Polling Publisher fallback e `abs(hashtext(aggregate_id)) % $total = $worker_id` use korle parallel workers per-order ordering break kore na.

### 4.2 TypeScript (Node.js 20+): Atomic Outbox Producer & Inbox Consumer

Nicher module e `createOrderWithOutbox` single ACID transaction e order ar outbox write kore (zero Kafka calls), ar `handleOrderCreatedWithInbox` consumer side e idempotent deduplication execute kore.

```ts
import { randomUUID } from "node:crypto";
import { Pool, PoolClient } from "pg";

const STATEMENT_TIMEOUT_MS = 5_000;
const AGGREGATE_TYPE_ORDER = "order";
const EVENT_ORDER_CREATED = "OrderCreated";

export interface OrderCreatedPayload {
  orderId: string;
  customerId: string;
  sku: string;
  quantity: number;
  totalCents: number;
  occurredAt: string;
}

async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// PRODUCER: Atomically persists business state + outbox event in one DB commit
export async function createOrderWithOutbox(
  producerPool: Pool,
  input: { customerId: string; sku: string; quantity: number; totalCents: number },
): Promise<{ orderId: string; eventId: string }> {
  if (input.quantity <= 0 || input.totalCents <= 0) {
    throw new Error("Order quantity and totalCents must be positive");
  }

  const orderId = randomUUID();
  const eventId = randomUUID();
  const nowIso = new Date().toISOString();
  const payload: OrderCreatedPayload = { orderId, ...input, occurredAt: nowIso };

  await withTransaction(producerPool, async (client) => {
    await client.query(
      `INSERT INTO orders (id, customer_id, total_cents, status, created_at)
       VALUES ($1, $2, $3, 'CONFIRMED', $4)`,
      [orderId, input.customerId, input.totalCents, nowIso],
    );
    await client.query(
      `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [eventId, AGGREGATE_TYPE_ORDER, orderId, EVENT_ORDER_CREATED, JSON.stringify(payload), nowIso],
    );
  });

  return { orderId, eventId };
}

// CONSUMER: Atomically deduplicates via inbox_events PK and mutates inventory state
export async function handleOrderCreatedWithInbox(
  consumerPool: Pool,
  eventId: string,
  payload: OrderCreatedPayload,
): Promise<"processed" | "duplicate_skipped"> {
  if (!eventId) {
    throw new Error("Missing required eventId header for inbox deduplication");
  }

  return withTransaction(consumerPool, async (client) => {
    const claimed = await client.query<{ event_id: string }>(
      `INSERT INTO inbox_events (event_id, event_type)
       VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [eventId, EVENT_ORDER_CREATED],
    );

    if (claimed.rowCount === 0) {
      return "duplicate_skipped";
    }

    await client.query(
      `INSERT INTO inventory_reservations (order_id, sku, quantity) VALUES ($1, $2, $3)`,
      [payload.orderId, payload.sku, payload.quantity],
    );
    return "processed";
  });
}
```

**Banglish Explanation:** `createOrderWithOutbox` e Kafka network dependency na thakay typical p99 latency 4ms–12ms e thake ar `SET LOCAL statement_timeout = 5000` lock hang prevent kore. Consumer side e `ON CONFLICT (event_id) DO NOTHING RETURNING event_id` ar `inventory_reservations` insert ekta single transaction e thakay duplicate redelivery ba concurrent race duitai 100% safe.

### 4.3 Debezium PostgreSQL CDC Connector Config (Outbox EventRouter SMT)

Ei Kafka Connect JSON config Debezium 2.7+ ke `pgoutput` slot theke `outbox_events` stream korte, domain topic e route korte, ar WAL heartbeat maintain korte configure kore.

```json
{
  "name": "orders-outbox-cdc-connector",
  "config": {
    "connector.class": "io.debezium.connector.postgresql.PostgresConnector",
    "tasks.max": "1",
    "database.hostname": "orders-pg-primary.internal",
    "database.port": "5432",
    "database.user": "debezium_cdc_user",
    "database.password": "${file:/opt/kafka/secrets/pg-cdc.properties:password}",
    "database.dbname": "orders_db",
    "topic.prefix": "orders_cdc",

    "plugin.name": "pgoutput",
    "slot.name": "debezium_orders_outbox_slot",
    "publication.name": "debezium_outbox_pub",
    "publication.autocreate.mode": "disabled",
    "table.include.list": "public.outbox_events,public.debezium_signal",
    "snapshot.mode": "no_data",
    "skipped.operations": "u,d,t",

    "heartbeat.interval.ms": "10000",
    "heartbeat.action.query": "UPDATE public.debezium_heartbeat SET updated_at = now() WHERE id = 1",
    "signal.data.collection": "public.debezium_signal",
    "slot.drop.on.stop": "false",

    "transforms": "outbox",
    "transforms.outbox.type": "io.debezium.transforms.outbox.EventRouter",
    "transforms.outbox.table.field.event.id": "id",
    "transforms.outbox.table.field.event.key": "aggregate_id",
    "transforms.outbox.table.field.event.type": "event_type",
    "transforms.outbox.table.field.event.payload": "payload",
    "transforms.outbox.route.by.field": "aggregate_type",
    "transforms.outbox.route.topic.replacement": "${routedByValue}.events",
    "transforms.outbox.table.fields.additional.placement": "event_type:header:eventType",
    "transforms.outbox.table.expand.json.payload": "true",

    "key.converter": "org.apache.kafka.connect.storage.StringConverter",
    "value.converter": "org.apache.kafka.connect.json.JsonConverter",
    "value.converter.schemas.enable": "false",
    "tombstones.on.delete": "false"
  }
}
```

**Banglish Explanation:** `"tasks.max": "1"` mandatory karon Postgres replication slot single-stream. `"publication.autocreate.mode": "disabled"` ar `"slot.drop.on.stop": "false"` accidental `ALL TABLES` publication ba restart e slot drop prevent kore. `"skipped.operations": "u,d,t"` shudhu `INSERT` forward kore, ar `EventRouter` `aggregate_type = "order"` row ke `order.events` topic e clean JSON payload hishebe pathay.

## 5. System Designer's Trade-offs

| Approach | Consistency / Delivery | Publish Latency (p99) | DB Overhead | Operational Complexity | Ordering Guarantee |
|---|---|---|---|---|---|
| **Direct Dual Write** | Inconsistent (lost & ghost events) | 10ms–40ms | Low (1 write) | Very Low | None under failure |
| **2PC / XA Distributed Tx** | Strongly Atomic | 100ms–500ms+ (blocking locks) | Very High (prepared locks) | High (coordinator SPOF) | Strict, low throughput |
| **Outbox + Polling Publisher** | At-Least-Once (Atomic with DB) | 150ms–1,000ms | Medium-High (SELECT + UPDATE) | Low (app worker) | Needs leader or hash shard |
| **Outbox + Debezium CDC (WAL)** | At-Least-Once (Atomic with DB) | 10ms–80ms | Low (2%–5% WAL decode CPU) | Medium-High (Kafka Connect + slot) | Strict per `aggregate_id` (LSN) |
| **Event Sourcing (Event Store)** | Single Source of Truth (Atomic) | 5ms–30ms | Append-only log | High (CQRS projections) | Strict per aggregate stream |

### When to use

- **Outbox + Debezium CDC:** Mission-critical flows (payments, orders, inventory) jekhane zero event loss mandatory, throughput > 1,000 events/sec, ba latency < 100ms dorkar, ar team Kafka Connect operate korte pare.
- **Outbox + Polling Publisher:** Choto team ba early-stage system (< 1,500 events/sec, 200ms–500ms lag acceptable). Same outbox schema rakha jay, tai pore zero app-code change e CDC te migrate kora easy.
- **Consumer Inbox:** Jekhanei consumer state mutation non-idempotent (balance update, stock reservation, coupon burn).

### When NOT to use

- **Best-effort telemetry:** Clickstream ba page-view analytics jekhane 0.01% loss acceptable.
- **Standalone CRUD service:** Kono downstream event consumer na thakle outbox unnecessary overhead.
- **Naturally idempotent consumers:** Downstream jodi shudhu `UPSERT SET price = $1 WHERE updated_at < $2` kore, tahole separate `inbox_events` table er bodole version guard e enough.

### Pros

- **Zero dual-write window:** Business mutation ar event publication single ACID commit e bound.
- **Broker outage resilience:** Kafka 15 minute down thakleo producer normal 10ms latency te writes accept kore; broker firle Debezium backlog drain kore.
- **Clean domain contract:** Internal table refactor korleo explicit outbox schema thakay downstream break kore na.

### Cons

- **CDC ops burden:** Kafka Connect cluster, Postgres `wal_level = logical`, slot lag alerts ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)), ar failover slot sync manage korte hoy.
- **Mandatory consumer idempotency:** At-least-once delivery handle korar responsibility consumer team ke nite hoy.
- **Sharded DB fan-out:** Producer DB [horizontally sharded](/track-05-database-internals-scaling/03-partitioning-and-sharding) hole protita shard e separate Debezium connector manage korte hoy.

### Alternatives

- **Direct Table CDC (No Outbox):** Directly `orders` table tail kora schema-coupling anti-pattern toiri kore (column rename korlei consumers crash kore ar business intent haray) — shudhu analytics/warehouse ETL e use korun.
- **Event Sourcing:** Event log kei primary DB banano ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)) — dual write eliminate kore kintu full CQRS projection ar schema upcasting complexity ane.
- **Listen-to-Yourself:** Age Kafka te publish kore nijer service ei consume kore DB write kora — synchronous read-your-writes API response deya kothin hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Inactive Replication Slot Exhausting Primary Disk

- **Symptom:** Primary Postgres disk usage hourly 5%–10% barche even though table size flat; eventual `No space left on device` outage.
- **Root cause:** Debezium connector stopped/crash-looping ba low-traffic outbox e heartbeat missing — slot `restart_lsn` freeze hoye `pg_wal/` 200 GB+ jome jay.
- **Fix:** Postgres 13+ e `max_slot_wal_keep_size = '50GB'` set korun, Debezium `heartbeat.action.query` enable korun, ar `pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)` > 5 GB hole alert fire korun.

### Pitfall 2: Multi-Worker Polling Breaking Per-Entity Ordering

- **Symptom:** Consumer e `OrderShipped` `OrderCreated` er age eshe invalid state transition throw korche.
- **Root cause:** Multiple polling workers parallel e `FOR UPDATE SKIP LOCKED` diye same `aggregate_id` er consecutive events alada worker e claim kore out-of-order publish koreche.
- **Fix:** Worker gulo ke `abs(hashtext(aggregate_id)) % total_workers` diye shard korun, single leader use korun, ba Postgres WAL CDC te move korun.

### Pitfall 3: Outbox & Inbox Table Bloat Degrading Autovacuum

- **Symptom:** Koyek mash por `outbox_events` / `inbox_events` INSERT p99 5ms theke 350ms e jump kore ar `autovacuum` 80% CPU khay.
- **Root cause:** Unpartitioned table e millions of `INSERT` + `DELETE` dead tuples ar B-tree index bloat toiri kore; unbounded `inbox_events` PK index RAM exceed kore.
- **Fix:** `outbox_events` daily range-partition kore 7–14 din por `DROP TABLE` korun; `inbox_events` keo Kafka retention + max replay window (e.g., 30 days) onujayi partition/prune korun.

### Pitfall 4: Long-Running Transactions Causing WAL Decode Spikes

- **Symptom:** Events 3–5 minute lag dekhay, tarpor hothat 50,000 events ek sathe Kafka te burst hoy.
- **Root cause:** Primary DB te ekta 5-minute open write transaction logical decoding reorder buffer ke disk (`pg_replslot/.../spill`) e spill koray ebong streaming block kore.
- **Fix:** Primary te `idle_in_transaction_session_timeout = '30s'` enforce korun, heavy reporting read replica te pathan, ar Postgres 14+ e logical replication streaming enable korun.

### Pitfall 5: Replay Silently Skipped by Consumer Inbox

- **Symptom:** Consumer bug fix kore Kafka offset 48 ghonta pichone reset korar poro kono state fix holo na — logs e shudhu `duplicate_skipped`.
- **Root cause:** `inbox_events` table e oi 48 ghontar sob `event_id` already committed ache, tai consumer safely duplicate bhebe drop korche.
- **Fix:** New consumer backfill e fresh group + empty inbox automatically kaj kore; existing consumer bug-fix replay e consumer pause kore affected window er `inbox_events` clear/archive korun (idempotent handler verify kore) tarpor offset reset korun.

### 1-Minute Cheat Sheet

- **Dual-write bug:** Duita independent system (DB + Broker) e ek sathe write korle failure e lost event (DB-first) ba ghost event (Broker-first) toiri hoy.
- **Never call Kafka inside an open DB transaction:** Lock + connection pool exhaust hoy, ar `COMMIT` fail korle ghost event atkano jay na.
- **Transactional Outbox:** Business table + `outbox_events` ekta single local ACID transaction e commit korun.
- **Polling vs CDC:** Polling simple (< 2k/s, 150ms–500ms lag, 2x DB write); Debezium WAL CDC fast (20k+/s, 10ms–80ms lag, zero polling queries) with Kafka Connect ops.
- **Debezium Postgres must-haves:** `wal_level = logical`, `pgoutput`, dedicated `PUBLICATION` with `publish_via_partition_root = true`, `Outbox EventRouter` SMT, ar `heartbeat.action.query`.
- **Prevent WAL disk outage:** Always set `max_slot_wal_keep_size` and alert on replication slot lag bytes.
- **Consumer Inbox is mandatory:** Outbox + CDC guarantees at-least-once; `INSERT INTO inbox_events ... ON CONFLICT DO NOTHING` + business update same ACID transaction e rakhun.
- **Ordering guarantee:** `aggregate_id` ke Kafka partition key din, producer e `enable.idempotence = true` rakhun, ar polling workers hash-shard korun.
- **Zero-bloat cleanup:** Daily range partition + `DROP TABLE` — heavy `DELETE` avoid korun.
- **Safe replay:** Kafka offset reset (clearing affected `inbox_events` for bug-fix replays) ba Debezium Incremental Snapshot (`debezium_signal`) for lock-free historical backfill.
