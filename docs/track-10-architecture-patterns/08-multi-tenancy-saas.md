---
title: "Multi-Tenancy & SaaS Architecture"
description: "Design isolated, cost-efficient multi-tenant SaaS systems covering silo/pool/bridge models, RLS, noisy neighbors, tenant routing, metering, and migration."
---

# Multi-Tenancy & SaaS Architecture

> Ekta single SaaS platform diye jokhon 5,000 ta company serve korte hoy, tokhon data leak thakano, noisy neighbor control kora, ar enterprise customer ke zero-downtime e dedicated shard e move korar architecture ei module e detail e shikhben.

**Prerequisites:** [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Rate Limiting](/track-03-api-design/06-rate-limiting) · [JWT & Session Management](/track-12-security/04-jwt-and-session-management) · [Authorization Models](/track-12-security/05-authorization-models)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta B2B SaaS project management platform banachhen. Shurute 3 ta customer (tenant) achhe: Startup A, Startup B, ar Bank C. Prottek customer er jonno alada VM, Load Balancer, ar PostgreSQL RDS instance deploy korle 3 ta customer e cholbe. Kintu 12 mash pore jokhon 4,000 ta paying customer ar 25,000 ta free workspace hobe, tokhon single-tenant approach bhenge porbe:

1. **Cost Explosion:** Prottek tenant e ekta small RDS (\$30/month) ar compute container (\$20/month) rakhle 29,000 tenant er bill hobe \$1.45M/month — jekhane 95% workspace beshirbhag shomoy idle thake.
2. **Operational Nightmare:** Ekta schema migration ba security patch 29,000 ta isolated stack e rollout korte days lagbe, ar partial failure e version drift toiri hobe.
3. **Cross-Tenant Blast Radius (Ulto Dike):** Shob tenant ke blind-ly shared tables e rakhle ekta missing `WHERE tenant_id = $1` clause e Bank C er confidential data Startup A er screen e leak hobe. Ar ekjon tenant 10M-row CSV export chalale shared DB CPU 100% e uthe baki shob customer er p99 latency 40ms theke 6,500ms e jump korbe.

**Apartment Building vs Independent House Analogy:**
Single-tenant mane prottek family er jonno alada bari ar alada electric transformer — zero neighbor noise, kintu bhishon expensive. Multi-tenant SaaS holo modern apartment building: foundation, lift, ar plumbing shobai share kore (cost 10x–50x kome), kintu prottek flat er alada lock (isolation), alada electric meter (billing metering), ar circuit breaker (per-tenant rate limit) thake jate ek flat er short-circuit e puro building dark na hoy.

**Real-world e kothay dekha jay:**
- **Stripe & Shopify:** Shared stateless compute er niche sharded database cells, strict per-merchant quotas, ar async usage metering.
- **Slack & Salesforce:** Majority workspace shared multi-tenant cells e chole; regulated enterprise customer ra dedicated silos ba Bring-Your-Own-Key (BYOK) encryption pay.
- **Snowflake & Datadog:** Shared multi-tenant Control Plane (auth, metadata, billing) ar tenant-isolated, metered Data Plane.

Multi-tenancy shudhu ekta `tenant_id` column noy — eta identity, routing, compute, storage, caching, queues, observability, ar billing prottek layer er architectural contract.

## 2. Architecture & Visual Diagram

Production B2B SaaS sadharonoto **Control Plane** ar **Data Plane** e split thake, ar tier onujayi **Hybrid Multi-Tenancy** (SMB der jonno Pool, Enterprise der jonno Silo) support kore.

```mermaid
flowchart TB
    Client["Client Apps (Web, Mobile, API)"] --> Edge["API Gateway & Auth Edge (JWT + Subdomain)"]

    subgraph ControlPlane["Control Plane (Shared Management Tier)"]
        TenantDir["Tenant Directory & Routing Registry"]
        Provisioner["Provisioning & Live Migration Worker"]
        MeterAgg["Usage Metering & Billing Pipeline"]
    end

    Edge -->|"Resolve tenant_id -> tier & shard"| TenantDir
    Edge -->|"Per-tenant token bucket"| RedisRL["Redis Cluster (Rate Limits & Route Cache)"]

    Edge -->|"Pool Tier"| PoolApp["Shared App Cluster (Stateless)"]
    Edge -->|"Silo Tier"| SiloApp["Enterprise Dedicated App Pool"]

    PoolApp --> PgBouncer["PgBouncer (Transaction Pooling)"]
    PgBouncer --> PoolDB["Shared PostgreSQL Cluster (RLS Enforced)"]
    SiloApp --> SiloDB["Dedicated PostgreSQL Instance (Silo)"]

    PoolApp -->|"Idempotent usage events"| Kafka["Event Bus (Partitioned by tenant_id)"]
    SiloApp -->|"Idempotent usage events"| Kafka
    Kafka --> MeterAgg
    Provisioner -->|"Provision / Migrate"| PoolDB
    Provisioner -->|"Provision / Migrate"| SiloDB
```

**Diagram Walkthrough:**
1. **Ingress & Identity Binding:** `API Gateway & Auth Edge` verified JWT claim (`tid`), API key prefix, ba custom domain (`acme.app.com`) theke `tenant_id` derive kore — client-supplied `X-Tenant-ID` header kokhonoi trust kore na.
2. **Routing & Guardrails:** Cached `Tenant Directory` (Redis-backed) theke tenant er tier, shard, ar migration status resolve hoy, ar `Redis Cluster` e per-tenant rate limit check hoy.
3. **Hybrid Data Plane:** Standard tenants `Shared App Cluster` -> `PgBouncer` -> `Shared PostgreSQL Cluster` (RLS enforced) diye serve hoy; Enterprise tenants dedicated compute ar `Dedicated PostgreSQL Instance` e route hoy.
4. **Async Billing Metering:** Compute tier billing table lock kore na; idempotent usage events `Event Bus` (Kafka) e push kore, jekhan theke `Usage Metering & Billing Pipeline` offline aggregate kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Silo vs Pool vs Bridge Models

Multi-tenancy te resource sharing er 3 ta primary model achhe, ja compute ar storage layer e alada bhabe mix kora jay:

1. **Silo Model (Dedicated Compute + Dedicated Storage):**
   - Prottek tenant er dedicated pods, dedicated DB instance, ar dedicated encryption key thake.
   - Provisioning automated IaC (Terraform/Crossplane) diye hoy (5–15 min onboarding). Zero cross-tenant noisy neighbor ar easy compliance (HIPAA, FedRAMP), kintu cost linear (`O(N)`) ar 1,000+ instances e schema rollout operational bottleneck hoye daray.
2. **Pool Model (Shared Compute + Shared Storage):**
   - Shob tenant shared app cluster ar shared tables share kore (`tenant_id` discriminator column diye).
   - Onboarding instant (under 50ms — ekta `INSERT`), idle tenant incremental cost practically \$0. Freemium/PLG SaaS er default choice, kintu strict software isolation (RLS, scoped cache, fair queues) mandatory.
3. **Bridge Model (Shared Compute + Isolated Storage):**
   - Stateless app tier shared (Pool), kintu database layer Schema-per-Tenant ba DB-per-Tenant diye isolated.
   - Mature B2B SaaS ek step agiye **Hybrid Tiered Cells** use kore: 95% tenants N ta shared Pool cells e thake, ar top 5% enterprise tenants dedicated Silo DB te thake.

### 3.2 Tenant Isolation in the Database

1. **Row-Level Security (RLS) in Shared Tables (Pool):**
   - Shob table e `tenant_id UUID NOT NULL` thake, ar primary key + secondary index e `tenant_id` leading column hoy (`(tenant_id, id)`).
   - App-level `WHERE` clause er upor depend na kore PostgreSQL native **RLS Policy** enable kora hoy. Prottek transaction e `SET LOCAL app.current_tenant_id = '<uuid>'` chalale query planner automatic `SELECT`, `INSERT`, `UPDATE`, ar `DELETE` AST te predicate inject kore.
   - **Critical Invariant:** Oboshshoi `SET LOCAL` (transaction-scoped) use korte hobe, session-scoped `SET` noy — nahole PgBouncer transaction pooling e ager tenant er context porer tenant e leak korbe ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
   - Single Postgres cluster e 100,000+ tenants handle kora jay; write IOPS saturate hole `tenant_id` hash partitioning ba sharding e jete hoy ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).

2. **Schema-per-Tenant (Bridge):**
   - Ekta Postgres cluster e prottek tenant er alada schema (`tenant_acme.orders`), ar transaction e `SET LOCAL search_path TO tenant_acme` set hoy.
   - Per-tenant `pg_dump -n tenant_acme` ar offboarding (`DROP SCHEMA CASCADE`) shohoj.
   - **Catalog Bloat Limit:** Prottek schema te 50 table + 150 index thakle 2,000 tenant mane `pg_class` e 400,000 objects. Er fole per-connection `relcache` RAM 50–200MB bloat hoy, planner slow hoy, ar serial DDL migrations 20–40 min ney. **Rule:** PostgreSQL e Schema-per-Tenant 500 tenants er niche rakhun.

3. **Database-per-Tenant (Silo / Bridge):**
   - Prottek tenant er alada DB instance. Native PITR ([Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)), regional data residency (EU Frankfurt vs US Virginia), ar per-tenant KMS keys ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)) shohoj.
   - **Pooling Challenge:** 1,000 DB te static connection pools memory exhaust kore; dynamic pooler (PgBouncer/Odyssey with lazy eviction) ar bounded LRU pool cache dorkar.

### 3.3 Taming Noisy Neighbors Across All Layers

Ekjon noisy neighbor puro shared platform degrade korte pare. Guardrails 5 ta layer e boshaite hoy:

1. **Edge / API Layer:** Per-tenant Token Bucket (RPS + burst) er sathe **in-flight concurrency cap** (e.g. Free 50, Pro 500 concurrent requests) enforce korun ([Rate Limiting](/track-03-api-design/06-rate-limiting)). 10 RPS slow requests (5s each) token bucket pass korleo 50 worker threads lock kore rakhe.
2. **Database Layer:** Tier-based `SET LOCAL statement_timeout` (Free 3s, Enterprise 30s) set korun; app-side semaphore diye ekta tenant ke total DB pool er max 20% e cap korun; heavy exports read replica te route korun.
3. **Cache Layer:** Mandatory `t:<tenant_id>:<resource>` Redis key prefix enforce korun. Cache thrashing thakate large tenants ke dedicated logical Redis shard ba short TTL + max item size din ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).
4. **Async Queues & Workers:** Single FIFO queue te Tenant A er 500k bulk jobs Tenant B er password-reset 2 ghonta block kore (Head-of-Line Blocking).
   - **Weighted Fair Queuing (WFQ):** Tenant-scoped virtual queues theke worker tier-weighted round-robin e pull kore (Enterprise 10, Pro 3, Free 1 job per cycle).
   - **Shuffle Sharding:** 16 ta worker nodes theke prottek tenant ke deterministic hash diye 2 ta node assign kora hoy (`C(16, 2) = 120` pairs). Tenant A overload korleo tar 2 ta node impact hoy; baki 119 ta combination er majority tenant er at least 1 ta healthy node thake — blast radius 100% theke 1.6% e neme ashe.
5. **Compute Load Shedding:** CPU > 85% hole tier priority onujayi [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) apply korun — Free batch jobs age shed hobe, Enterprise real-time traffic sheshe.

### 3.4 Tenant-Aware Routing & Context Propagation

1. **Verified Extraction:** Gateway JWT signature (`tid` claim) ba hashed API key (`sk_live_<prefix>_<secret>`) verify kore `tenant_id` ber kore. Custom domain (`billing.acme.com`) thakle verify kore je domain-mapped tenant ar JWT `tid` identical (prevents cross-tenant token replay). Inbound public `X-Tenant-ID` headers gateway te **unconditionally strip** korte hobe ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).
2. **Cached Routing Directory:** Control Plane `tenant_routing` table stores `tenant_id`, `tier`, `isolation_mode`, `shard_id`, `status` (`active` | `migrating_cutover` | `suspended`), ar `routing_version`. App nodes 15–30s in-process LRU + Redis L2 cache use kore, ar routing update hole Pub/Sub/Kafka invalidation event 1 second er moddhe stale cache clear kore.
3. **Process Propagation:** Node.js `AsyncLocalStorage` ba Go `context.Context` e `TenantContext` carry hoy jate DB wrapper, Redis helper, Kafka producer, structured logs, ar OpenTelemetry spans automatic `tenant_id` pay.

### 3.5 Per-Tenant Limits, Quotas & Billing Metering

- **Quotas (Entitlements):** Ephemeral rate limits (Redis) vs stateful resource quotas (seats, storage GB, monthly API calls). Soft limit (80%) alert pathay; Hard limit (100% + grace buffer) `429`/`402` return kore — Enterprise tier e hard block er bodole overage billing prefer kora hoy.
- **Usage-Based Billing Metering:** Hot request path e kokhonoi synchronous `UPDATE tenant_usage SET calls = calls + 1` chalaben na — hot-row lock contention p99 latency 10x kore debe.
  1. Prottek billable action e deterministic `idempotency_key` (`evt:<tenant_id>:<request_id>:<metric>`) attach korun ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
  2. Non-blocking buffer diye Kafka topic `billing.usage.events` e publish korun (partition key = `tenant_id`).
  3. Stream aggregator (Flink/ClickHouse) `idempotency_key` diye deduplicate kore (zero double-billing on retries) ar hourly windows e rollup kore Stripe Metering ba internal ledger e sync kore.

### 3.6 Live Tenant Data Migration (Pool to Silo / Rebalancing)

Growing customer (50GB data, 5,000 RPS) ba EU residency requirement ashle shared Pool DB theke dedicated Silo DB te **zero-downtime** e move korte hoy:

```mermaid
stateDiagram-v2
    [*] --> ActiveOnSource
    ActiveOnSource --> DualWriteShadow: Enable CDC stream to target shard
    DualWriteShadow --> Backfilling: Throttled batched historical copy
    Backfilling --> Verifying: Row-count and checksum parity check
    Verifying --> CutoverLock: Pause writes (200ms-2s fence) and drain lag
    CutoverLock --> ActiveOnTarget: Atomic Control Plane routing flip
    ActiveOnTarget --> SourceCleanup: Retain 7d rollback window then purge
    SourceCleanup --> [*]
```

1. **CDC Stream Setup:** Target Silo DB provision kore source DB theke tenant-filtered [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) (Debezium/logical replication) target e stream kora hoy.
2. **Throttled Backfill:** Snapshot LSN theke `WHERE tenant_id = $1 AND id > $last_id LIMIT 2000` chunk e copy kora hoy (50ms throttle sleep jate baki tenants er IOPS hit na hoy). Target writes idempotent (`ON CONFLICT DO NOTHING` / version check).
3. **Parity Verification:** Shadow verifier source ar target er row counts ar `SUM(hashtext(row::text))` checksum 100% match confirm kore.
4. **Atomic Write-Fence Cutover:** Control Plane status `migrating_cutover` set kore. Router writes ke 200ms–1.5s queue/pause kore, in-flight txns drain hoy, CDC lag = 0 confirm hoy, ar Control Plane atomically `shard_id` + `routing_version` flip kore cache invalidate kore. Queued writes new Silo DB te execute hoy.
5. **Delayed Cleanup:** Source data 7 din read-only rollback safety hishebe rekhe throttled batched `DELETE` diye clean kora hoy jate autovacuum choke na kore.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Row-Level Security (RLS) with Fail-Closed Policies

Ei SQL schema Pool model e strict DB-enforced isolation set kore jate missing `WHERE` clause eo zero data leak hoy.

```sql
-- 1. Non-superuser runtime role (superusers and unforced table owners bypass RLS)
CREATE ROLE saas_app_user NOINHERIT LOGIN PASSWORD 'replace_via_secret_manager';

-- 2. Tenants registry table
CREATE TABLE tenants (
    tenant_id   UUID PRIMARY KEY,
    slug        TEXT UNIQUE NOT NULL,
    tier        TEXT NOT NULL CHECK (tier IN ('free', 'pro', 'enterprise')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Multi-tenant table with tenant_id leading primary key and every index
CREATE TABLE invoices (
    tenant_id    UUID NOT NULL REFERENCES tenants(tenant_id),
    invoice_id   UUID NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
    status       TEXT NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, invoice_id)
);

CREATE INDEX idx_invoices_tenant_created
    ON invoices (tenant_id, created_at DESC);

-- 4. Enable AND FORCE RLS so even table owners cannot silently bypass isolation
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;

-- 5. Fail-closed policy: unset app.current_tenant_id evaluates to NULL -> 0 rows
CREATE POLICY invoices_tenant_isolation ON invoices
    AS RESTRICTIVE
    FOR ALL
    TO saas_app_user
    USING (
        tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    )
    WITH CHECK (
        tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON invoices TO saas_app_user;
```

**Keno eta production-safe:**
- `current_setting('app.current_tenant_id', true)` unset thakle `NULL` dey, ar `tenant_id = NULL` always `FALSE` (**fail-closed**).
- `WITH CHECK` ensure kore Tenant A er session diye Tenant B er `tenant_id` insert/update korte chaile DB immediately abort korbe.
- Composite index `(tenant_id, created_at DESC)` B-tree te ekta tenant er rows physically co-locate kore ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).

### 4.2 TypeScript (Node.js 20+): PgBouncer-Safe RLS Wrapper, Rate Limit & Metering

Ei module `AsyncLocalStorage` diye tenant context propagate kore, transaction-scoped `SET LOCAL` chalay, Redis Lua rate limit enforce kore, ar idempotent billing event emit kore.

```ts
import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";
import type { Redis } from "ioredis";

export type TenantTier = "free" | "pro" | "enterprise";

export interface TenantContext {
  readonly tenantId: string;
  readonly tier: TenantTier;
  readonly requestId: string;
}

const STATEMENT_TIMEOUT_MS: Record<TenantTier, number> = {
  free: 3_000,
  pro: 10_000,
  enterprise: 30_000,
};

const RPM_LIMIT: Record<TenantTier, number> = {
  free: 120,
  pro: 2_000,
  enterprise: 20_000,
};

export const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function requireTenantContext(): TenantContext {
  const ctx = tenantStorage.getStore();
  if (!ctx?.tenantId) {
    throw new Error("Missing verified TenantContext in AsyncLocalStorage");
  }
  return ctx;
}

/** PgBouncer-safe transaction wrapper using SET LOCAL (is_local = true). */
export async function withTenantTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const { tenantId, tier } = requireTenantContext();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    // Parameterized set_config with is_local=true resets automatically on COMMIT/ROLLBACK
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [
      tenantId,
    ]);
    await client.query("SELECT set_config('statement_timeout', $1, true)", [
      `${STATEMENT_TIMEOUT_MS[tier]}ms`,
    ]);

    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2])) end
if current > tonumber(ARGV[1]) then return {0, current, redis.call("TTL", KEYS[1])} end
return {1, current, redis.call("TTL", KEYS[1])}
`;

export async function enforceTenantRateLimit(redis: Redis): Promise<{
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}> {
  const { tenantId, tier } = requireTenantContext();
  const limit = RPM_LIMIT[tier];
  const bucket = Math.floor(Date.now() / 60_000);
  const key = `t:${tenantId}:rl:api:${bucket}`;

  const [ok, count, ttl] = (await redis.eval(
    RATE_LIMIT_LUA,
    1,
    key,
    limit,
    65,
  )) as [number, number, number];

  return {
    allowed: ok === 1,
    remaining: Math.max(0, limit - count),
    retryAfterSec: ok === 1 ? 0 : Math.max(1, ttl),
  };
}

export interface UsageEvent {
  readonly idempotencyKey: string;
  readonly tenantId: string;
  readonly metric: "api_request" | "pdf_export" | "ai_tokens";
  readonly quantity: number;
  readonly occurredAtIso: string;
}

/** Emits an idempotent billing event to an async Kafka buffer off the hot DB path. */
export function recordBillableUsage(
  enqueue: (partitionKey: string, event: UsageEvent) => void,
  metric: UsageEvent["metric"],
  quantity: number,
): void {
  if (quantity <= 0) return;
  const { tenantId, requestId } = requireTenantContext();
  enqueue(tenantId, {
    idempotencyKey: `evt:${tenantId}:${requestId}:${metric}`,
    tenantId,
    metric,
    quantity,
    occurredAtIso: new Date().toISOString(),
  });
}
```

**Keno ei design effective:**
- `set_config(..., true)` parameterized ar transaction-local, tai PgBouncer transaction pooling e 0% context leak.
- Tier-based `statement_timeout` noisy neighbor er slow queries DB level ei terminate kore.
- Deterministic `idempotencyKey` downstream stream aggregator ke retry deduplicate korte dey, fole double-charge hoy na.

### 4.3 Go 1.22+: Hybrid Shard Router with Migration Cutover Fencing

Ei Go router Hybrid Pool/Silo shards resolve kore ebong live migration cutover er shomoy writes ke safely max 2s fence kore zero-downtime flip guarantee kore.

```go
package tenantrouter

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"
)

type TenantStatus string

const (
	StatusActive           TenantStatus = "active"
	StatusMigratingCutover TenantStatus = "migrating_cutover"
	StatusSuspended        TenantStatus = "suspended"
)

const (
	defaultCacheTTL    = 15 * time.Second
	maxCutoverWait     = 2 * time.Second
	cutoverPollBackoff = 50 * time.Millisecond
)

var (
	ErrTenantSuspended = errors.New("tenant account suspended")
	ErrShardNotFound   = errors.New("target shard pool not configured")
	ErrCutoverTimeout  = errors.New("migration cutover wait budget exceeded")
)

type TenantRoute struct {
	TenantID       string
	ShardID        string // e.g. "pool-us-east-02" or "silo-bankc-01"
	Status         TenantStatus
	RoutingVersion int64
	CachedAt       time.Time
}

type DirectoryClient interface {
	FetchRoute(ctx context.Context, tenantID string) (TenantRoute, error)
}

type ShardRouter struct {
	mu        sync.RWMutex
	pools     map[string]*sql.DB
	cache     map[string]TenantRoute
	directory DirectoryClient
}

func NewShardRouter(pools map[string]*sql.DB, dir DirectoryClient) *ShardRouter {
	return &ShardRouter{
		pools:     pools,
		cache:     make(map[string]TenantRoute),
		directory: dir,
	}
}

func (r *ShardRouter) InvalidateTenant(tenantID string) {
	r.mu.Lock()
	delete(r.cache, tenantID)
	r.mu.Unlock()
}

// ResolveDB selects the tenant's Pool or Silo *sql.DB. During a brief migration
// cutover fence, write calls pause up to maxCutoverWait for the shard flip.
func (r *ShardRouter) ResolveDB(
	ctx context.Context,
	tenantID string,
	isWrite bool,
) (*sql.DB, TenantRoute, error) {
	deadline := time.Now().Add(maxCutoverWait)

	for {
		route, err := r.getRoute(ctx, tenantID)
		if err != nil {
			return nil, TenantRoute{}, fmt.Errorf("fetch route %s: %w", tenantID, err)
		}
		if route.Status == StatusSuspended {
			return nil, route, ErrTenantSuspended
		}

		if isWrite && route.Status == StatusMigratingCutover {
			if time.Now().After(deadline) {
				return nil, route, ErrCutoverTimeout
			}
			select {
			case <-ctx.Done():
				return nil, route, ctx.Err()
			case <-time.After(cutoverPollBackoff):
				r.InvalidateTenant(tenantID)
				continue
			}
		}

		r.mu.RLock()
		db, ok := r.pools[route.ShardID]
		r.mu.RUnlock()
		if !ok {
			return nil, route, fmt.Errorf("%w: %s", ErrShardNotFound, route.ShardID)
		}
		return db, route, nil
	}
}

func (r *ShardRouter) getRoute(ctx context.Context, tenantID string) (TenantRoute, error) {
	r.mu.RLock()
	cached, ok := r.cache[tenantID]
	r.mu.RUnlock()
	if ok && time.Since(cached.CachedAt) < defaultCacheTTL {
		return cached, nil
	}

	route, err := r.directory.FetchRoute(ctx, tenantID)
	if err != nil {
		return TenantRoute{}, err
	}
	route.CachedAt = time.Now()

	r.mu.Lock()
	r.cache[tenantID] = route
	r.mu.Unlock()
	return route, nil
}
```

**Kivabe zero-downtime migration kaj kore:**
- Normal requests sub-microsecond in-memory cache hit diye direct Pool shard ba Enterprise Silo DB te jay.
- Cutover window e `migrating_cutover` status dekhle writes 50ms backoff e bounded 2s loop e wait kore; 500ms porei new `ShardID` flip hoye gele queued write automatic target Silo DB te succeed hoy — zero client errors.

## 5. System Designer's Trade-offs

| Dimension | Pool (Shared DB + RLS) | Bridge (Schema-per-Tenant) | Silo (DB-per-Tenant) | Hybrid Tiered Cells (Pool + Silo) |
|---|---|---|---|---|
| **Infra Cost (5,000 tenants)** | Lowest (1x baseline) | Low-Medium (1.5x–2.5x RAM) | Highest (15x–50x idle tax) | Optimized (1.2x–3x; ACV-aligned) |
| **Data Isolation** | Logical (RLS + Guardrails) | Logical Namespace (Schema) | Physical Instance | Tier-matched (Logical + Physical) |
| **Noisy Neighbor Blast Radius** | High without strict quotas | Medium-High (shared IOPS/WAL) | Zero (dedicated resources) | Capped per cell; Zero for Silo |
| **Schema Migrations** | Instant (1 cluster DDL) | Slow/fragile above 500 schemas | Fleet orchestrator needed | Moderate (N cells + silos) |
| **Per-Tenant PITR Backup** | Hard (logical export/replay) | Easy (`pg_dump -n schema`) | Native instance PITR | Native (Silo); logical (Pool) |
| **Onboarding Latency** | Under 50ms | 500ms–3s (schema DDL) | 5–15 min (IaC spin-up) | Under 50ms (Pool); async Silo upgrade |
| **Max Tenants per Cluster** | 50,000–100,000+ | 500–1,000 (catalog limit) | 1 per instance | Unbounded via horizontal cells |

### When to use
- **Pool (Shared DB + RLS):** Freemium/PLG SaaS, 1,000–100,000+ tenants, low-to-medium ARPA (\$10–\$500/month), jekhane fast onboarding ar unit economics primary.
- **Bridge (Schema-per-Tenant):** Mid-market B2B strictly under 500 tenants jekhane per-tenant logical dumps dorkar kintu dedicated RDS justify hoy na.
- **Silo (DB-per-Tenant):** High-ACV enterprise SaaS (\$50k–\$500k+/year), strict compliance (HIPAA, banking, defense), regional residency, ba CMEK/BYOK encryption.
- **Hybrid Tiered Cells:** Scaling B2B SaaS serving both self-serve SMBs and Fortune 500 enterprises on one codebase.

### When NOT to use
- **Avoid Schema-per-Tenant** jodi free signup thake ba tenant count 1,000 cross korar chance thake — catalog bloat ar DDL storms painful rewrite force korbe.
- **Avoid Day-1 Full Silo** without enterprise contracts — cloud cost ar IaC maintenance velocity destroy korbe.
- **Avoid App-Only `WHERE` Filters** without PostgreSQL RLS in Pool mode — single missing filter causes catastrophic data breach.

### Pros, Cons & Alternatives
- **Pros:** 70%–90% lower cloud unit cost ([Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)), single CI/CD velocity, instant onboarding, unified observability.
- **Cons:** Higher upfront discipline (context propagation, RLS, shuffle sharding, migration state machine) ar nuanced per-tenant cost attribution.
- **Alternatives:**
  - **Fixed-Size Cell Architecture:** 1,000 tenants per independent full-stack cell (app + DB + Redis + queue) — caps blast radius without per-tenant silo cost.
  - **Scale-to-Zero Serverless DBs (Neon, Aurora Serverless v2):** Idle DB compute pause kore Silo model er cost drastically komay.
  - **BYOC (Bring Your Own Cloud):** Shared Control Plane apnar cloud e, ar Data Plane customer er AWS/GCP VPC te deploy hoy (popular in AI/data platforms like Databricks ar Retool).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

#### 1. Connection Pool Tenant Context Leakage
- **Symptom:** Tenant B er user intermittently Tenant A er data dekhe ba write RLS error e fail kore, kintu local dev e reproduce hoy na.
- **Root Cause:** Session-level `SET app.current_tenant_id` use kora hoyeche; PgBouncer transaction pooling connection next tenant ke clear na korei reassign koreche.
- **Fix:** Always run `SET LOCAL` (`set_config(..., true)`) inside explicit transactions, add `DISCARD ALL` on session-pool reset, ar CI te 2-connection pool er upor 50 concurrent alternating-tenant tests run korun.

#### 2. Superuser / Table Owner Silently Bypassing RLS
- **Symptom:** RLS policy deploy korar poreo ekta missing `WHERE` clause bug cross-tenant rows return korlo.
- **Root Cause:** Runtime app RDS master/owner role use koreche; PostgreSQL superusers ar unforced table owners silently RLS bypass kore.
- **Fix:** Separate migration owner role from runtime `NOBYPASSRLS` / `NOSUPERUSER` role, apply both `ENABLE` and `FORCE ROW LEVEL SECURITY`, ar CI te `rolbypassrls = false` assert korun.

#### 3. Noisy Neighbor Starving Shared DB Pool & Queues
- **Symptom:** Ekjon Pro tenant 100k-row CSV import chalalei baki shob tenant er login ar checkout API `503` ba 10s timeout dichhe.
- **Root Cause:** Shared DB pool ar single FIFO queue te kono per-tenant concurrency cap, `statement_timeout`, ba fair scheduling nei.
- **Fix:** Enforce gateway per-tenant in-flight concurrency caps, tier-based `SET LOCAL statement_timeout`, read-replica routing for exports, ar background workers e WFQ ba Shuffle Sharding use korun.

#### 4. Cache Key Collision & Cross-Tenant CDN Leak
- **Symptom:** Tenant A er report ba private asset Tenant B er browser e serve hocche.
- **Root Cause:** Redis key `invoice:42` ba CDN cache key e `tenant_id` namespace missing chilo.
- **Fix:** Redis client wrapper e `AsyncLocalStorage` / `context.Context` theke mandatory `t:<tenantId>:` prefix auto-prepend korun; authenticated tenant responses CDN e `Cache-Control: private, no-store` diye protect korun.

#### 5. Schema-per-Tenant DDL Migration Partial Failure
- **Symptom:** Routine `ALTER TABLE` 1,200 schemas e run korte giye 640th schema te lock timeout e crash korlo; half tenants old schema te, half new — app crash loop.
- **Root Cause:** Synchronous serial DDL inside deploy hook hits active table locks and creates version skew.
- **Fix:** Use expand-and-contract backward-compatible migrations ([Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations)) with `lock_timeout = '2s'` and resumable workers, ba 500 tenants er agei Pool+RLS e migrate korun.

#### 6. High-Cardinality `tenant_id` Labels in Prometheus
- **Symptom:** 3,000 new free workspaces signup howar por Prometheus OOM-crash korche.
- **Root Cause:** Raw `tenant_id` metric label cardinality explosion toiri koreche (10,000 tenants x 50 routes x 5 codes = 2.5M time series — see [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).
- **Fix:** Prometheus e `tier` ar `shard_id` label rakhun; per-tenant `tenant_id` structured logs, OpenTelemetry traces, ba ClickHouse analytics e store korun.

### 1-Minute Cheat Sheet

- **Start Pool, Evolve Hybrid:** Day 1 e Pool (Shared DB + RLS) diye shuru korun; enterprise ACV justify korle Hybrid Tiered Cells (Pool + Silo) e jan.
- **Never Trust Client `tenant_id`:** Derive `tenant_id` strictly from verified JWT claims, hashed API keys, or mTLS; strip inbound public `X-Tenant-ID` headers at the gateway.
- **Fail-Closed RLS:** Use `ENABLE` + `FORCE ROW LEVEL SECURITY`, non-superuser `NOBYPASSRLS` role, `SET LOCAL`, and `NULLIF(current_setting(...), '')::uuid`.
- **Lead Indexes with `tenant_id`:** Composite PKs/indexes (`(tenant_id, id)`, `(tenant_id, created_at DESC)`) give B-tree locality and partition pruning.
- **Avoid Schema-per-Tenant > 500 Tenants:** PostgreSQL `relcache` bloat and serial DDL storms turn it into a scaling trap.
- **5-Layer Noisy Neighbor Defense:** Per-tenant RPS + concurrency caps (edge), `statement_timeout` + pool quotas (DB), prefixed keys (Redis), WFQ / Shuffle Sharding (queues), tier load shedding (compute).
- **Async Idempotent Metering:** Emit deterministic `idempotency_key` usage events to Kafka off the hot path; never increment billing rows synchronously in OLTP.
- **Zero-Downtime Migration:** CDC Stream -> Throttled Backfill -> Checksum Parity -> Short Write-Fence (< 2s) -> Atomic Routing Flip -> Delayed Cleanup.
- **Protect Metrics Cardinality:** Keep `tenant_id` in logs and traces, not in Prometheus labels across thousands of tenants.
- **Automate Isolation Tests:** Run 2-connection pool concurrent alternating-tenant negative tests on every CI build.
