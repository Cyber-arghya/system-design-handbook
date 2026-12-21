---
title: "Security Fundamentals & Threat Modeling"
description: "Core security principles for backend engineers: CIA triad, defense in depth, least privilege, zero trust, STRIDE threat modeling, and secure SDLC."
---

# Security Fundamentals & Threat Modeling

> Production system design korar shomoy security-ke pore add korar feature hishabe dekhle ekta chhoto misconfiguration puro company-r data breach ghotate pare — ei module e amra architecture-level security fundamentals ar structured STRIDE threat modeling shikhbo.

**Prerequisites:** [System Design Framework](/track-01-foundations/06-system-design-framework) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) · [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines)

## 1. Core Intuition & Problem Statement

Startup ba fast-moving product team gulo-te ekta khub common mindset dekha jay: *"Age feature ship kori, user barle pore security hardening korbo."* Kintu production e security kono plugin na je pore `npm install` kore lagano jay — eta system architecture-er foundation.

Ekta real-world scenario bhabun. Ekta fintech platform launch korlo. Backend team taratari ship korar jonno shob microservice ke ekta flat VPC-r bhitore rakhlo, application ke PostgreSQL-er `SUPERUSER` credential dilo, ar ekta internal `/debug/metrics` endpoint open rekhe dilo. Koyek mash por ekta third-party webhook parser e minor Server-Side Request Forgery (SSRF) bug pawa gelo. Attacker oi bug use kore internal network e probe korlo, metadata service theke overly permissive IAM role nilo, ar direct database e connect kore 2 million customer-er KYC record dump kore nilo. Incident detect korte laglo 19 din.

Simple analogy diye bujhle bishoyta aro clear hoy: ekta commercial bank ki shudhu main gate e ekta boro tala lagiye nishchinto thake? Kokhonoi na. Bank e outer CCTV perimeter thake, keycard access door thake, biometric teller area thake, time-locked vault thake, ar protita cash movement-er tamper-proof ledger thake. Eke bole **Defense in Depth**. Ekjon junior teller shudhu tar nijer cash drawer open korte pare, central reserve vault na — eta holo **Least Privilege**. Ar bank-er CEO nijeo vault room e dhukte chaile badge ar biometric verify korte hoy — eta holo **Zero Trust**.

Structured security fundamentals ar threat modeling chara production e tinti boro problem dekha jay:

1. **Single Point of Security Failure:** Jodi shudhu firewall ba API gateway-er upor bhorosha kora hoy, tahole ekta bypass holei attacker puro internal cluster e lateral movement korte pare.
2. **Exponential Remediation Cost:** Architecture design phase e ekta broken trust boundary fix korte jekhane 30 minute lage, production e deployed schema ar API contract rewrite kore fix korte shekhane 30x beshi engineering time ar downtime lage.
3. **Uncontrolled Blast Radius:** Over-privileged database roles, shared static API keys, ar unsegmented networks ekta low-severity bug-ke company-ending breach e convert kore dey.

Ei fundamentals shob production system e apply hoy — payment gateway, multi-tenant SaaS platform, healthcare API, Kubernetes microservice mesh, ar CI/CD deployment pipeline. Baki Track 12 module gulote amra specific mechanism (AuthN, OAuth, JWT, OWASP, Encryption) deep dive korbo; ei module shei shob building block-er mental framework toiri kore dibe.

## 2. Architecture & Visual Diagram

Modern cloud-native backend e security kono single firewall box na; eta multiple **Trust Boundaries** cross korar shomoy layered verification-er ekta chain. Niche ekta production order-and-payment architecture-er Defense-in-Depth ar Zero Trust flow dekhano holo:

```mermaid
flowchart TB
    subgraph untrusted["Untrusted Zone (Public Internet)"]
        client["Client App (Browser or Mobile)"]
    end

    subgraph edge["Trust Boundary 1: Edge Layer"]
        waf["CDN and WAF (DDoS + OWASP Rules)"]
        gw["API Gateway (TLS 1.3 + Rate Limit + AuthN)"]
    end

    subgraph mesh["Trust Boundary 2: Zero Trust Service Mesh (mTLS)"]
        order["Order Service (RBAC + Schema Validation)"]
        pay["Payment Service (Short-Lived Identity)"]
    end

    subgraph data["Trust Boundary 3: Data and Audit Tier"]
        db["PostgreSQL (Least-Privilege Role + RLS + Encryption)"]
        siem["Append-Only Audit Log (SIEM Pipeline)"]
    end

    client -->|"HTTPS (TLS 1.3)"| waf
    waf -->|"Filtered Traffic"| gw
    gw -->|"Verified JWT + Request ID"| order
    order -->|"mTLS + Scoped Token"| pay
    order -->|"Scoped SQL Role"| db
    pay -->|"Scoped SQL Role"| db
    gw -.->|"Structured Auth Events"| siem
    order -.->|"State Change Events"| siem
    pay -.->|"Ledger Audit Events"| siem
```

Diagram-er protita dashed/subgraph border ekta **Trust Boundary** represent kore — mane ek zone theke arek zone e data jekhane privilege ba trust level change hoy:

- **Trust Boundary 1 (Edge Layer):** Public internet theke asha traffic prothom e WAF e volumetric attack ar known exploit signature filter hoy. Tarpor API Gateway TLS terminate kore, rate limit enforce kore, ar caller-er identity verify kore.
- **Trust Boundary 2 (Zero Trust Service Mesh):** Internal network-ke kokhono trusted dhora hoy na. Order Service jokhon Payment Service-ke call kore, tokhon mutual TLS (mTLS) diye duipasher workload identity cryptographically verify hoy, ar request-er sathe scoped authorization token jay.
- **Trust Boundary 3 (Data and Audit Tier):** Even jodi Order Service compromise hoye jay, database role-er permission shudhu specific table-e limited ar Row-Level Security (RLS) cross-tenant data access block kore. Poshapashi shob security-relevant action ekta append-only SIEM pipeline e record hoy jate attacker log muche felte na pare.

## 3. Deep Dive & Working Mechanism

Security architecture design korte gele shat-ta core pillar ekshathe kaj kore. Cholen protita pillar-er inner mechanics, numbers, ar failure behavior step-by-step dekhi.

### 3.1 The CIA Triad (Confidentiality, Integrity, Availability)

Information security-r foundation holo **CIA Triad**. Kono system secure kina, ba kono threat koto dangerous, sheta measure kora hoy ei tinti property-r upor:

1. **Confidentiality (Goponiyota):** Shudhu authorized user ba service data read korte parbe. Enforcement mechanism holo encryption in transit (TLS 1.3), encryption at rest (AES-256-GCM), ar strict access control. Encryption ar key lifecycle details dekhen [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) module e.
2. **Integrity (Obinashota):** Data transit e ba storage e unauthorized bhabe modify hoyni sheta guarantee kora. Enforcement mechanism holo cryptographic signatures (HMAC-SHA256, digital signatures), schema validation, database ACID constraints, ar immutable audit trails. Database consistency guarantees-er jonno dekhen [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation).
3. **Availability (Propyota):** Authorized user-ra jokhon dorkar tokhon system access korte parbe. Enforcement mechanism holo multi-AZ redundancy, DDoS mitigation, rate limiting, circuit breakers, ar graceful load shedding. Network-level protection-er jonno dekhen [Network Security & DDoS Protection](/track-12-security/08-network-security-ddos) ar [Rate Limiting](/track-03-api-design/06-rate-limiting).

Reality holo, shob system e C, I, ar A soman priority pay na — architect hishabe apnake trade-off decide korte hoy:

- **Banking Ledger:** Integrity ar Confidentiality prothom priority. Jodi authorization service down hoy, payment API **fail-closed** korbe (503 return korbe), kintu kokhono unverified transfer allow korbe na — mane Availability sacrifice kore Integrity bachano hoy.
- **Public News CDN:** Availability ar Integrity prothom priority. Article public data tai Confidentiality low, kintu attacker jate headline deface na korte pare (Integrity) ar traffic spike e site down na hoy (Availability) shetai main goal.

CIA-r sathe enterprise system e arekta property khub important: **Non-repudiation (Accountability)** — mane ekjon user ba service ekta action korle sheta cryptographically ba tamper-evident log diye prove kora jabe jate pore keu oshikar korte na pare.

### 3.2 Defense in Depth (Layered Security Controls)

Defense in Depth-er core intuition holo **Swiss Cheese Model**. Protita security control-e kichu chhidro (weakness) thake: WAF zero-day business logic flaw dhorbe na, static analyzer runtime misconfiguration dhorbe na, ar developer ekta endpoint e authorization check bhule jete pare. Jodi apni multiple independent layer stack koren, tahole ek layer-er chhidro diye attacker dhukleo porer layer e atke jabe.

Ekta production web backend e 6-ta independent control layer thake:

1. **Network & Edge Layer:** DDoS scrubbing, WAF managed rules, private subnets, ar default-deny egress firewall.
2. **Transport & Gateway Layer:** TLS 1.3 enforcement, HSTS, strict CORS, ar per-tenant rate limiting.
3. **Identity & Authentication Layer:** Phishing-resistant MFA (WebAuthn/Passkeys), short-lived tokens, ar workload identity. Details-er jonno dekhen [Authentication](/track-12-security/02-authentication) ar [OAuth 2.0 & OpenID Connect](/track-12-security/03-oauth2-and-oidc).
4. **Application & Authorization Layer:** Strict input schema validation, parameterized queries, server-side RBAC/ABAC ownership checks, ar output encoding.
5. **Data Layer:** Envelope encryption (KMS-backed), Row-Level Security (RLS), tokenized PII, ar encrypted backups with separate restore credentials.
6. **Detection & Response Layer:** Centralized structured audit logs, anomaly alerts, ar automated credential revocation.

Latency budget-er dik theke engineers-ra onek shomoy bhabhen layered security system-ke slow kore dibe. Real production numbers dekhen: edge WAF inspection add kore 2ms–5ms, local stateless JWT verification ney under 0.5ms, service-mesh mTLS steady-state overhead add kore 1ms–3ms p99, ar Postgres RLS indexed predicate check add kore under 1ms. Mane 5-ta layer stack korleo total added latency typically **under 10ms p99** thake — ja modern SaaS SLO-r jonno easily acceptable.

### 3.3 Principle of Least Privilege (PoLP) & Separation of Duties

Least Privilege bole: kono human user, microservice, container, ba database account-ke tar current task complete korar jonno **exact minimum permission** dite hobe — ar shei permission **shortest possible duration** er jonno active thakbe.

Production e PoLP char-ta level e enforce kora hoy:

1. **Cloud IAM Scoping:** Kokhono `Action: "s3:*"` ba `Resource: "*"` dewa jabe na. Order service-er jodi shudhu invoice PDF upload korte hoy, tahole tar policy hobe shudhu `s3:PutObject` on `arn:aws:s3:::prod-invoices/orders/*`.
2. **Short-Lived & Just-in-Time (JIT) Access:** Static long-lived IAM access keys (ja 2 bochor rotate hoy na) breach-er no. 1 cause. Modern pattern holo workload identity (AWS IRSA, GCP Workload Identity, SPIFFE/SPIRE) ja 15 minute theke 1 hour TTL-er ephemeral credential issue kore. Production DB debug access-o permanent thakbe na — engineer ticket open korle 30 minute-er JIT read-only session pabe.
3. **Database & OS Layer:** Application DB user-er `DROP TABLE`, `ALTER`, ba `SUPERUSER` privilege thakbe na; schema migration alada CI role diye run hobe. Linux container root (UID 0) e run hobe na, ar shob kernel capabilities (`CAP_NET_RAW`, `CAP_SYS_ADMIN`) drop kora thakbe.
4. **Separation of Duties (SoD):** Kono single person jate code likhe, nijeke approve kore, ar production secret change kore deploy na korte pare. PR approval, CI build signing, ar production promotion alada control gate diye enforce hoy.

Fine-grained permission models (RBAC, ABAC, ReBAC) details e shikhben [Authorization Models](/track-12-security/05-authorization-models) module e.

### 3.4 Zero Trust Architecture (ZTA) Principles

Purono corporate security model chilo **Castle-and-Moat**: outer perimeter (VPN + corporate firewall) strong rakho, ar bhitore dhuke gele shob service ar laptop-ke trusted dhoro. Cloud, Kubernetes, SaaS, ar remote work-er juge ei model completely broken. Ekjon employee-r laptop phish hole, ba public-facing ekta pod e RCE (Remote Code Execution) hole, attacker internal flat network e kono badha charai database, Redis, ar internal admin panel access kore fele.

**Zero Trust** (formalized in NIST SP 800-207) ei assumption ulte dey: *"Network location kono trust signal na. Never trust, always verify."* Er tinta core pillar ache:

1. **Verify Explicitly:** Protita API call — public client theke ashuk ba internal microservice theke — strong cryptographic identity, authorization policy, ar request context (token scope, expiration, device/workload attestation) diye verify korte hobe. IP allowlist ekla authentication na.
2. **Use Least Privilege Access:** Caller authentic holeo tar scope strict thakbe. Billing service authentic, kintu she user password hash table read korte parbe na.
3. **Assume Breach:** Design korar shomoy dhorei nin je ekta container ba credential already compromised. Tai micro-segmentation (Kubernetes `NetworkPolicy`), east-west encryption (mTLS via Envoy/Istio/Linkerd), ar anomaly telemetry mandatory. Service mesh mTLS mechanics-er jonno dekhen [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) ar token lifecycle-er jonno [JWTs & Session Management](/track-12-security/04-jwt-and-session-management).

### 3.5 STRIDE Threat Modeling (Step-by-Step)

Threat modeling mane code lekhar age systematic bhabe chinta kora: *"Ekjon smart attacker ei architecture-ke kivabe bhangbe?"* Industry standard framework holo Adam Shostack-er 4-question loop ar Microsoft-er **STRIDE** taxonomy.

#### The 4-Question Threat Modeling Loop

1. **What are we working on?** System-er Data Flow Diagram (DFD) draw korun — external entities, processes, data stores, data flows, ar **trust boundaries** mark korun.
2. **What can go wrong?** Protita trust boundary crossing e STRIDE categories apply korun.
3. **What are we going to do about it?** Protita valid threat-er jonno concrete mitigation design korun (prevent, detect, or accept with documented risk sign-off).
4. **Did we do a good enough job?** Design change hole diagram update korun ar mitigation test/ticket verify korun.

#### STRIDE Breakdown & Mitigations

| Letter | Threat | Violates | Concrete Backend Example | Primary Mitigation |
|---|---|---|---|---|
| **S** | **Spoofing** | Authentication | Attacker forges JWT or replays stolen session cookie | Asymmetric JWT verification (RS256/EdDSA), mTLS, MFA |
| **T** | **Tampering** | Integrity | Attacker alters `price_cents` in webhook payload or DB row | HMAC signature verification, TLS 1.3, server-side price lookup |
| **R** | **Repudiation** | Non-repudiation | Admin deletes user record and claims system bug | Immutable append-only audit log with actor ID and request hash |
| **I** | **Information Disclosure** | Confidentiality | API returns raw SQL stack trace or another tenant's invoice | Generic error messages, RLS, field-level allowlist serialization |
| **D** | **Denial of Service** | Availability | Attacker sends 10MB deeply nested JSON exhausting CPU | Request body size limit (e.g. 1MB), rate limiting, strict timeouts |
| **E** | **Elevation of Privilege** | Authorization | Regular user calls `PATCH /api/v1/users/42` with `role: admin` | Server-side RBAC/ABAC checks, strict DTO allowlists (prevent mass assignment) |

Web-specific exploit patterns (SQLi, SSRF, IDOR/BOLA, XSS) details e cover kora ache [Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp) module e.

#### Prioritizing Threats Without Analysis Paralysis

Threat modeling session e 40-ta potential threat ber hote pare; shob ekshathe fix kora possible na. Protita finding-ke **Impact x Likelihood** (ba CVSS v4.0 score) diye rank korun:

- **Critical / High (Fix before launch):** Unauthenticated RCE, cross-tenant data leak, missing webhook signature verification, hardcoded production secrets.
- **Medium (Fix in next sprint):** Missing rate limit on low-cost authenticated search endpoint, verbose non-sensitive server header.
- **Low / Accepted Risk:** Theoretical attack requiring physical datacenter access; document the decision in the ADR (Architecture Decision Record).

### 3.6 Attack Surface Reduction

Attack surface holo shob entry point, network port, API route, third-party package, ar runtime binary jekhane diye attacker system-er sathe interact korte pare. Simple rule: **je code, port, ba binary exist kore na, shetake exploit kora jay na.**

Production system e attack surface komanor char-ta high-leverage technique:

1. **Network Surface:** Databases (PostgreSQL 5432, Redis 6379), internal admin panels, ar message brokers kokhono public IP pabe na. Kubernetes e default-deny `NetworkPolicy` lagan — shudhu explicitly allowed pod-to-pod flow ar required egress (jemon payment provider API) open thakbe. Egress filtering khub critical: attacker RCE peleo jodi outbound internet blocked thake, she reverse shell ba malware download korte parbe na.
2. **Container & OS Surface:** Production container e `ubuntu` ba full `node:20` image na use kore **distroless** (`gcr.io/distroless/nodejs20-debian12`) ba Go-er jonno `scratch` image use korun. Ete container-er bhitore `/bin/sh`, `curl`, `wget`, `nc` kichui thake na. `readOnlyRootFilesystem: true` set korle attacker disk e binary drop korte pare na. Container hardening details dekhen [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) ar [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) module e.
3. **API & Application Surface:** Production build e Swagger UI, GraphQL introspection, pprof debug endpoint, ar verbose error stack trace disable korun. Unused HTTP methods (`TRACE`, `OPTIONS` where unneeded) ar legacy v1 endpoints decommission korun.
4. **Dependency Surface:** Protita npm/Go/PyPI package apnar attack surface baray. Unused packages prune korun, lockfile commit korun, ar automated vulnerability scanning run korun — details dekhen [Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance).

### 3.7 Security in the SDLC (Shift-Left / DevSecOps)

Security jodi shudhu release-er ager raate ekta annual penetration test hoy, tahole deploy speed-er sathe sheta kokhonoi match korbe na. **Secure SDLC (Shift-Left Security)** mane software lifecycle-er protita stage e lightweight, automated security gate integrate kora:

```mermaid
flowchart LR
    plan["1. Design (RFC + STRIDE)"] --> code["2. Code (Pre-Commit Secrets)"]
    code --> build["3. CI Build (SAST + SCA)"]
    build --> pkg["4. Package (SBOM + Image Scan)"]
    pkg --> stage["5. Staging (DAST + Policy Gate)"]
    stage --> ops["6. Production (SIEM + Incident Response)"]
```

Protita stage e ki hoy dekhen:

1. **Design (RFC / Architecture Review):** New payment flow, auth change, ba public API design korar shomoy 30–60 minute-er lightweight STRIDE session korun. Output hobe ekta 1-page threat table directly inside the RFC.
2. **Code (IDE & Pre-Commit):** Developer laptop e `gitleaks` ba `trufflehog` pre-commit hook run hoy jate AWS key ba DB password git history-te commit howar agei block hoy.
3. **CI Build (SAST & SCA):** Pull Request open korlei **SAST** (Static Application Security Testing, jemon Semgrep ba CodeQL) source code scan kore SQL injection, unsafe deserialization, ba hardcoded secret dhore. **SCA** (Software Composition Analysis, jemon Trivy ba Dependabot) lockfile-er known CVEs check kore.
4. **Package & Supply Chain:** CI pipeline container image build kore Trivy/Grype diye OS CVE scan kore, **SBOM** (Software Bill of Materials) generate kore, ar Cosign diye image cryptographically sign kore.
5. **Staging Verification (DAST & Policy-as-Code):** **DAST** (Dynamic Application Security Testing, jemon OWASP ZAP) running staging API-ke black-box probe kore missing security headers, auth bypass, ba CORS misconfiguration khunje ber kore. OPA/Kyverno admission controller block kore non-compliant Kubernetes YAML (jemon `runAsRoot: true`).
6. **Production Operations:** Structured security audit logs SIEM e stream hoy ([Logging](/track-13-observability/02-logging)), runtime anomaly alert trigger hoy, ar kono security incident hole structured response ar postmortem hoy ([Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)).

## 4. Practical Examples (Code / SQL / Config)

Theory to clear holo — ebar dekhi Defense in Depth, Least Privilege, Zero Trust, ar Attack Surface Reduction kivabe production-ready Kubernetes YAML, PostgreSQL SQL, ar TypeScript code e implement kora hoy.

### Example 1: Kubernetes Zero Trust & Attack Surface Reduction (YAML)

Ei Kubernetes manifest duita critical control enforce kore: (1) container runtime hardening (non-root, read-only root filesystem, drop all Linux capabilities), ar (2) default-deny + explicit allow `NetworkPolicy` jate compromised pod internal network e lateral movement ba internet e reverse shell open korte na pare.

```yaml
# Hardened Deployment: minimal attack surface + least privilege container runtime
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-service
  namespace: payments-prod
spec:
  replicas: 3
  selector:
    matchLabels:
      app: payment-service
  template:
    metadata:
      labels:
        app: payment-service
    spec:
      # Disable automatic mounting of Kubernetes API token unless strictly needed
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: payment-api
          # Pin immutable digest of distroless image (no shell, curl, or package manager)
          image: ghcr.io/acme/payment-service@sha256:4f8a9c1b2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a
          ports:
            - containerPort: 8443
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop:
                - ALL
          resources:
            limits:
              cpu: "500m"
              memory: "256Mi"
            requests:
              cpu: "100m"
              memory: "128Mi"
          volumeMounts:
            # Explicit writable tmpfs only where strictly required
            - name: tmp-dir
              mountPath: /tmp
      volumes:
        - name: tmp-dir
          emptyDir:
            sizeLimit: 32Mi
---
# Zero Trust Micro-Segmentation: deny all traffic by default, then allow exact flows
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: payment-service-zero-trust
  namespace: payments-prod
spec:
  podSelector:
    matchLabels:
      app: payment-service
  policyTypes:
    - Ingress
    - Egress
  ingress:
    # Only order-service in the same cluster may call port 8443
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: orders-prod
          podSelector:
            matchLabels:
              app: order-service
      ports:
        - protocol: TCP
          port: 8443
  egress:
    # Allow DNS resolution to CoreDNS only
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
    # Allow database connection strictly to internal Postgres CIDR on port 5432
    - to:
        - ipBlock:
            cidr: 10.20.4.15/32
      ports:
        - protocol: TCP
          port: 5432
```

Kheyali korun: `automountServiceAccountToken: false` dewar karone pod compromise holeo attacker Kubernetes API server-er credential churi korte parbe na. Ar `egress` rule shudhu CoreDNS ar exact Postgres IP (`10.20.4.15/32`) allow koray kono outbound data exfiltration ba reverse shell immediate network layer e block hoye jabe.

### Example 2: PostgreSQL Least Privilege & Fail-Closed Tenant Isolation (SQL)

Application developer jodi bhul kore ekta query-te `WHERE tenant_id = $1` dite bhule jay, tahole cross-tenant Information Disclosure (STRIDE **I**) hoye jay. Defense in Depth-er jonno amra PostgreSQL 16 e least-privilege role ar **Row-Level Security (RLS)** diye database boundary-tei fail-closed protection boshabo.

```sql
-- 1. Create a dedicated, non-privileged runtime role for the payment service
-- Never grant SUPERUSER, CREATEDB, CREATEROLE, or table ownership to app roles
CREATE ROLE payment_app_role LOGIN
  PASSWORD 'REPLACE_VIA_SECRET_MANAGER_ROTATION'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT
  CONNECTION LIMIT 50;

-- 2. Revoke default public schema permissions to reduce attack surface
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO payment_app_role;

-- 3. Create invoices table owned by a separate migration role (Separation of Duties)
CREATE TABLE public.invoices (
  invoice_id   UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  status       TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'void')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Grant exact minimum table privileges (no DELETE or TRUNCATE allowed for app role)
GRANT SELECT, INSERT, UPDATE (status) ON public.invoices TO payment_app_role;

-- 5. Enable Row-Level Security (RLS) so database enforces tenant boundary
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices FORCE ROW LEVEL SECURITY;

-- Fail-closed policy: if app.current_tenant_id is unset or invalid, 0 rows match
CREATE POLICY invoices_tenant_isolation
  ON public.invoices
  FOR ALL
  TO payment_app_role
  USING (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::UUID
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::UUID
  );

-- 6. Supporting index so RLS predicate stays fast (< 1ms) under production load
CREATE INDEX idx_invoices_tenant_created
  ON public.invoices (tenant_id, created_at DESC);
```

Ekhane tinti security principle ekshathe kaj korche: (1) `payment_app_role` shudhu `status` column update korte pare, `amount_cents` ba `tenant_id` tamper korte pare na, ar `DELETE` korar power nei (Least Privilege + Integrity); (2) `NULLIF(current_setting(...), '')` fail-closed bhabe kaj kore — connection pool theke `SET LOCAL app.current_tenant_id = '...'` set korte bhule gele query shob tenant-er data return na kore `0 rows` return korbe; (3) table ownership migration role-er kache thakay app role RLS policy disable korte parbe na.

### Example 3: Trust-Boundary Enforcement & Tamper-Evident Audit Middleware (TypeScript)

STRIDE-er **Tampering**, **Repudiation**, ar **Elevation of Privilege** defend korar jonno niche ekta production-style TypeScript trust-boundary guard dekhano holo. Eta request verify kore, strict DTO allowlist enforce kore, fail-closed authorization check chalay, ar HMAC-chained audit log write kore.

```ts
import crypto from "node:crypto";

// Named constants avoid magic values across security boundaries
const MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB limit mitigates payload DoS
const ALLOWED_ROLES_FOR_REFUND = new Set<string>(["billing_admin", "support_lead"]);

export interface VerifiedActor {
  readonly userId: string;
  readonly tenantId: string;
  readonly role: string;
  readonly sessionId: string;
}

export interface RefundRequestDTO {
  readonly invoiceId: string;
  readonly reason: string;
}

export interface AuditRecord {
  readonly eventId: string;
  readonly timestamp: string;
  readonly actorId: string;
  readonly tenantId: string;
  readonly action: string;
  readonly resourceId: string;
  readonly outcome: "ALLOW" | "DENY";
  readonly prevHash: string;
  readonly recordMac: string;
}

export class TamperEvidentAuditLogger {
  private lastHash = "GENESIS";

  constructor(private readonly hmacSecret: Buffer) {
    if (hmacSecret.length < 32) {
      throw new Error("Audit HMAC secret must be at least 256 bits (32 bytes)");
    }
  }

  public append(
    actor: VerifiedActor,
    action: string,
    resourceId: string,
    outcome: "ALLOW" | "DENY"
  ): AuditRecord {
    const timestamp = new Date().toISOString();
    const eventId = crypto.randomUUID();

    // Canonical payload binds actor, action, outcome, and chain link together
    const canonical = [
      eventId,
      timestamp,
      actor.userId,
      actor.tenantId,
      action,
      resourceId,
      outcome,
      this.lastHash,
    ].join("|");

    // HMAC-SHA256 prevents silent deletion or alteration of audit history
    const recordMac = crypto
      .createHmac("sha256", this.hmacSecret)
      .update(canonical)
      .digest("hex");

    const record: AuditRecord = {
      eventId,
      timestamp,
      actorId: actor.userId,
      tenantId: actor.tenantId,
      action,
      resourceId,
      outcome,
      prevHash: this.lastHash,
      recordMac,
    };

    this.lastHash = recordMac;
    return record;
  }
}

// Strict allowlist parser prevents mass assignment and oversized payloads
export function parseRefundRequest(rawBody: string): RefundRequestDTO {
  if (Buffer.byteLength(rawBody, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new Error("Payload exceeds security size limit");
  }

  const parsed: unknown = JSON.parse(rawBody);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Invalid request body");
  }

  const candidate = parsed as Record<string, unknown>;
  const invoiceId = candidate.invoiceId;
  const reason = candidate.reason;

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof invoiceId !== "string" || !uuidPattern.test(invoiceId)) {
    throw new Error("Invalid invoiceId format");
  }
  if (typeof reason !== "string" || reason.trim().length < 5 || reason.length > 300) {
    throw new Error("Refund reason must be between 5 and 300 characters");
  }

  // Return strictly whitelisted fields only — extra fields like amount or status are dropped
  return { invoiceId, reason: reason.trim() };
}

export function authorizeRefundBoundary(
  actor: VerifiedActor | undefined,
  rawBody: string,
  auditLogger: TamperEvidentAuditLogger
): { dto: RefundRequestDTO; audit: AuditRecord } {
  // Fail-closed: missing verified identity always rejects immediately
  if (!actor) {
    throw new Error("Unauthorized");
  }

  const dto = parseRefundRequest(rawBody);

  if (!ALLOWED_ROLES_FOR_REFUND.has(actor.role)) {
    const denyAudit = auditLogger.append(actor, "INVOICE_REFUND", dto.invoiceId, "DENY");
    // Log denyAudit asynchronously to SIEM before throwing generic client error
    console.warn(JSON.stringify(denyAudit));
    throw new Error("Forbidden");
  }

  const allowAudit = auditLogger.append(actor, "INVOICE_REFUND", dto.invoiceId, "ALLOW");
  return { dto, audit: allowAudit };
}
```

Ei pattern e kichu subtle production guard ache: `parseRefundRequest` 64 KB size limit enforce kore (DoS defense), strict UUID regex check kore, ar shudhu `invoiceId` ar `reason` extract kore — tai client jodi extra `"amount_cents": 1` ba `"role": "admin"` pathay, sheta silent bhabe drop hoye jay. Ar `TamperEvidentAuditLogger` protita event-ke ager event-er HMAC-er sathe chain kore dey, jate attacker log database theke majhkhaner ekta line delete korlei hash chain break hoye dhora pore (Non-repudiation).

## 5. System Designer's Trade-offs

Security architecture kokhonoi "maximum controls everywhere" na; eta **risk reduction vs engineering velocity, operational complexity, ar latency budget**-er balance. Niche five common approaches compare kora holo:

| Approach | Blast Radius on Breach | Latency & Ops Overhead | Implementation Effort | Best Fit |
|---|---|---|---|---|
| **Perimeter-Only (Castle-and-Moat)** | Very High (flat internal network) | Very Low (under 2ms edge) | Low | Legacy isolated intranets, disposable dev sandboxes |
| **Defense in Depth (Layered Core Controls)** | Medium-Low (independent stopgates) | Low (3ms–10ms total p99) | Medium | Almost every production SaaS, e-commerce, and API backend |
| **Full Zero Trust Architecture (ZTA + mTLS Mesh)** | Very Low (per-workload micro-segmentation) | Medium (service mesh CPU/RAM + 2ms–5ms p99) | High | Regulated fintech, healthcare, multi-team microservices |
| **Lightweight STRIDE (RFC-Driven)** | Prevents design flaws early | Zero runtime latency | Low (30–60 min/feature) | Fast-moving engineering teams shipping weekly features |
| **Heavy Formal Threat Modeling & Compliance Audits** | Very Low (exhaustive coverage) | High review cycle friction | Very High | Banking core systems, defense, SOC2/ISO27001/PCI-DSS audits |

### When to use

- **Defense in Depth + Least Privilege:** Day 1 thekei protita production service e mandatory. Non-root containers, scoped IAM/DB roles, TLS 1.3, ar automated secret scanning-er cost almost zero, kintu risk 90% komiye dey.
- **Lightweight STRIDE Threat Modeling:** Jokhon kono notun authentication flow, payment integration, third-party webhook, multi-tenant data boundary, ba public API design korben.
- **Full Zero Trust (mTLS + Micro-segmentation):** Jokhon apnar system e 10+ microservices thake, sensitive PII/financial data process hoy, ba multi-tenant isolation SLA contractual requirement hoy.

### When NOT to use

- **Full Service Mesh mTLS on a 2-Person Pre-MVP Monolith:** Jodi apni single modular monolith + single managed Postgres run koren, tahole Istio + SPIRE deploy korle operational complexity ar debugging pain bere jabe kintu proportional security gain hobe na. Tar cheye TLS + private VPC + strict IAM + Postgres RLS onek better ROI dey.
- **Multi-Week Formal Security Committee for Low-Risk UI Changes:** Protita CSS change ba static marketing page e heavy threat modeling bosale engineers process bypass korte shuru korbe. Scope threat modeling strictly to trust-boundary changes.

### Pros

- Design stage e vulnerability dhora poray remediation cost 10x–30x kome jay.
- Layered controls ar Zero Trust blast radius chhoto rakhe, tai ekta bug full outage ba company-wide breach e porinoto hoy na.
- Automated DevSecOps gates security-ke manual bottleneck theke repeatable engineering habit e convert kore.

### Cons

- Over-engineered Zero Trust policies misconfigured hole legitimate microservice traffic block kore self-inflicted outages toiri korte pare.
- Strict Least Privilege ar JIT access workflows dev experience slow korte pare jodi self-service automation na thake.
- False-positive heavy SAST/DAST rules developers-der moddhe alert fatigue toiri kore.

### Alternatives

- **PASTA (Process for Attack Simulation and Threat Analysis):** 7-stage risk-centric threat modeling methodology; STRIDE-er cheye business impact ar attacker ROI-er upor beshi focus kore (large enterprises e popular).
- **LINDDUN:** Privacy-focused threat modeling framework (Linkability, Identifiability, Non-repudiation, Detectability, Disclosure, Unawareness, Non-compliance) — GDPR-heavy consumer apps-er jonno STRIDE-er complementary alternative.
- **Attack Trees:** Root node e ekta attacker goal ("Steal customer card data") rekhe AND/OR branch diye concrete attack path map kora — complex physical-plus-digital systems e khub useful.
- **OWASP ASVS (Application Security Verification Standard):** Threat modeling-er pashapashi concrete L1/L2/L3 verification checklist hishabe use kora jay.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real production systems e security failures beshirbhag shomoy exotic zero-day exploit-er karone hoy na — hoy boring, predictable architecture pitfalls theke.

### Pitfall 1: Wildcard IAM & Shared Database Superuser ("Works in Staging" Syndrome)

- **Symptom:** Staging e permission error dekha deway developer `Action: "*"` ba Postgres `SUPERUSER` role use kore deploy kore dey ar pore ar tight kore na.
- **Root Cause:** Tight IAM policy ar DB grants manually likhte time lage, ar CI pipeline e least-privilege policy linter nai.
- **Fix:** Service-specific IAM role Terraform/IaC diye define korun (zero wildcard resources), CI-te OPA/Checkov policy gate lagan ja `Action: "*"` merge block korbe, ar app runtime role theke `SUPERUSER`, `DROP`, ar `ALTER` privilege strictly revoke korun.

### Pitfall 2: Fail-Open Security Controls on Dependency Timeout

- **Symptom:** Redis rate limiter ba external Policy Decision Point (PDP) 200ms timeout korle middleware error catch kore `next()` call kore dey, fole outage-er shomoy unauthenticated ba unlimited traffic backend e dhuke pore.
- **Root Cause:** Availability bachate giye security middleware ke fail-open design kora hoyeche without separating critical auth from non-critical controls.
- **Fix:** Authentication ar Authorization controls **always fail-closed** (return `401`/`403`/`503`) hote hobe. Shudhu non-critical heuristics (jemon soft bot scoring) fallback mode e degrade hote pare, shetao explicit circuit breaker ar high-priority alert shoho.

### Pitfall 3: One-Time "Checkbox" Threat Models That Go Stale

- **Symptom:** Launch-er age ekta 15-page threat model doc banano hoyechilo, kintu 6 mash por new webhook, GraphQL endpoint, ar S3 export feature add howar por doc update hoyni — ar exact oi new webhook diyei breach holo.
- **Root Cause:** Threat modeling ke annual compliance document hishabe dekha hoyeche, living design habit hishabe na.
- **Fix:** Threat model diagram-ke repository-r bhitore Markdown/Mermaid file hishabe version-control korun ar RFC template e mandatory 5-minute "Trust Boundary Changes & STRIDE Delta" section add korun.

### Pitfall 4: Unsegmented Egress Turning Minor RCE into Full Exfiltration

- **Symptom:** Ekta third-party PDF rendering library-te RCE vulnerability exploit kore attacker container theke environment variable dump kore nijer external server e `curl` diye pathiye dey.
- **Root Cause:** Ingress firewall tight chilo kintu outbound (egress) traffic `0.0.0.0/0` open chilo, ar container image e `curl` + `/bin/sh` installed chilo.
- **Fix:** Distroless/minimal container image use korun, `readOnlyRootFilesystem: true` set korun, ar Kubernetes `NetworkPolicy` / VPC egress proxy diye default-deny egress enforce korun (shudhu explicitly allowlisted external endpoints permit korun).

### Pitfall 5: Alert Fatigue & Unstructured Audit Logs Breaking Non-Repudiation

- **Symptom:** Security incident-er por forensics team 40 GB raw text log ghete-o ber korte pare na kon admin user kon timestamp e customer data export korechilo; ar SAST pipeline 300-ta low-severity warning deway team shob alert mute kore rekheche.
- **Root Cause:** Audit logs structured JSON format e actor/tenant/resource/outcome field chara lekha hoyeche, ar CI gates high-confidence findings filter na kore shob warning e build fail koreche.
- **Fix:** Security audit logs separate append-only SIEM stream e structured schema + HMAC integrity chain shoho pathan; CI SAST/SCA gate shudhu High/Critical verified rules e block korbe ar medium findings backlog ticket hishabe track hobe.

### 1-Minute Cheat Sheet

- **CIA Triad:** Confidentiality (prevent unauthorized reads), Integrity (prevent/detect unauthorized writes), Availability (keep service reachable) — explicit trade-offs decide whether a control fails closed or fails open.
- **Defense in Depth:** Stack independent controls (WAF, TLS/Gateway, AuthN/AuthZ, mTLS, RLS, SIEM) so no single bug causes a full breach; total layered latency stays under 10ms p99.
- **Least Privilege (PoLP):** Exact minimum permissions, shortest possible TTL (15m–1h ephemeral tokens), no wildcard IAM `*`, no app `SUPERUSER`, and Separation of Duties across code, review, and deploy.
- **Zero Trust (NIST SP 800-207):** Network location is never a trust signal — verify explicitly on every hop, enforce least privilege, and assume breach via micro-segmentation and mTLS.
- **STRIDE Taxonomy:** Spoofing (AuthN), Tampering (Integrity), Repudiation (Audit Logs), Information Disclosure (Confidentiality), Denial of Service (Availability), Elevation of Privilege (AuthZ).
- **Trust Boundaries First:** In threat modeling, draw the Data Flow Diagram and inspect every arrow crossing a trust boundary — that is where 80% of critical architectural bugs live.
- **Attack Surface Reduction:** Eliminate what you do not need — private DB subnets, default-deny ingress/egress `NetworkPolicy`, distroless non-root containers, read-only root filesystems, and disabled production debug routes.
- **Fail-Closed Auth:** Authentication and authorization checks must always fail closed on errors or timeouts; never silently bypass security checks during downstream outages.
- **Shift-Left Secure SDLC:** Catch design flaws in RFC STRIDE reviews (1x cost), block secrets at pre-commit, run SAST/SCA/SBOM in CI, verify running apps with DAST in staging, and monitor tamper-evident audit logs in production.
- **Living Security Artifacts:** Keep lightweight threat models version-controlled alongside code and update them whenever a new trust boundary, external integration, or data flow is introduced.
