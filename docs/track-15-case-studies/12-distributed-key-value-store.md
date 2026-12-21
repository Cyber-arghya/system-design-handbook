---
title: "Design a Distributed Key-Value Store (Dynamo)"
description: "End-to-end design of a highly available, leaderless distributed key-value store inspired by Amazon Dynamo with quorums, vector clocks, and anti-entropy."
---

# Design a Distributed Key-Value Store (Dynamo)

> Ei module e amra Amazon Dynamo paper er moto ekta leaderless, always-writable distributed key-value store design korbo — jekhane single point of failure charai million+ RPS handle kora jay, ar network partition er moddheo system available thake.

**Prerequisites:** [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) · [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection) · [CAP & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) · [Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce platform er shopping cart service chalachen (thik Amazon er moto). Black Friday te hothat traffic 50x bere gelo, ar ekta data center rack er network switch drop korlo. Jodi apnar database single-leader architecture follow kore (jekhane shudhu leader node write nite pare), tahole leader unreachable holei user ra "Add to Cart" click kore error dekhbe — mane direct revenue loss.

Amazon Dynamo ei exact problem solve korar jonno banano hoyechilo: **availability over strong consistency** (AP in [CAP & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)). Ekhane kono single master nei; client jekono node ke request pathate pare, ar node gulo peer-to-peer bhabe data partition, replicate, ebong reconcile kore.

### Functional Requirements

1. **`put(key, context, value)`:** Ekta key-value pair store ba update korbe. `context` er moddhe causal metadata (vector clock) thake jate concurrent writes detect kora jay.
2. **`get(key)`:** Key er current value ebong tar associated `context` return korbe. Jodi concurrent conflicting versions thake, tahole shob sibling versions list akare return korbe.
3. **`delete(key, context)`:** Tombstone marker write kore key delete korbe (direct row delete korle stale replica theke deleted data abar fire ashte pare).

### Non-Functional Requirements

1. **High Availability (Always Writable):** 99.99% availability for reads and writes, emonki multiple node failure ba network partition er somoyo writes accept korte hobe.
2. **Low Latency:** `put` ebong `get` er p99 latency `< 10 ms` (in-region) at 99.9th percentile.
3. **Horizontal Scalability:** Kono downtime charai cluster e node add ba remove kora jabe, ar capacity linearly barbe.
4. **Tunable Consistency:** Caller per-request ba per-table `N` (replication factor), `W` (write quorum), ebong `R` (read quorum) tune korte parbe.
5. **Decentralized & Symmetric:** Shob node er responsibility same; kono central coordinator ba metadata master thakbe na.

### Out of Scope

- Multi-key ACID transactions, joins, ba secondary indexes (eta document/relational DB er kaj).
- Cross-region active-active geo-replication conflict resolution beyond single-cluster ring.
- Rich query language (SQL) ba range scans (pure `key -> opaque blob` access pattern).

### Back-of-the-Envelope Capacity Estimation

Amra ekta production-scale cluster er jonno math kori:

- **Total Dataset:** 100 TB raw user data (shopping carts, session blobs).
- **Average Object Size:** 10 KB (key ~64 bytes + value ~10 KB + metadata ~256 bytes).
- **Total Keys:** `100 TB / 10 KB = 10^10` (10 billion keys).
- **Replication Factor (`N = 3`):** Total physical storage = `100 TB * 3 = 300 TB`. With 30% headroom for compaction and hinted handoff logs, total cluster storage = **~400 TB**.
- **Hardware per Node:** 4 TB NVMe SSD, 64 GB RAM, 10 Gbps NIC.
- **Node Count:** `400 TB / 4 TB = 100 nodes` (minimum). Peak load handle korte amra **120 nodes** niye start korbo.
- **Traffic (QPS):**
  - Average: 100,000 QPS (70% reads, 30% writes).
  - Peak (5x): **500,000 QPS** (350,000 reads/sec, 150,000 writes/sec).
- **Network Bandwidth per Node (Peak):**
  - Write fan-out `N = 3`, Read fan-out `R = 2` (ba `N = 3` with read repair).
  - Cluster-wide ingress/egress at peak ≈ `500,000 * 10 KB * 3 ≈ 15 GB/s` internal traffic.
  - Per node (120 nodes) ≈ `15 GB/s / 120 ≈ 125 MB/s` (~1 Gbps), ja ekta 10 Gbps NIC easily handle korte pare.

## 2. Architecture & Visual Diagram

<QuorumVisualizer />

Dynamo cluster er kono special master node nei. Prottek node same binary run kore ebong 3-ta core layer niye kaj kore: **Partitioning & Routing**, **Replication & Quorum Coordinator**, ebong **Local Storage + Background Sync** (Gossip, Hinted Handoff, Merkle Tree).

```mermaid
flowchart LR
    Client["Client SDK / Load Balancer"] --> Coord["Coordinator Node (Any Ring Node)"]
    Coord -->|"Gossip Membership"| Ring["Consistent Hash Ring (Virtual Nodes)"]
    Coord -->|"Write W=2 (Async to N=3)"| N1["Node A (Primary)"]
    Coord -->|"Write W=2"| N2["Node B (Replica 1)"]
    Coord -.->|"Node C Down -> Hinted Handoff"| N4["Node D (Fallback Hint)"]
    N1 <-->|"Merkle Tree Anti-Entropy"| N2
    N2 <-->|"Gossip Heartbeat"| N4
    N1 --> Disk1["Local LSM Engine (RocksDB)"]
    N2 --> Disk2["Local LSM Engine (RocksDB)"]
```

Uporer diagram e client jekono node ke request pathay, jei node tokhon **Coordinator** hishebe kaj kore. Coordinator consistent hash ring dekhe key er preference list (`Node A`, `Node B`, `Node C`) ber kore. Jodi `Node C` down thake, Coordinator **Sloppy Quorum** use kore healthy `Node D` te ekta **Hinted Handoff** record write kore dey. Background e shob node Gossip protocol diye cluster state share kore ebong Merkle tree diye silent data divergence sync kore.

### Primary Request Flow: Quorum Write & Read Repair

Nicher sequence diagram e ekta concurrent write with Sloppy Quorum ebong tarpor ekta Quorum Read with Read Repair dekhano holo:

```mermaid
sequenceDiagram
    participant C as Client
    participant Coord as Coordinator Node
    participant N1 as Replica Node A
    participant N2 as Replica Node B
    participant N3 as Replica Node C (Down)
    participant N4 as Fallback Node D

    C->>Coord: Put(key, value, vectorClock)
    Coord->>Coord: Increment vectorClock for Coord
    par Replicate to Preference List
        Coord->>N1: Write(key, val, vc)
        Coord->>N2: Write(key, val, vc)
        Coord->>N3: Write(key, val, vc)
    end
    N1-->>Coord: ACK (Success)
    N3--xCoord: Timeout (Unreachable)
    Coord->>N4: WriteWithHint(key, val, vc, target=N3)
    N4-->>Coord: ACK (Hint Stored)
    Note over Coord: W=2 ACKs received (N1 and N4)
    Coord-->>C: 200 OK (new vectorClock)

    C->>Coord: Get(key)
    par Read from R=2 Replicas
        Coord->>N1: Read(key)
        Coord->>N2: Read(key)
    end
    N1-->>Coord: val_v2, vc_v2
    N2-->>Coord: val_v1, vc_v1 (Stale)
    Coord->>Coord: Reconcile via Vector Clock (v2 dominates v1)
    Coord-->>C: 200 OK (val_v2, vc_v2)
    Coord-)N2: Async Read Repair(key, val_v2, vc_v2)
```

Ekhane dekha jacche `N3` down thakleo write fail hoy nai — `N4` temporary fallback hoye `W = 2` satisfy korche. Ar read er somoy `N2` theke stale version ashar por Coordinator background e `N2` ke async **Read Repair** kore dicche.

## 3. Deep Dive & Working Mechanism

### 3.1 Partitioning via Consistent Hashing & Virtual Nodes

Standard hash modulo (`hash(key) % num_nodes`) use korle ekta node add ba remove korlei pray shob key migrate korte hoy. Tai Dynamo **Consistent Hashing** ([Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)) use kore:

1. **Hash Ring:** MD5 ba MurmurHash3 diye `0` theke `2^128 - 1` (ba `2^64 - 1`) porjonto ekta circular ring toiri kora hoy.
2. **Virtual Nodes (vnodes):** Prottek physical server ke ring e ekta position deyar bodole **128 theke 256 ta virtual nodes** assign kora hoy.
   - **Keno vnodes?** Shudhu 1-ta token dile hot-spot toiri hoy ebong data distribution uneven hoy (kono node 3x beshi data pay). Vnodes uniform load distribution ensure kore.
   - **Fast Recovery:** Ekta node crash korle tar load ring er shob healthy node er moddhe evenly vag hoye jay, kono ekta single neighbor node overwhelm hoy na.
   - **Heterogeneous Hardware:** Beshi RAM/SSD wala server ke 256 vnodes ebong choto server ke 128 vnodes deya jay.
3. **Preference List:** Key hash korar por ring e clockwise move kore first `N` ta **distinct physical nodes** select kora hoy (jodi ek e physical machine er duita vnode porpor thake, second ta skip kora hoy jate fault tolerance thake).

### 3.2 Replication & Tunable Quorums (N, W, R)

Prottek key `N` ta node e replicate hoy. Client read ebong write er jonno `R` ebong `W` configure korte pare ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)):

- **Strong Consistency Overlap (`W + R > N`):** Jodi `N = 3`, `W = 2`, `R = 2` hoy, tahole read quorum ar write quorum er moddhe ontoto ekta node overlap korbe, fole latest write pawa jay (assuming strict quorum).
- **Write-Heavy / Low-Latency (`N = 3, W = 1, R = 3`):** Write matro 1-ta node ACK korlei success (ultra-fast), kintu read ke shob 3-ta node check korte hoy.
- **Read-Heavy (`N = 3, W = 3, R = 1`):** Write shob replica te jabe, read 1-ta node thekei fast serve hobe.
- **Dynamo Default (`N = 3, W = 2, R = 2`):** Balanced latency ar durability.

> **Important Note:** `W + R > N` thakleo Dynamo te **strict linearizability** guarantee hoy na, karon concurrent writes ebong sloppy quorum er karone two different nodes e divergent versions thakte pare ([Consistency Models](/track-09-distributed-systems/03-consistency-models)).

### 3.3 Vector Clocks & Conflict Resolution

Network partition ba concurrent writes er somoy different replicas e same key er duita version toiri hote pare. Physical timestamps (NTP) use kora risky karon clock skew (10–100 ms) er karone newer write overwrite hoye jete pare ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).

Dynamo **Vector Clocks** use kore causality track korar jonno:

1. Prottek version er shathe ekta list of `(node_id, counter)` pairs thake, jemon `[(A, 2), (B, 1)]`.
2. **Causal Dominance:** Jodi version `V1` er shob counter `V2` er corresponding counter er cheye `<=` hoy ebong ontoto ekta strictly `<` hoy, tahole `V2` causally `V1` er pore esheche — `V1` safely discard kora jay.
3. **Concurrent Conflict (Siblings):** Jodi `V1 = [(A, 2), (B, 1)]` ar `V2 = [(A, 1), (B, 2)]` hoy, tahole keu kauke dominate kore na. Eke **concurrent conflict** bole.
4. **Resolution:** Dynamo duita version e **siblings** hishebe client ke return kore. Shopping cart er khetre client duita cart er items **union (merge)** kore abar `put` kore dey (semantic reconciliation). Jekhane semantic merge possible na, sekhane **Last-Write-Wins (LWW)** via HLC (Hybrid Logical Clock) use kora hoy, jodio LWW te silent data loss er risk thake ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).
5. **Vector Clock Truncation:** Boro cluster e vector clock size boro hoye jete pare. Tai Dynamo prottek entry te timestamp rekhe max 10–20 entries er por oldest entry prune kore (bounded metadata).

### 3.4 Sloppy Quorum & Hinted Handoff (Always-Writable Guarantee)

Strict quorum e `N = 3, W = 2` hole jodi 2-ta replica node down thake, write reject hobe. Dynamo eta avoid korte **Sloppy Quorum** use kore:

1. Coordinator preference list er first `N` healthy nodes khuje (strictly `N` designated nodes na).
2. Jodi `Node C` down thake, Coordinator ring er porer healthy node `Node D` ke write pathay, ebong payload er header e ekta **Hint** lagay: `intended_node = Node C`.
3. `Node D` ei data main storage engine theke alada ekta **Hinted Handoff Log** e store kore (jate normal reads e pollute na kore).
4. Jokhon Gossip protocol diye `Node D` jante pare je `Node C` abar online esheche, tokhon `Node D` background e buffered hints `Node C` ke push kore ebong local hint delete kore dey.
5. **TTL Limit:** Jodi `Node C` 24 hours er beshi down thake, `Node D` disk full howa thekate hints expire kore dey — tokhon recovery er jonno **Anti-Entropy** lagbe.

### 3.5 Anti-Entropy via Merkle Trees

Hinted handoff fail korte pare (e.g., `Node D` nijei crash korlo hint deliver korar age, ba ekta node long downtime er por fire ashlo). Replicas er moddhe silent inconsistency fix korar jonno Dynamo background e **Merkle Tree** (hash tree) sync chalay:

1. Prottek virtual node er key range er jonno node gulo ekta binary **Merkle Tree** maintain kore:
   - **Leaf nodes:** Individual key-value pairs er hash.
   - **Internal nodes:** Child hashes er combined hash.
   - **Root node:** Pura key range er single cryptographic hash.
2. Duita replica node periodically root hash exchange kore.
3. Jodi root hash match kore -> **0 bytes transferred**, kono difference nei!
4. Jodi root hash mismatch kore -> tara tree traverse kore (left/right child hashes compare kore) ebong exact kon leaf range e mismatch ache sheta `O(log K)` network round-trips e ber kore. Shudhu oi mismatched keys transfer hoy.

### 3.6 Gossip-Based Membership & Failure Detection

Central registry chara 120-ta node kivabe janbe ke alive ar ke dead?

1. Prottek second e prottek node randomly 1–3 ta peer node select kore ebong tar local **membership table** (node ID, vnode tokens, heartbeat counter, timestamp) exchange kore.
2. Ete `O(log N)` rounds e pura cluster e topology change spread hoy (120 nodes e ~1–2 seconds).
3. **Phi Accrual Failure Detector:** Fixed timeout (e.g. "3s no heartbeat = dead") GC pause ba temporary network jitter e false positive dey. Tai modern Dynamo/Cassandra implementations **Phi Accrual** use kore, ja heartbeat arrival interval er distribution track kore ekta continuous suspicion score `phi` calculate kore (e.g., `phi > 8` hole node ke `SUSPECT/DOWN` mark kora hoy).
4. **Seed Nodes:** Notun node cluster e join korar somoy 2–3 ta static **Seed Nodes** er shathe contact kore initial ring state pull kore (seed nodes kono master na, shudhu bootstrapper).

### 3.7 Local Storage Engine & Scaling Strategy

- **Storage Engine:** Prottek node local disk e **LSM-Tree** based engine (e.g. RocksDB, Pebble) use kore ([Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)). Keno? Write-heavy workload e LSM sequential append-only MemTable + WAL write kore, ja B-Tree er random page writes er cheye 5–10x fast.
- **Read Optimization:** Bloom filters prottek SSTable e thake jate non-existent key er jonno disk seek korte na hoy.
- **Scaling:** Cluster size 120 theke 240 nodes korle vnodes automatic ring e split hoye new nodes e stream hoy (token range transfer), zero downtime e linear throughput scaling hoy.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Internal & Client gRPC API Contract (`proto`)

Client SDK ebong inter-node replication er jonno binary Protobuf contract use kora hoy jate serialization overhead minimal thake ([gRPC & Protobuf](/track-03-api-design/03-grpc-and-protobuf)).

```proto
syntax = "proto3";

package dynamo.v1;

option go_package = "github.com/example/dynamo/gen/dynamo/v1;dynamov1";

// VectorClockEntry tracks causal updates per coordinator node.
message VectorClockEntry {
  string node_id = 1;
  uint64 counter = 2;
  int64 updated_at_ms = 3; // Used for bounded clock pruning
}

message Context {
  repeated VectorClockEntry vector_clock = 1;
}

message ValueVersion {
  bytes value = 1;
  Context context = 2;
  bool is_tombstone = 3; // True when key was deleted
}

message GetRequest {
  string key = 1;
  uint32 read_quorum = 2; // R parameter; 0 uses cluster default
}

message GetResponse {
  // Multiple versions returned when concurrent siblings exist
  repeated ValueVersion versions = 1;
}

message PutRequest {
  string key = 1;
  bytes value = 2;
  Context context = 3;     // Must echo context from prior Get
  uint32 write_quorum = 4; // W parameter; 0 uses cluster default
}

message PutResponse {
  Context new_context = 1;
}

service DynamoStore {
  rpc Get(GetRequest) returns (GetResponse);
  rpc Put(PutRequest) returns (PutResponse);
}
```

Ei contract e `GetResponse` ekta `repeated ValueVersion` return kore — mane kono conflict thakle server silent overwrite na kore shob siblings client ke pathiye dey.

### 4.2 Consistent Hash Ring & Quorum Write Coordinator (Go)

Niche Go 1.22+ e ekta production-style `ConsistentHashRing` (with virtual nodes) ebong `Coordinator.Put` (with sloppy quorum + hinted handoff fallback) dekhano holo:

```go
package dynamo

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

const (
	DefaultVNodes       = 128
	ReplicationFactorN  = 3
	DefaultWriteQuorumW = 2
	ReplicaWriteTimeout = 150 * time.Millisecond
)

var ErrWriteQuorumNotMet = errors.New("write quorum not satisfied")

type Node struct {
	ID      string
	Address string
	Alive   bool
}

type vnode struct {
	hash   uint64
	nodeID string
}

// HashRing manages virtual node placement for O(log V) key routing.
type HashRing struct {
	mu     sync.RWMutex
	vnodes []vnode
	nodes  map[string]*Node
}

func NewHashRing() *HashRing {
	return &HashRing{nodes: make(map[string]*Node)}
}

func hashKey(key string) uint64 {
	sum := sha256.Sum256([]byte(key))
	return binary.BigEndian.Uint64(sum[:8])
}

func (r *HashRing) AddNode(n *Node, vnodeCount int) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if vnodeCount <= 0 {
		vnodeCount = DefaultVNodes
	}
	r.nodes[n.ID] = n
	for i := 0; i < vnodeCount; i++ {
		h := hashKey(fmt.Sprintf("%s#%d", n.ID, i))
		r.vnodes = append(r.vnodes, vnode{hash: h, nodeID: n.ID})
	}
	sort.Slice(r.vnodes, func(i, j int) bool {
		return r.vnodes[i].hash < r.vnodes[j].hash
	})
}

// PreferenceList returns up to N primary nodes and fallback nodes for sloppy quorum.
func (r *HashRing) PreferenceList(key string, n int) (primaries []*Node, fallbacks []*Node) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	if len(r.vnodes) == 0 {
		return nil, nil
	}

	h := hashKey(key)
	idx := sort.Search(len(r.vnodes), func(i int) bool {
		return r.vnodes[i].hash >= h
	})
	if idx == len(r.vnodes) {
		idx = 0
	}

	seen := make(map[string]bool)
	for i := 0; i < len(r.vnodes) && len(primaries)+len(fallbacks) < n*2; i++ {
		vn := r.vnodes[(idx+i)%len(r.vnodes)]
		if seen[vn.nodeID] {
			continue
		}
		seen[vn.nodeID] = true
		node := r.nodes[vn.nodeID]
		if len(primaries) < n {
			primaries = append(primaries, node)
		} else if node.Alive {
			fallbacks = append(fallbacks, node)
		}
	}
	return primaries, fallbacks
}

type ReplicaClient interface {
	WriteReplica(ctx context.Context, addr, key string, val []byte, hintFor string) error
}

// Put executes a sloppy quorum write, falling back to hinted handoff if a primary is down.
func Put(ctx context.Context, ring *HashRing, client ReplicaClient, key string, val []byte, w int) error {
	if w <= 0 {
		w = DefaultWriteQuorumW
	}
	primaries, fallbacks := ring.PreferenceList(key, ReplicationFactorN)
	if len(primaries) == 0 {
		return ErrWriteQuorumNotMet
	}

	writeCtx, cancel := context.WithTimeout(ctx, ReplicaWriteTimeout)
	defer cancel()

	ackCh := make(chan error, ReplicationFactorN)
	fallbackIdx := 0

	for _, target := range primaries {
		node := target
		hintFor := ""
		if !node.Alive && fallbackIdx < len(fallbacks) {
			hintFor = node.ID
			node = fallbacks[fallbackIdx]
			fallbackIdx++
		}
		go func(dest *Node, hint string) {
			ackCh <- client.WriteReplica(writeCtx, dest.Address, key, val, hint)
		}(node, hintFor)
	}

	acks := 0
	for i := 0; i < len(primaries); i++ {
		if err := <-ackCh; err == nil {
			acks++
			if acks >= w {
				return nil // Quorum satisfied; remaining writes complete asynchronously
			}
		}
	}
	return fmt.Errorf("%w: got %d/%d acks", ErrWriteQuorumNotMet, acks, w)
}
```

Ekhane `PreferenceList` ensure kore je ek e physical node er multiple vnodes thakleo sheta `seen` map diye deduplicate hoy, ebong `Put` function primary node down thakle `fallbacks` node e `hintFor` flag shoho write pathay jate write availability drop na kore.

### 4.3 Vector Clock Comparison & Sibling Reconciliation (TypeScript)

Niche TypeScript e `VectorClock` compare ebong sibling resolution er logic dekhano holo, ja Coordinator read path e ebong client SDK te use hoy:

```typescript
export interface ClockEntry {
  nodeId: string;
  counter: number;
}

export interface VersionedValue<T> {
  value: T;
  clock: ClockEntry[];
  tombstone?: boolean;
}

export type ClockRelation = 'BEFORE' | 'AFTER' | 'EQUAL' | 'CONCURRENT';

/**
 * Compares two vector clocks to determine causal ordering.
 */
export function compareClocks(a: ClockEntry[], b: ClockEntry[]): ClockRelation {
  const mapA = new Map<string, number>(a.map((e) => [e.nodeId, e.counter]));
  const mapB = new Map<string, number>(b.map((e) => [e.nodeId, e.counter]));
  const allNodes = new Set([...mapA.keys(), ...mapB.keys()]);

  let aGreater = false;
  let bGreater = false;

  for (const nodeId of allNodes) {
    const countA = mapA.get(nodeId) ?? 0;
    const countB = mapB.get(nodeId) ?? 0;
    if (countA > countB) aGreater = true;
    if (countB > countA) bGreater = true;
  }

  if (aGreater && bGreater) return 'CONCURRENT';
  if (aGreater) return 'AFTER';
  if (bGreater) return 'BEFORE';
  return 'EQUAL';
}

/**
 * Filters out causally dominated versions, keeping only latest or concurrent siblings.
 */
export function reconcileSiblings<T>(versions: VersionedValue<T>[]): VersionedValue<T>[] {
  const survivors: VersionedValue<T>[] = [];

  for (const candidate of versions) {
    let dominated = false;
    for (let i = survivors.length - 1; i >= 0; i--) {
      const relation = compareClocks(candidate.clock, survivors[i].clock);
      if (relation === 'BEFORE' || relation === 'EQUAL') {
        dominated = true;
        break;
      }
      if (relation === 'AFTER') {
        survivors.splice(i, 1); // Candidate causally supersedes this survivor
      }
    }
    if (!dominated) {
      survivors.push(candidate);
    }
  }
  return survivors;
}
```

Jokhon `reconcileSiblings` multiple versions return kore (`CONCURRENT`), client application (e.g., shopping cart) shob survivor items merge kore ekta merged vector clock shoho notun `put` kore conflict resolve kore dey.

## 5. System Designer's Trade-offs

Distributed key-value store design korar somoy prottek architectural choice er ekta clear cost ache. Niche main alternatives ebong trade-offs compare kora holo:

| Design Dimension | Dynamo Choice (AP) | Alternative (CP / Leader-Based) | Latency & Availability Impact | Consistency & Complexity Impact |
|---|---|---|---|---|
| **Replication Topology** | Leaderless (`N` peer replicas) | Single-Leader / Raft (`etcd`, CockroachDB) | Zero failover downtime; always writable | Concurrent conflicts possible; vector clocks needed |
| **Quorum Mode** | Sloppy Quorum + Hinted Handoff | Strict Quorum (`W + R > N`) | Survives `N - W + 1` node failures | Temporarily weakens read-your-writes during partitions |
| **Conflict Resolution** | Vector Clocks + Client Sibling Merge | Last-Write-Wins (LWW) via wall clock | Zero client complexity with LWW; extra round-trip with siblings | LWW silently drops concurrent writes; Vector Clocks preserve data |
| **Local Storage Engine** | LSM-Tree (RocksDB / SSTables) | B-Tree (PostgreSQL / InnoDB) | 5–10x higher write throughput; sequential I/O | Read amplification + background compaction CPU spikes |
| **Failure Detection** | Gossip + Phi Accrual | Central ZooKeeper / etcd lease | Zero single point of failure; scales to 1000+ nodes | `O(log N)` convergence delay (1–2s stale view) |

### Explicit Decision Guide

- **When to use:** High-throughput, always-writable workloads jekhane 99.99% write availability non-negotiable ebong domain logic eventual consistency ba conflict merging handle korte pare — jemon shopping carts, session stores, user preferences, telemetry counters, ebong rate-limiter state ([Key-Value Stores (DynamoDB)](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb), [Wide-Column Stores (Cassandra)](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)).
- **When NOT to use:** Financial ledgers, inventory seat-locking, ba emon kothao jekhane strict linearizability, ACID transactions, ba complex joins dorkar — sekhane CP store ba NewSQL use korun.
- **Pros:** Linear horizontal scaling, zero single point of failure, predictable single-digit millisecond latency, tunable `(N, W, R)` consistency.
- **Cons:** Client-side sibling resolution complexity, stale reads during network partitions, disk space overhead from tombstones and hinted handoff logs, complex operational tuning (compaction, Merkle sync).
- **Alternatives:**
  - **etcd / Consul (Raft):** Strong consistency (CP) lagle, choto metadata dataset er jonno (< 10 GB).
  - **Redis Cluster:** Sub-millisecond in-memory latency lagle, jodio memory-bound ar persistence weakest.
  - **Amazon DynamoDB:** Managed serverless option jekhane partition-level Paxos leader use hoy (stronger consistency with less operational pain).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls & 10x Scale Bottlenecks

1. **Pitfall 1: Sibling Explosion (Unbounded Vector Clocks)**
   - **Symptom:** Read latency hothat 5 ms theke 400 ms e jump kore ebong response payload megabytes e chole jay.
   - **Root Cause:** Client `get` na korei bar bar `put` korche empty `context` diye, ba concurrent writers shobai conflicting siblings create korche kintu keu merge korche na.
   - **Fix:** Server-side e `max_siblings_per_key` (e.g., 20) enforce korun ebong client SDK te mandatory `Get -> Merge -> Put` pattern use korun, athoba LWW fallback enable korun.

2. **Pitfall 2: Tombstone Accumulation & Slow Range/Read Scans**
   - **Symptom:** Delete-heavy workload e read latency degrade hoy ebong disk space free hoy na.
   - **Root Cause:** Distributed delete direct row erase kore na — **tombstone** write kore. Compaction na howa porjonto read path ke thousand+ tombstones scan kore skip korte hoy.
   - **Fix:** `gc_grace_seconds` (e.g. 10 days) set kore periodic SSTable compaction run korun. Ensure korun `gc_grace_seconds` anti-entropy cycle er cheye boro, jate zombie data resurrect na hoy.

3. **Pitfall 3: Hinted Handoff Storm on Node Recovery**
   - **Symptom:** Ekta dead node 2 hours por cluster e join korar sathe sathe CPU 100% ebong network saturate hoye abar crash kore.
   - **Root Cause:** Baki 10-ta fallback node ekshathe gigabytes of buffered hints full speed e recovering node e replay kora shuru koreche.
   - **Fix:** Hinted handoff replay te **token-bucket rate limiter** (e.g. max 50 MB/s per node) lagan ebong node join korar por gradual warm-up delay din.

4. **Pitfall 4: Hot Partition / Celebrity Key Bottleneck at 10x Load**
   - **Symptom:** Cluster average CPU 20%, kintu 3-ta replica node 99% CPU te choke korche.
   - **Root Cause:** Consistent hashing single key ke exactly `N = 3` nodes e pin kore. Ekta viral key (e.g., flash sale item) 200,000 RPS pele oi 3-ta node overwhelm hoye jay.
   - **Fix:** Hot keys er jonno **write sharding / key salting** (`key#0..9`) ba read-heavy hot keys er samne short-TTL in-memory **read-through cache** (Redis/local LRU) bosan.

5. **Pitfall 5: Merkle Tree Rebuild CPU Spike at 10x Data Size**
   - **Symptom:** Periodic anti-entropy job cholar somoy p99 read/write tail latency 3x bere jay.
   - **Root Cause:** Pura vnode er terabytes of data read kore Merkle tree recalculate korle disk I/O saturate hoy.
   - **Fix:** Merkle tree incremental bhabe SSTable compaction er somoy update korun, ebong anti-entropy bandwidth throttle kore off-peak hours e schedule korun.

### 1-Minute Cheat Sheet

- **Core Goal:** Always-writable, leaderless, horizontally scalable AP key-value store (`p99 < 10 ms`).
- **Partitioning:** Consistent hashing with **128–256 virtual nodes** per physical machine for uniform load and fast recovery.
- **Replication & Quorums:** `N` replicas per key; `W + R > N` gives overlap for fresher reads, while `N=3, W=2, R=2` is the standard balanced default.
- **Causality:** **Vector Clocks** detect concurrent writes (`CONCURRENT` siblings) without relying on synchronized wall clocks; client resolves conflicts on read.
- **Write Availability:** **Sloppy Quorum** + **Hinted Handoff** routes writes to healthy fallback nodes when a primary is down, replaying hints once it recovers.
- **Silent Drift Repair:** **Read Repair** fixes stale replicas on read path; **Merkle Trees** efficiently detect and sync divergent key ranges in the background (`O(log K)`).
- **Membership:** Decentralized **Gossip** protocol (`O(log N)` convergence) paired with **Phi Accrual** failure detection avoids false positives from GC pauses.
- **Local Engine:** **LSM-Tree** (MemTable + WAL + SSTables + Bloom filters) maximizes write throughput; deletes use **tombstones** cleaned up during compaction.
