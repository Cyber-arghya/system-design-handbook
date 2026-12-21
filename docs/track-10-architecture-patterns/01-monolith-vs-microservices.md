---
title: "Monoliths, Modular Monoliths & Microservices"
description: "Compare monoliths, modular monoliths, and microservices with business-capability decomposition, database-per-service ownership, and Conway's Law."
---

# Monoliths, Modular Monoliths & Microservices

> Startup day one thekei 15 ta microservice baniye deploy kora beshirbhag shomoy engineering velocity ke 5x slow kore dey — ei module e amra shikhbo kokhon monolith jitbe, kivabe modular monolith diye scale korben, ar kokhon asholei microservices e jawa justified.

**Prerequisites:** [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) · [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta 6 jon engineer er e-commerce startup e join korlen. Product e ache user auth, product catalog, cart, order placement, payment, ar email notification. Apnader ekjon senior bollen, "Netflix ar Uber toh microservices use kore, amrao prottek feature er jonno alada repo, alada Docker container, ar alada Kubernetes deployment banai."

6 mash por ki holo? Ekta simple "apply coupon at checkout" feature ship korte 4 ta alada repo te PR khulte hocche, 4 ta service eksathe deploy na korle staging bhenge jacche, local machine e 16 GB RAM bhoriye docker-compose chalate giye laptop hang hocche, ar checkout er p99 latency 45ms theke bere 680ms hoye geche shudhu network hop ar JSON serialization er karone. Apnara microservices banan ni — apnara baniyechen ekta **distributed monolith**, jekhane monolith er coupling ar distributed system er complexity duitai ekshathe ache.

Ei shomoshya ke bujhar jonno ekta restaurant kitchen er analogy bhabun:

- **Unstructured Monolith (Big Ball of Mud):** Ekta boro kitchen jekhane 30 jon chef ek-i cutting board ar ek-i stove share korche, kono station boundary nei. 3 jon chef thakle khub fast kaj hoy — ekjon onion katche, pashei arekjon fry korche, communication zero-latency. Kintu 30 jon chef dhukle sobai sobar sathe dhakka khay.
- **Modular Monolith:** Ek-i building ar ek-i roof er niche kitchen, kintu clear station divided — grill station, pastry station, cold prep station. Prottek station er nijer tools ar nijer prep table ache, ar ek station arek station er sathe shudhu pass-through counter diye order ticket exchange kore. Ek-i roof er niche thakay delivery time milliseconds, kintu keo karor cutting board e hat dite pare na.
- **Microservices:** Prottek station ekhon alada building e shifted — pastry alada building e, grill alada building e. Prottek building er nijer electricity meter, nijer staff schedule, ar nijer supply chain. Ekhon pastry building e 5x demand barle shudhu oi building boro kora jay. Kintu grill theke dessert e plate pathate ekhon delivery van lagche — traffic jam, lost delivery, ar van fleet maintain korar extra cost ashche.

Real-world production e ei decision kothay dekha jay? **Shopify** millions of merchants handle kore ekta massive **modular monolith** (Ruby on Rails + Packwerk boundary enforcement) diye, jekhane 30+ component er moddhe strict public API contract enforce kora hoy. **Amazon Prime Video** 2023 e tader audio/video monitoring pipeline ke serverless microservices theke monolith e consolidate kore infrastructure cost **90% komiyeche**. Onnodike, **Netflix**, **Uber**, ar **Stripe** er moto organization jekhane 500 to 5,000+ engineers kaj kore, shekhane microservices chara independent deployment ar team autonomy maintain kora practically impossible.

Asol proshno ta kokhonoi "monolith bhalo naki microservices bhalo" noy. Asol proshno holo: **apnar team size, domain clarity, scaling bottleneck, ar operational maturity onujayi network boundary kothay boshale ROI positive hobe?**

## 2. Architecture & Visual Diagram

Nicher diagram e tin dhoroner deployment topology er structural difference dekha jacche: ekta unstructured monolith jekhane shob module shob table touch kore, ekta modular monolith jekhane ek-i deployable binary er bhitore strict facade ar logical schema boundary thake, ar ekta microservices architecture jekhane network boundary er pashe independent process ar database-per-service thake.

```mermaid
flowchart TB
    subgraph Unstructured["Unstructured Monolith"]
        UMApp["Single Process (Cross-Importing Code)"]
        UMDB[("Shared Database (All Tables Joined)")]
        UMApp --> UMDB
    end

    subgraph Modular["Modular Monolith (Single Deployable)"]
        ModAPI["HTTP / API Router"]
        ModOrd["Orders Module (Public Facade)"]
        ModInv["Inventory Module (Public Facade)"]
        ModPay["Payments Module (Public Facade)"]
        ModBus["In-Process Event Bus"]
        ModDB[("Single DB Instance (Isolated Schemas)")]
        ModAPI --> ModOrd
        ModOrd -->|"In-Process Call"| ModInv
        ModOrd --> ModBus
        ModBus --> ModPay
        ModOrd --> ModDB
        ModInv --> ModDB
        ModPay --> ModDB
    end

    subgraph Micro["Microservices (Independent Deployables)"]
        GW["API Gateway"]
        SvcOrd["Orders Service"]
        SvcInv["Inventory Service"]
        SvcPay["Payments Service"]
        Broker["Message Broker (Kafka)"]
        DBOrd[("Orders DB")]
        DBInv[("Inventory DB")]
        DBPay[("Payments DB")]
        GW --> SvcOrd
        SvcOrd -->|"gRPC / HTTP"| SvcInv
        SvcOrd --> Broker
        Broker --> SvcPay
        SvcOrd --> DBOrd
        SvcInv --> DBInv
        SvcPay --> DBPay
    end
```

### Diagram Walkthrough

1. **Unstructured Monolith:** Shob code ek-i process e thake ebong ek-i database er shob table directly join kore. Shurute fastest development speed dey, kintu code grow korle `Orders` module directly `users` ar `inventory_items` table er internal column modify korte shuru kore — refactoring nightmare toiri hoy.
2. **Modular Monolith:** Deployable unit ekhon-o ektai (ekta binary ba container image), kintu bhitore strict boundary ache. `Orders` kokhono `Inventory` er database table query kore na; she shudhu `Inventory` er public facade method call kore (latency ~0.001ms — ekta function call). Single PostgreSQL instance er bhitorei alada schema (`orders`, `inventory`, `payments`) diye data ownership enforce kora hoy.
3. **Microservices:** Prottek module ekhon alada OS process, alada container, ar alada database engine e chole. In-process function call replace hoyeche [gRPC](/track-03-api-design/03-grpc-and-protobuf) ba HTTP call diye (latency 1–15ms + serialization + TLS), ar in-process event replace hoyeche durable message broker diye. Ekhon ekta team onno team er release schedule wait na korei deploy korte pare, kintu network reliability ar distributed data consistency manage korar dayitto barte thake.

## 3. Deep Dive & Working Mechanism

### 3.1 Monolith Strengths: Keno Monolith Default Starting Point

Engineering industry te "monolith" shobdo ta ke oneke legacy ba kharap bhabe dekhen, kintu technical fundamentals theke dekhle ekta well-engineered monolith er 5 ta massive advantage ache jegulo distributed systems e pawa khub kothin:

1. **Sub-Microsecond In-Process Communication:** Ekta function call er overhead ~5–50 nanoseconds. Same call ta jokhon network diye REST/JSON ba gRPC te jay, tokhon TCP stack, TLS encryption, serialization, load balancer hop, ar deserialization mile 2–20 milliseconds ney — orthath **100,000x beshi latency** ar network failure er risk.
2. **True ACID Transactions:** Single relational database thakay order create, inventory decrement, ar ledger entry update — ei tinta kaj ekta single `BEGIN ... COMMIT` block e atomic bhabe kora jay ([Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)). Konodhoroner [Saga Pattern](/track-09-distributed-systems/07-distributed-transactions-sagas) ba compensating transaction likhte hoy na.
3. **Zero-Friction Refactoring & Type Safety:** IDE te ekta interface rename korle compiler 2 second e bole dey kothay break hoyeche. Microservices e API contract change korte gele schema registry, backward compatibility, multi-phase rollout, ar deprecation window maintain korte hoy ([API Contracts & Versioning](/track-03-api-design/07-api-contracts-versioning)).
4. **Simple Operational Footprint:** Ekta CI/CD pipeline, ekta container image, ekta log stream, ekta memory profiler. Local machine e single `docker compose up` diye puro production stack run kora jay.
5. **High Vertical & Horizontal Scaling Headroom:** Modern cloud server e ekta 64-vCPU / 256 GB RAM node ar stateless monolith er 10–20 ta horizontal replica load balancer er piche chalale shohojei **50,000+ RPS** handle kora jay. Beshi bhag company tader puro lifecycle e monolith er throughput ceiling touch kore na.

### 3.2 Modular Monolith: The Best Default Architecture

Monolith fail kore deployment unit ekta howar karone noy — fail kore **logical boundary na thakar karone**. Modular monolith ei exact problem ta solve kore **deployment architecture** ke **logical code architecture** theke decouple kore.

Ekta real modular monolith char-ta non-negotiable rule follow kore:

1. **Vertical Slicing by Domain, Not Technical Layers:** Folder structure `controllers/`, `services/`, `repositories/` na hoye hobe `modules/orders/`, `modules/inventory/`, `modules/payments/`. Prottek module er bhitore tar nijer HTTP handler, domain logic, ar repository thakbe.
2. **Strict Public Facade Only:** Prottek module ekta `index.ts` (ba Go te exported package root) expose kore. Onno kono module kokhono `modules/inventory/internal/repo.ts` import korte parbe na. Ei rule code review er bhoroshay chhere dile 3 mashe bhenge jabe — tai CI te **architectural fitness function** (ESLint `boundaries`, Go `internal/` packages, Java ArchUnit, ba Ruby Packwerk) diye build fail korate hoy.
3. **Logical Data Ownership (Schema-per-Module):** Ek-i PostgreSQL cluster use korleo prottek module er nijer database schema (`orders.*`, `inventory.*`) ar dedicated DB user/role thakbe. Cross-module `FOREIGN KEY` constraint ar cross-module `JOIN` strictly prohibited. Reference rakhte hole shudhu opaque ID (e.g., `sku_id UUID`) rakha hoy.
4. **In-Process Domain Events for Decoupling:** Jokhon `Orders` module ekta order confirm kore, she directly `Notifications`, `Analytics`, ar `Loyalty` module ke call kore na. She ekta `OrderConfirmed` event in-process event bus (ba transactional outbox) e publish kore. Ete future e kono module ke alada microservice e extract korte hole shudhu in-process bus er jaygay Kafka/RabbitMQ swap korlei hoy — domain logic change hoy na.

### 3.3 Microservices: Real Benefits vs Real Hidden Costs

Microservices kono silver bullet noy; eta ekta **organizational scaling tool** ebong **independent resource scaling tool**.

#### Real Benefits

- **Independent Deployment & Blast Radius Isolation:** 80 jon engineer ek-i monolith repo te merge korle merge queue jam hoy, CI 40 minute ney, ar ekta faulty checkout change puro catalog page crash kore dite pare. Microservices e `Checkout` team dine 15 bar deploy korleo `Search` team er uptime unaffected thake.
- **Heterogeneous Scaling & Tech Stack:** Video transcoding service er CPU/GPU heavy Rust ba Go worker lagte pare, jokhon CRUD admin API Node.js ba Python e chole. Alada service hole prottek workload tar exact resource profile (CPU, RAM, GPU, autoscaling metric) onujayi independently scale hoy.
- **Fault Isolation:** Memory leak ba thread-pool exhaustion shudhu oi ekta service er pod gulo ke OOMKill korbe — jodi caller side e proper timeout, bulkhead, ar circuit breaker thake ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

#### Real Hidden Costs (The Distributed Systems Tax)

Prottek bar apni ekta in-process boundary ke network boundary te convert korle nicher cost gulo automatic bill hoye ashe:

1. **Tail Latency Amplification:** Dhorun ekta user request 5 ta downstream service ke sequentially call kore, ebong prottek service er p99 latency 40ms. Sequential chain e p99 quickly 200ms+ hoye jay. Ar fan-out (parallel call to 10 services) korle puro request er latency hobe sobcheye slow service tar soman — ekta service er 99th percentile spike puro endpoint er p99 ke destroy kore dey ([Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput)).
2. **Compound Availability Drop:** Jodi 5 ta synchronous microservice er prottekta **99.9%** available hoy (43.8 min downtime/month), tahole tader serial chain er combined availability hobe: `0.999 ^ 5 = 99.5%` (3.6 hours downtime/month — **5x beshi outage**).
3. **Distributed Data Consistency:** Cross-service ACID transaction nei. Apnake [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc), idempotency keys ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), ebong Saga orchestration/choreography build korte hobe.
4. **Operational & Platform Overhead:** Service discovery, load balancing, mTLS, retry budgets ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)), distributed tracing ([Distributed Tracing](/track-13-observability/04-distributed-tracing)), centralized logging, schema versioning, ar multi-repo CI/CD ([CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines)). Rule of thumb: platform engineering overhead justify korte at least **30–50+ backend engineers** lage.

### 3.4 Service Decomposition by Business Capability

Microservices failure er #1 karan holo **wrong service boundaries**. Junior team ra prayi system ke **technical layer** (UI service, Business Logic service, Data Access service) ba **entity/noun** (`UserService`, `OrderService`, `ProductService`) onujayi bhag kore. Entity-based decomposition e prottek business operation er jonno 6 ta CRUD service ke chatty network call korte hoy.

Sothik approach holo **Decompose by Business Capability** (ebong deeper tactical design er jonno Bounded Contexts, ja amra detail e porbo [Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design) module e):

- **Step 1 — Identify Business Capabilities:** Company ki kore (value streams) sheta list korun, kivabe kore sheta na. E-commerce e capability gulo holo: `Catalog Discovery`, `Inventory Fulfillment`, `Order Lifecycle`, `Payment Processing`, `Shipping & Logistics`, `Customer Identity`.
- **Step 2 — Group by Rate of Change & Volatility:** Je duita logic prayi ekshathe change hoy (high temporal coupling), tader ek-i service e rakhun. Jodi `Pricing` rule week e 10 bar change hoy kintu `Product Description` mashe 1 bar change hoy, tahole tader boundary alada howa ucit.
- **Step 3 — Check Communication Chatiness:** Jodi Service A ke ekta single request serve korte Service B ke 5 bar synchronous call korte hoy, tahole boundary bhul hoyeche — duita ke merge kora ucit.
- **Step 4 — Validate Non-Functional Drivers:** Alada scaling profile (e.g., flash-sale inventory write spike vs steady catalog reads), compliance isolation (PCI-DSS scope shudhu `Payments` service e simaboddho rakha), ba team ownership check korun.

### 3.5 Data Ownership: Database-per-Service

Microservices er sobcheye non-negotiable rule holo **Database-per-Service**: ekta service er database schema ebong tables er upore **shudhu oi service er-i read/write access thakbe**. Onno kono service directly SQL run kore tar table read ba update korte parbe na.

Keno shared database microservices ke dhongsho kore?

- **Schema Coupling:** `Orders` team jodi `orders.status` column er type rename ba split korte chay, tahole age khujte hobe ar kon 7 ta service oi table directly query korche. Independent deployment instantly dead.
- **Runtime Contention:** `Reporting` service jodi ekta heavy full-table scan query chalay, tahole `Checkout` service er connection pool saturate hoye production checkout down hoye jabe ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
- **No Polyglot Persistence:** Shob service ek-i relational DB te atke thakle `Catalog Search` Elasticsearch ba `Session Store` Redis/DynamoDB use korar independence haray.

Note: "Database-per-service" mane shob shomoy alada physical server noy. Small-to-medium scale e **separate logical database ba separate schema + isolated DB credentials** same managed RDS cluster e start kora jay, ebong load barle zero code change e physical instance split kora jay.

#### Cross-Service Queries Kivabe Korben?

Shared `JOIN` bondho korle data combine korar 3 ta standard pattern ache:

1. **API Composition:** [API Gateway](/track-02-networking/07-proxies-and-api-gateways) ba BFF (Backend for Frontend) parallel e `Orders Service` ar `Catalog Service` call kore memory te response join kore. Simple read er jonno bhalo, kintu pagination/sorting across thousands of rows e kaj kore na.
2. **Event-Driven Data Replication (Local Read Cache):** `Catalog Service` jokhon product price update kore, she `ProductUpdated` event Kafka te publish kore. `Orders Service` oi event consume kore tar nijer database e ekta lightweight read-only projection table (`catalog_product_snapshots`) maintain kore. Read latency local DB er moto fast hoy, eventual consistency trade-off shoho.
3. **CQRS Read Model:** Complex cross-domain dashboard ba search er jonno dedicated read store (e.g., Elasticsearch ba denormalized PostgreSQL view) event stream theke asynchronously build kora hoy ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).

### 3.6 The Distributed Monolith Anti-Pattern

Distributed monolith holo software architecture er worst-case scenario: apnar code multiple deployable service e bhag kora, kintu tara logically tightly coupled. Nicher sequence diagram e ekta classic distributed monolith checkout flow vs ekta decoupled async flow er difference dekha jacche:

```mermaid
sequenceDiagram
    participant Client
    participant Orders as Orders Service
    participant Inv as Inventory Service
    participant Pay as Payments Service
    participant Notif as Notification Service

    Note over Client,Notif: Anti-Pattern: Synchronous Chatty Chain (Distributed Monolith)
    Client->>Orders: POST /orders
    Orders->>Inv: Sync RPC ReserveStock
    Inv-->>Orders: OK
    Orders->>Pay: Sync RPC ChargeCard
    Pay-->>Orders: OK
    Orders->>Notif: Sync RPC SendEmail
    Notif-->>Orders: Timeout after 3000ms
    Orders-->>Client: 504 Gateway Timeout (Payment already charged!)
```

Kivabe bujhben apni distributed monolith baniye felechen? Ei **5 ta red flag** dekhlei alert hon:

1. **Lockstep Deployments:** Service A deploy korar age ba sathe Service B ar Service C deploy na korle production break kore ("release train" lagche microservices er jonno).
2. **Shared Database Tables:** Ekadik service ek-i table read/write kore, ba shared migration repo maintain korte hoy.
3. **Shared Domain Library (Entity/Model JAR or npm package):** `common-domain-models` package update korle 12 ta service rebuild kore deploy korte hoy. (Logging/tracing er moto thin infrastructure utility share kora thik ache, domain model noy).
4. **Synchronous Call Chains (> 2–3 hops deep):** Ekta non-critical service (jemon `Notification` ba `LoyaltyPoints`) down hole critical checkout path 500/504 error dey.
5. **Distributed Testing Dependency:** Ekta service test korte hole staging e onno 15 ta live service up thakte hoy; contract test diye isolated verification kora jay na.

### 3.7 Team Topology & Conway's Law

1967 shale Melvin Conway ekta timeless observation diyechilen — **Conway's Law**:

> Organizations which design systems are constrained to produce designs which are copies of the communication structures of these organizations.

Etar real-world mane khub brutal: apnar company te jodi 3 ta siloed team thake — Frontend team, Backend team, ar DBA team — tahole apni jotoi microservices er architecture diagram aken na keno, apnar system sesh porjonto ekta 3-tier layered monolith e porinoto hobe, jekhane ekta chhoto feature er jonno 3 ta team er moddhe Jira ticket handoff cholbe.

Ei trap theke ber howar strategy holo **Inverse Conway Maneuver**: age ideal target architecture (domain boundaries) design korun, tarpor **organization er team structure ke oi boundary onujayi align korun**.

Matthew Skelton ar Manuel Pais er **Team Topologies** framework modern backend org er jonno 4 ta team type define kore:

1. **Stream-Aligned Teams:** End-to-end ekta business capability own kore (e.g., Checkout Team — backend, frontend, QA, on-call shobai ekshathe). Size typically **5–9 engineers** (Amazon er "two-pizza team" rule) jate team er **cognitive load** exceed na kore.
2. **Platform Teams:** Internal developer platform (Kubernetes, CI/CD, observability, service templates) build kore jate stream-aligned team gulo infrastructure boilerplate niye na bhebe self-service bhabe deploy korte pare.
3. **Enabling Teams:** Short-term specialist coach (e.g., security, performance, DDD) jara stream-aligned team der capability upskill kore abar move on kore.
4. **Complicated-Subsystem Teams:** Deep niche math/domain expertise jekhane lage (e.g., fraud ML inference engine, video codec pipeline).

Golden rule: **1 microservice <= 1 stream-aligned team** (ekta team 1 to 3 ta cohesive service own korte pare, kintu **2 ta team kokhono 1 ta microservice share kore own korbe na** — shared ownership mane zero accountability ar merge conflict).

## 4. Practical Examples (Code / SQL / Config)

Ekhon amra 3 ta production-grade implementation dekhbo: (1) TypeScript e ekta Modular Monolith er strict public facade + in-process domain event pattern, (2) CI te module boundary mechanically enforce korar ESLint fitness function, ebong (3) PostgreSQL 16 e logical schema-per-module isolation ja future e zero-pain microservice extraction enable kore.

### Example 1: Modular Monolith Public Facade & Decoupled Boundary (TypeScript)

Ei TypeScript example e `Orders` module kokhono `Inventory` er database ba internal repository import kore na. She shudhu `InventoryFacade` interface (dependency inversion) use kore, timeout/abort signal pass kore, ebong order create howar por `OrderPlaced` event publish kore jate `Payments` ba `Notifications` loosely coupled thake. (Architecture layering er aro detail dekhun [Clean & Hexagonal Architecture](/track-10-architecture-patterns/03-clean-hexagonal-architecture) module e.)

```ts
// modules/inventory/index.ts — ONLY public entry point for the Inventory module
export interface ReserveStockRequest {
  readonly orderId: string;
  readonly sku: string;
  readonly quantity: number;
}

export interface ReserveStockResult {
  readonly reservationId: string;
  readonly expiresAt: Date;
}

export interface InventoryFacade {
  reserveStock(
    req: ReserveStockRequest,
    signal: AbortSignal,
  ): Promise<ReserveStockResult>;
  releaseReservation(reservationId: string): Promise<void>;
}

// modules/orders/internal/place-order.service.ts
import type { InventoryFacade } from "../../inventory";

const RESERVE_TIMEOUT_MS = 1_500;

export interface OrderPlacedEvent {
  readonly type: "orders.placed.v1";
  readonly orderId: string;
  readonly customerId: string;
  readonly totalCents: number;
  readonly occurredAt: string;
}

export interface DomainEventBus {
  publish(event: OrderPlacedEvent): Promise<void>;
}

export interface OrderRepository {
  saveDraftAndConfirm(input: {
    orderId: string;
    customerId: string;
    sku: string;
    quantity: number;
    reservationId: string;
    totalCents: number;
  }): Promise<void>;
}

export class PlaceOrderService {
  constructor(
    private readonly ordersRepo: OrderRepository,
    private readonly inventory: InventoryFacade,
    private readonly eventBus: DomainEventBus,
  ) {}

  async execute(input: {
    orderId: string;
    customerId: string;
    sku: string;
    quantity: number;
    unitPriceCents: number;
  }): Promise<{ orderId: string; reservationId: string }> {
    if (input.quantity <= 0 || input.unitPriceCents < 0) {
      throw new Error("Invalid order quantity or unit price");
    }

    // Enforce bounded execution even for in-process calls so extracting
    // Inventory to a remote gRPC service later preserves SLA contracts.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RESERVE_TIMEOUT_MS);

    let reservationId: string | null = null;
    try {
      const reservation = await this.inventory.reserveStock(
        { orderId: input.orderId, sku: input.sku, quantity: input.quantity },
        controller.signal,
      );
      reservationId = reservation.reservationId;

      const totalCents = input.quantity * input.unitPriceCents;
      await this.ordersRepo.saveDraftAndConfirm({
        orderId: input.orderId,
        customerId: input.customerId,
        sku: input.sku,
        quantity: input.quantity,
        reservationId,
        totalCents,
      });

      // Notify downstream modules (payments, notifications, analytics) without direct coupling.
      await this.eventBus.publish({
        type: "orders.placed.v1",
        orderId: input.orderId,
        customerId: input.customerId,
        totalCents,
        occurredAt: new Date().toISOString(),
      });

      return { orderId: input.orderId, reservationId };
    } catch (err) {
      // Compensate stock reservation if persisting the order fails.
      if (reservationId !== null) {
        await this.inventory.releaseReservation(reservationId).catch((releaseErr) => {
          console.error("Failed to release stock reservation", {
            reservationId,
            orderId: input.orderId,
            releaseErr,
          });
        });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
```

**Keno eta production-ready?** Ekhane `PlaceOrderService` kokhonoi `Inventory` er implementation class ba DB table jane na. Ajke `InventoryFacade` ekta in-process class (0.01ms call), kintu 2 bochor por jodi `Inventory` ke alada Go microservice e extract koren, tahole shudhu `GrpcInventoryClient implements InventoryFacade` inject korlei cholbe — `PlaceOrderService` e ek line code-o change korte hobe na.

### Example 2: Automated Module Boundary Enforcement in CI (ESLint Flat Config)

Manush deadline er chape shortcut ney — "ekbar er jonno `modules/inventory/internal/db.ts` import kore nei." Ei shortcut rokhar ekmatro reliable upay holo CI build e automated boundary rule lagano.

```ts
// eslint.config.mjs — Architectural fitness function for a Modular Monolith
import boundaries from "eslint-plugin-boundaries";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    plugins: { boundaries },
    settings: {
      // Classify files into public entry points vs private module internals
      "boundaries/elements": [
        { type: "module-public", pattern: "src/modules/*/index.ts", capture: ["module"] },
        { type: "module-internal", pattern: "src/modules/*/internal/**", capture: ["module"] },
        { type: "shared-kernel", pattern: "src/shared/**" },
      ],
    },
    rules: {
      "boundaries/element-types": [
        "error",
        {
          // Deny all cross-module imports by default
          default: "disallow",
          rules: [
            {
              // A module's internal code can import its own internals,
              // any other module's public facade (index.ts), and shared infra.
              from: ["module-internal", "module-public"],
              allow: [
                "shared-kernel",
                "module-public",
                ["module-internal", { module: "${from.module}" }],
              ],
            },
            {
              // Shared kernel must remain pure infra (logger, tracing, clock)
              // and must NEVER depend back on business modules.
              from: ["shared-kernel"],
              allow: ["shared-kernel"],
            },
          ],
        },
      ],
    },
  },
);
```

**Ei config ki guarantee kore?** Keo jodi `src/modules/orders/internal/place-order.service.ts` theke `src/modules/inventory/internal/stock.repo.ts` import kore, CI pipeline immediately lint error diye PR block kore debe. Shudhu `src/modules/inventory/index.ts` (public facade) import kora allowed. Ebhabe ekta monolith bochorer por bochor clean modular thake.

### Example 3: Logical Schema-per-Module Data Ownership in PostgreSQL 16

Code boundary thakleo jodi shob module ek-i `app_user` DB credential use kore, tahole keo na keo raw SQL e cross-module `JOIN` likhe felbe. Nicher PostgreSQL 16 setup e prottek module er jonno alada schema ebong least-privilege role create kora hoyeche jate database engine nijei data ownership enforce kore.

```sql
-- 1. Lock down the default public schema so no accidental shared tables are created
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- 2. Create isolated schemas per business capability
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS inventory;

-- 3. Create dedicated non-superuser roles (passwords injected via secrets manager / env)
CREATE ROLE orders_svc LOGIN PASSWORD 'replace_via_secrets_manager_orders';
CREATE ROLE inventory_svc LOGIN PASSWORD 'replace_via_secrets_manager_inventory';

-- 4. Grant strict schema ownership: orders_svc CANNOT read or join inventory tables
GRANT USAGE, CREATE ON SCHEMA orders TO orders_svc;
REVOKE ALL ON SCHEMA inventory FROM orders_svc;

GRANT USAGE, CREATE ON SCHEMA inventory TO inventory_svc;
REVOKE ALL ON SCHEMA orders FROM inventory_svc;

-- 5. Set default search_path per role so queries resolve cleanly within their boundary
ALTER ROLE orders_svc SET search_path TO orders;
ALTER ROLE inventory_svc SET search_path TO inventory;

-- 6. Orders table stores opaque sku_code without cross-schema FOREIGN KEY constraints
CREATE TABLE orders.customer_orders (
    order_id        UUID PRIMARY KEY,
    customer_id     UUID NOT NULL,
    sku_code        TEXT NOT NULL,          -- Opaque reference owned by inventory module
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    total_cents     BIGINT NOT NULL CHECK (total_cents >= 0),
    status          TEXT NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Inventory table stays strictly isolated in the inventory schema
CREATE TABLE inventory.stock_items (
    sku_code        TEXT PRIMARY KEY,
    available_qty   INTEGER NOT NULL CHECK (available_qty >= 0),
    reserved_qty    INTEGER NOT NULL CHECK (reserved_qty >= 0),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Transfer table privileges explicitly to each owning service role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA orders TO orders_svc;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA inventory TO inventory_svc;
```

**Extraction readiness:** Kal jodi `Inventory` workload 20x bere jay ebong apnake alada RDS instance e move korte hoy, tahole shudhu `pg_dump --schema=inventory` kore notun server e restore korben ar `inventory_svc` connection string change korben. Kono cross-schema foreign key ba cross-schema join na thakay migration zero-drama te complete hobe. Legacy monolith theke step-by-step migration er pattern dekhun [Legacy Modernization & the Strangler Fig](/track-10-architecture-patterns/09-legacy-migration-strangler-fig) module e.

## 5. System Designer's Trade-offs

Nicher table e char-ta architectural style er concrete comparison dewa holo:

| Dimension | Unstructured Monolith | Modular Monolith | Microservices | Distributed Monolith (Anti-Pattern) |
|---|---|---|---|---|
| **Deployment Unit** | Single binary / container | Single binary / container | N independent services | N services, deployed in lockstep |
| **Inter-Module Call Latency** | ~10–50 ns (in-process) | ~10–50 ns (in-process) | 1–20 ms (RPC / HTTP + serialization) | 5–100+ ms (chatty multi-hop RPC) |
| **Data Consistency** | Local ACID transactions | Local ACID (schema-isolated) | Eventual consistency (Sagas, Outbox) | Broken ACID + shared DB locks |
| **Team Autonomy (10 vs 100 devs)** | High at 5 devs; collapses > 15 devs | High up to ~50–80 devs | Highest at 50–5,000+ devs | Terrible at any team size |
| **Independent Scaling** | Whole app scales together | Whole app (or selective worker pools) | Per-service CPU, RAM, GPU scaling | Forced to scale coupled services together |
| **Operational Overhead** | Very low (1 CI/CD, 1 monitor) | Low (1 CI/CD + lint fitness checks) | High (K8s, mesh, tracing, N pipelines) | Maximum (high ops cost, zero benefit) |
| **Refactoring Cost** | Low early, extreme later | Low (compiler + facade contracts) | High (versioned APIs, multi-repo rollouts) | Extreme (coordinated breaking changes) |

### When to Use

- **Use a Modular Monolith when:**
  - Apnar team size **1 to 50 engineers** ebong product-market fit ba domain boundaries ekhono evolve korche.
  - Apni fast iteration, simple local development, ACID transaction, ar low infrastructure bill chan.
  - Future e specific bottleneck module (e.g., video encoder, payment gateway, search indexer) ke alada service e extract korar optionality rakhte chan.
- **Use Microservices when:**
  - Apnar engineering org **50+ engineers** (5+ stream-aligned teams) cross koreche ebong monolith repo te deployment contention ar merge queue velocity bottleneck hoye darieche.
  - Ekta specific subsystem er radically different scaling profile, runtime language, security boundary (e.g., PCI-DSS vault), ba SLA requirement ache.
  - Apnar dedicated platform/DevOps maturity ache: automated CI/CD, container orchestration, centralized logging, distributed tracing, ebong on-call runbooks.

### When NOT to Use

- **Do NOT use Microservices when:**
  - Startup early stage e domain model bar bar change hocche — bhul boundary te service split korle refactoring 10x expensive hoye jay.
  - Team e Kubernetes, observability, ebong distributed systems debugging er experience nei — engineering time product er cheye YAML ar network flakiness fix kortei shesh hobe.
  - Shudhu "scalability" er jonno — stateless modular monolith + read replicas + caching + async worker queue diye millions of daily users serve kora jay.
- **Do NOT stick with a Single Monolith when:**
  - Deployment frequency daily theke weekly/bi-weekly te neme esheche karone 15 ta team ek-i release pipeline e wait korche.
  - Ekta non-critical analytics/reporting module memory spike kore core checkout process OOMKill kore dicche.

### Pros & Cons

- **Modular Monolith Pros:** Fastest time-to-market, sub-millisecond module calls, trivial debugging/profiling, ACID transactions, clean extraction path to microservices.
- **Modular Monolith Cons:** Single runtime/language lock-in, single blast radius on process crash/OOM, shared deployment queue at large org scale (> 80–100 devs), requires strict CI discipline to prevent boundary erosion.
- **Microservices Pros:** Independent deployments per team, fine-grained hardware/autoscaling per service, polyglot technology choice, strict fault and compliance isolation.
- **Microservices Cons:** Network unreliability and tail latency amplification, distributed transaction complexity, high cloud + platform engineering cost, harder end-to-end debugging and integration testing.

### Alternatives

- **Macroservices / Service-Oriented Architecture (3–7 Coarse Services):** 100 ta nano-service na baniye system ke 3–5 ta boro coarse-grained service (e.g., Core Commerce, Payments, Search/Recommendations, Async Media Pipeline) e bhag kora. Beshi bhag growth-stage company (50–300 devs) er jonno sweet spot.
- **Monolith + Async Workers / Serverless Functions:** Core synchronous API modular monolith e rekhe heavy background jobs (PDF generation, thumbnail resizing, webhook delivery) ke queue-driven worker ba [Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture) e offload kora.
- **Cell-Based Architecture:** Ek-i modular monolith ke multiple isolated shard/cell (e.g., per region ba per tenant group) e deploy kore blast radius limit kora, microservice split charai.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Premature Microservices Before Domain Stability (The Nano-Service Trap)

- **Symptom:** Ekta 8-person team 22 ta microservice build koreche; ekta simple feature change korte 5 ta service er PR, 5 ta schema migration, ar 3 din coordination lage.
- **Root Cause:** Domain boundaries clear howar agei entity-per-service (CRUD wrappers) design kora hoyeche. Prottek business concept change hole network API contract break hoy.
- **Fix:** Martin Fowler er **MonolithFirst** strategy follow korun. Modular monolith diye shuru korun, domain stabilize howar por shudhu proven scaling ba organizational bottleneck module ke [Strangler Fig](/track-10-architecture-patterns/09-legacy-migration-strangler-fig) pattern diye extract korun. Jodi already nano-services baniye felen, tahole tightly coupled service pair gulo ke merge back korte hesitation korben na.

### Pitfall 2: Shared Database Across Microservices

- **Symptom:** `Billing Service` e ekta harmless-looking column migration chalano holo, ar 5 minute por `Orders Service` production e 500 error throw korte shuru korlo.
- **Root Cause:** Multiple services ek-i database schema ar credentials share kore direct SQL queries chalacche — database becomes an undocumented, unversioned integration contract.
- **Fix:** Separate DB roles ebong separate schemas/databases enforce korun (Example 3 er moto). Cross-service read lagle public API, event-driven local projection, ba CQRS read model use korun.

### Pitfall 3: Cascading Failures from Deep Synchronous RPC Chains

- **Symptom:** `Recommendations Service` e slow query er karone latency 50ms theke 4s hoye geche; 2 minute er moddhe `ProductPage`, `Cart`, ar `API Gateway` er shob worker threads exhaust hoye puro site down.
- **Root Cause:** Service A -> B -> C -> D synchronous call chain e strict per-hop timeout, retry budget, circuit breaker, ar graceful degradation nei. Retry storm downstream load ke 3x–5x multiply kore diyeche.
- **Fix:** Non-critical side effects (emails, analytics, loyalty points) ke async message queue te move korun. Critical sync calls e aggressive deadlines/timeouts, exponential backoff with jitter, circuit breakers, ebong fallback responses (e.g., return cached/default recommendations) add korun ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

### Pitfall 4: Unenforced Modular Monolith Boundaries ("Big Ball of Mud" Regression)

- **Symptom:** Team bolche tara "modular monolith" banacche, kintu 9 mash por `Orders` module 14 ta onno module er internal helper ar ORM model directly import kore boshe ache; ekta module extract korte gele 200 ta compile error ashe.
- **Root Cause:** Module boundaries shudhu convention ba wiki document e chilo, automated CI check e na. Deadline pressure e shortcut gulo accumulate hoyeche.
- **Fix:** Day one thekei automated architectural fitness functions (ESLint `boundaries`, Go `internal/` directory, ArchUnit, Packwerk) CI pipeline e `error` level e enforce korun, ebong database level e schema-per-module role isolation lagan.

### Pitfall 5: Ignoring Conway's Law During Migration

- **Symptom:** Monolith ke 8 ta microservice e split kora hoyeche, kintu delivery speed bare ni — ekhono ekta feature ship korte 3 ta team er approval ar synchronized release lage.
- **Root Cause:** Technical architecture change kora hoyeche kintu org structure purono siloed (Frontend / Backend / DBA / QA) e roye geche. Code boundary ar team communication boundary match korche na.
- **Fix:** Inverse Conway Maneuver apply korun — cross-functional stream-aligned teams (5–9 people) form korun jara ekta business capability er API, DB schema, deployment, ebong on-call end-to-end own korbe.

### 1-Minute Cheat Sheet

- **Default Choice:** Start with a **Modular Monolith** unless you already have 50+ engineers, crystal-clear domain boundaries, and a platform team.
- **Golden Rule of Boundaries:** Decompose by **business capability** (what changes together stays together), never by technical layer or single database table.
- **Enforce or Erode:** Modular monolith boundaries without CI fitness checks (ESLint boundaries / Go `internal/` / ArchUnit) decay into a Big Ball of Mud within 6 months.
- **Database-per-Service:** One service owns its schema and credentials; zero cross-service SQL joins or cross-schema foreign keys.
- **Cross-Service Reads:** Replace SQL joins with API Composition (simple reads), Event-Driven Local Projections (low-latency reads), or CQRS Read Models (complex queries).
- **Network Boundary Cost:** Moving from in-process (~50ns) to network RPC (~5ms) adds ~100,000x latency, partial failures, tail-latency amplification, and compound availability loss (`0.999 ^ 5 = 99.5%`).
- **Distributed Monolith Smell Test:** Lockstep deployments + shared DB + shared domain model library + deep sync RPC chains = worst of both worlds.
- **Async by Default for Side Effects:** Never block checkout on email, analytics, or loyalty RPCs; publish a domain event via transactional outbox instead.
- **Conway's Law:** Architecture mirrors org communication; align 1–3 cohesive services to one stream-aligned two-pizza team (5–9 engineers) — never split one service across two teams.
- **Evolution Path:** Modular Monolith (logical schemas) -> Extract proven bottlenecks selectively via Strangler Fig -> Coarse-grained Macroservices -> Fine-grained Microservices only where org/scale demands it.
