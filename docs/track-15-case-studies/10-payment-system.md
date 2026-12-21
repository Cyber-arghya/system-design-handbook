---
title: "Design a Payment System (Stripe)"
description: "End-to-end architecture for a Stripe-scale payment system covering idempotency, double-entry ledger, PSP routing, PCI scope, and reconciliation."
---

# Design a Payment System (Stripe)

> Ei module e amra dekhbo kibhabe ekta Stripe-scale payment platform design korte hoy — jekhane network timeout holeo ekta customer-er card dui bar charge hobe na, prottek poisha double-entry ledger e locked thakbe, ebong external PSP failure-er moddheo reconciliation 100% mile jabe.

**Prerequisites:** [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) · [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation) · [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) · [Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)

## 1. Core Intuition & Problem Statement

Dhorun ekta customer e-commerce checkout e "Pay 5,000 BDT" button e click korlo. Request-ta apnar backend theke card network ba external Payment Service Provider (PSP) er kache gelo, kintu response ashar aagei 3G network drop korlo ba server-er connection timeout hoye gelo. Customer-er browser e spinner ghurche — shey abar "Pay" click korlo. Ekhon jodi apnar system bujhte na pare je ei dui-ta request ashole ek-i intent, tahole customer-er account theke 10,000 BDT kete jabe. Ektu bhabun: ekta social media post dui bar publish hole delete kora jay, kintu takar khetre "eventual consistency" ba duplicate charge mane direct financial loss, chargeback penalty, ar user trust-er mrityu.

Payment system holo ekta **financial state machine** ar **immutable accounting book**-er combination. Ekhane mul challenge tinti: (1) unreliable network ar unreliable third-party PSP-er upor **exactly-once money movement** simulate kora, (2) sensitive card data (PAN, CVV) theke nijer core infrastructure-ke **PCI-DSS scope**-er baire rakha, ebong (3) internal database state ar external bank settlement file-er moddhe zero discrepancy rakha.

### Functional Requirements

- **Pay-in (Charge / Authorize & Capture):** Merchant-er jonno customer-er card, wallet, ba bank account theke payment collect kora (one-step auth+capture ba two-step auth then capture).
- **Refund & Void:** Full ba partial refund process kora, ebong unsettled authorization void kora.
- **Pay-out (Merchant Settlement):** Platform fee kete baki taka scheduled batch e (daily/weekly) merchant-er bank account e pathano.
- **Webhook Delivery:** Payment `succeeded`, `failed`, ba `refunded` hole merchant-er server e reliably signed webhook event pathano.
- **Reconciliation & Ledger Reporting:** Prottek transaction-er immutable audit trail rakha ebong PSP settlement report-er sathe daily match kora.

### Non-Functional Requirements

- **Zero Money Loss / Zero Double-Charge:** Strict ACID correctness ar idempotent execution; kono Poisha orphan hobe na.
- **High Availability:** Checkout API-er jonno `99.99%` availability (bachore maximum ~52 minute downtime), karon checkout down mane direct revenue loss.
- **Low Latency:** Internal orchestration overhead p99 `< 150ms` (external PSP call-er 500ms–2s latency baad diye).
- **Security & Compliance:** PCI-DSS Level 1 compliance; raw card data kokhono core payment service ba log e touch korbe na.
- **Auditability:** Append-only double-entry ledger; kono row kokhono `UPDATE` ba `DELETE` kora jabe na.

### Out of Scope

- Fraud detection ML model training pipeline (amra synchronous risk-score check API call-er point porjonto rakhbo).
- Multi-currency FX conversion rate engine ar crypto settlement.
- Merchant onboarding KYC document verification workflow.

### Back-of-the-Envelope Capacity Estimation

Amra ekta mid-to-large scale payment gateway (Stripe-er regional slice ba boro e-commerce aggregator) dhore hisab kori:

- **Daily Payment Volume:** `10 Million` successful transactions per day.
- **Average QPS:** `10,000,000 / 86,400 ≈ 116 TPS` (Transactions Per Second).
- **Peak QPS (Black Friday / Flash Sale 10x–20x spike):** `~2,500 TPS` write traffic (prottek payment e auth, capture, ledger entry milie ~3–4 DB transactions mane `~10,000 DB TPS`).
- **Storage Estimation (Ledger & Payment Events):**
  - Prottek payment e minimum 2-ta (charge + fee) theke 4-ta ledger entry rows create hoy.
  - Row size ~500 bytes (UUIDs, amount, currency, account_id, metadata, timestamps, indexes).
  - Daily ledger growth: `10M * 4 rows * 500 bytes = 20 GB / day`.
  - Yearly ledger growth: `20 GB * 365 ≈ 7.3 TB / year` (5 years retention mane `~36.5 TB` raw data, replication factor 3 shoho `~110 TB`).
- **Idempotency Cache (Redis):**
  - 24-hour TTL window te `10M` keys * `~1 KB` payload = `~10 GB` RAM (single Redis cluster node e easily fit hoy, shard korle aro safe).

## 2. Architecture & Visual Diagram

Nicher high-level architecture diagram e dekha jacche kibhabe client-er sensitive card data core system-ke bypass kore **Card Vault (PCI Zone)** e jay, ar bakita **Payment Orchestrator**, **Ledger Service**, ebong **Outbox Relay** diye execute hoy.

```mermaid
flowchart LR
    Client["Client Browser / Mobile App"] -->|"1. Card PAN + CVV"| Vault["PCI Card Vault (Tokenization)"]
    Vault -->|"2. Token (tok_xyz)"| Client
    Client -->|"3. POST /payments + Idempotency-Key"| Gateway["API Gateway (Auth + Rate Limit)"]
    Gateway --> PaySvc["Payment Service (State Machine)"]
    PaySvc -->|"Check / Lock Key"| Redis["Redis Idempotency Store"]
    PaySvc -->|"Atomic Tx + Outbox"| PayDB[("Payment & Ledger DB (PostgreSQL)")]
    PaySvc -->|"4. Async / Sync Call"| PSPAdapter["PSP Adapter (Circuit Breaker)"]
    PSPAdapter -->|"HTTPS + mTLS"| PSP1["Primary PSP (Adyen / Visa)"]
    PSPAdapter -->|"Failover"| PSP2["Backup PSP (Checkout / MasterCard)"]
    PayDB -->|"CDC / Poller"| OutboxRelay["Outbox Relay"]
    OutboxRelay --> Kafka["Kafka Event Bus"]
    Kafka --> WebhookWorker["Webhook Dispatcher"]
    Kafka --> LedgerWorker["Settlement & Payout Worker"]
    PSP1 -->|"SFTP / Webhook Settlement File"| Recon["Reconciliation Engine"]
    PayDB -->|"Ledger Snapshot"| Recon
```

Ebar dekha jak ekta single payment request-er end-to-end lifecycle kibhabe kaj kore — vishesh kore idempotency check, DB transaction, external PSP call, ebong ledger posting-er exact order.

```mermaid
sequenceDiagram
    participant C as Client
    participant G as API Gateway
    participant P as Payment Service
    participant DB as Payment & Ledger DB
    participant A as PSP Adapter
    participant X as External PSP

    C->>G: POST /v1/payments (Idempotency-Key: k1, token: tok_1)
    G->>P: Forward authenticated request
    P->>DB: BEGIN TX — INSERT idempotency_keys (k1, status=STARTED)
    alt Duplicate key already COMPLETED
        DB-->>P: Return cached response_body
        P-->>C: 200 OK (Cached PaymentResult)
    else New key
        P->>DB: INSERT payment_intents (status=CREATED -> PROCESSING)
        DB-->>P: COMMIT TX (Release DB lock before network call!)
        P->>A: Charge(tok_1, amount=5000, key=k1)
        A->>X: POST /charges (Idempotency-Key: k1)
        X-->>A: 200 OK (psp_tx_id=ch_99, status=CAPTURED)
        A-->>P: Success(ch_99)
        P->>DB: BEGIN TX — UPDATE payment_intents (status=SUCCEEDED)
        P->>DB: INSERT ledger_entries (Debit Customer, Credit Merchant & Fee)
        P->>DB: INSERT outbox_events (payment.succeeded)
        P->>DB: UPDATE idempotency_keys (status=COMPLETED, response_body)
        DB-->>P: COMMIT TX
        P-->>C: 201 Created (Payment Succeeded)
    end
```

### Architecture Walkthrough

Diagram dui-ta lokkho korle tinti critical design decision dekha jay:
1. **PCI Isolation:** Raw card number kokhono API Gateway ba Payment Service e ashe na. Client direct PCI-compliant **Card Vault** e card pathay ar ekta opaque `tok_xyz` niye ashe.
2. **No Long DB Transactions During Network Calls:** Payment Service external PSP call korar **aagei** `CREATED -> PROCESSING` state commit kore DB connection chere dey. Jodi DB transaction open rekhe PSP-er 2-second HTTP response-er jonno wait korto, tahole connection pool exhaust hoye puro system freeze hoye jeto.
3. **Transactional Outbox:** Payment `SUCCEEDED` update, Double-Entry Ledger insert, ar `outbox_events` insert ek-i PostgreSQL ACID transaction e hoy — jar fole ledger update hoyeche kintu webhook event haray geche emon scenario kokhono ghotbe na.

## 3. Deep Dive & Working Mechanism

### 1. Idempotency Keys & Exactly-Once Money Movement

Network e "exactly-once delivery" bole kichu nei — network packet harate pare, response timeout hote pare, client retry korte pare. Tai amader **at-least-once delivery + idempotent processing** diye effectively exactly-once behavior achieve korte hoy. Idempotency-er basic theory [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) module e ache; ekhane payment-specific edge case-gulo dekha jak:

- **Request Fingerprinting:** Client `Idempotency-Key: uuid-v4` header pathale amra shudhu key check kori na, sathe request payload-er SHA-256 hash (`request_hash`) save kori. Jodi client ek-i key diye kintu amount `5000`-er jaygay `9000` diye retry kore, system `422 Unprocessable Entity` throw korbe — etake bole parameter mismatch guard.
- **In-Flight Locking (`STARTED` state):** Dhorun client double-click korlo ar 10ms difference e dui-ta identical request ashlo. Prothom request DB te `idempotency_keys` table e `status = 'STARTED'` row insert korbe (unique constraint on `(merchant_id, idempotency_key)`). Ditiyo request conflict peye `409 Conflict (Retry-After: 2s)` return korbe, jate dui-ta thread eksathe PSP-ke call na kore.
- **End-to-End Propagation:** Amra nijer generated `idempotency_key` (ba `payment_intent_id`) external PSP-er header eo pass kori. Fole jodi amader server PSP theke response peye crash kore ar client abar retry kore, PSP nijeo duplicate charge korbe na, borong ager result-i ferot debe.

### 2. Payment State Machine

Payment lifecycle-ke ad-hoc `is_paid` boolean flag diye manage korle race condition e takar hisab nosto hoy. Amra ekta strict **Finite State Machine (FSM)** use kori jekhane shudhu valid transitions allowed:

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PROCESSING: "Acquire lock & call PSP"
    PROCESSING --> AUTHORIZED: "Two-step auth hold"
    PROCESSING --> SUCCEEDED: "One-step auth + capture"
    PROCESSING --> FAILED: "PSP hard decline"
    PROCESSING --> UNKNOWN: "Network timeout / 5xx"
    AUTHORIZED --> SUCCEEDED: "Capture funds"
    AUTHORIZED --> VOIDED: "Cancel hold"
    UNKNOWN --> SUCCEEDED: "Reconciliation / Status Poll confirms success"
    UNKNOWN --> FAILED: "Reconciliation confirms fail"
    SUCCEEDED --> PARTIALLY_REFUNDED: "Partial refund"
    SUCCEEDED --> REFUNDED: "Full refund"
```

**Critical Invariants:**
- Prottek state update e **Optimistic Locking** (`WHERE id = $1 AND status = $expected_prev_status AND version = $v`) use kora hoy. Jodi concurrent webhook ar API response ek-i sathe `SUCCEEDED` korte chay, shudhu ekta update `1 row affected` pabe.
- `UNKNOWN` state khub-i important: PSP timeout hole amra payment-ke `FAILED` mark kori na! Karon taka kete thakte pare. `UNKNOWN` state e thaka payment background poller ba reconciliation worker diye resolve hoy.

### 3. Double-Entry Ledger (Immutable Accounting)

E-commerce developer-ra prai `UPDATE accounts SET balance = balance + 5000` likhe, kintu fintech e eta disaster. Karon ekta `UPDATE` kore dile apni janben na taka kotha theke ashlo, keno ashlo, ba concurrency te lost update holo kina.

Stripe-er moto system e **Double-Entry Bookkeeping** use hoy:
- Prottek financial event e **kompokkhe dui-ta entry** thake: ekta `DEBIT`, arekta `CREDIT`.
- **Golden Rule:** Prottek transaction group (`journal_id`) er jonno `SUM(CREDITS) - SUM(DEBITS) = 0` hotei hobe.
- Kono row kokhono update ba delete hoy na. Bhul holeo ekta **reversal entry** (opposite debit/credit) insert korte hoy.
- **Integer Minor Units:** Floating point (`float`/`double`) kokhono use kora jabe na (`0.1 + 0.2 = 0.30000000000000004`). Shob taka integer minor units (e.g., `500000` paisa = `5000.00 BDT`, `1999` cents = `$19.99 USD`) e `BIGINT` hisebe store hoy.

Ekta 5,000 BDT payment-er (with 2% = 100 BDT platform fee) ledger entries erokom dekhay:
1. `DEBIT` Customer Receivable Account: `5,000 BDT`
2. `CREDIT` Merchant Payable Account: `4,900 BDT`
3. `CREDIT` Platform Revenue Account: `100 BDT`
Net sum: `-5000 + 4900 + 100 = 0`.

### 4. PSP Integration & Smart Routing

External PSP (Stripe, Adyen, SSLCommerz, bKash) holo apnar architecture-er shobcheye slow ar unreliable part.
- **Adapter Pattern:** Core Payment Service kono specific PSP-er JSON format jane na. Prottek PSP-er jonno ekta standardized `PSPAdapter` interface (`Authorize`, `Capture`, `Refund`, `GetStatus`) thake.
- **Circuit Breaker & Failover:** Kono PSP-er 5xx error rate 5% cross korle ba p99 latency 4s chhariye gele [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) onujayi Circuit Breaker trip kore traffic secondary PSP te route kore (shudhu token vault support korle, jemon network token ba multi-PSP vault).
- **Bulkhead Isolation:** Visa/Adyen-er slowness jeno bKash/PayPal-er thread pool block na kore, tai prottek PSP adapter-er alada connection pool ar concurrency semaphore thake.

### 5. PCI-DSS Scope Minimization

Apni jodi raw 16-digit PAN (Primary Account Number) ar CVV nijer main API server e receive koren, tahole apnar puro backend, database, Kafka, ar logging stack **PCI-DSS Level 1 audit**-er under e chole ashbe — jar audit ar compliance cost bochore lakh lakh dollar.
- **Tokenization Flow:** Client browser e hosted iframe / SDK (jemon Stripe Elements) direct card details pathay ekta isolated **Card Vault** microservice e (ja alada VPC, zero internet egress, KMS-managed envelope encryption diye protected — dekhun [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
- Vault card-ta encrypt kore store kore ar ekta non-sensitive token `tok_live_98a7f` return kore. Core Payment Service shudhu ei token niye kaj kore, fole 95% infrastructure PCI scope-er baire thake.
- **CVV Rule:** PCI rules onujayi CVV kokhono disk/database e store kora jay na — authorization seshe memory theke immediate purge korte hoy.

### 6. Three-Way Reconciliation

Real world e bank ar PSP kokhono 100% real-time sync e thake na. Tai protidin raat e (T+1) PSP ekta settlement file (CSV/SFTP) pathay. Amader Reconciliation Engine tinti source compare kore:
1. **Payment Service State** (`payment_intents`)
2. **Internal Double-Entry Ledger** (`ledger_entries`)
3. **External PSP Settlement File** (actual bank movement)

Jodi kono mismatch pawa jay — jemon PSP file e 5,000 BDT settled ache kintu amader DB te `UNKNOWN` ba `FAILED` hoye ache — tahole **Automated Exception Queue** trigger hoy: minor mismatches auto-heal hoy (e.g., `UNKNOWN -> SUCCEEDED` + ledger post), ar unexplained discrepancy hole PagerDuty alert ar manual finance review e jay.

### 7. Scaling & Consistency Model

- **Consistency:** Payment state ar Ledger writes-er jonno **Strong Consistency (ACID)** mandatory — [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation) (`READ COMMITTED` with row-level `SELECT ... FOR UPDATE` on hot merchant accounts, ba `SERIALIZABLE` for critical ledger transfers).
- **Database Sharding:** `10M+` daily rows handle korte hole PostgreSQL single node e eventually IOPS ar vacuum bottleneck hobe. Amra `merchant_id` ba `payment_intent_id` diye horizontal sharding kori ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)). Tobe **hot merchant problem** (e.g., ekta mega-merchant jemon Amazon/Daraz ek second e 1,000 payment korche) solve korte merchant-er ledger balance-ke **Sub-account Bucketing** (e.g., `merchant_123_bucket_0` to `bucket_15`) e vag kora hoy, jate 16-ta parallel row lock niye throughput 16x bare.
- **Read Scaling:** Merchant dashboard analytics ar settlement history queries read replicas ba ClickHouse OLAP warehouse e offload kora hoy, jate OLTP ledger DB kokhono slow na hoy.

## 4. Practical Examples (Code / SQL / Config)

### A. PostgreSQL Schema: Payment Intents, Idempotency & Double-Entry Ledger

Nicher SQL schema te idempotency table, payment state machine table, immutable double-entry ledger, ebong transactional outbox ek-i ACID boundary te design kora hoyeche. Notice korun `amount_minor` `BIGINT` ebong `ledger_entries` e append-only constraints ache.

```sql
-- 1. Idempotency store to prevent duplicate charges across retries
CREATE TABLE idempotency_keys (
    merchant_id       UUID NOT NULL,
    idempotency_key   VARCHAR(128) NOT NULL,
    request_hash      CHAR(64) NOT NULL,          -- SHA-256 of canonical request body
    status            VARCHAR(16) NOT NULL CHECK (status IN ('STARTED', 'COMPLETED', 'FAILED')),
    response_code     INT,
    response_body     JSONB,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at        TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
    PRIMARY KEY (merchant_id, idempotency_key)
);

-- 2. Payment Intent state machine with optimistic concurrency control
CREATE TABLE payment_intents (
    id                UUID PRIMARY KEY,
    merchant_id       UUID NOT NULL,
    amount_minor      BIGINT NOT NULL CHECK (amount_minor > 0),
    currency          CHAR(3) NOT NULL,
    status            VARCHAR(24) NOT NULL CHECK (
        status IN ('CREATED', 'PROCESSING', 'AUTHORIZED', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'REFUNDED')
    ),
    psp_name          VARCHAR(32),
    psp_tx_id         VARCHAR(128),
    version           INT NOT NULL DEFAULT 1,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_payment_intents_merchant_created ON payment_intents (merchant_id, created_at DESC);

-- 3. Immutable Double-Entry Ledger (Append-only: never UPDATE or DELETE)
CREATE TABLE ledger_entries (
    entry_id          BIGSERIAL PRIMARY KEY,
    journal_id        UUID NOT NULL,              -- Groups balanced debit + credit rows
    payment_intent_id UUID NOT NULL REFERENCES payment_intents(id),
    account_id        UUID NOT NULL,              -- Customer receivable, merchant payable, or fee revenue
    direction         VARCHAR(6) NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
    amount_minor      BIGINT NOT NULL CHECK (amount_minor > 0),
    currency          CHAR(3) NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ledger_account_time ON ledger_entries (account_id, created_at DESC);
CREATE INDEX idx_ledger_journal ON ledger_entries (journal_id);

-- 4. Transactional Outbox for reliable webhook & settlement events
CREATE TABLE outbox_events (
    event_id          UUID PRIMARY KEY,
    aggregate_id      UUID NOT NULL,
    event_type        VARCHAR(64) NOT NULL,
    payload           JSONB NOT NULL,
    published         BOOLEAN NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_outbox_unpublished ON outbox_events (created_at) WHERE published = FALSE;
```

### B. Go Service: Idempotent Payment Execution with Safe Locking

Ei Go implementation e dekha jacche kibhabe DB connection hold na kore external PSP call kora hoy, `request_hash` mismatch handle kora hoy, ebong PSP call success hole single atomic transaction e payment status, balanced ledger entries, ar outbox event commit kora hoy.

```go
package payment

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

const (
	pspTimeout      = 8 * time.Second
	platformFeeBps  = 200 // 2.00% platform fee in basis points
	basisPointsBase = 10000
)

var (
	ErrIdempotencyConflict = errors.New("request in flight for this idempotency key")
	ErrParameterMismatch   = errors.New("idempotency key reused with different parameters")
)

type ChargeRequest struct {
	MerchantID     uuid.UUID `json:"merchant_id"`
	IdempotencyKey string    `json:"idempotency_key"`
	CardToken      string    `json:"card_token"`
	AmountMinor    int64     `json:"amount_minor"`
	Currency       string    `json:"currency"`
}

type ChargeResponse struct {
	PaymentID uuid.UUID `json:"payment_id"`
	Status    string    `json:"status"`
	PSPTxID   string    `json:"psp_tx_id,omitempty"`
}

type PSPClient interface {
	Charge(ctx context.Context, token string, amount int64, currency, idemKey string) (pspTxID string, err error)
}

type Service struct {
	db  *sql.DB
	psp PSPClient
}

func (s *Service) ProcessCharge(ctx context.Context, req ChargeRequest) (*ChargeResponse, error) {
	reqHash := hashRequest(req)

	// Phase 1: Acquire idempotency lock and persist CREATED -> PROCESSING in a short TX
	paymentID := uuid.New()
	cachedResp, err := s.acquireIdempotencyAndInit(ctx, req, reqHash, paymentID)
	if err != nil {
		return nil, err
	}
	if cachedResp != nil {
		return cachedResp, nil // Fast-path return for safe client retries
	}

	// Phase 2: Execute external PSP call WITHOUT holding any database transaction or lock
	pspCtx, cancel := context.WithTimeout(ctx, pspTimeout)
	defer cancel()

	pspTxID, pspErr := s.psp.Charge(pspCtx, req.CardToken, req.AmountMinor, req.Currency, req.IdempotencyKey)

	// Phase 3: Finalize state, double-entry ledger, and outbox atomically
	finalStatus := "SUCCEEDED"
	if pspErr != nil {
		if errors.Is(pspErr, context.DeadlineExceeded) {
			finalStatus = "UNKNOWN" // Never mark timeout as FAILED; let reconciliation resolve
		} else {
			finalStatus = "FAILED"
		}
	}

	resp := ChargeResponse{PaymentID: paymentID, Status: finalStatus, PSPTxID: pspTxID}
	if err := s.finalizePaymentTx(ctx, req, paymentID, pspTxID, finalStatus, resp); err != nil {
		return nil, fmt.Errorf("finalize payment %s: %w", paymentID, err)
	}
	return &resp, nil
}

func (s *Service) acquireIdempotencyAndInit(
	ctx context.Context, req ChargeRequest, reqHash string, paymentID uuid.UUID,
) (*ChargeResponse, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// Try inserting new idempotency record
	res, err := tx.ExecContext(ctx, `
		INSERT INTO idempotency_keys (merchant_id, idempotency_key, request_hash, status)
		VALUES ($1, $2, $3, 'STARTED')
		ON CONFLICT (merchant_id, idempotency_key) DO NOTHING`,
		req.MerchantID, req.IdempotencyKey, reqHash,
	)
	if err != nil {
		return nil, err
	}

	rowsAffected, _ := res.RowsAffected()
	if rowsAffected == 0 {
		// Key already exists: inspect stored hash and status
		var storedHash, status string
		var rawBody []byte
		err := tx.QueryRowContext(ctx, `
			SELECT request_hash, status, response_body
			FROM idempotency_keys WHERE merchant_id = $1 AND idempotency_key = $2`,
			req.MerchantID, req.IdempotencyKey,
		).Scan(&storedHash, &status, &rawBody)
		if err != nil {
			return nil, err
		}
		if storedHash != reqHash {
			return nil, ErrParameterMismatch
		}
		if status == "STARTED" {
			return nil, ErrIdempotencyConflict
		}
		var cached ChargeResponse
		if err := json.Unmarshal(rawBody, &cached); err != nil {
			return nil, err
		}
		return &cached, nil
	}

	// Insert initial payment_intent in PROCESSING state
	_, err = tx.ExecContext(ctx, `
		INSERT INTO payment_intents (id, merchant_id, amount_minor, currency, status)
		VALUES ($1, $2, $3, $4, 'PROCESSING')`,
		paymentID, req.MerchantID, req.AmountMinor, req.Currency,
	)
	if err != nil {
		return nil, err
	}
	return nil, tx.Commit()
}

func (s *Service) finalizePaymentTx(
	ctx context.Context, req ChargeRequest, paymentID uuid.UUID, pspTxID, status string, resp ChargeResponse,
) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Optimistic lock ensures we only transition from PROCESSING once
	res, err := tx.ExecContext(ctx, `
		UPDATE payment_intents
		SET status = $1, psp_tx_id = $2, version = version + 1, updated_at = NOW()
		WHERE id = $3 AND status = 'PROCESSING'`,
		status, pspTxID, paymentID,
	)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return fmt.Errorf("unexpected state transition for payment %s", paymentID)
	}

	if status == "SUCCEEDED" {
		fee := (req.AmountMinor * platformFeeBps) / basisPointsBase
		merchantNet := req.AmountMinor - fee
		journalID := uuid.New()

		// Balanced double-entry rows: DEBIT customer == CREDIT merchant + CREDIT platform fee
		_, err = tx.ExecContext(ctx, `
			INSERT INTO ledger_entries (journal_id, payment_intent_id, account_id, direction, amount_minor, currency)
			VALUES
				($1, $2, $3, 'DEBIT',  $4, $5),
				($1, $2, $6, 'CREDIT', $7, $5),
				($1, $2, $8, 'CREDIT', $9, $5)`,
			journalID, paymentID,
			uuid.Nil, req.AmountMinor, req.Currency, // Customer receivable clearing account
			req.MerchantID, merchantNet,
			uuid.MustParse("00000000-0000-0000-0000-000000000001"), fee, // Platform revenue account
		)
		if err != nil {
			return err
		}
	}

	respJSON, _ := json.Marshal(resp)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO outbox_events (event_id, aggregate_id, event_type, payload)
		VALUES ($1, $2, $3, $4)`,
		uuid.New(), paymentID, "payment."+status, respJSON,
	)
	if err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE idempotency_keys SET status = 'COMPLETED', response_code = 200, response_body = $1
		WHERE merchant_id = $2 AND idempotency_key = $3`,
		respJSON, req.MerchantID, req.IdempotencyKey,
	)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func hashRequest(req ChargeRequest) string {
	raw, _ := json.Marshal(req)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
```

### C. HTTP API Contract (REST + Idempotency Headers)

Client ar merchant-er jonno clean, predictable REST contract:

```http
POST /v1/payments HTTP/1.1
Host: api.payflow.internal
Authorization: Bearer sk_live_51Nx...
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
Content-Type: application/json

{
  "merchant_id": "7f9c24e1-8b2a-4c1d-9e3f-1a2b3c4d5e6f",
  "card_token": "tok_vault_8839201a",
  "amount_minor": 500000,
  "currency": "BDT",
  "capture_method": "automatic"
}
```

## 5. System Designer's Trade-offs

| Decision Area | Chosen Approach | Alternative | Latency Impact | Consistency & Complexity |
| :--- | :--- | :--- | :--- | :--- |
| **Ledger Storage** | Sharded PostgreSQL (ACID) | NoSQL (DynamoDB / Cassandra) | ~5–15ms write | Strong ACID vs complex app-level transactions |
| **Event Publishing** | Transactional Outbox + CDC | Direct Kafka Dual-Write | +10–50ms async lag | Zero lost events vs dual-write split-brain |
| **Idempotency Store** | PostgreSQL + Redis Fast-Path | Redis-only (in-memory) | ~1ms Redis / ~8ms PG | Redis-only risks data loss on eviction/failover |
| **Payment Sync vs Async** | Sync Auth + Async Settlement | Fully Async (202 Accepted) | 500ms–2s checkout | Instant UX feedback vs polling complexity |
| **Hot Account Locking** | Sub-account Bucketing (16 shards) | Single Row `SELECT FOR UPDATE` | High concurrency | Eliminates lock contention; adds sum query on read |

### Ledger Database: Sharded PostgreSQL vs NewSQL / NoSQL

- **When to use Sharded PostgreSQL:** Jokhon apnar team-er strong SQL/ACID expertise ache, transactions per second `< 50,000 TPS` per region, ebong strict double-entry invariants database-level constraints diye enforce korte chan.
- **When NOT to use:** Jokhon apni multi-region active-active writes chan zero manual sharding chara (tokhon CockroachDB / Spanner ba TigerBeetle-er moto specialized ledger DB bhalo).
- **Pros:** Mature tooling, `CHECK` constraints, transactional outbox support, ar battle-tested MVCC isolation.
- **Cons:** Cross-shard transactions avoid korte hoy (shob ledger entries for one payment ek-i shard e rakha lage), ebong manual shard splitting operational overhead baray.
- **Alternatives:** CockroachDB (distributed SQL), TigerBeetle (specialized ultra-high-throughput financial ledger), ba Amazon QLDB-pattern append-only log.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Holding DB Connections During PSP Network Calls**
   - **Symptom:** External PSP slow hole (e.g., 5s latency spike) puro Payment Service `503 Service Unavailable` dey ebong non-payment endpoints-o hang hoye jay.
   - **Root cause:** `BEGIN TRANSACTION` korar por HTTP call korle PostgreSQL connection pool (e.g., 100 connections) seconds-er moddhe exhaust hoye jay.
   - **Fix:** Two-phase DB pattern use korun — Phase 1 e `PROCESSING` commit kore connection release korun, PSP call korun, tarpor Phase 2 e result commit korun.

2. **Marking PSP Timeout as `FAILED`**
   - **Symptom:** Customer-er card theke taka kete geche, kintu apnar app "Payment Failed" dekhacche ebong merchant order cancel kore diyeche.
   - **Root cause:** Client-side read timeout (e.g., 5s) mane ei na je PSP-er server request process koreni; PSP hoyto 5.2s e bank theke approve kore feleche.
   - **Fix:** Timeout hole status `UNKNOWN` set korun, background status-polling job chalann, ar reconciliation pipeline diye final state resolve korun.

3. **Floating-Point Rounding Drift in Fees & Splits**
   - **Symptom:** Daily reconciliation e `0.01` BDT/USD discrepancy bar bar dekha jay ebong ledger balance `0` hoy na.
   - **Root cause:** `float64` arithmetic (`5000.00 * 0.0235`) binary IEEE-754 precision loss kore.
   - **Fix:** Shobshomoy `BIGINT` minor units (paisa/cents) use korun, integer division-er remainder (e.g., `1` cent rounding) deterministic rule onujayi platform account e assign korun.

4. **Hot Merchant Row Lock Contention at 10x Scale**
   - **Symptom:** Boro flash sale e ekta single merchant-er jonno `UPDATE merchant_balances` queries queue hoye p99 latency 200ms theke 8s e jump kore.
   - **Root cause:** Shob concurrent worker ek-i `merchant_id` row-er `FOR UPDATE` lock pawar jonno serialize hoye geche.
   - **Fix:** Append-only `ledger_entries` e balance update korben na; ar materialized balance cache korle `merchant_id` ke `N` (e.g., 16) sub-account buckets e split korun.

5. **Out-of-Order PSP Webhooks Overwriting Final State**
   - **Symptom:** Ekta payment already `REFUNDED` hoye jawar por delayed `payment.succeeded` webhook eshe status abar `SUCCEEDED` baniye dey.
   - **Root cause:** Webhook handler blind `UPDATE payment_intents SET status = $1` chalacche state machine check chara.
   - **Fix:** Strict FSM transition guard + `version` check use korun; terminal state (`REFUNDED`) theke `SUCCEEDED` transition DB/app layer e reject korun.

### 1-Minute Cheat Sheet

- **Exactly-Once Illusion:** Network unreliable — tai client-side `Idempotency-Key` + `request_hash` + PSP-level key propagation diye idempotent execution ensure korun.
- **No DB Locks Over Network:** DB transaction open rekhe kokhono external PSP HTTP call korben na; short TX diye `PROCESSING` commit kore lock chere din.
- **Double-Entry Ledger:** Prottek money movement immutable append-only `DEBIT` + `CREDIT` rows; `SUM(CREDITS) - SUM(DEBITS) = 0` always.
- **Integer Minor Units:** Taka/Dollar kokhono `FLOAT` e rakhben na — always `BIGINT` paisa/cents.
- **State Machine Discipline:** Explicit FSM (`CREATED -> PROCESSING -> SUCCEEDED / FAILED / UNKNOWN`); timeout hole `UNKNOWN`, kokhono `FAILED` na.
- **PCI-DSS Isolation:** Raw PAN/CVV direct Card Vault e tokenization korbe; core services shudhu `tok_xyz` niye kaj korbe.
- **Transactional Outbox:** Payment update, ledger insert, ar webhook outbox event ek-i ACID transaction e commit korun.
- **3-Way Reconciliation:** Daily batch e Payment State, Internal Ledger, ar PSP Settlement File match kore silent discrepancy dhorun.
