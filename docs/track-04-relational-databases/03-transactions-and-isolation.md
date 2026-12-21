---
title: "Transactions, ACID & Isolation Levels"
description: "ACID guarantees, SQL isolation levels, concurrency anomalies including write skew, PostgreSQL SSI internals, and how to choose the right level."
---

# Transactions, ACID & Isolation Levels

> Single-user database e SQL lekha shohoj, kintu jokhon ekshathe 500 ta request same taka ba same seat niye tanatani kore, tokhon transaction ar isolation level-i apnar data ke corruption theke bachay. Ei module e amra ACID er ashol ortho, shob concurrency anomaly, ar PostgreSQL er Serializable Snapshot Isolation (SSI) gobhir bhabe shikhbo.

**Prerequisites:** [The Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta mobile wallet backend (bKash ba Nagad er moto) banacchen. User A tar account theke User B ke 5,000 taka pathabe. Code e duita SQL statement cholche: prothom e A er balance theke 5,000 komano, tarpor B er balance e 5,000 jog kora. Shunte ekdom simple — kintu production e transaction ar isolation chhara ki ki bhoyonkor ghotona ghotte pare dekhun:

- **Partial failure (Taka hawa hoye jawa):** A er balance theke 5,000 minus hoye gelo, thik tokhon-i application server crash korlo ba network drop korlo. B kono taka pelo na, A er 5,000 taka gaayeb!
- **Power loss after success:** Database bollo "Transfer successful", user receipt dekhe khushi. 2 millisecond por server er power gelo. Data tokhono RAM buffer e chilo, disk e write hoy nai — server on howar por puro transfer-i nei!
- **Concurrent double-spend:** A er account e 5,000 taka ache. She duita phone theke ek-i millisecond e 4,000 takar duto withdrawal request pathalo. Duto request-i balance porlo 5,000, duto-i approve hoye gelo, ar A 8,000 taka tule nilo!
- **Multi-row business rule break:** Ekta hospital er system e rule holo "protiti shift e kompokkhe 1 jon doctor on-call thaktei hobe." Shift #42 te 2 jon doctor ache — Dr. Karim ar Dr. Rahim. Dujon-i ekshathe "Leave shift" button click korlo. Duto request-i check korlo "ekhon 2 jon ache, tahole ami geleo 1 jon thakbe" — ar dujon-i leave niye nilo! Ekhon emergency ward e 0 jon doctor.

Ei char ta problem kono typo ba syntax bug na; egulo **failure** ar **concurrency** theke asha fundamental distributed-state problem. Ei problem gulo solve korar jonno relational database amader dey **Transaction** — onek gulo read ar write operation ke ekta logical unit e bundle korar mechanism, jeta **ACID** guarantee follow kore.

Ekta real-world analogy bhabun: purono diner bank er cash counter. Teller jokhon ekta transfer kore, she ekta sealed voucher e debit ar credit duitai lekhe. Voucher complete na howa porjonto sheta permanent ledger book e uthe na — majhpothe pen shesh hole ba teller bhul korle puro voucher chhire fela hoy (all-or-nothing). Ar ledger book e stamp pore gele agun na laga porjonto shei entry ar muche na. Eshathe duijon teller ekshathe same customer er passbook e ghoshamaja korte pare na; ekta discipline thake jate calculation gorbor na hoy.

Real-world production system e transaction ar isolation level shob critical path er heart: [Payment Systems](/track-15-case-studies/10-payment-system), [Flash-Sale Ticket Booking](/track-15-case-studies/11-ticket-booking-flash-sale), e-commerce inventory, SaaS billing quota, ar financial ledger accounting. Bhul isolation level choose korle hoy apni silent data corruption paben (ja masher por mash dhora pore na), na hoy apnar database lock contention e 50 QPS ei choke kore boshe thakbe.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay ekta PostgreSQL transaction `BEGIN` theke `COMMIT` ba `ROLLBACK` porjonto engine er bhitore kon kon component diye jay — ar kon component kon ACID guarantee enforce kore.

```mermaid
flowchart TD
  CLIENT["Application Client"] -->|"BEGIN / SQL Queries"| EXEC["Query Executor"]
  EXEC -->|"Read Visibility Check"| SNAP["MVCC Snapshot Manager"]
  EXEC -->|"Row Locks & SIREAD Locks"| LOCKMGR["Lock Manager & SSI Tracker"]
  EXEC -->|"Read / Modify Pages"| BUF["Shared Buffers (RAM)"]
  BUF -->|"Append Change Records"| WALBUF["WAL Buffer (RAM)"]
  CLIENT -->|"COMMIT"| COMMITGATE["Commit & SSI Cycle Check"]
  COMMITGATE -->|"Conflict (SQLSTATE 40001)"| ABORT["Rollback & Release Locks"]
  COMMITGATE -->|"Valid"| FSYNC["fsync() to WAL on Disk"]
  FSYNC -->|"Durable ACK (0.5-2ms)"| CLIENT
  BUF -. "Async Checkpoint Flush" .-> DATAFILES[("Table & Index Files (Disk)")]
  WALBUF --> FSYNC
```

**Diagram walkthrough:**

- **Query Executor & MVCC Snapshot Manager:** Transaction shuru hole PostgreSQL ekta snapshot toiri kore (Read Committed e protiti statement e notun snapshot, Repeatable Read ar Serializable e puro transaction e ekta snapshot). Ei snapshot decide kore kon row version ei transaction er kache visible. MVCC er tuple-level internals (`xmin`/`xmax`) amra [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking) module e detail e dekhechi.
- **Lock Manager & SSI Tracker:** Write korle row-level exclusive lock ney jate onno transaction same row e dirty write na korte pare. Isolation level `SERIALIZABLE` hole extra **SIREAD predicate lock** track kore, ja read-write conflict (write skew) detect korte help kore.
- **Shared Buffers & WAL Buffer:** Row change prothom e RAM e (`shared_buffers`) hoy, ar tar sequential log record `WAL Buffer` e joma hoy.
- **Commit Gate & `fsync()` to WAL:** `COMMIT` ashle prothome SSI check kore kono serialization cycle toiri hoyeche kina. Cycle pele transaction abort kore `40001` error pathay. Shob thik thakle WAL record disk e `fsync()` kore — ei sequential disk flush tai **Durability** ar **Atomicity** er foundation. Tarpor client `COMMIT OK` pay; actual table file gulo background checkpointer pore slowly disk e flush kore ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

## 3. Deep Dive & Working Mechanism

### 3.1 ACID Explained: Engineering Reality vs Textbook Definition

ACID shobdo ta 1983 shale Theo Harder ar Andreas Reuter popular korechilen, kintu ajker dine onek engineer er bhul dharona ache — bishesh kore **C (Consistency)** ar **I (Isolation)** niye. Protiti letter engine er bhitore ashole ki kore dekha jak:

1. **Atomicity (Abortability / All-or-Nothing):**
   Atomicity mane concurrency na — Atomicity mane **fault tolerance**. Ekta transaction e jodi 5 ta `UPDATE` ar `INSERT` thake, ar 4 number statement er por server crash kore ba constraint violate hoy, tahole ager 3 ta change puro-puri undo/ignore hoye jabe.
   - *Under the hood:* PostgreSQL e protiti transaction er ekta unique 32-bit transaction ID (`xid`) thake. Commit howar aage porjonto oi `xid` er lekha kono row onno transaction er kache visible hoy na. Crash hole `pg_xact` commit log e oi `xid` "committed" mark thake na, tai recovery te oi partial writes automatically invisible (dead tuple) hisebe treat hoy. MySQL InnoDB undo log use kore purono value restore kore.

2. **Consistency (Application Invariant, Assisted by DB):**
   ACID er moddhe **C** ektu odd letter — Martin Kleppmann bolen eta ashole "C" bhoranor jonno ACID acronym e dhukano hoyechilo! "Account A + Account B er total balance transfer er age ar pore same thakbe" — ei invariant ta database nije janena; eta **application developer** er logic. Database shudhu `NOT NULL`, `UNIQUE`, `FOREIGN KEY`, ar `CHECK (balance >= 0)` er moto declarative constraint enforce kore, ar Atomicity + Isolation + Durability diye apnake valid state maintain korar tool dey.

3. **Isolation (Illusion of Solo Execution):**
   Jokhon 200 ta transaction parallel e chole, protiti transaction jeno mone kore database e shudhu she ekai kaj korche — eta-i ideal Isolation (Serializability). Kintu strict serializability expensive (lock wait ba abort/retry bare), tai database gulo **weak isolation levels** offer kore jekhane kichu concurrency anomaly allow kore throughput barano hoy.

4. **Durability (Committed Data Survives Crashes):**
   `COMMIT` return korar por power cut holeo data harabe na.
   - *Under the hood:* Random table page flush korte gele disk seek lagto, ja khub slow. Tai database shudhu append-only **Write-Ahead Log (WAL)** sequential bhabe disk e likhe `fsync()` call kore. Modern NVMe SSD te ekta `fsync()` ~0.3ms–1.5ms ney; network-attached cloud volume (AWS EBS gp3) e ~1ms–4ms. Group commit optimization diye PostgreSQL ekshathe onek transaction er WAL ek `fsync()` e flush kore thousands of TPS achieve kore.
   - *Distributed caveat:* Single-node disk crash korle local WAL bachate parbe na! Real production durability er jonno synchronous replication ([Replication](/track-05-database-internals-scaling/02-replication)) ar continuous WAL archiving ([Backup, Recovery & Point-in-Time Restore](/track-05-database-internals-scaling/04-backup-recovery-pitr)) dorkar.

### 3.2 Concurrency Anomalies: Exact Failure Mechanics

Isolation level bujhte hole age bujhte hobe kon kon bug (anomaly) concurrent transaction e ghote. Nicher 5 ta core anomaly (ar dirty write) protiti backend engineer er mukhosto thaka uchit:

#### 1. Dirty Read (and Dirty Write)
- **Dirty Read:** Transaction `T1` ekta row update kore (`balance: 5000 -> 1000`), kintu ekhono `COMMIT` kore nai. Eimoddhe `T2` oi uncommitted value `1000` pore fele ar user ke "Insufficient funds" dekhay. Tarpor `T1` kono error e `ROLLBACK` kore! `T2` emon ekta data er upor decision nilo ja database e kokhono officially exist-i kore nai.
- **Dirty Write:** `T1` ar `T2` duijon-i uncommitted obosthay same duita row update kore (`T1` updates `order`, `T2` updates `order` & `invoice`, `T1` updates `invoice`). Result: `order` e `T2` er data ar `invoice` e `T1` er data — mixed corrupt state! Practically shob modern SQL database (even Read Committed) row-level write lock diye dirty write 100% bondho kore.

#### 2. Non-Repeatable Read (Fuzzy Read & Read Skew)
`T1` ekta transaction er moddhe ek-i row duibar pore, ar majhkhane `T2` shei row update kore commit kore dey:
1. `T1`: `SELECT balance FROM accounts WHERE id = 1;` -> `5000`.
2. `T2`: `UPDATE accounts SET balance = 2000 WHERE id = 1; COMMIT;`
3. `T1`: `SELECT balance FROM accounts WHERE id = 1;` -> `2000`!

Etar boro roop holo **Read Skew**: dhorun `T1` ekta audit job ja Account A ar Account B er sum korche (duitatei 5,000 kore, total 10,000). `T1` Account A porlo (`5000`). Thik tokhon `T2` A theke B te 1,000 transfer kore commit korlo (A=4000, B=6000). Ebar `T1` Account B porlo (`6000`). `T1` er report e total balance ashlo `5000 + 6000 = 11,000` — 1,000 taka bishal bhul! Backup job ar financial report e Read Skew khub dangerous.

#### 3. Phantom Read
Non-repeatable read e existing row change hoy; **Phantom Read** e notun row insert (ba delete) hoye range query er result change kore dey:
1. `T1`: `SELECT COUNT(*) FROM bookings WHERE room_id = 101 AND day = '2026-12-20';` -> `0`.
2. `T2`: `INSERT INTO bookings (room_id, day, user_id) VALUES (101, '2026-12-20', 99); COMMIT;`
3. `T1`: Same `SELECT COUNT(*)` abar chalale ekhon result `1`! Notun ekta "bhuture" (phantom) row dekha dilo.

#### 4. Lost Update
Concurrency er shobcheye common production bug — **Read-Modify-Write** cycle e ghote:
1. `T1` reads `inventory.qty` -> `10`.
2. `T2` reads `inventory.qty` -> `10`.
3. `T1` app code e calculate kore `10 - 1 = 9`, ar `UPDATE inventory SET qty = 9 WHERE sku = 'A1'; COMMIT;`
4. `T2` app code e calculate kore `10 - 1 = 9`, ar `UPDATE inventory SET qty = 9 WHERE sku = 'A1'; COMMIT;`

Duto item bikri holo, kintu stock komlo shudhu 1 ta! `T1` er update quietly hariye gelo. Ekhane `T1` ar `T2` **same row** modify koreche. Atomic SQL (`SET qty = qty - 1`) ba row lock (`SELECT ... FOR UPDATE`) ba PostgreSQL er Repeatable Read (first-committer-wins) diye eta atkano jay.

#### 5. Write Skew (The Silent Killer)
Write skew holo Lost Update er generalization — kintu onek beshi sneaky, karon duto transaction **aladha aladha row** update kore! Tai row-level write lock ba standard Snapshot Isolation (Repeatable Read) eta dhorte pare na.

Hospital on-call shift er example ta sequence diagram e dekhun:

```mermaid
sequenceDiagram
  participant T1 as "T1 (Dr. Karim - Repeatable Read)"
  participant DB as "PostgreSQL (Snapshot Isolation)"
  participant T2 as "T2 (Dr. Rahim - Repeatable Read)"

  T1->>DB: BEGIN ISOLATION LEVEL REPEATABLE READ
  T2->>DB: BEGIN ISOLATION LEVEL REPEATABLE READ
  T1->>DB: SELECT count(*) FROM on_call WHERE shift_id = 42 AND active = true
  DB-->>T1: Returns 2 (Karim, Rahim)
  T2->>DB: SELECT count(*) FROM on_call WHERE shift_id = 42 AND active = true
  DB-->>T2: Returns 2 (Karim, Rahim)
  Note over T1: App checks count >= 2, safe to leave
  T1->>DB: UPDATE on_call SET active = false WHERE doctor_id = 1
  Note over T2: App checks count >= 2, safe to leave
  T2->>DB: UPDATE on_call SET active = false WHERE doctor_id = 2
  T1->>DB: COMMIT
  DB-->>T1: COMMIT OK
  T2->>DB: COMMIT
  DB-->>T2: COMMIT OK (No write-write conflict on row 1 vs row 2!)
  Note over DB: Broken invariant: 0 doctors on call for shift 42!
```

Lakkho korun keno Repeatable Read (Snapshot Isolation) ekhane fail korlo:
1. Duto transaction-i ek-i precondition porlo (`count = 2`).
2. `T1` shudhu `doctor_id = 1` row modify korlo, `T2` shudhu `doctor_id = 2` row modify korlo.
3. Kono **write-write conflict** hoy nai (disjoint rows)! Tai Snapshot Isolation khushi mone duitakei commit korte dilo.
4. Kintu `T1` er write `T2` er read-kora condition ke false baniye diyeche, ar `T2` er write `T1` er read-kora condition ke false baniye diyeche.

**Write Skew er arek roop (Phantom-based):** Meeting room booking — `T1` ar `T2` duijon-i check kore `SELECT COUNT(*) FROM bookings WHERE room = 5 AND slot = '10:00'` -> `0`, tarpor duijon-i aladha notun row `INSERT` kore! Ekhane existing kono row-i nei jar upor `SELECT ... FOR UPDATE` lock bosano jabe.

### 3.3 The Four SQL Isolation Levels: Standard vs Real Engines

1992 SQL standard char ta isolation level define korechilo — kintu real database engine gulo (PostgreSQL, MySQL InnoDB, Oracle) implementation er dik theke SQL-92 er cheye onek different. Ei tofat na janle interview ar production duitatei dhora khaben:

1. **Read Uncommitted:**
   - *SQL Standard:* Dirty read allow kore.
   - *PostgreSQL Reality:* PostgreSQL e Read Uncommitted **exist kore na** — apni `SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED` dileo Postgres silently **Read Committed** chalay! Karon Postgres er MVCC architecture uncommitted tuple dekhatei pare na.
   - *MySQL InnoDB:* Truly dirty read allow kore (kintu production e eta use kora almost never justified).

2. **Read Committed (PostgreSQL & Oracle Default):**
   - Protiti SQL **statement** tar nijoshho committed snapshot dekhe.
   - Dirty read ar dirty write 100% bondho.
   - Non-repeatable read, read skew, phantom read, lost update (read-modify-write), ar write skew shob-i possible.
   - *Subtle Postgres behavior:* Jodi `T1` `UPDATE accounts SET balance = balance - 100 WHERE id = 1` chalay ar oi row te `T2` lock dhore thake, `T1` wait kore `T2` commit howa porjonto; tarpor `T1` row tar **notun committed version** re-fetch kore (`EvalPlanQual`) ar tar upor `- 100` apply kore. Tai single atomic `UPDATE` statement e lost update hoy na — kintu `SELECT` kore app memory te calculate kore pore `UPDATE` korle lost update hoy!

3. **Repeatable Read (MySQL InnoDB Default; Snapshot Isolation in PostgreSQL):**
   - Puro **transaction** er jonno prothom query te ekta single snapshot freeze hoy.
   - *PostgreSQL Reality:* PostgreSQL er Repeatable Read ashole **Snapshot Isolation (SI)** implement kore. Eta SQL-92 er cheye **stronger**:
     - Dirty read, non-repeatable read, read skew, ar **phantom read** — shob bondho kore!
     - Same row te concurrent update hole **First-Committer-Wins** rule enforce kore: prothom writer commit hoy, ar second writer `ERROR: could not serialize access due to concurrent update` (SQLSTATE `40001`) error kheye abort hoy. Tai read-modify-write lost update o Postgres Repeatable Read e caught hoy!
     - Shudhu **Write Skew** (ar read-only anomaly) ekhono possible.
   - *MySQL InnoDB Reality:* InnoDB MVCC snapshot + **Next-Key Locking** (row lock + gap lock) use kore. Plain `SELECT` snapshot pore, kintu `UPDATE` ba `SELECT ... FOR UPDATE` latest committed version pore (current read). Ejonno InnoDB te mixed read/update transaction e kichu weird lost-update behavior dekha jay ja Postgres e `40001` diye caught hoy.

4. **Serializable (Strictest Level):**
   - Guarantee kore: joto gulo transaction concurrent choluk na keno, final database state emon hobe jeno tara **kono ekta serial order** e (`T1` then `T2`, othoba `T2` then `T1`) ekta-r por ekta choleche.
   - Note: **Serializability** ar **Linearizability** ek na! Serializability holo multi-object transaction ordering guarantee; Linearizability holo single-object real-time recency guarantee ([Consistency Models](/track-09-distributed-systems/03-consistency-models)).
   - Shob anomaly — including **Write Skew** ar **Phantom Write Skew** — 100% bondho kore.

### 3.4 Serializable Snapshot Isolation (SSI) in PostgreSQL Under the Hood

Purono database gulo Serializable implement korto **Strict Two-Phase Locking (S2PL)** diye: reader shared lock nito, writer exclusive lock nito, ar range query te gap/predicate lock bosto. Result? Reader writer ke block kore, writer reader ke block kore, deadlock bere jay, ar throughput 5x–10x pore jay.

PostgreSQL 9.1 theke **Serializable Snapshot Isolation (SSI)** use kore — eta ekta optimistic, non-blocking algorithm (Michael Cahill, Alan Fekete, Dan Ports, ar Kevin Grittner er research theke). Readers **kokhono** writers ke block kore na, writers **kokhono** readers ke block kore na. Tahole eta Write Skew dhore kivabe? Step-by-step dekhun:

1. **Snapshot Base:** Protiti serializable transaction normal Snapshot Isolation (MVCC) er motoi chole. Kono extra blocking read lock ney na.
2. **SIREAD Predicate Locks (The Tripwires):** Transaction jokhon kono tuple, index leaf page, ba table scan kore, PostgreSQL shared memory te ekta lightweight, **non-blocking** lock rakhe jar naam `SIReadLock`. Eta kauke wait koray na — shudhu record kore "Transaction `T1` ei row/range ta poreche."
   - **Important:** `SIReadLock` transaction commit howar poreo release hoy na! Jotokkhon porjonto oi transaction er shathe overlap kora shob concurrent serializable transaction shesh na hoy, totokkhon metadata memory te thake.
3. **Tracking `rw`-Antidependencies:** Dhorun `T1` ekta index range ba row poreche (`SIReadLock` ache), ar concurrent transaction `T2` oi same row update kore ba oi index range e notun row insert kore. Jehetu `T1` tar snapshot e `T2` er change dekhe nai, kono serial order e `T1` ke oboshhoi `T2` er **age** thakte hobe. Eke bole **`rw`-antidependency**, lekha hoy `T1 --rw--> T2`.
4. **Detecting the "Dangerous Structure" (Pivot):** Theoretical proof (Fekete et al., 2005) dekhay je Snapshot Isolation e jekono non-serializable anomaly (including Write Skew) er dependency graph e oboshhoi **duita consecutive `rw`-antidependency edge** thake: `T1 --rw--> T2 --rw--> T3` (jekhane `T2` holo **pivot**, ar 2-party write skew te `T1` ar `T3` ek-i transaction: `T1 --rw--> T2 --rw--> T1`), ebong `T3` shobar age commit hoy.

```mermaid
flowchart LR
  T1["T1 (Dr. Karim)"] -->|"rw-antidependency: T1 read row 2, T2 wrote row 2"| T2["T2 Pivot (Dr. Rahim)"]
  T2 -->|"rw-antidependency: T2 read row 1, T1 wrote row 1"| T1
  T2 -. "On Commit: Dangerous Structure Detected!" .-> ABORT["PostgreSQL Aborts T2 (SQLSTATE 40001)"]
```

5. **Commit-Time Abort & False Positives:**
   - Jokhon-i PostgreSQL dekhe `T2` er ekta incoming `rw` edge ar ekta outgoing `rw` edge duitai ache (dangerous structure), tokhon-i she ekta transaction abort kore dey SQLSTATE `40001` (`could not serialize access due to read/write dependencies among transactions`) diye.
   - **False Positives:** SSI exact full dependency graph cycle khujte giye CPU barbay na — she conservative heuristic ("two adjacent `rw` edges") use kore. Eshathe memory limit (`max_pred_locks_per_transaction`, default 64; `max_pred_locks_per_page`, default 2; `max_pred_locks_per_relation`) cross korle Postgres tuple-level `SIReadLock` ke **page-level (8 KB)** ba **relation-level (entire table)** e promote (escalate) kore dey!
   - *Real consequence:* Jodi table e index na thake ar query Sequential Scan kore, tahole **puro table e relation-level `SIReadLock`** boshe jay — fole completely unrelated row update kora duto transaction o false-positive `40001` kheye abort hoy!
6. **Read-Only Optimization (`READ ONLY DEFERRABLE`):**
   Long-running analytical query ba consistent export er jonno PostgreSQL e `BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY DEFERRABLE;` use kora jay. Eta shuru te ekbar kichu millisecond wait kore ekta "safe snapshot" paowar jonno (jekhane kono concurrent read-write txn dangerous cycle banate parbe na). Tarpor eta 0 `SIReadLock` niye ar 0 abort risk niye run kore!
7. **Real-World Performance Numbers:**
   - Low contention (disjoint indexed keys, < 5% overlap): SSI throughput Repeatable Read er cheye matro **2%–10% kom**.
   - High contention (hot counter row ba missing index -> relation lock): abort rate **25%–60%** e uthe jete pare, ar retry storm p99 latency 10ms theke 500ms+ e niye jay.

### 3.5 Choosing an Isolation Level: A Decision Framework

Puro database ke blindly `SERIALIZABLE` korben na, abar blindly `READ COMMITTED` o rakhben na. Per-transaction basis e ei 4-step rule follow korun:

1. **Default: `READ COMMITTED`** — 85%–90% OLTP query (user profile update, order creation with unique key, atomic counter `SET balance = balance - $1 WHERE balance >= $1`) er jonno fastest ar simplest. Kono `40001` retry lagena (shudhu rare deadlock `40P01` handle korlei hoy).
2. **Targeted Locking / Constraints on `READ COMMITTED`** — Jodi invariant 1–2 ta known existing row er moddhe thake (jemon bank transfer between Account A and Account B), `SELECT ... FOR UPDATE` (consistent ID order e lock kore, jate deadlock na hoy) ba optimistic `version` column use korun ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
3. **Consistent Multi-Query Reads: `REPEATABLE READ`** — Financial reconciliation, multi-table invoice generation, dashboard snapshot, ba `pg_dump` er jonno ideal. Kono blocking nai, read skew nai.
4. **Complex Multi-Row / Predicate Invariants: `SERIALIZABLE` (with Retry Loop)** — Jokhon business rule ekta dynamic set of rows ba non-existent rows er upor depend kore (on-call coverage, meeting room overlap, multi-item promotion budget cap, credit limit across sub-accounts), tokhon `SERIALIZABLE` use korun — ar oboshhoi proper B-tree index + application retry loop + idempotent side effects ensure korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Reproducing Write Skew and Preventing It with SSI in PostgreSQL 16

Nicher SQL script ta hospital on-call shift table toiri kore, `REPEATABLE READ` e write skew kivabe ghote ta dekhay, ar `SERIALIZABLE` kivabe `40001` error diye invariant protect kore ta prove kore.

```sql
-- 01_schema_and_seed.sql — PostgreSQL 16
-- Invariant: Every shift MUST have at least 1 active on-call doctor.

CREATE TABLE on_call_shifts (
  shift_id   INT     NOT NULL,
  doctor_id  INT     NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (shift_id, doctor_id)
);

-- Critical for SSI: index on (shift_id) where active = true keeps SIReadLock
-- scoped to the specific shift's index leaf page instead of the whole table.
CREATE INDEX idx_on_call_active_shift
  ON on_call_shifts (shift_id)
  WHERE active = true;

INSERT INTO on_call_shifts (shift_id, doctor_id, active) VALUES
  (42, 1, true), -- Dr. Karim
  (42, 2, true); -- Dr. Rahim

-- =====================================================================
-- EXPERIMENT: Run Session A and Session B concurrently in two psql tabs
-- =====================================================================

-- [Session A - Dr. Karim]
BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE;
SELECT COUNT(*) FROM on_call_shifts WHERE shift_id = 42 AND active = true;
-- Returns: 2 (safe to leave)

-- [Session B - Dr. Rahim] (run before Session A commits)
BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE;
SELECT COUNT(*) FROM on_call_shifts WHERE shift_id = 42 AND active = true;
-- Returns: 2 (safe to leave)

-- [Session A]
UPDATE on_call_shifts SET active = false WHERE shift_id = 42 AND doctor_id = 1;
COMMIT;
-- Output: COMMIT (succeeds)

-- [Session B]
UPDATE on_call_shifts SET active = false WHERE shift_id = 42 AND doctor_id = 2;
COMMIT;
-- Output:
-- ERROR:  could not serialize access due to read/write dependencies among transactions
-- DETAIL: Reason code: Canceled on identification as a pivot, during commit attempt.
-- HINT:   The transaction might succeed if retried.
-- SQLSTATE: 40001

-- Inspect active SSI predicate locks in production debugging:
SELECT pid, relation::regclass, mode, locktype, page, tuple
FROM pg_locks
WHERE mode = 'SIReadLock';
```

Ekhane duto jinish bhalo kore dekhun:
1. Same script ta `REPEATABLE READ` e chalale Session B o `COMMIT` hoye jeto, ar `shift_id = 42` te `active = true` doctor thakto `0` jon!
2. Partial index `idx_on_call_active_shift` dewar fole PostgreSQL er `SIReadLock` shudhu `shift_id = 42` er index page e limited thake — onno shift (#43, #44) er doctor der update e kono false-positive `40001` abort hobe na.

### 4.2 Production-Grade Serializable Retry Wrapper in TypeScript (Node.js 20 + `pg`)

`SERIALIZABLE` ba `REPEATABLE READ` use korle application code e `40001` (serialization failure) ar `40P01` (deadlock) er jonno automatic retry wrapper thaka **mandatory**. Nicher TypeScript implementation e per-transaction timeout, exponential backoff with full jitter, ar strict error handling dekhano hoyeche.

```ts
// tx-retry.ts — Production PostgreSQL Serializable transaction wrapper (Node.js 20+, pg)
import { Pool, PoolClient, DatabaseError } from 'pg';

const PG_SERIALIZATION_FAILURE = '40001';
const PG_DEADLOCK_DETECTED = '40P01';

const DEFAULT_MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 15;
const MAX_BACKOFF_MS = 500;
const STATEMENT_TIMEOUT_MS = 3_000;
const LOCK_TIMEOUT_MS = 1_500;

export type IsolationLevel =
  | 'READ COMMITTED'
  | 'REPEATABLE READ'
  | 'SERIALIZABLE';

export interface TxOptions {
  isolationLevel: IsolationLevel;
  maxAttempts?: number;
  readOnly?: boolean;
  deferrable?: boolean;
}

function isRetryablePgError(err: unknown): err is DatabaseError {
  if (!(err instanceof DatabaseError)) return false;
  return err.code === PG_SERIALIZATION_FAILURE || err.code === PG_DEADLOCK_DETECTED;
}

function computeJitteredBackoffMs(attempt: number): number {
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
  return Math.floor(Math.random() * ceiling) + 1;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransaction<T>(
  pool: Pool,
  options: TxOptions,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be >= 1, got ${maxAttempts}`);
  }

  const beginParts = [`BEGIN TRANSACTION ISOLATION LEVEL ${options.isolationLevel}`];
  if (options.readOnly) beginParts.push('READ ONLY');
  if (options.deferrable && options.isolationLevel === 'SERIALIZABLE' && options.readOnly) {
    beginParts.push('DEFERRABLE');
  }
  const beginSql = beginParts.join(' ');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(beginSql);
      // Guard against runaway queries or stuck lock queues inside this transaction
      await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);
      await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);

      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err: unknown) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr: unknown) {
        console.error('Failed to rollback transaction cleanly', { rollbackErr });
      }

      if (isRetryablePgError(err) && attempt < maxAttempts) {
        const delayMs = computeJitteredBackoffMs(attempt);
        console.warn('Retryable DB transaction conflict, backing off', {
          sqlState: err.code,
          attempt,
          maxAttempts,
          delayMs,
        });
        await sleep(delayMs);
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }

  throw new Error('Unreachable: retry loop exited without returning or throwing');
}

// Usage: Safe on-call shift leave that prevents Write Skew
export async function leaveOnCallShift(
  pool: Pool,
  shiftId: number,
  doctorId: number,
): Promise<{ left: boolean; remainingDoctors: number }> {
  return withTransaction(
    pool,
    { isolationLevel: 'SERIALIZABLE', maxAttempts: 5 },
    async (client) => {
      const countRes = await client.query<{ active_count: string }>(
        `SELECT COUNT(*)::text AS active_count
         FROM on_call_shifts
         WHERE shift_id = $1 AND active = true`,
        [shiftId],
      );
      const activeCount = Number(countRes.rows[0]?.active_count ?? '0');

      if (activeCount <= 1) {
        return { left: false, remainingDoctors: activeCount };
      }

      const updateRes = await client.query(
        `UPDATE on_call_shifts
         SET active = false
         WHERE shift_id = $1 AND doctor_id = $2 AND active = true`,
        [shiftId, doctorId],
      );

      if (updateRes.rowCount === 0) {
        return { left: false, remainingDoctors: activeCount };
      }

      return { left: true, remainingDoctors: activeCount - 1 };
    },
  );
}
```

Lakkho korun:
- `SET LOCAL statement_timeout` ar `SET LOCAL lock_timeout` shudhu oi transaction er jonno apply hoy (connection pool e onno request e leak kore na — PgBouncer transaction pooling er jonno critical!).
- **Full jitter backoff** (`Math.random() * ceiling`) use kora hoyeche, jate conflict howa duto transaction ek-i millisecond e abar retry kore abar collide na kore (thundering herd prevention).
- `work` callback er bhitore kono external side effect (email pathano, payment gateway call) rakha hoy nai — karon retry hole sheta multiple bar execute hoto!

### 4.3 Preventing Phantom Write Skew in Go 1.22+ (`pgx/v5`)

Meeting room booking er khetre kono existing row na thakay `SELECT ... FOR UPDATE` kaj kore na. Nicher Go code ta `pgx.Serializable` + context timeout + PostgreSQL error code check diye phantom write skew safely prevent kore.

```go
// booking.go — Prevent phantom write skew in meeting room booking (Go 1.22+, pgx/v5)
package booking

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	pgCodeSerializationFailure = "40001"
	pgCodeDeadlockDetected     = "40P01"
	maxTxAttempts              = 5
	txTimeout                  = 4 * time.Second
)

var ErrSlotAlreadyBooked = errors.New("room is already booked for this time range")

type BookingRequest struct {
	RoomID    int64
	UserID    int64
	StartTime time.Time
	EndTime   time.Time
}

func isRetryableTxErr(err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return false
	}
	return pgErr.Code == pgCodeSerializationFailure || pgErr.Code == pgCodeDeadlockDetected
}

// BookRoom reserves a time slot using Serializable isolation so concurrent
// overlapping inserts cannot both observe zero conflicts (phantom write skew).
func BookRoom(ctx context.Context, pool *pgxpool.Pool, req BookingRequest) (int64, error) {
	if !req.EndTime.After(req.StartTime) {
		return 0, fmt.Errorf("invalid booking range: end (%v) must be after start (%v)", req.EndTime, req.StartTime)
	}

	var bookingID int64

	for attempt := 1; attempt <= maxTxAttempts; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, txTimeout)
		err := tryBookOnce(attemptCtx, pool, req, &bookingID)
		cancel()

		if err == nil {
			return bookingID, nil
		}
		if !isRetryableTxErr(err) || attempt == maxTxAttempts {
			return 0, err
		}

		backoffMs := rand.IntN(20*(1<<(attempt-1))) + 5
		select {
		case <-time.After(time.Duration(backoffMs) * time.Millisecond):
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}

	return 0, errors.New("booking failed after maximum retries")
}

func tryBookOnce(ctx context.Context, pool *pgxpool.Pool, req BookingRequest, outID *int64) error {
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.Serializable})
	if err != nil {
		return fmt.Errorf("begin serializable tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx) // no-op if already committed
	}()

	var overlapCount int
	err = tx.QueryRow(ctx, `
		SELECT COUNT(*)
		FROM room_bookings
		WHERE room_id = $1
		  AND start_time < $3
		  AND end_time > $2
	`, req.RoomID, req.StartTime, req.EndTime).Scan(&overlapCount)
	if err != nil {
		return fmt.Errorf("check overlaps: %w", err)
	}

	if overlapCount > 0 {
		return ErrSlotAlreadyBooked
	}

	err = tx.QueryRow(ctx, `
		INSERT INTO room_bookings (room_id, user_id, start_time, end_time)
		VALUES ($1, $2, $3, $4)
		RETURNING id
	`, req.RoomID, req.UserID, req.StartTime, req.EndTime).Scan(outID)
	if err != nil {
		return fmt.Errorf("insert booking: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit booking: %w", err)
	}
	return nil
}
```

Ei pattern ta PostgreSQL er SSI er shathe perfectly kaaj kore: duto user ek-i room er overlapping slot (jemon 10:00–11:00 ar 10:30–11:30) ekshathe book korte chaile prothom jon commit hobe, second jon `40001` pabe, retry loop second bar chalabe, ebar `overlapCount == 1` dekhbe, ar cleanly `ErrSlotAlreadyBooked` return korbe — kono double booking hobe na! (Bonus alternative: PostgreSQL e `EXCLUDE USING gist (room_id WITH =, tstzrange(start_time, end_time) WITH &&)` constraint dile DB index level ei overlap block kora jay even Read Committed e!)

## 5. System Designer's Trade-offs

Isolation level selection holo **correctness vs concurrency (latency & retry overhead)** er classic engineering trade-off. Nicher matrix ta PostgreSQL 16 (ar standard SQL) er behavior side-by-side dekhay:

| Isolation Level | Dirty Read | Non-Repeatable Read / Read Skew | Phantom Read | Lost Update (Read-Modify-Write) | Write Skew | App Retry (`40001`) Needed? | Typical Throughput & Cost |
|---|---|---|---|---|---|---|---|
| Read Uncommitted (SQL-92) | Possible | Possible | Possible | Possible | Possible | No | Highest theoretical, unusable for integrity; Postgres aliases to Read Committed |
| Read Committed (Postgres Default) | Prevented | Possible | Possible | Possible (unless atomic `UPDATE` or `FOR UPDATE`) | Possible | Rarely (`40P01` deadlock only) | Very high; zero snapshot conflict aborts |
| Repeatable Read (Postgres SI) | Prevented | Prevented | Prevented (stronger than SQL-92) | Prevented (First-Committer-Wins) | Possible | Yes (`40001` on concurrent same-row update) | High; small MVCC snapshot overhead |
| Repeatable Read (MySQL InnoDB) | Prevented | Prevented | Prevented for locking reads (Next-Key Locks) | Possible in mixed snapshot/current read | Possible (without `FOR UPDATE`) | Deadlock retries (`1213`) | High, though gap locks increase lock wait on range writes |
| Serializable (Postgres SSI) | Prevented | Prevented | Prevented | Prevented | Prevented | Mandatory (`40001` on rw-cycle or false positive) | ~2%–10% overhead at low contention; degrades sharply under hot spots or missing indexes |

### When to use

- **Read Committed:** Standard web CRUD, append-only event/audit inserts, single-row atomic updates (`SET credits = credits - $1 WHERE credits >= $1`), ar high-throughput OLTP path jekhane specific row lock (`FOR UPDATE`) diye contention control kora jay.
- **Repeatable Read:** Multi-query reporting, financial reconciliation, consistent CSV/PDF export, multi-table billing calculation, ar logical backups (`pg_dump`) jekhane point-in-time consistent view lagbe.
- **Serializable (SSI):** Multi-row invariants (on-call coverage, account group credit limit), phantom-sensitive checks (room/appointment booking without exclusion constraints), ar complex financial ledger rules jekhane manual locking error-prone.

### When NOT to use

- **Global `default_transaction_isolation = 'serializable'`:** Puro database e globally Serializable on korben na jodi na apnar shob service e `40001` retry wrapper thake ar shob query well-indexed hoy. Unindexed admin query ekta chalalei shob user traffic false-positive abort khete shuru korbe.
- **Read Committed without guards for financial read-modify-write:** `SELECT balance` -> app e check -> `UPDATE balance` Read Committed e korle double-spend guarantee!
- **Serializable on hot singleton counters:** Ekta single row (`global_invoice_seq` ba flash-sale stock count) e 2,000 TPS write ashle SSI e massive abort storm hobe — okhane atomic SQL, `SELECT ... FOR UPDATE`, ba sequence/sharded counter use korun.

### Pros

- **ACID Transactions:** Application code simple thake — crash recovery, partial-write cleanup, ar crash durability database handle kore.
- **PostgreSQL SSI:** True serializability dey readers-don't-block-writers benefit bojay rekhe; traditional 2PL er moto read-heavy workload freeze kore na.

### Cons

- **Retry Complexity:** Repeatable Read ar Serializable e application code ke oboshhoi idempotent ar `40001`-retryable banate hoy — ORM/framework er bhitore eta bhule jawa khub easy.
- **False-Positive Aborts & Memory Tuning:** SSI te `max_pred_locks_per_transaction` (default 64) beshi small hole lock escalation hoye unrelated transaction abort hoy.
- **Single-Database Boundary:** ACID isolation shudhu ekta database cluster er bhitore kaj kore; microservices e multiple DB er majhe direct ACID cholena.

### Alternatives

- **Database Constraints (`UNIQUE`, `CHECK`, `EXCLUDE USING gist`):** Room overlap ba duplicate idempotency key atkanor jonno constraint best — Read Committed ei 100% safe, zero retry logic lagena (just catch `23505` / `23P01`).
- **Explicit Pessimistic Locking (`SELECT ... FOR UPDATE`):** Known row lock kore Read Committed ei lost update ar kichu write skew bondho kora jay (detail: [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
- **Materializing Conflicts:** Write skew e jodi lock korar moto common row na thake (jemon room + time slot), ekta dedicated parent row (`room_day_slots`) pre-populate kore tar upor `SELECT ... FOR UPDATE` lock newa jay — high contention e eta SSI er cheye predictable.
- **Optimistic Concurrency Control (Version Column):** `UPDATE ... SET val = $1, version = version + 1 WHERE id = $2 AND version = $3` — Read Committed ei lost update bondho kore, long user think-time (web form edit) er jonno perfect.
- **Sagas & Transactional Outbox:** Jokhon transaction multiple microservice ba DB span kore, tokhon local ACID transaction + Outbox pattern ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) ba Saga orchestration ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)) use korte hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Serializable on kore `40001` retry loop na lekha.**
  *Symptom:* Load test e ba peak traffic e user ra random `500 Internal Server Error` pacche (`could not serialize access due to read/write dependencies`).
  *Root cause:* Developer bhabechen `SERIALIZABLE` mane database automatically wait kore queue korbe; kintu PostgreSQL SSI optimistic — conflict hole abort kore retry expect kore.
  *Fix:* Protiti `REPEATABLE READ` / `SERIALIZABLE` code path ekta centralized retry wrapper (`40001` + `40P01`, exponential backoff with jitter, max 3–5 attempts) diye wrap korun.

- **Unindexed query under SSI causing false-positive abort storm.**
  *Symptom:* Duto completely aladha customer er transaction collide kore `40001` dicche, ar p99 latency 20ms theke 900ms e jump koreche.
  *Root cause:* Query te proper index na thakay Sequential Scan hoyeche, jar fole PostgreSQL puro table e relation-level `SIReadLock` bosiyeche (othoba `max_pred_locks_per_transaction = 64` cross hoye page/relation escalation hoyeche).
  *Fix:* `EXPLAIN ANALYZE` diye index scan ensure korun ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)), `pg_locks WHERE mode = 'SIReadLock'` monitor korun, ar heavy SSI workload e `max_pred_locks_per_transaction` 256–1024 e tune korun.

- **Repeatable Read ke "completely race-free" bhebe multi-row rule lekha.**
  *Symptom:* Doctor shift e 0 jon active, coupon budget 100% er cheye 140% spent, ba dual-approval workflow bypass hoye geche — jodio code `REPEATABLE READ` e chilo.
  *Root cause:* Snapshot Isolation shudhu same-row write-write conflict dhore; disjoint row update korle **Write Skew** silently commit hoye jay.
  *Fix:* Multi-row invariant er jonno hoy `SERIALIZABLE` use korun, na hoy parent row materialize kore `SELECT ... FOR UPDATE` lock nin.

- **Open transaction er bhitore external HTTP call (Stripe, Email, Webhook) kora.**
  *Symptom:* Database connection pool 100% full, `idle in transaction` session bere geche, VACUUM bloat hocche, ar SSI conflict rate skyrocket koreche.
  *Root cause:* External API 2–5 second nile oi puro shomoy DB connection, row lock, snapshot (`xmin` horizon), ar `SIReadLock` dhore thake ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
  *Fix:* Transaction er bhitore shudhu fast DB query rakhun (target < 50ms). External call transaction er baire korun, ar DB state + side effect sync rakhte Transactional Outbox pattern use korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

- **Non-idempotent side effect ke retryable transaction er bhitore rakha.**
  *Symptom:* Customer er credit card 2–3 bar charge hoye geche ba same SMS 4 bar geche.
  *Root cause:* Attempt #1 e payment API call succeed hoyeche, tarpor `COMMIT` e `40001` error ashay retry wrapper puro block abar chaliche!
  *Fix:* Retryable DB transaction callback ke strictly pure DB operation e limited rakhun, ar external call e idempotency key use korun ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).

- **PostgreSQL ar MySQL er default isolation behavior same bhebe migrate kora.**
  *Symptom:* MySQL theke Postgres e migrate korar por billing report e Read Skew dekha dicche, ba ulto dike Postgres theke MySQL e giye gap-lock deadlock bere geche.
  *Root cause:* Postgres er default **Read Committed** (statement-level snapshot), ar MySQL InnoDB er default **Repeatable Read** (transaction-level snapshot + Next-Key gap locks).
  *Fix:* Engine migration er shomoy protiti critical transaction er isolation level explicitly specify korun — database default er upor rely korben na.

### 1-Minute Cheat Sheet

- **Atomicity** = crash/abort hole all-or-nothing (WAL + commit log); **Durability** = `COMMIT` return korar age WAL disk e `fsync()`.
- **Consistency** (ACID er C) muloto **application invariant**; DB shudhu constraint (`CHECK`, `UNIQUE`, `FK`) ar A+I+D diye help kore.
- **Dirty Read** = uncommitted data pora; **Non-Repeatable Read / Read Skew** = same transaction e duibar pore different value pawa; **Phantom** = range query te notun row appear howa.
- **Lost Update** = duita transaction same row read-modify-write kore ekjon er update muche dewa; fix: atomic SQL, `FOR UPDATE`, optimistic version, ba Postgres Repeatable Read.
- **Write Skew** = duita transaction same precondition pore **disjoint rows** update kore business rule break kora; **Snapshot Isolation / Repeatable Read eta atkate pare na**.
- **PostgreSQL Isolation Reality:** Read Uncommitted = Read Committed; Read Committed = default (statement snapshot); Repeatable Read = Snapshot Isolation (prevents phantoms + lost updates, allows write skew); Serializable = SSI.
- **PostgreSQL SSI** readers-block-writers chharai true serializability dey: `SIReadLock` (non-blocking) diye `T1 --rw--> T2 --rw--> T3` dangerous structure detect kore `40001` abort dey.
- **SSI Golden Rules:** Proper index thaktei hobe (no seq scans), transaction chhoto rakhun (< 50ms), `40001` retry loop with jitter mandatory, ar long read-only report e `SERIALIZABLE READ ONLY DEFERRABLE` use korun.
- **Decision rule:** Default `READ COMMITTED` + atomic SQL/constraints; multi-query reports e `REPEATABLE READ`; complex multi-row/phantom invariants e `SERIALIZABLE` + retry.
- **Never** make external network/API calls inside an open database transaction — DB lock, snapshot, ar pool exhaustion er shobcheye boro karon eta.
