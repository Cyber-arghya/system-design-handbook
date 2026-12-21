---
title: "Event-Driven Architecture"
description: "Design decoupled event-driven systems using events vs commands, ECST, choreography vs orchestration, schema registries, and eventual consistency UX."
---

# Event-Driven Architecture

> Synchronous microservice call chain jokhon cascade failure toiri kore, tokhon Event-Driven Architecture (EDA) services guloke decouple kore independent scaling ar resilience dey — kintu shothik event design, schema governance, ar UX strategy chara eta nijey ekta distributed spaghetti hoye jay.

**Prerequisites:** [Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals) · [Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekjon user "Place Order" button e click korlo. Synchronous REST architecture e `Order Service` ke ekta single HTTP request er bhitore 5 ta downstream service ke sequentially call korte hoy: `Inventory Service` (stock reserve), `Payment Service` (card charge), `Notification Service` (email/SMS), `Loyalty Service` (points add), ar `Analytics Service` (dashboard update).

Ekhane 3 ta boro problem shuru hoy:

1. **Latency accumulation ar tail latency explosion:** Proti service er p99 latency jodi 80ms hoy, tahole sequential 5 ta call e checkout latency 400ms+ hoye jay. Ar ekta non-critical service (jemon `Loyalty Service`) jodi GC pause e 1.8s lagay, puro checkout API hang kore.
2. **Availability multiplication:** Proti service er availability jodi 99.9% hoy, tahole 5 ta synchronous dependency mile combined availability hoy `0.999^5 = 99.5%` — mane mashe ~43 minute er jaygay ~3.6 hour downtime. `Email Service` down thakle apnar company taka nite parbe na!
3. **Tight coupling ar deployment bottleneck:** Kal jodi marketing team notun ekta `Fraud Scoring Service` add korte chay, tahole `Order Service` er code change kore redeploy korte hobe. Producer ke protita consumer er nam, endpoint, ar retry rule jante hoy.

### Simple Analogy: Restaurant Call-Out vs Direct Knock

Traditional synchronous architecture holo emon ekta restaurant jekhane waiter protita customer er order niye nije age kitchen e giye wait kore, tarpor billing counter e giye bill print howa porjonto daraye thake, tarpor inventory register update kore. Ekta station slow holei waiter atke jay.

Event-Driven Architecture holo ekta digital order board: waiter shudhu ekta immutable fact board e post kore dey — `"Order 4821 placed"` — ar nijer kaj e fire jay. Kitchen, billing, ar analytics nijer speed e board theke shei event niye kaj kore. Notun ekta "VIP Lounge" screen add korte chaile waiter er workflow e kono change lagbe na.

### Real-World Systems Where EDA Shines

- **E-commerce & Fintech:** Shopify, Stripe, ar bKash er moto platform e checkout, ledger posting, fraud check, ar webhook dispatch event-driven pipeline diye chole.
- **Ride-Sharing & Logistics:** Uber ba Pathao te `TripCompleted` event theke simultaneously fare calculation, driver payout, receipt email, ar ETA ML feature store update trigger hoy.
- **SaaS & Collaboration Tools:** Slack ba GitHub e ekta action (jemon PR merge) audit log, search index, notification fan-out, ar CI webhook ke parallel e trigger kore.

Kintu EDA kono silver bullet na. Event er payload design kharap hole consumer producer ke DDoS kore felte pare; schema change unmanaged hole puro pipeline crash kore; ar eventual consistency er karone user order dewar 100ms porei "My Orders" page e giye order ta dekhte na pele support ticket er bonna boye jay. Ei module e amra ei shob real-world architectural decision deeply shikbo.

## 2. Architecture & Visual Diagram

Nicher diagram e ekta production-grade Event-Driven E-Commerce Checkout architecture dekhano hoyeche, jekhane Producer, Schema Registry, Kafka Event Backbone, independent Consumer groups, ar client-side Eventual Consistency UX ekshathe kaj kore.

```mermaid
flowchart LR
    Client["Web / Mobile Client"] -->|"1. POST /orders"| OrderSvc["Order Service"]
    OrderSvc -->|"2. 202 Accepted (orderId, version)"| Client
    OrderSvc -->|"3. Validate Schema ID"| Registry["Schema Registry"]
    OrderSvc -->|"4. Publish OrderPlaced (ECST)"| Broker["Event Broker (Kafka)"]

    Broker -->|"Consume"| PaymentSvc["Payment Service"]
    Broker -->|"Consume"| InventorySvc["Inventory Service"]
    Broker -->|"Consume"| NotifSvc["Notification Service"]
    Broker -->|"Consume"| ReadModel["Order Read Model Service"]

    PaymentSvc -->|"Publish PaymentCaptured"| Broker
    InventorySvc -->|"Publish StockReserved"| Broker

    ReadModel -->|"5. Upsert Projection"| ReadDB["Read DB (Postgres)"]
    ReadModel -->|"6. SSE Status Push"| Client
```

### Walkthrough of the Flow

1. **Fast Write Acceptance:** Client `POST /orders` pathale `Order Service` nijer local database e order ta `PENDING` state e save kore (transactional outbox pattern use kore — detail janun [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) module e) ebong client ke ~30ms er moddhe `202 Accepted` return kore sathe `orderId` ar monotonic `version` token diye.
2. **Schema Governance:** Event publish korar age producer `Schema Registry` er sathe payload verify kore ar binary payload er shurute ekta compact 4-byte `schemaId` attach kore dey.
3. **Decoupled Fan-Out:** `OrderPlaced` event ta Kafka topic e write howar por 4 ta completely independent consumer group (Payment, Inventory, Notification, Read Model) nijer pace e event ta read kore. `Notification Service` 10 minute down thakleo `Payment Service` er 1ms o delay hoy na.
4. **Closing the UX Loop:** Downstream `PaymentCaptured` ar `StockReserved` event ashar sathe sathe `Order Read Model Service` local projection update kore ar Server-Sent Events (SSE) diye client er screen live update kore dey (`PENDING` -> `CONFIRMED`).

## 3. Deep Dive & Working Mechanism

### 3.1 Events vs Commands vs Queries

EDA te shobcheye common rookie mistake holo shob asynchronous message ke "event" bole chalano. Message er semantic intent alada hole coupling, routing, ar error handling completely bodle jay.

| Dimension | Event | Command | Query |
|---|---|---|---|
| **Intent** | Fact that already happened | Request to perform an action | Request to read current state |
| **Naming Convention** | Past tense (`OrderPlaced`, `PaymentFailed`) | Imperative verb (`ReserveStock`, `ChargeCard`) | Question / noun (`GetOrderStatus`, `ListInvoices`) |
| **Direction of Coupling** | Consumer depends on Producer's schema; Producer knows nothing about consumers | Sender depends on Receiver's capability and expects execution | Caller depends on Responder's read contract |
| **Routing Topology** | One-to-many (Pub/Sub fan-out) | One-to-one (Point-to-point queue or RPC) | One-to-one (Synchronous request-response) |
| **Can Receiver Reject It?** | No — history cannot be rejected, only compensated | Yes — receiver validates business rules and can reject | Yes — can return `404` or `403` |
| **Transport Choice** | Kafka topic, SNS/EventBridge | SQS queue, RabbitMQ direct queue, gRPC | HTTP GET, GraphQL, gRPC |

**Rule of thumb:** Producer jodi specific kono service ke bolte chay "tumi ei kaj ta koro", tahole sheta **Command** (jemon `ChargePaymentCommand` -> SQS queue). Producer jodi shudhu announce korte chay "amar domain e ei ghotona ghotechhe, jar dorkar she shunuk", tahole sheta **Event** (`OrderPlaced` -> Kafka topic). Event er nam kokhonoi `SendWelcomeEmail` rakhben na — rakhben `UserRegistered`. Karon `SendWelcomeEmail` bolle producer implicit vabe notification team er kaj dictate korche, jar fole coupling dhuke jay.

### 3.2 Event Notification vs Event-Carried State Transfer (ECST)

Martin Fowler er classified duto fundamental event payload pattern ache: **Event Notification (Thin Event)** ar **Event-Carried State Transfer (Fat Event)**.

#### Pattern A: Event Notification (Thin Event)

Producer khub choto ekta signal pathay — shudhu entity ID, event type, ar timestamp:
- Payload size: ~150–300 bytes (`orderId`, `customerId`, `occurredAt`).
- **Mechanism:** Consumer event ta peye jodi detailed data (jemon line items, shipping address, total amount) dorkar hoy, tahole `Order Service` er REST/gRPC API te callback kore fresh data fetch kore.
- **Hidden Danger (Callback Storm):** Flash sale e jokhon `Order Service` 10,000 `OrderPlaced` events/sec publish kore ebong 5 ta consumer service protita event er jonno callback kore, tokhon `Order Service` er read endpoint e hotat `50,000 RPS` traffic hit kore! Asynchronous decoupling korar cheshta korte giye apni nijer producer kei DDoS kore fellen.
- **When Thin Events Win:** Sensitive data (PII, payment token) broker e rakhben na, ba data khub fast change hoy ar consumer er always latest strong-consistent snapshot dorkar (jemon fraud check er shomoy latest account ban status).

#### Pattern B: Event-Carried State Transfer (ECST / Fat Event)

Producer event er bhitorei shob necessary domain state (snapshot ba delta) diye dey — jemon `orderId`, `items`, `totalMinorUnits`, `currency`, `shippingAddress`, ar `version`.
- Payload size: typically 1 KB – 32 KB.
- **Mechanism:** Proti consumer ei event theke nijer local database e ekta **materialized read cache** (local projection) maintain kore. Ekhane `Shipping Service` er kono runtime dependency nei `Order Service` ba `Customer Service` er upor — `Order Service` 2 ghonta down thakleo `Shipping Service` label print korte pare!
- **Trade-offs to Watch:**
  1. **Stale data & out-of-order overwrites:** Network retry ba partition rebalancing er karone `version: 4` event ta `version: 5` er pore ashte pare. Consumer ke oboshshoi monotonic `version` check kore purono event discard korte hobe.
  2. **Storage & bandwidth cost:** Proti service data replicate korle disk usage bare (though SSD/Postgres storage sosta, ~\$0.10/GB/month).
  3. **GDPR / PII erasure:** Kafka topic jodi 30 din ba compacted infinite retention e thake, tahole user er email/address event payload e thakle "Right to be Forgotten" compliance tough hoye jay. Solution: **Crypto-shredding** (per-user KMS key diye PII encrypt kora; delete request ashle key destroy kora) othoba PII shudhu thin reference e rakha.

> **Domain Events vs Integration Events:** Bounded context er bhitore rich internal event (Domain Event) use hoy, ar service boundary er baire stable, minimal-coupling public contract (Integration Event) publish kora hoy. Event Sourcing er sathe er difference bujhte dekhun [CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing).

### 3.3 Choreography vs Orchestration

Multi-step business workflow (jemon Checkout: Order -> Payment -> Inventory -> Shipping) coordinate korar duita primary style ache.

```mermaid
flowchart TD
    subgraph CH["Choreography (Decentralized)"]
        direction LR
        C_Order["Order Service"] -->|"OrderPlaced"| C_Pay["Payment Service"]
        C_Pay -->|"PaymentCaptured"| C_Inv["Inventory Service"]
        C_Inv -->|"StockReserved"| C_Ship["Shipping Service"]
    end

    subgraph OR["Orchestration (Centralized)"]
        direction TB
        Orch["Checkout Orchestrator (State Machine)"]
        Orch -->|"Cmd: ChargePayment"| O_Pay["Payment Service"]
        O_Pay -->|"Event: PaymentCaptured"| Orch
        Orch -->|"Cmd: ReserveStock"| O_Inv["Inventory Service"]
        O_Inv -->|"Event: StockReserved"| Orch
        Orch -->|"Cmd: CreateShipment"| O_Ship["Shipping Service"]
    end
```

#### Choreography (Decentralized Reaction)

Ekhane kono central boss nei. Protita service topic e subscribe kore, nijer kaj shesh kore notun event publish kore.
- **Mechanics:** `Order Service` emits `OrderPlaced` -> `Payment Service` consumes it, charges card, emits `PaymentCaptured` -> `Inventory Service` consumes `PaymentCaptured`, reserves stock, emits `StockReserved`.
- **Where it breaks (The Pinball Problem):** Workflow e jokhon 5+ step, conditional branching, timeout (e.g., "jodi 15 minute e payment confirm na hoy order cancel koro"), ar compensating rollback (stock reserve fail korle payment refund koro) ashe, tokhon puro business flow ta 6 ta alada repo te choriye pore. Kono engineer ek jaygay dekhe bujhte pare na "Order #9912 ekhon kon stage e atke ache?" Aro kharap: cyclic loop toiri hote pare (`Service A` -> `Service B` -> `Service A`).

#### Orchestration (Centralized Coordinator)

Ekta dedicated orchestrator (custom state machine table othoba durable workflow engine jemon Temporal, AWS Step Functions, ba Camunda) workflow er current state dhore rakhe, commands send kore, ar replies/events shune porer step trigger kore.
- **Mechanics:** Orchestrator persist kore `step = AWAITING_PAYMENT`, `ChargePayment` command pathay, timeout timer set kore (e.g. 30s). `PaymentCaptured` ashle `step = AWAITING_STOCK` e move kore. `StockOutOfStock` ashle automatically `RefundPayment` compensating command chalay. (Compensating transactions ar Saga details er jonno dekhun [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).
- **Risk:** Orchestrator ke beshi smart banale sheta ekta **God Service** hoye jay jekhane shob domain logic dhuke pore. Orchestrator shudhu **control flow** (step order, retry, timeout, compensation) janbe, **domain rules** (tax calculation, fraud scoring) na.

#### Production Sweet Spot: The Hybrid Model

2025+ production architecture e senior engineers pure choreography ba pure orchestration ekekta extreme e jay na. Standard rule holo:
- **Orchestration inside a Bounded Context:** Multi-step critical workflow jekhane strict ordering, timeout, ar rollback lagbe (jemon Checkout Saga, Loan Approval) — shekhane Orchestrator use korun.
- **Choreography across Bounded Contexts:** Workflow shesh hole ekta clean domain event (`OrderConfirmed`) publish korun, jate Analytics, CRM, Recommendation, ar Notification independent vabe react korte pare. Bounded context design bujhte dekhun [Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design).

### 3.4 Event Schema Design & Evolution

Event ekbar broker e write hole sheta **immutable history** — purono event ke update kora jay na, ar consumer replay korle 6 mash ager event o abar process hote pare. Tai event schema design API contract er cheyeo beshi strict.

#### The Event Envelope Pattern (CloudEvents 1.0)

Metadata ar business payload ke kokhonoi mix korben na. Industry standard **CloudEvents 1.0** follow kore duto part alada korun:

1. **Envelope / Headers (Routing & Observability):**
   - `id`: Globally unique event ID (UUIDv7 ba ULID — time-ordered + consumer deduplication key).
   - `type`: Namespaced past-tense event name, jemon `com.shop.order.placed.v1`.
   - `source`: Producer service URI (`/services/order-api`).
   - `subject`: Aggregate / partition key (`order-0193a8f2`).
   - `time`: UTC ISO-8601 timestamp (`2026-04-12T10:15:30.125Z`).
   - `correlationId`: Initial user request er ID (pure distributed flow track korar jonno).
   - `causationId`: Je exact ager event/command er karone ei event create hoyeche tar `id`. (Observability setup er jonno dekhun [Distributed Tracing](/track-13-observability/04-distributed-tracing)).
2. **Data Payload (Domain State):**
   - **Never use floating-point for money:** `19.99` float er jaygay integer minor units (`amountMinorUnits: 1999`, `currency: "USD"`) use korun.
   - **Explicit units in field names:** `timeoutMs`, `weightGrams`, `distanceMeters` — ambiguous `timeout` ba `weight` likhben na.
   - **Include aggregate version:** `aggregateVersion: 7` (monotonic counter per order) jate consumer out-of-order delivery detect korte pare.

#### Schema Versioning & Compatibility Modes

Schema evolution er core theory amra [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution) e dekhechi; EDA te er operational impact aro critical karon producer ar 10 ta consumer ekshathe deploy hoy na.

- **Backward Compatible (Consumer upgrades first):** Notun schema diye purono event read kora jay. Safe changes: notun optional field add kora (default value shoho), purono optional field delete kora.
- **Forward Compatible (Producer upgrades first):** Purono schema diye notun event read kora jay. Safe changes: notun field add kora (purono consumer unknown fields ignore korbe), default-backed optional field remove kora.
- **Full Compatible (Upgrade in any order):** Duto rule i satisfy kore — shudhu optional fields with defaults add/remove kora jay. Production Kafka ecosystem e **BACKWARD_TRANSITIVE** ba **FULL_TRANSITIVE** golden standard.
- **Breaking Changes (Expand-and-Contract):** Jodi field type change korte hoy (e.g., `string` -> `int64`) ba semantic change korte hoy (e.g., `price` tax-exclusive theke tax-inclusive), tahole kokhonoi in-place mutate korben na:
  1. **Expand:** Notun field (`totalIncludingTaxMinorUnits`) add korun ba notun event version (`order.placed.v2`) dual-publish korun.
  2. **Migrate:** Shob consumer ke `v2` (ba notun field) e migrate korun; Kafka consumer group metrics diye verify korun `v1` consumer count 0 hoyeche.
  3. **Contract:** Deprecation window (typically 30–90 days) shesh hole `v1` publish bondho korun.

### 3.5 Schema Registry Internals

Manually JSON docs share korle kono ekdin ekjon developer `amount` ke string kore deploy kore debe ar 12 ta downstream consumer midnight e crash korbe. **Schema Registry** (Confluent Schema Registry, Redpanda Schema Registry, AWS Glue Schema Registry, ba Apicurio) ei contract ke automated gatekeeper hishebe enforce kore.

#### How the Wire Format Works Under the Hood

Every message e puro schema text pathale bandwidth waste hoto. Tai Schema Registry ekta compact **5-byte wire header** use kore:

1. **Byte 0:** Magic byte (`0x00`) — indicates Schema Registry wire framing.
2. **Bytes 1–4:** Big-endian 32-bit integer `schemaId` (e.g., `0x0000002A` = schema ID 42).
3. **Bytes 5..N:** Binary Avro / Protobuf payload (ba UTF-8 JSON Schema payload).

**Runtime Lifecycle (Step-by-Step):**
1. Producer startup e (ba CI pipeline e) schema ta registry te register kore. Registry check kore notun schema ta configured compatibility rule (`BACKWARD_TRANSITIVE` / `FULL`) pass kore kina. Fail korle HTTP `409 Conflict` diye build/publish block kore dey!
2. Pass korle registry ekta immutable integer `schemaId` return kore. Producer eta local in-memory map e cache kore rakhe (zero network hop per message).
3. Kafka broker payload parse na korei raw bytes disk e append kore (zero-copy speed intact thake).
4. Consumer message receive kore first 5 bytes theke `schemaId` extract kore. Cache miss hole ekbar registry theke `GET /schemas/ids/42` fetch kore local map e cache kore, tarpor binary payload deserialize kore.

#### Subject Naming Strategies (Critical for Event Ordering!)

Schema Registry te compatibility check hoy ekta **Subject** er under e. Tin ta naming strategy ache:
- **`TopicNameStrategy` (Default):** Subject name = `<topic>-value` (e.g., `orders-value`). Limitation: ekta topic e shudhu ekta event schema rakha jay.
- **`RecordNameStrategy`:** Subject name = fully-qualified record/message name (e.g., `com.shop.OrderPlaced`). Multiple event types (`OrderPlaced`, `OrderCancelled`, `OrderShipped`) same `orders` topic e thakte pare — jeta **strict per-entity ordering** er jonno mandatory! (Karon Kafka shudhu same topic + same partition key er moddhei ordering guarantee dey).
- **`TopicRecordNameStrategy`:** Subject name = `<topic>-<recordName>`. Same topic e multiple event types allow kore abar topic-scoped compatibility isolation o dey. Production EDA te multi-event entity topic er jonno eta best choice.

### 3.6 Eventual Consistency UX

Backend e EDA implement korar por shobcheye underestimated challenge holo **frontend UX**. Jokhon write path (`POST /orders` -> `202 Accepted`) ar read path (Kafka -> Read Model DB) er moddhe 150ms–1.5s replication lag thake, tokhon traditional synchronous UI venge pore: user "Submit" click korlo, app `GET /orders` korlo, ar screen e notun order nei! User bhablo kaj hoyni, abar click korlo — double order.

Ei lag ke gracefully handle korar 4 ta proven UX engineering pattern:

1. **Optimistic UI with Explicit Pending State:**
   - Action click korar 0ms ei client local state update kore notun item ta UI te dekhay, sathe subtle spinner ba `"Confirming..."` badge.
   - Server theke `OrderConfirmed` event ashle badge green hoye jay; `OrderRejected` ashle UI rollback kore clear reason dekhay ("Card declined — retry with another card").
   - Ideal for: Likes, comments, kanban card drag-and-drop, cart updates. Never fake-confirm irreversible financial settlement!
2. **`202 Accepted` + Async Status Push (SSE / WebSocket):**
   - Write API synchronously validation + durable outbox commit kore `HTTP 202 Accepted` return kore `orderId` ar `statusUrl` shoho.
   - Client background e ekta lightweight Server-Sent Events (SSE) stream open kore (ba exponential-backoff polling kore 500ms -> 1s -> 2s, capped at 30s). Protocol trade-offs er jonno dekhun [Real-Time Communication](/track-02-networking/09-real-time-communication).
3. **Read-Your-Own-Writes (RYOW) Version Watermark:**
   - Write API response header e ekta monotonic token dey, jemon `X-Min-Aggregate-Version: 4`.
   - Client poroborti `GET /orders/123` request e `If-Min-Version: 4` pathay. Read service dekhe jodi local projection ekhono `version = 3` te thake, tahole (a) short-wait (e.g., up to 250ms) kore projection catch-up howar jonno, othoba (b) primary write DB te fallback kore fresh read dey. Consistency guarantees er theory janun [Consistency Models](/track-09-distributed-systems/03-consistency-models).
4. **Honest Intermediate States & Compensating UX:**
   - Flight booking ba e-commerce checkout e user ke `"Order received — verifying payment & stock"` dekhano 100x better than fake `"Order Confirmed!"` dekhiye 10 minute pore sorry email pathano.
   - Asynchronous failure hole compensating UX trigger korun: push notification + instant auto-refund status + one-tap retry link.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Backward-Compatible Event Contract (`order_events.proto`)

Nicher Protobuf v3 contract e CloudEvents-aligned envelope, minor-unit money representation, monotonic aggregate version, ar safe schema evolution (`reserved` field numbers) dekhano hoyeche. Ei contract ta Schema Registry te `TopicRecordNameStrategy` ar `BACKWARD_TRANSITIVE` mode e register kora jay.

```proto
syntax = "proto3";

package shop.orders.v1;

import "google/protobuf/timestamp.proto";

// Standard metadata envelope carried alongside every domain event.
message EventMetadata {
  string event_id = 1;            // UUIDv7 for idempotent consumer deduplication
  string event_type = 2;          // e.g., "shop.orders.order_placed.v1"
  string source = 3;              // Producing service URI, e.g., "/services/order-api"
  string correlation_id = 4;      // Root request trace ID across the entire workflow
  string causation_id = 5;        // event_id of the immediate trigger event/command
  google.protobuf.Timestamp occurred_at = 6;
  int64 aggregate_version = 7;    // Monotonic version per order_id to guard ordering
}

// Explicit currency + integer minor units prevent IEEE-754 float rounding bugs.
message Money {
  int64 amount_minor_units = 1;   // e.g., 150050 for 1500.50 BDT
  string currency_code = 2;       // ISO-4217 uppercase, e.g., "BDT", "USD"
}

message OrderLineItem {
  string sku = 1;
  int32 quantity = 2;
  Money unit_price = 3;
}

// Event-Carried State Transfer (ECST) payload for OrderPlaced.
message OrderPlaced {
  // Never reuse removed field numbers or names — prevents silent wire corruption.
  reserved 6;
  reserved "legacy_discount_percent";

  EventMetadata metadata = 1;
  string order_id = 2;
  string customer_id = 3;
  repeated OrderLineItem items = 4;
  Money total_amount = 5;

  // Added in v1.1: optional with zero-value default -> 100% BACKWARD & FORWARD safe.
  string promo_code = 7;
  // Added in v1.2: explicit unit in field name avoids ambiguity.
  int32 estimated_delivery_hours = 8;
}
```

**Keno eta production-ready?**
- Field `6` (`legacy_discount_percent`) remove korar poreo `reserved` kore rakha hoyeche jate future e kono engineer abar tag `6` reuse kore purono event er data corrupt na kore.
- `aggregate_version` thakay downstream ECST consumer shohojey detect korte parbe kon event ta latest.

---

### Example 2: Schema Registry Wire Framing & Idempotent ECST Consumer (TypeScript)

Nicher Node.js 20+ TypeScript code e duto core piece ache: (1) Confluent Schema Registry wire-format encoder/decoder (5-byte header + local cache + HTTP timeout), ebong (2) ekta idempotent ECST consumer je PostgreSQL read-model table e monotonic `aggregate_version` guard diye upsert kore jate duplicate ba out-of-order event state corrupt korte na pare.

```ts
import { Pool } from "pg";

const WIRE_MAGIC_BYTE = 0x00;
const WIRE_HEADER_BYTES = 5;
const REGISTRY_TIMEOUT_MS = 3_000;

export interface OrderPlacedEvent {
  metadata: {
    eventId: string;
    correlationId: string;
    causationId: string;
    aggregateVersion: number;
    occurredAt: string;
  };
  orderId: string;
  customerId: string;
  totalMinorUnits: number;
  currencyCode: string;
  status: "PENDING" | "CONFIRMED" | "CANCELLED";
}

// Minimal Schema Registry client with in-memory caching and strict timeouts.
export class SchemaRegistryClient {
  private readonly schemaCache = new Map<number, string>();

  constructor(private readonly baseUrl: string) {}

  // Frame payload with 5-byte Confluent wire header: [0x00][4-byte big-endian schemaId].
  encodeFrame(schemaId: number, payloadBytes: Buffer): Buffer {
    const header = Buffer.allocUnsafe(WIRE_HEADER_BYTES);
    header.writeUInt8(WIRE_MAGIC_BYTE, 0);
    header.writeUInt32BE(schemaId, 1);
    return Buffer.concat([header, payloadBytes]);
  }

  // Extract schemaId, verify schema exists (cached), and return raw payload slice.
  async decodeFrame(frame: Buffer): Promise<{ schemaId: number; payload: Buffer }> {
    if (frame.length < WIRE_HEADER_BYTES || frame.readUInt8(0) !== WIRE_MAGIC_BYTE) {
      throw new Error("Invalid Schema Registry wire frame: missing magic byte");
    }

    const schemaId = frame.readUInt32BE(1);
    await this.getSchemaById(schemaId);
    return { schemaId, payload: frame.subarray(WIRE_HEADER_BYTES) };
  }

  private async getSchemaById(schemaId: number): Promise<string> {
    const cached = this.schemaCache.get(schemaId);
    if (cached !== undefined) {
      return cached;
    }

    const response = await fetch(`${this.baseUrl}/schemas/ids/${schemaId}`, {
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
      headers: { Accept: "application/vnd.schemaregistry.v1+json" },
    });
    if (!response.ok) {
      throw new Error(`Schema Registry lookup failed for id=${schemaId}: HTTP ${response.status}`);
    }

    const body = (await response.json()) as { schema: string };
    this.schemaCache.set(schemaId, body.schema);
    return body.schema;
  }
}

// Idempotent ECST consumer: ignores duplicates and rejects stale out-of-order updates.
export async function applyOrderEcstEvent(pool: Pool, event: OrderPlacedEvent): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1. Deduplicate by event_id inside the same transaction as the projection write.
    const dedup = await client.query(
      `INSERT INTO processed_events (event_id, correlation_id, processed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (event_id) DO NOTHING`,
      [event.metadata.eventId, event.metadata.correlationId]
    );
    if (dedup.rowCount === 0) {
      await client.query("COMMIT");
      return false; // Duplicate delivery — safely skipped.
    }

    // 2. Monotonic version guard prevents an older event (v3) overwriting newer state (v4).
    await client.query(
      `INSERT INTO order_projections
         (order_id, customer_id, total_minor_units, currency_code, status, aggregate_version, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (order_id) DO UPDATE SET
         total_minor_units = EXCLUDED.total_minor_units,
         status            = EXCLUDED.status,
         aggregate_version = EXCLUDED.aggregate_version,
         updated_at        = EXCLUDED.updated_at
       WHERE order_projections.aggregate_version < EXCLUDED.aggregate_version`,
      [
        event.orderId,
        event.customerId,
        event.totalMinorUnits,
        event.currencyCode,
        event.status,
        event.metadata.aggregateVersion,
        event.metadata.occurredAt,
      ]
    );

    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
```

**Keno eta production-ready?**
- `SchemaRegistryClient` `AbortSignal.timeout(3_000)` use kore jate Schema Registry slow hole consumer thread forever hang na kore, ar `schemaCache` er karone 99.99% message zero network overhead e deserialize hoy.
- `processed_events` insert ar `order_projections` upsert same PostgreSQL transaction e howay crash holeo half-applied state thakbe na. Ar `WHERE order_projections.aggregate_version < EXCLUDED.aggregate_version` clause ta out-of-order stale ECST event ke silently reject kore. (Idempotency er aro pattern dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).

---

### Example 3: Eventual Consistency UX — `202 Accepted` + RYOW Watermark & SSE Stream (TypeScript)

Nicher HTTP handler ta dekhay kibhabe client ke instant `202 Accepted` diye `minVersion` token return kora hoy, ebong Read endpoint e bounded watermark wait + Server-Sent Events (SSE) push diye stale-read UX fix kora hoy.

```ts
import type { IncomingMessage, ServerResponse } from "node:http";
import { Pool } from "pg";

const RYOW_MAX_WAIT_MS = 400;
const RYOW_POLL_INTERVAL_MS = 40;
const SSE_HEARTBEAT_MS = 15_000;

interface OrderProjection {
  orderId: string;
  status: string;
  aggregateVersion: number;
}

async function fetchProjection(pool: Pool, orderId: string): Promise<OrderProjection | null> {
  const res = await pool.query(
    `SELECT order_id AS "orderId", status, aggregate_version AS "aggregateVersion"
     FROM order_projections WHERE order_id = $1`,
    [orderId]
  );
  return (res.rows[0] as OrderProjection | undefined) ?? null;
}

// GET /orders/:orderId with Read-Your-Own-Writes (RYOW) version watermark support.
export async function handleGetOrder(
  req: IncomingMessage,
  res: ServerResponse,
  pool: Pool,
  orderId: string
): Promise<void> {
  const minVersionHeader = req.headers["x-min-aggregate-version"];
  const minVersion = typeof minVersionHeader === "string" ? Number.parseInt(minVersionHeader, 10) : 0;
  const deadline = Date.now() + RYOW_MAX_WAIT_MS;

  let projection = await fetchProjection(pool, orderId);

  // Bounded wait: let async Kafka projection catch up (typically 50-150ms) without blocking long.
  while ((!projection || projection.aggregateVersion < minVersion) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RYOW_POLL_INTERVAL_MS));
    projection = await fetchProjection(pool, orderId);
  }

  if (!projection) {
    // Still propagating — instruct client to keep optimistic pending UI and listen on SSE.
    res.writeHead(202, {
      "Content-Type": "application/json",
      "Retry-After": "1",
    });
    res.end(JSON.stringify({ orderId, status: "PENDING_SYNC", streamUrl: `/orders/${orderId}/events` }));
    return;
  }

  res.writeHead(200, {
    "Content-Type": "application/json",
    "X-Aggregate-Version": String(projection.aggregateVersion),
  });
  res.end(JSON.stringify(projection));
}

// GET /orders/:orderId/events — Server-Sent Events (SSE) push for live state transitions.
export function handleOrderStatusStream(
  req: IncomingMessage,
  res: ServerResponse,
  subscribeOrderUpdates: (orderId: string, onUpdate: (p: OrderProjection) => void) => () => void,
  orderId: string
): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const unsubscribe = subscribeOrderUpdates(orderId, (update) => {
    res.write(`id: ${update.aggregateVersion}\n`);
    res.write(`event: order_status\n`);
    res.write(`data: ${JSON.stringify(update)}\n\n`);
  });

  // Periodic comment keeps reverse proxies (Nginx/ALB) from dropping idle SSE connections.
  const heartbeat = setInterval(() => {
    res.write(": heartbeat\n\n");
  }, SSE_HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
}
```

**Keno eta production-ready?**
- RYOW wait loop ta strictly `400ms` e bounded — tai Kafka consumer lag 30 second e uthe geleo API thread pool exhaust hobe na; borong cleanly `202` + `streamUrl` return kore graceful degradation korbe.
- SSE stream e 15-second heartbeat thakay load balancer (Nginx/ALB default 60s idle timeout) connection drop korbe na, ar `req.on("close")` listener memory leak prevent kore.

## 5. System Designer's Trade-offs

| Pattern / Style | Coupling Level | Throughput & Resilience | Workflow Visibility & Debugging | Data Consistency | Best Fit |
|---|---|---|---|---|---|
| **Sync REST / gRPC** | High (temporal + location + contract) | Limited by slowest downstream dependency | High (single request trace) | Immediate strong consistency | Auth checks, balance validation, CRUD with instant result |
| **Event Notification (Thin)** | Medium (callback re-introduces runtime coupling) | Moderate (callback spikes can DDoS producer) | Medium (requires correlation IDs) | Fresh on callback, eventually triggered | Sensitive PII data, rarely-fetched heavy blobs |
| **Event-Carried State Transfer (ECST)** | Low (zero runtime producer dependency) | Very High (local DB reads, autonomous consumers) | Medium (projection lag must be monitored) | Eventual consistency (local materialized copy) | High-scale read models, autonomous microservices |
| **Choreography** | Very Low (services only know events) | Very High (no central bottleneck) | Low at 5+ steps (scattered state, pinball risk) | Eventual (hard to coordinate rollbacks) | 2–4 step fan-out, cross-domain side effects (email, analytics) |
| **Orchestration** | Medium (central coordinator knows flow) | High (modern durable engines scale horizontally) | Very High (single state machine view, easy audit) | Saga eventual consistency with clean compensation | Complex 4+ step business workflows, strict timeouts & refunds |

### When to use Event-Driven Architecture
- **Fan-out side effects:** Ekta domain action theke 3+ independent downstream team (Notification, Analytics, Billing, Search Index, Fraud) trigger korte hoy.
- **Traffic bursts & load leveling:** Flash sale ba webhook burst e producer ke fast accept korte hoy ar consumers nijer capacity onujayi backpressure handle kore.
- **Cross-team autonomy:** Microservices alada team manage kore jara ekjoner downtime er karone arekjoner SLA nosto korte chay na.
- **Auditability & replay:** Historical event log theke notun consumer ba bug-fixed projection rebuild korte hoy (Kafka retention / replay).

### When NOT to use Event-Driven Architecture
- **Simple CRUD monoliths:** 1–2 ta service ar ekta PostgreSQL database thakle EDA introduce kora mane needless operational tax (Kafka cluster, Schema Registry, DLQ, distributed tracing). Start simple — dekhun [Monolith vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices).
- **Strict synchronous invariants required inline:** User er bank balance check kore ATM theke cash ber korar shomoy eventual consistency cholbe na; shekhane synchronous transaction lagbe.
- **Request-response RPC disguised as Kafka:** Jodi producer event pathiye `reply-topic` e 500ms block kore response er jonno wait kore, tahole apni Kafka er complexity niyeo REST er cheye kharap latency pacchen.

### Pros
- **Temporal & availability decoupling:** Consumer down thakleo producer 100% available thake; message broker buffer hishebe kaj kore.
- **Open-Closed extensibility:** Notun consumer (jemon ML Fraud Pipeline) zero producer code change e existing event stream e attach hote pare.
- **Independent scaling:** Read-heavy search indexer ar bursty email sender ke completely alada replica count e scale kora jay.

### Cons
- **Operational complexity:** Distributed tracing (`correlationId` + `causationId`), Dead Letter Queues (DLQ), consumer lag alerting, ar Schema Registry mandatory hoye jay.
- **Eventual consistency friction:** Frontend UX ar testing significantly harder — race conditions ar out-of-order deliveries bug toiri kore.
- **Schema governance overhead:** Ekbar event publish korle contract lifetime manage korte hoy; careless breaking changes shob consumer venge dey.

### Alternatives
- **Modular Monolith + In-Process Domain Events:** Early-stage startup e ekta DB transaction er moddhei internal event bus use kora jay; team boro hole outbox + Kafka te migrate kora shohoj.
- **Task / Work Queues (RabbitMQ, SQS, BullMQ):** Jodi multiple subscriber fan-out na lege shudhu single background worker pool e async command execute korte hoy — dekhun [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs).
- **Change Data Capture (CDC / Debezium):** Legacy database jekhane application code modify kore event emit kora kothin, shekhane DB WAL theke events stream kora — dekhun [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Event Notification Callback Storm (Self-Inflicted DDoS)
- **Symptom:** Traffic 3x barlei `Order Service` er CPU 100% hoye 503 error dey, jodio Kafka broker completely healthy ar lag kom.
- **Root cause:** `OrderPlaced` ekta thin event (shudhu `orderId`). 6 ta downstream consumer protita event peye `GET /orders/:id` call kore. 5,000 orders/sec = 30,000 synchronous read RPS direct producer DB te hit kore.
- **Fix:** High-fan-out events ke **ECST (Event-Carried State Transfer)** e convert korun jate consumers payload thekei 95% field pay. Jodi thin event mandatory hoy (e.g., PII), tahole producer er shamne Redis read-through cache ar consumer-side rate limiting/batching bosan.

### Pitfall 2: Distributed Pinball Architecture (Choreography Chaos)
- **Symptom:** Checkout flow e 1.2% orders permanently `PENDING` state e atke thake; on-call engineer 4 ghonta logs ghureo bujhte pare na kon service event drop korlo ba kon compensation trigger hoyni.
- **Root cause:** 7-step checkout workflow pure choreography te banano hoyeche kono central state tracker ba timeout watchdog chara. Ekta intermediate consumer crash kore DLQ te message pathale puro business flow silently halt hoye jay.
- **Fix:** Multi-step critical workflow (4+ steps, timeouts, rollbacks) ke **Orchestration** (Temporal / Step Functions / DB state machine) e move korun, ar shudhu bounded-context er baire choreography use korun. Protita event e `correlationId` ar `causationId` enforce kore end-to-end trace waterfall toiri korun.

### Pitfall 3: Breaking Schema Change Causing Poison-Pill Consumer Crash Loop
- **Symptom:** Producer team deploy korar 2 minute porei 4 ta consumer group e lag skyrocketing; pod logs e `DeserializationException` repeat hocche ar Kubernetes pods `CrashLoopBackOff` e jacche.
- **Root cause:** Producer developer `discount` field ta `number` theke `string` e change koreche ba required field rename koreche without Schema Registry check. Consumer offset commit korte na pere same poison-pill message bar bar retry korche.
- **Fix:** CI/CD pipeline e **Schema Registry compatibility gate** (`BACKWARD_TRANSITIVE` ba `FULL_TRANSITIVE`) add korun jate breaking PR merge na hoy. Consumer side e deserialization error ke non-retryable treat kore immediately **Dead Letter Queue (DLQ)** e route korun ar alert fire korun.

### Pitfall 4: Out-of-Order ECST Overwriting Fresh State
- **Symptom:** User order cancel korar poreo 5 second por order status abar `CONFIRMED` hoye jay, ar warehouse cancelled item ship kore dey!
- **Root cause:** `OrderConfirmed` (v2) ar `OrderCancelled` (v3) alada topic e chilo (ba partition key `orderId` na hoye random chilo). Consumer age v3 process kore `CANCELLED` likhlo, 200ms por v2 eshe blind `UPDATE orders SET status = $1` diye state overwrite kore dilo.
- **Fix:** (1) Same entity er shob lifecycle events ke same topic + same partition key (`orderId`) te publish korun (`TopicRecordNameStrategy` use kore), ar (2) protita event e monotonic `aggregateVersion` pathan ebong DB upsert e `WHERE current_version < incoming_version` guard rakhen.

### Pitfall 5: Fake-Sync UX Lying to Users Under Async Lag
- **Symptom:** Payment gateway slow thakle ba inventory oversell hole user screen e `"Order Confirmed!"` green checkmark dekhe app bondho kore; 3 minute por `"Sorry, order cancelled"` email peye brand trust nosto hoy ar chargeback bare.
- **Root cause:** Frontend `202 Accepted` response ke final business confirmation hishebe render korche, jodio actual payment capture ar stock reservation downstream consumer e ekhono pending.
- **Fix:** Honest intermediate UI state dekhan (`"Order Received — Confirming Payment"`), `202 Accepted` er sathe `minVersion` token + SSE/WebSocket live status push use korun, ar Read endpoint e bounded RYOW wait implement korun.

---

### 1-Minute Cheat Sheet

- **Events vs Commands vs Queries:** Event = immutable past-tense fact (`OrderPlaced`, pub/sub, non-rejectable); Command = imperative request (`ChargeCard`, point-to-point, rejectable); Query = sync read (`GetOrder`).
- **Thin vs Fat Events:** Thin (Event Notification) payload choto kintu high fan-out e callback DDoS kore; Fat (ECST) runtime coupling eliminate kore kintu versioning, storage, ar PII/GDPR (crypto-shredding) manage korte hoy.
- **Choreography vs Orchestration:** 2–4 step loose side effects = Choreography; 4+ step workflow with timeouts, retries, ar compensating rollbacks = Orchestration. Best practice = **Hybrid** (Orchestration inside bounded context, Choreography across contexts).
- **Event Envelope (CloudEvents):** Always separate metadata (`eventId`, `type`, `source`, `occurredAt`, `correlationId`, `causationId`, `aggregateVersion`) from domain payload.
- **Money & Units:** Never use float for currency (`amountMinorUnits` + ISO-4217 `currencyCode`); always bake units into field names (`timeoutMs`, `weightGrams`).
- **Schema Evolution:** Default to `BACKWARD_TRANSITIVE` or `FULL_TRANSITIVE` compatibility; add optional fields with defaults, `reserve` deleted Protobuf tags, and use Expand-and-Contract for breaking changes.
- **Schema Registry Wire Format:** 5-byte prefix (`0x00` magic byte + 4-byte `schemaId`), cached in memory on producer/consumer; use `TopicRecordNameStrategy` when multiple event types share one entity topic for ordering.
- **Out-of-Order Guard:** Always partition by entity ID (`orderId`) AND enforce `WHERE current_version < excluded.version` in ECST projection upserts alongside transactional `event_id` deduplication.
- **Eventual Consistency UX:** Return `202 Accepted` + `X-Min-Aggregate-Version` token, pair with bounded RYOW read waits (200–400ms) + SSE/WebSocket live status updates, and never fake-confirm pending async work.
- **No Dual Writes:** Never do `DB commit` followed by `Kafka publish` in application code — always pair EDA with the Transactional Outbox or CDC pattern ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
