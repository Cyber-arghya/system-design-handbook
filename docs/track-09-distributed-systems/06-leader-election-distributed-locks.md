---
title: "Leader Election, Leases & Distributed Locks"
description: "Lease-based leadership, fencing tokens, etcd/ZooKeeper/Postgres locks, the Redlock debate, split-brain scenarios, and lock-free alternatives."
---

# Leader Election, Leases & Distributed Locks

> Distributed system e jokhon ekshathe 50 ta node chole, tokhon ki bhabe nishchit korben je ekta critical kaj thik ekjon leader-i korche — duijon na? Ei module e amra lease-based leader election, fencing tokens, etcd/ZooKeeper/Postgres locks, Redlock debate, split-brain prevention, ar lock-free alternatives deep dive korbo.

**Prerequisites:** [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) · [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)

## 1. Core Intuition & Problem Statement

Dhorun apnar ekta billing service ache jekhane 3 ta pod Kubernetes e run korche high availability er jonno. Protidin rat 12 tay ekta scheduled job choler kotha je sob active customer er card charge korbe. Jodi 3 ta pod-i ekshathe cron job ta fire kore, tahole prottek customer 3 bar charge hoye jabe! Ar jodi apni shudhu 1 ta pod chalan, tahole shei pod crash korle puro billing system bondho hoye jabe.

Ei problem ta solve korar jonno amader duita jinish dorkar:
1. **Leader Election:** Multiple replica er moddhe thik ekjon node ke active **leader** hishebe select kora, ar baki node gulo **standby follower** hoye thaka. Leader mara gele standby der moddhe theke arekjon notun leader hobe.
2. **Distributed Lock (Mutex):** Multiple independent worker jokhon ekta shared resource (jemon ekta specific customer account, ekta S3 object, ba ekta inventory row) modify korte chay, tokhon shudhu ekjon worker ke temporarily exclusive access dewa.

### Simple Analogy: Conference Room Talking Stick + Timer

Ekta boro meeting room er kotha bhabun jekhane 20 jon manush ekshathe whiteboard e likhte chaiche. Sobai ekshathe likhle board e shudhu garbage thakbe. Tai room e ekta **talking stick** rakha holo — jar hate stick ache, shudhu shei likhte parbe. Kintu jodi shei manush ta stick hate niye room theke ber hoye jay ba behush hoye pore (node crash), tahole ki puro meeting chirokal theme thakbe?

Na! Tai stick er shathe ekta **10-minute timer (Lease)** lagano holo. Manush take prottek 3 minute e bolte hobe, "Ami ekhono achi, amar timer reset koro" (**heartbeat / renewal**). Jodi 10 minute er moddhe she renew na kore, room coordinator stick ta arekjon ke diye debe.

Kintu ekhane ekta bhoyonkor twist ache! Dhorun prothom manush ta behush hoyni — she shudhu 12 minute dhore phone e busy chilo (network delay ba JVM Stop-The-World Garbage Collection pause). Coordinator bhablo she mara geche, tai stick ta 2nd manush ke diye dilo. Ekhon 1st manush ta phone rekhe abar whiteboard e likhte chole elo — she janei na je tar lease expire hoye geche! Eke bole **Zombie Leader** ba **Split-Brain**.

### What Breaks Without Proper Coordination

Bina proper leader election, lease management, ar fencing mechanism e production e ki ki bhenge pore:
- **Double execution & data corruption:** Billing job duibar charge kore, ba duita storage primary ek-i disk block e conflicting write kore file corrupt kore dey.
- **Deadlocked locks after crashes:** Simple flag-based lock (`is_locked = true`) jodi TTL chara rakhen, tahole holder process OOM-kill hole lock ar kokhonoi release hoy na.
- **Silent split-brain writes:** Shudhu TTL-based lock dileo network stall ba 15-second GC pause er por purono lock holder awoken hoye notun holder er valid data overwrite kore dey.

Real-world systems e ei pattern gulo protidin use hoy: Kubernetes controller-manager (`kube-controller-manager` uses Lease objects in etcd), Apache Kafka controller election (KRaft / ZooKeeper), Patroni PostgreSQL failover, ar distributed cron schedulers (jemon [Background Jobs & Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling) e dekha jay).

## 2. Architecture & Visual Diagram

Distributed lock ar leader election e sobcheye boro bhul holo lock service ke **isolated** bhabha. Asol safety tokhoni ashe jokhon **Lock Service (Consensus Store)** ebong **Target Storage Service** ekshathe **Fencing Token** use kore kaj kore.

Nicher sequence diagram e dekhun ki bhabe ekta 15-second GC pause er por purono leader (Client A) zombie hoye write korte chaile **Fencing Token** tar write ta reject kore storage ke bachiye dey:

```mermaid
sequenceDiagram
    participant ClientA as "Client A (Old Leader)"
    participant LockSvc as "Lock Service (etcd Raft)"
    participant ClientB as "Client B (New Leader)"
    participant Storage as "Storage Service (Postgres)"

    ClientA->>LockSvc: Acquire lock (TTL 10s)
    LockSvc-->>ClientA: Granted (Fencing Token 33)
    Note over ClientA: STW GC Pause for 15s
    Note over LockSvc: Lease expires at t=10s
    ClientB->>LockSvc: Acquire lock (TTL 10s)
    LockSvc-->>ClientB: Granted (Fencing Token 34)
    ClientB->>Storage: Write payload (Token 34)
    Storage-->>ClientB: OK (Stored max_token = 34)
    Note over ClientA: Client A wakes up unaware of expiry
    ClientA->>Storage: Write stale payload (Token 33)
    Storage-->>ClientA: REJECTED (33 < 34)
```

Diagram er walkthrough ta khub important:
1. **Client A** etcd theke 10-second lease shoho lock pay ebong sathe strictly increasing monotonic number **Token 33** pay (etcd er khetre eta key er `CreateRevision`).
2. Write pathanor thik age Client A er runtime e ekta **15-second Stop-The-World GC pause** (ba kernel swap stall, ba asymmetric network drop) hoy.
3. 10 second par hoye jawar por Lock Service dekhe Client A heartbeat pathayni, tai lease expire kore dey.
4. **Client B** lock acquire kore ebong notun, boro **Token 34** pay. Client B tar data Storage e write kore; Storage record kore rakhe je ei resource er latest valid token holo `34`.
5. 15 second por Client A ghum theke uthe tar purono **Token 33** niye stale write pathay. Storage compare kore dekhe `33 < 34` — sathe sathe write ta reject kore dey!

Ebar dekhun ekta cluster e **Lease-Based Leader Election** er state lifecycle ki bhabe chole:

```mermaid
stateDiagram-v2
    [*] --> Follower
    Follower --> Candidate: "Lease expired or missing"
    Candidate --> Leader: "Atomic CAS wins lease (Token N)"
    Candidate --> Follower: "Another node won lease"
    Leader --> Leader: "Heartbeat renew before TTL/3"
    Leader --> Follower: "Renewal failed or lease expired"
    Leader --> FencedOut: "Storage rejects Token N (< N+1)"
    FencedOut --> Follower: "Step down and drop state"
```

Ei state machine e lokkho korun: ekjon Leader ke shudhu lease acquire korlei hoy na, take continuously TTL er `1/3` interval e (jemon 10s TTL hole prottek 3s e) heartbeat diye lease extend korte hoy. Ar jodi heartbeat fail hoy ba network partition hoy, leader er local watchdog sathe sathe step down kore `Follower` state e fire jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Efficiency vs. Correctness: Duita Alada Goal

Distributed lock design korar age apnake Martin Kleppmann er ei fundamental distinction ta bujhte hobe — apni lock ta **Efficiency** er jonno nischen naki **Correctness** er jonno?

- **Efficiency:** Lock er kaj holo duplicate kaj komano jate CPU ba money save hoy (jemon ek-i email duibar na pathano ba ek-i ML report duibar compute na kora). Majhe majhe 0.01% khetre jodi lock fail kore ar duijon worker ek-i kaj kore fele, tahole ektu extra cost hobe kintu data corrupt hobe na. Ekhane lightweight Redis lock chole jete pare.
- **Correctness:** Lock fail korle serious data corruption, double-charging, ba financial loss hobe (jemon duita storage node ek-i database block modify korche, ba ekta inventory item -1 hoye jacche). Ekhane simple TTL lock **kokhonoi jothesto na** — apnar consensus-backed lock + storage-enforced **fencing token** lagbei.

### 3.2 Lease-Based Leadership Internals

Ekta **Lease** holo ekta time-bounded contract jekhane consensus cluster (jemon Raft-based etcd) ekta client ke specific duration (`TTL`, jemon 10 seconds) er jonno ownership guarantee kore.

Step-by-step ki bhabe kaj kore:
1. **Lease Grant:** Client consensus cluster ke bole, "Amake ekta 10s TTL er Lease ID dao." Cluster Raft quorum (e.g., 3 out of 5 nodes) e lease creation commit kore ebong ekta unique `LeaseID` return kore.
2. **Atomic Key Attachment (CAS):** Client ekta compare-and-swap transaction chalay: *"Jodi `/election/billing-leader` key ta exist na kore (`CreateRevision == 0`), tahole amar `node-id` value set koro ebong amar `LeaseID` er shathe attach koro."*
3. **Quorum Consensus:** Jodi 5 ta node ekshathe campaign kore, Raft log linearization guarantee kore je shudhu **ekjon-er** transaction succeed korbe. Baki 4 jon `Watch` API diye key delete howar jonno wait korbe (polling korbe na).
4. **Keep-Alive Heartbeats:** Winner node background goroutine/thread chalay je prottek `TTL / 3` (e.g., 3.3s) por por cluster e keep-alive RPC pathay. Leader node crash korle heartbeats bondho hoye jay; 10s por cluster automatically Lease revoke kore, attached key delete hoy, ar watcher der notification pathiye notun election shuru kore.

**Lease Duration Tuning Math:**
- Khub choto TTL (jemon 1 second): Ekta choto 800ms GC pause ba network jitter ei false failover ghotiye cluster e constant leader flapping toiri korbe.
- Khub boro TTL (jemon 120 seconds): Leader pod mara gele system 2 minute dhore leader-less (unavailable) hoye thakbe.
- Production sweet spot: Sadharonoto **10s–30s TTL** ebong **3s–5s heartbeat interval** (Kubernetes default `kube-controller-manager` lease duration `15s`, renew deadline `10s`, retry period `2s`).

### 3.3 Fencing Tokens: The Only Real Guard Against Zombie Leaders

Distributed system e **asynchronous network** er karone kono process-i guarantee korte pare na je tar clock thik ache ba tar process pause hoyni (details er jonno [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering) dekhun). Kono client jokhon local code e check kore `if (Date.now() < leaseExpiresAt)`, oi `if` check pass howar 1 millisecond porei OS thread take preempt korte pare ba 20-second GC pause hote pare!

Tai client-side check kokhonoi safety dey na. Asol safety ashe **Fencing Token** theke:
1. Lock service (consensus store) prottek lock acquisition e ekta **strictly monotonically increasing 64-bit integer** (token) issue kore — e.g., `33`, `34`, `35`.
2. Client jokhon downstream resource (database, object store, payment gateway) e write pathay, tokhon tar payload er shathe ei token tao pathay.
3. Downstream storage server prottek resource er jonno `last_fencing_token` store kore rakhe. Notun write asle atomically check kore: `if incoming_token < last_fencing_token -> REJECT`. Jodi `incoming_token >= last_fencing_token` hoy, tahole write accept kore ebong `last_fencing_token` update kore.

**Important edge case:** Jodi ek-i leader tar lease er moddhe multiple write korte chay (Token 34 niye 50 ta row update korbe), tahole storage rule ta hobe `incoming_token >= current_token` (strictly less hole reject). Ar jodi prottek lock acquisition e ekta single batch write hoy, `incoming_token > current_token` use kora jay. Kintu **never** forget je storage server jodi token validate na kore, tahole fencing token generate koreo kono labh nei!

### 3.4 Distributed Locks Across etcd, ZooKeeper & PostgreSQL

Production e tin dhoroner backend sobcheye beshi use hoy:

#### 1. etcd (Raft Consensus)
- **Mechanism:** etcd v3 er built-in **Lease** + **Transactional KV (Txn)** + **Revision** system ache. Prottek successful key creation e global cluster-wide monotonic `CreateRevision` generate hoy, ja direct **fencing token** hishebe kaj kore.
- **Fairness & Wait Queue:** Multiple client lock chaile shobai ek-i prefix (`/locks/job-1/<lease-id>`) e key create kore. Jar `CreateRevision` sobcheye kom, shei lock holder. Baki shobai nijer thik ager `CreateRevision` key er upore `Watch` boshiye wait kore — etate **herd effect** hoy na.
- **Latency:** Raft quorum commit er karone typical write latency **2ms–10ms** (same AZ) ba **20ms–80ms** (cross-region).

#### 2. Apache ZooKeeper (ZAB Consensus)
- **Mechanism:** ZooKeeper **Ephemeral Sequential Znodes** use kore. Client jokhon `/locks/billing/lock-` path e `EPHEMERAL_SEQUENTIAL` flag diye node create kore, ZooKeeper automatically `lock-0000000001`, `lock-0000000002` create kore.
- **Auto-Release:** Client er TCP session heartbeat expire hole ZooKeeper ephemeral znode ta automatically delete kore dey.
- **Fencing Token:** Sequential number (ba ZooKeeper er internal `zxid` / `cversion`) monotonic fencing token hishebe use hoy.
- **Predecessor Watch:** `lock-0000000003` shudhu `lock-0000000002` ke watch kore (shobai `0000000001` ke watch kore na), tai lock release hole shudhu ekjon client wake up hoy.

#### 3. PostgreSQL (Lease Table & Advisory Locks)
Jodi apnar stack e already PostgreSQL thake ebong extra etcd/ZooKeeper cluster maintain korar operational cost nite na chan, tahole Postgres diye duibhabe locking kora jay:
- **Pattern A — Lease Table with Monotonic Epoch:** Ekta `distributed_leases` table rakha jekhane `resource_key PRIMARY KEY`, `holder_id`, `fencing_token BIGINT`, ar `expires_at TIMESTAMPTZ` thake. `INSERT ... ON CONFLICT DO UPDATE WHERE expires_at < NOW()` diye atomic acquisition hoy ebong `fencing_token = fencing_token + 1` increment hoy. Storage table e `fencing_token` check kora khub easy karon duita table ek-i database e thake!
- **Pattern B — Advisory Locks (`pg_try_advisory_lock`):** Postgres er in-memory application-defined locks. Khub fast (sub-millisecond, zero disk WAL bloat). Session-level lock connection close hole auto-release hoy, ar transaction-level lock (`pg_try_advisory_xact_lock`) `COMMIT`/`ROLLBACK` e release hoy. **Catch:** Advisory lock kono monotonic fencing token dey na, ebong PgBouncer transaction pooling er shathe session-level advisory lock bhenge pore.

### 3.5 The Redlock Debate (Kleppmann vs. Antirez)

Redis e simple lock bananor standard pattern holo:
```text
SET lock:order:42 <random_owner_token> NX PX 10000
```
Ar safe release korar jonno Lua script diye check korte hoy je owner token match korche kina (na hole expired lock delete korte giye onno worker er notun lock delete hoye jabe).

Kintu single Redis instance e ekta obvious problem ache: Redis master jodi crash kore ar asynchronous replication er karone replica te oi lock key copy na hoye thake (see [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)), tahole notun promoted master e lock ta nai — **duijon client ekshathe lock peye jabe!**

Ei problem solve korar jonno Redis creator Salvatore Sanfilippo (antirez) **Redlock** algorithm propose koren:
1. 5 ta **completely independent** Redis master chalano (kono replication nei).
2. Client current time `T1` note kore 5 ta instance ei sequentially (ba parallel e) `SET resource value NX PX ttl` pathay (short per-node timeout, e.g., 50ms).
3. Client jodi quorum (`>= 3` out of 5) instance e lock pay ebong elapsed time `(T2 - T1) < ttl`, tahole lock acquired dhora hoy; remaining validity time = `ttl - (T2 - T1) - clock_drift`.
4. Quorum na pele sob instance theke lock unlock kore dey.

#### Martin Kleppmann's Critique (Why Redlock Fails for Correctness)
2016 shale distributed systems researcher Martin Kleppmann Redlock er biruddhe duita critical flaw point out koren:
1. **No Fencing Tokens:** Redlock kono monotonically increasing token generate kore na (shudhu client-generated random UUID use kore). Tai Client A jodi GC pause khay ar tar lock expire hoye jay, Client B notun lock peye jabe — kintu storage layer Client A er late write ke reject korar kono upay pabe na.
2. **Unsafe Dependence on Wall-Clock Time (Timing Assumptions):** Redlock dhore ney je sob Redis node er system clock motamoti ek-i speed e chole. Kintu real Linux server e NTP step adjustment (jemon NTP daemon clock ke 5 second shamne jump korale) ba VM live-migration pause ghotle Redis node C er key early expire hoye jete pare! Tokhon duijon client 3-3 quorum (A, B, C vs C, D, E) peye ekshathe lock hold korte pare — **safety violation even without crashes!**

#### Antirez's Rebuttal & Modern Engineering Consensus (2025+)
Antirez argue koren je monotonic clock (`CLOCK_MONOTONIC`) use korle NTP wall-clock jump avoid kora jay, ebong massive GC pause rare. Kintu network delay ba kernel stall thakle monotonic clock o Client A er stale write atkate pare na fencing token chara.

**Practical Verdict for System Designers:**
- **Correctness lagle:** Redlock use korben na. Consensus-based store (**etcd**, **ZooKeeper**, ba **PostgreSQL lease table**) + **fencing token** use korun.
- **Efficiency lagle:** 5 ta independent Redis node maintain korar complexity niben na! Single Redis instance (with `SET NX PX` + Lua unlock) + idempotent downstream logic onek simpler, cheaper, ar easier to debug.

### 3.6 Split-Brain Scenarios & STONITH

**Split-Brain** tokhon ghote jokhon network partition er karone ekta cluster duita isolated bhage bhag hoye jay, ebong duita side-i nijeke active leader mone kore write accept korte shuru kore.

Dhorun ekta 4-node cluster e 2 ta node US-East-1a te ar 2 ta node US-East-1b te ache. Inter-AZ link kete gele duita side-i 2 ta node dekhe. Even number of nodes thakle quorum (`N/2 + 1 = 3`) keui pay na (cluster halts), kintu jodi kono misconfigured failover script local heartbeat timeout dekhei standby ke primary promote kore dey, tahole duita primary active hoye data diverge hoye jabe!

Split-brain thekanor 4 ta proven defense:
1. **Odd-Sized Quorum (3 or 5 nodes):** Majority quorum (`floor(N/2) + 1`) ensure kore je network partition hole maximum **ekta** partition-i quorum pabe. 3-node cluster 1 node failure tolerate kore; 5-node cluster 2 node failure tolerate kore.
2. **Fencing Tokens at the Storage Layer:** Purono leader network theke cut off holeo jodi storage er shathe tar alada path khola thake, storage higher token dekhe purono leader er write reject kore debe.
3. **Read-Index / Leader Lease Checks:** Leader kono linearizable read serve korar age quorum er shathe verify kore je she ekhono valid leader ache (details in [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)).
4. **STONITH (Shoot The Other Node In The Head):** Hardware/infrastructure-level fencing (jemon AWS EC2 API diye purono primary instance force-terminate kora, ba IPMI power-off, ba storage SAN e SCSI-3 Persistent Reservation revoke kora) jate zombie node physically ar kono write pathate na pare.

### 3.7 Lock-Free Alternatives (Often Better Than Distributed Locks!)

Senior system designer der ekta golden rule ache: **"The best distributed lock is the one you do not need."** Distributed locks latency baray, single point of contention toiri kore, ar failure mode complicate kore. Onek khetrei lock-free pattern onek beshi scalable ar safer:

1. **Optimistic Concurrency Control (CAS / Versioning):** Lock na niye row er `version` column read korun, compute korun, tarpor `UPDATE accounts SET balance = $1, version = version + 1 WHERE id = $2 AND version = $3`. Zero rows affected hole retry korun (see [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)).
2. **Deterministic Partitioning (Single-Writer Principle):** Ekta Kafka topic e `customer_id` diye message partition korle, ek-i customer er sob event ek-i partition e jabe ebong ek-i consumer thread sequentially process korbe — kono distributed lock charai mutual exclusion peye gelen! (See [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) and [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)).
3. **Database Unique Constraints + Idempotency Keys:** Duplicate billing ba double order thekate distributed lock na niye `UNIQUE (idempotency_key)` constraint din. Duita worker ekshathe insert korle database-i second ta reject korbe (see [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).
4. **CRDTs (Conflict-Free Replicated Data Types):** Collaborative editing, distributed counters, ba shopping cart merge er khetre coordination charai mathematically deterministic convergence pawa jay (see [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: etcd v3 Lease-Based Leader Election & Fencing Token (Go)

Ei production-style Go implementation e amra etcd `clientv3/concurrency` package use kore 10-second lease diye leader election korchi. Lokkho korun ki bhabe amra `election.Rev()` (etcd er monotonic `CreateRevision`) ke fencing token hishebe extract korchi, ar `session.Done()` channel monitor kore lease lose howar sathe sathe kaj bondho korchi.

```go
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	clientv3 "go.etcd.io/etcd/client/v3"
	"go.etcd.io/etcd/client/v3/concurrency"
)

const (
	electionPrefix = "/elections/billing-scheduler"
	leaseTTLSec    = 10
	dialTimeout    = 5 * time.Second
	workInterval   = 2 * time.Second
)

// runLeaderLoop runs a continuous campaign -> lead -> step-down lifecycle.
func runLeaderLoop(ctx context.Context, client *clientv3.Client, nodeID string) error {
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		// Create an etcd lease-backed session; clientv3 auto-renews via keep-alive.
		session, err := concurrency.NewSession(client, concurrency.WithTTL(leaseTTLSec))
		if err != nil {
			return fmt.Errorf("create etcd session: %w", err)
		}

		election := concurrency.NewElection(session, electionPrefix)
		log.Printf("[%s] campaigning for leadership...", nodeID)

		// Campaign blocks until this node wins the election or ctx is cancelled.
		if err := election.Campaign(ctx, nodeID); err != nil {
			_ = session.Close()
			if errors.Is(err, context.Canceled) {
				return err
			}
			log.Printf("[%s] campaign error: %v (retrying in 2s)", nodeID, err)
			time.Sleep(2 * time.Second)
			continue
		}

		// Monotonic CreateRevision acts as a cluster-wide fencing token.
		fencingToken := election.Rev()
		log.Printf("[%s] elected LEADER with fencing_token=%d", nodeID, fencingToken)

		// Run leader work until either lease drops or process shuts down.
		leadErr := executeAsLeader(ctx, session, nodeID, fencingToken)
		log.Printf("[%s] stepping down (reason=%v)", nodeID, leadErr)

		// Best-effort graceful resign so standby takes over immediately.
		resignCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = election.Resign(resignCtx)
		cancel()
		_ = session.Close()
	}
}

func executeAsLeader(
	ctx context.Context,
	session *concurrency.Session,
	nodeID string,
	fencingToken int64,
) error {
	ticker := time.NewTicker(workInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-session.Done():
			// Critical: Lease keep-alive failed or expired; stop work immediately.
			return errors.New("etcd lease expired")
		case <-ticker.C:
			// Pass fencingToken to downstream DB/storage so stale writes are rejected.
			log.Printf("[%s] dispatching batch with fencing_token=%d", nodeID, fencingToken)
		}
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	client, err := clientv3.New(clientv3.Config{
		Endpoints:   []string{"127.0.0.1:2379"},
		DialTimeout: dialTimeout,
	})
	if err != nil {
		log.Fatalf("connect etcd: %v", err)
	}
	defer client.Close()

	hostname, _ := os.Hostname()
	if err := runLeaderLoop(ctx, client, hostname); err != nil && !errors.Is(err, context.Canceled) {
		log.Fatalf("leader loop exited: %v", err)
	}
}
```

**Keno eta production-ready:** Prothomoto, `concurrency.NewSession` background e automatic keep-alive RPC chalay ebong network partition hole `session.Done()` channel close kore dey — jar fole `executeAsLeader` loop sathe sathe theme jay. Ditiyoto, `election.Rev()` amader ekta Raft-linearized monotonic integer dey ja downstream PostgreSQL ba storage layer e fencing token hishebe pathano hoy. Tritiyoto, SIGTERM pele graceful `election.Resign` call koray standby node ke 10 second lease expiry er jonno wait korte hoy na — millisecond er moddhei failover hoye jay.

### Example 2: PostgreSQL Lease Table & Storage-Level Fencing Enforcement (SQL)

Jodi apni dedicated etcd cluster na chaliye PostgreSQL 16 diyei strongly consistent lease + fencing token implement korte chan, tahole nicher schema ebong atomic SQL queries use korun. Ekhane `distributed_leases` table lease manage kore, ar `billing_runs` table strictly check kore je incoming write er `fencing_token` valid kina.

```sql
-- 1. Lease registry table with monotonically increasing fencing_token per resource.
CREATE TABLE distributed_leases (
    resource_key   TEXT PRIMARY KEY,
    holder_id      TEXT        NOT NULL,
    fencing_token  BIGINT      NOT NULL DEFAULT 1,
    expires_at     TIMESTAMPTZ NOT NULL,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Acquire or steal an expired lease atomically, incrementing fencing_token.
--    Parameters: $1 = resource_key, $2 = holder_id, $3 = ttl_seconds (e.g., 15)
INSERT INTO distributed_leases (resource_key, holder_id, fencing_token, expires_at)
VALUES (
    $1,
    $2,
    1,
    NOW() + make_interval(secs => $3)
)
ON CONFLICT (resource_key) DO UPDATE
SET
    holder_id     = EXCLUDED.holder_id,
    fencing_token = distributed_leases.fencing_token + 1,
    expires_at    = EXCLUDED.expires_at,
    updated_at    = NOW()
WHERE
    -- Allow takeover ONLY if the previous lease has genuinely expired.
    distributed_leases.expires_at < NOW()
RETURNING fencing_token, expires_at;
-- Returns 1 row with the new fencing_token on success; 0 rows if someone else holds it.

-- 3. Heartbeat renewal by the current holder (must match both holder_id and fencing_token).
UPDATE distributed_leases
SET
    expires_at = NOW() + make_interval(secs => $3),
    updated_at = NOW()
WHERE
    resource_key  = $1
    AND holder_id = $2
    AND fencing_token = $4
    AND expires_at > NOW()
RETURNING expires_at;

-- 4. Protected storage table that enforces fencing tokens on every state mutation.
CREATE TABLE billing_ledger_state (
    account_id          BIGINT PRIMARY KEY,
    last_billed_period  TEXT   NOT NULL,
    last_fencing_token  BIGINT NOT NULL DEFAULT 0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Fenced write: silently rejects stale zombie leader writes where token < stored token.
INSERT INTO billing_ledger_state (account_id, last_billed_period, last_fencing_token)
VALUES ($1, $2, $3)
ON CONFLICT (account_id) DO UPDATE
SET
    last_billed_period = EXCLUDED.last_billed_period,
    last_fencing_token = EXCLUDED.last_fencing_token,
    updated_at         = NOW()
WHERE
    billing_ledger_state.last_fencing_token <= EXCLUDED.last_fencing_token
RETURNING account_id, last_fencing_token;
-- If 0 rows returned, caller KNOWS it has been fenced out and must abort immediately!
```

**Keno eta safe:** Ekhane `NOW()` server-side Postgres primary node er clock theke ashe (client clock er upore kono dependency nei!). Prottek takeover e `fencing_token` strictly `+1` bare. Ar query #5 e `WHERE billing_ledger_state.last_fencing_token <= EXCLUDED.last_fencing_token` condition ta ensure kore je ekta zombie worker 30 second pore awoken hoye stale token niye write pathaleo Postgres 0 rows return kore write ta block kore debe.

### Example 3: Lease Heartbeat Watchdog with AbortController (TypeScript)

Node.js / TypeScript backend e distributed lock niye kaj korar shomoy sobcheye common bug holo: background heartbeat fail hoye geche kintu main async job ekhono choltei ache! Nicher TypeScript helper ta `AbortController` use kore lease renewal fail howar sathe sathe in-flight HTTP/DB calls cancel kore dey, ebong `finally` block e safe token-checked release kore.

```ts
import { Pool } from "pg";

interface LeaseHandle {
  readonly resourceKey: string;
  readonly holderId: string;
  readonly fencingToken: bigint;
  readonly signal: AbortSignal;
  release(): Promise<void>;
}

const LEASE_TTL_SECONDS = 15;
const RENEW_INTERVAL_MS = 4_000; // Renew well before TTL/2

export async function acquirePostgresLease(
  pool: Pool,
  resourceKey: string,
  holderId: string,
): Promise<LeaseHandle | null> {
  const acquireSql = `
    INSERT INTO distributed_leases (resource_key, holder_id, fencing_token, expires_at)
    VALUES ($1, $2, 1, NOW() + make_interval(secs => $3))
    ON CONFLICT (resource_key) DO UPDATE
      SET holder_id = EXCLUDED.holder_id,
          fencing_token = distributed_leases.fencing_token + 1,
          expires_at = EXCLUDED.expires_at,
          updated_at = NOW()
      WHERE distributed_leases.expires_at < NOW()
    RETURNING fencing_token
  `;

  const result = await pool.query<{ fencing_token: string }>(acquireSql, [
    resourceKey,
    holderId,
    LEASE_TTL_SECONDS,
  ]);

  if (result.rowCount === 0) {
    return null; // Lock currently held by another healthy worker
  }

  const fencingToken = BigInt(result.rows[0].fencing_token);
  const controller = new AbortController();
  let released = false;

  // Background watchdog renews the lease and aborts work if renewal fails.
  const timer = setInterval(async () => {
    if (released) return;
    try {
      const renewSql = `
        UPDATE distributed_leases
        SET expires_at = NOW() + make_interval(secs => $3), updated_at = NOW()
        WHERE resource_key = $1 AND holder_id = $2
          AND fencing_token = $4 AND expires_at > NOW()
      `;
      const res = await pool.query(renewSql, [
        resourceKey,
        holderId,
        LEASE_TTL_SECONDS,
        fencingToken.toString(),
      ]);
      if (res.rowCount === 0) {
        controller.abort(new Error("Lease lost: row expired or stolen"));
        clearInterval(timer);
      }
    } catch (err) {
      controller.abort(new Error(`Lease renew failed: ${String(err)}`));
      clearInterval(timer);
    }
  }, RENEW_INTERVAL_MS);

  // Do not prevent Node.js graceful exit if nothing else is pending.
  timer.unref();

  return {
    resourceKey,
    holderId,
    fencingToken,
    signal: controller.signal,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      clearInterval(timer);
      // Safe release: expire immediately ONLY if we still own this exact token.
      await pool.query(
        `UPDATE distributed_leases
         SET expires_at = NOW()
         WHERE resource_key = $1 AND holder_id = $2 AND fencing_token = $3`,
        [resourceKey, holderId, fencingToken.toString()],
      );
    },
  };
}
```

**Ekhane key engineering detail:** `release()` method e amra blindly `DELETE FROM distributed_leases WHERE resource_key = $1` korini! Jodi row ta delete kore ditam, tahole porer acquire e `fencing_token` abar `1` theke reset hoye jeto — jar fole purono zombie leader er Token `5` notun Token `1` ke overwrite kore felto! Tai `expires_at = NOW()` set kore row ar tar `fencing_token` high-water mark preserve kora hoyeche.

## 5. System Designer's Trade-offs

Distributed lock ba leader election backend select korar shomoy consistency, latency, fencing token support, ar operational complexity er moddhe clear trade-off korte hoy:

| Mechanism | Safety / Consistency | Native Fencing Token | Typical Latency | Operational Overhead | Best Fit |
|---|---|---|---|---|---|
| **etcd (Raft Lease)** | Linearizable (CP) | Yes (`CreateRevision`) | 2ms–10ms | High (3–5 node Raft cluster) | Kubernetes controllers, service leader election, high-stakes locks |
| **ZooKeeper (Ephemeral Seq)** | Linearizable (CP) | Yes (Seq ID / `zxid`) | 2ms–15ms | High (JVM tuning, ZAB quorum) | Legacy Hadoop/Kafka ecosystems, hierarchical cluster coordination |
| **PostgreSQL Lease Table** | Strong (Primary ACID) | Yes (Monotonic `BIGINT`) | 1ms–5ms | Low (reuses existing DB) | Low-to-medium throughput locks (< 500 ops/sec), fenced DB writes |
| **PostgreSQL Advisory Lock** | Session / Tx Scoped | No (must pair with epoch) | < 1ms | Very Low (in-memory) | Short DB migration locks, single-DB batch job mutex (direct conn) |
| **Redis Single (`SET NX PX`)** | Best-effort (Async repl) | No | < 1ms | Low | Efficiency-only deduplication, rate-burst coalescing, cache stampede |
| **Redis Redlock (5 Masters)** | Clock-dependent (Debated) | No | 5ms–20ms | Medium-High (5 isolated masters) | Rarely recommended today; replaced by etcd or single Redis + idempotency |
| **Lock-Free (CAS / Partitioning)** | Exact (Storage-enforced) | Version / Offset | < 1ms | None (no extra service) | High-throughput updates (10k+ TPS), payment ledgers, Kafka consumers |

### Decision Guide

- **When to use Leader Election / Distributed Locks:**
  - Jokhon system e genuinely ekta singleton coordinator dorkar (jemon Kafka partition leader, database failover orchestrator, scheduled cron dispatcher).
  - Jokhon external non-idempotent third-party API call korte hobe jekhane duplicate execution prevent korar jonno mutual exclusion dorkar.
  - Jokhon lock contention kom (< 100 lock ops/sec per key) ebong hold time second theke minute porjonto.

- **When NOT to use Distributed Locks:**
  - High-throughput per-user/per-order hot-path writes (10,000+ req/sec) — distributed lock cluster bottleneck hoye p99 latency skyrocket korbe.
  - Jokhon storage engine nijei atomic CAS (`UPDATE ... WHERE version = $v`), `SELECT ... FOR UPDATE`, ba `UNIQUE` constraint diye problem ta cleanly solve korte pare.
  - Jokhon apni storage layer e fencing token enforce korte parben na kintu strict correctness dabi korchen — tokhon lock false sense of security debe.

- **Pros:**
  - Clear single-writer ownership simplify kore complex coordination logic (failover, shard reassignment, cron scheduling).
  - Lease expiry ensure kore crashed node kokhono permanent deadlock create korte pare na.
  - Consensus-backed fencing tokens mathematically zombie-leader corruption eliminate kore.

- **Cons:**
  - Lock service itself ekta critical dependency (etcd outage mane puro control plane freeze).
  - Network partitions e CP lock service availability sacrifice kore (CAP trade-off; see [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc)).
  - Wrong TTL tuning causes either slow failover (too high) or flapping leadership storms (too low).

- **Alternatives:**
  - **Optimistic Locking (MVCC + Version Column):** High read-to-write ratio te lock charai safe updates.
  - **Sharded Single-Writer Queues (Kafka / Actor Model):** Key-hash partitioning diye ek-i entity er sob message ek-i worker e route kora.
  - **Idempotent Design + Unique Keys:** Duplicate execution allow kore kintu side-effect exactly-once rakha.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Zombie Leader Overwriting Data After a GC Pause
- **Symptom:** Occasional silent data corruption ba double-charged invoice dekha jay, jodio logs e dekha jay duita worker-i valid lock acquire korechilo.
- **Root Cause:** Worker A 10s lease niye kaj shuru korlo, kintu 14s Stop-The-World GC pause ba CPU throttling (Kubernetes CFS quota) er karone lease expire hoye gelo. Worker B notun lock niye data update korar por Worker A wake up hoye purono state write kore dilo karon downstream storage e kono **fencing token** check chilo na.
- **Fix:** Lock service theke monotonic fencing token (`etcd CreateRevision` ba Postgres `BIGINT` epoch) nin ebong prottek downstream write e storage-level check (`WHERE last_token <= $incoming_token`) enforce korun.

### Pitfall 2: Deleting Lease Rows Resets the Fencing Token Counter
- **Symptom:** Lock release korar por notun worker Token `1` pay, kintu ekta slow zombie worker Token `42` niye eshe notun worker er valid write overwrite kore dey.
- **Root Cause:** Postgres lease table e unlock korar shomoy `DELETE FROM distributed_leases WHERE resource_key = $1` chalano hoyechilo, jar fole next `INSERT` abar `fencing_token = 1` theke start koreche.
- **Fix:** Lease row delete korben na — release korar shomoy shudhu `expires_at = NOW()` update korun (ba global Postgres `SEQUENCE` use korun jate token kokhonoi decrease na hoy).

### Pitfall 3: PgBouncer Transaction Pooling Breaking Postgres Advisory Locks
- **Symptom:** Duita worker ek-i shomoy `pg_try_advisory_lock(12345)` call kore `true` pay, ba ekta worker er lock release korar agei mysteriously unlock hoye jay — othoba completely unrelated worker er connection e lock leak hoye thake.
- **Root Cause:** `pg_try_advisory_lock` holo **session-level** lock, kintu PgBouncer transaction pooling mode e prottek SQL statement alada backend Postgres connection e route kore (details in [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).
- **Fix:** Transaction pooling er pichone thakle kokhonoi session-level advisory lock use korben na. Hoy `pg_try_advisory_xact_lock` (strictly inside an explicit `BEGIN ... COMMIT` block) use korun, na hole dedicated `distributed_leases` table pattern use korun.

### Pitfall 4: Blindly Issuing `DEL key` on Redis Lock Release
- **Symptom:** Under load, Worker B er valid active lock hothat disappear hoye jay ebong Worker C lock peye simultaneous execution shuru kore.
- **Root Cause:** Worker A er kaj 12 second laglo (10s TTL er cheye beshi). `t=10s` e lock expire hoye Worker B acquire korlo. `t=12s` e Worker A kaj shesh kore `finally` block e blind `DEL lock:job` chalalo — ja Worker B er lock delete kore dilo!
- **Fix:** Release operation sobshomoy atomic compare-and-delete hote hobe. Redis e Lua script diye check korun `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`.

### Pitfall 5: Thundering Herd on ZooKeeper Lock Release
- **Symptom:** 500 ta worker ekta shared lock er jonno wait korche; lock release howar millisecond er moddhe ZooKeeper CPU 100% spike kore ebong network bandwidth saturate hoye failover delay 10x bere jay.
- **Root Cause:** Shob 500 ta client ek-i znode (`/locks/master`) er upore `Watch` boshiyechilo. Node delete howar sathe sathe ZooKeeper 500 ta client kei notification pathay ebong shobai ekshathe create request flood kore.
- **Fix:** **Ephemeral Sequential Znodes** use korun ebong prottek waiting client ke shudhu tar **immediately preceding** sequence node er upore watch boshate din. Lock release hole thik 1 ta client notification pabe.

### 1-Minute Cheat Sheet

- **Efficiency vs. Correctness:** Duplicate work komate (efficiency) simple Redis lock + idempotency sufficient; data corruption thekate (correctness) consensus store + fencing token mandatory.
- **Never trust TTL alone:** Process pause (GC, CPU throttling, swap) ba network delay er karone expired holder zombie write pathate pare — client-side clock checks are never safe.
- **Fencing Token golden rule:** Lock service monotonic token (e.g., etcd `CreateRevision`) generate korbe, ar **storage layer** strictly older token reject korbe (`incoming < stored -> REJECT`).
- **Lease tuning:** Keep-alive interval = `TTL / 3` (e.g., 10s–15s TTL with 3s–5s heartbeat). Too small = leader flapping; too large = long outage on crash.
- **Quorum sizing:** Split-brain avoid korte consensus cluster sobshomoy odd size (`3` or `5` nodes) e chalaben; 3 nodes tolerate 1 failure, 5 nodes tolerate 2 failures.
- **Redlock verdict:** Kleppmann's critique still stands — Redlock lacks fencing tokens and relies on wall-clock bounds. Use etcd/ZooKeeper/Postgres for correctness, or single Redis + idempotency for efficiency.
- **Safe release:** Release korar age owner token verify korun (Redis Lua CAS, Postgres `WHERE holder_id = $2 AND fencing_token = $3`), ar Postgres lease row delete kore token reset korben na.
- **PgBouncer trap:** Transaction pooling mode e `pg_try_advisory_lock` broken — use `pg_try_advisory_xact_lock` inside a transaction or a lease table.
- **Cancel in-flight work:** Background lease renewal fail hole `AbortController` / `context.Cancel` diye current worker er in-flight requests sathe sathe abort korun.
- **Prefer lock-free first:** High-throughput path e distributed lock er age Optimistic Locking (CAS), Kafka key partitioning, ba database `UNIQUE` constraints consider korun.
