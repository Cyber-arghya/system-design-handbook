---
title: "Design Ticket Booking & Flash Sales (Ticketmaster)"
description: "Design a high-concurrency ticket booking and flash-sale platform handling extreme seat contention, TTL holds, virtual waiting rooms, and bot mitigation."
---

# Design Ticket Booking & Flash Sales (Ticketmaster)

> Ekta mega-concert er 50,000 seat er jonno jokhon eksathe 2 million user checkout button e click kore, tokhon system kemne zero double-booking ar zero crash chara ticket sell korbe — ei module e shetai step-by-step shikhen.

**Prerequisites:** [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation) · [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive) · [Rate Limiting](/track-03-api-design/06-rate-limiting) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)

## 1. Core Intuition & Problem Statement

### Real-World Problem & Analogy

Normal e-commerce ar flash-sale ticket booking er moddhe ekta massive difference ache. Normal e-commerce e 100 ta laptop thakle je keu cart e add korte pare, kintu concert ba stadium ticket e protita seat unique (Row A, Seat 12) ar supply strictly fixed (20,000–80,000 seats). Jokhon Taylor Swift ba FIFA World Cup er sale khule, tokhon **thundering herd** problem hoy: 10:00:00 AM e 2 million user ek second e same 50,000 seat er dike doure ashe.

Eta ke ekta **movie theater counter analogy** diye bhaben: jodi 1,000 jon manush eksathe ekta counter e dhuke shobai ekta seat e haat dey, tahole maramari lege jabe ar counter bhenge jabe. Tar cheye bhalo holo:
1. Baire ekta **security gate & queue** thakbe (Virtual Waiting Room + Bot Protection), jekhan theke per second limited manush bhitore dhukbe.
2. Bhitore dhuke keu seat select korle shei seat 10 minute er jonno tar name **temporarily lock** hobe (TTL Hold), jate she shanti moto card diye pay korte pare.
3. Payment na korle 10 minute por seat abar automatic public pool e fire jabe.

Ei mechanism na thakle ki break kore?
- **Double-booking:** Dui jon user eksathe same seat er payment complete kore felbe, jar fole stadium e giye jhogra hobe ar legal/refund nightmare toiri hobe.
- **Database meltdown:** 2M concurrent `UPDATE seats SET status = 'LOCKED'` query directly PostgreSQL e gele lock contention ar connection pool exhaustion e database 2 second ei down hoye jabe.
- **Scalper bots:** Automated script 50ms e shob best seat hold kore nibe, ar real fan ra kichu pabe na.

### Functional Requirements

1. **Event & Venue Discovery:** User ra upcoming events, venue seat map (available vs reserved vs sold), ar dynamic pricing dekhte parbe.
2. **Virtual Waiting Room (Queue):** High-demand sale khular age user ra waiting room e join korbe, ar fair FIFO/randomized token peye batch e booking page e enter korbe.
3. **Seat Selection & TTL Hold:** User 1–6 ta seat select kore 10-minute (600s) temporary reservation hold pete parbe.
4. **Checkout & Payment:** Hold expire howar age user payment complete korle seat permanently `SOLD` hobe ar e-ticket (QR code) generate hobe.
5. **Auto-Release on Expiry/Cancel:** User checkout cancel korle ba 10-minute TTL par hoye gele seat abar `AVAILABLE` state e fire ashte hobe.

### Non-Functional Requirements

- **Strict Consistency (Zero Double-Booking):** Inventory state transitions (`AVAILABLE` -> `HELD` -> `SOLD`) must be strongly consistent and atomic. Eventual consistency ekhane cholbe na.
- **High Availability & Graceful Degradation:** Peak flash-sale spike e waiting room ar seat-map browsing 99.99% available thakte hobe; core DB overload holeo system crash korbe na, borong queue rate slow korbe.
- **Low Latency:** Seat-map read `< 100ms` (p99), seat lock attempt `< 200ms` (p99).
- **Fairness & Bot Resistance:** Automated scalper bots block korte hobe ar real user der deterministic queue position dite hobe.

### Out of Scope

- Payment gateway internals (card network, 3DS, ledger settlement — eta [Payment System](/track-15-case-studies/10-payment-system) module e cover kora hoyeche).
- Secondary ticket resale marketplace ar dynamic surge pricing ML model.
- Event organizer onboarding portal ar venue 3D seat-map authoring tool.

### Back-of-the-Envelope Capacity Estimation

Dhori amra ekta global platform design korchi jekhane mega-event (e.g., 50,000-seat stadium concert) host hoy:

- **Peak Concurrent Users (Waiting Room):** 2,000,000 users ekta single mega-event er jonno 10:00 AM e join kore.
- **Admitted Active Shoppers:** Virtual waiting room protita second e `2,000` user ke booking flow te admit kore (100% seat sell hote ~25–60 seconds lage, kintu browse/checkout milay 10–15 minute dhore active traffic thake ~100,000 users).
- **Seat-Map Read QPS:** Protita active user average proti 5 second e seat map refresh/poll kore:
  - `100,000 users / 5s = 20,000 QPS` (peak e cache-hit chara DB bachte parbe na; CDN/Redis e serve korte hobe).
- **Seat Lock Write QPS:** Dhori peak e 50,000 user prothom 10 second e seat lock try kore:
  - `50,000 / 10s = 5,000 write QPS` (ei 5,000 QPS jodi same hot seats e lock mare, tahole extreme row-level contention hobe).
- **Storage Estimation (Seat Inventory):**
  - Ekta mega-event e `50,000` seats. Per seat row size ~250 bytes (seat_id, event_id, section, row, number, status, version, price_cents, hold_token, expires_at).
  - `50,000 * 250 bytes = 12.5 MB` per event!
  - Bochore 10,000 events thakle total active seat inventory: `10,000 * 12.5 MB = 125 GB` (PostgreSQL e easily sharded/partitioned hoye fit hoy, ar hot event er 12.5 MB purotai Redis RAM e rakha jay!).
- **Queue Token Memory (Redis):**
  - `2,000,000` waiting users * `100 bytes` per queue entry = `200 MB` RAM. Easily single Redis cluster e fit hoy.

## 2. Architecture & Visual Diagram

High-level architecture ta 4 ta clear layer e bhag kora: **Edge & Bot Defense**, **Virtual Waiting Room**, **Hot Inventory & Locking Tier**, ar **Transactional Core & Async Workers**.

```mermaid
flowchart TB
    Client["Client Browser / Mobile App"]
    Edge["CDN & WAF / Bot Defense (Cloudflare)"]
    APIGW["API Gateway & Rate Limiter"]
    WaitRoom["Virtual Waiting Room Service"]
    QueueRedis["Redis Cluster (Queue ZSET + Tokens)"]
    BookingSvc["Booking & Inventory Service"]
    HotRedis["Redis Cluster (Seat Cache & Distributed Locks)"]
    SeatDB["PostgreSQL (Sharded by event_id)"]
    PaymentSvc["Payment Service (Stripe/Adyen)"]
    Kafka["Kafka Event Bus"]
    ExpiryWorker["TTL Expiry & Reconciliation Worker"]

    Client -->|"1. Static & Challenge"| Edge
    Edge -->|"2. Verified Requests"| APIGW
    APIGW -->|"3. Join / Poll Queue"| WaitRoom
    WaitRoom <-->|"ZADD / ZPOPMIN"| QueueRedis
    APIGW -->|"4. Valid Admission JWT"| BookingSvc
    BookingSvc <-->|"Seat Map Read & Hold TTL"| HotRedis
    BookingSvc <-->|"ACID Booking & Version Check"| SeatDB
    BookingSvc -->|"5. Create Payment Intent"| PaymentSvc
    BookingSvc -->|"6. Publish Hold/Sold Events"| Kafka
    Kafka --> ExpiryWorker
    ExpiryWorker -->|"Release Expired Holds"| SeatDB
    ExpiryWorker -->|"Invalidate Cache"| HotRedis
```

### Primary Request Flow: Queue to Confirmed Ticket

Nicher `sequenceDiagram` e ekjon user er complete journey dekhano hoyeche — waiting room e dhuka theke shuru kore seat hold, payment, ar final confirmation porjonto.

```mermaid
sequenceDiagram
    participant U as User Client
    participant E as Edge WAF and Bot Filter
    participant W as Waiting Room Service
    participant B as Booking Service
    participant R as Redis Inventory Cache
    participant D as PostgreSQL Seat DB
    participant P as Payment Gateway

    U->>E: GET /events/evt-1/queue/join
    E->>E: Verify Turnstile and Device Fingerprint
    E->>W: Forward verified request
    W->>W: Assign sequence score in Redis ZSET
    W-->>U: Return queue_token and poll_after 3s

    loop Every 3 seconds until admitted
        U->>W: GET /events/evt-1/queue/status
        W-->>U: Position 120 then Admitted with admission_jwt
    end

    U->>B: GET /events/evt-1/seats (with admission_jwt)
    B->>R: HGETALL event:evt-1:seats
    R-->>B: Return cached seat availability
    B-->>U: Render interactive seat map

    U->>B: POST /holds (seat_ids, idempotency_key)
    B->>R: Lua script atomic check and SET NX EX 600
    R-->>B: Hold acquired in Redis
    B->>D: BEGIN UPDATE seats SET status HELD, hold_id, expires_at WHERE status AVAILABLE
    D-->>B: Commit 1 row updated
    B-->>U: 201 Created (hold_id, expires_at)

    U->>B: POST /orders/confirm (hold_id, payment_method)
    B->>P: Charge card with idempotency_key
    P-->>B: Payment Succeeded
    B->>D: UPDATE seats SET status SOLD WHERE hold_id matches and status HELD
    D-->>B: Commit 1 row updated
    B->>R: HSET seat SOLD and DEL hold key
    B-->>U: 200 OK (ticket_id, QR code)
```

**Diagram Walkthrough:**
Prothome Edge WAF bot traffic filter kore real user der Virtual Waiting Room e pathay. Waiting Room `admission_jwt` chara Booking Service kono request accept kore na — eta backend ke sudden traffic spike theke bachay. Once admitted, user Redis theke fast seat map dekhe. Seat lock korar somoy prothome Redis e atomic Lua script fast-fail kore (jodi seat already held thake DB te hit e jabe na), tarpor PostgreSQL e ACID transaction diye authoritative `HELD` state ar `expires_at` persist kore. Payment success hole `HELD` theke `SOLD` e transition hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Bot Protection & Edge Filtering

Flash sale e 60–80% initial traffic ashe scalper bots theke. Egulo ke application server e ashar agei Edge layer e block kora mandatory:

1. **Pre-Sale Proof-of-Work & CAPTCHA Challenges:** Sale khular 10 minute age user waiting room e join korar somoy invisible challenge (e.g., Cloudflare Turnstile, TLS fingerprint / JA3 hash check) run hoy. Suspected headless browser (Puppeteer/Playwright anomalies) ke interactive challenge dewa hoy.
2. **Account-Level & Device Rate Limiting:** Sudhu IP-based rate limiting kaaj kore na karon bots residential proxy pool use kore, ar college dorm/office er real users same NAT IP share kore. Tai **User ID + Device Fingerprint + IP** combination e token-bucket [Rate Limiting](/track-03-api-design/06-rate-limiting) apply kora hoy (e.g., max 1 active queue session per verified phone/account).
3. **API Request Signing & Behavioral Telemetry:** Seat lock endpoint `POST /holds` e client-side telemetry token ar short-lived PoW header check kora hoy jate direct `curl` script 50ms e seat grab korte na pare.

### 3.2 Virtual Waiting Room (Load Leveling)

2 million user ke ekbare booking page e dhukale seat map ar DB duitai crash korbe. Virtual Waiting Room hocche ekta **shock absorber** ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)):

1. **Randomized Pre-Queue + FIFO Active Queue:** Sale khular age (e.g., 9:50–10:00 AM) jara join kore, tader sobai ke 10:00 AM e cryptographically random rank dewa hoy. Eta bots der `10:00:00.001` millisecond e join kore first howar advantage noshto kore. 10:00 AM er pore jara ashe tara strict FIFO order e pechone add hoy.
2. **Redis Sorted Set (`ZSET`) Implementation:** Protita event er jonno ekta Redis `ZSET` (`queue:evt-1`) thake jekhane `member = user_id` ar `score = timestamp_or_random_rank`.
3. **Drip-Feed Admission Controller:** Ekta background controller proti second e Booking Service er health (CPU, DB connection pool, p99 latency) dekhe decide kore kotojon ke admit korbe (e.g., `2,000 users/sec`). `ZPOPMIN` diye 2,000 jon ke ber kore tader jonno short-lived, HMAC/EdDSA signed `admission_jwt` (valid for 15 minutes, bound to `user_id` + `event_id`) issue kora hoy.
4. **Client Polling vs SSE:** 2 million concurrent WebSocket connection maintain kora expensive; tai waiting room e client `Jittered Polling` (every `3s + random(0..1000ms)`) kore, ba static CDN-cached status bucket (`current_serving_rank`) check kore. Static CDN bucket check korle origin server e QPS 99% kome jay!

### 3.3 Seat Inventory Contention & Locking Strategies

Jokhon 5,000 jon admitted user ekta popular section (e.g., Front Row) er same seat e click kore, tokhon inventory contention handle korar jonno amra **two-tier defense** use kori:

#### Tier 1: Redis Atomic Fast-Fail (Distributed Pre-Lock)
DB te 5,000 ta competing `UPDATE` query pathanor kono dorkar nei. Protita seat er jonno Redis e ekta key thake `seat_lock:{event_id}:{seat_id}`:
- Booking Service ekta atomic **Lua script** run kore Redis e: check kore sob requested `seat_id` free kina; jodi ektao locked thake tahole `0` return kore (`409 Conflict` within 5ms). Jodi shob free hoy, tahole `SET key hold_id EX 600` kore dey.
- Ete 99% conflicting requests DB porjonto pouchay e na!

#### Tier 2: PostgreSQL Authoritative Locking (Optimistic vs Pessimistic)
Redis volatile (restart ba eviction e lock harate pare), tai **source of truth** hocche PostgreSQL. Ekhane locking er duita main approach ache:

1. **Pessimistic Locking (`SELECT ... FOR UPDATE SKIP LOCKED` or `NOWAIT`):**
   - Transaction er shuru te DB row lock kore ney: `SELECT id, status FROM seats WHERE event_id = $1 AND id = ANY($2) FOR UPDATE NOWAIT`.
   - `NOWAIT` use kora khub important: jodi arekta transaction already row ta lock kore thake, tahole wait kore connection pool jam korar cheye immediately error throw kore `409 Conflict` return kore dey.
   - **When it shines:** High-contention hot seats jekhane retry korle latency ar DB load bere jay.

2. **Optimistic Locking (Version Column / Compare-And-Swap):**
   - Lock na niye read kore (`version = 4`), tarpor update kore:
     `UPDATE seats SET status = 'HELD', version = version + 1 WHERE id = $1 AND status = 'AVAILABLE' AND version = 4`.
   - Jodi `rowCount === 0` hoy, mane onno keu age update kore felche -> `409 Conflict`.
   - **When it shines:** Normal load ba multi-step reads jekhane contention kom. Flash sale e puro SQL transaction ekta single atomic conditional `UPDATE ... WHERE status = 'AVAILABLE'` diye korle pessimistic lock er moto extra round-trip lage na ar deadlock o hoy na!

Details on MVCC and row locks are covered in [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking).

### 3.4 Reservations with TTL Holds & Expiry

Ekjon user seat select korar por card details dite 3–8 minute shomoy ney. Ei somoy seat hold korar lifecycle:

1. **State Machine:** `AVAILABLE` -> `HELD` (10 min TTL) -> `SOLD` (payment done) OR `AVAILABLE` (expired/cancelled).
2. **Dual-Layer Expiry Mechanism:**
   - **Logical Expiry Check:** Protita query check kore `(status = 'AVAILABLE' OR (status = 'HELD' AND expires_at < NOW()))`. Mane kono worker late korleo expired hold ke system automatically free hisebe treat korbe!
   - **Active Cleanup (Redis Keyspace / Delay Queue + Sweep Cron):** Redis e `hold:{hold_id}` 600s TTL e thake. Sathe ekta Kafka delayed topic ba Redis `ZSET` (`expiring_holds` with `score = expires_at_epoch`) thake. Protita second e **Expiry Worker** `ZRANGEBYSCORE` diye expired `hold_id` ber kore DB te `UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, expires_at = NULL WHERE hold_id = $1 AND status = 'HELD'` run kore, ar seat map cache invalidate kore.
3. **Grace Period for In-Flight Payments:** User jodi `t = 598s` e "Pay" click kore ar payment gateway `t = 603s` e respond kore, tokhon ki hobe? Payment initiate korar somoy `hold` er TTL ke **extend by 120s** (`PAYMENT_PENDING` state) kora hoy, jate payment success howar por seat onno keu kine na fele. Jodi payment fail hoy, immediately release kore dey.

### 3.5 Scaling Each Tier & Consistency Model

- **Seat-Map Reads (Eventual Consistency, 1–2s lag acceptable):** User browser seat map dekhe Redis Hash (`HGETALL event:{id}:seats`) ba CDN-cached snapshot theke. Jodi user 1 second purono data dekhe ekta already-held seat e click kore, Tier 1/2 atomic lock take `409 Conflict` diye catch kore nibe. Tai read path 100% horizontally scalable.
- **Seat Writes & Checkout (Strong Consistency):** PostgreSQL sharded by `event_id` (consistent hashing). Jehetu ekta order er shob seat same `event_id` er under e thake, tai multi-seat booking (e.g., 4 adjacent seats) ekta single DB shard er moddhei **local ACID transaction** e complete hoy — distributed 2PC lagbe na!
- **Payment Integration (Idempotent Saga):** Payment gateway call network failure e retry hote pare. Tai [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) follow kore `idempotency_key = order_id` pathano hoy. Jodi payment succeed hoy kintu DB commit fail hoy, tahole reconciliation worker Stripe webhook / Kafka event theke either seat assign kore or automatic refund trigger kore ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL Schema & Atomic Hold Transition

Nicher schema te `event_id` diye table partition kora hoyeche ar partial index + conditional atomic update diye zero double-booking guarantee kora hoyeche.

```sql
-- Partitioned by event_id (hash) so all seats for one mega-event live on one shard
CREATE TABLE seats (
    event_id    UUID NOT NULL,
    seat_id     UUID NOT NULL,
    section     VARCHAR(32) NOT NULL,
    row_label   VARCHAR(16) NOT NULL,
    seat_number INT NOT NULL,
    price_cents INT NOT NULL CHECK (price_cents > 0),
    status      VARCHAR(16) NOT NULL DEFAULT 'AVAILABLE'
                CHECK (status IN ('AVAILABLE', 'HELD', 'PAYMENT_PENDING', 'SOLD')),
    hold_id     UUID NULL,
    held_by     UUID NULL,
    expires_at  TIMESTAMPTZ NULL,
    version     BIGINT NOT NULL DEFAULT 1,
    PRIMARY KEY (event_id, seat_id)
) PARTITION BY HASH (event_id);

-- Fast lookup for available or expired-hold seats per event
CREATE INDEX idx_seats_available
    ON seats (event_id, section)
    WHERE status = 'AVAILABLE';

-- Fast lookup for background sweeper to release expired holds
CREATE INDEX idx_seats_expired_holds
    ON seats (expires_at)
    WHERE status = 'HELD';

-- Orders table with idempotency_key to prevent duplicate charges/tickets
CREATE TABLE orders (
    order_id        UUID PRIMARY KEY,
    event_id        UUID NOT NULL,
    user_id         UUID NOT NULL,
    hold_id         UUID NOT NULL UNIQUE,
    total_cents     INT NOT NULL,
    status          VARCHAR(24) NOT NULL
                    CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')),
    idempotency_key VARCHAR(64) NOT NULL UNIQUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 4.2 Atomic Multi-Seat Redis Lua Pre-Lock

Multi-seat booking (e.g., user 4 ta pasapashi seat eksathe hold korte chay) e partial lock hole cholbe na — either shob 4 ta lock hobe, or ektao na. Nicher Lua script ta Redis e single-threaded atomicity te shob seat check kore lock kore.

```lua
-- KEYS: list of seat lock keys, e.g. seat_lock:{event_id}:{seat_1}, ...
-- ARGV[1]: hold_id (UUID)
-- ARGV[2]: ttl_seconds (e.g. 600)
-- Returns: 1 if all seats acquired, 0 if any seat is already locked

local hold_id = ARGV[1]
local ttl = tonumber(ARGV[2])

-- Phase 1: Check all seats are currently unlocked
for i = 1, #KEYS do
    if redis.call("EXISTS", KEYS[i]) == 1 then
        return 0
    end
end

-- Phase 2: Acquire all seats atomically with TTL
for i = 1, #KEYS do
    redis.call("SET", KEYS[i], hold_id, "EX", ttl)
end

return 1
```

### 4.3 Go Booking Service: Two-Tier Hold & DB Atomic Update

Ei Go service function ta prothome Redis Lua script diye fast-fail kore, tarpor PostgreSQL e single atomic `UPDATE` chalay (including expired holds reclaim), ar fail hole Redis pre-lock rollback kore.

```go
package booking

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

const (
	HoldTTLSeconds = 600
	DBLockTimeout  = 2 * time.Second
)

var ErrSeatUnavailable = errors.New("one or more requested seats are no longer available")

type HoldRequest struct {
	EventID        uuid.UUID
	UserID         uuid.UUID
	SeatIDs        []uuid.UUID
	IdempotencyKey string
}

type HoldResponse struct {
	HoldID    uuid.UUID `json:"hold_id"`
	ExpiresAt time.Time `json:"expires_at"`
}

type Service struct {
	db         *pgxpool.Pool
	rdb        *redis.Client
	luaAcquire *redis.Script
}

func (s *Service) AcquireHold(ctx context.Context, req HoldRequest) (*HoldResponse, error) {
	if len(req.SeatIDs) == 0 || len(req.SeatIDs) > 6 {
		return nil, fmt.Errorf("invalid seat count: must be between 1 and 6")
	}

	holdID := uuid.New()
	expiresAt := time.Now().UTC().Add(HoldTTLSeconds * time.Second)

	// 1. Build Redis lock keys for all requested seats
	keys := make([]string, len(req.SeatIDs))
	for i, seatID := range req.SeatIDs {
		keys[i] = fmt.Sprintf("seat_lock:%s:%s", req.EventID, seatID)
	}

	// 2. Tier-1 Fast-Fail in Redis (blocks 99% of contending traffic before hitting DB)
	acquired, err := s.luaAcquire.Run(ctx, s.rdb, keys, holdID.String(), HoldTTLSeconds).Int()
	if err != nil {
		return nil, fmt.Errorf("redis pre-lock failed: %w", err)
	}
	if acquired == 0 {
		return nil, ErrSeatUnavailable
	}

	// 3. Tier-2 Authoritative ACID Update in PostgreSQL
	dbCtx, cancel := context.WithTimeout(ctx, DBLockTimeout)
	defer cancel()

	tx, err := s.db.Begin(dbCtx)
	if err != nil {
		s.releaseRedisLocks(ctx, keys)
		return nil, fmt.Errorf("begin tx: %w", err)
	}
	defer tx.Rollback(dbCtx)

	// Atomic conditional update: claims AVAILABLE seats OR expired HELD seats
	query := `
		UPDATE seats
		SET status = 'HELD',
		    hold_id = $1,
		    held_by = $2,
		    expires_at = $3,
		    version = version + 1
		WHERE event_id = $4
		  AND seat_id = ANY($5)
		  AND (status = 'AVAILABLE' OR (status = 'HELD' AND expires_at < NOW()))
	`
	tag, err := tx.Exec(dbCtx, query, holdID, req.UserID, expiresAt, req.EventID, req.SeatIDs)
	if err != nil {
		s.releaseRedisLocks(ctx, keys)
		return nil, fmt.Errorf("update seats: %w", err)
	}

	// All-or-nothing check: if any seat failed condition, rollback entire hold
	if int(tag.RowsAffected()) != len(req.SeatIDs) {
		s.releaseRedisLocks(ctx, keys)
		return nil, ErrSeatUnavailable
	}

	if err := tx.Commit(dbCtx); err != nil {
		s.releaseRedisLocks(ctx, keys)
		return nil, fmt.Errorf("commit hold tx: %w", err)
	}

	// 4. Register hold in expiry ZSET for deterministic cleanup worker
	s.rdb.ZAdd(ctx, "expiring_holds", redis.Z{
		Score:  float64(expiresAt.Unix()),
		Member: fmt.Sprintf("%s:%s", req.EventID, holdID),
	})

	_ = sha256.Sum256([]byte(req.IdempotencyKey))
	_ = hex.EncodeToString
	return &HoldResponse{HoldID: holdID, ExpiresAt: expiresAt}, nil
}

func (s *Service) releaseRedisLocks(ctx context.Context, keys []string) {
	// Best-effort cleanup; TTL guarantees eventual release even if this fails
	_ = s.rdb.Del(ctx, keys...).Err()
}
```

### 4.4 HTTP API Contract (Hold & Checkout)

```http
POST /v1/events/550e8400-e29b-41d4-a716-446655440000/holds HTTP/1.1
Host: api.ticketplatform.example
Authorization: Bearer <user_session_jwt>
X-Admission-Token: <waiting_room_admission_jwt>
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
Content-Type: application/json

{
  "seat_ids": [
    "a1111111-1111-1111-1111-111111111111",
    "a2222222-2222-2222-2222-222222222222"
  ]
}
```

## 5. System Designer's Trade-offs

Flash-sale architecture e protita decision latency, fairness, ar consistency er moddhe trade-off kore.

| Decision Area | Chosen Approach | Alternative | Pros of Chosen | Cons of Chosen |
|---|---|---|---|---|
| **Traffic Shaping** | Virtual Waiting Room (Redis ZSET + Admission JWT) | Pure API Rate Limiting (429 Too Many Requests) | Fair queue order, protects DB from thundering herd, clear UX | Extra infrastructure, users wait in queue |
| **Seat Contention** | Redis Lua Pre-Lock + DB Conditional Atomic Update | Pure DB Pessimistic `SELECT FOR UPDATE` | Drops 99% conflicting requests in `< 5ms` before DB | Dual state (Redis + PG) requires rollback/reconciliation |
| **Inventory DB** | PostgreSQL Sharded by `event_id` | Distributed NewSQL (CockroachDB / Spanner) | Low single-shard latency (`< 5ms`), simple local ACID tx | Manual shard routing, cross-event queries harder |
| **Seat-Map Reads** | Redis Hash + Short CDN Cache (1–2s TTL) | Direct DB Read Replica Queries | Handles 100k+ QPS easily, cheap horizontal scale | 1–2s stale UI (mitigated by atomic write lock) |
| **Hold Expiry** | Logical `expires_at < NOW()` + ZSET Sweeper | PostgreSQL `pg_cron` polling every 1 min | Sub-second accuracy, zero stale lock blocking | Requires running dedicated expiry worker |

### Explicit Decision Guidelines

- **When to use this architecture:**
  - Unique, non-fungible inventory (stadium seats, airline seats, hotel rooms) jekhane extreme burst traffic (10x–100x normal load) ekta fixed second e hit kore.
  - Double-booking er financial ba legal cost khub high.
- **When NOT to use this architecture:**
  - Fungible flash-sale inventory (e.g., 10,000 identical iPhones) — okhane unique seat row lock lagbe na, simple Redis `DECRBY` atomic counter + async order queue onek faster ar simpler.
  - Low-traffic booking systems (local theater with 10 QPS) — Virtual Waiting Room ar Redis pre-lock overkill; plain PostgreSQL `SELECT FOR UPDATE` enough.
- **Pros:**
  - Zero double-booking under extreme contention.
  - Graceful degradation under 2M+ concurrent users without DB meltdown.
  - Fair user experience with deterministic queue position.
- **Cons:**
  - Higher operational complexity (Redis cluster, Kafka, sweeper workers, edge WAF).
  - Dual-layer locking (Redis + PG) needs careful rollback & reconciliation logic.
- **Alternatives:**
  - **Queue-based Serialized Writer (LMAX Disruptor / Single-Partition Kafka):** Protita event er shob booking request ekta single-threaded in-memory worker e pathano. Contention zero hoye jay, kintu failover ar persistence handle kora complex.
  - **Serverless + DynamoDB Conditional Writes:** `ConditionExpression: attribute_not_exists(hold_id)` diye lock kora — operationally simpler, kintu multi-seat atomic transaction (TransactWriteItems) e item limit (100 items) ar higher latency/cost thake hot keys e.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Pitfall 1: Thundering Herd on Queue Admission ("The Second Wave")**
   - **Symptom:** Waiting room 10:00 AM e 50,000 user ke ekbare admit kore dey, fole waiting room bachte parleo Booking Service ar DB crash kore.
   - **Root cause:** Admission controller static batch size use kore backend health metrics (DB CPU, pool saturation) check na kore.
   - **Fix:** Adaptive drip-feed controller use korun ja DB connection pool utilization (`< 70%`) ar p99 latency (`< 200ms`) dekhe dynamically admission rate (`500–2,000 users/sec`) tune kore.

2. **Pitfall 2: Ghost Locks After Redis Failover**
   - **Symptom:** Redis primary node crash korar por replica promote hoy, kintu last 500ms er `seat_lock` keys replicate na howay onno user same seat e Redis lock peye jay.
   - **Root cause:** Redis async replication er karone Redis lock volatile.
   - **Fix:** Kokhono sudhu Redis er upor rely korben na. Tier-2 PostgreSQL atomic conditional update (`WHERE status = 'AVAILABLE'`) always authoritative thakbe; Redis fail korleo DB double-booking atke dibe.

3. **Pitfall 3: Payment Succeeds After Hold Expires (Late Webhook Race)**
   - **Symptom:** User er 10-minute hold expire hoye geche ar onno keu seat kine felche, kintu ager user er slow 3DS payment gateway call 15 second por `SUCCEEDED` return kore.
   - **Root cause:** Payment initiate korar age hold TTL extend kora hoyni, ba payment confirmation e `WHERE hold_id = $1 AND status IN ('HELD', 'PAYMENT_PENDING')` check na kore blind update kora hoyeche.
   - **Fix:** Payment start korlei seat ke `PAYMENT_PENDING` e niye 2-minute grace TTL din. Confirmation e `UPDATE` 0 rows return korle immediately automated **compensation refund** trigger korun ar user ke notify korun.

4. **Pitfall 4: Hot Shard / Single-Row Lock Contention on "Best Seats"**
   - **Symptom:** 10,000 user eksathe Row 1 Seat 1 click korle PostgreSQL er same row te lock queue jome DB CPU 100% hoye jay.
   - **Root cause:** Redis pre-lock bypass hoye ba cache miss hoye sobai DB er same row te hit korche.
   - **Fix:** Redis Lua script e `seat_lock` set korar sathe sathe `seat_map` cache eo seat ke `HELD` mark korun, ar DB connection e strict `statement_timeout = 2000ms` ar `lock_timeout = 500ms` set korun jate slow lock queries connection pool hold kore na rakhe.

5. **Pitfall 5: Waiting Room Polling DDoS**
   - **Symptom:** 2 million user every 1 second e `/queue/status` hit korle `2M QPS` origin API Gateway ke down kore dey.
   - **Root cause:** Dynamic per-user API polling edge cache kora jay na.
   - **Fix:** Client ke `queue_rank` join er somoy diye din, ar polling endpoint ke `current_admitted_rank` hisebe CDN edge e `Cache-Control: max-age=2` diye serve korun. Client nijei compare kore `my_rank <= current_admitted_rank` hole admission token claim korbe!

### Scaling Bottlenecks at 10x Load (20M Concurrent Users)

- **CDN & WAF Bandwidth:** 20M users poll korle edge layer e Tbps level traffic ashe — multi-CDN (Cloudflare + Fastly) ar static JSON status bucket chara origin bachano impossible.
- **Single-Event Hot Key in Redis:** Ekta mega-event er `queue:evt-1` ZSET single Redis shard e thakle 10x write/read e CPU saturate hote pare. Solution: ekta event er waiting room ke **16 ta sub-queues** (`queue:evt-1:shard-{0..15}`) e split kore round-robin admission kora.
- **Seat-Map Payload Size:** 80,000-seat stadium er full JSON ~8 MB hoy. Protibar poll e 8 MB pathale bandwidth shesh. Solution: static venue SVG/coordinates CDN theke ekbar load hobe, ar live polling e sudhu **bitmask / compact delta** (available seat IDs ba compressed bitmap ~10 KB) pathano hoy.

### 1-Minute Cheat Sheet

- **Core Problem:** Extreme thundering herd + high contention on unique, non-fungible seat inventory where double-booking is unacceptable.
- **Bot Defense:** Edge WAF, Turnstile/PoW challenges, JA3 TLS fingerprinting, and composite rate limiting (`UserID + DeviceID + IP`).
- **Virtual Waiting Room:** Pre-sale randomized rank + active FIFO in Redis `ZSET`; drip-feed admission via signed `admission_jwt` based on DB health; CDN-cached rank polling.
- **Two-Tier Locking:** Redis atomic Lua script (`SET NX EX 600`) drops 99% of conflicts in `< 5ms`; PostgreSQL sharded by `event_id` executes authoritative conditional `UPDATE ... WHERE status = 'AVAILABLE'`.
- **Optimistic vs Pessimistic:** Single atomic conditional `UPDATE` beats multi-step `SELECT FOR UPDATE` by avoiding round-trips and deadlocks under burst load.
- **TTL Hold Lifecycle:** 10-minute `HELD` state with dual expiry — logical check (`expires_at < NOW()`) + active ZSET sweeper worker — plus `PAYMENT_PENDING` grace extension.
- **Payment Consistency:** Idempotency keys on all payment calls; if hold was lost before late payment confirmation, trigger automatic saga refund.
- **Read vs Write Scaling:** Seat-map reads tolerate 1–2s eventual consistency via Redis/CDN bitmaps; seat writes require strong consistency on a single `event_id` shard.
