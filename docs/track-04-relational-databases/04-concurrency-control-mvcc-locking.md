---
title: "Concurrency Control: MVCC & Locking"
description: "2PL, PostgreSQL MVCC (xmin/xmax, VACUUM, bloat), row and table locks, SKIP LOCKED, optimistic locking, deadlocks, and advisory locks."
---

# Concurrency Control: MVCC & Locking

> Ekshathe 5,000 jon user same database e read ar write korle kivabe data corrupt na hoye fast thake? Ei module e amra PostgreSQL er MVCC internals, row/table locking, `SKIP LOCKED`, optimistic locking, deadlock handling, ar advisory locks er puro mechanism shikhbo.

**Prerequisites:** [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e eid flash sale cholche. Ekta popular headphone er stock baki ache matro **1 ta**. Thik ek-i millisecond e 200 jon user "Buy Now" button e click korlo. Apnar 10 ta API server ekshathe database e query pathalo:

1. `SELECT stock FROM products WHERE id = 42;` -> shobai dekhe `stock = 1`.
2. Application check kore `stock >= 1` -> shobai pass kore jay.
3. Shobai chalay `UPDATE products SET stock = stock - 1 WHERE id = 42;` -> 200 jon user ke order confirmation email chole gelo, ar `stock` hoye gelo `-199`!

Abar arekta scenario bhabun. Apnar finance team ekta monthly revenue report run korche (`SELECT SUM(amount) FROM orders WHERE created_at >= ...`) jeta 12 second dhore cholbe. Jodi ei read query ta puro `orders` table ke lock kore rakhto, tahole oi 12 second e kono customer notun order place korte parto na — checkout p99 latency 40ms theke 12,000ms e jump korto!

Database engine ke ekshathe duita biporit goal balance korte hoy:

- **Correctness (Isolation):** Concurrent transaction gulo jeno eke oporer data corrupt na kore (no lost updates, no dirty reads, no negative inventory). Isolation level er formal theory amra [Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation) e dekhechi; ei module e dekhbo database engine **bhitore kivabe** sheta enforce kore.
- **Concurrency (Throughput):** Ekjon user er read ba write jeno onno 1,000 jon unrelated user ke line e dar koriye na rakhe.

Ekta simple analogy bhabun — ekta shared Google Doc ba library er boi:

- **Pure Locking (Two-Phase Locking):** Library te ekta matro physical copy ache. Keu jodi edit korar jonno boi ta ney (write lock), tahole onno keu sheta **porteo** parbe na jotokkhon na shey boi ta ferot dey. Safe, kintu bhir barle shobai daraye thakbe.
- **MVCC (Multi-Version Concurrency Control):** Ekjon editor jodi boi tar notun edition likhe, shey purono edition ta muche dey na — shey notun page print kore pashapashi rakhe. Reader ra purono consistent edition porte thake kono wait charai, ar editor nijer notun edition complete kore publish (commit) kore dey.

Real-world production system e concurrency control chhara kichu-i tikte pare na:
- **Payment ledger & wallet** ([Design a Payment System (Stripe)](/track-15-case-studies/10-payment-system)) e double-spend atkate row locking ar deterministic lock ordering lage.
- **Flash sale & seat booking** ([Design Ticket Booking & Flash Sales (Ticketmaster)](/track-15-case-studies/11-ticket-booking-flash-sale)) e high contention handle korte pessimistic `FOR UPDATE` ba optimistic `version` check lage.
- **Background job workers & outbox relay** ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) e multiple worker jeno same job duibar na ney, shejonno `FOR UPDATE SKIP LOCKED` use hoy.
- **Zero-downtime migrations** ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)) e table lock queue bujhte na parle ekta chhoto `ALTER TABLE` puro production site freeze kore dite pare.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay PostgreSQL e ekta concurrent workload kivabe **MVCC Snapshot** (readers never block writers) ar **Lock Manager** (writers coordinate on shared rows and tables) er moddhe bhag hoye kaaj kore.

```mermaid
flowchart TD
  C1["Reader Tx (xid 105)"] --> SNAP["MVCC Snapshot Manager"]
  C2["Writer Tx A (xid 104)"] --> LM["Lock Manager (Table & Advisory Locks)"]
  C3["Writer Tx B (xid 106)"] --> LM

  SNAP --> HEAP["Heap Page (Tuple Version Chain)"]
  LM -->|"Row Lock via tuple xmax"| HEAP

  subgraph HEAP_DETAIL["Heap Page Storage"]
    V1["Tuple v1: xmin=100, xmax=104 (balance=500)"]
    V2["Tuple v2: xmin=104, xmax=0 (balance=400, uncommitted)"]
    V1 -->|"ctid pointer"| V2
  end

  HEAP --> HEAP_DETAIL
  C1 -. "Sees v1 (no lock wait)" .-> V1
  C3 -. "Waits for xid 104 commit" .-> V2
  VAC["Autovacuum Worker"] -. "Reclaims dead tuple v1 after snapshots advance" .-> HEAP_DETAIL
```

**Diagram walkthrough:**

- **Writer Tx A (`xid 104`)** `balance = 500` ke `400` e update korche. PostgreSQL in-place overwrite kore na; shey purono tuple `v1` er `xmax` e `104` boshiye dey ar notun tuple `v2` insert kore jar `xmin = 104`.
- **Reader Tx (`xid 105`)** thik ei shomoy `SELECT` chalay. MVCC Snapshot Manager bole `104` ekhono uncommitted, tai Reader kono lock wait charai `v1` (`balance = 500`) pore return kore. **Readers never block writers, writers never block readers.**
- **Writer Tx B (`xid 106`)** same row update korte chay. Row-level lock manager `v1` er `xmax = 104` dekhe bujhe jay `104` active ache — tai Tx B queue te wait kore jotokkhon na `104` commit ba rollback kore.
- **Autovacuum Worker** background e check kore kon purono tuple (`v1`) ar kono active snapshot er jonno visible na. Shesh porjonto `v1` "dead tuple" hisebe mark hoy ar vacuum shei space reuse er jonno free kore dey.

## 3. Deep Dive & Working Mechanism

### 3.1 Two-Phase Locking (2PL)

MVCC ashar age classic relational database gulo **Two-Phase Locking (2PL)** use korto. 2PL er mul rule holo protiti transaction duita strict phase follow korbe:

1. **Growing phase:** Transaction notun lock acquire korte pare (read er jonno Shared Lock `S`, write er jonno Exclusive Lock `X`), kintu kono lock release korte parbe na.
2. **Shrinking phase:** Ekbar ekta lock release korle ar kono notun lock acquire kora jabe na.

Production database e **Strict 2PL (S2PL)** beshi common: transaction tar shob exclusive lock (ar onek engine e shared lock o) dhore rakhe ekdom `COMMIT` ba `ROLLBACK` porjonto. Ete **cascading abort** hoy na — mane Tx A abort korle Tx B (je Tx A er uncommitted value porto) ke abar abort korte hoy na.

**2PL er boro limitation:**
- **Readers block writers, writers block readers.** Ekta 5-second analytical `SELECT` jodi 100,000 row te Shared Lock ney, tahole oi 100,000 row er ekta-teo kono `UPDATE` cholte parbe na 5 second dhore.
- **High deadlock rate:** Duita transaction jodi age `S` lock niye pore `X` lock e upgrade korte chay same row te, tahole instant deadlock hoy.
- **Tail latency spikes:** Ekta slow transaction lock dhore rakhle baki shob request pichone line diye latency 10x–100x bariye dey.

Ei jonno modern OLTP database (PostgreSQL, MySQL InnoDB, Oracle) pure 2PL chhere **MVCC + selective locking** model e chole esheche: read gulo lock-free snapshot theke chole, ar shudhu concurrent write-write conflict handle korte short-lived row lock use hoy.

### 3.2 MVCC Internals in PostgreSQL

PostgreSQL er MVCC implementation MySQL InnoDB theke ekdom alada. InnoDB purono version gulo alada **undo log** e rakhe ar table page in-place update kore. PostgreSQL tar ulto: **shob tuple version directly main table er heap page e thake** (storage engine layout er jonno dekhun [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

#### Tuple Header Fields (`xmin`, `xmax`, `ctid`, `t_infomask`)

PostgreSQL e protiti row version (tuple) er shamne 23-byte er ekta hidden system header thake. Tar moddhe concurrency control er jonno 4 ta field critical:

- **`xmin` (32-bit Transaction ID / XID):** Kon transaction ei tuple version ta insert (ba update er fole create) koreche.
- **`xmax` (32-bit XID):** Kon transaction ei tuple ke delete koreche ba update kore replace koreche. Active/live row er jonno `xmax = 0` (ba aborted transaction er XID, ba row-lock holder er XID).
- **`ctid` (Tuple Physical Location):** `(page_number, item_offset)` pair, jemon `(4, 17)`. Update hole purono tuple er `ctid` notun tuple er physical location ke point kore (version chain).
- **`t_infomask` (Hint Bits):** Commit status cache. Protibar `pg_xact` (CLOG) lookup kore check korte hoy na je `xmin` commit hoyeche kina — prothom je reader check kore, shey tuple er header e `HEAP_XMIN_COMMITTED` hint bit set kore dey. Ete poroborti read onek fast hoy, kintu prothom `SELECT` e o page dirty hoye disk write korte pare!

#### How `INSERT`, `UPDATE`, and `DELETE` Work Under MVCC

1. **`INSERT`:** Notun tuple heap page e write hoy `xmin = current_xid`, `xmax = 0` niye.
2. **`DELETE`:** Row physical bhabe muche jay na! Shudhu purono tuple er `xmax = current_xid` set kora hoy.
3. **`UPDATE`:** PostgreSQL e update mane internally **`DELETE` + `INSERT`**:
   - Purono tuple e `xmax = current_xid` boshe.
   - Notun tuple create hoy `xmin = current_xid`, `xmax = 0` niye.
   - Purono tuple er `ctid` notun tuple e point kore.
   - Jodi update kora column ta kono index e na thake ar same 8KB heap page e faka jayga thake, PostgreSQL **HOT (Heap-Only Tuple)** optimization use kore — index update korte hoy na, ja write amplification ar index bloat dramatic bhabe komay ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).

#### Snapshots & Visibility Rules

Jokhon kono query chole, PostgreSQL ekta lightweight **Snapshot** toiri kore (`pg_current_snapshot()` diye dekha jay, jemon `104:108:104,106`):

- **`xmin` (snapshot horizon, `104`):** Er niche shob XID already finished (committed or aborted).
- **`xmax` (snapshot upper bound, `108`):** Er shoman ba beshi shob XID snapshot newar pore start hoyeche — invisible.
- **`xip_list` (in-progress list, `104, 106`):** `xmin` ar `xmax` er majhe kon transaction gulo ekhono cholche — tader change invisible.

Isolation level onujayi snapshot kokhon newa hoy:
- **`READ COMMITTED` (PostgreSQL default):** Protiti SQL statement er shurute notun snapshot newa hoy.
- **`REPEATABLE READ` / `SERIALIZABLE`:** Puro transaction er prothom query te ekbar-i snapshot newa hoy ar transaction shesh howa porjonto sheta fixed thake.

Ekta tuple current snapshot er jonno **visible** hobe jodi ebong shudhu jodi:
1. Tuple er `xmin` committed hoy AND current snapshot e visible hoy (mane `xmin < snap.xmax` and not in `xip_list`), AND
2. Tuple er `xmax` either `0`, OR aborted, OR shudhu row-lock holder (`HEAP_XMAX_IS_LOCKED_ONLY`), OR uncommitted/invisible to current snapshot.

#### Dead Tuples, Bloat, `VACUUM`, and XID Wraparound

Jehetu `UPDATE` ar `DELETE` purono tuple ke heap e rekhe dey, heavy write workload e table er bhitore dead tuple jomte thake:

- **Table & Index Bloat:** Dhorun ekta 1 GB table er protiti row dine 5 bar update hoy. Autovacuum jodi pace rakhte na pare, table ta 1 GB actual data dhoreo 8 GB disk ar shared_buffers dokhol kore thakbe. Sequential scan ar cache hit ratio dhoshe porbe.
- **Autovacuum:** Background daemon automatically dead tuple gulo free space map (FSM) e mark kore jate notun insert/update oi space reuse korte pare. Default trigger formula:
  ```text
  vacuum_threshold = autovacuum_vacuum_threshold (50)
                   + autovacuum_vacuum_scale_factor (0.20) * live_tuples
  ```
  Lokkho korun: 100 million row er table e default `0.20` scale factor mane **20 million dead tuple** joma na howa porjonto autovacuum start-i hobe na! Large hot table er jonno per-table `autovacuum_vacuum_scale_factor = 0.01` (ba `0.005`) set kora mandatory production tuning.
- **`VACUUM` vs `VACUUM FULL` vs `pg_repack`:** Regular `VACUUM` table lock kore na (`SHARE UPDATE EXCLUSIVE` ney, read/write normal chole), kintu OS ke disk space ferot dey na (shudhu Postgres er bhitore reuse er jonno free kore). `VACUUM FULL` puro table rewrite kore OS ke space ferot dey, kintu **`ACCESS EXCLUSIVE` lock** ney — mane puro downtime! Online bloat cleanup er jonno **`pg_repack`** use korun.
- **Transaction ID (XID) Wraparound:** PostgreSQL er XID 32-bit unsigned integer (`~4.29 billion`), jekhane circular modulo arithmetic use hoy — tai ekshomoy maximum `2^31` (~2.14 billion) transaction age/pore distinguish kora jay. Kono tuple er `xmin` jodi 2 billion transaction purono hoye jay, wraparound hoye sheta hothat "future" transaction hoye invisible hoye jete pare! Eta atkate autovacuum purono tuple er `xmin` ke special `FrozenTransactionId` te convert kore (`autovacuum_freeze_max_age`, default 200M XIDs). Jodi kono karone anti-wraparound vacuum na cholte pare ar remaining XID 3M er niche name, PostgreSQL data loss atkate **shob write accept kora bondho kore dey** (emergency single-user vacuum chara upay thake na).

### 3.3 Row-Level Locks vs Table-Level Locks

PostgreSQL e lock architecture er duita level ache ar oder internal storage mechanism purapuri alada.

#### Table-Level Locks (8 Modes)

PostgreSQL e 8 ta table-level lock mode ache, weak theke strongest porjonto:

| Lock Mode | Acquired By (Examples) | Conflicts With |
|---|---|---|
| `ACCESS SHARE` | `SELECT` | `ACCESS EXCLUSIVE` |
| `ROW SHARE` | `SELECT ... FOR UPDATE / SHARE` | `EXCLUSIVE`, `ACCESS EXCLUSIVE` |
| `ROW EXCLUSIVE` | `INSERT`, `UPDATE`, `DELETE` | `SHARE`, `SHARE ROW EXCLUSIVE`, `EXCLUSIVE`, `ACCESS EXCLUSIVE` |
| `SHARE UPDATE EXCLUSIVE` | `VACUUM` (non-FULL), `ANALYZE`, `CREATE INDEX CONCURRENTLY`, `ALTER TABLE VALIDATE CONSTRAINT` | `SHARE UPDATE EXCLUSIVE` and stronger |
| `SHARE` | `CREATE INDEX` (non-concurrent!) | `ROW EXCLUSIVE` and stronger (blocks all writes!) |
| `SHARE ROW EXCLUSIVE` | `CREATE TRIGGER`, some `ALTER TABLE` | `ROW EXCLUSIVE` and stronger |
| `EXCLUSIVE` | `REFRESH MATERIALIZED VIEW CONCURRENTLY` (internal) | `ROW SHARE` and stronger |
| `ACCESS EXCLUSIVE` | `ALTER TABLE` (column add/type change), `DROP TABLE`, `TRUNCATE`, `VACUUM FULL` | **ALL modes** (blocks even `SELECT`!) |

**Critical Lock Queue Invariant (The Convoy Effect):**
PostgreSQL lock grant kore **FIFO queue order** e. Dhorun ekta 30-second analytics `SELECT` table e `ACCESS SHARE` lock dhore ache. Thik tokhon apnar deployment script chalalo `ALTER TABLE orders ADD COLUMN promo_code TEXT;` (jeta `ACCESS EXCLUSIVE` chay). `ALTER TABLE` ta analytics `SELECT` er pichone wait queue te daralo. Ebar notun je 500 ta lightweight `SELECT` (jar lagbe shudhu `ACCESS SHARE`) ashbe, tara compatible howa shotteo `ALTER TABLE` ke bypass korte parbe na — shobai wait queue te `ALTER TABLE` er pichone atke jabe! 30 second er jonno puro site down. Ei jonno migration e shobshomoy short `lock_timeout` (jemon `2s`) set korte hoy ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).

#### Row-Level Locks (4 Modes) — No Lock Escalation!

Row-level lock gulo PostgreSQL shared lock memory (`max_locks_per_transaction`) e store kore na — egulo **directly tuple er `xmax` ar infomask bits e store hoy** (ekadhik transaction jodi shared row lock ney, tahole `MultiXactId` allocate hoy). Er boro advantage: apni 5 million row update korleo PostgreSQL kokhono row lock ke table lock e **escalate kore na** (unlike SQL Server).

Char dhoroner row lock mode:

1. **`FOR UPDATE` (Strongest):** Row ke delete/update ar key-column change theke block kore. Conflicts with `FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `FOR KEY SHARE`.
2. **`FOR NO KEY UPDATE`:** Normal `UPDATE` statement jodi kono unique/primary key column change na kore, PostgreSQL automatically ei weaker lock ney. Ete `FOR KEY SHARE` block hoy na — mane child table e foreign key reference diye `INSERT` parallel e cholte pare!
3. **`FOR SHARE`:** Onno keu row update/delete korte parbe na, kintu onno transaction o `FOR SHARE` niye porte parbe.
4. **`FOR KEY SHARE` (Weakest):** Foreign key constraint verify korar shomoy PostgreSQL parent row te ei lock ney. Shudhu `DELETE` ba key-changing `UPDATE` (`FOR UPDATE`) ke block kore, normal non-key `UPDATE` (`FOR NO KEY UPDATE`) ke allow kore.

### 3.4 `SELECT ... FOR UPDATE`, `NOWAIT`, and `SKIP LOCKED`

Jokhon application e "read -> compute in app -> write" pattern thake (jemon bank balance check kore debit kora, ba ticket reserve kora), normal `SELECT` kono row lock ney na — tai concurrent request e **Lost Update** hoy. Er pessimistic solution holo explicit row locking:

- **`SELECT ... FOR UPDATE` (default blocking):** Row jodi onno transaction lock kore rakhe, current transaction wait korbe jotokkhon na lock release hoy (ba `lock_timeout` expire hoy). Wait shesh hole `READ COMMITTED` e PostgreSQL updated row version ta **re-evaluate** kore (EvalPlanQual mechanism), jate apni latest committed value pan.
- **`SELECT ... FOR UPDATE NOWAIT`:** Row locked thakle wait korbe na — immediately error `55P03` (`lock_not_available`) throw korbe. UI te fast feedback dite ("Someone else is editing this seat, pick another") khub useful.
- **`SELECT ... FOR UPDATE SKIP LOCKED`:** Je row gulo already onno transaction lock kore rekheche, shegulo **skip kore** porer unlocked row gulo niye ashbe!

**`SKIP LOCKED` diye high-throughput queue:**
Dhorun 20 ta background worker `jobs` table theke pending job pickup korche. Plain `FOR UPDATE` dile 19 ta worker same top row te atke wait korto — throughput collapse korto. `FOR UPDATE SKIP LOCKED` dile Worker 1 row #1 lock kore, Worker 2 row #1 skip kore row #2 lock kore, Worker 3 row #3 lock kore — zero lock waiting! 2025+ modern backend e small-to-medium scale job queue (500–5,000 jobs/sec) ba transactional outbox relay er jonno Redis/RabbitMQ add korar age Postgres `SKIP LOCKED` ekta battle-tested standard ([Background Jobs & Distributed Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling)).

### 3.5 Optimistic Locking (Optimistic Concurrency Control / OCC)

Pessimistic locking (`FOR UPDATE`) e problem hoy jokhon lock hold time lamba hoy — jemon user ekta form khule 3 minute dhore edit korche, ba checkout flow te external Stripe API call 800ms nichhe. Database transaction open rekhe external network call kora production e **anti-pattern**, karon connection pool exhaust hoye jay ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

**Optimistic Locking** ei problem solve kore zero database lock dhore rekhe:

1. Table e ekta monotonic integer column add kora hoy: `version BIGINT NOT NULL DEFAULT 1`.
2. User/service row ta read kore (`id = 42, stock = 5, version = 7`) ar transaction close kore dey.
3. Application business logic / external API call / user edit shesh kore.
4. Update korar shomoy conditional write (Compare-And-Swap) chalay:
   ```sql
   UPDATE inventory
   SET stock = stock - 1, version = version + 1, updated_at = NOW()
   WHERE id = 42 AND version = 7 AND stock >= 1;
   ```
5. Database jodi **`rowCount = 1`** return kore -> success! Jodi **`rowCount = 0`** return kore -> er mane majhkhane onno keu row ta update kore `version` 8 kore diyeche (ba stock shesh).
6. Application conflict detect kore either fresh data read kore **retry** kore (bounded retry + exponential backoff with jitter, dekhun [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)), othoba user ke HTTP `409 Conflict` return kore.

**Math check:** Low contention (conflict rate < 5%) e optimistic locking 95%+ time prothom try tei pass kore, kono lock wait charai. Kintu high contention flash sale (100 concurrent request on 1 hot row) e 99 ta request fail kore bar bar retry korbe — tokhon **livelock / retry storm** toiri hoy. High contention hot row e pessimistic locking (`FOR UPDATE`) ba atomic SQL decrement (`WHERE stock >= $1`) far better.

### 3.6 Deadlock Detection and Prevention

Deadlock tokhon hoy jokhon duita ba tar beshi transaction ekta **circular wait-for graph** toiri kore — keu-i agote pare na karon shobai onner lock er jonno wait korche.

```mermaid
sequenceDiagram
  participant T1 as Tx 1 (Transfer A to B)
  participant DB as PostgreSQL Lock Manager
  participant T2 as Tx 2 (Transfer B to A)

  T1->>DB: UPDATE accounts SET balance = balance - 100 WHERE id = 1
  DB-->>T1: Row lock acquired on id = 1
  T2->>DB: UPDATE accounts SET balance = balance - 50 WHERE id = 2
  DB-->>T2: Row lock acquired on id = 2
  T1->>DB: UPDATE accounts SET balance = balance + 100 WHERE id = 2
  Note over T1,DB: T1 waits for T2 (row 2)
  T2->>DB: UPDATE accounts SET balance = balance + 50 WHERE id = 1
  Note over T2,DB: T2 waits for T1 (row 1) - Cycle formed
  Note over DB: After deadlock_timeout (1s), Wait-For Graph detects cycle
  DB-->>T2: ERROR 40P01 deadlock detected (Tx 2 aborted)
  DB-->>T1: Row lock granted on id = 2
  T1->>DB: COMMIT
```

#### How PostgreSQL Detects Deadlocks

Protiti lock wait e full cycle detection chalano CPU-expensive. Tai PostgreSQL ekta smart lazy strategy use kore:

1. Jokhon kono transaction lock er jonno wait e boshe, PostgreSQL ekta timer set kore: **`deadlock_timeout`** (default **`1s`**).
2. 99% normal lock wait 1 second er agei shesh hoye jay, tai kono graph traversal korte hoy na.
3. Jodi 1 second poreo transaction wait korte thake, wait-for graph builder run kore check kore cycle ache kina.
4. Cycle pele PostgreSQL **ekta victim transaction** (usually the one that triggered detection) abort kore error **`40P01` (`deadlock_detected`)** return kore. Victim rollback hole tar dhore rakha lock release hoy, ar baki transaction proceed kore.

#### 5 Production Rules to Prevent Deadlocks

1. **Deterministic Lock Ordering (The #1 Rule):** Ekadhik row lock korte hole shob code path e **same sorted order** e lock korun (jemon `ORDER BY id ASC`). Transfer `A -> B` ar `B -> A` duitai jodi age `min(A, B)` tarpor `max(A, B)` lock kore, cycle toiri howa mathematically impossible!
2. **Keep Transactions Short & Fast:** Transaction open rekhe HTTP call, email send, ba heavy JSON parsing korben na. Lock duration joto kom, overlap probability toto kom.
3. **Avoid Lock Upgrades:** `SELECT ... FOR SHARE` kore pore same row te `UPDATE` korle lock upgrade deadlock hoy. Update korar plan thakle shurutei `FOR NO KEY UPDATE` ba `FOR UPDATE` nin.
4. **Always Set `lock_timeout` and `statement_timeout`:** Default e PostgreSQL er kono timeout nai (`0`) — ekta blocked query ghontar por ghonta connection dhore rakhte pare. Production e session/transaction level e `SET LOCAL lock_timeout = '3s'` ar `SET LOCAL statement_timeout = '10s'` use korun.
5. **Handle `40P01` with Bounded Retry:** Shob deadlock avoid kora shombhob na (jemon bulk index update ba concurrent FK checks). Application layer e `40P01` (ar `40001` serialization failure) catch kore idempotent transaction ke max 3–5 bar jittered backoff shoho retry korun.

### 3.7 Advisory Locks

Majhe majhe apnar emon ekta resource serialize korte hoy jar kono dedicated table row-i nai — jemon:
- Ekta cron job jeno 4 ta Kubernetes pod er moddhe shudhu **ekta** pod e chole.
- Ekta notun tenant/user onboarding flow jekhane row ekhono insert hoy nai, kintu duplicate creation atkate hobe.
- Ekta per-account rate-limited external sync job jeno ekshathe duibar trigger na hoy.

**PostgreSQL Advisory Locks** holo application-defined cooperative locks — PostgreSQL ei lock gulo enforce kore na, shudhu 64-bit integer key (ba duita 32-bit integer: `(namespace_id, resource_id)`) er upor in-memory lock table maintain kore.

Dui dhoroner lifetime ache:

| Variant | Functions | Released When | Safe with PgBouncer Transaction Pooling? |
|---|---|---|---|
| **Session-level** | `pg_advisory_lock(key)` / `pg_try_advisory_lock(key)` / `pg_advisory_unlock(key)` | Explicit unlock or TCP session close | **NO!** Connection pooler connection reuse korle lock leak hoy! |
| **Transaction-level** | `pg_advisory_xact_lock(key)` / `pg_try_advisory_xact_lock(key)` | Automatically on `COMMIT` or `ROLLBACK` | **YES!** Transaction shesh holei guaranteed release. |

Shob variant er **shared** version o ache (`pg_advisory_xact_lock_shared`), jate multiple reader ekshathe cholte pare kintu writer exclusive access pay. Single PostgreSQL instance thakle Redis Redlock ba ZooKeeper add na korei transaction-level advisory lock diye clean, zero-extra-infra coordination kora jay (multi-database ba multi-region coordination er jonno dekhun [Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: High-Throughput Job Queue with `FOR UPDATE SKIP LOCKED` & Lock Diagnostics (PostgreSQL 16)

Nicher SQL schema ar query dekhay kivabe `SKIP LOCKED` diye multi-worker job queue banate hoy, ar production e MVCC bloat / blocking lock diagnose korar ready-to-run diagnostic query.

```sql
-- 1. Job queue table tuned for high update churn (aggressive autovacuum + fillfactor)
CREATE TABLE background_jobs (
  id           BIGSERIAL PRIMARY KEY,
  queue_name   TEXT NOT NULL,
  payload      JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | processing | done | failed
  attempts     INT NOT NULL DEFAULT 0,
  run_after    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
) WITH (
  -- Leave 20% free space per 8KB page so status updates qualify for HOT updates
  fillfactor = 80,
  -- Trigger autovacuum after 2% dead tuples + 500 rows instead of default 20%
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500
);

-- Partial index keeps index tiny and fast: only pending jobs are indexed
CREATE INDEX idx_background_jobs_pending
  ON background_jobs (queue_name, run_after, id)
  WHERE status = 'pending';

-- 2. Atomic batch dequeue: multiple workers pull disjoint jobs with zero lock wait
WITH claimed AS (
  SELECT id
  FROM background_jobs
  WHERE queue_name = 'email_delivery'
    AND status = 'pending'
    AND run_after <= NOW()
  ORDER BY run_after ASC, id ASC
  LIMIT 10
  FOR UPDATE SKIP LOCKED
)
UPDATE background_jobs AS j
SET status = 'processing',
    attempts = j.attempts + 1,
    locked_at = NOW()
FROM claimed
WHERE j.id = claimed.id
RETURNING j.id, j.payload, j.attempts;

-- 3. Production diagnostic: find blocked queries and who is blocking them
SELECT
  blocked.pid                          AS blocked_pid,
  blocked.wait_event_type              AS wait_type,
  NOW() - blocked.query_start          AS blocked_duration,
  LEFT(blocked.query, 80)              AS blocked_query,
  blocking.pid                         AS blocking_pid,
  blocking.state                       AS blocking_state,
  NOW() - blocking.xact_start          AS blocking_xact_age,
  LEFT(blocking.query, 80)             AS blocking_query
FROM pg_stat_activity AS blocked
JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocker_pid ON TRUE
JOIN pg_stat_activity AS blocking ON blocking.pid = blocker_pid
ORDER BY blocked_duration DESC;

-- 4. Production diagnostic: check MVCC dead tuple ratio and XID wraparound age
SELECT
  relname                                        AS table_name,
  n_live_tup                                     AS live_tuples,
  n_dead_tup                                     AS dead_tuples,
  ROUND(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct,
  age(relfrozenxid)                              AS xid_age,
  last_autovacuum
FROM pg_stat_user_tables
JOIN pg_class ON pg_class.oid = pg_stat_user_tables.relid
ORDER BY dead_tuples DESC
LIMIT 10;
```

**Explanation:** Ekhane tinti production detail lokkho korun:
1. `fillfactor = 80` dewar karone `status` update korle PostgreSQL same 8KB page e notun tuple boshiye **HOT update** korte pare (index touch korte hoy na jodi indexed column change na hoy, ba minimum page split hoy).
2. `WITH claimed AS (... FOR UPDATE SKIP LOCKED) UPDATE ... RETURNING` puro claim operation ta single round-trip e atomic kore dey — 50 ta worker ekshathe poll korleo keu karo jonno wait korbe na.
3. `pg_blocking_pids()` ar `age(relfrozenxid)` query duita apnar incident runbook e rakha uchit — production e hothat latency spike korle 5 second e root cause ber kora jay.

### Example 2: Pessimistic Wallet Transfer with Deterministic Lock Ordering & Deadlock Retry (TypeScript)

Payment wallet transfer e duita account row update korte hoy. Deterministic `ORDER BY id ASC` lock ordering deadlock prevent kore, ar `SET LOCAL lock_timeout` + `40P01` retry handler edge-case deadlock theke gracefully recover kore.

```ts
import { Pool, PoolClient, DatabaseError } from "pg";

const MAX_TX_RETRIES = 4;
const BASE_BACKOFF_MS = 25;
const LOCK_TIMEOUT_MS = 2000;
const STATEMENT_TIMEOUT_MS = 5000;

// PostgreSQL SQLSTATE codes that are safe to retry for idempotent transactions
const RETRYABLE_PG_CODES = new Set(["40P01", "40001"]); // deadlock_detected, serialization_failure

interface TransferInput {
  fromAccountId: number;
  toAccountId: number;
  amountCents: number;
}

interface TransferResult {
  fromBalanceCents: number;
  toBalanceCents: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function transferFunds(
  pool: Pool,
  input: TransferInput
): Promise<TransferResult> {
  if (input.fromAccountId === input.toAccountId) {
    throw new Error("Source and destination accounts must differ");
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error("amountCents must be a positive integer");
  }

  for (let attempt = 1; attempt <= MAX_TX_RETRIES; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Guard against indefinite lock waits during traffic spikes or DDL operations
      await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);
      await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);

      // Deterministic lock order (ascending ID) eliminates A->B vs B->A deadlock cycles
      const sortedIds = [input.fromAccountId, input.toAccountId].sort((a, b) => a - b);

      // FOR NO KEY UPDATE locks rows against concurrent updates without blocking FK checks
      const lockRes = await client.query<{ id: number; balance_cents: string }>(
        `SELECT id, balance_cents
         FROM accounts
         WHERE id = ANY($1::bigint[])
         ORDER BY id ASC
         FOR NO KEY UPDATE`,
        [sortedIds]
      );

      if (lockRes.rowCount !== 2) {
        throw new Error("One or both accounts do not exist");
      }

      const balances = new Map<number, number>(
        lockRes.rows.map((r) => [Number(r.id), Number(r.balance_cents)])
      );

      const currentFrom = balances.get(input.fromAccountId) ?? 0;
      if (currentFrom < input.amountCents) {
        throw new Error("INSUFFICIENT_FUNDS");
      }

      const debitRes = await client.query<{ balance_cents: string }>(
        `UPDATE accounts
         SET balance_cents = balance_cents - $1, updated_at = NOW()
         WHERE id = $2
         RETURNING balance_cents`,
        [input.amountCents, input.fromAccountId]
      );

      const creditRes = await client.query<{ balance_cents: string }>(
        `UPDATE accounts
         SET balance_cents = balance_cents + $1, updated_at = NOW()
         WHERE id = $2
         RETURNING balance_cents`,
        [input.amountCents, input.toAccountId]
      );

      await client.query("COMMIT");

      return {
        fromBalanceCents: Number(debitRes.rows[0].balance_cents),
        toBalanceCents: Number(creditRes.rows[0].balance_cents),
      };
    } catch (err) {
      await safeRollback(client);

      const pgErr = err instanceof DatabaseError ? err : null;
      const isRetryable = pgErr?.code !== undefined && RETRYABLE_PG_CODES.has(pgErr.code);

      if (isRetryable && attempt < MAX_TX_RETRIES) {
        // Exponential backoff with full jitter prevents synchronized retry storms
        const maxDelay = BASE_BACKOFF_MS * Math.pow(2, attempt - 1);
        const jitteredMs = Math.floor(Math.random() * maxDelay) + 10;
        await sleep(jitteredMs);
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }

  throw new Error("Unreachable: transfer retry loop exhausted");
}

async function safeRollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Connection may already be broken; pool will discard it on release
  }
}
```

**Explanation:** `ORDER BY id ASC` shoho `FOR NO KEY UPDATE` ekshathe duita kaaj kore: (1) Account 10 -> 20 ar 20 -> 10 concurrent transfer e shobai age 10 tarpor 20 lock kore, tai circular wait hoy na; (2) `FOR UPDATE` er bodole `FOR NO KEY UPDATE` neway onno table e foreign key referencing `accounts(id)` block hoy na. `SET LOCAL` use kora hoyeche jate timeout shudhu current transaction e apply hoy — PgBouncer transaction pooling er shathe 100% compatible.

### Example 3: Optimistic Locking (`version` Column) + Transaction-Scoped Advisory Lock (TypeScript)

Ei example e amra duita real-world pattern dekhbo: (A) User-edited document/order update e optimistic locking, jekhane lock dhore rakha jay na; ar (B) Monthly invoice generation job e `pg_try_advisory_xact_lock` diye singleton execution enforce kora.

```ts
import { Pool } from "pg";

const ADVISORY_NAMESPACE_BILLING = 4201; // Fixed 32-bit namespace ID to avoid key collisions

export class OptimisticLockConflictError extends Error {
  constructor(entity: string, id: number, expectedVersion: number) {
    super(`Version conflict on ${entity}#${id} (expected version ${expectedVersion})`);
    this.name = "OptimisticLockConflictError";
  }
}

interface UpdateOrderAddressInput {
  orderId: number;
  expectedVersion: number; // Sent by client from previous GET (or HTTP ETag)
  shippingAddress: string;
}

/**
 * Updates an order only if nobody else modified it since the client read it.
 * Zero DB locks are held during user think-time.
 */
export async function updateOrderAddressOptimistic(
  pool: Pool,
  input: UpdateOrderAddressInput
): Promise<{ newVersion: number }> {
  const result = await pool.query<{ version: string }>(
    `UPDATE orders
     SET shipping_address = $1,
         version = version + 1,
         updated_at = NOW()
     WHERE id = $2
       AND version = $3
       AND status = 'pending'
     RETURNING version`,
    [input.shippingAddress, input.orderId, input.expectedVersion]
  );

  if (result.rowCount === 0) {
    // Either version changed concurrently or order is no longer pending -> HTTP 409
    throw new OptimisticLockConflictError("order", input.orderId, input.expectedVersion);
  }

  return { newVersion: Number(result.rows[0].version) };
}

/**
 * Ensures only one worker runs billing for a given tenant at a time.
 * Uses transaction-level advisory lock so release is guaranteed on commit/rollback
 * and safe under PgBouncer transaction pooling.
 */
export async function runTenantBillingOnce(
  pool: Pool,
  tenantId: number
): Promise<{ executed: boolean; invoiceCount: number }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Non-blocking try-lock using (namespace, tenantId) 32-bit integer pair
    const lockRes = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_xact_lock($1::int, $2::int) AS acquired`,
      [ADVISORY_NAMESPACE_BILLING, tenantId]
    );

    if (!lockRes.rows[0]?.acquired) {
      await client.query("ROLLBACK");
      return { executed: false, invoiceCount: 0 };
    }

    // Critical section: guaranteed single executor for this tenant inside this DB
    const billingRes = await client.query<{ id: number }>(
      `INSERT INTO invoices (tenant_id, billing_month, total_cents)
       SELECT tenant_id, date_trunc('month', NOW())::date, SUM(amount_cents)
       FROM usage_events
       WHERE tenant_id = $1 AND billed = FALSE
       GROUP BY tenant_id
       RETURNING id`,
      [tenantId]
    );

    await client.query(
      `UPDATE usage_events SET billed = TRUE WHERE tenant_id = $1 AND billed = FALSE`,
      [tenantId]
    );

    await client.query("COMMIT"); // Advisory lock released automatically here
    return { executed: true, invoiceCount: billingRes.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
```

**Explanation:** Prothom function e `WHERE id = $2 AND version = $3` ekta single atomic SQL statement — kono multi-statement transaction o lagche na, ar conflict hole client `409 Conflict` peye fresh state reload korte pare. Ditiyo function e duita 32-bit int `(ADVISORY_NAMESPACE_BILLING, tenantId)` pass kora hoyeche jate onno kono feature (jemon inventory sync) er `tenantId` key er shathe collision na hoy! Ar `pg_try_advisory_xact_lock` non-blocking howay duplicate worker pod immediately skip kore return kore dey, kono connection block kore na.

## 5. System Designer's Trade-offs

Kon concurrency mechanism kokhon choose korben ta depend kore contention level, lock duration, ar system architecture er upor:

| Mechanism | How It Works | Contention Sweet Spot | Read Blocking? | Deadlock Risk | Best Use Case |
|---|---|---|---|---|---|
| **Strict 2PL** | Shared locks on reads, exclusive locks on writes until commit | Low-to-medium write-heavy without long reads | Yes (readers block writers) | High | Legacy banking engines, strict serializability via locking |
| **MVCC Snapshot Read** | Multiple tuple versions (`xmin`/`xmax`) + snapshot visibility | High read + concurrent write mix | No (readers never block writers) | None (for reads) | General OLTP + concurrent reporting queries |
| **Pessimistic Row Lock (`FOR UPDATE` / `FOR NO KEY UPDATE`)** | Exclusive row lock held inside short transaction | Medium-to-high contention on hot rows | No (normal reads still use MVCC) | Medium (prevent with sorted order) | Wallet transfers, flash-sale inventory, seat reservation |
| **`FOR UPDATE SKIP LOCKED`** | Locks unlocked rows and skips already-locked rows | Very high worker concurrency on queue tables | No | Very Low | Postgres job queues, transactional outbox workers |
| **Optimistic Locking (`version` column)** | No DB lock; conditional `UPDATE ... WHERE version = $v` | Low contention (< 5% conflict) or long user think-time | No | None | Form edits, REST APIs with `ETag`/`If-Match`, multi-step workflows |
| **Advisory Locks (`pg_advisory_xact_lock`)** | In-memory cooperative lock keyed by 64-bit integer | Coordinating coarse-grained non-row resources | No | Medium (if acquiring multiple keys) | Singleton cron jobs, per-tenant serialization, deduplicating onboarding |

### When to use

- **Pessimistic Row Locking (`FOR NO KEY UPDATE` / `FOR UPDATE`):** Jokhon contention high (same row e onek concurrent write ashe, jemon flash-sale stock ba hot wallet), ar transaction ta millisecond e shesh hobe (no external network call inside transaction).
- **`FOR UPDATE SKIP LOCKED`:** Jokhon multiple worker ekta shared Postgres table theke independent work item (job, outbox event, batch chunk) claim korche.
- **Optimistic Locking (`version`):** Jokhon user edit korar majhe seconds/minutes think-time thake, ba external API call er age/pore state check korte hoy, ba conflict rate kom (< 5%).
- **Transaction-Level Advisory Locks:** Jokhon single PostgreSQL database e coarse-grained mutex dorkar (per-tenant batch job, cron deduplication) ar apni alada Redis/etcd cluster manage korte chan na.

### When NOT to use

- **Pessimistic Row Locking:** External HTTP call, webhook, ba user input er shomoy transaction open rekhe `FOR UPDATE` use korben **na** — connection pool saturate hoye cascade outage hobe.
- **Optimistic Locking:** High-contention hot counter/inventory (jemon 1 ta item e 500 concurrent buyer) e use korben **na** — 99% update fail kore retry storm toiri korbe ar DB CPU burn korbe.
- **Session-Level Advisory Locks (`pg_advisory_lock`):** PgBouncer transaction pooling mode e kokhono use korben **na** — lock leak hoye permanent hang toiri korbe.
- **Advisory Locks for Multi-DB / Multi-Region Systems:** Jodi apnar state multiple database shard ba external service e thake, single Postgres er advisory lock shob node ke protect korte parbe na.

### Pros

- **MVCC:** High read/write throughput ekshathe; analytical read query OLTP write ke freeze kore na.
- **Row-level locks in tuple headers:** Zero lock escalation — million row update korleo table lock hoy na.
- **`SKIP LOCKED`:** Zero extra infrastructure diye transactional, crash-safe worker queue pawa jay.
- **Optimistic locking:** Zero lock contention ar zero deadlock risk; HTTP `ETag` / `If-Match` semantics er shathe naturally map hoy.

### Cons

- **MVCC write amplification & bloat:** Protiti `UPDATE` notun tuple create kore; autovacuum tuning na korle disk bloat, cache miss, ar XID wraparound outage hote pare.
- **Pessimistic locking complexity:** Inconsistent lock ordering e deadlock hoy, ar bhul lock mode (`FOR UPDATE` vs `FOR NO KEY UPDATE`) un-related FK insert block korte pare.
- **Optimistic locking UX/retry cost:** Conflict hole retry logic likhte hoy ba user ke merge/reload dekhate hoy.
- **Advisory lock discipline:** Cooperative lock — kono ekta service advisory lock check korte bhule gele protection break hoye jay.

### Alternatives

- **Atomic Single-Statement SQL Updates:** Simple decrement er jonno `UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock >= 1 RETURNING stock;` — alada `SELECT FOR UPDATE` charai PostgreSQL internally row lock niye atomically check + update kore.
- **Serializable Snapshot Isolation (SSI):** Complex cross-row invariant (write skew prevention) e manual locking er bodole `ISOLATION LEVEL SERIALIZABLE` + retry loop ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)).
- **Dedicated Message Broker / Queue:** Job throughput 10,000+ msg/sec er beshi hole Postgres table bloat ar vacuum pressure erate RabbitMQ, SQS, ba Kafka use korun ([Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)).
- **Distributed Lock Manager (Redis / etcd / ZooKeeper):** Multiple database shard ba non-DB resource er across lock dorkar hole fencing token shoho lease-based distributed lock use korun ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **DDL Lock Queue Convoy (One `ALTER TABLE` Freezes the Entire Site).**
  *Symptom:* Migration deploy korar 2 second por puro API 504 timeout dite shuru kore, active connection count 100% hit kore.
  *Root cause:* Ekta 20-second reporting `SELECT` table e `ACCESS SHARE` lock dhore chilo. Migration er `ALTER TABLE` (`ACCESS EXCLUSIVE`) tar pichone queue te daray, ar tar pichone shob incoming `SELECT`/`INSERT` atke pore.
  *Fix:* Protiti DDL migration e `SET lock_timeout = '2s'` set kore retry loop e chalan; index create korte shobshomoy `CREATE INDEX CONCURRENTLY` use korun; zero-downtime expand/contract pattern follow korun ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).

- **`idle in transaction` Blocking Autovacuum & Causing Massive Bloat.**
  *Symptom:* Table er actual row count stable, kintu table size 2 GB theke 40 GB hoye gese, query latency 5x bere gese, ar `pg_stat_user_tables` e `n_dead_tup` komchei na.
  *Root cause:* Kono worker ba developer `BEGIN;` kore transaction open rekhe diyeche (external API call ba forgotten psql terminal). Autovacuum oi open snapshot er `xmin` er porer kono dead tuple reclaim korte pare na!
  *Fix:* PostgreSQL config e global safety net set korun: `idle_in_transaction_session_timeout = '30s'`. Hot table e per-table `autovacuum_vacuum_scale_factor = 0.01` tune korun, ar `age(relfrozenxid)` Prometheus e alert korun (threshold > 1.0 billion).

- **Deadlock Storms from Inconsistent Lock Order or Bulk Updates.**
  *Symptom:* Traffic peak e log e bar bar `ERROR: deadlock detected (40P01)` ashe ar failed payment/order bare.
  *Root cause:* Batch update ba multi-row transfer e row gulo random order e update/lock kora hocche (Tx 1 locks row 5 then 12; Tx 2 locks row 12 then 5), othoba `UPDATE ... WHERE id = ANY($1)` unsorted array diye chalanor fole index scan alada order e row lock korche.
  *Fix:* Multi-row lock er age explicit `SELECT ... ORDER BY id ASC FOR NO KEY UPDATE` diye deterministic order enforce korun, ar application layer e `40P01` error e jittered backoff shoho bounded retry add korun.

- **Session-Level Advisory Locks Leaking Under PgBouncer Transaction Pooling.**
  *Symptom:* Background job ekbar run howar por ar konodin run hoy na — shob worker bole "lock already held", jodio kono job cholche na.
  *Root cause:* Application `pg_try_advisory_lock()` (session-level) call koreche, kintu PgBouncer transaction pooling mode e transaction shesh howar por same backend Postgres connection onno client ke assign kore dey — lock ta session e stuck hoye thake!
  *Fix:* Connection pooler er pichone shobshomoy **transaction-level** `pg_try_advisory_xact_lock()` use korun, jeta `COMMIT`/`ROLLBACK` e automatically release hoy ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

- **Over-Locking with `FOR UPDATE` Blocking Unrelated Foreign Key Inserts.**
  *Symptom:* `orders` table e notun order insert korte giye slow wait hoy jokhon `customers` row update hocche, jodio `customers.id` change hocche na.
  *Root cause:* Application unnecessary bhabe `SELECT ... FROM customers WHERE id = $1 FOR UPDATE` use koreche, ja `FOR KEY SHARE` (used by FK validation on `orders` insert) ke block kore.
  *Fix:* Jodi primary/unique key column modify na koren ba row delete na koren, `FOR UPDATE` er bodole `FOR NO KEY UPDATE` use korun.

- **Silent Lost Updates from Missing `version` Check or Unchecked `rowCount`.**
  *Symptom:* Duita admin same product edit kore save korlo; prothom joner price change silently haraye gelo kono error charai.
  *Root cause:* Optimistic locking e `WHERE version = $expected` chilo na, othoba `UPDATE` chalano hoyeche kintu `result.rowCount === 0` check na korei HTTP `200 OK` return kora hoyeche.
  *Fix:* Shob optimistic update e `AND version = $expected` + `version = version + 1` enforce korun, ar `rowCount === 0` hole mandatory error/409 throw korun (ORM use korle built-in optimistic concurrency plugin enable korun).

### 1-Minute Cheat Sheet

- **Pure 2PL** e readers block writers ar writers block readers; **MVCC** e readers never block writers ar writers never block readers.
- **PostgreSQL MVCC:** Protiti `UPDATE` mane old tuple e `xmax` set + new tuple e `xmin` insert; visibility decide hoy transaction snapshot (`xmin:xmax:xip_list`) diye.
- **Bloat & Autovacuum:** Dead tuple jomle disk bloat ar slow scan hoy; hot table e `fillfactor = 80` (for HOT updates) ar low `autovacuum_vacuum_scale_factor` (e.g. `0.01`) set korun.
- **XID Wraparound:** 32-bit XID limit ~2.1 billion; monitor `age(relfrozenxid)` ar `idle_in_transaction_session_timeout` set korun jate autovacuum block na hoy.
- **Row locks live in tuple headers (`xmax`)**, shared memory te na — tai PostgreSQL e kono **lock escalation** hoy na.
- **Table lock queue is FIFO:** `ALTER TABLE` (`ACCESS EXCLUSIVE`) long `SELECT` er pichone atke gele shob notun `SELECT` ke block kore; shobshomoy `SET lock_timeout` use korun.
- **Use `FOR NO KEY UPDATE`** instead of `FOR UPDATE` whenever you are not deleting the row or updating key columns — ete FK inserts block hoy na.
- **Use `FOR UPDATE SKIP LOCKED`** for Postgres-backed job queues and transactional outbox workers to achieve zero lock contention across workers.
- **Use Optimistic Locking (`version` column)** when contention is low (< 5%) or user think-time / external API calls sit between read and write.
- **Prevent deadlocks** via deterministic lock ordering (`ORDER BY id ASC`), short transactions, `lock_timeout`, and bounded jittered retries on SQLSTATE `40P01`.
- **Advisory locks:** Connection pooler (PgBouncer) er shathe shobshomoy transaction-scoped `pg_try_advisory_xact_lock(namespace, key)` use korun — never session-level locks.
