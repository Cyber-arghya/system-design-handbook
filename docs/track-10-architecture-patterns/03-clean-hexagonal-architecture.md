---
title: "Clean & Hexagonal Architecture"
description: "Decouple core business logic from databases, frameworks, and HTTP using Ports & Adapters, Dependency Inversion, and testable layers."
---

# Clean & Hexagonal Architecture

> Framework, ORM, ba database bodlaleo jeno apnar core business logic e ekta line o hat dite na hoy — ei module e amra Layered Architecture, Ports and Adapters, Dependency Inversion, ar layer-by-layer testing strategy shikhbo.

**Prerequisites:** [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) · [Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta fintech checkout service banachhen. First month e Express ar Prisma diye 15 ta route likhe production e launch kore dilen. Shob fast chilo. Kintu 18 mash por business bollo:

- Stripe er pashe local payment gateway SSLCommerz ar bKash add korte hobe.
- Order creation shudhu REST API theke noy, ekhon Kafka consumer ar internal gRPC endpoint thekeo trigger hobe.
- PostgreSQL er hot table ta read-heavy hoye geche — reporting query gulo read replica ba Redis cache e offload korte hobe.

Apni jokhon code khule dekhlen, tokhon dekhen `OrderController` er bhitorei Prisma query, Stripe SDK call, tax calculation, ar `res.status(400).json(...)` shob ekshathe mishe ache. Ekta discount rule test korar jonno apnake real PostgreSQL database spin up korte hoy, HTTP server start korte hoy, ar Stripe API mock korte hoy. Ekta simple unit test suite run hote 4 minute time ney, ar ekta ORM major version upgrade korte gele 120 ta file e hat dite hoy.

### Simple Analogy: Universal Power Socket and Plug Adapters

Apnar laptop er mother-board ki jane electricity coal power plant theke ashche naki solar panel theke? Jane na. Laptop shudhu ekta standard DC voltage expect kore — etai tar **Port**. UK te gele UK plug adapter lagan, Bangladesh e ashle 3-pin adapter lagan, ar flight e USB-C PD adapter lagan. Power source ar wall socket (infrastructure) jotoi change hok, laptop er internal circuit (core business logic) ekdom untouched thake.

Hexagonal Architecture (Ports and Adapters) ar Clean Architecture thik ei philosophy tai software e apply kore: **Business logic hobe apnar application er center, ar database, web framework, message broker, third-party API shob hobe replaceable plugin (Adapter).**

### What Breaks Without Architectural Boundaries?

- **Database-Driven Design:** Domain model gulo SQL table er mirror hoye jay. ORM decorator (`@Entity`, `gorm:"..."`) core business rules er shathe tightly coupled thake, tai [Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations) korle business code venge jay.
- **Framework Lock-in & Upgrade Paralysis:** Web framework er `Request` / `Response` object jodi service layer e pass koren, tahole HTTP chara CLI worker ba Kafka consumer theke shei logic reuse kora impossible hoye pore.
- **Slow, Flaky Test Suites:** Business logic verify korte DB container ar network mock lagle test feedback loop 50ms theke 45 seconds e chole jay. Developer ra test likha bondho kore dey, ar production bug rate bere jay.
- **Big Ball of Mud:** Feature velocity prothom 3 mash high thakleo, 12 mash por ekta choto change korte 5 ta unrelated module break kore.

Real-world production systems — jemon Stripe er ledger core, Shopify er modular monolith, ba modern Go/TypeScript payment gateways — ei pattern use kore jate business invariants 5–10 bochor survive kore, jokhon infrastructure stack proti 2–3 bochore evolve hoy.

## 2. Architecture & Visual Diagram

Traditional 3-tier Layered Architecture e dependency upore theke niche name: Presentation depends on Business, ar Business depends on Database. Ete database change hole business layer o compile error khay. Hexagonal ar Clean Architecture ei arrow ta ulte dey — shob dependency **baire theke bhitore** (towards the core domain) point kore.

```mermaid
flowchart LR
    subgraph Driving["Driving Adapters (Inbound)"]
        HTTP["REST API Handler"]
        GRPC["gRPC Server"]
        KAFKA["Kafka Consumer"]
    end

    subgraph Core["Application Core (Zero External Deps)"]
        INPORT["Inbound Port (Use Case Interface)"]
        USECASE["Use Case / Application Service"]
        DOMAIN["Domain Entities & Value Objects"]
        OUTPORT["Outbound Port (Repository / Gateway Interface)"]
        INPORT --> USECASE
        USECASE --> DOMAIN
        USECASE --> OUTPORT
    end

    subgraph Driven["Driven Adapters (Outbound)"]
        PG["PostgreSQL Adapter"]
        PAY["Stripe / bKash Adapter"]
        EVENT["Outbox Event Publisher"]
    end

    HTTP --> INPORT
    GRPC --> INPORT
    KAFKA --> INPORT

    PG -.->|"implements"| OUTPORT
    PAY -.->|"implements"| OUTPORT
    EVENT -.->|"implements"| OUTPORT
```

### Diagram Walkthrough

1. **Left Side — Driving (Primary) Adapters:** Egulo external actor der (browser, mobile app, Kafka topic, CLI cron) input niye domain-friendly command/DTO te convert kore ar **Inbound Port** call kore.
2. **Center — Application Core:** Ekhane kono framework (`express`, `gin`), ORM (`prisma`, `gorm`), ba HTTP status code thake na. `Use Case` business workflow orchestrate kore, `Domain Entities` business invariants enforce kore (jemon "negative refund amount allowed na"), ar external world er shathe kotha bolar jonno shudhu **Outbound Port** interface call kore.
3. **Right Side — Driven (Secondary) Adapters:** Egulo solid arrow diye core ke call kore na; borong **dashed arrow ("implements")** diye core er define kora Outbound Port interface implement kore. Mane PostgreSQL adapter core ke chine, kintu core PostgreSQL ke chine na.

## 3. Deep Dive & Working Mechanism

### 3.1 Layered Architecture vs Clean vs Hexagonal

Backend engineering e tin-ta naam bar-bar shona jay: **Layered (N-Tier)**, **Hexagonal (Ports & Adapters)**, ar **Clean Architecture (Onion)**. Eder moddhe conflict nei; borong egulo ekta arektar evolution.

1. **Traditional Layered (3-Tier) Architecture:**
   - Layers: `Presentation (Controller) -> Business (Service) -> Persistence (Repository/DAO) -> Database`.
   - Problem: Dependency transitive. Controller depends on Service, Service depends on Repository implementation, Repository depends on ORM/DB schema. Tai Service layer ta database table er shathe implicitly lock hoye jay.
2. **Hexagonal Architecture (Alistair Cockburn, 2005):**
   - "Inside vs Outside" model. Hexagon er 6 ta side kono magic number noy — eta visually bujhay je application er onek gulo entry ar exit point (ports) thakte pare.
   - Symmetry break kore: **Driving (Primary)** side application ke trigger kore, ar **Driven (Secondary)** side application er dara triggered hoy.
3. **Clean Architecture (Robert C. Martin, 2012) & Onion Architecture (Jeffrey Palermo, 2008):**
   - Hexagonal er bhitore (the "Inside") ki bhabe organize korben sheta formalize kore concentric rings diye:
     - **Ring 1 (Innermost — Domain / Entities):** Enterprise-wide business rules, value objects, domain errors, aggregate invariants (detail: [Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)).
     - **Ring 2 (Application / Use Cases):** Application-specific workflows (jemon `PlaceOrder`, `RefundPayment`). Ekhane outbound ports define kora thake.
     - **Ring 3 (Interface Adapters):** Controllers, presenters, DTO mappers, repository implementations, external API clients.
     - **Ring 4 (Frameworks & Drivers):** HTTP server, database driver, DI container, `main.go` / `server.ts`.

### 3.2 Dependency Inversion & The Dependency Rule

Clean Architecture er ekmatro unbreakable law holo **The Dependency Rule**:

> Source code dependencies must point strictly inward. Nothing in an inner circle may import, reference, or know the name of anything in an outer circle.

Ekhane ekta subtle confusion hoy: *"Use Case jodi PostgreSQL Repository ke import na korte pare, tahole runtime e database e data save korbe ki bhabe?"*

Answer holo **Dependency Inversion Principle (DIP)** — compile-time dependency ar runtime control flow alada jinish:

```mermaid
sequenceDiagram
    participant HTTP as HTTP Handler
    participant UC as PlaceOrder UseCase
    participant Port as OrderRepository Port
    participant PG as PostgresOrderRepo

    Note over UC,PG: Compile-time: PG imports Port, UC imports Port (UC never imports PG)
    HTTP->>UC: Execute(PlaceOrderCommand)
    UC->>UC: Validate Order Entity invariants
    UC->>Port: Save(ctx, order)
    Note over Port,PG: Runtime dynamic dispatch calls concrete adapter
    Port->>PG: INSERT INTO orders ...
    PG-->>UC: nil (success)
    UC-->>HTTP: OrderResult DTO
```

Step-by-step wiring mechanism:

1. **Core defines the contract (Port):** Application layer e `OrderRepository` interface likha hoy (`Save`, `FindByID`). Method signature e shudhu Domain types thake — kono `sql.Row`, `Prisma.OrderCreateInput`, ba HTTP type noy.
2. **Adapter implements the contract:** Infrastructure layer e `PostgresOrderRepo` oi interface implement kore ar `Domain Entity <-> SQL Row` mapping handle kore.
3. **Composition Root wires them at startup:** Application er ekdom entry point (`main.go` ba `bootstrap.ts`) e concrete `PostgresOrderRepo` instantiate kore `PlaceOrderUseCase` er constructor e inject kora hoy (Constructor Injection). Kono heavy reflection-based DI framework charai manual Composition Root 95% backend service er jonno cleaner ar faster (startup overhead < 5ms).

### 3.3 Use Cases / Application Services & Transaction Boundaries

Junior engineers prayi confused hoy: *"Kono logic ta Domain Entity te jabe, ar konta Use Case e jabe?"*

- **Domain Entity / Domain Service:** Pure, in-memory business rules jekhane kono I/O nei. Example: *"Ekta `CANCELLED` order kokhono `PAID` state e jete parbe na"*, ba *"Coupon discount order total er 50% exceed korte parbe na."*
- **Use Case (Application Service):** Ekta user intent ba system command er full orchestration. Tar responsibilities:
  1. Inbound Command / DTO receive kora ar primitive validation check kora.
  2. Outbound Port diye aggregate load kora (`orderRepo.FindByID`).
  3. Domain entity er behavior invoke kora (`order.ConfirmPayment(txID)`).
  4. Multiple write operation thakle **Transaction Boundary (Unit of Work)** manage kora (detail: [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)).
  5. Updated aggregate persist kora ar outbox event write kora (detail: [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
  6. Output Result DTO return kora — raw Domain Entity directly HTTP response e leak na kora.

**Transaction Boundary handling without leaking SQL into Core:**
Jodi `PlaceOrder` use case e `orders` table e insert ar `inventory` table e stock deduct ekta atomic DB transaction e hote hoy, tahole `sql.Tx` ke core e import kora jabe na. Instead, ekta `TransactionManager` (ba `UnitOfWork`) Outbound Port define korun:

- Core call kore: `txManager.WithinTransaction(ctx, func(txCtx) error { ... })`.
- Postgres adapter `txCtx` er bhitore `*sql.Tx` (Go) ba Prisma transaction client (TS) attach kore pass kore.
- Use Case atomic transaction peye jay, kintu Postgres driver er ekta line o import kore na.

### 3.4 Testing Strategy Per Layer

Hexagonal Architecture er shobcheye boro ROI (Return on Investment) holo **fast, deterministic, layered testing**. Shob kichu E2E test diye check korar bodole proti layer er jonno alada test strategy thake:

1. **Domain Layer — Pure Unit Tests (60% of test suite):**
   - **Dependencies:** Zero mocks, zero DB, zero network.
   - **Speed:** 0.1ms–2ms per test; 1,000 tests 1 second er kom time e finish hoy.
   - **What to test:** State transitions, pricing math, edge cases, invariant rejections (negative amounts, currency mismatch, expired coupons).
2. **Application / Use Case Layer — Sociable Unit Tests with In-Memory Fakes (25%):**
   - **Dependencies:** Real Domain entities + lightweight **In-Memory Fake** adapters (`InMemoryOrderRepo`, `StubPaymentGateway`) jeigulo outbound port implement kore.
   - **Why Fakes over Mocks:** `jest.fn()` / `gomock` diye internal call count assert korle refactoring korlei test break kore. Ekta 30-line `InMemoryOrderRepo` (using a `Map`) real behavior simulate kore, tai implementation detail noy, observable state verify kora jay.
   - **Speed:** 1ms–5ms per test.
3. **Driven Adapters — Integration & Contract Tests (12%):**
   - **Dependencies:** Real PostgreSQL / Redis / Kafka running inside ephemeral Docker containers (**Testcontainers**).
   - **Contract Test Pattern:** Ekta shared test suite likhun jeita `OrderRepository` interface er against e run hoy — same test suite `InMemoryOrderRepo` ar `PostgresOrderRepo` duitar uporei chalaben! Ete guarantee thake je apnar in-memory fake real Postgres er behavior theke drift kore ni (jemon unique constraint violation -> `ErrDuplicateOrder`).
   - **Speed:** 200ms–1.5s per test (container startup amortized once per package: ~3–5s).
4. **Driving Adapters & Composition Root — Thin E2E / Smoke Tests (3%):**
   - **Dependencies:** Full wired app (`HTTP -> UseCase -> Real DB`).
   - **What to test:** JSON serialization, auth middleware, HTTP status code mapping (`ErrOrderNotFound -> 404`, `ErrInsufficientFunds -> 422`), ar 2–3 ta critical happy-path journey.

### 3.5 Project Folder Structure in TypeScript and Go

Architecture kono folder structure noy — eta dependency direction. Tobe team scale korle consistent folder layout review ar onboarding speed 3x bariye dey.

#### TypeScript (Node.js 20+ Modular Monolith / Service)

TypeScript e **feature-sliced modules** er bhitore hexagonal layers rakha best practice (shob feature er controller ek folder e dump na kore):

```text
src/
├── main.ts                                 # Composition Root: wires adapters, DB pool, HTTP server
├── shared/
│   ├── kernel/                             # Money, Result, DomainError base types (zero deps)
│   └── infra/                              # Shared PG pool, Pino logger, OpenTelemetry tracer
└── modules/
    └── orders/
        ├── domain/                         # Ring 1: Zero imports outside shared/kernel
        │   ├── order.entity.ts             # Order aggregate root & invariants
        │   ├── order-item.vo.ts            # Value objects
        │   ├── order.errors.ts             # Typed domain errors
        │   └── order.entity.spec.ts        # Pure unit tests (< 2ms)
        ├── application/                    # Ring 2: Imports ONLY domain/
        │   ├── ports/
        │   │   ├── inbound/
        │   │   │   └── place-order.port.ts # Input Command, Output DTO, UseCase interface
        │   │   └── outbound/
        │   │       ├── order-repo.port.ts
        │   │       ├── payment-gateway.port.ts
        │   │       └── tx-manager.port.ts
        │   ├── use-cases/
        │   │   ├── place-order.use-case.ts
        │   │   └── place-order.use-case.spec.ts
        │   └── fakes/                      # Reusable in-memory fakes for tests
        │       └── in-memory-order.repo.ts
        └── adapters/                       # Ring 3: Imports domain/ + application/ports/
            ├── inbound/
            │   ├── http/
            │   │   ├── order.router.ts     # Fastify/Express routes + Zod validation
            │   │   └── order.mapper.ts     # Domain Error -> HTTP 4xx/5xx mapping
            │   └── kafka/
            │       └── order-expiry.consumer.ts
            └── outbound/
                ├── postgres/
                │   ├── pg-order.repo.ts    # Implements OrderRepositoryPort
                │   ├── pg-order.mapper.ts  # SQL Row <-> Order Entity mapper
                │   └── pg-order.repo.int.spec.ts # Testcontainers integration test
                └── stripe/
                    └── stripe-payment.adapter.ts
```

**Enforcement tip:** ESLint plugin `eslint-plugin-boundaries` ba `dependency-cruiser` CI pipeline e add korun jate `domain/` theke `adapters/` import korlei build fail kore. Architectural rule manush mone rakhe na — linter enforce kore.

#### Go (1.22+ Idiomatic Hexagonal Layout)

Go te Java/TypeScript er moto unnecessary interface folder banano anti-pattern. Go te **implicit interfaces** ache, ar idiomatic rule holo: **"Accept interfaces, return structs — define interfaces at the consumer side."**

```text
cmd/
└── order-api/
    └── main.go                       # Composition Root: reads env, creates DB, wires adapters & server
internal/
└── order/
    ├── domain/                       # Zero external imports (stdlib only)
    │   ├── order.go                  # Order struct, methods, invariants
    │   ├── money.go                  # Money value object (minor units / int64 cents)
    │   ├── errors.go                 # Sentinel errors: ErrInvalidState, ErrEmptyOrder
    │   └── order_test.go             # Fast table-driven unit tests
    ├── app/                          # Use cases + consumer-defined outbound interfaces
    │   ├── ports.go                  # OrderRepository, PaymentGateway, TxManager interfaces
    │   ├── place_order.go            # PlaceOrderService (command, handler, result)
    │   └── place_order_test.go       # Use case tests with in-memory fakes
    └── adapter/
        ├── http/                     # Driving adapter (net/http or chi/echo)
        │   ├── handler.go            # Parses JSON, calls app service, maps domain errors
        │   └── handler_test.go       # httptest tests
        ├── postgres/                 # Driven adapter (pgx/v5)
        │   ├── order_repo.go         # Concrete struct satisfying app.OrderRepository
        │   └── order_repo_test.go    # Testcontainers integration test
        └── stripe/
            └── gateway.go            # Concrete struct satisfying app.PaymentGateway
```

Notice the elegance in Go: `adapter/postgres` kono `implements` keyword lekhe na. `compile-time interface assertion` (`var _ app.OrderRepository = (*PostgresOrderRepo)(nil)`) diye compiler ke check korte bola hoy je adapter ta port contract fulfill korche kina.

## 4. Practical Examples (Code / SQL / Config)

Niche amra ekta real-world **Order Placement & Payment Charging** flow implement korbo — prothom e TypeScript (Domain + Ports + Use Case + Postgres Adapter + Composition Root), erpor idiomatic Go te same pattern, ar sheshe Contract Testing strategy.

### 4.1 TypeScript: Domain Entity, Ports, Use Case & Composition Root

Ei example e dekhen: `Order` entity te kono SQL ba HTTP code nei; `PlaceOrderUseCase` shudhu port interfaces e depend kore; ar timeout + idempotency key (detail: [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)) outbound gateway port er contract er part.

```ts
// --- 1. DOMAIN LAYER: src/modules/orders/domain/order.entity.ts ---
// Zero external imports. Pure business invariants.

export type OrderStatus = "PENDING" | "PAID" | "CANCELLED";

export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export interface OrderItemProps {
  readonly sku: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
}

const MAX_ITEMS_PER_ORDER = 50;

export class Order {
  private constructor(
    public readonly id: string,
    public readonly customerId: string,
    public readonly items: ReadonlyArray<OrderItemProps>,
    private _status: OrderStatus,
    private _paymentRef: string | null,
    public readonly createdAt: Date,
  ) {}

  static create(id: string, customerId: string, items: OrderItemProps[], now: Date): Order {
    if (items.length === 0 || items.length > MAX_ITEMS_PER_ORDER) {
      throw new DomainError("INVALID_ITEMS", `Order must contain 1 to ${MAX_ITEMS_PER_ORDER} items`);
    }
    for (const item of items) {
      if (item.quantity <= 0 || item.unitPriceCents < 0) {
        throw new DomainError("INVALID_LINE_ITEM", `Invalid quantity or price for SKU ${item.sku}`);
      }
    }
    return new Order(id, customerId, Object.freeze([...items]), "PENDING", null, now);
  }

  // Rehydrate from persistence without re-triggering creation side-effects
  static rehydrate(props: {
    id: string;
    customerId: string;
    items: OrderItemProps[];
    status: OrderStatus;
    paymentRef: string | null;
    createdAt: Date;
  }): Order {
    return new Order(
      props.id,
      props.customerId,
      Object.freeze([...props.items]),
      props.status,
      props.paymentRef,
      props.createdAt,
    );
  }

  get status(): OrderStatus {
    return this._status;
  }

  get paymentRef(): string | null {
    return this._paymentRef;
  }

  get totalCents(): number {
    return this.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
  }

  markPaid(paymentRef: string): void {
    if (this._status !== "PENDING") {
      throw new DomainError("INVALID_TRANSITION", `Cannot mark ${this._status} order as PAID`);
    }
    if (!paymentRef.trim()) {
      throw new DomainError("INVALID_PAYMENT_REF", "Payment reference is required");
    }
    this._status = "PAID";
    this._paymentRef = paymentRef;
  }
}

// --- 2. APPLICATION LAYER: Outbound Ports + Use Case ---
// Depends ONLY on Domain Layer.

export interface OrderRepositoryPort {
  save(order: Order): Promise<void>;
  findById(orderId: string): Promise<Order | null>;
}

export interface PaymentChargeResult {
  readonly transactionRef: string;
}

export interface PaymentGatewayPort {
  charge(params: {
    idempotencyKey: string;
    customerId: string;
    amountCents: number;
    timeoutMs: number;
  }): Promise<PaymentChargeResult>;
}

export interface ClockPort {
  now(): Date;
}

export interface PlaceOrderCommand {
  readonly orderId: string;
  readonly idempotencyKey: string;
  readonly customerId: string;
  readonly items: OrderItemProps[];
}

export interface PlaceOrderResult {
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly totalCents: number;
  readonly paymentRef: string;
}

const PAYMENT_TIMEOUT_MS = 4_000;

export class PlaceOrderUseCase {
  constructor(
    private readonly orderRepo: OrderRepositoryPort,
    private readonly paymentGateway: PaymentGatewayPort,
    private readonly clock: ClockPort,
  ) {}

  async execute(cmd: PlaceOrderCommand): Promise<PlaceOrderResult> {
    const order = Order.create(cmd.orderId, cmd.customerId, cmd.items, this.clock.now());

    // Persist PENDING order before external I/O so failures remain auditable
    await this.orderRepo.save(order);

    const payment = await this.paymentGateway.charge({
      idempotencyKey: cmd.idempotencyKey,
      customerId: order.customerId,
      amountCents: order.totalCents,
      timeoutMs: PAYMENT_TIMEOUT_MS,
    });

    order.markPaid(payment.transactionRef);
    await this.orderRepo.save(order);

    return {
      orderId: order.id,
      status: order.status,
      totalCents: order.totalCents,
      paymentRef: payment.transactionRef,
    };
  }
}
```

Ekhon dekhi **Driven Adapter** (`PostgresOrderRepo`) ar **Composition Root** ki bhabe concrete implementation wire kore. Notice `pg` driver shudhu adapter file e import hoyeche:

```ts
// --- 3. DRIVEN ADAPTER: src/modules/orders/adapters/outbound/postgres/pg-order.repo.ts ---
import { Pool } from "pg";
import { Order, OrderItemProps, OrderStatus } from "../../../domain/order.entity";
import { OrderRepositoryPort } from "../../../application/ports/outbound/order-repo.port";

interface OrderRow {
  id: string;
  customer_id: string;
  items_json: OrderItemProps[];
  status: OrderStatus;
  payment_ref: string | null;
  created_at: Date;
}

export class PostgresOrderRepository implements OrderRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async save(order: Order): Promise<void> {
    const query = `
      INSERT INTO orders (id, customer_id, items_json, status, payment_ref, created_at)
      VALUES ($1, $2, $3::jsonb, $4, $5, $6)
      ON CONFLICT (id) DO UPDATE
      SET status = EXCLUDED.status,
          payment_ref = EXCLUDED.payment_ref
    `;
    await this.pool.query(query, [
      order.id,
      order.customerId,
      JSON.stringify(order.items),
      order.status,
      order.paymentRef,
      order.createdAt,
    ]);
  }

  async findById(orderId: string): Promise<Order | null> {
    const { rows } = await this.pool.query<OrderRow>(
      "SELECT id, customer_id, items_json, status, payment_ref, created_at FROM orders WHERE id = $1",
      [orderId],
    );
    const row = rows[0];
    if (!row) return null;

    // Explicit DB Row -> Domain Entity mapping keeps SQL schema isolated
    return Order.rehydrate({
      id: row.id,
      customerId: row.customer_id,
      items: row.items_json,
      status: row.status,
      paymentRef: row.payment_ref,
      createdAt: row.created_at,
    });
  }
}
```

### 4.2 Go: Idiomatic Ports, Use Case, Adapter & Unit of Work

Go te consumer-defined interfaces ar `context.Context` diye timeout + transaction propagation clean bhabe handle kora jay. Ekhane `TxManager` Outbound Port use kore atomic multi-table transaction dekhanor shathe compile-time interface check o dewa holo:

```go
// --- 1. APPLICATION LAYER: internal/order/app/place_order.go ---
package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"example.com/shop/internal/order/domain"
)

const paymentGatewayTimeout = 4 * time.Second

// Outbound ports defined at the consumer (application) layer.
type OrderRepository interface {
	Save(ctx context.Context, order *domain.Order) error
	FindByID(ctx context.Context, orderID string) (*domain.Order, error)
}

type PaymentGateway interface {
	Charge(ctx context.Context, req ChargeRequest) (string, error)
}

// TxManager abstracts database transaction boundaries without importing database/sql.
type TxManager interface {
	WithinTransaction(ctx context.Context, fn func(txCtx context.Context) error) error
}

type ChargeRequest struct {
	IdempotencyKey string
	CustomerID     string
	AmountCents    int64
}

type PlaceOrderCommand struct {
	OrderID        string
	IdempotencyKey string
	CustomerID     string
	Items          []domain.OrderItem
}

type PlaceOrderResult struct {
	OrderID    string
	Status     domain.Status
	TotalCents int64
	PaymentRef string
}

type PlaceOrderService struct {
	repo    OrderRepository
	gateway PaymentGateway
	txMgr   TxManager
	now     func() time.Time
}

func NewPlaceOrderService(
	repo OrderRepository,
	gateway PaymentGateway,
	txMgr TxManager,
	now func() time.Time,
) *PlaceOrderService {
	return &PlaceOrderService{repo: repo, gateway: gateway, txMgr: txMgr, now: now}
}

func (s *PlaceOrderService) Execute(ctx context.Context, cmd PlaceOrderCommand) (PlaceOrderResult, error) {
	order, err := domain.NewOrder(cmd.OrderID, cmd.CustomerID, cmd.Items, s.now())
	if err != nil {
		return PlaceOrderResult{}, err
	}

	// Step 1: Persist PENDING state inside a short transaction before remote I/O
	if err := s.txMgr.WithinTransaction(ctx, func(txCtx context.Context) error {
		return s.repo.Save(txCtx, order)
	}); err != nil {
		return PlaceOrderResult{}, fmt.Errorf("persist pending order %s: %w", cmd.OrderID, err)
	}

	// Step 2: Call external payment gateway with bounded timeout (never hold DB tx open!)
	payCtx, cancel := context.WithTimeout(ctx, paymentGatewayTimeout)
	defer cancel()

	paymentRef, err := s.gateway.Charge(payCtx, ChargeRequest{
		IdempotencyKey: cmd.IdempotencyKey,
		CustomerID:     order.CustomerID(),
		AmountCents:    order.TotalCents(),
	})
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return PlaceOrderResult{}, fmt.Errorf("payment gateway timed out for order %s: %w", cmd.OrderID, err)
		}
		return PlaceOrderResult{}, fmt.Errorf("charge payment for order %s: %w", cmd.OrderID, err)
	}

	// Step 3: Transition domain state and commit PAID status
	if err := order.MarkPaid(paymentRef); err != nil {
		return PlaceOrderResult{}, err
	}
	if err := s.txMgr.WithinTransaction(ctx, func(txCtx context.Context) error {
		return s.repo.Save(txCtx, order)
	}); err != nil {
		return PlaceOrderResult{}, fmt.Errorf("persist paid order %s: %w", cmd.OrderID, err)
	}

	return PlaceOrderResult{
		OrderID:    order.ID(),
		Status:     order.Status(),
		TotalCents: order.TotalCents(),
		PaymentRef: paymentRef,
	}, nil
}
```

Ebar dekhi `adapter/postgres` e `TxManager` ar `OrderRepository` ki bhabe `context.Context` er maddhome transaction share kore — core e `pgx` er ekta import o chara:

```go
// --- 2. DRIVEN ADAPTER: internal/order/adapter/postgres/tx_manager.go ---
package postgres

import (
	"context"
	"fmt"

	"example.com/shop/internal/order/app"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type txContextKey struct{}

// Compile-time guard: fails build immediately if adapter drifts from port signature.
var _ app.TxManager = (*PGXTxManager)(nil)

type QueryExecutor interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

type PGXTxManager struct {
	pool *pgxpool.Pool
}

func NewPGXTxManager(pool *pgxpool.Pool) *PGXTxManager {
	return &PGXTxManager{pool: pool}
}

func (m *PGXTxManager) WithinTransaction(ctx context.Context, fn func(txCtx context.Context) error) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin pgx tx: %w", err)
	}
	defer func() {
		// Safe no-op if Commit already succeeded
		_ = tx.Rollback(ctx)
	}()

	txCtx := context.WithValue(ctx, txContextKey{}, tx)
	if err := fn(txCtx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit pgx tx: %w", err)
	}
	return nil
}

// ExecutorFromContext returns active transaction if present, otherwise falls back to pool.
func ExecutorFromContext(ctx context.Context, pool *pgxpool.Pool) QueryExecutor {
	if tx, ok := ctx.Value(txContextKey{}).(pgx.Tx); ok {
		return tx
	}
	return pool
}
```

Notice ekta critical production detail: **Payment gateway network call (`s.gateway.Charge`) DB transaction er baire rakha hoyeche.** Jodi HTTP call ta DB transaction er bhitore rakhten, tahole gateway 4 second slow hole apnar PostgreSQL connection pool (say 20 connections) 5 RPS ei exhaust hoye jeto (detail: [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

### 4.3 Layer-by-Layer Testing: In-Memory Fake + Contract Test (TypeScript)

Nicher example e dekhen ki bhabe ekta 25-line `InMemoryOrderRepo` diye Use Case test kora jay < 2ms e, ar same repository contract Testcontainers diye real Postgres e verify kora jay:

```ts
// --- src/modules/orders/application/fakes/in-memory-order.repo.ts ---
import { Order } from "../../domain/order.entity";
import { OrderRepositoryPort } from "../ports/outbound/order-repo.port";

export class InMemoryOrderRepository implements OrderRepositoryPort {
  private readonly store = new Map<string, Order>();

  async save(order: Order): Promise<void> {
    // Clone via rehydrate to catch accidental shared-reference mutations in tests
    this.store.set(
      order.id,
      Order.rehydrate({
        id: order.id,
        customerId: order.customerId,
        items: [...order.items],
        status: order.status,
        paymentRef: order.paymentRef,
        createdAt: new Date(order.createdAt.getTime()),
      }),
    );
  }

  async findById(orderId: string): Promise<Order | null> {
    return this.store.get(orderId) ?? null;
  }
}

// --- Shared Repository Contract Suite (runs against BOTH InMemory and Real Postgres) ---
export function runOrderRepositoryContractTests(
  suiteName: string,
  createRepo: () => Promise<OrderRepositoryPort>,
): void {
  describe(`OrderRepository Contract: ${suiteName}`, () => {
    it("persists a new order and updates status to PAID idempotently", async () => {
      const repo = await createRepo();
      const fixedNow = new Date("2026-01-15T10:00:00.000Z");
      const order = Order.create(
        "ord-1001",
        "cust-42",
        [{ sku: "KB-MECH-01", quantity: 2, unitPriceCents: 7_500 }],
        fixedNow,
      );

      await repo.save(order);
      order.markPaid("ch_stripe_9988");
      await repo.save(order);

      const loaded = await repo.findById("ord-1001");
      expect(loaded).not.toBeNull();
      expect(loaded?.status).toBe("PAID");
      expect(loaded?.totalCents).toBe(15_000);
      expect(loaded?.paymentRef).toBe("ch_stripe_9988");
    });

    it("returns null for non-existent order IDs", async () => {
      const repo = await createRepo();
      const loaded = await repo.findById("ord-does-not-exist");
      expect(loaded).toBeNull();
    });
  });
}
```

Ei pattern er power holo: CI te unit test stage e `runOrderRepositoryContractTests("InMemory", ...)` 3ms e pass kore, ar integration stage e `runOrderRepositoryContractTests("Postgres16", ...)` same assertion gulo real PostgreSQL 16 container er against e run kore. Fake ar real database er behavior kokhono diverge korbe na.

## 5. System Designer's Trade-offs

Proti-ta microservice ba CRUD endpoint e full Clean/Hexagonal Architecture boshano onek shomoy **over-engineering** hoye jay. Architectural style choose korar shomoy business complexity ar team lifecycle er shathe trade-off korte hoy.

| Dimension | Traditional 3-Tier Layered | Transaction Script / Active Record | Hexagonal (Ports & Adapters) | Clean / Onion Architecture | Vertical Slice Architecture |
|---|---|---|---|---|---|
| **Dependency Direction** | Top-down (`UI -> Service -> DB`) | Procedural / ORM-centric | Inward via Driving & Driven Ports | Strict concentric rings inward | Per-feature isolated slices |
| **Initial Boilerplate** | Low | Very Low | Medium (Ports + Mappers) | High (Strict DTOs per ring) | Low-Medium |
| **Testability (No DB)** | Hard (DB/ORM coupled) | Very Hard (DB required) | Excellent (In-memory fakes) | Excellent (Pure domain + fakes) | Varies per slice |
| **Framework / DB Swap Cost** | High (30–60% files touched) | Very High (full rewrite) | Low (replace 1 driven adapter) | Low (replace outer ring adapter) | Medium (scoped per slice) |
| **Best Domain Complexity** | Simple to Moderate CRUD | Simple CRUD / Prototypes | Moderate to Complex Core | High-complexity long-lived core | Mixed (CRUD + Complex in 1 app) |
| **Onboarding Curve** | Low (1–2 days) | Very Low (< 1 day) | Moderate (1–2 weeks) | High (2–4 weeks) | Low-Moderate (1 week) |

### When to Use Clean / Hexagonal Architecture

- **Rich business rules & invariants:** Fintech ledgers, billing engines, booking/inventory systems, insurance pricing, ba multi-step order workflows (jemon [Payment System](/track-15-case-studies/10-payment-system)).
- **Multiple entry points or integrations:** Same business logic jokhon REST, gRPC, Kafka consumers, ar scheduled jobs theke trigger hoy, ba multiple payment/SMS/shipping providers plug in korte hoy.
- **Long-lived core systems (3+ years):** Jekhane web framework, ORM, ba cloud vendor migrate korar probability real (e.g., legacy modernization via [Strangler Fig](/track-10-architecture-patterns/09-legacy-migration-strangler-fig)).
- **High correctness bar:** Jekhane fast, deterministic test suites (< 5s) ar strict domain isolation production bugs komate critical.

### When NOT to Use Clean / Hexagonal Architecture

- **Simple CRUD / Admin panels / BFF (Backend for Frontend):** Jodi endpoint ta shudhu DB theke row tule JSON return kore, tahole 5 ta layer + 3 ta mapper likha pure waste. Active Record ba thin 3-tier use korun.
- **Throwaway prototypes, MVPs, or hackathons:** Product-market fit verify korar age heavy abstraction build korle iteration speed 2x–3x kome jay.
- **Read-only reporting / Analytics queries:** Complex SQL `JOIN` ar aggregations ke Domain Entity ar Repository Port er bhitore force korle performance ar readability duitai noshto hoy. Read side e direct SQL query handler (lightweight [CQRS](/track-10-architecture-patterns/05-cqrs-event-sourcing)) use kora onek better.

### Pros

- **Fast, reliable test suite:** 85%+ business logic millisecond-speed unit ar fake-based tests diye verify kora jay, real infrastructure charai.
- **Delayed infrastructure decisions:** Core domain design ar test start kora jay database ba message broker finalize howar agei.
- **Clean vendor replacement:** Stripe theke Adyen, ba RabbitMQ theke Kafka te move korle core domain e zero change lage — shudhu notun Driven Adapter likhe Composition Root e swap korte hoy.
- **Natural fit for Modular Monoliths:** Proti-ta module er boundaries clear thake, tai future e kono module ke microservice e extract kora painless hoy.

### Cons

- **Mapping & boilerplate overhead:** `HTTP DTO -> Command -> Domain Entity -> DB Row` mapping code codebase size 25%–40% bariye dite pare.
- **Indirection tax ("Jump to Definition" fatigue):** IDE te interface e click korle concrete implementation er bodole port file open hoy, ja junior developer der navigation slow kore.
- **Query performance friction:** Repository pattern jodi blind bhabe use kora hoy (jemon sob somoy full aggregate load kora), tahole N+1 query ar over-fetching problem toiri hoy.

### Alternatives

- **Vertical Slice Architecture + Selective Hexagonal:** Modern 2025+ production backend e shobcheye pragmatic pattern. Simple CRUD slice gulo thin handler + direct SQL rakha hoy, ar complex core slice gulo (e.g., `PlaceOrder`, `SettleLedger`) Hexagonal Ports & Adapters follow kore.
- **CQRS (Command Query Responsibility Segregation):** Write side e strict Hexagonal Domain Entities + Use Cases use korun, ar Read side e direct SQL projections / views use kore mapping boilerplate bypass korun (detail: [CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

#### 1. Leaky ORM Entities Inside the Domain Layer
- **Symptom:** TypeORM `@Entity()` decorators, Prisma generated types, ba GORM struct tags (`gorm:"foreignKey:..."`) direct Domain Entity te bose ache. Ekta database index ba lazy-loaded relation add korlei unit tests crash kore, ar runtime e unexpected N+1 SQL queries fire hoy.
- **Root Cause:** Mapping boilerplate bachanor jonno team same struct/class ke Persistence Model ar Domain Model hishebe reuse koreche.
- **Fix:** Persistence schema (SQL rows / Prisma models) ke `adapters/outbound/postgres` er bhitore lock rakhun ar explicit `toDomain()` / `toPersistence()` mapper functions likhun. Domain layer e zero ORM imports allow korun (enforce via ESLint or Go import linters).

#### 2. Passthrough Boilerplate ("Lasagna Architecture")
- **Symptom:** Ekta simple field (`middleName`) add korte 8 ta file edit korte hoy: Controller -> Inbound Port -> UseCase -> Domain -> Outbound Port -> Repo Impl -> Mapper -> SQL. `GetUserUseCase` shudhu `return this.repo.findById(id)` kore — kono business logic nei.
- **Root Cause:** Dogmatic rule-following — team simple read queries ar trivial CRUD operations er uporeo full Clean Architecture enforce koreche.
- **Fix:** Pragmatic hybrid apply korun: complex write workflows e Hexagonal Use Cases rakhun, ar simple read/list queries e dedicated Read Query Service (direct SQL -> Read DTO) use korun. Inbound Port interface shudhu tokhonoi banan jokhon multiple implementations ba decorator (e.g., logging/tracing wrapper) proyojon.

#### 3. Fragmented Transaction Boundaries Across Repositories
- **Symptom:** Production e partial writes dekha jay — `orders` table e order `PAID` hoye geche, kintu `inventory` deduct hoy ni ba `outbox_events` table e event save hoy ni. Customer charge hoye geche, warehouse order pay ni.
- **Root Cause:** Proti-ta Repository adapter nijei alada DB transaction open ar commit korche, tai Use Case er bhitore 2–3 ta repository call atomic thakche na.
- **Fix:** Transaction lifecycle Use Case er hate din ekta `TxManager` / `UnitOfWork` Outbound Port er maddhome (Section 4.2 er Go example er moto). Never hold a DB transaction open while calling external HTTP/gRPC APIs — external call commit er age ba pore idempotency key shoho run korun.

#### 4. Mock-Heavy Brittle Test Suites
- **Symptom:** Team `PlaceOrderUseCase` er jonno 40 ta unit test likheche `jest.mock()` / `gomock` diye (`expect(repo.save).toHaveBeenCalledTimes(2)`). Refactor kore internal helper change korlei 30 ta test lal hoye jay, kintu production e SQL typo (`col_name`) dhora pore na.
- **Root Cause:** Interaction-based mocking (testing *how* methods are called) behavior test kore na, ar mock expectations real DB adapter er contract verify kore na.
- **Fix:** Use Case test e lightweight **In-Memory Fakes** use korun ar state assert korun (`expect(repo.findById(id).status).toBe("PAID")`). Tar shathe shared **Contract Test Suite** likhun ja In-Memory Fake ar real Testcontainers Postgres Adapter duitar uporei run hoy.

#### 5. Leaking Domain Entities Directly as HTTP JSON Responses
- **Symptom:** Internal field (`costPriceCents`, `fraudScore`, ba `passwordHash`) accidentally public API JSON response e expose hoye jay, othoba domain entity refactor korle mobile app clients break kore.
- **Root Cause:** HTTP Controller directly Domain Entity serialize kore `res.json(order)` return koreche, explicit Response DTO mapper chara.
- **Fix:** Inbound Adapter e explicit Response DTO schema (`OrderHttpResponse`) define korun (e.g., Zod schema ba Go JSON struct) ar Use Case er `Result` object theke explicitly field map korun. Domain refactor korleo public API contract (detail: [API Contracts & Versioning](/track-03-api-design/07-api-contracts-versioning)) stable thakbe.

### 1-Minute Cheat Sheet

- **The Golden Rule (Dependency Rule):** Shob source code dependency baire theke bhitore (`Adapters -> Application -> Domain`) point korbe; Domain layer er zero external framework/DB imports thakbe.
- **Driving vs Driven:** Driving (Primary/Inbound) adapters application ke *call kore* (HTTP, gRPC, Kafka consumer); Driven (Secondary/Outbound) adapters application er define kora port *implement kore* (Postgres, Redis, Stripe).
- **DIP Mechanism:** Compile-time e `PostgresRepo` imports `OrderRepository` port; runtime e Composition Root concrete adapter ke Use Case constructor e inject kore.
- **Domain vs Use Case:** Domain Entities hold pure in-memory business invariants (no I/O); Use Cases orchestrate I/O workflows, outbound ports, and transaction boundaries.
- **Transaction Rule:** `TxManager` / `UnitOfWork` port diye atomic writes manage korun, kintu external network calls (payment, email, webhooks) kokhono open DB transaction er bhitore rakhben na.
- **Go vs TypeScript Idiom:** TypeScript e explicit `ports/` interfaces + ESLint boundary rules use korun; Go te consumer-side implicit interfaces + compile-time guards (`var _ Port = (*Adapter)(nil)`) use korun.
- **Testing Split:** 60% pure domain unit tests (< 2ms), 25% use case tests with In-Memory Fakes, 12% Testcontainers contract tests for driven adapters, 3% thin E2E smoke tests.
- **Pragmatism Over Dogma:** Simple read queries ar pure CRUD slice e unnecessary mapping layers skip korun; Hexagonal architecture save korun apnar core, high-change, high-stakes business domain er jonno.
- **Enforce via CI:** Architectural boundaries code review er bhoroshay rakhben na — `dependency-cruiser` (TS) ba `depguard` (Go) diye CI build e illegal inward-to-outward imports block korun.
