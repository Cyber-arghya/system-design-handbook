---
title: "Quorums, Gossip & Failure Detection"
description: "Master quorum reads and writes, sloppy quorums, Merkle tree anti-entropy, gossip protocols, SWIM membership, and phi-accrual failure detection."
---

# Quorums, Gossip & Failure Detection

> Single leader chara ekta 500-node distributed cluster kibhabe data consistent rakhe, notun node discover kore, ar kon node mara geche ta false alarm chara bujhe? Ei module e leaderless coordination er sobcheye core building blocks — Quorums, Gossip, SWIM, ar Phi-Accrual Failure Detection — deep-dive kore shikhben.

**Prerequisites:** [Distributed Systems Fundamentals](/track-09-distributed-systems/01-distributed-systems-fundamentals) · [CAP Theorem & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) · [Consistency Models](/track-09-distributed-systems/03-consistency-models) · [Conflict Resolution & CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform er shopping cart service 120 ta server er ekta cluster e cholche — Apache Cassandra ba Amazon DynamoDB er moto leaderless architecture e. Ekhane kono single primary node nei jekhane sob write jabe. Prottekta key er copy `N = 3` ta node e replicate kora hoy. Ekhon dui dhoroner real-world problem sathe sathe samne ashe:

1. **Data Consistency without a Leader:** Ekta node network glitch er karone 15 second er jonno unreachable hoye gelo. Ei shomoye user cart e ekta item add korlo. Write ta baki 2 ta healthy node e gelo, kintu down node ta miss korlo. Pore jokhon oi node ta phire ashbe, tokhon user read korle purono (stale) data pabe na to? Ar jodi ekshathe 2 ta node down hoye jay, system ki write reject korbe naki availability dhore rakhbe?
2. **Cluster Membership & Failure Detection at Scale:** 120 ta node (ba 2,000 ta node) ekta cluster e thakle prottekta node kibhabe janbe kon peer alive ar kon peer crash koreche? Jodi sobai sobaike prottek second e ping kore, tahole `O(N^2)` message explosion hobe — 1,000 node e prottek second e 1 million heartbeat packet! R fixed timeout (jemon "5 second reply na dile node dead") use korle ekta 6-second JVM Garbage Collection pause ba brief network spike puro cluster e false failover storm toiri korbe.

### A Simple Analogy

Bhabun apni ekta 5-jon er committee te decision nicchen, kintu committee er kono fixed chairman nei:
- **Quorum (`R + W > N`):** Kono decision pass korte hole kompokkhe 3 jon (`W = 3`) ke sign korte hobe. Pore jodi keu latest decision jante chay, she jekono 3 jon (`R = 3`) ke jiggesh korbe. Pigeonhole principle onujayi, oi 3 jon er moddhe kompokkhe 1 jon definitely latest decision e sign korechilo.
- **Sloppy Quorum & Hinted Handoff:** Committee er 2 jon member busy thakle, emergency te apni pasher room er colleague er kache ekta sticky note (hint) rekhe ashben — "bhai, Rahim phire ele ei note ta diye dio".
- **Gossip Protocol:** Office e ekta news spread korar jonno apni 500 jon ke alada email na kore shudhu random 3 jon ke bolen; tara abar random 3 jon ke bole. Koyek second er moddhe puro office jene jay.
- **Phi-Accrual Failure Detector:** Apnar bondhu protidin 9:00 AM e message dey, majhe majhe 9:05 AM hoy. 9:06 AM e message na ashle apni bhabben na she hariye geche — apni shudhu ektu suspicious hoben. Kintu 10:30 AM hoye gele apnar suspicion score eto bere jabe je apni dhore neben kichu ekta somossa hoyeche.

### What Breaks Without These Mechanisms

- **Without Quorums:** Client ekta replica te write korbe ar arekta lag-thaka replica theke read korbe, fole read-your-writes guarantee bhenge jabe ar silent data loss hobe.
- **Without Anti-Entropy & Read Repair:** Temporary outage er pore replica gulor moddhe silent divergence (bit rot, missed writes) jomte thakbe, ja konodin heal hobe na.
- **Without Gossip & SWIM:** Centralized coordinator (jemon single registry) bottleneck hoye jabe, ba all-to-all heartbeats cluster size 200 cross korlei network bandwidth ar CPU kheye felbe.
- **Without Adaptive Failure Detection:** Static timeout diye cloud environment e erratic network jitter handle kora jay na — false positives unnecessary data rebalancing (re-sharding gigabytes of data) trigger kore, ja cascading outage ghotay.

Real-world production systems jemon **Apache Cassandra**, **ScyllaDB**, **Amazon Dynamo**, **Riak**, **HashiCorp Consul (Serf)**, **Redis Cluster**, ar **CockroachDB** (gossip layer for node discovery) prottekei ei pattern gulor combination use kore. Leader-based replication er sathe tulona bujhte [Database Replication](/track-05-database-internals-scaling/02-replication) ar strict consensus er jonno [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos) dekhte paren.

## 2. Architecture & Visual Diagram

<QuorumVisualizer />

Nicher diagram e dekhen kibhabe ekta leaderless cluster e **Coordinator** node client request handle kore: normal path e strict quorum write hoy, node failure er shomoye sloppy quorum + hinted handoff kaj kore, ar background e **Gossip + SWIM + Phi-Accrual** layer sob node er liveness monitor kore.

```mermaid
flowchart LR
    Client["Client Application"] --> Coord["Coordinator Node"]

    subgraph Ring["Preference List (N = 3 Replicas)"]
        N1["Node A (Healthy)"]
        N2["Node B (Healthy)"]
        N3["Node C (Unreachable)"]
    end

    subgraph Fallback["Sloppy Quorum Fallback"]
        N4["Node D (Hint Store)"]
    end

    subgraph Health["Membership & Failure Layer"]
        Gossip["Gossip / SWIM Protocol"]
        Phi["Phi-Accrual Detector"]
        Merkle["Merkle Tree Anti-Entropy"]
    end

    Coord -->|"1. Write v2 (ACK)"| N1
    Coord -->|"1. Write v2 (ACK)"| N2
    Coord -.->|"1. Write v2 (Timeout)"| N3
    Coord -->|"2. Hinted Write (If Sloppy)"| N4
    N4 -.->|"3. Replay Hint on Recovery"| N3

    N1 <-->|"Periodic Sync"| Merkle
    N2 <-->|"Periodic Sync"| Merkle
    N3 <-->|"Periodic Sync"| Merkle

    N1 <-->|"Ping / Indirect Probe"| Gossip
    N2 <-->|"State Dissemination"| Gossip
    Gossip --> Phi
```

### Diagram Walkthrough

1. **Write Path & Quorum Calculation:** Client jekono ekta node e (Coordinator) write pathay. Coordinator [Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing) ring dekhe ei key er preference list (`Node A`, `Node B`, `Node C`) ber kore ar parallel e 3 ta replica te write pathay. Strict quorum (`W = 2, N = 3`) e `Node A` ar `Node B` theke ACK pelei Coordinator client ke `200 OK` return kore (`p99` latency slower third replica er jonno block hoy na).
2. **Sloppy Quorum & Hinted Handoff:** Jodi `Node B` ar `Node C` duitai unreachable hoy, strict quorum fail korbe. Kintu sloppy quorum enable thakle Coordinator ring er poroborti healthy node `Node D` te write pathabe ekta metadata hint soho ("belongs to Node C"). Jokhon Gossip layer janay `Node C` abar alive, `Node D` stored hint ta `Node C` te replay kore delete kore dey.
3. **Background Convergence & Health:** Read path e version mismatch dhora porle Coordinator **Read Repair** kore, ar background e **Merkle Tree Anti-Entropy** periodically missed keys sync kore. Pasapashi **SWIM Gossip** ar **Phi-Accrual Failure Detector** continuously inter-arrival heartbeat stats track kore Coordinator ke up-to-date cluster membership view dey.

## 3. Deep Dive & Working Mechanism

### 3.1 Quorum Reads & Writes (`R + W > N`)

Leaderless replication e consistency ar latency er moddhe balance korar jonno amra tin-ta tunable parameter define kori:
- `N` = Replication factor (ekta key koto ta node e store hobe, typically `3` ba `5`).
- `W` = Write quorum (write successful bolte hole koto ta node theke ACK lagbe).
- `R` = Read quorum (read complete korte koto ta node theke response lagbe).

Jodi `R + W > N` hoy, tahole write set ar read set er moddhe kompokkhe ekta node overlap korbe. Read coordinator sob `R` ta response collect kore, tader timestamp ba version vector compare kore (detail dekhun [Time, Clocks & Ordering](/track-09-distributed-systems/04-time-clocks-ordering)), ar shobcheye latest version client ke return kore.

Common production configurations (`N = 3`):

```text
Configuration       | R + W > N? | Fault Tolerance     | Typical Use Case
--------------------|------------|---------------------|------------------------------------
W = 2, R = 2, N = 3 | Yes (4>3)  | Survives 1 node down| Balanced read/write (Cassandra QUORUM)
W = 3, R = 1, N = 3 | Yes (4>3)  | 0 write fault tol.  | Read-heavy workloads, fast reads
W = 1, R = 3, N = 3 | Yes (4>3)  | 0 read fault tol.   | Write-heavy telemetry/logging
W = 1, R = 1, N = 3 | No  (2<=3) | Survives 2 down     | Maximum availability, eventual reads
```

**Critical Nuance — Why `R + W > N` Does NOT Guarantee Linearizability:**
Onkei bhul kore bhaben `W = 2, R = 2, N = 3` mane strong linearizable consistency. Eta sotti noy. Dhorun `N = 3` (`A, B, C`) te `x = 1` ache:
1. Client 1 `x = 2` write kore. `A` update hoy, kintu `B` ar `C` e write jaoar aagei Client 1 er request timeout hoye fail hoy (write rolled back hoy na!).
2. Ekhon `A` te `x = 2`, `B` ar `C` te `x = 1`.
3. Client 2 read kore (`R = 2`), response ashe `A` ar `B` theke -> Client 2 dekhe `x = 2`.
4. 10ms pore Client 3 read kore (`R = 2`), response ashe `B` ar `C` theke -> Client 3 dekhe `x = 1`!

Time travel hoye gelo (non-monotonic read). Ei karone strict linearizability pete hole **synchronous read repair** (Client 2 return korar aage `x = 2` ke `B` te propagate korbe) athoba Paxos/Raft-based consensus (jemon Cassandra Lightweight Transactions) lagbe.

### 3.2 Sloppy Quorums & Hinted Handoff

Network partition er shomoye dhorun client `Node A, B, C` (key `K` er home nodes) er sathe communicate korte parche na, kintu `Node D, E, F` reachable. Strict quorum e write fail korbe (`UnavailableException`). High-availability systems (jemon original Amazon Dynamo, Cassandra with `ANY` consistency, Riak) ekhane **Sloppy Quorum** use kore:

1. **Step 1 (Fallback Selection):** Coordinator preference list er baire ring er next available healthy nodes (`D, E`) select kore `W` ta ACK collect kore.
2. **Step 2 (Hint Storage):** Fallback node `D` data ta main storage table e na likhe (ba alada hint log e likhe) ekta metadata tag attach kore: `target_node = Node C`, `created_at = T`, `payload = (K, V, version)`.
3. **Step 3 (Hinted Handoff Replay):** `Node D` Gossip state monitor kore. Jokhon `Node C` abar `UP` state e ashe, `Node D` batched stream e hints replay kore `Node C` te. `Node C` ACK dile `Node D` local hint delete kore dey.
4. **Step 4 (Hint Window Cap):** Jodi `Node C` 3 ghontar beshi down thake (Cassandra default `max_hint_window = 3h`), `Node D` notun hint store kora bondho kore dey jate disk bhorti hoye healthy node crash na kore.

**Trade-off Alert:** Sloppy quorum `R + W > N` overlap guarantee bhenge dey! Karon write geche `D, E` te, kintu partition heal hoar aage jodi read ashe `A, B` te, tahole client purono data pabe jotokkhon na hinted handoff complete hoy.

### 3.3 Read Repair & Anti-Entropy with Merkle Trees

Replica divergence heal korar duto complementary mechanism ache:

#### 1. Read Repair (On-Demand, Hot Keys)
Jokhon Coordinator `R` ta replica theke read kore (ba `R = 1` e background probabilistic read repair chalay):
- Dhorun `Node A` return korlo `(val="v2", ts=1050)` ar `Node B` return korlo `(val="v1", ts=1000)`.
- Coordinator version conflict bujhe `Node B` ke latest version `(val="v2", ts=1050)` diye ekta repair mutation pathay.
- **Blocking Read Repair:** Client ke response deyar aage repair ACK er jonno wait kore (monotonic reads protect kore, kintu tail latency baray).
- **Async Read Repair:** Client ke immediately `v2` return kore, ar background e `Node B` ke repair kore.
- **Limitation:** Read repair shudhu sei keys thik kore jegulo frequently read kora hoy. Cold keys (jegulo 6 mas read hoy na) er divergence read repair dhorbe na.

#### 2. Anti-Entropy with Merkle Trees (Background, All Keys)
Cold data sync korar jonno background process choley jake **Anti-Entropy** bole. Kintu 2 ta node er protteke jodi 500 GB data thake, puro dataset network diye pathiye diff kora impossible. Ekhane **Merkle Tree** (cryptographic hash tree) magic kore:

1. **Key Range Partitioning:** Ekta token range (jemon `0` theke `2^64 - 1`) ke `2^d` ta bucket e bhag kora hoy (jemon depth `d = 15` mane `32,768` leaf buckets).
2. **Leaf Hashing:** Prottekta leaf node tar bucket er sob `(key, value, timestamp)` er sorted hash (SHA-256 ba Murmur3) store kore.
3. **Internal Nodes:** Prottekta parent node tar dui child er hash concatenate kore hash kore: `H(parent) = Hash(H(left) || H(right))`.
4. **Tree Comparison (`O(log B)` exchanges):**
   - `Node A` ar `Node B` shudhu tader **Root Hash** (32 bytes) exchange kore.
   - Root hash match korle? 500 GB data 100% identical — **zero extra bandwidth!**
   - Root hash mismatch korle? Child hashes compare kore shudhu mismatched subtree niche namte thake, jotokkhon na exact dirty leaf bucket pawa jay.
   - Shudhu oi dirty leaf bucket er actual keys stream kore sync kora hoy.

Practical number: 10 million keys er moddhe jodi shudhu 1 ta key out-of-sync hoy, tahole Merkle tree compare kore oi 1 ta bucket khuje ber korte ~15–20 KB metadata exchange e kaj hoye jay, 100 GB transfer er bodole.

### 3.4 Gossip Protocols (Epidemic Dissemination)

Cluster er sob node er moddhe state (membership list, schema version, token ownership, load metrics) spread korar jonno **Gossip Protocol** use kora hoy. Eta biological virus spread er moto kaj kore:

Prottek `T` interval e (typically `T = 1s`), prottek node random `k` (fanout, typically `k = 1` to `3`) ta peer select kore ar state exchange kore. Tin dhoroner mode ache:
- **Push Gossip:** Node tar new updates random peer ke pathay. Shurute khub fast spread hoy, kintu shesher dike (95% node infected hole) onek redundant message hoy.
- **Pull Gossip:** Node random peer ke jiggesh kore "tomar kache notun ki ache?" Last 5% uninfected node gulo khub druto catch up korte pare (`O(log log N)` tail convergence).
- **Push-Pull Gossip (Industry Standard):** 3-way handshake (SYN -> ACK -> ACK2) er madhyome duijon-e missing delta exchange kore. Cassandra ar ScyllaDB ei 3-way push-pull gossip use kore.

**Convergence Math:** `N` ta node er cluster e fanout `k` hole, ekta update puro cluster e pouchate round lage `O(log_k N)`.
- `N = 1,000` nodes, `k = 3`, round interval `1s` -> `log_3(1000) ~= 6.3` rounds -> matro **6–7 second** e 1,000 ta node converge kore, ar prottek node er bandwidth constant `O(1)` thake!

### 3.5 SWIM Membership Protocol

Classic heartbeat + gossip e ekta boro problem chilo: kono node er sathe direct network route kete gele (asymmetric partition), observer take dead bole declare korto, jodio onno node gulo tar sathe kotha bolte parche. **SWIM** (Scalable Weakly-consistent Infection-style Process Group Membership Protocol — HashiCorp Serf, Consul, ar Uber Ringpop e used) etake elegantly solve kore tin-ta core idea diye:

```mermaid
sequenceDiagram
    participant A as Node A (Prober)
    participant B as Node B (Target)
    participant C as Node C (Helper)
    participant D as Node D (Helper)

    A->>B: 1. Direct PING (seq=42)
    Note over A,B: Timeout (e.g., 500ms) - No ACK

    A->>C: 2. PING-REQ (target=B, seq=42)
    A->>D: 2. PING-REQ (target=B, seq=42)
    C->>B: 3. Indirect PING
    D->>B: 3. Indirect PING

    alt Node B reachable via Helper
        B-->>C: 4a. ACK
        C-->>A: 4b. Forwarded ACK (B stays ALIVE)
    else All Indirect Probes Timeout
        Note over A: 5. Mark B as SUSPECT (incarnation=7)
        A->>C: 6. Piggyback SUSPECT(B, inc=7) on next probe
        Note over B: If B hears SUSPECT, B broadcasts ALIVE(B, inc=8)
        Note over A: If suspicion timer expires -> Mark B DEAD
    end
```

1. **Direct Ping + Indirect Probing (`PING-REQ`):** Prottek protocol period `T` (jemon `1s`) e `Node A` random ekta peer `Node B` ke `PING` pathay. Jodi `500ms` er moddhe `ACK` na ashe, `Node A` immediately `B` ke dead bole na! Borong `k` ta random helper node (`C, D`, typically `k = 3`) ke `PING-REQ(B)` pathay. Helpers ra `B` ke ping kore. Jodi ekta helper-o `ACK` pay, `B` alive thake — fole `A` ar `B` er moddhe temporary packet drop ba asymmetric link false failure trigger korte pare na.
2. **Suspicion Mechanism & Incarnation Numbers:** Indirect probe-o fail korle `A` direct `DEAD` declare kore na; she `B` ke `SUSPECT` mark kore ar ei state gossip e spread kore. Jodi `B` ashole alive thake (hoyto GC pause chilo) ar `SUSPECT(B, inc=7)` message shunte pay, tokhon `B` nijer **incarnation number** bariye `ALIVE(B, inc=8)` broadcast kore false suspicion refute kore dey! Higher incarnation always overrides lower incarnation (`ALIVE(8) > SUSPECT(7)`). Suspicion timeout (typically `multiplier * log(N) * T`) shesh holeo refutation na ashle tokhon `DEAD` confirm hoy.
3. **Piggybacked Infection-Style Dissemination:** Alada gossip packet na pathiye, SWIM membership updates (`ALIVE`, `SUSPECT`, `DEAD`) direct `PING` / `ACK` / `PING-REQ` message er header e piggyback kore. Prottek update `lambda * log(N)` bar spread korar pore buffer theke drop hoy. Fole network load per node strictly `O(1)` thake — cluster 10 node hok ba 10,000 node!

### 3.6 Heartbeats & Phi-Accrual Failure Detectors

Traditional failure detectors binary answer dey: `ALIVE` ba `DEAD` (based on fixed timeout, e.g., `10s`). Kintu asynchronous network e (FLP impossibility er shadow te) apni kokhono 100% sure hote paren na je ekta node crash koreche naki shudhu slow hoyeche.

Hayashibara et al. (2004) er **Phi-Accrual Failure Detector** (Apache Cassandra ar Akka Cluster e heavily used) binary output er bodole ekta continuous suspicion value **`phi`** output dey, ja dynamic network behavior er upor adapt kore:

1. **Sliding Window Sampling:** Detector prottek peer theke asha last `W` ta heartbeat (Cassandra default `W = 1000`) er inter-arrival time `delta_i = t_i - t_{i-1}` ekta ring buffer e store kore.
2. **Distribution Estimation:** Ei sample window theke mean `mu` ar standard deviation `sigma` (Cassandra exponential distribution use kore for lower CPU overhead; Akka normal distribution use kore) calculate kora hoy.
3. **Suspicion Score Calculation:** Last heartbeat er por `t_elapsed = t_now - t_last` shomoy par hoye gele, probability of a heartbeat arriving even later than `t_elapsed` holo `P_later(t_elapsed) = 1 - F(t_elapsed)` (jekhane `F` holo cumulative distribution function). Tokhon:

```text
phi(t_elapsed) = -log10(P_later(t_elapsed))
```

**Interpretation of `phi` values (Logarithmic Scale):**
- `phi = 1`: 10% chance ache je node ta alive kintu shudhu late (`P = 0.1`).
- `phi = 2`: 1% chance (`P = 0.01`).
- `phi = 3`: 0.1% chance (`P = 0.001`).
- `phi = 8` (Cassandra default `phi_convict_threshold = 8`): `0.000001%` (`10^-8`) chance je eto delay normal network jitter er karone hoyeche!

**Why this beats fixed timeouts:**
- **Auto-adaptation:** Stable LAN e jekhane heartbeat every `1000ms +/- 5ms` e ashe, shekhane `2.5s` silence ei `phi` 8 cross korbe (fast failure detection).
- **Cloud Jitter Tolerance:** Noisy multi-AZ AWS network e jekhane inter-arrival variance beshi (`1000ms +/- 400ms`), shekhane detector automatically tolerant hoye jay — `2.5s` silence e `phi` matro `2` thakbe, tai false positive hoy na.
- **Tiered Actions:** Application nijer moto threshold set korte pare — `phi > 3` hole new traffic route kora bondho (soft degrade), `phi > 8` hole node dead mark kore hinted handoff/failover start, `phi > 12` hole cluster ring theke permanent eviction.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Quorum Coordinator with Sloppy Quorum, Hinted Handoff & Async Read Repair (TypeScript)

Nicher TypeScript implementation e dekhano hoyeche ekta production-style Coordinator kibhabe strict quorum write chalay, node unavailable hole sloppy quorum fallback e hint store kore, ar read path e version mismatch pele async read repair trigger kore.

```ts
// quorum-coordinator.ts (Node.js 20+, strict TypeScript)

export interface VersionedValue {
  readonly value: string;
  readonly timestampMs: number; // Logical/HLC timestamp for conflict resolution
}

export interface ReplicaClient {
  readonly nodeId: string;
  write(key: string, payload: VersionedValue, signal: AbortSignal): Promise<void>;
  read(key: string, signal: AbortSignal): Promise<VersionedValue | null>;
  storeHint(targetNodeId: string, key: string, payload: VersionedValue, signal: AbortSignal): Promise<void>;
}

export interface QuorumConfig {
  readonly replicationFactorN: number;
  readonly writeQuorumW: number;
  readonly readQuorumR: number;
  readonly rpcTimeoutMs: number;
  readonly allowSloppyQuorum: boolean;
}

const DEFAULT_CONFIG: QuorumConfig = {
  replicationFactorN: 3,
  writeQuorumW: 2,
  readQuorumR: 2,
  rpcTimeoutMs: 400,
  allowSloppyQuorum: true,
};

export class QuorumCoordinator {
  private readonly config: QuorumConfig;

  constructor(
    private readonly ringNodes: readonly ReplicaClient[],
    config: Partial<QuorumConfig> = {}
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    if (this.config.writeQuorumW > this.config.replicationFactorN) {
      throw new Error("Write quorum W cannot exceed replication factor N");
    }
  }

  /**
   * Executes a quorum write with optional sloppy quorum + hinted handoff fallback.
   */
  async put(key: string, value: string, timestampMs: number): Promise<{ acks: number; sloppy: boolean }> {
    const payload: VersionedValue = { value, timestampMs };
    const preferenceList = this.getPreferenceList(key, this.config.replicationFactorN);
    const failedNodes: ReplicaClient[] = [];
    let acks = 0;

    // Fan out writes concurrently to primary preference list
    const results = await Promise.allSettled(
      preferenceList.map((node) => this.withTimeout((sig) => node.write(key, payload, sig)))
    );

    results.forEach((res, idx) => {
      if (res.status === "fulfilled") {
        acks += 1;
      } else {
        failedNodes.push(preferenceList[idx]);
      }
    });

    if (acks >= this.config.writeQuorumW) {
      return { acks, sloppy: false };
    }

    // Strict quorum failed; attempt sloppy quorum using healthy fallback nodes outside preference list
    if (!this.config.allowSloppyQuorum) {
      throw new Error(`Strict write quorum failed: got ${acks}/${this.config.writeQuorumW} ACKs`);
    }

    const fallbackNodes = this.ringNodes.filter((n) => !preferenceList.includes(n));
    let fallbackIdx = 0;

    for (const downNode of failedNodes) {
      if (acks >= this.config.writeQuorumW || fallbackIdx >= fallbackNodes.length) {
        break;
      }
      const helper = fallbackNodes[fallbackIdx++];
      try {
        await this.withTimeout((sig) => helper.storeHint(downNode.nodeId, key, payload, sig));
        acks += 1;
      } catch {
        // Fallback helper also failed; continue to next healthy node in ring
      }
    }

    if (acks < this.config.writeQuorumW) {
      throw new Error(`Sloppy write quorum failed: got ${acks}/${this.config.writeQuorumW} ACKs`);
    }
    return { acks, sloppy: true };
  }

  /**
   * Executes a quorum read, resolves the latest version, and triggers async read repair.
   */
  async get(key: string): Promise<VersionedValue | null> {
    const preferenceList = this.getPreferenceList(key, this.config.replicationFactorN);
    const responses: Array<{ node: ReplicaClient; data: VersionedValue | null }> = [];

    const settled = await Promise.allSettled(
      preferenceList.map(async (node) => ({
        node,
        data: await this.withTimeout((sig) => node.read(key, sig)),
      }))
    );

    for (const res of settled) {
      if (res.status === "fulfilled") {
        responses.push(res.value);
      }
    }

    if (responses.length < this.config.readQuorumR) {
      throw new Error(`Read quorum failed: got ${responses.length}/${this.config.readQuorumR} replies`);
    }

    // Pick highest timestamp as authoritative latest version (LWW)
    let latest: VersionedValue | null = null;
    for (const entry of responses) {
      if (entry.data && (!latest || entry.data.timestampMs > latest.timestampMs)) {
        latest = entry.data;
      }
    }

    // Fire-and-forget async read repair for stale replicas
    if (latest) {
      const authoritative = latest;
      const staleNodes = responses.filter(
        (r) => !r.data || r.data.timestampMs < authoritative.timestampMs
      );
      if (staleNodes.length > 0) {
        void Promise.allSettled(
          staleNodes.map((s) =>
            this.withTimeout((sig) => s.node.write(key, authoritative, sig))
          )
        );
      }
    }

    return latest;
  }

  private getPreferenceList(key: string, count: number): ReplicaClient[] {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    const startIdx = hash % this.ringNodes.length;
    const selected: ReplicaClient[] = [];
    for (let i = 0; i < Math.min(count, this.ringNodes.length); i++) {
      selected.push(this.ringNodes[(startIdx + i) % this.ringNodes.length]);
    }
    return selected;
  }

  private async withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.rpcTimeoutMs);
    try {
      return await fn(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }
}
```

**Banglish Explanation:** Ekhane `put()` method prothome primary `N = 3` replica te parallel write pathay `AbortController` timeout (`400ms`) soho. Jodi strict `W = 2` ACK na pawa jay ar `allowSloppyQuorum` true thake, tahole preference list er baire healthy helper node e `storeHint()` call kore write available rakhe. Ar `get()` method sob `R` ta response theke highest `timestampMs` select kore client ke return kore, ebong pasapashi stale replica guloke non-blocking async read repair diye heal kore dey.

### Example 2: Phi-Accrual Failure Detector (Go 1.22+)

Nicher Go package ta Akka / Hayashibara style **Phi-Accrual Failure Detector** implement kore — sliding ring buffer e heartbeat inter-arrival window maintain kore, `minStdDev` floor diye zero-variance spike prevent kore, ar O(1) time e `Phi(now)` calculate kore.

```go
package failuredetector

import (
	"math"
	"sync"
	"time"
)

const (
	DefaultMaxSampleSize = 1000
	DefaultMinStdDev     = 100 * time.Millisecond
	DefaultFirstEstimate = 500 * time.Millisecond
)

// PhiAccrualDetector computes continuous suspicion levels (phi) from heartbeat intervals.
type PhiAccrualDetector struct {
	mu            sync.RWMutex
	maxSampleSize int
	minStdDevMs   float64
	intervalsMs   []float64
	cursor        int
	count         int
	sumMs         float64
	sumSqMs       float64
	lastHeartbeat time.Time
}

// NewPhiAccrualDetector initializes the detector seeded with an initial heartbeat estimate.
func NewPhiAccrualDetector(maxSamples int, minStdDev time.Duration) *PhiAccrualDetector {
	if maxSamples <= 0 {
		maxSamples = DefaultMaxSampleSize
	}
	if minStdDev <= 0 {
		minStdDev = DefaultMinStdDev
	}
	d := &PhiAccrualDetector{
		maxSampleSize: maxSamples,
		minStdDevMs:   float64(minStdDev.Milliseconds()),
		intervalsMs:   make([]float64, maxSamples),
	}
	// Seed initial window so early Phi calculations remain numerically stable
	seed := float64(DefaultFirstEstimate.Milliseconds())
	d.recordIntervalLocked(seed)
	d.recordIntervalLocked(seed)
	return d
}

// Heartbeat records the arrival of a new heartbeat at the given timestamp.
func (d *PhiAccrualDetector) Heartbeat(now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()

	if !d.lastHeartbeat.IsZero() {
		deltaMs := float64(now.Sub(d.lastHeartbeat).Milliseconds())
		if deltaMs > 0 {
			d.recordIntervalLocked(deltaMs)
		}
	}
	d.lastHeartbeat = now
}

// Phi returns the current suspicion level at timestamp `now`.
// Typical thresholds: phi >= 8.0 marks a peer dead in Cassandra/Akka clusters.
func (d *PhiAccrualDetector) Phi(now time.Time) float64 {
	d.mu.RLock()
	defer d.mu.RUnlock()

	if d.lastHeartbeat.IsZero() {
		return 0.0
	}

	elapsedMs := float64(now.Sub(d.lastHeartbeat).Milliseconds())
	if elapsedMs <= 0 {
		return 0.0
	}

	mean := d.sumMs / float64(d.count)
	variance := (d.sumSqMs / float64(d.count)) - (mean * mean)
	if variance < 0 {
		variance = 0
	}
	stdDev := math.Max(math.Sqrt(variance), d.minStdDevMs)

	// Cumulative distribution function of Normal(mean, stdDev) using complementary error function
	z := (elapsedMs - mean) / (stdDev * math.Sqrt2)
	pLater := 0.5 * math.Erfc(z)

	if pLater <= 0 {
		return math.Inf(1)
	}
	return -math.Log10(pLater)
}

func (d *PhiAccrualDetector) recordIntervalLocked(ms float64) {
	if d.count == d.maxSampleSize {
		old := d.intervalsMs[d.cursor]
		d.sumMs -= old
		d.sumSqMs -= old * old
	} else {
		d.count++
	}
	d.intervalsMs[d.cursor] = ms
	d.sumMs += ms
	d.sumSqMs += ms * ms
	d.cursor = (d.cursor + 1) % d.maxSampleSize
}
```

**Banglish Explanation:** Ei Go detector e `recordIntervalLocked` function O(1) running `sumMs` ar `sumSqMs` maintain kore ring buffer er upor, jate `Phi(now)` call korle 1,000 ta sample abar loop korte na hoy. `minStdDevMs` (100ms) khub critical — karon local network e 1,000 ta heartbeat exact 500ms e ashle `stdDev` 0 hoye jete pare, fole 505ms e delay holei `phi` infinity hoye false alarm bajto. `math.Erfc(z)` diye normal distribution er upper tail probability ber kore `-math.Log10(pLater)` return kora hoyeche.

### Example 3: Production Apache Cassandra Cluster Config (`cassandra.yaml`)

Real production e amra egulo config diye tune kori. Nicher `cassandra.yaml` snippet e quorum timeouts, hinted handoff safety caps, ar cloud-friendly phi-accrual threshold set kora hoyeche (Cassandra architecture detail dekhun [Wide-Column Stores: Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)):

```yaml
# cassandra.yaml — Production tuning for multi-AZ cloud cluster (AWS / GCP)

cluster_name: "orders-prod-cluster"
num_tokens: 16 # Virtual nodes per host for balanced ring distribution

# --- Failure Detection (Phi-Accrual) ---
# Default is 8 (good for bare metal LAN). Raise to 10-12 on cloud VMs to absorb
# hypervisor pauses, noisy neighbors, and minor GC pauses without false convictions.
phi_convict_threshold: 10

# --- Hinted Handoff (Sloppy Availability Recovery) ---
hinted_handoff_enabled: true
max_hint_window: 3h # Stop storing hints if a peer is down longer than 3 hours
hinted_handoff_throttle: 1024KiB # Cap replay rate per second to prevent recovery storms
max_hints_delivery_threads: 2
hints_flush_period: 10000ms
max_hints_file_size: 128MiB

# --- Quorum & RPC Timeouts ---
read_request_timeout: 5000ms
write_request_timeout: 2000ms
counter_write_request_timeout: 5000ms

# --- Dynamic Snitch & Speculative Retry ---
# Routes reads to lowest-latency healthy replicas while respecting quorum rules
dynamic_snitch: true
dynamic_snitch_update_interval: 100ms
dynamic_snitch_badness_threshold: 0.1
```

**Banglish Explanation:** Cloud VM e (AWS EC2 / GCP GCE) bare-metal er cheye network jitter beshi thake, tai `phi_convict_threshold: 10` rakha production best practice (default `8` e occasional false flap hoy). Pasapashi `max_hint_window: 3h` ar `hinted_handoff_throttle: 1024KiB` ensure kore je kono node 4 ghonta down theke fire ele hint replay disk saturate ba CPU spike na ghotay — 3 ghontar beshi down thakle hinted handoff off hoye jay ar operator Merkle-tree `nodetool repair` run kore node sync kore.

## 5. System Designer's Trade-offs

Distributed cluster e kon coordination, consistency, ar failure detection strategy choose korben ta apnar latency budget, partition tolerance, ar cluster size er upor depend kore:

| Mechanism | Consistency / Accuracy | Network Overhead (Per Node) | Convergence / Detection Speed | Fault Tolerance | Best Real-World Fit |
|---|---|---|---|---|---|
| **Strict Quorum (`R + W > N`)** | Tunable; strong reads with sync read repair | `O(N)` per request | Immediate (per RPC) | Tolerates `N - max(R, W)` failures | High-throughput KV stores (DynamoDB, Cassandra `LOCAL_QUORUM`) |
| **Sloppy Quorum + Hinted Handoff** | Eventual only (breaks overlap during partition) | `O(N)` + replay burst on heal | Seconds to minutes post-heal | Very high write availability | Shopping carts, session stores, telemetry ingestion |
| **Consensus (Raft / Paxos)** | Strict Linearizability | `O(N)` via single Leader | Fast within same AZ; slow cross-region | Tolerates `< N/2` failures (odd `N`) | Metadata stores, config registries, financial ledgers (etcd, CockroachDB) |
| **All-to-All Heartbeats** | Binary (fixed timeout) | `O(N)` per node (`O(N^2)` cluster total) | Fixed timeout (e.g., 5s–10s) | Breaks down above ~100–200 nodes | Small fixed-size clusters (3–15 nodes, e.g., small Raft groups) |
| **Gossip + SWIM Membership** | Eventual (weakly consistent, incarnation-safe) | `O(1)` constant per node | `O(log N)` rounds (seconds for 1,000+ nodes) | Handles asymmetric partitions via indirect probes | Large clusters (Consul, Serf, Redis Cluster, Uber Ringpop) |
| **Phi-Accrual Failure Detector** | Probabilistic continuous suspicion (`phi`) | Piggybacked on heartbeats (`O(1)`) | Adaptive (faster in LAN, calmer in jittery cloud) | Greatly reduces false positives vs static timeout | Multi-AZ cloud datastores (Cassandra, ScyllaDB, Akka) |

### When to use
- **Strict Quorums (`W = 2, R = 2, N = 3`):** Jokhon apni multi-region low-latency write availability chan single-leader bottleneck chara, kintu client-facing stale read minimize korte chan.
- **Sloppy Quorums + Hinted Handoff:** Jokhon write availability non-negotiable (jemon user cart add, IoT sensor ingest) ebong temporary stale read acceptable (conflict pore LWW ba CRDT diye merge hobe).
- **Gossip + SWIM:** Jokhon cluster size 50–10,000+ node e scale korbe ar decentralized service discovery ba cluster membership dorkar without a centralized bottleneck (dekhun [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).
- **Phi-Accrual:** Jokhon cluster noisy cloud infrastructure e run kore jekhane fixed timeout constant false failovers trigger korche.

### When NOT to use
- **Financial Ledgers / Inventory Counters:** Strict quorum-o blind overwrites ba concurrent read-modify-write race prevent kore na. Bank balance ba flash-sale seat booking e Raft/Paxos-backed consensus ba serializable transactions use korun.
- **Tiny Clusters (3–5 Nodes):** 3 ta node er Raft group e SWIM ba complex Gossip overhead unnecessary; simple leader heartbeat-i cleaner ar faster.
- **Strict Global Ordering:** Gossip eventual convergence dey; kono moment e duita node cluster membership niye alada view dekhte pare. Strict membership barrier dorkar hole etcd/ZooKeeper use korun.

### Pros
- **No Single Point of Failure (SPOF):** Leaderless quorum ar gossip protocol e kono single master nei — jekono node crash korleo cluster cholte thake.
- **Predictable Tail Latency:** `N = 3, W = 2` e slowest 1 ta node slow ba GC-paused thakleo request latency fastest 2 ta replica er upor depend kore.
- **Logarithmic Scalability:** SWIM ar Gossip er karone 10 node theke 5,000 node e geleo prottek node er network bandwidth constant thake.

### Cons
- **Operational Complexity of Repairs:** Anti-entropy Merkle tree repair schedule kora, tombstone cleanup, ar hint disk monitoring operational burden baray.
- **No Built-in Atomic Transactions:** Multi-key ACID transaction leaderless quorum e native bhabe chole na; etar jonno consensus layer lagbe.
- **Eventual Split Views:** Network partition er shomoye Gossip cluster er dui pashe alada membership state toiri korte pare (split-brain risk jodi application careless hoy).

### Alternatives
- **Raft / Multi-Paxos Consensus ([Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)):** Strong linearizable consistency er jonno (CockroachDB, TiKV, etcd), jodio cross-AZ write latency beshi.
- **Centralized Coordination (ZooKeeper / etcd):** Small-to-medium cluster er metadata ar strong membership leases er jonno (Kafka KRaft, Kubernetes control plane).
- **Leader-Follower Replication ([Database Replication](/track-05-database-internals-scaling/02-replication)):** Simpler mental model jokhon write throughput ekta primary node handle korte pare (PostgreSQL streaming replication).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Treating `R + W > N` as Strong Linearizable Consistency
- **Symptom:** E-commerce checkout e `N = 3, W = 2, R = 2` set kora shotteo, concurrent request e ek user update dekhe, kintu 5ms porer request e arek service purono data dekhe (non-monotonic read).
- **Root cause:** Ekta write partially succeed koreche (1 ta replica update hoyeche, baki 2 tay timeout hoyeche, tai client error peyeche — kintu rollback hoyni) athoba sloppy quorum activate hoye fallback node e write geche. Async read repair shesh hoar aage poroborti read duita stale replica ke hit koreche.
- **Fix:** Strict monotonic reads dorkar hole sloppy quorum off korun, synchronous (blocking) read repair enable korun, ar true linearizability ba compare-and-swap (CAS) dorkar hole consensus-backed operations (jemon Cassandra LWT ba DynamoDB conditional writes) use korun.

### Pitfall 2: Static Timeouts or Aggressive `phi` Causing GC-Induced Flapping Storms
- **Symptom:** Peak traffic er shomoye ekta node e 4-second Stop-the-World (STW) GC pause hoy; hotath 20 ta peer node oke `DEAD` mark kore, traffic reroute kore, ar baki node guloy load bere giye domino effect e puro cluster crash kore.
- **Root cause:** `phi_convict_threshold` khub low set kora chilo (jemon `5` or `6` cloud VM e) athoba static `3s` heartbeat timeout use kora hoyechilo, ar SWIM er suspicion/incarnation buffer chilo na.
- **Fix:** Cloud environment e `phi_convict_threshold` `10`–`12` e tune korun, `minStdDev` (`100ms+`) enforce korun jate calm period er pore minor spike `phi` explode na kore, ar SWIM suspicion period ke `multiplier * log(N) * T` e set kore GC-paused node ke self-refute korar sujog din.

### Pitfall 3: Hinted Handoff Disk Exhaustion & Recovery Thundering Herd
- **Symptom:** Ekta node hardware failure e 12 ghonta down thake; baki healthy node gulor disk 100% full hoye jay, ar down node ta reboot hoye phire ashlei tar CPU 100% spike kore abar crash kore.
- **Root cause:** Hinted handoff er kono time window (`max_hint_window`) ba disk cap chilo na, ebong node recover korar shomoye sob healthy node ekshathe unthrottled speed e gigabytes of hints replay korte shuru koreche.
- **Fix:** Strict `max_hint_window` (e.g., `3h`) ar `max_hints_file_size` cap set korun, replay bandwidth throttle korun (e.g., `1 MiB/s` per sender), ar node long outage theke firle hints er upor bhorosha na kore controlled Merkle tree anti-entropy repair run korun.

### Pitfall 4: Unscheduled or Over-Coarse Merkle Tree Anti-Entropy Repairs
- **Symptom:** Deleted data (zombies) 15 din pore hotath database e abar fire ashe, athoba weekly repair chalalei disk I/O 95% hit kore ar production p99 latency `15ms` theke `600ms` e jump kore.
- **Root cause:** Repair `gc_grace_seconds` (Cassandra default 10 days) er moddhe run kora hoyni, tai tombstones expire hoye stale replica theke deleted row resurrected hoyeche. Onnodike, huge partition e Merkle tree depth choto thakay ekta 1-byte mismatch er jonno gigabytes of range stream hoyeche.
- **Fix:** Automated incremental/sub-range repair (jemon Cassandra Reaper) schedule korun jate prottek node `gc_grace_seconds` er aage repair hoy, off-peak hours e repair concurrency cap korun, ar sub-range repairs use kore Merkle tree leaf granularity fine rakhun.

### Pitfall 5: Seed Node Misconfiguration & Gossip Partitioning
- **Symptom:** Notun autoscaled node gulo cluster e join korleo duita alada mini-cluster (split ring) toiri kore fele, jekhane half nodes onno half ke dekhtei pay na.
- **Root cause:** Prottek node er config e alada seed list chilo, athoba sob node kei seed node banano hoyechilo (breaking bootstrap protocol), ba network security group gossip port (e.g., TCP `7000` / UDP `7946`) block kore rekhechilo.
- **Fix:** Prottek availability zone theke 2–3 ta dedicated, identical seed nodes sob node er config e set korun (shob node ke seed banaben na), ar deployment pipeline e gossip port reachability check add korun.

### 1-Minute Cheat Sheet

- **Quorum Formula:** `R + W > N` ensures read and write sets overlap by at least 1 replica; common balanced config is `N = 3, W = 2, R = 2`.
- **Not Linearizable Alone:** `R + W > N` does NOT guarantee linearizability — partial write failures and concurrent updates still require blocking read repair or consensus (Raft/Paxos).
- **Sloppy Quorum:** Trades consistency (`R + W > N` breaks temporarily) for extreme write availability by writing to healthy fallback nodes outside the preference list.
- **Hinted Handoff:** Fallback nodes store hints with target metadata and replay them when the home node recovers; always cap hint window (e.g., `3h`) and throttle replay rate.
- **Read Repair vs Anti-Entropy:** Read repair heals hot keys on the read path; Merkle tree anti-entropy heals cold keys in the background with `O(log B)` hash comparisons.
- **Gossip Scaling:** Push-pull epidemic dissemination converges across `N` nodes in `O(log N)` rounds (~6–7s for 1,000 nodes) with constant `O(1)` per-node bandwidth.
- **SWIM Protocol:** Combines direct `PING`, indirect `PING-REQ` (prevents false failures from asymmetric links), `SUSPECT` state with incarnation numbers (lets alive nodes refute suspicion), and piggybacked updates.
- **Phi-Accrual Detector:** Replaces brittle binary timeouts with continuous suspicion score `phi = -log10(P_later(t_elapsed))` learned from a sliding window of heartbeat intervals.
- **Cloud Tuning:** Raise Cassandra `phi_convict_threshold` from `8` to `10`–`12` on cloud VMs and enforce a `minStdDev` floor (`100ms+`) to absorb GC pauses and hypervisor jitter.
- **Related Deep Dive:** Put all these pieces together in a full end-to-end architecture inside [Distributed Key-Value Store Case Study](/track-15-case-studies/12-distributed-key-value-store) and [Key-Value Stores: DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb).
