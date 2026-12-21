---
title: "Consensus: Raft & Paxos"
description: "How distributed nodes reach agreement despite crashes and partitions using quorum math, Raft, Paxos, etcd, and ZooKeeper."
---

# Consensus: Raft & Paxos

> Jokhon ekadhik server ke network drop ar crash er moddheo ekshathe decide korte hoy "leader ke" ba "next valid state ki", tokhon 100% agreement ensure korar protocol holo Consensus — Raft, Paxos, etcd, ar ZooKeeper er core foundation.

**Prerequisites:** [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) · [Consistency Models](/track-09-distributed-systems/03-consistency-models) · [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)

## 1. Core Intuition & Problem Statement

Dhorun apnar payment ledger 3 ta database node e replicated (Node A, B, C). Network switch e glitch hoye Node A baki duitar theke isolated hoye gelo (network partition). Node A bhabche B ar C mara geche, tai shey nijeke primary declare kore write accept kortese. Onnodike Node B o nijeke primary declare kore same account theke taka debit kore dilo.

Ei disaster ke bole **split-brain** — duijon leader ekshathe conflicting write accept koray silent data corruption ar double-spend hoy. [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) e amra dekhechi CP systems partition er shomoy consistency bachate minority side er availability chere dey. Kintu cluster kivabe mathematically agree korbe je kon node valid leader ar kon write committed? Eitai **Consensus problem**.

### Real-World Analogy: Distributed Parliament

Ekta 5-member committee phone e vote dicche, kintu line majhe majhe kete jay ar member ghumiye porte pare:
1. Kono bill pass korte kompokkhe **3 jon (majority quorum)** er sign lagbe.
2. Duita alada group ekshathe 3 jon kore vote jote parbe na (`3 + 3 = 6 > 5`), tai je kono duita majority group e kompokkhe **1 jon common member** thakbei.
3. Shei common member purono decision mone rakhe, tai conflicting decision pass hote dey na.

### Consensus Chara Ki Break Kore

- **Unattended Failover:** Manual failover e 5–30 minute downtime hoy; naive auto-failover e split-brain hoy.
- **Cluster Metadata:** Kubernetes pod scheduling ba Kafka partition leadership consistent na hole puro cluster corrupt hoy.
- **Fencing & Locks:** Monotonic epoch/term chara "zombie leader" purono state diye notun data overwrite korte pare.
- **Linearizable State:** Financial ledgers ar distributed SQL e strong consistency ([Consistency Models](/track-09-distributed-systems/03-consistency-models)) guarantee kora jay na.

### Where It Shows Up in Real Systems

- **Kubernetes** cluster state store kore **etcd** e (Raft) ([Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)).
- **Apache Kafka** (3.3+) ZooKeeper soriye **KRaft** (Kafka Raft) metadata quorum chalay ([Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)).
- **CockroachDB**, **TiKV**, ar **YugabyteDB** shard-level **Multi-Raft** chalay ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).
- **Google Spanner** ar **Chubby** Multi-Paxos use kore; **Apache ZooKeeper** ZAB use kore.

## 2. Architecture & Visual Diagram

<RaftElectionSimulator />

Consensus algorithms directly raw database rows sync kore na; tara **Replicated State Machine (RSM)** model follow kore. Protiti node same initial state theke shuru kore exact same sequence of deterministic commands (append-only Write-Ahead Log) apply korle tader final state guaranteed identical hoy.

```mermaid
flowchart LR
    Client["Client Application"] -->|"1. Write (SET x=42)"| Leader["Node 1: Leader (Term 5)"]

    subgraph RaftCluster["3-Node Raft Group (Quorum = 2)"]
        Leader -->|"2. AppendEntries (idx=10, term=5)"| F1["Node 2: Follower (Term 5)"]
        Leader -->|"2. AppendEntries (idx=10, term=5)"| F2["Node 3: Follower (Term 5)"]
        F1 -->|"3. Ack (matchIdx=10)"| Leader
        F2 -.->|"Slow / Delayed"| Leader
    end

    Leader -->|"4. Majority (2/3) -> Commit & Apply"| SM1["State Machine (WAL + KV)"]
    F1 -->|"5. Next Heartbeat -> Apply idx=10"| SM2["State Machine (WAL + KV)"]
    Leader -->|"6. OK (Linearizable)"| Client
```

### Architecture Walkthrough

1. **Leader Routing:** Shob write Leader e jay. Follower write pele reject kore Leader address redirect kore (ba forward kore).
2. **WAL Append & Fan-out:** Leader entry ta nijer persistent Write-Ahead Log (WAL) e `fsync` kore parallel e shob Follower ke `AppendEntries` RPC pathay.
3. **Quorum Commit:** 3-node cluster e quorum 2. Leader (1) + Node 2 er ack (1) peyei majority (`2/3`) complete hoy — slow Node 3 write ke block kore na.
4. **Apply & Respond:** Leader entry `committed` mark kore local state machine e apply kore client ke `OK` dey. Next heartbeat e `leaderCommit` peye Followers o apply kore.

## 3. Deep Dive & Working Mechanism

### 3.1 The Consensus Problem & FLP Impossibility

Crash-fault tolerant (CFT) consensus protocol 4 ta property satisfy kore (nodes crash korte pare, kintu maliciously lie kore na; malicious nodes er jonno PBFT/HotStuff lage jekhane quorum `3f + 1`):
1. **Termination (Liveness):** Protiti healthy node eventually ekta value decide korbe.
2. **Agreement (Safety):** Duita healthy node kokhono different value decide korbe na.
3. **Validity (Safety):** Decided value oboshshoi kono node propose korechilo.
4. **Integrity (Safety):** Ekbar decision nile node sheta change korbe na.

**FLP Impossibility Theorem (1985):** Fischer, Lynch, ar Paterson prove koren je **asynchronous network e (unbounded message delay) jodi matro 1 ta node o unannounced crash korte pare, kono deterministic protocol ekshathe Safety ar Liveness guarantee korte parbe na** — karon crashed node ar slow network er moddhe difference bojha impossible.

**Raft ar Paxos er Solution:** Tara **Safety kokhono compromise kore na** (arbitrary delay ba partition eo zero split-brain). Liveness er jonno **partial synchrony** (network most of the time bounded time e packet deliver kore) ar **randomization** (randomized election timeouts/backoff) use kore, jate deterministic livelock bhenge finite time e decision hoy.

---

### 3.2 Quorum Math: Why Cluster Sizes Are Odd

`N` ta voting node thakle majority quorum `Q` ar tolerable failures `f`:

```text
Quorum Size (Q)            = floor(N / 2) + 1
Fault Tolerance (f)        = N - Q = floor((N - 1) / 2)
Minimum Nodes for f faults = 2f + 1
```

Je kono duita quorum `Q1` ar `Q2` er sum `Q1 + Q2 > N`, tai pigeonhole principle onujayi kompokkhe 1 ta node overlap korbei.

| Nodes (`N`) | Quorum (`Q`) | Max Failures (`f`) | Production Guidance |
| :---: | :---: | :---: | :--- |
| **3** | 2 | 1 | Standard production default (1 remote RTT) |
| **4** | 3 | 1 | **Anti-pattern:** same `f=1` as 3, kintu higher failure surface ar write cost |
| **5** | 3 | 2 | Critical prod default (1 planned maintenance + 1 sudden crash safe) |
| **6** | 4 | 2 | **Anti-pattern:** strictly worse than 5 |
| **7** | 4 | 3 | Ultra-critical / multi-region only; `N > 7` degrades write p99 |

Read throughput scale korte voting member na bariye **non-voting Learner** node add korte hoy.

---

### 3.3 Raft: Leader Election, Log Replication & Safety

Diego Ongaro ar John Ousterhout (2014) Raft design koren Paxos er complexity komate. Somoy monotonically increasing **Term** (logical epoch — [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)) e bhag kora thake, ar protiti node **Follower**, **Candidate**, ba **Leader** state e thake.

#### Leader Election
1. **Heartbeat vs Election Timeout:** Leader protiti `50ms`–`100ms` e empty `AppendEntries` heartbeat pathay. Follower er `electionTimeout` random range e thake (typically `150ms`–`300ms`, always `>= 5x` RTT).
2. **RequestVote:** Timeout expire hole Follower `currentTerm++` kore Candidate hoy, nijeke vote (`votedFor = self`) disk e persist kore, ar peers ke `RequestVote(term, candidateId, lastLogIndex, lastLogTerm)` pathay.
3. **One Vote Per Term:** Follower ekta term e shorbochcho 1 jon Candidate ke vote dey jodi `args.term >= currentTerm` ar Candidate er log **at least as up-to-date** hoy.
4. **Split Vote & Pre-Vote:** Vote bhag hoye gele randomized timeout er karone ekjon age next term e giye jite jay. Production Raft (etcd, HashiCorp) **Pre-Vote** use kore: partitioned node `term` baranor age `PreVote` pathiye check kore majority leader harieche kina — jate heal howa purono node high term niye healthy leader ke step-down na koray.

#### Log Replication & Snapshots

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader (Term 5)
    participant F1 as Follower 1
    participant F2 as Follower 2

    C->>L: Write(SET balance=500)
    Note over L: Append idx=11, term=5 to WAL (fsync)
    par Replicate entries
        L->>F1: AppendEntries(prevIdx=10, prevTerm=5, entries=[11], commit=10)
        L->>F2: AppendEntries(prevIdx=10, prevTerm=5, entries=[11], commit=10)
    end
    F1-->>L: Success(matchIdx=11)
    Note over L: Quorum 2/3 -> commitIndex=11, apply to SM
    L-->>C: OK
    F2-->>L: Reject(conflictTerm=4, conflictIdx=9)
    L->>F2: AppendEntries(prevIdx=8, prevTerm=4, entries=[9,10,11], commit=11)
    F2-->>L: Success(matchIdx=11)
```

1. **Log Matching Property:** Leader protiti Follower er `nextIndex[]` ar `matchIndex[]` track kore. `AppendEntries` e thik ager entry er `(prevLogIndex, prevLogTerm)` pathay. Match na korle Follower `Reject` kore (conflict hint shoho), Leader `nextIndex` komiye conflicting uncommitted entries overwrite kore.
2. **Snapshots (`InstallSnapshot`):** WAL unbounded grow thekate periodic snapshot (jemonti protiti 10,000 entries por) disk e save kore purono log compact kora hoy. Onek pichone pora follower ke Leader `InstallSnapshot` RPC diye full state stream kore.

#### Safety Rules & Linearizable Reads
- **Election Restriction:** Candidate er log Follower er cheye up-to-date hote hobe (`cand.lastLogTerm > local.lastLogTerm`, OR terms equal and `cand.lastLogIndex >= local.lastLogIndex`). Quorum overlap er karone notun Leader e shob committed entries thaka guaranteed.
- **Current-Term Commit Rule (Raft Figure 8 Trap):** Leader kokhono ager term er entry shudhu replica count kore directly commit kore na (future higher-term leader sheta overwrite korte pare). Leader shudhu nijer **current term** er entry majority te commit kore — jeta Log Matching diye ager shob entry indirectly commit kore dey. Tai notun Leader elect hoyei ekta empty **no-op entry** current term e commit kore.
- **ReadIndex vs LeaseRead:** Partitioned zombie leader local memory theke serve korle stale read hoy. **ReadIndex** (etcd default) 1 round heartbeat diye majority leadership confirm kore disk write charai linearizable read dey. **LeaseRead** local clock window e 0-RTT read dey, kintu VM pause/GC/clock jump e stale read risk thake.

---

### 3.4 Membership Changes (Cluster Reconfiguration)

Running cluster e voting nodes change korar shomoy direct `C_old` (3 nodes) theke `C_new` (5 nodes) e swap korle split-brain hoy: 2 ta node `C_old` (quorum 2) e thakbe ar 3 ta node `C_new` (quorum 3) e — **same term e duita disjoint majority!**

Duita safe solution:
1. **Joint Consensus (`C_old,new`):** Leader prothom transitional entry `C_old,new` commit kore, jekhane decision nite `majority(C_old) AND majority(C_new)` duitai lage. Tarpor `C_new` commit kore.
2. **Single-Server Change + Learner (Production Standard):** Ekshathe **shudhu 1 ta node add ba remove** korle `C_old` ar `C_new` er majority always overlap kore (`3 -> 4` e `2 + 3 > 4`). Notun empty node ke age **non-voting Learner** hishebe add kore snapshot sync complete howar por voting member e promote kora hoy jate quorum availability drop na kore.

---

### 3.5 Paxos Overview: Basic Paxos & Multi-Paxos

Leslie Lamport er **Paxos** (1989) single immutable value decide korar protocol (Basic / Single-Decree Paxos). 3 ta role: **Proposer**, **Acceptor** (quorum memory), ar **Learner**.

#### Basic Paxos (2 Phases, 2 RTTs)
Protiti proposal er globally unique increasing ballot number `n` thake (`(round, nodeId)`):
1. **Phase 1a (`Prepare(n)`):** Proposer majority Acceptors ke `Prepare(n)` pathay.
2. **Phase 1b (`Promise`):** `n > minProposalSeen` hole Acceptor `minProposalSeen = n` save kore promise kore `n` er choto proposal ar accept korbe na, ar tar highest `(acceptedBallot, acceptedValue)` return kore.
3. **Phase 2a (`Accept(n, v)`):** Majority Promises er moddhe kono previously accepted value thakle Proposer **oboshshoi** highest `acceptedBallot` er value adopt korbe (safety invariant); nahole nijer value `v` pathay.
4. **Phase 2b (`Accepted`):** `n >= minProposalSeen` hole Acceptor persist kore `Accepted` return kore. Majority `Accepted` = permanently chosen.

**Basic Paxos Problem:** Protiti write 2 RTTs ney ar duita Proposer palapali higher `n` pathiye **livelock (dueling proposers)** korte pare.

#### Multi-Paxos vs Raft
**Multi-Paxos** stable Leader elect kore ekbar Phase 1 chalay, tarpor protiti log slot e shudhu Phase 2 (`Accept`) chalay — steady-state **1 RTT**, Raft er soman. Difference: Multi-Paxos out-of-order log commits (holes) allow kore ar election e up-to-date log mandatory noy (leader pore missing slots repair kore). Raft strict contiguous log ar Election Restriction diye protocol ta significantly simpler koreche.

---

### 3.6 etcd and ZooKeeper as Consensus Services

Scratch theke consensus lekha high-risk; production e amra battle-tested services use kori:

- **etcd (Go, Raft + MVCC):**
  - Storage: **bbolt** (copy-on-write B+tree) with MVCC; protiti write global 64-bit `revision` baray.
  - Primitives: Atomic **Transactions (`Txn`)** for CAS, server-side **Leases** (TTL keys for locks/discovery — [Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)), ar revision-backed **gRPC Watches** (no missed events).
  - Limits: Default quota `2 GB` (max `8 GB`), max request `1.5 MB`, ~`5k–15k writes/sec` on NVMe SSD (`fsync` p99 `< 10ms`).
- **Apache ZooKeeper (JVM, ZAB + ZNodes):**
  - Protocol: **ZAB (ZooKeeper Atomic Broadcast)** — primary-backup consensus with 64-bit `zxid` (`32-bit epoch` + `32-bit counter`), strict FIFO + total order.
  - Model: In-memory hierarchical **znode** tree (max 1MB/znode) with **persistent**, **ephemeral** (session-bound), ar **sequential** znodes.
  - Reads: By default local Follower memory theke serve hoy (100k+ reads/sec, kintu slightly stale sequential consistency; linearizable read er jonno `sync()` call korte hoy).
  - Ecosystem Shift: JVM GC pauses ar operational overhead er karone Kafka **KRaft** e ar ClickHouse **ClickHouse Keeper** (C++ Raft) e migrate koreche.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Raft `RequestVote` Handler with Election Restriction (Go 1.22+)

Core Raft voting safety: stale term rejection, higher-term step-down, log up-to-date check, ar vote response pathanor age durable disk persistence.

```go
package raft

import (
	"context"
	"fmt"
	"sync"
)

type Role uint8

const (
	RoleFollower Role = iota
	RoleCandidate
	RoleLeader
	NoVote = ""
)

type LogEntry struct {
	Term, Index uint64
	Command     []byte
}

type RequestVoteArgs struct {
	Term, LastLogIndex, LastLogTerm uint64
	CandidateID                     string
}

type RequestVoteReply struct {
	Term        uint64
	VoteGranted bool
}

// Persister durably flushes Raft hard state (currentTerm, votedFor) with fsync.
type Persister interface {
	SaveHardState(term uint64, votedFor string) error
}

type Node struct {
	mu          sync.Mutex
	role        Role
	currentTerm uint64
	votedFor    string
	log         []LogEntry // 1-indexed via dummy entry at index 0
	persister   Persister
	resetTimer  func()
}

// HandleRequestVote enforces Raft Section 5.2 and 5.4.1 (Election Restriction).
func (n *Node) HandleRequestVote(ctx context.Context, args RequestVoteArgs) (RequestVoteReply, error) {
	if err := ctx.Err(); err != nil {
		return RequestVoteReply{}, err
	}

	n.mu.Lock()
	defer n.mu.Unlock()

	reply := RequestVoteReply{Term: n.currentTerm, VoteGranted: false}
	if args.Term < n.currentTerm {
		return reply, nil // Reject stale term immediately
	}

	// Higher term always forces step-down to Follower before evaluating vote.
	if args.Term > n.currentTerm {
		if err := n.persister.SaveHardState(args.Term, NoVote); err != nil {
			return reply, fmt.Errorf("persist step-down term %d: %w", args.Term, err)
		}
		n.currentTerm, n.votedFor, n.role = args.Term, NoVote, RoleFollower
		reply.Term = n.currentTerm
	}

	// Allow at most one vote per term (idempotent on network retries for same candidate).
	canVote := n.votedFor == NoVote || n.votedFor == args.CandidateID
	if !canVote || !n.isCandidateLogUpToDateLocked(args.LastLogTerm, args.LastLogIndex) {
		return reply, nil
	}

	// Persist vote BEFORE replying so a crash-restart cannot double-vote in this term.
	if err := n.persister.SaveHardState(n.currentTerm, args.CandidateID); err != nil {
		return reply, fmt.Errorf("persist vote for %s: %w", args.CandidateID, err)
	}
	n.votedFor = args.CandidateID
	n.resetTimer()
	reply.VoteGranted = true
	return reply, nil
}

func (n *Node) isCandidateLogUpToDateLocked(candTerm, candIdx uint64) bool {
	last := n.log[len(n.log)-1]
	if candTerm != last.Term {
		return candTerm > last.Term
	}
	return candIdx >= last.Index
}
```

**Banglish Explanation:** `SaveHardState` (`fsync`) oboshshoi reply pathanor **age** korte hoy — nahole crash-restart hoye same term e second candidate ke vote diye split-brain hote pare. Ar `n.votedFor == args.CandidateID` check retry packet ke idempotently handle kore.

---

### Example 2: `etcd` v3 Atomic Leader Claim with Lease & Fencing Revision (Go 1.22+)

Production e worker leadership claim korar jonno `etcd` er atomic Compare-And-Swap (`Txn`), TTL `Lease`, ar monotonic `Revision` fencing token use kora hoy.

```go
package coordination

import (
	"context"
	"errors"
	"fmt"
	"time"

	clientv3 "go.etcd.io/etcd/client/v3"
)

const (
	opTimeout       = 3 * time.Second
	leaseTTLSeconds = 10
)

var ErrAlreadyClaimed = errors.New("leader key already held by another node")

type LeaderClaim struct {
	LeaseID      clientv3.LeaseID
	FencingToken int64 // Strictly monotonic etcd revision across elections
	Release      func()
}

// TryClaimLeadership atomically creates key if absent, bound to a keep-alive lease.
func TryClaimLeadership(ctx context.Context, cli *clientv3.Client, key, nodeID string) (*LeaderClaim, error) {
	opCtx, cancelOp := context.WithTimeout(ctx, opTimeout)
	defer cancelOp()

	lease, err := cli.Grant(opCtx, leaseTTLSeconds)
	if err != nil {
		return nil, fmt.Errorf("grant etcd lease: %w", err)
	}

	// CAS succeeds ONLY if CreateRevision == 0 (key does not exist in Raft state).
	txn, err := cli.Txn(opCtx).
		If(clientv3.Compare(clientv3.CreateRevision(key), "=", 0)).
		Then(clientv3.OpPut(key, nodeID, clientv3.WithLease(lease.ID))).
		Else(clientv3.OpGet(key)).
		Commit()
	if err != nil {
		_, _ = cli.Revoke(context.Background(), lease.ID)
		return nil, fmt.Errorf("commit leader txn: %w", err)
	}
	if !txn.Succeeded {
		_, _ = cli.Revoke(context.Background(), lease.ID)
		return nil, ErrAlreadyClaimed
	}

	kaCtx, cancelKA := context.WithCancel(ctx)
	kaCh, err := cli.KeepAlive(kaCtx, lease.ID)
	if err != nil {
		cancelKA()
		_, _ = cli.Revoke(context.Background(), lease.ID)
		return nil, fmt.Errorf("start keepalive: %w", err)
	}
	go func() {
		for range kaCh {
			// Drain heartbeat acks; channel closes when lease expires or quorum drops.
		}
		cancelKA()
	}()

	return &LeaderClaim{
		LeaseID:      lease.ID,
		FencingToken: txn.Header.Revision,
		Release: func() {
			cancelKA()
			rCtx, c := context.WithTimeout(context.Background(), opTimeout)
			defer c()
			_, _ = cli.Revoke(rCtx, lease.ID)
		},
	}, nil
}
```

**Banglish Explanation:** `CreateRevision(key) == 0` Raft log e linearly evaluate hoy, tai 100 ta worker concurrent call korleo exact 1 ta jite. Returned `FencingToken` (`txn.Header.Revision`) downstream storage layer e pathale deposed zombie leader er stale write safely reject kora jay.

---

### Example 3: Production 3-Node `etcd` Configuration (`etcd.conf.yml`)

```yaml
# Production etcd v3.5+ node configuration (3-node intra-region cluster)
name: "etcd-node-1"
data-dir: "/var/lib/etcd"
# Dedicated low-latency NVMe mount for WAL prevents fsync stalls during compaction
wal-dir: "/var/lib/etcd-wal"

listen-peer-urls: "https://10.0.1.11:2380"
listen-client-urls: "https://10.0.1.11:2379"
initial-advertise-peer-urls: "https://10.0.1.11:2380"
advertise-client-urls: "https://10.0.1.11:2379"

initial-cluster-token: "prod-control-plane-01"
initial-cluster: "etcd-node-1=https://10.0.1.11:2380,etcd-node-2=https://10.0.1.12:2380,etcd-node-3=https://10.0.1.13:2380"
initial-cluster-state: "new"

# Timing tuned for cross-AZ jitter (election-timeout = 10x heartbeat-interval)
heartbeat-interval: 100
election-timeout: 1000
pre-vote: true

# Prevent MVCC NOSPACE lockouts via hourly compaction and 8 GiB backend cap
auto-compaction-mode: "periodic"
auto-compaction-retention: "1h"
quota-backend-bytes: 8589934592
snapshot-count: 10000

client-transport-security:
  cert-file: "/etc/etcd/pki/server.crt"
  key-file: "/etc/etcd/pki/server.key"
  client-cert-auth: true
  trusted-ca-file: "/etc/etcd/pki/ca.crt"

peer-transport-security:
  cert-file: "/etc/etcd/pki/peer.crt"
  key-file: "/etc/etcd/pki/peer.key"
  client-cert-auth: true
  trusted-ca-file: "/etc/etcd/pki/ca.crt"
```

**Banglish Explanation:** `wal-dir` separate NVMe te rakhle compaction I/O Raft `fsync` block kore na; `auto-compaction-retention` na dile MVCC history `2 GB` default quota hit kore cluster read-only lock kore fele; ar `pre-vote: true` network flap er pore unnecessary leader churn bondho kore.

## 5. System Designer's Trade-offs

| Dimension | Raft (`etcd`, KRaft, CockroachDB) | Multi-Paxos (Spanner, Chubby) | ZAB (Apache ZooKeeper) | Leaderless Quorums / Gossip (Cassandra) |
| :--- | :--- | :--- | :--- | :--- |
| **Consistency** | Linearizable (CP) | Linearizable (CP) | Sequential reads default; linearizable via `sync()` (CP) | Tunable / Eventual (AP) |
| **Steady-State Write RTT** | 1 RTT (Leader -> Majority) | 1 RTT (Leader -> Majority) | 1 RTT (Leader -> Majority) | 1 RTT (Coordinator -> W replicas) |
| **Log Ordering** | Strict contiguous log | Out-of-order commits allowed | Strict FIFO + total order (`zxid`) | No global log (version vectors / LWW) |
| **Partition Behavior** | Minority side rejects writes | Minority side rejects writes | Minority side rejects writes | Both sides accept writes (divergent) |
| **Write Scaling** | Single leader per group (shard via Multi-Raft) | Single leader per group (shard) | Single leader per ensemble | Scales linearly with nodes |
| **Primary Sweet Spot** | Control planes, metadata, distributed SQL shards | Geo-distributed DBs, lock services | Legacy Hadoop/HBase coordination | High-throughput user data, telemetry |

### When to Use Consensus
- **Control Plane & Metadata:** Shard placement, partition leadership, service configuration (Kubernetes, Kafka KRaft).
- **Strong Coordination:** Leader election, distributed leases, fencing tokens.
- **Strict Core Ledgers:** Financial accounts, inventory counters, ID range allocation where split-brain business-fatal.

### When NOT to Use Consensus
- **Bulk Application Data:** `etcd` ba ZooKeeper ke general-purpose DB ba message queue banano anti-pattern (`2–8 GB` cap, single-leader bottleneck).
- **Cross-Continent Low-Latency Writes:** Global WAN quorum mane protiti write e `80–150ms+` RTT.
- **Offline-First Apps:** Partition er moddheo local write cholte hole [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts) use korun.

### Pros
- **Proven Safety:** Crash, packet loss, ar partition er moddheo zero split-brain ar zero lost committed writes.
- **Fast Automatic Failover:** `150ms–2s` e unattended leader failover.
- **Linearizable Primitive:** Strongest consistency guarantee for locks, transactions, ar distributed SQL.

### Cons
- **Single-Leader Bottleneck:** Ekta group er throughput 1 ta leader er CPU ar WAL `fsync` e bounded; scale korte Multi-Raft sharding lage.
- **Hard Quorum Dependency:** 3-node e 2 ta (ba 5-node e 3 ta) down hole full cluster halt hoy.
- **Jitter Sensitivity:** Disk `fsync` spike ba GC pause holei false election cascade shuru hoy.

### Alternatives
- **Leaderless Quorums + Gossip:** High write availability ar linear scaling er jonno ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)).
- **CRDTs:** Coordination-free concurrent merges ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).
- **Managed Primary-Replica Semi-Sync DB:** Typical web apps e full consensus engine manage na kore managed RDS/Cloud SQL failover ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Sagas:** Cross-microservice business workflows e consensus/2PC er bodole compensating transactions ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Slow Disk `fsync` Causing Election Storms

- **Symptom:** CPU 15% e ache, kintu protiti 30–60s e leader flip hocche, write latency `5s+`, logs e `failed to send out heartbeat on time`.
- **Root Cause:** Raft protiti append ar vote e synchronous `fsync` kore. Shared EBS volume (exhausted burst credits) ba same disk e compaction cholle `fsync` p99 `10ms` theke `500ms+` e jump kore, follower timeout fire hoy.
- **Fix:** WAL ke dedicated NVMe SSD (ba provisioned IOPS `>= 3000`) e isolate korun; `wal_fsync_duration_seconds` p99 `< 10ms` alert set korun.

### Pitfall 2: Even-Sized Clusters or 2-AZ Deployment

- **Symptom:** Ekta single AZ down hotei puro 4-node `etcd` cluster freeze hoye gelo, jodio onno AZ te 2 ta node healthy.
- **Root Cause:** 4 nodes across 2 AZs (`2 + 2`) e quorum `3`. Ekta AZ gele remaining 2 node quorum banate pare na. Same fault `2 + 1` (3 nodes across 2 AZs) e hoy 2-node AZ down hole.
- **Fix:** Always deploy **odd voting nodes (3 or 5)** across **3+ independent AZs** (`1+1+1` ba `2+2+1`).

### Pitfall 3: `etcd` MVCC Quota Lockout (`mvcc: database space exceeded`)

- **Symptom:** Shob writes `mvcc: database space exceeded` error e fail kortese; cluster read-only `NOSPACE` alarm e locked.
- **Root Cause:** MVCC revision history auto-compact na howay bbolt file default `2 GB` quota cross koreche. Shudhu `compact` disk free kore na — `defrag` o lage.
- **Fix:** `auto-compaction-retention` enable korun, quota `4–8 GiB` set korun, ar rolling `etcdctl defrag` (leader last) chalun. Recovery: `compact` -> `defrag` -> `alarm disarm`.

### Pitfall 4: Stale Reads from Zombie Leader or Blind `LeaseRead`

- **Symptom:** Client write `200 OK` pawar 50ms porer read purono value return korlo.
- **Root Cause:** Partitioned zombie leader quorum check chara local memory serve koreche, othoba `LeaseRead` er shomoy VM pause/GC/clock jump hoyeche, othoba ZooKeeper client `sync()` chara lagging follower theke poreche.
- **Fix:** Linearizable read er jonno `ReadIndex` (heartbeat quorum check) use korun, ZooKeeper e critical read er age `sync()` call korun, ar storage layer e Raft `revision`/`term` **fencing token** verify korun.

### Pitfall 5: Bulk-Adding Multiple Empty Nodes Simultaneously

- **Symptom:** 3-node cluster ke 5-node korte ekshathe 2 ta empty node add koray 5 second e cluster total outage e gelo.
- **Root Cause:** Quorum 2 theke 3 hoye geche jokhon notun 2 ta node ekhono snapshot sync korche; purono 3 tar 1 ta restart nilei healthy node `< 3` hoye cluster halt hoy.
- **Fix:** Always membership **1 node at a time** change korun (`3 -> 4 -> 5`), ar notun node ke age **Learner** (non-voting) hishebe sync koriye promote korun.

---

### 1-Minute Cheat Sheet

- **Consensus Goal:** Crashes ar network partitions er moddheo distributed nodes ekta single sequence of values e 100% agree korbe (zero split-brain).
- **FLP Impossibility:** Async network + 1 crash = deterministic Safety + Liveness impossible. Raft/Paxos **Safety** strict rakhe, **Liveness** pay partial synchrony + randomized timeouts diye.
- **Quorum Math:** `Q = floor(N/2) + 1`, `f = floor((N-1)/2)`. Always odd voting nodes (**3** -> `f=1`, **5** -> `f=2`); never 2 or 4.
- **Raft Mechanics:** `Follower -> Candidate -> Leader` with monotonic **Terms**. Steady-state write = **1 RTT** (Leader WAL `fsync` + parallel `AppendEntries` to majority).
- **Raft Safety Invariants:** Election Restriction (up-to-date log wins), commit current-term entry (no-op on election) before committing prior-term entries, ar **Pre-Vote** to stop rejoining-node disruption.
- **Safe Membership Changes:** **Single-Server changes** (1 node at a time) + **Learner** pre-sync, ba **Joint Consensus** (`C_old,new`).
- **Paxos vs Raft:** Basic Paxos = 2 RTTs (`Prepare/Promise` + `Accept/Accepted`); Multi-Paxos stable leader diye 1 RTT kore, kintu out-of-order log holes allow kore.
- **etcd vs ZooKeeper:** `etcd` (Go, Raft, MVCC KV, Leases, gRPC Watches, `<= 8 GB`) cloud-native standard; ZooKeeper (JVM, ZAB, znodes, local stale reads default) mostly legacy.
- **Linearizable Reads:** Prefer `ReadIndex` (1 RTT heartbeat, no `fsync`) over clock-sensitive `LeaseRead`.
- **Ops Golden Rules:** Dedicated NVMe WAL (`fsync` p99 `< 10ms`), 3+ AZs, auto-compaction enabled, ar consensus store ke kokhono bulk app database banaben na.
