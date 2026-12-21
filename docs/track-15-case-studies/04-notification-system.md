---
title: "Design a Notification System"
description: "End-to-end architecture for a multi-channel notification platform with priority queues, rate limiting, deduplication, and provider failover."
---

# Design a Notification System

> Ekta modern app-er OTP, order alert, ar marketing campaign — shobkichu thik shomoye thik user-er kache pouchhano-i holo Notification System-er kaj, jekhane ekta chhoto marketing burst jeno critical OTP-ke block na kore.

**Prerequisites:** [Message Queues (RabbitMQ & SQS)](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) · [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Rate Limiting](/track-03-api-design/06-rate-limiting) · [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)

## 1. Core Intuition & Problem Statement

Ekti e-commerce ba fintech platform-e protidin koti koti event ghote — user login korle OTP pathano, payment success hole receipt email, driver ashle push notification, abar weekend-e 10 million user-ke promotional offer pathano. Jodi shob notification ekta single synchronous API call diye pathano hoy, tahole ekta slow third-party SMS gateway puro checkout flow-ke hang kore debe.

Simple ekta analogy bhabun: ekta **Hospital Emergency Room (ER) triage system**. Ekjon heart attack patient (OTP / fraud alert) ar ekjon routine health checkup patient (promotional newsletter) kokhono eki line-e darabe na. Critical case-er jonno alada fast-track lane thakbe, doctor busy thakle backup specialist ready thakbe, ar ekjon patient-ke bhul kore duibar eki injection dewa jabe na.

### Functional Requirements

1. **Multi-channel delivery:** Push (iOS APNs, Android FCM, Web Push), SMS (Twilio, Vonage), ar Email (Amazon SES, SendGrid) support korte hobe.
2. **Pluggable template engine:** Localized, versioned templates (`en-US`, `bn-BD`) variable substitution-shoho render korte hobe.
3. **User preferences & DND:** User channel-wise opt-in/opt-out, category preferences (transactional vs marketing), ar quiet hours (Do Not Disturb) set korte parbe.
4. **Priority-based routing:** Critical notifications (OTP, security alert) marketing campaign-er ahead-e execute hote hobe.
5. **Delivery tracking & analytics:** Sent, delivered, bounced, failed status track korte hobe.

### Non-Functional Requirements

- **High availability:** 99.99% uptime for P0 (Critical/OTP) notifications; marketing tier-e 99.9% acceptable.
- **Low latency:** P0 end-to-end delivery latency p99 < 2 seconds (internal processing < 200ms).
- **At-least-once delivery with deduplication:** Network glitch-e notification drop howa jabe na, abar duplicate OTP ba duplicate charge alert-o jeno user na pay.
- **Extensibility:** Notun channel (WhatsApp, Slack) ba notun third-party provider plug-in korte core pipeline change kora lagbe na.

### Out of Scope

- Rich marketing campaign builder UI, A/B testing dashboard, ar user segmentation engine (downstream analytics platform handle korbe).
- In-app real-time chat messaging (sheta [Design a Chat System](/track-15-case-studies/03-chat-messaging-system)-er scope).
- Billing, invoicing, ar carrier-level telecom peering.

### Back-of-the-Envelope Capacity Estimation

Detailed estimation formulas-er jonno [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) dekhun. Amra ekhon concrete numbers dhore hisab kori:

- **Total users:** 50 million Daily Active Users (DAU).
- **Notification volume:** Average prottek DAU dine 4-ti notification pay (2 push, 1 email, 1 SMS/other) = **200 million notifications/day**.
- **Average QPS:** `200,000,000 / 86,400 ≈ 2,315 QPS`.
- **Peak QPS (5x flash sale / breaking news):** `2,315 * 5 ≈ 11,575 QPS` (round up to **12,000 QPS**).
- **Burst marketing fan-out:** Ekta campaign-e 10 million user-ke 10 minute-e push pathale: `10,000,000 / 600 ≈ 16,667 QPS` extra load. So total peak capacity **30,000 QPS** design kora safe.
- **Storage estimation:** Prottek notification log record ~1 KB (metadata, template_id, status, timestamps; rendered body TTL 30 days ba S3 archive).
  - Daily storage: `200M * 1 KB = 200 GB/day`.
  - Yearly hot + warm storage: `200 GB * 365 ≈ 73 TB/year`.
- **Bandwidth (egress):** Average payload 2 KB (push/SMS small, email larger). `12,000 * 2 KB = 24 MB/sec` average peak egress.

## 2. Architecture & Visual Diagram

Amader architecture-ta **decoupled ingestion, priority-isolated queuing, ar pluggable channel workers** pattern follow kore. Niche high-level system topology ar ekta critical notification-er end-to-end sequence flow dekhano holo.

```mermaid
flowchart LR
    Producers["Upstream Services (Auth, Order, Promo)"] --> Gateway["Notification API Gateway"]
    Gateway --> Validator["Validation & Deduplication (Redis)"]
    Validator --> PrefEngine["Preference & Rate Limit Service"]
    PrefEngine --> P0Q["P0 Critical Queue (Kafka)"]
    PrefEngine --> P1Q["P1 Transactional Queue (Kafka)"]
    PrefEngine --> P2Q["P2 Marketing Queue (Kafka)"]

    P0Q --> PushW["Push Worker Pool"]
    P1Q --> SmsW["SMS Worker Pool"]
    P2Q --> EmailW["Email Worker Pool"]
    P0Q --> SmsW

    PushW --> Template["Template & Cache (Redis)"]
    SmsW --> Template
    EmailW --> Template

    PushW --> Router["Provider Router & Circuit Breaker"]
    SmsW --> Router
    EmailW --> Router

    Router --> APNs["APNs / FCM"]
    Router --> Twilio["Twilio / Vonage"]
    Router --> SES["Amazon SES / SendGrid"]

    Router --> DLQ["Dead Letter Queue"]
    Router --> LogDB["Notification Log DB (Postgres / Cassandra)"]
```

### Primary Request Flow (Sequence Diagram)

Nicher `sequenceDiagram`-e dekha jachhe ekta upstream service (jemon Order Service) theke request ashle API Gateway theke third-party provider porjonto data kivabe flow kore.

```mermaid
sequenceDiagram
    participant OrderSvc as Order Service
    participant API as Notification API
    participant Redis as Redis (Dedup & Cache)
    participant Kafka as Priority Queue (P0/P1)
    participant Worker as Channel Worker
    participant Provider as Third-Party Provider
    participant DB as Log Database

    OrderSvc->>API: POST /v1/notifications (idempotency_key)
    API->>Redis: SETNX dedup_key (TTL 24h)
    alt Duplicate Key Found
        Redis-->>API: 0 (Already Processed)
        API-->>OrderSvc: 200 OK (existing notification_id)
    else New Notification
        Redis-->>API: 1 (Acquired)
        API->>Redis: Fetch User Preferences & Quiet Hours
        API->>Kafka: Publish Event to Priority Topic
        API-->>OrderSvc: 202 Accepted (notification_id)
        Kafka->>Worker: Consume Batch / Message
        Worker->>Redis: Check Token Bucket Rate Limit
        Worker->>Redis: Fetch Compiled Template
        Worker->>Provider: Dispatch Payload (Timeout 3s)
        alt Provider Success
            Provider-->>Worker: 200 OK (provider_msg_id)
            Worker->>DB: Async Write Status = DELIVERED
        else Provider Failure or 5xx
            Provider-->>Worker: 503 Service Unavailable
            Worker->>Worker: Circuit Breaker Fallback to Secondary
        end
    end
```

### Architecture Walkthrough

1. **Ingestion & Validation Layer:** Upstream services HTTP/gRPC diye Notification API-te request pathay. API stateless, tai load balancer-er pichone easily auto-scale hoy.
2. **Idempotency & Preference Check:** Request dhukar sathe sathe Redis-e `idempotency_key` check hoy. Tarpor user-er preference (opt-out, quiet hours) ar frequency cap check kore valid channel-gulo filter kora hoy.
3. **Priority Queues:** Validated events three-tier priority topic-e (P0, P1, P2) publish hoy. Ete 10M marketing push-er majhe ekta OTP kokhono atke jay na.
4. **Channel Workers & Provider Router:** Dedicated worker pools queue theke message tule template render kore, provider-level rate limit check kore, ar Circuit Breaker-wrapped router diye APNs, FCM, Twilio, ba SES-e pathay.
5. **Tracking & DLQ:** Shob delivery status async-e log database-e store hoy, ar max retry fail korle message Dead Letter Queue (DLQ)-te jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Multi-Channel Ingestion & Normalization

Upstream service-gulo jate provider-specific payload format niye chinta na kore, shejonno Notification API ekta **canonical event schema** accept kore. Ekta single request-e `channels: ["push", "email"]` thakte pare. API validation-er por prottek active channel-er jonno separate child task ba message emit kore, jate push fail korleo email delivery block na hoy.

Push notification-er khetre ekjon user-er multiple device thakte pare (iPhone, iPad, Android phone). Worker `user_devices` table/cache theke active `device_token` list fetch kore prottek active token-er jonno APNs/FCM payload toiri kore. Jokhon APNs `410 Unregistered` ba FCM `UNREGISTERED` return kore, worker asynchronous event fire kore shei stale token-ke DB theke inactive mark kore dey — ete wasted network call kome jay.

### 3.2 Template Engine & Localization

Hardcoded string code-e rakhle product copy change korte deployment lage. Tai amra **versioned, localized template store** use kori:

1. **Storage & Caching:** Templates PostgreSQL-e store thake (`template_id`, `version`, `channel`, `locale`, `subject`, `body_template`), kintu hot templates Redis-e cache kora hoy (TTL 10 min + cache invalidation on publish).
2. **Safe Rendering:** User-supplied variables (jemon `user_name`, `order_title`) HTML/Email template-e inject korar age strict auto-escaping korte hoy jate Stored XSS ba template injection na ghote.
3. **Fallback Chain:** User-er locale `bn-BD` na pawa gele system automatically `bn` -> `en-US` (default fallback) pick kore.
4. **Pre-validation:** Template publish korar shomoy JSON Schema diye required variables validate kora hoy, jate runtime-e `undefined` value user-er kache na jay.

### 3.3 User Preferences, Quiet Hours & Frequency Capping

User-ke spam korle app uninstall hoye jay. Tai dispatch-er age 3-ti gate check kora hoy:

1. **Opt-out & Category Matrix:** User marketing email off korleo transactional OTP bondho howa jabe na. `is_mandatory` flag thakle (e.g., password reset, legal notice) preference override bypass hoy.
2. **Quiet Hours (DND):** User-er local timezone (`Asia/Dhaka`, UTC+6) onujayi jodi ekhon rat 11 PM theke shokal 8 AM hoy, tahole P2/P1 non-urgent notification drop na kore **Delayed/Scheduled Queue**-te (e.g., Kafka delayed topic ba Redis ZSET by `deliver_at` timestamp) park kora hoy. Shokal 8 AM hole worker shegulo dispatch kore.
3. **Frequency Capping:** Ekjon user-ke 1 ghontay maximum 3-ta marketing push pathano jabe — eta Redis-e sliding window ba fixed counter (`INCR freq:{user_id}:{category}:{hour}` with `EXPIRE 3600`) diye sub-millisecond-e check hoy.

### 3.4 Priority Queues & Head-of-Line (HoL) Blocking Prevention

Jodi shob notification ekta single Kafka topic-e rakha hoy, tahole marketing campaign-er 5 million message consumer lag toiri korbe ebong OTP 10 minute delay hobe. Etake bole **Head-of-Line (HoL) Blocking**.

Amra **strict physical isolation** use kori (details-er jonno [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) dekhun):

- **P0 (Critical):** OTP, 2FA, login alert, fraud warning. Dedicated topic (`notif.p0`), dedicated worker pool with aggressive autoscaling (target lag < 100ms).
- **P1 (Transactional):** Order confirmation, shipping update, payment receipt. Separate topic (`notif.p1`), target latency < 5 seconds.
- **P2 (Bulk / Marketing):** Newsletter, promo codes, weekly digest. Separate topic (`notif.p2`), lower consumer concurrency, rate-limited egress jate downstream DB ba providers choke na hoy.

Consumer worker-gulo P0 topic-ke 100% dedicated thread/pod dey; P2 traffic barleo P0 pod-er CPU ba connection pool touch korte pare na.

### 3.5 Multi-Layer Rate Limiting

Notification system-e rate limiting dui dikei dorkar — detailed algorithms-er jonno [Rate Limiting](/track-03-api-design/06-rate-limiting) dekhun:

1. **Ingress / Tenant Rate Limit:** Ekta buggy internal microservice jodi infinite loop-e API call korte thake, API Gateway Redis Token Bucket diye per-service/per-tenant QPS cap kore (`429 Too Many Requests`).
2. **Egress / Provider Rate Limit:** Amazon SES ba Twilio-r per-second quota thake (e.g., SES 500 emails/sec, Twilio 100 SMS/sec). Worker pool-gulo distributed Redis Token Bucket (Lua script) diye check kore — quota shesh hole worker message-ke local memory-te sleep kore block na kore short-delay retry queue-te requeue kore.

### 3.6 Deduplication, Retries & Delivery Semantics

Distributed network-e **At-Least-Once** delivery guarantee korte gele duplicate risk thake. Delivery guarantees-er jonno [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering) ebong retry strategies-er jonno [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) dekhun.

- **Two-Layer Deduplication:**
  1. **Ingestion Layer (Redis):** Upstream service `idempotency_key` (e.g., `order_12345_shipped_push`) pathay. Redis `SET key value NX EX 86400` atomic operation diye 24 hours-er moddhe duplicate request block hoy.
  2. **Worker Layer (DB Unique Constraint):** Redis eviction ba failover-er khetre backup hishebe `notification_deliveries` table-e `(idempotency_key, channel)`-er upor unique index thake.
- **Retry Strategy (Exponential Backoff + Full Jitter):**
  - Transient error (`429`, `500`, `502`, `503`, network timeout) hole retry hoy: `delay = random(0, min(MAX_CAP, BASE * 2^attempt))`.
  - Permanent error (`400 Bad Request`, `401 Invalid API Key`, `410 Unregistered Device`, invalid phone number) hole **kokhono retry kora hoy na** — direct `FAILED_PERMANENT` mark kore DLQ/log-e pathano hoy.
  - Max 5 retries-er por message **Dead Letter Queue (DLQ)**-te jay, jekhane alert trigger hoy ebong on-call engineer inspect/replay korte pare.

### 3.7 Provider Failover & Health-Based Routing

Third-party provider (Twilio, SendGrid, FCM) majhe majhei regional outage-e pore. Tai single provider-er upor depend kora risky. Amra **Provider Router** build kori ja [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)-er Circuit Breaker pattern use kore:

1. **Weighted Active-Active Routing:** Normal time-e SMS traffic 70% Twilio ar 30% Vonage-e jay (cost + warm connection pool maintain korar jonno).
2. **Real-Time Health Tracking:** Worker prottek provider response-er success/failure Redis sliding window-te (last 60 seconds) record kore.
3. **Automatic Circuit Breaking:** Jodi Twilio-r error rate 60 seconds-e > 15% hoy ba p99 latency > 4 seconds hoy, Circuit Breaker **OPEN** hoye jay ebong 100% traffic automatically secondary provider (Vonage)-e shift hoy.
4. **Half-Open Probe:** 30 seconds por 1% canary traffic Twilio-te pathiye check kora hoy; healthy hole circuit **CLOSED** hoy.
5. **Delivery Webhook Reconciliation:** Providers asynchronous webhooks (delivery receipt, bounce, complaint) pathay. Webhook ingestion service signature verify kore status update kore ebong hard bounce hole user email-ke `suppressed` mark kore.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 API Contract & PostgreSQL Schema

Prothome Notification API-er HTTP contract ar PostgreSQL 16-er core schema dekha jak. Schema-te user preferences, templates, ebong partitioned delivery log-er jonno composite indexes ar idempotency constraint ache.

```http
POST /v1/notifications HTTP/1.1
Host: notify.internal.company.com
Authorization: Bearer <service-jwt>
Content-Type: application/json
Idempotency-Key: ord_987654_payment_confirmed

{
  "user_id": "usr_01J9X7K2M3",
  "category": "transactional",
  "priority": "P1",
  "channels": ["push", "email"],
  "template_id": "payment_confirmed",
  "locale": "bn-BD",
  "data": {
    "order_id": "ORD-987654",
    "amount": "2450 BDT"
  }
}
```

```sql
-- PostgreSQL 16 Schema for Notification System

CREATE TABLE user_notification_preferences (
    user_id         VARCHAR(64) NOT NULL,
    category        VARCHAR(32) NOT NULL, -- 'transactional', 'marketing', 'security'
    channel         VARCHAR(16) NOT NULL, -- 'push', 'sms', 'email'
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    quiet_start_min SMALLINT CHECK (quiet_start_min BETWEEN 0 AND 1439), -- Minutes from midnight
    quiet_end_min   SMALLINT CHECK (quiet_end_min BETWEEN 0 AND 1439),
    timezone        VARCHAR(64) NOT NULL DEFAULT 'UTC',
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, category, channel)
);

CREATE TABLE notification_templates (
    template_id     VARCHAR(64) NOT NULL,
    channel         VARCHAR(16) NOT NULL,
    locale          VARCHAR(16) NOT NULL DEFAULT 'en-US',
    version         INT NOT NULL DEFAULT 1,
    subject_tpl     TEXT,
    body_tpl        TEXT NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (template_id, channel, locale, version)
);

-- Partitioned by created_at (monthly) for fast retention drops and high write throughput
CREATE TABLE notification_deliveries (
    delivery_id     UUID NOT NULL,
    idempotency_key VARCHAR(128) NOT NULL,
    user_id         VARCHAR(64) NOT NULL,
    channel         VARCHAR(16) NOT NULL,
    priority        VARCHAR(4) NOT NULL,  -- 'P0', 'P1', 'P2'
    provider        VARCHAR(32),          -- 'fcm', 'apns', 'twilio', 'ses'
    provider_msg_id VARCHAR(128),
    status          VARCHAR(24) NOT NULL, -- 'QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'DLQ'
    attempt_count   SMALLINT NOT NULL DEFAULT 0,
    error_code      VARCHAR(64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (delivery_id, created_at)
) PARTITION BY RANGE (created_at);

-- Prevent duplicate dispatch per channel within active partition
CREATE UNIQUE INDEX idx_deliveries_dedup
    ON notification_deliveries (idempotency_key, channel, created_at);

CREATE INDEX idx_deliveries_user_status
    ON notification_deliveries (user_id, status, created_at DESC);
```

*Banglish Explanation:* Ekhane `user_notification_preferences` table-e quiet hours minute-of-day hishebe (`0` to `1439`) store kora hoyeche jate timezone conversion fast hoy. Ar `notification_deliveries` table-ke `created_at` diye monthly partition kora hoyeche, karon 200M rows/day hole single table-e `DELETE` query database-ke lock kore debe — partition thakle `DROP TABLE partition_old` milliseconds-e hoye jay.

### 4.2 Deduplication & Quiet-Hours Scheduling (TypeScript)

Ekhane ingestion service-er core logic dekhano holo: Redis-e atomic deduplication (`SET NX EX`), user preference check, ar quiet hours hole delayed queue-te shift kora.

```typescript
import { Redis } from "ioredis";

type Priority = "P0" | "P1" | "P2";
type Channel = "push" | "sms" | "email";

interface NotificationRequest {
  idempotencyKey: string;
  userId: string;
  category: "security" | "transactional" | "marketing";
  priority: Priority;
  channels: Channel[];
  templateId: string;
  data: Record<string, string>;
}

interface UserPref {
  enabled: boolean;
  quietStartMin: number | null;
  quietEndMin: number | null;
  timezoneOffsetMin: number;
}

const DEDUP_TTL_SECONDS = 86_400; // 24 hours
const FREQ_CAP_LIMIT = 3;
const FREQ_WINDOW_SECONDS = 3_600; // 1 hour

export class NotificationIngestor {
  constructor(
    private readonly redis: Redis,
    private readonly publishToQueue: (topic: string, payload: unknown) => Promise<void>,
    private readonly scheduleDelayed: (deliverAtMs: number, payload: unknown) => Promise<void>,
    private readonly getUserPref: (userId: string, cat: string, ch: Channel) => Promise<UserPref>
  ) {}

  async ingest(req: NotificationRequest): Promise<{ accepted: boolean; reason?: string }> {
    // 1. Atomic deduplication check
    const dedupKey = `notif:dedup:${req.idempotencyKey}`;
    const acquired = await this.redis.set(dedupKey, "1", "EX", DEDUP_TTL_SECONDS, "NX");
    if (!acquired) {
      return { accepted: false, reason: "DUPLICATE_IDEMPOTENCY_KEY" };
    }

    for (const channel of req.channels) {
      const pref = await this.getUserPref(req.userId, req.category, channel);

      // Security/P0 notifications bypass user opt-out and quiet hours
      const isMandatory = req.priority === "P0" || req.category === "security";
      if (!isMandatory && !pref.enabled) {
        continue;
      }

      // 2. Frequency capping for marketing notifications
      if (req.category === "marketing") {
        const freqKey = `notif:freq:${req.userId}:${channel}`;
        const count = await this.redis.incr(freqKey);
        if (count === 1) {
          await this.redis.expire(freqKey, FREQ_WINDOW_SECONDS);
        }
        if (count > FREQ_CAP_LIMIT) {
          continue; // Drop excess marketing notification silently
        }
      }

      const eventPayload = { ...req, channel, enqueuedAt: Date.now() };

      // 3. Quiet hours check for non-urgent traffic
      if (!isMandatory && pref.quietStartMin !== null && pref.quietEndMin !== null) {
        const nextAllowedMs = this.computeNextAllowedTimeMs(
          pref.quietStartMin,
          pref.quietEndMin,
          pref.timezoneOffsetMin
        );
        if (nextAllowedMs > Date.now()) {
          await this.scheduleDelayed(nextAllowedMs, eventPayload);
          continue;
        }
      }

      // 4. Route to isolated priority topic
      const topic = `notif.${req.priority.toLowerCase()}.${channel}`;
      await this.publishToQueue(topic, eventPayload);
    }

    return { accepted: true };
  }

  private computeNextAllowedTimeMs(startMin: number, endMin: number, tzOffsetMin: number): number {
    const nowUtcMs = Date.now();
    const localMs = nowUtcMs + tzOffsetMin * 60_000;
    const localDate = new Date(localMs);
    const currentMin = localDate.getUTCHours() * 60 + localDate.getUTCMinutes();

    const inQuietWindow =
      startMin < endMin
        ? currentMin >= startMin && currentMin < endMin
        : currentMin >= startMin || currentMin < endMin; // Crosses midnight (e.g., 23:00 -> 08:00)

    if (!inQuietWindow) return nowUtcMs;

    let minutesToWait = endMin - currentMin;
    if (minutesToWait <= 0) minutesToWait += 1440;
    return nowUtcMs + minutesToWait * 60_000;
  }
}
```

*Banglish Explanation:* Ei TypeScript service-ta ekdom prothom-e Redis `SET ... NX EX` diye duplicate request atkay. Tarpor P0/Security chara baki channel-er jonno opt-out, hourly frequency cap, ar overnight quiet hours (jemon rat 11-ta theke shokal 8-ta) calculate kore — quiet window-te porle drop na kore exact shokal-er timestamp-e delayed queue-te pathiye dey.

### 4.3 Provider Failover & Circuit Breaker Router (Go)

Worker tier-e third-party provider fail korle jeno instant failover hoy ar exponential backoff retry thake, tar production-style Go implementation niche dewa holo.

```go
package router

import (
	"context"
	"errors"
	"math"
	"math/rand/v2"
	"sync"
	"time"
)

var (
	ErrCircuitOpen   = errors.New("provider circuit breaker is open")
	ErrPermanentFail = errors.New("permanent delivery failure; do not retry")
)

type ProviderClient interface {
	Name() string
	Send(ctx context.Context, recipient, body string) (string, error)
}

type ProviderBreaker struct {
	mu          sync.RWMutex
	client      ProviderClient
	failures    int
	lastFailAt  time.Time
	openUntil   time.Time
	failThresh  int
	cooldownDur time.Duration
}

func NewProviderBreaker(c ProviderClient, thresh int, cooldown time.Duration) *ProviderBreaker {
	return &ProviderBreaker{client: c, failThresh: thresh, cooldownDur: cooldown}
}

func (pb *ProviderBreaker) Allow() bool {
	pb.mu.RLock()
	defer pb.mu.RUnlock()
	return time.Now().After(pb.openUntil)
}

func (pb *ProviderBreaker) RecordResult(err error) {
	pb.mu.Lock()
	defer pb.mu.Unlock()
	if err == nil {
		pb.failures = 0
		return
	}
	if errors.Is(err, ErrPermanentFail) {
		return // Invalid phone/token is caller's fault, not provider outage
	}
	pb.failures++
	pb.lastFailAt = time.Now()
	if pb.failures >= pb.failThresh {
		pb.openUntil = time.Now().Add(pb.cooldownDur)
	}
}

type FailoverRouter struct {
	providers []*ProviderBreaker
	maxRetry  int
	baseDelay time.Duration
}

func (r *FailoverRouter) Dispatch(ctx context.Context, recipient, body string) (string, string, error) {
	var lastErr error
	for attempt := range r.maxRetry {
		for _, pb := range r.providers {
			if !pb.Allow() {
				continue
			}
			callCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			msgID, err := pb.client.Send(callCtx, recipient, body)
			cancel()

			pb.RecordResult(err)
			if err == nil {
				return pb.client.Name(), msgID, nil
			}
			if errors.Is(err, ErrPermanentFail) {
				return pb.client.Name(), "", err
			}
			lastErr = err
		}

		// Exponential backoff with full jitter before next retry round
		maxWait := float64(r.baseDelay) * math.Pow(2, float64(attempt))
		jitter := time.Duration(rand.Float64() * maxWait)
		select {
		case <-ctx.Done():
			return "", "", ctx.Err()
		case <-time.After(jitter):
		}
	}
	if lastErr == nil {
		return "", "", ErrCircuitOpen
	}
	return "", "", lastErr
}
```

*Banglish Explanation:* Go-er `FailoverRouter` prottek provider-er jonno ekta `ProviderBreaker` rakhe. Kono provider lagatar `failThresh` bar transient error dile tar circuit 30s-er jonno open hoye jay ebong loop automatically secondary provider-e switch kore. Note korun `ErrPermanentFail` (jemon invalid phone number) circuit breaker-ke trip kore na — karon sheta provider-er dosh na.

## 5. System Designer's Trade-offs

Ekta production Notification System design korte gele besh kichu architectural decision nite hoy. Niche prottek key choice-er comparison dewa holo:

| Decision Area | Chosen Approach | Alternative | Trade-off Summary |
|---|---|---|---|
| **Message Broker** | Kafka (Isolated Priority Topics) | RabbitMQ (Native Priority Queues) | Kafka high throughput (100k+ msg/s) ar replayability dey; RabbitMQ per-message priority dey kintu single queue-te millions of messages jomle RAM pressure bare. |
| **Deduplication Store** | Redis (`SET NX EX`) + DB Unique Index | Database-only Unique Constraint | Redis sub-millisecond check kore DB write load 90% komay; DB index backup safety net hishebe thake. |
| **Delayed / Quiet Hours** | Redis ZSET / Kafka Delayed Topic | Polling Postgres (`WHERE deliver_at <= NOW()`) | Polling DB-te index scan load toiri kore; Redis ZSET `ZRANGEBYSCORE` memory speed-e scheduled jobs pop kore. |
| **Provider Routing** | Active-Active Weighted + Circuit Breaker | Active-Passive (Manual Switch) | Active-active connection pools warm rakhe ar instant failover dey; active-passive-e cold secondary provider burst-e fail korte pare. |
| **Delivery Log Storage** | Partitioned Postgres / Cassandra | Single Unpartitioned Postgres | Partitioned/wide-column store 200M+ writes/day ar fast TTL/partition drop handle kore; single table vacuum ar index bloat-e crash kore. |

### Detailed Decision Breakdown: Kafka Priority Topics vs Single Priority Queue

- **When to use (Isolated Priority Topics):** Jokhon traffic high (> 1,000 QPS) ebong P0 (OTP) ar P2 (Marketing) traffic-er latency SLA complete different.
- **When NOT to use:** Chhoto startup (< 50 QPS) jekhane operational simplicity main goal — shekhane ekta single SQS/RabbitMQ queue-i enough.
- **Pros:** Zero Head-of-Line blocking, independent worker autoscaling per priority, easy backpressure management on P2 without hurting P0.
- **Cons:** Topic ar consumer group management overhead bare, ar duplicate consumer deployment config maintain korte hoy.
- **Alternatives:** SQS Standard + Separate High/Low Priority Queues (AWS managed), ba RabbitMQ `x-max-priority` (low-to-medium volume-e bhalo).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

1. **Pitfall: Marketing Blast Starving OTP Delivery (Head-of-Line Blocking)**
   - **Symptom:** Promo campaign launch korar 2 minute por login OTP 30–90 seconds delay hoy ebong user login drop hoy.
   - **Root Cause:** Marketing ar OTP eki message queue ba eki third-party SMS provider quota share korchilo.
   - **Fix:** Queue (P0/P1/P2 topics), worker pools, ebong provider API keys/quotas physically isolate korun — P0-er jonno reserved provider throughput rakhun.

2. **Pitfall: Retry Storm Causing Cascading Outage**
   - **Symptom:** Twilio slow howar sathe sathe worker CPU 100% hoye jay ebong Redis/DB connection pool exhaust hoye puro system down hoy.
   - **Root Cause:** Synchronously tight-loop retry without jitter, plus slow timeouts (e.g., 30s HTTP timeout) worker threads block kore rakhchilo.
   - **Fix:** Strict short timeouts (2–3s), exponential backoff with full jitter, circuit breaker to shed failing provider traffic, ar async retry queue use korun. Detailed backpressure strategies-er jonno [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) dekhun.

3. **Pitfall: Stale Device Tokens Wasting 40% Push Throughput**
   - **Symptom:** Push worker throughput kintu actual user reach kom, ar APNs/FCM theke `410 Unregistered` error spike.
   - **Root Cause:** User app uninstall korle ba token rotate korleo old `device_token` DB-te active thake, tai prottek campaign-e dead token-e call jay.
   - **Fix:** Provider feedback (`410 Unregistered` / `NotRegistered`) ashle async event diye token-ke immediately `inactive` mark korun ebong periodic cleanup job chalan.

4. **Pitfall: Midnight Quiet-Hours Thundering Herd**
   - **Symptom:** Shokal 8:00 AM-e prottek din database ar push workers spike kore crash kore.
   - **Root Cause:** Quiet hours-e atke thaka shob user-er notification exact `08:00:00` timestamp-e scheduled hoyechilo.
   - **Fix:** Quiet hours shesh howar por random jitter (`08:00:00` + `0–15 minutes` spread) add korun jate load smoothly distribute hoy.

### Scaling Bottlenecks at 10x Load (300,000 QPS)

1. **Redis Single-Shard Hotspots:** 300k QPS-e single Redis instance dedup ar rate-limit keys handle korte parbe na -> **Redis Cluster** with `idempotency_key` / `user_id` hash-tag partitioning lagbe.
2. **Delivery Log DB Write Saturation:** PostgreSQL single primary 300k writes/sec-e WAL bottleneck-e porbe -> Writes batch kore **Cassandra / ScyllaDB** ba **ClickHouse** (analytics)-e offload korun.
3. **DNS & TLS Handshake Overhead:** Worker pods third-party APIs-e bar bar notun TLS connection khulle latency bare -> Persistent HTTP/2 connection pooling (`Keep-Alive`) enforce korun.

### 1-Minute Cheat Sheet

- **Scale target:** 200M notifications/day (~2.3k avg QPS, 12k–30k peak QPS), P0 p99 < 2s.
- **Ingestion:** Stateless API Gateway with canonical schema; split multi-channel requests into per-channel tasks.
- **Priority isolation:** Separate P0 (OTP), P1 (Transactional), P2 (Marketing) queues & worker pools to eliminate Head-of-Line blocking.
- **Deduplication:** Two-layer — Redis `SET NX EX 86400` at ingestion + DB unique index `(idempotency_key, channel)` at worker.
- **Preferences & DND:** Check opt-out, category mandatory override, hourly frequency cap, and timezone-aware quiet hours with morning jitter.
- **Rate limiting:** Ingress per-tenant token bucket + egress per-provider distributed token bucket.
- **Retries & DLQ:** Exponential backoff with full jitter for transient errors (`429`, `5xx`); zero retries for permanent errors (`400`, `410`); DLQ after max attempts.
- **Provider failover:** Weighted active-active routing + sliding-window Circuit Breaker across APNs/FCM, Twilio/Vonage, SES/SendGrid.
- **Storage:** Partitioned PostgreSQL or Cassandra for delivery logs; S3 for long-term cold archive; Redis for hot templates & dedup.
