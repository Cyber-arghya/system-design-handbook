---
title: "CAP Theorem & PACELC"
description: "Formal CAP definitions, why pick-two is misleading, CP vs AP behavior in practice, PACELC latency vs consistency, and database classification."
---

# CAP Theorem & PACELC

> Distributed database choose korar shomoy sobai bole "CAP theke jekono duita choose koro" — kintu production e ei kothata half-truth. Ei module e amra dekhbo network partition e systems ashole ki kore, aar 99.9% normal time e PACELC kivabe latency ar consistency er trade-off control kore.

**Prerequisites:** [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [Replication](/track-05-database-internals-scaling/02-replication) · [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e duto data center ache — ekta Dhaka te (Node A), arekta Singapore e (Node B). Ekjon user tar wallet e 1,000 BDT balance rekheche, ar duto node e data replicated thake. Hothat ekdin submarine cable cut hoye Dhaka ar Singapore er moddhe network link break hoye gelo — duto server e running ache, CPU healthy, disk healthy, kintu ekjon arekjoner sathe kotha bolte parche na. Eitakei bole **network partition**.

Ekhon user Node A te giye 800 BDT withdraw korlo. Node A balance 200 BDT korlo, kintu Node B ke update pathate parlo na. Thik 2 second por, ekta retry ba mobile request Node B te gelo — balance check korte ba abar 800 BDT withdraw korte. Ekhon Node B er shamne shudhu duto rasta khola ache:

1. **Request reject kora (error return kora):** Node B bolbe, "Ami Node A er sathe sync korte parchi na, tai ami confirm na amar kache latest balance ache kina — ami request serve korbo na." Ete data accurate thaklo (**Consistency**), kintu user error pelo (**Availability** haralo).
2. **Stale data diye request serve kora:** Node B bolbe, "Amar kache 1,000 BDT lekha ache, ami request accept korchi." Ete system up thaklo (**Availability**), kintu user 1,000 BDT account theke 1,600 BDT withdraw kore fello (**Consistency** bhanglo).

Ei dilemma tai holo **CAP Theorem** er core intuition. Ekta simple bank branch analogy bhabun: duto branch er phone line kete geche. Ekjon customer Branch A te taka tule abar Branch B te giye taka tulte chailo. Branch B hoy withdrawal bondho rakhbe (CP), noyto risk niye purono ledger dekhe taka diye debe ar pore reconciliation korbe (AP).

Kintu ekta boro proshno theke jay: **network partition to 99.9% shomoy hoy na!** Normal din e jokhon Dhaka ar Singapore er link bhalo ache, tokhon ki kono trade-off nai? Oboshshoi ache. Dhaka theke Singapore e ekta network round-trip (RTT) korte ~45–55ms lage. Apni jodi prottek write e Singapore theke confirmation (synchronous replication) er jonno wait koren, tahole user er write latency 5ms theke bere 55ms+ hoye jabe. Ar jodi wait na kore locally acknowledge kore den (asynchronous replication), tahole latency 5ms thakbe, kintu Singapore node 50ms stale data dekhabe.

Ei normal-operation er trade-off ta CAP Theorem cover kore na — sheita explain kore **PACELC Theorem** (Daniel Abadi, 2012). Real production systems e — jemon Google Spanner, Amazon DynamoDB, Apache Cassandra, CockroachDB, etcd, ba PostgreSQL clusters — architecture decision nite gele CAP er cheye PACELC onek beshi practical framework. Ei concept na bujhle apni hoy payment system e double-spend bug anben, noyto simple product catalog e cross-region synchronous commit diye p99 latency 20ms theke 350ms e uthiye felben.

## 2. Architecture & Visual Diagram

Nicher diagram e dekha jacche kivabe ekta distributed data store **PACELC** decision tree follow kore — prothom branch holo jokhon network partition (P) ghote, ar ditiyo branch holo normal operation (E = Else) jokhon network completely healthy thake.

```mermaid
flowchart TD
    REQ["Client Read or Write Request"] --> CHECK{"Network Partition Active?"}

    CHECK -->|"Yes: Partition (P)"| P_CHOICE{"Partition Policy"}
    CHECK -->|"No: Normal Operation (E)"| E_CHOICE{"Normal Operation Policy"}

    P_CHOICE -->|"Reject minority requests"| CP["CP: Linearizable Consistency"]
    P_CHOICE -->|"Serve local replica state"| AP["AP: High Availability"]

    E_CHOICE -->|"Wait for quorum or sync replica"| EC["EC: Strong Consistency (Higher Latency)"]
    E_CHOICE -->|"Ack locally, replicate async"| EL["EL: Low Latency (Eventual Consistency)"]

    CP --> PC_EC["PC/EC: Spanner, CockroachDB, etcd, HBase"]
    AP --> PA_EL["PA/EL: Cassandra, DynamoDB Default, Riak"]
    AP --> PA_EC["PA/EC: MongoDB Majority, Yahoo PNUTS"]
    CP --> PC_EL["PC/EL: Tunable Follower Reads"]
```

Diagram ta duita critical reality clear kore:

1. **Left path (P — Partition):** Network split hole system ke hard choice nite hoy — minority side ke block kore **CP** maintain korbe (jemon Raft leader step-down), naki sob node e traffic serve kore **AP** thakbe (jemon Cassandra local write with hinted handoff) ar partition heal howar por conflict resolve korbe.
2. **Right path (E — Else):** 99.9% shomoy jokhon network healthy, tokhono system ke choose korte hoy: synchronous quorum wait kore **EC** guarantee korbe (extra network RTT pay kore), naki local node e fast response diye **EL** prioritize korbe (replication lag accept kore).

Notice korun, ekta system partition e ekta behavior ar normal time e arekta behavior rakhte pare — jemon **PA/EC** ba tunable systems jekhane single database cluster e per-query consistency level change kora jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Precise CAP Definitions (Gilbert & Lynch Formalization)

Eric Brewer 2000 shale PODC keynote e CAP conjecture propose koren, ar 2002 shale Seth Gilbert ar Nancy Lynch eta formally prove koren. Interview ar design review te sobcheye boro mistake hoy CAP er tin-ta letter ke casual meaning diye bhabay. Formal definitions exact ar khub strict:

- **C — Consistency (Linearizability / Atomic Consistency):** CAP er "C" mane ACID transaction er Consistency noy (ACID C holo application invariants jemon foreign key ba balance non-negative thaka; details dekhen [Transactions & Isolation](/track-04-relational-databases/03-transactions-and-isolation)). CAP er "C" mane specifically **Linearizability**: prottek read operation must return the value of the **most recent completed write** (or an error). Shob client ke emon feel hote hobe jeno puro distributed cluster e ektai single copy of data ache, ar prottek operation ekta atomic point in time e execute hoy. Consistency er aro level (Sequential, Causal, Eventual) nie detail ache [Consistency Models](/track-09-distributed-systems/03-consistency-models) e.
- **A — Availability (Total Availability on Non-Failing Nodes):** CAP er "A" mane 99.99% uptime SLA noy. Formal definition onujayi: **every request received by a non-failing node must result in a non-error response**, within a finite (unbounded) time. Mane jodi kono ekta single isolated node o alive thake ar client tar kache request pathay, shey error return korte parbe na — take valid data response ditei hobe. Jodi node timeout kore ba `503 Service Unavailable` dey, tahole shey CAP Availability violate korlo.
- **P — Partition Tolerance:** Network er duto node er moddhe **arbitrarily many messages dropped ba delayed** holeo system tar expected property (C or A) continue kore operate korbe. Asynchronous network e ekta node distinguish korte pare na je peer node crash koreche naki network packet drop koreche (details: [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals)).

**Formal Proof Intuition (4 steps):**
1. Dhorun duto node ache: `N1` ar `N2`, duto tei initial value `v0` store kora.
2. `N1` ar `N2` er moddhe network partition hoye gelo — tader moddhe kono message jete parche na.
3. Client 1 `N1` e `write(v1)` korlo. System jodi **Available (A)** hoy, tahole `N1` ke response "OK" ditei hobe (karon `N1` wait korte parbe na indefinitely partition heal howar jonno).
4. Ekhon Client 2 `N2` e `read()` korlo. System jodi **Available (A)** hoy, `N2` ke response ditei hobe. Kintu `N2` partition er karone `v1` payni, tai shey `v0` return korbe — ja **Linearizability (C)** break korlo.
5. Opposite dik theke, `N2` jodi `v0` return na kore error dey ba block thake, tahole **Availability (A)** break holo. Tai partition cholakalin C ar A eksathe possible noy.

### 3.2 Why "Pick Two of Three (CA, CP, AP)" Is Misleading

Popular blog post e Venn diagram dekhiye bola hoy "C, A, P er moddhe jekono duita choose koro — CA, CP, or AP." Eric Brewer nijei 2012 shale *"CAP Twelve Years Later: How the Rules Have Changed"* paper e explain korechen keno ei framing ta dangerous:

1. **You cannot sacrifice P in a distributed system:** Physical network kokhono 100% reliable noy. Switch reboot, BGP misconfiguration, fiber cut, NIC packet drop, ba Java/Go GC pause (stop-the-world 15 seconds) — sobi effective network partition create kore. Google, AWS, Meta sobar production e regular micro-partitions hoy. Tai "CA distributed database" bolte kichu nei. Single-node PostgreSQL ke "CA" bola jay shudhu ei karone je sheta distributed noy (konoi inter-node network link nei). Jodi apni multi-node PostgreSQL setup koren, partition hole take hoy CP (primary blocks waiting for sync standby) noyto AP/broken (split-brain dual primary) hotei hobe.
2. **CAP only applies during a partition:** Jokhon network healthy thake, system simultaneous C ar A dutoi dite pare. Partition rare — dhorun bochore 0.01% shomoy (~52 minutes). Baki 99.99% shomoy CAP theorem apnake kono guidance dey na.
3. **C and A are not binary all-or-nothing choices:** Real systems e partition binary noy, ar trade-off o continuous. Dhorun ekta 5-node cluster e 3 nodes ek pashe (majority) ar 2 nodes onno pashe (minority) alada hoye gelo. Ekta **CP** system (jemon Raft-based etcd) majority side er 3 ta node e **100% available** thake — shudhu minority side er 2 ta node writes/linearizable reads reject kore! Mane puro system down hoy na; shudhu minority partition availability haray.
4. **Different operations in the same system make different choices:** Ekta e-commerce app e user er cart add kora AP (eventual) hote pare, kintu checkout er payment deduction CP (linearizable) hote pare. Database level eo ek e cluster e per-query consistency tuning kora jay.
5. **Latency is inseparable from Availability:** Formal CAP theorem e response time bounded howar kotha bola hoyni, kintu production e ekta request 30 seconds hang hoye thakle client er kache sheta downtime (timeout error) er shoman. Real-world availability always includes a latency budget (SLO).

### 3.3 CP vs AP Systems in Practice

Partition ghotle CP ar AP system er bhitor step-by-step ki ghote, ta nicher sequence diagram e dekha jak:

```mermaid
sequenceDiagram
    participant C1 as Client 1
    participant N1 as Node A (Majority)
    participant N2 as Node B (Minority)
    participant C2 as Client 2

    Note over N1,N2: Network Partition cuts link between N1 and N2

    rect rgb(235, 245, 255)
        Note over C1,C2: CP System Behavior (Quorum Required)
        C1->>N1: Write key x = 42
        N1->>N1: Majority quorum reached (2 of 3)
        N1-->>C1: 200 OK (Committed)
        C2->>N2: Read key x (Linearizable)
        N2->>N2: Cannot verify leader lease or reach quorum
        N2-->>C2: 503 Unavailable (Fail Closed)
    end

    rect rgb(255, 245, 235)
        Note over C1,C2: AP System Behavior (Local Acceptance)
        C1->>N1: Write key x = 42
        N1-->>C1: 200 OK (Written locally + Hint queued)
        C2->>N2: Write key x = 99
        N2-->>C2: 200 OK (Divergent local write)
        Note over N1,N2: Partition heals -> Hinted handoff and conflict resolution
    end
```

**CP Systems in Practice (Consensus & Quorum):**
- **Mechanism:** Majority quorum (`floor(N/2) + 1`) use kore — jemon 3-node cluster e 2 nodes, 5-node cluster e 3 nodes. Consensus protocols jemon Raft ba Paxos ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) ensure kore je ek shomoy shudhu ekta partition side e leader thakte parbe.
- **Minority side behavior:** Isolated old leader tar lease expire hole ([Leader Election, Leases & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)) ba quorum heartbeat na pele step down kore. Reads ar writes fail-closed hoy (`ErrQuorumUnavailable` / `503`).
- **Examples:** etcd (Kubernetes state store), Apache ZooKeeper, Google Spanner, CockroachDB, TiKV, HBase.
- **Partition recovery:** Simple — minority nodes majority leader er log theke missing Raft/WAL entries replay kore catch up kore. Kono conflicting write merge korte hoy na.

**AP Systems in Practice (Leaderless / Multi-Master & Sloppy Quorums):**
- **Mechanism:** Leaderless Dynamo-style architecture ([Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)) jekhane jekono coordinator node write accept kore. Strict quorum (`W + R > N`) na mille **sloppy quorum** + **hinted handoff** use kore temporary healthy node e write store kore rakhe.
- **Minority side behavior:** Duto side e writes accept hoy. Ete **divergent state (siblings/conflicts)** create hoy — `N1` e `x = 42`, `N2` e `x = 99`.
- **Partition recovery (The hard part):** Partition heal hole **anti-entropy** (Merkle trees), **read repair**, ar **hinted handoff** run hoy. Conflict resolve korar jonno system use kore:
  - **LWW (Last-Write-Wins):** Wall-clock timestamp dekhe boro timestamp jite — kintu clock skew er karone silent data loss hote pare ([Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)).
  - **Version Vectors / Dotted Version Vectors:** Conflicting siblings client ke ferot dey application-level merge er jonno (jemon Amazon shopping cart union).
  - **CRDTs (Conflict-free Replicated Data Types):** Mathematical data structures ja automatically deterministic merge hoy ([Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)).

### 3.4 PACELC: Latency vs Consistency in Normal Operation

2012 shale Yale professor Daniel Abadi **PACELC** formulate koren CAP er biggest blind spot fix korar jonno:

> **If there is a Partition (P), how does the system trade off Availability (A) and Consistency (C); Else (E), when the system is running normally without partitions, how does the system trade off Latency (L) and Consistency (C)?**

PACELC er pichone physics er fundamental law kaaj kore: **speed of light**. Fiber optic cable e alor goti vacuum er ~67% (~200,000 km/s). Real network e router hops, serialization, ar TLS overhead shoho typical RTT numbers:

- **Same Availability Zone (same data center):** 0.2–0.5 ms
- **Cross-AZ (same region, e.g., us-east-1a to us-east-1b):** 1–2 ms
- **Cross-Region (intra-continent, e.g., US East to US West):** 60–75 ms
- **Inter-Continental (e.g., Singapore to Frankfurt or Virginia):** 150–250 ms

Ekhon math ta dekhun:
1. **EL (Else-Latency) path:** Client local replica te write korlo. Local disk/WAL flush (~1–3 ms) korei client ke `200 OK` diye dilo. Replication background e async hoy. User p99 latency pay **3–8 ms**, even multi-region setup e! Kintu replication lag (5ms–200ms) thakar karone onno region theke read korle **stale data** pabe (Eventual Consistency).
2. **EC (Else-Consistency) path:** Client write korle leader ke minimum majority replicas e log replicate kore disk sync (`fsync`) confirmation nite hobe before replying `200 OK`.
   - Same-region 3-AZ Raft cluster: 1 RTT (~2ms) + disk fsync (~3ms) = **5–10 ms** write latency.
   - Multi-region Raft cluster (US East + US Central + US West): leader ke minimum 1 remote region er ack lagbe -> **35–75 ms** minimum per write! Ar multi-round Paxos/2PC hole 2 RTT = **120–150 ms+**.
   - Linearizable read er jonno leader ke lease verify ba quorum heartbeat check korte hoy, ba Spanner er moto TrueTime commit-wait (typically ~7ms uncertainty window) korte hoy.

Ei karonei **PACELC** system design e eto valuable: apni jodi multi-region global app banan, tahole partition charai prottek normal din e apnake decide korte hobe — ami ki 5ms latency chai (EL) naki 80ms pay kore global linearizability chai (EC)?

### 3.5 Classifying Real Databases (Default vs Tunable Reality)

Modern databases ke ektai rigid box e fela bhul, karon beshirbhag production database **tunable**. Tobuo tader architecture default ar primary design philosophy onujayi amra PACELC e classify korte pari:

1. **PC/EC (Partition -> Consistency, Else -> Consistency):**
   - **Google Spanner & CockroachDB:** Multi-Raft consensus groups per range/shard ([NewSQL & Distributed SQL](/track-05-database-internals-scaling/05-newsql-distributed-sql)). Partition hole minority ranges unavailable hoy (PC). Normal time e writes Raft quorum wait kore (EC). *Tunable nuance:* CockroachDB te `AS OF SYSTEM TIME follower_read_timestamp()` use kore stale follower read kora jay (read path e EL behavior).
   - **etcd & ZooKeeper:** Strict Raft/ZAB consensus for metadata, service discovery, distributed locks. Partition e minority rejects (PC), normal time e linearizable quorum (EC).
   - **HBase:** Single RegionServer owns a key range; HDFS + ZooKeeper coordinates failover (PC/EC).
   - **PostgreSQL with Synchronous Replication (`synchronous_commit = remote_apply`):** Partition e sync standby unreachable hole primary commit hang kore (PC). Normal time e commit standby apply howa porjonto wait kore (EC).

2. **PA/EL (Partition -> Availability, Else -> Latency):**
   - **Apache Cassandra & ScyllaDB (default/typical `ONE` or `LOCAL_QUORUM`):** Leaderless ring architecture ([Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)). Partition e local nodes write accept kore (PA). Normal time e low latency prioritized (EL). *Tunable nuance:* `QUORUM` read + `QUORUM` write (`R + W > N`) dile normal operation e stronger consistency (EC-like, though still not strictly linearizable without Lightweight Transactions / Paxos).
   - **Amazon DynamoDB (default reads):** Default read `ConsistentRead: false` random replica theke serve kore low latency er jonno (EL); cross-region Global Tables async active-active replicate kore (PA/EL). *Tunable nuance:* Single-region strong read (`ConsistentRead: true`) leader replica theke serve kore (EC behavior; see [Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb)).
   - **Riak & CouchDB:** Classic AP stores with vector clocks / revision trees and local-first availability.

3. **PA/EC (Partition -> Availability, Else -> Consistency):**
   - **MongoDB (default primary writes + majority, with secondary read option):** Single primary per replica set ([Document Databases & MongoDB](/track-06-nosql-specialized-stores/03-document-databases-mongodb)). Normal time e writes primary te giye `w: "majority"` wait korle EC behavior dey. Partition e jodi `readPreference: secondary` ar `w: 1` allow kora hoy, stale reads/writes possible (PA-leaning); abar `w: "majority"` + `readConcern: "linearizable"` use korle strict **PC/EC** hoye jay!
   - **Yahoo PNUTS (Sherpa):** Famous textbook PA/EC example — per-record master handles ordered timeline consistency in normal operation (EC), kintu partition e local replicas stale reads serve korte pare (PA).

4. **PC/EL (Partition -> Consistency, Else -> Latency):**
   - Rare as a strict default, karon je system partition e availability sacrifice kore consistency bachate, shey normal time eo general-purpose inconsistency chay na. Tobuo hybrid configs e eta dekha jay — jemon **PostgreSQL async replication with fencing/failover manager (Patroni + etcd)**: partition e old primary fenced hoye stop hoye jay (split-brain prevent kore -> PC-style write safety), kintu normal operation e async replication (`synchronous_commit = off` or `local`) use kore low write latency pay (EL) ar read replicas e eventual consistency accept kore.

## 4. Practical Examples (Code / SQL / Config)

Real production e CAP/PACELC shudhu theory noy — database config ar application code e explicitly encode korte hoy. Niche tin-ta production-style example dewa holo: PostgreSQL 16 per-transaction PACELC tuning, TypeScript DynamoDB tunable read/write router, ar Go quorum coordinator comparing CP vs AP partition behavior.

### Example 1: PostgreSQL 16 — Switching Between EC and EL Per Transaction

PostgreSQL e server-level config e synchronous replication enable kore rakha jay, kintu prottek transaction e `SET LOCAL synchronous_commit` diye apni per-use-case EC (payment ledger) ba EL (clickstream/audit log) choose korte paren.

```sql
-- postgresql.conf (Primary node settings for 3-node cluster: primary + standby_a + standby_b)
-- Quorum-based synchronous replication: wait for ANY 1 of 2 standbys (protects against 1 standby failure)
-- synchronous_standby_names = 'ANY 1 (standby_a, standby_b)'

-- =============================================================================
-- CASE A: PC/EC Behavior — Financial Ledger Transfer
-- Guarantees read-after-write consistency across primary and sync standby.
-- Trade-off: Adds cross-AZ RTT (~2ms) or cross-region RTT (~50ms), and blocks
--            if BOTH standbys are partitioned/unreachable (prioritizing C over A).
-- =============================================================================
BEGIN;
-- remote_apply waits until a sync standby has received, flushed, AND applied the WAL
SET LOCAL synchronous_commit = 'remote_apply';
-- Prevent indefinite hangs during a total partition by enforcing a bounded lock/statement timeout
SET LOCAL statement_timeout = '3000ms';

UPDATE ledger_accounts
SET balance_cents = balance_cents - 50000,
    updated_at = NOW()
WHERE account_id = 'acc_1001'
  AND balance_cents >= 50000;

INSERT INTO ledger_entries (tx_id, account_id, delta_cents, created_at)
VALUES ('tx_9f81a2', 'acc_1001', -50000, NOW());

COMMIT;

-- =============================================================================
-- CASE B: EL Behavior — High-Throughput Analytics / Activity Event
-- Prioritizes sub-millisecond latency over durability/replica consistency.
-- Trade-off: Up to wal_writer_delay (~200ms) of recent events can be lost on crash,
--            and read replicas will lag behind asynchronously.
-- =============================================================================
BEGIN;
-- 'off' returns COMMIT immediately before local WAL fsync or standby ack
SET LOCAL synchronous_commit = 'off';

INSERT INTO user_activity_events (event_id, user_id, event_type, occurred_at)
VALUES ('evt_77c01b', 'usr_402', 'product_viewed', NOW());

COMMIT;
```

**Banglish Explanation:** Ekhane dekhen ekta single PostgreSQL cluster ei amra PACELC er duto mode use korchi. `synchronous_standby_names = 'ANY 1 (standby_a, standby_b)'` set korar karone ekta standby down holeo cluster available thake, kintu duto standby e partition hoye gele Case A (`remote_apply`) 3 second por `statement_timeout` e fail-closed hobe (CP behavior). Onnodike Case B (`synchronous_commit = 'off'`) local commit fast return kore (EL behavior), jate product view logging er jonno user ke 50ms wait korte na hoy.

### Example 2: TypeScript (Node.js 20+) — Tunable PACELC Client for DynamoDB

AWS DynamoDB default e **EL** (eventually consistent reads: ~5ms, half the RCU cost), kintu `ConsistentRead: true` dile single-region **EC** (strongly consistent read from storage leader, 2x RCU cost) dey. Niche ekta production-ready repository class dewa holo ja operation criticalness onujayi consistency mode ar partition fallback policy select kore.

```ts
import {
  DynamoDBClient,
  GetItemCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";

export type ConsistencyTier = "STRONG_EC" | "EVENTUAL_EL";

interface BalanceRecord {
  accountId: string;
  balanceCents: number;
  version: number;
}

const STRONG_READ_TIMEOUT_MS = 1_500;
const EVENTUAL_READ_TIMEOUT_MS = 400;
const TABLE_NAME = "wallet_accounts";

export class WalletRepository {
  constructor(private readonly client: DynamoDBClient) {}

  /**
   * Fetches account balance with explicit PACELC intent.
   * - STRONG_EC: Used before checkout/withdrawal (fail-closed on partition/timeout).
   * - EVENTUAL_EL: Used for dashboard/header display (low latency, lower RCU cost).
   */
  async getBalance(
    accountId: string,
    tier: ConsistencyTier
  ): Promise<BalanceRecord | null> {
    const isStrong = tier === "STRONG_EC";
    const timeoutMs = isStrong
      ? STRONG_READ_TIMEOUT_MS
      : EVENTUAL_READ_TIMEOUT_MS;

    const command = new GetItemCommand({
      TableName: TABLE_NAME,
      Key: { account_id: { S: accountId } },
      ConsistentRead: isStrong,
    });

    try {
      const response = await this.client.send(command, {
        abortSignal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.Item) {
        return null;
      }

      return this.mapItem(response.Item);
    } catch (error) {
      // CP policy: Never silently downgrade a STRONG_EC financial read to stale data.
      if (isStrong) {
        throw new Error(
          `Strong consistency read failed for account ${accountId}: fail-closed`,
          { cause: error }
        );
      }

      // EL/AP policy: Dashboard display can degrade gracefully to cached/fallback UI.
      console.warn(
        `Eventual read timed out for account ${accountId}; caller should degrade`,
        error
      );
      return null;
    }
  }

  /**
   * Optimistic concurrency write using DynamoDB transactions (EC behavior).
   * Rejects stale writes via version check to prevent double-spend.
   */
  async debitBalance(
    accountId: string,
    amountCents: number,
    expectedVersion: number
  ): Promise<void> {
    if (amountCents <= 0) {
      throw new Error("Debit amount must be positive");
    }

    const command = new TransactWriteItemsCommand({
      TransactItems: [
        {
          Update: {
            TableName: TABLE_NAME,
            Key: { account_id: { S: accountId } },
            UpdateExpression:
              "SET balance_cents = balance_cents - :amt, version = version + :inc",
            ConditionExpression:
              "balance_cents >= :amt AND version = :expectedVer",
            ExpressionAttributeValues: {
              ":amt": { N: String(amountCents) },
              ":inc": { N: "1" },
              ":expectedVer": { N: String(expectedVersion) },
            },
          },
        },
      ],
    });

    await this.client.send(command, {
      abortSignal: AbortSignal.timeout(STRONG_READ_TIMEOUT_MS),
    });
  }

  private mapItem(item: Record<string, AttributeValue>): BalanceRecord {
    return {
      accountId: item.account_id?.S ?? "",
      balanceCents: Number(item.balance_cents?.N ?? "0"),
      version: Number(item.version?.N ?? "0"),
    };
  }
}
```

**Banglish Explanation:** Notice korun ekhane error handling policy duita tier er jonno alada. Jokhon checkout er age `STRONG_EC` diye balance pora hoy, network partition ba timeout hole code explicitly **fail-closed** kore exception throw kore — kokhono silently `ConsistentRead: false` e fallback kore na (karon stale balance diye checkout korle double-spend hobe). Kintu dashboard header e balance dekhanor jonno `EVENTUAL_EL` use korche — fast 400ms timeout, half DynamoDB cost, ar error hole graceful degradation.

### Example 3: Go (1.22+) — Quorum Coordinator Demonstrating CP vs AP Partition Handling

Ei Go code ta dekhay ekta distributed KV coordinator er bhitore **CP (strict quorum)** ar **AP (sloppy quorum with hinted handoff)** er structural difference exactly kothay.

```go
package quorum

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

// ConsistencyMode selects partition behavior for write operations.
type ConsistencyMode string

const (
	ModeCP ConsistencyMode = "CP_STRICT_QUORUM"
	ModeAP ConsistencyMode = "AP_HINTED_HANDOFF"

	DefaultWriteTimeout = 800 * time.Millisecond
)

var ErrQuorumUnavailable = errors.New("strict quorum unavailable during partition")

type Record struct {
	Key       string
	Value     string
	Timestamp int64
}

type ReplicaClient interface {
	ID() string
	Write(ctx context.Context, rec Record) error
}

type HintStore interface {
	EnqueueHint(targetNodeID string, rec Record) error
}

type Coordinator struct {
	replicas  []ReplicaClient
	hintStore HintStore
	writeQ    int // W: minimum acks required for strict quorum
}

func NewCoordinator(replicas []ReplicaClient, hints HintStore) (*Coordinator, error) {
	if len(replicas) == 0 {
		return nil, errors.New("at least one replica is required")
	}
	majority := (len(replicas) / 2) + 1
	return &Coordinator{
		replicas:  replicas,
		hintStore: hints,
		writeQ:    majority,
	}, nil
}

// Put writes a record across replicas and applies either CP or AP policy on partial failure.
func (c *Coordinator) Put(ctx context.Context, rec Record, mode ConsistencyMode) error {
	writeCtx, cancel := context.WithTimeout(ctx, DefaultWriteTimeout)
	defer cancel()

	type writeResult struct {
		nodeID string
		err    error
	}

	results := make(chan writeResult, len(c.replicas))
	var wg sync.WaitGroup

	for _, replica := range c.replicas {
		wg.Add(1)
		go func(r ReplicaClient) {
			defer wg.Done()
			err := r.Write(writeCtx, rec)
			results <- writeResult{nodeID: r.ID(), err: err}
		}(replica)
	}

	go func() {
		wg.Wait()
		close(results)
	}()

	acked := 0
	var failedNodes []string

	for res := range results {
		if res.err == nil {
			acked++
		} else {
			failedNodes = append(failedNodes, res.nodeID)
		}
	}

	// Normal case (no partition) or majority side reached: both CP and AP succeed.
	if acked >= c.writeQ {
		c.queueHints(failedNodes, rec)
		return nil
	}

	// Partition detected: majority quorum could NOT be reached.
	if mode == ModeCP {
		// Fail closed: protect linearizability / consistency at the cost of availability.
		return fmt.Errorf("%w: got %d/%d acks", ErrQuorumUnavailable, acked, c.writeQ)
	}

	// ModeAP: Accept the write if at least 1 local replica persisted it, and queue hints
	// for unreachable peers to replay once the network partition heals.
	if acked >= 1 {
		c.queueHints(failedNodes, rec)
		return nil
	}

	return fmt.Errorf("all %d replicas unreachable for key %s", len(c.replicas), rec.Key)
}

func (c *Coordinator) queueHints(nodeIDs []string, rec Record) {
	if c.hintStore == nil {
		return
	}
	for _, id := range nodeIDs {
		_ = c.hintStore.EnqueueHint(id, rec)
	}
}
```

**Banglish Explanation:** Ei coordinator e dhorun 3 ta replica ache, tai majority quorum `writeQ = 2`. Network partition e jodi shudhu 1 ta local replica reachable thake (`acked == 1`), tokhon `ModeCP` directly `ErrQuorumUnavailable` return kore write reject korbe — mane **C over A**. Kintu `ModeAP` oi 1 ta ack kei success bole client ke `200 OK` dibe, ar unreachable 2 ta node er jonno `HintStore` e hint queue kore rakhbe jate partition heal hole data sync hoye jay — mane **A over C**. Note: real CP consensus system (jemon Raft) e partial write rollback/uncommitted log handling o thake, tai simple quorum write ekai full linearizability dey na (Pitfall 2 te eta detail e ache).

## 5. System Designer's Trade-offs

Real databases ar storage architectures compare korar shomoy default PACELC class er pashapashi tader tunable knobs ar normal-case latency profile dekha khub dorkar:

| Database / System | CAP (During P) | PACELC Class | Normal Write Latency (Multi-AZ / Multi-Region) | Tunable Consistency Controls | Best-Fit Use Cases |
|---|---|---|---|---|---|
| **Google Spanner / CockroachDB** | CP | PC/EC | 5–15ms (Multi-AZ) / 60–150ms (Multi-Region) | Stale follower reads (`AS OF SYSTEM TIME`) | Global financial ledgers, inventory, multi-region SQL |
| **etcd / ZooKeeper** | CP | PC/EC | 3–10ms (Same-Region 3-AZ) | Serializable (stale) local reads in etcd | Kubernetes state, leader election, distributed config/locks |
| **PostgreSQL (Sync Quorum)** | CP | PC/EC | 2–8ms (Multi-AZ) / 50–120ms (Cross-Region) | Per-tx `synchronous_commit` (`remote_apply`, `local`, `off`) | Core OLTP, banking, order management |
| **PostgreSQL (Async Standby)** | AP-risk (Failover loss) | PA/EL (or PC/EL with fencing) | 1–4ms (Local WAL flush) | Promote lag limits, Patroni fencing | Standard web apps tolerating RPO of seconds |
| **Apache Cassandra / ScyllaDB** | AP | PA/EL | 2–8ms (`LOCAL_ONE` / `LOCAL_QUORUM`) | Per-query CL: `ONE`, `QUORUM`, `ALL`, Paxos LWT | IoT telemetry, chat history, time-series, write-heavy feeds |
| **Amazon DynamoDB** | AP (Global Tables) / CP-like (Single Region) | PA/EL (default) / Tunable EC | 3–10ms (Single Region) | `ConsistentRead: true/false`, `TransactWriteItems` | Serverless OLTP, session stores, shopping carts, gaming |
| **MongoDB (Replica Set)** | Tunable (PC or PA) | PC/EC (default `w:majority`) | 3–12ms (Multi-AZ) | `writeConcern` (`1`, `majority`), `readConcern` (`local`, `majority`, `linearizable`) | Product catalogs, CMS, user profiles, flexible documents |

### When to use CP (PC/EC)
- **Financial & Monetary Systems:** Account balances, payment ledgers, double-entry bookkeeping ([Payment System](/track-15-case-studies/10-payment-system)) — jekhane double-spend ba lost transfer business-ending bug.
- **Scarce Inventory & Booking:** Flight seats, concert tickets, flash sale stock counters — overselling er cheye temporary 503 error acceptable.
- **Coordination & Metadata:** Leader election, distributed locks, cluster membership, service discovery (etcd, ZooKeeper) — split-brain hole pura cluster corrupt hoy.

### When to use AP (PA/EL)
- **High-Throughput User Engagement:** Likes, view counts, social feeds, notifications, watch history — 200ms stale data kono user notice korbe na, kintu "Service Unavailable" dekhaile bounce korbe.
- **Shopping Carts & User Preferences:** Amazon Dynamo paper er classic example — user jeno shobshomoy cart e item add korte pare; partition e duplicate item thakle checkout er shomoy merge kora jay.
- **Global Low-Latency Edge Telemetry:** IoT sensor ingestion, analytics events, ad impressions — write latency 5ms er niche rakha ar 99.99% ingestion uptime critical.

### When NOT to use
- **Do NOT use PC/EC everywhere by default:** Global multi-region app e jodi shob table e synchronous cross-region Raft/Paxos den, p99 write latency 150ms+ hobe ar network jitter e cascading timeouts trigger hobe.
- **Do NOT use PA/EL for invariant-critical state:** Unique username reservation, coupon single-use enforcement, ba wallet balance deduction e LWW/eventual consistency use korle race conditions ar silent data overwrites hobe.

### Pros & Cons

**PC/EC (CP + Strong Normal Consistency):**
- **Pros:** Simple application logic (no conflict resolution code), zero stale reads, strict invariants preserved, clean partition recovery.
- **Cons:** Higher write latency (especially cross-region), minority partition downtime, throughput bottlenecked by consensus leader/quorum RTT.

**PA/EL (AP + Low Normal Latency):**
- **Pros:** Ultra-low read/write latency (local node response), survives severe multi-region partitions without dropping writes, linear horizontal write scaling.
- **Cons:** Complex conflict resolution (CRDTs, vector clocks, LWW data loss risk), stale reads, harder debugging and testing for edge-case anomalies.

### Alternatives & Hybrid Patterns
- **Domain-Split Consistency (Recommended in 2025+ systems):** Single system ke blind "CP" or "AP" na baniye data domain bhag korun — payment/inventory CP store e (PostgreSQL/CockroachDB), ar catalog/sessions/activity PA/EL store e (DynamoDB/Cassandra/Redis).
- **Local Consistency + Async Global Reconciliation:** Regional CP clusters (jemon EU cluster, US cluster) user data home-region e strongly consistent rakhe (low 5ms RTT), ar cross-region analytics/backups async e sync hoy.
- **Saga Pattern & Compensating Transactions:** Distributed microservices e strict cross-service CP lock (2PC) avoid kore eventual consistency + compensating rollback use kora ([Distributed Transactions & Sagas](/track-09-distributed-systems/07-distributed-transactions-sagas)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Treating a "CA" RDBMS Cluster as Partition-Proof (Split-Brain)
- **Symptom:** Network blip hoye primary ar standby alada hoye gelo; automated failover script standby ke new primary promote korlo, kintu old primary tokhono traffic receive korche. Duto primary tei 4 minute dhore different writes gelo — data permanently diverged.
- **Root cause:** Engineer bhebeche traditional RDBMS "CA", tai network partition er jonno proper fencing (STONITH / lease-based consensus like Patroni + etcd) configure koreni.
- **Fix:** Multi-node RDBMS failover e oboshshoi external consensus store (etcd/Consul/ZooKeeper) diye **fencing token** ar lease timeout configure korun, jate isolated old primary immediately read-only mode e chole jay ba shutdown hoy before new primary accepts writes.

### Pitfall 2: Assuming `W + R > N` Guarantees Linearizability
- **Symptom:** Cassandra cluster e `N = 3`, `W = QUORUM (2)`, `R = QUORUM (2)` set korar poreo client ekta write er 50ms por purono value read korlo, ba ekta failed/timed-out write later magically appear korlo!
- **Root cause:** Simple Dynamo-style quorum (`W + R > N`) **linearizability guarantee kore na** duto karone: (1) Sloppy quorum / hinted handoff off-replica node e write rakhle read quorum seta miss korte pare; (2) Partial write (1 of 3 node e written, coordinator timed out ar client ke error dilo) read-repair na howa porjonto ek client ke new value ar arek client ke old value dekhate pare (non-linearizable).
- **Fix:** Strict linearizability lagle consensus-backed database (Spanner, CockroachDB, etcd) ba Cassandra Lightweight Transactions (Paxos) use korun; `W + R > N` ke "tunable strong-ish consistency" hishebe treat korun, strict CAP "C" hishebe noy.

### Pitfall 3: Accidental Cross-Region Latency Explosion from Sync Replication
- **Symptom:** Multi-region Disaster Recovery (DR) enable korar por API p99 latency 18ms theke hothat 240ms e jump korlo, ar connection pool exhausted hoye `504 Gateway Timeout` shuru holo.
- **Root cause:** Zero-RPO (RPO = 0) pabar jonno primary (us-east-1) theke DR standby (eu-west-1, ~85ms RTT) e synchronous replication (`PC/EC`) on kora hoyeche. Prottek DB commit e extra 85–170ms block thakay connection pool hold time 10x bere geche.
- **Fix:** Synchronous replication **same-region multi-AZ** (1–2ms RTT) e limit rakhun; cross-region DR er jonno async replication (`EL`, RPO ~1–5s) use korun, othoba multi-region active-active lagle geo-partitioning (user data pin to nearest region) implement korun.

### Pitfall 4: Even-Number Node Counts in CP Clusters
- **Symptom:** High availability baranor jonno 3-node etcd/CockroachDB cluster ke 4-node e upgrade kora holo — kintu ekta data center rack fail koray (2 nodes lost) pura cluster write-frozen hoye gelo!
- **Root cause:** Majority quorum formula `floor(N/2) + 1`. 3-node cluster e quorum = 2 (tolerates 1 failure). 4-node cluster e quorum = 3 (still tolerates only **1** failure — fault tolerance ekdomi bareni, borong extra replication overhead ar failure surface bereche!). Ar 2-node CP cluster tolerates **0** failures.
- **Fix:** Consensus/CP clusters shobshomoy **odd number** of voting nodes e deploy korun: **3 nodes** (tolerates 1 failure) ba **5 nodes** (tolerates 2 failures). Duto AZ thakle 3rd AZ e ekta lightweight tie-breaker/arbiter node rakhun.

### Pitfall 5: Using LWW (Last-Write-Wins) Without Considering Clock Skew
- **Symptom:** AP system (Cassandra/DynamoDB Global Tables) e user tar profile address update korlo, kintu 2 second por purono address abar fire ashlo — silent data loss.
- **Root cause:** LWW conflict resolution relies on physical wall-clock timestamps (`NTP`). Server B er clock jodi Server A er cheye 150ms aage thake, tahole Server B er purono write boro timestamp niye Server A er notun write ke silently overwrite kore debe.
- **Fix:** Critical mutable data te LWW avoid korun; conflict resolution er jonno Causal Context / Version Vectors, CRDTs, ba append-only immutable event logs (ja merge korle kono event haray na) use korun.

### 1-Minute Cheat Sheet

- **Formal CAP:** **C** = Linearizability (not ACID C), **A** = Every non-failing node returns a non-error response (not 99.99% SLA), **P** = System survives arbitrary network message loss/delay.
- **"Pick 2 of 3" is a myth:** Real networks always partition, so **P is mandatory**. The real CAP choice during a partition is **CP vs AP**, not CA.
- **CP means majority stays up:** A 5-node Raft/etcd cluster during a 3-vs-2 split remains 100% available on the 3-node majority side; only the 2-node minority fails closed.
- **PACELC completes the picture:** **If P -> A or C; Else (99.9% normal time) -> L (Latency) or C (Consistency)**. Speed-of-light RTT forces the E-side trade-off.
- **Rule of thumb RTT numbers:** Same-AZ ~0.5ms, Cross-AZ ~1–2ms, Cross-Region (US) ~70ms, Inter-Continental ~150–250ms — sync quorum pays at least 1 RTT per write.
- **Real database defaults:** **PC/EC** = Spanner, CockroachDB, etcd, ZooKeeper, HBase; **PA/EL** = Cassandra, ScyllaDB, DynamoDB default, Riak; **PA/EC** = Yahoo PNUTS, hybrid MongoDB configs.
- **Modern DBs are tunable per operation:** PostgreSQL (`SET LOCAL synchronous_commit`), DynamoDB (`ConsistentRead`), MongoDB (`readConcern`/`writeConcern`), Cassandra (`LOCAL_QUORUM` vs `ONE`).
- **`W + R > N` is NOT strict linearizability:** Without consensus (Raft/Paxos) or strict read-repair blocking, partial writes and sloppy quorums can still expose stale or torn reads.
- **Odd voting nodes for CP:** Deploy 3 (tolerates 1) or 5 (tolerates 2) voting nodes — 2 or 4 nodes give zero extra fault tolerance over 1 or 3.
- **Design by domain, not dogma:** Use CP/EC for money, inventory, and locks; use AP/EL for feeds, metrics, carts, and caches.
