---
title: "REST API Design"
description: "Resource modeling, HTTP semantics, filtering, sorting, offset vs cursor pagination, RFC 9457 errors, pragmatic HATEOAS, and 202 async workflows."
---

# REST API Design

> Ekta bhalo REST API design mane shudhu JSON return kora na — eta holo predictable, cacheable, evolve-able ekta contract banano jate client, gateway, ar database shobai scale e smooth thake. Ei module e amra production-grade REST API er protiti core building block shikhbo.

**Prerequisites:** [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)

## 1. Core Intuition & Problem Statement

Dhorun apnar team ekta e-commerce platform er public API banacche. Shuru te 3 jon engineer chilo, keu kono API guideline thik kore nai. 6 mash por production e ei obostha:

- Ekjon banailo `POST /getOrders`, arekjon banailo `GET /cancelOrder?id=42`, arekjon banailo `POST /update_user_email_v2`.
- Error hole ek endpoint return kore `200 OK` with `{"ok": false, "msg": "fail"}`, onno endpoint return kore `500` with raw SQL stack trace.
- Ekta partner client `/orders?page=25000&limit=50` call koray PostgreSQL e `OFFSET 1250000` scan cholche — database CPU 98% e chole gese, ar p99 latency 45ms theke 3.6s e jump koreche.
- Monthly invoice CSV export endpoint ta synchronous rakha hoyechilo — 45 second dhore request hold kore rakhar karone load balancer 30s timeout e `504 Gateway Timeout` dey, client auto-retry kore, ar server 5 ta duplicate heavy query ekshathe chaliye OOM crash kore.

Ei problem gulo kono framework er dosh na — egulo **API contract ar HTTP semantics na manar fol**. Ekta API jokhon HTTP er built-in rules (methods, status codes, caching headers, statelessness) ignore kore, tokhon puro internet infrastructure — browser, CDN, API gateway, monitoring tool, SDK — apnar bipokhe kaaj kora shuru kore.

Ekta real-world analogy bhabun: ekta bhalo restaurant er standard menu ar order slip system. Customer menu theke dish (resource) choose kore, waiter standard action (order, modify, cancel) likhe kitchen e pathay, ar kitchen clear status janay ("ready", "sold out", "takes 20 minutes — here is your token number"). Jodi protiti waiter nijeder banano secret language e chitkar kore order dito, kitchen chaos e bhenge porto. REST (Representational State Transfer) thik ei uniform contract ta-i dey — Roy Fielding er original thesis onujayi 5 ta core constraint niye: **Client-Server**, **Stateless**, **Cacheable**, **Uniform Interface**, ar **Layered System**.

Real world e Stripe, GitHub, Twilio, ar AWS S3 er moto public API gulo ei principles gulo pragmatic bhabe follow kore. Bhalo REST design thakle notun developer docs chara-i 80% endpoint guess korte pare, CDN automatic response cache kore, ar database deep pagination ba bulk traffic e mara jay na.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta production REST API er request lifecycle dekhacche — kibhabe ekta synchronous resource request (read/write) ar ekta asynchronous long-running request (`202 Accepted`) alada path e handle hoy.

```mermaid
flowchart LR
  CLIENT["Client (Web / Mobile / Partner)"] --> EDGE["CDN / Edge Cache"]
  EDGE --> GW["API Gateway (Auth, Rate Limit, Routing)"]
  GW --> API["Stateless REST API Service"]

  API --> READDB[("PostgreSQL Read Replica")]
  API --> WRITEDB[("PostgreSQL Primary")]
  API --> OPS[("Operations Store")]
  API --> MQ["Job Queue (SQS / RabbitMQ)"]

  MQ --> WORKER["Background Worker"]
  WORKER --> OPS
  WORKER --> BLOB[("Object Storage (S3)")]

  CLIENT -. "GET /v1/operations/{id} (Poll)" .-> GW
```

**Diagram walkthrough:**

- **CDN / Edge Cache** `GET` ar `HEAD` response cache kore jokhon `Cache-Control` ar `ETag` thik moto set thake ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)). `POST` diye read korle ei layer ta purotai bypass hoye jay.
- **API Gateway** authentication, schema validation, ar per-client throttling handle kore ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways), [Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)).
- **Stateless REST API Service** request parse kore, filter/sort whitelist verify kore, ar kono local session memory chara request process kore.
- **Read Replica & Primary DB** fast read (cursor pagination, indexed filtering) ar transactional write (`POST`, `PUT`, `PATCH`, `DELETE`) serve kore.
- **Job Queue + Operations Store + Background Worker** slow ba bulk kaaj (CSV export, batch import) ke HTTP request thread theke decouple kore ([Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)). API `202 Accepted` return kore, ar client pore `GET /v1/operations/{id}` poll kore result ney (ar large file hole S3 pre-signed URL theke download kore).

## 3. Deep Dive & Working Mechanism

### 3.1 Resource Modeling & Naming Conventions

REST e URL represent kore **resource (noun)**, action (verb) na. Action ta ashe HTTP method theke.

- **Plural nouns, lowercase, kebab-case:** `/v1/orders`, `/v1/shipping-addresses`, `/v1/payment-intents`. CamelCase (`/shippingAddresses`) ba snake_case (`/shipping_addresses`) avoid korun karon URL case-sensitive ar kebab-case web standard.
- **Never put verbs in CRUD URLs:** `POST /v1/createOrder` bhul; `POST /v1/orders` shothik. `GET /v1/deleteUser/42` disastrous; `DELETE /v1/users/42` shothik.
- **Shallow nesting (max 2 levels):** Parent-child relationship thakle `/v1/customers/{customer_id}/orders` bhalo, kintu `/v1/orgs/{org_id}/teams/{team_id}/projects/{project_id}/tasks/{task_id}/comments` maintain kora nightmare. Jokhon child resource er globally unique ID thake (jemon `tsk_01J9X...`), tokhon direct top-level endpoint din: `GET /v1/tasks/tsk_01J9X...`, ar filtering er jonno `GET /v1/tasks?project_id=prj_42`.
- **Non-CRUD actions & state transitions:** Real business domain e shob kichu simple CRUD na — "order cancel kora", "payment capture kora", ba "invoice resend kora" kibhabe model korben? Dui ta clean pattern ache:
  1. **Sub-resource modeling:** `POST /v1/orders/{id}/cancellations` — ekta immutable `cancellation` record create hoy (reason, actor, timestamp shoho), ja audit log hishebeo kaaj kore.
  2. **Custom method suffix (Google AIP-136 style):** Jokhon noun banano unnatural lage, `POST /v1/orders/{id}:cancel` ba `POST /v1/payments/{id}/capture` use korun. Kintu kokhonoi `GET` diye state change korben na.
- **Opaque, prefixed IDs over auto-increment integers:** Sequential ID (`/v1/orders/10042`) attacker ke competitor order volume guess korte dey ar IDOR attack shohoj kore ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)). Stripe-style prefixed time-sortable ID (`ord_01J9K7M2P4...` using ULID ba UUIDv7) debug korao shohoj ar index locality-o bhalo rakhe ([Unique ID Generation at Scale](/track-09-distributed-systems/11-unique-id-generation)).

### 3.2 HTTP Verbs, Safety, Idempotency & Status Codes

HTTP method gulo shudhu convention na — proxy, browser, ar retry library egulor guarantee er upor nirbhor kore.

| Method | Safe? | Idempotent? | Cacheable? | Request Body | Exact Semantics |
|---|---|---|---|---|---|
| `GET` | Yes | Yes | Yes | No | Resource representation fetch kore; kono server state change kore na |
| `HEAD` | Yes | Yes | Yes | No | `GET` er moto headers return kore, body chara (existence/size check) |
| `POST` | No | No | Rarely | Yes | Notun subordinate resource create kore ba non-idempotent action trigger kore |
| `PUT` | No | Yes | No | Yes | Target resource ke **purotai replace** kore (ba client-chosen ID te upsert kore) |
| `PATCH` | No | Not guaranteed | No | Yes | Target resource er **partial update** apply kore |
| `DELETE` | No | Yes | No | Optional | Target resource remove kore; 2nd bar call korleo state same thake |

- **Safe** mane server e kono observable state mutation hoy na (log/metrics bade). Tai crawler, browser prefetcher, ar CDN `GET` ke freely call korte pare.
- **Idempotent** mane ekta request 1 bar execute korle je final server state hoy, 5 bar execute korleo same state thake. Note: response code alada hote pare (first `DELETE` returns `204`, second `DELETE` returns `404` or `204`), kintu server state unchanged. `POST` naturally idempotent na — tai payment ba order creation e client-generated `Idempotency-Key` header lage, jar full storage ar replay mechanism [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries) module e cover kora ache.
- **`PUT` vs `PATCH` nuance:** `PUT /v1/users/u_1` e apni jodi shudhu `{"name": "Rahim"}` pathan ar `phone` field bad den, spec onujayi `phone` null/reset hoye jabe. Partial update er jonno `PATCH` use korun. `PATCH` er dui ta standard format ache:
  - **JSON Merge Patch (RFC 7396, `application/merge-patch+json`):** Simple JSON object; omitted field unchanged thake, `null` dile field delete hoy. Limitation: array er ekta single item update kora jay na — puro array replace korte hoy.
  - **JSON Patch (RFC 6902, `application/json-patch+json`):** Explicit operations list (`[{"op": "replace", "path": "/shipping/city", "value": "Dhaka"}, {"op": "test", "path": "/version", "value": 3}]`). Powerful ar atomic, kintu client-side build kora ektu verbose.

**Production Status Code Guide (shobcheye beshi bhul hoy jekhane):**

- **`200 OK`:** Successful `GET`, `PUT`, `PATCH`, ba synchronous action jekhane response body ache.
- **`201 Created`:** Notun resource create hoyeche; **must** include `Location: /v1/orders/ord_01J...` header.
- **`202 Accepted`:** Request valid ar queue te newa hoyeche, kintu kaj shesh hoy nai (Section 3.7).
- **`204 No Content`:** Success with **zero response body** (common for `DELETE`). `204` er sathe JSON body pathale strict HTTP parsers hang ba crash kore.
- **`304 Not Modified`:** Client `If-None-Match: "v42"` pathiyeche, resource change hoy nai — empty body return kore 95%+ bandwidth bachay.
- **`400 Bad Request`:** Malformed JSON syntax, invalid query parameter type, ba missing required header.
- **`401 Unauthorized`:** Actually means **unauthenticated** — token missing, expired, ba signature invalid.
- **`403 Forbidden`:** User authenticated, kintu ei resource e permission nai. (Note: multi-tenant system e onno tenant er resource ID guess korle `403` er bodole `404` return korun, jate resource er existence leak na hoy.)
- **`404 Not Found`:** Resource exist kore na (ba caller er scope e visible na).
- **`409 Conflict`:** Business state conflict — duplicate unique email, order already shipped tai cancel kora jabe na, ba `If-Match` `ETag` mismatch (optimistic concurrency failure).
- **`422 Unprocessable Content`:** JSON syntactically valid, kintu semantic/domain validation fail koreche (jemon `end_date < start_date`, negative quantity).
- **`429 Too Many Requests`:** Rate limit exceeded; shobshomoy `Retry-After` ba `RateLimit-*` headers din ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)).
- **`500` / `502` / `503` / `504`:** Server-side failures. `503 Service Unavailable` + `Retry-After` load shedding ba maintenance er shomoy client ke backoff signal dey.

### 3.3 Filtering, Sorting & Sparse Fieldsets

Collection endpoint (`GET /v1/orders`) e client er niche dekha 3 ta control dorkar hoy:

1. **Filtering:** Equality er jonno flat params (`?status=paid&currency=BDT`), range er jonno explicit operators (`?created_at[gte]=2026-01-01T00:00:00Z&total_cents[lte]=500000`), ar multi-value OR er jonno comma-separated values (`?status=paid,processing`).
2. **Sorting:** Comma-separated field list with `-` prefix for descending: `?sort=-created_at,id`. Protiti sort e ekta **deterministic tie-breaker** (usually primary key `id`) append korun — na hole same timestamp e duita row thakle pagination er moddhe row shuffle hoye jabe.
3. **Sparse Fieldsets:** Mobile client jokhon order list render kore, tokhon 40 ta field er 15 KB JSON object dorkar nai; `?fields=id,status,total_cents,created_at` diye response 500 bytes e namiye ana jay (bandwidth ar JSON parse CPU duitai 95%+ kome).

**Critical performance rule:** Kokhono arbitrary column filtering ba sorting allow korben na. Apnar API handler e ekta strict **allow-list** rakhun, ar allow-listed protiti filter/sort combination database e composite index diye backed thakte hobe ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)). 10 million row er table e unindexed `sort=customer_notes` allow korle ekta query 1.8s CPU ar 400 MB temp disk sort kheye felbe.

### 3.4 Pagination: Offset vs Cursor (Keyset) Pagination

Kono collection endpoint kokhonoi unbounded list return korbe na — default `limit=20`, hard cap `max_limit=100`. Erokom limit enforce na korle ekta single request 200,000 rows serialize korte giye API pod OOM kill hoye jabe.

Ekhon ashol proshno: **Offset pagination** naki **Cursor (Keyset) pagination**?

#### Offset Pagination (`?limit=20&offset=100000`)

Database execute kore `SELECT ... FROM orders ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 100000`.

- **Hidden cost under the hood:** PostgreSQL ke prothome 100,020 ta row read/index-scan kore prothom 100,000 ta fele dite hoy, tarpor shesher 20 ta return korte hoy. Complexity `O(offset + limit)`. Real benchmark (10M row orders table on SSD):
  - `OFFSET 0` → ~2ms
  - `OFFSET 10,000` → ~14ms
  - `OFFSET 100,000` → ~110ms
  - `OFFSET 1,000,000` → ~1,400ms–3,000ms
- **Data drift bug (duplicate & skipped rows):** Dhorun user page 1 (`offset=0`, items 1–20) dekhe 10 second por page 2 (`offset=20`) request korlo. Ei 10 second e 2 ta notun order insert hoyeche. Purono item #19 ar #20 ekhon position #21 ar #22 e shift hoye gese — user page 2 te abar item #19 ar #20 duplicate dekhbe! Ulto dike, 2 ta item delete hole 2 ta item silently skip hoye jabe.
- **The `COUNT(*)` trap:** Offset UI ("Page 1 of 4,218") dekhanor jonno team gulo protiti request e `SELECT COUNT(*) WHERE ...` chalay. PostgreSQL e MVCC visibility check er karone filtered `COUNT(*)` index-only na hole millions of rows scan kore ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).

#### Cursor / Keyset Pagination (`?limit=20&cursor=eyJjIjoiMjAyNi...`)

Keyset pagination `OFFSET` er bodole **indexed range predicate** use kore: shesher page er last item er sort key (`created_at`, `id`) ke cursor banay, ar porer query te seek kore:

```text
WHERE tenant_id = $1
  AND (created_at, id) < ($cursor_created_at, $cursor_id)
ORDER BY created_at DESC, id DESC
LIMIT 21   -- fetch limit + 1 to compute has_more without COUNT(*)
```

- **Performance under the hood:** Composite B-Tree index `(tenant_id, created_at DESC, id DESC)` er upor direct tree seek kore. Complexity `O(log N + limit)`. Page 1 ar page 50,000 duitai ~2–5ms e shesh hoy!
- **Zero drift:** Cursor er aage 10,000 notun row insert holeo next page exact next item thekei shuru hobe — kono duplicate ba silent skip nai.
- **Opaque cursor design:** Client ke kokhono `?after_created_at=...&after_id=...` raw parameters pathate bolben na. Server er bhitor tuple ta JSON/binary baniye Base64url-encode kore din (`eyJjIjoiMjAyNi0xMi0xOVQwOTowMDowMFoiLCJpIjoib3JkXzAxSj...`). Ete client cursor ta opaque string hishebe treat kore, ar apni future e internal sort key change korleo client break hoy na.
- **Limitation:** Arbitrary page jump ("Jump to page 47") possible na. Admin dashboard e small dataset (< 10,000 rows) hole offset thik ache; infinite scroll, feeds, partner sync APIs, ar large tables e cursor mandatory.

### 3.5 Standardized Error Format: RFC 9457 (Problem Details)

Protiti team jodi nijer moto error JSON banay (`{"error": "..."}`, `{"message": "..."}`, `{"err_code": 12}`), tahole frontend, mobile SDK, ar API consumer der endpoint-by-endpoint custom error parser likhte hoy.

**RFC 9457** (2023, obsoletes RFC 7807) ei problem solve kore ekta IETF standard media type diye: `Content-Type: application/problem+json`.

Protiti error response e 5 ta standard field thake:

| Field | Type | Purpose |
|---|---|---|
| `type` | URI string | Machine-readable error category (e.g., `https://api.example.com/problems/validation-error`); docs page o hote pare |
| `title` | string | Short human-readable summary — same `type` er jonno constant thake |
| `status` | integer | HTTP status code (response header er status er mirror) |
| `detail` | string | Ei specific request occurrence er human-readable explanation |
| `instance` | URI string | Ei exact failed request er identifier (e.g., `/requests/req_01J9K8...` for support/tracing) |

Er sathe apni **extension members** add korte paren — jemon validation failure er jonno `errors` array (JSON Pointer RFC 6901 `pointer: "/items/0/quantity"` shoho), ba rate limit er jonno `retry_after_seconds`.

**Production error payload example:**

```json
{
  "type": "https://api.example.com/problems/validation-error",
  "title": "Request validation failed",
  "status": 422,
  "detail": "Two fields in the order payload failed business validation.",
  "instance": "/requests/req_01J9K8W7Z3N2",
  "errors": [
    {
      "pointer": "/items/0/quantity",
      "code": "must_be_positive",
      "message": "Quantity must be at least 1."
    },
    {
      "pointer": "/coupon_code",
      "code": "coupon_expired",
      "message": "Coupon WINTER25 expired on 2026-01-31."
    }
  ]
}
```

**Security rule:** `500 Internal Server Error` e `detail` e kokhono stack trace, table name, ba internal IP pathaben na. Generic safe message din ar `instance` request ID diye internal log/trace e actual cause khuje ber korun.

### 3.6 HATEOAS: The Pragmatic View

**HATEOAS** (Hypermedia As The Engine Of Application State) holo Richardson Maturity Model er Level 3: server protiti response e `_links` dey, jate client hardcoded URL na jene runtime e discover kore porer valid action ki.

```json
{
  "id": "ord_01J9K7",
  "status": "pending_payment",
  "total_cents": 45000,
  "_links": {
    "self": { "href": "/v1/orders/ord_01J9K7", "method": "GET" },
    "pay": { "href": "/v1/orders/ord_01J9K7/payments", "method": "POST" },
    "cancel": { "href": "/v1/orders/ord_01J9K7/cancellations", "method": "POST" }
  }
}
```

**Keno pure Level 3 HATEOAS mainstream JSON API te widely adopt hoy nai?**

1. **Static contracts won:** Modern teams OpenAPI spec theke strongly-typed TypeScript/Go/Swift SDK auto-generate kore ([API Contracts, Versioning & Evolution](/track-03-api-design/07-api-contracts-versioning)). Mobile/web UI runtime e notun unknown link dekhle magic button render korte pare na — UI code age thekei build kora thake.
2. **Payload bloat:** Protiti list item e 5–8 ta `_links` object add korle 100-item list er payload size 40–65% bere jay.
3. **Permission N+1 cost:** Protiti order er jonno "ei user ki cancel link dekhbe?" check korte giye list endpoint e 100 ta extra authorization query chole jete pare.

**Pragmatic HATEOAS — konta production e actually high-value:**

- **Pagination links:** `next_url` / `prev_url` body te ba RFC 8288 `Link` header e (GitHub REST API exactly eta kore).
- **Async polling URLs:** `202 Accepted` response e `Location` header ar `status_url` field.
- **State-driven external flows:** Checkout e `next_action.redirect_url` (jemon 3D Secure bank verification) ba S3 pre-signed upload/download URL ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)).
- **Complex approval workflows:** Order/invoice state machine jekhane client ke 12 ta business rule duplicate korar bodole server er `allowed_actions: ["cancel", "refund"]` ba targeted `_links` diye drive kora cleanest.

### 3.7 Bulk Operations & Long-Running Operations (`202 Accepted` + Polling)

#### Bulk Operations

Ekta partner jodi 500 ta product price update korte chay, 500 ta sequential HTTP call (30ms RTT each) nibe 15 second ar rate limit burn korbe. Bulk endpoint diye 1 ta request e 150ms e shesh kora jay.

- **Endpoint naming:** `POST /v1/products:batchUpdate` ba `POST /v1/products/bulk`.
- **Hard guardrails:** Maximum item count (e.g., `MAX_BATCH_SIZE = 100`) ar body size limit (e.g., 1 MB) enforce korun. Erokom cap na thakle 50,000-item payload database lock hold kore rakhe.
- **Atomic vs Partial Success:** Design review tei explicit decide korun:
  - **Atomic (all-or-nothing):** Shob item ekta DB transaction e run hoy. Ekta item fail korle puro batch rollback hoy ar `422` RFC 9457 error return kore (failed item er index pointer shoho). Financial ledger entry te eta mandatory.
  - **Partial Success:** Protiti item independently process hoy. Server `200 OK` (ba `207 Multi-Status`) return kore, body te `results` array thake jekhane protiti item er `index`, `status` (`201` / `409` / `422`), ar created `id` othoba embedded RFC 9457 `problem` thake. Catalog sync ba analytics ingestion e eta better.

#### Long-Running Operations (LROs): `202 Accepted` + Polling

Kono kaaj jodi reliably **1–2 second er beshi** shomoy nite pare (2 million row CSV export, bulk PDF invoice generation, media transcoding, ML scoring), sheta kokhonoi synchronous HTTP request e korben na. Load balancer (ALB/Nginx/Cloudflare) typical timeout 30–60s; request hold kore rakhle worker thread pool exhausted hoye puro API unresponsive hoye jay.

Instead, Google AIP-151 / Azure Async Request-Reply pattern follow korun:

```mermaid
sequenceDiagram
  participant C as Client
  participant API as REST API
  participant DB as Operations DB
  participant Q as Job Queue
  participant W as Background Worker

  C->>API: POST /v1/reports/exports (Idempotency-Key)
  API->>DB: Insert operation (op_9f2a, status=pending)
  API->>Q: Enqueue job op_9f2a
  API-->>C: 202 Accepted (Location: /v1/operations/op_9f2a, Retry-After: 3)

  W->>Q: Dequeue job op_9f2a
  W->>DB: Update status=running, progress=40

  C->>API: GET /v1/operations/op_9f2a
  API->>DB: Fetch op_9f2a
  API-->>C: 200 OK (status=running, progress=40, Retry-After: 5)

  W->>DB: Update status=succeeded, result_url=/v1/exports/exp_77

  C->>API: GET /v1/operations/op_9f2a
  API->>DB: Fetch op_9f2a
  API-->>C: 200 OK (status=succeeded, result_url=/v1/exports/exp_77)
```

**Step-by-step mechanics & edge cases:**

1. **Accept & persist first:** `POST /v1/reports/exports` synchronous validation kore, `operations` table e `pending` record insert kore, job enqueue kore, ar ~20–50ms er moddhe `202 Accepted` return kore. Response e `Location: /v1/operations/op_9f2a` ar `Retry-After: 3` header thake.
2. **Polling contract:** Client `GET /v1/operations/op_9f2a` poll kore `Retry-After` header mene (ar jodi na thake, exponential backoff with cap — e.g., 2s, 4s, 8s, max 30s). Ete 10,000 client ekshathe 100ms polling kore API ke DDoS kore na.
3. **Terminal states:**
   - `succeeded`: `200 OK` with `status: "succeeded"` ar `result` object / `result_url` (or `303 See Other` with `Location` pointing to the created resource).
   - `failed`: `GET /v1/operations/{id}` request ta nije valid chilo, tai HTTP status `200 OK` return kore body te `status: "failed"` ar embedded RFC 9457 `error` object rakha clean practice (monitoring e polling request ke API 5xx outage hishebe false-alarm kore na).
   - `cancelled`: Client `POST /v1/operations/{id}:cancel` call kore running/pending job cancel korte pare.
4. **TTL & Push alternative:** Operation record gulo forever rakhben na — 24 hours theke 7 days TTL diye expire korun (expired poll returns `410 Gone` or `404`). Ar high-volume partner der jonno polling er pashe webhook callback (`callback_url` -> [Webhooks & Outbound Event Delivery](/track-03-api-design/08-webhooks)) offer korun jate zero wasted poll traffic hoy.

## 4. Practical Examples (Code / SQL / Config)

<ApiMessagingWizard />

### 4.1 PostgreSQL 16 Schema: Keyset Pagination Index & Async Operations Table

Nicher SQL schema ta dui ta critical backend foundation set kore: (1) `orders` table e ekta composite B-Tree index jate cursor pagination `O(log N)` e chole, ar (2) `202 Accepted` long-running job track korar jonno `operations` table.

```sql
-- schema.sql — PostgreSQL 16 schema for keyset-paginated orders and async operations

CREATE TABLE orders (
  id           TEXT PRIMARY KEY,               -- prefixed ULID/UUIDv7, e.g. 'ord_01J9K7M2P4...'
  tenant_id    TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  currency     CHAR(3) NOT NULL,
  total_cents  BIGINT NOT NULL CHECK (total_cents >= 0),
  version      INTEGER NOT NULL DEFAULT 1,     -- optimistic concurrency control (ETag)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Composite index aligned with default sort (-created_at, -id) and tenant isolation.
-- Supports both keyset seek and status-filtered listing without full table scans.
CREATE INDEX idx_orders_tenant_created_id
  ON orders (tenant_id, created_at DESC, id DESC);

CREATE INDEX idx_orders_tenant_status_created_id
  ON orders (tenant_id, status, created_at DESC, id DESC);

-- Keyset pagination query: fetches limit + 1 rows to compute has_more without COUNT(*).
-- Example parameters: $1 = 'ten_42', $2 = '2026-12-19T09:00:00Z', $3 = 'ord_01J9K7...', $4 = 21
SELECT id, status, currency, total_cents, version, created_at
FROM orders
WHERE tenant_id = $1
  AND (created_at, id) < ($2::timestamptz, $3::text)
ORDER BY created_at DESC, id DESC
LIMIT $4;

-- Long-running operations table backing 202 Accepted + GET /v1/operations/{id}
CREATE TABLE operations (
  id            TEXT PRIMARY KEY,              -- e.g. 'op_01J9K8...'
  tenant_id     TEXT NOT NULL,
  kind          TEXT NOT NULL,                 -- e.g. 'orders.export_csv'
  status        TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
  progress_pct  SMALLINT NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  result_url    TEXT,
  error_problem JSONB,                         -- embedded RFC 9457 Problem Details on failure
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at    TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days'
);

CREATE INDEX idx_operations_tenant_created
  ON operations (tenant_id, created_at DESC);
```

Ekhane `(created_at, id) < ($2, $3)` row-value comparison ta PostgreSQL 16 er B-Tree index er sathe direct match kore — `EXPLAIN ANALYZE` korle `Index Scan using idx_orders_tenant_created_id` dekhabe, `OFFSET` er moto hajar hajar row discard korbe na. Ar `version` column ta `ETag` / `If-Match` optimistic locking er jonno rakha hoyeche.

### 4.2 TypeScript (Node.js 20+): Opaque Cursor, Whitelisted Filtering & RFC 9457 Errors

Ei production-style TypeScript module ta dekhacche kibhabe ekta REST controller e strict query validation, opaque Base64url cursor encoding, whitelisted filtering/sorting, ar RFC 9457 `application/problem+json` response cleanly implement kora hoy.

```ts
// rest-helpers.ts — TypeScript (Node.js 20+) cursor codec, query allow-list, and RFC 9457 errors

const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;
const PROBLEM_BASE_URI = 'https://api.example.com/problems';
const ALLOWED_STATUSES = new Set(['pending', 'paid', 'shipped', 'cancelled']);
const ALLOWED_SORTS = new Set(['-created_at', 'created_at']);

export interface ValidationIssue {
  readonly pointer: string;
  readonly code: string;
  readonly message: string;
}

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail: string;
  readonly instance: string;
  readonly errors?: ReadonlyArray<ValidationIssue>;
}

export interface OrderCursor {
  readonly createdAt: string; // ISO-8601 UTC timestamp
  readonly id: string;
}

export function buildProblem(
  slug: string,
  title: string,
  status: number,
  detail: string,
  requestId: string,
  errors?: ReadonlyArray<ValidationIssue>,
): { status: number; headers: Record<string, string>; body: ProblemDetails } {
  return {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
    body: {
      type: `${PROBLEM_BASE_URI}/${slug}`,
      title,
      status,
      detail,
      instance: `/requests/${requestId}`,
      ...(errors?.length ? { errors } : {}),
    },
  };
}

export function encodeCursor(cursor: OrderCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAt, i: cursor.id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): OrderCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string') return null;
    if (Number.isNaN(Date.parse(parsed.c)) || !parsed.i.startsWith('ord_')) return null;
    return { createdAt: parsed.c, id: parsed.i };
  } catch {
    return null;
  }
}

export function parseOrderListQuery(params: URLSearchParams, requestId: string) {
  const issues: ValidationIssue[] = [];
  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? DEFAULT_PAGE_LIMIT : Number.parseInt(rawLimit, 10);

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    issues.push({ pointer: '/query/limit', code: 'out_of_range', message: `Limit must be between 1 and ${MAX_PAGE_LIMIT}.` });
  }

  const status = params.get('status') ?? undefined;
  if (status !== undefined && !ALLOWED_STATUSES.has(status)) {
    issues.push({ pointer: '/query/status', code: 'invalid_enum', message: 'Status must be pending, paid, shipped, or cancelled.' });
  }

  const sort = params.get('sort') ?? '-created_at';
  if (!ALLOWED_SORTS.has(sort)) {
    issues.push({ pointer: '/query/sort', code: 'unsupported_sort', message: 'Sort must be -created_at or created_at.' });
  }

  const rawCursor = params.get('cursor');
  const cursor = rawCursor !== null ? decodeCursor(rawCursor) : undefined;
  if (rawCursor !== null && cursor === null) {
    issues.push({ pointer: '/query/cursor', code: 'invalid_cursor', message: 'Cursor token is malformed.' });
  }

  if (issues.length > 0) {
    return { ok: false as const, problem: buildProblem('invalid-query', 'Invalid query parameters', 400, 'One or more query parameters failed validation.', requestId, issues) };
  }
  return { ok: true as const, value: { limit, status, sort, cursor: cursor ?? undefined } };
}
```

Lakkho korun: shob validation error eksathe collect kore ekta single `400` RFC 9457 payload e pathano hoyeche — client ke ekta ekta kore 4 bar retry kore shob bhul khuje ber korte hoy na. Ar `decodeCursor` tamper kora ba corrupted base64 string dile crash na kore clean `400` problem detail return kore.

### 4.3 Go (1.22+): Long-Running Operation (`202 Accepted`) & Polling Handler

Ei Go 1.22 HTTP handler ta dekhacche kibhabe ekta heavy CSV export job `202 Accepted` + `Location` + `Retry-After` diye start kora hoy, ar client `GET /v1/operations/{id}` poll korle state onujayi clean response pay.

```go
// operations_handler.go — Go 1.22+ 202 Accepted + Polling pattern for long-running REST operations
package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"
)

const (
	dbQueryTimeout        = 3 * time.Second
	defaultRetryAfterSecs = "5"
	contentTypeJSON       = "application/json"
	contentTypeProblem    = "application/problem+json"
)

type OperationStatus string

const (
	StatusPending   OperationStatus = "pending"
	StatusRunning   OperationStatus = "running"
	StatusSucceeded OperationStatus = "succeeded"
	StatusFailed    OperationStatus = "failed"
)

type Operation struct {
	ID          string          `json:"id"`
	Kind        string          `json:"kind"`
	Status      OperationStatus `json:"status"`
	ProgressPct int             `json:"progress_pct"`
	ResultURL   string          `json:"result_url,omitempty"`
	Error       json.RawMessage `json:"error,omitempty"` // RFC 9457 Problem Details when failed
	CreatedAt   time.Time       `json:"created_at"`
}

type OperationStore interface {
	CreateExportOperation(ctx context.Context, tenantID string, format string) (Operation, error)
	GetOperation(ctx context.Context, tenantID string, opID string) (Operation, error)
}

var ErrOperationNotFound = errors.New("operation not found")

type OperationsHandler struct {
	store OperationStore
}

func (h *OperationsHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/reports/exports", h.StartExport)
	mux.HandleFunc("GET /v1/operations/{id}", h.GetOperation)
}

func (h *OperationsHandler) StartExport(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), dbQueryTimeout)
	defer cancel()

	tenantID := r.Header.Get("X-Tenant-ID") // populated by auth middleware in production
	if tenantID == "" {
		writeProblem(w, http.StatusUnauthorized, "unauthorized", "Authentication required", "Missing tenant context.")
		return
	}

	op, err := h.store.CreateExportOperation(ctx, tenantID, "csv")
	if err != nil {
		writeProblem(w, http.StatusInternalServerError, "internal-error", "Internal server error", "Could not schedule export job.")
		return
	}

	// Tell client where to poll and how long to wait before first check
	w.Header().Set("Content-Type", contentTypeJSON)
	w.Header().Set("Location", "/v1/operations/"+op.ID)
	w.Header().Set("Retry-After", defaultRetryAfterSecs)
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(op)
}

func (h *OperationsHandler) GetOperation(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), dbQueryTimeout)
	defer cancel()

	tenantID := r.Header.Get("X-Tenant-ID")
	opID := r.PathValue("id")

	op, err := h.store.GetOperation(ctx, tenantID, opID)
	if errors.Is(err, ErrOperationNotFound) {
		writeProblem(w, http.StatusNotFound, "operation-not-found", "Operation not found", "No operation matches the provided ID.")
		return
	}
	if err != nil {
		writeProblem(w, http.StatusInternalServerError, "internal-error", "Internal server error", "Failed to read operation status.")
		return
	}

	w.Header().Set("Content-Type", contentTypeJSON)
	// Keep suggesting a polling interval only while the job is still in flight
	if op.Status == StatusPending || op.Status == StatusRunning {
		w.Header().Set("Retry-After", defaultRetryAfterSecs)
	}
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(op)
}

func writeProblem(w http.ResponseWriter, status int, slug, title, detail string) {
	w.Header().Set("Content-Type", contentTypeProblem)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type":   "https://api.example.com/problems/" + slug,
		"title":  title,
		"status": status,
		"detail": detail,
	})
}
```

Ei pattern e `POST /v1/reports/exports` 30ms er moddhei return kore jay, kono HTTP connection block hoy na, ar `GetOperation` shudhu job in-flight thaklei `Retry-After` header pathay. Tenant ID filter thakay ek tenant onno tenant er `op_id` guess kore status dekhte pare na.

## 5. System Designer's Trade-offs

REST API design er bhitorei besh koyekta high-impact trade-off ache, ar REST vs onno API paradigm er trade-off o clear thaka dorkar:

| Decision | Option A | Option B | Kokhon A choose korben | Kokhon B choose korben |
|---|---|---|---|---|
| Pagination | Offset (`?offset=N`) | Cursor / Keyset (`?cursor=...`) | Small dataset (< 10k rows), admin UI jekhane "jump to page 12" lagbe | Large tables, feeds, partner sync, consistent real-time lists |
| Partial Update | `PUT` (full replace) | `PATCH` (Merge / JSON Patch) | Small resource jekhane client shob field hold kore, strict idempotency dorkar | Wide resource (40+ fields), bandwidth-sensitive mobile client |
| Resource Nesting | Deep nested (`/orgs/{o}/teams/{t}/tasks/{id}`) | Shallow (`/tasks/{id}` + `?team_id=...`) | Child er parent chara kono independent identity nai | Resource er globally unique ID ache, multiple access path dorkar |
| Bulk Semantics | Atomic (all-or-nothing) | Partial success (`200` / `207`) | Financial ledger, multi-line order creation jekhane partial state invalid | Catalog import, telemetry ingestion, user bulk invite |
| Slow Operations (> 2s) | Synchronous blocking | `202 Accepted` + Polling / Webhook | Strictly < 500ms p99 kaaj jekhane instant answer dorkar | Reports, exports, batch jobs, external third-party orchestration |
| Hypermedia | Pure HATEOAS (Level 3) | Pragmatic links + OpenAPI (Level 2+) | Workflow-heavy state machine jekhane server dynamically valid actions control kore | Most web/mobile/partner JSON APIs with generated typed SDKs |
| API Paradigm | REST over HTTP/JSON | GraphQL / gRPC | Public APIs, HTTP/CDN caching, simple CRUD, broad client compatibility | Complex nested UI graphs ([GraphQL](/track-03-api-design/02-graphql)) or low-latency internal service mesh ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)) |

### When to use REST

- **Public & partner-facing APIs:** Je kono language, `curl`, browser, ba API gateway zero custom tooling chara-i REST call korte pare.
- **Read-heavy cacheable workloads:** HTTP caching (`ETag`, `Cache-Control`, CDN edge caching) out-of-the-box kaaj kore.
- **Resource-centric business domains:** Orders, users, invoices, bookings — jekhane noun + CRUD + targeted actions cleanly fit kore.
- **Independent team evolution:** Stateless, layered architecture proxy, WAF, rate limiter, ar gateway insert kora shohoj kore.

### When NOT to use REST

- **Ultra-low-latency internal microservice-to-microservice calls** (thousands of QPS, tight CPU/bandwidth budget): JSON serialization overhead beshi — binary Protocol Buffers over HTTP/2 better ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)).
- **Highly variable, deeply nested frontend views** (jemon mobile home screen jekhane 8 ta alada resource er alada subset ek call e lage): REST e over-fetching ba 8-request waterfall hoy — [GraphQL](/track-03-api-design/02-graphql) ba BFF (Backend for Frontend) better.
- **Bi-directional streaming & real-time push** (live chat, collaborative editing, stock ticks): Request-response REST awkward; WebSockets, SSE, ba gRPC streaming use korun.

### Pros of REST

- **Universal ecosystem:** Browser, CDN, load balancer, monitoring tool, OpenAPI codegen, ar every developer REST bujhe.
- **Built-in HTTP caching:** Edge cache diye origin traffic 70–95% komano jay kono custom cache client charai.
- **Simple debugging & observability:** Human-readable URLs, standard status codes (2xx/4xx/5xx directly feed SLO dashboards -> [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

### Cons / risks

- **Over-fetching & under-fetching:** Fixed resource shapes mane mobile client ke dorkarer cheye beshi data nite hoy, othoba related data ante multiple round-trips korte hoy.
- **No built-in schema enforcement on the wire:** OpenAPI spec maintain na korle code ar docs drift kore jay.
- **Verbose JSON serialization:** High-QPS internal traffic e Protobuf er tulonay 3–5x beshi payload size ar CPU khoroch kore.

### Alternatives

- **[GraphQL](/track-03-api-design/02-graphql):** Single endpoint, client-driven field selection; complex client UI graph er jonno strong, kintu HTTP caching ar N+1 query management kothin.
- **[gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf):** Strongly typed binary RPC over HTTP/2 with native streaming; internal microservices er gold standard, browser support limited (needs gRPC-Web).
- **JSON-RPC / tRPC:** Action-oriented RPC jekhane strict resource modeling awkward (jemon full-stack TypeScript monorepo te end-to-end type safety).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Deep `OFFSET` pagination & live `COUNT(*)` killing the database.**
  *Symptom:* API normally 30ms e respond kore, kintu ekta partner crawler `?offset=800000` hit korlei DB CPU 100% e jump kore ar shob user er checkout slow hoye jay.
  *Root cause:* `OFFSET N` database ke N ta row scan kore discard korte badhyo kore, ar `COUNT(*)` protiti page e huge table visibility scan chalay.
  *Fix:* High-volume collection e opaque keyset/cursor pagination (`WHERE (created_at, id) < ($1, $2) LIMIT N+1`) use korun, ar `total_count` ke optional/approximate (ba separate endpoint) rakhun.

- **Returning `200 OK` for application errors.**
  *Symptom:* Checkout 40% fail hocche, kintu Datadog/Prometheus dashboard e API availability 100% dekhacche ar CDN error JSON cache kore shob user ke serve korche!
  *Root cause:* API `200 OK` with `{"success": false, "error": "db_timeout"}` return korche — HTTP layer, CDN, ar APM tool 200 ke success dhore ney.
  *Fix:* Proper 4xx/5xx status codes + RFC 9457 `application/problem+json` return korun; `5xx` responses e `Cache-Control: no-store` ensure korun.

- **Mutating server state inside `GET` endpoints.**
  *Symptom:* User email e confirmation link receive korar aagei order cancelled ba account activated hoye jacche.
  *Root cause:* `GET /v1/orders/123/cancel` design kora hoyechilo; corporate email security scanner, Slack link unfurler, ba browser prefetcher `GET` URL automatically hit kore diyeche.
  *Fix:* `GET` ar `HEAD` ke 100% read-only (safe) rakhun; protiti state change `POST`, `PUT`, `PATCH`, ba `DELETE` er bhitore nin.

- **Unbounded list endpoints and unindexed dynamic filters/sorts.**
  *Symptom:* Ekta enterprise customer `?limit=999999` ba `?sort=description` pathanor por API container OOM kill hoye restart loop e pore jay.
  *Root cause:* `limit` parameter e hard ceiling chilo na, ar dynamic query builder unindexed column e `ORDER BY` chalayeche.
  *Fix:* `MAX_PAGE_LIMIT = 100` hard-enforce korun, filter/sort keys strict allow-list diye validate korun, ar protiti allowed sort/filter ke composite DB index diye back korun.

- **Blocking HTTP workers on long-running operations.**
  *Symptom:* Report export endpoint 35 second ney; ALB 30s e `504` dey, client 3 bar auto-retry kore, ar 4 ta concurrent export query DB connection pool exhaust kore puro site down kore dey.
  *Root cause:* Heavy multi-second job synchronous HTTP request path e chalano hoyeche.
  *Fix:* 1–2 second er beshi lagbe emon shob kaaj `202 Accepted` + `Location: /v1/operations/{id}` + `Retry-After` + background worker queue te move korun, ar `Idempotency-Key` enforce korun.

- **Silent data loss from `PUT` misuse and concurrent `PATCH` races.**
  *Symptom:* Mobile app ekta user er `phone` update korte giye tar `address` ar `preferences` null hoye jacche; othoba dui jon admin ekshathe ekta order edit korle ekjoner change silently overwrite hoye jacche.
  *Root cause:* Partial payload `PUT` e pathano hoyeche (full replace semantics), ar concurrent update e kono optimistic locking chilo na.
  *Fix:* Partial update er jonno `PATCH` use korun, ar concurrent mutation protect korte response e `ETag: "v7"` pathiye write request e `If-Match: "v7"` verify korun (mismatch hole `412 Precondition Failed` ba `409 Conflict`).

### 1-Minute Cheat Sheet

- **URLs = plural nouns, kebab-case, max 2 levels deep** (`/v1/orders/{id}`); HTTP methods represent the verb, never `/createOrder` or `GET /deleteUser`.
- **Safe vs Idempotent:** `GET`/`HEAD` are safe & cacheable; `PUT`/`DELETE` are idempotent; `POST` needs `Idempotency-Key` for safe retries.
- **`PUT` replaces the whole resource; `PATCH` updates partially** (RFC 7396 Merge Patch for simple objects, RFC 6902 JSON Patch for explicit array/atomic ops).
- **Status codes feed infrastructure:** `201` + `Location`, `202` + `Location` + `Retry-After`, `204` with empty body, `401` = unauthenticated, `403` = unauthorized, `409` = state/ETag conflict, `422` = semantic validation failure, `429` + `Retry-After`.
- **Never allow unbounded queries:** enforce default `limit=20`, hard `max_limit=100`, strict filter/sort allow-lists backed by composite DB indexes, and a deterministic sort tie-breaker (`id`).
- **Offset vs Cursor pagination:** Offset degrades `O(offset)` and drifts on live writes; opaque Base64url keyset cursors stay `O(log N)` at page 50,000 and avoid `COUNT(*)` by fetching `limit + 1`.
- **RFC 9457 (`application/problem+json`)** standardizes every error with `type`, `title`, `status`, `detail`, `instance`, plus structured field-level `errors` — never leak stack traces.
- **Pragmatic HATEOAS:** skip heavy Level 3 boilerplate on every JSON object; keep high-value links for pagination, `202` status polling, pre-signed URLs, and dynamic checkout/approval actions.
- **Bulk endpoints:** cap batch size (e.g., 100 items) and explicitly define atomic (all-or-nothing transaction) vs partial-success (`200`/`207` per-item result array).
- **Long-running operations (> 1–2s):** return `202 Accepted` immediately with an Operation resource URL and `Retry-After`, process asynchronously via queue + worker, and pair with webhooks when push beats polling.
