---
title: "Unique ID Generation at Scale"
description: "Design collision-free, sortable distributed IDs: auto-increment limits, UUIDv7, ULID, Snowflake, range allocation, index locality, and clock-skew handling."
---

# Unique ID Generation at Scale

> Single database e `AUTO_INCREMENT` khub simple lagleo, distributed system e multi-region ar sharded architecture e unique, sortable, ar fast ID generate kora ekta classic engineering challenge. Ei module e amra UUIDv4, UUIDv7, ULID, Twitter Snowflake, ar segment range allocator er internal mechanics, B-Tree index impact, ar clock-skew handling detail e shikhbo.

**Prerequisites:** [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Startup stage e jokhon apnar ekta PostgreSQL ba MySQL server thake, tokhon prottek row er jonno `BIGSERIAL` ba `AUTO_INCREMENT` primary key deya ekdom straightforward. Database ekta atomic counter maintain kore — prottek insert e `1, 2, 3, 4` generate hoy. Kintu system jokhon grow kore 16 ta database shard, 3 ta geographic region, ar 100,000 writes/sec e pouchay, tokhon oi ekta central auto-increment counter pura architecture er bottleneck hoye daray.

Ekta simple analogy bhabun: ekta bank branch e ekta token machine thakle kono problem nei — prothom customer pay `0001`, porer jon `0002`. Kintu bank er jodi desh jure 50 ta branch thake ar prottek branch e alada token machine bosano hoy, tahole Dhaka branch ar Chattogram branch duijon-i `0042` token issue korbe. Head office e data merge korar shomoy primary key collision hobe, ar kon transaction age hoyeche seta token number dekhe bola jabe na. Solution duita: (1) prottek token e `timestamp + branch_id + local_counter` encode kora, othoba (2) head office theke prottek branch ke ekbare 10,000 token er ekta booklet (range) assign kore deya.

Proper distributed ID generation strategy chara production e char-ta boro jinish break kore:

- **Cross-shard primary key collisions:** Independent database shards ba microservices offline ID generate korte gele duplicate key error diye writes fail kore.
- **Latency & Single Point of Failure (SPOF):** Prottek ID er jonno central database e network round-trip korle p99 latency 2ms theke 40ms+ e jump kore, ar oi central DB down hole puro platform write-frozen hoye jay.
- **Storage engine degradation:** Random 128-bit IDs (jemon UUIDv4) use korle database B-Tree index e constant page splits hoy — 100M+ rows e write throughput 50% theke 70% drop korte pare ar disk IOPS 5x bere jay.
- **Business metric leakage & client bugs:** Sequential IDs (`/orders/10042`) expose korle competitors order volume scrape korte pare, abar 64-bit integer IDs blindly JSON e pathale JavaScript frontend e 53-bit precision limit er karone ID silently corrupt hoye jay.

Real-world production systems e ei problem prottek jaygay dekha jay: X (Twitter) Snowflake use kore tweets ar direct messages er jonno, Discord Snowflake diye chat messages time-order kore ([Chat & Messaging System](/track-15-case-studies/03-chat-messaging-system)), Instagram Postgres stored procedures e 64-bit shard-aware IDs generate kore, payment ledgers idempotent transaction IDs lagay ([Payment System](/track-15-case-studies/10-payment-system)), ar URL shorteners compact unique IDs ke Base62 e encode kore ([URL Shortener](/track-15-case-studies/01-url-shortener)).

Scale e ekta bhalo distributed ID generator er 5-ta core requirement thake:

1. **Global uniqueness:** Multiple regions ar hundreds of nodes theke zero collision guarantee.
2. **High throughput & sub-millisecond latency:** Node proti 100,000+ IDs/sec local generation without cross-AZ network hops.
3. **Compact bit size:** 64-bit (`BIGINT`, 8 bytes) ba 128-bit (`UUID`, 16 bytes) jate primary ar secondary index compact thake.
4. **K-sortability (rough time ordering):** Notun IDs purono IDs er cheye boro hobe, jate pagination (`WHERE id > last_id`) ar B-Tree index locality bhalo thake.
5. **High availability:** Coordinator down thakleo application nodes ID generate korte parbe.

## 2. Architecture & Visual Diagram

Distributed ID generation er sob approach ashole ekta spectrum e pore — **coordination cost** versus **ordering and compactness**. Nicher diagram e tin-ta primary architectural pattern dekha jacche: central range allocation, startup-coordinated bit packing (Snowflake), ar zero-coordination local generation (UUIDv7 / ULID).

```mermaid
flowchart LR
    subgraph Coordinated["Batch-Coordinated (Segment / Ticket)"]
        DB["Ticket DB (Range Table)"] -->|"Lease 10,000 IDs"| BufA["App Node A (RAM Buffer)"]
        DB -->|"Lease 10,000 IDs"| BufB["App Node B (RAM Buffer)"]
    end

    subgraph BitPacked["Startup-Coordinated (Snowflake)"]
        Coord["Lease Registry (etcd / ZooKeeper)"] -->|"Assign Worker ID 0..1023"| Node1["Worker 12 (Local Clock + Seq)"]
        Coord -->|"Assign Worker ID 0..1023"| Node2["Worker 13 (Local Clock + Seq)"]
    end

    subgraph Stateless["Zero-Coordination (UUIDv7 / ULID)"]
        AppX["App Instance X (48b Time + 74b Rand)"]
        AppY["App Instance Y (48b Time + 74b Rand)"]
    end
```

Diagram ta bhalo kore lokkho korle dekha jay coordination frequency kivabe kome ashe:

- **Batch-Coordinated (Segment / Ticket):** Prottek ID er jonno DB hit na kore app node ekbare 10,000 ID er ekta range lease kore RAM e rakhe. Network call 10,000x kome jay, kintu IDs across nodes strictly timestamp-ordered thake na.
- **Startup-Coordinated (Snowflake):** App node shudhu boot time e (ar periodic lease renewal e) `etcd` ba ZooKeeper theke ekta unique 10-bit `worker_id` ney. Erpor runtime e zero network call — local CPU tei nanosecond e 64-bit time-sortable IDs generate hoy.
- **Zero-Coordination (UUIDv7 / ULID):** Konorokom registry ba database charai jekono service, edge worker, ba even mobile client offline e 128-bit time-ordered unique ID generate korte pare.

Segment range allocation production e kibhabe zero-latency downtime chara kaj kore seta nicher **double-buffering** sequence diagram e dekha jacche:

```mermaid
sequenceDiagram
    participant Client as API Request
    participant App as App Node (ID Buffer)
    participant BG as Background Prefetcher
    participant DB as Ticket DB (Postgres)

    App->>DB: UPDATE segments SET max_id = max_id + 10000
    DB-->>App: Segment 1 (10001 to 20000)
    Client->>App: Request new Order ID
    App-->>Client: Return 10001 from RAM (sub-microsecond)
    Note over App: Buffer hits 80 percent usage (ID 18000)
    App->>BG: Trigger async prefetch for Segment 2
    BG->>DB: UPDATE segments SET max_id = max_id + 10000
    DB-->>BG: Segment 2 (20001 to 30000) ready in standby
    Client->>App: Request new Order ID (at 20000)
    App-->>Client: Swap to Segment 2 and return 20001 seamlessly
```

Ei double-buffering pattern er jonno hot path e kokhono DB latency lagbe na — even Ticket DB 30 second er jonno failover e thakleo current ar standby buffer mile 20,000 IDs serve korte parbe.

## 3. Deep Dive & Working Mechanism

### 3.1 Auto-Increment Limits & Multi-Master Offset Traps

Single-node relational database e `AUTO_INCREMENT` (MySQL InnoDB) ba `BIGSERIAL` / `GENERATED ALWAYS AS IDENTITY` (PostgreSQL) internally ekta shared counter lock kore increment kore. Single database e eta 50,000+ inserts/sec porjonto bhalo scale kore (Postgres `CACHE 100` sequence option diye session-level batching korle aro fast). Kintu horizontal scaling e tin-ta hard limit chole ashe:

1. **Multi-master offset fragility:** Onek team duita primary database e `auto_increment_increment = 2` ar `auto_increment_offset = 1` (Node A: `1, 3, 5`) ar `offset = 2` (Node B: `2, 4, 6`) set kore. Problem holo apni jokhon 2 node theke 3 ba 8 node e scale korte chaben, tokhon existing live nodes er increment step change korte downtime ba careful coordination lagbe. Ta chara Node A jodi Node B er cheye 5x beshi traffic pay, tahole Node A er ID `500,001` hoye jabe jokhon Node B ekhono `100,002` te — timestamp ordering purotai bhenge jabe.
2. **32-bit integer exhaustion:** Legacy schema te `INT` (`SERIAL`) use korle signed max value `2,147,483,647` (2.14 billion). High-volume event table e 500 writes/sec hole matro 49 dine primary key overflow hoye entire service crash korbe. Always 64-bit `BIGINT` (`9.22 × 10^18`) use korte hoy.
3. **Tight coupling to write persistence:** App layer database e `INSERT` execute korar age ID jante pare na. Distributed tracing, idempotency keys ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), ba async event publishing e client-side ba service-side pre-generated ID khub dorkar hoy.

### 3.2 Ticket Servers & Segment Range Allocation

Flickr 2010 e **Ticket Server** pattern popular korechilo: duita dedicated MySQL server, ekta odd numbers generate kore (`1, 3, 5`) ar arekta even numbers (`2, 4, 6`). App server round-robin kore ekta server e `REPLACE INTO Tickets64 (stub) VALUES ('a'); SELECT LAST_INSERT_ID();` run kore. Ekta server down hole onno ta traffic ney — kono SPOF nei.

Kintu classic Ticket Server er boro bottleneck holo **per-ID network & disk cost**: prottek single ID generation er jonno ekta network round-trip (~0.5ms–2ms) ar database write transaction lagche. 100,000 IDs/sec e Ticket DB CPU ar disk IOPS saturate hoye jay.

Modern production systems (jemon Meituan er Leaf-Segment) er solution hishebe **Segment / Range Allocation** use kore:

1. Database table e prottek domain (`biz_tag`, jemon `order_id`, `invoice_id`) er jonno ekta row thake: `(biz_tag, max_id, step)`.
2. App server startup e ekta atomic `UPDATE id_segments SET max_id = max_id + step WHERE biz_tag = 'order_id' RETURNING max_id, step` chalay.
3. Dhorun `step = 10,000` ar return ashlo `max_id = 50,000`. Tar mane oi app instance `[40001, 50000]` range er exclusive owner.
4. App instance RAM e ekta atomic integer (`atomic.Int64`) increment kore nanosecond speed e IDs serve kore.
5. Current range 80% consume hole background goroutine/worker asynchronously next range lease kore standby buffer e rakhe.

**Important edge cases:**
- **ID gaps on crash:** App server jodi `40,120` porjonto use kore crash kore, tahole `40,121` theke `50,000` porjonto IDs ar kokhono use hobe na. Distributed systems e gapless sequential IDs impossible at scale (only accounting/tax invoice numbers require gapless sequences, je-gulo separate serialized ledger process e handle hoy).
- **Dynamic step sizing:** Traffic spike e step choto hole DB QPS bere jabe; abar step khub boro hole crash e onek ID waste hobe. Production allocators last 15 minutes er consumption rate dekhe `step` dynamically 2x increase ba 0.5x decrease kore (bounded between e.g. `1,000` and `100,000`).

### 3.3 UUIDv4 vs UUIDv7 (RFC 9562) & ULID

Jokhon apni kono central database ba worker-ID coordinator maintain korte chan na, tokhon 128-bit self-generated identifiers use kora hoy.

**UUIDv4 (Random):**
Total 128 bits: 4 bits version (`0100`), 2 bits variant (`10`), ar baki **122 bits cryptographically secure random data**. Birthday paradox onujayi 50% collision probability peye jete lagbe approximately `2.71 × 10^18` IDs — mani apni jodi 1 billion IDs per second generate koren, tobuo 85 bochor lagbe ekta collision er 50% chance hote. Kintu UUIDv4 er fatal flaw holo zero time-ordering ar terrible B-Tree index locality.

**UUIDv7 (RFC 9562 — 2024+ Industry Standard):**
IETF RFC 9562 (May 2024) officially **UUIDv7** standardize koreche specifically database primary keys er jonno. Er 128-bit structure:

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                           unix_ts_ms (32 bits)                |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|   unix_ts_ms (16 bits)        |  ver (0111)   | rand_a (12b)  |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|var|                       rand_b (62 bits)                    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       rand_b (continued)                      |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

- **48-bit `unix_ts_ms`:** Big-endian unsigned Unix epoch milliseconds — year **10,889 AD** porjonto overflow hobe na.
- **4-bit `ver` (`0111`) + 2-bit `var` (`10`):** Standard RFC 9562 compliance, tai existing PostgreSQL `uuid` columns, ORMs, ar JSON validators kono migration charai accept kore.
- **12-bit `rand_a`:** Random ba **monotonic sub-millisecond counter** hishebe use kora jay (RFC 9562 Method 1 / Method 3). Counter use korle ek-i node e ek-i millisecond e up to `4,096` strictly ordered IDs generate hoy.
- **62-bit `rand_b`:** High-entropy randomness jate multiple nodes ek-i millisecond e ID generate korleo collide na kore.

Note: PostgreSQL 18 native `uuidv7()` built-in function niye asche; PostgreSQL 16/17 e lightweight PL/pgSQL function ba application-layer library diye generate kore native 16-byte `uuid` column e store kora best practice.

**ULID (Universally Unique Lexicographically Sortable Identifier):**
UUIDv7 standardize howar age ULID khub popular hoyechilo ar ekhono URL-friendly APIs e heavily used. ULID o 128-bit: **48-bit millisecond timestamp + 80-bit randomness**. Main parthokko encoding ar ergonomics e:

- **Crockford's Base32:** Standard UUID text representation 36 characters (`550e8400-e29b-41d4-a716-446655440000`), kintu ULID matro **26 characters** (`01J9X4K2M8N5P7Q3R6S9T2V4W8`) — no hyphens, URL-safe, case-insensitive, ar confusing letters (`I`, `L`, `O`, `U`) exclude kore.
- **Lexicographical sorting:** ASCII string order exact timestamp order match kore (same as canonical UUIDv7 string).
- **Database storage caveat:** PostgreSQL e native `uuid` type exactly 16 bytes ney, kintu ULID ke `TEXT`/`VARCHAR(26)` hishebe store korle 27 bytes (length header shoho) lagbe — index 68% boro hoye jay. ULID use korle DB layer e 16-byte `UUID` ba `BYTEA` te convert kore store kora uchit.

### 3.4 Twitter Snowflake & Bit-Packed 64-Bit IDs

128-bit UUIDv7 er main cost holo storage size: 16 bytes versus 8 bytes (`BIGINT`). Apnar table e jodi 5 billion rows ar 4 ta secondary index thake (je-gulo prottek-i primary key copy kore), tahole extra 8 bytes per key mane `5B × 5 indexes × 8 bytes = 200 GB` extra RAM/disk overhead!

Ei karonei ultra-high-scale systems (X/Twitter, Discord, Instagram, Sony) **64-bit bit-packed IDs** (Twitter Snowflake pattern) choose kore:

```text
+------+-------------------------------------------+------------+--------------+
| Sign |         Timestamp (ms since epoch)        |  Worker ID |   Sequence   |
| 1 b  |                  41 bits                  |   10 bits  |   12 bits    |
+------+-------------------------------------------+------------+--------------+
  0     00000101011001011011...                     00110 01011  000000000001
        (Custom Epoch: e.g. 2024-01-01)             (5b DC+5b W) (0 .. 4095)
```

Exact math ta dekhi:
- **Sign bit (1 bit):** Always `0`, jate signed 64-bit integers (`int64`, Postgres `BIGINT`) always positive thake ar sort order negative numbers diye ulte na jay.
- **Timestamp (41 bits):** `2^41 - 1 = 2,199,023,255,551 ms ≈ 69.73 years`. Custom epoch (jemon `2024-01-01T00:00:00Z`) use korle 2093 porjonto valid.
- **Worker ID (10 bits):** `2^10 = 1,024` distinct generator nodes. Often `5 bits datacenter ID (32 DCs) + 5 bits worker ID (32 workers/DC)` e split kora hoy.
- **Sequence (12 bits):** `2^12 = 4,096` IDs per millisecond per worker. That equals **4,096,000 IDs/sec per worker**, ar 1,024 workers mile theoretical **4.19 billion IDs/sec**.

**Sequence Rollover:** Ek-i worker jodi ek millisecond er moddhe 4,096 ta ID generate kore fele (`sequence == 0` after masking `& 0xFFF`), tahole generator busy-wait ba short sleep kore next millisecond porjonto wait kore.

**Worker ID Assignment at Scale:** Static config file e `WORKER_ID=7` deya Kubernetes autoscaling e break kore (pods dynamically spin up ar terminate hoy). Production e tin-ta proven pattern ache:
1. **ZooKeeper / etcd ephemeral lease:** Startup e worker `/snowflake/workers/0..1023` slot theke ekta ephemeral lease claim kore ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)). Pod crash korle lease expire hoy ar slot free hoye jay.
2. **Database / Redis slot registry with heartbeat:** Startup e pod Redis/DB theke ekta free worker ID lease kore TTL (e.g. 60s) diye, ar background heartbeat prottek 15s e TTL renew kore.
3. **Bit re-budgeting (Sonyflake / Instagram style):** Apnar jodi 1,024 er cheye beshi container thake, tahole timestamp precision 10ms kore 39 bits (174 years), sequence 8 bits (25,600 IDs/sec per node), ar **16 bits machine ID (65,536 nodes — directly private IPv4 er lower 16 bits)** use korte paren, jate external coordinator e lagbe na!

### 3.5 Index Locality, B-Tree Mechanics & Sortability

Keno UUIDv4 production databases e silently performance destroy kore? Er uttor ache storage engine er B-Tree architecture e ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) ar [Storage Engines: B-Tree vs LSM-Tree](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

PostgreSQL (8 KB pages) ar MySQL InnoDB (16 KB clustered pages) e B-Tree leaf pages key order e sorted thake:

- **With UUIDv4 (Random Inserts):** Prottek notun insert tree er ekdom random ekta leaf page e pore. Index size jokhon server RAM (buffer pool / shared buffers) cross kore (say 32 GB RAM e 60 GB index), tokhon prottek insert er jonno disk theke cold leaf page read korte hoy (**random read I/O**), modify korte hoy, ar tarpor dirty page flush korte hoy (**random write I/O**). Aro kharap: full page e insert porle B-Tree **page split** trigger kore — 50% rows notun page e move hoy, page fill factor ~90% theke 50%–69% e neme ashe (index bloat), ar PostgreSQL e checkpoint er por prottek first-touch page er jonno **Full Page Write (FPW)** WAL e likhte hoy, jar fole WAL volume 4x–10x bere jay.
- **With Snowflake / UUIDv7 / ULID (Sequential / K-Sorted Inserts):** Prottek notun ID age-r IDs er cheye boro howay inserts almost exclusively B-Tree er **rightmost leaf page** e jay. Active working set matro koyekta megabyte — 100% buffer pool e pinned thake! Page splits minimum hoy (sequential right-edge append fills pages to ~90%+), disk I/O dramatically kome jay, ar benchmarks e 50M–100M row tables e UUIDv7/BIGINT insert throughput UUIDv4 er cheye **3x to 7x faster** hoy.

**One crucial exception — Distributed Range-Partitioned Databases:**
Google Spanner, HBase, TiKV, ba CockroachDB er moto range-sharded distributed stores e pure monotonically increasing primary key ulto **write hotspot** toiri kore — sob notun writes ek-i rightmost range leader node e giye joma hoy, baki 99 ta node idle boshe thake! Ei systems e **hash-sharded indexes** ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) ba composite key `(shard_hash, uuidv7)` use korte hoy jate writes evenly distribute hoy kintu prottek partition er bhitore range scans ar locality thik thake.

### 3.6 Clock-Skew Handling & Monotonicity Guarantees

Time-based IDs (Snowflake, UUIDv7, ULID) er sobcheye dangerous failure mode holo **clock skew** ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Linux server e NTP (`ntpd` ba `chrony`) jokhon local hardware clock ke adjust kore, ba VM live migration er por wall clock (`CLOCK_REALTIME`) hothat 20ms ba 2 second pichone chole jete pare. Leap second insert holeo wall clock repeat hoy.

Snowflake generator jodi blindly `time.Now().UnixMilli()` read kore ar clock 15ms pichone jump kore, tahole generator purono timestamp + `sequence = 0` diye **exact duplicate IDs** emit korbe — silently corrupting database writes!

Production-grade clock-skew defense 4-ta layer e kaj kore:

1. **Monotonic Clock Anchoring:** Process startup e ekbar wall clock (`CLOCK_REALTIME`) read kore anchor korun, ar erpor runtime e OS monotonic clock (`CLOCK_MONOTONIC` — Go e `time.Since(start)`, Node.js e `process.hrtime.bigint()`) diye elapsed milliseconds add korun. OS monotonic clock NTP backward step e kokhono pichone jay na (strictly non-decreasing).
2. **Bounded Wait-and-Retry (Small Drift):** Jodi wall clock direct read koren (ba periodic re-sync koren) ar backward jump choto hoy (`drift ≤ 5ms`), tahole generator `lastTimestamp` cross kora porjonto short sleep/spin wait kore.
3. **Fail-Fast & Readiness Drain (Large Drift):** Backward jump jodi threshold cross kore (`drift > 5ms` or `> 50ms`), tahole kokhono blindly ID generate korben na! Error return korun, Prometheus metric increment korun (`snowflake_clock_rollback_total`), ar Kubernetes readiness probe fail kore din jate traffic onno healthy pods e route hoy.
4. **Infrastructure NTP Hygiene & Last-Timestamp Persistence:** Servers e `chrony` configure korun **slew mode** e (gradually clock frequency slow/speed up kore sync kore, sudden backward step mare na) ar cloud NTP leap-smear (AWS Time Sync Service `169.254.169.123` ba Google Public NTP) use korun. Extra safety er jonno Meituan Leaf-Snowflake er moto periodic `last_timestamp` local file/etcd e checkpoint kora jay jate pod restart er poreo stale wall clock detect hoy.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production-Grade Snowflake Generator in Go (with Monotonic Anchoring)

Nicher Go 1.22+ implementation e 64-bit Snowflake generator dekha jacche. Ekhane startup e wall clock ke Go er built-in monotonic clock er sathe anchor kora hoyeche (Go er `time.Time` struct e monotonic reading embedded thake), fole NTP backward step e runtime duplicate hobe na. Pasher defensive check ta extra safety dey jodi manual resync ba custom clock inject kora hoy.

```go
package idgen

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

const (
	// Custom epoch: 2024-01-01T00:00:00Z in Unix milliseconds
	CustomEpochMs int64 = 1704067200000

	workerIDBits  uint8 = 10
	sequenceBits  uint8 = 12
	maxWorkerID   int64 = (1 << workerIDBits) - 1 // 1023
	maxSequence   int64 = (1 << sequenceBits) - 1 // 4095
	workerIDShift uint8 = sequenceBits            // 12
	timeShift     uint8 = workerIDBits + sequenceBits // 22

	// Maximum acceptable backward clock drift before failing fast
	maxBackwardDriftMs int64 = 5
)

var (
	ErrInvalidWorkerID = errors.New("worker ID must be between 0 and 1023")
	ErrClockMovedBack  = errors.New("system clock moved backwards beyond tolerance")
)

type SnowflakeGenerator struct {
	mu           sync.Mutex
	workerID     int64
	anchorWallMs int64     // Wall clock captured once at startup
	anchorMono   time.Time // Carries Go's monotonic clock reading
	lastTsMs     int64
	sequence     int64
}

func NewSnowflakeGenerator(workerID int64) (*SnowflakeGenerator, error) {
	if workerID < 0 || workerID > maxWorkerID {
		return nil, fmt.Errorf("%w: got %d", ErrInvalidWorkerID, workerID)
	}
	now := time.Now()
	return &SnowflakeGenerator{
		workerID:     workerID,
		anchorWallMs: now.UnixMilli(),
		anchorMono:   now,
		lastTsMs:     -1,
	}, nil
}

// currentMs derives timestamps from startup wall clock + monotonic elapsed time
// so NTP backward steps cannot cause clock rollbacks during process lifetime.
func (g *SnowflakeGenerator) currentMs() int64 {
	return g.anchorWallMs + time.Since(g.anchorMono).Milliseconds()
}

func (g *SnowflakeGenerator) NextID() (int64, error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	now := g.currentMs()

	if now < g.lastTsMs {
		drift := g.lastTsMs - now
		if drift > maxBackwardDriftMs {
			return 0, fmt.Errorf("%w: drift=%dms", ErrClockMovedBack, drift)
		}
		// Bounded wait for tiny clock anomalies
		time.Sleep(time.Duration(drift) * time.Millisecond)
		now = g.currentMs()
		if now < g.lastTsMs {
			return 0, fmt.Errorf("%w: still behind after wait", ErrClockMovedBack)
		}
	}

	if now == g.lastTsMs {
		g.sequence = (g.sequence + 1) & maxSequence
		if g.sequence == 0 {
			// Sequence exhausted (4096 IDs in this ms); wait for next millisecond
			for now <= g.lastTsMs {
				time.Sleep(100 * time.Microsecond)
				now = g.currentMs()
			}
		}
	} else {
		g.sequence = 0
	}

	g.lastTsMs = now
	elapsed := now - CustomEpochMs
	id := (elapsed << timeShift) | (g.workerID << workerIDShift) | g.sequence
	return id, nil
}
```

**Banglish Walkthrough:** Ei code e `anchorWallMs + time.Since(anchorMono).Milliseconds()` pattern ta khub critical — Go er `time.Since` internally `CLOCK_MONOTONIC` use kore, tai runtime e NTP server clock 100ms pichone tanleo `currentMs()` kokhono ulto dike jabe na. Ar ek millisecond e 4,096 ta ID cross korle `sequence == 0` branch ta 100-microsecond sleep loop e next millisecond porjonto safely wait kore.

### 4.2 PostgreSQL 16 Segment Range Allocator & RFC 9562 UUIDv7 Function

Ekhane duita production PostgreSQL 16 pattern deya holo: prothom ta **Segment Range Allocator** (Leaf-Segment style atomic batch lease), ar ditiyo ta native 16-byte `uuid` column er jonno RFC 9562 compliant **UUIDv7** generator function (PostgreSQL 16/17 er jonno; PostgreSQL 18 e built-in `uuidv7()` direct use kora jabe).

```sql
-- 1. Segment / Range Allocation Table (Leaf-Segment Pattern)
CREATE TABLE id_segments (
    biz_tag     TEXT PRIMARY KEY,
    max_id      BIGINT NOT NULL DEFAULT 0,
    step        INTEGER NOT NULL DEFAULT 10000 CHECK (step > 0 AND step <= 1000000),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO id_segments (biz_tag, max_id, step)
VALUES ('order_id', 100000, 10000)
ON CONFLICT (biz_tag) DO NOTHING;

-- Atomic range lease: row-level lock applies only to the requested biz_tag
CREATE OR REPLACE FUNCTION allocate_id_range(p_biz_tag TEXT)
RETURNS TABLE (range_start BIGINT, range_end BIGINT)
LANGUAGE plpgsql
AS $$
DECLARE
    v_new_max BIGINT;
    v_step    INTEGER;
BEGIN
    UPDATE id_segments
    SET    max_id     = max_id + step,
           updated_at = now()
    WHERE  biz_tag    = p_biz_tag
    RETURNING max_id, step INTO v_new_max, v_step;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown biz_tag: %', p_biz_tag;
    END IF;

    range_start := v_new_max - v_step + 1;
    range_end   := v_new_max;
    RETURN NEXT;
END;
$$;

-- 2. RFC 9562 UUIDv7 Generator for PostgreSQL 16 (requires pgcrypto)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION generate_uuidv7()
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
    v_ts_ms   BIGINT;
    v_bytes   BYTEA;
BEGIN
    -- 48-bit Unix timestamp in milliseconds
    v_ts_ms := FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;
    -- Start with 16 cryptographically random bytes
    v_bytes := gen_random_bytes(16);

    -- Overwrite first 6 bytes with big-endian 48-bit timestamp
    v_bytes := set_byte(v_bytes, 0, ((v_ts_ms >> 40) & 255)::INT);
    v_bytes := set_byte(v_bytes, 1, ((v_ts_ms >> 32) & 255)::INT);
    v_bytes := set_byte(v_bytes, 2, ((v_ts_ms >> 24) & 255)::INT);
    v_bytes := set_byte(v_bytes, 3, ((v_ts_ms >> 16) & 255)::INT);
    v_bytes := set_byte(v_bytes, 4, ((v_ts_ms >> 8)  & 255)::INT);
    v_bytes := set_byte(v_bytes, 5, (v_ts_ms         & 255)::INT);

    -- Set version nibble to 0111 (7) in byte 6
    v_bytes := set_byte(v_bytes, 6, (get_byte(v_bytes, 6) & 15) | 112);
    -- Set RFC 9562 variant bits to 10xx in byte 8
    v_bytes := set_byte(v_bytes, 8, (get_byte(v_bytes, 8) & 63) | 128);

    RETURN encode(v_bytes, 'hex')::UUID;
END;
$$;

-- Example table using time-sortable 16-byte UUIDv7 primary key
CREATE TABLE orders (
    id          UUID PRIMARY KEY DEFAULT generate_uuidv7(),
    customer_id BIGINT NOT NULL,
    total_cents BIGINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Banglish Walkthrough:** `allocate_id_range('order_id')` ekta single atomic `UPDATE ... RETURNING` execute kore — kono separate `SELECT FOR UPDATE` round-trip lage na, ar alada `biz_tag` (jemon `payment_id` vs `order_id`) ek-i shomoye lock contention charai allocate korte pare. Ditiyo function `generate_uuidv7()` e `clock_timestamp()` use kora hoyeche (not `now()`, karon `now()` pura transaction jure fixed thake), tai ekta batch insert transaction er bhitoreo timestamps forward move kore.

### 4.3 Monotonic RFC 9562 UUIDv7 Generator in TypeScript (Node.js 20+)

Application layer e zero-coordination time-sortable IDs generate korar jonno nicher TypeScript class ta RFC 9562 Method 1 follow kore: ek-i millisecond e multiple IDs generate korle 12-bit `rand_a` counter monotonically increment kore, ar wall-clock backward jump korle `lastMs` hold kore monotonicity preserve kore.

```ts
import { webcrypto } from 'node:crypto';

const MAX_COUNTER_12BIT = 0x0fff; // 4095 monotonic slots per millisecond
const HEX_LUT: string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0'),
);

export class MonotonicUuidV7Generator {
  private lastMs = 0;
  private counter = 0;

  public next(): string {
    const bytes = new Uint8Array(16);
    webcrypto.getRandomValues(bytes);

    let nowMs = Date.now();

    if (nowMs <= this.lastMs) {
      // Same millisecond or backward clock drift: increment 12-bit monotonic counter
      this.counter += 1;
      if (this.counter > MAX_COUNTER_12BIT) {
        // Overflow: logically advance timestamp by 1ms to preserve strict ordering
        this.lastMs += 1;
        this.counter = 0;
      }
      nowMs = this.lastMs;
    } else {
      this.lastMs = nowMs;
      // Seed counter from random bits (clear top bit so 2048+ increments remain)
      this.counter = ((bytes[6] & 0x07) << 8) | bytes[7];
    }

    // Write 48-bit big-endian Unix timestamp (ms) into bytes 0..5
    bytes[0] = Math.floor(nowMs / 2 ** 40) & 0xff;
    bytes[1] = Math.floor(nowMs / 2 ** 32) & 0xff;
    bytes[2] = (nowMs >>> 24) & 0xff;
    bytes[3] = (nowMs >>> 16) & 0xff;
    bytes[4] = (nowMs >>> 8) & 0xff;
    bytes[5] = nowMs & 0xff;

    // Version 7 (0111) + top 4 bits of 12-bit counter in byte 6; lower 8 bits in byte 7
    bytes[6] = 0x70 | ((this.counter >>> 8) & 0x0f);
    bytes[7] = this.counter & 0xff;

    // Variant 10xx in byte 8; remaining 62 bits are CSPRNG random
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    return this.formatUuid(bytes);
  }

  private formatUuid(b: Uint8Array): string {
    return (
      HEX_LUT[b[0]] + HEX_LUT[b[1]] + HEX_LUT[b[2]] + HEX_LUT[b[3]] + '-' +
      HEX_LUT[b[4]] + HEX_LUT[b[5]] + '-' +
      HEX_LUT[b[6]] + HEX_LUT[b[7]] + '-' +
      HEX_LUT[b[8]] + HEX_LUT[b[9]] + '-' +
      HEX_LUT[b[10]] + HEX_LUT[b[11]] + HEX_LUT[b[12]] + HEX_LUT[b[13]] +
      HEX_LUT[b[14]] + HEX_LUT[b[15]]
    );
  }
}
```

**Banglish Walkthrough:** Ei generator ta ek-i millisecond e multiple `next()` calls ele `counter` increment kore — fole single Node.js process er bhitore 100% strictly increasing UUIDv7 pawa jay. Notun millisecond shuru hole random seed er top bit (`0x07`) clear kore rakha hoyeche jate random seed ta max value er kache na pore ar burst traffic e immediately overflow na hoy. Lookup table `HEX_LUT` use koray string allocation khub fast hoy (~1M+ UUIDv7/sec single core e).

## 5. System Designer's Trade-offs

Distributed ID strategy choose kora mane storage footprint, operational complexity, coordination overhead, ar security er moddhe conscious trade-off kora.

| Strategy | Size | Coordination | Time-Sortable | B-Tree Locality | Throughput / Node | Clock Dependency |
|---|---|---|---|---|---|---|
| DB Auto-Increment (`BIGSERIAL`) | 64-bit (8 B) | Every write (single DB) | Strict (single node) | Excellent | ~50k/sec (DB bound) | None |
| Segment / Range Allocator | 64-bit (8 B) | Once per batch (e.g. 10k) | Approximate (per node) | Very Good | 10M+/sec (in-RAM) | None |
| UUIDv4 | 128-bit (16 B) | Zero | No | Poor (page splits) | ~1M+/sec | None |
| UUIDv7 (RFC 9562) | 128-bit (16 B) | Zero | Yes (ms + sub-ms) | Excellent | ~1M+/sec | Low (monotonic guard) |
| ULID | 128-bit (26 char / 16 B) | Zero | Yes (ms + sub-ms) | Excellent (if 16 B binary) | ~1M+/sec | Low (monotonic guard) |
| Twitter Snowflake | 64-bit (8 B) | Startup / Worker lease | Yes (ms + 12-bit seq) | Excellent | 4.09M/sec (per worker) | High (NTP / monotonic) |

### When to use

- **UUIDv7:** 2025+ er **default choice** for 90% microservices, Postgres/MySQL tables, event-driven systems, ar multi-region apps jekhane zero coordination ar native `uuid` support dorkar.
- **Twitter Snowflake (or Sonyflake):** Ultra-high-scale systems (billions of rows, multiple secondary indexes, tight memory budget) jekhane 8-byte `BIGINT` storage savings ar high-frequency cursor pagination critical (chat feeds, social timelines, ad click streams).
- **Segment / Range Allocator:** Jokhon apnar compact, human-readable numeric IDs (like order numbers or ticket numbers) dorkar, zero clock-skew risk chan, ar centralized DB lease infrastructure already ache.
- **ULID:** Public-facing APIs, URLs, ar log correlation IDs jekhane compact 26-char URL-safe Base32 string ar case-insensitivity dorkar (jemon Stripe-style prefixed IDs: `ord_01J9X4K2M8N5P7Q3R6S9T2V4W8`).

### When NOT to use

- **UUIDv4 use korben na** high-write relational B-Tree primary keys e (especially InnoDB clustered indexes) jokhon table 10M+ rows cross korbe.
- **Snowflake use korben na** small/medium teams e jekhane etcd/ZooKeeper worker-ID leasing infrastructure maintain kora needless operational complexity add kore, ba client-side/offline ID generation lagbe.
- **Sequential Auto-Increment / Range IDs expose korben na** public REST API URLs e (`/api/v1/users/42`) jekhane business growth volume hide kora ar IDOR enumeration prevent kora important.
- **Time-ordered IDs (UUIDv7 / Snowflake) blindly use korben na** security tokens, password reset links, ba session IDs hishebe — embedded timestamp predictable entropy komiye dey; security tokens er jonno always 128–256 bit CSPRNG (UUIDv4 ba `crypto.randomBytes(32)`) use korun.

### Pros & Cons Summary

- **Pros of Time-Ordered Distributed IDs (UUIDv7 / Snowflake):** High B-Tree buffer pool hit ratio, minimal WAL write amplification, built-in rough creation timestamp, seamless cursor pagination (`WHERE id < cursor`), ar horizontal write scalability.
- **Cons of Time-Ordered Distributed IDs:** Creation timestamp leak kore (attacker dekhte pare record kokhon create hoyeche), clock skew carefully handle korte hoy, ar range-partitioned distributed databases (Spanner/HBase) e rightmost-shard hotspotting korte pare.

### Alternatives

- **NanoID:** Compact URL-safe random string (default 21 chars, ~126 bits entropy) — great for short opaque public slugs, kintu non-sortable (UUIDv4 er moto B-Tree penalty ache).
- **KSUID (Segment):** 160-bit (20 bytes) — 32-bit second-precision timestamp + 128-bit randomness, 27-char Base62. Higher collision resistance, kintu non-standard size (Postgres native `uuid` e fit hoy na).
- **MongoDB ObjectId:** 96-bit (12 bytes) — 4-byte second timestamp + 5-byte random process value + 3-byte counter. Great inside MongoDB, kintu second-level granularity rough sorting dey.
- **CockroachDB `unique_rowid()`:** 64-bit ID combining timestamp + node ID, designed specifically for distributed SQL without central coordination (though CockroachDB recommends `gen_random_uuid()` to avoid range hotspots).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: JavaScript 53-Bit Integer Truncation on 64-Bit Snowflake IDs

- **Symptom:** Backend Snowflake ID `1842938471928374273` return kore, kintu browser frontend API call korar shomoy `1842938471928374300` pathay — `404 Not Found` ba wrong record update hoye jay.
- **Root cause:** JavaScript `Number` (IEEE-754 double precision) er safe integer limit `2^53 - 1` (`9,007,199,254,740,991`). 64-bit Snowflake IDs ei limit easily cross kore, fole `JSON.parse()` silently lower bits round kore fele.
- **Fix:** REST/GraphQL JSON payloads e sob 64-bit IDs always **string** hishebe serialize korun (Go e `json:"id,string"`, TypeScript e `string` or `BigInt` internally). Twitter ar Discord API duitai `id_str` ba string-encoded IDs pathay.

### Pitfall 2: UUIDv4 Primary Key Causing Sudden Write Cliff at 50M+ Rows

- **Symptom:** Service prothom 6 mash smooth cholo, kintu table 50M–100M rows cross korar sathe sathe p99 insert latency 4ms theke 120ms e jump kore, disk write IOPS 6x bare, ar replication lag spike kore ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Root cause:** Primary key B-Tree index server RAM (buffer pool) cross kore geche. UUIDv4 er random distribution er karone prottek insert cold disk page touch kore, massive page splits ar PostgreSQL Full Page Writes trigger kore.
- **Fix:** New tables e UUIDv7 (16-byte `uuid`) ba 64-bit Snowflake `BIGINT` use korun. Existing UUIDv4 tables er jonno new writes e UUIDv7 generate korun — UUIDv4 ar UUIDv7 duitai valid 128-bit `uuid`, tai **zero schema migration** e notun rows rightmost B-Tree leaf pages e append howa shuru korbe!

### Pitfall 3: NTP Backward Clock Jump Emitting Duplicate Snowflake IDs

- **Symptom:** VM host migration ba NTP sync er por database e sporadic `duplicate key value violates unique constraint` errors dekha jay, ba ID generator pods crash loop e pore.
- **Root cause:** Wall clock (`CLOCK_REALTIME`) backward step kore purono millisecond e fire geche, ar naive Snowflake implementation `sequence = 0` reset kore already-issued ID abar generate koreche.
- **Fix:** Startup wall clock ke OS monotonic clock (`CLOCK_MONOTONIC`) er sathe anchor korun, host e `chrony` slew-only mode + cloud leap-smearing NTP enable korun, small drift (`≤ 5ms`) e bounded wait korun, ar large drift e fail-fast kore pod unready mark korun.

### Pitfall 4: Worker ID Collision in Kubernetes Autoscaling

- **Symptom:** Horizontal Pod Autoscaler (HPA) 5 ta notun pod spin up korar por duita pod exact identical Snowflake IDs produce kore, causing silent cache overwrites ar DB unique constraint failures.
- **Root cause:** Worker ID pod hostname hash (`hash(podName) % 1024`) ba static StatefulSet ordinal misuse theke compute kora hoyechilo — birthday paradox onujayi matro 38 pods ei 10-bit space e collision probability 50% cross kore!
- **Fix:** Never hash into a small 10-bit worker ID space. Use **etcd/ZooKeeper ephemeral leases**, Redis atomic slot leasing with heartbeat TTL, or Kubernetes `StatefulSet` strictly capped at `≤ 1024` replicas with explicit ordinal parsing.

### Pitfall 5: Public Sequential ID Enumeration & Security Token Misuse

- **Symptom:** Competitors daily order count accurately track kore felche (`/orders/10001`, `/orders/10002`), othoba attacker time-ordered UUIDv7 use kora password reset link guess korar try korche.
- **Root cause:** Monotonic internal IDs directly public API te expose kora hoyeche, ba predictable-timestamp UUIDv7 ke cryptographic secret hishebe use kora hoyeche.
- **Fix:** External APIs e opaque prefixed IDs (UUIDv7/ULID with strict object-level authorization checks) use korun jate business volume hide thake; ar password reset, session, ba API secret tokens er jonno **never** UUIDv7/Snowflake — always 256-bit CSPRNG random tokens use korun.

### 1-Minute Cheat Sheet

- **Default 2025+ choice:** Use **UUIDv7 (RFC 9562)** — zero coordination, 16-byte native DB `uuid`, time-sortable, excellent B-Tree locality, works offline and multi-region.
- **Need 8-byte `BIGINT` at extreme scale:** Use **Twitter Snowflake** (1b sign + 41b ms timestamp + 10b worker ID + 12b sequence = 4.09M IDs/sec per worker) or **Sonyflake** (16-bit IP-based worker ID).
- **Need numeric IDs with zero clock-skew risk:** Use **Segment / Range Allocation** (atomic DB batch lease + RAM double-buffering at 80% threshold).
- **Avoid UUIDv4 for B-Tree primary keys:** Random inserts cause page splits, 50%–69% page fill, buffer pool thrashing, and 4x–10x WAL bloat once index size exceeds RAM.
- **Zero-migration UUIDv4 fix:** Switch application generator from UUIDv4 to UUIDv7 on the same `uuid` column — new inserts immediately get right-edge B-Tree locality.
- **Watch distributed range-sharded DBs:** Spanner, HBase, and CockroachDB suffer rightmost-tablet write hotspots with strictly monotonic keys; pair with hash-sharded indexes or tenant-prefixed composite keys.
- **Defend against clock skew:** Anchor elapsed time to `CLOCK_MONOTONIC`, run `chrony` in slew mode, bounded-wait for tiny drift (`≤ 5ms`), and fail-fast on large backward jumps.
- **Serialize 64-bit IDs as JSON strings:** JavaScript `Number` loses precision above `2^53 - 1`; always transmit Snowflake `BIGINT` IDs as strings in JSON APIs.
- **Never hash pod names into 10-bit Worker IDs:** Birthday paradox causes collisions at ~38 pods; lease worker IDs via etcd, ZooKeeper, or Redis TTL slots.
- **Never use UUIDv7/Snowflake as security tokens:** Embedded timestamps reduce unpredictability; always use CSPRNG random bytes for secrets, sessions, and reset tokens.
