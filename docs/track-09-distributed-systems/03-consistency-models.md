---
title: "Consistency Models"
description: "Master linearizability, sequential, causal, and eventual consistency plus session guarantees and their real-world latency and availability trade-offs."
---

# Consistency Models

> Distributed database e jokhon data multiple replica te thake, tokhon "kon read ki value dekhbe" tar formal contract holo Consistency Model — bhul model choose korle hoy user stale data dekhe complain korbe, na hoy apnar API p99 latency 5ms theke 250ms e jump korbe.

**Prerequisites:** [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) · [Replication](/track-05-database-internals-scaling/02-replication) · [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)

## 1. Core Intuition & Problem Statement

Single-machine database e life onek simple: ekta write commit hole, tarporer shob read oi nuton value tai dekhe. Kintu real production system e high availability ar low global latency er jonno amra data ke multiple node ar multiple region e replicate kori ([Replication](/track-05-database-internals-scaling/02-replication)). Dhaka, Singapore, ar Frankfurt e 3 ta replica thakle network delay unavoidable — fiber optic cable e light er speed eo Singapore theke Frankfurt e ekta packet jete pray 160ms RTT lage.

Ei physical delay er karone ekta fundamental proshno uthe: **Client A ekta write korar por, Client B kokhon ar kon order e sei write ta dekhte pabe?** Ei proshner precise, mathematical uttor e holo **Consistency Model**.

### The Real-World Analogy: Cricket Scoreboard vs WhatsApp Group

Bhabun international cricket match cholche:
- **Linearizability (Strong Consistency):** Stadium er official central scoreboard er moto. Umpire six signal dewar sathe sathe scoreboard update hoy; erpor je-i scoreboard er dike takabe — 1 millisecond por eo — shey updated score-i dekhbe. Kew ar purano score dekhbe na.
- **Eventual Consistency:** Apnar bondhuder WhatsApp group ar TV broadcast er moto. Karo Fiber TV 5 second pichone, karo streaming app 25 second pichone. Kichu khon er jonno ekjon "Out!" likhche jokhon arekjon ekhono bowler er run-up dekhche. Kintu match shesh howar kichu seconds por shobar screen e final score ek-i hoye jabe.
- **Causal Consistency:** Ekta Facebook comment thread er moto. Comment B jodi Comment A er reply hoy, tahole prithibir kono user-i Comment A na dekhe Comment B dekhbe na. Kintu duto unrelated post kon order e feed e ashbe ta niye strict guarantee nei.

### What Breaks Without Picking the Right Model?

Consistency model blindly default e chere dile production e silent, khub expensive bug toiri hoy:

1. **Disappearing Profile Update:** User tar profile bio update kore `200 OK` pelo, page refresh korlo, ar purano bio dekhe bhablo save hoy nai. Karon write geche Primary DB te, ar immediate read geche 150ms pichiye thaka async Read Replica te.
2. **Time-Travel Feed:** User feed refresh kore ekta nuton comment dekhlo, 2 second por abar refresh korlo, comment ta gayeb! Load balancer prothom read pathiyeche fresh Replica-1 e, porer read pathiyeche lagged Replica-2 te.
3. **Double-Spend & Overselling:** Flash sale e last 1 ta iPhone stock e ache. Dujon user concurrent checkout korlo; eventual consistency store e duita replica-i `stock = 1` dekhe dujonkei order confirm kore dilo ([Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale)).
4. **Cross-Region Latency Explosion:** Ulto dike, shob kichur jonno strong consistency force korle (jemon analytics view counter ba user bio read), prottek request e cross-region consensus lagbe. Result: p99 latency 8ms theke 220ms e jump korbe ar cross-AZ network egress bill 4x bere jabe.

### Consistency in Distributed Systems vs ACID Consistency

Interview te ekta classic trap ache: ACID er **"C" (Consistency)** ar Distributed Systems er **Consistency Model** shompurno alada jinish.
- **ACID Consistency** holo application-level invariant (jemon `balance >= 0` ba foreign key valid thaka), ja [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation) er sathe related.
- **Distributed Consistency Model** holo multiple replica er moddhe concurrent read/write operations er visibility ar ordering contract.

Real systems — jemon Google Spanner, Amazon DynamoDB, Apache Cassandra, etcd, ar Azure Cosmos DB — shobai ei spectrum er specific point target kore design kora hoyeche.

## 2. Architecture & Visual Diagram

Consistency models ke ekta **hierarchy (strength spectrum)** hishebe dekha jay. Uporer dike gele guarantee onek strong hoy (developer er jonno reason kora easy), kintu coordination overhead, latency, ar partition sensitivity bare. Nicher dike namle high availability ar sub-10ms local read pawa jay, kintu application code e anomaly handle korte hoy.

```mermaid
flowchart TD
    LIN["Linearizability (Strict Real-Time Order)"]
    SEQ["Sequential Consistency (Global Order, No Real-Time Clock)"]
    CAU["Causal Consistency (Happens-Before Order Preserved)"]
    SES["Session Guarantees (RYW, Monotonic Reads/Writes, WFR)"]
    EVT["Eventual Consistency (Convergence After Writes Stop)"]

    LIN -->|"Drop real-time clock bound"| SEQ
    SEQ -->|"Allow concurrent ops to diverge"| CAU
    CAU -->|"Scope guarantees to single client session"| SES
    SES -->|"Drop per-session ordering"| EVT

    subgraph CostBar["Operational Impact Spectrum"]
        HIGH["Higher Latency + Consensus Coordination + CP under Partition"]
        LOW["Lower Latency + Local Replica Reads + AP under Partition"]
        HIGH -.->|"Stronger to Weaker"| LOW
    end
```

### Diagram Walkthrough: Hierarchy & Real-Time Anomaly

Uporer hierarchy diagram ta ekta strict implication chain dekhay: je system **Linearizable**, sheta automatically **Sequentially Consistent**, **Causally Consistent**, ar **Eventually Consistent**. Kintu reverse ta shotti noy.

Ebar nicher sequence diagram e dekhi ekta exact write-read timeline e **Linearizability** ar **Eventual Consistency** kibhabe alada behave kore:

```mermaid
sequenceDiagram
    participant C1 as Client A (Writer)
    participant L as Leader Replica (us-east)
    participant F as Follower Replica (ap-south)
    participant C2 as Client B (Reader)

    C1->>L: Write x = 42 (t = 10ms)
    L-->>C1: ACK Write OK (t = 25ms)
    Note over L,F: Async replication lag = 120ms
    C2->>F: Read x (t = 40ms)
    F-->>C2: Returns x = 10 (Stale under Eventual)
    L->>F: Replicate x = 42 (t = 145ms)
    C2->>F: Read x (t = 160ms)
    F-->>C2: Returns x = 42 (Converged)
```

Ei diagram e kheyal korun: `t = 25ms` e Client A er write `x = 42` complete hoye geche. Tar 15ms por (`t = 40ms`) Client B read korlo.
- **Eventual Consistency** te Follower `x = 10` return kora legally valid, karon `t = 145ms` e replica converge kore jacche.
- **Linearizability** te `t = 40ms` er read kokhonoi `x = 10` return korte parbe na — karon `x = 42` write ta wall-clock time `t = 25ms` e complete hoye geche. Linearizable system e Client B er read hoy Leader theke route hote hobe, na hoy Follower ke Leader er sathe quorum/lease sync kore `x = 42` ana porjonto wait korte hobe.

## 3. Deep Dive & Working Mechanism

Consistency models dui bhabe categorize kora jay:
1. **Data-Centric Models:** Shob client er jonno shared data store er global behavior define kore (Linearizability, Sequential, Causal, Eventual).
2. **Client-Centric Models (Session Guarantees):** Ekjon single client tar session e ki consistency dekhbe ta define kore (Read-Your-Writes, Monotonic Reads, Monotonic Writes, Writes-Follow-Reads).

Prottekta model er under-the-hood mechanism step by step dekhi.

### 3.1 Linearizability (Atomic / Strong Consistency)

Herlihy ar Wing (1990) linearizability ke formally define korechen. Simple bhashay: **system ta jeno prithibite ekta single copy of data niye cholche, ar prottek operation ekta atomic point in real time e instantaneously execute hoy.**

#### Working Mechanism: Linearization Points
Distributed system e kono read ba write instant hoy na — request pathate ar response aste ekta time interval `[t_start, t_end]` lage. Ekta execution history linearizable hobe jodi:
1. Prottek operation er interval `[t_start, t_end]` er bhetore ekta single point `t_lin` (the **linearization point**) choose kora jay.
2. Shob operation ke tader `t_lin` onujayi sort korle ekta valid sequential history pawa jay (mane prottek read tar ager latest write er value return kore).
3. **Real-time constraint:** Jodi Operation A, Operation B shuru howar agei complete hoy (`A.end < B.start`), tahole `A` oboshshoi global order e `B` er age thakbe.

Ekta critical implication ache: kono ekta client jokhon-i nuton value `x = 42` dekhe felbe (jodio write response ekhono writer er kache na pouchak), tarpor theke onno kono client ar purano value `x = 10` dekhte parbe na. Ei property ke bole **recency guarantee**.

#### How Systems Implement Linearizability
- **Consensus Protocols (Raft / Paxos):** etcd, ZooKeeper, CockroachDB, ar TiKV prottek write ke Raft quorum e commit kore ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)). Kintu shudhu leader theke read korlei linearizability guaranteed hoy na — network partition e ekta stale leader (split-brain) thakte pare! Tai linearizable read er jonno leader ke **ReadIndex** (majority heartbeat round-trip) othoba clock-bounded **Leader Lease** use korte hoy ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
- **Quorum Reads & Writes (`R + W > N`) — Warning!** Oneke mone kore Cassandra ba Dynamo te `R + W > N` set korlei linearizability pawa jay. Eta **false**! Network delay ar partial write failure er somoy duita concurrent reader alada value dekhte pare (ekjon new value, arekjon old value), ja recency guarantee break kore. Strict linearizability er jonno quorum system eo **ABD algorithm** er moto read-repair-before-return (2 round-trips on read) lage ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)).

#### Linearizability vs Serializability vs Strict Serializability
Ei tin term niye engineers ra sobcheye beshi confuse hoy:
- **Linearizability:** **Single-object** recency guarantee (real-time order). Multi-object transaction er atomicity guarantee kore na.
- **Serializability:** **Multi-object transaction** isolation property (transactions appear to run in some serial order), kintu real-time order enforce kore na ([Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)).
- **Strict Serializability (External Consistency):** Linearizability + Serializability er combination. Google Spanner TrueTime (`commit wait` around 7ms) diye eta achieve kore ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)).

### 3.2 Sequential Consistency

Leslie Lamport (1979) sequential consistency define korechen. Linearizability theke er **ekmatro difference** holo: **real-time wall-clock constraint ta drop kora hoy.**

#### Formal Rules
1. Shob processor/node shob write operation ke **ek-i global total order** e dekhbe.
2. Ekta single client er nijer operation gulo tar **program order** onujayi oi global order e thakbe.
3. Kintu duita alada client er non-overlapping operation er moddhe real-time ordering mandatory na!

#### Concrete Example: Sequentially Consistent, NOT Linearizable
Dhorun:
- Client A `t = 10ms` e `write(x, 1)` kore `t = 20ms` e finish korlo.
- Client B `t = 50ms` e `read(x)` korlo ar purano value `0` pelo, tarpor `t = 80ms` e abar `read(x)` kore `1` pelo.

Eta **Linearizable noy**, karon Client B er `t = 50ms` er read ta Client A er write complete howar 30ms por hoyeche, tobuo `0` dekheche.
Kintu eta **Sequentially Consistent**! Karon amra ekta global total order construct korte pari: `[B: read(x)->0, A: write(x, 1), B: read(x)->1]`. Ekhane shobai same order dekhche ar Client B er nijer program order (`read->0` before `read->1`) preserved ache.

**Real-world example:** Apache ZooKeeper er default `getData()` read sequentially consistent (follower local state theke serve kore, tai stale hote pare kintu ZXID order e monotonic), ar `sync()` + `getData()` korle linearizable hoy. Multi-core CPU memory models ar single-partition Kafka consumers o sequential order er kachakachi behavior dey.

### 3.3 Causal Consistency

Sequential consistency teo shob unrelated write ke ekta global total order e ante coordination lage. Causal consistency aro ek dhap relax kore: **shudhu causally related operations er order shob replica te preserve hobe; concurrent (causally independent) operations alada replica te alada order e dekha jete pare.**

#### Happens-Before Relation (`a -> b`)
Operation `a` causally precedes `b` jodi:
1. **Program Order:** `a` ar `b` ek-i client execute koreche ar `a` age hoyeche.
2. **Reads-From:** `b` emon ekta value read koreche ja `a` write korechilo.
3. **Transitivity:** `a -> c` ebong `c -> b` hole `a -> b`.

Jodi `a -> b` o na hoy abar `b -> a` o na hoy, tahole tara **concurrent (`a || b`)**.

#### Mechanism Under the Hood
Causal consistency track korar jonno system **Logical Clocks** — specifically **Vector Clocks**, **Version Vectors**, ba **Dotted Version Vectors (DVV)** — metadata hishebe prottek read/write e attach kore ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).
1. Client jokhon Replica 1 theke `Post P1` read kore, response er sathe dependency metadata (jemon `{DC1: 5, DC2: 2}`) ashe.
2. Client tarpor `Comment C1` write korle oi dependency context header hishebe pathay.
3. Replica 2 jokhon `Comment C1` receive kore, shey check kore: *"Amar local state ki `{DC1: 5, DC2: 2}` porjonto catch up koreche?"* Na korle Replica 2 `C1` ke buffer e hold kore rakhe jotokkhon na `P1` replicate hoye ashe, tarpor `C1` apply kore.

#### Why Causal Consistency Is Special (The CAC Theorem)
Mahajan, Alvisi, ar Dahlin (2011) prove korechen je **Causal+ Consistency (Causal + Convergent Conflict Handling)** holo **strongest consistency model ja network partition er moddheo 100% available (AP) thakte pare** (CAP theorem er bhetorei). Real-world e MongoDB er Causal Consistency Sessions (Lamport clusterTime + operationTime diye) ar Azure Cosmos DB er Session/Bounded-Staleness tiers ei principle use kore.

### 3.4 Eventual Consistency (and Strong Eventual Consistency)

Eventual consistency khub weak, kintu massively scalable ekta liveness guarantee: **jodi nuton kono write na ashe, tahole eventually (finite time er moddhe) shob replica ek-i value te converge korbe.**

Notice korun ki **missing** ache:
- **No time bound:** "Eventually" mane 10ms o hote pare, abar network partition thakle 10 minute o hote pare.
- **No ordering guarantee:** Stale read, out-of-order read, ba temporary divergence shobai legally allowed.
- **Conflict resolution required:** Duto partition e duita concurrent write (`x = 5` ar `x = 9`) hole, network heal howar por kon value jitbe?
  - **Last-Write-Wins (LWW):** Wall-clock timestamp compare kore (NTP skew er karone silent data loss er risk thake).
  - **Strong Eventual Consistency (SEC):** **CRDTs (Conflict-Free Replicated Data Types)** use korle shob replica same set of updates je kono order e receive korlei mathematically identical state e converge kore, kono coordination charai ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

**Bounded Staleness** (jemon Azure Cosmos DB ba Google Spanner stale reads) eventual consistency er ekta practical upgrade: replica max `K` versions ba `T` seconds (jemon 5 seconds) er beshi pichiye thakte parbe na; beshi lag hole replica read block kore ba primary te route kore.

### 3.5 Session Guarantees (Client-Centric Models)

Real product e 80% user pain point global linearizability er jonno hoy na — hoy **nijer session er moddhe weird inconsistency** dekhar karone! Terry et al. (1994, Xerox PARC Bayou paper) 4 ta session guarantee formalize korechen je gulo weak/replicated store er opore build kore UX ke rock-solid kora jay:

1. **Read-Your-Writes (RYW / Read-Your-Own-Writes):**
   - **Guarantee:** Ami ekta write `W` korar por amar nijer porer shob read oboshshoi `W` (ba tar porer kono newer write) dekhbe.
   - **Implementation:** (a) Write korar por user ke next `N` seconds (jemon 5s, ja `max_replication_lag` er cheye beshi) Primary DB te route kora; (b) Write er commit LSN / timestamp client er cookie/token e store kora, ar replica te read korar somoy check kora `replica_lsn >= client_token_lsn` — lag thakle primary te fallback kora.

2. **Monotonic Reads:**
   - **Guarantee:** Ami jodi ekbar value `v2` dekhe feli, tahole amar porer kono read ar `v2` er ager purano version `v1` dekhbe na (no time-travel backward).
   - **Implementation:** User ke sticky session diye ek-i replica te pin kora (`hash(user_id) % num_replicas`), othoba client er last-seen LSN/watermark track kore shudhu `replica_lsn >= last_seen_lsn` emon replica theke read kora.

3. **Monotonic Writes:**
   - **Guarantee:** Amar session theke pathano write `W1` ar tarporer write `W2` prithibir shob replica te `W1` age ar `W2` pore apply hobe.
   - **Why it matters:** Ami prothome password reset korlam (`W1`), tarpor abar change korlam (`W2`). Monotonic writes na thakle `W2` age apply hoye `W1` pore overwrite kore purano password restore kore dite pare!
   - **Implementation:** Single-leader replication e shob write leader diye serially WAL e jay; multi-leader/leaderless system e write sequence number ba Lamport timestamp per-session attach kore replica te sequential apply enforce korte hoy.

4. **Writes-Follow-Reads (Session Causality):**
   - **Guarantee:** Ami jodi ekta value `v1` read kori (jemon ekta post), ar tarpor ekta write `W2` kori (jemon tar reply comment), tahole shob replica te `v1` er write ta `W2` apply howar age apply hobe.
   - **Implementation:** Read response theke pawa causal version/LSN token next write request e attach kora, jate replica dependency satisfy howar age `W2` visible na kore.

### 3.6 Strong vs Eventual Consistency: Real Cost Comparison

Strong consistency "free" noy — physics er speed-of-light limit ar coordination protocol er overhead measurable latency, throughput, ar money te translate hoy.

| Cost Dimension | Eventual / Local Read | Single-Region Linearizable (3 AZs) | Multi-Region Linearizable (US-EU-APAC) |
|---|---|---|---|
| **Read Latency (p50 / p99)** | 1–3ms / 8ms | 2–5ms / 15ms (Leader Lease) | 70–140ms / 220ms+ (Remote Leader / Quorum) |
| **Write Latency (p50 / p99)** | 2–5ms / 15ms (Local ACK) | 6–12ms / 30ms (Raft AZ quorum) | 120–200ms / 350ms+ (Cross-region Raft + commit) |
| **Max Write Throughput (per hot key)** | 50,000+ ops/s (local batching) | 3,000–8,000 ops/s | 150–400 ops/s (Little's Law RTT ceiling) |
| **Availability under WAN Partition** | 99.995%+ (Both sides accept writes) | Leader-side AZ majority stays up | Minority region loses writes & linearizable reads |
| **Cloud Dollar Cost (DynamoDB example)** | 0.5 RCU per 4 KB read | 1.0 RCU per 4 KB read (**2x read cost**) | Global Tables strong read not native; Spanner Multi-Region ~3x compute + cross-region egress |

**Key Math (Little's Law on Hot Keys):** Multi-region linearizable write e jodi 1 RTT = 150ms lage, tahole ekta single contended row (jemon flash sale SKU counter) per second maximum `1000ms / 150ms = ~6.6` serialized transactions execute korte parbe! Ei karone high-throughput global systems (jemon Amazon, Uber, Stripe) **hybrid consistency** use kore: financial ledger e linearizable/strict-serializable, user profile e session consistency (RYW), ar analytics/views e eventual consistency.

## 4. Practical Examples (Code / SQL / Config)

Theory ke production code e convert kori. Nicher tinti example dekhabo: (1) TypeScript e Read-Your-Writes + Monotonic Reads router, (2) PostgreSQL 16 e `synchronous_commit` ar LSN watermark SQL, ebong (3) Go te multi-tier consistency client.

### Example 1: Read-Your-Writes & Monotonic Reads Router (TypeScript / Node.js 20+)

Async read replica use korle user nijer write dekhte pay na ar backward time-travel face kore. Ei TypeScript service ta write korar por PostgreSQL WAL LSN (`pg_current_wal_lsn()`) return kore session store e save kore, ar read er somoy check kore replica oi LSN porjonto catch up koreche kina — na korle primary te transparently route kore.

```ts
import { Pool, QueryResultRow } from 'pg';

// Timeout guard so a stalled replica check never blows up API p99 latency
const REPLICA_LSN_CHECK_TIMEOUT_MS = 150;
// Fallback window when LSN comparison is unavailable
const RYW_FALLBACK_WINDOW_MS = 5_000;

export interface SessionWatermark {
  /** Monotonically increasing PostgreSQL WAL LSN in hex format, e.g. "0/1A3F208" */
  minLsn: string;
  /** Epoch milliseconds of the last write in this user session */
  lastWriteAtMs: number;
}

export interface WatermarkStore {
  get(sessionId: string): Promise<SessionWatermark | null>;
  set(sessionId: string, watermark: SessionWatermark): Promise<void>;
}

/**
 * Compares two PostgreSQL LSN strings ("HI/LO" hex) without floating-point loss.
 * Returns > 0 if a > b, 0 if equal, < 0 if a < b.
 */
export function comparePgLsn(a: string, b: string): number {
  const parse = (lsn: string): bigint => {
    const [hi, lo] = lsn.split('/');
    if (!hi || !lo) throw new Error(`Invalid PostgreSQL LSN format: ${lsn}`);
    return (BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`);
  };
  const diff = parse(a) - parse(b);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
}

export class SessionConsistentDbRouter {
  constructor(
    private readonly primaryPool: Pool,
    private readonly replicaPools: Pool[],
    private readonly watermarkStore: WatermarkStore,
  ) {
    if (replicaPools.length === 0) {
      throw new Error('At least one read replica pool is required');
    }
  }

  /**
   * Executes a write on Primary and captures the post-commit WAL LSN
   * to guarantee Read-Your-Writes for subsequent requests in the same session.
   */
  async writeWithWatermark<T extends QueryResultRow>(
    sessionId: string,
    sql: string,
    params: unknown[],
  ): Promise<T[]> {
    const client = await this.primaryPool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<T>(sql, params);
      // Capture current WAL LSN inside the session right before/after commit
      await client.query('COMMIT');
      const lsnRes = await client.query<{ lsn: string }>(
        'SELECT pg_current_wal_lsn()::text AS lsn',
      );
      const currentLsn = lsnRes.rows[0].lsn;

      await this.advanceWatermark(sessionId, currentLsn, Date.now());
      return result.rows;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {
        // Preserve original error if rollback fails on a broken socket
      });
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Executes a read guaranteeing both Read-Your-Writes and Monotonic Reads.
   * Falls back to Primary if the chosen replica lags behind the session watermark.
   */
  async readConsistent<T extends QueryResultRow>(
    sessionId: string,
    sql: string,
    params: unknown[],
  ): Promise<{ rows: T[]; servedBy: 'primary' | 'replica' }> {
    const watermark = await this.watermarkStore.get(sessionId);

    // Sticky replica selection per session reduces watermark thrashing
    const replicaIdx = Math.abs(this.hashSession(sessionId)) % this.replicaPools.length;
    const replica = this.replicaPools[replicaIdx];

    if (watermark) {
      const replicaLsn = await this.getReplicaReplayLsn(replica);
      const isLagging =
        replicaLsn === null || comparePgLsn(replicaLsn, watermark.minLsn) < 0;

      // Also honor time-based safety window if LSN probe failed
      const inFallbackWindow =
        replicaLsn === null && Date.now() - watermark.lastWriteAtMs < RYW_FALLBACK_WINDOW_MS;

      if (isLagging || inFallbackWindow) {
        const res = await this.primaryPool.query<T>(sql, params);
        return { rows: res.rows, servedBy: 'primary' };
      }
    }

    // Replica is caught up: execute read and advance monotonic read watermark
    const res = await replica.query<T>(sql, params);
    const observedLsn = await this.getReplicaReplayLsn(replica);
    if (observedLsn) {
      await this.advanceWatermark(sessionId, observedLsn, watermark?.lastWriteAtMs ?? 0);
    }
    return { rows: res.rows, servedBy: 'replica' };
  }

  private async getReplicaReplayLsn(pool: Pool): Promise<string | null> {
    const client = await pool.connect();
    try {
      await client.query(`SET LOCAL statement_timeout = ${REPLICA_LSN_CHECK_TIMEOUT_MS}`);
      const res = await client.query<{ lsn: string | null }>(
        'SELECT pg_last_wal_replay_lsn()::text AS lsn',
      );
      return res.rows[0]?.lsn ?? null;
    } catch {
      return null; // Treat failed probe as lagging -> safely route to primary
    } finally {
      client.release();
    }
  }

  private async advanceWatermark(
    sessionId: string,
    candidateLsn: string,
    lastWriteAtMs: number,
  ): Promise<void> {
    const existing = await this.watermarkStore.get(sessionId);
    const nextLsn =
      existing && comparePgLsn(existing.minLsn, candidateLsn) > 0
        ? existing.minLsn
        : candidateLsn;
    await this.watermarkStore.set(sessionId, {
      minLsn: nextLsn,
      lastWriteAtMs: Math.max(existing?.lastWriteAtMs ?? 0, lastWriteAtMs),
    });
  }

  private hashSession(id: string): number {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
      hash = (hash * 31 + id.charCodeAt(i)) | 0;
    }
    return hash;
  }
}
```

**Kibhabe kaj kore:** Jokhon user profile update kore, `writeWithWatermark` primary te commit kore WAL LSN (jemon `0/1A3F208`) Redis/cookie watermark store e rekhe dey. Tar 20ms por user refresh korle `readConsistent` replica te check kore `pg_last_wal_replay_lsn()` ki `0/1A3F208` er soman ba boro kina. Replica jodi 100ms pichiye thake, read silently Primary theke serve hoy — user kokhonoi stale data dekhbe na, abar 99% read je gulo write er 1 second por ashe, shegulo fast replica thekei serve hobe!

### Example 2: Tuning Consistency Per Transaction in PostgreSQL 16 (SQL & Config)

PostgreSQL e shob transaction er jonno same durability ar consistency level force korar dorkar nei. `synchronous_commit` parameter ta session ba transaction level e dynamically change kora jay — jate payment ledger e `remote_apply` (linearizable read on sync standby) ar analytics log e `local` ba `off` use kora jay.

```sql
-- =========================================================================
-- PostgreSQL 16: Per-Transaction Consistency Tuning & Lag Diagnostics
-- Prerequisites: Primary configured with synchronous_standby_names = 'FIRST 1 (standby_az2, standby_az3)'
-- =========================================================================

-- 1. CRITICAL FINANCIAL WRITE: Strongest replica visibility (Linearizable reads on sync standby)
-- Blocks COMMIT until the sync standby has received, flushed, AND replayed the WAL.
-- Cost: +2ms to +5ms intra-region, +80ms to +150ms cross-region.
BEGIN;
SET LOCAL synchronous_commit = 'remote_apply';

UPDATE ledger_accounts
SET balance_cents = balance_cents - 5000,
    updated_at = NOW()
WHERE account_id = 'acc_98421'
  AND balance_cents >= 5000;

INSERT INTO ledger_entries (account_id, delta_cents, idempotency_key)
VALUES ('acc_98421', -5000, 'idem_ord_77410');

COMMIT;

-- 2. STANDARD USER WRITE: Durable on primary + standby disk (no failover data loss),
--    but standby replay happens asynchronously (~1-5ms later).
BEGIN;
SET LOCAL synchronous_commit = 'on';

UPDATE user_profiles
SET display_name = 'Tanvir Ahmed',
    updated_at = NOW()
WHERE user_id = 'usr_5021';

COMMIT;

-- 3. HIGH-VOLUME TELEMETRY / VIEW COUNTERS: Eventual durability (no WAL flush wait).
--    Up to 3x wal_writer_delay (~600ms) of events could be lost on crash, zero replica stall.
BEGIN;
SET LOCAL synchronous_commit = 'off';

INSERT INTO page_view_events (page_id, viewer_hash, viewed_at)
VALUES ('pg_consistency_models', 'h_9f82a1', NOW());

COMMIT;

-- 4. PRODUCTION OBSERVABILITY: Measure exact write, flush, and replay lag across replicas
SELECT
    application_name AS replica_name,
    sync_state,
    pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS replay_lag_bytes,
    EXTRACT(EPOCH FROM write_lag) * 1000  AS write_lag_ms,
    EXTRACT(EPOCH FROM flush_lag) * 1000  AS flush_lag_ms,
    EXTRACT(EPOCH FROM replay_lag) * 1000 AS replay_lag_ms
FROM pg_stat_replication
ORDER BY replay_lag_bytes DESC;
```

**Keno eta powerful:** `synchronous_commit = 'on'` dileo kintu replica theke read korle stale data aste pare, karon `'on'` shudhu standby er WAL disk e **flush** howa porjonto wait kore — standby er shared buffer e **apply** howa porjonto na! Replica theke linearizable read chaile `remote_apply` lagbe, kintu tar cost holo replica te kono heavy long-running analytics query replay block korle Primary er write o stall hoye jabe. Tai `remote_apply` shudhu dedicated OLTP standby te use korun, analytics replica te noy.

### Example 3: Consistency-Tunable Distributed Store Client (Go 1.22+)

Microservice e eki database (jemon DynamoDB ba custom Raft/Quorum KV store) theke alada endpoint er jonno alada consistency level dorkar hoy. Checkout endpoint e `ConsistencyStrong` (Linearizable), profile endpoint e `ConsistencySession` (Causal/RYW token), ar product catalog browse e `ConsistencyEventual` (lowest latency & half RCU cost).

```go
package kvstore

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// ConsistencyLevel maps business SLA requirements to backend read semantics.
type ConsistencyLevel string

const (
	ConsistencyStrong   ConsistencyLevel = "STRONG"   // Linearizable: routes to leader/quorum
	ConsistencySession  ConsistencyLevel = "SESSION"  // RYW + Monotonic Reads via session token
	ConsistencyEventual ConsistencyLevel = "EVENTUAL" // Local replica read, lowest latency & cost
)

const (
	strongReadTimeout   = 800 * time.Millisecond
	sessionReadTimeout  = 400 * time.Millisecond
	eventualReadTimeout = 150 * time.Millisecond
)

var ErrSessionTokenRequired = errors.New("session consistency requires a non-empty causal token")

// ReadRequest carries the key, requested consistency level, and optional causal token.
type ReadRequest struct {
	Key          string
	Consistency  ConsistencyLevel
	SessionToken string // Opaque vector clock or commit LSN from previous responses
}

// ReadResponse returns the payload along with the new causal token to persist in client session.
type ReadResponse struct {
	Value        []byte
	SessionToken string
	ServedRegion string
	StaleAllowed bool
}

type Client struct {
	baseURL    string
	httpClient *http.Client
}

func NewClient(baseURL string) *Client {
	return &Client{
		baseURL: baseURL,
		httpClient: &http.Client{
			Transport: &http.Transport{
				MaxIdleConnsPerHost: 64,
				IdleConnTimeout:     60 * time.Second,
			},
		},
	}
}

// Get enforces per-consistency timeout budgets and required causal headers before calling the store.
func (c *Client) Get(ctx context.Context, req ReadRequest) (*ReadResponse, error) {
	if req.Key == "" {
		return nil, errors.New("key must not be empty")
	}

	var timeout time.Duration
	switch req.Consistency {
	case ConsistencyStrong:
		timeout = strongReadTimeout
	case ConsistencySession:
		if req.SessionToken == "" {
			return nil, ErrSessionTokenRequired
		}
		timeout = sessionReadTimeout
	case ConsistencyEventual:
		timeout = eventualReadTimeout
	default:
		return nil, fmt.Errorf("unsupported consistency level: %q", req.Consistency)
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(
		reqCtx,
		http.MethodGet,
		fmt.Sprintf("%s/v1/items/%s", c.baseURL, req.Key),
		nil,
	)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}

	// Propagate consistency contract and causal dependency token to storage coordinator
	httpReq.Header.Set("X-Consistency-Level", string(req.Consistency))
	if req.SessionToken != "" {
		httpReq.Header.Set("X-Session-Token", req.SessionToken)
	}

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("kvstore get (%s): %w", req.Consistency, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("kvstore unexpected status %d for consistency %s", resp.StatusCode, req.Consistency)
	}

	buf := make([]byte, 0, 1024)
	tmp := make([]byte, 1024)
	for {
		n, readErr := resp.Body.Read(tmp)
		if n > 0 {
			buf = append(buf, tmp[:n]...)
		}
		if readErr != nil {
			break
		}
	}

	return &ReadResponse{
		Value:        buf,
		SessionToken: resp.Header.Get("X-Session-Token"),
		ServedRegion: resp.Header.Get("X-Served-Region"),
		StaleAllowed: req.Consistency == ConsistencyEventual,
	}, nil
}
```

**Production design insight:** Kheyal korun prottek consistency level er jonno **timeout budget** alada (`150ms` vs `400ms` vs `800ms`). Eventual read e 800ms wait korar kono mane hoy na — sheta fast fail kore fallback/cache e jawa uchit. Ulto dike, strong read e cross-AZ consensus er jonno ektu beshi headroom dorkar, kintu unbounded timeout dile cascade failure hobe.

## 5. System Designer's Trade-offs

Consistency model selection holo **correctness requirement vs latency/availability budget** er moddhe conscious trade-off. Nicher matrix ta interview ebong architecture review e decision neyar jonno direct reference:

| Consistency Model | Ordering Guarantee | Real-Time Bound | Available During Partition | Typical Multi-Region Read Latency | Typical Multi-Region Write Latency | Representative Systems |
|---|---|---|---|---|---|---|
| **Linearizability** | Global total order + recency | Yes | No (CP) | 70–220ms (quorum / remote leader) | 120–350ms (consensus RTT) | etcd, CockroachDB, Spanner, DynamoDB Strong Read |
| **Sequential Consistency** | Global total order + program order | No | No (for writes) | 2–10ms (local follower) | 100–250ms (global sequencer) | ZooKeeper default reads, single-partition Kafka |
| **Causal Consistency** | Happens-before partial order | No | Yes (AP — strongest AP model) | 2–10ms (local DC) | 2–15ms (local DC + async causal ship) | MongoDB Causal Sessions, Cosmos DB Session |
| **Session Guarantees (RYW + Monotonic)** | Per-client session order | No | Partial (primary fallback hurts RYW during partition) | 2–10ms normal, 80ms on primary fallback | 5–30ms (primary commit) | Postgres + LSN router, Cosmos DB Session, AWS Aurora |
| **Eventual Consistency** | Convergence when writes stop | No | Yes (AP) | 1–5ms (local replica / edge) | 1–10ms (local DC ACK) | Cassandra (`ONE`), DynamoDB Default, DNS, S3 (pre-2020) |

### When to Use Strong Consistency (Linearizability / Strict Serializability)
- **Financial Ledgers & Payment Double-Spend Prevention:** Account balance debit, wallet transfer, payment capture ([Payment System](/track-15-case-studies/10-payment-system)).
- **Inventory & Seat Reservations:** Last 10 concert tickets, airline seats, flash sale stock decrement ([Ticket Booking & Flash Sale](/track-15-case-studies/11-ticket-booking-flash-sale)).
- **Distributed Coordination & Metadata:** Leader election, distributed lock leases, service configuration, schema registry, unique username/email registration ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
- **Access Control & Security Revocation:** Password change, compromised API key revocation, RBAC permission downgrade — ekhane 30 second stale read mane security breach!

### When NOT to Use Strong Consistency
- **Global Low-Latency Read-Heavy Feeds:** Social media timeline, product catalog browsing, video view counts, like counters. Ekhane 150ms extra latency user conversion rate komiye dey, ar 2 second stale data te karo kichu jay ashe na.
- **Offline-First / Edge-Write Applications:** Collaborative editors, mobile shopping carts, IoT sensor ingestion — jekhane partition er moddheo write accept korte hobe.
- **High-Contention Single-Key Counters:** Global page-view counter e linearizable write korle consensus RTT ceiling e throughput crash korbe.

### Pros & Cons Across the Spectrum

**Strong Consistency (Linearizability):**
- **Pros:** Application code dead-simple; zero stale reads; impossible to violate invariants like uniqueness or non-negative balances.
- **Cons:** Cross-region latency 20x–50x beshi; minority partition unavailable (CP); hot-key write throughput capped by network RTT; higher cloud RCU/compute cost.

**Causal & Session Consistency (The Practical Sweet Spot):**
- **Pros:** 95% user-facing UX bug (disappearing edits, backward time-travel, reply-before-post) solve kore; local read latency ~5ms thake; causal consistency partition tolerant.
- **Cons:** Client ba API gateway te session token / LSN watermark propagate korte hoy; multi-device session (phone e write kore laptop e read) e token sync extra complexity ane.

**Eventual Consistency:**
- **Pros:** Lowest read/write latency (1–5ms); maximum availability during network splits; linear horizontal read scaling across regions.
- **Cons:** Stale reads, dirty UX, concurrent write conflicts (LWW silent data loss unless CRDTs/conflict resolution build kora hoy); subtle bugs debug kora nightmare.

### Alternatives & Hybrid Patterns
- **Read-After-Write Hybrid Routing:** Write ar immediate post-write reads Primary te, baki 98% reads async replicas te (Example 1 er pattern).
- **Bounded Staleness / Follower Reads with Closed Timestamps:** CockroachDB ar Google Spanner `AS OF SYSTEM TIME '-5s'` query support kore — 5 second purano consistent snapshot local region theke 3ms e read kora jay, consensus RTT charai!
- **CRDTs for Strong Eventual Consistency:** Shopping cart, presence counters, collaborative text e LWW er bodole CRDT use korle conflict-free convergence pawa jay ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

Distributed consistency bugs staging e pray-i dhora pore na, karon staging e replication lag 0.5ms ar traffic 5 RPS. Production e 10,000 RPS ar network jitter ashlei ei pitfalls gulo fire kore:

### Pitfall 1: Assuming Quorum `R + W > N` Guarantees Linearizability
- **Symptom:** Cassandra ba Dynamo-style store e `QUORUM` read/write (`R=2, W=2, N=3`) use korar poreo concurrent traffic e Client A new value `v2` dekhe, tar 5ms por Client B purano value `v1` dekhe.
- **Root Cause:** Ekta write `W=2` er moddhe Node 1 e reach koreche kintu Node 2 te packet drop hoye retry cholche (partial write). Client A `{Node 1, Node 3}` theke read kore `v2` pelo. Client B `{Node 2, Node 3}` theke read kore `v1` pelo. `R + W > N` shudhu overlap ensure kore — **non-monotonic partial writes** ar **sloppy quorums / hinted handoff** linearizability break kore dey.
- **Fix:** True linearizability lagle consensus-backed store (Raft/Paxos) othoba Cassandra Lightweight Transactions (Paxos LWT with `SERIAL` read) use korun; na hole explicit read-repair-before-return (ABD protocol) lagbe.

### Pitfall 2: Cache-Aside Destroying Database Linearizability
- **Symptom:** Database strongly consistent (PostgreSQL Primary / Spanner) howa shotteo user ra stale profile ba revoked permissions 10 minute dhore dekhche.
- **Root Cause:** Application DB te linearizable write koreche, kintu Redis cache-aside layer e concurrent read-miss + write-invalidation race condition e old DB value abar cache e write hoye geche ([Eviction & Invalidation](/track-07-caching/03-eviction-and-invalidation)). Overall system er consistency tar **weakest link** er soman!
- **Fix:** Critical security/financial paths e cache bypass korun, othoba versioned cache keys / fencing tokens / CDC-driven invalidation use korun jate purano DB read newer version ke overwrite korte na pare.

### Pitfall 3: Cross-Device Read-Your-Writes Failure
- **Symptom:** User desktop web app e profile photo update kore sathe sathe mobile app open korlo — purano photo dekhacche ar support ticket raise korlo.
- **Root Cause:** Session LSN watermark shudhu browser cookie ba local HTTP session header e store chilo; desktop ar mobile duita alada session!
- **Fix:** High-value user state er jonno watermark ta cookie er bodole `user_id` keyed low-latency Redis hash e store korun (TTL = 2x max expected replication lag, jemon 30s), jate user er shob device ek-i `minLsn` dekhe.

### Pitfall 4: Blindly Using `synchronous_commit = 'remote_apply'` on Analytics Replicas
- **Symptom:** Finance team ekta heavy 10-minute reporting query run korlo read replica te, ar sathe sathe production checkout API er writes freeze hoye 504 timeout dite shuru korlo!
- **Root Cause:** Replica te long-running query `VACUUM` / WAL replay ke lock conflict e block kore rekheche. Primary te `remote_apply` set thakay Primary prottek commit e oi replica er replay finish howar jonno wait korche — analytics query Primary OLTP traffic ke down kore dilo.
- **Fix:** `remote_apply` shudhu dedicated hot-standby OLTP replica te restrict korun; analytics/BI queries alada async replica te isolate korun (`hot_standby_feedback` ar `max_standby_streaming_delay` tune kore).

### Pitfall 5: Relying on Wall-Clock Timestamps (LWW) for Conflict Resolution
- **Symptom:** Active-active multi-region Cassandra/DynamoDB setup e user er recent edits randomly gayeb hoye purano version fire ashe.
- **Root Cause:** Server clocks NTP drift e 50ms–500ms skew thake ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)). Region B er clock 200ms aage thakle, Region B er purano write Region A er 100ms pore kora newer write ke Last-Write-Wins e silently overwrite kore dey.
- **Fix:** Concurrent updates loss-sensitive hole LWW avoid korun — Hybrid Logical Clocks (HLC), Version Vectors + application merge, CRDTs, othoba single-leader/Raft partitioning use korun.

### 1-Minute Cheat Sheet

- **Consistency Model** = distributed replicas e concurrent read/write visibility ar ordering contract (ACID er "C" theke completely alada).
- **Linearizability (Strong):** Single-copy illusion + real-time wall-clock recency; single-object property. Requires consensus (Raft/Paxos) + leader lease or ReadIndex; CP under partition.
- **Sequential Consistency:** Shobai ek-i global order dekhe + per-client program order preserved, kintu real-time clock bound nei (e.g. ZooKeeper default reads).
- **Causal Consistency:** Shudhu happens-before (`a -> b`) order preserved; concurrent ops diverge korte pare. **Strongest model ja network partition e AP thakte pare** (Vector Clocks / Lamport clusterTime diye track hoy).
- **Eventual Consistency:** Nuton write bondho hole shob replica eventually converge korbe; kono time bound ba ordering guarantee nei. Add CRDTs for **Strong Eventual Consistency**.
- **4 Session Guarantees (Client-Centric):** Read-Your-Writes (niyer edit dekha), Monotonic Reads (backward time-travel na howa), Monotonic Writes (niyer writes order e apply howa), Writes-Follow-Reads (reply er age parent post apply howa).
- **Linearizability vs Serializability:** Linearizability = single-object real-time recency; Serializability = multi-object transaction isolation; duita eksathe = **Strict Serializability** (e.g. Google Spanner).
- **Quorum Trap:** `R + W > N` ektai linearizability guarantee kore na (partial writes & sloppy quorums recency break kore).
- **Cost Reality:** Multi-region linearizability local eventual read er cheye 20x–50x higher latency (150ms+ vs 3ms), 2x DynamoDB RCU cost, ar Little's Law onujayi hot-key throughput severely cap kore.
- **Production Golden Rule:** Default to **Session Consistency (RYW + Monotonic Reads)** for user-facing apps, reserve **Linearizability** strictly for money, inventory, locks, and auth revocation, and use **Eventual / Bounded Staleness** for feeds and analytics.
