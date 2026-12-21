---
title: "Background Jobs & Distributed Scheduling"
description: "Design reliable background job queues, Postgres SKIP LOCKED workers, distributed cron schedulers, and durable workflow engines like Temporal."
---

# Background Jobs & Distributed Scheduling

> User jokhon "Export Invoice" click kore ba midnight e 2 million subscription renew hoy, HTTP request er moddhe sei kaj korle API hang hoye jabe — ei module e amra shikhbo ki bhabe reliable background job queues, distributed cron schedulers, ar Temporal er moto durable workflow engines build korte hoy.

**Prerequisites:** [Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals) · [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Concurrency Control, MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking) · [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta SaaS billing platform ache. User "Generate Annual Tax Report" button e click korlo. Ei report ta generate korte PostgreSQL theke 500,000 rows aggregate korte hoy, ekta 12 MB PDF render korte hoy, S3 te upload korte hoy, ar user ke email pathate hoy — total time lage 18 seconds. Jodi ei kaj ta synchronous HTTP request er vitore koren, tahole API gateway 10 second e `504 Gateway Timeout` throw korbe, user abar button e click korbe, ar 50 jon concurrent user eksathe click korle apnar web server er sob worker threads block hoye puro site down hoye jabe.

Ekhon arekta scenario bhabun: protidin rat 12:00 AM e 500,000 subscription er auto-renewal charge korte hobe, othoba user signup korar thik 72 hours por ekta trial-expiry reminder email pathate hobe. Ekhane kono incoming HTTP request nei — time nijei trigger.

Ekta simple analogy bhabun: ekta busy restaurant e waiter (API server) customer er order (HTTP request) niye ticket ta kitchen rail e (job queue) lagiye sathe sathe "Order received!" bole chole ashe. Chefs (background workers) tader nijer pace e ticket tule ranna kore. Ar ekjon kitchen manager (distributed scheduler) wall clock dekhe thik shokal 6 tay breakfast prep shuru korar ticket rail e lagiye dey. Waiter jodi nijei 20 minute ranna korto, tahole baki 40 ta table er customer darie thakto.

Proper background job processing ar distributed scheduling chara production e 4 ta boro problem dekha dey:

1. **Request-path collapse:** Slow CPU-bound ba third-party I/O tasks (Stripe API, SMTP, PDF rendering, video transcoding) web server er connection pool ar thread pool exhaust kore dey, jar fole normal API er p99 latency 80ms theke 6s e jump kore.
2. **Lost work on crash:** In-memory goroutine ba `setTimeout` diye background kaj korle pod restart ba OOM kill holei sob pending job permanently hariye jay.
3. **Duplicate or missed scheduled runs:** Ekta Linux server e classic `crontab` chalale oi server down hole billing bondho hoye jabe (Single Point of Failure). Abar 5 ta app server e eki `crontab` dile ekjon customer er card 5 bar charge hobe.
4. **Spaghetti state for multi-step flows:** 7 din dhore chola ekta onboarding ba payment workflow (charge card, wait 3 days, retry on soft decline, notify user, cancel subscription) sudhu basic job queue diye manage korte gele database e dozens of brittle status flags ar orphaned jobs toiri hoy.

Real-world production systems e ei pattern gulo protidin dekha jay: Stripe subscription dunning cycles, GitHub Actions runner queues, Shopify webhook delivery retries, Uber ride receipt generation, ar Netflix media encoding pipelines.

## 2. Architecture & Visual Diagram

Ekta production background processing platform sadharonoto 4 ta layer niye toiri hoy: **Producers** (API servers jara jobs enqueue kore), **Scheduler Tier** (delayed ar recurring cron jobs time hole ready queue te push kore), **Durable Queue / State Store** (Redis, RabbitMQ, SQS, PostgreSQL, ba Temporal server), ar **Horizontally Scaled Worker Pool** (jara jobs lease kore, execute kore, heartbeat pathay, ar failure hole retry ba Dead-Letter Queue e pathay).

```mermaid
flowchart LR
    API["API Server (Producer)"] -->|"Enqueue Job"| Q["Ready Queue (Redis / PG / SQS)"]
    CRON["Distributed Scheduler (Leader / K8s CronJob)"] -->|"Due Trigger + Dedup Key"| Q
    DELAY["Delayed Store (Redis ZSET / PG run_at)"] -->|"Poller Moves Due Jobs"| Q
    Q -->|"Claim with Lease"| W1["Worker 1"]
    Q -->|"Claim with Lease"| W2["Worker 2"]
    W1 -->|"Heartbeat / Lock Renew"| Q
    W2 -->|"Success Ack"| DONE["Completed / Metrics"]
    W1 -->|"Retryable Error + Backoff"| DELAY
    W2 -->|"Max Retries Exhausted"| DLQ["Dead-Letter Queue (DLQ)"]
```

**Diagram walkthrough:**

- **Producers & Schedulers decouple enqueueing from execution:** API server immediate jobs direct `Ready Queue` te rakhe, ar future jobs (`run_at = now + 72h`) `Delayed Store` e rakhe. `Distributed Scheduler` cron schedule evaluate kore, unique deduplication key shoho due trigger gulo ready queue te push kore.
- **Lease-based consumption:** `Worker 1` ar `Worker 2` atomic claim operation diye job ney. Claim korar shathe shathe ekta visibility timeout ba lease (jemon 30s) set hoy, jate onno kono worker eki job na tole.
- **Heartbeats, backoff, and DLQ:** Long-running worker periodically lease renew kore. Temporary failure hole job ta exponential backoff delay niye `Delayed Store` e fire jay. Retries shesh hole job ta `Dead-Letter Queue` te move hoy jate engineers inspect kore replay korte pare.

## 3. Deep Dive & Working Mechanism

### 3.1 Job Queue Architectures: BullMQ, Sidekiq, and Celery

Message brokers like RabbitMQ ar SQS (covered in [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)) raw byte payloads move kore. Kintu application developers der dorkar job-level primitives: retries with backoff, delayed execution, priority queues, rate limiting, progress tracking, ar parent-child job dependencies. Ei layer tai job queue frameworks provide kore.

1. **BullMQ (Node.js / TypeScript + Redis):**
   BullMQ Redis ke backing store hishebe use kore, kintu raw Redis commands er poriborte **atomic Lua scripts** execute kore (details in [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Protita queue er jonno Redis e multiple keys thake: `wait` (List), `active` (List), `delayed` (Sorted Set), `prioritized` (Sorted Set), `completed` (Sorted Set), `failed` (Sorted Set), ar `events` (Redis Stream). Ekta Lua script ek-shot e `wait` list theke job pop kore `active` list e move kore, lock key set kore (`SET job:lock token PX 30000`), ar event stream e publish kore — fole race condition zero. Throughput single Redis node e easily 10,000–30,000 jobs/sec porjonto jay.
2. **Sidekiq (Ruby + Redis):**
   Sidekiq process-per-worker er bodole **multi-threaded worker processes** use kore (default 5–10 threads per process), jar fole memory footprint kom thake (~150 MB per process vs multiple forked processes). Open-source Sidekiq `BRPOP` diye Redis list theke job ney — jodi worker crash kore tobe in-flight job hariye jete pare. Production durability er jonno Sidekiq Pro `LMOVE` (previously `BRPOPLPUSH`, known as `super_fetch`) use kore, ja job ke ekta private worker queue te move kore rakhe until explicit ack.
3. **Celery (Python + RabbitMQ / Redis):**
   Celery broker-agnostic: production e AMQP (RabbitMQ) recommended karon native `basic_ack`, prefetch limits, ar dead-letter exchanges pawa jay. Celery workers default e `prefork` pool (OS processes) chalay jate Python GIL bypass kora jay, ar I/O-heavy workloads er jonno `gevent` ba `eventlet` use kore. Ekta classic Celery footgun holo `acks_late=False` (default) ar `worker_prefetch_multiplier=4`: worker 4 ta job eksathe prefetch kore early ack kore dey, fole worker crash korle 4 ta job e silent data loss hoy. Production e sob somoy `acks_late=True` ar `worker_prefetch_multiplier=1` set korte hoy.

### 3.2 Job Lifecycle, Retries, Visibility Timeouts & Graceful Shutdown

Ekta job tar jibondoshay koyekta deterministic state er moddhe diye jay. Ei state machine ta clear na thakle production e ghost jobs ar infinite retry loops toiri hoy.

```mermaid
stateDiagram-v2
    [*] --> Queued: Enqueue immediate
    [*] --> Delayed: Enqueue with run_at
    Delayed --> Queued: Delay elapsed
    Queued --> Active: Worker claims lease
    Active --> Completed: Ack before lease expires
    Active --> Queued: Lease expired (stalled worker)
    Active --> Delayed: Retryable error + backoff
    Active --> DeadLetter: Max retries or fatal error
    DeadLetter --> Queued: Manual replay after fix
    Completed --> [*]
```

Job execution er 5 ta critical mechanism under the hood:

1. **Visibility Timeout & Lock Renewal (Heartbeats):**
   Worker job claim korle broker/store ekta `lock_duration` (jemon 30s) set kore. Jodi job ta 2 minute chole, worker er background timer prottek `lock_duration / 2` (15s) por por lock extend kore. Worker OOM kill hole ba network partition e porle heartbeat bondho hoye jay; 30s por stalled-job checker job ta ke abar `Queued` state e return kore onno worker er jonno.
2. **Fencing Tokens & Idempotency:**
   Network pause ba GC stop-the-world (jemon 35s pause) hole original worker bhabte pare she ekhono lock dhore ache, othocho onno worker already oi job start kore diyeche. Tai every job handler **must be idempotent** (using an idempotency key like `invoice_id:attempt_bucket` in DB, see [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), ar strict resource mutation e monotonic `lock_token` / fencing token verify korte hoy.
3. **Exponential Backoff with Full Jitter:**
   Fixed 5-second retry use korle downstream payment gateway down thakle sob failed jobs eksathe 5 second por por retry kore thundering herd toiri kore. Standard formula holo `sleep = random(0, min(max_cap, base * 2^attempt))`. Example: `base = 2s`, `max_cap = 300s`, `max_attempts = 8` — retry delays spread hoye 2s, 4s, 8s, 16s, 32s, 64s, 128s, 256s er moddhe randomized thake.
4. **Error Classification (Retryable vs Fatal):**
   HTTP `429 Too Many Requests`, `503 Service Unavailable`, network `ETIMEDOUT`, ar Postgres serialization errors (`40001`) retryable. Kintu `400 Bad Request`, invalid JSON schema, ba deleted user account retry korle kono labh nei — eguloke immediately `UnrecoverableError` throw kore Dead-Letter Queue te pathate hoy jate worker capacity waste na hoy.
5. **Job Timeouts & Graceful Shutdown (`SIGTERM`):**
   External HTTP call ba DB query te hard timeout na thakle ekta stuck socket forever ekta worker slot hold kore rakhe. Protita job er jonno explicit execution timeout (`AbortController` in Node.js, `context.WithTimeout` in Go) set korun. Ar Kubernetes deployment rolling update er somoy pod `SIGTERM` pele worker er uchit: (a) notun job claim kora bondho kora, (b) current active jobs finish korar jonno `terminationGracePeriodSeconds` (jemon 60s) porjonto wait kora, ar (c) Redis/DB connections cleanly close kora.

### 3.3 Delayed Jobs & Recurring Schedules

Delayed jobs ("execute 3 days later") ar recurring jobs ("every Monday at 09:00 Asia/Dhaka") er implementation naive polling diye korle scale kore na. Under the hood 3 ta main data structure use hoy:

1. **Redis Sorted Set (`ZSET`) Priority Queue:**
   BullMQ ar Sidekiq delayed jobs ekta Redis `ZSET` e store kore jekhane `member = job_id` ar `score = run_at_unix_ms`. Insertion complexity `O(log N)`. Ekta lightweight poller ba blocking timer `ZRANGEBYSCORE delayed 0 <now_ms> LIMIT 0 100` run kore due jobs ber kore ar Lua script diye atomically `ZREM` + `LPUSH wait` kore. 1 million delayed jobs er jonno `ZSET` memory usage ~100–150 MB ar lookup latency sub-millisecond.
2. **Hierarchical Timing Wheels:**
   Jekhane tens of millions of short-lived timers thake (jemon Kafka Purgatory ba Netty connection timeouts), sekhane `O(log N)` heap/ZSET er poriborte **Hierarchical Timing Wheel** `O(1)` insert ar delete dey. Circular array er protita bucket ekta time tick represent kore (jemon 100ms, 1s, 60s wheels), ar clock hand advance korle bucket er sob timers fire hoy ba lower-granularity wheel e cascade hoy.
3. **Recurring Cron Nuances (Timezones, DST & Misfire Policies):**
   - **Timezone & DST:** Cron expressions always IANA timezone shoho store korun (jemon `America/New_York` ba `Asia/Dhaka`), UTC offset (`-05:00`) noy. US Daylight Saving Time spring-forward e `02:30` exist e kore na (job skip hote pare), ar fall-back e `01:30` duibar ashe (job duplicate hote pare). Mature schedulers UTC te next fire time pre-compute kore DST edge cases handle kore.
   - **Misfire Policy:** Jodi scheduler 15 minute down thake ar ekta per-minute job 15 ta tick miss kore, scheduler restart hole ki korbe? 3 ta explicit policy thaka uchit: `COALESCE` (ekbar run korbe latest state niye — billing/sync er jonno best), `SKIP` (missed runs ignore kore next future tick e jabe — live metrics snapshot er jonno), ba `CATCH_UP` (15 ta missed window sequential run korbe — hourly analytics ETL er jonno).
   - **Cron Jittering:** 100,000 tenant er daily report jodi sobai `0 0 * * *` e trigger hoy, midnight e DB CPU 100% spike korbe. Tenant ID hash kore deterministic offset add korun (`minute = hash(tenant_id) % 60`) jate load pura ghontay evenly spread hoy.

### 3.4 Postgres-as-a-Queue (`SKIP LOCKED`)

Onnek team initial stage e Redis ba RabbitMQ add kore infrastructure complexity baray, othocho tader PostgreSQL database nijei ekta rock-solid transactional job queue hishebe kaj korte pare — especially jokhon throughput 1,000–5,000 jobs/sec er niche thake.

**Why Postgres-as-a-Queue shines:** Apni ekta single ACID transaction e `INSERT INTO orders ...` ar `INSERT INTO background_jobs ...` duitai korte parben. Fole dual-write bug (order commit holo kintu Redis network fail koray job enqueue holo na) completely eliminate hoy — eta [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) er cleanest form.

**How `FOR UPDATE SKIP LOCKED` works under the hood:**
Traditional `SELECT ... FOR UPDATE` use korle Worker 2 ke Worker 1 er row lock release howa porjonto block hoye wait korte hoy — concurrency collapse kore. Postgres 9.5+ e `FOR UPDATE SKIP LOCKED` row-level exclusive lock acquire korar somoy already-locked rows gulo silently skip kore next unlocked row pick kore.

Execution flow:
1. Worker ekta CTE (`WITH next_job AS (...) UPDATE background_jobs ... RETURNING *`) run kore.
2. Partial B-tree index (`WHERE status = 'queued'`) er karone Postgres shudhu pending rows scan kore, completed/archived million rows touch kore na.
3. `UPDATE` atomically `status = 'processing'`, `locked_until = now() + interval '60 seconds'`, ar `attempts = attempts + 1` set kore transaction commit kore — lock duration matro 1–3ms!
4. Worker actual business logic (HTTP call, PDF render) DB transaction er **baire** chalay, jate long-running idle-in-transaction connections DB pool block na kore.
5. Job shesh hole worker `UPDATE background_jobs SET status = 'completed'` run kore. Crash hole ekta periodic reaper query `WHERE status = 'processing' AND locked_until < now()` rows ke abar `queued` (ba `failed` if `attempts >= max_attempts`) e reset kore.

**Scaling ceiling & MVCC caveat:** Postgres e protita `UPDATE` ekta dead tuple create kore (see [Concurrency Control, MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). High-churn queue table e per-second 2,000 updates hole aggressive `AUTOVACUUM` (`autovacuum_vacuum_scale_factor = 0.01`, `fillfactor = 70` for HOT updates) chara table bloat hoye query latency 2ms theke 500ms e jump kore. Completed jobs delete ba partition-drop kore table choto rakhte hoy. Dedicated libraries like **River** (Go) ar **Graphile Worker** / **pg-boss** (Node.js) Postgres `LISTEN/NOTIFY` use kore polling overhead komay ar idle latency 5ms er niche rakhe.

### 3.5 Distributed Cron & Leader-Based Schedulers

Single-server Linux `crontab` e 2 ta fatal flaw ache: server crash korle schedule miss hoy (no HA), ar 3 ta server e deploy korle sobai eksathe job fire kore (duplicate execution). Distributed cron design korte 3 ta proven pattern ache:

1. **Leader-Based Scheduler (Active-Passive Election):**
   Multiple scheduler instances (jemon 3 replicas) run kore, kintu shudhu **Leader** tick evaluate kore ar jobs enqueue kore. Leader election hoy etcd/ZooKeeper lease, Consul session, ba Postgres `pg_try_advisory_lock` diye (see [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)). Leader prottek 5 second e lease renew kore (TTL 15s). Leader crash korle 15s por ekta standby replica lock jite leader hoye jay.
   - *Critical danger:* Split-brain ba clock skew er karone brief window te 2 ta node nijeke leader bhabte pare (see [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Tai leader election er sathe **DB-level deduplication** mandatory.
2. **Idempotent Tick Ledger (Unique Execution Key):**
   Protita recurring schedule er ekta deterministic execution key thake: `(schedule_id, scheduled_for_timestamp)` — jemon `('daily_billing', '2026-12-21T00:00:00Z')`. Scheduler job enqueue korar aage ekta `scheduled_runs` table e `INSERT ... ON CONFLICT (schedule_id, scheduled_for) DO NOTHING` chalay. Even if 2 ta split-brain leader eki second e trigger kore, database unique constraint guarantee dey exactly 1 ta job enqueue hobe.
3. **Kubernetes `CronJob` Controller:**
   Kubernetes cluster use korle built-in `CronJob` resource (managed by `kube-controller-manager` via Raft-backed etcd leader election, see [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)) out-of-the-box distributed cron dey. Production e 3 ta field oboshshoi set korun:
   - `concurrencyPolicy: Forbid` (previous run shesh na hole notun pod spawn korbe na; `Allow` default dangerous for billing).
   - `startingDeadlineSeconds: 120` (controller down thakle 120s er beshi missed window skip korbe, infinite catch-up storm atkay).
   - `activeDeadlineSeconds: 1800` (stuck pod 30 minute por forcefully terminate korbe).
   Kubernetes `CronJob` per-job ekta fresh container spin up kore (cold start 3–15s), tai eta coarse-grained operational tasks (hourly backups, nightly reconciliation) er jonno darun, kintu sub-second ba 100,000 per-tenant dynamic schedules er jonno noy — sekhane DB-backed scheduler + worker pool dorkar.

### 3.6 Durable Workflow Engines (Temporal)

Normal job queue (BullMQ, SQS, Postgres) individual isolated tasks er jonno awesome. Kintu dhorun apnar ekta **30-day customer subscription lifecycle** ba **multi-service order checkout** ache:
1. Reserve inventory (Inventory Service)
2. Charge credit card (Stripe API)
3. Wait 14 days for trial / shipment confirmation (durable sleep!)
4. Wait for external webhook signal (`shipment_delivered`) or timeout after 7 days
5. Jodi step 2 fail kore, step 1 er inventory release korun (Saga compensation, see [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas))

Eta plain job queue diye banate gele apnake 6 ta alada queue, ekta custom state-machine DB table, polling cron jobs, ar complex retry/rollback gluing code likhte hobe. **Temporal** ei puro headache ta **Durable Execution** diye solve kore.

**How Temporal works under the hood:**

1. **Workflows vs Activities:**
   - **Workflow** holo orchestration logic (control flow, loops, timers, `try/catch` compensation). Workflow code **strictly deterministic** hote hoy — direct HTTP call, `Math.random()`, ba `Date.now()` kora nishedh.
   - **Activity** holo actual side-effecting unit of work (Stripe charge, DB query, email send). Activity non-deterministic hote pare ar tar nijer retry policy, heartbeat, ar timeout thake.
2. **Event Sourcing & Deterministic Replay:**
   Temporal Server protita workflow execution er jonno ekta append-only **Event History** database e (Cassandra, PostgreSQL, ba MySQL) persist kore: `WorkflowExecutionStarted`, `ActivityTaskScheduled`, `ActivityTaskCompleted(result)`, `TimerStarted(14 days)`, `TimerFired`.
   Worker jokhon 14 din por wake up hoy (ba process crash kore onno pod e restart hoy), Temporal worker code ta shuru theke abar execute kore — kintu already-completed activities gulo re-run na kore Event History theke tader saved return values inject kore dey! Fole worker exact line of code e exact local variables shoho resume hoy, jeno process ta kokhono crash e koreni.
3. **Task Queues & Scalability:**
   Temporal Server workers der push kore na; workers long-poll kore **Task Queues** theke Workflow Tasks ar Activity Tasks pull kore. History shards horizontally scale hoy (default 512–4096 shards), ar million concurrent sleeping workflows virtually zero worker RAM consume kore karon sleeping workflows worker memory theke evict hoye shudhu Temporal DB te timer row hishebe thake.
4. **Non-Determinism & Workflow Versioning:**
   Jehetu Temporal Event History replay kore, tai ekta 30-day running workflow er code deploy kore activity order change korle replay fail hoy (`NonDeterministicError`). Production e safe evolution er jonno Temporal er `patched("v2-add-fraud-check")` API use korte hoy, ja purono running workflows ke old code path e ar notun workflows ke new code path e chalay.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL `SKIP LOCKED` Transactional Job Queue

Ei SQL setup ta dekhaiche ki bhabe extra broker charai PostgreSQL 16 e production-safe job queue banano jay: partial index for fast claiming, `FOR UPDATE SKIP LOCKED` for zero lock contention, aggressive autovacuum for MVCC bloat prevention, ar crashed workers recover korar jonno reaper query.

```sql
-- 1. Queue table tuned for high-churn updates (fillfactor leaves room for HOT updates)
CREATE TABLE background_jobs (
    id              BIGSERIAL PRIMARY KEY,
    queue_name      TEXT NOT NULL DEFAULT 'default',
    job_type        TEXT NOT NULL,
    payload         JSONB NOT NULL,
    idempotency_key TEXT,
    status          TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'processing', 'completed', 'dead')),
    priority        SMALLINT NOT NULL DEFAULT 100,
    attempts        SMALLINT NOT NULL DEFAULT 0,
    max_attempts    SMALLINT NOT NULL DEFAULT 5,
    run_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until    TIMESTAMPTZ,
    locked_by       TEXT,
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
) WITH (
    fillfactor = 70,
    autovacuum_vacuum_scale_factor = 0.01,
    autovacuum_analyze_scale_factor = 0.01
);

-- Partial index keeps claim queries fast even with millions of historical rows
CREATE INDEX idx_jobs_claimable
    ON background_jobs (queue_name, priority ASC, run_at ASC, id ASC)
    WHERE status = 'queued';

-- Partial index for the stale-lock reaper query
CREATE INDEX idx_jobs_stalled
    ON background_jobs (locked_until)
    WHERE status = 'processing';

-- Prevent duplicate active/queued jobs for the same idempotency key
CREATE UNIQUE INDEX idx_jobs_idempotency
    ON background_jobs (queue_name, idempotency_key)
    WHERE idempotency_key IS NOT NULL AND status IN ('queued', 'processing');

-- 2. Atomic batch claim query executed by each worker (commits in ~1-3ms)
WITH candidate_jobs AS (
    SELECT id
    FROM background_jobs
    WHERE queue_name = $1
      AND status = 'queued'
      AND run_at <= now()
    ORDER BY priority ASC, run_at ASC, id ASC
    LIMIT $2
    FOR UPDATE SKIP LOCKED
)
UPDATE background_jobs j
SET status       = 'processing',
    attempts     = j.attempts + 1,
    locked_by    = $3,
    locked_until = now() + ($4 || ' seconds')::INTERVAL,
    updated_at   = now()
FROM candidate_jobs c
WHERE j.id = c.id
RETURNING j.id, j.job_type, j.payload, j.attempts, j.max_attempts;

-- 3. Reaper query (run every 30s by any worker/cron) to rescue crashed workers
UPDATE background_jobs
SET status       = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
    run_at       = now() + (POWER(2, LEAST(attempts, 8)) * INTERVAL '2 seconds'),
    locked_by    = NULL,
    locked_until = NULL,
    last_error   = COALESCE(last_error, 'Worker lease expired (stalled)'),
    updated_at   = now()
WHERE status = 'processing'
  AND locked_until < now();
```

**Banglish Explanation:** Ekhane `fillfactor = 70` dewa hoyeche jate status update korar somoy Postgres same heap page e HOT (Heap-Only Tuple) update korte pare ar index bloat kom hoy. `idx_jobs_claimable` partial index shudhu `status = 'queued'` rows rakhe, tai table e 50 lakh completed row thakleo claim query microseconds e chole. Ar `FOR UPDATE SKIP LOCKED` ensure kore 50 ta concurrent worker eksathe query chalaleo keu kauke block korbe na ba eki row duibar pick korbe na.

### 4.2 Production BullMQ Producer & Worker with Graceful Shutdown (TypeScript)

Nicher Node.js 20+ TypeScript example e BullMQ diye invoice PDF generation queue dekhaono hoyeche — jekhane deterministic `jobId` (deduplication), exponential backoff, `UnrecoverableError` separation, execution timeout, ar clean `SIGTERM` graceful shutdown ache.

```ts
import { Queue, Worker, Job, UnrecoverableError } from 'bullmq';
import IORedis from 'ioredis';

const QUEUE_NAME = 'invoice-generation';
const JOB_TIMEOUT_MS = 25_000;
const LOCK_DURATION_MS = 30_000;
const WORKER_CONCURRENCY = 10;

interface InvoiceJobPayload {
  readonly invoiceId: string;
  readonly tenantId: string;
  readonly billingCycle: string;
}

// BullMQ workers require maxRetriesPerRequest: null for blocking Redis commands
const redisConnection = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const invoiceQueue = new Queue<InvoiceJobPayload>(QUEUE_NAME, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 6,
    backoff: {
      type: 'exponential',
      delay: 2_000, // 2s, 4s, 8s, 16s, 32s, 64s (BullMQ supports jitter option in v5+)
    },
    // Bound Redis memory strictly: never keep unbounded job history in Redis
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 7 * 24 * 3_600, count: 5_000 },
  },
});

export async function enqueueInvoice(payload: InvoiceJobPayload): Promise<void> {
  // Deterministic jobId deduplicates repeated API/cron triggers for the same invoice
  const dedupJobId = `invoice:${payload.tenantId}:${payload.invoiceId}`;
  await invoiceQueue.add('render-and-email', payload, {
    jobId: dedupJobId,
    priority: 5,
  });
}

async function renderAndEmailInvoice(
  payload: InvoiceJobPayload,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch('http://pdf-renderer.internal/render', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `pdf-${payload.invoiceId}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  // 4xx client/data errors will never succeed on retry -> send straight to DLQ/failed
  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    throw new UnrecoverableError(`Fatal renderer error ${response.status} for ${payload.invoiceId}`);
  }
  if (!response.ok) {
    throw new Error(`Transient renderer failure: HTTP ${response.status}`);
  }
}

export const invoiceWorker = new Worker<InvoiceJobPayload>(
  QUEUE_NAME,
  async (job: Job<InvoiceJobPayload>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), JOB_TIMEOUT_MS);

    try {
      await renderAndEmailInvoice(job.data, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  },
  {
    connection: redisConnection,
    concurrency: WORKER_CONCURRENCY,
    lockDuration: LOCK_DURATION_MS,
    stalledInterval: 15_000,
    maxStalledCount: 2,
    // Protect downstream PDF service from burst traffic
    limiter: { max: 50, duration: 1_000 },
  },
);

invoiceWorker.on('failed', (job, err) => {
  console.error(`[${QUEUE_NAME}] Job ${job?.id} failed on attempt ${job?.attemptsMade}:`, err.message);
});

// Graceful shutdown: stop claiming new jobs, finish active jobs before Kubernetes SIGKILL
async function shutdown(signal: string): Promise<void> {
  console.info(`Received ${signal}, draining BullMQ worker...`);
  await invoiceWorker.close();
  await invoiceQueue.close();
  await redisConnection.quit();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
```

**Banglish Explanation:** Ei code e 4 ta production detail kheyal korun: (1) `removeOnComplete` ar `removeOnFail` explicit limit set kore, na hole koyek soptaho por completed job hashes Redis RAM full kore OOM crash korabe; (2) `400–499` (except `429`) error e `UnrecoverableError` throw kora hoyeche jate invalid payload 6 bar retry kore worker waste na kore; (3) `AbortController` diye `JOB_TIMEOUT_MS` (25s) enforce kora hoyeche, ja `LOCK_DURATION_MS` (30s) er cheye kom; ar (4) `SIGTERM` handler `worker.close()` call kore in-flight jobs safely complete kore exit hoy.

### 4.3 Temporal Durable Workflow with Timer & Saga Compensation (TypeScript)

Ekhon dekhun ekta 3-day payment dunning & provisioning workflow Temporal e koto clean bhabe lekha jay — ekhane zero cron scripts, zero manual state tables, ar automatic rollback (Saga compensation) built-in.

```ts
import { proxyActivities, sleep, ApplicationFailure } from '@temporalio/workflow';

interface BillingActivities {
  reserveSeatQuota(tenantId: string, seats: number): Promise<string>;
  releaseSeatQuota(reservationId: string): Promise<void>;
  chargePaymentMethod(tenantId: string, amountCents: number, idempotencyKey: string): Promise<string>;
  sendPaymentFailedEmail(tenantId: string, retryAfterHours: number): Promise<void>;
  activateSubscription(tenantId: string, chargeId: string): Promise<void>;
}

const activities = proxyActivities<BillingActivities>({
  startToCloseTimeout: '30 seconds',
  retry: {
    initialInterval: '2 seconds',
    backoffCoefficient: 2,
    maximumInterval: '2 minutes',
    maximumAttempts: 5,
    // Do not auto-retry hard card declines; let workflow handle dunning logic
    nonRetryableErrorTypes: ['CardDeclinedError'],
  },
});

export interface UpgradeSubscriptionInput {
  readonly tenantId: string;
  readonly seats: number;
  readonly amountCents: number;
  readonly orderId: string;
}

export async function upgradeSubscriptionWorkflow(input: UpgradeSubscriptionInput): Promise<string> {
  // Step 1: Reserve capacity (if later steps fail, we compensate by releasing it)
  const reservationId = await activities.reserveSeatQuota(input.tenantId, input.seats);
  const maxDunningAttempts = 2;

  try {
    let chargeId: string | null = null;

    for (let attempt = 1; attempt <= maxDunningAttempts; attempt++) {
      try {
        chargeId = await activities.chargePaymentMethod(
          input.tenantId,
          input.amountCents,
          `upgrade:${input.orderId}:try-${attempt}`,
        );
        break;
      } catch (err) {
        if (attempt === maxDunningAttempts) {
          throw err;
        }
        await activities.sendPaymentFailedEmail(input.tenantId, 72);
        // Durable sleep: persists a timer in Temporal Server and frees worker RAM for 72 hours!
        await sleep('72 hours');
      }
    }

    if (!chargeId) {
      throw ApplicationFailure.nonRetryable('Payment failed after all dunning attempts');
    }

    await activities.activateSubscription(input.tenantId, chargeId);
    return chargeId;
  } catch (err) {
    // Saga compensation runs reliably even if worker crashed mid-workflow
    await activities.releaseSeatQuota(reservationId);
    throw err;
  }
}
```

**Banglish Explanation:** Dekhun `await sleep('72 hours')` line ta — eta kono Node.js `setTimeout` noy! Temporal Server database e ekta 72-hour timer record kore worker theke workflow ta evict kore dey. 3 din por, even if apnar sob Kubernetes pods 10 bar redeploy hoye thake, Temporal ekta available worker e event history replay kore exact `for` loop er 2nd iteration theke execution resume korbe. Ar final charge fail hole `catch` block automatically `releaseSeatQuota` call kore Saga rollback complete korbe.

### 4.4 Production Kubernetes `CronJob` Configuration (YAML)

Distributed cron er jonno Kubernetes `CronJob` deploy korar somoy default values production e safe noy — nicher manifest e `concurrencyPolicy`, `startingDeadlineSeconds`, ar `timeZone` explicitly lock down kora hoyeche.

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-billing-reconciliation
  namespace: billing
spec:
  schedule: "15 2 * * *" # 02:15 daily, offset from midnight thundering herd
  timeZone: "Asia/Dhaka" # Explicit IANA timezone (Kubernetes 1.27+ GA)
  concurrencyPolicy: Forbid # Never overlap if previous run is still executing
  startingDeadlineSeconds: 300 # Skip if controller missed start by > 5 minutes
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 5
  jobTemplate:
    spec:
      backoffLimit: 2 # Retry failed pod at most 2 times
      activeDeadlineSeconds: 1800 # Hard kill pod if stuck longer than 30 minutes
      template:
        spec:
          restartPolicy: OnFailure
          terminationGracePeriodSeconds: 60
          containers:
            - name: reconciler
              image: registry.internal/billing-reconciler:2026.12.1
              args: ["--window=24h", "--idempotent"]
              resources:
                requests:
                  cpu: "250m"
                  memory: "256Mi"
                limits:
                  cpu: "1000m"
                  memory: "512Mi"
```

**Banglish Explanation:** Ekhane 2 ta detail sobcheye important: `schedule: "15 2 * * *"` midnight (`0 0 * * *`) traffic spike avoid kore, ar `concurrencyPolicy: Forbid` + `activeDeadlineSeconds: 1800` ensure kore ekta slow reconciliation job porer din er job er sathe collide korbe na ba cluster e zombie pod hoye forever resources hold korbe na.

## 5. System Designer's Trade-offs

Kon tool kothay use korben ta depend kore throughput, durability, operational budget, ar workflow complexity er upor.

| Dimension | Postgres `SKIP LOCKED` | Redis Queue (BullMQ / Sidekiq) | Broker Queue (Celery + RabbitMQ / SQS) | Distributed Cron (K8s CronJob / Leader) | Durable Workflow (Temporal) |
|---|---|---|---|---|---|
| **Throughput** | ~1,000–5,000 jobs/sec | ~10,000–50,000 jobs/sec | ~10,000–100,000+ msg/sec | Low (triggers / min) | ~1,000–20,000+ actions/sec (sharded) |
| **Transactional Enqueue** | Native ACID (same DB tx) | Needs Outbox pattern | Needs Outbox pattern | N/A (time-driven) | Needs Outbox or idempotent start |
| **Durability** | Full ACID WAL | In-memory (AOF risks 1s loss) | Disk-backed / multi-AZ (SQS) | etcd / DB backed | Full event-sourced DB history |
| **Long-Running State** | Manual status columns | Poor (ephemeral jobs) | Poor (stateless messages) | None (batch pod) | First-class (days/months durable sleep) |
| **Ops Complexity** | Very Low (existing DB) | Low–Medium (Redis HA) | Medium (RabbitMQ) / Low (SQS) | Low (K8s built-in) | High (Server + Persistence + Visibility) |
| **Best Fit** | Startups, ACID billing jobs | High-speed app jobs, delayed tasks | Cross-service async decoupling | Coarse periodic batch triggers | Multi-step Sagas, approvals, dunning |

### When to use
- **Postgres `SKIP LOCKED`:** Apnar already PostgreSQL ache, throughput under 2,000 jobs/sec, ar business state + job enqueue strictly atomic hote hobe (zero extra infra).
- **BullMQ / Sidekiq:** High-throughput app-level jobs (emails, image thumbnails, webhooks, rate-limited API syncs) jekhane sub-10ms latency ar rich delayed/priority features dorkar.
- **K8s `CronJob` / Leader Scheduler:** Fixed periodic triggers (nightly reports, DB cleanup, cache warmers) jekhane containerized batch execution ba fan-out trigger enqueue kora hoy.
- **Temporal:** Multi-step business processes ja hours/days/months cholte pare, external signals er jonno wait kore, ba failure e automatic Saga compensation dorkar (payments, onboarding, CI/CD pipelines, AI agent orchestrations).

### When NOT to use
- **Postgres `SKIP LOCKED`:** 10,000+ jobs/sec heavy churn workload e — MVCC dead tuples ar WAL write amplification apnar primary OLTP database ke slow kore debe.
- **Redis Job Queues:** Financial ledger ba zero-data-loss compliance workloads jekhane Redis primary failover e 1 second er AOF lag o unacceptable.
- **Temporal:** Simple fire-and-forget tasks (send 1 welcome email, resize 1 avatar) ba high-frequency streaming analytics (100k events/sec) — Temporal er event history write overhead overkill hobe.

### Pros
- **Decoupled resilience:** Downstream dependency (SMTP, Stripe, third-party webhook) 30 minute down thakleo user-facing API 202 Accepted return kore healthy thake, ar backlog pore smoothly drain hoy.
- **Independent scaling & isolation:** Heavy CPU workers (PDF/video) ke lightweight API pods theke separate node pool e autoscale kora jay queue depth metrics dekhe (see [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) and [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).
- **Auditable failure recovery:** Dead-Letter Queues ar Temporal Event History production failure debug ar safe replay drastically easy kore.

### Cons
- **Eventual consistency UX:** User immediate result pay na; frontend e polling, SSE, ba WebSocket notification build korte hoy (see [Real-Time Communication](/track-02-networking/09-real-time-communication)).
- **Hidden operational failures:** Queue silently grow korte pare ba DLQ bhorti hote pare — queue lag, oldest-job-age, ar DLQ count er upor alerting chara silent outages hoy.
- **Idempotency tax:** At-least-once delivery mane protita worker handler duibar run holeo safe thakte hobe (details in [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).

### Alternatives
- **Cloud-Managed Serverless Schedulers:** AWS EventBridge Scheduler (supports millions of one-time and recurring schedules without managing cron fleets) + AWS SQS + Lambda, ba Google Cloud Tasks / Cloud Scheduler.
- **Dedicated Durable Workflow Managed Platforms:** Temporal Cloud, AWS Step Functions (great for AWS-native JSON state machines without running workers, though per-state-transition pricing gets expensive at high volume), Inngest, ba Trigger.dev for TypeScript-first serverless durable functions.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Lease Expiry Shorter Than Actual Job Runtime (Silent Duplicate Execution)
- **Symptom:** Ekta long-running report ba payment capture job occasionally duibar execute hoy, user 2 ta duplicate email pay ba card 2 bar charge hoy, even though kono worker crash hoyni.
- **Root cause:** Queue er visibility timeout / `lockDuration` 30 seconds set kora, kintu job ta CPU-heavy PDF rendering er karone Node.js event loop 40 seconds block kore rakhe. Event loop blocked thakay lock-renewal heartbeat execute hoy na, broker job ta ke stalled bhebe onno worker ke diye dey, ar original worker o execution continue kore.
- **Fix:** CPU-bound tasks ke worker threads ba separate process e offload korun jate event loop heartbeats miss na kore, `jobTimeout` always `lockDuration` er niche (ba explicit heartbeat renewal shoho) rakhen, ar downstream side effects e idempotency key enforce korun.

### Pitfall 2: Unbounded Job History Causing Redis OOM Crash
- **Symptom:** BullMQ / Sidekiq queue 2 mash smooth cholar por hothat Redis memory 100% hit kore `OOM command not allowed when used memory > 'maxmemory'` throw kore, puro background processing ar cache freeze hoye jay.
- **Root cause:** Default config e completed ar failed jobs Redis e indefinitely retain hoy, othoba Redis e `maxmemory-policy allkeys-lru` set kora thakay Redis silently active queue metadata evict kore job queue corrupt kore dey.
- **Fix:** Always `removeOnComplete` ar `removeOnFail` e strict TTL + max count bound set korun. Job queue er jonno dedicated Redis instance use korun with `maxmemory-policy noeviction` — cache ar job queue kokhono eki Redis eviction pool e share korben na.

### Pitfall 3: Postgres Queue Table Bloat & Primary DB Meltdown
- **Symptom:** Postgres-as-a-queue system prothom 3 mash 2ms latency te cholar por hothat claim query 800ms+ nite thake, DB disk usage 50 GB bere jay othocho table e active job ache matro 200 ta.
- **Root cause:** High-frequency `INSERT` + `UPDATE` + `DELETE` MVCC dead tuples generate kore, ar default `autovacuum_vacuum_scale_factor = 0.2` (20%) bar bar trigger hoy na; plus ekta long-running analytics query (`idle in transaction` for 3 hours) `xmin` horizon hold kore rakhay `VACUUM` dead tuples reclaim korte pare na.
- **Fix:** Queue table e `fillfactor = 70` ar aggressive per-table autovacuum (`scale_factor = 0.01`) set korun, completed jobs delete korun ba daily time-partition drop korun, ar `idle_in_transaction_session_timeout = '30s'` enforce korun.

### Pitfall 4: Midnight Cron Thundering Herd & DST Double-Fire
- **Symptom:** Protidin rat 12:00 AM e API p99 latency 5x spike kore ar DB connection pool saturate hoye jay; US Daylight Saving fall-back night e 1:30 AM er recurring billing jobs duibar fire hoy.
- **Root cause:** Thousands of tenant schedules hardcoded `0 0 * * *` e aligned thakay sob job eksathe fire hoy, ar local wall-clock cron evaluator timezone-naive implementation use kore.
- **Fix:** Deterministic per-tenant jitter add korun (jemon `hash(tenant_id) % 60` minute spread), schedules always UTC ba explicit IANA timezone engine e evaluate korun, ar DB unique constraint `(schedule_id, scheduled_for)` diye double-fire guarantee-level e block korun.

### Pitfall 5: Non-Deterministic Code Breaking Temporal Replay
- **Symptom:** Notun code deploy korar por long-running active Temporal workflows stuck hoye `NonDeterministicError` loop e pore jay.
- **Root cause:** Developer workflow function er vitore directly `new Date()`, `Math.random()`, ba ekta notun `await activities.sendSlack()` insert koreche purono running workflows er history guard na korei — replay korar somoy recorded Event History er sathe new command sequence mismatch hoy.
- **Fix:** Workflow code e sob side effects Activity er vitore rakhen, Temporal er deterministic `workflow.now()` ar `uuid4()` use korun, ar in-flight workflows er control flow modify korte always `patched("change-id")` versioning guard use korun.

### 1-Minute Cheat Sheet

- **Offload slow work off the request path:** HTTP handler 50–100ms er moddhe job enqueue kore `202 Accepted` return korbe; heavy I/O, PDF, email, webhooks sob background workers e jabe.
- **Start with Postgres `SKIP LOCKED` under ~2k jobs/sec:** Existing PostgreSQL e atomic ACID enqueue (zero dual-write) ar zero extra infra; partial index + `fillfactor = 70` + aggressive autovacuum mandatory.
- **Use Redis queues (BullMQ / Sidekiq) for high-speed app jobs:** Dedicated Redis with `noeviction`, bounded `removeOnComplete`/`removeOnFail`, ar Lua-based atomic state transitions.
- **Design every worker for at-least-once delivery:** Visibility timeouts, network partitions, ar retries duplicate runs create korbei — idempotency keys non-negotiable.
- **Backoff with jitter + error classification:** Transient errors e exponential backoff + full jitter use korun; fatal `4xx` / validation errors immediately Dead-Letter Queue te pathan.
- **Bound every job and drain gracefully:** Hard execution timeout (`AbortController` / `context.WithTimeout`) set korun, ar `SIGTERM` e notun job claim bondho kore active jobs finish kore exit hoy.
- **Never trust single-node `crontab` in production:** Distributed cron er jonno Kubernetes `CronJob` (`concurrencyPolicy: Forbid`) ba Leader Election + DB unique tick ledger `(schedule_id, scheduled_for)` use korun, ar midnight thundering herd avoid korte schedule jitter korun.
- **Graduate to Temporal for multi-step durable workflows:** Jokhon workflows days/months chole, human/webhook signals er jonno wait kore, ba Saga compensation lage, tokhon event-sourced durable execution brittle status-flag spaghetti replace kore.
- **Monitor queue age, not just queue depth:** 10,000 jobs in queue fine hote pare jodi drain rate 2,000/sec hoy (5s lag); alerting always **oldest queued job age**, **DLQ growth rate**, ar **worker saturation** er upor set korun.
