---
title: "GraphQL"
description: "Schema-driven APIs, resolver execution, DataLoader batching, query complexity guards, persisted queries, caching trade-offs, and multi-team federation."
---

# GraphQL

> GraphQL holo ekta typed query language ar runtime jekhane client nijei thik kore exact kon data lagbe — over-fetching ar multi-hop waterfall bondho hoy. Ei module e amra GraphQL er internal execution theke shuru kore N+1 fix, DoS defense, caching, ar multi-team federation porjonto production architecture shikhbo.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [Real-Time Communication](/track-02-networking/09-real-time-communication)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce marketplace er product details page banacchen — web, iOS, ar Android tin platform er jonno. Ekta product page render korte client er 4 ta jinish lage: product er basic info, seller er rating, top 5 review, ar protiti reviewer er naam ar avatar.

Traditional [REST API Design](/track-03-api-design/01-rest-api-design) e ei ekta screen load korte ki hoy?

1. **Under-fetching (network waterfall):** Client prothom e call kore `GET /products/42`. Response theke `sellerId` peye abar call kore `GET /sellers/9`, parallel e `GET /products/42/reviews?limit=5`, ar shei review theke 5 ta `userId` niye arekta call `GET /users?ids=1,2,3,4,5`. 4G mobile network e protiti round-trip jodi 80ms hoy, tahole shudhu sequential network hop ei 240ms–320ms noshto hoye jay.
2. **Over-fetching (wasted bandwidth):** Mobile app er home feed card e shudhu `id`, `title`, `price`, ar `thumbnailUrl` (280 bytes) dorkar. Kintu `GET /products/42` return kore 45 ta field shoho 18 KB JSON payload — warehouse weight, SEO metadata, tax rules shob shoho. Low-end phone e ei extra JSON download ar parse korte battery ar CPU duitai pore.
3. **Endpoint explosion:** Product team bollo iOS er jonno alada compact endpoint banan (`/v1/ios/product-card`), web er jonno `/v1/web/product-full`, admin er jonno `/v1/admin/product-audit`. Koyek mash er moddhei backend team UI-specific endpoint maintain korte korte hapiye othe.

Ekta simple analogy bhabun: **REST holo fixed thali menu, ar GraphQL holo custom order slip.** Fixed thali order korle apnar shudhu bhaat ar dal lagleo shathe 6 ta item chole ashe (over-fetching), ar alada misti chaile arekbar waiter dakte hoy (under-fetching). GraphQL e apni ekta strict menu (Schema) dekhe exact kon kon item lagbe likhe ekta slip e pathan, ar kitchen ekbar ei shob ready kore pathiye dey.

**GraphQL** 2012 shale Meta (Facebook) banaiyechilo tader mobile News Feed er bandwidth ar latency problem solve korar jonno. Aaj GitHub (v4 API), Shopify (Storefront & Admin APIs), Netflix (federated studio ar consumer graphs), Airbnb, ar Pinterest massive scale e GraphQL use kore. Kintu GraphQL magic bullet na — client ke flexible query dewar price hisebe server e N+1 database explosion, HTTP caching broken hoya, ar malicious nested query DoS er moto notun engineering challenge toiri hoy. Ei module e amra puro mechanism ta deep dive korbo.

## 2. Architecture & Visual Diagram

Ekta production-grade GraphQL API shudhu ekta server ar resolver na — er shamne thake edge caching, query validation, complexity guard, persisted query registry, ar pichone per-request batching (DataLoader) ba federated subgraphs.

```mermaid
flowchart LR
  CLIENT["Clients (Web / iOS / Android)"] --> CDN["CDN Edge (Persisted GET Cache)"]
  CDN --> GW["GraphQL Router / Gateway"]
  subgraph GUARD["Security & Execution Layer"]
    GW --> PQ["Persisted Query Registry"]
    PQ --> VAL["Parse, Validate & Cost Guard"]
    VAL --> EXEC["Resolver Execution Engine"]
    EXEC --> DL["Per-Request DataLoader"]
  end
  DL --> SVC1["Product Service"]
  DL --> SVC2["Review Service"]
  DL --> SVC3["User Service"]
  SVC1 --> DB1[("PostgreSQL")]
  SVC2 --> DB2[("PostgreSQL")]
  SVC3 --> REDIS[("Redis Cache")]
  GW -. "WebSocket / SSE" .-> PUBSUB["PubSub Broker (Subscriptions)"]
```

**Diagram walkthrough:**

- **Clients** HTTP `POST` (mutations ba dynamic queries) othoba HTTP `GET` (persisted queries) diye request pathay, ar real-time update er jonno WebSocket ba SSE connection open kore.
- **CDN Edge** cacheable `GET` persisted query response user er kachakachi edge thekei serve kore ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)).
- **GraphQL Router / Gateway** authentication, rate limiting, ar persisted query hash lookup handle kore ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).
- **Parse, Validate & Cost Guard** execution shuru howar agei query depth, alias count, ar estimated complexity score check kore; budget exceed korle request reject hoy.
- **Resolver Execution Engine** schema graph traverse kore protiti field resolve kore, ar **Per-Request DataLoader** duplicate downstream call gulo ke single batched DB ba service call e merge kore.
- **PubSub Broker** (jemon Redis Pub/Sub ba Kafka) multiple GraphQL server instance er moddhe live event fan-out kore jate Subscriptions horizontally scale korte pare.

## 3. Deep Dive & Working Mechanism

### 3.1 Schema, Queries, Mutations, and Subscriptions

GraphQL er heart holo **Schema Definition Language (SDL)** — ekta strongly typed contract ja client ar server er moddhe single source of truth hisebe kaaj kore. Schema te 3 ta root operation type thake:

- **Query (Reads):** Side-effect free data fetch. Ekta query te jodi 3 ta root field thake (jemon `product`, `viewer`, `recommendations`), GraphQL spec onujayi server ei 3 ta root field **parallel** e execute korte pare.
- **Mutation (Writes):** State change korar operation (`createOrder`, `updateProfile`). Spec strictly bole: ekta mutation request e multiple root field thakle tader **sequentially (top to bottom)** execute korte hobe, jate race condition na hoy (jemon age `addItemToCart`, tarpor `applyCoupon`).
- **Subscription (Real-time Push):** Long-lived stream jekhane server event push kore (jemon `orderStatusUpdated(orderId: ID!)`). Modern GraphQL e eta `graphql-transport-ws` WebSocket subprotocol othoba HTTP Server-Sent Events (SSE) er upor chole ([Real-Time Communication](/track-02-networking/09-real-time-communication)). Subscription stateful connection hold kore, tai multi-node deployment e ekta shared PubSub layer (Redis Pub/Sub ba NATS) lage jate Node A te mutation hole Node B te connected client event pay.

**Type system building blocks:**

| SDL Construct | Purpose | Example |
|---|---|---|
| Scalar | Leaf primitive value | `ID`, `String`, `Int`, `Float`, `Boolean`, custom `DateTime` |
| Object & Non-Null (`!`) | Structured entity; `!` means never `null` | `type Product { id: ID! title: String! }` |
| List (`[...]`) | Ordered collection with nullability rules | `[Review!]!` (non-null list of non-null reviews) |
| Input Type (`input`) | Structured arguments for mutations/filters | `input CreateOrderInput { sku: ID! qty: Int! }` |
| Interface & Union | Polymorphic return types | `union OrderResult = Order \| OutOfStockError` |
| Directive (`@`) | Metadata modifying validation, execution, or caching | `@deprecated(reason: "Use priceCents")`, `@key` |

**Two critical production schema patterns:**

1. **Errors as data (Union results):** GraphQL er top-level `errors` array untyped — client code e string message parse kora fragile. Tai expected business error (`OutOfStockError`, `InvalidCouponError`) gulo ke Union type hisebe schema te model korun; ar unexpected system failure (DB timeout, auth failure) top-level `errors` e rakhun.
2. **Relay Cursor Connections:** List return korar shomoy direct `[Review!]!` na diye `ReviewConnection` (`edges { cursor node { ... } }`, `pageInfo { hasNextPage endCursor }`) pattern use korun. Ete future e pagination metadata ba total count add kora jay kono breaking change chharai.
3. **Versionless evolution:** REST er moto `/v1`, `/v2` URL bananor bodole GraphQL e notun field add kora hoy ar purono field e `@deprecated` mark kora hoy. Telemetry dekhe jokhon purono field er usage 0% e name, tokhon remove kora hoy ([API Contracts, Versioning & Evolution](/track-03-api-design/07-api-contracts-versioning)).

### 3.2 Resolver Execution Engine & Null Bubbling

Ekta GraphQL request server e ashle execution engine 4 ta strict phase diye jay:

1. **Lexing & Parsing:** Raw query text ke Abstract Syntax Tree (AST) te convert kora hoy. Syntax bhul thakle execution shuru howar agei error return hoy.
2. **Validation:** AST ke schema er shathe match kore check kora hoy — shob requested field exist kore kina, argument type match kore kina, fragment loop ache kina, ar custom security rules (depth, complexity) pass kore kina.
3. **Execution:** Engine root operation type (`Query` ba `Mutation`) theke tree traverse shuru kore. Protiti field er jonno tar **resolver function** call hoy ei signature e: `resolver(parent, args, context, info)`.
   - `parent`: upor er level er resolved object.
   - `args`: oi field e pathano client arguments (jemon `limit: 5`).
   - `context`: per-request shared object (authenticated user, DB pool, DataLoader instances, trace ID).
   - `info`: query AST ar schema metadata (field selection inspection er jonno).
   - Jodi kono scalar field er jonno custom resolver na lekha hoy, GraphQL er **default resolver** automatically `parent[fieldName]` return kore.
   - Ek-i level er sibling resolver gulo concurrent/parallel e chole; child resolver parent resolve howar por chole.
4. **Serialization:** Resolved tree ke `{ "data": ..., "errors": ... }` JSON format e serialize kore client e pathano hoy.

**Null Bubbling — ekta subtle kintu dangerous rule:**

Dhorun `User` type e `email: String!` (non-null) mark kora ache, ar `Order.customer: User!` non-null. Execution er shomoy kono karone `email` resolver fail korlo ba `null` return korlo. GraphQL contract promise koreche `email` kokhono `null` hobe na — tai engine puro `User` object takei `null` kore dey. Jehetu `Order.customer` o non-null (`User!`), null bubble up hoye puro `Order` object ke wipe out kore dey! Jodi root `order` field o non-null hoy, tahole puro response `{"data": null}` hoye jay — baki 9 ta healthy field thakar poreo UI blank hoye jabe.

**Rule of thumb:** Output object e field gulo ke **default nullable** rakhun, shudhu truly invariant identifier (`id: ID!`) ar guaranteed metadata te `!` din. Input argument e `!` use kora safe, karon sheta client request validate kore.

### 3.3 The N+1 Problem and DataLoader

GraphQL er shobcheye infamous performance killer holo **N+1 query problem**. Jehetu protiti field resolver independent bhabe run kore, parent resolver jane na child resolver ki data chaibe.

Ekta concrete math dekhi. Client query korlo top 50 orders ar protiti order er customer naam:

```graphql
query RecentOrders {
  orders(first: 50) {
    id
    totalCents
    customer {
      name
    }
  }
}
```

Naive implementation e ki ghotbe?

1. `Query.orders` resolver `1` ta SQL query chalay: `SELECT id, total_cents, customer_id FROM orders LIMIT 50`.
2. Tarpor GraphQL engine 50 ta order er jonno 50 bar `Order.customer` resolver call kore.
3. Protiti `Order.customer` call database e alada query pathay: `SELECT id, name FROM users WHERE id = $1`.

Total SQL queries = `1 + 50 = 51`. Ebar bhabun protiti order e jodi 5 ta `items` thake ar protiti item e `product` field thake: `1 + 50 + (50 * 5) = 301` database round-trip ekta single HTTP request er jonno! Protiti DB query jodi 2ms o ney, latency 10ms theke jump kore 600ms+ hoye jabe, ar PostgreSQL connection pool seconds er moddhe saturate hoye jabe.

**Solution: DataLoader (Batching + Per-Request Memoization)**

DataLoader dui ta mechanism combine kore ei explosion thamay:

1. **Tick-level Batching:** Jokhon 50 ta `Order.customer` resolver parallel e `context.loaders.userById.load(customerId)` call kore, DataLoader shathe shathe DB hit kore na. Shey current event-loop tick (`process.nextTick` / microtask queue) shesh howa porjonto shob key collect kore, tarpor ekbar `batchLoadFn([12, 45, 7, ...])` call kore. Database e jay shudhu **ekta** query: `SELECT id, name FROM users WHERE id = ANY($1)`. 51 queries collapse hoye **2 queries** hoye jay!
2. **Per-Request Deduplication Cache:** Jodi 50 ta order er moddhe 18 ta order ek-i `customerId = 7` er hoy, DataLoader memory map e `7` er promise cache kore rakhe — SQL `ANY($1)` array te `7` shudhu ekbar jay.

```mermaid
sequenceDiagram
  participant E as Execution Engine
  participant DL as User DataLoader
  participant DB as PostgreSQL

  Note over E,DB: Naive approach sends 50 separate SELECT queries
  E->>DL: load("u1") from Order 1
  E->>DL: load("u2") from Order 2
  E->>DL: load("u1") from Order 3 (cache hit)
  Note over DL: End of event-loop tick batches unique keys
  DL->>DB: SELECT * FROM users WHERE id = ANY(["u1", "u2"])
  DB-->>DL: Returns rows for u1 and u2
  DL-->>E: Resolves Order 1, Order 2, Order 3 in exact key order
```

**DataLoader er 2 ta strict contract:**

- **Exact length and order:** `batchLoadFn(keys)` er return array er length oboshshoi `keys.length` er shoman hote hobe, ar `result[i]` oboshshoi `keys[i]` er result (ba missing hole `null` / `Error`) hote hobe. SQL `WHERE id = ANY($1)` row gulo arbitrary order e return kore — tai code e `Map` baniye `keys.map(k => rowMap.get(k) ?? null)` kortei hobe.
- **Strictly per-request lifecycle:** DataLoader kokhono global singleton hisebe banaben na! Protiti incoming HTTP request e notun `DataLoader` instance create kore `context` e inject korte hobe. Global loader use korle User A er private data User B peye jabe ar cache kokhono expire hobe na.

### 3.4 Query Complexity, Depth Limiting, and Security Guards

REST API te server thik kore ekta endpoint koto kaj korbe. GraphQL e client arbitrary graph traversal likhte pare — tai ekta 250-byte HTTP request puro database ke crash korate pare (asymmetric DoS).

**Main GraphQL attack vectors:**

1. **Cyclic / deep nesting:** `User` er `friends` ache, `Friend` o ekta `User`. Attacker 12 level deep query pathale (`user { friends { friends { ... } } }`), branching factor 20 dhorle theoretical node count `20^12` (4 quadrillion er beshi) — server OOM crash korbe.
2. **Alias amplification (batching abuse):** GraphQL ek-i field multiple bar different alias diye call korte dey: `a1: login(...) a2: login(...) ... a500: login(...)`. Ekta HTTP request e 500 ta expensive password-hash ba search call! Standard IP-based HTTP rate limiter (jemon 60 req/min) etake shudhu **1 request** hisebe count korbe.
3. **Field duplication & circular fragments:** Same expensive field bar bar fragment diye include kore execution time barano.
4. **Production introspection:** `__schema` ar `__type` query public production e open thakle attacker second er moddhe apnar pura API surface, internal admin mutation, ar hidden field map kore felte pare.

**Production defense-in-depth checklist:**

- **Static depth limit:** Validation phase ei query AST depth check kore max 6–8 level er beshi hole reject korun.
- **Alias & token limit:** Per query max alias (jemon 15–25) ar max AST token count (jemon 2,000) enforce korun.
- **Query Cost / Complexity Analysis:** Protiti field er cost assign korun (scalar = 0, object = 1, DB connection = multiplier * `first` argument). Dhorun `orders(first: 50) { items(first: 10) { product { title } } }` er cost = `50 * (1 + 10 * 1) = 550`. Server er max budget jodi `1000` hoy, budget exceed korlei execution shuru howar agei `400` / `QUERY_TOO_COMPLEX` error din.
- **Cost-based rate limiting:** Per-request token bucket na baniye user er complexity budget rate-limit korun — jemon per minute 10,000 complexity points ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)).
- **Disable introspection & field suggestions** in public production, ar protiti downstream call e hard timeout (jemon 3s–5s) set korun.

### 3.5 Persisted Queries (APQ vs Trusted Documents)

Mobile app e ekta complex product query text 8 KB–25 KB porjonto hote pare. Protiti request e ei boro text upload kora (slow mobile uplink), parse kora, ar validate kora pure waste.

Er duita production solution ache:

**1. Automatic Persisted Queries (APQ):**
- Step 1: Client query text na pathiye shudhu tar SHA-256 hash pathay (`GET /graphql?extensions={"persistedQuery":{"version":1,"sha256Hash":"abc123..."}}`).
- Step 2: Server (ba Gateway) Redis/memory te hash ta khuje. Hit hole direct cached AST execute kore — upload payload 15 KB theke 120 bytes e neme ashe!
- Step 3: Cache miss hole server `PersistedQueryNotFound` return kore; client tokhon hash + full query text pathay, server sheta cache kore ar execute kore.
- *Limitation:* APQ bandwidth bachay ar `GET` request enable kore, kintu **security boundary na** — attacker still notun malicious query register korte pare.

**2. Safelisted Persisted Operations (Trusted Documents):**
- CI/CD pipeline e web, iOS, ar Android codebase theke shob GraphQL query build-time e extract kore SHA-256 hash shoho ekta immutable artifact (S3 / Redis / Gateway config) e publish kora hoy.
- Production GraphQL gateway **arbitrary ad-hoc query strings completely block kore dey** — shudhu registered hash allow kore!
- Result: Zero arbitrary DoS risk, zero runtime parsing/validation CPU (pre-validated AST cache), tiny network payloads, ar clean `GET` URLs ja CDN cache korte pare. Shopify, Meta, ar Netflix er moto boro first-party apps sobai Trusted Documents pattern follow kore.

### 3.6 Caching Challenges & Multi-Layer Solutions

REST API te caching natural: `GET /products/42` ekta unique URL, response HTTP `200 OK` shoho `Cache-Control: public, max-age=300` ar `ETag` dile browser ar CDN effortlessly cache kore ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).

GraphQL e ei standard HTTP caching **4 ta karone bhenge jay**:

1. Shob request single endpoint `POST /graphql` e jay — CDN ar browser default e `POST` cache kore na.
2. GraphQL application-level error thakleo HTTP status `200 OK` return kore — naive HTTP cache error response cache kore felte pare.
3. Ekta single query te **mixed visibility & TTL** thake: `product.title` (public, 1 hour cacheable) ar `viewer.cartCount` (private, `no-store`) ekshathe thakle puro response public CDN e rakha jabe na.
4. Multiple different queries same entity (`Product:42`) return kore — ekta mutation e `Product:42` update hole kon kon cached query invalidate korte hobe sheta URL dekhe bojha jay na.

**Production GraphQL e 4-layer caching strategy:**

1. **Client-Side Normalized Cache (Apollo Client, Relay, urql):** Client GraphQL response ke flat entity table e normalize kore, key hoy `__typename + id` (jemon `Product:42`). Jokhon mutation `updateProductPrice` updated `Product:42` return kore, cache automatic bhabe screen er shob component update kore dey — kono manual refetch lage na.
2. **Edge / CDN Caching via Persisted GET + `@cacheControl`:** Read-only public queries ke **Persisted Query + HTTP `GET`** diye pathan. Schema te `@cacheControl(maxAge: 300, scope: PUBLIC)` directive set korun. Server execution shomoy shob resolved field er `min(maxAge)` calculate kore `Cache-Control` header set kore; kono ekta field `PRIVATE` ba `maxAge: 0` hole header automatically `private, no-store` hoye jay.
3. **GraphQL-Aware Edge Cache (Surrogate Keys):** Specialized GraphQL gateways (Apollo Router, Stellate, Fastly/Cloudflare Workers) response e thaka shob `__typename:id` collect kore `Surrogate-Key: Product:42 Seller:9` header lagay. Mutation `Product:42` modify korle single API call e shudhu `Product:42` tag thaka cached queries purge kora jay.
4. **Server-Side Entity / DataLoader Caching (Redis):** High-traffic read data ke downstream service ba DataLoader level e Redis e cache korun ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Ete REST, gRPC, ar GraphQL shob consumer ek-i cache ar invalidation logic share kore ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)).

### 3.7 Federation for Multi-Team Graphs

Ekta chhoto startup e single monolithic GraphQL server darun kaaj kore. Kintu jokhon 15 ta domain team ar 80 ta microservice hoye jay ([Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)), tokhon single GraphQL repo bottleneck hoye jay: daily merge conflict, 20 minute CI build, ek team er bug e puro API crash, ar unclear ownership.

Er modern industry solution holo **GraphQL Federation (Apollo Federation v2 / GraphQL Fusion)** — ekta single unified **Supergraph** client er jonno, kintu pichone independent **Subgraphs** ja alada alada team own ar deploy kore.

```mermaid
flowchart TB
  CLIENT["Client App"] --> ROUTER["Federated Router (Query Planner)"]
  REGISTRY["Schema Registry (CI/CD Composition)"] -. "Supergraph SDL" .-> ROUTER
  ROUTER --> SG_PROD["Products Subgraph (Catalog Team)"]
  ROUTER --> SG_REV["Reviews Subgraph (Trust Team)"]
  ROUTER --> SG_USER["Users Subgraph (Identity Team)"]
  SG_PROD --> DB_P[("Products DB")]
  SG_REV --> DB_R[("Reviews DB")]
  SG_USER --> DB_U[("Users DB")]
```

**Federation kivabe under the hood kaaj kore:**

1. **Subgraph ownership:** Products team `Product` entity define kore `@key(fields: "id")` diye. Reviews team `Product` er database touch kore na — tara nijer subgraph e `Product` extend kore shudhu `reviews` field add kore.
2. **Build-time Composition:** CI/CD te protiti team nijer subgraph schema **Schema Registry** te publish kore. Composition engine check kore type conflict, breaking change, ba missing `@key` ache kina. Sob valid hole ekta single **Supergraph SDL** artifact toiri hoy, ja **Router** (Rust-based Apollo Router ba Go-based Cosmo Router) zero-downtime e reload kore.
3. **Distributed Query Planning:** Client query korlo `product(id: "42") { title reviews { rating author { name } } }`. Router er **Query Planner** ekta execution plan (DAG) banay:
   - *Step 1:* Products Subgraph ke query kore `{ product(id: "42") { id title } }`.
   - *Step 2:* Router pawa `id: "42"` niye Reviews Subgraph er special `_entities` resolver e pathay: `representations: [{ __typename: "Product", id: "42" }]` ar cheye ney `reviews { rating author { id } }`.
   - *Step 3:* Reviews theke pawa shob `author.id` batch kore Users Subgraph er `_entities` endpoint e pathay `name` anar jonno.
   - *Step 4:* Router tin subgraph er JSON merge kore client ke ekta single response return kore!
4. **Key Federation v2 Directives:**
   - `@key(fields: "id")`: Entity identify korar primary key (composite keys jemon `"id region"` o supported).
   - `@shareable`: Multiple subgraph ek-i field resolve korte parbe (jemon `Money` type ba cached `title`).
   - `@external` + `@requires`: Dhorun Shipping Subgraph er `shippingCost` calculate korte Products Subgraph er `weightGrams` lage — `@requires(fields: "weightGrams")` bolle Query Planner age Products theke `weightGrams` ene Shipping Subgraph e pass kore.

Federation e distributed tracing ([Distributed Tracing](/track-13-observability/04-distributed-tracing)) mandatory — OpenTelemetry trace context Router theke protiti subgraph e propagate korte hoy, noile kon subgraph p99 latency baracche sheta khuje pawa impossible.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Schema (SDL): Federation, Typed Errors & Caching Hints

Nicher GraphQL schema ta real-world e-commerce Products subgraph dekhaiche — ekhane Federation `@key`, HTTP edge `@cacheControl`, Relay cursor pagination, ar Union-based domain error modeling eksathe use kora hoyeche.

```graphql
# products.subgraph.graphql — Federated v2 schema with typed errors and cache hints

extend schema
  @link(url: "https://specs.apollo.dev/federation/v2.7", import: ["@key", "@shareable"])

enum CacheControlScope {
  PUBLIC
  PRIVATE
}

directive @cacheControl(
  maxAge: Int
  scope: CacheControlScope
) on FIELD_DEFINITION | OBJECT

type Product @key(fields: "id") @cacheControl(maxAge: 300, scope: PUBLIC) {
  id: ID!
  sku: String!
  title: String!
  priceCents: Int!
  # Inventory changes rapidly; force shorter TTL on this field only
  inStockCount: Int @cacheControl(maxAge: 10, scope: PUBLIC)
  # Nullable so a seller service hiccup does not null-bubble the whole Product
  seller: Seller
}

type Seller @key(fields: "id") {
  id: ID!
  displayName: String!
  ratingAverage: Float
}

# Relay-compliant cursor pagination types
type ProductEdge {
  cursor: String!
  node: Product!
}

type PageInfo {
  hasNextPage: Boolean!
  endCursor: String
}

type ProductConnection {
  edges: [ProductEdge!]!
  pageInfo: PageInfo!
}

# Typed domain errors modeled as a Union instead of untyped top-level errors
type OrderCreated {
  orderId: ID!
  totalCents: Int!
}

type OutOfStockError {
  sku: String!
  availableCount: Int!
  message: String!
}

type InvalidQuantityError {
  field: String!
  message: String!
}

union CreateOrderResult = OrderCreated | OutOfStockError | InvalidQuantityError

input CreateOrderInput {
  productId: ID!
  quantity: Int!
  idempotencyKey: String!
}

type Query {
  product(id: ID!): Product
  products(first: Int = 20, after: String): ProductConnection!
}

type Mutation {
  createOrder(input: CreateOrderInput!): CreateOrderResult!
}
```

Ekhane lokkho korun: `Product` er overall TTL `300s`, kintu `inStockCount` er `maxAge: 10`. Client jodi `inStockCount` select na kore, CDN response ta 5 minute cache korte parbe; select korle gateway automatically response `max-age=10` e namiye anbe. Ar `createOrder` e `idempotencyKey` thakay mobile retry korleo duplicate order hobe na ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).

### 4.2 Per-Request DataLoader with Batched PostgreSQL Query (TypeScript)

Ei TypeScript module ta dekhay kivabe N+1 query eliminate kore strict order-preserving DataLoader factory banate hoy, ja protiti HTTP request er jonno fresh context create kore.

```ts
// dataloaders.ts — Per-request DataLoader factory backed by PostgreSQL 16
import DataLoader from 'dataloader';
import type { Pool } from 'pg';

const MAX_BATCH_SIZE = 200;
const DB_STATEMENT_TIMEOUT_MS = 2_000;

export interface SellerRow {
  readonly id: string;
  readonly display_name: string;
  readonly rating_average: number | null;
}

export interface RequestLoaders {
  readonly sellerById: DataLoader<string, SellerRow | null>;
}

// Create a brand-new set of loaders for EVERY incoming HTTP request.
// Never share DataLoader instances across requests (prevents data leaks & stale memory).
export function createRequestLoaders(dbPool: Pool): RequestLoaders {
  const sellerById = new DataLoader<string, SellerRow | null>(
    async (sellerIds: readonly string[]): Promise<Array<SellerRow | null>> => {
      // Guard against empty batch calls
      if (sellerIds.length === 0) {
        return [];
      }

      // Single parameterized PostgreSQL query replaces N individual SELECT queries
      const queryText = `
        SELECT id, display_name, rating_average
        FROM sellers
        WHERE id = ANY($1::text[])
      `;

      const client = await dbPool.connect();
      try {
        // Scope statement_timeout strictly to this read-only transaction
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query(`SET LOCAL statement_timeout = ${DB_STATEMENT_TIMEOUT_MS}`);
        const { rows } = await client.query<SellerRow>(queryText, [sellerIds]);
        await client.query('COMMIT');

        // Index rows by ID because SQL ANY() does not guarantee input ordering
        const rowsById = new Map<string, SellerRow>();
        for (const row of rows) {
          rowsById.set(row.id, row);
        }

        // Strict DataLoader contract: output length and order MUST match input keys
        return sellerIds.map((id) => rowsById.get(id) ?? null);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    {
      maxBatchSize: MAX_BATCH_SIZE,
      cache: true, // Deduplicates identical sellerIds within the same request
    },
  );

  return { sellerById };
}
```

Ekhane 3 ta production detail khub critical: (1) `MAX_BATCH_SIZE = 200` rakha hoyeche jate ekta huge query 10,000-element `ANY($1)` array baniye PostgreSQL planner ke choke na kore, (2) `rowsById` Map diye exact key ordering guarantee kora hoyeche, ar (3) `createRequestLoaders(dbPool)` server er `context` factory te per-request call hobe jate kono cross-user cache leak na thake.

### 4.3 Query Depth, Alias, Complexity Guard & Trusted Document Gate (TypeScript)

Production e arbitrary DoS query atkanor jonno validation phase ei AST inspect korte hoy. Nicher code ta dekhay kivabe depth limit, alias limit, list-multiplied complexity score, ar persisted query safelist ekshathe enforce kora jay.

```ts
// graphql-guards.ts — Validation guards and persisted document lookup
import {
  Kind,
  parse,
  type DocumentNode,
  type FieldNode,
  type SelectionSetNode,
} from 'graphql';

const MAX_QUERY_DEPTH = 7;
const MAX_ALIAS_COUNT = 20;
const MAX_COMPLEXITY_SCORE = 1_000;
const DEFAULT_LIST_MULTIPLIER = 20;
const MAX_LIST_ARGUMENT = 100;

export interface QueryMetrics {
  readonly depth: number;
  readonly aliases: number;
  readonly complexity: number;
}

// Extract numeric pagination arguments like `first: 50` or `limit: 50`
function getListMultiplier(field: FieldNode): number {
  const limitArg = field.arguments?.find(
    (arg) => arg.name.value === 'first' || arg.name.value === 'limit',
  );
  if (!limitArg || limitArg.value.kind !== Kind.INT) {
    return 1;
  }
  const parsed = Number.parseInt(limitArg.value.value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIST_MULTIPLIER;
  }
  if (parsed > MAX_LIST_ARGUMENT) {
    throw new Error(`Pagination argument exceeds max limit of ${MAX_LIST_ARGUMENT}`);
  }
  return parsed;
}

function walkSelectionSet(
  selectionSet: SelectionSetNode,
  currentDepth: number,
  parentMultiplier: number,
): QueryMetrics {
  let maxDepth = currentDepth;
  let aliases = 0;
  let complexity = 0;

  for (const selection of selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      continue; // Production setups also expand FragmentSpread / InlineFragment nodes
    }
    if (selection.alias) {
      aliases += 1;
    }

    const fieldMultiplier = getListMultiplier(selection);
    const effectiveMultiplier = parentMultiplier * fieldMultiplier;
    // Scalar fields cost 1; nested objects scale with parent list size
    complexity += selection.selectionSet ? effectiveMultiplier : 1;

    if (selection.selectionSet) {
      const child = walkSelectionSet(
        selection.selectionSet,
        currentDepth + 1,
        effectiveMultiplier,
      );
      maxDepth = Math.max(maxDepth, child.depth);
      aliases += child.aliases;
      complexity += child.complexity;
    }
  }

  return { depth: maxDepth, aliases, complexity };
}

// Enforce Trusted Documents (safelist) + static cost guards before execution
export function resolveAndGuardQuery(
  persistedRegistry: ReadonlyMap<string, string>,
  requestHash: string | undefined,
  rawQuery: string | undefined,
  allowArbitraryQueries: boolean,
): { readonly document: DocumentNode; readonly metrics: QueryMetrics } {
  const querySource = requestHash ? persistedRegistry.get(requestHash) : undefined;

  if (!querySource && !allowArbitraryQueries) {
    throw new Error('PERSISTED_QUERY_NOT_ALLOWED: Unregistered GraphQL operation rejected');
  }

  const finalSource = querySource ?? rawQuery;
  if (!finalSource) {
    throw new Error('BAD_REQUEST: Missing persisted query hash or query body');
  }

  const document = parse(finalSource);
  let totalMetrics: QueryMetrics = { depth: 0, aliases: 0, complexity: 0 };

  for (const def of document.definitions) {
    if (def.kind === Kind.OPERATION_DEFINITION) {
      const m = walkSelectionSet(def.selectionSet, 1, 1);
      totalMetrics = {
        depth: Math.max(totalMetrics.depth, m.depth),
        aliases: totalMetrics.aliases + m.aliases,
        complexity: totalMetrics.complexity + m.complexity,
      };
    }
  }

  if (totalMetrics.depth > MAX_QUERY_DEPTH) {
    throw new Error(`QUERY_TOO_DEEP: Depth ${totalMetrics.depth} exceeds ${MAX_QUERY_DEPTH}`);
  }
  if (totalMetrics.aliases > MAX_ALIAS_COUNT) {
    throw new Error(`TOO_MANY_ALIASES: ${totalMetrics.aliases} exceeds ${MAX_ALIAS_COUNT}`);
  }
  if (totalMetrics.complexity > MAX_COMPLEXITY_SCORE) {
    throw new Error(
      `QUERY_TOO_COMPLEX: Cost ${totalMetrics.complexity} exceeds ${MAX_COMPLEXITY_SCORE}`,
    );
  }

  return { document, metrics: totalMetrics };
}
```

Ei guard ta execution engine touch korar agei chole — mane kono malicious query `first: 100` diye 3 level nest korle cost `100 * 100 * 100 = 1,000,000` dhora porbe ar 1 millisecond er bhitore reject hoye jabe, database e ekta query o jabe na. Production e `allowArbitraryQueries` shudhu staging/dev e `true` rakha hoy ar production e `false`.

## 5. System Designer's Trade-offs

System design interview ba architecture review te shobcheye common proshno: "GraphQL nibo naki REST naki gRPC?" Nicher matrix ta core trade-off gulo clear kore:

| Dimension | GraphQL | REST (HTTP/JSON) | gRPC (HTTP/2 + Protobuf) |
|---|---|---|---|
| Data Fetching | Client-driven exact field selection; single round-trip | Server-defined resource shapes; risk of over/under-fetching | Rigid RPC methods; optimized for service-to-service contracts |
| Payload & Encoding | JSON over HTTP (verbose text; compressed via gzip/Brotli) | JSON over HTTP (human-readable, universal tooling) | Compact binary Protobuf (5x–10x smaller & faster to parse) |
| HTTP & CDN Caching | Hard by default (`POST`, single URL); needs Persisted `GET` | First-class (`GET` URLs, `ETag`, `Cache-Control`, CDN-native) | Poor native HTTP caching; relies on app-level Redis caches |
| Real-Time / Streaming | Subscriptions (WebSocket / SSE) | Polling, SSE, or separate WebSocket service | Native bidirectional HTTP/2 streaming |
| Schema & Evolution | Strict SDL + `@deprecated`; no URL versions needed | OpenAPI optional; often needs `/v1`, `/v2` versioning | Strict `.proto` IDL + wire-safe field numbers |
| Security / DoS Surface | High (nested cycles, alias storms); needs cost guards | Predictable per-endpoint cost; easy edge rate limiting | Predictable per-RPC cost; strong mTLS in internal meshes |
| Best Fit | Multi-client UIs (mobile + web), complex connected data graphs | Public developer APIs, CRUD resources, cache-heavy reads | Low-latency internal microservice-to-microservice calls |

### When to use GraphQL

- Apnar **multiple heterogeneous clients** ache (iOS, Android, Web, Smart TV) jader data requirement alada alada ar mobile bandwidth/latency critical.
- Domain data naturally **graph-shaped** (social feeds, e-commerce catalogs with sellers/reviews/recommendations, GitHub repos/issues/PRs).
- Frontend ar backend team ke independently fast iterate korte hobe — frontend notun field chaile backend ke notun REST endpoint deploy korte hobe na.
- Apni **Backend-for-Frontend (BFF) / API aggregation layer** banacchen ja 10+ microservices (ja pichone gRPC ba REST bole) ke ekta unified typed graph e expose korbe.

### When NOT to use GraphQL

- **Internal microservice-to-microservice communication:** Ekhane [gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf) onek faster, lower CPU, ar type-safe.
- **Simple CRUD APIs or webhook-heavy public APIs:** Jodi resource structure flat hoy ar clients fixed payload chay, REST onek simpler ar zero extra complexity.
- **File uploads, binary streaming, or video downloads:** GraphQL JSON-centric; binary uploads er jonno signed S3 URLs ba standard HTTP multipart endpoints use korun.
- **CDN-first read-heavy public websites:** Jodi 95% traffic anonymous public reads hoy ar standard HTTP caching-i apnar main scaling weapon hoy, REST + CDN far easier.

### Pros

- **Zero over-fetching and fewer round-trips:** Mobile p99 load time significantly kome, especially high-latency cellular networks e.
- **Strong end-to-end typing:** Schema theke TypeScript, Swift, ar Kotlin client types auto-generate kora jay — runtime `undefined` crash prai zero hoye jay.
- **Self-documenting & discoverable:** Built-in schema introspection (dev environment e) ar tooling (GraphiQL, Apollo Sandbox) onboarding druto kore.
- **Clean multi-team scaling via Federation:** Client ekta single endpoint dekhe, pichone 30 ta team independently deploy korte pare.

### Cons

- **Operational & caching complexity:** Standard HTTP caching, CDN rules, ar simple HTTP status-code monitoring (`5xx` alerts) out of the box kaaj kore na.
- **N+1 performance cliff:** DataLoader discipline na manle chhoto query change ei database meltdown hote pare.
- **Query DoS surface:** Depth limit, complexity analyzer, ar persisted operations build/maintain korte extra engineering effort lage.
- **Steep learning curve:** Federation query planning, normalized client cache invalidation, ar authorization per field properly korte experienced team lage.

### Alternatives

- **REST + BFF (Backend-for-Frontend):** Web ar mobile er jonno alada lightweight aggregation service; simple caching ar predictable endpoints, kintu BFF code duplicate hoy.
- **gRPC / ConnectRPC:** Service-to-service communication er jonno gold standard ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)).
- **tRPC:** Jodi apnar frontend ar backend duitai ek-i TypeScript monorepo te thake, tRPC schema/codegen chharai end-to-end type safety dey (kintu non-TS mobile clients ba external consumers er jonno na).
- **JSON:API / OData:** REST er upor standardized sparse fieldsets (`?fields[product]=title,price`) ar `?include=seller` support dey, GraphQL er full runtime chharai.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Sharing a DataLoader instance across HTTP requests.**
  *Symptom:* User B hothat User A er private order history dekhte pacche, ar server er RAM slowly bere OOM crash hocche.
  *Root cause:* Developer performance er jonno DataLoader ke module-level global variable e create koreche. DataLoader er internal `Map` cache kokhono evict hoy na ar shob request share kore.
  *Fix:* Protiti HTTP request er `context` factory te brand-new DataLoader instances create korun. Cross-request caching er jonno Redis use korun, DataLoader na.

- **Blindly alerting on HTTP `5xx` while GraphQL errors return `200 OK`.**
  *Symptom:* Grafana dashboard e 100% availability (`200 OK`) dekhacche, kintu checkout completely broken ar customer support e ticket bonya.
  *Root cause:* GraphQL spec onujayi resolver error holeo HTTP status `200 OK` return hoy ar error gulo JSON body er `errors` array te thake. Standard load balancer metrics eta catch kore na.
  *Fix:* GraphQL execution plugin/middleware e `errors` array inspect kore custom Prometheus counter (`graphql_errors_total{operation, code}`) emit korun ar tar upor SLO alert set korun.

- **Overusing non-null (`!`) on nullable downstream fields.**
  *Symptom:* Recommendation microservice 500ms timeout dile puro Product Page blank hoye jacche — product title ar "Buy Now" button o dekha jacche na.
  *Root cause:* `Product.recommendations: [Product!]!` non-null chilo. Recommendation resolver fail koray null bubbling hoye puro `Product` object `null` hoye geche.
  *Fix:* Secondary/downstream-backed fields shobshomoy nullable rakhun (`recommendations: [Product!]`), jate partial degradation e core UI still render hoy.

- **Missing query cost / alias guards in public GraphQL APIs.**
  *Symptom:* Ekjon single user normal HTTP rate limit (30 req/min) er bhitorei database CPU 100% kore feleche.
  *Root cause:* Attacker ekta HTTP request e 200 ta alias diye expensive search field call koreche ba 10-level deep cyclic query pathiyeche.
  *Fix:* Production e **Trusted Documents (Persisted Operations)** enable korun; public ad-hoc API hole mandatory depth limit, alias limit, ar list-multiplied static complexity analyzer + cost-based rate limiting lagan.

- **Distributed N+1 and chatty subgraph hops in Federation.**
  *Symptom:* Monolith theke Federation e migrate korar por p99 latency 90ms theke 650ms e jump koreche.
  *Root cause:* Query planner ekta query resolve korte 5 ta sequential subgraph hop korche, ar ekta subgraph er `_entities` resolver batching na kore protiti representation er jonno alada DB call korche.
  *Fix:* Subgraph `_entities` resolver e oboshshoi batched DB lookup use korun, subgraph boundary business domain onujayi coarsen korun (entity-per-service anti-pattern avoid korun), ar Router query plans CI te profile korun.

- **Authorization checks placed only at the root query instead of domain/field level.**
  *Symptom:* Attacker `Query.order` directly call korte pare na (auth check ache), kintu `Query.user { orders { ... } }` path diye onno user er order data ber kore felche.
  *Root cause:* GraphQL e ek-i entity multiple graph path diye reach kora jay; shudhu root resolver e auth check dile baki path gulo unprotected theke jay.
  *Fix:* Authorization business/domain service layer e enforce korun (ba field-level `@auth` policy directive use korun), jate je path diyei entity access hok same permission check run hoy ([Authorization Models](/track-12-security/05-authorization-models)).

### 1-Minute Cheat Sheet

- **Core value:** Client defines the exact response shape against a typed **SDL Schema** — eliminating over-fetching and multi-round-trip waterfalls on mobile/web UIs.
- **Operations:** `Query` root fields run in **parallel**; `Mutation` root fields run **sequentially**; `Subscription` streams live events over WebSocket (`graphql-transport-ws`) or SSE backed by PubSub.
- **Resolver lifecycle:** Parse → Validate → Execute (`(parent, args, context, info)`) → Serialize.
- **Null bubbling:** An error on a non-null (`!`) field nulls out its parent up to the nearest nullable field — keep output fields nullable by default except true invariants (`id: ID!`).
- **N+1 fix:** Always wrap downstream/DB lookups in **per-request DataLoader** (batches within one event-loop tick + deduplicates within the request); NEVER share a DataLoader across requests.
- **DoS protection:** Enforce max query depth (6–8), max aliases (15–25), static complexity budget with list multipliers, query timeouts, and disable introspection in production.
- **Persisted Queries:** Use **APQ** for bandwidth/GET convenience, and **Trusted Documents (safelist)** in production to completely block arbitrary client queries.
- **Caching:** Combine client normalized caches (`__typename:id`), Persisted `GET` + `@cacheControl` headers for edge/CDN caching, and Redis caching at the entity/service layer.
- **Federation (v2):** Scale across many teams with independent **Subgraphs** composed in CI into a **Supergraph** served by a **Router** that plans batched `_entities` fetches via `@key`.
- **When to pick what:** GraphQL for client-facing multi-platform BFF/API aggregation; REST for simple cache-heavy public APIs; gRPC for low-latency internal service-to-service calls.
