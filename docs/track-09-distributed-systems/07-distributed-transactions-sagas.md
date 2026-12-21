---
title: "Distributed Transactions & Sagas"
description: "Master 2PC, 3PC, Saga orchestration vs choreography, compensating transactions, TCC, and semantic isolation across microservices."
---

# Distributed Transactions & Sagas

> Single database e `BEGIN ... COMMIT` diye atomicity paoa shohoj, kintu jokhon ekta order place korte Payment, Inventory, ar Shipping — tin-ta alada microservice ar tin-ta alada database touch korte hoy, tokhon atomic consistency rakha distributed systems er shobcheye kothin problem hoye daray. Ei module e apni shikhben kivabe 2PC, 3PC, Saga, ar TCC diye multi-service transaction design korte hoy ebong production e isolation anomaly theke bachte hoy.

**Prerequisites:** [Transactions and Isolation](/track-04-relational-databases/03-transactions-and-isolation) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) · [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)

## 1. Core Intuition & Problem Statement

Monolith architecture e jokhon shob table ekta PostgreSQL instance er moddhe thake, tokhon ACID transaction paoa trivial. Apni ekta `BEGIN` block e user er balance debit koren, `inventory` table theke stock koman, ar `orders` table e row insert koren. Kono step fail korle database engine Write-Ahead Log (WAL) roll back kore shob kichu ager obosthay firiye ane — kono partial state baire leak hoy na.

Microservices architecture (dekhun [Monolith vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)) e database-per-service pattern follow korle ei luxury harie jay. Dhorun ekta e-commerce checkout flow:

1. **Order Service** (PostgreSQL) order create kore.
2. **Payment Service** (PostgreSQL + Stripe gateway) customer er card theke USD 120 charge kore.
3. **Inventory Service** (MySQL) SKU stock 1 unit komay.
4. **Shipping Service** (DynamoDB) courier pickup schedule kore.

Ekhane kono ekta single database engine nei je 4-ta independent data store er upor shared ACID lock dhorte pare. Ebar bhabun ki hoy jokhon Payment succeed hoye USD 120 kete ney, kintu thik 20 millisecond por Inventory Service `OUT_OF_STOCK` return kore othoba network timeout e crash kore.

### The Real-World Analogy

Ekta international travel booking er kotha bhabun. Apni Dhaka theke Tokyo jaben: Flight book korlen Biman er kache, Hotel book korlen Tokyo te, ar Car rental korlen Toyota te. Tin-ta vendor alada company; tader moddhe kono global locking system nei. Flight confirm hoye gelo, Hotel o confirm holo, kintu Car rental sold out! Ekhon ki korben? Apni time machine diye Flight booking er history muche dite parben na. Apnake manually Hotel cancel korte hobe (cancellation receipt ashbe) ar Flight refund request korte hobe. Ei "reverse action" ta holo **compensating transaction**, ar puro multi-step trip booking protocol tai holo **Saga** er core intuition.

### What Breaks Without Distributed Transaction Patterns

Proper coordination chara multi-service writes e char dhoroner severe production failure dekha jay:

- **Partial failure and ghost charges:** Customer er taka kete jay kintu order create hoy na, ba order `CONFIRMED` dekhaileo stock reserve hoy na (overselling).
- **Silent data divergence:** Service A er state ar Service B er state permanently out-of-sync hoye jay; nightly reconciliation script chalaileo millions of rows milano mushkil hoye pore.
- **Indefinite resource lockup:** Naive synchronous locking use korle ekta downstream service slow hole (jemon p99 latency 40ms theke 2.5s e jump korle) connection pool ar row lock exhausted hoye cascading outage ghote.
- **Double execution on retries:** Network timeout mane failure noy — Payment Service hoyto charge kore feleche, kintu response harie geche. Retry korle idempotency chara customer duibar charged hoye jabe.

Real-world systems e ei problem protidin face korte hoy: Uber trip billing ar driver payout, Stripe cross-ledger transfers ([Payment System](/track-15-case-studies/10-payment-system)), airline GDS reservations, ar high-concurrency flash sales ([Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale)).

## 2. Architecture & Visual Diagram

Distributed transactions solve korar duita fundamental philosophy ache: **pessimistic atomic commit** (2PC, 3PC) jekhane shob participant agree na kora porjonto lock dhore rakha hoy, ebong **optimistic eventual consistency** (Saga, TCC) jekhane protiti service local transaction commit kore fele ar failure hole compensating action chalay.

Nicher diagram e dekha jacche kivabe ekta **Orchestrated Saga** happy path e forward steps execute kore ebong failure er somoy reverse order e compensating transactions run kore.

```mermaid
sequenceDiagram
    participant C as Client
    participant O as Order Orchestrator
    participant P as Payment Service
    participant I as Inventory Service
    participant S as Shipping Service

    C->>O: POST /orders (idempotencyKey)
    O->>O: Create order status PENDING
    O->>P: Authorize and Charge Payment
    P-->>O: PaymentCaptured (txId)
    O->>I: Reserve Stock (sku, qty)
    I-->>O: OutOfStockError
    Note over O,P: Failure detected - trigger backward compensation
    O->>P: Refund Payment (txId, compKey)
    P-->>O: PaymentRefunded
    O->>O: Update order status REJECTED
    O-->>C: 409 Conflict (Order Rejected)
```

### Walkthrough of the Architecture

1. **Semantic Lock at Entry:** Client jokhon `POST /orders` pathay, `Order Orchestrator` agei order ta `PENDING` status e local database e save kore. Ei `PENDING` flag ekta semantic lock hishebe kaj kore jate onno kono concurrent process (jemon cancel ba invoice job) incomplete order ta niye kaj na kore.
2. **Forward Execution (Local Transactions):** Orchestrator sequence onujayi `Payment Service` ke call kore. Payment Service nijer local ACID transaction commit kore taka kete ney ebong `PaymentCaptured` return kore. Kono cross-service database lock ekhane dhore rakha hoy na.
3. **Failure Trigger:** Next step e `Inventory Service` stock reserve korte giye `OutOfStockError` return kore.
4. **Backward Compensation:** Orchestrator state machine `COMPENSATING` state e chole jay ebong ager shob completed step ke reverse order e undo kore — ekhane `Payment Service` e `Refund Payment` pathay. Notice korun: refund ta database rollback noy, borong ekta notun forward financial entry ja previous charge er business effect negate kore.
5. **Terminal State:** Compensation complete hole order `REJECTED` mark hoy ebong client clear error response pay. Shob communication idempotency key diye protected thake jate network retry te double refund na hoy.

## 3. Deep Dive & Working Mechanism

Ekhon amra protiti distributed transaction protocol er internal mechanics, state transitions, latency cost, ar failure edge case step-by-step dissect korbo.

### 3.1 Two-Phase Commit (2PC) and the Blocking Problem

**Two-Phase Commit (2PC)** holo classic atomic commit protocol (XA / JTA standard e PostgreSQL `PREPARE TRANSACTION`, MySQL XA, ebong distributed SQL engines e use hoy). Ekhane duita role thake: ekjon **Coordinator** (Transaction Manager) ar multiple **Participants** (Resource Managers / DB shards).

#### Phase 1: Prepare (Voting Phase)

1. Coordinator ekta global transaction ID (`XID`) generate kore ar shob participant ke `PREPARE(XID)` pathay.
2. Protiti participant local transaction er shob work execute kore, row/table locks acquire kore, constraint check kore, ebong redo/undo log **disk e `fsync` kore** (WAL durable write).
3. Jodi shob thik thake, participant `VOTE_COMMIT` (Yes) reply dey. Ei muhurte participant **promise** koreche je se commit korte parbe — even if it crashes and restarts. Konokichu fail korle se local rollback kore `VOTE_ABORT` (No) pathay.

#### Phase 2: Commit or Abort (Decision Phase)

1. Coordinator shob participant er vote collect kore. Jodi **100% participant** `VOTE_COMMIT` dey, Coordinator agey nijer local WAL e `DECISION_COMMIT` record `fsync` kore (eta **commit point**). Ekjon o `VOTE_ABORT` dile ba timeout hole Coordinator `DECISION_ABORT` write kore.
2. Coordinator shob participant ke `COMMIT(XID)` ba `ABORT(XID)` broadcast kore.
3. Participant command receive kore, local transaction commit/abort kore, **locks release kore**, ebong Coordinator ke `ACK` pathay. Shob `ACK` ashle Coordinator log record clean up kore.

#### The Blocking Problem (Why 2PC Hurts at Scale)

2PC er shobcheye boro flaw holo eta ekta **blocking protocol**. Bhebe dekhun ei exact failure window ta:

```mermaid
flowchart TD
    A["Phase 1 Complete: All Participants Voted YES"] --> B["Participants Hold Row Locks (In-Doubt State)"]
    B --> C{"Coordinator Crashes Before Sending Commit"}
    C --> D["Participant 1 Blocked Forever"]
    C --> E["Participant 2 Blocked Forever"]
    D --> F["Other Queries Wait on Locks - Connection Pool Exhausted"]
    E --> F
```

Participant 1 jokhon `VOTE_COMMIT` pathiye dey, tokhon se **in-doubt** (uncertain) state e dhuke jay. Se nijer theke abort korte parbe na — karon hoyto Coordinator commit decide kore Participant 2 ke already commit koriye diyeche! Abar se nijer theke commit o korte parbe na — karon hoyto Participant 2 `VOTE_ABORT` diyechilo!

Tai Coordinator crash korle ba network partition e isolate hoye gele, **Coordinator recovery na howa porjonto shob participant indefinitely lock dhore boshe thake**. Production e er impact bhoyaboho:

- **Latency penalty:** Ekta local Postgres transaction 1–2ms e shesh hoy. 2PC te minimum **2 network RTTs** plus **3 to 4 sequential disk `fsync` calls** (participant prepare WAL + coordinator decision WAL + participant commit WAL) lage. Cross-AZ setup e (2ms RTT, 3ms fsync) latency easily 15–40ms e chole jay, ar tail latency (p99) 200ms+ cross kore.
- **Throughput ceiling:** Row locks puro network round-trip er somoy dhore rakha thake. Hot row (jemon popular product stock ba merchant wallet) e contention 10x–50x bere giye throughput 200 TPS er niche neme ashe.
- **Availability amplification:** 5-ta service er protiti 99.9% available holeo, 2PC sobgulo synchronously up thaka demand kore — combined availability neme ashe `0.999^5 = 99.5%`.

**Modern fix in NewSQL:** Google Spanner ar CockroachDB 2PC use kore, kintu **single-node Coordinator rakhe na**. Tara protiti shard ebong Coordinator ke ekta **Raft ba Paxos consensus group** er moddhe chalay (dekhun [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos) ebong [NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)). Coordinator leader crash korleo 1–2 second er moddhe Raft group notun leader elect kore WAL theke decision broadcast kore dey — blocking window indefinitely lamba hoy na.

### 3.2 Three-Phase Commit (3PC) and Why It Still Fails

2PC er blocking problem solve korar jonne Dale Skeen 1981 shale **Three-Phase Commit (3PC)** propose koren. 3PC Phase 1 ar Phase 2 er majhe ekta extra phase (**PreCommit**) add kore jate timeout hole participants safely progress korte pare:

1. **Phase 1 — CanCommit:** Coordinator jiggesh kore participants ready kina. Participants lock ney ar `YES` / `NO` vote dey.
2. **Phase 2 — PreCommit:** Shobai `YES` dile Coordinator `PRE_COMMIT` pathay. Participants prepared state log kore ar `ACK` dey. Ei point e protiti participant jane je **shobai YES boleche** (kono participant ar `NO` bolte parbe na).
3. **Phase 3 — DoCommit:** Shob `ACK` ashle Coordinator `DO_COMMIT` pathay, participants commit kore locks release kore.

#### Non-Blocking Intuition vs Network Partition Reality

3PC er claim chilo: Jodi Coordinator **CanCommit** er por crash kore, participants timeout hoye safely **Abort** korbe. Ar jodi **PreCommit** er por crash kore, participants jane shobai agree korechilo, tai timeout hoye safely **Commit** kore felbe!

Kintu ei assumption shudhu **fail-stop model** (crash-only, zero network partition, bounded message delay) e kaj kore. Real asynchronous network e (dekhun [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)) network partition hole **split-brain** ghote:

- Dhorun Coordinator `PRE_COMMIT` pathalo. Participant A eta pelo ebong `PreCommit` state e gelo. Network partition er karone Participant B packet ta pelo na ebong `Waiting` state ei roye gelo.
- Partition er karone duijoner e timeout fire korlo.
- Participant A (`PreCommit` state) timeout rule onujayi **COMMIT** kore fello.
- Participant B (`Waiting` state) timeout rule onujayi **ABORT** kore fello!

Result: **Atomicity permanently broken** — ek shard commit korlo, arek shard abort korlo! Tar upor 3PC te **3 network RTTs** (50% beshi latency) lage. Ei karone real-world production databases e 3PC **kothao use hoy na**. Practice e engineers either Consensus-backed 2PC (Raft/Paxos + 2PC) use koren, othoba Saga / TCC pattern e shift koren.

### 3.3 The Saga Pattern: Orchestration vs Choreography

1987 shale Hector Garcia-Molina ar Kenneth Salem "Sagas" paper e long-lived transactions er solution den. Saga holo ekta sequence of **local ACID transactions** `T1, T2, ..., Tn`. Protiti local transaction nijer database e commit kore ebong next step trigger kore. Jodi `Tk` fail kore, Saga already committed steps er jonne reverse order e **compensating transactions** `C(k-1), ..., C2, C1` chalay.

Saga **ACID** er jaygay **ACD** (Atomicity via compensation, Consistency eventually, Durability per local TX) dey — **Isolation (I) native bhabe nei**.

Saga implement korar duita architectural style ache:

#### 1. Choreography (Event-Driven, Decentralized)

Kono central controller nei. Protiti service nijer local TX commit kore ekta domain event publish kore (typically Kafka ba RabbitMQ te [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) use kore). Onno service oi event consume kore nijer kaj kore.

- `OrderService` emits `OrderCreated` -> `PaymentService` consumes, charges card, emits `PaymentCharged` -> `InventoryService` consumes, fails stock check, emits `InventoryFailed` -> `PaymentService` consumes `InventoryFailed`, issues refund, emits `PaymentRefunded` -> `OrderService` marks order `REJECTED`.
- **Strength:** Loose coupling, zero single point of failure, 2–4 step er simple workflow e khub clean.
- **Weakness:** 5+ step hole **cyclic dependency** ar "pinball architecture" toiri hoy — kon event kon service listen korche ta debug korte 6-ta repo ghatte hoy. Notun step add korte multiple service e event subscription change korte hoy.

#### 2. Orchestration (Centralized State Machine)

Ekta dedicated **Saga Orchestrator** (jemon Temporal, AWS Step Functions, Camunda, ba custom durable state machine service) puro workflow er state track kore ebong explicit command (`ChargePayment`, `ReserveStock`, `RefundPayment`) pathay.

- Participant services janena puro business workflow ki; tara shudhu command execute kore reply dey.
- **Strength:** Complete visibility (single place e current step, retry count, compensation status dekha jay), complex branching/timeouts/human approvals shohoj, zero cyclic dependency.
- **Weakness:** Orchestrator service ta highly available ar durable (DB-backed state machine) hote hobe; naive design e orchestrator "god service" hoye business logic kheye felte pare (keep business rules inside domain services, orchestrator shudhu flow control korbe).

### 3.4 Compensating Transactions and the Pivot Transaction

Saga te sob transaction ke kompensate kora jay na — jemon email pathano ba SMS OTP send kora undo kora jay na. Chris Richardson er taxonomy onujayi ekta Saga er steps tin category te bhag hoy:

1. **Compensatable Transactions (`T1 ... Tp-1`):** Pivot er ager steps, jader semantic undo (`C1 ... Cp-1`) exist kore. Example: `ReserveInventory` -> `ReleaseInventory`, `CreateOrder(PENDING)` -> `RejectOrder`.
2. **Pivot Transaction (`Tp`):** Go / No-Go point! Jodi Pivot fail kore, ager shob step compensate hoye Saga abort hoy. Ar jodi Pivot **succeed** kore, tahole Saga **bound to complete** — pichone fera ar jabe na. Example: `CapturePayment` (bank settlement trigger).
3. **Retriable Transactions (`Tp+1 ... Tn`):** Pivot er porer steps, jara **guaranteed to succeed** (forward recovery via exponential backoff retry, DLQ, ar manual intervention). Example: `ScheduleShipping`, `SendConfirmationEmail`.

#### Rules for Writing Bulletproof Compensations

- **Compensations must be idempotent:** Network glitch e Orchestrator `RefundPayment(orderId=42)` duibar pathaleo taka ekbar e refund hote hobe.
- **Compensations must be retriable indefinitely:** Compensation fail korle apni compensation er compensation likhte parben na! Failure hole retry queue te rekhe alert fire korte hobe.
- **Compensations must handle out-of-order / missing forward TX (Empty Compensation):** Dhorun `ReserveStock` network e delay hoye ekhono Inventory Service e pouchayni, kintu Orchestrator timeout hoye `ReleaseStock` pathiye diyeche! Inventory Service ke `orderId=42` er jonne ekta `CANCELLED` tombstone record save kore `200 OK` return korte hobe. Porobortite delayed `ReserveStock` ashle tombstone dekhe immediately reject korbe — etake **Anti-Hanging Protection** bole.

### 3.5 TCC (Try-Confirm-Cancel)

**TCC** holo application-level Two-Phase Commit, ja database row lock dhore na rekhe **business-level resource reservation** use kore. High-throughput financial systems (Alipay, Ant Group, GrabPay, e-commerce flash sales) e eta widely used.

Protiti participant service ekta action er jonne tin-ta explicit endpoint expose kore:

1. **Try (Reserve):** Business checks run kore ebong required resource **freeze/reserve** kore local DB te commit kore dey. Example: User er `available_balance` USD 500 theke USD 100 komiye `frozen_balance` e USD 100 add kore. Database row lock 2ms er moddhei release hoye jay!
2. **Confirm (Commit):** Shob participant er `Try` succeed hole Coordinator `Confirm` call kore. Service `frozen_balance` theke USD 100 deduct kore actual ledger entry finalize kore. `Confirm` step business failure hote parbe na (resource agei reserved) — shudhu transient network error e retry hobe.
3. **Cancel (Rollback):** Kono ekta participant er `Try` fail korle Coordinator shob succeeded participant e `Cancel` call kore. Service `frozen_balance` theke USD 100 abar `available_balance` e return kore dey.

#### TCC Edge Cases You Must Handle

- **Idempotency:** `Try`, `Confirm`, `Cancel` tin-tai multiple times call holeo same result dite hobe (branch status table e state machine enforce kore: `TRYING -> CONFIRMED` or `TRYING -> CANCELLED`).
- **Empty Cancel (Null Rollback):** `Try` pouchabar agei timeout hoye `Cancel` ashle, branch table e `CANCELLED` status insert kore success return korun.
- **Suspension (Hanging Try):** Empty Cancel er por delayed `Try` packet ashle branch table e `CANCELLED` dekhe immediately reject korun, resource freeze korben na.

### 3.6 Semantic Locks and Isolation in Sagas

Jehetu Saga te protiti local TX immediately commit hoye jay, tai **ACID er I (Isolation) missing**. Duto concurrent Saga same row touch korle tin-ta classic **concurrency anomaly** ghote:

1. **Lost Update:** Saga A order read kore `price = 100` modify kore, tar agei Saga B overwrite kore dey; pore Saga A compensate korle Saga B er valid change muche jay!
2. **Dirty Read:** Saga A user er credit limit USD 500 theke USD 100 e namiye commit korlo (`T1`). Saga A er `T2` fail howar agei Saga B oi USD 100 balance read kore notun order reject kore dilo. 50ms por Saga A compensate kore credit USD 500 e ferot anlo — Saga B ekta **uncommitted/rolled-back state** dekhe bhul decision nilo!
3. **Fuzzy / Non-Repeatable Read:** Saga A er step 1 ar step 3 er majhe Saga B customer er tier update kore fele, fole Saga A inconsistent data niye decision ney.

#### Six Isolation Countermeasures (Practical Engineering Fixes)

Isolation anomalies prevent korar jonne amra application layer e **countermeasures** bosai:

1. **Semantic Lock:** Compensatable transaction kono record create ba update korle tar upor ekta domain flag set kore (jemon `status = 'APPROVAL_PENDING'` ba `locked_by_saga_id`). Onno kono Saga oi record dekhle either reject kore, retry kore, ba user ke "Processing" dekhay. Pivot er por Confirm step flag ta clear kore `APPROVED` kore dey. (TCC er `frozen_balance` holo semantic lock er textbook example!)
2. **Commutative Updates:** Operations emon bhabe design korun jate execution order matter na kore. `SET balance = 400` non-commutative (Lost Update hoy), kintu `SET balance = balance - 100` ar compensation `SET balance = balance + 100` commutative — order jai hok final math thik thake.
3. **Pessimistic View (Step Reordering):** Dirty read er risk komate Saga er steps reorder korun. Jemon credit limit komanor step ta agey na rekhe, agey non-financial validation (inventory check, fraud check) korun ar credit debit ta Pivot hishebe sheshe rakhun.
4. **Reread Value (Optimistic Concurrency):** Record update korar agey abar read kore `version` check korun (`WHERE id = $1 AND version = $2`). Majhkhane onno Saga modify kore thakle abort kore restart korun (dekhun [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
5. **Version File (Out-of-Order Log):** Participant service incoming request er `saga_id` ar operation order log kore rakhe jate `Cancel` jodi `Try` er agey ashe, pore `Try` eshe bhul kore execute na hoy.
6. **By Value (Risk-Based Routing):** Shob transaction e same heavy protocol lagbe na! Low-value transaction (under USD 500) fast eventual-consistency Saga diye chalan; high-value wire transfer (over USD 50,000) strict TCC ba serialized queue/lock diye process korun.

## 4. Practical Examples (Code / SQL / Config)

Niche tin-ta production-grade implementation dewa holo: PostgreSQL schema (Saga Log + Semantic Lock + TCC Reservation), TypeScript Saga Orchestrator with pivot/compensation logic, ebong Go TCC Wallet Service with anti-hanging protection.

### Example 1: PostgreSQL Schema for Saga State Machine, Semantic Lock & TCC Ledger

Ei SQL schema te duto real production pattern dekha jacche: prothomoto `saga_instances` table ja Orchestrator er durable state track kore (crash recovery er jonne), ebong ditiyoto `wallet_accounts` plus `tcc_reservations` table ja TCC er `Try/Confirm/Cancel` ebong Empty-Cancel / Anti-Hanging protection database constraint level e enforce kore.

```sql
-- PostgreSQL 16: Durable Saga Orchestrator State & TCC Wallet Reservation Schema

CREATE TYPE saga_status AS ENUM (
  'STARTED',
  'IN_PROGRESS',
  'PIVOT_COMPLETED',
  'COMPENSATING',
  'COMPLETED',
  'ABORTED',
  'MANUAL_INTERVENTION'
);

CREATE TYPE tcc_branch_status AS ENUM (
  'TRYING',
  'TRIED',
  'CONFIRMED',
  'CANCELLED'
);

-- 1. Saga Orchestrator persistent log for crash-safe execution and idempotency
CREATE TABLE saga_instances (
  saga_id          UUID PRIMARY KEY,
  idempotency_key  TEXT NOT NULL UNIQUE,
  workflow_type    TEXT NOT NULL,
  status           saga_status NOT NULL DEFAULT 'STARTED',
  current_step     SMALLINT NOT NULL DEFAULT 0,
  payload          JSONB NOT NULL,
  step_results     JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error       TEXT,
  version          INTEGER NOT NULL DEFAULT 1, -- Optimistic locking for concurrent workers
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_retry_at    TIMESTAMPTZ
);

-- Partial index so background recovery workers only scan stuck/pending sagas
CREATE INDEX idx_saga_recovery_due
  ON saga_instances (next_retry_at)
  WHERE status IN ('STARTED', 'IN_PROGRESS', 'PIVOT_COMPLETED', 'COMPENSATING');

-- 2. Wallet table using Semantic Lock via frozen_cents instead of long DB row locks
CREATE TABLE wallet_accounts (
  account_id       UUID PRIMARY KEY,
  available_cents  BIGINT NOT NULL CHECK (available_cents >= 0),
  frozen_cents     BIGINT NOT NULL DEFAULT 0 CHECK (frozen_cents >= 0),
  currency         CHAR(3) NOT NULL DEFAULT 'USD',
  version          BIGINT NOT NULL DEFAULT 1,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. TCC branch transaction log: prevents duplicate Try/Confirm, Empty Cancel, and Hanging Try
CREATE TABLE tcc_reservations (
  tx_id            UUID PRIMARY KEY, -- Global transaction / Saga ID
  account_id       UUID NOT NULL REFERENCES wallet_accounts(account_id),
  amount_cents     BIGINT NOT NULL CHECK (amount_cents >= 0),
  status           tcc_branch_status NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Example 2: TypeScript Saga Orchestrator (Pivot, Forward Retry & Backward Compensation)

Ei Node.js 20+ TypeScript Orchestrator ta clean bhabe **Compensatable**, **Pivot**, ar **Retriable** step alada kore. Pivot succeed korar agey kono step fail korle se reverse order e shob completed step compensate kore. Pivot succeed korar por kono downstream step (jemon Shipping) fail korle se ar refund kore na — borong bounded exponential backoff diye forward retry chalay ebong max retry exceed korle `MANUAL_INTERVENTION` state e alert pathay.

```ts
// Node.js 20+ (TypeScript strict mode): Production-style Saga Orchestrator

export type StepRole = "COMPENSATABLE" | "PIVOT" | "RETRIABLE";

export interface SagaContext {
  readonly sagaId: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
  readonly outputs: Record<string, unknown>;
}

export interface SagaStep {
  readonly name: string;
  readonly role: StepRole;
  readonly timeoutMs: number;
  execute(ctx: SagaContext, signal: AbortSignal): Promise<Record<string, unknown>>;
  compensate?(ctx: SagaContext, signal: AbortSignal): Promise<void>;
}

const MAX_RETRIABLE_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 200;

async function runWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Step timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SagaOrchestrator {
  constructor(private readonly steps: readonly SagaStep[]) {
    const pivotCount = steps.filter((s) => s.role === "PIVOT").length;
    if (pivotCount > 1) {
      throw new Error("A Saga workflow must have at most one PIVOT step.");
    }
  }

  async run(ctx: SagaContext): Promise<{ status: "COMPLETED" | "ABORTED" | "MANUAL_INTERVENTION"; error?: string }> {
    const completedCompensatable: SagaStep[] = [];
    let pivotReached = false;

    for (const step of this.steps) {
      if (step.role === "RETRIABLE" && !pivotReached) {
        throw new Error(`Invalid workflow: RETRIABLE step ${step.name} appears before PIVOT.`);
      }

      if (step.role === "RETRIABLE") {
        // Post-pivot steps cannot be rolled back; retry forward with exponential backoff
        const ok = await this.executeForwardRetry(step, ctx);
        if (!ok) {
          return {
            status: "MANUAL_INTERVENTION",
            error: `Post-pivot step ${step.name} exhausted retries; emit P1 alert.`,
          };
        }
        continue;
      }

      try {
        const result = await runWithTimeout((sig) => step.execute(ctx, sig), step.timeoutMs);
        ctx.outputs[step.name] = result;

        if (step.role === "PIVOT") {
          pivotReached = true;
        } else {
          completedCompensatable.push(step);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        // Trigger backward compensation in reverse order for all pre-pivot completed steps
        const compOk = await this.compensateAll(completedCompensatable, ctx);
        return {
          status: compOk ? "ABORTED" : "MANUAL_INTERVENTION",
          error: `Step ${step.name} failed: ${reason}`,
        };
      }
    }

    return { status: "COMPLETED" };
  }

  private async executeForwardRetry(step: SagaStep, ctx: SagaContext): Promise<boolean> {
    for (let attempt = 1; attempt <= MAX_RETRIABLE_ATTEMPTS; attempt++) {
      try {
        const result = await runWithTimeout((sig) => step.execute(ctx, sig), step.timeoutMs);
        ctx.outputs[step.name] = result;
        return true;
      } catch {
        if (attempt === MAX_RETRIABLE_ATTEMPTS) return false;
        const jitter = Math.floor(Math.random() * 100);
        await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1) + jitter);
      }
    }
    return false;
  }

  private async compensateAll(completed: readonly SagaStep[], ctx: SagaContext): Promise<boolean> {
    let allSucceeded = true;
    for (let i = completed.length - 1; i >= 0; i--) {
      const step = completed[i];
      if (!step.compensate) continue;

      let compensated = false;
      for (let attempt = 1; attempt <= MAX_RETRIABLE_ATTEMPTS; attempt++) {
        try {
          await runWithTimeout((sig) => step.compensate!(ctx, sig), step.timeoutMs);
          compensated = true;
          break;
        } catch {
          if (attempt < MAX_RETRIABLE_ATTEMPTS) {
            await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
          }
        }
      }
      if (!compensated) {
        allSucceeded = false;
      }
    }
    return allSucceeded;
  }
}
```

### Example 3: Go TCC Wallet Service (Try / Confirm / Cancel + Anti-Hanging Protection)

Ei Go 1.22+ service ta dekhay kivabe ekta financial microservice database row lock matro 2–3 millisecond er jonne dhore TCC er `Try`, `Confirm`, ar `Cancel` execute kore. Kheyal korun kivabe `Cancel` function e **Empty Cancel** handle kora hoyeche (tombstone row insert kore) ebong `Try` function e **Hanging Try** reject kora hoyeche.

```go
// Go 1.22+: TCC Wallet Service with Idempotency, Empty-Cancel, and Anti-Hanging Protection
package wallet

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

var (
	ErrInsufficientFunds = errors.New("insufficient available balance")
	ErrTxAlreadyCancelled = errors.New("transaction already cancelled; rejecting hanging try")
	ErrInvalidState       = errors.New("invalid tcc branch state transition")
)

const dbOpTimeout = 3 * time.Second

type TCCWalletService struct {
	db *sql.DB
}

func NewTCCWalletService(db *sql.DB) *TCCWalletService {
	return &TCCWalletService{db: db}
}

// Try reserves funds by moving amount from available_cents to frozen_cents (Semantic Lock).
func (s *TCCWalletService) Try(ctx context.Context, txID, accountID string, amountCents int64) error {
	ctx, cancel := context.WithTimeout(ctx, dbOpTimeout)
	defer cancel()

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return fmt.Errorf("begin try tx: %w", err)
	}
	defer tx.Rollback()

	// Check existing branch state first (handles duplicate Try & Hanging Try after Empty Cancel)
	var existingStatus string
	err = tx.QueryRowContext(ctx,
		`SELECT status FROM tcc_reservations WHERE tx_id = $1 FOR UPDATE`, txID,
	).Scan(&existingStatus)

	if err == nil {
		switch existingStatus {
		case "TRIED", "CONFIRMED":
			return nil // Idempotent success on duplicate Try
		case "CANCELLED":
			return ErrTxAlreadyCancelled // Anti-hanging: Empty Cancel arrived before delayed Try
		default:
			return fmt.Errorf("%w: %s", ErrInvalidState, existingStatus)
		}
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("lookup reservation: %w", err)
	}

	// Commutative atomic update: deduct available, add frozen only if sufficient balance exists
	res, err := tx.ExecContext(ctx, `
		UPDATE wallet_accounts
		SET available_cents = available_cents - $1,
		    frozen_cents    = frozen_cents + $1,
		    version         = version + 1,
		    updated_at      = NOW()
		WHERE account_id = $2 AND available_cents >= $1`,
		amountCents, accountID,
	)
	if err != nil {
		return fmt.Errorf("freeze funds: %w", err)
	}
	rows, _ := res.RowsAffected()
	if rows == 0 {
		return ErrInsufficientFunds
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO tcc_reservations (tx_id, account_id, amount_cents, status)
		VALUES ($1, $2, $3, 'TRIED')`,
		txID, accountID, amountCents,
	)
	if err != nil {
		return fmt.Errorf("insert tcc reservation: %w", err)
	}

	return tx.Commit()
}

// Confirm permanently deducts the previously frozen funds. Must be idempotent.
func (s *TCCWalletService) Confirm(ctx context.Context, txID string) error {
	ctx, cancel := context.WithTimeout(ctx, dbOpTimeout)
	defer cancel()

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return fmt.Errorf("begin confirm tx: %w", err)
	}
	defer tx.Rollback()

	var accountID, status string
	var amountCents int64
	err = tx.QueryRowContext(ctx, `
		SELECT account_id, amount_cents, status
		FROM tcc_reservations WHERE tx_id = $1 FOR UPDATE`, txID,
	).Scan(&accountID, &amountCents, &status)
	if err != nil {
		return fmt.Errorf("load reservation for confirm: %w", err)
	}

	if status == "CONFIRMED" {
		return nil // Idempotent replay
	}
	if status != "TRIED" {
		return fmt.Errorf("%w: cannot confirm from %s", ErrInvalidState, status)
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE wallet_accounts
		SET frozen_cents = frozen_cents - $1, version = version + 1, updated_at = NOW()
		WHERE account_id = $2 AND frozen_cents >= $1`,
		amountCents, accountID,
	)
	if err != nil {
		return fmt.Errorf("deduct frozen funds: %w", err)
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE tcc_reservations SET status = 'CONFIRMED', updated_at = NOW() WHERE tx_id = $1`, txID)
	if err != nil {
		return fmt.Errorf("mark confirmed: %w", err)
	}

	return tx.Commit()
}

// Cancel releases frozen funds, or inserts a CANCELLED tombstone if Try never arrived (Empty Cancel).
func (s *TCCWalletService) Cancel(ctx context.Context, txID, accountID string) error {
	ctx, cancel := context.WithTimeout(ctx, dbOpTimeout)
	defer cancel()

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return fmt.Errorf("begin cancel tx: %w", err)
	}
	defer tx.Rollback()

	var existingAccount, status string
	var amountCents int64
	err = tx.QueryRowContext(ctx, `
		SELECT account_id, amount_cents, status
		FROM tcc_reservations WHERE tx_id = $1 FOR UPDATE`, txID,
	).Scan(&existingAccount, &amountCents, &status)

	if errors.Is(err, sql.ErrNoRows) {
		// Empty Cancel: Try has not reached this node yet; record tombstone to block any hanging Try
		_, insertErr := tx.ExecContext(ctx, `
			INSERT INTO tcc_reservations (tx_id, account_id, amount_cents, status)
			VALUES ($1, $2, 0, 'CANCELLED')`, txID, accountID,
		)
		if insertErr != nil {
			return fmt.Errorf("insert empty-cancel tombstone: %w", insertErr)
		}
		return tx.Commit()
	}
	if err != nil {
		return fmt.Errorf("load reservation for cancel: %w", err)
	}

	if status == "CANCELLED" {
		return nil // Idempotent replay
	}
	if status != "TRIED" {
		return fmt.Errorf("%w: cannot cancel from %s", ErrInvalidState, status)
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE wallet_accounts
		SET frozen_cents    = frozen_cents - $1,
		    available_cents = available_cents + $1,
		    version         = version + 1,
		    updated_at      = NOW()
		WHERE account_id = $2 AND frozen_cents >= $1`,
		amountCents, existingAccount,
	)
	if err != nil {
		return fmt.Errorf("release frozen funds: %w", err)
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE tcc_reservations SET status = 'CANCELLED', updated_at = NOW() WHERE tx_id = $1`, txID)
	if err != nil {
		return fmt.Errorf("mark cancelled: %w", err)
	}

	return tx.Commit()
}
```

## 5. System Designer's Trade-offs

Distributed transaction pattern choose kora mane **strong isolation vs high availability and throughput** er moddhe conscious trade-off kora (dekhun [Consistency Models](/track-09-distributed-systems/03-consistency-models)).

| Protocol / Pattern | Coordination Style | Isolation Level | Latency & Throughput | Blocking Risk | Implementation Complexity | Best Fit |
|---|---|---|---|---|---|---|
| **2PC (XA)** | Centralized DB Coordinator | Strong (Serializability / Read Committed across DBs) | High latency (2 RTT + 3–4 fsyncs), low throughput on hot rows | High (in-doubt lockup on coordinator crash) | Low app code, high DB/ops fragility | Same-datacenter homogeneous DBs, legacy banking XA |
| **Consensus-Backed 2PC (Spanner / CockroachDB)** | Raft/Paxos Coordinator + 2PC | Strict Serializability / Serializable | Moderate latency (10–30ms cross-AZ), high horizontal scale | Very Low (Raft leader failover in 1–2s) | Managed by DB engine | Global fintech ledgers, multi-shard SQL workloads |
| **3PC** | Centralized + PreCommit | Strong (in fail-stop only) | Very High latency (3 RTT + extra fsync) | Split-brain under network partition | High, unsafe in real WANs | Academic reference only (avoid in production) |
| **Saga (Choreography)** | Decentralized Events | Eventual (ACD; needs app countermeasures) | Low latency, very high throughput (async) | None | Low for 2–4 steps, chaotic at 6+ steps | Simple event pipelines, decoupled domain reactions |
| **Saga (Orchestration)** | Central State Machine | Eventual (ACD; needs semantic locks) | Low-to-moderate latency, high throughput | None (durable retries) | Moderate (Temporal / Step Functions / custom log) | Complex 4–15 step e-commerce, travel, onboarding flows |
| **TCC (Try-Confirm-Cancel)** | Application-Level 2PC | High (business-level reservation / semantic isolation) | Moderate latency (2 app RTTs), high throughput (short DB locks) | None at DB layer (short local TXs) | High (3 explicit endpoints + anti-hanging per service) | High-concurrency wallets, payment holds, flash-sale inventory |

### When to Use

- **Use 2PC (via NewSQL like CockroachDB / Spanner)** jokhon strict ACID isolation mandatory (double-entry ledger, core banking) ar apni ekta unified distributed SQL engine e data rakhte paren.
- **Use Saga Orchestration** jokhon 4+ heterogeneous microservices (alag DBs, external 3rd-party APIs like Stripe or FedEx) involve thake, workflow ta long-lived (seconds to days), ar clear observability plus retry control dorkar.
- **Use Saga Choreography** jokhon workflow choto (2–3 services), linear, ebong teams independent deployment cadence chay without a central orchestrator team.
- **Use TCC** jokhon high-concurrency resource contention ache (wallet balance, airline seat, concert ticket) ebong Saga er dirty read acceptable noy, kintu DB-level 2PC er lock contention handle kora jabe na.

### When NOT to Use

- **Avoid Classic XA 2PC** across microservices with different database vendors, across high-latency WAN links, ba jokhon 3rd-party HTTP APIs (jara XA support kore na) transaction er part hoy.
- **Avoid 3PC in production** — real cloud networks partition hoy, ar partition e 3PC silently inconsistent state commit kore dey.
- **Avoid Distributed Transactions altogether** jodi domain boundary revisit kore duto tightly coupled table ke ekta single service + single PostgreSQL database e rakha jay (modular monolith first!).

### Pros

- **Sagas & TCC:** Zero cross-service DB lock contention, horizontal scalability, natural fit for external HTTP APIs (Stripe, Twilio, Courier APIs), ar resilient to transient downstream outages.
- **Consensus-Backed 2PC:** Application developers ke complex compensating logic, empty cancel, ba dirty-read countermeasures likhte hoy na.

### Cons

- **Sagas:** No native isolation — engineers ke manually semantic locks, commutative updates, idempotency, ar compensating endpoints build o test korte hoy.
- **TCC:** Every participating service ke business schema modify kore reservation/frozen state add korte hoy (3x API surface area per operation).
- **Classic 2PC:** Single coordinator crash e production outage, terrible tail latency under contention.

### Alternatives

- **Modular Monolith / Single ACID Database:** 80% startup ebong mid-scale system e microservice split korar agei ekta well-indexed PostgreSQL database diye strict ACID transaction paoa shobcheye simple ar fast solution.
- **Transactional Outbox + Idempotent Consumer:** Jodi rollback dorkar na hoy ebong shudhu reliable eventual sync (jemon Order created -> Search index update + Analytics event) lage, tahole full Saga er cheye [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) onek lean.
- **Event Sourcing & CQRS:** Financial audit trail ar deterministic replay dorkar hole [CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing) er sathe Saga combine kora jay.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Distributed transactions e bugs mostly happy path e dhora pore na — network timeout, partial crash, ebong retry storm er shomoy silent data corruption hishebe ber hoye ashe.

### Pitfall 1: Dual-Write Drift Between Local DB and Message Broker

- **Symptom:** Saga Choreography te Payment Service user er card charge kore DB te commit korlo, kintu `PaymentCharged` event Kafka te publish howar agei pod OOMKilled hoye crash korlo. Order forever `PENDING` obosthay atke thake, customer er taka kata kintu order confirm hoy na.
- **Root cause:** Local database commit ebong Kafka `producer.send()` duita alada network operation; tader moddhe atomicity nei.
- **Fix:** Kokhonoi direct dual-write korben na. Always **Transactional Outbox Pattern** (dekhun [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) use korun: same local ACID transaction e business row ar `outbox_events` row insert korun, ebong Debezium CDC ba polling relay diye Kafka te publish korun.

### Pitfall 2: Non-Idempotent Compensation Causing Double Refunds

- **Symptom:** Checkout fail howar por Orchestrator `RefundPayment` pathay. Payment Service USD 120 refund kore dey, kintu response load balancer e 504 timeout khay. Orchestrator retry korle Payment Service abar USD 120 refund kore dey — company loses USD 120 per timeout!
- **Root cause:** Refund endpoint `saga_id` ba `idempotency_key` deduplicate na kore blindly notun refund transaction execute koreche.
- **Fix:** Protiti forward action ebong compensating action e deterministic key pathan (jemon `refund:<saga_id>:<step_name>`), database e `UNIQUE` constraint diye lock korun, ebong duplicate call e stored success response return korun (dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).

### Pitfall 3: Hanging `Try` Freezing User Funds Forever in TCC

- **Symptom:** Peak traffic er somoy ekta user er wallet e USD 200 `frozen_cents` indefinitely atke thake jodio order cancel hoye geche. User tar nijer taka ar spend korte pare na.
- **Root cause:** `Try` request network congestion e 6 second delay hoye geche. 3 second e Coordinator timeout hoye `Cancel` pathiye diyeche. `Cancel` kono row na peye silently `200 OK` return koreche (tombstone na likhei). 3 second por delayed `Try` eshe USD 200 freeze kore fello — ar keu kokhono abar `Cancel` ba `Confirm` pathabe na!
- **Fix:** `Cancel` jodi `tcc_reservations` e `tx_id` na pay, tahole `status = 'CANCELLED'` diye **Empty-Cancel Tombstone** row insert korbe. Pore delayed `Try` ashle oi tombstone dekhe immediately reject korbe. Plus ekta background sweeper job rakhun ja 15 minute er beshi `TRIED` thaka orphan reservations reconcile kore.

### Pitfall 4: Dirty Read Allowing Double-Spend Across Concurrent Sagas

- **Symptom:** User er account e USD 100 ache. User ekshathe duita USD 100 order submit kore (double-click ba race condition). Duto concurrent Saga e `available_balance = 100` read kore, duitai pass hoye balance `-100` hoye jay, ba ekta Saga fail howar por compensation chalaileo onno Saga stale data niye proceed kore.
- **Root cause:** Saga te multi-step isolation nei; application layer e semantic lock ba atomic conditional check (`WHERE available_cents >= $1`) chilo na.
- **Fix:** Read-modify-write pattern bad diye database level e atomic conditional update (`UPDATE ... WHERE available_cents >= $1`) use korun, in-flight resources e `PENDING` / `frozen_cents` **Semantic Lock** bosan, ebong client request e idempotency key enforce korun.

### Pitfall 5: Zombie 2PC Prepared Transactions Exhausting Database Connections

- **Symptom:** PostgreSQL e suddenly active queries hang korte shuru kore, `pg_locks` table e shoto shoto ungranted lock jome jay, ar VACUUM freeze age bere giye database read-only shutdown er kache chole jay.
- **Root cause:** XA/2PC Coordinator crash hoyeche ba permanently decommissioned hoyeche, fole PostgreSQL e `pg_prepared_xacts` table e orphan prepared transactions ghontar por ghonta row lock dhore boshe ache.
- **Fix:** `max_prepared_transactions` enable korle mandatory alert set korun `pg_prepared_xacts` er age 60 second cross korlei (`EXTRACT(EPOCH FROM (now() - prepared)) > 60`), ebong microservice boundaries e XA 2PC soriye durable Saga Orchestrator (jemon Temporal) ba TCC e migrate korun.

### 1-Minute Cheat Sheet

- **Single DB first:** Microservices split korar agei jodi ekta ACID database e kaj hoy, distributed transaction er complexity avoid korun.
- **2PC is blocking:** Participant `VOTE_COMMIT` pathanor por Coordinator crash korle row locks indefinitely held thake — latency 2 RTTs + 3–4 fsyncs.
- **Spanner / CockroachDB trick:** Raft/Paxos consensus group ke 2PC Coordinator banale single-node blocking window eliminate hoy.
- **Never use 3PC in production:** PreCommit phase network partition e split-brain (ek side commit, onno side abort) ghotay plus 3 RTT overhead ney.
- **Saga = ACD (no I):** Local ACID transactions + reverse-order **Compensating Transactions**; business undo likhte hoy, DB rollback noy.
- **Choreography vs Orchestration:** 2–3 linear steps e Choreography (events) bhalo; 4+ steps, branching, timeouts, ar clear observability te **Orchestration** (Temporal / Step Functions) win kore.
- **Pivot Transaction rule:** Pivot er agey fail hole backward compensation; Pivot succeed korle **forward retry only** (retriable steps must eventually succeed).
- **TCC = App-level 2PC:** `Try` freezes resource (short local DB lock), `Confirm` finalizes, `Cancel` releases; always implement **Idempotency + Empty-Cancel Tombstone + Anti-Hanging check**.
- **Fix Saga Isolation:** Dirty read ar lost update thamate **Semantic Locks** (`PENDING` / `frozen_cents`), **Commutative Updates** (`balance = balance - x`), ar **Optimistic Version Checks** use korun.
- **Zero Dual-Write:** Event-driven Saga te local DB write ar message broker publish atomically korte always **Transactional Outbox** use korun.
