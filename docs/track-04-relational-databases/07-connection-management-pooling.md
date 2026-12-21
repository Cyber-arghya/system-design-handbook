---
title: "Connection Management & Pooling"
description: "Postgres connection costs, application pools vs PgBouncer modes, sizing formulas, prepared statements, serverless storms, and RDS Proxy."
---

# Connection Management & Pooling

> Stateless API server ba serverless function 10x scale kora shohoj — kintu protiti instance jodi direct PostgreSQL e connection khule, tahole 30 second er moddhe puro database `too many clients already` diye crash korbe. Ei module e amra dekhbo Postgres connection keno eto expensive, pooler kivabe kaj kore, ar production e right pool size kivabe calculate korte hoy.

**Prerequisites:** [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic) · [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekta flash sale shuru holo. Traffic 10x bere jawar sathe sathe Kubernetes Horizontal Pod Autoscaler (HPA) apnar API server ke 10 ta pod theke 80 ta pod e scale kore dilo. Protiti pod e Node.js ba Java app tar default in-memory pool size `20` rekheche. Simple gunfol dekhun: `80 pods * 20 connections = 1,600` database connections. Kintu apnar 8-vCPU PostgreSQL primary er `max_connections` chilo `300`.

Ki ghotbe?

- Notun pod gulo start hotei error khabe: `FATAL: sorry, too many clients already`.
- On-call junior engineer panic kore `max_connections` bariye `2,000` kore dilo ar Postgres restart dilo.
- Prothom 2 minute mone holo "fix hoye gese!" Tarpor hothat DB er RAM 100% fill hoye OOM Killer Postgres ke mere fello — othoba CPU 100% e giye protiti query er p99 latency `35ms` theke `4.8s` e jump korlo, jodio actual QPS ager cheye kome gese!

Eta kono slow SQL query er problem na — eta **connection management** er problem. PostgreSQL er design e protiti client connection ekta heavyweight OS resource. Ekta 8-core server ekshathe 8 ta CPU instruction chalate pare; take jodi 1,500 ta active connection den, tahole 95% CPU time query chalano te na giye OS context switching, memory management, ar internal lock fight e noshto hoy.

Ekta real-world analogy dei: dhorun ekta bank branch e 8 ta teller counter ache (apnar 8 ta CPU core). Jodi 1,000 jon customer ekshathe counter er bhitore dhuke 1,000 ta line banay ar ekshathe kotha bole, teller ra karo kaaj-i korte parbe na — shob shomoy bhir shamlatei chole jabe. Tar bodole bank e thake ekta **waiting lounge ar token machine** (connection pooler). 1,000 jon customer lounge e shanto hoye boshe thake (low memory), ar ekshathe shudhu 16 jon counter e giye 5ms e nijer kaaj shesh kore ber hoye jay. Total throughput 5x theke 10x bere jay, ar bank crash kore na.

Real-world production systems e ei problem char jaygay shobcheye beshi dekha jay:

1. **Kubernetes autoscaling & rolling deployments:** Deployment er shomoy purono ar notun pod eksathe run kore (briefly 2x connection count).
2. **Microservice proliferation:** 15 ta microservice jodi protiti 20 ta kore connection dhore rakhe, tahole idle obosthay-i 300 connection block hoye thake.
3. **Serverless spikes:** AWS Lambda, Cloud Run, ba Vercel Functions 3 second e 1,000 ta container spin up korte pare — protiti 1 ta connection khullei Postgres shesh.
4. **Idle-in-transaction leaks:** Ekta bug transaction open rekhe external HTTP call kore, ar connection ta 60 second dhore onno keu use korte pare na.

## 2. Architecture & Visual Diagram

Production PostgreSQL deployment e connection management dui-tier architecture follow kore: app server er bhitore chhoto **application pool**, tar shamne centralized **external pooler** (PgBouncer ba AWS RDS Proxy), ar DDL migration ba `LISTEN/NOTIFY` er jonno ekta alada **direct admin path**.

```mermaid
flowchart LR
  subgraph Compute["Compute Tier (High Fan-In)"]
    POD1["API Pods (50x, app pool=10)"]
    POD2["Worker Pods (20x, app pool=5)"]
    LAMBDA["Serverless Functions (500x burst, pool=1)"]
  end

  subgraph PoolTier["Pooling Tier (Multiplexing)"]
    NLB["Internal TCP Load Balancer"]
    PGB1["PgBouncer / RDS Proxy Node 1"]
    PGB2["PgBouncer / RDS Proxy Node 2"]
  end

  subgraph DataTier["Database Tier (8 vCPU, max_connections=120)"]
    PG[("PostgreSQL 16 Primary")]
    RO[("Read Replica")]
  end

  ADMIN["Migration Job / Admin CLI (Direct)"]

  POD1 --> NLB
  POD2 --> NLB
  LAMBDA --> NLB
  NLB --> PGB1
  NLB --> PGB2
  PGB1 -->|"25 server conns (tx mode)"| PG
  PGB2 -->|"25 server conns (tx mode)"| PG
  PGB1 -. "read pool (25 conns)" .-> RO
  PGB2 -. "read pool (25 conns)" .-> RO
  ADMIN -->|"direct session (max 5)"| PG
```

**Diagram walkthrough:**

- **Compute Tier:** 50 ta API pod, 20 ta worker pod, ar 500 ta serverless invocation eksathe **1,100+ client TCP connections** open korte pare. Protiti pod nijer chhoto local pool use kore jate local TCP handshake repeat na hoy.
- **Internal TCP Load Balancer + Multiple Poolers:** Single PgBouncer instance single-threaded ar Single Point of Failure (SPOF). Tai HA setup e minimum 2 ta PgBouncer node (ba managed multi-AZ RDS Proxy) ekta L4 load balancer er pichone rakha hoy.
- **Pooling Tier (Multiplexing):** Dui PgBouncer node mile 1,100+ client socket ke matro `50` ta real PostgreSQL primary connection e multiplex kore (`25` per PgBouncer node). Baki client gulo idle thake ba microsecond er jonno pool queue te wait kore.
- **Direct Admin / Migration Path:** Schema migration (`ALTER TABLE`), `pg_dump`, ba `LISTEN/NOTIFY` listener direct Postgres e connect kore (bounded budget: 5–10 connections), karon transaction-mode pooling e session-scoped command ar long-running lock safe na ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).

## 3. Deep Dive & Working Mechanism

### 3.1 The True Cost of a PostgreSQL Connection

Onno onek database (jemon MySQL/InnoDB) thread-per-connection model use kore, kintu PostgreSQL (version 16 porjonto) **process-per-connection** architecture use kore. Protiti notun client connect korle master `postmaster` process ekta puro OS `fork()` kore alada backend process banay. Ei design isolation ar crash safety dey, kintu 4 ta boro cost niye ashe:

1. **Per-connection RAM overhead:** Ekta fresh idle Postgres backend process shuru te matro `1.5–2 MB` private RSS memory ney. Kintu shei connection jotobar query chalay, Postgres tar private memory te `RelCache` (table metadata), `CatCache` (system catalog entries), ar `PlanCache` (prepared query plans) load kore — ar ei cache gulo connection close na howa porjonto free hoy na! Ekta busy schema te (hundreds of tables ba partitioned tables) protiti idle connection shohojei **`8–15 MB` RAM** dhore rakhe. Tar upor query er protiti sort ba hash join node `work_mem` (e.g., `16 MB`) allocate korte pare. 1,000 idle connections * 10 MB = **10 GB RAM wasted** — ei RAM ta `shared_buffers` ba OS page cache e thakle disk I/O onek kom hoto.
2. **Handshake & process creation latency:** Ekta brand-new connection khulte lage:
   - TCP 3-way handshake: 1 RTT (~0.5–2ms same AZ, ~2–5ms cross-AZ)
   - TLS 1.3 negotiation ([TLS & HTTPS](/track-02-networking/05-tls-and-https)): 1–2 RTT + CPU crypto cost
   - `postmaster` `fork()` + backend initialization + SCRAM-SHA-256 auth: 5–15ms
   Total cold-connect time: **`15–50ms`**! Apnar query nije jodi `2ms` ney, tahole protiti request e notun connection khulle 95% time shudhu handshake ei chole jabe.
3. **CPU scheduler thrashing:** Ekta 8-vCPU machine ekshathe shudhu 8 ta process CPU core e run korte pare. Jodi 200 ta backend process eksathe runnable hoy, Linux CFS scheduler protiti millisecond e process swap (context switch) korbe. Protiti context switch L1/L2 CPU cache invalidate kore, instruction pipeline flush kore, ar query execution time 5x–10x slow kore dey.
4. **Internal shared-memory & snapshot contention:** Protiti connection Postgres er shared `PGPROC` array te ekta slot ney. Protiti transaction start e MVCC snapshot nite `GetSnapshotData()` chole ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)). PostgreSQL 14+ e snapshot caching add koray *idle* connection er snapshot cost onek komeche, kintu hundreds of *active* connections ekhono `ProcArrayLock`, `BufferMapping` LWLock, ar WAL insertion lock e severe contention toiri kore.

### 3.2 Application Pools vs PgBouncer (Session, Transaction & Statement Modes)

Connection problem solve korar jonno amra duita alada layer er pooler use kori:

- **Application-level pool (`pg.Pool` in Node.js, `pgxpool` in Go, HikariCP in Java):** App process er memory te pre-warmed TCP+TLS connections dhore rakhe. Per-request handshake latency `30ms` theke `0ms` e namiye ane. **Limit:** Protiti app pod nijer pool nije manage kore; 50 ta pod ke keu coordinate kore na. Ekta pod 100% idle thakleo tar 15 ta DB connection onno pod use korte pare na.
- **External connection pooler (PgBouncer):** Client ar Postgres er majhe bose. PgBouncer C language e lekha single-threaded event-loop proxy (`epoll`/`kqueue`), ja protiti client connection er jonno matro **`~2 KB` RAM** ney! Tai ekta chhoto PgBouncer container shohojei `5,000–10,000` client connection handle kore tader `30–50` ta real Postgres server connection e multiplex korte pare.

PgBouncer er **tin ta pooling mode** ache — mode choice-i shobcheye critical architectural decision:

1. **Session Pooling (`pool_mode = session`):**
   Client connect korle PgBouncer ekta real Postgres backend assign kore, ar client disconnect na kora porjonto shei backend ta client er kachei thake.
   - *Multiplexing:* Khub kom (1:1 ratio active client der jonno). Shudhu short-lived connection er handshake save kore ar `max_client_conn` queue dey.
   - *Compatibility:* 100% Postgres feature support (`SET`, temp tables, `LISTEN/NOTIFY`, session advisory locks, `PREPARE`).

2. **Transaction Pooling (`pool_mode = transaction`):**
   Client jokhon ekta transaction (`BEGIN` ... `COMMIT`, ba single autocommit query) chalay, shudhu shei koyek millisecond er jonno PgBouncer ekta Postgres backend assign kore. `COMMIT` ba `ROLLBACK` howar sathe sathe backend ta pool e fire jay ar onno client use korte pare!
   - *Multiplexing:* Massive — `10:1` theke `100:1` (e.g., 3,000 app sockets → 40 Postgres backends). Web APIs mostly network wait, JSON parsing, ar business logic e time katay; 95% time DB connection idle thake. Transaction mode shei idle time ta reclaim kore.
   - *Compatibility:* Session-level state kaj kore na! `SET search_path` (without `LOCAL`), `CREATE TEMP TABLE` (without `ON COMMIT DROP`), `LISTEN/NOTIFY`, `pg_advisory_lock()` (use `pg_advisory_xact_lock()` instead), `WITH HOLD` cursors — egulo client er next transaction e onno backend e chole jawar karone silent bug ba error toiri kore.

3. **Statement Pooling (`pool_mode = statement`):**
   Protiti individual SQL statement shesh howar sathe sathe backend pool e return hoy.
   - *Multiplexing:* Maximum theoretical multiplexing.
   - *Compatibility:* Multi-statement transaction (`BEGIN` ... `COMMIT`) **strictly forbidden** — PgBouncer error throw korbe! Shudhu pure autocommit read-only analytics ba OLAP dashboard e limited use case ache. General OLTP app e eta use kora hoy na.

Nicher sequence diagram ta dekhay kivabe Transaction Pooling e Client A ar Client B ekta single Postgres Backend share kore, kono reconnect chharai:

```mermaid
sequenceDiagram
  participant CA as "Client A (App Pod 1)"
  participant CB as "Client B (App Pod 2)"
  participant PGB as "PgBouncer (Transaction Mode)"
  participant PG1 as "Postgres Backend 1"

  CA->>PGB: BEGIN and SELECT balance FOR UPDATE
  PGB->>PG1: Assign Backend 1 to Client A
  PG1-->>PGB: Row returned
  PGB-->>CA: Row returned
  CB->>PGB: SELECT product BY id
  Note over PGB: Client B waits briefly in pool queue
  CA->>PGB: UPDATE balance and COMMIT
  PGB->>PG1: UPDATE balance and COMMIT
  PG1-->>PGB: COMMIT OK (Backend 1 now free)
  PGB-->>CA: COMMIT OK
  PGB->>PG1: Assign Backend 1 to Client B
  PG1-->>PGB: Product row returned
  PGB-->>CB: Product row returned
```

### 3.3 The Connection Sizing Formula & Queuing Math

Database tuning e shobcheye counter-intuitive truth holo: **connection barale throughput bare na — ekta peak er por throughput druto pore jay ar tail latency skyrocket kore.**

Classic HikariCP ar PostgreSQL community benchmark formula holo:

```text
optimal_active_connections = (core_count * 2) + effective_spindle_count
```

Purono spinning HDD er jug e `effective_spindle_count` mane chilo physical disk er shongkha. Modern NVMe SSD ar cloud block storage (AWS EBS gp3/io2) e disk parallelism onek beshi, kintu CPU ar RAM bandwidth bottleneck hoy. Tai 2025+ production PostgreSQL er jonno practical rule of thumb holo:

- **OLTP workload (fast indexed queries, 1–5ms):** `2x to 4x vCPU cores` active server connections.
  - 4 vCPU Postgres → `10–16` active connections
  - 8 vCPU Postgres → `20–32` active connections
  - 16 vCPU Postgres → `40–64` active connections
- **Mixed / I/O-heavy workload (some cache misses, network storage wait):** `3x to 5x vCPU cores`, kintu peak CPU utilization 75–80% er niche rakhte hobe.

Keno matro `32` ta connection diyei 10,000+ QPS possible? **Little's Law** dekhun ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)):

```text
L = lambda * W
  L      = concurrent active DB connections (concurrency)
  lambda = queries per second (throughput)
  W      = average query execution time in seconds
```

Dhorun apnar index properly tuned ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)), ar average query time `W = 2ms` (`0.002s`). Tahole matro `L = 32` ta connection diyei:

```text
lambda = L / W = 32 / 0.002s = 16,000 QPS
```

Ar jodi apni `32` er bodole `500` ta connection eksathe chalate den, context switching er karone `W` bere `2ms` theke `80ms` hoye jabe — tokhon `500 / 0.080s = 6,250 QPS`! Mane 15x beshi connection diye throughput 2.5x **kome gelo** ar p99 latency 40x **kharaap holo**.

**Two-tier budget formula** (jokhon multiple PgBouncer instance thake):

```text
postgres_max_connections >=
    (pgbouncer_nodes * default_pool_size)
  + (pgbouncer_nodes * reserve_pool_size)
  + admin_and_migration_connections
  + replication_connections
  + superuser_reserved_connections
```

Concrete example ekta **8-vCPU primary** er jonno:

- 2 ta PgBouncer node, protiti `default_pool_size = 20`, `reserve_pool_size = 5` → `2 * 25 = 50` connections.
- Admin, migrations, monitoring (`postgres_exporter`), background maintenance → `15` connections.
- Streaming replication + logical replication slots ([Replication](/track-05-database-internals-scaling/02-replication)) → `10` connections.
- `superuser_reserved_connections` → `5` connections.
- Total Postgres `max_connections = 100` (comfortable headroom, ~1 GB max backend RAM worst-case).
- App side: 50 ta API pod, protiti app pool `max = 10` → `500` client connections PgBouncer e (`max_client_conn = 2000`). Queueing ta PgBouncer e sub-millisecond e hoy, Postgres e na!

### 3.4 Prepared Statements with Connection Poolers

Prepared statements SQL parsing ar query planning CPU cost komay (client `Parse` kore ekta named statement banay, pore shudhu `Bind` + `Execute` pathay). Kintu PostgreSQL e prepared statements **backend process er local session memory te stored thake**.

Purono PgBouncer (version `< 1.21`) e Transaction Pooling er sathe prepared statements **completely broken** chilo. Keno? Step by step dekhun:

1. Client A PgBouncer ke bole `Parse("stmt_get_user", "SELECT * FROM users WHERE id = $1")`.
2. PgBouncer Backend 1 assign kore; Backend 1 `stmt_get_user` cache kore. Transaction commit hoy, Backend 1 pool e fire jay.
3. 10ms por Client A next transaction e `Execute("stmt_get_user", [42])` pathay.
4. Eibar PgBouncer Client A ke **Backend 2** dey! Backend 2 `stmt_get_user` chine na → **`ERROR: prepared statement "stmt_get_user" does not exist`**.
5. Reverse bug o hoy: Client B jodi same generic name `"s1"` diye `Parse` kore Backend 1 e → **`ERROR: prepared statement "s1" already exists`**.

**Modern Solution (PgBouncer 1.21+, released late 2023 and standard in 2025+):**

PgBouncer 1.21 theke **native protocol-level prepared statement support** introduce koreche! Apni shudhu `pgbouncer.ini` te `max_prepared_statements = 200` (any value `> 0`) set korben. Internally PgBouncer ja kore:

1. Client jokhon protocol-level `Parse("stmt_get_user", SQL)` pathay, PgBouncer sheta intercept kore client er local map e save kore ar ekta unique internal server name (e.g., `PGBOUNCER_1`) assign kore.
2. Client jokhon porer transaction e `Execute("stmt_get_user")` pathay, PgBouncer check kore assigned Backend 2 te `PGBOUNCER_1` already prepared kina.
3. Jodi na thake, PgBouncer automatically age `Parse("PGBOUNCER_1", SQL)` send kore, tarpor `Bind` + `Execute` forward kore — application kichui ter pay na!
4. `max_prepared_statements` limit cross korle PgBouncer LRU (Least Recently Used) eviction kore purono statement `Close` kore dey.

**Critical caveats jeta seniors der jantei hoy:**

- Eta shudhu **wire protocol-level** prepared statements (`Parse`/`Bind`/`Execute`) e kaj kore. SQL-level `PREPARE foo AS SELECT ...` ar `EXECUTE foo` ekhono Transaction Pooling e broken thake!
- Memory multiplier: Jodi apnar `default_pool_size = 40` ar `max_prepared_statements = 500` hoy, tahole worst case e `40 * 500 = 20,000` cached query plans Postgres backend memory te thakte pare. Tai `max_prepared_statements` `100–200` er moddhe rakha safe.
- Older PgBouncer (`< 1.21`) ba legacy proxy thakle driver level e disable korte hoy: Go `pgx` e `pgx.QueryExecModeExec` (unnamed prepared statements, round-trip kom) ba `QueryExecModeSimpleProtocol`; Prisma te connection URL e `?pgbouncer=true`; Node `pg` e named `name` property omit korle unnamed statement use hoy ja safe.

### 3.5 Serverless Connection Storms

Serverless platforms (AWS Lambda, Google Cloud Run, Vercel Functions, Cloudflare Workers) horizontal scaling er jonno darun ([Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture)), kintu relational database er jonno ekta classic nightmare create kore: **the serverless connection storm**.

Storm ta kivabe trigger hoy:

1. Hothat ekta marketing push notification ba webhook burst elo: 1 second e 800 ta concurrent request.
2. AWS Lambda 800 ta fresh execution environment (microVM) boot kore.
3. Protiti Lambda cold start e DB driver initialize kore. Jodi protiti Lambda te pool size `2` o thake, tahole `800 * 2 = 1,600` concurrent TCP + TLS + SCRAM-SHA-256 handshakes 2 second er bhitore Postgres e aghat kore!
4. Postgres `max_connections` hit kore error dey. Lambda failure dekhe API Gateway ba SQS trigger retry kore ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)) — retry storm shuru hoy.
5. **The Frozen Container Leak:** Request shesh hole AWS Lambda container ke kill kore na; 5–15 minute er jonno **freeze** kore rakhe warm reuse er jonno. Container frozen thakleo tar TCP socket ta Postgres e **open (idle)** theke jay! Fole traffic kome jawar poreo hundreds of zombie idle connections DB er slots ar RAM block kore rakhe.

**Serverless Connection Storm thamanor 4-layer defense:**

1. **External transaction pooler:** Shob serverless traffic PgBouncer, Supavisor, ba RDS Proxy diye pathan — kokhonoi direct Postgres endpoint e na.
2. **`max: 1` per serverless instance:** Ekta Lambda ekshathe ekta request-i handle kore (unless Node async concurrency configured). Tai pool size `1` (ba max `2`) rakhun, ar client creation handler er **baire** (module scope) korun jate warm invocation connection reuse korte pare. Aggressive `idleTimeoutMillis` (e.g., `5000–10000ms`) din.
3. **HTTP / WebSocket stateless drivers (Edge runtimes):** Cloudflare Workers ba Vercel Edge e raw TCP socket thake na ba cold-start handshake too slow. Ekhane HTTP/WebSocket SQL proxy (jemon Neon Serverless Driver over WebSockets/HTTP fetch, ba AWS RDS Data API) use kora hoy — TLS connection pool ta proxy edge e persistent thake, serverless function shudhu single HTTPS POST kore!
4. **Concurrency caps & queue buffering:** Non-interactive Lambda (webhook processor, event consumer) er jonno **Reserved Concurrency** limit set korun ar shamne SQS queue diye rate-controlled drain korun ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

### 3.6 AWS RDS Proxy: Managed Pooling, Pinning & Fast Failover

Self-hosted PgBouncer maintain kora (HA failover, TLS cert rotation, OS patching, monitoring) chhoto team er jonno operational burden. AWS ekhane **RDS Proxy** provide kore — ekta fully managed, multi-AZ, serverless-scaled database proxy ja VPC er bhitore RDS/Aurora er shamne bose.

RDS Proxy er **tin ta superpower**:

1. **Managed transaction-level multiplexing + IAM Auth:** App gulo AWS Secrets Manager ba short-lived IAM auth tokens diye RDS Proxy te connect kore (zero hardcoded DB passwords). Proxy automatically underlying DB instance er `max_connections` er ekta percentage (`MaxConnectionsPercent`, default `100%`, recommended `75–85%`) borrow kore multiplex kore.
2. **Fast Failover (up to 66% faster):** Standard RDS/Aurora Multi-AZ failover e 30–60 second downtime hoy, karon DNS record update hote ar client app gulo stale DNS cache flush kore reconnect korte time lage ([High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery)). RDS Proxy actively cluster topology track kore: primary crash korle proxy client connection gulo drop kore na — active query fail kore kintu TCP socket dhore rakhe, notun primary promote howar sathe sathe (typically `5–15s`) traffic transparently notun primary te route kore dey, zero DNS TTL delay!
3. **Automatic scaling:** Traffic barle RDS Proxy background e compute scale kore, single-threaded PgBouncer er moto 1-core bottleneck e pore na.

**RDS Proxy er hidden trap — Session Pinning:**

RDS Proxy transaction multiplexing kore thik-i, kintu client jodi session-level state mutate kore, tahole RDS Proxy safety er jonno shei client ke ekta specific Postgres backend er sathe **pin** kore dey (session mode e downgrade hoye jay) client disconnect na kora porjonto!

Ki ki karone Postgres e **pinning** hoy:

- Session parameter change: `SET timezone = 'UTC'`, `SET search_path = ...` (`SET LOCAL` inside a transaction pinning kore na!).
- Temporary table creation: `CREATE TEMP TABLE ...` (even with `ON COMMIT DROP` in some cases — avoid temp tables on pooled paths).
- Session-level advisory locks (`pg_advisory_lock`) — transaction-level `pg_advisory_xact_lock` safe.
- `LISTEN` / `NOTIFY` commands ba declared cursors (`DECLARE ... CURSOR`).
- Prepared statements larger than `16 KB` (PostgreSQL on RDS Proxy supports protocol prepared statements up to 16 KB without pinning; SQL `PREPARE` pins!).
- Setting `statement_timeout` via `SET` instead of `SET LOCAL` or connection startup options.

Jodi apnar ORM protiti connection e `SET extra_float_digits = 3` ba `SET application_name = ...` pathay, tahole 100% connection pinned hoye jabe — RDS Proxy er multiplexing **0%** e neme ashbe! Tai production e CloudWatch metric **`DatabaseConnectionsCurrentlySessionPinned`** e alert lagano mandatory.

## 4. Practical Examples (Code / SQL / Config)

<PgPoolCalculator />

### 4.1 Production `pgbouncer.ini` (Transaction Mode + Prepared Statements)

Nicher config ta ekta **8-vCPU PostgreSQL 16 primary** er shamne 2 ta HA PgBouncer 1.22+ node er protiti te deploy korar jonno production-ready setup. Ekhane transaction pooling, native prepared statement caching, SCRAM-SHA-256 auth, ar strict queue timeouts configure kora ache.

```ini
; /etc/pgbouncer/pgbouncer.ini
; Target: 2x HA PgBouncer 1.22+ nodes in front of an 8-vCPU PostgreSQL 16 primary
; Total DB budget: 2 nodes * (20 default + 5 reserve) = 50 max server connections

[databases]
; App traffic connects to "orders_tx" in transaction mode
orders_tx = host=pg-primary.internal port=5432 dbname=orders pool_size=20 reserve_pool=5

; Read-heavy reporting routes to read replica
orders_ro = host=pg-replica.internal port=5432 dbname=orders pool_size=25 reserve_pool=5

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432

; Modern password hashing (never use md5 or trust in production)
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
; Dynamic auth lookup avoids syncing userlist.txt on password rotation
auth_user = pgbouncer_auth
auth_query = SELECT usename, passwd FROM pgbouncer.get_auth($1)

; Core multiplexing mode
pool_mode = transaction

; Client & server connection caps
max_client_conn = 2500
default_pool_size = 20
min_pool_size = 5
reserve_pool_size = 5
reserve_pool_timeout = 3

; Enable PgBouncer 1.21+ protocol-level prepared statement multiplexing
max_prepared_statements = 200

; Crucial timeouts to prevent cascading queues & hung sockets
query_wait_timeout = 10
client_idle_timeout = 300
server_idle_timeout = 600
server_lifetime = 3600
server_connect_timeout = 5
server_login_retry = 5

; Ignore harmless startup parameters sent by ORMs/drivers (prevents connection errors)
ignore_startup_parameters = extra_float_digits,options

; TLS between clients -> PgBouncer and PgBouncer -> Postgres
client_tls_sslmode = require
client_tls_key_file = /etc/pgbouncer/certs/server.key
client_tls_cert_file = /etc/pgbouncer/certs/server.crt
server_tls_sslmode = verify-full
server_tls_ca_file = /etc/pgbouncer/certs/rds-ca-bundle.pem

; Admin console access for Prometheus exporter & debugging
admin_users = pgbouncer_admin
stats_users = pgbouncer_stats
```

**Keno ei setting gulo critical:**

- `max_prepared_statements = 200` thakay Prisma, Go `pgx`, ba Java JDBC er protocol-level prepared statement transaction mode eo smoothly kaj korbe.
- `query_wait_timeout = 10` mane kono client 10 second er beshi pool queue te wait korle fast-fail korbe — unlimited queue buildup kore API pod OOM hobe na.
- `server_lifetime = 3600` (1 hour) purono backend process ke recycle kore, jate Postgres er `RelCache`/`PlanCache` memory leak indefinitely na bare.
- `reserve_pool_size = 5` + `reserve_pool_timeout = 3` mane normal 20 ta connection 3 second dhore full thakle emergency 5 ta extra connection temporarily borrow hobe.

### 4.2 Production TypeScript `pg.Pool` (Microservice & Serverless-Safe)

Application side e `pg.Pool` (Node.js 20+ / TypeScript) er right configuration khub important: timeout, pool cap, serverless singleton reuse, ar graceful shutdown. Ekhane dekha hocche kivabe same codebase container pod ar AWS Lambda duitar jonnoi safe pool size set kore.

```ts
// db/pool.ts — Production PostgreSQL pool for PgBouncer / RDS Proxy
import { Pool, type PoolClient, type PoolConfig } from 'pg';

const IS_SERVERLESS = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL);

// Serverless gets max=1 per execution environment; K8s pods stay small (5-10)
// because PgBouncer handles heavy multiplexing downstream.
const MAX_POOL_CONNECTIONS = IS_SERVERLESS ? 1 : Number(process.env.DB_POOL_MAX ?? 10);
const CONNECT_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = IS_SERVERLESS ? 10_000 : 30_000;
const STATEMENT_TIMEOUT_MS = 8_000;
const IDLE_IN_TX_TIMEOUT_MS = 10_000;

const poolConfig: PoolConfig = {
  connectionString: process.env.DATABASE_URL, // Points to PgBouncer :6432 or RDS Proxy
  max: MAX_POOL_CONNECTIONS,
  min: 0, // Allow scaling down to 0 during off-peak / frozen Lambda periods
  connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  idleTimeoutMillis: IDLE_TIMEOUT_MS,
  // Kill runaway queries & leaked transactions even if app code crashes
  statement_timeout: STATEMENT_TIMEOUT_MS,
  idle_in_transaction_session_timeout: IDLE_IN_TX_TIMEOUT_MS,
  // Allow Node process to exit cleanly when only idle pool sockets remain (vital for Lambda)
  allowExitOnIdle: IS_SERVERLESS,
  ssl: { rejectUnauthorized: true },
};

// Module-level singleton: reused across warm serverless invocations
export const dbPool = new Pool(poolConfig);

// Mandatory: unhandled idle client errors crash the Node.js process
dbPool.on('error', (err: Error) => {
  console.error('[dbPool] Unexpected idle client error:', {
    message: err.message,
    totalCount: dbPool.totalCount,
    idleCount: dbPool.idleCount,
    waitingCount: dbPool.waitingCount,
  });
});

// Safe transaction wrapper: guarantees release() even on thrown errors
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    // Use SET LOCAL so state resets on COMMIT/ROLLBACK (never pins RDS Proxy / breaks PgBouncer)
    await client.query('SET LOCAL lock_timeout = $1', ['3000ms']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((rbErr: unknown) => {
      console.error('[dbPool] Rollback failed:', rbErr);
    });
    throw err;
  } finally {
    // CRITICAL: always release back to the pool, or connections leak permanently
    client.release();
  }
}

// Graceful shutdown for Kubernetes SIGTERM (drain in-flight queries before pod exit)
export async function shutdownPool(): Promise<void> {
  await dbPool.end();
}
```

**Lokkho korun:** `withTransaction` helper e `SET LOCAL lock_timeout` use kora hoyeche, plain `SET` na. Karon `SET LOCAL` transaction shesh holei reset hoy — tai PgBouncer transaction mode e onno client ke contaminate kore na ar RDS Proxy te session pinning trigger kore na. Ar `finally { client.release(); }` ensure kore exception holeo connection leak hobe na.

### 4.3 Terraform Configuration for AWS RDS Proxy

Managed AWS setup e Lambda ar ECS/EKS er shamne RDS Proxy kivabe Infrastructure as Code (Terraform) diye deploy korte hoy, ta nicher config e dekhano holo:

```hcl
# infra/rds-proxy.tf — Managed PostgreSQL connection pooling with IAM auth & fast failover

resource "aws_db_proxy" "orders_proxy" {
  name                   = "orders-prod-pg-proxy"
  engine_family          = "POSTGRESQL"
  role_arn               = aws_iam_role.rds_proxy_role.arn
  vpc_subnet_ids         = var.private_subnet_ids
  vpc_security_group_ids = [aws_security_group.rds_proxy_sg.id]

  require_tls         = true
  idle_client_timeout = 1800 # 30 minutes
  debug_logging       = false # Enable temporarily only when hunting session pinning

  auth {
    auth_scheme               = "SECRETS"
    iam_auth                  = "REQUIRED" # Enforce short-lived IAM tokens from Lambda/EKS
    secret_arn                = aws_secretsmanager_secret.orders_db_creds.arn
    client_password_auth_type = "POSTGRES_SCRAM_SHA_256"
  }
}

resource "aws_db_proxy_default_target_group" "orders_target_group" {
  db_proxy_name = aws_db_proxy.orders_proxy.name

  connection_pool_config {
    # Cap proxy at 80% of RDS max_connections, leaving 20% for migrations & admin
    max_connections_percent      = 80
    # Keep 20% warm to absorb sudden Lambda bursts without cold-connect storms
    max_idle_connections_percent = 20
    # Fail fast after 10s instead of default 120s so upstream API timeouts stay bounded
    connection_borrow_timeout    = 10
    # Explicitly track session pinning filters if needed
    session_pinning_filters      = ["EXCLUDE_VARIABLE_SETS"]
  }
}

resource "aws_db_proxy_target" "orders_cluster_target" {
  db_proxy_name          = aws_db_proxy.orders_proxy.name
  target_group_name      = aws_db_proxy_default_target_group.orders_target_group.name
  db_cluster_identifier  = aws_rds_cluster.orders_aurora.id
}
```

Ekhane **`connection_borrow_timeout = 10`** khub critical! AWS er default holo `120` second. Apnar API gateway timeout jodi 30 second hoy ar RDS Proxy 120 second wait kore, tahole client already disconnect hoye retry korbe kintu proxy backend e zombie queue build korbe. Default 120s ke always apnar API latency budget er niche namiye anben.

### 4.4 PostgreSQL 16 Connection Diagnostics & Guardrails (SQL)

Incident er shomoy ba capacity review te ei SQL queries gulo apnake 10 second e bole debe connection kothay jachche ar kon query pool starve korche:

```sql
-- 1. Live connection breakdown by state, application, and wait event
SELECT
  coalesce(application_name, 'unknown') AS app,
  state,
  wait_event_type,
  wait_event,
  count(*) AS conn_count,
  max(extract(epoch FROM now() - state_change))::int AS max_state_age_sec
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY 1, 2, 3, 4
ORDER BY conn_count DESC;

-- 2. Find "idle in transaction" zombies blocking pool recycling & VACUUM
SELECT
  pid,
  usename,
  application_name,
  now() - xact_start AS tx_duration,
  now() - state_change AS idle_duration,
  left(query, 120) AS last_query
FROM pg_stat_activity
WHERE state = 'idle in transaction'
  AND now() - state_change > interval '5 seconds'
ORDER BY tx_duration DESC;

-- 3. Database-level safety guardrails (applies even if an app forgets client timeouts)
ALTER DATABASE orders SET statement_timeout = '10s';
ALTER DATABASE orders SET idle_in_transaction_session_timeout = '15s';
ALTER DATABASE orders SET lock_timeout = '5s';
```

Ar PgBouncer admin console (`psql -p 6432 -U pgbouncer_admin pgbouncer`) e dhuke live saturation dekhar jonno:

```sql
-- Inspect active vs waiting clients and server pool utilization in PgBouncer
SHOW POOLS;
```

`SHOW POOLS` output e `cl_waiting` (waiting clients) ar `maxwait` (seconds the oldest client waited) jodi consistently `> 0` hoy, tahole bujhben apnar slow queries pool saturate korche — connection baranor age slow queries optimize korun ([Query Planning & Optimization](/track-04-relational-databases/05-query-optimization)).

## 5. System Designer's Trade-offs

Connection pooling strategy select kora depend kore apnar compute model (long-lived pods vs serverless), Postgres feature usage (`LISTEN/NOTIFY`, temp tables), ar operational maturity er upor:

| Strategy | Multiplexing Ratio | Prepared Statements | Session Features (`SET`, Temp Tables, `LISTEN`) | Failover & Auth Features | Operational Overhead |
|---|---|---|---|---|---|
| Direct Connection (No Pool) | 1:1 (new per request) | Broken / wasted | Full | Manual DNS + static creds | Zero (but fails at >50 QPS) |
| App Pool Only (`pg.Pool` / `pgxpool` / HikariCP) | 1:1 per pod slot | Full native | Full | Manual DNS + static creds | Very low (built into driver) |
| PgBouncer (Session Mode) | Low (~2:1–5:1) | Full native | Full | Basic (needs HA + VIP/NLB) | Medium (self-hosted HA) |
| PgBouncer (Transaction Mode, v1.21+) | Very High (10:1–100:1) | Protocol-level (`max_prepared_statements`) | Restricted (`SET LOCAL`, xact locks only) | Basic (needs HA + VIP/NLB) | Medium (self-hosted HA) |
| PgBouncer (Statement Mode) | Extreme (100:1+) | Limited | None (no multi-statement tx) | Basic | Medium (niche OLAP only) |
| AWS RDS Proxy | High (10:1–50:1, unless pinned) | Protocol-level (up to 16 KB) | Pins session (kills multiplexing) | Fast failover (~66% faster) + IAM auth | Very low (managed, billed per DB vCPU) |
| HTTP / WS Proxy (Neon / RDS Data API) | Extreme (stateless edge) | Proxy-managed | Limited / stateless per call | Managed HTTP endpoint | Very low (vendor lock-in + HTTP overhead) |

### When to use an external transaction pooler (PgBouncer / RDS Proxy)

- Apnar Kubernetes cluster e 15+ pods ba multiple microservices same PostgreSQL instance share kore.
- Apni serverless compute (AWS Lambda, Cloud Run, Vercel Functions) theke PostgreSQL e connect korchen.
- Total `pods * app_pool_size` apnar Postgres instance er `4x vCPU` cross kore jachche.
- Rolling deployment ba autoscaling burst e connection count spike kore.

### When NOT to use transaction-mode pooling

- Chhoto monolith (1–3 app instances, 8-vCPU DB, total connections `< 30`) — ekta well-tuned in-app pool (`pgxpool`/`HikariCP`) enough; extra network hop ar operational complexity dorkar nai.
- Dedicated real-time worker ja `LISTEN/NOTIFY`, persistent advisory locks, ba multi-step `CREATE TEMP TABLE` session state er upor heavily dependent — ei specific worker er jonno session mode ba bounded direct connection use korun.
- Long-running ETL / DDL migration / `pg_dump` jobs — egulo always direct connection e chalate hoy jate transaction pooler er `query_wait_timeout` ba shared pool slots block na hoy.

### Pros of external connection pooling

- **Massive memory savings:** 3,000 idle app sockets `30 GB` Postgres RAM er bodole `6 MB` PgBouncer RAM ney.
- **Peak DB throughput:** Postgres ke optimal active concurrency zone (`2x–4x vCPU`) e dhore rakhe, CPU thrashing bondho hoy.
- **Elastic compute decoupling:** Apni 10 pod theke 200 pod e scale korleo Postgres er connection count flat `40` e thake.
- **Zero-downtime maintenance:** PgBouncer er `PAUSE` / `RESUME` / `RECONNECT` commands diye minor switchover ba planned maintenance client errors chharai kora jay.

### Cons & risks

- **Extra network hop:** Protiti query te `0.3–1.5ms` latency add hoy (sidecar pattern e ~0.1ms, centralized pooler e ~1ms).
- **Session-state footguns:** Transaction mode e careless `SET` ba ORM behavior subtle bug (cross-request state leak) ba RDS Proxy pinning create kore.
- **Pooler as a bottleneck / SPOF:** Single PgBouncer node single-threaded (1 CPU core limit — roughly 20k–50k simple QPS per instance); scale korte multiple instances behind NLB ba `SO_REUSEPORT` lagbe.
- **RDS Proxy cost:** AWS RDS Proxy underlying DB er vCPU onujayi hourly charge kore (`~$0.015/vCPU/hr`) — ekta 64-vCPU Aurora cluster e month e `$700+` shudhu proxy bill hote pare, jekhane self-hosted PgBouncer `$40` e chole!

### Alternatives to PgBouncer & RDS Proxy

- **Odyssey (Yandex, C):** Multi-threaded PostgreSQL pooler. Single PgBouncer instance 1-CPU-core bottleneck hit korle Odyssey 16–32 core effortlessly utilize kore.
- **Supavisor (Supabase, Elixir/BEAM):** Cloud-native, multi-tenant, horizontally scalable Postgres pooler — lakhs of concurrent client connections ar serverless tenant routing er jonno built.
- **PgCat (PostgresML, Rust) / PgDog:** Transaction pooling er pashapashi automatic **read/write query splitting**, load balancing across read replicas, ar client-side sharding support kore.
- **Pgpool-II:** Pooling + query caching + read/write splitting kore, kintu heavy architecture ar complex failover behavior er karone modern teams mostly PgBouncer + Patroni prefer kore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Pitfall 1: Connection exhaustion hole blindly `max_connections` barano.**
  *Symptom:* `too many clients already` fix korte `max_connections` 200 theke 2,000 kora holo. Kichukkhon por Postgres RAM OOM crash korlo, ba peak load e p99 latency `30ms` theke `5s` e gelo ar CPU 100% sys-time e stuck.
  *Root cause:* Protiti backend process `5–15 MB` RAM ney ar hundreds of runnable processes OS context-switching storm toiri kore.
  *Fix:* `max_connections` chhoto rakhun (`100–300` max on typical primaries), shamne PgBouncer transaction mode boshan, ar active DB connections `2x–4x vCPU` er bhitore cap korun.

- **Pitfall 2: `idle in transaction` zombies starving the entire connection pool.**
  *Symptom:* DB CPU matro 15%, kono slow query nai, kintu shob API request `connection timeout` / `query_wait_timeout` diye 503 dicche.
  *Root cause:* Application code `BEGIN` korar por transaction open rekhe ekta slow third-party HTTP API (jemon Stripe ba SMS gateway) call koreche, ba error path e `COMMIT`/`ROLLBACK` miss koreche. Transaction open thakay PgBouncer backend ta onno client ke dite parchena!
  *Fix:* External network call kokhonoi DB transaction er bhitore korben na. Mandatory database guardrail set korun: `ALTER DATABASE app SET idle_in_transaction_session_timeout = '15s'`, ar `pg_stat_activity` er `idle in transaction` count monitor korun ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

- **Pitfall 3: Running schema migrations or `LISTEN/NOTIFY` through Transaction Pooling.**
  *Symptom:* Migration tool hang hoye thake, `pg_advisory_lock` kokhono release hoy na, ba `LISTEN` channel e notification ashe na.
  *Root cause:* Transaction mode e `LISTEN`, session advisory locks, ar `SET lock_timeout` (without `LOCAL`) next statement e onno backend e chole jay. Ar migration er `ALTER TABLE` lock pool er valuable server slot ghontar por ghonta block kore rakhe.
  *Fix:* Maintain two connection strings: `DATABASE_URL` (pooled, transaction mode for app traffic) ar `DIRECT_DATABASE_URL` (direct Postgres or session mode, strictly for migrations, `LISTEN/NOTIFY`, and admin tasks).

- **Pitfall 4: Silent RDS Proxy Session Pinning killing multiplexing at peak traffic.**
  *Symptom:* RDS Proxy laganor poreo traffic spike e `ConnectionBorrowTimeout` errors ashche ar DB er connection count 100% hit korche.
  *Root cause:* ORM ba startup script connection e `SET search_path` ba `SET timezone` ba SQL `PREPARE` run korche, jar fole RDS Proxy protiti client ke ekta DB backend e pin kore diyeche.
  *Fix:* CloudWatch e `DatabaseConnectionsCurrentlySessionPinned` metric alert set korun. Debug mode on kore RDS Proxy logs e exact pinning SQL statement khuje ber korun, `SET` ke `SET LOCAL` e convert korun, ar protocol-level prepared statements use korun.

- **Pitfall 5: `ERROR: prepared statement "s1" does not exist` after adding PgBouncer.**
  *Symptom:* Production e PgBouncer transaction mode enable korar sathe sathe 40% API requests random `prepared statement does not exist` error dicche.
  *Root cause:* PgBouncer version `< 1.21` (ba `max_prepared_statements = 0` default) use kora hoyeche, kintu app driver (Go `pgx`, Prisma, Java JDBC) default e named prepared statements use korche.
  *Fix:* PgBouncer `1.21+` e upgrade kore `max_prepared_statements = 200` set korun. Jodi legacy pooler e stuck thaken, driver config e unnamed/simple protocol mode enable korun (e.g., `?pgbouncer=true` in Prisma, `QueryExecModeExec` in Go `pgx`).

- **Pitfall 6: Single PgBouncer instance becoming a SPOF or 1-CPU bottleneck.**
  *Symptom:* Database healthy (30% CPU), API pods healthy, kintu throughput 25,000 QPS e hard ceiling hit korche ar PgBouncer container restart dile 100% outage.
  *Root cause:* PgBouncer single-threaded — ekta process ekta CPU core er beshi use korte pare na. Ar single replica deployment e restart mane full disconnect.
  *Fix:* Run minimum 2–3 PgBouncer replicas behind an internal NLB (ba Kubernetes DaemonSet / sidecar per pod with capped per-pod pool sizes), ar multi-core scaling lagle Odyssey ba Supavisor evaluate korun ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)).

### 1-Minute Cheat Sheet

- **Postgres = process-per-connection:** protiti connection `~5–15 MB` RAM (with caches) + `15–50ms` TCP/TLS/SCRAM handshake cost ney; `1,000` active connections CPU thrashing diye database ke slow kore dey.
- **Optimal active connections:** `(core_count * 2) + effective_spindle_count` — modern SSD te practically **`2x–4x vCPU cores`** (8-vCPU primary → `20–32` active connections).
- **Little's Law (`L = lambda * W`):** `2ms` query te matro `32` connections diyei `16,000 QPS` possible; queuing in a pooler beats thrashing inside Postgres every time.
- **Two-tier pooling:** App pool (`pg.Pool`/`pgxpool`, small size `5–10` per pod) eliminates local handshakes; external pooler (**PgBouncer / RDS Proxy**) caps global DB connections across all pods and Lambdas.
- **PgBouncer modes:** `session` (full features, low multiplexing), **`transaction`** (10x–100x multiplexing, production default, no session state), `statement` (autocommit only, breaks `BEGIN`/`COMMIT`).
- **Prepared statements + poolers:** Always run **PgBouncer 1.21+** with `max_prepared_statements = 100–200` (protocol-level only; SQL `PREPARE` still breaks transaction mode).
- **Serverless storm defense:** Never point Lambda/Vercel directly at Postgres — use PgBouncer/RDS Proxy (or HTTP/WS driver), set `max: 1` per function in module scope, and cap concurrency.
- **RDS Proxy trade-off:** Gives fast failover (~66% faster, bypasses DNS lag) + IAM auth, kintu watch `DatabaseConnectionsCurrentlySessionPinned` — `SET` (without `LOCAL`), temp tables, and `LISTEN` silently disable multiplexing.
- **Mandatory DB guardrails:** Set `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` at the database level, and set `query_wait_timeout` / `connection_borrow_timeout` low (`5–10s`) to prevent cascading queues.
- **Two URLs pattern:** Always route app queries through `DATABASE_URL` (transaction pooler) and migrations / `LISTEN` / `pg_dump` through `DIRECT_DATABASE_URL`.
