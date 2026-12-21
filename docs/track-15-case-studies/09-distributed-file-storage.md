---
title: "Design Cloud File Storage (Google Drive / Dropbox)"
description: "End-to-end architecture for petabyte-scale cloud file storage covering chunking, deduplication, metadata service, sync protocol, conflict handling, S3 block storage, and sharing."
---

# Design Cloud File Storage (Google Drive / Dropbox)

> Ei module e amra dekhbo kivabe Google Drive ba Dropbox er moto ekta petabyte-scale cloud file storage system design korte hoy — jekhane block chunking, deduplication, real-time sync, conflict resolution, ebong granular sharing ekshathe kaj kore.

**Prerequisites:** [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) · [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Real-Time Communication](/track-02-networking/09-real-time-communication) · [Authorization Models](/track-12-security/05-authorization-models)

## 1. Core Intuition & Problem Statement

Dhorun apni apnar laptop e ekta 2 GB er video project ba 50 MB er presentation edit korchen. Protibar jokhon apni ekta chhoto paragraph change kore `Ctrl+S` chapen, tokhon jodi puro 50 MB file abar internet diye upload korte hoy, tahole bandwidth ar battery duitai shesh hoye jabe. Tar opor jodi apnar phone ar office desktop duitai ekshathe same file sync korte chay, tahole data overwrite hoye jawar risk thake.

Ei problem ta solve korar jonno Dropbox ba Google Drive file ke ekta monolithic blob hishebe dekhe na. Tara file ke chhoto chhoto **chunks (blocks)** e bhag kore — thik jemon LEGO bricks diye ekta boro structure banano hoy. Ekta brick change hole sudhu oi brick tai replace korte hoy, baki shob bricks ager moto-i thake.

### Functional Requirements

1. **Upload, Download, & Delete:** User desktop, mobile, ba web theke jekono size er file (up to 50 GB) upload, download, ebong soft-delete korte parbe.
2. **Delta Sync & Deduplication:** File edit korle sudhu modified chunks upload hobe; identical chunks across users ba versions duplicate store hobe na.
3. **Multi-Device Real-Time Sync:** Ekta device e file save korle baki shob online devices seconds er moddhe notification pabe ebong auto-sync korbe.
4. **Offline Editing & Conflict Handling:** Offline e duita device e same file edit hole kono data silently lose hobe na — conflict detect kore safe resolution dibe.
5. **Versioning & Recovery:** User purono version e rollback korte parbe ebong trash theke deleted file restore korte parbe (30-day retention).
6. **Sharing & Permissions:** File ba folder specific user der shathe `viewer`, `editor`, ba `owner` role e share kora jabe, plus expiring public link generate kora jabe.

### Non-Functional Requirements

- **Durability:** `99.999999999%` (11 nines) data durability — ekbar upload confirm hole file kokhono harabe na.
- **Availability:** `99.99%` uptime for metadata reads and block downloads.
- **Latency:** Metadata sync notification `< 2 seconds` (p99); small file (`< 4 MB`) upload `< 500 ms`.
- **Consistency:** Strong consistency for metadata commits (file tree, permissions, versions); eventual consistency acceptable for search indexing and garbage collection.
- **Bandwidth Efficiency:** Client-side compression and content-defined chunking to minimize WAN traffic.

### Out of Scope

- Real-time collaborative character-by-character editing (Google Docs style CRDT/OT — seta [Collaborative Editor](/track-15-case-studies/13-collaborative-document-editor) e covered).
- Full-text OCR and semantic media search inside video/PDF frames.
- Client-side OS kernel driver internals (FUSE / Windows Cloud Filter API).

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er standard approach follow kore scale calculate kori:

- **Total Users:** `500 million` registered users, `100 million` Daily Active Users (DAU).
- **Write Traffic:** Proti DAU dine average `2` ta file upload ba modify kore, average file size `1 MB` (after delta chunking, average delta upload ~`250 KB`, but let's budget raw upload `1 MB` for peak safety).
  - Daily uploads: `100M * 2 = 200M` upload operations/day.
  - Average Upload QPS: `200,000,000 / 86,400 ≈ 2,315 QPS`.
  - Peak Upload QPS (3x average): `~7,000 QPS`.
  - Sync / Metadata Read QPS (reads are typically 10x writes): `~23,000 avg QPS`, `~70,000 peak QPS`.
- **Storage Growth (5 Years):**
  - Daily new data (before dedup): `200M * 1 MB = 200 TB/day`.
  - Cross-user & version deduplication typically `2x` storage save kore, so net new block storage: `~100 TB/day`.
  - 1 Year net storage: `100 TB * 365 = 36.5 PB/year`.
  - 5 Years net storage: `~182.5 PB` (with 3x S3 internal replication already handled by S3).
- **Metadata Storage:**
  - Proti user average `2,000` files/folders rekhe -> `500M * 2,000 = 1 trillion` file records.
  - Each metadata row (file_id, parent_id, name, version, chunk_list_ref, permissions) ≈ `500 bytes`.
  - Total metadata size: `10^12 * 500 bytes = 500 TB` raw relational/KV metadata (needs horizontal sharding!).
- **Bandwidth:**
  - Ingress: `200 TB/day / 86,400 ≈ 2.3 GB/s` (`~18.5 Gbps` average, `~55 Gbps` peak).
  - Egress (downloads + multi-device fan-out, assume 3x reads): `~165 Gbps` peak, majority offloaded directly to S3 / CDN edge.

---

## 2. Architecture & Visual Diagram

System ta duita clear plane e bhag kora: **Control Plane (Metadata & Sync)** ar **Data Plane (Block Storage)**. Client kokhono heavy file bytes amader API server er bhitore diye pathay na — API server sudhu authentication, metadata commit, ar S3 presigned URL issue kore. Heavy binary chunks direct Client theke S3/CDN e jay.

```mermaid
flowchart TB
    Client["Desktop / Mobile / Web Client"]
    CDN["CDN / Edge Cache"]
    LB["Load Balancer (L7)"]

    subgraph ControlPlane["Control Plane (Stateless Services)"]
        API["API Gateway"]
        BlockSvc["Block Metadata Service"]
        MetaSvc["File Metadata Service"]
        PermSvc["Permission Service (ReBAC)"]
        SyncSvc["Sync & Notification Service"]
    end

    subgraph DataStores["Storage & Messaging Tier"]
        MetaDB[("Sharded PostgreSQL (Metadata)")]
        Cache[("Redis Cluster (Sessions & Cursors)")]
        Kafka["Kafka (Sync & GC Events)"]
        S3[("Amazon S3 (Immutable Chunks)")]
        GC["Garbage Collector Worker"]
    end

    Client -->|"HTTPS / WebSocket"| LB
    Client -->|"Direct Chunk PUT/GET (Presigned URL)"| CDN
    CDN --> S3
    LB --> API
    LB -->|"Long-Poll / WSS"| SyncSvc

    API --> BlockSvc
    API --> MetaSvc
    API --> PermSvc

    MetaSvc --> MetaDB
    MetaSvc --> Cache
    MetaSvc --> Kafka
    BlockSvc --> MetaDB
    BlockSvc --> S3
    PermSvc --> MetaDB
    PermSvc --> Cache

    Kafka --> SyncSvc
    Kafka --> GC
    GC --> S3
```

### Primary Upload & Sync Flow

Nicher sequence diagram e ekta file upload theke onno device e sync howa porjonto puro lifecycle ta dekhano holo:

```mermaid
sequenceDiagram
    participant C1 as Client A (Uploader)
    participant API as API & Metadata Service
    participant DB as Sharded Metadata DB
    participant S3 as Object Storage (S3)
    participant K as Kafka
    participant Sync as Notification Service
    participant C2 as Client B (Watcher)

    C1->>C1: Chunk file (CDC) & compute SHA-256 hashes
    C1->>API: POST /v1/files/upload-init (hashes, parent_id, base_version)
    API->>DB: Check existing chunk hashes (dedup)
    DB-->>API: Missing hashes = [h2, h4]
    API->>S3: Generate Presigned PUT URLs for [h2, h4]
    API-->>C1: Return upload_session_id & presigned URLs

    par Direct Parallel Chunk Upload
        C1->>S3: PUT chunk h2
        C1->>S3: PUT chunk h4
    end

    C1->>API: POST /v1/files/commit (session_id, ordered_hashes, base_version)
    API->>DB: BEGIN TX: verify base_version, insert version, link chunks
    DB-->>API: Commit OK (new_version = 5, cursor = 9012)
    API->>K: Publish FileChangedEvent (workspace_id, cursor 9012)
    API-->>C1: 200 OK (version 5)

    K->>Sync: Consume FileChangedEvent
    Sync-->>C2: Push wakeup (WebSocket / Long-Poll)
    C2->>API: GET /v1/sync/delta?cursor=9010
    API-->>C2: Delta list (file_id, new_version 5, chunk hashes)
    C2->>S3: GET missing chunks [h2, h4] via Presigned URL
```

---

## 3. Deep Dive & Working Mechanism

### 3.1 Chunking & Deduplication

File ke fixed 4 MB chunks e bhag korle ekta subtle problem hoy: **boundary shift**. Dhorun ekta 100 MB file er ekdom shuru-te apni 10 bytes insert korlen. Fixed-size chunking e prottekta 4 MB boundary 10 bytes shift hoye jabe — fole 25 ta chunk er hash-i change hoye jabe ebong puro 100 MB abar upload korte hobe!

Ei problem solve korte Dropbox ebong modern storage engines **Content-Defined Chunking (CDC)** use kore (specifically **FastCDC** ba **Rabin Fingerprinting**):

1. **Rolling Hash Window:** Client ekta 48-byte sliding window file er byte stream er opor chalay ebong fast rolling hash (e.g., Gear hash in FastCDC) compute kore.
2. **Cut-Point Condition:** Jokhon rolling hash er lower `N` bits zero hoy (e.g., `hash & 0x3FFFFF == 0` for ~4 MB average), tokhon shekhane ekta chunk boundary cut kore. Min chunk size `1 MB` ar max chunk size `8 MB` cap rakha hoy jate pathologically tiny ba huge chunk na hoy.
3. **Byte-Shift Resilience:** File er shuru-te 10 bytes insert korle sudhu prothom chunk ta change hoy; porer chunk er content boundary same thakay baki 24 ta chunk er SHA-256 hash 100% identical thake!
4. **Two-Level Deduplication:**
   - **Intra-user / Version Dedup:** Purono version er shathe unchanged chunks share hoy.
   - **Cross-user Dedup (Optional/Scoped):** Jodi duijon user same public PDF upload kore, chunk hash same hole S3 te ekbar-i store hoy. *Security Caveat:* Cross-user dedup e side-channel attack (hash probing) prevent korte server client ke blind "chunk exists" boolean na diye server-side encrypted envelope key ba per-tenant salt use korte pare.

### 3.2 Metadata Service & Database Scaling

Binary data S3 te thakleo directory tree, file names, versions, ebong chunk manifests thake **Metadata Service** er under e.

1. **Strong Consistency Requirement:** File rename, folder move, ebong version commit er jonno ACID transactions dorkar (jemon folder A ke folder B er bhitore move korar shomoy cycle create na hoy). Tai ekhane NoSQL er cheye **Sharded PostgreSQL** ba **NewSQL (CockroachDB / TiDB / Spanner)** better fit.
2. **Sharding Strategy:** `workspace_id` (ba `root_owner_id`) ke shard key hishebe use kora hoy. Ekta user ba team er shob files/folders same shard e thakay single-shard ACID transaction e folder move ar listing fast hoy. [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) er consistent hashing ring use kore hot shards split kora jay.
3. **Chunk Manifest Indirection:** File row te directly 10,000 chunk hashes array rakhle row bloated hoy. Instead, `file_versions` table e ekta compact `manifest_hash` thake, ba normalized `version_chunks (version_id, seq_no, chunk_hash)` table use kora hoy. Very large files (50 GB = ~12,500 chunks) er jonno manifest nijei S3 te ekta JSON/Protobuf blob hishebe thakte pare.

### 3.3 Block Storage on S3 & Garbage Collection

S3 e prottekta chunk tar SHA-256 hash diye addressed thake: `s3://blocks-bucket/<first-2-chars>/<sha256-hash>`.

- **Immutability Advantage:** Chunks kokhono in-place overwrite hoy na. Tai [CDN and Edge](/track-02-networking/08-cdn-and-edge) cache headers `Cache-Control: public, max-age=31536000, immutable` set kora jay — zero cache invalidation headache!
- **Presigned URLs & Multipart:** Client `upload-init` e missing hashes pathale Block Metadata Service short-lived (`15 min`) S3 Presigned PUT URLs dey. Client direct S3 te parallel HTTP/2 PUT kore.
- **Garbage Collection (GC):** User file delete korle ba version expire hole metadata row soft-delete hoy, kintu chunk S3 theke sathe sathe delete kora jabe na karon onno version ba onno user oi same chunk point korte pare.
  - **Reference Counting vs Mark-and-Sweep:** Distributed ref-counting e race condition (increment/decrement out of order) khub dangerous. Best practice holo **Grace-Period Mark-and-Sweep**: `chunks` table e `last_referenced_at` timestamp thake. Nightly batch job (or Kafka-driven sweeper) check kore kon chunk `0` active `version_chunks` reference e ache ebong `deleted_at` > 7 days purono — sudhu shegulo S3 theke `DeleteObjects` batch API diye delete hoy.

### 3.4 Sync Protocol (Client Watcher + Server Notification)

Client app background e kivabe instantaneous sync kore?

1. **Local Watcher & Debounce:** Desktop client OS file-system events (`inotify` on Linux, `FSEvents` on macOS, `ReadDirectoryChangesW` on Windows) listen kore ebong local **SQLite DB** te current synced state (`file_id`, `local_mtime`, `last_synced_hash`, `local_version`) rakhe. Rapid saves (e.g., IDE auto-save every 200ms) handle korte client `500 ms` debounce window use kore upload trigger korar age.
2. **Server-to-Client Notification (Wakeup):** Client `Sync Service` er shathe persistent **WebSocket** (or HTTP/2 Long-Polling fallback) connection rakhe. Ekhane actual file data pathano hoy na — sudhu ekta tiny `40-byte` wakeup signal pathano hoy: `"workspace_id: X has new cursor: 9012"`. Details er jonno dekhun [Real-Time Communication](/track-02-networking/09-real-time-communication).
3. **Cursor-Based Delta Pull:** Wakeup peye Client `GET /v1/sync/delta?cursor=9010` call kore. Server monotonic `cursor` (per-workspace sequence number) theke `9010` er porer shob changes (creates, renames, moves, deletes) paginated list e dey. Eta reconnect ba offline theke back korar por missing events recover kora super reliable kore.

### 3.5 Conflict Handling (Optimistic Concurrency)

Dhorun Client A ar Client B duijon-i offline e `report.docx` (base version `v4`) edit koreche.

1. Client A age online eshe `commit` call kore with `base_version = 4`. Server DB te check kore `current_version == 4`, match kore -> `v5` commit hoye jay.
2. Ebar Client B online eshe `commit` call kore with `base_version = 4`. Server `WHERE file_id = ? AND current_version = 4` update chalay — **0 rows affected**! Server `409 Conflict` return kore along with current `v5` metadata.
3. **Resolution Strategy:** Client B silent overwrite kore na. Client B tar local changes ke ekta **Conflict Copy** hishebe upload kore: `report (B's conflicted copy 2026-12-21).docx`, ebong `v5` ke original `report.docx` e download kore ney. User duita file-i dekhte pay ar kono data lose hoy na.

### 3.6 Sharing & Permissions

Folder-level sharing scale kora tricky: jodi ekta root folder e `100,000` nested files thake, ar owner ekjon ke access dey ba revoke kore, tahole `100,000` rows update kora slow ebong lock contention create korbe.

- **Hierarchical ACL / ReBAC (Zanzibar Pattern):** Direct file rows e permission copy na kore amra **Relationship Tuples** store kori (details in [Authorization Models](/track-12-security/05-authorization-models)):
  - `(folder:F1, editor, user:U2)`
  - `(file:D9, parent, folder:F1)`
- **Permission Check:** User `U2` jokhon `file:D9` access kore, Permission Service ancestor chain (`D9 -> F1 -> Root`) traverse kore (usually `depth <= 20`) ebong Redis e `(user_id, folder_id) -> role` short TTL (`60s`) cache kore.
- **Instant Revocation:** Access revoke korle `folder:F1` er tuple delete hoy ar Redis e oi folder er permission cache key invalidate/version-bump kora hoy. File token/presigned URL TTL short (`15 min`) thakay revoked user ar new chunks download korte pare na.

---

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Sharded PostgreSQL Metadata Schema

Nicher SQL schema ta file hierarchy, immutable versions, content-addressed chunks, ebong cursor-based delta sync log support kore.

```sql
-- Core file and folder tree nodes (sharded by workspace_id)
CREATE TABLE fs_nodes (
    node_id         UUID PRIMARY KEY,
    workspace_id    UUID NOT NULL,
    parent_id       UUID REFERENCES fs_nodes(node_id),
    name            VARCHAR(255) NOT NULL,
    node_type       SMALLINT NOT NULL, -- 1 = file, 2 = folder
    current_version BIGINT NOT NULL DEFAULT 0,
    is_deleted      BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at      TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (workspace_id, parent_id, name, is_deleted)
);

-- Immutable file versions for history and optimistic concurrency
CREATE TABLE file_versions (
    version_id      UUID PRIMARY KEY,
    workspace_id    UUID NOT NULL,
    node_id         UUID NOT NULL REFERENCES fs_nodes(node_id),
    version_num     BIGINT NOT NULL,
    total_size      BIGINT NOT NULL,
    content_hash    CHAR(64) NOT NULL, -- Full file SHA-256
    created_by      UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (node_id, version_num)
);

-- Ordered list of chunks per version
CREATE TABLE version_chunks (
    version_id      UUID NOT NULL REFERENCES file_versions(version_id),
    seq_no          INT NOT NULL,
    chunk_hash      CHAR(64) NOT NULL,
    chunk_size      INT NOT NULL,
    PRIMARY KEY (version_id, seq_no)
);

-- Global chunk registry for dedup and grace-period GC
CREATE TABLE chunk_registry (
    chunk_hash      CHAR(64) PRIMARY KEY,
    byte_size       INT NOT NULL,
    s3_key          VARCHAR(128) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    orphan_since    TIMESTAMPTZ -- Set by GC sweeper when zero versions reference it
);

-- Monotonic per-workspace delta feed for client sync cursors
CREATE TABLE sync_journal (
    cursor_id       BIGSERIAL PRIMARY KEY,
    workspace_id    UUID NOT NULL,
    node_id         UUID NOT NULL,
    event_type      VARCHAR(16) NOT NULL, -- UPSERT, MOVE, DELETE
    version_num     BIGINT NOT NULL,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_journal_ws_cursor ON sync_journal (workspace_id, cursor_id);
CREATE INDEX idx_version_chunks_hash ON version_chunks (chunk_hash);
```

Ei schema te `fs_nodes` er `current_version` column optimistic locking er backbone hishebe kaj kore, ar `sync_journal` table client der jonno exact cursor-based delta replay guarantee dey.

### 4.2 Optimistic Commit & Conflict Detection Service (Go)

Nicher Go service function ta `POST /v1/files/commit` handle kore — eta atomic transaction e `base_version` verify kore, conflict hole `ErrVersionConflict` return kore, ar success hole `sync_journal` update kore.

```go
package metadata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

var ErrVersionConflict = errors.New("version conflict: remote file has a newer version")

type ChunkRef struct {
	SeqNo int
	Hash  string
	Size  int
}

type CommitRequest struct {
	WorkspaceID uuid.UUID
	NodeID      uuid.UUID
	UserID      uuid.UUID
	BaseVersion int64
	TotalSize   int64
	ContentHash string
	Chunks      []ChunkRef
}

type CommitResult struct {
	NewVersion int64
	CursorID   int64
}

func CommitFileVersion(ctx context.Context, db *sql.DB, req CommitRequest) (*CommitResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, fmt.Errorf("begin tx: %w", err)
	}
	defer tx.Rollback()

	// Optimistic concurrency check: update succeeds only if current_version matches BaseVersion
	var newVersion int64
	err = tx.QueryRowContext(ctx, `
		UPDATE fs_nodes
		SET current_version = current_version + 1, updated_at = NOW()
		WHERE node_id = $1 AND workspace_id = $2 AND current_version = $3 AND is_deleted = FALSE
		RETURNING current_version`,
		req.NodeID, req.WorkspaceID, req.BaseVersion,
	).Scan(&newVersion)

	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrVersionConflict
	}
	if err != nil {
		return nil, fmt.Errorf("update fs_nodes: %w", err)
	}

	versionID := uuid.New()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO file_versions (version_id, workspace_id, node_id, version_num, total_size, content_hash, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		versionID, req.WorkspaceID, req.NodeID, newVersion, req.TotalSize, req.ContentHash, req.UserID,
	)
	if err != nil {
		return nil, fmt.Errorf("insert file_versions: %w", err)
	}

	for _, c := range req.Chunks {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO version_chunks (version_id, seq_no, chunk_hash, chunk_size)
			VALUES ($1, $2, $3, $4)`,
			versionID, c.SeqNo, c.Hash, c.Size,
		); err != nil {
			return nil, fmt.Errorf("insert version_chunks seq %d: %w", c.SeqNo, err)
		}
	}

	var cursorID int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO sync_journal (workspace_id, node_id, event_type, version_num)
		VALUES ($1, $2, 'UPSERT', $3)
		RETURNING cursor_id`,
		req.WorkspaceID, req.NodeID, newVersion,
	).Scan(&cursorID)
	if err != nil {
		return nil, fmt.Errorf("insert sync_journal: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit tx: %w", err)
	}

	return &CommitResult{NewVersion: newVersion, CursorID: cursorID}, nil
}
```

Ekhane `UPDATE fs_nodes ... WHERE current_version = $3` row-level lock ney ebong dual write problem chara-i version ar `sync_journal` same ACID transaction e commit kore. Commit howar por caller Kafka te `cursorID` publish kore jate online clients woke up hoy.

### 4.3 Content-Defined Chunking (FastCDC) & Upload Client (TypeScript)

Nicher TypeScript snippet ta client-side e sliding-window rolling hash diye variable-size chunks banay, SHA-256 hash compute kore, ebong missing chunks S3 presigned URLs e upload kore.

```typescript
import { createHash } from 'node:crypto';

const MIN_CHUNK_BYTES = 1 * 1024 * 1024; // 1 MB
const AVG_CHUNK_MASK = 0x3fffff;         // ~4 MB average (22 zero bits)
const MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB

export interface FileChunk {
  seqNo: number;
  hash: string;
  data: Uint8Array;
}

// Simplified Gear-based Content-Defined Chunking (CDC)
export function chunkBufferCDC(buffer: Uint8Array): FileChunk[] {
  const chunks: FileChunk[] = [];
  let start = 0;
  let seqNo = 0;

  while (start < buffer.length) {
    let endIdx = Math.min(start + MIN_CHUNK_BYTES, buffer.length);
    let rollingHash = 0;

    while (endIdx < buffer.length && endIdx - start < MAX_CHUNK_BYTES) {
      // Fast Gear rolling hash: shift left and mix next byte
      rollingHash = ((rollingHash << 1) + buffer[endIdx]) >>> 0;
      endIdx++;

      if ((rollingHash & AVG_CHUNK_MASK) === 0) {
        break;
      }
    }

    const slice = buffer.subarray(start, endIdx);
    const hash = createHash('sha256').update(slice).digest('hex');
    chunks.push({ seqNo: seqNo++, hash, data: slice });
    start = endIdx;
  }

  return chunks;
}

export async function uploadMissingChunks(
  chunks: FileChunk[],
  presignedUrls: Record<string, string>,
): Promise<void> {
  const uploads = chunks
    .filter((c) => Boolean(presignedUrls[c.hash]))
    .map(async (chunk) => {
      const res = await fetch(presignedUrls[chunk.hash], {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk.data,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`Chunk upload failed (${chunk.hash}): HTTP ${res.status}`);
      }
    });

  await Promise.all(uploads);
}
```

Ei pattern ta ensure kore je client memory-safe bhabe chunk split kore ebong sudhu server er bola missing chunks gulo-i direct S3 te parallel PUT kore.

---

## 5. System Designer's Trade-offs

Cloud file storage design korar shomoy koyekta major architectural decision nite hoy:

| Decision Area | Chosen Approach | Alternative | Pros | Cons |
|---|---|---|---|---|
| **Chunking Algorithm** | Content-Defined Chunking (FastCDC) | Fixed-Size Chunking (4 MB) | Byte insertion e shift hoy na; high dedup ratio | Slightly higher client CPU for rolling hash |
| **Upload Data Path** | Direct Client-to-S3 Presigned URLs | Proxy through API Servers | API servers stay stateless & lightweight; scales to 100+ Gbps | Harder to inspect payload inline; needs CORS & short URL TTL |
| **Metadata Store** | Sharded PostgreSQL / NewSQL | NoSQL Document DB (MongoDB) | ACID folder moves, unique filename constraints, easy joins | Requires careful shard-key (`workspace_id`) planning |
| **Conflict Resolution** | Optimistic Locking + Conflict Copy | Distributed Pessimistic Locks | Works seamlessly offline; zero lock deadlocks | User occasionally has to merge two conflict files manually |
| **Sync Notification** | WebSocket Wakeup + Cursor Delta Pull | Pure Periodic Polling (every 30s) | Sub-2s sync latency; 90% fewer wasted empty requests | Stateful connection management at Sync Service edge |
| **Block Cleanup (GC)** | Grace-Period Mark-and-Sweep | Synchronous Ref-Counting | Immune to distributed race conditions & partial failures | Orphaned blocks wait 7 days before S3 cost is reclaimed |

### Summary of Architectural Choice

- **When to use this architecture:** Multi-device file sync apps, enterprise document vaults, backup clients, ebong dataset versioning platforms jekhane large binary files frequent partial edits hoy ebong offline support critical.
- **When NOT to use:** Real-time character-level collaborative text editing (Google Docs) — shekhane 4 MB block chunking inefficient; use OT/CRDT operation logs instead. Also overkill for simple user avatar uploads where single S3 presigned PUT without chunking is enough.
- **Pros:** Massive WAN bandwidth savings via delta sync, `11 nines` durability on S3, linear metadata scaling via `workspace_id` sharding, ebong zero data loss during offline conflicts.
- **Cons:** Higher client complexity (local SQLite DB, CDC chunker, debounce logic), operational overhead of cross-shard folder sharing, ebong delayed storage reclamation from grace-period GC.
- **Alternatives:**
  - **Self-hosted Ceph / MinIO** instead of AWS S3 (when on-prem compliance or zero cloud egress fees are mandatory).
  - **DynamoDB + S3** instead of Sharded PostgreSQL (simpler ops, kintu complex folder tree moves ar multi-row ACID commits implement kora tough).

---

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Pitfall 1: Thundering Herd on Reconnect (Sync Storm)**
   - **Symptom:** Network outage ba Sync Service deploy er por lakhs of clients ekshathe reconnect kore ebong `GET /v1/sync/delta` call kore Metadata DB crash kore dey.
   - **Root Cause:** Clients reconnect immediately with zero backoff, ebong notification service sobai ke ekshathe delta pull korte bole.
   - **Fix:** Client side e **Exponential Backoff with Full Jitter** ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)) implement korun, ebong Sync Service e token-bucket rate limiting + Redis delta response caching lagan.

2. **Pitfall 2: Premature Garbage Collection Deleting Active Chunks**
   - **Symptom:** Rare case e ekjon user file download korte giye S3 `404 NoSuchKey` error pay, even though file ta active!
   - **Root Cause:** User A ekta chunk `h1` upload korar majhkhane (upload-init theke commit er age) GC job `chunk_registry` scan kore `h1` ke unreferenced bhebe delete kore diyeche.
   - **Fix:** Upload-init howar shomoy-i `chunk_registry` te chunk insert kore `created_at` set korun ebong GC sweeper e minimum `24h–7d` grace period enforce korun jate in-flight uploads kokhono delete na hoy.

3. **Pitfall 3: Infinite Sync Loop (Echo Chamber)**
   - **Symptom:** Client A ekta file save kore, server sync event pathay, ar Client A nijei shei event peye abar file download kore local disk e likhe — fole OS watcher abar upload trigger kore!
   - **Root Cause:** Client A local file write korar shomoy self-originated events filter kore na ba `content_hash` compare kore na.
   - **Fix:** Sync journal e `origin_device_id` include korun ebong client e write korar age `local_hash === remote_hash` check kore no-op skip korun.

4. **Pitfall 4: Hot Shard from Viral Public Share Links**
   - **Symptom:** Ekta public folder/file social media te viral hole ekta single Metadata DB shard ebong S3 prefix `100%` CPU/IOPS e choke hoye jay.
   - **Root Cause:** Sob public link reads direct primary DB shard e hit korche ebong S3 presigned URLs CDN bypass korche.
   - **Fix:** Public share metadata aggressive TTL (`5 min`) diye Redis e cache korun, read-replicas use korun, ebong public downloads S3 direct er bodole **CloudFront / CDN Signed URLs** diye serve korun.

### 1-Minute Cheat Sheet

- **Split Control & Data Planes:** Metadata API server kokhono file bytes proxy korbe na; heavy chunks direct Client-to-S3 **Presigned URLs** diye jabe.
- **Content-Defined Chunking (FastCDC):** Fixed chunking er boundary-shift problem avoid korte rolling hash diye ~4 MB variable chunks banan; dedup ebong delta sync er foundation etai.
- **Content-Addressable Storage:** S3 te chunk key hishebe SHA-256 hash use korun (`immutable`); etay automatic deduplication ebong infinite CDN caching pawa jay.
- **Metadata in Sharded SQL:** `workspace_id` diye shard korun; ACID transactions diye folder moves ar `current_version` optimistic locking handle korun.
- **Cursor-Based Sync:** WebSocket sudhu tiny wakeup signal pathay; client monotonic `cursor_id` diye `/sync/delta` pull kore — offline recovery bulletproof hoy.
- **Never Silently Overwrite:** Optimistic concurrency check (`WHERE current_version = base_version`) fail hole `409 Conflict` diye client e **Conflicted Copy** create korun.
- **Grace-Period Mark-and-Sweep GC:** Distributed ref-counting avoid korun; unreferenced chunks 7 days grace period por S3 theke batch delete korun.
- **ReBAC for Folder Sharing:** Millions of nested files e permission copy na kore Zanzibar-style relationship tuples + Redis ancestor cache use korun.
