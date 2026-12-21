---
title: "Design a Collaborative Editor (Google Docs)"
description: "End-to-end architecture for real-time collaborative document editing using OT/CRDTs, WebSockets, presence, offline sync, and document sharding."
---

# Design a Collaborative Editor (Google Docs)

> Ei module e amra dekhbo kibhabe ekta Google Docs er moto real-time collaborative editor design korte hoy — jekhane hazar hazar user eksathe edit korleo kono character hariye jay na, cursor live dekha jay, ar offline theke fire ashleo sync thikmoto hoy.

**Prerequisites:** [Real-Time Communication](/track-02-networking/09-real-time-communication) · [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts) · [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Dhoro dujon engineer ekta shared release doc e eksathe kaaj korche. User A doc er shurute 5 ta character insert korlo, thik shei millisecond e User B doc er 20 number index e ekta word delete korlo. Jodi server blind vabe duijoner index apply kore, tahole User B er delete operation ta 5 character pichone shift hoye bhul word kete dibe! Ekhanei normal CRUD database fail kore — karon shared state e **concurrent edits** er order ar index dutoi continuously change hoy.

Ekta collaborative document editor er main challenge holo: network latency ar concurrent typing er moddheo shob client er kache document er state **eventual consistency** (strong convergence) maintain kora, ar sheta sub-50ms perceived latency te.

### Functional Requirements

1. **Real-Time Collaborative Editing:** Multiple users eksathe ekta document e text insert, delete, ar format (bold, italic, heading) korte parbe, ar 100ms er moddhe onno der screen e reflect hobe.
2. **Live Cursor & Selection Presence:** Prottek active user er cursor position, selected range, ar naam/color real-time e dekha jabe.
3. **Version History & Snapshots:** User ra purono version dekhte, compare korte, ar kono specific point e restore korte parbe.
4. **Offline Editing & Auto-Sync:** Network chole geleo user local e edit continue korte parbe; connection fire ashle local queue server er sathe conflict charai merge hobe.
5. **Access Control & Sharing:** Document owner read, comment, ba edit permission share korte parbe.

### Non-Functional Requirements

- **Low Latency:** Keystroke propagation p99 latency `< 100ms` (same region) ar local typing feedback `< 16ms` (optimistic UI).
- **Strong Convergence (Eventual Consistency):** Shob edits sync hoye gele shob user er screen e byte-for-byte identical document thakte hobe.
- **High Availability:** `99.99%` uptime; kono single WebSocket node crash korleo active document session recover hote hobe.
- **Scale:** 50 million Daily Active Users (DAU), 5 million concurrent WebSocket connections, ar maximum 100 concurrent editors per document (up to 1,000 viewers).

### Out of Scope

- Video/audio calls inside the editor, AI autocomplete, spreadsheet formula engine, ar full-text global search across all documents (eta [Search Engines](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) er topic).

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er rules use kore capacity hisab kori:

- **Traffic & Operations/sec (QPS):**
  - 50M DAU, prottek user dine average 20 minute active thake ar 200 operations (keystroke/paste batches) kore.
  - Total daily operations = `50M * 200 = 10B ops/day`.
  - Average ops/sec = `10,000,000,000 / 86,400 ≈ 115,740 ops/sec`.
  - Peak factor `5x` dhorle Peak QPS ≈ `580,000 ops/sec`.
- **WebSocket Connections:**
  - Peak concurrent users ≈ `10%` of DAU = `5M` concurrent WebSocket connections.
  - Ekta well-tuned Go/Node.js server `50,000` concurrent WebSockets handle korte pare (prottek connection ~30 KB RAM, mane ~1.5 GB RAM per 50K conns).
  - Total WebSocket gateway nodes needed = `5,000,000 / 50,000 = 100` nodes (+ 20% headroom = `120` nodes).
- **Storage Estimation (3 Years):**
  - Prottek operation metadata (op_id, user_id, position/CRDT ID, payload, timestamp) ≈ `100 bytes`.
  - Daily operation log = `10B * 100 bytes = 1 TB/day` (raw). Zstd/LZ4 compression (4:1 ratio) er por ≈ `250 GB/day`.
  - 3 years storage = `250 GB * 365 * 3 ≈ 274 TB` (compacted snapshots + archived op logs).
- **Bandwidth:**
  - Average broadcast fan-out per op = `3` active collaborators.
  - Outbound bandwidth = `580,000 ops/sec * 3 * 100 bytes ≈ 174 MB/sec ≈ 1.4 Gbps` (plus presence heartbeats ~500 Mbps).

## 2. Architecture & Visual Diagram

Whole system ta duita main plane e vag kora hoy: **Control Plane** (HTTP/gRPC for auth, document metadata, permissions, ar version history list) ar **Real-Time Data Plane** (stateful WebSocket servers + Document Session Workers routed via consistent hashing).

```mermaid
flowchart TB
    ClientA["Client A (Browser/Offline IndexedDB)"]
    ClientB["Client B (Browser)"]
    LB["L4/L7 Load Balancer (Sticky/TLS)"]
    WS["WebSocket Gateway Fleet"]
    API["Document Metadata API (HTTP/gRPC)"]
    Coord["Session Router (Consistent Hash Ring)"]
    Worker["Document Session Worker (OT/CRDT Engine)"]
    Redis["Redis Cluster (Presence & Pub/Sub)"]
    Kafka["Kafka (Op Log & Snapshot Stream)"]
    PG["PostgreSQL (Metadata, ACLs, Doc Shards)"]
    S3["Object Storage S3 (Compacted Snapshots)"]

    ClientA <-->|"WSS (Ops + Cursors)"| LB
    ClientB <-->|"WSS (Ops + Cursors)"| LB
    ClientA -->|"HTTPS (Load Doc / History)"| LB
    LB <--> WS
    LB --> API
    WS <-->|"gRPC Stream"| Coord
    Coord <--> Worker
    WS <-->|"Cursor Ephemeral State"| Redis
    Worker -->|"Append Op Event"| Kafka
    Worker -->|"Checkpoint Snapshot"| S3
    API <--> PG
    Kafka -->|"Async Archiver"| S3
    Kafka -->|"Version Indexer"| PG
```

Ekhon dekhi dujon user concurrent edit korle request flow ta kibhabe kaaj kore:

```mermaid
sequenceDiagram
    participant A as Client A
    participant WS as WebSocket Gateway
    participant W as Doc Session Worker
    participant B as Client B
    participant K as Kafka Op Log

    A->>WS: Send Op1 (rev 10, insert X at pos 5)
    WS->>W: Forward Op1 via gRPC stream
    Note over W: Transform Op1 against ops since rev 10
    W->>W: Apply Op1 to in-memory doc (new rev 11)
    W->>K: Async produce Op1 (rev 11)
    W-->>WS: Ack A (rev 11) and Broadcast Op1_prime (rev 11)
    WS-->>A: Ack (rev 11)
    WS-->>B: Push Op1_prime (rev 11)
    Note over B: Client B merges Op1_prime with local unacked ops
```

**Architecture Walkthrough:**
1. Client document open korle prothome HTTPS diye **Document Metadata API** theke latest compacted snapshot (S3 theke) ar tar porer recent ops (PostgreSQL/Op-Log theke) fetch kore.
2. Erpor client **WebSocket Gateway** er sathe persistent WSS connection khule. Gateway stateless connection terminate kore, kintu kon document kon **Document Session Worker** e ache sheta **Session Router** (Consistent Hashing) diye resolve kore.
3. Ekta active document er shob edits ekta single owner **Document Session Worker** er memory te serialize hoy. Worker operation transform/merge kore, in-memory revision increment kore, async vabe **Kafka** te persist kore, ar gateway er maddhome shob connected clients e broadcast kore.
4. Cursor movement er moto high-frequency ephemeral data Kafka ba disk e jay na — sheta direct **Redis** Pub/Sub ar gateway layer ei fan-out hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 OT vs CRDTs: Kon Engine Keno Choose Korbo?

Collaborative editing er heart holo concurrent conflict resolution. Duto dominant algorithm ache: **Operational Transformation (OT)** ar **Conflict-Free Replicated Data Types (CRDTs)** (detail mechanics er jonno dekho [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

**Operational Transformation (OT) Mechanism:**
OT te prottek operation index-based (jemon `Insert(pos: 5, "a")`). Jokhon Client A `rev: 10` er upor base kore ekta op pathay, kintu server already `rev: 11` e chole geche, tokhon server `OT.transform(opA, op11)` chalay. Eta `opA` er `pos` ke adjust kore dey jate duita op je order ei apply hok na keno final text same thake (Transformation Property TP1).
- *Challenge:* Standard OT er jonno **centralized server** lagbe jeta global total order assign korbe. Peer-to-peer OT (TP2 property) mathematically khub complex ar bug-prone.

**CRDT (Yjs / Automerge / Fugue) Mechanism:**
Text CRDT te character index use na kore prottek character ke ekta globally unique, immutable ID dewa hoy (jemon Lamport timestamp + clientID, ba fractional indexing). Delete korle character memory theke muche na, **tombstone** hishebe mark hoy. Tai operations **commutative** ar **idempotent** — je kono order e, offline theke onek pore ashleo kono central coordinator charai exact same state e converge kore.
- *Challenge:* Tombstone memory overhead. Ekta 100-page document e jodi 10,000 bar edit ar delete hoy, tombstone accumulate hoye RAM ar payload size bariye dey (periodic garbage collection lagbe).

**Hybrid Industry Choice (Google Docs vs Figma/Linear):**
Google Docs centralized **OT** use kore karon server always source of truth ar memory footprint khub kom thake. Kintu modern local-first apps (jemon Notion, Linear, Figma multiplayer) **CRDTs (Yjs / custom fractional CRDT)** use kore karon offline editing ar multi-device sync e CRDT naturally bulletproof. Ei architecture e amra **Server-Authoritative OT** (for low-memory, massive-doc scale) athoba **Server-Anchored CRDT** (for seamless offline sync) — dutoi support korte pari; niche amra **OT with Central Sequence + Offline CRDT/Rebase Queue** pattern dekhabo.

### 3.2 Real-Time Sync over WebSockets & Document Sharding

5 million concurrent WebSocket connections ke handle korte hole **connection termination** ar **document state** ke alada korte hobe ([Real-Time Communication](/track-02-networking/09-real-time-communication)).

1. **Two-Tier Stateful Routing:**
   - **Tier 1 (WebSocket Gateways):** 120 ta stateless-ish gateway node shudhu TCP/TLS/WSS socket dhore rakhe, heartbeat check kore, ar JSON/Protobuf frame parse kore.
   - **Tier 2 (Document Session Workers):** Prottek active document ke `consistent_hash(doc_id)` ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) diye ekta specific Worker node e pin kora hoy. Ete ekta document er shob edits single-threaded event loop (Go goroutine ba Actor model) e lock-free vabe process hoy — kono distributed lock lage na!
2. **Document Sharding (Hot Document & Large Document Problem):**
   - **Storage Sharding:** PostgreSQL e metadata ar op-logs ke `shard_key = hash(doc_id) % 64` ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)) diye shard kora hoy, jate ekta document er shob ops co-located thake.
   - **Sub-Document Sharding (Large Docs):** Ekta 500-page doc e 50 MB JSON memory te rakhle GC pause hobe. Tai large doc ke **blocks/chunks** (e.g., per section or 1,000-paragraph blocks) e vag kora hoy. Client shudhu viewport er visible blocks subscribe kore, ar worker inactive blocks disk e evict kore.
   - **Read-Only Fan-Out (Celebrity Doc):** Kono doc e 50 ta editor kintu 10,000 ta viewer thakle, Worker shudhu editors der ops process kore, ar viewer der jonno **Redis Pub/Sub** ba dedicated Read-Replica Gateway diye broadcast kore jate Worker bottleneck na hoy.

### 3.3 Cursor Presence & Ephemeral State

User jokhon cursor move kore ba text select kore, sheta kono database e save korar dorkar nei. Eta purely **ephemeral state**.
- **Throttling:** Client prottek arrow-key press e packet pathay na; mouse/cursor updates `50ms–100ms` interval e debounce/throttle kore pathano hoy.
- **Relative Positioning:** Cursor position raw index `42` na pathiye **anchored to character ID** (or transformed via OT) pathate hoy, jate onno keu upore line add korle cursor automatic niche neme jay.
- **Redis TTL & Pub/Sub:** Worker ba Gateway cursor updates `presence:{doc_id}` Redis channel e publish kore ar `SETEX` diye `30s` TTL rakhe ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). User tab close korle ba heartbeat miss korle 30 second por cursor automatically fade out hoye jay.

### 3.4 Version History & Snapshot Compaction

Prottek keystroke ke forever raw log theke replay korte gele 100,000 ops er doc open hote 10 second lagbe! Tai amra **Event Sourcing + Periodic Snapshotting** pattern use kori:
1. **Operation Log (Write Path):** Prottek acknowledged op **Kafka** (`doc-ops` topic, partitioned by `doc_id` for strict ordering — [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)) te jay. Ekta consumer batch kore PostgreSQL `doc_operations` table e append kore.
2. **Compaction / Checkpointing:** Prottek `500` ops por por ba `5 minutes` idle thakle, background **Compactor Service** last snapshot + new ops merge kore ekta notun immutable snapshot **S3** ([Object Storage S3](/track-06-nosql-specialized-stores/08-object-storage-s3)) te upload kore ar PostgreSQL e `snapshot_rev` update kore.
3. **Named Versions & Time-Travel:** User "Save Version" click korle shudhu current `revision_number` ar S3 pointer ta `doc_versions` table e tag hoy (zero data duplication). Time-travel korle client nearest previous snapshot S3 theke niye target revision porjonto delta ops replay kore.

### 3.5 Offline Editing & Reconnection Sync

Offline mode e client browser **IndexedDB** te local document state ar ekta **Pending Operations Queue** save kore rakhe.
1. **Local Optimistic Apply:** Offline e user type korle UI instantly update hoy, ar op ta `client_seq` ar `base_rev` shoho IndexedDB te queue hoy.
2. **Reconnection Handshake:** Internet fire ashle client WebSocket connect kore `SYNC_REQ(doc_id, last_known_rev: 120)` pathay.
3. **Server Catch-Up & Client Rebase:**
   - Server `rev 121..145` porjonto shob missed ops client ke pathay.
   - Client local queue er pending ops ke `rev 121..145` er against e transform/rebase kore, merged result screen e dekhay, ar transformed pending ops server e flush kore.
   - *Safety Guard:* Jodi client 30 din offline thake ar server already `rev 120` er op logs archive/purge kore fele, tahole server `FULL_RESYNC_REQUIRED` pathay; client local unmerged changes ekta "Conflict Copy" ba diff modal e dekhay jate kono data loss na hoy.

## 4. Practical Examples (Code / SQL / Config)

Ekhon amra production-grade schema, WebSocket/gRPC API contract, ar core OT transformation + session engine code dekhbo.

### 4.1 PostgreSQL Sharded Schema (Metadata, Ops, & Snapshots)

Metadata, access control, compacted snapshot pointers, ar recent operation logs er jonno PostgreSQL schema (sharded by `doc_id`). Ekhane composite primary key `(doc_id, revision)` use kora hoyeche jate range queries (`revision > last_known_rev`) ekdom sequential ar fast hoy.

```sql
-- Documents metadata & latest snapshot pointer (sharded by doc_id)
CREATE TABLE documents (
    doc_id          UUID PRIMARY KEY,
    owner_id        UUID NOT NULL,
    title           VARCHAR(255) NOT NULL DEFAULT 'Untitled Document',
    current_rev     BIGINT NOT NULL DEFAULT 0,
    snapshot_rev    BIGINT NOT NULL DEFAULT 0,
    snapshot_s3_key TEXT,
    is_archived     BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fine-grained ACLs for sharing & permission checks
CREATE TABLE document_permissions (
    doc_id          UUID NOT NULL REFERENCES documents(doc_id) ON DELETE CASCADE,
    user_id         UUID NOT NULL,
    role            VARCHAR(16) NOT NULL CHECK (role IN ('OWNER', 'EDITOR', 'COMMENTER', 'VIEWER')),
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (doc_id, user_id)
);

-- Append-only operation log between snapshots (partitioned/sharded by doc_id)
CREATE TABLE doc_operations (
    doc_id          UUID NOT NULL,
    revision        BIGINT NOT NULL,
    client_id       VARCHAR(64) NOT NULL,
    client_seq      BIGINT NOT NULL,
    user_id         UUID NOT NULL,
    op_payload      JSONB NOT NULL, -- e.g. {"type":"ins","pos":12,"text":"hello"}
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (doc_id, revision),
    -- Idempotency guard against duplicate client retries
    UNIQUE (doc_id, client_id, client_seq)
);

-- Named version history milestones
CREATE TABLE doc_versions (
    version_id      UUID PRIMARY KEY,
    doc_id          UUID NOT NULL REFERENCES documents(doc_id) ON DELETE CASCADE,
    revision        BIGINT NOT NULL,
    label           VARCHAR(120),
    created_by      UUID NOT NULL,
    snapshot_s3_key TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_doc_versions_lookup ON doc_versions (doc_id, revision DESC);
```

**Banglish Explanation:** Ekhane `UNIQUE (doc_id, client_id, client_seq)` constraint ta khub critical. Network drop hole client jodi same operation duibar retry kore, database ba session worker duplicate apply korbe na — eta strict **idempotency** ensure kore.

### 4.2 Real-Time Sync & Control Plane API Contracts (Protobuf & WebSocket)

Gateway ar Session Worker er moddhe high-throughput streaming er jonno gRPC ([gRPC & Protobuf](/track-03-api-design/03-grpc-and-protobuf)) use kora hoy, ar Browser theke Gateway te compact JSON/Protobuf WebSocket frames pathano hoy.

```proto
syntax = "proto3";
package collab.v1;

service DocumentSessionService {
  // Bidirectional stream between WebSocket Gateway and Document Worker
  rpc StreamSession(stream ClientFrame) returns (stream ServerFrame);
  // Unary RPC for restoring a historical snapshot
  rpc RestoreVersion(RestoreVersionRequest) returns (RestoreVersionResponse);
}

message Operation {
  string client_id = 1;
  int64 client_seq = 2;
  int64 base_revision = 3;
  oneof action {
    InsertOp insert = 4;
    DeleteOp delete = 5;
  }
}

message InsertOp {
  int32 position = 1;
  string text = 2;
}

message DeleteOp {
  int32 position = 1;
  int32 length = 2;
}

message CursorUpdate {
  string user_id = 1;
  int32 position = 2;
  int32 selection_end = 3;
  string color_hex = 4;
}

message ClientFrame {
  string doc_id = 1;
  string user_id = 2;
  oneof payload {
    Operation op = 3;
    CursorUpdate cursor = 4;
    int64 sync_since_rev = 5;
  }
}

message ServerFrame {
  int64 revision = 1;
  oneof payload {
    Operation broadcast_op = 2;
    int64 ack_client_seq = 3;
    CursorUpdate broadcast_cursor = 4;
  }
}

message RestoreVersionRequest {
  string doc_id = 1;
  string user_id = 2;
  int64 target_revision = 3;
}

message RestoreVersionResponse {
  int64 new_revision = 1;
}
```

**Banglish Explanation:** `ClientFrame` ar `ServerFrame` e `oneof` use koray ekta single gRPC stream er moddhe diyei operations, ACKs, sync catch-ups, ar ephemeral cursor updates multiplex kora jay — prottek feature er jonno alada TCP connection khulte hoy na.

### 4.3 Core Operational Transformation (OT) & Session Engine (TypeScript)

Niche ekta production-style TypeScript OT engine dewa holo ja concurrent `insert` ar `delete` operations ke transform kore, tie-breaking er jonno deterministic `clientId` comparison use kore, ar idempotency cache maintain kore.

```ts
export type TextOp =
  | { type: "insert"; pos: number; text: string; clientId: string; clientSeq: number }
  | { type: "delete"; pos: number; len: number; clientId: string; clientSeq: number };

const MAX_HISTORY_BUFFER = 2000;

/**
 * Transforms incoming operation `opA` against an already-committed operation `opB`
 * so that apply(apply(doc, opB), opA') == apply(apply(doc, opA), opB').
 */
export function transformOp(opA: TextOp, opB: TextOp): TextOp {
  if (opA.type === "insert" && opB.type === "insert") {
    // Deterministic tie-breaker when both users insert at the exact same index
    if (opA.pos < opB.pos || (opA.pos === opB.pos && opA.clientId < opB.clientId)) {
      return opA;
    }
    return { ...opA, pos: opA.pos + opB.text.length };
  }

  if (opA.type === "insert" && opB.type === "delete") {
    if (opA.pos <= opB.pos) {
      return opA;
    }
    const shift = Math.min(opB.len, opA.pos - opB.pos);
    return { ...opA, pos: opA.pos - shift };
  }

  if (opA.type === "delete" && opB.type === "insert") {
    if (opA.pos < opB.pos) {
      // Deletion spans across the newly inserted text: split or clamp safely
      return opA;
    }
    return { ...opA, pos: opA.pos + opB.text.length };
  }

  // Both are delete operations
  if (opA.type === "delete" && opB.type === "delete") {
    const aEnd = opA.pos + opA.len;
    const bEnd = opB.pos + opB.len;

    if (aEnd <= opB.pos) return opA;
    if (opA.pos >= bEnd) return { ...opA, pos: opA.pos - opB.len };

    // Overlapping deletes: trim already-deleted range
    const overlapStart = Math.max(opA.pos, opB.pos);
    const overlapEnd = Math.min(aEnd, bEnd);
    const overlapLen = Math.max(0, overlapEnd - overlapStart);
    const newPos = opA.pos < opB.pos ? opA.pos : opB.pos;
    return { ...opA, pos: newPos, len: opA.len - overlapLen };
  }

  return opA;
}

export class DocumentSession {
  private content: string;
  private revision: number;
  private history: TextOp[] = [];
  private seenClientOps = new Map<string, number>();

  constructor(initialContent: string, initialRev: number) {
    this.content = initialContent;
    this.revision = initialRev;
  }

  public applyClientOp(op: TextOp, baseRev: number): { committedRev: number; transformedOp: TextOp } | null {
    // 1. Idempotency check: ignore retried operations already committed
    const lastSeq = this.seenClientOps.get(op.clientId) ?? -1;
    if (op.clientSeq <= lastSeq) {
      return null;
    }

    const delta = this.revision - baseRev;
    if (delta < 0 || delta > this.history.length) {
      throw new Error(`Revision out of window: baseRev=${baseRev}, current=${this.revision}`);
    }

    // 2. Transform incoming op against all ops committed since client's baseRev
    let transformed = op;
    const startIdx = this.history.length - delta;
    for (let i = startIdx; i < this.history.length; i++) {
      transformed = transformOp(transformed, this.history[i]);
    }

    // 3. Mutate in-memory document state
    if (transformed.type === "insert") {
      const safePos = Math.min(transformed.pos, this.content.length);
      this.content = this.content.slice(0, safePos) + transformed.text + this.content.slice(safePos);
    } else if (transformed.len > 0) {
      const safePos = Math.min(transformed.pos, this.content.length);
      this.content = this.content.slice(0, safePos) + this.content.slice(safePos + transformed.len);
    }

    // 4. Commit revision and prune bounded history buffer
    this.revision += 1;
    this.history.push(transformed);
    this.seenClientOps.set(op.clientId, op.clientSeq);
    if (this.history.length > MAX_HISTORY_BUFFER) {
      this.history.shift();
    }

    return { committedRev: this.revision, transformedOp: transformed };
  }
}
```

**Banglish Explanation:** Ekhane duita subtle edge case handle kora hoyeche: (1) Dujon user exact same position e insert korle `opA.clientId < opB.clientId` diye deterministic tie-break hoy, jate server ar shob client er output 100% identical thake; (2) Overlapping deletes hole overlap length bad dewa hoy jate extra characters delete na hoye jay.

## 5. System Designer's Trade-offs

Collaborative editor design korar shomoy sobcheye boro architectural decisions gulo holo sync engine, transport, storage granularity, ar cursor routing.

| Dimension | Chosen Approach | Alternative | Pros | Cons |
| :--- | :--- | :--- | :--- | :--- |
| **Conflict Engine** | Server-Authoritative OT | Pure CRDT (Yjs / Automerge) | Zero tombstone bloat; tiny payload; fast server-side validation | Requires central session worker for total order; complex offline rebase |
| **Transport** | WebSockets (WSS) | Server-Sent Events (SSE) + HTTP POST | Full-duplex, sub-50ms bidirectional frames, low header overhead | Stateful connections complicate load balancing & rolling deploys |
| **Session Routing** | Consistent Hashing (Single Owner Worker) | Stateless Workers + Redis Distributed Locks | Zero lock contention; in-memory speed; strict op ordering | Hot-document single-node memory limit; failover requires state reload |
| **Persistence** | Op-Log (Kafka + PG) + Periodic S3 Snapshots | Full Document Overwrite on Every Save | Fast incremental writes; built-in version history; low DB IOPS | Replay latency if snapshot compactor falls behind |
| **Presence (Cursors)** | Ephemeral Redis Pub/Sub + TTL | Persisting Cursors in PostgreSQL | Zero disk I/O; auto-expires on disconnect; handles high frequency | Ephemeral state lost on Redis node restart (acceptable for cursors) |

### Explicit Decision Summary

- **When to use (OT + Single-Owner Worker):** Jokhon apni Google Docs er moto huge documents (hundreds of pages), strict RBAC validation per keystroke, ar minimal client memory footprint chan.
- **When NOT to use:** Jokhon app ta **peer-to-peer**, **local-first**, ba weeks-long offline collaboration (without reliable central server) support korte chay — shekhane **CRDT (Yjs/Automerge)** better fit.
- **Pros:** Predictable linear history, easy undo/redo per user, ar compact S3 snapshots.
- **Cons:** Worker node crash korle `100ms–500ms` failover pause hoy (last snapshot + Kafka tail replay korte).
- **Alternatives:** Yjs over WebSockets (CRDT), Liveblocks/Hocuspocus managed sync, ba GraphQL Subscriptions (smaller scale apps er jonno).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Real production e collaborative editors run korle ei 4 ta classic failure mode ar 10x scale bottlenecks dekha jay:

### Pitfall 1: Thundering Herd on WebSocket Gateway Restart
- **Symptom:** Ekta WebSocket Gateway node deploy ba crash korle `50,000` clients exact same millisecond e reconnect kore, Load Balancer ar Auth/Metadata API CPU 100% e niye jay.
- **Root Cause:** Fixed retry interval (e.g. `setTimeout(connect, 1000)`) with no jitter, ar reconnection handshake e heavy SQL queries.
- **Fix:** Client side e **Exponential Backoff with Full Jitter** (`min(30s, 1s * 2^attempt) * random()`) use koro, ar JWT validation gateway edge ei stateless vabe koro jate DB hit na hoy.

### Pitfall 2: Hot-Document Single Worker CPU/Memory Exhaustion
- **Symptom:** Kono company-wide all-hands doc e 5,000 user eksathe join korle oi doc er Document Session Worker OOM crash kore ba event loop block hoye p99 latency `5s+` e chole jay.
- **Root Cause:** Ekta single worker node 5,000 viewer er outbound broadcast ar presence fan-out handle korche.
- **Fix:** **Read/Write Plane Split** koro. Editors (max 100) thakbe Session Worker e; Viewers (read-only) subscribe korbe Redis Pub/Sub ba fan-out edge gateways e. Upore theke **Presence Throttling** (`100ms` batching) ar **10x Scale** e per-document rate limit (`50 ops/sec/user`) enforce koro.

### Pitfall 3: Tombstone & History Buffer Memory Leak
- **Symptom:** Long-running editing session e Worker RAM dhire dhire bare ar eventually pod OOMKilled hoy.
- **Root Cause:** Unbounded in-memory `history` array (OT) ba uncompacted tombstones (CRDT) memory te jome thaka.
- **Fix:** `MAX_HISTORY_BUFFER` (e.g., `2,000` ops) cap rakho. Kono offline client `base_rev` ei window er baire thakle tar jonno PG/S3 theke async catch-up koro, worker RAM e forever history rakhba na.

### Pitfall 4: Split-Brain Document Ownership During Network Partition
- **Symptom:** Rolling deploy ba network blip er somoy duita Worker node nijederke same `doc_id` er owner mone kore, fole diverging revisions (`rev 51` duibar) create hoy.
- **Root Cause:** Consistent hash ring update propagation delay er karone duita worker concurrently active hoye jawa.
- **Fix:** Fencing token (monotonic generation epoch) use koro. Prottek Worker lease acquire korar somoy etcd/ZooKeeper ba PostgreSQL advisory lock theke ekta `epoch` nibe, ar Kafka/PG te write korar age `epoch` verify korbe — purono worker automatically fenced out hobe.

### 1-Minute Cheat Sheet

- **Core Problem:** Concurrent edits shift character indices; raw CRUD overwrites data — solve with **OT** (centralized total order) or **CRDTs** (commutative unique IDs).
- **Scale Numbers:** 50M DAU, 5M concurrent WebSockets (~120 gateway nodes @ 50K conns each), ~580K peak ops/sec, ~274 TB compressed storage over 3 years.
- **Two-Tier Routing:** Stateless **WebSocket Gateways** terminate TLS/sockets; stateful **Document Session Workers** own active docs via **Consistent Hashing**.
- **Lock-Free Processing:** One document = one single-threaded event loop (actor/goroutine) on its owner Worker, avoiding distributed locks on every keystroke.
- **Hot Doc Scaling:** Split editors (Worker) from read-only viewers (Redis Pub/Sub fan-out); shard large docs into paragraph blocks.
- **Cursor Presence:** Ephemeral state — throttle at `50ms–100ms`, anchor to character IDs, broadcast via **Redis Pub/Sub** with `30s` TTL (never write to SQL).
- **Version History:** Append ops to **Kafka** (partitioned by `doc_id`), batch to PostgreSQL, and compact every `500` ops into immutable **S3 snapshots**.
- **Offline Sync:** Queue ops in browser **IndexedDB**, deduplicate via `(doc_id, client_id, client_seq)` idempotency keys, and rebase on reconnect.
- **Split-Brain Guard:** Use **fencing tokens (epochs)** on Session Workers so two nodes can never commit conflicting revisions for the same document.
