---
title: "Webhooks & Outbound Event Delivery"
description: "Webhook vs polling, delivery guarantees, HMAC signatures, replay protection, receiver deduplication, delivery architecture, and dead-letter handling."
---

# Webhooks & Outbound Event Delivery

> Apnar system jokhon external customer ba partner der real-time event pathay — payment success, shipment update, ba git push — tokhon shudhu ekta `POST` request marlei kaaj shesh hoy na. Ei module e amra shikhbo kivabe Stripe ba GitHub er moto reliable, secure, ar scalable outbound webhook delivery system design kora hoy.

**Prerequisites:** [REST API Design](/track-03-api-design/01-rest-api-design) · [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries) · [TLS & HTTPS](/track-02-networking/05-tls-and-https)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta payment gateway banachen (bKash ba Stripe er moto). Apnar 10,000 jon merchant ache. Ekjon customer jokhon merchant er website e checkout kore, payment confirm hote 3 theke 45 second lagte pare (bank 3DS verification, mobile PIN confirmation). Merchant er server kivabe janbe payment ta succeed korlo naki fail korlo?

Prothom idea hote pare **polling**: merchant protiti 5 second por por apnar API call korbe — `GET /v1/payments/pay_123`. Ekhon math ta korun:

- 10,000 merchant jodi protiti 5 second e 100 ta pending order poll kore, apnar server e ashe `200,000 requests/sec`.
- Tar moddhe **98.5%+ request er uttor "ekhono pending"** — puro CPU, bandwidth, ar database read waste.
- Ar jodi load komate polling interval 5 minute kore den, tahole user payment kore 5 minute dhore "Processing..." spinner dekhe boshe thakbe.

Ei problem er solution holo **Webhooks** — jake onek shomoy **"reverse API"** ba **"HTTP push callback"** bola hoy. Client bar bar jiggesh na kore, provider ke ekta HTTPS URL register kore dey (`https://merchant.example.com/webhooks/payments`). Jokhon kono state change hoy, provider nijei HTTP `POST` request diye event ta merchant ke push kore dey.

Ekta real-world analogy nei: apni online e parcel order korlen. **Polling** mane protiti 10 minute por por dorja khule rastay takiye dekha delivery man esheche kina. **Webhook** mane doorbell lagano — parcel ashle delivery man bell bajabe, apni tokhon dorja khulben. Zero wasted trip, ar instant notification.

Kintu production e ekta simple `fetch(merchantUrl, { method: 'POST', body })` likhe dilei shob bhenge porbe:

- **Network failure ar downtime:** Merchant er server deploy cholche ba 30 second down. Oi `POST` fail korle payment confirm hoyeo order ship hobe na.
- **Security ar spoofing:** Merchant er webhook URL public internet e thake. Kono attacker jodi fake `payment.succeeded` payload pathay, merchant free te product ship kore dibe.
- **Noisy neighbor problem:** Ekjon merchant er server protiti request e 15 second hang hoye thake. Oi ekjon er karone baki 9,999 jon healthy merchant er webhook queue jam hoye delay hobe.
- **Out-of-order ar duplicate delivery:** Retry er karone same event 2 bar jete pare, ba `order.canceled` er pore purono `order.paid` retry hoye pouchate pare.

Real world e webhooks prai shob developer platform er backbone: Stripe payment events, GitHub CI/CD triggers, Twilio SMS delivery receipts, Shopify order notifications, ar Slack bot events. Tai outbound event delivery design kora backend system design er ekta critical skill.

## 2. Architecture & Visual Diagram

Ekta production-grade webhook delivery service kokhono main API request path theke directly merchant ke HTTP call kore na. Borong DB commit theke event capture kore ekta isolated asynchronous delivery pipeline diye pathay.

```mermaid
flowchart LR
  APP["Core Service (Orders / Payments)"] --> DB[("Primary DB + Outbox Table")]
  DB --> RELAY["Outbox Relay (CDC / Poller)"]
  RELAY --> BUS["Event Bus (Kafka / SQS)"]
  BUS --> FANOUT["Subscription Fan-out Service"]
  FANOUT --> META[("Endpoints & Secrets DB")]
  FANOUT --> Q1["Queue: Healthy Endpoints"]
  FANOUT --> Q2["Queue: Slow / Retry Endpoints"]
  Q1 --> WORKER["Delivery Workers (HMAC Signer)"]
  Q2 --> WORKER
  WORKER --> EGRESS["Egress Proxy (SSRF Filter + TLS)"]
  EGRESS --> CUST["Customer Webhook Endpoint"]
  WORKER --> LOGS[("Delivery Attempts Log DB")]
  WORKER -. "retries exhausted" .-> DLQ["Dead-Letter Queue (DLQ)"]
  DLQ --> REPLAY["Replay API & Alerting"]
  REPLAY -. "manual / bulk re-drive" .-> Q2
```

**Diagram walkthrough:**

- **Core Service + Outbox Table:** Payment confirm howar shathe shathe same database transaction e `outbox_events` table e event insert hoy. Ete database commit ar event publish er moddhe dual-write bug hoy na ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
- **Outbox Relay → Event Bus:** Relay component committed event gulo ke durable message broker e publish kore ([Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)).
- **Subscription Fan-out Service:** Ekta event (jemon `invoice.paid`) er jonno kon kon tenant er endpoint subscribed ache ta `Endpoints & Secrets DB` theke lookup kore protiti endpoint er jonno alada delivery job toiri kore.
- **Isolated Queues (Healthy vs Slow/Retry):** Slow ba failing endpoint gulo ke alada retry queue ba per-tenant partition e isolate kora hoy, jate ekta broken receiver onno healthy tenant der block korte na pare.
- **Delivery Workers + Egress Proxy:** Worker payload ke tenant er secret diye HMAC-SHA256 sign kore, strict timeout diye **Egress Proxy** er maddhome request pathay. Egress proxy private IP ar cloud metadata IP block kore SSRF attack atkay.
- **Delivery Attempts Log DB:** Protiti attempt er HTTP status code, latency, ar response snippet save hoy — customer dashboard e debug korar jonno.
- **Dead-Letter Queue (DLQ) & Replay API:** Shob retry fail korle delivery ta DLQ te jay, tenant alert pay, ar endpoint thik korar por Replay API diye abar pathano jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Webhook vs Polling: Latency, Waste, and Reconciliation

Webhook ar polling er moddhe choice shudhu "push vs pull" na — eta latency, infrastructure cost, ar reliability er math.

Dhorun apnar platform e 50,000 tenant ache ar ekjon tenant er average 10 ta event per hour hoy (~0.0028 events/sec per tenant):

| Strategy | Requests / sec (50k tenants) | Useful responses | Average notification latency |
|---|---|---|---|
| Short polling (every 5s) | 10,000 RPS | ~140 RPS (1.4%) | 2.5s |
| Short polling (every 60s) | 833 RPS | ~140 RPS (16.8%) | 30s |
| Webhooks (event-driven push) | ~140 RPS | 140 RPS (100%) | 150ms–500ms |

Short polling e 5 second latency pete gele 98.6% traffic wasted. **Long polling** (server response hold kore rakhe 25–30s porjonto jotokkhon na event ashe) empty request komay, kintu 50,000 concurrent open TCP connection hold korte hoy — jeta load balancer ar memory pressure baray ([Real-Time Communication](/track-02-networking/09-real-time-communication)).

Tobe senior engineer ra ekta golden rule follow kore: **Webhooks for low-latency notification, Polling API for reconciliation.** Kono webhook provider 100% network uptime guarantee korte pare na (customer er firewall misconfigured thakte pare ba DNS expire hote pare). Tai protiti serious webhook provider ekta `GET /v1/events?created_gte=...` polling endpoint o dey, jate receiver ra hourly ba nightly reconciliation job chaliye kono missed event catch korte pare.

### 3.2 Delivery Guarantees, Retries, and Backoff

HTTP network unreliable — packet drop hote pare, receiver `200 OK` pathanor thik age TCP connection reset hote pare. Ei karone distributed system e HTTP boundary paar kore **exactly-once delivery mathematically impossible** ([Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).

Real-world webhook system gulo **at-least-once delivery** guarantee dey: provider retry korte thakbe jotokkhon na receiver `2xx` status code return kore (ar retry budget shesh na hoy). Ete receiver kono event miss korbe na, kintu **same event ekadhik bar ashte pare** — tai receiver ke oboshshoi idempotent hote hobe.

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> InFlight: Worker picks job
  InFlight --> Delivered: HTTP 2xx within timeout
  InFlight --> RetryScheduled: HTTP 408 / 429 / 5xx or timeout
  InFlight --> DeadLettered: Non-retryable 4xx (400 / 401 / 404 / 410)
  RetryScheduled --> InFlight: Backoff timer fires
  RetryScheduled --> DeadLettered: Max attempts exhausted
  DeadLettered --> Pending: Manual or bulk replay triggered
  Delivered --> [*]
```

#### Retry Classification (Kon response e retry korbo?)

Shob failure e blind retry kora dangerous. Status code dekhe decision nite hoy:

1. **Success (`200`–`299`):** Delivery complete. Redirect (`301`, `302`, `307`, `308`) kokhono blindly follow korben na — redirect diye attacker SSRF bypass korte pare ba infinite loop banate pare. Production webhook sender ra `3xx` ke failure hisebe treat kore.
2. **Retryable failures (`408 Request Timeout`, `429 Too Many Requests`, `500`–`599`, DNS timeout, TCP connection refused, TLS handshake error):** Temporary issue. Exponential backoff with full jitter diye retry korun ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)). `429` response e `Retry-After` header thakle shei duration respect korun (capped at a safe maximum like 1 hour).
3. **Non-retryable client failures (`400`, `401`, `403`, `404`, `422`):** Receiver er endpoint bug ba wrong URL. Immediate retry korle lav nai — kichu provider short retry window (e.g., 2–3 attempts over 15 min) rakhe jodi customer wrong deploy rollback kore, tarpor DLQ te pathay.
4. **Permanent gone (`410 Gone`):** Receiver explicitly bolche "ei endpoint ar exist kore na". Immediately stop retrying ar subscription disable kore din.

#### Realistic Retry Schedule & Timeouts

Industry standard (Stripe, Svix, GitHub style) retry schedule holo exponential backoff + random jitter, total window 24 theke 72 ghonta:

- Attempt 1: immediate (`t = 0s`)
- Attempt 2: `~5s` (+ jitter)
- Attempt 3: `~30s`
- Attempt 4: `~2m`
- Attempt 5: `~10m`
- Attempt 6: `~30m`
- Attempt 7: `~2h`
- Attempt 8: `~6h`
- Attempt 9: `~12h`
- Attempt 10: `~24h`

Outbound HTTP client er strict timeout thaka mandatory: **TCP connect timeout `2–3s`**, **overall response timeout `5–10s`**. Jodi kono receiver 10 second er moddhe `2xx` dite na pare, worker connection close kore retry schedule korbe. Ei karone receiver er jonno **Fast-Ack Pattern** mandatory: receiver webhook receive kore signature verify korbe, payload nijer internal queue (SQS/Redis/Postgres table) e persist korbe, ar **500ms er bhitore `200 OK` ba `202 Accepted` return korbe** — baki heavy business logic (PDF invoice generate, email pathano, third-party API call) background worker korbe.

### 3.3 HMAC Signature Verification & Zero-Downtime Secret Rotation

Webhook endpoint public internet e exposed thake. TLS (HTTPS) shudhu transit e data encrypt kore ar client ke server er identity verify korte dey — kintu TLS diye **receiver janbe na request ta ashole Stripe pathaise naki kono attacker** (unless mTLS use kora hoy, ja SaaS customer der jonno operationally heavy).

Standard solution holo **HMAC-SHA256** (Hash-based Message Authentication Code) shared secret diye:

1. **Setup:** Provider protiti webhook endpoint er jonno ekta high-entropy random secret generate kore (e.g., `whsec_` + 32 cryptographically random bytes) ar customer ke ekbar dekhay. Secret ta KMS diye encrypted obosthay store thake ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
2. **Signing (Sender side):** Sender HTTP header e timestamp (`t`) ar unique message ID (`webhook-id`) set kore. Tarpor ekta **canonical string** banay:
   `signed_payload = "<webhook_id>.<unix_timestamp>.<raw_request_body>"` (Standard Webhooks specification format; Stripe uses `<timestamp>.<raw_body>`).
   Erpor `HMAC_SHA256(secret, signed_payload)` compute kore header e pathay (e.g., `Webhook-Signature: v1,<base64_sig>`).
3. **Verification (Receiver side):**
   - **Rule 1 (Raw Bytes Only):** Receiver ke HTTP socket theke pawa **exact raw byte stream** (`rawBody`) diye HMAC compute korte hobe. JSON parse kore abar `JSON.stringify` korle whitespace ba key ordering change hoye signature mismatch hobe.
   - **Rule 2 (Constant-Time Comparison):** Computed HMAC ar header theke pawa HMAC kokhono `===` ba `==` diye compare korben na. Regular string comparison prothom mismatched byte e return kore — attacker millisecond/nanosecond latency measure kore byte-by-byte valid signature guess korte pare (**timing attack**). Shob shomoy `crypto.timingSafeEqual` (Node.js) ba `hmac.Equal` (Go) use korun.

#### Zero-Downtime Secret Rotation

Secret leak hole ba compliance policy er karone protiti 90 din e secret rotate korte hoy. Jodi sender ek shot e secret change kore dey, tahole customer code update korar age shob webhook fail korbe!

Solution holo **Dual-Secret Grace Window**:

1. Tenant "Rotate Secret" click korle provider notun secret (`S_new`) generate kore, kintu purono secret (`S_old`) ke **24 ghonta active rakhe**.
2. Ei 24 ghonta sender protiti payload duita secret diyei sign kore header e pathay:
   `Webhook-Signature: v1,<sig_from_S_new> v1,<sig_from_S_old>`
3. Receiver header ke split kore protiti `v1` signature er shathe nijer configured secret verify kore — **jekono ekta match korlei valid**.
4. Customer downtime chharai nijer config e `S_new` deploy kore. 24 ghonta por `S_old` expire hoye jay.

### 3.4 Replay Protection

Dhorun ekjon attacker kono compromised proxy ba debug log theke ekta legitimate `payment.succeeded` webhook request (headers + body shoho) capture korlo. 10 minute por she exact same request ta abar apnar endpoint e replay korlo.

Signature valid! Karon payload ba secret kono tai change hoy nai. Tahole receiver kivabe atkabey?

**Two-layer Replay Protection:**

1. **Signed Timestamp + Tolerance Window:** Timestamp (`webhook-timestamp`) ta HMAC signed payload er part — tai attacker timestamp change korte parbe na (change korle signature invalid hobe). Receiver check kore: `|now - timestamp| <= 300 seconds` (5 minute window, clock skew allow korar jonno). 5 minute er purono request instantly `400 Bad Request` diye reject hobe.
2. **Idempotency / Event ID Deduplication inside the window:** Attacker jodi 5 minute er **bhitorei** request ta 10 bar replay kore? Tokhon timestamp check pass korbe! Ejonno receiver ke protiti processed `webhook-id` (e.g., `evt_01J9...`) ekta fast store e record rakhte hobe (PostgreSQL `UNIQUE` index ba Redis `SET key 1 NX EX 86400`). Same `webhook-id` abar ashle receiver business logic skip kore `200 OK` return korbe.

```mermaid
sequenceDiagram
  participant Sender as Webhook Worker
  participant API as Customer Receiver API
  participant DB as Receiver DB / Queue
  participant Worker as Customer Async Worker

  Sender->>API: POST /webhooks (webhook-id, timestamp, signature, rawBody)
  API->>API: Check timestamp within 300s window
  API->>API: Verify HMAC-SHA256 on rawBody (timingSafeEqual)
  API->>DB: INSERT INTO webhook_inbox (event_id) ON CONFLICT DO NOTHING
  alt Duplicate event_id
    DB-->>API: 0 rows inserted (already seen)
    API-->>Sender: 200 OK (idempotent no-op)
  else New event_id
    DB-->>API: 1 row inserted + job enqueued
    API-->>Sender: 202 Accepted (fast ack under 500ms)
    Worker->>DB: Process event & apply version-guarded state update
  end
```

### 3.5 Ordering & Deduplication on the Receiver

Distributed delivery pipeline e **strict FIFO ordering expect kora ekta classic trap**. Keno out-of-order hoy?

- Event 1 (`order.paid`, `seq=1`) delivery te receiver er server e transient `502 Bad Gateway` khelo -> retry scheduled 30s pore.
- 2 second por Event 2 (`order.refunded`, `seq=2`) gelo ar `200 OK` pelo!
- 28 second por Event 1 retry hoye `200 OK` pelo.

Receiver jodi blindly `UPDATE orders SET status = payload.status` chalay, tahole refunded order abar `paid` hoye jabe — catastrophic financial bug!

#### Receiver-Side Ordering Solutions

1. **Monotonic Sequence / Version Guard (Best for Fat Payloads):** Sender protiti event e entity-scoped monotonic version ba `updated_at` timestamp pathay (e.g., `entity_version: 42`). Receiver conditional update chalay:
   `UPDATE orders SET status = $1, version = $2 WHERE id = $3 AND version < $2`.
   Stale event (`version = 41`) quietly ignored hoye jay — state machine kokhono pichone jay na.
2. **Thin Payload ("Fetch-on-Notify") Pattern:** Sender puro object na pathiye shudhu event metadata pathay: `{ "id": "evt_123", "type": "order.updated", "resource_id": "ord_99" }`. Receiver eta peye provider er API call kore (`GET /v1/orders/ord_99`) latest authoritative state fetch kore. Ete out-of-order issue eliminate hoy ar sensitive PII webhook log e leak howar risk kome — trade-off holo extra API round-trip (burst traffic e sender er API te thundering herd create korte pare).
3. **State-Transition Matrix Validation:** Receiver nijer domain state machine enforce kore (e.g., `REFUNDED` state theke `PAID` state e transition illegal -> reject or log anomaly).

### 3.6 Webhook Delivery Service Design at Scale

Nije jokhon ekta SaaS platform er outbound webhook delivery system banaben (Stripe, Svix, Hookdeck scale e), 5 ta core engineering challenge solve korte hoy:

#### 1. Noisy Neighbor Isolation (Fair Queuing)
Dhorun 10,000 tenant ekta shared RabbitMQ/SQS queue share korche. Tenant A er server down, protiti request 10 second timeout khacche, ar tar 50,000 event queue te jome geche. Shob worker thread Tenant A er 10s timeout wait korte giye busy hoye gele Tenant B (jar endpoint 40ms e reply dey) er webhook 20 minute delay hobe!

**Fixes:**
- **Separate Initial vs Retry Queues:** Fresh event gulo fast queue te thakbe; failed retry gulo alada retry queue te jabe.
- **Per-Endpoint Concurrency Caps & Rate Limiting:** Redis semaphore ba token bucket diye protiti endpoint e max concurrent in-flight requests (e.g., max 10–50 concurrent) ar max RPS enforce korun ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)).
- **Fair Scheduling / Tiered Queues:** Slow endpoint detect korle (p95 latency > 2s ba error rate > 20%) dynamically "penalty/slow queue" te demote korun, jekhane limited worker pool allocated thake.

#### 2. Outbound SSRF (Server-Side Request Forgery) Protection
Webhook delivery service mane apni user-supplied URL e nijer cloud infrastructure theke HTTP request pathachen. Ekjon malicious tenant jodi webhook URL hisebe dey:
- `http://169.254.169.254/latest/meta-data/iam/security-credentials/` (AWS IMDSv1 credentials!)
- `http://10.0.1.15:6379/` (apnar internal Redis!)
- `http://127.0.0.1:8080/admin` (worker er localhost!)

Regex diye URL string check kora **enough na**! Karon attacker nijer domain `evil.com` ke `127.0.0.1` e point korte pare, ba **DNS Rebinding** attack korte pare (prothom DNS lookup e public IP return kore validation pass korbe, 1 second por actual HTTP request er shomoy TTL=0 DNS `169.254.169.254` return korbe).

**Production SSRF Defense (Defense in Depth):**
- Dedicated isolated VPC subnet / **Egress Proxy** (jemon Smokescreen, Envoy, ba Squid) diye shob outbound webhook traffic route korun — proxy er nijoshsho kono internal service access ba IAM role thakbe na.
- Enforce **HTTPS-only** (`https://`, port `443` only in production).
- **Connect-time IP validation:** Custom DNS dialer use korun jeta TCP socket open korar thik muhurte resolved IP check kore block korbe: loopback (`127.0.0.0/8`, `::1`), RFC 1918 private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), multicast, ar CGNAT (`100.64.0.0/10`) ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).
- **Disable HTTP redirects** completely.

#### 3. Per-Endpoint Circuit Breakers & Auto-Disable
Ekta tenant jodi 3 din dhore 100% `500` ba connection timeout dey, continuously retry kore apnar worker burn korar kono mane nai.
- **Short-term Circuit Breaker:** Endpoint e 50+ consecutive failure (ba 1 minute e >95% failure) hole circuit `OPEN` kore 5 minute cool-down din ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)). Half-open state e 1 ta probe request pathiye recovery check korun.
- **Long-term Auto-Disable:** Continuous 72 ghonta (ba 7 din) shob delivery fail hole endpoint ta automatically `disabled` state e niye jan ar tenant ke email/dashboard alert pathan ("Your webhook endpoint was disabled after 72h of consecutive failures").

#### 4. Event Schema Evolution & Versioning
Webhook payload holo ekta public API contract ([API Contracts, Versioning & Evolution](/track-03-api-design/07-api-contracts-versioning)). Tenant jokhon endpoint register kore, tokhon API version pin kore rakha uchit (e.g., `api_version: "2026-01-01"`). Notun field add kora backward-compatible (additive), kintu field rename/delete korle customer er JSON parser crash korbe.

#### 5. Observability & Customer Self-Service Debugging
Webhook issue debug korte support ticket komanor best upay holo customer-facing Delivery Logs: protiti event er `webhook_id`, timestamp, HTTP status code, response latency, request headers, ar truncated response body (max 4 KB, sensitive headers redacted) 14–30 din store kore rakha.

### 3.7 Dead-Letter Handling & Replay Strategy

Retries jokhon exhaust hoye jay (ba permanent `4xx` / `410` ashe), event ta silent bhabe drop kora jabe na — eta **Dead-Letter Queue (DLQ)** ba database e `status = 'dead_lettered'` hisebe move korte hoy.

Bhalo dead-letter architecture e 4 ta jinish thake:

1. **Structured Metadata:** Shudhu raw payload na — `event_id`, `endpoint_id`, `tenant_id`, `attempt_count`, `last_http_status`, `last_error_reason`, ar `dead_lettered_at` save korun.
2. **Proactive Alerting:** Tenant ke email/Slack alert pathan (rate-limited, jate 10,000 failed event e 10,000 email na jay — 1 ta digest alert per hour!).
3. **Safe Replay (Re-drive) API:** Customer bug fix korar por dui bhabe replay korte parbe:
   - Single event replay: `POST /v1/webhook-endpoints/{id}/deliveries/{event_id}/replay`
   - Bulk time-range replay: `POST /v1/webhook-endpoints/{id}/recover` (`since`, `until`)
   **Critical detail:** Replay korar shomoy **original `webhook-id` preserve korun** (jate receiver deduplicate korte pare), kintu **notun fresh `webhook-timestamp` ar fresh HMAC signature compute korun** — nahole receiver er 5-minute replay guard old timestamp dekhe reject kore dibe!
4. **Controlled Replay Rate:** Customer jodi 48 ghonta down thakar por 500,000 DLQ event ekshathe replay click kore, sobgulo full speed e pathale customer er newly recovered server abar crash korbe (**thundering herd on recovery**). Replay worker er jonno dedicated throttled rate limit (e.g., 50 RPS per endpoint) set korun ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Receiver: HMAC Verification, Replay Guard & Dual-Secret Rotation (TypeScript)

Nicher Node.js 20+ / TypeScript module ta production webhook receiver er security boundary implement kore. Lokkho korun kivabe `rawBody` (`Buffer`) use kora hoyeche, 5-minute replay tolerance check kora hoyeche, constant-time comparison use kora hoyeche, ar zero-downtime secret rotation er jonno multiple secrets support kora hoyeche.

```ts
// webhook-verifier.ts — Standard Webhooks style HMAC-SHA256 verification
import crypto from 'node:crypto';

const REPLAY_TOLERANCE_SECONDS = 300; // 5-minute tolerance for clock skew + replay window
const SIGNATURE_VERSION_PREFIX = 'v1,';

export interface WebhookHeaders {
  webhookId: string;
  webhookTimestamp: string;
  webhookSignature: string;
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifies an incoming webhook using raw request bytes and one or more active secrets.
 * Supporting an array of secrets enables zero-downtime key rotation.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  headers: WebhookHeaders,
  activeSecrets: readonly string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): VerifyResult {
  if (!headers.webhookId || !headers.webhookTimestamp || !headers.webhookSignature) {
    return { valid: false, reason: 'Missing required webhook security headers' };
  }
  if (activeSecrets.length === 0) {
    return { valid: false, reason: 'No signing secrets configured' };
  }

  // 1. Replay protection: reject timestamps outside +/- 5 minutes
  const timestamp = Number(headers.webhookTimestamp);
  if (!Number.isInteger(timestamp)) {
    return { valid: false, reason: 'Invalid webhook-timestamp format' };
  }
  if (Math.abs(nowSeconds - timestamp) > REPLAY_TOLERANCE_SECONDS) {
    return { valid: false, reason: 'Timestamp outside replay tolerance window' };
  }

  // 2. Parse space-delimited signatures (e.g. "v1,abc... v1,def...")
  const candidateSignatures = headers.webhookSignature
    .split(' ')
    .filter((token) => token.startsWith(SIGNATURE_VERSION_PREFIX))
    .map((token) => token.slice(SIGNATURE_VERSION_PREFIX.length));

  if (candidateSignatures.length === 0) {
    return { valid: false, reason: 'No v1 signatures present in header' };
  }

  // 3. Build canonical signed payload from exact raw bytes (never re-serialized JSON)
  const prefix = Buffer.from(`${headers.webhookId}.${headers.webhookTimestamp}.`, 'utf8');
  const signedPayload = Buffer.concat([prefix, rawBody]);

  // 4. Compare every (secret, candidateSignature) pair in constant time
  for (const secret of activeSecrets) {
    const keyBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
    const expectedDigest = crypto
      .createHmac('sha256', keyBytes)
      .update(signedPayload)
      .digest();

    for (const candidateBase64 of candidateSignatures) {
      const candidateDigest = Buffer.from(candidateBase64, 'base64');
      // timingSafeEqual throws if buffer lengths differ; check length first
      if (
        candidateDigest.length === expectedDigest.length &&
        crypto.timingSafeEqual(candidateDigest, expectedDigest)
      ) {
        return { valid: true };
      }
    }
  }

  return { valid: false, reason: 'Signature mismatch' };
}
```

Ei verifier ta Express ba Fastify e use korar shomoy oboshshoi route-level raw body parser (`express.raw({ type: 'application/json' })`) use korte hobe, global `express.json()` na. Verification pass korar porei `JSON.parse(rawBody.toString('utf8'))` kore event ta queue te push kore `202 Accepted` return korun.

### 4.2 Receiver: Idempotent Inbox & Out-of-Order Guard (PostgreSQL 16 SQL)

Duita problem ekshathe solve korar jonno PostgreSQL e Transactional Inbox + Version-Guarded State Update pattern use kora hoy: (1) duplicate webhook delivery ignore kora, ar (2) stale out-of-order event jate newer order status overwrite korte na pare ta ensure kora.

```sql
-- 1. Deduplication inbox table: guarantees each provider event_id is processed at most once
CREATE TABLE webhook_inbox (
    event_id        TEXT PRIMARY KEY,              -- provider's unique webhook-id (e.g. evt_01J9...)
    provider        TEXT NOT NULL,                 -- e.g. 'stripe', 'bkash'
    event_type      TEXT NOT NULL,                 -- e.g. 'payment.succeeded'
    payload         JSONB NOT NULL,
    received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at    TIMESTAMPTZ
);

-- Periodic retention cleanup index (e.g. drop inbox rows older than 30 days)
CREATE INDEX idx_webhook_inbox_received_at ON webhook_inbox (received_at);

-- 2. Domain entity table with monotonic event version for out-of-order protection
CREATE TABLE orders (
    id                  UUID PRIMARY KEY,
    status              TEXT NOT NULL,
    last_event_version  BIGINT NOT NULL DEFAULT 0, -- monotonic sequence from provider
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Atomic receiver transaction: deduplicate + version-guarded update in one round-trip
BEGIN;

-- Step A: Insert into inbox; returns 0 rows if this exact event_id was already ingested
WITH inserted AS (
    INSERT INTO webhook_inbox (event_id, provider, event_type, payload)
    VALUES ('evt_01J9XK2M8P', 'stripe', 'payment.refunded', '{"order_id":"...","version":14}'::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id
)
-- Step B: Only apply state transition if event is new AND newer than current entity version
UPDATE orders
SET status             = 'refunded',
    last_event_version = 14,
    updated_at         = now()
WHERE id = '550e8400-e29b-41d4-a716-446655440000'
  AND last_event_version < 14
  AND EXISTS (SELECT 1 FROM inserted);

COMMIT;
```

Ekhane beauty ta dekhun:
- Jodi same `evt_01J9XK2M8P` network retry er karone 3 bar ashe, `ON CONFLICT (event_id) DO NOTHING` 0 row return kore, ar `UPDATE orders` execute hoy na — 100% idempotent.
- Jodi purono `version = 12` event retry hoye `version = 14` er pore ashe, `AND last_event_version < 14` condition match korbe na — tai refunded order kokhono abar `paid` hoye jabe na.

### 4.3 Sender: Outbound Delivery Worker with SSRF Guard & Full-Jitter Backoff (TypeScript)

Ebar sender side e dekhi. Ekta production webhook delivery worker kivabe DNS-level SSRF check kore, payload sign kore, strict timeout diye HTTP `POST` pathay, redirect block kore, ar response status onujayi `delivered`, `retry`, ba `dead_letter` decide kore.

```ts
// webhook-dispatcher.ts — Outbound webhook delivery worker with SSRF protection & backoff
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

const REQUEST_TIMEOUT_MS = 5_000;
const MAX_ATTEMPTS = 10;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000; // 6 hours cap
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000; // cap customer Retry-After at 1 hour

export interface DeliveryJob {
  eventId: string;
  endpointUrl: string;
  signingSecret: string; // base64 secret without prefix
  payloadJson: string;
  attempt: number; // 1-based attempt counter
}

export type DeliveryOutcome =
  | { status: 'delivered'; httpStatus: number; latencyMs: number }
  | { status: 'retry'; nextRetryMs: number; reason: string; httpStatus?: number }
  | { status: 'dead_letter'; disableEndpoint: boolean; reason: string; httpStatus?: number };

/** Rejects private, loopback, link-local (AWS/GCP metadata), and reserved IPv4/IPv6 ranges. */
function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true; // 10.0.0.0/8, 127.0.0.0/8, 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    return false;
  }
  const normalized = ip.toLowerCase();
  return (
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') || // IPv6 ULA
    normalized.startsWith('fe80:') || // IPv6 link-local
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:169.254.') ||
    normalized.startsWith('::ffff:10.')
  );
}

/** Full-jitter exponential backoff prevents synchronized retry storms across endpoints. */
function computeBackoffMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
    }
  }
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt - 1));
  return Math.floor(Math.random() * ceiling) + 1_000;
}

export async function deliverWebhook(job: DeliveryJob): Promise<DeliveryOutcome> {
  const parsed = new URL(job.endpointUrl);
  if (parsed.protocol !== 'https:') {
    return { status: 'dead_letter', disableEndpoint: true, reason: 'Only HTTPS endpoints allowed' };
  }

  // SSRF check: resolve DNS and verify every returned IP is public.
  // Note: In production, pair this with a dedicated egress proxy / custom connect hook
  // to completely close the TOCTOU DNS-rebinding window.
  const addresses = await dns.lookup(parsed.hostname, { all: true });
  if (addresses.length === 0 || addresses.some((entry) => isBlockedIp(entry.address))) {
    return { status: 'dead_letter', disableEndpoint: true, reason: 'Blocked private or reserved IP' };
  }

  // Sign with fresh timestamp on every attempt (critical for replays and retries)
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(job.payloadJson, 'utf8');
  const signedInput = Buffer.concat([Buffer.from(`${job.eventId}.${timestamp}.`, 'utf8'), rawBody]);
  const signature = crypto
    .createHmac('sha256', Buffer.from(job.signingSecret, 'base64'))
    .update(signedInput)
    .digest('base64');

  const startMs = Date.now();
  let response: Response;
  try {
    response = await fetch(job.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'MyPlatform-Webhooks/1.0',
        'Webhook-Id': job.eventId,
        'Webhook-Timestamp': timestamp,
        'Webhook-Signature': `v1,${signature}`,
      },
      body: rawBody,
      redirect: 'error', // Never follow redirects (prevents SSRF redirect bypass)
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Network error';
    if (job.attempt >= MAX_ATTEMPTS) {
      return { status: 'dead_letter', disableEndpoint: false, reason: `Exhausted retries: ${reason}` };
    }
    return { status: 'retry', nextRetryMs: computeBackoffMs(job.attempt, null), reason };
  }

  const latencyMs = Date.now() - startMs;

  if (response.status >= 200 && response.status < 300) {
    return { status: 'delivered', httpStatus: response.status, latencyMs };
  }

  if (response.status === 410) {
    return {
      status: 'dead_letter',
      disableEndpoint: true,
      httpStatus: 410,
      reason: 'Endpoint returned 410 Gone; auto-disabled',
    };
  }

  const isRetryable =
    response.status === 408 || response.status === 429 || response.status >= 500;

  if (!isRetryable || job.attempt >= MAX_ATTEMPTS) {
    return {
      status: 'dead_letter',
      disableEndpoint: false,
      httpStatus: response.status,
      reason: isRetryable ? 'Max retry attempts exhausted' : `Non-retryable HTTP ${response.status}`,
    };
  }

  return {
    status: 'retry',
    httpStatus: response.status,
    nextRetryMs: computeBackoffMs(job.attempt, response.headers.get('Retry-After')),
    reason: `Transient HTTP ${response.status}`,
  };
}
```

Lokkho korun duita subtle production detail:
1. Protiti retry attempt e `timestamp` ar `signature` **notun kore generate** hoyeche. Purono signed header reuse korle 10 minute porer retry receiver er 5-minute replay window e reject hoye jeto!
2. `redirect: 'error'` set kora hoyeche, karon attacker public URL (`https://evil.com/hook`) diye validation pass kore `302 Found -> http://169.254.169.254/...` redirect marle `fetch` default e redirect follow kore internal metadata fetch kore felto!

## 5. System Designer's Trade-offs

Outbound event delivery er ekmatro upay webhook na. System designer hisebe apnar use-case onujayi shothik delivery mechanism select korte hobe:

| Mechanism | Direction | Latency | Infra Complexity | Firewall / NAT Friendly | Best Fit |
|---|---|---|---|---|---|
| Short Polling | Client pulls periodically | Medium–High (interval bound) | Very low | Yes (outbound HTTP) | Low-frequency status checks, simple cron sync, reconciliation fallback |
| Long Polling | Client holds HTTP open | Low (near real-time) | Medium (connection limits) | Yes (outbound HTTP) | Legacy browser fallback, environments where inbound port blocked |
| Webhooks (HTTP Push) | Server pushes via HTTPS POST | Low (100ms–500ms) | High (sender: queues, retries, DLQ, SSRF) | Requires public HTTPS endpoint on receiver | Server-to-server B2B / SaaS events (Stripe, GitHub, Shopify) |
| Server-Sent Events (SSE) | Server streams over persistent HTTP | Very low (<50ms) | Medium (stateful connections) | Yes (outbound HTTP) | Browser live dashboards, LLM token streaming, stock tickers |
| WebSockets | Full-duplex persistent TCP | Very low (<20ms) | High (sticky sessions, scaling) | Yes (HTTP upgrade) | Chat apps, multiplayer games, collaborative editors |
| Shared Event Bus (Kafka / EventBridge) | Broker-mediated pub/sub | Very low (<50ms) | High (broker ops / cloud lock-in) | Private VPC or cloud-managed | High-throughput internal microservices, AWS-to-AWS partner integration |

### Fat Payload vs Thin Payload ("Fetch-on-Notify") Trade-off

Webhook design e arekta critical trade-off holo payload size:

| Dimension | Fat Payload (Full Resource Snapshot) | Thin Payload (Event ID + Resource ID only) |
|---|---|---|
| Network calls | 1 HTTP POST | 1 POST + 1 GET callback (2x round-trips) |
| Ordering hazard | High (stale snapshot can overwrite newer state) | Low (GET always returns latest authoritative state) |
| Data sensitivity / PII | Sensitive data sits in delivery logs & queues | Minimal PII in transit; access controlled by API auth |
| Spike / Burst behavior | Receiver absorbs burst smoothly | 10,000 events trigger 10,000 simultaneous GETs back to sender (self-DDoS) |

### When to use Webhooks

- Server-to-server integration jekhane external partner ba customer ke asynchronous state change instantly janate hobe (payment settled, video transcoding finished, PR merged).
- Event rate sporadic ba unpredictable (polling korle 95%+ empty response ashbe).
- Receiver der public HTTPS infrastructure ache ar tara standard HTTP ecosystem use kore.

### When NOT to use Webhooks

- **Browser ba mobile client e push korte:** Client er kono public URL nai — SSE, WebSockets, ba Push Notification (APNs/FCM) use korun.
- **High-throughput firehose (>10,000 events/sec per tenant):** HTTP per-event overhead ar TLS handshake bottleneck hoye jabe — batch webhooks, gRPC streaming, ba cloud event bridge (AWS EventBridge / Kafka) use korun.
- **Strict sub-second ordering mandatory:** Distributed HTTP delivery te FIFO guarantee maintain kora kothin — partitioned log (Kafka) better fit.
- **Internal microservice communication:** Nijer same VPC er service gulo ke webhook diye call korar dorkar nai — message queue ba event bus directly use korun.

### Pros of Webhooks

- **Near-zero wasted traffic:** Shudhu event ghotlei network call hoy — polling er moto empty request nai.
- **Universal interoperability:** HTTP + JSON + HMAC prai shob programming language ar framework e zero SDK dependency te integrate kora jay.
- **Low notification latency:** Event commit howar kichu hundred millisecond er bhitorei partner notify hoy.

### Cons of Webhooks

- **High sender-side operational burden:** Reliable delivery service banate queue isolation, retries, backoff, circuit breakers, SSRF egress proxy, DLQ, ar debugging UI lagbe.
- **Harder local development & firewall traversal:** Customer der local machine e test korte tunnel (ngrok / Stripe CLI) lage, ar strict corporate firewall er pichone thaka enterprise server inbound HTTP allow kore na.
- **No built-in flow control:** Sender burst korle chhoto customer server overwhelm hoye crash korte pare (receiver-configured rate limits na thakle).

### Alternatives

- **Webhook-as-a-Service (Svix, Hookdeck, Convoy):** Nije delivery infrastructure na baniye managed ba self-hosted open-source webhook engine use kora — chhoto team er jonno months of engineering time bachay.
- **Cloud Partner Event Buses (AWS EventBridge Partner Events, GCP Pub/Sub):** Cloud-native SaaS customer der jonno direct broker-to-broker delivery — kono public webhook URL ba HMAC management lage na.
- **Polling + Event Log API (`GET /v1/events`):** High-security enterprise customer jara inbound firewall port khulte pare na, tader jonno cursor-paginated event feed.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **JSON parse korar por HMAC signature verify kora.**
  *Symptom:* Production e random bhabe 30–100% legitimate webhook `401 Invalid Signature` diye reject hocche, jokhon sender payload e unicode character, float formatting (`10.0` vs `10`), ba key order change kore.
  *Root cause:* Framework middleware (`express.json()`) request body parse kore object baniye felse, ar receiver `JSON.stringify(req.body)` er upor HMAC chalacche — original byte stream match korche na.
  *Fix:* Webhook route e dedicated raw byte body parser use korun (`Buffer`), exact raw bytes er upor HMAC verify kore tarpor JSON parse korun.

- **Webhook handler e synchronous heavy processing kora.**
  *Symptom:* Ekta webhook event 5–10 bar kore duplicate process hocche, customer 5 ta confirmation email pacche, ar sender endpoint auto-disable kore dicche.
  *Root cause:* Receiver webhook er bhitorei PDF invoice generate, email SMTP call, ar slow DB report chalacche — 12 second lagay sender er 5s timeout trigger hoye retry loop shuru hoyeche.
  *Fix:* **Fast-Ack pattern** follow korun: signature verify → raw event internal durable queue / inbox table e insert → 500ms er moddhe `202 Accepted` return → background worker e heavy logic run korun.

- **Outbound webhook worker e SSRF protection na thaka.**
  *Symptom:* Security audit ba bug bounty te attacker webhook URL `http://169.254.169.254/latest/meta-data/` ba internal service IP set kore cloud IAM credentials steal korlo.
  *Root cause:* Worker direct VPC network theke user-supplied URL e HTTP request korche kono IP blocklist, egress proxy, ba redirect restriction chhara.
  *Fix:* Shob outbound webhook traffic dedicated isolated Egress Proxy diye pathan, HTTPS-only enforce korun, HTTP redirects disable korun, ar connect-time e loopback/private/link-local IP ranges block korun.

- **Single shared queue te shob tenant er webhook delivery kora (Noisy Neighbor).**
  *Symptom:* Ekjon minor customer er server down hoye 504 timeout dicche, ar shei karone apnar biggest enterprise customer er payment webhook 25 minute delay hocche.
  *Root cause:* Shob tenant same FIFO queue ar worker pool share korche — failing tenant er slow timeouts shob worker slot occupy kore felse.
  *Fix:* Initial delivery ar retry queue alada korun, per-endpoint max concurrency limit enforce korun, ar failing/slow endpoint ke circuit breaker ba isolated slow-lane queue te demote korun.

- **HMAC thakleo replay protection ar deduplication na rakha.**
  *Symptom:* Network blip er karone same `payment.succeeded` webhook 2 bar pouchalo, ar customer er wallet e double credit add hoye gelo (ba attacker old request replay kore exploit korlo).
  *Root cause:* Receiver shudhu signature check koreche, kintu timestamp window (`±300s`) ba `webhook-id` uniqueness check kore nai.
  *Fix:* Signed timestamp 5-minute window te enforce korun, ar protiti `webhook-id` PostgreSQL `UNIQUE` inbox table (ba Redis `SET NX`) e record kore idempotent processing guarantee korun.

- **Strict delivery ordering assume kore blind overwrite kora.**
  *Symptom:* Cancelled ba refunded order hotath abar `active` / `paid` status e fire jacche, support team matha chulkacche.
  *Root cause:* Purono `order.paid` webhook retry hoye `order.refunded` er pore pouchache, ar receiver blind `UPDATE orders SET status = ...` chalaiyeche.
  *Fix:* Monotonic entity `version` / sequence check (`WHERE last_event_version < $new_version`) use korun, domain state-transition rules enforce korun, othoba thin-payload pattern e latest state API theke fetch korun.

### 1-Minute Cheat Sheet

- **Webhooks = reverse API (HTTP push)**: polling er 95%+ empty request waste eliminate kore ar sub-second notification dey, kintu **reconciliation polling API** always backup hisebe rakhte hoy.
- **At-least-once delivery** holo reality — HTTP boundary te exactly-once impossible; tai protiti receiver ke **idempotent** hote hobe (`webhook-id` deduplication).
- **Fast-Ack on Receiver:** Verify signature → persist to inbox/queue → return `200`/`202` within 500ms; heavy kaaj background worker e korun.
- **HMAC-SHA256 verification:** Always sign `<webhook_id>.<timestamp>.<raw_body>` exact raw bytes diye, ar `timingSafeEqual` diye compare korun (never `===`).
- **Zero-downtime secret rotation:** 24h dual-secret window te header e notun ar purono duita signature-i pathan; jekono ekta match korlei accept.
- **Two-layer Replay Protection:** Signed timestamp `±300s` window check + `webhook-id` deduplication store.
- **Smart Retries:** Retry `408`, `429` (honor `Retry-After`), `5xx`, ar network timeouts with exponential backoff + full jitter over 24–72h; `410 Gone` e auto-disable; `3xx` redirect kokhono follow korben na.
- **Noisy Neighbor Isolation:** Separate fast/retry queues + per-endpoint concurrency caps + circuit breakers jate ekta dead receiver onno customer der delay korte na pare.
- **SSRF Defense:** Outbound webhook workers ke isolated egress proxy te rakhun, HTTPS-only enforce korun, ar connect-time e RFC 1918 / loopback / `169.254.169.254` block korun.
- **Dead-Letter Queue + Safe Replay:** Exhausted events DLQ te move kore alert pathan; replay korar shomoy same `webhook-id` rakhun kintu **fresh timestamp + fresh HMAC signature** generate korun, ar throttled rate e re-drive korun.
