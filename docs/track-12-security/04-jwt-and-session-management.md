---
title: "JWTs & Session Management"
description: "Production patterns for JWT signing, validation, revocation, refresh token rotation, cookie security flags, and safe browser storage."
---

# JWTs & Session Management

> User login korar por protita HTTP request e tar identity kivabe safe ar fast bhabe verify korben — stateful session naki stateless JWT, token revoke korben kivabe, ar browser e token kothay rakhle XSS/CSRF theke bachben, ei module e sob production detail shikhben.

**Prerequisites:** [Authentication](/track-12-security/02-authentication) · [OAuth 2.0 & OpenID Connect](/track-12-security/03-oauth2-and-oidc) · [TLS & HTTPS](/track-02-networking/05-tls-and-https)

## 1. Core Intuition & Problem Statement

HTTP protocol by design **stateless**. Mane holo, apni `POST /login` e password ba passkey diye authenticate korar 200ms por jokhon `GET /api/orders` pathan, server kintu mone rakhe na ei duita request eki user theke esheche. Protibar database e password hash check kora impossible — ekta Argon2id hash verify kortei 50–150ms CPU time lage, jar mane 10,000 RPS traffic e apnar auth servers instant choke kore jabe.

Ei problem solve korar jonno amra **session management** use kori: user ekbar prove korbe she ke ([Authentication](/track-12-security/02-authentication)), ar tarpor server take ekta temporary credential debe ja protita subsequent request e pathano hobe.

Real-world analogy bhaben: apni ekta tech conference e dhukchen. Registration desk e apnar national ID ar ticket check kore tara apnake ekta wristband ba badge dey. Protita session hall e dhokar shomoy guard ar apnar passport check kore na — shudhu badge dekhe. Ekhane duita design choice ache:

1. **Stateful Opaque Session (Reference Token):** Badge e shudhu ekta random 128-bit ID (`sid=9f8a2c...`) lekha thake. Guard protibar wireless scanner diye central database (Redis) e check kore ei ID valid kina ar user ki banned kina.
2. **Stateless JWT (Self-Contained Token):** Badge e user er `sub`, `role`, `tenant_id`, ar `exp` plain-readable format e print kora thake, ar niche organizer er cryptographic signature thake. Guard scanner charai public key diye signature verify kore 0.05ms e decision nite pare.

### What Breaks Without Proper Session & Token Design

Production system e session management thik na hole tin dhoroner catastrophic incident hoy:

- **Unrevocable Stolen Tokens:** Ekta team 30-day stateless JWT issue korlo ar kono revocation path rakhlo na. Employee fired holo ba user password reset korlo, kintu ager stolen JWT diye attacker aro 29 din API call korte thaklo.
- **XSS-Based Mass Account Takeover:** Frontend engineer `localStorage` e access ar refresh token duitai store korlo. Ekta third-party analytics script compromise hoye XSS inject korar sathe sathe 50,000 active user er token exfiltrate hoye gelo.
- **Session Store Bottleneck:** Microservices architecture e 40 ta service protita internal hop e central auth database e synchronous session lookup korche. Auth DB p99 latency 8ms theke 450ms e jump korlo ar puro platform cascade-fail korlo.

Modern production systems — Stripe, GitHub, Auth0, Slack, Netflix — shudhu pure stateful ba pure stateless e atke thake na. Tara hybrid architecture chalay: browser er jonno `HttpOnly` cookie (often via a BFF layer), short-lived asymmetric JWTs (5–15 minutes), rotating refresh tokens with reuse detection, ar targeted Redis revocation.

## 2. Architecture & Visual Diagram

Production web ar mobile app e token lifecycle kivabe edge gateway, auth service, Redis, ar Postgres er moddhe flow kore ta niche dekhen. Browser direct long-lived token JavaScript e hold kore na; **Backend-for-Frontend (BFF)** ba `HttpOnly` refresh cookie pattern use kore.

```mermaid
flowchart LR
    Browser["Browser Client (SPA)"] -->|"Cookie: __Host-rt"| Gateway["API Gateway / BFF"]
    Mobile["Mobile App (Keychain)"] -->|"Bearer JWT"| Gateway

    Gateway -->|"1. Fetch JWKS (Cached)"| AuthSvc["Auth Service"]
    Gateway -->|"2. Check jti / revoked_before"| Redis["Redis Revocation Store"]
    Gateway -->|"3. Forward Verified Claims"| OrderSvc["Order Microservice"]
    Gateway -->|"4. Forward Verified Claims"| BillingSvc["Billing Microservice"]

    AuthSvc -->|"Sign EdDSA / RS256"| KMS["KMS / HSM Signing Key"]
    AuthSvc -->|"Rotate Refresh Family"| PG["PostgreSQL 16 (Token Families)"]
    AuthSvc -->|"Publish Revocation TTL"| Redis
```

### Diagram Walkthrough

1. **Public Key Verification at the Edge:** [API Gateway](/track-02-networking/07-proxies-and-api-gateways) Auth Service er `/.well-known/jwks.json` endpoint theke public keys fetch kore local memory te cache kore (e.g., 5–15 min TTL, plus cache-miss refresh on unknown `kid`). Protita API request e gateway local CPU te signature verify kore (~50 microseconds for EdDSA).
2. **Fast Revocation Check:** Pure stateless verify korar por high-risk endpoint (ba every request if latency budget allows 0.5–1ms) e gateway [Redis](/track-07-caching/04-redis-deep-dive) e check kore ei `jti` denylist e ache kina ba user er `revoked_before` timestamp token er `iat` er cheye boro kina.
3. **Refresh Rotation in Postgres:** Access token 10–15 minute por expire hole client `/auth/refresh` call kore. Auth Service PostgreSQL e atomic transaction diye refresh token rotate kore, reuse detect korle puro token family revoke kore, ar notun short-lived access JWT issue kore.
4. **Signing Key Isolation:** Private signing keys Auth Service er env file e hardcoded thake na — [KMS / Secrets Manager](/track-12-security/07-encryption-secrets-management) theke load hoy ba rotation schedule onujayi change hoy, jar fole key leak risk kome.

## 3. Deep Dive & Working Mechanism

### 3.1 JWT Structure & Signing Algorithms (HS256 vs RS256 vs EdDSA)

Ekta **JWS (JSON Web Signature)** format er JWT tinti Base64URL-encoded part diye toiri, dot (`.`) diye separated: `header.payload.signature`.

- **Header:** Signing algorithm (`alg`), token type (`typ`, e.g. `at+jwt` per RFC 9068), ar key identifier (`kid`) thake.
- **Payload (Claims):** Registered claims (`iss`, `sub`, `aud`, `exp`, `nbf`, `iat`, `jti`) ar minimal custom claims (`tenant_id`, `scope`). **Crucial rule:** Base64URL encoding encryption na — je keu payload decode kore porte pare. Tai JWT te password, PII, credit card, ba internal secret kokhono rakhben na. Encryption lagle **JWE (JSON Web Encryption)** use korte hoy, kintu 99% API auth e TLS + JWS enough.
- **Signature:** `Sign(Base64URL(header) + "." + Base64URL(payload), key)`. Payload er ekta single bit change korleo signature verification fail korbe.

JWT size choto rakha critical: protita HTTP request er `Authorization` header e token pathano hoy. Ekta lean EdDSA JWT ~280–450 bytes hoy; kintu jodi apni 50 ta permission string payload e dhokan, size 4–8 KB hoye jabe ar Nginx/ALB default 8 KB header limit hit kore `431 Request Header Fields Too Large` error debe. Fine-grained permissions handle korar pattern [Authorization Models](/track-12-security/05-authorization-models) e cover kora ache.

#### Signing Algorithm Comparison

| Algorithm | Crypto Primitive | Key Model | Signature Size | Verify Speed (approx.) | Best Production Use Case |
|---|---|---|---|---|---|
| **HS256** | HMAC-SHA256 | Symmetric (shared secret) | 32 bytes | ~5 µs | Single monolith where issuer and verifier are the exact same service |
| **RS256** | RSASSA-PKCS1-v1_5 + SHA-256 (2048-bit) | Asymmetric (private/public) | 256 bytes | ~60 µs | Legacy enterprise IdPs, broad OIDC compatibility |
| **ES256** | ECDSA P-256 + SHA-256 | Asymmetric (private/public) | 64 bytes | ~90 µs | Compact asymmetric tokens when EdDSA is unsupported by a verifier |
| **EdDSA** | Ed25519 (RFC 8037) | Asymmetric (private/public) | 64 bytes | ~40 µs | Modern default for microservices and high-RPS API gateways (2025+) |

**Keno microservices e HS256 dangerous:** HS256 e je service token verify korte pare, shei eki shared secret diye token **forge** o korte pare. Apnar 30 ta microservice e jodi eki HMAC secret distribute kora thake, ekta low-privilege notification service compromise holei attacker arbitrary admin JWT mint korte parbe.

Asymmetric algorithm (**EdDSA** ba **RS256**) e shudhu Auth Service er kache private key thake; baki sob service public key (JWKS) diye verify kore. **EdDSA (Ed25519)** modern greenfield system er best choice karon:
1. Signature size RS256 er 256 bytes er tulonay matro 64 bytes (4x smaller).
2. Deterministic signing — ECDSA er moto weak RNG (`k` nonce reuse) er karone private key leak howar risk nei.
3. Constant-time implementation timing side-channel attacks resist kore ar signing speed RS256 er cheye 10–20x faster (~30 µs vs ~600 µs).

### 3.2 Production JWT Validation Checklist

Signature valid howa mane token valid howa na. Production verifier e niche deya **10-point validation pipeline** strict order e run korte hoy:

1. **Reject malformed structure & oversized tokens:** Token length cap korun (e.g., max 4,096 bytes) ar exact 3 dot-separated Base64URL segments ache kina check korun before parsing JSON.
2. **Pin allowed algorithms (`algorithms: ['EdDSA']`):** Header er `alg` field kokhono blindly trust korben na. Classic vulnerabilities: `alg: "none"` attack (unsigned token accepted) ar **algorithm confusion attack** (verifier RS256 public key ke HS256 shared secret hishebe treat kore attacker er HMAC signature accept kore ney).
3. **Validate `typ` header:** Access token er jonno explicit `typ: "at+jwt"` (RFC 9068) check korun jate attacker ekta ID Token ba Refresh Token ke Access Token endpoint e replay korte na pare (token confusion attack).
4. **Resolve signing key strictly via trusted JWKS + `kid`:** Header er `jku` (JWK Set URL), `x5u`, ba embedded `jwk` fields **ignore** korun — attacker nijer server er URL diye forged key inject korte pare. Shudhu pre-configured issuer JWKS URI theke `kid` match korun. Unknown `kid` pele rate-limited cache refresh (max once per 30s) chalaben jate DoS na hoy.
5. **Verify cryptographic signature** using constant-time verification.
6. **Check `exp` (Expiration) with bounded clock skew:** Distributed server gulor moddhe NTP drift thake ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Standard clock tolerance **30–60 seconds** rakhen; `exp` missing hole token reject korun.
7. **Check `nbf` (Not Before) & `iat` (Issued At):** `nbf` future e thakle (beyond clock skew) reject korun. `iat` future e 60s er beshi thakleo suspicious — reject korun.
8. **Enforce exact `iss` (Issuer) match:** Multiple environment (`staging` vs `prod`) ba multi-tenant issuer thakle exact string match korun.
9. **Enforce strict `aud` (Audience) match:** Billing API er `aud` jodi `https://api.example.com/billing` hoy, tahole `https://api.example.com/analytics` er jonno issued token ekhane reject hote hobe. `aud` check miss korle ekta compromised low-trust service er token diye high-trust service call kora jay (confused deputy attack).
10. **Check revocation state (`jti` / `revoked_before`):** High-security action (password change, wire transfer, role change) ba logout-sensitive app e Redis revocation layer query korun.

### 3.3 Revocation Strategies: Solving JWT's Hardest Problem

Stateless JWT er biggest weakness holo immediate revocation. User logout korle, account suspend hole, ba permission downgrade hole existing valid JWT kivabe invalidate korben? Production e 4 ta proven strategy ache:

1. **Short-Lived Access Tokens (5–15 minutes) + Refresh Token Revocation:**
   Sobcheye common baseline. Access token TTL 5–10 minutes rakhen. Logout ba ban hole server database theke refresh token delete kore. Worst-case exposure window max 5–10 minutes. Ete 95% consumer app e extra per-request Redis lookup lage na.
2. **Redis `jti` Denylist (Blacklist) with Auto-Expiring TTL:**
   Logout korar shomoy current access token er unique `jti` (UUIDv7) Redis e `SETEX bl:<jti> <remaining_ttl_sec> 1` diye save korun. Token er remaining lifetime sesh hole Redis automatically key evict kore dey.
   - **Memory math:** 100,000 active logouts within a 15-minute window × ~100 bytes per Redis entry = matro **~10 MB RAM**. Tiny footprint, sub-millisecond (`< 0.5ms`) lookup.
3. **User-Level `revoked_before` Epoch Timestamp (Global Logout / Password Reset):**
   User jokhon "Log out of all devices" click kore ba password reset kore, tokhon tar sob device er `jti` khuje ber kora mushkil. Tar cheye Redis e `SET user:revoked:<user_id> <unix_now> EX 900` (TTL = max access token lifetime) store korun. Verifier check korbe: `if token.iat < revoked_before: reject(401)`. Ekta single `O(1)` write e user er 10 ta device er sob access token instant dead!
4. **Opaque Reference Tokens at the Edge (Split-Token / Phantom Token Pattern):**
   Client ke public internet e kono JWT deya hoy na — shudhu ekta random opaque token (`256-bit` entropy) deya hoy. Edge API Gateway Redis theke oi opaque token er corresponding internal JWT fetch kore downstream microservices e pathay. Revoke korte hole shudhu Redis key delete korlei instant revocation hoy, ar internal JWT payload konodin browser e expose hoy na.

### 3.4 Refresh Token Rotation & Reuse Detection

Access token 10 minute e expire hole user ke protibar login screen e pathano jabe na. Tai amra long-lived **Refresh Token** (e.g., 7–30 days sliding, 90 days absolute max) issue kori. Kintu long-lived refresh token churi hole ki hobe? Answer holo **Refresh Token Rotation with Automatic Reuse Detection** (OAuth 2.0 Security Best Current Practice, RFC 9700).

```mermaid
sequenceDiagram
    participant Client as Client App
    participant Attacker as Attacker
    participant Auth as Auth Service
    participant DB as PostgreSQL Token Store

    Client->>Auth: POST /auth/refresh (RT1, Family F1)
    Auth->>DB: Atomic swap RT1 -> RT2 (mark RT1 used)
    DB-->>Auth: OK (Generation 2)
    Auth-->>Client: New AT2 + RT2

    Note over Attacker: Attacker stole old RT1 earlier
    Attacker->>Auth: POST /auth/refresh (RT1, Family F1)
    Auth->>DB: Lookup RT1 -> status is USED (outside grace window)
    Auth->>DB: REVOKE ENTIRE FAMILY F1 + set user revoked_before
    DB-->>Auth: Family F1 revoked
    Auth-->>Attacker: 401 Unauthorized (token_reuse_detected)

    Client->>Auth: POST /auth/refresh (RT2, Family F1)
    Auth->>DB: Lookup RT2 -> Family F1 is REVOKED
    Auth-->>Client: 401 Unauthorized (Force Re-login)
```

#### Step-by-Step Mechanism Under the Hood

1. **Login Creates a Token Family:** User login korle server ekta random `family_id` (UUID) create kore, `RT1` (256-bit cryptographically random string) generate kore, tar **SHA-256 hash** database e store kore (plaintext refresh token kokhono DB te rakhben na — DB dump leak hole attacker direct session hijack korte parbe!), ar `generation = 1`, `status = active` set kore.
2. **Single-Use Rotation:** Client jokhon `RT1` diye `/auth/refresh` call kore, server ekta atomic PostgreSQL transaction (`SELECT ... FOR UPDATE`) er bhetore `RT1` ke `status = used` mark kore, `used_at = NOW()` set kore, ar eki `family_id` te notun `RT2` (`generation = 2`) insert kore.
3. **Reuse Detection (Breach Containment):** Jodi `RT1` abar submit kora hoy, mane duijon party er kache ei token chilo (legitimate client + attacker). Je aage refresh korbe she notun `RT2` pabe, ar dwitiyo jon jokhon `RT1` use korbe tokhon server `status == used` dekhe bujhe jabe token compromised. Server immediately **puro `family_id`** revoke kore dey (jar fole attacker er `RT2` o dead hoye jay!) ar security alert trigger kore. Legitimate user ke re-login korte hoy — choto inconvenience, kintu silent long-term account takeover bondho hoy.
4. **The Concurrency Edge Case (Grace Window):** Real production e ekta subtle bug dekha jay: mobile app ba multi-tab SPA jokhon eki millisecond e 3 ta parallel API request pathay ar tintai `401` pay, tokhon tinoita tab eksathe `RT1` diye `/auth/refresh` call kore. Grace window na thakle 2nd request ta false-positive reuse detection trigger kore legitimate user ke logout kore debe!
   - **Production Fix:** Duita layer e solve korun. Client-side e single-flight mutex / `BroadcastChannel` lock use korun jate ek shomoye ektai refresh call jay. Server-side e short **idempotent grace window (5–15 seconds)** rakhun: `RT1` jodi 10 second er moddhe `used` hoye thake ar client er `device_fingerprint` / IP subnet match kore, tahole family revoke na kore `RT1` er successor token er fresh access token (ba cached response) return korun. 15 second por kono reuse ele strict family revocation fire korun.

### 3.5 Cookie Security Flags & Prefixes

Browser e session ID ba refresh token store korar gold standard holo hardened HTTP cookies. Protita flag er exact security role bujha mandatory:

- **`HttpOnly`:** `document.cookie` theke cookie read kora completely block kore. Apnar page e XSS vulnerability thakleo attacker JavaScript diye cookie value churi korte parbe na (kintu page theke authenticated fetch korte parbe, tai XSS prevention still mandatory — see [OWASP Top 10](/track-12-security/06-web-application-security-owasp)).
- **`Secure`:** Cookie shudhu HTTPS connection e pathano hobe. Plaintext HTTP downgrade ba Wi-Fi MITM attack e cookie leak hoy na.
- **`SameSite`:** Cross-site request e browser cookie attach korbe kina control kore — primary defense against **CSRF (Cross-Site Request Forgery)**:
  - `SameSite=Strict`: External site theke link click kore apnar site e asleo cookie pathabe na. High-security banking action er jonno bhalo, kintu email link theke login state preserve korte chaile UX kharap hoy.
  - `SameSite=Lax`: **Modern default.** Safe top-level navigation (`GET` link clicks) e cookie pathay, kintu cross-site `POST`, `PUT`, `DELETE`, `fetch`, ba `<iframe>` request e cookie block kore.
  - `SameSite=None; Secure`: Cross-site embedded widget ba separate-domain API (`api.otherdomain.com`) er jonno lage. Ekhane CSRF protection er jonno mandatory custom header (`X-Requested-With` / CSRF token) + strict CORS allowlist lagbe.
- **`Path=/auth/refresh`:** Refresh cookie ke shudhu `/auth/refresh` endpoint e scope korun! Ete normal `/api/*` request e refresh cookie browser theke network e jabei na — attack surface ar header overhead duitai kome.
- **Omit `Domain` attribute (Host-Only Cookie):** `Domain=.example.com` set korle apnar `marketing.example.com` ba old WordPress subdomain o cookie access korte parbe (subdomain cookie tossing). `Domain` omit korle browser cookie ke exact origin (`app.example.com`) e lock kore.
- **`__Host-` Cookie Prefix (RFC 6265bis):** Cookie er nam `__Host-rt` rakhle browser enforce kore je `Secure` MUST be set, `Domain` MUST be omitted, ar `Path` MUST be `/`. Subdomain attacker konodin apnar cookie overwrite korte parbe na. (`__Secure-` prefix shudhu `Secure` enforce kore, jokhon specific `Path=/auth/refresh` lagbe tokhon `__Secure-rt` use korun.)

### 3.6 Where to Store Tokens in Browsers

Frontend interviews ar production architecture reviews e sobcheye common question: *"JWT browser e kothay rakhbo?"*

1. **`localStorage` / `sessionStorage` — NEVER for sensitive tokens:**
   JavaScript theke synchronously accessible. Ekta single XSS bug (ba compromised npm package like a malicious polyfill or analytics SDK) `localStorage.getItem('refresh_token')` run kore attacker er server e token pathiye debe. Token steal korle attacker apnar browser bondho howar poreo months dhore offline API call korte parbe.
2. **In-Memory JS Closure (Access Token) + `HttpOnly` Cookie (Refresh Token):**
   Short-lived Access Token (5–10 min) shudhu JavaScript RAM (module variable / React state) e thakbe — kono persistent storage e na. Refresh Token thakbe `__Secure-rt` cookie te (`HttpOnly; Secure; SameSite=Lax; Path=/auth/refresh`). Page reload hole SPA silently `POST /auth/refresh` call kore notun access token memory te niye ashe. XSS hole attacker current tab khola thaka porjonto API call korte pare, kintu long-lived refresh token exfiltrate korte pare na.
3. **BFF (Backend-for-Frontend) Pattern — Gold Standard for SPAs (2025+):**
   Browser kono JWT ba OAuth token dekhbei na! Apnar same-origin BFF server (Next.js route handler, Go reverse proxy, ba Envoy/Kong plugin) OAuth token exchange handle kore, access + refresh token Redis e encrypted store kore, ar browser ke shudhu ekta opaque `__Host-sid` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`) dey. Browser jokhon `/api/orders` call kore, BFF cookie lookup kore Redis theke JWT attach kore downstream service e proxy kore. Zero tokens in the browser!
4. **Service Worker Token Vault:**
   Kichu team Service Worker e token rakhle safe bhabe, kintu XSS attacker `navigator.serviceWorker` intercept korte pare ba `fetch()` proxy kore arbitrary authenticated request pathate pare. Complexity beshi, security gain BFF er tulonay kom — tai standard web app e BFF prefer korun.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production EdDSA JWT Verifier with JWKS Cache & Redis Revocation (TypeScript)

Nicher TypeScript module ti `jose` library diye RFC 9068-compliant EdDSA JWT verification, strict algorithm pinning, `typ` check, bounded clock skew, ar Redis `jti` + `revoked_before` revocation check implement kore.

```ts
import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';
import type Redis from 'ioredis';

const ALLOWED_ALGORITHMS = ['EdDSA'] as const;
const EXPECTED_TYP = 'at+jwt';
const MAX_TOKEN_BYTES = 4096;
const CLOCK_TOLERANCE_SECONDS = 30;
const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes
const JWKS_COOLDOWN_MS = 30 * 1000;           // Prevent DoS on unknown kid

export interface VerifiedSession {
  userId: string;
  tenantId: string;
  scopes: string[];
  jti: string;
  issuedAt: number;
}

export class JwtVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly jwksUri: URL,
    private readonly expectedIssuer: string,
    private readonly expectedAudience: string,
    private readonly redis: Redis,
  ) {
    // Built-in caching + cooldown protection against unknown-kid flooding
    this.jwks = createRemoteJWKSet(this.jwksUri, {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: 3000,
    });
  }

  async verifyAccessToken(rawToken: string): Promise<VerifiedSession> {
    if (!rawToken || Buffer.byteLength(rawToken, 'utf8') > MAX_TOKEN_BYTES) {
      throw new Error('TOKEN_INVALID_SIZE');
    }

    const { payload, protectedHeader } = await jwtVerify(rawToken, this.jwks, {
      algorithms: [...ALLOWED_ALGORITHMS], // Pin algorithm; defeats alg:none & HS256 confusion
      issuer: this.expectedIssuer,
      audience: this.expectedAudience,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      typ: EXPECTED_TYP,                   // Defeats ID-token / refresh-token confusion
    });

    if (protectedHeader.alg !== 'EdDSA') {
      throw new Error('TOKEN_UNEXPECTED_ALG');
    }

    const { sub, jti, iat, tenant_id, scope } = payload as JWTPayload & {
      tenant_id?: string;
      scope?: string;
    };

    if (!sub || !jti || !iat || !tenant_id) {
      throw new Error('TOKEN_MISSING_REQUIRED_CLAIMS');
    }

    // Single pipelined Redis round-trip for both per-token jti and user-wide revocation
    const pipeline = this.redis.pipeline();
    pipeline.exists(`bl:jti:${jti}`);
    pipeline.get(`user:revoked_before:${sub}`);
    const results = await pipeline.exec();

    if (!results) {
      throw new Error('REVOCATION_STORE_UNAVAILABLE');
    }

    const [jtiErr, isBlacklisted] = results[0];
    const [revErr, revokedBeforeRaw] = results[1];
    if (jtiErr || revErr) {
      throw new Error('REVOCATION_CHECK_FAILED');
    }

    if (isBlacklisted === 1) {
      throw new Error('TOKEN_REVOKED_JTI');
    }

    if (revokedBeforeRaw !== null && iat < Number(revokedBeforeRaw)) {
      throw new Error('TOKEN_REVOKED_USER_EPOCH');
    }

    return {
      userId: sub,
      tenantId: tenant_id,
      scopes: scope ? scope.split(' ').filter(Boolean) : [],
      jti,
      issuedAt: iat,
    };
  }
}
```

**Kivabe kaj kore:** Prothome byte length limit check kore oversized header attack atke dey. Tarpor `jose` er `createRemoteJWKSet` diye public key fetch kore (30s cooldown thakay attacker random `kid` pathiye JWKS endpoint DoS korte parbe na). `algorithms: ['EdDSA']` ar `typ: 'at+jwt'` pin kora ache. Signature verify howar por ekta single Redis pipeline round-trip (~0.4ms) e `jti` denylist ar `user:revoked_before` epoch dutoi eksathe check kore.

### Example 2: PostgreSQL 16 Schema & Atomic Refresh Token Rotation with Reuse Detection

Refresh token family track korar jonno PostgreSQL schema ebong atomic row-locking rotation logic niche deya holo. Plaintext refresh token kokhono database e store kora hoy na — shudhu `SHA-256` hash rakha hoy.

```sql
-- PostgreSQL 16 schema for refresh token families with reuse detection
CREATE TABLE refresh_token_families (
    family_id        UUID PRIMARY KEY,
    user_id          UUID NOT NULL,
    device_fp_hash   BYTEA NOT NULL,                  -- SHA-256 of normalized device metadata
    revoked_at       TIMESTAMPTZ,
    revoke_reason    TEXT,                            -- 'logout' | 'reuse_detected' | 'password_reset'
    absolute_exp_at  TIMESTAMPTZ NOT NULL,            -- Hard ceiling (e.g., 90 days from login)
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rtf_user_active
    ON refresh_token_families (user_id)
    WHERE revoked_at IS NULL;

CREATE TABLE refresh_tokens (
    token_hash       BYTEA PRIMARY KEY,               -- SHA-256(raw_refresh_token), never plaintext
    family_id        UUID NOT NULL REFERENCES refresh_token_families(family_id) ON DELETE CASCADE,
    generation       INTEGER NOT NULL CHECK (generation >= 1),
    status           TEXT NOT NULL CHECK (status IN ('active', 'used', 'revoked')),
    used_at          TIMESTAMPTZ,
    expires_at       TIMESTAMPTZ NOT NULL,            -- Sliding window (e.g., 14 days)
    replaced_by_hash BYTEA,                           -- Points to next token in chain
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (family_id, generation)
);

CREATE INDEX idx_rt_expires_at ON refresh_tokens (expires_at);
```

Ebar dekhen kivabe TypeScript service `SELECT ... FOR UPDATE` ([Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)) diye concurrent refresh request handle kore, 10-second grace window allow kore, ar window er baire reuse detect hole puro family kill kore:

```ts
import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type Redis from 'ioredis';

const REFRESH_TTL_DAYS = 14;
const REUSE_GRACE_WINDOW_MS = 10_000; // Tolerates parallel tab refresh bursts
const ACCESS_TOKEN_MAX_TTL_SEC = 900; // 15 minutes

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export async function rotateRefreshToken(
  pool: Pool,
  redis: Redis,
  rawRefreshToken: string,
  deviceFingerprint: string,
  issueAccessToken: (userId: string) => Promise<string>,
): Promise<{ accessToken: string; refreshToken?: string }> {
  const tokenHash = sha256Buffer(rawRefreshToken);
  const deviceFpHash = sha256Buffer(deviceFingerprint);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock both the token row and its family row to serialize concurrent refreshes
    const { rows } = await client.query<{
      family_id: string;
      user_id: string;
      generation: number;
      status: 'active' | 'used' | 'revoked';
      used_at: Date | null;
      expires_at: Date;
      family_revoked_at: Date | null;
      absolute_exp_at: Date;
      device_fp_hash: Buffer;
    }>(
      `SELECT rt.family_id, rtf.user_id, rt.generation, rt.status, rt.used_at,
              rt.expires_at, rtf.revoked_at AS family_revoked_at,
              rtf.absolute_exp_at, rtf.device_fp_hash
       FROM refresh_tokens rt
       JOIN refresh_token_families rtf ON rtf.family_id = rt.family_id
       WHERE rt.token_hash = $1
       FOR UPDATE`,
      [tokenHash],
    );

    if (rows.length === 0) {
      await client.query('ROLLBACK');
      throw new Error('REFRESH_TOKEN_NOT_FOUND');
    }

    const row = rows[0];
    const now = Date.now();

    if (row.family_revoked_at || row.absolute_exp_at.getTime() <= now) {
      await client.query('ROLLBACK');
      throw new Error('SESSION_FAMILY_EXPIRED_OR_REVOKED');
    }

    // Reuse Detection Branch
    if (row.status === 'used') {
      const elapsedSinceUseMs = row.used_at ? now - row.used_at.getTime() : Infinity;
      const sameDevice = crypto.timingSafeEqual(row.device_fp_hash, deviceFpHash);

      if (elapsedSinceUseMs <= REUSE_GRACE_WINDOW_MS && sameDevice) {
        // Benign concurrent refresh from same device: issue access token without rotating again
        await client.query('COMMIT');
        const accessToken = await issueAccessToken(row.user_id);
        return { accessToken };
      }

      // Confirmed token reuse: revoke entire family and force immediate access token invalidation
      await client.query(
        `UPDATE refresh_token_families
         SET revoked_at = NOW(), revoke_reason = 'reuse_detected'
         WHERE family_id = $1`,
        [row.family_id],
      );
      await client.query(
        `UPDATE refresh_tokens SET status = 'revoked' WHERE family_id = $1 AND status = 'active'`,
        [row.family_id],
      );
      await client.query('COMMIT');

      // Also invalidate active access tokens for this user immediately
      const epochNow = Math.floor(now / 1000);
      await redis.set(`user:revoked_before:${row.user_id}`, String(epochNow), 'EX', ACCESS_TOKEN_MAX_TTL_SEC);
      throw new Error('REFRESH_TOKEN_REUSE_DETECTED');
    }

    if (row.status !== 'active' || row.expires_at.getTime() <= now) {
      await client.query('ROLLBACK');
      throw new Error('REFRESH_TOKEN_EXPIRED');
    }

    // Happy Path: generate 256-bit cryptographically secure next refresh token
    const nextRawToken = crypto.randomBytes(32).toString('base64url');
    const nextTokenHash = sha256Buffer(nextRawToken);
    const nextExpiresAt = new Date(
      Math.min(now + REFRESH_TTL_DAYS * 86_400_000, row.absolute_exp_at.getTime()),
    );

    await client.query(
      `UPDATE refresh_tokens
       SET status = 'used', used_at = NOW(), replaced_by_hash = $1
       WHERE token_hash = $2`,
      [nextTokenHash, tokenHash],
    );

    await client.query(
      `INSERT INTO refresh_tokens (token_hash, family_id, generation, status, expires_at)
       VALUES ($1, $2, $3, 'active', $4)`,
      [nextTokenHash, row.family_id, row.generation + 1, nextExpiresAt],
    );

    await client.query('COMMIT');

    const accessToken = await issueAccessToken(row.user_id);
    return { accessToken, refreshToken: nextRawToken };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
```

**Kivabe kaj kore:** `FOR UPDATE` row lock ensure kore je duita parallel refresh request race condition create kore duita active successor token mint korte parbe na. First request `RT1` ke `used` mark kore `RT2` insert kore. Second request 10 second er moddhe eki device theke ele grace window hit kore shudhu fresh access token return kore; 10 second er por ba different device theke ele pura family revoke hoy ar Redis e `user:revoked_before` set hoye active access token gulo o instant kill hoye jay.

### Example 3: Hardened Cookie Serialization & BFF CSRF Guard (TypeScript)

Browser e refresh token ba BFF session ID pathanor shomoy cookie flag ar CSRF defense kivabe set korben ta niche dekhen.

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';

const REFRESH_COOKIE_NAME = '__Secure-rt';
const BFF_SESSION_COOKIE_NAME = '__Host-sid';
const REFRESH_MAX_AGE_SEC = 14 * 24 * 60 * 60; // 14 days
const BFF_SESSION_MAX_AGE_SEC = 8 * 60 * 60;   // 8 hours idle timeout

export function setRefreshTokenCookie(res: ServerResponse, refreshToken: string): void {
  // Scoped strictly to /auth/refresh so normal /api/* calls never transmit it
  const directives = [
    `${REFRESH_COOKIE_NAME}=${refreshToken}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Path=/auth/refresh',
    `Max-Age=${REFRESH_MAX_AGE_SEC}`,
  ];
  res.appendHeader('Set-Cookie', directives.join('; '));
}

export function setBffSessionCookie(res: ServerResponse, opaqueSessionId: string): void {
  // __Host- prefix enforces Secure, Path=/, and NO Domain attribute (host-only)
  const directives = [
    `${BFF_SESSION_COOKIE_NAME}=${opaqueSessionId}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${BFF_SESSION_MAX_AGE_SEC}`,
  ];
  res.appendHeader('Set-Cookie', directives.join('; '));
}

export function verifyCsrfProtection(req: IncomingMessage, allowedOrigin: string): boolean {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  // Defense-in-depth alongside SameSite=Lax:
  // 1. Browser Fetch Metadata / Origin verification
  const origin = req.headers['origin'];
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false;
  }
  if (!origin || origin !== allowedOrigin) {
    return false;
  }

  // 2. Custom header forces CORS preflight and cannot be sent by plain HTML forms
  return req.headers['x-csrf-protection'] === '1';
}
```

**Kivabe kaj kore:** `__Secure-rt` cookie shudhu `/auth/refresh` path e bound, tai `/api/orders` ba `/api/profile` request e refresh token network e travel kore na. Ar BFF session cookie te `__Host-sid` prefix use koray browser guarantee kore je subdomain theke keu cookie inject ba overwrite korte parbe na. State-changing request e `SameSite=Lax` er pasapashi `Sec-Fetch-Site`, exact `Origin`, ar custom header (`X-CSRF-Protection: 1`) check korle defense-in-depth CSRF protection pawa jay.

## 5. System Designer's Trade-offs

| Architecture Pattern | Per-Request Auth Latency | Instant Revocation | Horizontal Scalability | XSS Token Exfiltration Risk | CSRF Surface | Operational Complexity |
|---|---|---|---|---|---|---|
| **Opaque Server-Side Session (Redis)** | ~0.5–2 ms (Redis GET) | Native (single `DEL`) | High (Redis Cluster) | Low (`HttpOnly` cookie) | Medium (mitigated by `SameSite=Lax` + Origin check) | Low |
| **Stateless Short-Lived JWT + Rotating Refresh** | ~0.05 ms (local EdDSA verify) | Delayed (5–15 min window) | Extreme (zero auth DB on hot path) | Medium (access token in JS RAM; refresh in `HttpOnly` cookie) | Low for API (`Bearer`), Medium on `/auth/refresh` | Medium |
| **Hybrid JWT + Redis Revocation Check** | ~0.5–1 ms (EdDSA + Redis pipeline) | Immediate (`jti` / `revoked_before`) | High (Redis scales to 100k+ OPS/node) | Medium (if browser holds access JWT) | Low for API, Medium on refresh | Medium-High |
| **BFF Opaque Cookie + Internal JWT (Phantom Token)** | ~0.5–2 ms at edge, ~0.05 ms internally | Immediate (delete edge session) | High (stateless internal mesh) | Very Low (zero tokens in browser) | Medium (strict same-origin + Fetch Metadata) | High (extra BFF tier) |

### When to Use Which Pattern

- **Use Opaque Server-Side Sessions (Redis)** jokhon apnar app ekta [Modular Monolith](/track-10-architecture-patterns/01-monolith-vs-microservices) ba traditional web app (e.g., Rails, Django, Next.js full-stack) hoy ebong instant logout, session listing ("Active devices"), ar simplicity apnar top priority. Redis Cluster 1M+ reads/sec easily handle kore — JWT er unnecessary complexity niben na jodi multi-service zero-hop verification dorkar na hoy.
- **Use Stateless Short-Lived JWT + Rotating Refresh Token** jokhon apnar native mobile app (iOS Keychain / Android Keystore), third-party API client, ba globally distributed microservices thake jekhane edge POPs theke central Redis e round-trip 80–150ms latency add korbe.
- **Use Hybrid JWT + Redis Revocation** jokhon microservices e stateless propagation dorkar kintu compliance (FinTech, Healthcare, Enterprise SaaS) instant revocation on password reset, admin suspension, ba role downgrade mandatory kore.
- **Use BFF + Internal JWT** jokhon apni high-security browser SPA (banking portal, SaaS admin console) banachen jekhane browser er bhetore kono OAuth/JWT token expose korte chan na, kintu backend e 20+ microservices ache.

### When NOT to Use Stateless JWTs

- **Simple server-rendered monolith e:** Database/Redis already eki VPC te 0.3ms dure ache; stateless JWT lagale shudhu revocation headache ar key rotation burden barbe, kono real latency gain chara.
- **Long-lived sessions without refresh rotation:** 7-day ba 30-day stateless access JWT issue kora ekta security anti-pattern — breach hole apnar kache kill switch thakbe na.
- **Storing mutable authorization state:** User er live subscription plan, balance, ba 100 ta granular RBAC permission JWT payload e rakhben na; permission change hole token stale hoye jabe.

### Pros & Cons of JWT-Based Session Management

- **Pros:**
  - Microservices er moddhe zero-DB-hop identity propagation (sub-millisecond verification).
  - Standard OIDC/OAuth 2.0 interoperability across AWS API Gateway, Envoy, Kong, ar third-party IdPs.
  - Asymmetric signing (EdDSA/RS256) verifier services theke token minting capability completely separate kore.
- **Cons:**
  - Immediate revocation requires extra state (Redis denylist or epoch check), partially re-introducing statefulness.
  - Token size overhead (300–1,000+ bytes per request vs 32-byte opaque session ID).
  - Cryptographic pitfalls (`alg` confusion, unvalidated `aud`, key rotation mishandling) easy to get wrong if custom-rolled.

### Alternatives

- **PASETO (Platform-Agnostic Security Tokens):** JWT er design flaws fix korar jonno banano — `alg` header negotiation nai (versioned suites like `v4.public` strictly use Ed25519), tai algorithm confusion attacks structurally impossible. Trade-off: OIDC ecosystem ar managed API gateways (Kong, AWS Cognito, Auth0) e adoption JWT er cheye kom.
- **mTLS (Mutual TLS) / SPIFFE-SPIRE:** Internal service-to-service authentication er jonno long-lived JWT er cheye short-lived X.509 client certificates beshi strong (transport-bound, replay-resistant).
- **DPoP (Demonstrating Proof-of-Possession, RFC 9449):** Bearer token churi holeo attacker use korte parbe na, karon protita request e client er private key diye signed proof-of-possession header attach korte hoy. High-security FinTech/Open Banking APIs e 2025+ best practice.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Algorithm Confusion (`RS256` Public Key Used as `HS256` Secret)

- **Symptom:** Security audit ba pentest e attacker valid admin JWT forge kore login charai protected endpoint access korte parche, jodio apnar Auth Service shudhu `RS256` diye sign kore.
- **Root cause:** Verifier code `jwt.verify(token, publicKey)` call korche kintu explicit `algorithms: ['RS256']` option pass kore ni. Attacker header e `alg: "HS256"` set kore public key PEM string diye HMAC sign korlo, ar library public key ke symmetric secret bhebe verify kore pass kore dilo.
- **Fix:** Always pin an explicit allowlist (`algorithms: ['EdDSA']` or `['RS256']`) in verifier config, never mix symmetric and asymmetric keys in one verifier, and validate `protectedHeader.alg` explicitly.

### Pitfall 2: Parallel Tab Refresh Storm Triggering False-Positive Reuse Detection

- **Symptom:** Active users randomly logged out hoye jacche jokhon tara browser e 3–4 ta tab khule rakhe ba flaky 4G network e mobile app use kore; auth logs e `REFRESH_TOKEN_REUSE_DETECTED` spike dekha jay.
- **Root cause:** Access token expire howar por 3 ta concurrent API request `401` pay ar tinoitai eki purono `RT1` diye `/auth/refresh` hit kore. Request 1 succeed kore `RT1` ke `used` mark kore; 20ms pore Request 2 arrive kore ar strict reuse detector puro token family revoke kore dey.
- **Fix:** Client-side e single-flight refresh promise + `BroadcastChannel` (or Web Locks API `navigator.locks`) diye refresh call deduplicate korun. Server-side e `SELECT ... FOR UPDATE` row locking er sathe 5–15 second same-device idempotent grace window implement korun.

### Pitfall 3: Zero-Downtime Key Rotation Outage

- **Symptom:** Scheduled signing key rotation deploy korar sathe sathe 100% API traffic `401 Unauthorized` return korte shuru korlo, ar 10–15 minute por nije thekei thik holo.
- **Root cause:** Auth Service notun key diye signing shuru korar sathe sathe purono public key JWKS endpoint theke remove kore diyeche, othoba API Gateway cached JWKS refresh korar aage notun `kid` dekhe fail koreche.
- **Fix:** Always run **3-phase key rotation**: (1) Publish new public key (`kid-v2`) to `/.well-known/jwks.json` while still signing with `kid-v1` (wait >= JWKS cache TTL); (2) Switch signer to `kid-v2` while keeping `kid-v1` in JWKS; (3) Remove `kid-v1` only after `max_access_token_ttl + clock_skew` (e.g., 30 minutes) has elapsed.

### Pitfall 4: Storing Tokens in `localStorage` or Oversized JWTs Causing `431` Errors

- **Symptom:** Ekdike third-party chat/analytics widget er XSS vulnerability diye attacker refresh token churi kore persistent access peye gelo; onnodike power users jader 80+ workspace roles ache tara `431 Request Header Fields Too Large` peye app load korte parche na.
- **Root cause:** Developer JWT ke client-side database banay feleche (large role arrays inside payload) ar convenience er jonno `localStorage` e save koreche.
- **Fix:** Browser e refresh token shudhu `HttpOnly; Secure; SameSite=Lax` cookie te rakhun (ba BFF opaque session use korun). Access JWT lean rakhun (`sub`, `tenant_id`, `jti`, `iat`, `exp`, `iss`, `aud` — under 1 KB) ar granular permissions backend cache/policy engine e resolve korun.

### Pitfall 5: Missing `aud` and `typ` Validation Leading to Token Confusion

- **Symptom:** Staging environment er token production e kaj korche, ba OIDC `id_token` ke `Authorization: Bearer` header e pathale Resource Server accept kore nicche.
- **Root cause:** Verifier shudhu signature ar `exp` check korche, kintu `iss`, `aud`, ar `typ` header verify korche na.
- **Fix:** Access token e explicit `typ: "at+jwt"` set korun, per-service `aud` claim enforce korun, ar staging vs production e completely separate signing keys + issuer URLs use korun.

### 1-Minute Cheat Sheet

- **Default signing algorithm (2025+):** Microservices er jonno **EdDSA (Ed25519)** (64-byte signature, fast, deterministic) ba compatibility lagle **RS256**; shared-secret **HS256** shudhu single-service monolith e simaboddho rakhun.
- **JWT is signed, NOT encrypted:** Base64URL payload je keu decode korte pare — kokhono PII, secrets, ba large permission arrays payload e rakhben na (keep JWT `< 1 KB`).
- **Mandatory validation checklist:** Size cap, pinned `algorithms` allowlist, `typ: "at+jwt"`, trusted JWKS `kid` lookup (ignore `jku`/`jwk` headers), signature, `exp` + `nbf` (30–60s clock skew), exact `iss`, exact `aud`, and revocation check.
- **TTL discipline:** Access token **5–15 minutes**; Refresh token **7–30 days sliding** with **90-day absolute max** expiry.
- **Revocation toolkit:** Short TTL baseline + Redis `jti` denylist (with remaining-TTL auto-expiry) for single logout + `user:revoked_before` epoch for global logout / password reset.
- **Refresh token hygiene:** Store only `SHA-256` hash in Postgres, rotate on every use inside `SELECT ... FOR UPDATE`, revoke the entire `family_id` on reuse detection, and add a 5–15s same-device grace window for parallel tab bursts.
- **Cookie hardening:** Always set `HttpOnly; Secure; SameSite=Lax`, omit `Domain` (host-only), scope refresh cookie to `Path=/auth/refresh` (`__Secure-rt`), and use `__Host-sid` for BFF sessions.
- **Browser storage rule:** Never store tokens in `localStorage` or `sessionStorage`. Prefer **BFF + opaque `HttpOnly` cookie** for high-security SPAs, or **in-memory access token + `HttpOnly` refresh cookie** for lighter SPAs.
- **Zero-downtime key rotation:** Publish new public key to JWKS first, wait cache TTL, switch signer, and keep old public key published until `max_access_token_ttl + skew` expires.
- **Don't over-engineer monoliths:** Single-backend web app e Redis-backed opaque session cookie stateless JWT er cheye simpler, safer, ar natively revocable.
