---
title: "CQRS & Event Sourcing"
description: "Separate read and write paths with CQRS, persist state as immutable event logs, build snapshots, rebuild projections, and handle eventual consistency."
---

# CQRS & Event Sourcing

> Ei module e amra shikhbo kivabe CQRS diye read ar write workload alada korte hoy, kivabe Event Sourcing diye state-er bodole immutable event log store korte hoy, ar kokhon ei pattern use korle apnar architecture-er cheye complexity beshi bere jabe.

**Prerequisites:** [Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design) · [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture) · [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) · [Consistency Models](/track-09-distributed-systems/03-consistency-models)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce ba fintech platform banacchen. Shurute ekta traditional CRUD architecture darun kaj kore: ekta single PostgreSQL table, ekta single ORM model, ar oi same model diyei `INSERT`, `UPDATE`, ar `SELECT` chole. Kintu system jokhon scale kore — dhorun 50,000 reads/sec ar 2,000 writes/sec — tokhon ekta fundamental tension toiri hoy.

**Write side** chay strict normalization (3NF), row-level locks, ar complex business invariant validation — jeno ekta user tar bank balance negative na korte pare ba same seat duijon book na korte pare. Onnodike **Read side** chay denormalized views: dashboard-e ek sathe 7 ta table JOIN korte gele query p99 latency 40ms theke 1.4s e jump kore, ar heavy analytical `SELECT` query-r karone write transaction-er lock wait bere jay. Upore aro ekta boro problem ache: traditional CRUD-e jokhon `UPDATE accounts SET balance = 500 WHERE id = 42` chalan, tokhon ager state (balance koto chilo, keno komlo, ke komalo) permanently overwrite hoye jay.

Ekhanei duto alada kintu complementary pattern ashe: **CQRS (Command Query Responsibility Segregation)** ar **Event Sourcing**.

### Simple Analogy: Bank Account Passbook

Ekta bank account-er kotha bhabun:

- **Traditional CRUD (Current Balance Only):** Apnar passbook-e shudhu ekta number pencil diye lekha thake — "Balance: 12,000 BDT". Prottekbar taka joma ba uthanor por purono number muchhe notun number lekha hoy. Audit-er shomoy keu jiggesh korle "3 din age balance koto chilo?" — apni bolte parben na.
- **Event Sourcing (Immutable Ledger):** Bank kokhonoi purono entry moche na. Prottekta ghotona (fact) ekta notun line hishebe append hoy: `AccountOpened(0)`, `MoneyDeposited(20000)`, `MoneyWithdrawn(8000)`. Apnar current balance holo oi shob event-er sum (`0 + 20000 - 8000 = 12000`).
- **CQRS (Teller Counter vs Statement Kiosk):** Bank-e taka joma dewar jonno strict teller counter (Command side) thake jekhane signature, balance limit, ar fraud check hoy. Ar balance ba monthly spending summary dekhar jonno alada fast mobile app / statement screen (Query side) thake.

### Real-World Systems Where This Shows Up

- **Financial Ledgers & Payment Systems:** Stripe, Modern Treasury, ar core banking engine-e auditability ar exact point-in-time balance reconstruction legal requirement (aro details dekhun [Payment System Case Study](/track-15-case-studies/10-payment-system)).
- **Version Control & Collaborative Tools:** Git commit history muloto ekta event log — current file tree holo commit event gulo replay korar projection.
- **High-Read E-Commerce & Travel Booking:** Inventory write PostgreSQL-e strict lock diye hoy, kintu search ar catalog browse [Elasticsearch](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) ar [Redis](/track-07-caching/04-redis-deep-dive) read model theke sub-15ms e serve hoy.
- **Compliance-Heavy Healthcare & Insurance:** Claim approval workflow-er prottekta state transition immutable log-e thaka dorkar hoy regulatory audit-er jonno.

**Important Distinction:** CQRS ar Event Sourcing eksathe use kora mandatory noy! Apni Event Sourcing chara-o CQRS use korte paren (jemon Postgres write DB + Elasticsearch read DB). Abar Event Sourcing use korle pray shob shomoy-i CQRS lagbe, karon raw event log theke direct ad-hoc query (`SELECT * WHERE city = 'Dhaka'`) chalano practically impossible.

## 2. Architecture & Visual Diagram

Full CQRS + Event Sourcing architecture-e write path ar read path completely decoupled thake. Write path business rules enforce kore immutable event append kore, ar async projection worker oi event gulo consume kore purpose-built read models update kore.

```mermaid
flowchart LR
    Client["Client App (Web / Mobile)"]

    subgraph WritePath["Write Side (Command Path)"]
        CmdAPI["Command API"]
        Aggregate["Domain Aggregate"]
        EventStore[("Event Store (PostgreSQL)")]
        SnapStore[("Snapshot Store")]
    end

    subgraph AsyncBus["Async Projection Pipeline"]
        Relay["Outbox Relay / Catch-up Poller"]
        Broker["Event Bus (Kafka / Stream)"]
        ProjWorker["Projection Worker"]
    end

    subgraph ReadPath["Read Side (Query Path)"]
        ReadSQL[("SQL Read View (Account Summary)")]
        ReadSearch[("Elasticsearch (Full-Text Search)")]
        ReadCache[("Redis (Hot Balance Cache)")]
        QueryAPI["Query API"]
    end

    Client -->|"POST /commands"| CmdAPI
    CmdAPI --> Aggregate
    Aggregate -->|"Load Snapshot + Delta Events"| SnapStore
    Aggregate -->|"Append Events (Optimistic Lock)"| EventStore
    EventStore --> Relay
    Relay --> Broker
    Broker --> ProjWorker
    ProjWorker --> ReadSQL
    ProjWorker --> ReadSearch
    ProjWorker --> ReadCache
    Client -->|"GET /queries"| QueryAPI
    QueryAPI --> ReadSQL
    QueryAPI --> ReadSearch
    QueryAPI --> ReadCache
```

### Diagram Walkthrough

1. **Command Path:** Client ekta intent pathay (jemon `WithdrawMoney`). `Command API` request validate kore target `Domain Aggregate` load kore. Aggregate prottekbar shuru theke shob event na pore latest `Snapshot` + tar porer delta event gulo `Event Store` theke load kore.
2. **Atomic Append:** Business invariant pass korle (jemon `balance >= amount`), aggregate notun domain event (`MoneyWithdrawn`) emit kore. `Event Store` optimistic concurrency version check kore event atomically append kore.
3. **Async Projection:** Ekta `Outbox Relay` ba direct `global_position` catch-up poller notun event detect kore `Projection Worker`-e pathay (bistarito [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) te).
4. **Multiple Read Models:** Ek-i event stream theke ekadhik read model update hoy — dashboard summary table (`SQL Read View`), search index (`Elasticsearch`), ar hot key-value cache (`Redis`).
5. **Query Path:** `Query API` kono domain logic ba heavy JOIN charai pre-computed read model theke flat DTO return kore. Er fole read path independently horizontally scale kora jay.

## 3. Deep Dive & Working Mechanism

Ei section-e amra CQRS ar Event Sourcing-er 6 ta core engineering mechanism step-by-step dekhbo.

### 3.1 Command / Query Separation (CQS to CQRS)

Bertrand Meyer-er **CQS (Command-Query Separation)** principle bole: ekta method hoy state mutate korbe (Command — returns void/ack), noyto data return korbe (Query — side-effect free), kintu duto eksathe korbe na. Greg Young ei principle-ke method level theke **architectural level**-e niye gechen, jetake bole **CQRS**.

CQRS-er 3 ta maturity level ache:

1. **Level 1 — Code-Level CQRS (Single Database):** Same PostgreSQL database, kintu codebase-e Command Handler ORM/Aggregate use kore ar Query Handler raw SQL / Dapper / read-only SQL views use kore. Zero eventual consistency, kom complexity, kintu immediate code clarity.
2. **Level 2 — Separate Read/Write Stores (Without Event Sourcing):** Write DB normalized PostgreSQL, ar Read DB asynchronous [Database Replication](/track-05-database-internals-scaling/02-replication), Elasticsearch, ba Redis. CDC (Debezium) ba Outbox diye sync hoy.
3. **Level 3 — Full CQRS + Event Sourcing:** Write DB ekta append-only Event Store. Current state database-e directly overwrite hoy na; read models event stream theke asynchronously materialize hoy.

Command ar Event-er moddhe naming ar semantics-er parthokko khub important:

- **Command (Imperative, Can Be Rejected):** `WithdrawMoney`, `PlaceOrder`, `CancelSubscription`. Eta user-er request — business rule violate korle reject hote pare.
- **Event (Past Tense, Immutable Fact):** `MoneyWithdrawn`, `OrderPlaced`, `SubscriptionCancelled`. Eta already ghoteche — kokhonoi reject ba edit kora jay na. Bhul hole ekta compensating event (`MoneyRefunded`) append korte hoy.

### 3.2 Event Store Design & Optimistic Concurrency

Ekta production Event Store-er dui dhoroner access pattern thake, ar dutoi super fast hote hobe:

1. **Stream Read / Append (Write Side):** Ekta specific aggregate-er (`stream_id = 'account-42'`) shob event order onujayi read kora (`stream_version = 1, 2, 3...`) ebong notun event append kora.
2. **Global Ordered Catch-Up Read (Projection Side):** Shob stream miliye global creation order-e (`global_position > last_checkpoint`) batch read kora jeno projection worker kono event miss na kore.

**Optimistic Concurrency Control (OCC):** Dhorun duita concurrent request `account-42` theke eksathe 5,000 BDT withdraw korte chailo, jokhon current balance 6,000 BDT. Duto command handler-i `stream_version = 10` load korlo. Prothom handler version `11` expect kore `INSERT` korlo ar succeed korlo. Ditiyo handler jokhon same `stream_version = 11` diye `INSERT` korbe, tokhon Event Store-er `UNIQUE (stream_id, stream_version)` constraint violation throw korbe (`23505` in PostgreSQL). Ditiyo handler conflict catch kore fresh state reload kore dekhbe balance matro 1,000 BDT — ebong request gracefully reject korbe (`InsufficientFundsError`). Erokom lock-free conflict detection details-er jonno dekhun [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking).

**Event Store Storage Choices:**

- **PostgreSQL (with `events` table):** 90% team-er jonno best starting point. ACID transaction, zero extra infra, 5,000–15,000 appends/sec easily handle kore single primary-te.
- **EventStoreDB (KurrentDB) / Marten:** Dedicated event store with native stream subscriptions, projections, ar built-in optimistic concurrency.
- **Kafka as Event Store?** Sadharonoto **anti-pattern** for aggregate writes. Kafka per-aggregate optimistic concurrency (`expected_version`) natively enforce kore na ar single aggregate-er shob event randomly seek kore load kora expensive. Kafka use korun **event distribution bus** hishebe ([Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)), primary transactional Event Store hishebe noy.

### 3.3 Snapshots: Bounding Rehydration Latency

Aggregate load korte gele shob historical event memory-te replay (rehydrate) korte hoy. Ekta e-commerce order aggregate-er lifecycle-e hoyto matro 5–15 ta event thake (`OrderCreated` -> `PaymentCaptured` -> `OrderShipped` -> `OrderDelivered`). Ekhane snapshot-er kono dorkar nei — 15 ta row Postgres index diye load korte `< 2ms` lage.

Kintu ekta active bank account, IoT device, ba loyalty points wallet-e 5 bochore **50,000 events** joma hote pare. Prottekta command-e 50,000 event fetch ar deserialize korte gele p99 latency 15ms theke 800ms+ e chole jabe ar heap memory spike korbe.

**Snapshot Mechanism:**

1. Periodic interval-e (jemon prottek **50** ba **100** events por, `stream_version % 50 === 0`) aggregate-er serialized current state `snapshots` table-e save kora hoy `(stream_id, stream_version, state_json)`.
2. Aggregate load korar shomoy system age `snapshots` table theke latest snapshot read kore (dhorun `version = 49950`).
3. Tarpor `events` table theke shudhu `WHERE stream_id = $1 AND stream_version > 49950 ORDER BY stream_version ASC` query kore baki max 49 ta event apply kore.
4. Ete rehydration time O(N) theke bounded O(K) hoye jay (jekhane K <= 50), ar latency constant `~3–5ms` thake.

**Critical Rule:** Snapshot kokhonoi source of truth noy — eta purely ekta **disposable performance cache**. Aggregate state schema change hole apni purono snapshot truncate ba version-bump kore fele dite paren; system automatically event log theke fresh state compute korbe.

### 3.4 Read Models & Projections

Projection holo ekta pure left-fold function: `new_read_state = apply(current_read_state, event)`. Event stream theke apni joto khushi alada read model banate paren:

- **Operational Summary View (PostgreSQL):** Account balance, last 10 transactions, status — single-row lookup (`< 3ms`).
- **Search Index (Elasticsearch):** Customer name, merchant category, notes — full-text ar faceted filtering.
- **Analytics / Fraud View (ClickHouse / Timescale):** Hourly withdrawal velocity per account.
- **Hot Cache (Redis):** Real-time balance lookup for card authorization gateways.

**Projection Types:**

- **Inline (Synchronous) Projection:** Same database transaction-e event append + read table update hoy. Strong consistency dey, kintu write latency baray ar write DB-er sathe tightly coupled thake. Shudhu critical same-DB views (jemon unique email registry) er jonno bhalo.
- **Async (Catch-Up) Projection:** Separate worker process `projection_checkpoints` table-e tar `last_global_position` track kore. Poll/stream kore batch-e (jemon 100 events/batch) read model update kore ar same transaction-e checkpoint advance kore. Crash hole exact checkpoint theke resume kore.

**Idempotency in Projections:** Network retry ba worker restart-er karone ek-i event duibar deliver hote pare (at-least-once delivery; dekhun [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)). Tai projection handler **strictly idempotent** hote hobe. `global_position` check (`WHERE last_applied_position < $event_pos`) ba `INSERT ... ON CONFLICT DO NOTHING` use korle duplicate event apply hoye balance double-count howar kono chance thake na.

### 3.5 Rebuilding Projections Without Downtime

Event Sourcing-er shobcheye boro superpower holo **time travel ar zero-data-loss evolution**. Dhorun 1 bochor por product manager bollo: "Amader notun Fraud Risk Score dashboard lagbe ja user-er last 6 masher failed withdrawal pattern dekhabe." Traditional CRUD-e oi historical data hariye geche. Event Sourcing-e apni ekta notun projection likhe `global_position = 0` theke replay korlei 6 masher data materialize hoye jabe!

Kintu production-e 50 million events rebuild korte gele **downtime** dewa jabe na. Standard pattern holo **Blue-Green Projection Rebuild**:

1. **Create Shadow Table / Index:** Production `account_summary_v1` live thakbe ar purono worker oke update korte thakbe. Notun code deploy hoye `account_summary_v2` (ba Elasticsearch index `accounts_v2`) create korbe.
2. **Backfill Catch-Up:** Notun worker `projection_name = 'account_summary_v2'` niye `global_position = 0` theke batch-e (jemon 2,000 events/batch, bulk upsert) replay shuru korbe. Read replica ba dedicated IOPS budget use korte hobe jeno live write store degrade na hoy.
3. **Verify Parity & Lag:** Backfill live tip-er kache chole ashle (`lag < 100 events`), automated parity checker `v1` ar `v2`-er sample row compare korbe.
4. **Atomic Cutover:** Query API feature flag ba Postgres view/alias (`CREATE OR REPLACE VIEW account_summary AS SELECT * FROM account_summary_v2`) flip kore traffic `v2`-te switch korbe.
5. **Cleanup:** 24–48 ghonta soak period-er por `v1` worker stop kore purono table drop kora hoy.

**Critical Warning During Replay:** Replay chola kalin side-effect (email pathano, webhook fire kora, payment gateway call kora) **NEVER** projection-er moddhe rakhben na! Nahole 10 million event replay korle customer-der kache 10 million purono email chole jabe. Side effects alada Process Manager / Saga worker handle korbe shudhu live events-er jonno.

### 3.6 Eventual Consistency of the Read Side

Async projection-er karone write complete howar por read model update hote **50ms theke 500ms** (load spike-e kichukkhon 2–5 seconds) lagte pare. Er fole classical **Read-Your-Own-Writes (RYOW) anomaly** dekha dey: user taka deposit korlo, API `200 OK` dilo, browser refresh korlo, kintu read model ekhono purono balance dekhacche! User panic kore abar deposit button click kore.

Ei problem solve korar 4 ta battle-tested pattern (aro theory-r jonno dekhun [Consistency Models](/track-09-distributed-systems/03-consistency-models)):

```mermaid
sequenceDiagram
    participant U as Client App
    participant C as Command API
    participant ES as Event Store
    participant PW as Projection Worker
    participant Q as Query API
    participant RM as Read Model

    U->>C: POST /accounts/42/deposit (5000 BDT)
    C->>ES: Append MoneyDeposited (stream_v=11, global_pos=9042)
    ES-->>C: Committed (global_pos=9042)
    C-->>U: 202 Accepted (X-Event-Position: 9042)

    par Async Projection
        ES->>PW: Deliver event global_pos=9042
        PW->>RM: Upsert balance + set last_pos=9042
    and Client Read-Your-Own-Writes
        U->>Q: GET /accounts/42?min_pos=9042
        Q->>RM: Select row where id=42
        RM-->>Q: Row (last_pos=9041, stale)
        Note over Q: Wait 50ms backoff and retry
        Q->>RM: Select row where id=42
        RM-->>Q: Row (last_pos=9042, fresh)
        Q-->>U: 200 OK (Updated Balance)
    end
```

1. **Position Token / Causal Barrier (Recommended):** Command response-e `global_position` (ba `stream_version`) return korun (`X-Event-Position: 9042`). Client poroborti `GET` request-e `?min_pos=9042` pathay. Query API read model-er `last_applied_position` check kore — jodi `< 9042` hoy, tahole short bounded wait (jemon 3 retries x 50ms, total max 150ms) kore fresh row return kore. Timeout hole staleness header (`X-Read-Stale: true`) soho response dey.
2. **Optimistic UI Updates:** Command `202 Accepted` hole client-side state immediately expected new balance/item render kore. Background polling ba WebSocket/SSE notification ashle real projection data diye reconcile kore.
3. **Return Command Result for Single-Entity Views:** Write API jodi already aggregate memory-te rehydrate korei thake, tahole response body-tei updated resource summary return kore dewa jay — client-er immediate `GET` korar dorkar pore na.
4. **Synchronous Projection for Critical Paths:** Shudhu je view-te eventual consistency legally ba UX-wise unacceptable (jemon user login-er por email uniqueness check), shekhane same-transaction inline projection use korun.

### 3.7 When NOT to Use Event Sourcing

Eta system design interview ar real production-e shobcheye critical judgment call. Event Sourcing khub attractive shonay, kintu 85–90% business application-er jonno eta **over-engineering**.

Event Sourcing avoid korun jokhon:

- **Simple CRUD Domains:** User profile settings, CMS blog posts, configuration flags, product description edits — ekhane rich domain invariants ba temporal audit query lage na. Standard relational table + audit log trigger onek shohoj ar cheap.
- **Strict Global Strong Consistency Required Everywhere:** Jokhon user-der cross-aggregate instant query lagbe (jemon global uniqueness across 10M users without async lag) ar eventual consistency business-e zero tolerance rakhe.
- **High-Frequency Ephemeral State / Overwrites:** Real-time GPS coordinates every second, mouse cursor positions, IoT telemetry metrics — egulo time-series data ([Time-Series Databases](/track-06-nosql-specialized-stores/06-time-series-databases)), domain aggregate event stream noy.
- **Small Team or Tight MVP Deadline:** Event Sourcing mane upcasting pipelines, idempotent projections, blue-green rebuild tooling, ar dead-letter handling. 3-jon developer-er startup MVP-te eta delivery speed 2–3x slow kore debe.
- **Unstable / Rapidly Pivoting Domain Model:** Product-market fit-er age business concept prottek shoptah-e change hole immutable event schema maintain kora nightmare hoye daray.

## 4. Practical Examples (Code / SQL / Config)

Niche tinta production-ready example dewa holo: PostgreSQL 16 Event Store schema, TypeScript Aggregate + Snapshot command handler, ar idempotent Catch-Up Projection worker with Read-Your-Own-Writes support.

### Example 1: PostgreSQL 16 Event Store, Snapshots & Checkpoints Schema

Ei schema-te `events` table append-only design kora hoyeche. `UNIQUE (stream_id, stream_version)` database level-e optimistic concurrency guarantee kore, ar `global_position BIGSERIAL` projection worker-der jonno deterministic total ordering dey.

```sql
-- PostgreSQL 16: Production Event Store + Snapshot + Read Model Schema

CREATE TABLE events (
    global_position  BIGSERIAL PRIMARY KEY,
    event_id         UUID NOT NULL UNIQUE,
    stream_id        TEXT NOT NULL,
    stream_type      TEXT NOT NULL,
    stream_version   INTEGER NOT NULL CHECK (stream_version > 0),
    event_type       TEXT NOT NULL,
    schema_version   SMALLINT NOT NULL DEFAULT 1,
    payload          JSONB NOT NULL,
    metadata         JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Enforces optimistic concurrency: two concurrent writers cannot claim the same version
    CONSTRAINT uq_events_stream_version UNIQUE (stream_id, stream_version)
);

-- Fast aggregate rehydration: fetch delta events after a snapshot version
CREATE INDEX idx_events_stream_lookup
    ON events (stream_id, stream_version ASC);

-- Fast filtered catch-up subscriptions by stream_type
CREATE INDEX idx_events_type_global_pos
    ON events (stream_type, global_position ASC);

-- Disposable snapshot cache to bound aggregate rehydration time
CREATE TABLE snapshots (
    stream_id        TEXT PRIMARY KEY,
    stream_type      TEXT NOT NULL,
    stream_version   INTEGER NOT NULL CHECK (stream_version > 0),
    state            JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Projection offset tracking (one row per independent projection worker)
CREATE TABLE projection_checkpoints (
    projection_name  TEXT PRIMARY KEY,
    last_position    BIGINT NOT NULL DEFAULT 0,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Denormalized Read Model optimized for fast account dashboard queries
CREATE TABLE rm_account_summary (
    account_id             TEXT PRIMARY KEY,
    owner_name             TEXT NOT NULL,
    balance_cents          BIGINT NOT NULL DEFAULT 0,
    tx_count               INTEGER NOT NULL DEFAULT 0,
    status                 TEXT NOT NULL,
    last_global_position   BIGINT NOT NULL DEFAULT 0,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

**Keno eta kaj kore:** `rm_account_summary` table-e `last_global_position` column rakha hoyeche duita karone: (1) projection handler-e idempotency guard (`WHERE last_global_position < $new_pos`), ar (2) Query API-te Read-Your-Own-Writes version barrier check korar jonno.

### Example 2: TypeScript Aggregate, Optimistic Concurrency & Snapshotting

Ei TypeScript command handler-e amra `BankAccount` aggregate load korchi snapshot + delta events diye, invariant check korchi, optimistic lock conflict hole bounded retry korchi, ar prottek `SNAPSHOT_INTERVAL` (50) events por automatically snapshot write korchi.

```ts
import { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";

const SNAPSHOT_INTERVAL = 50;
const MAX_CONCURRENCY_RETRIES = 3;
const PG_UNIQUE_VIOLATION = "23505";

export type AccountEvent =
  | { type: "AccountOpened"; payload: { ownerName: string; initialCents: number } }
  | { type: "MoneyDeposited"; payload: { amountCents: number; referenceId: string } }
  | { type: "MoneyWithdrawn"; payload: { amountCents: number; referenceId: string } };

interface AccountState {
  accountId: string;
  ownerName: string;
  balanceCents: number;
  status: "OPEN" | "CLOSED";
  version: number;
}

export class ConcurrencyConflictError extends Error {
  constructor(streamId: string, expectedVersion: number) {
    super(`Concurrency conflict on stream ${streamId} at expected version ${expectedVersion}`);
    this.name = "ConcurrencyConflictError";
  }
}

export class InsufficientFundsError extends Error {
  constructor(balanceCents: number, requestedCents: number) {
    super(`Insufficient funds: balance=${balanceCents}, requested=${requestedCents}`);
    this.name = "InsufficientFundsError";
  }
}

// Pure state transition function: deterministic replay for both live commands and snapshots
function applyEvent(state: AccountState, event: AccountEvent, version: number): AccountState {
  switch (event.type) {
    case "AccountOpened":
      return {
        ...state,
        ownerName: event.payload.ownerName,
        balanceCents: event.payload.initialCents,
        status: "OPEN",
        version,
      };
    case "MoneyDeposited":
      return { ...state, balanceCents: state.balanceCents + event.payload.amountCents, version };
    case "MoneyWithdrawn":
      return { ...state, balanceCents: state.balanceCents - event.payload.amountCents, version };
  }
}

async function loadAggregate(client: PoolClient, accountId: string): Promise<AccountState> {
  // Step 1: Try loading latest snapshot first
  const snapRes = await client.query<{ stream_version: number; state: AccountState }>(
    `SELECT stream_version, state FROM snapshots WHERE stream_id = $1`,
    [accountId]
  );

  let state: AccountState = snapRes.rows[0]?.state ?? {
    accountId,
    ownerName: "",
    balanceCents: 0,
    status: "OPEN",
    version: 0,
  };
  const fromVersion = snapRes.rows[0]?.stream_version ?? 0;

  // Step 2: Fetch only delta events newer than the snapshot
  const eventsRes = await client.query<{
    stream_version: number;
    event_type: AccountEvent["type"];
    payload: Record<string, unknown>;
  }>(
    `SELECT stream_version, event_type, payload
       FROM events
      WHERE stream_id = $1 AND stream_version > $2
      ORDER BY stream_version ASC`,
    [accountId, fromVersion]
  );

  for (const row of eventsRes.rows) {
    const evt = { type: row.event_type, payload: row.payload } as AccountEvent;
    state = applyEvent(state, evt, row.stream_version);
  }
  return state;
}

export async function withdrawMoney(
  pool: Pool,
  accountId: string,
  amountCents: number,
  referenceId: string
): Promise<{ globalPosition: number; streamVersion: number }> {
  if (amountCents <= 0) {
    throw new Error("Withdrawal amount must be positive");
  }

  for (let attempt = 1; attempt <= MAX_CONCURRENCY_RETRIES; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await loadAggregate(client, accountId);

      if (current.version === 0) {
        throw new Error(`Account ${accountId} does not exist`);
      }
      if (current.balanceCents < amountCents) {
        throw new InsufficientFundsError(current.balanceCents, amountCents);
      }

      const nextVersion = current.version + 1;
      const newEvent: AccountEvent = {
        type: "MoneyWithdrawn",
        payload: { amountCents, referenceId },
      };

      const insertRes = await client.query<{ global_position: string }>(
        `INSERT INTO events (event_id, stream_id, stream_type, stream_version, event_type, payload)
         VALUES ($1, $2, 'BankAccount', $3, $4, $5)
         RETURNING global_position`,
        [randomUUID(), accountId, nextVersion, newEvent.type, JSON.stringify(newEvent.payload)]
      );

      // Persist a fresh snapshot every SNAPSHOT_INTERVAL events
      if (nextVersion % SNAPSHOT_INTERVAL === 0) {
        const updatedState = applyEvent(current, newEvent, nextVersion);
        await client.query(
          `INSERT INTO snapshots (stream_id, stream_type, stream_version, state)
           VALUES ($1, 'BankAccount', $2, $3)
           ON CONFLICT (stream_id)
           DO UPDATE SET stream_version = EXCLUDED.stream_version,
                         state = EXCLUDED.state,
                         created_at = NOW()`,
          [accountId, nextVersion, JSON.stringify(updatedState)]
        );
      }

      await client.query("COMMIT");
      return {
        globalPosition: Number(insertRes.rows[0].global_position),
        streamVersion: nextVersion,
      };
    } catch (err: unknown) {
      await client.query("ROLLBACK");
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === PG_UNIQUE_VIOLATION) {
        if (attempt === MAX_CONCURRENCY_RETRIES) {
          throw new ConcurrencyConflictError(accountId, attempt);
        }
        // Retry with fresh state on optimistic lock collision
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }

  throw new ConcurrencyConflictError(accountId, MAX_CONCURRENCY_RETRIES);
}
```

**Key Detail:** `withdrawMoney` return kore `globalPosition` — ei number-tai Command API response header (`X-Event-Position`) e pathano hoy jeno client tar immediate read query-te causal consistency wait korte pare.

### Example 3: Idempotent Catch-Up Projection Worker & RYOW Query Handler

Nicher code-e duto part ache: (1) ekta catch-up projection worker je `projection_checkpoints` theke batch-e event read kore `rm_account_summary` update kore atomic transaction-e, ar (2) ekta Query handler je `minPosition` parameter diye Read-Your-Own-Writes guarantee dey.

```ts
import { Pool } from "pg";

const PROJECTION_NAME = "account_summary_v1";
const BATCH_SIZE = 200;
const RYOW_MAX_ATTEMPTS = 4;
const RYOW_POLL_DELAY_MS = 50;

interface StoredEventRow {
  global_position: string;
  stream_id: string;
  event_type: string;
  payload: Record<string, unknown>;
}

// Runs in a background loop; processes one batch atomically with its checkpoint
export async function runProjectionBatch(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Ensure checkpoint row exists and lock it to prevent duplicate worker runners
    await client.query(
      `INSERT INTO projection_checkpoints (projection_name, last_position)
       VALUES ($1, 0) ON CONFLICT DO NOTHING`,
      [PROJECTION_NAME]
    );

    const cpRes = await client.query<{ last_position: string }>(
      `SELECT last_position FROM projection_checkpoints
        WHERE projection_name = $1 FOR UPDATE`,
      [PROJECTION_NAME]
    );
    const lastPos = Number(cpRes.rows[0].last_position);

    const eventsRes = await client.query<StoredEventRow>(
      `SELECT global_position, stream_id, event_type, payload
         FROM events
        WHERE stream_type = 'BankAccount' AND global_position > $1
        ORDER BY global_position ASC
        LIMIT $2`,
      [lastPos, BATCH_SIZE]
    );

    if (eventsRes.rows.length === 0) {
      await client.query("COMMIT");
      return 0;
    }

    let maxPos = lastPos;
    for (const row of eventsRes.rows) {
      const pos = Number(row.global_position);
      maxPos = pos;

      if (row.event_type === "AccountOpened") {
        await client.query(
          `INSERT INTO rm_account_summary
             (account_id, owner_name, balance_cents, tx_count, status, last_global_position)
           VALUES ($1, $2, $3, 0, 'OPEN', $4)
           ON CONFLICT (account_id) DO NOTHING`,
          [row.stream_id, String(row.payload.ownerName), Number(row.payload.initialCents), pos]
        );
      } else if (row.event_type === "MoneyDeposited" || row.event_type === "MoneyWithdrawn") {
        const delta =
          row.event_type === "MoneyDeposited"
            ? Number(row.payload.amountCents)
            : -Number(row.payload.amountCents);

        // Guard with last_global_position < $3 to guarantee strict idempotency
        await client.query(
          `UPDATE rm_account_summary
              SET balance_cents = balance_cents + $1,
                  tx_count = tx_count + 1,
                  last_global_position = $3,
                  updated_at = NOW()
            WHERE account_id = $2 AND last_global_position < $3`,
          [delta, row.stream_id, pos]
        );
      }
    }

    // Advance checkpoint in the exact same transaction as the read model mutations
    await client.query(
      `UPDATE projection_checkpoints
          SET last_position = $1, updated_at = NOW()
        WHERE projection_name = $2`,
      [maxPos, PROJECTION_NAME]
    );

    await client.query("COMMIT");
    return eventsRes.rows.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Query Handler supporting Read-Your-Own-Writes via bounded polling on minPosition
export async function getAccountSummary(
  pool: Pool,
  accountId: string,
  minPosition = 0
): Promise<{ data: Record<string, unknown> | null; stale: boolean }> {
  for (let attempt = 1; attempt <= RYOW_MAX_ATTEMPTS; attempt++) {
    const res = await pool.query<{
      account_id: string;
      owner_name: string;
      balance_cents: string;
      tx_count: number;
      status: string;
      last_global_position: string;
    }>(
      `SELECT account_id, owner_name, balance_cents, tx_count, status, last_global_position
         FROM rm_account_summary
        WHERE account_id = $1`,
      [accountId]
    );

    const row = res.rows[0];
    const currentPos = row ? Number(row.last_global_position) : 0;

    if (row && currentPos >= minPosition) {
      return { data: row, stale: false };
    }

    if (attempt < RYOW_MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, RYOW_POLL_DELAY_MS));
    } else {
      return { data: row ?? null, stale: minPosition > currentPos };
    }
  }
  return { data: null, stale: true };
}
```

**Production Note:** `SELECT ... FOR UPDATE` on `projection_checkpoints` ensure kore jodi Kubernetes rolling deploy-er shomoy duita worker instance eksathe chole, taholeo ekta worker lock pabe ar arekta wait korbe — fole out-of-order batch processing hobe na.

## 5. System Designer's Trade-offs

CQRS ar Event Sourcing ekta binary "all-or-nothing" choice noy. System designer hishebe apnake workload profile, audit requirement, ar team maturity dekhe right tier select korte hobe.

| Dimension | Traditional CRUD | Code-Level CQRS (Shared DB) | CQRS (Separate Read/Write DBs) | Full CQRS + Event Sourcing |
| :--- | :--- | :--- | :--- | :--- |
| **Write Model** | Normalized tables (`UPDATE` in place) | ORM / Domain aggregate (`UPDATE` in place) | Normalized Primary DB + Outbox/CDC | Append-only Event Store + Snapshots |
| **Read Scaling** | Limited by primary DB locks & JOINs | Moderate (optimized read SQL / views) | High (independent read DBs, Elasticsearch, Redis) | Very High (unlimited polyglot read models) |
| **Audit & Temporal Queries** | Lost on overwrite (needs extra audit table) | Lost on overwrite | Lost unless CDC log retained | Native 100% lossless history & time travel |
| **Read Consistency** | Strong (same DB) | Strong (same DB) | Eventual (typical lag 50ms–500ms) | Eventual (typical lag 50ms–500ms) |
| **Schema Evolution** | Standard SQL `ALTER TABLE` migrations | Standard SQL migrations | SQL migrations + CDC mapping sync | Hard — immutable events require upcasters |
| **Operational Complexity** | Low | Low–Medium | Medium–High (CDC, lag monitoring) | High (snapshots, replays, poison pills, GDPR) |
| **Best Use Case** | Admin panels, CRUD SaaS, MVPs | Medium apps with complex read views | Read-heavy e-commerce, search + feeds | Financial ledgers, trading, audit-critical domains |

### When to Use

- **Use CQRS (without Event Sourcing)** jokhon read-to-write ratio extreme (jemon `50:1` ba `100:1`), read query-r shape write schema-r theke completely alada (jemon search + analytics + flat feed), ar independent scaling dorkar.
- **Use Event Sourcing + CQRS** jokhon full immutable audit trail business/legal requirement (fintech ledger, insurance claims, inventory accounting), past state reconstruction ("what was the portfolio value on Jan 15 at 14:00?") dorkar, ba future-e notun read models historical data theke build korar dorkar thake.
- **Apply Per Bounded Context:** Puro company-r shob microservice-e Event Sourcing na chaliye shudhu core ledger ba order bounded context-e apply korun ([Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)).

### When NOT to Use

- **Simple CRUD & Low-Complexity Domains:** User profile, blog CMS, settings, static catalogs — event store maintain korar cost benefit-er cheye 10x beshi.
- **No Tolerance for Eventual Consistency:** Jodi prottekta UI screen-e cross-aggregate strong consistency lage ar team position-token / optimistic UI build korar budget na rakhe.
- **Frequent Bulk Deletes / Data Retention Churn:** GDPR right-to-erasure ba frequent hard-delete requirement thakle immutable log-e crypto-shredding implement korte hoy, ja extra key-management overhead ane.
- **Early-Stage Unstable Domain:** Domain events constantly change hole prottek sprint-e upcaster boilerplate likhte likhte velocity crash korbe.

### Pros

- **Independent Read/Write Optimization:** Write side high-throughput sequential appends kore, read side zero-JOIN pre-computed views serve kore.
- **Zero Information Loss:** Prottekta business fact preserve hoy — production bug-er root cause exact event sequence replay kore 100% reproduce kora jay.
- **Polyglot Read Models:** Ek-i event stream theke Postgres, Elasticsearch, ar Redis simultaneously feed kora jay kono dual-write inconsistency chara.
- **Future-Proof Analytics:** Aajke je question apni bhabenni, 1 bochor por notun projection likhe purono event theke answer bar korte parben.

### Cons

- **Eventual Consistency Friction:** Client UX, cache invalidation, ar integration tests shob kichute stale read edge case handle korte hoy.
- **Schema Evolution Pain:** Purono event mutate kora jay na; field rename ba split korle permanent upcasting layer maintain korte hoy.
- **Operational Overhead:** Projection lag alerting, dead-letter queue handling, blue-green rebuild automation, ar snapshot pruning build o maintain korte hoy.
- **Steep Learning Curve:** Team-er shob engineer-ke aggregate boundaries, idempotent projections, ar optimistic concurrency bujhte hoy.

### Alternatives

- **CRUD + PostgreSQL Read Replicas + Materialized Views:** 80% read-scaling problem solve kore zero eventual-consistency code changes chara (dekhun [Database Replication](/track-05-database-internals-scaling/02-replication)).
- **CRUD + Append-Only Audit Log Table (or Triggers):** Jodi shudhu compliance audit trail dorkar hoy kintu event replay ba time-travel state rehydration na lage, tahole standard CRUD + audit table onek simpler.
- **CRUD + Transactional Outbox / CDC (Debezium):** Write state traditional table-e rakhen, ar CDC stream diye Elasticsearch / analytics read models populate korun — CQRS-er 90% benefit paben Event Sourcing-er complexity chara ([Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Production-e CQRS ar Event Sourcing chalale nicher 5 ta pitfall shobcheye beshi incident toiri kore.

### Pitfall 1: Event Schema Evolution Nightmare (Breaking Deserialization)

- **Symptom:** Notun release deploy korar por aggregate load ba projection rebuild crash korche `TypeError: Cannot read properties of undefined` niye, karon 2 bochor ager event-e `currency` field chilo na ba `amount` string theke integer cents-e change hoyeche.
- **Root cause:** Event store-er purono event immutable — SQL migration-er moto `ALTER TABLE` kore purono JSON payload update kora jay na. Developer-ra new schema assume kore purono version handle koreni.
- **Fix:** (1) Additive, backward-compatible changes prefer korun (optional fields with defaults; dekhun [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)). (2) Event metadata-te explicit `schema_version` store korun ar read boundary-te pure **Upcaster** pipeline (`v1 -> v2 -> v3`) chalay current in-memory format-e transform korun. (3) Breaking semantic change hole purono event modify na kore notun event type (`MoneyWithdrawnV2`) introduce korun.

### Pitfall 2: Unbounded Event Streams Without Snapshots

- **Symptom:** Ekta power-user ba high-volume merchant account-er API latency dhire dhire 20ms theke 2.5s e chole geche, ar Node.js / Go pod-e OOMKill hocche jokhon oi account-e command ashe.
- **Root cause:** Aggregate-er stream-e 120,000+ event joma hoyeche, ar snapshot na thakay prottekta command-e 120,000 JSON row DB theke load kore memory-te replay korte hocche.
- **Fix:** (1) Prottek `N` events (typically 50–100) por async ba inline snapshot save korun. (2) Aro bhalo design: **Closing the Books** pattern — daily/monthly accounting period shesh hole ekta new stream (`account-42-2026-03`) start korun opening balance event niye, jeno kono single stream kokhonoi unbounded na hoy.

### Pitfall 3: Broken UX from Stale Read Models (Missing Read-Your-Own-Writes)

- **Symptom:** User order place ba fund transfer korar 100ms por dashboard redirect hole purono state dekhe, bhabhe transaction fail koreche, ar abar submit button click kore duplicate charge toiri kore.
- **Root cause:** Async projection worker-e 300ms–2s replication lag chilo, ar frontend blind `GET` kore stale read model render koreche.
- **Fix:** (1) Prottekta mutating command-e client-generated `Idempotency-Key` enforce korun jeno double click safe hoy ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)). (2) Command response-e `global_position` return kore Query API-te bounded `min_pos` wait barie din, ar frontend-e optimistic UI state dekhay.

### Pitfall 4: Projection Poison Pill & Replay Storm

- **Symptom:** Ekta single malformed event-er karone projection worker crash-loop-e pore geche. Puro read side 45 minute dhore stale, ar lag 500,000 events-e poucheche.
- **Root cause:** Catch-up projection strict sequential order-e `global_position` advance kore; ekta unhandled exception batch rollback korle same event bar bar retry hoye puro pipeline block kore dey.
- **Fix:** (1) Transient DB error ar permanent deserialization/logic error alada korun. (2) Bounded retries-er por failing event-ke structured **Dead-Letter Table (DLQ)** te stream ID soho park korun (ba oi specific aggregate stream-ke quarantine korun) jeno baki healthy streams-er projection thamte na hoy, ar instant PagerDuty alert fire korun. (3) Replay-er shomoy batch size throttle korun ar dedicated read replica use korun jeno primary write DB IOPS exhaust na hoy.

### Pitfall 5: GDPR "Right to Be Forgotten" vs Immutable Event Log

- **Symptom:** EU customer GDPR Article 17 deletion request pathiyeche, kintu legal audit fail korche karon user-er email, phone, ar address 500 ta immutable historical event-er moddhe plain JSON-e lekha ache.
- **Root cause:** PII (Personally Identifiable Information) directly append-only event payload-e store kora hoyeche, jekhane row update/delete kora architecture-er rule break kore.
- **Fix:** **Crypto-Shredding** pattern use korun: prottek user-er jonno ekta dedicated encryption key (DEK) separate key store / KMS-e rakhun ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)). Event payload-er PII fields oi user-er DEK diye encrypt kore store korun. User deletion request korle shudhu oi user-er DEK permanently delete kore din — event log 100% immutable thakbe, kintu encrypted PII permanently unrecoverable (cryptographically erased) hoye jabe.

### 1-Minute Cheat Sheet

- **CQRS != Event Sourcing:** CQRS mane write path ar read path alada kora; Event Sourcing mane state overwrite na kore immutable event log store kora. CQRS eka use kora jay, kintu Event Sourcing-er sathe pray shobshomoy CQRS lage.
- **Command vs Event:** Command holo imperative intent (`WithdrawMoney`) ja reject hote pare; Event holo past-tense immutable fact (`MoneyWithdrawn`) ja kokhonoi edit ba delete hoy na.
- **Optimistic Concurrency:** Event Store-e `UNIQUE (stream_id, stream_version)` constraint concurrent write race condition lock-free vabe catch kore; conflict hole reload kore retry korun.
- **Snapshots Are Caches:** Prottek 50–100 events por snapshot rakhle aggregate load O(N) theke O(K) hoye jay. Snapshot disposable — event log-i ekmatro source of truth.
- **Idempotent Projections:** At-least-once delivery handle korte read model-e `last_global_position` guard rakhun ar read table + checkpoint update ek-i atomic transaction-e korun.
- **Zero-Downtime Rebuilds:** Notun read model ba bug fix-er jonno **Blue-Green Rebuild** korun — `v2` shadow table backfill kore parity verify kore atomic view/flag cutover din.
- **Never Trigger Side Effects in Projections:** Email, webhook, ba payment call projection-e rakhle replay-er shomoy disaster hobe; side effects alada Process Manager-e rakhun.
- **Solve Eventual Consistency UX:** Command theke `global_position` return kore Query API-te bounded `min_pos` causal wait + client optimistic UI + `Idempotency-Key` combine korun.
- **Handle Schema & GDPR Early:** Event schema evolve korte explicit `schema_version` + pure Upcasters use korun; immutable log-e PII delete korte per-user **Crypto-Shredding** use korun.
- **Default to CRUD First:** Simple CRUD, unstable MVP domain, ba small team-e Event Sourcing avoid korun — age Code-Level CQRS ba Outbox/CDC consider korun.
