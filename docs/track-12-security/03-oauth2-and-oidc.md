---
title: "OAuth 2.0 & OpenID Connect"
description: "Delegated authorization and federated identity with OAuth 2.0, PKCE, OIDC, token types, SSO, and production security hardening."
---

# OAuth 2.0 & OpenID Connect

> Password share na kore kivabe third-party app ke limited access deya jay (OAuth 2.0) ar ekta central Identity Provider diye "Sign in with Google / Okta" (OIDC + SSO) build kora jay — tar complete production blueprint.

**Prerequisites:** [Authentication](/track-12-security/02-authentication) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [REST API Design](/track-03-api-design/01-rest-api-design)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta third-party calendar scheduling app (jemon Calendly) use korte chan, jeta apnar Google Calendar e free slots check korbe ar meeting invite create korbe. OAuth 2.0 ashar age ei problem ta ekta bhoyonkor anti-pattern diye solve kora hoto: scheduling app ta direct apnar Google email ar password chaito!

Ei **credential-sharing anti-pattern** e char-ta fatal flaw ache:

1. **Over-privileged access:** Password dile third-party app shudhu Calendar na, apnar Gmail, Google Drive, YouTube, ar password reset — shob kichur full control peye jay.
2. **Stored plaintext secrets:** Third-party app ke apnar password store kore rakhte hoto, jodi oi app hack hoy tahole apnar main account compromised.
3. **No granular revocation:** Apni jodi ekta app er access bondho korte chan, tahole apnar main Google password change korte hoto, jar fole baki shob connected app-o log out hoye jeto.
4. **No auditability:** Google bujhte parto na je request ta apni nije korchen naki third-party app korche.

### The Hotel Keycard Analogy

**OAuth 2.0** ei problem ta **delegated authorization** diye solve kore. Hotel valet ba hotel keycard er kotha bhabun: apni front desk (Authorization Server) e apnar passport (password + MFA) dekhan. Front desk apnake ekta temporary keycard (Access Token) dey jeta shudhu Room 402 ar gym door open korte pare (Scopes) ar 24 ghonta por expire hoye jay (TTL). Room cleaner ke apni apnar passport den na — apni shudhu limited keycard den.

Kintu ekhane ekta critical nuance ache: **OAuth 2.0 shudhu authorization protocol — authentication protocol na.** Keycard ta bole *"ei bearer er Room 402 te dhokar permission ache"*, kintu keycard er gaye lekha thake na je keycard dhora manush-ta ashole ke. Jokhon industry "Login with Google" ba enterprise Single Sign-On (SSO) build korte giye OAuth 2.0 ke authentication er jonno hack korlo, tokhon confused deputy ar token substitution vulnerability dekha dilo.

Shei gap ta fill korar jonno **OpenID Connect (OIDC)** toiri hoyeche. OIDC holo OAuth 2.0 er upore ekta thin **identity layer** jeta standard format e ekta cryptographically signed **ID Token** (JWT) ar `/userinfo` endpoint jog kore, jate Client verify korte pare *"ei user ashole ke, kokhon login koreche, ar kon Identity Provider take authenticate koreche"*.

Real-world production systems e OAuth 2.0 + OIDC practically shob jaygay thake: consumer apps e "Sign in with Google / Apple / GitHub", B2B SaaS e enterprise SSO (Okta, Microsoft Entra ID, Auth0, Keycloak), microservice-to-microservice API calls (Client Credentials), ar smart TV / CLI tool login (Device Flow).

## 2. Architecture & Visual Diagram

Modern web apps e (OAuth 2.1 best practice onujayi) user-facing authentication o authorization er gold standard holo **Authorization Code Flow with PKCE** paired with **OIDC**. Niche puro four-role interaction ta **front-channel** (browser redirect) ar **back-channel** (server-to-server HTTPS) alada kore dekhano holo:

```mermaid
sequenceDiagram
    autonumber
    actor User as "Resource Owner (Browser)"
    participant Client as "Client App (BFF Server)"
    participant IdP as "Authorization Server (IdP)"
    participant API as "Resource Server (API)"

    User->>Client: Click "Sign in with IdP"
    Client->>Client: Generate state, nonce, code_verifier, code_challenge
    Client-->>User: 302 Redirect to /authorize (client_id, scope, state, nonce, code_challenge)
    User->>IdP: Follow redirect to /authorize
    IdP->>User: Authenticate user (password/MFA/passkey) + show consent screen
    User->>IdP: Approve requested scopes
    IdP-->>User: 302 Redirect to redirect_uri (code, state, iss)
    User->>Client: GET /callback?code=...&state=...&iss=...
    Client->>Client: Verify state matches session and iss matches IdP
    Client->>IdP: POST /token (code, code_verifier, client_auth, redirect_uri) [Back-Channel]
    IdP->>IdP: Verify SHA-256(code_verifier) == code_challenge and single-use code
    IdP-->>Client: 200 OK (id_token, access_token, refresh_token, expires_in)
    Client->>Client: Verify ID Token signature (JWKS), aud, iss, exp, nonce
    Client-->>User: Set HttpOnly Secure SameSite session cookie
    User->>Client: Request protected resource
    Client->>API: GET /v1/calendar/events (Authorization: Bearer access_token)
    API->>API: Validate access_token signature/introspection, aud, exp, scope
    API-->>Client: 200 OK (Calendar events JSON)
```

### Architecture Walkthrough

1. **Four Core Roles:**
   - **Resource Owner:** End user jar data protect kora hocche ar je consent dicche.
   - **Client (Relying Party in OIDC):** Application jeta user er pokkhe Resource Server access korte chay (ekhane ekta Backend-for-Frontend server).
   - **Authorization Server (Identity Provider / IdP in OIDC):** User ke authenticate kore, consent ney, ar tokens issue kore (jemon Okta, Auth0, Google, Keycloak).
   - **Resource Server:** Protected API jeta `Authorization: Bearer` header e asha Access Token verify kore data serve kore.
2. **Front-Channel vs Back-Channel Split:** Steps 3–8 browser er maddhome (front-channel) ghote, jar fole URL e shudhu short-lived, single-use `code` jay — kokhonoi `access_token` ba `refresh_token` browser history ba proxy logs e leak hoy na. Asol token exchange (Steps 10–12) direct Client Server ar IdP er moddhe TLS-encrypted back-channel e hoy.
3. **Cryptographic Binding:** Step 2 e generated `code_challenge` ar Step 10 e pathano `code_verifier` (PKCE) prove kore je je Client request initiate korechilo, thik shei Client-i authorization code ta redeem korche.

## 3. Deep Dive & Working Mechanism

### 3.1 OAuth 2.0 Roles & Client Types

OAuth 2.0 architecture bujhte hole age **Client Confidentiality** clear hote hobe, karon etai decide kore kon authentication mechanism safe:

- **Confidential Clients:** Server-side web apps, Backend-for-Frontend (BFF) services, ar backend microservices jara secure environment e run kore ebong `client_secret` ba private key (mTLS / `private_key_jwt`) safely store korte pare.
- **Public Clients:** Single-Page Applications (SPAs running purely in the browser), mobile apps (iOS / Android), desktop apps, ar CLI tools. Eder code user device e thake — tai ekhane kono secret rakhle reverse-engineering kore 2 minute e ber kore fela jay. Public clients kokhonoi `client_secret` er upor depend korte parbe na.

**OAuth 2.1 Consolidation:** Legacy OAuth 2.0 (RFC 6749) te Implicit Grant (`response_type=token`) ar Resource Owner Password Credentials (ROPC) flow chilo. OAuth 2.1 ei dutoke completely remove koreche: Implicit flow browser URL fragment e direct access token expose kore (Referer/XSS/history leak), ar ROPC user er password client app er hate tule diye OAuth er main purpose-i noshto kore.

### 3.2 Authorization Code Flow + PKCE (RFC 7636)

PKCE (Proof Key for Code Exchange, pronounced "pixie") age shudhu mobile apps er jonno optional chilo; ajker OAuth 2.1 best practice onujayi eta **both public AND confidential clients** er jonno mandatory.

Step-by-step cryptography:

1. **Verifier Generation:** Client ekta cryptographically random string `code_verifier` generate kore (43 theke 128 characters, URL-safe base64, minimum 256 bits of entropy).
2. **Challenge Derivation:** Client `code_challenge = BASE64URL(SHA256(ASCII(code_verifier)))` compute kore ar `/authorize` request e `code_challenge` o `code_challenge_method=S256` pathay (`plain` method kokhonoi use kora jabe na).
3. **CSRF & Replay Binding:** Client aro duto random 128-bit value generate kore HTTP-only session cookie te store kore:
   - `state`: Callback URL e CSRF attack prevent korte.
   - `nonce`: OIDC ID Token ke specific auth session er sathe bind kore replay attack prevent korte.
4. **Short-Lived Authorization Code:** User login o consent dile IdP ekta opaque `code` issue kore jar lifetime **30 to 60 seconds** (RFC 6749 maximum 10 minutes bolleo production e 60s best practice) ebong strictly **single-use**. Jodi same `code` duibar `/token` endpoint e submit hoy, tahole IdP oi code theke age issued shob tokens revoke kore dey.
5. **Back-Channel Redemption:** Client `/token` endpoint e `code`, `redirect_uri`, `code_verifier`, ar (confidential client hole) client credential pathay. IdP `SHA-256(code_verifier)` calculate kore stored `code_challenge` er sathe constant-time compare kore. Attacker jodi front-channel theke `code` churi o kore, `code_verifier` chara shey token pabe na.

### 3.3 Client Credentials Flow (Machine-to-Machine)

Jokhon kono human user involved thake na — jemon `billing-service` rat 2-tay `invoice-pdf-service` call korche, ba ekta Kubernetes CronJob telemetry API te data push korche — tokhon **Client Credentials Grant** (`grant_type=client_credentials`) use hoy.

```text
POST /oauth/token HTTP/1.1
Host: auth.example.com
Content-Type: application/x-www-form-urlencoded
Authorization: Basic base64(client_id:client_secret)

grant_type=client_credentials&scope=invoices:write+customers:read&audience=https://api.billing.internal
```

- Ekhane kono browser redirect, consent screen, ID Token, ba Refresh Token thake na.
- Access Token expire hole (typically 15–60 minutes) service ta abar `/token` call kore notun token ney.
- High-security production e static `client_secret` er bodole **Private Key JWT (`private_key_jwt`, RFC 7523)** ba **Mutual TLS (`tls_client_auth`, RFC 8705)** use kora hoy, jate secret rotation easy hoy ar symmetric secret network e transmit korte na hoy. Secret lifecycle management details er jonno [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) dekhun.

### 3.4 Device Authorization Grant (RFC 8628 — Device Flow)

Smart TV, PlayStation, IoT kiosk, ba headless CLI tool (`gh auth login`, `aws sso login`) e full web browser thake na ba TV remote diye 20-character password + MFA type kora impossible. Ekhane **Device Flow** dual-device approach use kore:

```mermaid
flowchart LR
    Device["Input-Constrained Device (TV or CLI)"] -->|"1. POST /device_authorization"| IdP["Authorization Server (IdP)"]
    IdP -->|"2. device_code, user_code, verification_uri"| Device
    Device -->|"3. Display QR + short code (WDJB-MJHT)"| User["User on Phone or Laptop"]
    User -->|"4. Open URL, login + enter code"| IdP
    Device -->|"5. Poll POST /token every 5s"| IdP
    IdP -->|"6. 200 OK access_token + refresh_token"| Device
```

Key protocol mechanics & rate limits:
- Step 2 te IdP ekta high-entropy `device_code` (machine-only), ekta short human-typeable `user_code` (8 uppercase consonants, confusing characters like `0/O/1/I` baad diye), `verification_uri`, `expires_in` (typically 600–900s), ar polling `interval` (default **5 seconds**) return kore.
- Device background e `POST /token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code` poll korte thake.
- User approve korar ag porjonto IdP HTTP 400 with `error: "authorization_pending"` return kore.
- Device jodi `interval` er cheye fast poll kore, IdP `error: "slow_down"` return kore — spec onujayi client ke polling interval at least **+5 seconds** barate hoy (jemon 5s → 10s → 15s).
- **Security caveat:** Device flow phishing-susceptible (attacker nijeder generated `user_code` victim ke pathiye approve koriye nite pare). Tai sensitive enterprise apps e device flow restrict kora hoy ba user ke device location/IP verify korano hoy.

### 3.5 Scopes & Consent Design

**Scopes** holo space-delimited strings (jemon `openid profile email calendar:events.read`) ja define kore ekta Client user er data te ki poriman delegated permission chay.

- **Least Privilege & Granular Naming:** `read_all` ba `admin` type coarse scope avoid korun. Resource + action format (`orders:read`, `orders:write`, `payments:refund`) use korun.
- **Incremental Authorization:** Signup er shomoy ekbare 12-ta permission chaile user consent screen dekhe bounce kore (consent fatigue) ar security blast radius bare. Shurute shudhu `openid email` nin; user jokhon "Sync Calendar" button click korbe, shudhu tokhon `calendar:events.write` scope er jonno abar `/authorize` trigger korun.
- **Consent Screen & `offline_access`:** First-party trusted apps e IdP consent prompt skip korte pare, kintu third-party apps e mandatory consent screen dekhate hoy. Refresh token pete hole OIDC standard onujayi `offline_access` scope request korte hoy, jate user explicitly jane je app ta background e access continue korbe.
- **Scope vs Fine-Grained Authorization:** Scope bole *"ei client app er ki korar permission ache"* (delegation boundary), kintu *"ei user ki Order #9981 edit korte parbe kina"* sheta Resource Server er RBAC/ABAC/ReBAC engine enforce kore — detail dekha jabe [Authorization Models](/track-12-security/05-authorization-models) module e.

### 3.6 ID Tokens vs Access Tokens

Production security incident er top cause gulor ekta holo ID Token ar Access Token gulie fela. Eder purpose, audience, ar format completely alada:

| Property | ID Token (OIDC) | Access Token (OAuth 2.0) |
|---|---|---|
| **Primary Purpose** | Authentication — proves user identity to the **Client** | Authorization — grants API access to the **Resource Server** |
| **Target Audience (`aud`)** | Client's `client_id` | Resource Server identifier (jemon `https://api.orders.example.com`) |
| **Format** | Always a signed JWT (JWS), optionally encrypted (JWE) | Opaque random string OR JWT (RFC 9068) |
| **Consumer** | Client Application (Relying Party) | Resource Server / API Gateway |
| **Typical Lifetime** | Short (5–60 minutes; consumed once at login to create local session) | Very short (5–15 minutes) |
| **Key Claims** | `iss`, `sub`, `aud`, `exp`, `iat`, `nonce`, `auth_time`, `email` | `iss`, `sub`, `aud`, `exp`, `scope`, `client_id`, `jti` |

**Golden Rules:**
1. **Never send an ID Token as a Bearer token to a backend API.** ID Token e `scope` thake na ar er `aud` holo Client App, API na.
2. **Never inspect an Access Token on the Client to decide who the user is.** Client er kache Access Token holo ekta opaque string; IdP jekono shomoy JWT theke opaque reference token e switch korte pare.
3. **Always key user records by `(iss, sub)` pair, never by `email`.** Email mutable (user email change korte pare, ba corporate account recycle hote pare); `(iss, sub)` globally unique ar immutable identifier.

JWT signing algorithms, key rotation, ar refresh token storage mechanics niye deep dive paben [JWTs & Session Management](/track-12-security/04-jwt-and-session-management) module e.

### 3.7 SSO, Identity Providers & OIDC Discovery

**Single Sign-On (SSO)** mane ekbar ekta central Identity Provider (IdP) e authenticate kore multiple independent apps (Relying Parties) e password na diye login kora.

How it works under the hood:
1. User `app-a.company.com` e jay → IdP (`sso.company.com`) e redirect hoy → login + MFA complete kore → IdP nijer domain e ekta **SSO session cookie** set kore → `app-a` ke authorization code dey → `app-a` nijer local session banay.
2. 10 minute por user `app-b.company.com` e jay → `app-b` user ke IdP te redirect kore → IdP dekhe browser e valid SSO session cookie already ache → password prompt skip kore instant authorization code return kore → seamless login!

**OIDC Discovery & JWKS Caching:** Hardcoded endpoint URLs ba static public keys production e outage create kore jokhon IdP signing keys rotate kore. Every compliant OIDC IdP ekta discovery document expose kore:
`GET https://idp.example.com/.well-known/openid-configuration`

Ekhane `authorization_endpoint`, `token_endpoint`, `jwks_uri`, ar supported signing algorithms (`RS256`, `ES256`) thake. Client o Resource Server `jwks_uri` theke public keys fetch kore in-memory / Redis cache kore (TTL 1–6 hours). Jodi incoming JWT header e unknown `kid` (Key ID) ashe, service ta rate-limited refresh kore (max once per 60 seconds, DoS prevent korar jonno) notun key fetch kore.

**OIDC Logout Trap:** Local app session clear korle IdP er SSO session clear hoy na — user abar login button click korlei auto-logged-in hoye jabe. Enterprise logout er jonno **RP-Initiated Logout** (`end_session_endpoint`) ebong server-to-server **OIDC Back-Channel Logout** (IdP signed `logout_token` JWT shob connected app er webhook e POST kore) use kora hoy.

**BFF Pattern for SPAs:** Browser e `localStorage` e access token/refresh token rakhle jekono XSS vulnerability (jemon compromised npm package) token churi kore nite pare. Modern best practice (IETF draft *OAuth 2.0 for Browser-Based Applications*) holo **Backend-for-Frontend (BFF)**: lightweight backend server token exchange ar refresh handle korbe, tokens server-side encrypted Redis session e thakbe, ar browser shudhu ekta `HttpOnly; Secure; SameSite=Lax` session cookie pabe. Multi-tenant B2B apps e tenant-specific IdP routing er jonno [Multi-Tenancy & SaaS](/track-10-architecture-patterns/08-multi-tenancy-saas) dekhun.

### 3.8 Common OAuth 2.0 & OIDC Vulnerabilities

1. **Open Redirect & Redirect URI Bypass:** IdP jodi `redirect_uri` exact string match na kore prefix/wildcard (`https://app.com/*`) ba regex match kore, attacker `https://app.com.evil.com` ba open redirect endpoint (`https://app.com/redirect?next=https://evil.com`) diye authorization code nijer server e steal kore. **Defense:** Strict exact-match `redirect_uri` registration (no wildcards, no path traversal).
2. **Login CSRF (Missing `state`):** Attacker nijer account e IdP login start kore callback URL `/callback?code=ATTACKER_CODE` capture kore (redeem na kore) victim ke click koray. Victim er browser attacker er account e logged in hoye jay — victim nijer credit card ba sensitive data save korle sheta attacker er account e save hoy! **Defense:** Cryptographically random `state` bound to the user's pre-login `HttpOnly` cookie, verified with constant-time comparison.
3. **Authorization Code Interception:** Mobile OS e custom URI schemes (`myapp://callback`) ekadhik app register korte pare. Malicious app code intercept kore token exchange korte pare. **Defense:** Mandatory PKCE (`S256`) + HTTPS Universal Links / App Links.
4. **IdP Mix-Up Attack (Multi-IdP Apps):** Jodi app multiple IdP support kore ar ekta malicious/compromised IdP thake, attacker honest IdP er authorization code malicious IdP er token endpoint e pathiye client ke trick korte pare. **Defense:** Per-IdP unique `redirect_uri` (jemon `/callback/google`, `/callback/okta`) ebong RFC 9207 `iss` response parameter verification.
5. **Confused Deputy / Access Token Substitution:** Client jodi OIDC ID Token verify na kore shudhu Access Token diye `/userinfo` call kore login approve kore, tahole attacker er own app (`App Evil`) e victim login korle `App Evil` je Access Token pabe, sheta direct `App Good` e replay kore victim hishebe login korte parbe (karon `App Good` check koreni je token ta tar jonno issued chilo kina). **Defense:** Always use OIDC ID Token ar verify `aud === YOUR_CLIENT_ID`.
6. **Refresh Token Replay:** Long-lived refresh token churi hole attacker maser por mas new access token generate korte pare. **Defense:** **Refresh Token Rotation with Reuse Detection** — protibar refresh korle purono refresh token invalidate hoye notun pair issue hoy; jodi kono already-used refresh token abar submit hoy, IdP bujhe jay token stolen hoyeche ar puro token family revoke kore dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Authorization Code + PKCE + OIDC Verification (TypeScript / Node.js 20+)

Nicher production-style BFF handler ta dekhanor chesta koreche kivabe `/auth/login` e `state`, `nonce`, ar PKCE `S256` challenge generate korte hoy ebong `/auth/callback` e strict issuer verification, timeout-protected back-channel token exchange, ar JWKS-backed ID Token validation korte hoy:

```ts
import crypto from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

// Immutable OIDC provider configuration loaded from environment variables
const OIDC_CONFIG = {
  issuer: process.env.OIDC_ISSUER!, // e.g. "https://sso.example.com"
  authorizationEndpoint: process.env.OIDC_AUTH_ENDPOINT!,
  tokenEndpoint: process.env.OIDC_TOKEN_ENDPOINT!,
  jwksUri: process.env.OIDC_JWKS_URI!,
  clientId: process.env.OIDC_CLIENT_ID!,
  clientSecret: process.env.OIDC_CLIENT_SECRET!,
  redirectUri: process.env.OIDC_REDIRECT_URI!,
  tokenTimeoutMs: 5_000,
} as const;

// Remote JWKS client caches keys automatically and rate-limits refreshes on unknown kid
const jwks = createRemoteJWKSet(new URL(OIDC_CONFIG.jwksUri), {
  cooldownDuration: 30_000,
  cacheMaxAge: 3_600_000,
});

export interface PendingAuthState {
  state: string;
  nonce: string;
  codeVerifier: string;
  createdAtMs: number;
}

export interface VerifiedIdentity {
  subject: string;
  issuer: string;
  email: string | undefined;
  accessToken: string;
  refreshToken: string | undefined;
  expiresIn: number;
}

function generateRandomBase64Url(byteLength: number): string {
  return crypto.randomBytes(byteLength).toString("base64url");
}

// Step 1: Build authorization URL with PKCE S256, CSRF state, and OIDC nonce
export function buildAuthorizationRequest(scopes: string[]): {
  authorizationUrl: string;
  pendingState: PendingAuthState;
} {
  const state = generateRandomBase64Url(32);
  const nonce = generateRandomBase64Url(32);
  const codeVerifier = generateRandomBase64Url(32); // 43 chars, 256 bits entropy

  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");

  const params = new URLSearchParams({
    response_type: "code",
    client_id: OIDC_CONFIG.clientId,
    redirect_uri: OIDC_CONFIG.redirectUri,
    scope: Array.from(new Set(["openid", ...scopes])).join(" "),
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return {
    authorizationUrl: `${OIDC_CONFIG.authorizationEndpoint}?${params.toString()}`,
    pendingState: { state, nonce, codeVerifier, createdAtMs: Date.now() },
  };
}

// Step 2: Validate callback params, exchange code via back-channel, and verify ID Token
export async function handleOidcCallback(
  callbackParams: URLSearchParams,
  stored: PendingAuthState
): Promise<VerifiedIdentity> {
  const MAX_AUTH_WINDOW_MS = 10 * 60 * 1_000;
  if (Date.now() - stored.createdAtMs > MAX_AUTH_WINDOW_MS) {
    throw new Error("Authorization flow expired; please restart sign-in");
  }

  const returnedError = callbackParams.get("error");
  if (returnedError) {
    throw new Error(`IdP rejected authorization: ${returnedError}`);
  }

  const code = callbackParams.get("code");
  const returnedState = callbackParams.get("state");
  const returnedIss = callbackParams.get("iss");

  if (!code || !returnedState) {
    throw new Error("Missing authorization code or state parameter");
  }

  // Constant-time comparison prevents timing side-channel leaks on state
  const stateMatches =
    returnedState.length === stored.state.length &&
    crypto.timingSafeEqual(Buffer.from(returnedState), Buffer.from(stored.state));
  if (!stateMatches) {
    throw new Error("Invalid OAuth state: possible CSRF attack");
  }

  // RFC 9207 mix-up defense: if IdP sends iss, it must exactly match expected issuer
  if (returnedIss !== null && returnedIss !== OIDC_CONFIG.issuer) {
    throw new Error("Issuer mismatch: possible IdP mix-up attack");
  }

  // Back-channel token exchange with HTTP Basic client auth and strict timeout
  const basicAuth = Buffer.from(
    `${encodeURIComponent(OIDC_CONFIG.clientId)}:${encodeURIComponent(OIDC_CONFIG.clientSecret)}`
  ).toString("base64");

  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: OIDC_CONFIG.redirectUri,
    code_verifier: stored.codeVerifier,
  });

  const tokenRes = await fetch(OIDC_CONFIG.tokenEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: tokenBody.toString(),
    signal: AbortSignal.timeout(OIDC_CONFIG.tokenTimeoutMs),
  });

  if (!tokenRes.ok) {
    throw new Error(`Token endpoint returned HTTP ${tokenRes.status}`);
  }

  const tokens = (await tokenRes.json()) as {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!tokens.id_token || !tokens.access_token) {
    throw new Error("Token response missing required id_token or access_token");
  }

  // Cryptographically verify ID Token signature, issuer, audience, expiry, and allowed algorithms
  const { payload }: { payload: JWTPayload } = await jwtVerify(tokens.id_token, jwks, {
    issuer: OIDC_CONFIG.issuer,
    audience: OIDC_CONFIG.clientId,
    algorithms: ["RS256", "ES256"],
    clockTolerance: 5,
  });

  if (payload.nonce !== stored.nonce) {
    throw new Error("ID Token nonce mismatch: possible replay attack");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new Error("ID Token missing subject (sub) claim");
  }

  return {
    subject: payload.sub,
    issuer: OIDC_CONFIG.issuer,
    email: typeof payload.email === "string" ? payload.email : undefined,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in ?? 300,
  };
}
```

**Keno ei code ta production-safe:** `pendingState` ta server-side encrypted session (ba `HttpOnly; SameSite=Lax; Secure` signed cookie) te store kore callback e read kora hoy ebong use korar sathe sathe delete kore deya hoy (single-use). `algorithms: ["RS256", "ES256"]` explicitly pin koray `alg: none` ba symmetric `HS256` algorithm-confusion attack possible hoy na. `AbortSignal.timeout(5_000)` ensure kore je IdP slow hole client worker threads hang korbe na.

### 4.2 Client Credentials Token Caching with Early Refresh (Go 1.22+)

Microservice-to-microservice calls e protita outbound request e `/token` call korle IdP rate-limit khabe ar latency +80ms bere jabe. Nicher Go client ta thread-safe token caching, proactive refresh (expiry er 60s age refresh), ar bounded HTTP timeout implement kore:

```go
package oauthclient

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	defaultRefreshSkew = 60 * time.Second
	tokenHTTPTimeout   = 5 * time.Second
)

type Config struct {
	TokenURL     string
	ClientID     string
	ClientSecret string
	Audience     string
	Scopes       []string
}

type tokenResponse struct {
	AccessToken string `json:"access_token"`
	TokenType   string `json:"token_type"`
	ExpiresIn   int64  `json:"expires_in"`
}

// M2MTokenProvider caches OAuth 2.0 Client Credentials tokens safely across goroutines.
type M2MTokenProvider struct {
	cfg        Config
	httpClient *http.Client

	mu          sync.RWMutex
	accessToken string
	expiresAt   time.Time
}

func NewM2MTokenProvider(cfg Config) (*M2MTokenProvider, error) {
	if cfg.TokenURL == "" || cfg.ClientID == "" || cfg.ClientSecret == "" {
		return nil, errors.New("token URL, client ID, and client secret are required")
	}
	return &M2MTokenProvider{
		cfg:        cfg,
		httpClient: &http.Client{Timeout: tokenHTTPTimeout},
	}, nil
}

// GetToken returns a cached access token or refreshes it before expiry using double-checked locking.
func (p *M2MTokenProvider) GetToken(ctx context.Context) (string, error) {
	p.mu.RLock()
	if p.accessToken != "" && time.Now().Add(defaultRefreshSkew).Before(p.expiresAt) {
		token := p.accessToken
		p.mu.RUnlock()
		return token, nil
	}
	p.mu.RUnlock()

	p.mu.Lock()
	defer p.mu.Unlock()

	// Re-check after acquiring write lock so only one goroutine hits the IdP during expiry
	if p.accessToken != "" && time.Now().Add(defaultRefreshSkew).Before(p.expiresAt) {
		return p.accessToken, nil
	}

	form := url.Values{
		"grant_type": {"client_credentials"},
		"scope":      {strings.Join(p.cfg.Scopes, " ")},
	}
	if p.cfg.Audience != "" {
		form.Set("audience", p.cfg.Audience)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.cfg.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("build token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(p.cfg.ClientID, p.cfg.ClientSecret)

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("request token from IdP: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token endpoint failed with status %d", resp.StatusCode)
	}

	var parsed tokenResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return "", fmt.Errorf("decode token response: %w", err)
	}
	if parsed.AccessToken == "" || parsed.ExpiresIn <= 0 {
		return "", errors.New("invalid token payload from IdP")
	}

	p.accessToken = parsed.AccessToken
	p.expiresAt = time.Now().Add(time.Duration(parsed.ExpiresIn) * time.Second)
	return p.accessToken, nil
}
```

**Engineering insight:** Double-checked locking (`RLock` → `Lock` → re-check) ensure kore je 500 concurrent goroutine ekshathe expired token dekhe IdP te thundering herd create korbe na — matro 1-ta goroutine `/token` call korbe, baki 499-ta fresh cached token peye jabe. `defaultRefreshSkew` (60 seconds) clock drift ar network latency buffer hishebe kaj kore.

### 4.3 Refresh Token Rotation & Reuse Detection Schema (PostgreSQL 16)

Apni jodi nijeder Authorization Server build koren (ba multi-tenant BFF token vault maintain koren), tahole refresh token rotation o consent persistence er jonno PostgreSQL schema ta erokom howa uchit:

```sql
-- Registered OAuth 2.0 clients with strict exact-match redirect URIs
CREATE TABLE oauth_clients (
    client_id          TEXT PRIMARY KEY,
    client_type        TEXT NOT NULL CHECK (client_type IN ('confidential', 'public')),
    client_secret_hash TEXT, -- Argon2id hash; NULL for public clients
    redirect_uris      TEXT[] NOT NULL CHECK (cardinality(redirect_uris) > 0),
    allowed_scopes     TEXT[] NOT NULL,
    require_pkce       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT confidential_requires_secret CHECK (
        (client_type = 'public' AND client_secret_hash IS NULL) OR
        (client_type = 'confidential' AND client_secret_hash IS NOT NULL)
    )
);

-- Refresh token families supporting rotation and automatic theft (reuse) detection
CREATE TABLE oauth_refresh_tokens (
    token_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id          UUID NOT NULL,
    token_hash         BYTEA NOT NULL UNIQUE, -- SHA-256 hash of raw opaque refresh token
    client_id          TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_subject       TEXT NOT NULL,
    granted_scopes     TEXT[] NOT NULL,
    issued_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at         TIMESTAMPTZ NOT NULL,
    rotated_at         TIMESTAMPTZ,           -- Non-NULL once exchanged for a child token
    revoked_at         TIMESTAMPTZ            -- Non-NULL on logout or reuse-detection breach
);

CREATE INDEX idx_refresh_tokens_family ON oauth_refresh_tokens (family_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_refresh_tokens_user_client ON oauth_refresh_tokens (user_subject, client_id);

-- Atomic reuse-detection query pattern:
-- If a token arrives where rotated_at IS NOT NULL, a stolen token was replayed.
-- Immediately revoke the entire token family so both attacker and victim must re-authenticate.
UPDATE oauth_refresh_tokens
SET revoked_at = NOW()
WHERE family_id = $1
  AND revoked_at IS NULL;
```

**Schema design rationale:** Raw refresh token kokhonoi database e plaintext e store kora hoy na — shudhu `SHA-256` digest (`token_hash`) thake, jate read-only SQL injection ba backup leak holeo attacker token use korte na pare. `family_id` diye ekta login session er shob rotated tokens linked thake; jodi kono purono (`rotated_at IS NOT NULL`) token abar `/token` endpoint e ashe, `UPDATE ... WHERE family_id = $1` ekta single indexed query te puro chain revoke kore dey.

## 5. System Designer's Trade-offs

Kon flow ba protocol choose korben sheta depend kore client environment, human user presence, ar enterprise requirement er upor:

| Flow / Protocol | Client Type | Human User Present? | Browser Required? | Token / Artifact Returned | Security Strength | Best Fit |
|---|---|---|---|---|---|---|
| **Auth Code + PKCE (BFF / Confidential)** | Confidential (Web server) | Yes | Yes | ID Token + Access Token + Refresh Token (server-side) | Highest (no tokens in browser) | Web apps, SaaS dashboards, B2B/B2C portals |
| **Auth Code + PKCE (Public SPA / Native)** | Public (Mobile / SPA) | Yes | Yes (System browser / ASWebAuthSession) | ID Token + Access Token + Rotating Refresh Token | High (XSS risk in SPA; safer on native OS keychain) | iOS/Android apps, static SPAs without backend |
| **Client Credentials** | Confidential (Service) | No | No | Access Token only | Highest (with mTLS or `private_key_jwt`) | Microservices, CronJobs, backend API integrations |
| **Device Authorization Grant** | Public (IoT / CLI / TV) | Yes (on 2nd device) | No (uses phone/laptop browser) | Access Token + Refresh Token | Medium (phishing risk on `user_code`) | Smart TVs, gaming consoles, CLI tools (`gh`, `aws`) |
| **SAML 2.0 (Enterprise SSO)** | Enterprise SP | Yes | Yes | Signed XML Assertion | High (mature, verbose XML attack surface) | Legacy B2B enterprise IdPs that do not support OIDC |

### When to use OAuth 2.0 + OIDC

- **Delegated third-party API access:** Jokhon external developers ba partner apps ke apnar users er data te scoped, revocable access dite chan (jemon Slack apps, GitHub integrations).
- **Federated login & Enterprise SSO:** Jokhon B2B customers chaiybe tader Okta / Microsoft Entra ID / Google Workspace account diye apnar SaaS e login korte, ba multiple internal microservices e ekta unified login lage.
- **Zero-trust service-to-service auth:** Jokhon microservices er moddhe short-lived, scope-bound credentials chai static API keys er poriborte.

### When NOT to use OAuth 2.0 + OIDC

- **Simple single-app authentication with no third-party APIs or SSO:** Ekta choto standalone CRUD app e jekhane shudhu email + password / passkey login dorkar, shekhane nijeder full OAuth 2.0 Authorization Server build kora massive over-engineering. Standard server-side session cookies use korun — detail dekha jabe [Authentication](/track-12-security/02-authentication) e.
- **Fine-grained object-level authorization:** OAuth scopes coarse capability bole (`docs:write`), kintu *"User A ki Document #42 er owner naki viewer?"* ei logic OAuth scopes e encode korte gele token bloat hoy ar stale permission bug ashe. Etar jonno dedicated [Authorization Models](/track-12-security/05-authorization-models) (RBAC/ABAC/ReBAC) use korun.

### Pros

- **Zero password exposure:** Client apps kokhonoi user credentials dekhe na; credential stuffing blast radius drastically kome.
- **Centralized MFA & policy enforcement:** IdP te ekbar Passkey, conditional access, ba IP geofencing enable korle connected shob 50-ta app instantly protected hoye jay.
- **Granular, time-bound, revocable delegation:** Short-lived access tokens (5–15 min) ar specific scopes compromised token er damage limit kore.
- **Modern JSON / REST ergonomics:** OIDC JSON + JWT + HTTPS use kore, ja mobile apps ar modern web gateways er sathe SAML 2.0 er XML signatures er cheye onek cleanly integrate hoy.

### Cons

- **High protocol complexity:** State, nonce, PKCE, redirect URI validation, token rotation, ar JWKS caching er ekta step miss korlei critical security vulnerability toiri hoy.
- **Single point of availability risk:** Central IdP down hole notun logins ar token refreshes fail kore. High-availability deployments e cached JWKS + graceful degradation plan thaka mandatory.
- **Immediate revocation latency with JWT access tokens:** Stateless JWT access tokens expiry er age revoke kora mushkil, tai short TTL (5–15 min) ba API Gateway level e Redis revocation list / token introspection (RFC 7662) maintain korte hoy (extra 2–5ms network hop).

### Alternatives

- **SAML 2.0:** Enterprise B2B SSO te ekhono widely used. Legacy enterprises (healthcare, banking, Fortune 500) onek shomoy SAML mandatory kore; modern SaaS platforms WorkOS, Auth0, ba Keycloak use kore behind-the-scenes OIDC ar SAML dutoi support kore.
- **Mutual TLS (mTLS) / SPIFFE-SPIRE:** Internal Kubernetes service mesh e Client Credentials token exchange er bodole direct cryptographic workload identity certificates use kora jay — details paben [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh) e.
- **API Keys / HMAC Signatures:** Simple developer-facing B2B APIs (jemon Stripe secret keys, webhooks) jekhane user delegation lage na, shekhane scoped API keys + [Rate Limiting](/track-03-api-design/06-rate-limiting) simple ar effective.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Storing Access & Refresh Tokens in `localStorage` in SPAs

- **Symptom:** Ekta third-party analytics script ba unescaped comment field e XSS vulnerability exploit howar sathe sathe attackers thousands of active user sessions hijack kore, even password change korleo attacker access dhore rakhe.
- **Root cause:** `localStorage` same-origin e run howa jekono JavaScript er jonno globally readable. Okhane refresh token rakhle attacker token ta exfiltrate kore nijer machine theke indefinitely new access tokens mint korte pare.
- **Fix:** Production web apps e **BFF (Backend-for-Frontend)** pattern use korun — tokens shudhu server-side encrypted session store (jemon Redis) e rakhun ar browser e shudhu `HttpOnly; Secure; SameSite=Lax` cookie din. BFF impossible hole in-memory Web Worker token storage + short-lived rotating refresh tokens + strict Content-Security-Policy (CSP) enforce korun ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).

### Pitfall 2: Skipping `aud` (Audience) Validation on Resource Servers

- **Symptom:** Company er internal `analytics-api` er jonno issued ekta low-privilege access token diye attacker `payments-api` te valid requests execute korte parlo!
- **Root cause:** `payments-api` shudhu JWT signature ar `exp` check koreche (jehutu duto API same IdP share kore, signature valid chilo!), kintu `aud` claim verify koreni. Same bug ghote jokhon API ekta OIDC ID Token ke Access Token hishebe accept kore ney.
- **Fix:** Protita Resource Server ar [API Gateway](/track-02-networking/07-proxies-and-api-gateways) te middleware level e strictly verify korun: (1) `iss` matches expected IdP, (2) `aud` contains this exact API's unique resource identifier, (3) `typ` header (if RFC 9068 `at+jwt`) matches access token, ebong (4) required `scope` present ache.

### Pitfall 3: Wildcard `redirect_uri` Matching Leading to Account Takeover

- **Symptom:** Security researcher report korlo je specially crafted login link click korle victim er valid OAuth authorization code attacker er server e chole jacche.
- **Root cause:** Developer preview environments (`*.staging.app.com`) support korar jonno IdP te wildcard `https://*.app.com/*` allow korechilo. Attacker ekta abandoned subdomain takeover kore ba app er open-redirect endpoint (`/out?url=https://evil.com`) combine kore code steal koreche.
- **Fix:** IdP te **exact byte-for-byte string matching** enforce korun `redirect_uri` er jonno. Dynamic preview URLs dorkar hole ekta fixed central auth-broker redirect URI (`https://auth-callback.app.com/callback`) use korun jeta signed `state` dekhe allowlisted preview domain e redirect korbe.

### Pitfall 4: Uncached JWKS Endpoint Causing Cascading Outage

- **Symptom:** Traffic 5x spike howar por API latency p99 45ms theke 2.5s e jump korlo, tarpor shob authenticated endpoints HTTP 500/401 return kora shuru korlo.
- **Root cause:** Protita incoming API request e JWT verify korar jonno microservice ta IdP er `/.well-known/jwks.json` endpoint e live HTTP GET korchilo. IdP 100 req/sec rate limit hit kore HTTP 429 deya shuru korlo, jar fole puro backend auth fail korlo.
- **Fix:** JWKS public keys in-memory (ar shared [Redis](/track-07-caching/04-redis-deep-dive) cache) e 1–6 ghontar jonno cache korun. Unknown `kid` dekhle matro rate-limited background refresh (max 1 request per 30–60s per instance) trigger korun, ar IdP temporarily unreachable hole last-known-good keys diye fallback serve korun.

### Pitfall 5: Ignoring Refresh Token Rotation Race Conditions in Multi-Tab Apps

- **Symptom:** Users complain korche je 2-3 ta browser tab ekshathe open rakhle hothat shob tab theke auto-logout hoye jacche.
- **Root cause:** Access token expire howar thik shei muhurte Tab A ar Tab B dutoi same refresh token `RT_1` niye `/token` e request pathay. Tab A succeed kore `RT_2` pay, kintu 30ms pore Tab B er request pouchale IdP dekhe `RT_1` already rotated — reuse detection trigger hoye puro session family revoke hoye jay!
- **Fix:** BFF layer e per-session distributed mutex (ba singleflight lock) use kore concurrent refresh requests serialize korun, ebong IdP te ekta choto **grace / leeway window (5–10 seconds)** configure korun jekhane same client/IP theke concurrent refresh same rotated pair return kore family revoke na kore.

### 1-Minute Cheat Sheet

- **OAuth 2.0 = Authorization (delegated access); OIDC = Authentication (federated identity) built on top of OAuth 2.0.**
- **Default user login flow (OAuth 2.1):** Always use **Authorization Code + PKCE (`S256`)** — never Implicit Grant (`response_type=token`) or ROPC (password grant).
- **Confidential vs Public clients:** Only backend servers can safely hold `client_secret` or private keys; SPAs and mobile apps are public clients.
- **Machine-to-machine (no human):** Use **Client Credentials** with token caching, early refresh skew (60s), and prefer `private_key_jwt` or mTLS over static secrets.
- **TVs, IoT, and CLIs:** Use **Device Authorization Grant (RFC 8628)** and respect `interval` + `slow_down` polling backoff.
- **Token separation rule:** Client verifies **ID Token** (`aud = client_id`, `nonce`, `iss`); Resource Server verifies **Access Token** (`aud = api_id`, `scope`, `exp`). Never swap them.
- **Immutable user key:** Always map local accounts to the composite `(iss, sub)` pair — never rely on mutable `email` claims.
- **Core security checklist:** Exact-match `redirect_uri`, constant-time `state` (CSRF), `nonce` (replay), PKCE `S256` (code interception), RFC 9207 `iss` check (mix-up), and Refresh Token Rotation with reuse detection.
- **SPA storage rule:** Prefer the **Backend-for-Frontend (BFF)** pattern with `HttpOnly; Secure; SameSite=Lax` cookies; avoid storing tokens in `localStorage`.
- **JWKS hygiene:** Cache IdP public keys locally with rate-limited refresh on unknown `kid`, and explicitly allowlist asymmetric algorithms (`RS256`, `ES256`).
