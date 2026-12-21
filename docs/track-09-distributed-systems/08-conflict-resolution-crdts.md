---
title: "Conflict Resolution & CRDTs"
description: "Concurrent writes, LWW data loss, version vectors, CRDTs (G-Counter, PN-Counter, OR-Set, LWW-Register, sequence CRDTs), OT, and local-first software."
---

# Conflict Resolution & CRDTs

> Multi-region databases, collaborative editors, ar offline-capable apps e jokhon dui jon user eksathe same data edit kore, tokhon data lose na kore mathematically guaranteed convergence kemne achieve korben — shetai ei module er focus.

**Prerequisites:** [Consistency Models](/track-09-distributed-systems/03-consistency-models) · [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) · [Replication](/track-05-database-internals-scaling/02-replication)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce app e Dhaka ar Frankfurt — duita active-active database replica ache. User A tar shopping cart e `Laptop` add korlo Dhaka replica te, ar 12 ms pore phone theke `Mouse` add korlo Frankfurt replica te (ba offline flight mode e duita device e edit korlo). Cross-region replication lag (140 ms RTT) ba network partition er karone kono replica-i onno tar write agey dekhte pay nai. Sync korar por cart e ki thakbe — shudhu `Laptop`, shudhu `Mouse`, naki duitai?

Eitakei bole **concurrent writes** (write-write conflict). Single-leader replication ba consensus ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) use korle conflict hoy na, kintu prottek write ke global leader porjonto round-trip korte hoy (100–300 ms latency) ar partition hole write block hoye jay ([CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)). Tai high-availability stores ([DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb), [Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra), Riak, Redis CRDB) ar collaborative apps (Figma, Notion, Linear, Apple Notes) sub-10 ms local writes er jonno concurrent writes allow kore.

### Simple Analogy: Shared Notebook er Duita Copy

Bhabun apni ar teammate ekta notebook er duita photocopy alada room e edit korchen. Apni todo list e `Buy Milk` add korlen, teammate add korlo `Buy Bread`. Pore merge korte giye 3 ta option:

- **Last-Write-Wins (LWW):** Jar ghorite time beshi tar page rekhe onno tar ta fele dilen. Result: `Buy Milk` silently gone!
- **Siblings (Manual Merge):** Duita copy-i rekhe user ke popup dekhay choose korte bollen — shopping cart ba live doc e UX nosto hoy.
- **CRDT:** Emon mathematical data structure jekhane `Add(Milk)` ar `Add(Bread)` je kono order e merge korlei duijon exact same `[Buy Bread, Buy Milk]` pabe, kono central coordinator charai.

### What Breaks Without Proper Conflict Resolution

1. **Silent Data Loss:** Blind LWW concurrent updates er ekta quietly drop kore — kono error charai user data vanish hoy.
2. **Replica Divergence:** Non-commutative operations (jemon string index insert) different order e apply hole replicas forever split state e atke jay.
3. **Broken Offline UX:** Offline edit sync korle 409 Conflict diye user er 20 minute er kaj discard korle trust instantly harabe.

## 2. Architecture & Visual Diagram

Multi-replica system e local write instant commit hoy, tarpor async replication diye peers e pouche deterministic conflict resolution engine state converge koray.

```mermaid
flowchart TB
    ClientA["Client A (Dhaka / Offline)"]
    ClientB["Client B (Frankfurt)"]

    subgraph RegionA["Replica A (Local-First / US-East)"]
        StoreA["Local Store (SQLite / Mem)"]
        ClockA["Logical Clock / Version Vector"]
        SyncA["Sync Engine (Delta Buffer)"]
    end

    subgraph RegionB["Replica B (EU-Central)"]
        StoreB["Local Store (SQLite / Mem)"]
        ClockB["Logical Clock / Version Vector"]
        SyncB["Sync Engine (Delta Buffer)"]
    end

    subgraph Resolver["Conflict Resolution Engine"]
        Check["Causal Check (Before / After / Concurrent)"]
        LWW["LWW-Register (HLC + Replica Tie-Breaker)"]
        Siblings["Siblings + App Merge (Dotted Version Vector)"]
        CRDT["CRDT Lattice Join (Counters / OR-Set / RGA)"]
        OT["OT Server Transform (Centralized Spine)"]
    end

    ClientA -->|"1. Local Write (< 2ms)"| StoreA
    ClientB -->|"1. Local Write (< 2ms)"| StoreB
    StoreA --> ClockA
    StoreB --> ClockB
    ClockA --> SyncA
    ClockB --> SyncB
    SyncA <-->|"2. Async Delta / Op Sync"| SyncB
    SyncA --> Check
    SyncB --> Check
    Check -->|"Scalar Overwrite"| LWW
    Check -->|"Domain Merge"| Siblings
    Check -->|"Auto Convergence"| CRDT
    Check -->|"Centralized Text"| OT
```

### Architecture Walkthrough

1. **Instant Local Write:** Client nearest replica ba device-local SQLite/IndexedDB te direct write kore (p99 latency 1–5 ms, zero cross-region wait).
2. **Causal Metadata:** Prottek mutation e HLC timestamp, Version Vector, ba unique `(replicaId, seq)` dot tag attach hoy ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).
3. **Async Sync:** Replicas anti-entropy gossip ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)) ba WebSockets ([Real-Time Communication](/track-02-networking/09-real-time-communication)) diye deltas exchange kore.
4. **Deterministic Convergence:** Incoming write concurrent hole chosen strategy apply hoye shob replica identical state e converge kore (**Strong Eventual Consistency**).

## 3. Deep Dive & Working Mechanism

### 3.1 Concurrent Writes & Last-Write-Wins (LWW) Data Loss

Duta write `W1` ar `W2` ke **concurrent** (`W1 || W2`) bole jokhon `W1` happen-before `W2` na, abar `W2` happen-before `W1` o na.

**Last-Write-Wins (LWW)** prottek write e timestamp attach kore; conflict hole higher timestamp rakhe, tie hole lexicographically larger `replicaId` jite. Eita dangerously data lose kore 3 ta karone:

1. **Clock Skew:** Data center NTP drift 10–100 ms normal; mobile client clock minutes ba years ahead thakte pare. Faster clock er older write legitimately newer write ke silently overwrite kore!
2. **Read-Modify-Write Loss:** Cart e `[A]` chilo. User 1 writes `[A, B]` at `t=100`; User 2 concurrently writes `[A, C]` at `t=101`. LWW keeps `[A, C]` and **permanently deletes `B`**, even with atomic clocks.
3. **Timestamp Ties:** 100k writes/sec shard e same microsecond e multiple writes ashle tie-breaker blindly ekta drop kore.

**Safe scope:** Shudhu independent overwrite-only fields (`display_name`, `avatar_url`, latest IoT reading) e **column-level LWW** (like Cassandra or LWW-Map) use korun — whole-row LWW na, jate concurrent `email` ar `phone` updates ekta arektake wipe na kore.

### 3.2 Version Vectors, Siblings & Dotted Version Vectors (DVV)

Wall clock chara concurrency detect korte use hoy **Version Vectors** — per-replica counter map like `{A: 2, B: 1}`.

1. Replica `A` write korle nijer counter baray: `{A: 3, B: 1}`.
2. Duta vector `V1`, `V2` compare korle:
   - **`V1` dominates `V2`:** Every slot `V2[r] <= V1[r]` and at least one `<`. `V1` newer, `V2` safely dropped.
   - **Concurrent (`V1 || V2`):** `V1[r1] > V2[r1]` and `V2[r2] > V1[r2]` (e.g., `{A: 2, B: 1}` vs `{A: 1, B: 2}`).

Concurrent hole store (classic Dynamo, Riak) duita value-i **siblings** hishebe rakhe. Next read e client duita sibling + merged Version Vector (`{A: 2, B: 2}`) pay, app logic diye merge kore (e.g., cart union), ar write back kore.

**Dotted Version Vectors (DVV):** Client IDs diye Version Vector banale million-entry metadata explosion hoy; abar naive server IDs e same server e concurrent writes false causal order create kore. Riak 2.0+ **DVV** use kore: prottek write ekta individual dot `(serverId, counter)` pay ar tar causal context alada thake — metadata bounded thake server replica count e (3–5 entries, < 64 bytes) with zero false causality.

### 3.3 CRDTs: Conflict-Free Replicated Data Types

CRDT merge logic ke data structure er math er vitorei bake kore dey, guaranteeing **Strong Eventual Consistency (SEC)**: same set of updates receive korle je kono order e shob replica identical state e converge korbe, zero coordination e.

#### State-Based (CvRDT) vs Op-Based (CmRDT) vs Delta-State CRDT

- **State-based (CvRDT):** Full state sync kore, `merge(A, B)` must form a **join-semilattice** — **commutative** (`merge(A, B) == merge(B, A)`), **associative** (`merge(merge(A, B), C) == merge(A, merge(B, C))`), and **idempotent** (`merge(A, A) == A`). Unreliable networks (duplicates, reordering, packet loss) e 100% safe, kintu full state pathano expensive.
- **Op-based (CmRDT):** Shudhu small ops (`increment(1)`) broadcast kore. Tiny payload, kintu network layer e **causal, exactly-once delivery** mandatory — flaky mobile networks e operate kora hard.
- **Delta-State CRDTs (Delta-CRDTs):** Mutation tiny lattice fragment (**delta**) return kore. `merge(local, delta)` still commutative, associative, and idempotent — tiny payload *plus* zero need for exactly-once middleware. Production engines (Riak, Redis CRDB, Akka) prefer Delta-CRDTs.

```mermaid
sequenceDiagram
    participant RA as "Replica A (Dhaka)"
    participant RB as "Replica B (Frankfurt)"

    Note over RA,RB: Initial OR-Set State = empty
    RA->>RA: Add(Milk) with dot (A,1)
    RB->>RB: Add(Bread) with dot (B,1)
    RA->>RA: Add(Eggs) with dot (A,2)
    RB->>RB: Add(Milk) with dot (B,2)
    RB->>RB: Remove(Milk) tombstones (B,2) only

    RA-->>RB: Sync Delta (A,1):Milk and (A,2):Eggs
    RB-->>RA: Sync Delta (B,1):Bread and Tombstone (B,2)

    Note over RA,RB: Merge = Union of Adds minus Tombstones
    Note over RA: Final = Milk(A,1), Eggs(A,2), Bread(B,1)
    Note over RB: Final = Milk(A,1), Eggs(A,2), Bread(B,1)
```

#### Core CRDT Building Blocks

1. **G-Counter (Grow-Only Counter):** Map `replicaId -> int`. Replica `i` only increments `counts[i]`. Value = `sum(counts)`. Merge = element-wise `max(A[i], B[i])`. Idempotent — duplicate sync packets never double-count likes or page views.
2. **PN-Counter (Positive-Negative Counter):** Two G-Counters: `P` (increments) and `N` (decrements). Value = `sum(P) - sum(N)`. Merge applies element-wise `max` to both `P` and `N`. **Caveat:** Cannot enforce `value >= 0` under partition; use consensus or bounded escrow counters for hard stock limits.
3. **LWW-Register & MV-Register:** `LWW-Register` stores `(value, hlcTimestamp, replicaId)` and keeps the max pair on merge. `MV-Register` (Multi-Value) retains all concurrent `(value, versionVector)` pairs like Dynamo siblings so the app resolves conflicts explicitly.
4. **OR-Set (Observed-Remove / Add-Wins Set):** Supports unlimited add -> remove -> re-add cycles (unlike 2P-Set where deleted items stay dead forever).
   - `add(x)` creates a fresh unique dot `(selfId, ++seq)` and inserts `(x, dot)` into `adds`.
   - `remove(x)` moves **only currently observed dots** for `x` into `removes` (tombstones).
   - `merge` unions `adds` and `removes`. Concurrent `add(x)` has an unobserved dot, so **Add wins**!
   - **ORSWOT Optimization:** Replaces explicit tombstone sets with a Version Vector causal context — any dot covered by the remote Version Vector but missing from remote `adds` is implicitly deleted, cutting tombstone storage to zero.
5. **Sequence CRDTs (Text & Ordered Lists):** Mutable array indices break on concurrent inserts (`insert(2, 'a')` shifts index 5 to 6). Sequence CRDTs assign **immutable unique IDs** to every element:
   - **RGA (Replicated Growable Array):** Linked list of `(counter, replicaId)` nodes with `insertAfter(prevId, newId, char)`. Concurrent inserts after the same `prevId` tie-break deterministically by higher `newId`. Deletes stay as tombstones so concurrent inserts referencing `prevId` still anchor properly.
   - **YATA (Yjs):** Stores both `originLeft` and `originRight` neighbors and coalesces contiguous keystrokes by one author into run-length Item blocks — shrinking memory by 10x–30x and keeping 100 KB doc edits under 1 ms.
   - **Fugue (2023):** Tree-based sequence CRDT guaranteeing **maximal non-interleaving** — fixes older position CRDTs (LSEQ/Logoot) where concurrently typing `"cat"` and `"dog"` at the same cursor could merge into `"cdatog"`.
   - **Fractional Indexing (Figma / Linear):** For dragging Kanban cards or canvas layers (not character text), assign lexicographical strings between neighbors (`"a0"` and `"a1"` -> `"a0V"`) stored in an LWW-Register per item, tie-breaking equal positions by item ID.

### 3.4 Operational Transformation (OT)

Invented in 1989 and still powering **Google Docs**, OT keeps normal integer array indices (`insert(pos, char)`, `delete(pos)`) and **transforms** incoming operations against concurrent edits.

Example on `"abc"`:
- User A runs `opA = insert(0, 'X')` -> `"Xabc"`.
- Concurrently User B runs `opB = delete(2)` (`'c'`) -> `"ab"`.
- Transform `T(opB, opA)` sees `opA` inserted at `0 <= 2`, shifting `opB` to `delete(3)`. User A applies `delete(3)` on `"Xabc"` -> `"Xab"`.
- User B applies `T(opA, opB) = insert(0, 'X')` on `"ab"` -> `"Xab"`. Both converge!

**TP1, TP2 & Central Server Spine:** Peer-to-peer OT requires both **TP1** (2-op convergence) and **TP2** (path-independent 3+ op convergence). Designing bug-free TP2 for rich text is notoriously error-prone. Google Docs avoids TP2 via the **Jupiter protocol**: a single central server serializes all commits (`rev 1, rev 2, ...`), clients buffer edits until server ACK, and transforms run only against the server spine (requiring only TP1). Result: tiny memory (zero tombstones), but weak multi-hour offline and zero P2P support.

### 3.5 Local-First Software

Coined by Ink & Switch (2019) and adopted by Linear, Figma, Obsidian, and Excalidraw, **local-first software** flips the client-server model:

- **Local DB Is Primary:** Reads and writes hit local SQLite (WASM + OPFS in browser, native on mobile/desktop) or IndexedDB directly — UI responds in **< 1 ms** with zero spinners.
- **Background Sync Engine:** A worker queues local mutations in an outbox, pushes CRDT deltas over WebSocket/HTTP, and deterministically merges remote deltas (using Yjs, Automerge, ElectricSQL, or PowerSync).
- **Offline & E2EE Native:** Hours of offline edits merge seamlessly on reconnect, and servers can relay encrypted opaque CRDT deltas without reading plaintext.
- **Engineering Cost:** Harder schema migrations across mixed client versions, partial-sync RBAC (clients cannot clone entire multi-tenant DBs), and periodic snapshot compaction.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Delta-Capable OR-Set (Add-Wins Set) in TypeScript

Production-style OR-Set for shopping carts or collaborative tags: `add()` ar `remove()` tiny deltas return kore ar `merge()` strictly commutative, associative, and idempotent.

```ts
// or-set-crdt.ts — Add-Wins Observed-Remove Set with minimal delta sync

export interface OrSetDelta<T extends string> {
  readonly adds: Record<string, T>;      // "replicaId:seq" -> element
  readonly removes: readonly string[];   // tombstoned dot keys
}

const TOMBSTONE_WARN_THRESHOLD = 10_000;

export class OrSet<T extends string> {
  private readonly replicaId: string;
  private seq = 0;
  private readonly adds = new Map<string, T>();
  private readonly removes = new Set<string>();

  constructor(replicaId: string) {
    if (!replicaId || replicaId.includes(":")) {
      throw new Error("replicaId must be non-empty and must not contain ':'");
    }
    this.replicaId = replicaId;
  }

  // Generate a fresh globally unique dot so concurrent removes never cancel this add
  public add(element: T): OrSetDelta<T> {
    this.seq += 1;
    const dotKey = `${this.replicaId}:${this.seq}`;
    this.adds.set(dotKey, element);
    return { adds: { [dotKey]: element }, removes: [] };
  }

  // Tombstone ONLY tags currently observed locally (Add-Wins semantics)
  public remove(element: T): OrSetDelta<T> {
    const observed: string[] = [];
    for (const [dotKey, value] of this.adds.entries()) {
      if (value === element) observed.push(dotKey);
    }
    for (const dotKey of observed) {
      this.adds.delete(dotKey);
      this.removes.add(dotKey);
    }
    return { adds: {}, removes: observed };
  }

  // Commutative, associative, idempotent merge safe under duplicates & reordering
  public merge(delta: OrSetDelta<T>): void {
    for (const dotKey of delta.removes) {
      this.removes.add(dotKey);
      this.adds.delete(dotKey);
    }
    for (const [dotKey, value] of Object.entries(delta.adds)) {
      if (!this.removes.has(dotKey)) {
        this.adds.set(dotKey, value);
      }
    }
    if (this.removes.size > TOMBSTONE_WARN_THRESHOLD) {
      console.warn(`[OrSet:${this.replicaId}] ${this.removes.size} tombstones; schedule causal GC.`);
    }
  }

  public values(): T[] {
    return Array.from(new Set(this.adds.values())).sort();
  }
}
```

**Banglish Explanation:** `merge()` prothome `removes` apply kore tarpor non-tombstoned `adds` bosay, tai same delta multiple times ba ulta order e ashleo exact same result paben. `TOMBSTONE_WARN_THRESHOLD` early alert dey jate memory bloat unnoticed na thake.

### Example 2: Version Vector & Sibling Reconciler in Go

Leaderless KV store (Dynamo/Riak style) e silent LWW overwrite bondho kore concurrent writes ke siblings hishebe preserve korar Go 1.22+ implementation.

```go
// version_vector.go — Causal order check & sibling reconciliation
package crdt

import (
	"errors"
	"fmt"
	"maps"
)

const MaxReplicasInVector = 64 // Fail-fast guard against client-ID actor explosion

type CausalOrder int

const (
	OrderEqual CausalOrder = iota
	OrderBefore            // left happened-before right
	OrderAfter             // left dominates right
	OrderConcurrent        // conflict: preserve both as siblings
)

type VersionVector map[string]uint64

type VersionedValue[T any] struct {
	Value T
	Clock VersionVector
}

func (vv VersionVector) Increment(replicaID string) error {
	if replicaID == "" {
		return errors.New("replicaID cannot be empty")
	}
	if _, exists := vv[replicaID]; !exists && len(vv) >= MaxReplicasInVector {
		return fmt.Errorf("vector exceeded %d replicas: use server-side IDs", MaxReplicasInVector)
	}
	vv[replicaID]++
	return nil
}

func Compare(left, right VersionVector) CausalOrder {
	leftGreater, rightGreater := false, false
	for id, lVal := range left {
		if rVal := right[id]; lVal > rVal {
			leftGreater = true
		} else if lVal < rVal {
			rightGreater = true
		}
	}
	for id, rVal := range right {
		if _, seen := left[id]; !seen && rVal > 0 {
			rightGreater = true
		}
	}
	switch {
	case !leftGreater && !rightGreater:
		return OrderEqual
	case !leftGreater && rightGreater:
		return OrderBefore
	case leftGreater && !rightGreater:
		return OrderAfter
	default:
		return OrderConcurrent
	}
}

// ReconcileSiblings prunes dominated versions and retains concurrent siblings.
func ReconcileSiblings[T any](existing []VersionedValue[T], incoming VersionedValue[T]) []VersionedValue[T] {
	survivors := make([]VersionedValue[T], 0, len(existing)+1)
	for _, cur := range existing {
		switch Compare(cur.Clock, incoming.Clock) {
		case OrderBefore:
			continue // Superseded by incoming write
		case OrderAfter, OrderEqual:
			return existing // Incoming write is stale or duplicate
		case OrderConcurrent:
			survivors = append(survivors, cur)
		}
	}
	survivors = append(survivors, VersionedValue[T]{
		Value: incoming.Value,
		Clock: maps.Clone(incoming.Clock),
	})
	return survivors
}
```

**Banglish Explanation:** `ReconcileSiblings` dominated purano siblings auto-clean kore ar stale incoming write ignore kore; shudhu genuine `OrderConcurrent` holei siblings preserve kore. `MaxReplicasInVector = 64` guard bhul kore transient client UUIDs vector e dhokano theke bachay.

### Example 3: Local-First Delta Log Schema (PostgreSQL) & Sync Worker (TypeScript)

Offline-capable local-first sync server e idempotent delta log + compacted snapshot table, ar client-side retry-safe sync worker.

```sql
-- PostgreSQL 16: Append-only CRDT delta log with compacted snapshots
CREATE TABLE crdt_document_deltas (
    doc_id       UUID        NOT NULL,
    server_seq   BIGINT      GENERATED ALWAYS AS IDENTITY,
    replica_id   TEXT        NOT NULL,
    client_tx_id UUID        NOT NULL,
    delta_bytes  BYTEA       NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (doc_id, server_seq),
    CONSTRAINT uq_doc_client_tx UNIQUE (doc_id, client_tx_id) -- Idempotent retries
);

CREATE TABLE crdt_document_snapshots (
    doc_id         UUID        PRIMARY KEY,
    compacted_seq  BIGINT      NOT NULL, -- Deltas <= compacted_seq already folded
    snapshot_bytes BYTEA       NOT NULL,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

```ts
// local-first-sync.ts — Outbox push + remote delta merge with timeout & jittered backoff

export interface OutboxEntry {
  readonly clientTxId: string;
  readonly docId: string;
  readonly deltaBase64: string;
}

const SYNC_TIMEOUT_MS = 5_000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

export class LocalFirstSyncClient {
  private lastAckedSeq = 0;
  private failures = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly applyRemoteDelta: (deltaBase64: string) => Promise<void>
  ) {}

  public async sync(docId: string, outbox: readonly OutboxEntry[]): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.baseUrl}/sync/${docId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ sinceSeq: this.lastAckedSeq, outbox }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Sync failed with HTTP ${res.status}`);

      const data = (await res.json()) as { latestServerSeq: number; remoteDeltas: string[] };
      for (const delta of data.remoteDeltas) {
        await this.applyRemoteDelta(delta); // Idempotent CRDT merge
      }
      this.lastAckedSeq = data.latestServerSeq;
      this.failures = 0;
      return true;
    } catch (err) {
      this.failures += 1;
      console.error("[SyncClient] Retry scheduled; outbox preserved:", err);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  public nextBackoffMs(): number {
    const cap = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** this.failures);
    return Math.floor(Math.random() * cap); // Full jitter prevents thundering herd
  }
}
```

**Banglish Explanation:** `uq_doc_client_tx` unique constraint network retry e duplicate delta insert atkay ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), ar `crdt_document_snapshots` long-offline client ke 50,000 tiny deltas er bodole 1 ta compacted snapshot diye milliseconds e catch up koray.

## 5. System Designer's Trade-offs

| Mechanism | Convergence Guarantee | Data Loss Risk | Metadata Overhead | Offline & P2P Support | Real-World Examples |
|---|---|---|---|---|---|
| **LWW-Register (HLC / Wall Clock)** | Strong Eventual | **High** (drops concurrent writes) | Very Low (8–16 B) | Yes | Cassandra columns, DynamoDB Global Tables |
| **Version Vectors / DVV + Siblings** | Eventual (app merges) | **Zero** (keeps siblings) | Low–Medium (O(replicas)) | Partial (merge on read) | Riak KV, classic Amazon Dynamo cart |
| **State / Delta CRDT (CvRDT)** | Strong Eventual (lattice) | **Zero** (per data type rules) | Medium–High (tombstones) | **Excellent** (retry-safe) | Yjs, Automerge, Redis CRDB, Riak CRDTs |
| **Op-Based CRDT (CmRDT)** | Strong Eventual | **Zero** (needs causal delivery) | Low payload, high broker state | Moderate | Custom whiteboards, academic engines |
| **Operational Transformation (OT)** | Strong (server spine) | **Zero** (central serialization) | **Very Low** (no tombstones) | **Poor** (online-first) | Google Docs, ShareDB, Etherpad |
| **Consensus / Single-Leader (Raft)** | Linearizable | **Zero** | Low data, high RTT cost | **No** (blocks on partition) | PostgreSQL, CockroachDB, Spanner, etcd |

### When to Use CRDTs & Optimistic Resolution

- **Collaborative editing:** Rich text, design canvases, shared boards ([Collaborative Document Editor](/track-15-case-studies/13-collaborative-document-editor)).
- **Local-first & offline apps:** Mobile field tools, note/task apps needing sub-5 ms local mutations and seamless offline merge.
- **Active-active multi-region state:** Shopping carts, social counters, presence, feature flags where 150+ ms global consensus RTT breaks UX.

### When NOT to Use CRDTs

- **Hard global invariants:** Financial transfers, seat booking, flash-sale stock (`stock >= 0`), unique usernames — use ACID transactions or consensus ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).
- **Simple online single-region CRUD:** If one PostgreSQL primary handles your load without offline editing, CRDTs add needless complexity.
- **Complex relational joins:** CRDTs model algebraic types (counters, sets, maps, sequences), not arbitrary foreign-key schemas.

### Pros

- **Zero-coordination writes:** Sub-5 ms local latency even across continents or offline.
- **Proven convergence:** Eliminates split-brain divergence under packet loss, duplication, and reordering (with Delta-CRDTs).
- **Natural E2EE compatibility:** Servers relay encrypted binary deltas without decrypting user content.

### Cons

- **Tombstone & metadata bloat:** Sequence CRDTs and naive OR-Sets grow unboundedly without compaction/GC.
- **Semantic surprises:** "Conflict-free" means *replicas converge*, not always that merged business intent matches human expectations.
- **Harder partial sync & RBAC:** Revoking access on already-synced local devices requires explicit key rotation and subset sync design.

### Alternatives

- **Centralized OT:** Better than CRDTs when you already run an always-online central server (Google Docs) and want minimal live memory overhead.
- **Optimistic Concurrency Control (CAS / `ETag`):** Use `UPDATE ... WHERE version = $1` with 409 retry when online write collisions are rare (< 0.1%).
- **NewSQL / Consensus:** Use CockroachDB or Spanner when strict serializability matters more than offline writes ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Clock Skew & Rogue Client Clocks Locking Out LWW Updates

- **Symptom:** User updates settings, gets `200 OK`, kintu refresh korlei purano value fire ashe — ar months dhore kono update save hoy na.
- **Root cause:** LWW-Register raw client clock accept korechilo; ekta device er clock 1 year ahead set thakay future timestamp shob newer writes ke permanently defeat korche.
- **Fix:** Raw client timestamps kokhonoi trust korben na. Server-side **HLC** use korun with drift clamping (reject timestamps > 5 s ahead of NTP), ar critical state e LWW er bodole OR-Set ba MV-Register use korun.

### Pitfall 2: Unbounded Tombstone Bloat in OR-Sets & Sequence CRDTs

- **Symptom:** 40 KB visible text er document 6 mash por open korte 4 seconds lagche ar initial sync payload 35 MB cross kore geche.
- **Root cause:** Deleted nodes/tags forever tombstone hishebe jome thakche jate long-offline peers concurrent edits anchor korte pare.
- **Fix:** OR-Set e **ORSWOT causal context** use korun, sequence CRDTs e run-length coalescing (Yjs/Automerge columnar encoding, 10x–30x smaller) use korun, ar stability horizon (e.g., 30 days) diye periodic **server-side snapshot compaction** chalun.

### Pitfall 3: Version Vector Actor Explosion

- **Symptom:** Prottek 200-byte KV record er metadata 500 KB hoye geche, GC pauses spike korche, ar serialization CPU 80% hit korche.
- **Root cause:** Prottek browser tab ba anonymous mobile session e fresh random UUID `replicaId` create kore Version Vector ba G-Counter e dhokano hoyeche.
- **Fix:** Backend stores e fixed **server-side replica IDs** (3–12 nodes) + **Dotted Version Vectors (DVV)** use korun. Client apps e persistent device IDs reuse korun (ephemeral tab IDs na) ar inactive actors snapshot/prune korun.

### Pitfall 4: Character Interleaving in Naive Sequence CRDTs

- **Symptom:** Duijon user eksathe `"hello"` ar `"world"` type korle merge hoye unreadable `"hweolrllod"` hoye jacche.
- **Root cause:** Naive position-based CRDTs (early LSEQ/Logoot/raw fractional indexing) assign independent positions per character, causing concurrent typing bursts to interleave.
- **Fix:** Rich text e proven non-interleaving CRDTs — **Yjs (YATA)**, **Automerge (RGA + Peritext)**, ba **Fugue** — use korun; custom text CRDT scratch theke banaben na.

### Pitfall 5: Duplicate Mutations in Op-Based CRDTs (CmRDT)

- **Symptom:** Flaky 3G te 1 bar Like press korle counter `+4` bere jay, ba delete op insert er agey eshe crash kore.
- **Root cause:** CmRDT operations (`increment(1)`, `delete(id)`) retry-heavy network e deduplication ar causal hold-back queue chara chalano hoyeche.
- **Fix:** Default hishebe idempotent **Delta-State CRDTs** choose korun. CmRDT lagle prottek op e unique `(replicaId, seq)` dedup key ar causal dependency buffer enforce korun.

### 1-Minute Cheat Sheet

- **Concurrent writes (`W1 || W2`):** Neither causally precedes the other; unavoidable in active-active multi-region and offline-first systems.
- **LWW trade-off:** O(1) metadata, kintu silently loses concurrent updates and breaks under clock skew; restrict to independent scalar fields with server HLC + replica tie-breaker.
- **Version Vectors & DVV:** Detect concurrency without wall clocks and preserve siblings for app merge; **DVV** bounds metadata to server replica count.
- **CRDT = Strong Eventual Consistency (SEC):** Identical updates in any order converge to identical state with zero central coordination.
- **CvRDT vs CmRDT vs Delta-CRDT:** State-based uses join-semilattice (`merge` = commutative, associative, idempotent); Op-based needs causal exactly-once delivery; **Delta-CRDT** gives tiny payloads *and* idempotency.
- **CRDT quick picker:** `G-Counter` (inc-only), `PN-Counter` (inc/dec, no `>= 0` guarantee), `LWW-Register` (scalar), `MV-Register` (siblings), `OR-Set` (Add-Wins with re-add), `YATA / RGA / Fugue` (non-interleaving text).
- **OT vs CRDT:** OT transforms indices via central server spine (Google Docs — low memory, weak offline); CRDTs use immutable IDs (Figma/Yjs/Automerge — strong offline & P2P, need tombstone compaction).
- **Local-First Software:** Local SQLite/IndexedDB is primary (< 1 ms UX); background worker pushes/pulls CRDT deltas via idempotent outbox and periodic snapshots.
- **Hard Invariant Rule:** CRDTs guarantee *convergence*, NOT global constraints (`balance >= 0`, unique usernames, seat locks) — use Raft/ACID transactions there.
- **Production Guardrails:** Never trust raw client clocks for LWW, never use ephemeral tab UUIDs as Version Vector actors, and always build snapshot compaction from day one.
