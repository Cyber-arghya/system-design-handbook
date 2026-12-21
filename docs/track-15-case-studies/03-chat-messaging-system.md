---
title: "Design a Chat System (WhatsApp / Slack)"
description: "End-to-end architecture for a real-time chat system covering WebSockets at scale, presence, message ordering, receipts, offline sync, group fan-out, and E2EE."
---

# Design a Chat System (WhatsApp / Slack)

> Real-time chat system design kora mane shudhu WebSocket connect kora na — millions of concurrent TCP connections, strict message ordering, offline sync, group fan-out, ar E2E encryption eksathe handle kora.

**Prerequisites:** [Real-Time Communication](/track-02-networking/09-real-time-communication) · [Wide-Column Stores (Cassandra)](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra) · [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation) · [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta 10-ta server-er REST API banaisen, jekhane client prottek 2 second por por `GET /messages` poll kore. 1 million active user thakle eta 500,000 QPS empty response generate korbe — CPU ar bandwidth duitai burn hobe, ar latency-o 2 second hoye jabe. Real-time chat-e amader **persistent bidirectional connection** lagbe jate server nijei message push korte pare sub-100ms latency-te.

Kintu ekhane duita alada product archetype ache: **WhatsApp** (mobile-first, 1-on-1 ar choto group, E2E encrypted, message server-e permanent store hoy na deliver howar por) ebong **Slack** (workspace-first, multi-device, hajar member-er channel, server-side search ar full history). Ei case study-te amra ekta unified architecture design korbo ja duita use-case-er core challenge solve kore.

### Functional Requirements

- **1-on-1 Messaging:** Real-time text/media delivery with Sent, Delivered, and Read receipts.
- **Group Chat:** Small groups (up to 500 members, WhatsApp-style) and large channels (up to 50,000 members, Slack-style).
- **Online Presence:** Live online/offline status ebong `last_seen` timestamp.
- **Offline Sync & Multi-Device:** User offline thakle push notification (APNs/FCM) pathano ar reconnect korle missed messages ordered bhabe sync kora.
- **End-to-End Encryption (E2EE):** 1-on-1 chat-e server jeno message plaintext dekhte na pare.

### Non-Functional Requirements

- **Low Latency:** `p99 < 150ms` message delivery (same region) for online users.
- **High Availability:** `99.99%` uptime; network partition holeo local queue theke retry kore eventual delivery guarantee kora.
- **Strict Per-Conversation Ordering:** Same chat thread-e message A-er por B send korle sob receiver same order-ei dekhbe.
- **Scale:** 100M Daily Active Users (DAU), 20M peak concurrent WebSocket connections.

### Out of Scope

- Audio/video calling (WebRTC media servers, TURN/STUN relays).
- Full-text search indexing over encrypted messages (client-side local index lagbe E2EE-te).
- Rich media transcoding pipeline (amra assume korbo client pre-signed URL diye [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)-te media upload kore metadata pathay).

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) follow kore numbers ber kori:

- **DAU & Concurrency:** 100M DAU. Peak-e dhori 20% user eksathe online = **20M concurrent WebSocket connections**.
- **Message Throughput:** Prottek user dine average 40-ta message pathay = `100M * 40 = 4B messages/day`. Average QPS = `4B / 86,400 ≈ 46,300 msg/sec`. Peak traffic average-er 3x dhorle = **~140,000 msg/sec** (write QPS).
- **WebSocket Gateway Sizing:** Ekta tuned Linux server (Go/epoll) easily 100,000–250,000 idle/light WebSocket connections rakhte pare (prottek connection-e ~10–20 KB kernel + user-space buffer = ~2–4 GB RAM for 200K connections). Safe headroom niye **100K connections/node** dhorle amader `20M / 100K = 200` Chat Gateway nodes lagbe peak-e.
- **Storage Estimation:** Average message payload + metadata (IDs, timestamps, sender, chat_id) ≈ 250 bytes. Daily storage = `4B * 250 bytes = 1 TB/day`. 5 bochor-er retention (Slack-style persistent history) = `1 TB * 365 * 5 ≈ 1.82 PB` (replication factor 3 shoho ~5.5 PB raw disk).
- **Bandwidth:** Ingress = `140K msg/sec * 250 bytes ≈ 35 MB/sec`. Group fan-out (average 3x recipient) dhorle Egress ≈ `105 MB/sec` (text only; media CDN theke serve hoy).

## 2. Architecture & Visual Diagram

Real-time chat system-e stateful connection layer-ke stateless business logic theke alada rakha khub critical. Gateway nodes shudhu TCP/WebSocket termination kore, ar routing/storage downstream services handle kore.

```mermaid
flowchart LR
    C1["Client A (Mobile / Web)"] -->|WSS| LB["L4 Load Balancer (NLB)"]
    C2["Client B (Mobile / Web)"] -->|WSS| LB
    LB --> GW1["Chat Gateway 1 (Go / epoll)"]
    LB --> GW2["Chat Gateway 2 (Go / epoll)"]

    GW1 <-->|gRPC Stream| MS["Message Service"]
    GW2 <-->|gRPC Stream| MS

    GW1 <-->|Heartbeat / Lookup| PR["Presence & Session Registry (Redis Cluster)"]
    GW2 <-->|Heartbeat / Lookup| PR

    MS -->|Write / Read| DB["Message Store (Cassandra)"]
    MS -->|Metadata / Groups| PG["Group & User DB (PostgreSQL)"]
    MS -->|Async Fan-out| KF["Message Bus (Kafka)"]

    KF --> FW["Group Fan-out Worker"]
    FW --> GW1
    FW --> GW2
    FW -->|Offline Users| PN["Push Notification Service (APNs / FCM)"]
```

### Primary Request Flow (1-on-1 Message Delivery)

Nicher sequence diagram-e dekha jacche Client A jokhon Client B-ke ekta message pathay, tokhon gateway, storage, session lookup, ar delivery receipt kivabe kaj kore:

```mermaid
sequenceDiagram
    participant A as Client A
    participant GW1 as Chat Gateway 1
    participant MS as Message Service
    participant DB as Cassandra
    participant Reg as Redis Registry
    participant GW2 as Chat Gateway 2
    participant B as Client B

    A->>GW1: send_msg(client_msg_id, chat_id, ciphertext)
    GW1->>MS: RouteMessage(sender, chat_id, payload)
    MS->>DB: INSERT message (chat_id, seq_id, msg_id)
    DB-->>MS: Write Ack (Quorum)
    MS-->>GW1: Ack(client_msg_id, msg_id, seq_id, status SENT)
    GW1-->>A: Receipt SENT (single tick)
    MS->>Reg: GET active_gateway(B)
    Reg-->>MS: gateway_id = GW2 (or offline)
    MS->>GW2: PushMessage(B, msg_id, seq_id, ciphertext)
    GW2->>B: deliver_msg(msg_id, seq_id, ciphertext)
    B-->>GW2: ack_delivered(msg_id)
    GW2-->>MS: UpdateStatus(DELIVERED)
    MS->>GW1: ForwardReceipt(A, msg_id, DELIVERED)
    GW1-->>A: Receipt DELIVERED (double tick)
```

### Architecture Walkthrough

1. **Edge & Connection Termination:** Clients [Load Balancing](/track-02-networking/06-load-balancing) layer (L4 Network Load Balancer) diye persistent TLS WebSocket (`WSS`) connection open kore **Chat Gateway** nodes-er sathe. L4 NLB use korar karon holo long-lived TCP connections-e HTTP/L7 proxy overhead komano.
2. **Session Registry (Redis Cluster):** Prottek Gateway node nije kon user-ke hold kore ache seta Redis-e store kore (`user_id:device_id -> gateway_node_id`, TTL 60s). Eta **Stateful Routing**-er heart.
3. **Message Service & Storage:** Message Service per-conversation sequence ID assign kore, [Wide-Column Stores (Cassandra)](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)-te write kore, ar sender-ke `SENT` ack pathay.
4. **Async Fan-out & Offline Path:** Group message ba offline recipient hole **Kafka** topic-e event publish hoy, ja Fan-out Workers process kore online devices-e push kore ebong offline devices-er jonno APNs/FCM trigger kore.

## 3. Deep Dive & Working Mechanism

### 3.1 WebSockets at Scale & Connection Routing

HTTP stateless, kintu WebSocket stateful — ekta client ekta specific Gateway pod-er sathe TCP socket dhore rakhe. 20M connections handle korte hole amader OS ar gateway duitai tune korte hoy:

1. **Ephemeral Port Exhaustion Avoidance:** Client-side port limit 65,535 holeo server-side-e ekta listening port (`:443`) millions of connections accept korte pare, karon TCP connection identify hoy 4-tuple `(src_ip, src_port, dst_ip, dst_port)` diye. Kintu Gateway theke backend Redis/gRPC-te outgoing connections-er jonno **connection pooling** / gRPC multiplexing use korte hobe jate backend-er ephemeral port shesh na hoy.
2. **OS & Runtime Tuning:** Linux kernel-e `fs.file-max` ar `ulimit -n` barate hoy (e.g., 1M file descriptors per node), ar Go-er goroutine-per-connection (2–4 KB initial stack) ba Rust/Netty-r event loop use kora hoy jate memory footprint kom thake.
3. **Cross-Gateway Routing:** User A jodi `GW1`-e thake ar User B `GW2`-te, tahole `MS` Redis theke B-er `gateway_id` (`GW2`) khuje ber kore ar `GW2`-er persistent gRPC stream diye message push kore. Ete Gateway nodes-er moddhe full mesh network lagbe na, shudhu `Message Service <-> Gateway` gRPC streams thaklei cholbe.

### 3.2 Presence & Heartbeat Storm Mitigation

Online/offline status dekhanor jonno client prottek 30 second-e ekta lightweight `PING` frame pathay. Gateway Redis-e `SETEX presence:user_123 45 "online"` update kore.

- **Problem — Presence Fan-out Storm:** Dhorun ekjon user-er 500 friend ache, ar se online holo. Jodi server sathe sathe 500 friend-kei push notification pathay, tahole 20M user-er system-e presence traffic actual chat traffic-er cheye 10x beshi hoye jabe!
- **Solution — Lazy Pull + Scoped Pub/Sub:**
  1. **1-on-1 Chat View:** User A jokhon User B-er chat screen open kore, shudhu tokhon client `subscribe_presence(B)` pathay ba `GET /presence?ids=B` kore.
  2. **Debounced Offline:** Client disconnect holei sathe sathe "offline" dekhano hoy na (mobile network flap kore). Redis TTL 45–60s expire howar por-i offline mark hoy.
  3. **Slack-style Workspaces:** Active workspace-er current visible members-der jonno lightweight Redis Pub/Sub channel use hoy, kintu 50,000-member channel-e presence indicator off rakha hoy.

### 3.3 Message Ordering & ID Generation

Distributed system-e duita client-er wall-clock time kokhono 100% synced thake na ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Tai client timestamp-er upor rely korle message order ulta-palta hoye jabe.

Amra **Two-Level ID Strategy** use kori:

1. **Client Message ID (`client_msg_id` - UUIDv4):** Client send korar agei generate kore. Eta **idempotency key** hishebe kaj kore — network drop hole client same `client_msg_id` diye retry korle server duplicate message save korbe na ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
2. **Server Sequence ID (`seq_id`) + Snowflake ID:**
   - **Global/Time-sortable ID:** [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation) (64-bit Snowflake: 41-bit timestamp + 10-bit worker ID + 12-bit sequence) use kora hoy global uniqueness-er jonno.
   - **Per-Conversation Monotonic `seq_id`:** Strict gapless ordering-er jonno prottek `chat_id`-te ekta monotonic counter (`1, 2, 3, ...`) thake (Redis `INCR chat_seq:{chat_id}` backed by DB, ba single-writer partition actor). Client jokhon `seq_id = 42` ar `44` pay, se bujhte pare `43` miss hoyeche ebong sathe sathe gap-fill sync request kore!

### 3.4 Delivery Receipts (Sent, Delivered, Read)

Three-tick system-er state machine khub clear:

- **Single Tick (`SENT`):** Message Service DB-te quorum write complete kore `GW1`-ke ack pathale client single tick dekhay.
- **Double Grey Tick (`DELIVERED`):** Recipient `B`-er device message receive kore `ack_delivered(chat_id, seq_id)` pathay. Server status update kore sender `A`-ke forward kore (jodi `A` offline thake, `A` reconnect korle receipt sync pay).
- **Double Blue Tick (`READ`):** Recipient chat screen open kore scroll korle client **cumulative watermark** pathay: `ack_read(chat_id, up_to_seq_id = 150)`. Prottek message-er jonno alada read ack na pathiye watermark pathale write load 90% kome jay.

### 3.5 Offline Sync & Multi-Device State

User 4 ghonta offline chilo (flight-e), tarpor phone on korlo:

1. **Push Notification (APNs / FCM):** User offline thakle (Redis registry-te kono active gateway nai), Fan-out Worker APNs/FCM-e payload pathay. E2EE system-e push payload-e shudhu `chat_id` ar encrypted blob (ba silent wake-up) thake; client background-e decrypt kore local notification dekhay.
2. **Cursor-Based Delta Sync:** Reconnect korar sathe sathe client server-ke tar last synced cursor pathay: `SYNC(last_synced_seq_per_chat)` ba global sync cursor. Server Cassandra theke `WHERE chat_id = ? AND seq_id > last_seq LIMIT 100` query kore paginated delta pathay.
3. **Multi-Device (Slack vs WhatsApp):**
   - **Slack:** Server-side full history store thake; notun laptop login korle direct Cassandra theke recent messages ar `read_watermark` pull kore.
   - **WhatsApp:** Primary phone + up to 4 linked devices; prottek device-er alada public key thake, tai sender prottek recipient device-er jonno alada encrypted copy pathay (client-side fan-out for small groups).

### 3.6 Group Chat Fan-out (Small vs Large)

Group size onujayi architecture change hoy:

- **Small Groups (WhatsApp, up to 500 members) — Fan-out on Write:**
  Sender ekta message pathale Group Service member list fetch kore (Redis cached). Fan-out Worker prottek member-er inbox / active gateway-te message push kore. 500 members-er jonno eta sub-second-e hoye jay.
- **Large Channels (Slack/Discord, 10,000+ members) — Fan-out on Read / Hybrid:**
  50,000 member-er channel-e ekta message-er jonno 50,000 inbox copy write korle DB melt hoye jabe! Tai channel-er message **ekbar-i** channel partition-e write hoy (`chat_id = channel_99`).
  - **Online viewers:** Shudhu jara currently oi workspace/channel active rakhse tader Gateway-te Pub/Sub diye broadcast hoy.
  - **Offline / Inactive members:** Tara pore channel open korle `seq_id > last_read_seq` query kore read kore ney (Fan-out on Read).

### 3.7 End-to-End Encryption (E2EE) Overview

WhatsApp-style E2EE-te server shudhu ekta "dumb encrypted pipe" — server ciphertext store ar forward kore, kintu decrypt korte pare na:

1. **Key Registration (X3DH):** Client install howar por Identity Key, Signed Pre-Key, ar ekta batch of One-Time Pre-Keys server-er Key Distribution Service-e upload kore.
2. **Session Setup:** Alice Bob-ke first time message pathate chaile server theke Bob-er Pre-Key Bundle fetch kore ebong local-e **Diffie-Hellman** kore shared root key banay.
3. **Double Ratchet Algorithm:** Prottek message-er jonno notun ephemeral symmetric key derive hoy. Ekta message-er key leak holeo ager ba porer message decrypt kora jay na (**Forward Secrecy** & **Break-in Recovery**).
4. **Group E2EE (Sender Keys):** 200-member group-e 200 bar asymmetric encrypt na kore, sender ekbar symmetric **Sender Key** generate kore, seta pairwise E2EE session diye group members-der share kore, ar tarpor message ekbar encrypt kore pathay.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Message & Metadata Schema (Cassandra + PostgreSQL)

Amra message history-r jonno Cassandra use kori karon time-series range queries (`chat_id` partition key + `seq_id` clustering key) high write throughput-e O(1) partition seek dey. Group membership ar user profiles-er jonno PostgreSQL use kori strong consistency-r jonno.

```sql
-- Cassandra (CQL): Partitioned by chat_id, ordered by seq_id descending for fast recent reads
CREATE KEYSPACE IF NOT EXISTS chat_ks
WITH replication = {'class': 'NetworkTopologyStrategy', 'us-east': 3, 'eu-west': 3};

CREATE TABLE chat_ks.messages (
    chat_id uuid,
    bucket int,              -- Time/seq bucket (e.g. seq_id / 100000) to avoid unbounded partitions
    seq_id bigint,           -- Monotonic per-chat sequence number
    msg_id bigint,           -- Global 64-bit Snowflake ID
    sender_id uuid,
    client_msg_id uuid,      -- Idempotency key from sender
    payload blob,            -- Ciphertext (E2EE) or JSON/Protobuf content
    msg_type text,           -- 'text' | 'image' | 'system'
    created_at timestamp,
    PRIMARY KEY ((chat_id, bucket), seq_id)
) WITH CLUSTERING ORDER BY (seq_id DESC)
  AND compaction = {'class': 'TimeWindowCompactionStrategy', 'compaction_window_unit': 'DAYS', 'compaction_window_size': 7};

-- PostgreSQL: Group metadata and per-user read watermarks (ACID transactions needed)
CREATE TABLE chat_members (
    chat_id UUID NOT NULL,
    user_id UUID NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'member', -- 'admin' | 'member'
    last_read_seq BIGINT NOT NULL DEFAULT 0,
    last_delivered_seq BIGINT NOT NULL DEFAULT 0,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX idx_chat_members_user ON chat_members (user_id, chat_id);
```

Ekhane `(chat_id, bucket)` composite partition key khub important: ekta active Slack channel-e bochore millions of message jomle single Cassandra partition 100MB+ hoye hotspot toiri korte pare; `bucket = seq_id / 100000` partition size bounded rakhe.

### 4.2 WebSocket Gateway & Session Registry (Go)

Nicher Go implementation-e dekha jacche ekta Chat Gateway node kivabe user-er WebSocket connection register kore, Redis-e TTL heartbeat maintain kore, ar downstream message push receive kore non-blocking channel diye client-e pathay:

```go
package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	heartbeatInterval = 25 * time.Second
	presenceTTL       = 60 * time.Second
	sendBufferSize    = 256
)

type OutboundFrame struct {
	ChatID string `json:"chat_id"`
	SeqID  int64  `json:"seq_id"`
	MsgID  int64  `json:"msg_id"`
	Blob   []byte `json:"blob"`
}

type ClientConn struct {
	UserID   string
	DeviceID string
	SendCh   chan OutboundFrame
	Cancel   context.CancelFunc
}

type Gateway struct {
	nodeID string
	rdb    *redis.Client
	mu     sync.RWMutex
	conns  map[string]*ClientConn // key: userID:deviceID
}

func NewGateway(nodeID string, rdb *redis.Client) *Gateway {
	return &Gateway{
		nodeID: nodeID,
		rdb:    rdb,
		conns:  make(map[string]*ClientConn),
	}
}

// RegisterConnection binds the socket to this node in Redis and starts TTL renewal.
func (g *Gateway) RegisterConnection(ctx context.Context, userID, deviceID string) *ClientConn {
	connCtx, cancel := context.WithCancel(ctx)
	cc := &ClientConn{
		UserID:   userID,
		DeviceID: deviceID,
		SendCh:   make(chan OutboundFrame, sendBufferSize),
		Cancel:   cancel,
	}

	key := userID + ":" + deviceID
	g.mu.Lock()
	if old, exists := g.conns[key]; exists {
		old.Cancel() // Evict stale socket for same device
	}
	g.conns[key] = cc
	g.mu.Unlock()

	regKey := "session:" + userID + ":" + deviceID
	_ = g.rdb.Set(connCtx, regKey, g.nodeID, presenceTTL).Err()

	go g.keepAliveLoop(connCtx, regKey)
	return cc
}

func (g *Gateway) keepAliveLoop(ctx context.Context, regKey string) {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			// Best-effort cleanup on graceful disconnect
			_ = g.rdb.Del(context.Background(), regKey).Err()
			return
		case <-ticker.C:
			_ = g.rdb.Expire(ctx, regKey, presenceTTL).Err()
		}
	}
}

// PushToClient delivers an inbound gRPC frame to the local socket without blocking the router.
func (g *Gateway) PushToClient(userID, deviceID string, frame OutboundFrame) error {
	g.mu.RLock()
	cc, ok := g.conns[userID+":"+deviceID]
	g.mu.RUnlock()
	if !ok {
		return errors.New("client session not found on this node")
	}

	select {
	case cc.SendCh <- frame:
		return nil
	default:
		// Slow consumer protection: drop/close socket so client reconnects and delta-syncs
		cc.Cancel()
		_ = json.MaxBytesError{}
		return errors.New("client send buffer full; evicted slow consumer")
	}
}
```

Ekhane `sendBufferSize = 256` ar `default` branch-ta **slow consumer protection**: kono client-er network hang korle tar send buffer full hoye puro gateway node-er memory leak korbe na; amra connection evict kore dei jate client reconnect kore delta sync kore ney.

### 4.3 Idempotent Message Persistence & Delta Sync (TypeScript)

Message Service-e duplicate `client_msg_id` handle kora ebong offline client-er jonno `seq_id` cursor-based delta sync kivabe kaj kore tar TypeScript implementation:

```typescript
import { Redis } from "ioredis";

export interface SendMessageInput {
  chatId: string;
  senderId: string;
  clientMsgId: string; // UUIDv4 generated by client for idempotency
  ciphertext: Uint8Array;
}

export interface PersistedMessage {
  chatId: string;
  seqId: number;
  msgId: string;
  senderId: string;
  ciphertext: Uint8Array;
  createdAtMs: number;
}

export interface MessageRepository {
  insertMessage(msg: PersistedMessage): Promise<void>;
  fetchAfterSeq(chatId: string, afterSeq: number, limit: number): Promise<PersistedMessage[]>;
}

const IDEMPOTENCY_TTL_SEC = 300; // 5 minutes dedup window
const MAX_SYNC_BATCH = 100;

export class ChatMessageService {
  constructor(
    private readonly redis: Redis,
    private readonly repo: MessageRepository,
    private readonly generateSnowflakeId: () => string
  ) {}

  async sendMessage(input: SendMessageInput): Promise<PersistedMessage> {
    if (!input.chatId || !input.clientMsgId) {
      throw new Error("chatId and clientMsgId are required");
    }

    // 1. Idempotency check: return cached ack if client retried the same message
    const dedupKey = `dedup:${input.chatId}:${input.clientMsgId}`;
    const existing = await this.redis.get(dedupKey);
    if (existing) {
      return JSON.parse(existing) as PersistedMessage;
    }

    // 2. Assign monotonic per-chat sequence ID and global Snowflake ID
    const seqId = await this.redis.incr(`chat_seq:${input.chatId}`);
    const persisted: PersistedMessage = {
      chatId: input.chatId,
      seqId,
      msgId: this.generateSnowflakeId(),
      senderId: input.senderId,
      ciphertext: input.ciphertext,
      createdAtMs: Date.now(),
    };

    // 3. Persist to Cassandra before acknowledging SENT
    await this.repo.insertMessage(persisted);

    // 4. Cache ack for retry deduplication (NX prevents race on concurrent retries)
    await this.redis.set(dedupKey, JSON.stringify(persisted), "EX", IDEMPOTENCY_TTL_SEC, "NX");
    return persisted;
  }

  async syncMissedMessages(
    chatId: string,
    lastSyncedSeq: number
  ): Promise<{ messages: PersistedMessage[]; hasMore: boolean }> {
    if (lastSyncedSeq < 0) {
      throw new Error("lastSyncedSeq must be non-negative");
    }

    // Fetch limit + 1 to detect if another page is needed
    const rows = await this.repo.fetchAfterSeq(chatId, lastSyncedSeq, MAX_SYNC_BATCH + 1);
    const hasMore = rows.length > MAX_SYNC_BATCH;
    const messages = hasMore ? rows.slice(0, MAX_SYNC_BATCH) : rows;

    return { messages, hasMore };
  }
}
```

Note: Production-e `chat_seq:{chat_id}` Redis key evict hole jeno sequence reset na hoy, sejonno cache miss hole Cassandra-r `MAX(seq_id)` theke hydrate kore `SETNX` diye initialize korte hoy.

## 5. System Designer's Trade-offs

Chat system design-e prottek layer-ei latency, cost, ar consistency-r moddhe trade-off thake. Nicher comparison table-e core decisions gulo deya holo:

| Decision Area | Chosen Option | Alternative(s) | Pros of Chosen | Cons of Chosen |
| :--- | :--- | :--- | :--- | :--- |
| **Transport Protocol** | WebSockets (`WSS`) | HTTP Long Polling / SSE | Full-duplex, low framing overhead (2–14 bytes), sub-100ms push | Stateful connections complicate deploys and load balancing |
| **Message Store** | Cassandra (Wide-Column) | PostgreSQL (Sharded) / DynamoDB | Linear horizontal write scaling, fast `(chat_id, seq_id)` range scans | Eventual consistency by default; no ad-hoc joins or full-text search |
| **Group Fan-out** | Hybrid (Write for small, Read for large) | Pure Fan-out on Write / Pure Fan-out on Read | Prevents write amplification in 50K-member channels while keeping small chats instant | Two code paths to maintain and test |
| **ID & Ordering** | Per-chat `seq_id` + Snowflake ID | Pure Timestamp / Pure Snowflake | Detects gaps on client (`42 -> 44`) and guarantees strict order | Requires coordination (`INCR` or partition leader) per active chat |
| **Encryption** | Client-side E2EE (Double Ratchet) | TLS-only (In-transit + At-rest) | Zero server access to plaintext; strong user privacy | Breaks server-side search, spam ML, and easy multi-device history sync |

### Architectural Boundary Summary

- **When to use this architecture:** High-concurrency real-time messaging (millions of active sockets), strict per-thread ordering, offline mobile sync, ebong mixed small-group + large-channel workloads.
- **When NOT to use:** Choto internal chat tool (< 10,000 DAU) ba simple notification feed — okhane managed Pub/Sub (Ably/Pusher) ba single PostgreSQL + SSE diyei 10x kom complexity-te kaj hoye jay.
- **Pros:** Linearly scalable stateless-ish backend (gateway state shudhu Redis registry-te), fast delta sync, slow-consumer isolation, ar clear separation between hot path (`WSS -> MS -> Cassandra`) and async path (`Kafka -> Push`).
- **Cons:** Stateful Gateway rolling restarts carefully drain korte hoy (connection migration storm avoid korte), ar Cassandra operational tuning (compaction, tombstones) complex.
- **Alternatives:** [Kafka](/track-08-async-messaging-streaming/03-kafka-deep-dive) directly as chat log (good for Slack-style persistent streams, kintu millions of per-user topics scale kore na), ba Erlang/Elixir actor-per-user (WhatsApp-er original BEAM approach, jeita actor-level isolation dey kintu polyglot teams-e rare).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Real Production Pitfalls

1. **Thundering Herd on Gateway Deploy / Restart**
   - **Symptom:** Ekta Gateway node restart korle 100,000 clients eksathe millisecond-er moddhe reconnect kore, jate auth service, Redis, ar TLS handshake CPU 100% spike hoye cascading outage hoy.
   - **Root Cause:** Fixed retry interval (e.g., `reconnect in 1s`) without jitter + graceful connection draining.
   - **Fix:** Deploy-er somoy gateway `SIGTERM` pele notun connection neya bondho kore ebong existing clients-ke staggered `GOAWAY` / reconnect window (e.g., random 5s–60s jitter) pathay; client-side-e **Exponential Backoff with Full Jitter** enforce kore.

2. **Celebrity / Viral Group Hot Partition**
   - **Symptom:** Ekta 50,000-member channel-e announcement hole ekta single Cassandra partition ar ekta Redis `chat_seq` key-te massive read/write spike hoy, p99 latency 50ms theke 4s-e chole jay.
   - **Root Cause:** Unbounded partition (`chat_id` alone) ebong fan-out on write applied to huge groups.
   - **Fix:** Time/sequence bucketing (`(chat_id, bucket)`), large channels-er jonno **Fan-out on Read** switch kora, ar rate-limit per channel.

3. **Cassandra Tombstone Accumulation on Message Delete / TTL**
   - **Symptom:** Read sync query (`fetchAfterSeq`) timeout khacche jodio chat-e shudhu 20-ta active message ache.
   - **Root Cause:** Ephemeral/disappearing messages (e.g., 24h TTL) ba bulk deletes Cassandra-te **tombstones** toiri kore; range scan-er somoy Cassandra hajar tombstone scan kore tarpore live rows pay.
   - **Fix:** `TimeWindowCompactionStrategy (TWCS)` use kora jate expired SSTables directly drop hoy without tombstone scans, ebong explicit delete-er khetre soft-delete flag ba bounded sync window rakha.

4. **Push Notification Leak of Stale / Ghost Messages**
   - **Symptom:** User chat already laptop-e read kore felse, kintu 10 second por phone-e duplicate push notification ashe.
   - **Root Cause:** Async Kafka fan-out queue lag, ar Push Worker notification pathanor age check kore na je user already `read_watermark` advance korse kina.
   - **Fix:** Push Worker APNs/FCM call korar just age `last_read_seq >= msg.seq_id` verify korbe ebong user-er `active_on_other_device` state check kore push suppress korbe.

5. **10x Scale Bottleneck: Redis Registry Memory & Network Bandwidth**
   - **Symptom:** 20M theke 200M concurrent connections-e gele single Redis cluster presence + session heartbeats-e saturate hoye jay.
   - **Root Cause:** Prottek 25s-e 200M `EXPIRE` commands = **8M Redis ops/sec** shudhu heartbeats-er jonno!
   - **Fix:** Gateway-level **batch heartbeats** (ekta gateway node tar 100K users-er jonno ekta node-level lease maintain kore; node alive thakle tar sob local connections alive dhore neya hoy), ar presence Redis-ke user-ID consistent hashing diye sharded cluster-e vag kora.

### 1-Minute Cheat Sheet

- **Transport:** Persistent TLS WebSockets (`WSS`) behind L4 Load Balancers; HTTP/REST shudhu login, pre-key fetch, ar media pre-signed URL upload-er jonno.
- **Gateway State:** Gateway nodes hold TCP sockets; Redis Session Registry maps `user_id:device_id -> gateway_node_id` with TTL.
- **ID & Ordering:** Client `client_msg_id` (UUID) for idempotency; server monotonic `seq_id` per chat for gap detection + 64-bit Snowflake ID for global uniqueness.
- **Storage:** Cassandra with `PRIMARY KEY ((chat_id, bucket), seq_id)` for fast append & delta sync; PostgreSQL for group membership & `last_read_seq` watermarks.
- **Receipts:** `SENT` on DB quorum ack, `DELIVERED` on recipient ack, `READ` as cumulative `up_to_seq_id` watermark.
- **Offline Sync:** Cursor-based pagination (`seq_id > last_synced_seq`) on reconnect + APNs/FCM wake-up when no active gateway exists.
- **Group Fan-out:** Fan-out on Write for small groups (< 500 members); Fan-out on Read + active-viewer Pub/Sub for large channels (10K+ members).
- **Presence:** Lazy pull + scoped Pub/Sub; never broadcast online/offline events to all friends globally (avoids fan-out storm).
- **E2EE:** Signal Protocol (X3DH + Double Ratchet) for 1-on-1; Sender Keys for groups. Server only sees `chat_id`, `seq_id`, and `ciphertext` (no server-side search).
- **Resilience:** Exponential backoff + full jitter on WebSocket reconnect, slow-consumer send buffer eviction, ar TWCS compaction in Cassandra.
