---
title: "Authentication"
description: "Production authentication design: Argon2id password hashing, sessions vs tokens, TOTP MFA, WebAuthn passkeys, account recovery, and brute-force defense."
---

# Authentication

> User asholei ke — ei proshner nirbhul uttor chara kono backend system nirapod noy; ei module e amra production-grade password storage, session o token mechanics, MFA, passkeys, ebong brute-force defense deep dive korbo.

**Prerequisites:** [Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [Rate Limiting](/track-03-api-design/06-rate-limiting)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta bank branch e giye bollen, "Ami Rahim, amar account theke 5 lakh taka tulbo." Bank teller ki shudhu apnar kotha bishwash kore taka diye debe? Kokhonoi na. Teller age apnar NID check korbe, signature milabe, ar boro amount hole apnar phone e OTP ba biometric verify korbe. Software system e ei "apni asholei shei byakti kina" verify korar process tai holo **Authentication (AuthN)**.

Onek junior engineer **Authentication** ar **Authorization (AuthZ)** guliye felen. Simple bhabe mone rakhun: Authentication holo *"Who are you?"* (identity prove kora), ar Authorization holo *"What are you allowed to do?"* (permission check kora, ja amra detail e dekhi [Authorization Models](/track-12-security/05-authorization-models) module e). Authentication fail korle puro security boundary bhenge pore — attacker jodi ekbar legitimate user ba admin er identity hijack korte pare, tahole shob authorization rule o audit log meaningless hoye jay.

Bhabun, weak authentication thakle production e ki ki bhenge pore:

- **Database leak hole shob user compromise:** Jodi password plain text ba fast hash (MD5, SHA-256) e store kora thake, tahole ekta SQL injection ba leaked backup theke attacker modern GPU rig (8x RTX 4090) diye second e **100 billion+** unsalted SHA-256 hash crack korte pare.
- **Credential stuffing epidemic:** User ra eki password 10 ta website e use kore. Onno ekta site breach hole attacker million million leaked email-password pair niye apnar `/login` endpoint e automated bot chalay. Proper rate limiting, brute-force defense, ar MFA na thakle account takeover matro koyek minute er byapar.
- **Phishing & session hijacking:** Strong password o TOTP code thakleo ekta realistic lookalike domain (`mybank-login.co`) diye adversary-in-the-middle (AiTM) proxy user er password, OTP, ebong session cookie churi korte pare — jodi na phishing-resistant authentication (Passkeys / WebAuthn) thake.
- **Account recovery backdoor:** Login flow khub strong korlen, kintu `/forgot-password` endpoint e predictable 6-digit token dilen ba reset er por purono session revoke korlen na — attacker oi weak door diyei dhuke porbe.

Real-world e authentication protita internet-facing system er front gate: consumer SaaS (GitHub, Notion), fintech apps (Stripe, bKash), internal enterprise tools (SSO portals), ebong B2B API platforms. Scale barar sathe sathe ekta login endpoint er latency budget o tight hoye jay — apni chan legitimate login 150–300ms e complete hok, kintu offline password cracking attacker er jonno bochorer por bochor laguk. Ei module e amra sei balance ta kivabe engineer korte hoy ta step-by-step dekhbo.

## 2. Architecture & Visual Diagram

Production system e authentication kono single `if (password === dbPassword)` check noy; eta ekta multi-layered pipeline jekhane edge protection, cryptographic verification, state management, ebong audit telemetry eksathe kaj kore.

```mermaid
flowchart LR
    Client["Client (Browser / Mobile App)"] --> Edge["Edge WAF & Rate Limiter"]
    Edge --> AuthSvc["Auth Service (Stateless API)"]
    AuthSvc --> Redis["Redis (Rate Limits, Sessions, Challenges)"]
    AuthSvc --> KMS["KMS / Vault (Pepper & TOTP Encryption Key)"]
    AuthSvc --> AuthDB["PostgreSQL (Credentials, WebAuthn Keys, Recovery)"]
    AuthSvc --> AuditLog["Audit Log Stream (Login Events & Alerts)"]
    AuthSvc --> Mailer["Notification Worker (Reset Links & Security Alerts)"]
```

Ei architecture er data flow ta kheyal korun:

1. **Edge WAF & Rate Limiter:** Prothom defense line. Auth Service e request pouchhanor agei IP reputation, credential stuffing bot signatures, ebong per-IP burst limits filter kore.
2. **Auth Service (Stateless API):** Core verification logic ekhane thake — Argon2id password verification, TOTP code validation, WebAuthn cryptographic signature check, ebong session/token issuance. Stateless howay login traffic spike korle horizontal scaling shohoj.
3. **Redis:** Low-latency ephemeral state rakhe — sliding-window failed attempt counters (brute-force tracking), WebAuthn one-time challenges (60s TTL), ebong active server-side session records. Redis internals jante dekhun [Redis Deep Dive](/track-07-caching/04-redis-deep-dive).
4. **KMS / Vault:** Application code ba database e kono static secret thake na. Password **pepper** ebong TOTP secret encrypt korar master key runtime e KMS theke fetch ba unwrap kora hoy (details: [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
5. **PostgreSQL (Auth DB):** Durable source of truth. Ekhane user credential hashes (salt + algorithm metadata shoho), registered WebAuthn public keys, encrypted TOTP secrets, hashed single-use recovery codes, ebong password reset token hashes thake.
6. **Audit Log Stream & Notification Worker:** Protita login success, failure, MFA enrollment, ba password reset asynchronously log hoy jate anomaly detection (impossible travel, credential stuffing spikes) ar user security alerts trigger kora jay.

## 3. Deep Dive & Working Mechanism

Ebar amra authentication er chhoyta core building block er bhetorer mechanism, cryptographic math, ebong production numbers gulo dekhi.

### 3.1 Password Storage: Argon2id, bcrypt, Salting, and Peppering

Password kokhonoi plain text e ba reversible encryption e store kora uchit noy — server er password *janar* kono dorkar nei, server er kaj shudhu verify kora je user er dewa input ager stored digest er sathe mile kina.

#### Why Fast Hashes Fail
SHA-256 ba SHA-512 file integrity check er jonno design kora — era intentionally fast. Ekta modern GPU single card e second e **15–20 billion** SHA-256 hash calculate korte pare. Tai 8-character password space attacker ghontar moddhe brute-force kore felte pare.

#### Salting (Defeating Rainbow Tables & Identical Hashes)
**Salt** holo protita password er jonno alada, cryptographically random value (minimum **16 bytes / 128 bits** from CSPRNG), ja password er sathe combine kore hash kora hoy ebong hash string er sathei database e plain text e store kora hoy.

- Salt secret na holeo eta duto massive attack bondho kore: (1) precomputed **rainbow tables** useless hoye jay, ar (2) dui jon user eki password `"Winter2026!"` rakhleo tader hash sompurno alada hoy, tai attacker ekta hash crack kore shobai ke compromise korte pare na.

#### Peppering (Defense-in-Depth Against SQL Injection / DB Dumps)
**Pepper** holo ekta secret high-entropy key (256-bit) ja database e store hoy **na** — eta thake HSM, AWS KMS, ba environment secret manager e. Hash korar age password er upore `HMAC-SHA256(pepper, password)` apply kore tarpor output ta Argon2id e dewa hoy.

- **Benefit:** Attacker jodi shudhu SQL injection ba leaked DB backup diye `users` table pay, kintu application memory ba KMS access na pay, tahole pepper chara offline cracking practically impossible hoye jay.
- **Rotation:** Pepper version tag (e.g., `v1`) credential row te rakhle key rotation er shomoy user login korlei transparently new pepper diye rehash kora jay.

#### Argon2id vs bcrypt (Memory-Hard vs CPU-Hard)
Password hashing er jonno amader dorkar intentionally slow **Key Derivation Function (KDF)** ja GPU/ASIC parallelism ke punish kore:

1. **Argon2id (2025+ Industry Standard, OWASP #1 recommendation):** Hybrid of Argon2i (side-channel resistant) and Argon2d (GPU cracking resistant). Eta **memory-hard** — protita hash compute korte megabytes of RAM allocate o random-access korte hoy. GPU te thousands of cores thakleo per-core RAM bandwidth khub kom, tai Argon2id GPU acceleration ke 1000x+ slow kore dey.
   - **Recommended starting parameters (OWASP):** Memory `m = 19 MiB` (`19456 KiB`), iterations `t = 2`, parallelism `p = 1` (ba server CPU/RAM bhalo hole `m = 46 MiB, t = 1, p = 1`, target hashing latency **100–250ms** per login).
   - Output string self-describing PHC format e thake: `$argon2id$v=19$m=19456,t=2,p=1$<base64-salt>$<base64-hash>`.
2. **bcrypt (Battle-Tested Legacy Fallback):** Blowfish cipher based, CPU-hard kintu matro **4 KiB** state memory use kore, tai modern FPGA/GPU te Argon2id er cheye kom resistant.
   - **Cost factor:** Minimum `cost = 12` (~250ms on modern CPU). Protita `+1` increment compute time 2x kore.
   - **Critical quirk:** bcrypt silently **72 bytes** e password truncate kore! 73-byte ar 100-byte er dui ta password jodi prothom 72 byte mile jay, bcrypt dui takei same bolbe. Er solution holo Argon2id use kora, othoba bcrypt e dewar age `base64(HMAC-SHA256(pepper, password))` (44 bytes fixed length) pass kora.

#### Production Password Hygiene Mechanics
- **Constant-time comparison:** Hash compare korar shomoy kokhonoi `===` use korben na; `crypto.timingSafeEqual` use korun jate byte-by-byte early exit timing leak na hoy.
- **Transparent rehashing on login:** Apni jodi purono bcrypt hash theke Argon2id e migrate koren ba `m`/`t` parameter baran, user jokhon successfully login korbe tokhon plain password memory te thake — tokhoni background e new parameters diye rehash kore DB update korun.
- **Breached password screening:** NIST SP 800-63B (Rev 4) rule onujayi arbitrary composition rules (e.g., "must have 1 symbol + periodic 90-day rotation") bad diye **minimum length 12–15 chars** enforce korun ebong signup/reset e Have I Been Pwned (HIBP) Pwned Passwords API diye **k-anonymity** check korun (password er SHA-1 hash er prothom 5 hex char pathale API matching suffixes return kore, full password kokhonoi server chhare na).

### 3.2 Session-Based Authentication

Session-based auth e authentication er por server ekta **opaque, cryptographically random session ID** (minimum **128 bits**, preferably **256 bits** = 32 bytes from `crypto.randomBytes`) generate kore, session metadata (user ID, created_at, expires_at, device fingerprint, MFA state) Redis ba database e store kore, ebong client ke `Set-Cookie` header diye pathay.

Stateful session lifecycle step-by-step:

1. **Credential Verification:** Server user er credentials verify kore.
2. **Session Creation & Fixation Prevention:** Purono kono anonymous session cookie thakle sheta discard kore **brand-new session ID** generate kore (eta **Session Fixation** attack prevent kore).
3. **Hardened Cookie Flags:**
   - `HttpOnly`: JavaScript `document.cookie` diye cookie read korte parbe na (XSS cookie theft mitigate kore).
   - `Secure`: Shudhu HTTPS connection e pathabe.
   - `SameSite=Lax` (ba high-security finance apps e `Strict`): Cross-site POST request e browser cookie pathabe na (CSRF mitigate kore — detail in [Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).
   - `__Host-` cookie prefix (e.g., `__Host-sid`): Browser enforce kore je cookie ta `Secure`, `Path=/`, ebong `Domain` attribute chara set hoyeche — subdomain cookie tossing attack bondho hoy.
4. **TTL Policy:** Duto timeout eksathe rakhun — **idle timeout** (e.g., 30 minutes to 7 days, activity te slide hoy) ebong **absolute timeout** (e.g., 30 days, erpor re-authentication mandatory).
5. **Instant Revocation:** User logout korle ba password change korle Redis theke session key delete kore dilei **< 1ms** e session globally dead hoye jay.

Session scaling, Redis partitioning, ebong distributed session patterns er deep dive paben [JWTs & Session Management](/track-12-security/04-jwt-and-session-management) module e.

### 3.3 Token-Based Authentication

Mobile apps, single-page apps calling third-party APIs, ebong service-to-service microservices e cookie-based session shobshomoy fit kore na. Ekhane **token-based authentication** use hoy (`Authorization: Bearer <token>`).

Dui dhoroner token architecture beshi dekha jay:

1. **Opaque Bearer Tokens (Reference Tokens):** Random 256-bit string ja server-side store (Redis/DB) e lookup korte hoy. Advantage holo instant revocation ebong payload zero leakage. Disadvantage holo protita API call e auth store ba API gateway cache hit korte hoy (1–3ms network hop).
2. **Self-Contained Signed Tokens (JWT / PASETO):** Cryptographically signed payload (`sub`, `exp`, `iat`, `jti`, `amr`) ja kono microservice public key (JWKS) diye **stateless** bhabe locally verify korte pare (< 0.2ms CPU, zero DB lookup).
   - **Core danger:** Stateless JWT issue hoye gele `exp` sesh na howa porjonto server easily revoke korte pare na.
   - **Production pattern:** Access token er lifetime khub chhoto rakhun (**5–15 minutes**), ar long-lived **Refresh Token** (7–30 days, opaque, DB/Redis e hashed stored) diye new access token mint korun. **Refresh Token Rotation + Reuse Detection** enforce korun: refresh token ekbar use holei invalid hoye new token issue hoy; purono already-used refresh token abar ashle bujhte hobe token theft hoyeche, tokhon puro token family revoke kore din.

JWT signing algorithms (`EdDSA`, `RS256` vs `HS256`), key rotation, ebong revocation lists niye full deep dive dekhun [JWTs & Session Management](/track-12-security/04-jwt-and-session-management) e; ar federated login / third-party delegation er jonno dekhun [OAuth 2.0 & OpenID Connect](/track-12-security/03-oauth2-and-oidc).

### 3.4 Multi-Factor Authentication (MFA) & TOTP

Password eka shudhu ekta factor — **"something you know"**. MFA user ke at least duita independent category prove korte badhyo kore:

- **Knowledge:** Password, PIN.
- **Possession:** Hardware security key (YubiKey), authenticator app (TOTP), registered phone.
- **Inherence:** Fingerprint, Face ID (processed locally on device, never raw biometric sent to server).

#### How TOTP (RFC 6238) Works Under the Hood
Time-Based One-Time Password (Google Authenticator, 1Password, Authy) server ar client er moddhe kono network communication charai offline e 6-digit code generate kore:

1. **Enrollment:** Server 160-bit (20 bytes) random shared secret `K` generate kore, user ke QR code (`otpauth://totp/...`) hishebe dekhay, ebong database e **AEAD encrypted** (AES-256-GCM with KMS key) obosthay store kore — plain text e noy.
2. **Time-Step Calculation:** Current Unix timestamp ke 30-second bucket e bhag kora hoy:
   `T = floor(unix_timestamp_seconds / 30)`
   (Clock synchronization keno critical ta jante dekhun [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).
3. **HMAC Digest & Dynamic Truncation:** `H = HMAC-SHA1(K, big_endian_uint64(T))` compute kore (20-byte output). Last byte er lower 4 bits ke offset `o` dhore `H[o..o+3]` theke 31-bit unsigned integer extract kore `mod 10^6` nilei 6-digit code pawa jay.
4. **Server Verification Rules (Critical):**
   - **Clock skew window:** `T - 1`, `T`, ebong `T + 1` (total 90s window) check korun user er phone clock 10–20s drift korleo jeno login fail na hoy.
   - **Replay prevention:** DB te `last_used_totp_step` store korun. Verification er shomoy strictly check korun `matched_step > last_used_totp_step` ebong atomic SQL update diye update korun. Ete attacker same 30s window er moddhe intercepted code second time reuse korte parbe na.
   - **Brute-force lock on TOTP:** 6-digit code e matro 1,000,000 combination ache. Per-user max 5 failed TOTP attempts er por challenge expire kore re-login force korun.

#### Why SMS OTP Should Be Demoted
SMS OTP kono cryptographic channel noy: **SIM swapping** (telecom social engineering), **SS7 signaling interception**, ebong malware SMS forwarding diye easily hijack kora jay. High-value accounts e SMS ke primary MFA banaben na — TOTP ba Passkeys prefer korun.

#### Recovery Codes
User er phone harale jeno permanently locked out na hoy, MFA enable korar shomoy **8–10 ta single-use high-entropy recovery codes** (e.g., 10-character crockford base32 groups, ~64+ bits entropy each) generate kore user ke download korte din. Server e shudhu egulor **SHA-256 (ba Argon2id) hash** store korun ebong ekbar use holei `used_at` timestamp diye permanently consume kore din.

### 3.5 Passkeys and WebAuthn (Phishing-Resistant Authentication)

Password + TOTP ekhono **real-time phishing (AiTM proxy)** er kache vulnerable, karon user nijei fake site e password ar 6-digit code type kore dey. **WebAuthn** (W3C standard, part of FIDO2) ebong **Passkeys** (synced WebAuthn credentials across iCloud Keychain, Google Password Manager, 1Password) ei problem ta mathematically solve kore.

```mermaid
sequenceDiagram
    participant U as "User & Authenticator (TPM/Enclave)"
    participant B as "Browser (WebAuthn API)"
    participant S as "Auth Server (Relying Party)"
    participant R as "Redis (Challenge Store)"

    B->>S: "1. POST /auth/webauthn/login/options (email)"
    S->>R: "2. Store random 32-byte challenge (TTL 60s)"
    S-->>B: "3. Return challenge, rpId (example.com), allowCredentials"
    B->>U: "4. navigator.credentials.get() with origin https://example.com"
    U->>U: "5. Local Biometric / PIN (User Verification)"
    U->>U: "6. Sign (authenticatorData + SHA256(clientDataJSON)) using Private Key"
    U-->>B: "7. Return credentialId, authenticatorData, clientDataJSON, signature"
    B->>S: "8. POST /auth/webauthn/login/verify"
    S->>R: "9. Fetch and atomically delete challenge (single-use)"
    S->>S: "10. Verify origin == https://example.com, rpIdHash, UV flag, signature, signCount"
    S-->>B: "11. Issue Session Cookie / Access Token"
```

WebAuthn kivabe phishing 100% block kore ta kheyal korun:

1. **Registration Ceremony:** User jokhon passkey register kore, device er **Authenticator** (Apple Secure Enclave, Android StrongBox, Windows Hello TPM, ba YubiKey) ekta unique asymmetric key pair (typically **ES256 / P-256** ba **Ed25519**) generate kore. **Private key kokhonoi device chhare na.** Server shudhu `credential_id`, `public_key`, ebong initial `sign_count` save kore.
2. **Cryptographic Origin Binding:** Authentication er shomoy browser `clientDataJSON` object toiri kore jar bhetore thake server er random `challenge` ebong browser er address bar theke neya exact `origin` (e.g., `https://app.example.com`). Jodi user bhul kore `https://app-example.com` (phishing site) e jay, browser `origin` boshabe `https://app-example.com` — ekhane duita jinish ghotbe: prothomoto authenticator oi domain er jonno kono matching passkey e khuje pabe na, ar jodi phishing proxy challenge forward koreo, signature er bhetore phishing origin bound thakay real server verification fail kore debe.
3. **Challenge Replay Prevention:** Protita login attempt e server fresh 32-byte random challenge generate kore Redis e 60-second TTL diye rakhe ebong verify korar shomoy `GETDEL` diye atomically consume kore.
4. **Sign Count & Clone Detection:** Hardware-bound keys protita signature e monotonic `sign_count` increment kore. Server jodi dekhe incoming `sign_count <= stored_sign_count` (when both > 0), tahole key cloning suspect kore credential revoke o alert trigger korte pare. (Note: Multi-device **synced passkeys** e `sign_count` shobshomoy `0` thake, tai `0` ke clone dhora jabe na.)
5. **Discoverable Credentials (Resident Keys / Passkey Autofill):** User ke email o type korte hoy na — browser Conditional UI diye login input field ei saved passkeys suggest kore, ebong user Face ID dilei 1-tap phishing-resistant MFA login complete hoye jay.

### 3.6 Account Recovery & Brute-Force Protection

Security chain tar weakest link er motoi strong — beshirbhag real-world breach login flow diye noy, account recovery ar unthrottled credential endpoints diye hoy.

#### Secure Account Recovery Flow
1. **Request Reset (`/forgot-password`):** User email submit korle server **always identical response** (`202 Accepted`, `"If an account exists, a reset link has been sent"`) return kore — timing o same rakhte email dispatch asynchronous queue te pathan.
2. **Cryptographically Strong Token:** Minimum **256 bits** (`32 bytes`) random token generate korun. User ke raw token URL link e pathan (e.g., `https://app.example.com/reset?token=<raw>`), kintu database e shudhu `SHA-256(raw_token)` store korun. DB leak holeo attacker reset token use korte parbe na.
3. **Strict Lifetime & Single-Use:** Reset token er TTL **15 minutes** rakhun. Purono kono unused reset token thakle invalidate korun. Token use hoye gele atomically `used_at = NOW()` mark korun.
4. **Post-Reset Blast Radius Cleanup:** Password successfully reset hole **shob active sessions ebong refresh tokens revoke korun** ebong user er email e security alert pathan ("Your password was changed from IP X").
5. **Host Header Injection Prevention:** Reset link er domain kokhonoi HTTP `Host` header theke dynamically banaben na — hardcoded trusted `APP_BASE_URL` config use korun, noyto attacker `Host: evil.com` pathiye victim er email e poisoned reset link pathate pare.

#### Tiered Brute-Force & Credential Stuffing Protection
Shudhu "5 wrong attempts = lock account for 24 hours" likhle attacker ekta simple script diye apnar shob VIP customer er account lock kore **Denial of Service (DoS)** korte parbe. Production system e multi-dimensional defense lage:

- **Dimension 1 — Per-IP Rate Limit:** Sliding window (e.g., 30 login attempts per 5 minutes per IP) — noisy bots ar single-host sprays block kore. (IPv6 er khetre `/64` subnet level e limit korun, karon single attacker er kache billions of IPv6 addresses thake.)
- **Dimension 2 — Per-Account Progressive Backoff:** Same account e consecutive failure barle exponential delay ba step-up challenge (CAPTCHA / WebAuthn / email verification) add korun:
  - Attempts 1–4: Normal response.
  - Attempts 5–9: Require CAPTCHA or 2s–8s backoff.
  - Attempts 10+: Temporary soft lock (15 min) for password login only — existing valid sessions ba Passkey login jeno block na hoy, ebong user ke email e alert din.
- **Dimension 3 — IP + Account Tuple Bucket:** Shudhu specific IP theke specific account e brute-force block korun; ete legitimate user onno network/device theke login korte parbe, attacker DoS korte parbe na.
- **Dimension 4 — Distributed Credential Stuffing Detection:** Attacker 10,000 residential proxy IP theke protita IP diye matro 1 ta kore attempt kore (low-and-slow). Eita dhorar jonno global failure ratio monitor korun (normal ~5–15% login failure rate hothat > 60% e uthle), unique-accounts-per-IP track korun, ebong breached password corpus er against e block korun.

## 4. Practical Examples (Code / SQL / Config)

Ekhon amra production-ready 3 ta implementation dekhi: database schema, Argon2id + pepper + timing-safe login service, ebong TOTP replay-safe verification + Redis tiered brute-force limiter.

### 4.1 PostgreSQL 16 Authentication Schema

Ei schema ta password credentials (versioned algorithm metadata shoho), synced/hardware WebAuthn passkeys, single-use hashed MFA recovery codes, ebong hashed password reset tokens clean bhabe model kore. Schema migration patterns er jonno dekhun [Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations).

```sql
-- Core user identity and password credential table
CREATE TABLE users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email               CITEXT NOT NULL UNIQUE,
    password_hash       TEXT,                    -- Nullable for passkey-only accounts
    pepper_version      SMALLINT NOT NULL DEFAULT 1,
    mfa_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    totp_secret_enc     BYTEA,                   -- AES-256-GCM ciphertext (IV + tag + secret)
    totp_key_version    SMALLINT,                -- KMS key version for rotation
    last_totp_step      BIGINT NOT NULL DEFAULT 0, -- Replay protection: floor(unix_ts / 30)
    password_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- WebAuthn / Passkey public keys (one user can register multiple devices)
CREATE TABLE webauthn_credentials (
    credential_id   BYTEA PRIMARY KEY,           -- Raw credential ID from authenticator
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key_cose BYTEA NOT NULL,              -- COSE-encoded public key
    sign_count      BIGINT NOT NULL DEFAULT 0,   -- Monotonic counter (0 for synced passkeys)
    transports      TEXT[] NOT NULL DEFAULT '{}', -- e.g., {'internal','hybrid'}
    backup_eligible BOOLEAN NOT NULL DEFAULT FALSE,
    backup_state    BOOLEAN NOT NULL DEFAULT FALSE,
    device_name     TEXT NOT NULL,
    last_used_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_webauthn_user_id ON webauthn_credentials(user_id);

-- Single-use MFA recovery codes (only SHA-256 hashes stored)
CREATE TABLE mfa_recovery_codes (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash  BYTEA NOT NULL UNIQUE,            -- SHA-256(normalized_code)
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_recovery_codes_unused
    ON mfa_recovery_codes(user_id)
    WHERE used_at IS NULL;

-- Short-lived, single-use password reset tokens (hashed at rest)
CREATE TABLE password_reset_tokens (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE,            -- SHA-256(raw_256bit_token)
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_reset_tokens_user_active
    ON password_reset_tokens(user_id, expires_at)
    WHERE used_at IS NULL;
```

Kheyal korun: `password_hash` nullable rakha hoyeche jate future e pure passkey-only accounts support kora jay; `totp_secret_enc` raw Base32 string noy borong AES-GCM ciphertext; ebong `mfa_recovery_codes` o `password_reset_tokens` e partial index (`WHERE used_at IS NULL`) active rows lookup fast rakhe.

### 4.2 Argon2id + Pepper + Anti-Enumeration Login (TypeScript / Node.js 20+)

Ei implementation e 3 ta critical production safeguard ache: (1) HMAC-SHA256 peppering before Argon2id, (2) user exist na korleo **dummy hash verify** kora jate response latency diye attacker valid email enumerate korte na pare, ebong (3) parameter upgrade hole login er shomoy transparent rehashing.

```ts
import crypto from "node:crypto";
import argon2 from "argon2";

// OWASP 2025 recommended Argon2id baseline (~120-200ms on modern vCPU)
const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

const CURRENT_PEPPER_VERSION = 2;

// Loaded from KMS / Secret Manager at startup; never stored in DB
const PEPPERS: Record<number, Buffer> = {
  1: Buffer.from(process.env.AUTH_PEPPER_V1_HEX ?? "", "hex"),
  2: Buffer.from(process.env.AUTH_PEPPER_V2_HEX ?? "", "hex"),
};

// Precomputed valid Argon2id hash generated at startup for timing equalization
let dummyPasswordHash: string;

export async function initPasswordHasher(): Promise<void> {
  if (PEPPERS[CURRENT_PEPPER_VERSION].length < 32) {
    throw new Error("AUTH_PEPPER_V2_HEX must be at least 32 bytes (256 bits)");
  }
  dummyPasswordHash = await hashPassword(crypto.randomBytes(32).toString("hex"));
}

function applyPepper(plainPassword: string, pepperVersion: number): string {
  const pepperKey = PEPPERS[pepperVersion];
  if (!pepperKey || pepperKey.length < 32) {
    throw new Error(`Missing or invalid pepper key for version ${pepperVersion}`);
  }
  // Pre-hashing with HMAC also protects against >72-byte password DoS / truncation
  return crypto
    .createHmac("sha256", pepperKey)
    .update(plainPassword.normalize("NFKC"), "utf8")
    .digest("base64");
}

export async function hashPassword(plainPassword: string): Promise<string> {
  const peppered = applyPepper(plainPassword, CURRENT_PEPPER_VERSION);
  return argon2.hash(peppered, ARGON2_OPTIONS);
}

export interface UserCredentialRecord {
  id: string;
  passwordHash: string | null;
  pepperVersion: number;
}

export interface PasswordVerifyResult {
  authenticated: boolean;
  needsRehash: boolean;
}

export async function verifyUserPassword(
  user: UserCredentialRecord | null,
  candidatePassword: string
): Promise<PasswordVerifyResult> {
  // Guard: reject absurdly long inputs before hashing to prevent CPU DoS
  if (candidatePassword.length === 0 || candidatePassword.length > 1024) {
    return { authenticated: false, needsRehash: false };
  }

  // Anti-enumeration: always run full Argon2id verification even when user is missing
  const targetHash = user?.passwordHash ?? dummyPasswordHash;
  const pepperVersion = user?.pepperVersion ?? CURRENT_PEPPER_VERSION;
  const pepperedCandidate = applyPepper(candidatePassword, pepperVersion);

  const isMatch = await argon2.verify(targetHash, pepperedCandidate);

  if (!user || !user.passwordHash || !isMatch) {
    return { authenticated: false, needsRehash: false };
  }

  // Trigger transparent rehash if Argon2 parameters or pepper version upgraded
  const needsRehash =
    pepperVersion < CURRENT_PEPPER_VERSION ||
    argon2.needsRehash(user.passwordHash, ARGON2_OPTIONS);

  return { authenticated: true, needsRehash };
}
```

Kheyal korun: `plainPassword.normalize("NFKC")` Unicode compatibility normalization ensure kore (jemon accented characters different OS keyboard e alada byte sequence dite pare), ar `candidatePassword.length > 1024` check attacker ke 10MB password pathiye CPU starve korano theke bachay.

### 4.3 Replay-Safe TOTP Verifier & Tiered Redis Brute-Force Guard (TypeScript)

Ei code ta RFC 6238 TOTP verify kore (constant-time comparison + `last_totp_step` replay protection shoho) ebong Redis e atomic Lua script diye IP + Account tiered rate limiting apply kore.

```ts
import crypto from "node:crypto";
import type Redis from "ioredis";

const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_ALLOWED_SKEW_STEPS = 1; // Accept T-1, T, T+1 (90s total window)

function generateTotpForStep(secretKey: Buffer, counterStep: bigint): string {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(counterStep, 0);

  const hmac = crypto.createHmac("sha1", secretKey).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binaryCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binaryCode % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export function verifyTotpCode(
  secretKey: Buffer,
  submittedCode: string,
  lastUsedStep: bigint,
  nowMs: number = Date.now()
): { valid: boolean; matchedStep: bigint | null } {
  if (!/^\d{6}$/.test(submittedCode)) {
    return { valid: false, matchedStep: null };
  }

  const currentStep = BigInt(Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS));
  const submittedBuf = Buffer.from(submittedCode, "utf8");

  for (let delta = -TOTP_ALLOWED_SKEW_STEPS; delta <= TOTP_ALLOWED_SKEW_STEPS; delta++) {
    const step = currentStep + BigInt(delta);

    // Replay protection: never accept a step already consumed or older
    if (step <= lastUsedStep) {
      continue;
    }

    const expectedBuf = Buffer.from(generateTotpForStep(secretKey, step), "utf8");
    if (crypto.timingSafeEqual(expectedBuf, submittedBuf)) {
      return { valid: true, matchedStep: step };
    }
  }

  return { valid: false, matchedStep: null };
}

// Tiered brute-force guard: tracks both IP-wide sprays and (IP + account) failures
const IP_LIMIT_PER_5M = 30;
const IP_ACCOUNT_LIMIT_PER_15M = 5;
const ACCOUNT_STEPUP_THRESHOLD = 8;

const INCREMENT_WITH_TTL_LUA = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return count
`;

export type BruteForceDecision = "ALLOW" | "REQUIRE_CAPTCHA" | "BLOCK";

export async function checkLoginRateLimit(
  redis: Redis,
  clientIp: string,
  accountIdHash: string
): Promise<BruteForceDecision> {
  const ipKey = `auth:rl:ip:${clientIp}`;
  const tupleKey = `auth:rl:pair:${clientIp}:${accountIdHash}`;
  const acctKey = `auth:rl:acct:${accountIdHash}`;

  const [ipCount, tupleCount, acctCount] = await Promise.all([
    redis.get(ipKey).then((v) => Number(v ?? 0)),
    redis.get(tupleKey).then((v) => Number(v ?? 0)),
    redis.get(acctKey).then((v) => Number(v ?? 0)),
  ]);

  if (ipCount >= IP_LIMIT_PER_5M || tupleCount >= IP_ACCOUNT_LIMIT_PER_15M) {
    return "BLOCK";
  }
  if (acctCount >= ACCOUNT_STEPUP_THRESHOLD) {
    // Avoid hard-locking the user globally; force step-up challenge instead
    return "REQUIRE_CAPTCHA";
  }
  return "ALLOW";
}

export async function recordFailedLogin(
  redis: Redis,
  clientIp: string,
  accountIdHash: string
): Promise<void> {
  const pipeline = redis.pipeline();
  pipeline.eval(INCREMENT_WITH_TTL_LUA, 1, `auth:rl:ip:${clientIp}`, 300);
  pipeline.eval(INCREMENT_WITH_TTL_LUA, 1, `auth:rl:pair:${clientIp}:${accountIdHash}`, 900);
  pipeline.eval(INCREMENT_WITH_TTL_LUA, 1, `auth:rl:acct:${accountIdHash}`, 900);
  await pipeline.exec();
}
```

Ei pattern e `accountIdHash` (`SHA-256(normalized_email)`) use kora hoyeche jate Redis keys e plain email PII leak na hoy. Ar `checkLoginRateLimit` e `acctCount` beshi hole hard block na kore `REQUIRE_CAPTCHA` return korche — ete distributed bot attack thame kintu legitimate user account DoS er shikar hoy na.

## 5. System Designer's Trade-offs

Kono single authentication method shob use case er jonno best noy. Security posture, UX friction, infrastructure dependency, ebong client type (browser vs mobile vs M2M) er upor nirbhor kore trade-off nite hoy.

| Mechanism | Phishing Resistance | Instant Revocation | Server State / Latency | UX Friction | Primary Risk / Failure Mode |
|---|---|---|---|---|---|
| **Password + Session Cookie** | Low (AiTM vulnerable) | Yes (< 1ms Redis delete) | Stateful (1–3ms Redis lookup) | Medium (typing + resets) | Credential stuffing, weak passwords, phishing |
| **Password + TOTP MFA** | Low–Medium (blocks stuffing, not AiTM) | Yes (with sessions) | Stateful (DB secret + step check) | High (password + 6-digit app) | AiTM real-time phishing, lost device lockouts |
| **Passkeys / WebAuthn** | **High** (cryptographic origin binding) | Yes (delete credential/session) | Stateful (60s challenge + public key DB) | **Very Low** (1-tap biometric) | Cross-ecosystem sync gaps, recovery fallback weakens chain |
| **Stateless JWT + Refresh Token** | Depends on initial login factor | Partial (5–15m access window; refresh revocable) | Stateless access (< 0.2ms CPU) + Stateful refresh | Low (silent refresh) | Stolen access token valid until expiry; token storage XSS risk |
| **Email Magic Link** | Low (inbox compromise = full takeover) | Yes (session-backed) | Stateful (10–15m single-use token) | Medium (email delivery 2–30s lag) | Email delivery latency, inbox takeover, enterprise email link scanners pre-consuming links |

### Choosing the Right Strategy

- **When to use Passkeys / WebAuthn:** Consumer web/mobile apps, fintech, developer platforms, ebong enterprise admin panels jekhane phishing defense ar low login friction duitai priority. Modern best practice holo passkey ke primary login hishebe promote kora, ar password + TOTP/recovery code ke fallback rakha.
- **When to use Session-Based Auth (Opaque Cookie):** Server-rendered web apps, SaaS dashboards, ebong BFF (Backend-for-Frontend) architectures jekhane instant session revocation, zero XSS token exposure (`HttpOnly`), ebong simple logout semantics dorkar.
- **When to use Token-Based Auth (Short-Lived JWT + Rotating Refresh Token):** Native mobile apps (iOS Keychain / Android Keystore), multi-service microservice meshes jekhane protita downstream service auth DB hit korte chay na, ebong public third-party APIs (paired with OAuth 2.0).
- **When NOT to use Password-Only Auth:** Payment systems, healthcare portals, cloud consoles, ba admin interfaces — single-factor password credential stuffing ar phishing er against e unacceptable risk toiri kore.
- **When NOT to use Magic Links Alone:** High-frequency login apps (users hate switching to inbox every time), corporate environments jekhane email security gateways (`Safe Links`) automated GET request pathiye single-use link pre-consume kore fele, ba apps jekhane users shared/weak email accounts use kore.

### Summary of Pros, Cons, and Alternatives

- **Pros of Layered Auth (Passkeys + Argon2id Fallback + Short-Lived Sessions/Tokens):** Phishing-resistant default, strong offline cracking defense even after full DB leak, instant revocation on compromise, ebong smooth migration path for legacy devices.
- **Cons:** Higher engineering complexity (WebAuthn ceremony state, KMS pepper/encryption key management, Redis availability for rate limiting o sessions, cross-device recovery UX design).
- **Alternatives:** Jodi apnar team chhoto hoy ebong auth core business differentiator na hoy, custom auth build na kore **managed identity providers (IdP)** jemon Auth0, Clerk, Okta, Amazon Cognito, ba self-hosted open-source IdP (**Keycloak**, **Ory Kratos**) use korun via [OAuth 2.0 & OpenID Connect](/track-12-security/03-oauth2-and-oidc).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real-world production incident postmortems e ei 5 ta authentication bug shobcheye beshi dekha jay:

### Pitfall 1: User Enumeration via Timing Side-Channel & Error Messages
- **Symptom:** Attacker kono password guess na korei apnar system e kon kon email registered ache tar full list ber kore fele (tarpor targeted phishing ba credential stuffing chalay).
- **Root cause:** Login handler e email na pele immediately `401 "Email not found"` return kora hoy (**5ms** latency), ar email pele Argon2id run kore `401 "Wrong password"` return kora hoy (**180ms** latency). Error message identical korleo 175ms timing gap diye attacker 99.9% accuracy te valid users identify kore fele.
- **Fix:** Always return generic message (`"Invalid email or password"`) ebong user exist na korleo ekta precomputed **dummy Argon2id hash** verify korun jate response latency distribution statistically identical thake.

### Pitfall 2: Bcrypt 72-Byte Silent Truncation & Password DoS
- **Symptom:** Long passphrase use kora user ra wrong suffix dileo login hoye jay, othoba attacker 5MB password string pathiye login servers er CPU 100% saturate kore fele.
- **Root cause:** Bcrypt silently input ke 72 bytes e kete fele, ar input length upper bound validate na korle hashing/HMAC layer gigantic buffer process korte giye worker threads block kore dey.
- **Fix:** **Argon2id** use korun (no 72-byte limit), incoming password length hard-cap korun (e.g., max **1024 chars** before hashing), ebong bcrypt legacy thakle HMAC-SHA256 pre-hash (44-byte Base64) apply korun.

### Pitfall 3: Global Account Lockout Turned Into Customer DoS
- **Symptom:** Competitor ba script kiddie ekta simple script chalie apnar 10,000 customer er account e 5 bar bhul password try kore — pura customer base locked out, support queue explode kore.
- **Root cause:** Shudhu per-account counter er upore hard lockout (`locked_until = NOW() + 1 hour`) lagano hoyeche, client IP ba device context consider kora hoyni.
- **Fix:** Hard block apply korun shudhu **per-IP** ebong **(IP + account) tuple** e. Account-level failure barle hard lock na kore **step-up challenge** (CAPTCHA, email magic confirm) trigger korun, ar already-authenticated sessions ba Passkey logins open rakhun.

### Pitfall 4: Stale Sessions & Refresh Tokens Surviving Password Reset
- **Symptom:** Victim account takeover bujhte pere password reset kore, kintu attacker er purono device theke ekhono data access ar fund transfer choltei thake.
- **Root cause:** `/reset-password` endpoint shudhu `users.password_hash` update koreche, kintu Redis e active session keys ar `refresh_tokens` table er existing tokens revoke koreni.
- **Fix:** Password reset, MFA disable, ba suspected compromise e ekta single transaction/pipeline e user er **shob active sessions ebong refresh tokens revoke** korun (ba stateless JWT er jonno user er `token_valid_after` timestamp update kore gateway/auth layer e reject korun).

### Pitfall 5: Unprotected TOTP Replay & Email Scanner Consuming Reset Links
- **Symptom:** (a) Attacker intercepted TOTP code same 30s window te second time use kore new session mint kore; (b) Enterprise user ra password reset link click korlei `"Token already used"` error pay.
- **Root cause:** (a) Server shudhu TOTP math match check koreche, `last_totp_step` track koreni; (b) Corporate email gateways (Microsoft Defender Safe Links, Proofpoint) email deliver korar age automated `GET /reset?token=...` request pathiye link check kore, ar app `GET` request ei token consume kore fele.
- **Fix:** (a) Database e `last_totp_step` atomically update kore strictly `matched_step > last_totp_step` enforce korun; (b) Reset / magic links kokhonoi `GET` request e consume korben na — `GET` e confirmation page render korun ebong user explicit button click korle `POST` request e token consume korun.

### 1-Minute Cheat Sheet

- **AuthN vs AuthZ:** Authentication proves *who you are*; Authorization decides *what you can access*. Never conflate them.
- **Password Hashing Default:** Use **Argon2id** (`m=19 MiB, t=2, p=1` minimum, targeting 100–250ms) with a unique 128-bit CSPRNG **salt** per password and a KMS-managed **pepper** via HMAC-SHA256. Never use MD5, SHA-256, or unsalted hashes.
- **Anti-Enumeration:** Always return generic login/reset messages and execute a **dummy hash verification** when the email does not exist so timing leaks nothing.
- **Cookie Security:** For server-side sessions, issue 256-bit random opaque IDs, rotate ID on login (prevent session fixation), and set `HttpOnly`, `Secure`, `SameSite=Lax`, and `__Host-` prefix.
- **Token Hygiene:** Keep JWT access tokens short-lived (**5–15 min**); pair with hashed, rotating **refresh tokens** with reuse detection that revokes the entire token family on replay.
- **MFA Hierarchy:** **WebAuthn / Passkeys** (phishing-resistant) > **TOTP** (RFC 6238, encrypted secret at rest, ±1 step skew, `last_totp_step` replay guard) > **SMS OTP** (avoid for high-value apps due to SIM swap).
- **WebAuthn Core Magic:** Private key never leaves the device TPM/Secure Enclave; browser binds `origin` + server `challenge` into the signed payload, making real-time phishing sites mathematically fail verification.
- **Recovery Safety:** Generate 256-bit reset tokens, store only `SHA-256(token)` in DB, enforce 15-minute TTL, consume only on `POST` (not `GET`), and **revoke all active sessions** upon password change.
- **Brute-Force Defense:** Rate limit by **IP** (and `/64` for IPv6) + **(IP, account)** tuple; use progressive backoff or CAPTCHA on account-wide failures instead of permanent lockouts to prevent customer DoS.
- **Password Policy (NIST 800-63B):** Prioritize length (12+ chars, max 1024), drop arbitrary symbol/rotation rules, and block breached passwords via HIBP k-anonymity checks.
