---
title: "Authorization Models"
description: "Design production authorization with ACL, RBAC, ABAC, ReBAC (Zanzibar/SpiceDB/OpenFGA), OPA/Cedar policy engines, Postgres RLS, and centralized vs embedded authz."
---

# Authorization Models

> Authentication shudhu bole "tumi ke", kintu Authorization thik kore "tumi ei resource er upor ki korte parbe" — ei module e amra ACL theke RBAC, ABAC, Google Zanzibar (ReBAC), OPA/Cedar policy engine, ar Postgres RLS porjonto real-world authorization architecture shikhbo.

**Prerequisites:** [Authentication](/track-12-security/02-authentication) · [JWTs & Session Management](/track-12-security/04-jwt-and-session-management) · [Multi-Tenancy & SaaS Architecture](/track-10-architecture-patterns/08-multi-tenancy-saas)

## 1. Core Intuition & Problem Statement

Dhoro tumi ekta B2B SaaS document platform banachho (like Google Docs ba Notion). User Rahim login korlo — tumi [Authentication](/track-12-security/02-authentication) diye verify korle je se asholei `user:rahim`. Ekhon Rahim `DELETE /api/v1/documents/doc_992` request pathalo. Backend ke 5 millisecond er moddhe ekta binary decision nite hobe: **Allow** naki **Deny**.

Ei decision neyar logic ta prothome khub simple lage: ekta `if (doc.ownerId === user.id)` check likhe dilei hoy. Kintu 6 mash por product requirements explode kore:

- Enterprise customer chay organization-level roles (`org_admin`, `editor`, `billing_viewer`).
- Folder share korle tar bhetorer 500 ta nested document automatically inherit hote hobe.
- Compliance team bole: "EU region er financial report shudhu business hours e ar verified corporate VPN IP thekei download kora jabe."
- Customer support agent ticket resolve korar jonno temporary read access chay, kintu 2 ghonta por automatically revoke hoye jabe.

**Simple Analogy:** Ekta modern office building chinta koro. Reception e NID dekhiye visitor badge neya holo **Authentication**. Kintu oi badge diye tumi 4th floor er server room e dhukte parbe kina, naki shudhu 2nd floor er meeting room e jete parbe — seta holo **Authorization**. Ekta single guard sobar nam mukhosto rakhle (ACL) 10 jon employee er jonno chole, kintu 10,000 employee, contractor, ar dynamic security clearance er jonno systematic policy model dorkar.

**Authorization architecture bhul hole ki bhange?**

1. **Broken Object Level Authorization (BOLA / IDOR):** [OWASP Top 10](/track-12-security/06-web-application-security-owasp) er #1 API vulnerability. Endpoint check kore user logged-in kina, kintu check kore na `doc_992` tar tenant er kina — result: cross-tenant data leak.
2. **Spaghetti `if/else` Scattered Across Microservices:** Ekta service e role check update korle, arekta service e purono logic theke jay. Security audit korte gele keu bolte pare na "user X exactly kon kon resource dekhte pare".
3. **Latency & Availability Bottleneck:** Authorization sob authenticated request er hot path e thake. 50,000 RPS er system e authz service jodi p99 e 80ms ney ba down hoye jay, puro product halt hoye jabe.

Real systems e ei problem solve korar jonno kono ekta silver bullet nei. AWS IAM use kore attribute-rich policies ar Cedar, Google Drive ar Carta use kore Zanzibar-style ReBAC, Kubernetes use kore RBAC ar admission webhooks (OPA), ar multi-tenant fintech apps database layer e defense-in-depth hisebe PostgreSQL Row-Level Security (RLS) enforce kore.

## 2. Architecture & Visual Diagram

Modern distributed systems authorization ke duita clear boundary te bhag kore: **Policy Enforcement Point (PEP)** je request intercept kore, ar **Policy Decision Point (PDP)** je allow/deny compute kore. Niche ekta production multi-layer authorization architecture deya holo jekhane API Gateway, Service PDP, ReBAC Graph Engine, ar Database RLS ekshathe kaj kore.

```mermaid
flowchart LR
    Client["Client App (JWT)"] --> GW["API Gateway (Coarse PEP)"]
    GW --> Svc["Domain Service (Fine-Grained PEP)"]

    subgraph DecisionLayer["Policy Decision Layer (PDP)"]
        OPA["Policy Engine (OPA / Cedar)"]
        ReBAC["ReBAC Engine (SpiceDB / OpenFGA)"]
    end

    Svc -->|"Attribute & Role Check (< 2ms)"| OPA
    Svc -->|"Relationship Check + Zookie (< 8ms)"| ReBAC
    ReBAC --> TupleDB["Tuple Store (Postgres / Spanner)"]
    Svc -->|"SET LOCAL app.tenant_id"| PG["PostgreSQL 16 (RLS Defense-in-Depth)"]
```

**Diagram Walkthrough:**

1. **Coarse-Grained Gate (API Gateway):** [API Gateway](/track-02-networking/07-proxies-and-api-gateways) JWT verify kore ar coarse scope check kore (jemon `scope: billing:read` ache kina). Obvious unauthorized traffic ekhanei 403 diye drop hoye jay, downstream service er CPU bache.
2. **Fine-Grained Decision (Domain Service + PDP):** Service actual resource ID jane (`doc_992`). Rules jodi attribute-heavy hoy (IP range, plan tier, time-of-day), service local sidecar ba embedded **OPA / Cedar** engine ke query kore (under 2ms). Rules jodi object-hierarchy heavy hoy (folder → subfolder → document → team membership), service **SpiceDB / OpenFGA** er moto ReBAC engine ke `CheckPermission` RPC kore consistency token (Zookie/ZedToken) soho.
3. **Database Defense-in-Depth (Postgres RLS):** Application layer e kono developer jodi bhul kore `WHERE tenant_id = $1` clause miss kore, tarporo PostgreSQL er Row-Level Security session context (`app.tenant_id`) check kore onno tenant er row return howa block kore.

## 3. Deep Dive & Working Mechanism

Authorization er evolution ke amra 5 ta core model, policy engines, database-level enforcement, ar deployment topology te bhag kore step-by-step dekhi.

### 3.1 Access Control Lists (ACLs)

ACL holo shobcheye purono ar direct model: protita object er shathe ekta list attach kora thake — `(subject, permission)`. Linux filesystem (`rwx`), S3 bucket ACLs, ar network firewall rules etar classic example.

- **Under the hood:** Object metadata te `acl = [(user:rahim, write), (user:karim, read)]` store thake. Check operation holo `O(1)` hash lookup ba `O(k)` scan.
- **Kothay bhange:** 100,000 ta file e ekjon employee ke access dite hole 100,000 ta row update korte hoy. Employee company chere dile sob object scan kore tar entry delete korte hoy (offboarding nightmare). Tai ACL shudhu static infrastructure resource ba khub chhoto object set e bhalo kaj kore.

### 3.2 Role-Based Access Control (RBAC)

RBAC subject ar permission er majhe ekta indirection layer ane: **Role**.
`Subject → Role → Permission` (NIST RBAC standard).

1. **Flat RBAC:** User ke `editor` role deya hoy, ar `editor` role e `doc:read`, `doc:write` permission thake. User offboard hole shudhu tar role assignment delete korlei sob access instant revoke hoy.
2. **Hierarchical RBAC:** `admin` role automatically `editor` er sob permission inherit kore, ar `editor` inherit kore `viewer` theke.
3. **Multi-Tenant Scoped RBAC:** Real SaaS e global role kaj kore na. User Rahim `org_A` te `admin`, kintu `org_B` te shudhu `viewer`. Tai assignment tuple hoy `(user_id, tenant_id, role_id)`.

- **Limits & Role Explosion:** RBAC tokhon bhenge pore jokhon resource-instance level ba context-dependent rule ashe. Dhoro tumi chao "editor shudhu nijer department er draft document edit korte parbe, published ta na." Eta RBAC diye korte gele `eng_draft_editor`, `sales_draft_editor`, `eng_published_viewer` emon hajar hajar micro-role toiri hoy — etake bole **Role Explosion**.

### 3.3 Attribute-Based Access Control (ABAC)

ABAC static role er bodole dynamic **attributes** evaluate kore policy expression er maddhome. Charta attribute category thake:

- **Subject attributes:** `user.department == "finance"`, `user.clearance_level >= 3`, `user.mfa_verified == true`.
- **Resource attributes:** `doc.classification == "confidential"`, `doc.owner_id`, `doc.region == "eu-west-1"`.
- **Action attributes:** `action in ["read", "export"]`.
- **Environment attributes:** `request.ip_in_cidr("10.0.0.0/8")`, `request.time_utc.hour in 9..17`.

Standard ABAC architecture (XACML terminology) charta component define kore:
- **PEP (Policy Enforcement Point):** App middleware ba gateway je request hold kore PDP ke jiggesh kore.
- **PDP (Policy Decision Point):** Policy engine je rules evaluate kore Allow/Deny dey.
- **PIP (Policy Information Point):** External data source (DB, LDAP, Redis) jekhan theke missing attributes fetch hoy.
- **PAP (Policy Administration Point):** Control plane ba Git repo jekhane policies author, test, ar deploy kora hoy.

- **Challenge:** ABAC extremely expressive, kintu **reverse lookup** ("kon kon user `doc_992` dekhte pare?" ba "Rahim er accessible sob document er list dao") khub kothin, karon runtime environment attributes (IP, timestamp) age theke pre-compute kora jay na.

### 3.4 ReBAC & Google Zanzibar (SpiceDB / OpenFGA)

Relationship-Based Access Control (ReBAC) bole: permission kono static role noy, borong **subject ar object er moddhe graph relationship**. 2019 e Google tader global authorization system **Zanzibar** er paper publish korar por ReBAC modern SaaS er gold standard hoye geche. Google Zanzibar trillions of relation tuples handle kore, 10 million+ QPS serve kore, ar p95 latency 10ms er niche rakhe with 99.999% availability. Open-source world e **SpiceDB** (AuthZed) ar **OpenFGA** (CNCF / Okta) Zanzibar er design follow kore.

#### Core Mechanism: Relation Tuples & Namespace Config

Sob permission data ekta normalized tuple table e thake: `object_type:object_id#relation@subject`.

- `folder:eng#viewer@team:backend#member` (backend team er sob member `folder:eng` er viewer)
- `team:backend#member@user:rahim` (Rahim backend team er member)
- `document:rfc_12#parent@folder:eng` (`rfc_12` holo `folder:eng` er bhetore)

Schema (Namespace Config) bole relation gulo kivabe compute hobe (userset rewrite rules):
`permission view = owner + editor + viewer + parent->view`

```mermaid
flowchart TD
    U["user:rahim"] -->|"member"| T["team:backend"]
    T -->|"viewer"| F["folder:eng"]
    D["document:rfc_12"] -->|"parent"| F
    Check["Check(document:rfc_12, view, user:rahim)"] --> Eval["Graph Traversal + Userset Rewrite"]
    Eval -->|"Path Found: ALLOW"| Result["Allowed (ZedToken Verified)"]
```

#### Zanzibar Internals That Make It Fast & Safe

1. **Check, Expand, LookupResources:**
   - `Check(object, permission, subject)`: Boolean allow/deny — bidirectional graph traversal kore (object theke niche ar subject theke upore) jate deep hierarchy teo 2–8ms e resolve hoy.
   - `LookupResources(object_type, permission, subject)`: "Rahim kon kon document dekhte pare?" — list endpoints ar search filtering er jonno critical.
2. **Leopard Indexing System:** Deep nested group hierarchies (e.g., 10-level nested org teams) graph walk korle slow hoye jay. Zanzibar **Leopard** namok specialized in-memory index use kore je transitive group memberships ke pre-flattened sorted integer sets (roaring bitmaps / skip lists) e rakhe, fole nested group check `O(1)` set intersection e neme ashe.
3. **The New Enemy Problem & Zookies (ZedTokens):**
   Dhoro Rahim ke `doc_1` theke remove kora holo timestamp `T1` e. Tarpor `T2` te doc owner sensitive content add korlo `doc_1` e. Ekhon Rahim jodi `doc_1` read korte chay ar authz service stale cache (`T0 < T1`) dekhe `ALLOW` bole, tahole Rahim notun secret content dekhe felbe! Etake Zanzibar paper e bole **The New Enemy Problem**.
   - **Solution:** Protita ACL write e Zanzibar ekta opaque consistency token return kore — **Zookie** (SpiceDB e **ZedToken**), ja underlying distributed DB er commit timestamp (Google Spanner TrueTime ba Postgres MVCC snapshot — see [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)) encode kore.
   - Application oi Zookie ta `document` record er shathe save kore rakhe. Pore `Check` call korar shomoy oi Zookie pass kore (`at_least_as_fresh`). Authz engine guarantee kore je se Zookie er timestamp ba tar porer snapshot thekei evaluate korbe — stale cache read kokhono hobe na, kintu hot reads er jonno still caching possible (bounded staleness).
4. **Request Hedging & Hot-Spot Mitigation:** Popular object (jemon public company-wide doc) e thundering herd atkate Zanzibar consistent hashing diye request specific cache server e route kore, lock table diye in-flight duplicate graph traversals coalesce (singleflight) kore, ar slow RPC te hedged request pathay.

### 3.5 Policy Engines: OPA (Rego) vs AWS Cedar

Application code er bhetor policy hardcode na kore **Policy-as-Code** hisebe decouple korle security team policy audit, unit-test, ar version-control korte pare app redeploy charai.

#### Open Policy Agent (OPA / Rego)
- **Language:** Rego — Datalog theke inspired declarative query language. JSON input ney, JSON decision return kore.
- **Use case:** Kubernetes admission control (Gatekeeper), Envoy/Istio service mesh authz, Terraform CI/CD guardrails, API ABAC/RBAC.
- **Strength:** Arbitrary JSON evaluate korte pare, **Partial Evaluation** support kore (policy ke SQL `WHERE` clause e compile kora jay list filtering er jonno), ar WebAssembly (WASM) e compile kore app process er moddhei run kora jay.
- **Latency:** Sidecar HTTP/gRPC call ~1–3ms; embedded Go library / WASM ~0.1–0.5ms.

#### AWS Cedar
- **Language:** Purpose-built authorization language (Rust e lekha, open-source, Amazon Verified Permissions er engine).
- **Semantics:** Explicit **Default-Deny** ar **Forbid-Overrides-Permit**. Ekta `forbid` policy match korle sob `permit` policy override hoye jay — safety reasoning onek shohoj.
- **Formal Verification:** Cedar er core SMT solver (Lean/CVC5) diye formally verified. Tumi mathematically prove korte parbe je "suspended user kokhono kono resource modify korte parbe na" — eta Rego er general-purpose Turing-like evaluation e kora onek kothin.
- **Latency:** In-process Rust/FFI/WASM evaluation usually **sub-millisecond (50–300 microseconds)** per decision.

### 3.6 Row-Level Security (RLS) in PostgreSQL

App layer er bug theke multi-tenant data bachanor shobcheye strong safety net holo PostgreSQL **Row-Level Security (RLS)**. RLS table er protita row te automatic `WHERE` predicate inject kore query execution er shomoy.

- **Mechanism:**
  1. `ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;` — default deny activate hoy non-owner roles er jonno.
  2. `ALTER TABLE invoices FORCE ROW LEVEL SECURITY;` — critical! Eta chara table owner nijero RLS bypass kore fele.
  3. `USING (...)` expression control kore `SELECT`, `UPDATE`, `DELETE` kon row dekhte parbe.
  4. `WITH CHECK (...)` expression control kore `INSERT` ba `UPDATE` korar por notun row ta valid tenant er kina.
- **Context Passing with Connection Pooling:** Production e amra PgBouncer transaction pooling use kori ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)). Tai session-wide `SET app.tenant_id` use korle ek user er tenant ID onno user er transaction e leak hoye jabe! **Always** `SET LOCAL app.tenant_id = '...'` (or `set_config('app.tenant_id', $1, true)`) transaction block (`BEGIN ... COMMIT`) er bhetore call korte hoy, jate transaction shesh holei context reset hoye jay.
- **Performance Impact:** RLS policy te jodi `tenant_id = current_setting('app.tenant_id', true)::uuid` thake ar table e `(tenant_id, id)` composite B-tree index thake ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)), Postgres planner predicate ta index scan e push down kore — overhead 2–5% er niche thake. Kintu RLS expression e volatile subquery ba unindexed join dile query 50x slow hoye sequential scan e pore jay.

### 3.7 Centralized vs Embedded vs Sidecar Authorization

Authorization decision kothay execute hobe seta latency, consistency, ar organizational scale er upor depend kore:

1. **Embedded (In-Process Library / WASM):** Policy engine (Cedar / OPA WASM) app binary er bhetorei thake, policy bundle S3/CDN theke background e poll kore (every 15–60s).
   - **Latency:** 0.05–0.5ms (zero network hop).
   - **Trade-off:** Polyglot teams (Go + Python + Node + Java) ke sob language e SDK maintain korte hoy, ar massive relationship graphs (100M+ tuples) protita pod er RAM e fit korbe na.
2. **Sidecar (Localhost PDP — e.g., OPA Sidecar / Envoy ext_authz):** Kubernetes pod er bhetorei app container er pashe localhost e PDP container chole ([Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).
   - **Latency:** 1–3ms over loopback.
   - **Trade-off:** Language-agnostic, kintu 500 ta pod hole 500 ta sidecar RAM ar policy sync bandwidth consume kore.
3. **Centralized Authorization Service (Network PDP — e.g., SpiceDB / OpenFGA cluster):** Dedicated horizontally scaled cluster jekhane sob microservice gRPC call kore.
   - **Latency:** 3–12ms intra-AZ (local short-TTL cache ba Zookie-aware caching diye p50 under 2ms ana jay).
   - **Trade-off:** Single source of truth, central audit log, billions of relationship tuples support kore — kintu eta Tier-0 critical dependency; high availability, multi-AZ deployment, ar strict timeouts mandatory.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL 16 Multi-Tenant Row-Level Security (RLS)

Ei SQL setup ta multi-tenant SaaS database e fail-closed RLS enforce kore. Kheyal koro amra `FORCE ROW LEVEL SECURITY` use korechi, `current_setting('app.tenant_id', true)` diye missing setting e error throw na kore `NULL` (fail-closed deny) korechi, ar composite index add korechi jate RLS scan fast thake.

```sql
-- 1. Create dedicated non-superuser application role (superusers always bypass RLS)
CREATE ROLE app_runtime NOINHERIT LOGIN PASSWORD 'replace-via-secrets-manager';

-- 2. Tenant-scoped documents table with composite index for RLS pushdown
CREATE TABLE documents (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    owner_id    UUID NOT NULL,
    title       TEXT NOT NULL,
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    zookie      TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Leading tenant_id ensures Postgres uses Index Scan when RLS predicate is appended
CREATE INDEX idx_documents_tenant_id_id ON documents (tenant_id, id);

GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO app_runtime;

-- 3. Enable AND Force RLS so even table owners cannot accidentally bypass isolation
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

-- 4. Fail-closed tenant isolation policy
-- NULLIF(..., '') prevents cast errors if setting is empty; NULL = tenant_id evaluates to FALSE (deny)
CREATE POLICY documents_tenant_isolation ON documents
    AS PERMISSIVE
    FOR ALL
    TO app_runtime
    USING (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::UUID
    )
    WITH CHECK (
        tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::UUID
    );

-- 5. Safe per-request execution pattern for PgBouncer transaction pooling
-- NEVER use session-level SET; ALWAYS use SET LOCAL inside an explicit transaction
BEGIN;
SELECT set_config('app.tenant_id', '7f9c24e1-8b2a-4c31-9c12-4a0e9a1f2b33', true);
SELECT id, title, zookie FROM documents WHERE is_archived = FALSE LIMIT 50;
COMMIT;
```

**Explanation:** `set_config(..., true)` holo `SET LOCAL` er SQL function equivalent — transaction commit ba rollback howar shathe shathei `app.tenant_id` reset hoye jay. Jodi kono developer transaction e `app.tenant_id` set korte bhule jay, `current_setting(..., true)` `NULL` return korbe, ar SQL e `tenant_id = NULL` always FALSE — tai zero rows return hobe (fail-closed), onno tenant er data kokhono leak hobe na.

### 4.2 ReBAC Middleware with SpiceDB, ZedToken (Zookie), and Fail-Closed Timeout (TypeScript)

Ei production-style TypeScript middleware ta ReBAC `CheckPermission` call kore, Zookie/ZedToken pass kore New Enemy Problem prevent kore, strict 50ms timeout enforce kore, ar bounded in-memory cache rakhe (shudhu token-matched reads er jonno).

```ts
import type { Request, Response, NextFunction } from "express";

// Constants for predictable latency budgets and cache bounds
const AUTHZ_TIMEOUT_MS = 50;
const DECISION_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 10_000;

interface AuthzCheckInput {
  resourceType: string;
  resourceId: string;
  permission: string;
  subjectType: string;
  subjectId: string;
  atLeastAsFreshZedToken?: string;
}

interface AuthzDecision {
  allowed: boolean;
  checkedAtZedToken: string;
  expiresAt: number;
}

export interface RebacClient {
  checkPermission(input: AuthzCheckInput, signal: AbortSignal): Promise<{
    allowed: boolean;
    checkedAtZedToken: string;
  }>;
}

export class AuthorizationGuard {
  private readonly cache = new Map<string, AuthzDecision>();

  constructor(private readonly client: RebacClient) {}

  private buildCacheKey(input: AuthzCheckInput): string {
    // Include ZedToken in cache key so newer writes automatically bypass stale entries
    const token = input.atLeastAsFreshZedToken ?? "minimize_latency";
    return `${input.resourceType}:${input.resourceId}#${input.permission}@${input.subjectType}:${input.subjectId}|${token}`;
  }

  public async isAllowed(input: AuthzCheckInput): Promise<boolean> {
    const key = this.buildCacheKey(input);
    const now = Date.now();
    const cached = this.cache.get(key);

    if (cached && cached.expiresAt > now) {
      return cached.allowed;
    }

    try {
      // Fail-closed strict timeout protects request threads from hung authz calls
      const result = await this.client.checkPermission(
        input,
        AbortSignal.timeout(AUTHZ_TIMEOUT_MS),
      );

      // Simple bounded eviction to prevent unbounded memory growth
      if (this.cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }

      this.cache.set(key, {
        allowed: result.allowed,
        checkedAtZedToken: result.checkedAtZedToken,
        expiresAt: now + DECISION_CACHE_TTL_MS,
      });

      return result.allowed;
    } catch (err: unknown) {
      // Structured audit log; ALWAYS fail closed (return false) on PDP errors/timeouts
      console.error("authz_check_failed_closed", {
        resource: `${input.resourceType}:${input.resourceId}`,
        permission: input.permission,
        subject: `${input.subjectType}:${input.subjectId}`,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  public requirePermission(
    resourceType: string,
    permission: string,
    resolveResource: (req: Request) => Promise<{ id: string; zedToken?: string }>,
  ) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const subjectId = res.locals.authenticatedUserId as string | undefined;
      if (!subjectId) {
        res.status(401).json({ error: "unauthenticated" });
        return;
      }

      const { id: resourceId, zedToken } = await resolveResource(req);
      const allowed = await this.isAllowed({
        resourceType,
        resourceId,
        permission,
        subjectType: "user",
        subjectId,
        atLeastAsFreshZedToken: zedToken,
      });

      if (!allowed) {
        res.status(403).json({ error: "forbidden" });
        return;
      }

      next();
    };
  }
}
```

**Explanation:** Proti request e `resolveResource` document er stored `zedToken` load kore ar `AuthorizationGuard` e pathay. Cache key te `zedToken` include kora ache bole document er permission change hoye notun `zedToken` generate holei purono cache automatically miss hobe — stale allow decision return howar chance zero. Ar authz cluster slow ba unreachable hole `AbortSignal.timeout(50)` trigger hoye **fail-closed (403)** return kore.

### 4.3 SpiceDB ReBAC Schema, OPA (Rego), and AWS Cedar Policy Definitions

Niche eki document-export scenario ke tinti popular authorization DSL e compare kora holo: SpiceDB (graph relationships), OPA Rego (attribute + environment rules), ar AWS Cedar (forbid-overrides-permit safety).

```text
// === 1. SpiceDB Schema (ReBAC: Hierarchical Folder Inheritance) ===
definition user {}

definition team {
    relation member: user
}

definition folder {
    relation parent: folder
    relation viewer: user | team#member
    relation editor: user | team#member

    permission view = viewer + editor + parent->view
    permission edit = editor + parent->edit
}

definition document {
    relation parent: folder
    relation owner: user
    relation viewer: user | team#member

    permission view = owner + viewer + parent->view
    permission delete = owner
}

// === 2. OPA / Rego Policy (ABAC: Role + Region + MFA + IP Check) ===
package authz.documents

import rego.v1

default allow := false

allow if {
    input.action == "export"
    input.subject.mfa_verified == true
    input.subject.tenant_id == input.resource.tenant_id
    input.subject.role in {"org_admin", "compliance_auditor"}
    net.cidr_contains("10.20.0.0/16", input.environment.client_ip)
    not is_archived_eu_lock
}

is_archived_eu_lock if {
    input.resource.region == "eu-central-1"
    input.resource.legal_hold == true
}

// === 3. AWS Cedar Policy (Explicit Forbid Overrides Permit) ===
// Permit editors in the same tenant to update non-locked documents
permit (
    principal in Role::"editor",
    action == Action::"updateDocument",
    resource
) when {
    principal.tenant_id == resource.tenant_id &&
    context.mfa_verified == true
};

// Hard safety guardrail: suspended users are NEVER allowed, regardless of any permit
forbid (
    principal,
    action,
    resource
) when {
    principal.status == "suspended"
};
```

**Explanation:** Notice koro ekhane ekta critical architectural pattern: **SpiceDB** shine kore graph traversal e (`parent->view` recursively folder tree walk kore), **OPA Rego** shine kore rich contextual attributes e (`net.cidr_contains`, JSON payload inspection), ar **AWS Cedar** shine kore high-assurance guardrails e jekhane ekta `forbid` rule sob `permit` rule ke mathematically override kore. Onek enterprise system hybrid approach ney: ReBAC relationship check + Cedar/OPA attribute guardrail.

## 5. System Designer's Trade-offs

Kon authorization model choose korbe seta tomar product er data shape, latency budget, ar audit requirement er upor nirbhor kore.

### Model Comparison Matrix

| Model / Mechanism | Mental Model | Granularity | Typical p99 Latency | Reverse Lookup ("Who can access X?") | Best Fit |
|---|---|---|---|---|---|
| **ACL** | Per-object `(subject, perm)` list | Object-level | Under 1ms (local DB) | Fast per object, terrible per user | File systems, S3 buckets, firewall rules |
| **RBAC** | `User -> Role -> Permission` | Coarse / Tenant-level | Under 1ms (cache/DB) | Easy (`SELECT` by role) | Internal admin panels, B2B SaaS org roles |
| **ABAC** | Dynamic attribute expressions | Very fine (context-aware) | 0.5–3ms (OPA/Cedar) | Hard (depends on runtime context) | Compliance, geo/time/IP/plan-tier rules |
| **ReBAC (Zanzibar)** | Directed graph of relation tuples | Instance & hierarchy-level | 3–10ms (RPC + cache) | Native (`LookupResources`, `Expand`) | Google Drive, Notion, Figma, GitHub repos |
| **Policy Engine (OPA/Cedar)** | Decoupled Policy-as-Code PDP | Arbitrary (RBAC + ABAC) | 0.2ms embedded / 2ms sidecar | Partial eval (OPA) / Limited | Microservices governance, K8s, multi-team rules |
| **Postgres RLS** | Database-enforced row predicate | Row-level (tenant/owner) | +2–5% query overhead | SQL native (automatic filtering) | Multi-tenant isolation defense-in-depth |

### Deployment Topology: Centralized vs Embedded vs Sidecar

- **Embedded (In-Process / WASM):** Choose when latency budget is strict (sub-1ms), policy size is small (under 50MB), ar sob service eki runtime stack share kore.
- **Sidecar (Localhost PDP):** Choose when microservices polyglot (Go, Python, Java, Node) kintu network hop avoid korte chao ar Kubernetes pod lifecycle manage korte paro.
- **Centralized Cluster (SpiceDB / OpenFGA):** Choose when authorization state huge (millions of dynamic sharing tuples), strict consistency (Zookies) dorkar, ar central audit trail mandatory.

### Decision Framework

- **When to use:**
  - Start with **Tenant-Scoped RBAC + Postgres RLS** for 80% of B2B SaaS apps. Simple, auditable, fast.
  - Upgrade to **ReBAC (SpiceDB / OpenFGA)** jokhon nested folders, per-item sharing, team hierarchies, ba collaborative editing ([Collaborative Document Editor](/track-15-case-studies/13-collaborative-document-editor)) core product feature hoy.
  - Layer **OPA or Cedar** jokhon compliance, dynamic environment attributes (IP, MFA, plan limits), ba customer-customizable policies dorkar.
- **When NOT to use:**
  - Don't deploy a distributed Zanzibar cluster shudhu 3 ta static role (`admin`, `member`, `guest`) handle korar jonno — operational overhead ar extra network hop unnecessary.
  - Don't put complex graph-traversal logic inside PostgreSQL RLS recursive CTEs — query planner unpredictable hoye jay ar DB CPU spike kore.
  - Don't rely on **only** API Gateway JWT scopes for object-level authorization — gateway resource ownership jane na.
- **Pros of Decoupled Authorization (PDP / ReBAC):**
  - Single source of truth across all microservices; zero drift between services.
  - Instant security audits, dry-run shadow mode for policy changes, ar rapid incident revocation.
- **Cons of Decoupled Authorization:**
  - Introduces a Tier-0 availability dependency (centralized PDP down mane full outage unless carefully degraded).
  - Dual-write synchronization challenge: domain DB te resource create/delete hole tuple store keo reliably update korte hoy (solve with [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
- **Alternatives:**
  - Managed services like **Amazon Verified Permissions** (Cedar), **AuthZed Cloud** (SpiceDB), ba **Okta FGA** (OpenFGA) if team chhoto hoy ar distributed authz cluster operate korar bandwidth na thake.
  - Database-per-tenant physical isolation ([Multi-Tenancy & SaaS](/track-10-architecture-patterns/08-multi-tenancy-saas)) instead of Postgres RLS when regulated enterprise customers demand hard storage boundaries.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: The New Enemy Problem (Stale Cache After Revocation)
- **Symptom:** User ke ekta confidential document theke remove kora holo, kintu porer 30 second e document e add howa notun content se dekhe fello.
- **Root Cause:** Authz service aggressive TTL cache ba stale read replica ([Consistency Models](/track-09-distributed-systems/03-consistency-models)) theke purono `ALLOW` decision serve koreche, document er latest write timestamp check na korei.
- **Fix:** Zanzibar-style consistency token (**Zookie / ZedToken**) store koro resource er shathe. Protita ACL mutation e notun token persist koro ar `CheckPermission` e `at_least_as_fresh` hisebe pass koro.

### Pitfall 2: PgBouncer Transaction Pooling Bleeding Postgres RLS Tenant Context
- **Symptom:** Intermittent cross-tenant data leak! Load bere gele Customer A majhe majhe Customer B er invoices dekhte pay, kintu staging e reproduce hoy na.
- **Root Cause:** App session-level `SET app.tenant_id = '...'` chalache PgBouncer transaction-pooling connection e. Request A shesh howar por connection pool e fire jay session variable soho, ar Request B (jodi tar middleware error khay ba set korte bhule jay) purono `app.tenant_id` niye query chalay. Onno issue: `FORCE ROW LEVEL SECURITY` na thakay table owner role silent bypass kore.
- **Fix:** Always dedicated non-superuser role use koro, `FORCE ROW LEVEL SECURITY` enable koro, `SET LOCAL` / `set_config(..., true)` shudhu explicit transaction er bhetore chalao, ar missing setting e fail-closed (`NULL`) return koro.

### Pitfall 3: N+1 Authorization Checks on List / Search Endpoints
- **Symptom:** `GET /api/v1/documents?limit=100` endpoint er p99 latency 40ms theke 950ms e jump kore, ar authz service CPU 100% hit kore.
- **Root Cause:** App DB theke 100 ta document fetch kore loop chaliye 100 bar `CheckPermission` RPC kore — ar 90 ta deny hoye gele pagination broken hoye jay (page e 10 ta item dekhay 100 tar bodole).
- **Fix:** ReBAC e `LookupResources` use kore accessible IDs age ber koro (or bulk check batch API use koro), OPA te **Partial Evaluation** diye policy ke SQL `WHERE` filter e compile koro, ar tenant-level filtering direct Postgres RLS e push down koro.

### Pitfall 4: Long-Lived JWT Role Claims Causing Zombie Permissions
- **Symptom:** Admin ekjon compromised employee ke demote ba suspend korlo, kintu 45 minute porjonto se production delete API call korte parlo.
- **Root Cause:** Roles ar permissions 1-hour stateless JWT access token er bhetore embed kora chilo ([JWTs & Session Management](/track-12-security/04-jwt-and-session-management)). Backend DB ba PDP check na korei JWT er stale `role: "admin"` claim trust koreche.
- **Fix:** JWT access token short-lived rakho (5–15 min) ar critical/destructive actions er jonno always live PDP / ReBAC / Redis revocation list check koro. JWT ke authentication identity hisebe use koro, fine-grained mutable authorization state hisebe na.

### Pitfall 5: Fail-Open Error Handling & Unsynced Dual Writes
- **Symptom:** Authz sidecar crash korar por unauthorized requests silently allow hoye jay, othoba notun create howa document er creator nijei 403 error pay.
- **Root Cause:** Developer `try/catch` e timeout hole default `true` return koreche (fail-open), ar document creation DB commit ar SpiceDB tuple write er majhe network failure e state out-of-sync hoye geche.
- **Fix:** Authorization middleware **always fail-closed** (timeout/error → HTTP 403/503, never allow). Domain DB ar ReBAC tuple store sync rakhte [Transactional Outbox](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) use koro, ar creator write critical path e synchronous tuple write + idempotent retry rakho.

### 1-Minute Cheat Sheet

- **AuthN vs AuthZ:** Authentication proves identity ("who are you"); Authorization enforces access ("what can you do on resource X right now").
- **Default-Deny & Fail-Closed:** Kono policy match na korle ba PDP timeout khele answer sobshomoy **Deny** — kokhono fail-open na.
- **Start Simple, Evolve Deliberately:** 80% B2B SaaS er jonno **Tenant-Scoped RBAC + Postgres RLS** enough; nested sharing/hierarchies ashle **ReBAC (SpiceDB / OpenFGA)** nao.
- **Avoid Role Explosion:** Role er nam e resource attribute dhokano shuru korlei (`eu_draft_editor_v2`) bujhbe ABAC ba ReBAC e move korar shomoy hoyeche.
- **Zanzibar Mental Model:** Tuples (`object#relation@subject`) + Userset Rewrite schema + **Leopard** flattened group index + **Zookies/ZedTokens** to prevent the New Enemy Problem.
- **OPA vs Cedar:** OPA (Rego) excels at general JSON/K8s/CI policies and partial SQL evaluation; Cedar excels at ultra-fast, formally verified app authz with explicit `forbid` overriding `permit`.
- **Postgres RLS Golden Rules:** Non-superuser app role + `ENABLE` and `FORCE ROW LEVEL SECURITY` + `SET LOCAL` inside transaction + composite `(tenant_id, ...)` index.
- **List Filtering Matters:** Never loop 100 `Check` RPCs for pagination — use `LookupResources`, OPA partial evaluation, or DB-level RLS predicates.
- **Centralized vs Embedded:** Embedded/WASM gives sub-1ms latency for small policies; Sidecar gives polyglot isolation (1–3ms); Centralized ReBAC cluster handles billions of shared tuples (3–10ms) as a Tier-0 service.
- **Defense in Depth:** Gateway coarse scopes + Service fine-grained PDP + Postgres RLS — ekta layer e bug thakleo onno layer data breach atkay.
