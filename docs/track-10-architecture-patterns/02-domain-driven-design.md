---
title: "Domain-Driven Design"
description: "Strategic and tactical DDD: ubiquitous language, bounded contexts, context maps, aggregates, domain events, and anti-corruption layers."
---

# Domain-Driven Design

> Software er complexity beshirbhag tech stack theke ashe na, ashe business rules er ambiguity theke — ei module e amra shikhbo ki bhabe Domain-Driven Design (DDD) diye complex business logic ke clean, isolated, ar scalable architecture e convert kora jay.

**Prerequisites:** [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) · [Relational Model & Normalization](/track-04-relational-databases/01-relational-model-and-normalization) · [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta fast-growing e-commerce platform e kaj korchen. Day 1 e shob simple chilo: ekta `users` table, ekta `products` table, ar ekta `orders` table. Kintu 18 mash por business expand korlo — ekhon marketplace sellers ache, partial refunds ache, warehouse split-shipment ache, ar tax compliance rule ache. Hothat apni notice korlen apnar `Product` model e 65 ta column jome geche: SEO slug, warehouse bin weight, seller commission rate, VAT category, flash-sale stock limit, ar review rating shob ek e table e!

Ekhane duto boro problem toiri hoy:

1. **Translation Tax (Communication Breakdown):** Product manager bole "Customer jokhon order confirm korbe, inventory reserve korte hobe." Developer database e dekhe `status = 2` ar `hold_flag = true`. QA engineer ticket e likhe "Pending-locked order cancel hocche na." Protita meeting e business language theke code language e mental translation korte giye subtle bug dhuke pore.
2. **The Big Ball of Mud (Coupled God Models):** Catalog team `Product.price` er type change korle Billing team er invoice generator crash kore, karon duijon i same `products` table ar same `Product` class share kore. Ekta choto feature deploy korte 4 ta team er approval lage.

**Simple Analogy:** Ekta hospital er kotha bhabun. Ekjon manush ("Patient") ke **Emergency Room** dekhe heart rate, blood group, ar triage priority hishebe. Same manush ke **Billing Desk** dekhe insurance policy number ar outstanding balance hishebe. **Pharmacy** dekhe prescribed dosage ar allergy list hishebe. Hospital jodi shob department er jonno ekta 50-page shared form use korto, tahole Billing clerk er ekta column edit korte giye ICU doctor er chart lock hoye jeto. Hospital ta bhalo chole karon protita department er nijossho **boundary** ar nijossho **vocabulary** ache — tara shudhu `patient_id` diye coordinate kore.

**Domain-Driven Design (DDD)**, ja Eric Evans 2003 shale formalize koren, thik ei problem ta solve kore. DDD duita part e bhag kora:

- **Strategic DDD:** Pure system design level — ki bhabe business domain ke independent boundary (Bounded Context) e bhag korben, team gulo ki bhabe communicate korbe (Context Maps), ar kothay microservices ba modular monolith er seam cut korben.
- **Tactical DDD:** Code ar database transaction level — ki bhabe Entity, Value Object, Aggregate, Domain Event, ar Anti-Corruption Layer diye business invariants ke strictly enforce korben.

Bina DDD te complex system (fintech ledger, insurance underwriting, supply-chain logistics, ride-hailing dispatch) 1–2 bochorer moddhe "Anemic Domain Model" hoye jay: data classes gulo dumb getter/setter hoye thake, ar 2,000-line `OrderService` er moddhe scattered `if/else` block diye business rules manage korte hoy. Result? Ekta bug fix korle onno 3 ta jagay regression hoy, ar engineering velocity 60–70% drop kore.

## 2. Architecture & Visual Diagram

Nicher diagram e ekta e-commerce platform er **Context Map** dekhano hoyeche. Ekhane 4 ta Bounded Context ache — protita context er nijossho model, nijossho database schema, ar clear integration boundary ache.

```mermaid
flowchart LR
    subgraph Core["Core Domain"]
        OM["Order Management Context"]
        INV["Inventory Context"]
    end

    subgraph Supporting["Supporting Subdomain"]
        PAY["Billing and Payment Context"]
    end

    subgraph External["External Legacy System"]
        ERP["Legacy Warehouse ERP"]
    end

    BUS["Event Bus (Kafka)"]
    ACL["Anti-Corruption Layer (ACL)"]

    OM -- "Published Language: OrderPlaced" --> BUS
    BUS -- "Consumes: OrderPlaced" --> INV
    BUS -- "Consumes: OrderPlaced" --> PAY
    PAY -- "Published Language: PaymentCaptured" --> BUS
    BUS -- "Consumes: PaymentCaptured" --> OM
    INV -- "Customer-Supplier via ACL" --> ACL
    ACL -- "Legacy XML/RPC Adapter" --> ERP
```

**Diagram Walkthrough:**

- **Isolated Models:** `Order Management`, `Inventory`, ar `Billing and Payment` — tin jon er moddhei "Order" ba "Item" er dharona ache, kintu karo database table shared noy. `Order Management` e ekta `Order` er moddhe line items ar shipping address thake; `Billing` e same `order_id` ekta `Invoice` hishebe represent hoy jar moddhe tax line ar payment attempt thake.
- **Async Coordination via Published Language:** `Order Management` direct HTTP call diye `Inventory` ar `Billing` ke tight-couple kore na. Borong she ekta versioned Domain Event (`OrderPlaced`) Kafka te publish kore — eta ekta **Published Language** contract. (Async messaging er deep mechanics er jonno dekhun [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture).)
- **Protection via Anti-Corruption Layer (ACL):** External `Legacy Warehouse ERP` er API messy (integer status code, inconsistent field naming, XML payload). `Inventory` context direct ERP model import kore na; majhkhane ekta **ACL** adapter boshe external schema ke clean internal domain object e translate kore.

## 3. Deep Dive & Working Mechanism

DDD ke bujhte hole Strategic layer theke shuru kore Tactical layer e namte hobe. Onek team ulta kaj kore — tara shudhu Entity ar Repository pattern copy kore, kintu Bounded Context thik kore na. Ota te DDD er 80% value hariye jay.

### 3.1 Subdomains & Strategic Focus

Shob code soman valuable noy. Strategic DDD protita business area ke 3 bhaage bhag kore:

1. **Core Domain:** Jeita apnar company ke competitors theke alada kore (jemon Uber er dispatch pricing engine, ba Stripe er fraud scoring). Ekhane apnar best engineers, custom DDD modeling, ar maximum test coverage invest korte hobe.
2. **Supporting Subdomain:** Business er jonno dorkari, kintu competitive advantage noy (jemon internal seller onboarding portal ba catalog tagging). Simple modular code ba lightweight tactical patterns enough.
3. **Generic Subdomain:** Solved industry problem (jemon authentication, email delivery, PDF invoicing). Ekhane custom DDD banano pure waste — Auth0, Stripe Billing, ba SendGrid buy/integrate korun.

### 3.2 Ubiquitous Language

**Ubiquitous Language** mane holo ekta shared, unambiguous vocabulary ja domain experts (PM, finance ops, logistics leads) ar software engineers duijon i use kore — meeting e, architecture doc e, API contract e, ar exact class/method name e.

- **Bad (Technical Jargon):** `orderRepo.updateStatusFlag(id, 4)`
- **Good (Ubiquitous Language):** `order.approveForFulfillment(approvedBy)`

Jodi finance team "Chargeback" bole ar codebase e ota `DisputeRefundType3` name e thake, tahole protita incident debugging e 30–45 minute extra loss hoy. Important rule: Ubiquitous Language pure company te ekta hoy na — protita **Bounded Context** er nijossho Ubiquitous Language thake.

### 3.3 Bounded Contexts & Context Maps

**Bounded Context** holo ekta explicit semantic boundary jar bhitore ekta specific domain model ar tar Ubiquitous Language 100% consistent thake. Bounded Context er baire same word er mane alada hote pare.

Example: "Account" shobdo ta:
- **Identity Context** e `Account` mane email, password hash, MFA status.
- **Ledger Context** e `Account` mane double-entry chart of accounts, currency, available balance.
- **CRM Context** e `Account` mane enterprise B2B client, account manager, renewal date.

System design er bhashay, ekta well-designed Bounded Context holo ekta [Modular Monolith](/track-10-architecture-patterns/01-monolith-vs-microservices) module ba ekta Microservice er natural boundary.

Jokhon duto Bounded Context ke integrate korte hoy, tokhon **Context Map** patterns tader organizational ar technical relationship define kore:

1. **Shared Kernel:** Duto tightly cooperating team ekta choto shared library (jemon common `Money` ba `TenantId` package) share kore. Risk: breaking change ek team korle onno team break hoy — tai kernel ke ultra-small rakhte hoy.
2. **Customer-Supplier:** Upstream team (Supplier) downstream team (Customer) er need prioritize kore API evolve kore. Automated contract tests (Pact/OpenAPI) diye breakage prevent kora hoy.
3. **Conformist:** Downstream team er kono negotiation power nei (jemon Facebook Ads API ba government tax portal). Downstream blindly upstream er model accept kore, karon translation er cost er cheye conform kora shosta.
4. **Open Host Service (OHS) + Published Language:** Upstream ekta clean, versioned public protocol (REST/gRPC/Protobuf/JSON Schema) expose kore jeno 10+ downstream consumers easily integrate korte pare (dekhun [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)).
5. **Anti-Corruption Layer (ACL):** Downstream upstream er messy model ke nijer domain e dhukte dey na — ekta dedicated translation layer rakhe.
6. **Separate Ways:** Integration er cost benefit er cheye beshi hole duita context completely decoupled thake (kono shared API ba event nei).

### 3.4 Tactical Building Blocks: Entities, Value Objects & Aggregates

Bounded Context er bhitore code design korar jonno Tactical DDD 3 ta core building block dey:

- **Entity:** Jar nijossho unique identity (`OrderId`, `AccountId`) ache ja time er sathe change hoy na, jodio tar attributes change hote pare. Duto `Customer` er nam "Rahim" holeo tader `customerId` alada mane tara duijon alada entity.
- **Value Object:** Jar kono identity nei — she shudhu tar attribute value diye defined, ar she **immutable**. Example: `Money(amount: 5000, currency: "BDT")`, `EmailAddress`, `ShippingAddress`, `DateRange`. Duto `Money(5000, "BDT")` completely interchangeable. Immutable howay thread-safe, zero side-effect, ar domain logic (jemon `money.add(other)` currency mismatch check) value object er bhitorei thake.
- **Aggregate & Aggregate Root:** Aggregate holo related Entities ar Value Objects er ekta cluster jake data modification er jonno **single atomic unit** hishebe treat kora hoy. Protita Aggregate er exactly ekta **Aggregate Root** (ekta Entity) thake. External code kokhono Aggregate er bhitore thaka child entity (jemon `OrderLine`) direct modify korte parbe na — shob mutation Aggregate Root (`Order.addItem(...)`) er maddhomei hote hobe.

Keno? Karon Aggregate Root **invariants** (business rules jeigulo protita transaction er sheshe 100% true thaktei hobe) enforce kore. Example invariant: *"Ekta Order er total line items value kokhono customer er max order limit exceed korte parbe na, ar confirmed order e notun item add kora jabe na."*

### 3.5 Vaughn Vernon's 4 Aggregate Design Rules

Production e DDD fail korar #1 karon holo massive, bloated Aggregates banano. Vaughn Vernon er 4 ta rule follow korle lock contention ar performance collapse avoid kora jay:

1. **Rule 1 — Protect True Invariants in Consistency Boundaries:** Shudhu sei data guloi ekta Aggregate e rakhun jader immediate, atomic ACID consistency dorkar. Jodi duto entity er moddhe kono strict same-transaction rule na thake, tader ek Aggregate e dhokaben na.
2. **Rule 2 — Design Small Aggregates:** 70% aggregates shudhu Root entity + koyekta Value Object niye toiri howa uchit. Boro Aggregate (jemon ekta `Customer` aggregate jar bhitore tar lifetime er 5,000 ta `Order` load kora hoy) hydrate korte 400ms+ lagbe, memory bloat korbe, ar duita concurrent request same customer edit korle constant optimistic lock conflict throw korbe.
3. **Rule 3 — Reference Other Aggregates by Identity Only:** `Order` er bhitore direct `Customer` object reference na rekhe shudhu `customerId: CustomerId` rakhun. Ete ORM (Hibernate/Prisma/TypeORM) accidental N+1 query ba massive object graph fetch korte pare na, ar future e `Customer` alada microservice e move kora trivial hoy.
4. **Rule 4 — Use Eventual Consistency Outside the Boundary:** Ekta single database transaction e **shudhu ekta Aggregate** modify korun. Onno Aggregate (same context ba different context e) update korar dorkar hole **Domain Event** publish korun ar async handler (ba [Saga](/track-09-distributed-systems/07-distributed-transactions-sagas)) diye eventually consistent update korun.

**Concurrency Math:** Dhorun ekta flash sale e ekta `Product` aggregate e per second 200 ta concurrent order try korche. Apni jodi `Order` ar `InventoryItem` ke same Aggregate ba same DB lock e rakhen, tahole row-level lock queue bere p99 latency 35ms theke 1,800ms e jump korbe. Alada Aggregate + Optimistic Concurrency Control (`version` column check — dekhun [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)) use korle lock duration sub-millisecond e name.

### 3.6 Domain Events & Reliable Dispatch

**Domain Event** holo domain e ghote jawa kono important business fact er immutable record. Naming shobshomoy **past tense** e hoy: `OrderConfirmed`, `PaymentDeclined`, `InventoryReserved` (kokhono `ConfirmOrder` noy — ota Command).

Ekta classic production trap holo **Dual-Write Problem**:
1. Application PostgreSQL e `Order` save korlo (commit succeeded).
2. Next line e Kafka te `OrderConfirmed` publish korte giye network timeout holo.
3. Result: Order confirmed, kintu Warehouse konodin shipment event pelo na!

**Solution:** Aggregate root in-memory te domain events collect kore (`order.pullDomainEvents()`). Repository jokhon Aggregate ke database e persist kore, **exact same ACID transaction** er moddhe event gulo ekta `outbox_events` table e insert kore. Alada ekta relay worker (ba Debezium CDC) `outbox_events` theke Kafka te at-least-once delivery guarantee shoho publish kore. Full mechanics er jonno dekhun [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc).

**Domain Event vs Integration Event:**
- **Domain Event:** Bounded Context er internal vocabulary, rich domain payload, internal side-effects trigger kore.
- **Integration Event:** Public contract (versioned schema, jemon `orders.order_confirmed.v1`) ja context boundary cross kore onno teams er kache jay. Internal domain model refactor korleo integration event contract stable thake.

```mermaid
sequenceDiagram
    participant Client as API Client
    participant App as Order App Service
    participant Agg as Order Aggregate
    participant DB as PostgreSQL (Order + Outbox)
    participant Relay as Outbox Relay / Kafka
    participant Inv as Inventory Context

    Client->>App: POST /orders/ord-42/confirm
    App->>DB: Load Order ord-42 (version 3)
    DB-->>App: Order rows + line items
    App->>Agg: order.confirm(confirmedAt)
    Agg->>Agg: Check invariants and record OrderConfirmed
    App->>DB: BEGIN TX - UPDATE orders WHERE version=3 + INSERT outbox_events
    DB-->>App: COMMIT OK (version 4)
    App-->>Client: 200 OK
    Relay->>DB: Poll unpublished outbox_events
    Relay->>Inv: Publish orders.order_confirmed.v1
    Inv->>Inv: Deduplicate by event_id and reserve stock
```

### 3.7 Anti-Corruption Layer (ACL) Mechanics

Legacy system ba third-party vendor er sathe integrate korar shomoy tader data model prayi ugly hoy: cryptic status codes (`ST_99`), mixed date formats, god-object payloads, ba broken naming. Apni jodi oi payload direct apnar domain service e pass koren, tahole legacy er technical debt apnar clean domain ke corrupt kore felbe.

Ekta **Anti-Corruption Layer** tin-ta lightweight component niye kaaj kore:
1. **Facade / Client Adapter:** External protocol handle kore (SOAP/XML, legacy REST, retries, strict timeout jemon `3000ms`, circuit breaker).
2. **Translator / Mapper:** External DTO ke validate kore apnar Bounded Context er clean Value Objects ar Entities e convert kore (invalid legacy data dhukle early reject kore).
3. **Domain Interface (Port):** Apnar core domain shudhu ekta clean interface (jemon `WarehouseGateway`) chine — legacy ERP er kono import core domain e thake na (eta directly connect hoy [Clean & Hexagonal Architecture](/track-10-architecture-patterns/03-clean-hexagonal-architecture) er sathe).

ACL migration er shomoy o life-saver: [Strangler Fig](/track-10-architecture-patterns/09-legacy-migration-strangler-fig) migration e notun Bounded Context er shamne ACL boshale legacy database rewrite korar poreo core domain e ek line o change korte hoy na.

## 4. Practical Examples (Code / SQL / Config)

Ekhon amra 3 ta production-style example dekhbo: (1) TypeScript e strict Value Objects ar `Order` Aggregate Root, (2) PostgreSQL 16 e Optimistic Locking + Outbox schema, ar (3) Legacy ERP theke clean domain model e translate korar Anti-Corruption Layer.

### Example 1: TypeScript Aggregate Root, Value Objects & Domain Events

Nicher code e dekhun ki bhabe `Money` Value Object currency safety guarantee kore, ar `Order` Aggregate Root tar invariants (`MAX_LINE_ITEMS`, `MAX_ORDER_TOTAL_MINOR`, state machine check) enforce kore domain event emit korche. Kono public setter nei — shob change Ubiquitous Language method diye hoy.

```ts
// Domain constants — avoid magic numbers in business invariants
const MAX_LINE_ITEMS = 50;
const MAX_ORDER_TOTAL_MINOR = 50_000_000; // 500,000.00 in minor units (paisa/cents)

export type CurrencyCode = "BDT" | "USD";
export type OrderStatus = "DRAFT" | "CONFIRMED" | "CANCELLED";

// Immutable Value Object: equality by value, zero side effects
export class Money {
  private constructor(
    public readonly amountMinor: number,
    public readonly currency: CurrencyCode
  ) {}

  static of(amountMinor: number, currency: CurrencyCode): Money {
    if (!Number.isInteger(amountMinor) || amountMinor < 0) {
      throw new Error(`Invalid minor amount: ${amountMinor}`);
    }
    return new Money(amountMinor, currency);
  }

  add(other: Money): Money {
    if (this.currency !== other.currency) {
      throw new Error(`Currency mismatch: ${this.currency} vs ${other.currency}`);
    }
    return Money.of(this.amountMinor + other.amountMinor, this.currency);
  }

  multiply(qty: number): Money {
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new Error(`Quantity must be a positive integer, got ${qty}`);
    }
    return Money.of(this.amountMinor * qty, this.currency);
  }
}

// Immutable Domain Event named in past tense
export interface OrderConfirmedEvent {
  readonly eventId: string;
  readonly eventType: "orders.order_confirmed.v1";
  readonly aggregateId: string;
  readonly customerId: string;
  readonly totalMinor: number;
  readonly currency: CurrencyCode;
  readonly occurredAt: string;
}

export interface OrderLine {
  readonly sku: string;
  readonly quantity: number;
  readonly unitPrice: Money;
}

// Aggregate Root: single consistency boundary for Order + OrderLines
export class Order {
  private readonly lines: OrderLine[] = [];
  private readonly domainEvents: OrderConfirmedEvent[] = [];

  private constructor(
    public readonly id: string,
    public readonly customerId: string, // Reference other aggregate by ID only
    public readonly currency: CurrencyCode,
    private status: OrderStatus,
    private version: number
  ) {}

  static createDraft(id: string, customerId: string, currency: CurrencyCode): Order {
    return new Order(id, customerId, currency, "DRAFT", 0);
  }

  addLineItem(sku: string, quantity: number, unitPrice: Money): void {
    if (this.status !== "DRAFT") {
      throw new Error(`Cannot modify order ${this.id} in status ${this.status}`);
    }
    if (this.lines.length >= MAX_LINE_ITEMS) {
      throw new Error(`Order ${this.id} exceeds max ${MAX_LINE_ITEMS} line items`);
    }
    if (unitPrice.currency !== this.currency) {
      throw new Error(`Line item currency ${unitPrice.currency} != order ${this.currency}`);
    }

    const lineSubtotal = unitPrice.multiply(quantity);
    const projectedTotal = this.calculateTotal().add(lineSubtotal);
    if (projectedTotal.amountMinor > MAX_ORDER_TOTAL_MINOR) {
      throw new Error(`Order ${this.id} exceeds max allowed total`);
    }

    this.lines.push({ sku, quantity, unitPrice });
  }

  confirm(eventId: string, now: Date): void {
    if (this.status !== "DRAFT") {
      throw new Error(`Order ${this.id} cannot be confirmed from ${this.status}`);
    }
    if (this.lines.length === 0) {
      throw new Error(`Order ${this.id} cannot be confirmed with zero items`);
    }

    const total = this.calculateTotal();
    this.status = "CONFIRMED";

    // Record event internally; repository persists it in the same DB transaction
    this.domainEvents.push({
      eventId,
      eventType: "orders.order_confirmed.v1",
      aggregateId: this.id,
      customerId: this.customerId,
      totalMinor: total.amountMinor,
      currency: total.currency,
      occurredAt: now.toISOString(),
    });
  }

  calculateTotal(): Money {
    return this.lines.reduce(
      (acc, line) => acc.add(line.unitPrice.multiply(line.quantity)),
      Money.of(0, this.currency)
    );
  }

  getVersion(): number {
    return this.version;
  }

  // Drain events after atomic persistence in repository
  pullDomainEvents(): readonly OrderConfirmedEvent[] {
    return this.domainEvents.splice(0, this.domainEvents.length);
  }
}
```

**Banglish Explanation:** Ekhane `Order` nijer state nije protect korche. Kono developer bhul kore `order.status = "CONFIRMED"` set korte parbe na — take `order.confirm(...)` call kortei hobe, ja empty order ba double-confirm automatically block kore. Ar `customerId` shudhu string ID (Vernon's Rule 3), pura `Customer` object noy.

### Example 2: PostgreSQL 16 Schema — Optimistic Locking & Transactional Outbox

Nicher SQL schema ta `Order` Aggregate er atomic persistence ar reliable Domain Event dispatch guarantee kore. `version` column diye optimistic concurrency control kora hoyeche, ar `outbox_events` table same transaction e event save kore.

```sql
-- Dedicated schema per Bounded Context enforces database isolation
CREATE SCHEMA IF NOT EXISTS order_context;

CREATE TABLE order_context.orders (
    order_id      UUID PRIMARY KEY,
    customer_id   UUID NOT NULL, -- Logical reference only; no cross-context FK
    currency      CHAR(3) NOT NULL CHECK (currency IN ('BDT', 'USD')),
    status        VARCHAR(16) NOT NULL CHECK (status IN ('DRAFT', 'CONFIRMED', 'CANCELLED')),
    total_minor   BIGINT NOT NULL CHECK (total_minor >= 0),
    version       INTEGER NOT NULL DEFAULT 0, -- Optimistic concurrency token
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_context.order_lines (
    order_id         UUID NOT NULL REFERENCES order_context.orders(order_id) ON DELETE CASCADE,
    sku              VARCHAR(64) NOT NULL,
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
    PRIMARY KEY (order_id, sku)
);

-- Transactional Outbox: written in the exact same ACID transaction as orders
CREATE TABLE order_context.outbox_events (
    event_id       UUID PRIMARY KEY,
    aggregate_type VARCHAR(64) NOT NULL,
    aggregate_id   UUID NOT NULL,
    event_type     VARCHAR(128) NOT NULL,
    payload        JSONB NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at   TIMESTAMPTZ NULL
);

-- Partial index keeps outbox polling fast (only scans unpublished rows)
CREATE INDEX idx_outbox_unpublished
    ON order_context.outbox_events (created_at ASC)
    WHERE published_at IS NULL;

-- Atomic save example: fails with 0 updated rows if concurrent TX modified version
-- Application checks rowCount === 1; if 0, raises OptimisticConcurrencyError
UPDATE order_context.orders
SET status = 'CONFIRMED',
    total_minor = 125000,
    version = version + 1,
    updated_at = NOW()
WHERE order_id = '550e8400-e29b-41d4-a716-446655440000'
  AND version = 3;
```

**Banglish Explanation:** Notice korun `customer_id` te kono cross-context Foreign Key constraint nei — karon `Customer` alada Bounded Context (ar future e alada database instance) e thake. Ar `WHERE version = 3` condition ensure kore je duita parallel HTTP request jodi same order confirm korte chay, tahole ekta succeed korbe ar second ta `0 rows affected` peye safely conflict retry/reject korbe (lost update zero!).

### Example 3: Anti-Corruption Layer (ACL) for Legacy Warehouse ERP

Dhorun ekta 12-bochor purono ERP API shipment status dey odd field names (`SHP_REF_NO`, `STAT_CD: 40`, `WT_GMS: "1250"`) diye. Nicher ACL adapter ta timeout-safe HTTP fetch kore, strict mapping chalay, ar clean domain model return kore jate `Order Management` context konodin legacy schema na chine.

```ts
// Domain-side Port & clean model (lives inside core domain — zero ERP terms)
export type ShipmentState = "PENDING" | "DISPATCHED" | "DELIVERED" | "FAILED";

export interface ShipmentStatus {
  readonly orderId: string;
  readonly trackingCode: string;
  readonly state: ShipmentState;
  readonly weightGrams: number;
}

export interface WarehouseGateway {
  fetchShipmentStatus(orderId: string): Promise<ShipmentStatus>;
}

// Raw external wire payload from Legacy ERP (isolated strictly inside ACL)
interface LegacyErpShipmentDto {
  readonly SHP_REF_NO?: string;
  readonly ORD_EXT_KEY?: string;
  readonly STAT_CD?: number;
  readonly WT_GMS?: string;
}

const ERP_TIMEOUT_MS = 2_500;

// Explicit lookup map prevents leaking cryptic numeric status codes into domain
const LEGACY_STATUS_MAP: Readonly<Record<number, ShipmentState>> = {
  10: "PENDING",
  20: "PENDING",
  40: "DISPATCHED",
  60: "DELIVERED",
  99: "FAILED",
};

export class LegacyErpWarehouseAcl implements WarehouseGateway {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string
  ) {}

  async fetchShipmentStatus(orderId: string): Promise<ShipmentStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ERP_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${this.baseUrl}/erp/v1/shp?extKey=${encodeURIComponent(orderId)}`,
        {
          headers: { "X-Legacy-Key": this.apiKey, Accept: "application/json" },
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        throw new Error(`Legacy ERP HTTP ${response.status} for order ${orderId}`);
      }

      const raw = (await response.json()) as LegacyErpShipmentDto;
      return this.translateToDomain(orderId, raw);
    } finally {
      clearTimeout(timer);
    }
  }

  // Translator: validates and converts dirty external DTO into clean domain model
  private translateToDomain(orderId: string, raw: LegacyErpShipmentDto): ShipmentStatus {
    if (!raw.SHP_REF_NO || raw.STAT_CD === undefined) {
      throw new Error(`Malformed ERP payload for order ${orderId}`);
    }

    const mappedState = LEGACY_STATUS_MAP[raw.STAT_CD];
    if (!mappedState) {
      throw new Error(`Unknown ERP status code ${raw.STAT_CD} for order ${orderId}`);
    }

    const parsedWeight = Number.parseInt(raw.WT_GMS ?? "", 10);
    if (!Number.isFinite(parsedWeight) || parsedWeight < 0) {
      throw new Error(`Invalid ERP weight "${raw.WT_GMS}" for order ${orderId}`);
    }

    return {
      orderId,
      trackingCode: raw.SHP_REF_NO.trim(),
      state: mappedState,
      weightGrams: parsedWeight,
    };
  }
}
```

**Banglish Explanation:** Jodi 6 mash por company Legacy ERP fele diye notun Shopify/Shippo warehouse API te migrate kore, tahole apni shudhu `LegacyErpWarehouseAcl` replace kore `ShippoWarehouseAcl` boshaben. Core `Order` domain er ekta line o touch korte hobe na!

## 5. System Designer's Trade-offs

DDD silver bullet noy. Over-engineering ekta simple CRUD app ke 3x slow down kore dey, abar complex financial system e DDD skip korle 1 bochorer moddhe unmaintainable rewrite e jete hoy.

| Modeling Approach | Domain Complexity Fit | Boilerplate & Learning Curve | Data Consistency Model | Team Autonomy & Scaling | Typical Use Case |
|---|---|---|---|---|---|
| **Transaction Script (Procedural)** | Low (CRUD, linear flows) | Very low (hours to onboard) | Direct SQL ACID transactions | Low (shared tables couple teams) | Admin panels, simple webhooks, MVP prototypes |
| **Active Record (ORM Models)** | Low to Medium | Low (built into Rails/Django/Prisma) | Table-row ACID | Low to Medium (model bloat over time) | Content sites, SaaS billing CRUD, startups |
| **Strategic DDD Only (Modular Boundaries)** | Medium to High | Medium (architecture alignment) | Per-module DB schema + events | High (clear team ownership) | Growing modular monoliths, B2B SaaS |
| **Full Strategic + Tactical DDD** | High (rich invariants, multi-team) | High (Aggregates, VOs, ACL, Events) | Per-Aggregate ACID + cross-context eventual | Very High (independent services/teams) | Fintech ledgers, ride-hailing, e-commerce core |
| **DDD + CQRS + Event Sourcing** | Very High (audit trail, complex reads) | Very High (event versioning, projections) | Append-only event log + eventual read models | Very High (independent read/write scale) | Banking core, trading engines, collaborative apps |

### When to use
- Apnar domain e intricate business rules ar state transitions ache (jemon multi-currency ledger, booking seat allocation, insurance claim underwriting — dekhun [Payment System](/track-15-case-studies/10-payment-system)).
- 3+ engineering teams ek e product e kaj korche ar shared database schema r karone constant merge conflict ba deployment lock hocche.
- System tar expected lifetime 3+ bochor, ar business requirements frequently evolve korbe.
- Legacy monolith ke step-by-step clean architecture e break korte hocche (ACL + Bounded Contexts).

### When NOT to use
- Early-stage MVP jekhane product-market fit ekhono prove hoyni — domain bujhar age boundary freeze korle wrong boundaries toiri hobe.
- Simple CRUD back-office tools, reporting dashboards, ba thin data-pipeline ETL jobs jekhane kono complex invariant nei.
- Small 2–3 engineer team jar domain straightforward — full Tactical DDD (separate DTOs, Mappers, Factories, Aggregates) shudhu delivery speed komabe.

### Pros
- **Shared Clarity:** Ubiquitous Language business ar engineering er communication gap drastic komay.
- **Localized Change:** Ekta Bounded Context e schema refactor korle onno 5 ta team break hoy na.
- **Bug Prevention by Design:** Value Objects ar Aggregate invariants illegal state ke compile-time ba domain-boundary tei impossible kore dey.
- **Clean Microservice Seams:** Modular Monolith theke Microservices e extract kora painless hoy karon Bounded Context already isolated.

### Cons
- **High Upfront Modeling Cost:** Wrong Bounded Context boundary katle cross-service chatty calls ar distributed transactions er nightmare shuru hoy.
- **Eventual Consistency Friction:** Cross-aggregate rules immediately consistent hoy na — UI te loading/pending state ar backend e idempotent event consumers (dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)) build korte hoy.
- **Mapping Boilerplate:** Domain Entity, Persistence Model, ar API DTO separate rakhle extra mapping code maintain korte hoy.

### Alternatives
- **Transaction Script + Clean Validation:** Simple service functions + Zod/JSON Schema validation + raw SQL. Low complexity apps er jonno best ROI.
- **Functional Core, Imperative Shell:** Pure functions diye business rules lekha without heavy OOP Aggregate/Repository ceremony — Go ba functional TypeScript team er jonno popular lightweight alternative.
- **CQRS / Event Sourcing:** Jokhon DDD er sathe strict audit log ba heavy read/write asymmetry dorkar hoy (covered in [CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: The God Aggregate (Hydrating Unbounded Collections)
- **Symptom:** Checkout ba customer profile endpoint er p99 latency prothom 3 mash 45ms chilo, 1 bochor por 1,400ms e uthe geche ar frequent `OptimisticLockException` throw korche.
- **Root cause:** Developer `Customer` Aggregate er bhitore `orders: Order[]` collection rekhe diyeche. Power users er 2,000+ order thakay protita update e 2,000 rows load hocche, ar parallel order placement same `Customer` row te version collision korche.
- **Fix:** Vernon's Rule 2 & 3 apply korun — `Order` ke nijossho independent Aggregate Root banan, ar shudhu `customerId` foreign reference rakhun. Aggregate size bounded rakhun (typical target: under 50–100 child rows).

### Pitfall 2: Anemic Domain Model Disguised as DDD
- **Symptom:** Folder structure e `entities/`, `value-objects/`, `repositories/` shob ache, kintu business rules 1,500-line `OrderService` er moddhe choriye ache. Same discount rule 3 ta service e 3 bhabe lekha, jar fole billing mismatch hoy.
- **Root cause:** Entities gulo dumb data bags (public getters/setters) hoye geche; team OOP/DDD folders copy korche kintu behavior ke data er sathe encapsulate koreni.
- **Fix:** Public setters remove korun. Protita state transition ke explicit domain method (`order.applyVoucher(...)`, `order.cancel(reason)`) e move korun jate invariant bypass kora impossible hoy.

### Pitfall 3: Distributed Monolith via Shared Database
- **Symptom:** 6 ta microservice banano hoyeche Bounded Context er name e, kintu `BillingService` direct `order_context.orders` table e SQL `JOIN` chalay. `OrderService` ekta column rename korar shathe shathe production e billing down hoye gelo.
- **Root cause:** Logical context boundary draw kora hoyeche kintu data ownership enforce kora hoyni — shared DB silently tight coupling create korche.
- **Fix:** Protita Bounded Context er dedicated DB schema (minimum) ba separate DB instance + restricted DB user permissions din. Cross-context data shudhu versioned API ba Published Language Domain Events diye share korun.

### Pitfall 4: Dual-Write Inconsistency on Domain Events
- **Symptom:** 0.2% orders database e `CONFIRMED` dekha jacche, kintu kono warehouse shipment ba confirmation email trigger hoyni — customer support ticket bhorti hoye jacche.
- **Root cause:** Code prothom e DB transaction commit kore, tarpor `kafka.produce()` call kore. Process crash, pod eviction, ba broker blip hole DB commit theke jay kintu event haraye jay.
- **Fix:** **Transactional Outbox Pattern** use korun — Domain Events ke same ACID transaction e `outbox_events` table e save korun, ar async relay worker diye broker e deliver korun. Downstream consumers ke `event_id` diye idempotent banan.

### Pitfall 5: Entity-per-Microservice Over-Fragmentation
- **Symptom:** Ekta simple "Place Order" request complete korte 9 ta synchronous internal RPC call lage (`UserService`, `AddressService`, `CartService`, `PriceService`, `TaxService`, `CouponService`), ar p99 latency 900ms cross kore.
- **Root cause:** Team "Bounded Context" ke "Single Database Table" bhebe bhul koreche. Cohesive business capabilities ke alada service e bhenge network hop multiply kore diyeche.
- **Fix:** Bounded Context define korun **business capability ar linguistic boundary** onujayi, table count onujayi noy. High-cohesion entities (`Order` + `OrderLine` + `OrderPricing`) ek e Bounded Context e rakhun.

### 1-Minute Cheat Sheet

- **Strategic before Tactical:** Prothome Core/Supporting/Generic subdomains ar Bounded Contexts identify korun; Entities/Aggregates pore ashbe.
- **Ubiquitous Language:** Business stakeholders ar code e exact same domain terms use korun — mental translation bondho korun.
- **Bounded Context = Model Boundary:** Same term ("Account", "Product") alada context e alada model ar alada DB schema pabe.
- **Entity vs Value Object:** Entity identity diye defined ar mutable; Value Object value diye defined, **immutable**, ar self-validating (`Money`, `Email`).
- **Aggregate = Transaction Boundary:** Ekta ACID transaction e exactly ekta Aggregate modify korun; Root diye shob invariant enforce korun.
- **Reference by ID Only:** Onno Aggregate ke object graph diye noy, shudhu tar ID (`customerId`) diye reference korun.
- **Small Aggregates Win:** Unbounded child lists avoid korun — lock contention ar hydration latency low rakhun, concurrency er jonno optimistic locking (`version`) use korun.
- **Past-Tense Domain Events + Outbox:** Cross-aggregate coordination er jonno eventual consistency use korun (`OrderConfirmed`), ar dual-write bug thekate Transactional Outbox diye publish korun.
- **Anti-Corruption Layer (ACL):** External ba legacy system er messy schema ke dedicated adapter + translator diye core domain theke 100% isolate rakhun.
- **Skip DDD for Simple CRUD:** Core complex domain e full DDD invest korun; generic/simple CRUD module e lean Transaction Script ba Active Record use korun.
