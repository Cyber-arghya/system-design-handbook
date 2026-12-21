---
title: "API Contracts, Versioning & Evolution"
description: "OpenAPI-first design, API versioning strategies, breaking change rules, deprecation policies, Pact contract testing, and automated API governance."
---

# API Contracts, Versioning & Evolution

> Ekta API deploy korar por sheta ar shudhu apnar code thake na — sheta hoye jay hazar hazar client ar microservice er shathe apnar legal agreement. Ei module e amra shikhbo kivabe API contract design, safely evolve, version, test, ar scale e govern korte hoy — kono consumer ke na bhenge.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)

## 1. Core Intuition & Problem Statement

Dhorun apnar payments team ekta innocent-looking refactor korlo: `GET /orders/{id}` response e `total_amount` field er type float (`150.50`) theke integer cents (`15050`) e convert kore dilo, karon floating-point rounding bug hocchilo. Unit test shob pass, code review clean, staging e web app thikmoto cholche. Friday bikal 4:30 e production deploy dewa holo.

10 minute er moddhe incident bridge khule gelo:

- iOS ar Android er purono app version (ja 40% user ekhono chalacche, karon mobile user ra shobai update kore na) customer ke USD 150.50 er jaygay USD 15,050 charge dekhacche.
- Duita external B2B partner er accounting integration crash korche, karon tara JSON deserialize korar shomoy decimal expect korchilo.
- Internal invoicing microservice silently 100x beshi amount er invoice generate kore dise.

Ekhane kono syntax error ba server crash hoy nai — server HTTP `200 OK` return korche. Bhenge gese **API contract**.

Ekta real-world analogy bhabun: **electrical wall socket**. Apni jokhon deshe ekta laptop charger kinen, plug er pin shape, voltage (220V), ar frequency (50Hz) ekta strict standard follow kore. Power company raat-er moddhe jodi voltage 220V theke 400V kore dey ba plug er pin triangle theke square kore fele, desh er shob appliance pure jabe. Power grid evolve korte hole (dhorun smart meter ba solar feed-in add kora), standard socket intact rekhe pichone upgrade korte hoy — ar notun connector (jemon USB-C) anle bochor er por bochor adapter ar parallel support rakhte hoy.

Software API eo thik tai. Distributed system e apnar **provider** (API server) ar **consumer** (mobile app, frontend, partner server, onno microservice) ekshathe deploy hoy na. Mobile app er ekta purono build 12–24 mash dhore user er phone e beche thake. Public B2B API te enterprise client ra migration korte 6–18 mash shomoy ney.

Kono formal contract, versioning strategy, breaking-change detection, ar deprecation policy na thakle ja hoy:

1. **Silent production breakage:** Backend team change deploy kore, 3 ta downstream team incident e pore.
2. **Release paralysis:** Bhoy e team ra ar API change korte chay na, ba protiti release er age 20 ta microservice ke ekshathe staging environment e "big-bang" deploy diye manual E2E test korte hoy.
3. **API sprawl:** Protiti team nijer moto error format, date format, pagination, ar naming convention banay — 50 ta service thakle developer der 50 ta alada dialect shikh-te hoy.
4. **Zombie versions:** `v1`, `v2`, `v3`, `v4` shob ekshathe production e cholte thake, karon keu jaane na `v1` ekhono ke use korche ar kokhon bondho kora safe.

Stripe, Twilio, GitHub, ar AWS er moto company ra bochor er por bochor hazar hazar endpoint evolve kore, kintu client der break kore na — karon tara API evolution ke **engineering discipline** hisebe treat kore, ad-hoc code change hisebe na.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta mature organization er end-to-end API contract lifecycle dekhay — spec lekha theke shuru kore CI governance, consumer contract verification, gateway routing, ar deprecation telemetry porjonto.

```mermaid
flowchart LR
  SPEC["OpenAPI 3.1 Spec (Git Repo)"] --> LINT["Spectral Linter (Style & Security)"]
  SPEC --> DIFF["oasdiff Gate (Breaking Change Check)"]
  LINT --> PR["PR Review & Approval"]
  DIFF --> PR
  PR --> GEN["Codegen (Types, SDKs, Mocks)"]
  PR --> DOCS["Developer Portal & Docs"]
  GEN --> PROV["Provider Service CI"]
  CONS["Consumer Service CI"] --> PACT["Pact Broker (Contract Matrix)"]
  PROV --> PACT
  PACT --> DEPLOY["can-i-deploy Gate"]
  DEPLOY --> GW["API Gateway (Version Routing & Headers)"]
  GW --> V1["Service Handler v1 (Deprecated)"]
  GW --> V2["Service Handler v2 (Active)"]
  GW -. "version & client metrics" .-> OBS["Prometheus & Sunset Dashboard"]
```

**Diagram walkthrough:**

- **OpenAPI 3.1 Spec (Git Repo):** API design code lekhar agei machine-readable YAML/JSON contract hisebe Git e version-control hoy.
- **Spectral Linter & `oasdiff` Gate:** Protiti Pull Request e duita automated check chole — Spectral check kore style, naming, security, ar RFC 9457 error compliance; `oasdiff` main branch er shathe diff kore kono breaking change dhora porle PR block kore dey.
- **Codegen & Developer Portal:** Approved spec theke automatic TypeScript/Go server interface, client SDK, mock server, ar interactive docs generate hoy — spec ar implementation er drift bondho hoy.
- **Pact Broker & `can-i-deploy` Gate:** Protiti consumer nijer exact expectation Pact contract hisebe publish kore; provider deploy korar age verify kore je kono active production consumer break hobe na.
- **API Gateway:** Incoming request er URI ba header dekhe `v1` ba `v2` handler e route kore, ar deprecated version e standard `Deprecation` o `Sunset` response header inject kore ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).
- **Prometheus & Sunset Dashboard:** Kon consumer ekhono deprecated version call korche sheta track kore ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)), jate traffic zero na howa porjonto blind sunsetting na hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 OpenAPI-First (Design-First) vs Code-First

API contract toiri korar duita paradigm ache: **Code-First** ar **API-First (OpenAPI-First)**.

**Code-First** approach e backend engineer age controller, DTO, ar route likhen, tarpor framework annotation (jemon NestJS Swagger decorator ba Go `swaggo` comment) theke OpenAPI spec generate koren. Chhoto internal project e eta fast, kintu multi-team system e 3 ta boro problem toiri kore:

1. **Implementation leaks into the contract:** Database table er column name ba ORM structure sorasori API response e chole ashe.
2. **Serial bottlenecks:** Frontend, mobile, ar partner team backend deploy na howa porjonto integrate korte pare na.
3. **Late feedback:** Endpoint design kharap hole sheta code lekhar por dhora pore, tokhon refactor kora 5x–10x beshi expensive.

**OpenAPI-First** workflow e step gulo ulto:

1. **Author the spec first:** Backend, frontend, ar consumer representative ra mile `openapi.yaml` (OpenAPI 3.1, ja **JSON Schema Draft 2020-12** er shathe 100% compatible) likhe PR open kore.
2. **Automated lint & review:** CI te Spectral style rules ar breaking-change diff run hoy; design flaw code lekhar agei fix hoy.
3. **Parallel execution via mock & codegen:** Spec merge howar shathe shathe Prism/Microcks diye mock server launch hoy ar client SDK/types generate hoy. Frontend o mobile team day 1 thekei mock API er against e kaaj shuru kore; backend team server stub implement kore.
4. **Runtime & CI contract validation:** Request/response validation middleware (ba test suite) confirm kore je real server spec er baire kichu return korche na.

Wire-level serialization format (JSON vs Protobuf vs Avro) ebong binary compatibility er gobhir alochona [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution) module e ache; ekhane amra HTTP/REST contract ar organizational evolution e focus korchi.

### 3.2 API Versioning Strategies: URI vs Header vs Media-Type vs Date

Jokhon non-breaking evolution ar shombhob hoy na, tokhon multiple API version ekshathe run korte hoy. Production e 5 ta main strategy dekha jay:

#### 1. URI Path Versioning (`/v1/orders`, `/v2/orders`)
Shobcheye popular strategy (GitHub legacy, Twilio, Kubernetes `/apis/apps/v1`, Meta).

- **Mechanism:** Major version number URL path er shurute thake. API Gateway simple prefix routing (`/v1/*` -> service-v1) diye traffic split korte pare.
- **Caching:** Protiti version er URL alada, tai CDN ar browser cache kono extra configuration charai safely cache korte pare.
- **Limitation:** REST purist ra bolen URL resource identify korbe, representation na — ek-i order er `/v1/orders/42` ar `/v2/orders/42` duita alada URI hoye jay. Ta chara, ekta chhoto field change korar jonno puro `/v2/` namespace copy korar probol ichcha toiri hoy ("big bang v2 syndrome").

#### 2. Custom Request Header Versioning (`X-API-Version: 2` or `API-Version: 2025-06-01`)
URI clean thake (`/orders/42`), version metadata header e pathano hoy.

- **Mechanism:** Client header e version specify kore; server ba gateway header inspect kore handler select kore.
- **Caching trap:** CDN ar HTTP proxy default e shudhu URL diye cache key banay. Header versioning use korle response e **oboshshoi** `Vary: API-Version` dite hobe — na hole `v1` er cached response `v2` client er kache chole jabe! Ar `Vary` header cache hit ratio komiye dey ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
- **Limitation:** Browser address bar e sorasori test kora jay na; curl ba Postman e header add korte hoy.

#### 3. Media-Type / Content Negotiation Versioning (`Accept` Header)
HTTP RFC 9110 er "textbook REST" approach (GitHub REST API: `Accept: application/vnd.github+json`).

- **Mechanism:** Client vendor media type pathay, jemon `Accept: application/vnd.acme.orders.v2+json`. Server `Content-Type: application/vnd.acme.orders.v2+json` ar `Vary: Accept` return kore.
- **Advantage:** Resource-level granular versioning shombhob — `/orders` ke `v2` te newa jay, kintu `/customers` ke `v1` e rakha jay, URL na bodle.
- **Limitation:** Caching fragmentation (`Vary: Accept`), complex gateway routing, ar junior developer/partner der jonno onboarding friction beshi.

#### 4. Query Parameter Versioning (`/orders?api-version=2025-01-01`)
Azure REST API ar Google Maps e dekha jay. Browser e test kora shohoj ar routing simple, kintu kichu purono proxy query string strip kore ba cache key theke bad dey, ar URL signature/bookmarking messy hoy.

#### 5. Date-Based Versioning with Version Pinning (Stripe Model)
Stripe er engineering design industry te gold standard hisebe porichito:

- **Major URI + Date Header:** Base URL e major version (`/v1/charges`) stable thake bochor er por bochor, ar granular breaking change gulo date-stamped version header (`Stripe-Version: 2025-02-24`) diye control hoy.
- **Account Pinning:** Notun user prothom je din API call kore, tar account oi din er API version e automatically pin hoye jay. Stripe notun version release korleo purono user er response bodlay na, jotokkhon na shey dashboard theke explicit upgrade kore.
- **Version Gates / Compatibility Layer:** Backend e shob latest internal domain model e kaaj kore. Response pathanor shomoy ekta ordered chain of **compatibility transformers** ("gates") latest response ke client er pinned purono version e transform kore dey (e.g., `2025-02-24 -> 2024-11-20 -> 2024-06-01`). Er fole Stripe 10+ bochorer purono client support kore without maintaining 10 separate codebases!

#### 6. Continuous / Versionless Evolution
GraphQL ([GraphQL](/track-03-api-design/02-graphql)) ar modern internal API gulo versioning puri-puri avoid korar cheshta kore — shudhu **additive, backward-compatible change** allow kore, ar purono field ke `@deprecated` mark kore rakhe.

### 3.3 Non-Breaking vs Breaking Changes: Exact Rules

Ekta golden rule mone rakhun: **Request e stricter howa breaking; Response e looser howa breaking.** Eke type theory te *contravariance for inputs, covariance for outputs* bole — ar networking e **Postel's Law (Robustness Principle)**: *"Be conservative in what you send, be liberal in what you accept."*

Nicher exact matrix ta protiti engineer er mukhosto thaka dorkar:

| Change Category | Non-Breaking (Safe) | Breaking (Unsafe — Requires Version or Expand-Contract) |
|---|---|---|
| **Endpoints / Paths** | Adding a new endpoint or HTTP method | Removing or renaming an endpoint; changing URL path structure |
| **Request Parameters / Fields** | Adding a new **optional** field (with sensible default); making a required field optional | Adding a new **required** field; removing or renaming an existing request field |
| **Request Validation** | Relaxing constraints (e.g. `maxLength: 50 -> 100`, adding allowed enum value) | Tightening constraints (e.g. `maxLength: 100 -> 50`, removing an allowed enum value) |
| **Response Fields** | Adding a new optional field (assuming Tolerant Reader clients) | Removing or renaming a field; making a non-nullable field `nullable` |
| **Data Types & Formats** | Widening safe metadata without changing wire type | Changing field type (`string -> int`, `float -> int`, `object -> array`), changing date/currency format |
| **Response Enums** | Removing a value the server no longer emits (only if client doesn't assert it) | Adding a **new enum value** in response if clients use exhaustive `switch` statements without a default branch |
| **HTTP Status Codes** | Returning documented 4xx/5xx error shapes | Changing success status (`200 -> 201` or `200 -> 202`), changing error response schema |
| **Security & Auth** | Supporting an additional auth scheme | Tightening required OAuth scopes or removing an accepted auth header |
| **Behavioral / Semantic** | Performance optimization with identical observable semantics | Changing default sort order, pagination page size, idempotency behavior, or rounding logic |

Duita critical nuance ekhane onek senior engineer o miss koren:

1. **Response Enum Expansion Trap:** Onek linter response enum e notun value add kora ke non-breaking bole, kintu strongly-typed SDK (Java, Go, Swift, Kotlin) jodi exhaustive enum deserialization use kore, notun enum value ashlei client crash kore! Tai SDK generator gulo te shobshomoy `UNKNOWN` fallback value rakhben, ar OpenAPI spec e open enum pattern follow korben.
2. **Hyrum's Law:** *"With a sufficient number of users of an API, it does not matter what you promise in the contract: all observable behaviors of your system will be depended on by somebody."* Dhorun apnar docs e bola nai je `GET /items` created-at order e sort thake, kintu database accidentally oi order e return korto. 10,000 consumer er moddhe 50 jon oi undocumented sort order er upor depend kore boshe ache. Apni order change korle tara break hobe — tai behavioral change keu lightly newa uchit na.

#### The Expand-and-Contract Pattern for Zero-Breakage Evolution
Breaking change er dorkar holeo shobshomoy `v2` lagbe na. Database migration er moto ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)) API teo **Expand-and-Contract** cholbe:

1. **Expand:** `amount_cents` (integer) notun field add korun, pashapashi purono `total_amount` (float) field tao return korte thakun. Request e duitai accept korun.
2. **Migrate:** Documentation, `Deprecation` header, ar SDK release diye consumer der `amount_cents` e migrate koran. Telemetry diye monitor korun koto % traffic ekhono `total_amount` read/write korche.
3. **Contract:** Purono field er usage 0% (ba agreed threshold er niche) namle ebong sunset date paar hole `total_amount` remove korun.

### 3.4 Deprecation and Sunset Policy

Ekta version launch kora shohoj, kintu safely **retire (sunset)** kora shobcheye kothin. Bhalo deprecation policy chara apnar engineering team er 30%–40% capacity purono version maintain kortei noshto hoye jabe.

Industry standard HTTP header gulo (RFC 9745 & RFC 8594):

- **`Deprecation` header (RFC 9745):** Machine-readable UNIX timestamp (`@1767225600`) ba boolean (`true`) ja client ke janay ei endpoint ba version deprecated hoye gese.
- **`Sunset` header (RFC 8594):** HTTP-date format (e.g., `Sunset: Wed, 01 Jul 2027 00:00:00 GMT`) ja exact date bole kobe endpoint ta permanently bondho hobe.
- **`Link` header:** Migration guide er URL (`Link: <https://docs.acme.com/migrations/v1-to-v2>; rel="sunset"`).

#### 5-Stage Deprecation Lifecycle

1. **Announce & Document (T - 12 months external / T - 90 days internal):** Changelog, developer newsletter, account manager notice, ar migration guide publish korun. OpenAPI spec e `deprecated: true` add korun.
2. **Header & Telemetry Injection (T - 9 months):** API Gateway automatically deprecated endpoint er protiti response e `Deprecation`, `Sunset`, ar `Link` header add korbe. Consumer ID + API Version + Endpoint dimension e Prometheus counter track korun.
3. **Proactive Outreach (T - 6 months to T - 2 months):** Top active consumers der list dashboard theke ber kore automated email / Slack alert pathan: *"Your app `billing-worker` made 142,800 calls to `v1/orders` in the last 7 days; it sunsets on 2027-07-01."*
4. **Scheduled Brownouts / "Scream Tests" (T - 30 days to T - 7 days):** Onek client email pore na! Tai pre-announced 15-minute ba 1-hour window te deprecated endpoint `410 Gone` return kore. Jara email miss korchilo tader monitoring alert baje ar tara permanent shutdown er agei migrate kore ney.
5. **Hard Sunset (T = 0):** Endpoint permanently `410 Gone` (not `404 Not Found`, karon `410` explicitly bole resource ta age chilo ar intentionally retired hoyeche) return kore RFC 9457 Problem Details body shoho, jekhane migration URL thake.

### 3.5 Consumer-Driven Contract Testing (Pact)

Microservice architecture e ([Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)) dhorun apnar `Order Service` (provider) ke 8 ta alada service (consumer) call kore: `Checkout`, `Invoicing`, `Analytics`, `Mobile BFF`, `Shipping`, `Refunds`, `Search Indexer`, ar `Notifications`.

Traditional testing e apni sob 9 ta service ke ekta shared staging environment e deploy kore E2E test chalan. Etar 4 ta fatal flaw ache:

- **Slow:** Full E2E suite cholte 45–90 minute lage.
- **Flaky:** Ekta service er staging DB down hole baki 8 ta team er deploy atke jay.
- **Coupled releases:** Independent deployment ([Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)) ar thake na.
- **Blind spots:** Provider jaane na 8 ta consumer er moddhe ke kon specific JSON field use korche.

**Consumer-Driven Contract Testing (Pact)** ei problem ta solve kore **decoupled, fast, unit-speed verification** diye.

```mermaid
sequenceDiagram
  participant C as Consumer CI (Checkout)
  participant M as Pact Mock Provider
  participant B as Pact Broker
  participant P as Provider CI (Order API)

  C->>M: 1. Define expected request and minimal response
  C->>M: 2. Execute real HTTP client code against mock
  M-->>C: 3. Return stubbed response and verify match
  C->>B: 4. Publish Pact JSON contract (tagged with git SHA)
  P->>B: 5. Fetch all active consumer contracts
  P->>P: 6. Set up provider state and replay each request
  P->>B: 7. Publish verification pass or fail results
  C->>B: 8. Query can-i-deploy before production release
  B-->>C: 9. Return YES or NO from compatibility matrix
```

**Kivabe Pact kaaj kore step by step:**

1. **Consumer writes expectation:** Consumer team nijer unit test e bole: *"Given provider state `order ord_123 exists`, when I send `GET /v1/orders/ord_123`, I expect `200 OK` with `id` (string), `status` (string), and `amount_cents` (integer)."* Lokkho korun — consumer shudhu **je field gulo shey use kore** sheguloi assert kore (Tolerant Reader). Response e aro 20 ta field thakleo test fail korbe na.
2. **Contract generation:** Pact mock server consumer er real HTTP client ke test kore ar ekta JSON contract file generate kore. Eta 2–5 second e shesh hoy — kono live provider dorkar nai.
3. **Pact Broker:** Generated contract central Pact Broker e upload hoy consumer version + branch metadata shoho.
4. **Provider verification:** Provider CI jokhon run hoy, shey Broker theke shob production/main consumer er contract download kore, nijer real HTTP server er against e **provider state** setup kore (e.g. test DB te `ord_123` insert kore) protiti interaction replay kore. Jodi `Order Service` `amount_cents` rename kore, `Checkout` er contract fail hobe **provider er PR ei** — production e jawar age!
5. **`can-i-deploy` Matrix Gate:** Production deploy er thik age CI pipeline `pact-broker can-i-deploy` run kore ([CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines)). Broker check kore ei exact consumer version ar currently deployed production provider version er moddhe verified green matrix ache kina. Green hole safe independent deploy; red hole pipeline block.

**Bidirectional Contract Testing (BDCT):** External public API ba legacy provider der khetre provider team hoyto Pact verifier run korte parbe na. Tokhon provider nijer **OpenAPI 3.1 spec** broker e upload kore, ar consumer nijer Pact contract upload kore. Broker statically cross-check kore je consumer er expectation provider er OpenAPI spec er valid subset kina — kono provider code change charai!

### 3.6 API Linting and Governance

Ekta company jokhon 5 ta service theke 80 ta service e boro hoy, centralized architecture board protiti API manually review korte pare na — board bottleneck hoye jay, ar team ra board bypass kore. Modern API governance holo **"Automated Guardrails, Not Manual Gatekeepers."**

Effective governance er 4 ta pillar:

1. **Machine-Executable Style Guide (Spectral / Redocly CLI):**
   API guideline document (Confluence/Notion) keu pore na. Same rules YAML ruleset e likhe IDE plugin ar CI pipeline e run koran:
   - Shob error response must reference RFC 9457 Problem Details schema (`type`, `title`, `status`, `detail`, `instance`) ([REST API Design](/track-03-api-design/01-rest-api-design)).
   - Shob collection endpoint e cursor pagination parameters (`cursor`, `limit`) thakte hobe.
   - URL path lowercase `kebab-case`, JSON property `snake_case` (ba org-wide consistent convention).
   - Protiti endpoint e explicit `security` scheme ar `operationId` thakte hobe — kono accidental unauthenticated endpoint merge hobe na.
   - Protiti string field e `maxLength` ar array te `maxItems` thakte hobe (DoS/memory exhaustion protection).
2. **Automated Breaking-Change Detection (`oasdiff` / Optic):**
   CI pipeline e `oasdiff breaking base-openapi.yaml head-openapi.yaml --fail-on ERR` run hoy. Kono PR jodi field delete kore, type change kore, ba required parameter add kore, build automatically red hoy. Intentional breaking change hole explicit exception label + ADR + new version route lagbe.
3. **API Catalog & Discovery (Backstage / Apicurio / Postman Enterprise):**
   Shob internal ar external OpenAPI spec ekta central searchable catalog e auto-register hoy — owner team, SLA tier, version status (`active` / `deprecated`), ar live consumer count shoho. Duplicate API banano ("3 ta team alada `Customer` API banai felse") bondho hoy.
4. **Federated Review Model:**
   Linting + breaking-change check 85% review automate kore dey. Human API review council shudhu **high-impact** design (public API, new core domain resource, intentional breaking change) review kore — turnaround time 2 weeks theke 24 hours e neme ashe.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 OpenAPI 3.1 Contract + Spectral Governance Ruleset

Prothome dekhi ekta production-grade OpenAPI 3.1 contract jekhane expand-and-contract migration (`total_amount` deprecated, `amount_cents` active) ar RFC 9457 error contract explicitly defined ache, tarpor tar upor chola Spectral ruleset.

```yaml
# specs/orders-v1.yaml — OpenAPI 3.1 contract using expand-and-contract evolution
openapi: 3.1.0
info:
  title: Orders API
  version: 1.4.0
  contact:
    name: Commerce Platform Team
    email: commerce-api@acme.example

servers:
  - url: https://api.acme.example/v1
    description: Production v1

security:
  - bearerAuth: []

paths:
  /orders/{order_id}:
    get:
      operationId: getOrderById
      summary: Retrieve an order by ID
      parameters:
        - name: order_id
          in: path
          required: true
          schema:
            type: string
            pattern: "^ord_[a-zA-Z0-9]{12,32}$"
            maxLength: 36
      responses:
        "200":
          description: Order found
          headers:
            Deprecation:
              description: RFC 9745 deprecation timestamp when version is deprecated
              schema:
                type: string
            Sunset:
              description: RFC 8594 sunset HTTP-date
              schema:
                type: string
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Order"
        "404":
          description: Order not found
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/ProblemDetails"

components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT

  schemas:
    Order:
      type: object
      additionalProperties: false
      required:
        - id
        - status
        - amount_cents
        - currency
        - created_at
      properties:
        id:
          type: string
          maxLength: 36
          examples: ["ord_01J9X7K2M4N8P6Q2"]
        status:
          type: string
          description: Open enum; clients must handle unknown future statuses safely.
          examples: ["pending", "paid", "fulfilled", "cancelled"]
        amount_cents:
          type: integer
          minimum: 0
          description: Total order amount in smallest currency unit (e.g. cents).
        total_amount:
          type: number
          deprecated: true
          description: Deprecated since 2026-06-01. Use amount_cents instead. Scheduled for removal in v2.
        currency:
          type: string
          pattern: "^[A-Z]{3}$"
          maxLength: 3
        created_at:
          type: string
          format: date-time
          maxLength: 32

    ProblemDetails:
      type: object
      required: [type, title, status]
      properties:
        type:
          type: string
          format: uri
          maxLength: 256
        title:
          type: string
          maxLength: 120
        status:
          type: integer
          minimum: 400
          maximum: 599
        detail:
          type: string
          maxLength: 500
        instance:
          type: string
          maxLength: 256
```

Ebar ei spec ke automatically govern korar jonno `.spectral.yaml` ruleset:

```yaml
# .spectral.yaml — Organization-wide API governance ruleset
extends: ["spectral:oas"]

rules:
  # Enforce explicit operationId for clean SDK method generation
  operation-operationId: error

  # Enforce kebab-case URL segments (excluding path parameters like {order_id})
  paths-kebab-case:
    description: Path segments must be lowercase kebab-case.
    severity: error
    given: "$.paths.*~"
    then:
      function: pattern
      functionOptions:
        match: "^(\\/([a-z0-9]+(-[a-z0-9]+)*|\\{[a-z0-9_]+\\}))+$"

  # Every operation must declare security (or inherit global security)
  require-security:
    description: API specification must define top-level or per-operation security.
    severity: error
    given: "$"
    then:
      field: security
      function: truthy

  # Prevent unbounded string payloads (defense against payload DoS)
  string-properties-require-max-length:
    description: All string schema properties must declare maxLength.
    severity: warn
    given: "$..properties[?(@.type == 'string')]"
    then:
      field: maxLength
      function: truthy

  # Enforce RFC 9457 media type on 4xx/5xx error responses
  error-responses-use-problem-json:
    description: Error responses (4xx/5xx) must return application/problem+json.
    severity: error
    given: "$.paths.*.*.responses[?(@property.match(/^[45]/))].content"
    then:
      field: "application/problem+json"
      function: truthy
```

Ekhane lokkho korun: `status` field ke strict closed `enum` na diye documented open string hisebe rakha hoyeche jate notun order status (`partially_refunded`) add korle strongly-typed client crash na kore. Ar `total_amount` ke delete na kore `deprecated: true` mark kore `amount_cents` er pashapashi rakha hoyeche — eta-i expand-and-contract.

### 4.2 Version Resolution & RFC 8594/9745 Deprecation Middleware (TypeScript)

Production server ba API gateway te version lifecycle metadata centralized config e rakha uchit, jate `Deprecation`, `Sunset`, `Link` header, brownout window, ar `410 Gone` enforcement shob endpoint e consistently chole.

```ts
// version-lifecycle.ts — Production middleware for API versioning, sunset headers, and telemetry
import type { IncomingMessage, ServerResponse } from 'node:http';

type VersionState = 'active' | 'deprecated' | 'sunset';

interface ApiVersionPolicy {
  readonly version: string;
  readonly state: VersionState;
  readonly deprecatedAtEpochSec?: number; // RFC 9745 Unix timestamp
  readonly sunsetHttpDate?: string;       // RFC 8594 HTTP-date (IMF-fixdate)
  readonly migrationGuideUrl?: string;
  readonly brownoutWindowsUtc?: readonly { startIso: string; endIso: string }[];
}

const VERSION_HEADER = 'api-version';
const DEFAULT_VERSION = '2026-01-15';
const SUNSET_STATUS_CODE = 410;
const BAD_REQUEST_STATUS_CODE = 400;

const VERSION_POLICIES: Readonly<Record<string, ApiVersionPolicy>> = {
  '2024-06-01': {
    version: '2024-06-01',
    state: 'sunset',
    deprecatedAtEpochSec: 1735689600,
    sunsetHttpDate: 'Thu, 01 Jan 2026 00:00:00 GMT',
    migrationGuideUrl: 'https://docs.acme.example/migrations/2024-to-2026',
  },
  '2025-03-01': {
    version: '2025-03-01',
    state: 'deprecated',
    deprecatedAtEpochSec: 1772323200,
    sunsetHttpDate: 'Thu, 01 Jul 2027 00:00:00 GMT',
    migrationGuideUrl: 'https://docs.acme.example/migrations/2025-to-2026',
    brownoutWindowsUtc: [
      { startIso: '2027-06-01T14:00:00Z', endIso: '2027-06-01T15:00:00Z' },
    ],
  },
  '2026-01-15': {
    version: '2026-01-15',
    state: 'active',
  },
};

interface TelemetrySink {
  incrementVersionUsage(labels: { version: string; state: VersionState; consumerId: string }): void;
}

function isInBrownout(policy: ApiVersionPolicy, nowMs: number): boolean {
  if (!policy.brownoutWindowsUtc) return false;
  return policy.brownoutWindowsUtc.some((window) => {
    const startMs = Date.parse(window.startIso);
    const endMs = Date.parse(window.endIso);
    return nowMs >= startMs && nowMs < endMs;
  });
}

function writeProblemJson(
  res: ServerResponse,
  status: number,
  title: string,
  detail: string,
  guideUrl?: string,
): void {
  const payload = JSON.stringify({
    type: guideUrl ?? 'https://docs.acme.example/errors/api-version',
    title,
    status,
    detail,
  });
  res.writeHead(status, {
    'Content-Type': 'application/problem+json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function createVersionMiddleware(telemetry: TelemetrySink) {
  return function handleApiVersion(
    req: IncomingMessage,
    res: ServerResponse,
    next: (resolvedVersion: string) => void,
  ): void {
    const rawHeader = req.headers[VERSION_HEADER];
    const requestedVersion = Array.isArray(rawHeader)
      ? rawHeader[0]
      : (rawHeader ?? DEFAULT_VERSION);

    const policy = VERSION_POLICIES[requestedVersion];
    if (!policy) {
      writeProblemJson(
        res,
        BAD_REQUEST_STATUS_CODE,
        'Unsupported API Version',
        `API version "${requestedVersion}" is not recognized. Supported active version: ${DEFAULT_VERSION}.`,
      );
      return;
    }

    // Prevent CDN/proxy cache poisoning across versions
    res.setHeader('Vary', 'API-Version');
    res.setHeader('API-Version', policy.version);

    const consumerId = String(req.headers['x-consumer-id'] ?? 'anonymous');
    telemetry.incrementVersionUsage({
      version: policy.version,
      state: policy.state,
      consumerId,
    });

    if (policy.state === 'sunset' || isInBrownout(policy, Date.now())) {
      if (policy.sunsetHttpDate) res.setHeader('Sunset', policy.sunsetHttpDate);
      if (policy.migrationGuideUrl) {
        res.setHeader('Link', `<${policy.migrationGuideUrl}>; rel="sunset"`);
      }
      writeProblemJson(
        res,
        SUNSET_STATUS_CODE,
        'API Version Retired',
        `API version "${policy.version}" is no longer available. Please migrate to ${DEFAULT_VERSION}.`,
        policy.migrationGuideUrl,
      );
      return;
    }

    if (policy.state === 'deprecated') {
      if (policy.deprecatedAtEpochSec !== undefined) {
        res.setHeader('Deprecation', `@${policy.deprecatedAtEpochSec}`);
      }
      if (policy.sunsetHttpDate) {
        res.setHeader('Sunset', policy.sunsetHttpDate);
      }
      if (policy.migrationGuideUrl) {
        res.setHeader('Link', `<${policy.migrationGuideUrl}>; rel="sunset"`);
      }
    }

    next(policy.version);
  };
}
```

Ei middleware ta 4 ta production concern eksathe handle kore: (1) `Vary: API-Version` set kore cache poisoning atkay, (2) `x-consumer-id` ar `version` dimension e telemetry record kore jate apni exact janen kon client purono version call korche, (3) RFC 9745 `Deprecation` ar RFC 8594 `Sunset` header automatically attach kore, ar (4) brownout window ba sunset state e clean RFC 9457 `410 Gone` response dey.

### 4.3 Consumer-Driven Contract Test with Pact (TypeScript)

Nicher example ta dekhay kivabe `CheckoutService` (consumer) tar exact minimal expectation `OrderService` (provider) er against e Pact diye test kore.

```ts
// checkout-orders.pact.test.ts — Consumer contract test using @pact-foundation/pact v13+
import { PactV4, MatchersV3 } from '@pact-foundation/pact';
import path from 'node:path';
import assert from 'node:assert/strict';

const { like, regex } = MatchersV3;

const provider = new PactV4({
  consumer: 'CheckoutService',
  provider: 'OrderService',
  dir: path.resolve(process.cwd(), 'pacts'),
});

// Minimal HTTP client under test — only reads fields CheckoutService actually needs
async function fetchOrderSummary(baseUrl: string, orderId: string, token: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3_000);
  try {
    const response = await fetch(`${baseUrl}/v1/orders/${orderId}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`OrderService returned HTTP ${response.status}`);
    }
    const data = (await response.json()) as {
      id: string;
      status: string;
      amount_cents: number;
      currency: string;
    };
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function runConsumerContractTest(): Promise<void> {
  await provider
    .addInteraction()
    .given('order ord_01J9X7K2M4N8P6Q2 exists with status paid')
    .uponReceiving('a request for an existing paid order')
    .withRequest('GET', '/v1/orders/ord_01J9X7K2M4N8P6Q2', (builder) => {
      builder.headers({
        Authorization: like('Bearer eyJhbGciOiJSUzI1NiJ9.token'),
        Accept: 'application/json',
      });
    })
    .willRespondWith(200, (builder) => {
      builder.headers({ 'Content-Type': 'application/json' });
      // Assert only fields CheckoutService consumes (Tolerant Reader)
      // Notice we do NOT assert deprecated total_amount or created_at
      builder.jsonBody({
        id: regex('^ord_[a-zA-Z0-9]{12,32}$', 'ord_01J9X7K2M4N8P6Q2'),
        status: like('paid'),
        amount_cents: like(15050),
        currency: regex('^[A-Z]{3}$', 'USD'),
      });
    })
    .executeTest(async (mockServer) => {
      const order = await fetchOrderSummary(
        mockServer.url,
        'ord_01J9X7K2M4N8P6Q2',
        'eyJhbGciOiJSUzI1NiJ9.token',
      );
      assert.equal(order.id, 'ord_01J9X7K2M4N8P6Q2');
      assert.equal(order.amount_cents, 15050);
      assert.equal(order.currency, 'USD');
    });
}
```

Kheyal korun: `CheckoutService` ekhane `like()` ar `regex()` matcher use korche, exact hardcoded value na — karon contract verify korbe **shape ar type**, specific test data na. Aro important holo, `CheckoutService` `total_amount` assert kore nai; tai `OrderService` jokhon shob consumer er contract check kore dekhbe keu ar `total_amount` depend korche na, tokhon provider safely `total_amount` delete korte parbe.

### 4.4 Automated API Governance & Breaking-Change CI Gate (GitHub Actions)

Manual review e manush breaking change miss korei. Tai nicher GitHub Actions workflow ta protiti PR e Spectral linting, `oasdiff` breaking-change detection, ar production deployment er age Pact `can-i-deploy` check enforce kore.

```yaml
# .github/workflows/api-contract-gate.yml — Automated API governance in CI/CD
name: API Contract Governance

on:
  pull_request:
    paths:
      - "specs/**/*.yaml"
      - "src/**"
  push:
    branches: [main]

jobs:
  lint-and-breaking-check:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository with full history for spec diff
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Lint OpenAPI specs with Spectral
        uses: stoplightio/spectral-action@v0.8.10
        with:
          file_glob: "specs/**/*.yaml"
          spectral_ruleset: ".spectral.yaml"
          fail_severity: "error"

      - name: Extract base branch OpenAPI spec
        if: github.event_name == 'pull_request'
        run: |
          git show origin/${{ github.base_ref }}:specs/orders-v1.yaml > /tmp/base-orders-v1.yaml

      - name: Detect breaking API changes with oasdiff
        if: github.event_name == 'pull_request'
        uses: oasdiff/oasdiff-action/breaking@v0.0.21
        with:
          base: "/tmp/base-orders-v1.yaml"
          revision: "specs/orders-v1.yaml"
          fail-on-diff: true

  contract-deploy-gate:
    needs: lint-and-breaking-check
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - name: Verify safe deployment against Pact Broker matrix
        env:
          PACT_BROKER_BASE_URL: ${{ secrets.PACT_BROKER_BASE_URL }}
          PACT_BROKER_TOKEN: ${{ secrets.PACT_BROKER_TOKEN }}
        run: |
          docker run --rm \
            -e PACT_BROKER_BASE_URL \
            -e PACT_BROKER_TOKEN \
            pactfoundation/pact-cli:latest \
            broker can-i-deploy \
              --pacticipant OrderService \
              --version ${{ github.sha }} \
              --to-environment production \
              --retry-while-unknown 6 \
              --retry-interval 10
```

Ei pipeline er beauty holo speed ar determinism: `spectral` ar `oasdiff` duitai 3–8 second er moddhe run shesh kore. Kono developer jodi bhule `amount_cents` er type `integer` theke `string` kore dey, PR merge howar agei CI red hoye exact line number shoho error report korbe.

## 5. System Designer's Trade-offs

API versioning strategy select korar shomoy kono universal "best" option nai — apnar consumer type (public external vs mobile vs internal microservice), caching requirement, ar team size decide kore kon strategy fit korbe.

| Strategy | Example | Discoverability & DX | HTTP / CDN Caching | Gateway Routing | Maintenance Overhead | Best Fit |
|---|---|---|---|---|---|---|
| **URI Path Versioning** | `/v1/orders`, `/v2/orders` | Highest — visible in URL, browser-testable | Clean — distinct cache keys per version | Trivial prefix routing | Medium-High (risk of copying full API per version) | Public REST APIs, mobile backends, multi-team gateways |
| **Custom Header Versioning** | `API-Version: 2` | Medium — hidden from URL, requires header in curl | Fragile — must emit `Vary: API-Version` | Header-based L7 routing | Medium | Enterprise B2B APIs wanting stable resource URIs |
| **Media-Type (`Accept`) Versioning** | `Accept: application/vnd.acme.v2+json` | Low — verbose, steep onboarding | Fragile — `Vary: Accept` fragments cache | Complex content-negotiation rules | Medium (allows per-resource versioning) | Strict REST / hypermedia ecosystems, resource-granular evolution |
| **Query Parameter Versioning** | `/orders?api-version=2025-01-01` | High — browser-testable | Mixed — some proxies ignore query strings | Query-param routing | Medium | Cloud control-plane APIs (e.g. Azure ARM) |
| **Date-Based + Pinning (Stripe)** | `/v1/orders` + `Stripe-Version: 2025-02-24` | High with SDKs; moderate raw HTTP | Requires `Vary` + per-account resolution | Single URI + transformer chain | High engineering investment upfront; lowest long-term client churn | Developer-platform APIs (payments, messaging) with strict backwards-compatibility SLAs |
| **Continuous / Versionless** | `/orders` (additive-only + `@deprecated`) | Highest — single URL forever | Cleanest — no cache fragmentation | None needed | Low code duplication; requires strict discipline | GraphQL APIs, fast-moving internal microservices |

### When to use OpenAPI-First, Explicit Versioning & Pact

- **Public or partner-facing APIs:** Jekhane apni client er release cycle control koren na — ekhane OpenAPI-first + explicit versioning (URI ba Stripe-style date) + formal deprecation policy mandatory.
- **Mobile clients (iOS / Android):** User ra 6–18 mash purono app build chalay; server ke oboshshoi multiple version ba strict backward compatibility maintain korte hobe.
- **Multi-team microservice mesh (10+ services):** Jekhane shared staging environment slow o flaky hoye gese — ekhane Pact consumer-driven contract testing independent deployment unlock kore.
- **Regulated / high-stakes domains (fintech, healthcare, payments):** Silent contract drift direct financial loss ba compliance violation ghotay.

### When NOT to use Heavy Versioning or Pact

- **Early-stage MVP / single-team modular monolith:** 3 jon developer jodi ek-i repo te frontend ar backend maintain kore, shared TypeScript types (tRPC, OpenAPI codegen) enough — Pact Broker manage korar operational overhead ekhane overkill.
- **Public API with hundreds of unknown external consumers:** External consumer ra apnar Pact Broker e test publish korbe na! Ekhane **Provider-Driven OpenAPI contract + `oasdiff` + Bidirectional Contract Testing** use korun, Pact CDC na.
- **Internal async event streams (Kafka / Protobuf):** Binary message schema evolution er jonno OpenAPI ba URI versioning na — **Schema Registry (Confluent / Buf)** use korun ([Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)).

### Pros

- **Independent deployments:** Provider ar consumer team alada schedule e safely deploy korte pare without big-bang staging freeze.
- **Parallel development:** Spec merge howar shathe shathe mock server o generated SDK diye frontend, mobile, ar backend ekshathe kaaj kore — delivery lead time 30%–50% kome.
- **Zero-surprise migrations:** Machine-readable `Deprecation` / `Sunset` headers ar per-consumer telemetry diye old version retirement guesswork theke data-driven process e convert hoy.
- **Consistent developer experience:** Spectral ruleset 50 ta microservice er API ke ekta unified platform er moto feel koray.

### Cons

- **Upfront tooling investment:** Pact Broker, Spectral ruleset, `oasdiff` CI gate, ar version-transformer layer set up o maintain korte dedicated platform engineering time lage.
- **Spec-code drift risk:** Contract validation enforce na korle OpenAPI file outdated hoye "lying documentation" e porinoto hoy.
- **Version proliferation cost:** Discipline na thakle protiti chhoto feature ei `v3`, `v4`, `v5` toiri hoy — security patch 5 ta version e backport korte giye team velocity mara jay.
- **Testing complexity in Pact:** Provider state setup (test DB seeding for every consumer scenario) bhul bhabe likhle contract test brittle hoye jay.

### Alternatives

- **gRPC + Protocol Buffers + Buf:** Internal service-to-service communication e OpenAPI + JSON er bodole `.proto` contract + `buf breaking` lint gate 3x–10x fast serialization ar native compile-time safety dey ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)).
- **GraphQL Schema Evolution:** URI version charai `@deprecated` directive, field-level usage telemetry, ar schema registry (Apollo GraphOS) diye continuous evolution shombhob ([GraphQL](/track-03-api-design/02-graphql)).
- **Backend for Frontend (BFF) Pattern:** Web, iOS, ar Android er jonno alada thin BFF layer rakhle internal core API stable thake ar client-specific payload evolution BFF e isolate hoy.
- **Outbound Webhook Versioning:** Inbound REST API er pashapashi webhook payload er o version pin korte hoy — tar architecture [Webhooks & Outbound Event Delivery](/track-03-api-design/08-webhooks) module e covered.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Cache poisoning with header or media-type versioning.**
  *Symptom:* `v2` mobile client randomly `v1` er JSON response pacche ar crash korche, kintu backend log e `v2` handler e call-i ashe nai.
  *Root cause:* API header (`API-Version` ba `Accept`) diye versioned chilo, kintu CDN ba Nginx response e `Vary: API-Version` header pathay nai — tai CDN prothom `v1` response cache kore `v2` user ke serve kore dise.
  *Fix:* Header/media-type versioning e **always** `Vary` header emit korun ebong CDN cache key configuration e oi header explicitly include korun; nahole URI path versioning use korun.

- **Spec-implementation drift ("lying OpenAPI docs").**
  *Symptom:* OpenAPI spec e `amount_cents` required integer lekha, kintu production server empty cart e `null` return korche ar generated client SDK runtime crash korche.
  *Root cause:* OpenAPI spec shudhu docs generate korte use hoyeche; runtime request/response validation ba CI contract verification chilo na.
  *Fix:* OpenAPI spec theke server types/validators generate korun (`openapi-typescript`, `oapi-codegen`), ar integration test e response validation middleware (`express-openapi-validator` ba Schemathesis fuzzing) run korun.

- **Breaking clients by adding a new enum value.**
  *Symptom:* Backend team `OrderStatus` enum e `partially_refunded` add korlo; `oasdiff` warning dilo ba ignore kora holo, ar 2 ghonta por Android Kotlin app `SerializationException` e crash kortese.
  *Root cause:* Mobile client strict closed enum deserialization use korto jekhane unknown value handle korar fallback chilo na.
  *Fix:* Response enum ke open string (with documented known values) hisebe design korun, client SDK te always `UNKNOWN` fallback enum member rakhun, ar major breaking enum change e version gate use korun.

- **Eternal zombie versions (no sunset telemetry or brownouts).**
  *Symptom:* `v1` 3 bochor age deprecated hoyeche, kintu ekhono production e 12 ta container run hocche; keu shutdown korar shahosh pacche na.
  *Root cause:* Deprecation shudhu blog post e chilo — kon consumer `v1` call korche tar kono per-consumer metric chilo na, ar kono sunset date ba brownout plan chilo na.
  *Fix:* Gateway te `api_requests_total{version, consumer_id}` Prometheus counter bosan, RFC 9745/8594 `Deprecation` o `Sunset` header inject korun, top consumers ke proactively contact korun, ar final shutdown er age scheduled 15-minute brownout chalan.

- **Over-specified Pact tests causing false-positive build failures.**
  *Symptom:* Provider service `GET /orders/{id}` e ekta harmless notun field `loyalty_points` add korlo ba error message er wording ektu bodlalo, ar 4 ta consumer er Pact verification fail hoye deploy block hoye gelo.
  *Root cause:* Consumer Pact test e exact response body equality ar exact string matching use kora hoyechilo (`"Order 123 not found"`), Tolerant Reader matcher (`like()`) er bodole.
  *Fix:* Pact interaction e shudhu consumer ja actually parse kore shei field gulo type/regex matcher diye assert korun; business logic test korar jonno Pact use korben na — Pact shudhu wire contract verify korar jonno.

- **Big-bang `v2` rewrite that never finishes.**
  *Symptom:* Team `v1` er 2 ta messy endpoint fix korar jonno puro 60 ta endpoint copy kore `/v2/` banano shuru korlo; 14 mash por `v2` half-done ar `v1` o `v2` duitatei feature duplicate korte hocche.
  *Root cause:* Expand-and-contract diye `v1` evolve korar bodole unnecessary full major version bump kora hoyeche.
  *Fix:* 90% change non-breaking expand-and-contract diye `v1` ei korun; new major version shudhu fundamental domain model ba auth paradigm change holei open korun.

### 1-Minute Cheat Sheet

- **API contract = legal agreement** between independently deployed providers and consumers; breaking it causes silent incidents even on HTTP `200 OK`.
- **OpenAPI-First** lets frontend, mobile, and backend work in parallel via mocks and codegen, preventing database schemas from leaking into APIs.
- **Postel's Law for evolution:** adding optional request fields or optional response fields is safe; adding required request fields, removing/renaming response fields, or narrowing validation is **breaking**.
- **Watch out for hidden breakers:** new response enum values break strict typed SDKs, and **Hyrum's Law** means undocumented behavior (default sort order, timing) becomes an implicit contract.
- **Expand-and-Contract** (add new field -> migrate consumers -> remove old field) eliminates 90% of unnecessary `/v2/` version bumps.
- **Versioning rule of thumb:** URI path (`/v1/`) for simplicity & clean CDN caching; Header/Media-Type (`Vary` mandatory!) for clean URIs; Stripe-style date pinning + transformers for long-lived developer platforms.
- **Standard deprecation headers:** emit RFC 9745 `Deprecation`, RFC 8594 `Sunset`, and `Link: <guide>; rel="sunset"`, backed by per-consumer Prometheus metrics and scheduled brownouts before returning `410 Gone`.
- **Pact (CDC)** replaces slow, flaky E2E staging environments with unit-speed consumer expectations verified against the provider and gated via `can-i-deploy`.
- **Automate governance in CI:** run Spectral (style/security/RFC 9457) + `oasdiff` (breaking changes) on every PR so review boards never become bottlenecks.
- **Zero-trust docs:** validate runtime or integration responses against your OpenAPI spec so contracts never drift into lying documentation.
