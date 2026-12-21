---
title: "Design a Ride-Sharing Service (Uber / Lyft)"
description: "End-to-end architecture for Uber/Lyft covering H3 geospatial indexing, high-frequency location ingestion, driver matching, trip state machine, surge pricing, and ETA."
---

# Design a Ride-Sharing Service (Uber / Lyft)

> Ei module e amra dekhbo kivabe Uber ba Lyft er moto ekta real-time ride-sharing platform design korte hoy — jekhane millions of moving drivers er GPS ping ingests hoy, H3 hexagon diye nearby drivers khuje ber kora hoy, double-booking charai driver match kora hoy, ar surge pricing plus ETA calculate hoy sub-second latency te.

**Prerequisites:** [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) · [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing) · [Real-Time Communication](/track-02-networking/09-real-time-communication) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive) · [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apni Dhaka ba San Francisco er ekta busy intersection e dariye achen ar app e "Request Ride" tap korlen. 3 second er moddhe apnar screen e ekta map dekhay: pashapashi 8 ta gari move korche, estimated fare 450 BDT (1.4x surge), ar ekjon driver apnar request accept kore 4 minute e pouchabe bole ETA dekhacche.

Ekhane classic e-commerce ba social media app er cheye boro difference holo **continuous physical state**. Amazon e ekta product er inventory static thake jotokkhon na keu kine; kintu ride-sharing e prottekta active driver prottek 3–4 second e nijer latitude/longitude change kore. Jodi ei massive write load relational database e directly hit kore, tahole disk I/O saturate hoye puro system crash korbe. Tar upor duto rider jodi ekshathe ekjon driver ke claim kore (race condition), tahole real-world e ekta gari duijon passenger er kache jete parbe na.

### Functional Requirements
- **Location Tracking:** Active drivers prottek 4 second e GPS coordinates (lat, lng, bearing, speed) send korbe; nearby riders live map e gari move korte dekhbe.
- **Ride Discovery & Fare Estimate:** Rider pickup ar destination dile system upfront price, surge multiplier, ar pickup ETA dekhabe.
- **Driver Matching (Dispatch):** Ride request korle nearby available drivers der rank kore offer pathabe; ekjon accept korle baki offer cancel hobe.
- **Trip Lifecycle Management:** Request, driver accepted, driver arrived, trip started, trip completed, ar cancellation er strict state transitions track korte hobe.
- **Dynamic Surge Pricing:** Demand ar supply er imbalance onujayi specific geographic zone e real-time price multiplier apply korte hobe.

### Non-Functional Requirements
- **Low Latency:** Location ingestion p99 < 50ms; driver matching dispatch latency p99 < 2 seconds; fare + ETA estimate p99 < 300ms.
- **High Availability:** 99.99% uptime for core ride-matching path; partial degradation allowed (jemon surge fallback to 1.0x) kintu ride request drop kora jabe na.
- **Strong Consistency on Trip State & Driver Lock:** Ekjon driver ek shomoy matro ektai active trip e assigned thakte parbe (zero double-booking).
- **Eventual Consistency on Location:** Rider er map e driver er icon 2–4 second purono holeo chole (AP over CP for location updates), kintu dispatch decision e fresh location lagbe.

### Out of Scope
- In-app payment gateway processing ar driver payout settlement (covered in [Payment System](/track-15-case-studies/10-payment-system)).
- Turn-by-turn navigation map rendering ar street-level map tile generation.
- User onboarding, KYC verification, ratings, ar customer support chat.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er standard method follow kore realistic scale dhori:
- **Daily Active Riders:** 20 million; **Daily Active Drivers:** 5 million.
- **Peak Concurrent Online Drivers:** 1 million drivers simultaneously active during rush hour.
- **Trips per Day:** 15 million completed trips/day (~175 trips/sec average, 3x peak = ~525 trips/sec).

**1. Location Ingestion QPS:**
- Prottek active driver prottek 4 second e 1 ta GPS ping pathay.
- Peak Write QPS = `1,000,000 / 4 = 250,000 writes/sec`.
- Prottek ping payload (driver_id 16B, lat 8B, lng 8B, timestamp 8B, bearing/speed 8B, metadata 16B) ≈ 64 bytes (protobuf).
- Ingress bandwidth = `250,000 * 64 bytes = 16 MB/sec` (headers shoho ~40 MB/sec).

**2. Memory for Active Driver Index:**
- In-memory geospatial index e 1 million active driver er state rakhte prottek entry ~128 bytes (hash/H3 cell + Redis/memory overhead) dhorle: `1,000,000 * 128 bytes ≈ 128 MB`.
- Eta shohojey ekta single cluster (sharded by city/region) er RAM e fit hoy!

**3. Trip Storage (PostgreSQL) per Year:**
- 15M trips/day * 365 days = ~5.5 billion trips/year.
- Prottek trip row ~500 bytes hole: `5.5B * 500 bytes ≈ 2.75 TB/year` (indexes shoho ~4 TB/year).
- Location history archive (cold storage / S3 Parquet): `250k pings/sec * 64 bytes * 86,400 sec/day` (average 40% of peak = 100k pings/sec) ≈ `550 GB/day` raw, compressed (~5x) ≈ `110 GB/day`.

## 2. Architecture & Visual Diagram

Nicher architecture diagram e amra system ke tin-ta clear plane e vag korechi: **Real-Time Ingestion & Geospatial Plane** (high-throughput location pings), **Core Dispatch & Trip Plane** (strong-consistency matching ar state transitions), ar **Streaming Analytics Plane** (Kafka + Flink diye surge pricing ar ETA).

```mermaid
flowchart TB
    Rider["Rider App (HTTPS / WebSocket)"]
    Driver["Driver App (gRPC Stream / WebSocket)"]
    LB["Edge Load Balancer (GeoDNS + Anycast)"]
    GW["API Gateway & Connection Edge"]

    LocSvc["Location Ingestion Service (Go)"]
    GeoIdx["Geospatial Index (Redis Cluster + H3)"]
    MatchSvc["Dispatch & Matching Service"]
    TripSvc["Trip Service (State Machine)"]
    EtaSvc["ETA & Routing Service (OSRM / Contraction Hierarchies)"]
    SurgeSvc["Surge Pricing Service"]

    TripDB["Trip DB (PostgreSQL Sharded by City)"]
    Kafka["Event Bus (Kafka)"]
    Flink["Stream Processor (Flink: Supply/Demand Window)"]
    Notify["Push & WS Gateway (Offer / Status Push)"]
    S3["Location History Archive (S3 Parquet)"]

    Driver -->|"4s GPS Ping"| LB
    Rider -->|"Ride Request / Poll"| LB
    LB --> GW
    GW --> LocSvc
    GW --> TripSvc
    GW --> EtaSvc

    LocSvc -->|"Update H3 Cell + Geo"| GeoIdx
    LocSvc -->|"Publish LocationEvent"| Kafka

    TripSvc -->|"1. Create REQUESTED Trip"| TripDB
    TripSvc -->|"2. Request Match"| MatchSvc
    MatchSvc -->|"Query k-ring H3 Cells"| GeoIdx
    MatchSvc -->|"Get Road ETA Matrix"| EtaSvc
    MatchSvc -->|"Read Cell Multiplier"| SurgeSvc
    MatchSvc -->|"Acquire Driver Lock (SET NX)"| GeoIdx
    MatchSvc -->|"Push Ride Offer"| Notify
    Notify -->|"WebSocket / APNs / FCM"| Driver

    TripSvc -->|"Publish TripEvents"| Kafka
    Kafka --> Flink
    Flink -->|"Update Surge Multiplier"| SurgeSvc
    Kafka --> S3
```

### Primary Request-to-Match Sequence Flow

Ekjon rider ride request korle dispatch kivabe double-booking charai driver lock kore ar offer pathay ta sequence diagram e dekha jacche:

```mermaid
sequenceDiagram
    participant R as Rider App
    participant GW as API Gateway
    participant TS as Trip Service
    participant DB as Trip DB (Postgres)
    participant MS as Matching Service
    participant Geo as Redis + H3 Index
    participant NS as Notification Gateway
    participant D as Driver App

    R->>GW: POST /v1/rides (pickup, dropoff, idempotency_key)
    GW->>TS: Forward CreateTrip
    TS->>DB: INSERT trip (status=REQUESTED)
    TS->>MS: DispatchTrip(trip_id, pickup_h3, surge)
    MS->>Geo: H3 k-ring(pickup_h3, k=2) query AVAILABLE drivers
    Geo-->>MS: Candidate drivers (sorted by distance + rating)
    MS->>Geo: SET driver_lock:{driver_id} trip_id NX PX 15000
    Geo-->>MS: OK (Lock acquired for 15s)
    MS->>NS: SendOffer(driver_id, trip_id, fare, pickup_eta)
    NS->>D: Push Ride Offer (15s countdown)
    D->>GW: POST /v1/drivers/offers/{trip_id}/accept
    GW->>TS: AcceptTrip(trip_id, driver_id)
    TS->>DB: UPDATE trip SET status=ACCEPTED, driver_id WHERE status=REQUESTED
    DB-->>TS: 1 row updated
    TS->>Geo: Set driver status = ON_TRIP
    TS-->>R: WS Push: Driver Assigned + Live Location
```

**Diagram Walkthrough:**
1. Driver er prottek 4-second GPS ping direct DB te na giye `Location Ingestion Service` e jay, ja `Redis + H3 Index` e in-memory state update kore ar asynchronously `Kafka` te event fele.
2. Rider request korle `Trip Service` age Postgres e idempotent `REQUESTED` record create kore, tarpor `Matching Service` ke trigger kore.
3. `Matching Service` H3 k-ring query diye nearby `AVAILABLE` drivers khuje, Redis e ekta 15-second atomic lock (`SET NX PX`) ney jate onno kono concurrent request oi driver ke offer na pathay, ar tarporei driver ke offer push kore.

## 3. Deep Dive & Working Mechanism

Ekhon amra prottekta core subsystem er vitore kivabe kaj hoy, data flow, ar scaling strategy step-by-step dekhbo.

### 3.1 Location Ingestion & WebSocket Connection Management

1 million concurrent driver prottek 4 second e location pathale 250,000 QPS toiri hoy. Prottek bar HTTP handshake + TLS negotiation korle CPU ar latency duitai explode korbe.

1. **Persistent Connections:** Driver app gRPC bidirectional streaming ba WebSocket connection open kore rakhe `Connection Edge` server er sathe (detailed mechanics: [Real-Time Communication](/track-02-networking/09-real-time-communication)).
2. **Stateless Ingestion + Partitioned Kafka:** Edge server ping receive kore `Location Ingestion Service` e pathay, ja `driver_id` hash kore Redis cluster e write kore ar `Kafka` topic `driver-locations` e publish kore (partitioned by `city_id` or `h3_res5`).
3. **Why In-Memory Only for Hot State:** Driver er current coordinate volatile — 4 second por eta overwrite hoye jabe. Tai eta Postgres e write na kore shudhu Redis e rakha hoy (TTL = 30s; driver disconnect korle auto-expire hoye ghost driver remove hoy). Historical route replay er jonno Kafka consumer batch kore S3 Parquet e dump kore.

### 3.2 Geospatial Indexing with Uber H3

Keno traditional latitude/longitude bounding box (`WHERE lat BETWEEN ... AND lng BETWEEN ...`) ba plain Geohash scale kore na? Detailed comparison ache [Geospatial Indexing](/track-06-nosql-specialized-stores/11-geospatial-indexing) module e; ekhane Uber H3 er core reason:
- **Square Grid Distortion:** Geohash square/rectangle use kore, jekhane corner neighbor ar edge neighbor er distance soman noy (diagonal distance $\sqrt{2}$ gun beshi). Earth er curvature er karone pole er dike rectangle skew hoye jay.
- **Hexagonal Symmetry (H3):** H3 puro earth ke nested hexagons e vag kore. Ekta hexagon er 6 ta neighbor er center theke distance **exact soman**! Eta radius search ar surge zone boundary smooth kore.
- **Resolution Choice:** Ride matching ar surge pricing er jonno **H3 Resolution 8** (~0.74 km² area, ~460m edge length) ba **Resolution 9** (~0.1 km² area, ~174m edge length) ideal.
- **k-Ring Query:** Rider er pickup point ke `h3.latLngToCell(lat, lng, 8)` diye cell ID te convert kora hoy. Tarpor `h3.gridDisk(cell, k=2)` call korle center cell + 1st ring (6 cells) + 2nd ring (12 cells) = total 19 ta hexagon ID pawa jay — eta O(1) math calculation, kono DB query charai!

Redis e prottek H3 cell ekta `SET` ba `HASH` hisebe thake (`h3:8828308281fffff -> {driver_101, driver_205}`), athoba city-sharded Redis `GEOADD` er sathe H3 cell tag use kora hoy fast radius filtering er jonno.

### 3.3 Driver Matching & Anti-Double-Booking

Matching sudhu "closest Euclidean distance" na — road network e nadi ba highway divider thakle 200m durer driver er ghurte 12 minute lagte pare.

1. **Candidate Filtering:** H3 k-ring (k=2) theke `AVAILABLE` status er top 20 candidate driver neya hoy.
2. **Road-Network ETA Ranking:** Oi 20 jon driver er coordinates `ETA Service` e pathiye actual road travel time matrix (20x1) ber kora hoy.
3. **Dispatch Optimization (Batched vs Greedy):** Greedy matching (ekjon rider ke shobcheye kacher driver deya) onek shomoy globally suboptimal hoy. High-density city te Uber **Batched Matching (Disco)** chalay — prottek 2–5 second window te shob pending riders ar available drivers niye **bipartite minimum-weight matching** (Hungarian algorithm ba greedy-with-lookahead) run kore jate average pickup ETA kome.
4. **Atomic Driver Lock:** Driver ke offer pathanor age Redis e `SET lock:driver:{driver_id} {trip_id} NX PX 15000` run kora hoy (see [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)). Driver 15 second e accept na korle ba reject korle lock release hoye next ranked driver er kache offer jay.

### 3.4 Trip State Machine & Consistency Model

Trip lifecycle ekta strict **Finite State Machine (FSM)** — kono invalid transition (jemon `COMPLETED` theke `CANCELLED`, ba `REQUESTED` theke direct `IN_PROGRESS`) database level e block korte hobe.

```mermaid
stateDiagram-v2
    [*] --> REQUESTED: Rider requests ride
    REQUESTED --> MATCHING: Dispatch started
    MATCHING --> ACCEPTED: Driver accepts offer
    MATCHING --> NO_DRIVER: Retries exhausted
    MATCHING --> CANCELLED: Rider cancels
    ACCEPTED --> DRIVER_ARRIVED: Driver within 50m of pickup
    ACCEPTED --> CANCELLED: Rider or Driver cancels
    DRIVER_ARRIVED --> IN_PROGRESS: Driver starts trip
    DRIVER_ARRIVED --> CANCELLED: No-show timeout (5m)
    IN_PROGRESS --> COMPLETED: Driver ends trip at dropoff
    COMPLETED --> [*]
    CANCELLED --> [*]
    NO_DRIVER --> [*]
```

- **Optimistic Concurrency Control (OCC):** Prottek state update SQL e `WHERE trip_id = $1 AND status = $2 AND version = $3` check kore. Duto concurrent accept request ashleo shudhu ekta row update hobe (`rows_affected = 1`).
- **Idempotency:** Mobile network flaky hole Rider ba Driver app retry kore. Prottek mutating API (`CreateTrip`, `AcceptOffer`, `CompleteTrip`) e `idempotency_key` mandatory (see [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
- **Outbox Pattern:** Trip `COMPLETED` hole billing service ar notification service ke reliably janate [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) use kora hoy — ek-i DB transaction e `trips` update ar `outbox_events` insert hoy.

### 3.5 Real-Time Surge Pricing

Surge pricing er goal holo **market equilibrium**: jokhon kono area te demand (ride requests + app opens) supply (available drivers) ke exceed kore, tokhon price barale non-urgent riders wait korbe ar nearby drivers oi zone e move korbe.

1. **Spatial Aggregation:** Prottek H3 Resolution 7 (~5.16 km²) ba Resolution 8 cell e Kafka stream theke [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) + **Apache Flink** 1-minute sliding window te duita metric count kore:
   - `Supply(cell)`: unique `AVAILABLE` drivers in cell + 1-ring neighbors.
   - `Demand(cell)`: `trip_requested` events + `fare_estimate` lookups (weighted lower, e.g., 0.3x) in last 2 minutes.
2. **Smoothing & Neighbor Diffusion:** Ekta single H3 cell e hothat 3x surge ar tar pasher cell e 1.0x thakle drivers border cross kore exploit korbe ("cliff effect"). Tai multiplier calculate korar shomoy 1-ring neighbor cells er weighted average niye smooth kora hoy, ar surge step size cap kora hoy (max +0.2x per minute, hard cap 3.5x).
3. **Fare Lock:** Rider jokhon upfront fare estimate dekhe (e.g., 1.4x), shei quote ID ta Redis e 3 minute er jonno cache thake jate "Request Ride" click korar shomoy hothat price change na hoy.

### 3.6 ETA (Estimated Time of Arrival) Calculation

Straight-line (Haversine) distance real city te useless — ekta river crossing ba one-way street ETA double kore dey.

1. **Road Graph & Contraction Hierarchies (CH):** OpenStreetMap (OSM) ba proprietary map data theke road network ke directed weighted graph banano hoy (intersections = nodes, road segments = edges, weight = travel time). Dijkstra ba A* millions of nodes e slow, tai **Contraction Hierarchies** precompute kore query time < 2ms e namano hoy.
2. **Live Traffic Edge Weights:** Driver der historical ar real-time GPS pings (Kafka stream) map-matching (Hidden Markov Model) kore prottek road segment er current average speed update kore. Road segment slow hole graph er edge weight dynamically bare.
3. **ML Residual Correction:** Pure routing engine pickup/dropoff parking delay, traffic light cycle, ba driver behavior bujhe na. Tai production e routing engine er output + ML model (Gradient Boosted Trees / DeepETA) er predicted residual add kore final ETA deya hoy.

### 3.7 Scaling Strategy & Consistency Model

- **City-Based Sharding:** Ride-sharing naturally geographically partitioned! Dhaka er driver Dhaka er rider er sathei match hobe, Tokyo er sathe noy. Tai `GeoIdx`, `MatchSvc`, ar `TripDB` shob **City / Region ID** diye shard kora hoy ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
- **CAP / PACELC Choice:** [CAP & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) onujayi:
  - **Location Service:** AP (Availability + Partition tolerance) — stale by 4s is fine, never block writes.
  - **Trip State & Driver Lock:** CP (Consistency + Partition tolerance) — double-booking unacceptable, tai single-leader Postgres shard + Redis atomic lock use hoy.

## 4. Practical Examples (Code / SQL / Config)

Niche tin-ta production-grade implementation deya holo: (1) PostgreSQL schema with strict state machine ar outbox, (2) Go matching service with H3 k-ring + Redis atomic lock, ar (3) gRPC / HTTP API contract.

### 4.1 PostgreSQL Schema (Trips, State Transitions & Outbox)

Ei schema te `city_id` diye logical sharding, optimistic locking er jonno `version` column, ar atomic event publishing er jonno `outbox_events` table ache.

```sql
-- Partitioned/sharded by city_id in Citus or application-level shard router
CREATE TYPE trip_status AS ENUM (
    'REQUESTED',
    'MATCHING',
    'ACCEPTED',
    'DRIVER_ARRIVED',
    'IN_PROGRESS',
    'COMPLETED',
    'CANCELLED',
    'NO_DRIVER'
);

CREATE TABLE trips (
    trip_id          UUID PRIMARY KEY,
    city_id          INT NOT NULL,
    rider_id         UUID NOT NULL,
    driver_id        UUID,
    idempotency_key  VARCHAR(64) NOT NULL,
    status           trip_status NOT NULL DEFAULT 'REQUESTED',
    version          INT NOT NULL DEFAULT 1, -- Optimistic concurrency control
    pickup_lat       DOUBLE PRECISION NOT NULL,
    pickup_lng       DOUBLE PRECISION NOT NULL,
    pickup_h3_res8   BIGINT NOT NULL,
    dropoff_lat      DOUBLE PRECISION NOT NULL,
    dropoff_lng      DOUBLE PRECISION NOT NULL,
    surge_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00,
    estimated_fare   BIGINT NOT NULL, -- Stored in minor currency units (e.g., poisha/cents)
    final_fare       BIGINT,
    currency         CHAR(3) NOT NULL DEFAULT 'BDT',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_rider_idempotency UNIQUE (rider_id, idempotency_key)
);

-- Fast lookup for active trips per driver or rider
CREATE INDEX idx_trips_driver_active ON trips (driver_id, status)
    WHERE status IN ('ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS');

CREATE INDEX idx_trips_rider_created ON trips (rider_id, created_at DESC);

-- Transactional Outbox for reliable Kafka event publishing (CDC via Debezium)
CREATE TABLE outbox_events (
    event_id      UUID PRIMARY KEY,
    aggregate_id  UUID NOT NULL,
    event_type    VARCHAR(64) NOT NULL, -- e.g., 'TRIP_COMPLETED'
    payload       JSONB NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at  TIMESTAMPTZ
);

CREATE INDEX idx_outbox_unpublished ON outbox_events (created_at)
    WHERE published_at IS NULL;
```

**Explanation:** `estimated_fare` float e na rekhe `BIGINT` minor units (poisha/cents) e rakha hoyeche floating-point rounding bug avoid korte. `uq_rider_idempotency` constraint ensure kore network retry te duplicate trip create na hoy.

### 4.2 Go Matching Service: H3 k-Ring + Atomic Driver Lock

Ei Go code e dekha jacche kivabe pickup coordinate theke H3 cell ber kore nearby drivers fetch kora hoy, road ETA diye sort kora hoy, ar Redis `SetNX` diye race-free offer lock neya hoy.

```go
package dispatch

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/uber/h3-go/v4"
)

const (
	H3Resolution   = 8
	SearchKRing    = 2
	OfferLockTTL   = 15 * time.Second
	MaxCandidates  = 20
	DispatchTimeout = 2 * time.Second
)

var ErrNoDriversAvailable = errors.New("no available drivers in search radius")

type DriverCandidate struct {
	DriverID   string
	Lat, Lng   float64
	ETASeconds int
}

type ETAClient interface {
	GetPickupETAs(ctx context.Context, pickup h3.LatLng, drivers []DriverCandidate) ([]DriverCandidate, error)
}

type Matcher struct {
	rdb *redis.Client
	eta ETAClient
}

// MatchAndLockDriver finds the best nearby available driver and acquires an atomic offer lock.
func (m *Matcher) MatchAndLockDriver(
	ctx context.Context,
	tripID string,
	pickupLat, pickupLng float64,
) (*DriverCandidate, error) {
	ctx, cancel := context.WithTimeout(ctx, DispatchTimeout)
	defer cancel()

	// 1. Convert pickup coordinate to H3 Resolution 8 cell and expand k-ring
	center := h3.NewLatLng(pickupLat, pickupLng)
	originCell := h3.LatLngToCell(center, H3Resolution)
	searchCells := h3.GridDisk(originCell, SearchKRing)

	// 2. Pipeline Redis SMEMBERS across all 19 H3 cells in a single round-trip
	pipe := m.rdb.Pipeline()
	cmds := make([]*redis.StringSliceCmd, len(searchCells))
	for i, cell := range searchCells {
		key := fmt.Sprintf("geo:h3:%d:%s", H3Resolution, cell.String())
		cmds[i] = pipe.SMembers(ctx, key)
	}
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return nil, fmt.Errorf("redis h3 lookup failed: %w", err)
	}

	var candidates []DriverCandidate
	for _, cmd := range cmds {
		for _, driverID := range cmd.Val() {
			candidates = append(candidates, DriverCandidate{DriverID: driverID})
			if len(candidates) >= MaxCandidates {
				break
			}
		}
		if len(candidates) >= MaxCandidates {
			break
		}
	}
	if len(candidates) == 0 {
		return nil, ErrNoDriversAvailable
	}

	// 3. Rank candidates by road-network ETA instead of straight-line distance
	ranked, err := m.eta.GetPickupETAs(ctx, center, candidates)
	if err != nil {
		return nil, fmt.Errorf("eta service failed: %w", err)
	}
	sort.Slice(ranked, func(i, j int) bool {
		return ranked[i].ETASeconds < ranked[j].ETASeconds
	})

	// 4. Try acquiring an exclusive 15s lock on the highest-ranked available driver
	for i := range ranked {
		lockKey := fmt.Sprintf("lock:driver:%s", ranked[i].DriverID)
		acquired, err := m.rdb.SetNX(ctx, lockKey, tripID, OfferLockTTL).Result()
		if err != nil {
			continue // Log error and try next candidate
		}
		if acquired {
			return &ranked[i], nil
		}
	}

	return nil, ErrNoDriversAvailable
}
```

**Explanation:** Pipeline use koray 19 ta H3 cell ekta single network round-trip e fetch hoy (~1–2ms). `SetNX` atomic howay duto concurrent matching worker kokhonoi ek-i driver ke lock korte parbe na.

### 4.3 gRPC Location Ingestion & HTTP Ride API Contract

Internal high-frequency driver ping gRPC streaming e chole ([gRPC & Protobuf](/track-03-api-design/03-grpc-and-protobuf)), ar client-facing trip API standard REST + Idempotency header use kore.

```proto
syntax = "proto3";
package rideshare.location.v1;

service LocationIngestionService {
  // Bidirectional stream: driver sends GPS pings, server acks or pushes ride offers
  rpc StreamDriverLocation(stream DriverLocationPing) returns (stream ServerDirective);
}

message DriverLocationPing {
  string driver_id = 1;
  int32 city_id = 2;
  double latitude = 3;
  double longitude = 4;
  float bearing_deg = 5;
  float speed_mps = 6;
  int64 timestamp_ms = 7;
  DriverStatus status = 8;
}

enum DriverStatus {
  DRIVER_STATUS_UNSPECIFIED = 0;
  AVAILABLE = 1;
  OFFER_PENDING = 2;
  ON_TRIP = 3;
}

message ServerDirective {
  string directive_id = 1;
  oneof payload {
    bool ack = 2;
    RideOffer offer = 3;
  }
}

message RideOffer {
  string trip_id = 1;
  double pickup_lat = 2;
  double pickup_lng = 3;
  int64 estimated_payout = 4;
  int32 expires_in_sec = 5;
}
```

**Explanation:** `oneof payload` diye ek-i persistent gRPC stream er moddhe location ack ar ride offer duitai pathano jay, jate driver device e battery drain ar TCP connection overhead kome.

## 5. System Designer's Trade-offs

Ride-sharing design e prottek layer e latency, consistency, ar operational complexity er moddhe trade-off korte hoy.

| Design Dimension | Chosen Approach | Alternative | When to Use Chosen | When NOT to Use Chosen | Pros | Cons |
|---|---|---|---|---|---|---|
| **Geospatial Index** | Uber H3 (Hexagon) + Redis | PostGIS (`ST_DWithin`) or Geohash | High-throughput moving objects (250k+ QPS) & uniform surge cells | Static POI search with complex polygon joins (use PostGIS) | Uniform 6-neighbor distance; O(1) math k-ring; smooth surge | Extra library dependency; hierarchical parent-child imperfect |
| **Location Storage** | In-Memory Redis + Kafka -> S3 | Direct PostgreSQL / Cassandra writes | Sub-50ms ephemeral state with async historical archive | Small fleet (< 5k drivers) where single Postgres handles load | Zero disk I/O bottleneck; auto-TTL removes dead drivers | RAM cost grows with fleet; volatile on un-replicated crash |
| **Driver Matching** | Batched Bipartite (2–5s window) | Pure Greedy (Immediate Closest) | Dense metro areas during peak demand | Sparse rural areas where waiting 3s adds latency for 1 driver | Reduces overall pickup ETA by 10–15% globally | Adds 2–5s intentional batching delay; harder to debug |
| **Trip Consistency** | Sharded Postgres + Redis `SET NX` | Eventual Consistency (DynamoDB LWW) | Financial/physical exclusivity (1 driver = 1 trip) | Pure read-heavy analytics or location telemetry | Zero double-booking; strict ACID state transitions | Requires careful city-based sharding & lock TTL tuning |
| **Routing / ETA** | Contraction Hierarchies + ML | Live A* on Raw OSM Graph | Sub-5ms ETA matrix for 20+ candidates per dispatch | Tiny graph or frequent arbitrary road closures every second | 100x faster query than raw Dijkstra/A* | Slow preprocessing (minutes) when base map topology changes |

### Explicit Decision Summary
- **When to use this architecture:** High-concurrency real-time dispatch systems (100k+ active moving entities, strict exclusivity on booking, sub-second matching).
- **When NOT to use:** Small local fleet (< 1,000 vehicles) — okhane single PostgreSQL + PostGIS instance ar simple polling diyei 10x kom complexity te kaj chole jabe.
- **Pros:** Horizontal scaling by city shard, decoupled hot/cold location paths, race-free matching.
- **Cons:** Multi-store operational complexity (Redis + Postgres + Kafka + Flink + OSRM), clock/TTL skew edge cases.
- **Alternatives:** Google S2 Geometry (quadtree Hilbert curve) instead of H3; CockroachDB / Spanner instead of manually sharded Postgres if multi-region strong consistency is required.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

10x scale e (2.5M GPS pings/sec, 5,000+ trips/sec) system kon kon jaygay vange ar kivabe handle korte hoy:

### Production Pitfalls

1. **Pitfall: Thundering Herd & Hot H3 Cell at Stadium / Airport**
   - **Symptom:** Concert sesh howar por 10,000 rider ek-i H3 Resolution 8 cell e request korche; single Redis shard e `SMEMBERS` ar `lock:driver` contention e p99 latency 50ms theke 4s e jump kore.
   - **Root Cause:** Ekta single H3 cell key ekta Redis slot e hash hoy, tai massive demand ekta shard ke saturate kore (hot key problem).
   - **Fix:** High-density geo-fenced zones (airports, stadiums) ke virtual queue / staging lot model e shift kora, H3 cell key ke sub-bucket (`h3:{cell}:{0..3}`) e split kora, ar API Gateway te token-bucket [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) enable kora.

2. **Pitfall: Ghost Drivers & Split-Brain Lock Expiry**
   - **Symptom:** Driver er phone tunnel e dhuke network haray, kintu Redis lock/location TTL expire howar agei onno driver match na hoye rider 15 second wait kore, ba lock expire howar por slow driver late accept pathay.
   - **Root Cause:** Stale location TTL (e.g., 60s) ar offer lock TTL (15s) er moddhe mismatch, plus fencing token na thakay stale accept request valid trip override korte chay.
   - **Fix:** Location TTL aggressive rakha (20–30s), ar `AcceptTrip` e Redis lock er value (`trip_id`) + Postgres `WHERE status = 'MATCHING'` check kore stale accept reject kora.

3. **Pitfall: Surge Cliff & Feedback Loop Oscillation**
   - **Symptom:** Prottek 1 minute e ekta area te surge 1.0x theke 2.5x ar abar 1.0x e bounce korche ("yo-yo surge").
   - **Root Cause:** Surge calculation e exponential smoothing ba neighbor diffusion na thakay drivers 2.5x dekhe rush kore, supply bere 1.0x hoy, drivers beriye jay, abar 2.5x hoy.
   - **Fix:** Flink window e exponential moving average (EMA) apply kora, H3 1-ring neighbor smoothing use kora, ar surge step change clamp kora (max ±0.2x per minute).

4. **Pitfall: GPS Jitter & Urban Canyon False Arrivals**
   - **Symptom:** High-rise building er majhe GPS 150m jump kore, jar fole driver rasta te thakleo system `DRIVER_ARRIVED` trigger kore dey ba straight-line ETA bhul dekhay.
   - **Root Cause:** Raw mobile GPS accuracy tall buildings er signal reflection (multipath) er karone degrade hoy.
   - **Fix:** Ingestion pipeline e Kalman filter + HMM map-matching chalano jate driver coordinates nearest valid road segment e snap hoy, ar speed > 150 km/h hole outlier ping drop kora.

5. **Pitfall: Cross-Region Cascading Failure (10x Scale Bottleneck)**
   - **Symptom:** Ekta boro city (e.g., New York) e heavy rain er karone dispatch service slow hole shared Kafka/Redis cluster er thread pool exhausted hoye Boston ba Chicago er rides o fail kore.
   - **Root Cause:** Shared infrastructure without cell-based isolation (bulkhead pattern missing).
   - **Fix:** Prottek mega-region/city group ke independent **cell/shard** e isolate kora (separate Redis cluster, separate Postgres shard, separate Kafka consumer group) jate blast radius ekta city tei confined thake.

### 1-Minute Cheat Sheet

- **Scale Math:** 1M concurrent drivers × 1 ping/4s = **250k writes/sec** (~128 MB RAM for hot index); 15M trips/day = **~2.75 TB/year** in Postgres.
- **Ingestion:** Persistent gRPC/WebSocket streams; write hot coordinates to **Redis (TTL 30s)** only, never direct to disk DB; stream to **Kafka -> S3** for history.
- **Geospatial:** Use **Uber H3 (Res 8)** instead of Geohash/squares — uniform 6-neighbor distance, O(1) `gridDisk` k-ring lookup.
- **Matching:** Filter candidates via H3 k-ring, rank by **road-network ETA** (not Haversine), use **batched bipartite matching** in dense metros.
- **No Double-Booking:** Acquire Redis `SET NX PX 15000` lock before sending offer, then enforce **OCC (`WHERE status = 'MATCHING'`)** in PostgreSQL.
- **Trip FSM:** Strict state transitions (`REQUESTED -> MATCHING -> ACCEPTED -> DRIVER_ARRIVED -> IN_PROGRESS -> COMPLETED`) + mandatory `idempotency_key` + Transactional Outbox.
- **Surge Pricing:** Kafka + Flink sliding window per H3 cell; smooth with 1-ring neighbors and clamp rate-of-change to prevent yo-yo oscillation.
- **ETA:** Precompute road graph with **Contraction Hierarchies** (< 2ms), update edge weights from live driver speeds, refine with ML residual model.
- **Sharding:** Partition everything by `city_id` (geographical sharding) for natural data locality and blast-radius isolation.
