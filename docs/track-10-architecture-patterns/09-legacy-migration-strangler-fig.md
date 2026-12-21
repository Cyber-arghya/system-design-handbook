---
title: "Legacy Modernization & the Strangler Fig"
description: "Incremental legacy migration using Strangler Fig, Branch by Abstraction, shadow traffic, dual-reads/writes, CDC backfill, and safe decommissioning."
---

# Legacy Modernization & the Strangler Fig

> Purano legacy monolith ke overnight rewrite korte gele 70% project budget ar timeline burn kore fail kore. Ei module e amra shikhbo Strangler Fig, Branch by Abstraction, shadow traffic, CDC-backed data migration, ar zero-downtime decommissioning diye kivabe production traffic cholte thaka obosthay safely system modernize korte hoy.

**Prerequisites:** [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) · [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) · [Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations) · [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) · [Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies)

## 1. Core Intuition & Problem Statement

Dhorun apnar company-r ekta 9 bochor purano e-commerce monolith ache — 800,000 line code, ekta massive shared PostgreSQL database, ar deploy korte lagche 45 minute plus 2 ghontar manual QA. Prottek Friday release mane on-call engineer-der heartbeat 140 BPM e uthe jawa. Ekdin leadership bollo, "Cholen, ekta fresh team banai ar 12 mash e shob notun kore Rust ba Go te rewrite kore feli!"

Ei idea ta shunote joto exciting, production engineering history te etai shobcheye boro trap — jake bole **Big-Bang Rewrite**.

### Why Big-Bang Rewrites Fail

Big-bang rewrite mane holo purano system ke freeze kore ba parallel e chaliye, completely notun system build kore ekdin switch flip kore dewa. Ete char ta fatal problem dekha dey:

1. **Undocumented Business Logic (Chesterton's Fence):** 9 bochor dhore legacy codebase e hajar hajar bug fix, tax exception, payment gateway quirk, ar regulatory workaround joma hoyeche. Egulor 60% kono doc ba ticket e nei — shudhu code er bhitore ache. Rewrite korle apni unknowingly purano resolved bug gulo notun kore introduce korben.
2. **The Moving Target Problem:** Business kokhono 12–18 mash feature freeze manbe na. Apnar rewrite team jokhon 2024 er feature copy korche, legacy team tokhon 2025 er notun feature ship korche. Finish line prottek mash e dure sore jay.
3. **Second-System Effect:** Fresh greenfield code likhar excitement e engineer-ra over-engineering kore — microservices, custom framework, event sourcing shob eksathe dhukiye dey. Complexity bere giye delivery timeline 12 mash theke 28 mash e chole jay.
4. **Zero Value Until Cutover Day:** 18 mash porjonto apni 1 taka-r o business value ba latency improvement production e pan ni. Ar cutover er din jodi p99 latency 180ms theke 2.4s e jump kore ba checkout 3% fail kore, puro 18 mash er kaj ek ghontay rollback korte hoy.

### The Strangler Fig Analogy

Australia ar tropical rainforest e ek dhoroner gach ache — **Strangler Fig** (`Ficus`). Er beej ekta boro host gacher upore pore. Prothome choto choto roots host gach ke joriye niche matite name. Bochor er por bochor fig gach ta boro hoye host gacher shob sunlight ar nutrition nijer moddhe niye ney. Ek shomoy bhitore purano host gach ta shukiye mori jay, ar tar jaygay ekta completely notun, self-standing fig gach dariye thake — konodin ek second er jonno o jungle er canopy faka hoy na.

Martin Fowler 2004 sale ei botanical analogy theke **Strangler Fig Application** pattern naam den. Software engineering e tar mane: legacy system ke ekbare replace na kore, tar samne ekta **Routing Facade** boshan, ar ekta kore domain capability (jemon prothome `Search`, tarpor `Pricing`, tarpor `Checkout`, sheshe `Billing`) notun service e move korun. Prottek step e production traffic gradually shift hoy, prottek mash e measurable value delivery hoy, ar kono ekta step fail korle 30 second er moddhe traffic purano system e revert kora jay.

### Real-World Systems Using Incremental Migration

- **Shopify & GitHub:** Monolith er bhitore **Branch by Abstraction** ar **Scientist** library diye hajar hajar critical query ar permission check parallel run kore zero-downtime e refactor koreche.
- **Stripe & PayPal:** Multi-year ledger ar payment engine migration e dual-read parity checks ar shadow traffic use kore 99.999% availability maintain koreche.
- **Amazon & Netflix:** Monolithic storefront ar Oracle billing system theke domain-aligned services e migrate korte 5+ bochor dhore Strangler Fig ar CDC replication chaliche.

## 2. Architecture & Visual Diagram

Incremental legacy modernization er architecture e tinti core layer thake: edge e ekta **Strangler Facade** (API Gateway / Reverse Proxy), application layer e **Anti-Corruption Layer (ACL)** plus **Branch by Abstraction**, ar data layer e **CDC-driven Sync & Reconciliation**.

```mermaid
flowchart LR
    Client["Client Apps (Web / Mobile)"] --> Facade["Strangler Facade (Envoy / Nginx)"]

    Facade -->|"Migrated Route /v2/pricing"| NewSvc["New Pricing Service"]
    Facade -->|"Legacy Route /v1/orders"| LegacyApp["Legacy Monolith"]
    Facade -.->|"Async Shadow Mirror 10%"| NewOrders["New Orders Service (Dark)"]

    LegacyApp -->|"Internal Interface"| BBA["Branch by Abstraction"]
    BBA -->|"Flag Off"| LegacyImpl["Legacy Inventory Module"]
    BBA -->|"Flag On"| ACL["Anti-Corruption Layer"]
    ACL --> NewInv["New Inventory Service"]

    LegacyApp --> LegacyDB[("Legacy DB (Source of Truth)")]
    LegacyDB -->|"WAL / Binlog"| CDC["CDC Pipeline (Debezium + Kafka)"]
    CDC -->|"Async Sync + Backfill"| NewDB[("New Service DB")]
    NewOrders --> NewDB
    NewSvc --> NewDB

    NewOrders -.->|"Response Diff Logs"| Parity["Parity Engine (Metrics / Alerts)"]
    LegacyApp -.->|"Baseline Response"| Parity
```

### Architecture Walkthrough

1. **Strangler Facade (Intercepting Proxy):** Shob external traffic prothome ekta programmable proxy ba gateway ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)) er moddhe diye jay. Client kokhono direct legacy server er IP ba hostname jane na. Ete apni route-level (`/v2/pricing`), header-level (`X-Beta-Tenant`), ba percentage-based canary routing control korte paren.
2. **Co-existence via Anti-Corruption Layer (ACL):** Notun service er clean domain model ([Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)) jeno legacy database er messy schema ar cryptic status code (`STATUS_FLG = 'X9'`) dara polluted na hoy, tai majhkhane ekta translation boundary thake — etai ACL.
3. **Branch by Abstraction (In-Process Strangling):** Shob kichu HTTP edge diye strangle kora jay na. Monolith er bhitore internal library ba tightly coupled module (jemon inventory lock ba tax calculator) change korte hole code er bhitore ekta abstraction interface toiri kore feature flag diye purano ar notun implementation swap kora hoy.
4. **Shadow Mirroring & Parity Engine:** Traffic live cutover korar age facade live request er ekta asynchronous copy (mirror) notun service e pathay. Live user response pay legacy theke, kintu background e ekta Parity Engine duto response compare kore diff metric publish kore.
5. **CDC Data Synchronization:** Legacy DB ekhono primary Source of Truth. Database write-ahead log (WAL / binlog) theke [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) pipeline diye live changes new DB te stream hoy, jate notun service real-time data niye test ar warm-up hote pare.

## 3. Deep Dive & Working Mechanism

Legacy modernization kono single technique na — eta 5 ta disciplined engineering stage er ekta sequence. Proti stage e clear exit criteria na thakle migration mid-way te atke jay.

### Stage 1: Identifying Seams & Domain Slicing

Puro monolith ekbare katte gele dependency hell e porben. Prothome **Bounded Context** ([Domain-Driven Design](/track-10-architecture-patterns/02-domain-driven-design)) ar code-level **Seams** khujte hoy.

- **Low-Risk, High-Value First Slice:** Shuru korun emon ekta vertical slice diye jar read/write ratio beshi, business impact measurable, kintu core financial ledger er sathe tight transaction nei — jemon Product Catalog, Notification Dispatch, ba Pricing Calculator.
- **Avoid Core Financial Tables on Day 1:** Prothom slice hishebe `users` ba `ledger_entries` nile prottek team blocked hoye jabe. Age edge/leaf domain extract kore team er migration muscle (CI/CD, shadow diffing, CDC tooling, rollback drills) battle-test korun.
- **Dependency Graph Audit:** Database query logs (`pg_stat_statements`) ar distributed traces ([Distributed Tracing](/track-13-observability/04-distributed-tracing)) analyze kore dekhen kon tables kon endpoints access kore. Jodi dekhen `orders` service direct `users` table e `JOIN` mare, tahole age application-level API boundary banate hobe, tarpor database split korte hobe.

### Stage 2: Strangler Fig vs. Branch by Abstraction

Duto pattern complementary — ekta network edge e kaj kore, onnota codebase er bhitore.

#### Strangler Fig (Outside-In / Edge Interception)
1. Legacy system er samne ekta thin routing layer (Nginx, Envoy, Kong, ba AWS ALB) boshan. Prothome 100% traffic pass-through hoy legacy te — kono behavior change nei.
2. Notun service build korun ekta specific capability-r jonno (e.g., `GET /api/orders/:id/invoice`).
3. Routing rule update korun jate prothome 1% internal/canary traffic, tarpor 10%, 50%, ar 100% traffic notun service e jay ([Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies)).
4. API contract strict rakhun ([API Contracts & Versioning](/track-03-api-design/07-api-contracts-versioning)) jate mobile/web client er kono code change na lage.

#### Branch by Abstraction (Inside-Out / In-Process Refactoring)
Jokhon apnar monolith er bhitorei ekta core dependency replace korte hoy — jemon purano SOAP payment client theke Stripe SDK te jawa, ba Hibernate ORM theke direct SQL repository te shift kora — tokhon long-lived Git feature branch banale merge conflict e team cripple hoye jay. Er solution holo **Branch by Abstraction**:

1. **Introduce an Abstraction:** Legacy implementation er upore ekta clean interface (`PricingEngine` ba `InventoryRepository`) define korun ([Clean & Hexagonal Architecture](/track-10-architecture-patterns/03-clean-hexagonal-architecture)).
2. **Wrap Legacy Behind the Interface:** Shob caller ke refactor kore direct legacy class er bodole interface call korte bolun. Prottek PR choto thake ar main branch e daily merge hoy.
3. **Build the New Implementation:** Interface er notun implementation likhun (local module ba remote gRPC/HTTP client via ACL).
4. **Toggle via Feature Flag:** Runtime feature flag (user ID, tenant ID, ba percentage hash) diye caller der ke gradual rollout e notun implementation e switch korun.
5. **Delete Legacy Code & Collapse Abstraction:** 100% traffic 2–4 week stable thakle legacy implementation delete korun. Abstraction ta jodi future extensibility-r jonno dorkari na hoy, shetao simplify kore dite paren.

### Stage 3: Parallel Run & Shadow Traffic (Dark Launching)

Unit test ar staging environment kokhonoi 100% production edge case catch korte pare na — real production payload e thake corrupt UTF-8, legacy null fields, unusual timezone offsets, ar unexpected retry bursts. Ei gap bridge kore **Parallel Run** ar **Shadow Traffic**.

```mermaid
sequenceDiagram
    participant C as Client
    participant F as Strangler Facade
    participant L as Legacy Service
    participant N as New Service
    participant D as Diff Engine

    C->>F: GET /api/v1/quote?sku=A12
    F->>L: Primary Request (Sync)
    F-->>N: Mirrored Request (Async Shadow)
    L-->>F: 200 OK (1450 BDT, 42ms)
    F-->>C: 200 OK (1450 BDT, 45ms)
    N-->>D: Shadow Response (1450 BDT, 18ms)
    F-->>D: Primary Response Metadata
    D->>D: Normalize and Compare JSON Diff
    D->>D: Emit parity_match=true and latency_delta=-24ms
```

#### Read-Only Shadowing vs. Write-Path Parallel Runs
- **Read Paths (Safe for Mirroring):** `GET` requests ba pure calculation `POST` endpoints (jemon shipping rate ba search ranking) mirror kora khub safe. Facade primary response user ke return kore dey, ar shadow request er timeout strict rakhe (e.g., 500ms) jate new service slow holeo live p99 latency-te 1ms o overhead na pore.
- **Write Paths (High Danger Zone):** Mutating requests (`POST /payments`, `POST /orders`, `DELETE /accounts`) blind-mirror kora **strictly prohibited**. Jodi mirror kora hoy, notun service customer ke double-charge korte pare, duplicate SMS/email pathate pare, ba third-party webhook trigger korte pare! Write-path shadow test korar jonno notun service ke **Dry-Run / Shadow Mode** e chalate hoy:
  - External side-effects (Stripe, Twilio, SMTP, webhooks) ekta **Null Sink / Stub Adapter** e route kora hoy.
  - Database writes isolated shadow schema/database e commit hoy (ba transaction rollback kora hoy).
  - Non-deterministic fields (timestamps, generated UUIDs, floating-point rounding) diff engine e normalize/ignore korte hoy.

#### Parity Exit Criteria (When Is It Safe to Cut Over?)
Cutover kokhono "gut feeling" e korben na. Measurable SLO gate set korun ([SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)):
- **Functional Parity:** Minimum 7 consecutive days (covering weekly batch/billing cycles) e **>= 99.99% semantic match** across at least 1 million shadowed requests, ar baki 0.01% mismatch er prottektar root cause documented (e.g., known bug fixed in new service).
- **Latency Parity:** New service er p95 ar p99 latency legacy er soman ba better (e.g., p99 <= 120ms vs legacy 210ms).
- **Resource Headroom:** Peak traffic (2x normal load) e CPU < 60%, memory flat (no leak), zero connection pool exhaustion.

### Stage 4: Data Migration, Dual-Reads & Dual-Writes

Code migrate kora 20% kaj; **stateful data migrate kora 80% kaj**. Zero-downtime data migration korte hole **Expand-and-Contract** ar **CDC-Backed Cutover** follow korte hoy ([Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).

#### Why Naive Application Dual-Writes Are Dangerous
Onek team bhabey: "Easy! Application thekei eki sathe Legacy DB ar New DB duitatei `INSERT` kore dibo!" Kintu network er majhkhane duita alada database e distributed two-phase commit chara write korle **Split-Brain** hoy:
- Legacy DB write succeed holo, kintu New DB network timeout e fail holo — data silently drift kore gelo.
- Duto concurrent request (`Update A` then `Update B`) Legacy DB te `A -> B` order e apply holo, kintu New DB te thread scheduling er karone `B -> A` order e apply holo — permanent inconsistency!

#### The Gold-Standard 6-Phase Data Cutover Protocol

1. **Phase 1 — Provision & Schema Expand:** Notun service er own database deploy korun. Legacy DB-i 100% Source of Truth (reads + writes).
2. **Phase 2 — Live Forward CDC Sync:** Legacy DB er WAL/binlog theke Debezium + Kafka ([Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) diye prottek `INSERT`, `UPDATE`, `DELETE` idempotently notun DB te stream korun. Idempotency guarantee korar jonno `updated_at` ba monotonic `lsn` / `version` check rakhun jate purano event notun state overwrite na kore.
3. **Phase 3 — Throttled Historical Backfill:** CDC shudhu future change capture kore; purano 50 million row-r jonno ekta **Keyset-Paginated Backfill Worker** chalan (e.g., 2,000 rows/batch, 100ms sleep between batches, read from a read replica) jate primary DB er IOPS ar replication lag spike na kore. Upsert logic emon hobe jate live CDC row ke stale backfill row overwrite korte na pare (`WHERE new_table.version < EXCLUDED.version`).
4. **Phase 4 — Dual-Read Verification & Continuous Reconciliation:**
   - **Online Dual-Reads:** Read path e legacy theke primary data fetch kore user ke din, ar async e new DB theke fetch kore field-by-field compare korun.
   - **Offline Checksum Sweeper:** Prottek ghontay ekta verification job duto DB-r row count ar rolling MD5/SHA-256 hash compare kore missing ba drifted primary key detect kore auto-repair kore.
5. **Phase 5 — Read Shift, Then Write Cutover:**
   - Prothome reads ke gradually (1% -> 10% -> 50% -> 100%) new DB te shift korun (CDC lag < 50ms thakte hobe, ar critical read-after-write flows e short sticky session ba primary fallback rakhun).
   - Ebar **Write Cutover** (Source of Truth Flip):
     - **Option A (Brief Write Freeze — 2–10 seconds):** Write endpoints ke short maintenance mode (`503 Retry-After: 5`) ba queue buffer e rakhun, CDC consumer lag exact `0` hote din, tarpor write flag flip kore new DB ke primary banan. Most teams-er jonno etai shobcheye clean ar corruption-proof method.
     - **Option B (Zero-Freeze Reverse CDC):** Write flip korar agei New DB -> Legacy DB reverse CDC pipeline ready rakhun (with an `origin_source` tag to prevent infinite replication loops!). Write flip korar por jodi rollback dorkar hoy, Legacy DB ekhono up-to-date thakbe!
6. **Phase 6 — Stop Reverse Sync & Contract:** 14–30 din kono rollback lagle na, reverse CDC off korun, dual-read code remove korun, ar legacy table freeze korun.

### Stage 5: Safe Decommissioning (Finishing the Job)

Legacy modernization er shobcheye neglected part holo **Decommissioning**. 90% migrate kore theme gele apni ekta system er bodole **duto** system maintain korchen — operational cost ar cognitive load double hoye jay.

Safe decommissioning er 5-step checklist:

1. **Traffic Zero Verification (30-Day Window):** Gateway metrics, DNS logs, ar database `pg_stat_user_tables` check kore confirm korun 30 din dhore legacy endpoints e zero live traffic ar zero write query esheche (monthly billing/tax cron jobs catch korar jonno 30 din critical).
2. **The Controlled Scream Test:** Legacy service ke immediately delete na kore prothome read-only mode e nin ba firewall/security group block korun 7 din er jonno. Jodi kono undocumented BI dashboard, partner FTP script, ba forgotten cron job bhule legacy hit korto, tokhon alert bajbe — ar apni 2 minute e rule un-block kore fix korte parben.
3. **Cold Data Archival & Compliance:** Regulatory retention policy (jemon FinTech e 7 bochor audit trail) onujayi legacy DB er final snapshot encrypt kore immutable object storage e (jemon AWS S3 Glacier Object Lock) archive korun ar checksum store korun.
4. **Delete Migration Scaffolding:** Strangler routing rules, feature flags, Anti-Corruption Layers, shadow diff workers, ar CDC connectors shob delete korun. Scaffolding thakle 6 mash por new engineers confused hoye jabe.
5. **Reclaim Infrastructure & Celebrate:** Legacy instances, RDS clusters, software licenses, ar CI pipelines tear down korun. Real cost savings (e.g., $14,000/month infra reduction) ar deployment frequency improvement leadership er sathe share korun.

## 4. Practical Examples (Code / SQL / Config)

Niche tinta production-grade implementation dewa holo: edge e Nginx diye Strangler Fig + Traffic Shadowing, application layer e TypeScript diye Branch by Abstraction + Dual-Read Parity Engine, ar PostgreSQL 16 e idempotent backfill plus checksum reconciliation.

### Example 1: Strangler Fig Routing & Safe Shadow Mirroring (Nginx)

Ei Nginx config e tinti kaj ek sathe hochhe: migrated route (`/api/v2/pricing/`) direct notun service e jachhe, `/api/v1/catalog/` route e canary percentage rollout hochhe, ar `/api/v1/orders/` legacy te jachhe kintu 10% read traffic asynchronously notun service e mirror hochhe — strict timeout shoho jate shadow failure live user ke affect na kore.

```nginx
# /etc/nginx/conf.d/strangler-facade.conf
upstream legacy_monolith {
    server 10.0.1.10:8080 max_fails=3 fail_timeout=15s;
    keepalive 64;
}

upstream new_catalog_svc {
    server 10.0.2.20:8080 max_fails=3 fail_timeout=15s;
    keepalive 64;
}

upstream new_orders_svc {
    server 10.0.2.30:8080 max_fails=3 fail_timeout=15s;
    keepalive 64;
}

# Deterministic canary split based on X-Tenant-Id (fallback to client IP)
split_clients "${http_x_tenant_id}${remote_addr}catalog_v2" $catalog_upstream {
    25%     new_catalog_svc;
    *       legacy_monolith;
}

# Sample only 10% of eligible requests for shadow mirroring to protect new service capacity
split_clients "${request_id}orders_shadow" $shadow_enabled {
    10%     1;
    *       0;
}

server {
    listen 80;
    server_name api.shop.internal;

    # 1. Fully strangled domain: 100% routed to new Pricing Service
    location /api/v2/pricing/ {
        proxy_pass http://new_catalog_svc;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 2s;
        proxy_read_timeout 5s;
    }

    # 2. Gradual Canary Strangling: 25% new service, 75% legacy monolith
    location /api/v1/catalog/ {
        proxy_pass http://$catalog_upstream;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header X-Migration-Route $catalog_upstream;
        proxy_connect_timeout 2s;
        proxy_read_timeout 5s;
    }

    # 3. Legacy live path + Async Shadow Traffic for Read-Only GET requests
    location /api/v1/orders/ {
        # Mirror runs asynchronously; response is discarded by Nginx
        mirror /_shadow_orders;
        mirror_request_body off;

        proxy_pass http://legacy_monolith;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_connect_timeout 2s;
        proxy_read_timeout 8s;
    }

    # Internal shadow endpoint: strictly GET-only and tight timeout
    location = /_shadow_orders {
        internal;
        if ($request_method != GET) {
            return 204;
        }
        if ($shadow_enabled = 0) {
            return 204;
        }

        proxy_pass http://new_orders_svc$request_uri;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header X-Shadow-Traffic "true";
        proxy_set_header X-Request-Id $request_id;
        # Aggressive timeouts prevent shadow backpressure from tying up Nginx workers
        proxy_connect_timeout 200ms;
        proxy_read_timeout 500ms;
        proxy_ignore_client_abort on;
    }
}
```

**Keno eta production-safe:**
- `if ($request_method != GET)` guarantee kore je mutating `POST`/`PUT`/`DELETE` request kokhono blindly shadow hobe na.
- `mirror_request_body off` ar `proxy_read_timeout 500ms` ensure kore je notun service slow ba down holeo Nginx worker pool starve hobe na.
- `split_clients` tenant ID er upore consistent hash kore, tai ekjon user ek request e new service ar porer request e legacy service dekhe inconsistent UI pabe na.

### Example 2: Branch by Abstraction & Dual-Read Parity Engine (TypeScript)

Monolith er bhitore legacy `PricingCalculator` ke notun remote `PricingService` diye replace korar jonno niche Branch by Abstraction plus Scientist-style parallel run comparator dewa holo. Ete timeout guard, non-blocking shadow execution, field normalization, ar structured mismatch telemetry ache.

```ts
// src/pricing/strangler-pricing-engine.ts
import crypto from "node:crypto";

export interface PriceQuote {
  sku: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  computedAtIso: string; // Non-deterministic field excluded from parity diff
}

export interface PricingEngine {
  getQuote(tenantId: string, sku: string, qty: number): Promise<PriceQuote>;
}

export interface MigrationFlags {
  /** 0 to 100: percentage of tenants served primary traffic from new engine */
  cutoverPercent: number;
  /** 0 to 100: percentage of legacy-served requests mirrored to new engine */
  shadowPercent: number;
  /** Strict ceiling so shadow reads never stall event-loop or tie up sockets */
  shadowTimeoutMs: number;
}

export interface ParityMetrics {
  recordMatch(domain: string, legacyMs: number, candidateMs: number): void;
  recordMismatch(domain: string, context: Record<string, unknown>): void;
  recordShadowError(domain: string, errorMessage: string): void;
}

const HASH_MODULO = 100;

function deterministicBucket(seed: string): number {
  const digest = crypto.createHash("sha256").update(seed).digest();
  // Use first 4 bytes as unsigned 32-bit int for uniform 0..99 distribution
  return digest.readUInt32BE(0) % HASH_MODULO;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Shadow execution exceeded ${timeoutMs}ms timeout`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function stripNonDeterministicFields(quote: PriceQuote): Omit<PriceQuote, "computedAtIso"> {
  const { computedAtIso: _ignored, ...comparable } = quote;
  return comparable;
}

export class StranglerPricingEngine implements PricingEngine {
  constructor(
    private readonly legacyEngine: PricingEngine,
    private readonly candidateEngine: PricingEngine,
    private readonly getFlags: () => MigrationFlags,
    private readonly metrics: ParityMetrics,
  ) {}

  async getQuote(tenantId: string, sku: string, qty: number): Promise<PriceQuote> {
    if (qty <= 0) {
      throw new RangeError(`Quantity must be positive, received: ${qty}`);
    }

    const flags = this.getFlags();
    const tenantBucket = deterministicBucket(`pricing:${tenantId}`);

    // Stage 4/5: Tenant is already cut over to the new implementation
    if (tenantBucket < flags.cutoverPercent) {
      return this.candidateEngine.getQuote(tenantId, sku, qty);
    }

    // Stage 3: Serve from legacy as primary source of truth
    const legacyStart = performance.now();
    const legacyQuote = await this.legacyEngine.getQuote(tenantId, sku, qty);
    const legacyDurationMs = performance.now() - legacyStart;

    const shadowBucket = deterministicBucket(`shadow:${tenantId}:${sku}:${Date.now()}`);
    if (shadowBucket < flags.shadowPercent) {
      // Fire-and-forget shadow comparison: never blocks or rejects the caller
      void this.runShadowComparison(tenantId, sku, qty, legacyQuote, legacyDurationMs, flags.shadowTimeoutMs);
    }

    return legacyQuote;
  }

  private async runShadowComparison(
    tenantId: string,
    sku: string,
    qty: number,
    legacyQuote: PriceQuote,
    legacyDurationMs: number,
    timeoutMs: number,
  ): Promise<void> {
    const candidateStart = performance.now();
    try {
      const candidateQuote = await withTimeout(
        this.candidateEngine.getQuote(tenantId, sku, qty),
        timeoutMs,
      );
      const candidateDurationMs = performance.now() - candidateStart;

      const expected = stripNonDeterministicFields(legacyQuote);
      const actual = stripNonDeterministicFields(candidateQuote);

      if (JSON.stringify(expected) === JSON.stringify(actual)) {
        this.metrics.recordMatch("pricing", legacyDurationMs, candidateDurationMs);
        return;
      }

      this.metrics.recordMismatch("pricing", {
        tenantId,
        sku,
        qty,
        legacy: expected,
        candidate: actual,
        latencyDeltaMs: Math.round(candidateDurationMs - legacyDurationMs),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.metrics.recordShadowError("pricing", message);
    }
  }
}
```

**Code walkthrough:**
- Caller shudhu `PricingEngine` interface jane — legacy na candidate cholche sheta caller-er jana dorkar nei.
- `deterministicBucket` ensure kore kono specific tenant cutover hole shobshomoy candidate engine pabe, flapping hobe na.
- `runShadowComparison` complete async ar `try/catch` wrapped, plus `withTimeout` diye bounded. Candidate crash korleo live user 200 OK pabe exact legacy latency te.
- `stripNonDeterministicFields` `computedAtIso` baad diye compare kore jate false-positive mismatch flood na hoy.

### Example 3: Idempotent Backfill & Checksum Reconciliation (PostgreSQL 16)

CDC pipeline chalu korar por purano data backfill korar shomoy shobcheye boro risk holo stale backfill row dara live CDC update overwrite hoye jawa. Niche PostgreSQL 16 er safe keyset-paginated backfill upsert ar parity checksum query dewa holo.

```sql
-- 1. Idempotent batched backfill upsert (run per batch of 2,000 IDs)
-- Prevents stale backfill rows from overwriting fresher rows written by live CDC.
WITH batch AS (
    SELECT
        o.order_id,
        o.tenant_id,
        o.total_cents,
        o.status,
        o.row_version,
        o.updated_at
    FROM legacy_schema.orders AS o
    WHERE o.order_id > $1           -- Keyset cursor: last processed order_id
      AND o.order_id <= $2          -- Upper bound of current 2,000-row slice
    ORDER BY o.order_id ASC
)
INSERT INTO new_orders.orders (
    order_id,
    tenant_id,
    total_cents,
    status,
    row_version,
    updated_at,
    sync_origin
)
SELECT
    order_id,
    tenant_id,
    total_cents,
    status,
    row_version,
    updated_at,
    'backfill'
FROM batch
ON CONFLICT (order_id) DO UPDATE
SET
    total_cents = EXCLUDED.total_cents,
    status      = EXCLUDED.status,
    row_version = EXCLUDED.row_version,
    updated_at  = EXCLUDED.updated_at,
    sync_origin = 'backfill'
-- CRITICAL GUARD: only update if incoming row is strictly newer than existing row
WHERE new_orders.orders.row_version < EXCLUDED.row_version;

-- 2. Parity Reconciliation Query: detect missing or drifted rows over a 10,000-ID window
-- Run periodically via reconciliation worker to prove >= 99.99% data parity before cutover.
WITH legacy_window AS (
    SELECT
        order_id,
        md5(concat_ws('|', tenant_id, total_cents, status, row_version)) AS row_hash
    FROM legacy_schema.orders
    WHERE order_id BETWEEN $1 AND $2
      -- Exclude rows modified in last 10s to tolerate normal CDC replication lag
      AND updated_at < NOW() - INTERVAL '10 seconds'
),
new_window AS (
    SELECT
        order_id,
        md5(concat_ws('|', tenant_id, total_cents, status, row_version)) AS row_hash
    FROM new_orders.orders
    WHERE order_id BETWEEN $1 AND $2
)
SELECT
    COALESCE(l.order_id, n.order_id) AS drifted_order_id,
    CASE
        WHEN n.order_id IS NULL THEN 'MISSING_IN_NEW'
        WHEN l.order_id IS NULL THEN 'ORPHAN_IN_NEW'
        ELSE 'HASH_MISMATCH'
    END AS drift_type
FROM legacy_window AS l
FULL OUTER JOIN new_window AS n
    ON l.order_id = n.order_id
WHERE l.row_hash IS DISTINCT FROM n.row_hash
LIMIT 500;
```

**SQL explanation:**
- `WHERE new_orders.orders.row_version < EXCLUDED.row_version` holo monotonic version guard — jodi CDC already version `5` likhe thake ar backfill batch version `4` niye ashe, Postgres quietly update skip korbe.
- Reconciliation query te `updated_at < NOW() - INTERVAL '10 seconds'` grace window dewa hoyeche jate normal 50–200ms CDC replication lag ke false-positive drift hishebe report na kore.
- Drift pawa gele (`MISSING_IN_NEW` ba `HASH_MISMATCH`), repair worker exact oi `drifted_order_id` gulo re-sync kore alert clear kore.

## 5. System Designer's Trade-offs

Modernization strategy choose korar shomoy system er scale, business risk, team topology, ar budget dekhe trade-off evaluate korte hoy.

| Approach | Risk Profile | Time to First Production Value | Infrastructure Overhead | Best Fit | Rollback Speed |
|---|---|---|---|---|---|
| **Big-Bang Rewrite** | Very High (all-or-nothing cutover) | 12–24+ months | Low during dev, extreme at cutover | Tiny disposable apps (< 20k LOC, non-critical) | Hours to days (often impossible after data divergence) |
| **Strangler Fig (Edge Routing)** | Low (route-by-route blast radius) | 4–8 weeks | Medium (gateway, ACL, CDC sync) | Monolith to microservices, language/stack migration | Seconds (flip gateway routing rule) |
| **Branch by Abstraction** | Very Low (in-process, incremental PRs) | 1–3 weeks | Low (feature flags, telemetry) | Swapping internal libraries, ORMs, payment SDKs, DB engines | Seconds (toggle runtime feature flag) |
| **Parallel Run + Shadow Traffic** | Very Low (dark validation before cutover) | 2–6 weeks | High (2x compute during validation + diff pipeline) | High-stakes domains (pricing, billing, search, risk scoring) | Instant (zero live impact while shadowing) |
| **Lift-and-Shift (Rehost)** | Low-Medium (infra change, same code) | 2–12 weeks | Low (cloud migration tooling) | Urgent datacenter exit or EOL OS/hardware deadline | Minutes to hours (DNS / load balancer revert) |

### When to Use Strangler Fig & Incremental Modernization
- Legacy system active revenue generate korche (e.g., > $50k/day) ar 1 ghontar downtime o unacceptable.
- Codebase 100k+ lines boro, domain rules partially undocumented, ar product team ke migration chala kalin-o weekly feature ship korte hobe.
- Apni completely notun tech stack e shift korchen (e.g., legacy PHP/Java EE monolith theke Go/TypeScript services) ar gradually database decouple korte chan.

### When NOT to Use Strangler Fig
- Legacy application khub choto (< 15k LOC), low-traffic internal admin tool, ar 2–3 week e clean rewrite kore weekend maintenance window te replace kora possible.
- Vendor-locked COTS (Commercial Off-The-Shelf) monolith jar samne clean API seam ba database access nei — okhane edge proxy diye strangle kora almost impossible.
- Organization e zero automated testing, zero observability ([Observability Fundamentals](/track-13-observability/01-observability-fundamentals)), ar zero CI/CD automation ache. Prothome observability ar deployment pipeline build na kore strangle korle blind flight e porben.

### Pros
- **Continuous Value Delivery:** Prothom 6 week er moddhei prothom migrated domain production e faster latency ar faster deploy velocity dey.
- **Bounded Blast Radius:** Ekta slice e bug thakle shudhu oi endpoint ba 5% canary cohort affected hoy — pura platform crash kore na.
- **Instant Reversibility:** Gateway route ba feature flag flip kore 30 second er moddhe legacy path e back kora jay.
- **Organizational Learning:** Team choto slice diye shuru kore tooling, observability, ar domain boundaries shikkhe ney core critical module e hat dewar agei.

### Cons
- **Temporary Dual-System Tax:** Migration chola kalin apnake legacy + new duto system, ACL translation code, ar CDC sync pipelines maintain korte hoy — infra cost temporarily 20%–40% bere jete pare.
- **Distributed Complexity:** Purano local ACID transaction er jaygay eventual consistency ar Saga patterns ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)) handle korte hoy.
- **Longer Calendar Tail:** Complete decommissioning korte 12–36 mash lagte pare; leadership discipline na thakle migration 80% e atke jete pare.

### Alternatives
- **Modular Monolith Refactoring:** Jodi apnar problem network scaling na hoye shudhu spaghetti code hoy, tahole microservices e na giye monolith er bhitorei strict module boundaries ([Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)) enforce korun Branch by Abstraction diye — latency ar infra tax duitai kombe.
- **UI-First Modernization (Backend-for-Frontend / BFF):** Jodi legacy backend stable thake kintu frontend outdated hoy, tahole legacy API er upore ekta clean BFF layer bosiye age modern UI ship korun, tarpor backend strangle korun.
- **Buy / SaaS Replacement:** Non-differentiating domain (auth, billing, email, search) rewrite ba strangle korar cheye direct managed SaaS e delegate kora onek beshi cost-effective.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real production migration e shobcheye beshi incident toiri hoy 5 ta recurring failure mode theke.

### Pitfall 1: Shadow Traffic Causing Real Side Effects (Double-Charging / Duplicate Emails)
- **Symptom:** Shadow traffic on korar 10 minute por customer support e complaint asha shuru holo — customer der credit card duibar charge hoyeche ba eki order confirmation email duibar geche.
- **Root Cause:** Shadowed request notun service e giye real external payment gateway, email provider, ba outbound webhook call koreche. Shadow mode e downstream side-effects stub out kora hoyni, othoba `POST` endpoint accidentally mirror hoyeche.
- **Fix:** Gateway level e strict `GET`-only mirror policy enforce korun. Write-path shadow testing er jonno every request e signed `X-Shadow-Traffic: true` header propagate korun ar notun service er outbound adapters (payment, email, Kafka producers) e mandatory guard boshan jate shadow flag thakle real side-effect invoke na hoye Null Sink e log hoy.

### Pitfall 2: Application-Level Dual-Write Drift & Split-Brain
- **Symptom:** Cutover er por 0.4% order e wrong balance ba missing line item dekha jachhe; audit reconciliation fail korche.
- **Root Cause:** Engineer-ra CDC er bodole application code theke legacy DB ar new DB duitatei parallel `INSERT`/`UPDATE` chaliche. Network timeout, pod OOM kill, ba concurrent race condition er karone ek DB te commit hoyeche ar onno DB te fail ba out-of-order apply hoyeche.
- **Fix:** Never rely on uncoordinated dual-writes as a migration backbone. Single Source of Truth enforce korun ar WAL/binlog-based CDC ([Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)) diye asynchronous replication chalan. Concurrent backfill race thekate monotonic `row_version` guard ar continuous checksum reconciliation job chalun.

### Pitfall 3: The "Infinite Strangler" (Stuck at 85% Forever)
- **Symptom:** 2 bochor por 85% feature notun microservices e chole geche, kintu baki 15% weird legacy admin ar quarterly billing report keu hat dey na. Ekhon company ke duto tech stack, duto database, ar duto on-call rotation maintain korte hochhe — migration er ROI negative hoye geche.
- **Root Cause:** Easy domain gulo migrate korar por product leadership team ke notun feature e shift kore diyeche; decommissioning ke kono OKR ba Definition of Done e rakha hoyni.
- **Fix:** Migration roadmap e day 1 theke **decommissioning milestone** budget korun. Hard calendar sunset date announce korun, legacy infra cost ke visible monthly dashboard e rakhen, ar last 15% tail features er jonno pragmatic choice nin — low-usage feature deprecate korun ba simple script e replace korun jate purano monolith shutdown kora jay.

### Pitfall 4: Shared Database Anti-Pattern (Distributed Monolith)
- **Symptom:** Notun service deploy korar por legacy monolith e lock contention ar deadlocks bere geche; legacy schema e ekta column rename korle 3 ta notun microservice crash kore.
- **Root Cause:** Strangler Fig diye code alada service e ber kora hoyeche, kintu notun service gulo ekhono direct legacy database er table e SQL `SELECT`/`JOIN` marachhe. Code decoupled hoyeche, kintu data tightly coupled roye geche.
- **Fix:** Strict **Database-per-Service** ownership enforce korun. Temporary phase e legacy DB er data lagle direct table query er bodole legacy service er internal API call korun ba CDC diye notun service er nijer local read-optimized replica populate korun. Separate DB user credentials diye legacy table access physically revoke korun.

### Pitfall 5: Premature Decommissioning Breaking Hidden Consumers
- **Symptom:** Legacy service shutdown korar 24 din por finance team panic korlo — month-end regulatory tax export fail koreche, ba ekta partner webhook silent failure e poreche.
- **Root Cause:** Shudhu 48 ghontar HTTP traffic dekhe legacy server delete kora hoyeche; monthly cron jobs, direct read-replica BI queries, ar rare partner integrations notice kora hoyni.
- **Fix:** Decommission korar age minimum 30 din (full monthly business cycle) zero-traffic verify korun ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)). Direct delete na kore prothome 7–14 din er **Scream Test** (security group block / read-only freeze) chalan, final encrypted snapshot cold storage e archive korun, tarpor infrastructure terminate korun.

### 1-Minute Cheat Sheet

- **Never do a Big-Bang Rewrite** on a revenue-generating system over 50k LOC — undocumented edge cases, moving targets, and zero intermediate ROI doom most rewrites.
- **Strangler Fig = Outside-In:** Place a routing facade (Nginx, Envoy, API Gateway) in front of the monolith and migrate traffic domain-by-domain with instant rollback.
- **Branch by Abstraction = Inside-Out:** Wrap an internal legacy module behind an interface, build the new implementation behind runtime feature flags, toggle traffic, then delete the old code — zero long-lived Git branches.
- **Anti-Corruption Layer (ACL) is Mandatory:** Translate legacy schemas, status codes, and quirks at the boundary so your new domain model stays clean.
- **Shadow Traffic Rules:** Mirror `GET`/read-only traffic first with aggressive timeouts (`<= 500ms`) and async diffing; never blindly mirror mutating writes without a side-effect-free shadow mode.
- **Data Migration = CDC + Keyset Backfill + Reconciliation:** Avoid naive app-level dual-writes; keep one Source of Truth at a time, guard upserts with monotonic `row_version`, and prove `>= 99.99%` hash parity before flipping writes.
- **Cutover with Rollback Insurance:** Either take a 2–10 second write freeze while CDC lag drains to `0`, or run loop-guarded reverse CDC (`New -> Legacy`) for 14 days post-cutover so instant rollback stays possible.
- **Prevent the Shared-DB Distributed Monolith:** New services must own their schema; stop cross-service SQL joins via APIs or CDC read projections.
- **Decommissioning Is Part of Done:** Verify 30 days of zero traffic (catching monthly jobs), run a reversible 7-day Scream Test, archive compliance snapshots to immutable cold storage, then delete all flags, ACLs, and legacy infra.
- **Track Migration Exit Metrics:** Gate every rollout stage on functional parity (`>= 99.99%`), p99 latency delta, CDC replication lag (`< 50ms`), and error budget burn.
