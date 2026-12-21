---
title: "Consistent Hashing & Data Distribution"
description: "Hash rings, virtual nodes, bounded-load, rendezvous, and jump consistent hashing for scalable caches, load balancers, and sharded databases."
---

# Consistent Hashing & Data Distribution

> Jokhon apnar distributed cache ba sharded database e notun server add hoy ba ekta node crash kore, tokhon simple modulo hashing 90%+ data invalid kore dey — consistent hashing ei key movement ke matro `1/N` e namiye ane.

**Prerequisites:** [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Load Balancing](/track-02-networking/06-load-balancing) · [Distributed Caching & Failure Modes](/track-07-caching/05-distributed-caching-failure-modes) · [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e 10 ta Memcached ba Redis node ache, jekhane 50 million product key cached thake. Kono client jokhon `product:849201` khuje, router ke deterministic bhabe bolte hoy kon node e key ta ache — kono central lookup table charai. Prothom instinct hoy khub simple:

```text
node_index = hash(key) % N
```

Ekhane `N = 10`. Shob bhalo cholchilo — hit rate 98%, database CPU 15%, ar p99 latency 4ms. Ebar bhabun Black Friday traffic ashar karone apni 1 ta notun cache node add korlen (`N = 11`), othoba ekta node hardware failure e down hoye gelo (`N = 9`). Ki hobe?

`hash(key) % 10` ar `hash(key) % 11` er result pray shob key er jonno alada! Mathematically, `N` theke `N + 1` e gele approximately `N / (N + 1)` fraction key notun node e chole jay. Mane 10 ta node theke 11 ta korle **~91% key** wrong node e route hobe. 100 ta node theke 101 ta korle **~99% key** miss hobe!

Er impact production e catastrophic:
- **Cache stampede / thundering herd:** 91% cache miss mane hotat kore millions of request directly backend PostgreSQL e hit korbe. DB CPU 15% theke 100% e spike kore puro site down hoye jete pare (details: [Distributed Caching & Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
- **Database rebalancing storm:** Sharded database hole 91% data network diye onno shard e copy korte hobe — terabytes of disk I/O ar network saturation, jeta cluster ke ghontar por ghonta unusable kore rakhe.

### Real-World Analogy: Clock Face vs. Numbered Shelves

Modulo hashing holo 10 ta numbered shelf er moto jekhane apni protita boi rakhen `book_id % 10` rule e. Ekta notun shelf (shelf #11) anle apnake pray shob boi uthiye notun rule `book_id % 11` e abar shajate hobe.

Consistent hashing er intuition ta ekta **ghorir dial (clock face)** er moto. Dhorun ekta 0 theke 359 degree circle e 3 ta librarian darano ache: 12 ta (0 degree), 4 ta (120 degree), ar 8 ta (240 degree) position e. Protita boi er ID hash kore circle er ekta degree pay, ar shei degree theke **clockwise ghure prothom je librarian ke pawa jay**, shei librarian oi boi ta rakhe. Ebar jodi 2 tar ghor e (60 degree) ekjon notun librarian daray, tahole shudhu 12 ta theke 2 tar moddhe thaka boi gulo 4 tar librarian er kach theke 2 tar librarian er kache jabe. Baki 4 ta ar 8 tar librarian er kono boi norbe na!

### Where Consistent Hashing Shows Up in Real Systems

1997 shale MIT te David Karger ar tar team web caching er jonno consistent hashing introduce koren (Akamai CDN er foundation). Aaj eta modern distributed infrastructure er backbone:
- **Distributed Caches:** Memcached (Ketama client), Twemproxy, Envoy Redis proxy.
- **NoSQL & Wide-Column Databases:** Amazon Dynamo / DynamoDB ([Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb)), Apache Cassandra ([Wide-Column Stores & Cassandra](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra)), ScyllaDB, Riak.
- **Load Balancers & Edge Proxies:** Google Maglev, Envoy (`RING_HASH` / `MAGLEV`), Nginx (`hash ... consistent`), HAProxy, Cloudflare edge routing ([Load Balancing](/track-02-networking/06-load-balancing), [CDN & Edge](/track-02-networking/08-cdn-and-edge)).
- **Distributed Brokers & Coordination:** Kafka consumer group sticky partitioning, stateful stream processing sharding, ar distributed lock managers.

## 2. Architecture & Visual Diagram

<ConsistentHashingSimulator />

Consistent hashing er core architecture e key space ar node space ke **eki circular hash space** e map kora hoy — sadharonoto 32-bit (`0` to `2^32 - 1`) ba 64-bit (`0` to `2^64 - 1`) unsigned integer ring. Protita physical server ring e multiple **virtual nodes (vnodes)** hishebe place hoy, jate load evenly distribute hoy.

```mermaid
flowchart LR
    Client["Client Request (key: user:9042)"] --> Hasher["Hash Function (Murmur3 / xxHash64)"]
    Hasher --> Lookup["Binary Search on Sorted Ring O(log(N*V))"]

    subgraph HashRing["Circular Hash Ring (0 to 2^32 - 1)"]
        direction TB
        V1["Pos 100M: Node A (vnode 1)"] --> V2["Pos 950M: Node B (vnode 1)"]
        V2 --> V3["Pos 1.8B: Node C (vnode 1)"]
        V3 --> V4["Pos 2.6B: Node A (vnode 2)"]
        V4 --> V5["Pos 3.4B: Node B (vnode 2)"]
        V5 --> V6["Pos 4.1B: Node C (vnode 2)"]
        V6 --> V1
    end

    Lookup -->|"hash = 1.4B -> clockwise next"| V3
    V3 --> Primary["Primary Owner: Node C"]
    V3 -.->|"Replication Factor = 3 (next distinct physical nodes)"| Replicas["Replicas: Node A, Node B"]
```

### Diagram Walkthrough

1. **Deterministic Hashing:** Client request `user:9042` jokhon router ba smart client e ashe, ekta fast, uniform non-cryptographic hash function (jemon MurmurHash3, xxHash64, ba FNV-1a) key take ekta 32-bit ba 64-bit integer e convert kore — dhorun `1.4B`.
2. **Clockwise Ring Lookup:** Router er memory te shob virtual node position ekta sorted array (ba balanced BST) hishebe thake. Binary search (`O(log(N * V))`) kore router `1.4B` er cheye boro ba shoman prothom position khuje ber kore — ekhane `Pos 1.8B: Node C (vnode 1)`. Jodi key er hash shobcheye boro vnode position (`4.1B`) er cheyeo boro hoy, tahole ring wrap around kore prothom vnode (`Pos 100M: Node A`) e jay.
3. **Fault-Tolerant Replication:** Sharded databases (jemon DynamoDB ba Cassandra) e shudhu primary owner e likhle chole na — ring borabor aro clockwise hete **next `RF - 1` ta distinct physical node** (ekhane Node A ar Node B) e replica rakha hoy. Note korun: clockwise hatar shomoy jodi eki physical node er arekta vnode samne pore, sheta skip kore next distinct physical node neya hoy, jate ekta server crash korle duita replica ekshathe na haray.

Ebar dekhun notun ekta node (`Node D`) add hole ba existing node crash korle ring e thik koto tuku data move hoy:

```mermaid
sequenceDiagram
    participant Router as Smart Router / LB
    participant Ring as Ring Metadata (Gossip / etcd)
    participant NodeC as Node C (Existing Owner)
    participant NodeD as Node D (Joining Node)

    NodeD->>Ring: Join cluster (register 150 vnodes)
    Ring-->>Router: Broadcast new ring topology
    Note over NodeC,NodeD: Only keys in ranges (prev_vnode, NodeD_vnode] move from successor to Node D
    NodeC->>NodeD: Stream affected key ranges (~1/(N+1) of total keys)
    Router->>NodeD: Route key hash 1.4B (now falls before Node D vnode at 1.5B)
    NodeD-->>Router: Return value (90%+ of other keys stay untouched)
```

## 3. Deep Dive & Working Mechanism

### 3.1 Why Modulo Hashing Breaks Under Topology Changes

Dhorun cluster e `N` ta node ache ar total `K` ta key ache. `hash(k) % N` use korle:
- Protita key uniform random integer `h` hole, `h % N == h % (N + 1)` howar probability khub kom (shudhu jokhon `h < N`, ba specific LCM alignment e, jeta large hash space e ~`1 / (N + 1)` er kachakachi).
- Tai `N` change hoye `N + 1` hole approximately `K * N / (N + 1)` ta key migrate korte hoy. `N = 20` hole **95% keys** remap hoy!
- Consistent hashing er target holo **minimal disruption (monotonicity)**: node add ba remove korle shudhu **`K / N`** keys move hobe — optimal theoretical lower bound.

### 3.2 The Basic Hash Ring and Its Skew Problem

Basic consistent hashing (without virtual nodes) e protita physical server er IP ba node ID hash kore ring e **ekta** point boshano hoy: `pos = hash("10.0.1.12:11211") % 2^32`.

Kintu real production e physical node kom thakle (dhorun `N = 5` ba `N = 10`) basic ring e duita boro problem dekha dey:

1. **Non-Uniform Key Distribution (Load Skew):** Random 32-bit hash point gulo evenly spaced hoy na. 10 ta node ring e randomly felle ekta node hoyto ring er 28% arc peye jabe, arekta node pabe matro 2%! Mathematically, `N` ta random point er standard deviation of partition size pray `100%` of the mean er kachakachi thake — mane ekta server 3x–4x beshi traffic peye overload hoye jabe, jokhon baki server gulo idle boshe thakbe.
2. **Uneven Failover Load (Hot Spot on Failure):** Dhorun Node B crash korlo. Tar puro arc ta tar immediate clockwise neighbor Node C er upore giye porbe. Node C er load ek jhatkay **2x** hoye jabe! Node C jodi already 65% CPU te chole, tahole 2x load e Node C o crash korbe, tarpor Node D — eta classic **cascading failure**.

### 3.3 Virtual Nodes (Vnodes): Smoothing the Variance

Ei duita problem er cleanest solution holo **Virtual Nodes (vnodes)**. Protita physical node ring e ekta point na niye, `V` ta alada virtual token/point ney:

```text
vnode_pos(node, i) = hash(node.id + "#" + i)    for i in 0 .. V-1
```

Dhorun `N = 10` physical node ar protita node er `V = 150` vnodes. Tahole ring e total `1,500` ta point thakbe, interleaved obosthay. Er fole tin ta massive benefit pawa jay:

1. **Low Variance (Statistical Balancing):** Law of Large Numbers onujayi, standard deviation of load per physical node roughly `1 / sqrt(V)` hishebe kome.
   - `V = 1` (no vnodes): load standard deviation **~100%** (khub uneven).
   - `V = 50`: standard deviation **~14%**.
   - `V = 150–200`: standard deviation **~7–8%** (sweet spot for most caches and LBs).
   - `V = 1,000`: standard deviation **~3%**, kintu ring metadata memory ar lookup tree boro hoye jay.
2. **Smooth Failover Across All Survivors:** Node B crash korle tar 150 ta vnode ring er shob jaygay chorano thakay tar load shob remaining `N - 1` ta physical node er moddhe evenly bhag hoye jay — kono ekta single neighbor 2x traffic pay na, prottek survivor matro `~1/(N-1)` extra load pay.
3. **Heterogeneous Hardware Support (Weighted Nodes):** Apnar cluster e jodi ekta 64-core / 256 GB RAM server thake ar arekta 16-core / 64 GB RAM server thake, tahole boro server take `V = 400` vnodes ar choto server take `V = 100` vnodes dilei automatically 4:1 ratio te data ar traffic distribute hoye jabe.

**Memory & Lookup Cost:** Protita vnode entry (8-byte hash + 4-byte node index = 12 bytes) rakhte 100 physical node × 200 vnodes = 20,000 entries = matro **~240 KB** RAM. Binary search e `log2(20,000) ≈ 15` comparisons — CPU cache te ~100 nanoseconds!

### 3.4 Bounded-Load Consistent Hashing (Solving Hot Keys)

Virtual nodes **key count** ke evenly distribute kore, kintu **traffic distribution** ke kore na! Real-world traffic almost always **Zipfian** (power-law): top 1% hot keys (jemon kono viral video, celebrity profile, ba flash-sale SKU) total request er 40–60% generate korte pare.

Jodi `key = "viral_video_99"` Node C te hash hoy, tahole Node C er vnode perfectly balanced holeo Node C 100% CPU te choke hoye jabe.

2017 shale Google (Mirrokni, Thorup, Zadimoghaddam) ar Vimeo (HAProxy/CDN live video traffic) er engineer ra **Consistent Hashing with Bounded Loads** introduce koren. Mechanism ta khub elegant:

1. **Define a Balancing Factor `c`:** Choose `c > 1` (production e typical value `c = 1.25`, mane kono server average load er 125% er beshi nite parbe na).
2. **Compute Per-Node Capacity Cap:** Cluster e currently active total in-flight requests `L` (ba request rate) ar `N` ta healthy node thakle, protita node er hard cap holo:
   ```text
   max_load = ceil(c * (L + 1) / N)
   ```
3. **Clockwise Spillover on Overload:** Kono request er key ring e hash kore primary node `P` ke pawa gelo. Router check kore: `current_load[P] < max_load`?
   - **Yes:** Request `P` te pathay ar `current_load[P]++`.
   - **No (`P` is at capacity):** Router ring borabor clockwise next distinct physical node `P2` check kore, jotokkhon na under-capacity node pay!
4. **Why This Works:** Viral key er request gulo automatically primary node `P` fill kore tar clockwise neighbor `P2`, `P3` e spill over kore — mane hot key er jonno dynamic replication/caching toiri hoy, ar normal cold keys still 100% deterministic bhabe tader primary node e hit kore. Vimeo ei algorithm deploy kore tader CDN origin bandwidth spike **8x komiyechilo** ar cache hit ratio >95% e dhore rekhechilo.

**Important caveat:** Bounded-load hashing **caches ar stateless/read-heavy LBs** e darun kaj kore (karon spillover node e cache miss hole origin theke fetch kore cache kore nibe). Kintu **stateful primary-key write databases** e directly use kora jay na — karon write jodi spillover node e chole jay, tahole read consistency break hobe!

### 3.5 Rendezvous Hashing (Highest Random Weight / HRW)

1996 shale Thaler ar Ravishankar **Rendezvous Hashing (HRW)** propose koren. Ete kono ring, sorted array, ba virtual nodes er dorkar nei!

**How HRW works step by step:**
1. Dhorun cluster e `N` ta node ache: `S_1, S_2, ..., S_N`.
2. Kono key `K` route korte hole, router **protita** node `S_i` er jonno ekta combined score (weight) calculate kore:
   ```text
   score(K, S_i) = hash(K, S_i)
   ```
   (Weighted hardware er jonno: `weighted_score = -weight_i / ln(uniform_hash(K, S_i))`, jeta mathematically exact proportional weighting dey.)
3. Je node er score **shobcheye boro (highest)**, shei node ke select kora hoy.
4. Replication Factor `RF = 3` dorkar? Simple: **top 3 highest-scoring nodes** nin! Konodin duplicate physical node skip korar jhamela nei.

**Why engineers love HRW:**
- **Zero ring state & zero vnode tuning:** Shudhu active node list thaklei hoy — memory footprint `O(N)`.
- **Perfect uniformity & minimal disruption:** Node `S_x` crash korle shudhu shei key gulo move hoy jader highest score `S_x` chilo; ar tader second-highest score je node chilo, shei node automatically owner hoye jay (perfect `1/N` migration, evenly spread across all remaining `N - 1` nodes).
- **Trade-off:** Lookup time **`O(N)`** (protita key lookup e shob `N` ta node er hash compute korte hoy). Tai `N <= 500` node er jonno HRW ultra-fast (500 ta xxHash64 call ~2 microseconds), kintu `N = 50,000` node hole `O(N)` too slow — tokhon hierarchical HRW (2-level tree) ba Ring Hashing better.

### 3.6 Jump Consistent Hash

2014 shale Google er John Lamping ar Eric Veach **Jump Consistent Hash** publish koren — puro algorithm ta matro **5 line of code**, zero memory allocate kore (`O(1)` space), perfectly uniform (`std dev -> 0`), ar lookup time **`O(ln N)`** (1000 buckets er jonno matro ~7 iterations!).

```text
function jump_consistent_hash(key: uint64, num_buckets: int32) -> int32:
    b = -1
    j = 0
    while j < num_buckets:
        b = j
        key = key * 2862933555777941757 + 1   // 64-bit LCG PRNG step
        j = floor((b + 1) * (2^31 / ((key >> 33) + 1)))
    return b
```

**How it works intuitively:**
Algorithm ta key ke seed hishebe niye ekta deterministic pseudo-random generator chalay ar question kore: "bucket count `1` theke barate barate `num_buckets` e nile, kon kon bucket index e ei key ta jump korto?" Protita step e `j` exponentially baray (on average double hoy), tai loop ta shudhu `ln(num_buckets)` bar ghore.

**The Critical Limitation of Jump Consistent Hash:**
Jump Consistent Hash shudhu **sequentially numbered buckets `0 .. N - 1`** support kore! Apni shudhu **last bucket (`N - 1`)** add ba remove korte parben. Majhkhaner kono arbitrary server (jemon bucket `3` out of `10`) crash korle apni shudhu bucket `3` ke delete korte parben na — `N` ke `9` korle bucket `9` delete hobe, ar bucket `3` e kono server na thakle traffic fail korbe!

Tai production e Jump Consistent Hash use hoy **logical shard/partition mapping** e (jemon fixed `1,024` logical shards e key map korte, jekhane logical shard -> physical host mapping ekta separate metadata service / Raft cluster maintain kore), ar **storage cluster scaling** e jekhane nodes mostly grow kore ar failed node ke eki slot e replace kora hoy.

### 3.7 Usage Across Load Balancers, Caches, and Databases

Protita layer e consistent hashing ektu alada bhabe use hoy:

1. **Layer 7 / Layer 4 Load Balancers (Maglev, Envoy, Nginx):**
   - Goal: **Connection affinity & cache locality**. Dhorun 20 ta L7 proxy node er niche 50 ta backend app server ache, ba stateful WebSocket/gRPC stream ache. Consistent hashing (jemon Envoy `RING_HASH` ba Google's `MAGLEV` lookup table, jeta `O(1)` table lookup dey ekta prime-sized table e, typically `M = 65537`) ensure kore je eki `user_id` ba 5-tuple TCP flow shobshomoy eki backend e jay — even if L4 LB tier auto-scales!
2. **Distributed Caches (Memcached Ketama, CDN Edge Tiers):**
   - Goal: **Maximize cache hit ratio without central coordination**. Client library (ba sidecar proxy like Twemproxy/Mcrouter) ring maintain kore. Node crash korle shudhu `1/N` key miss hoy; bounded-load thakle viral video/product er load spillover hoy. Note: Redis Cluster consistent hash ring use kore na — eta **16,384 fixed hash slots** (`CRC16(key) % 16384`) use kore ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)), jeta explicit slot migration ar operational predictability dey.
3. **Distributed Databases (Cassandra, DynamoDB, ScyllaDB):**
   - Goal: **Horizontal data partitioning + deterministic replica placement**.
   - **Apache Cassandra** 64-bit Murmur3 ring (`-2^63` to `2^63 - 1`) use kore, default `num_tokens = 16` (older versions e `256` chilo, kintu 256 vnodes repair ar streaming slow kore bole Cassandra 4.0+ e allocation algorithm optimize kore 16 vnodes recommend kora hoy!).
   - **Amazon DynamoDB** internally consistent hashing + partition splitting use kore: ekta partition 10 GB data ba 1,000 WCU / 3,000 RCU cross korle storage node automatic oi hash range ke duita sub-range e split kore (details: [Key-Value Stores & DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb)).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Go: Bounded-Load Consistent Hash Ring with Virtual Nodes

Ei Go 1.22+ implementation e amra thread-safe consistent hash ring banabo jekhane **virtual nodes (weighted hardware support)** ar **Google/Vimeo Bounded-Load spillover** duitai thakbe. High-throughput API gateway ba cache router e eta direct use kora jay.

```go
package routing

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
)

const (
	// DefaultVnodesPerWeight balances ring variance (~7-8% std dev) against memory.
	DefaultVnodesPerWeight = 150
	// DefaultLoadFactor (c = 1.25) caps any node at 125% of cluster average load.
	DefaultLoadFactor = 1.25
)

var (
	ErrNoNodesAvailable = errors.New("consistent hash ring has no registered nodes")
	ErrAllNodesSaturated = errors.New("all nodes reached bounded-load capacity")
)

type NodeConfig struct {
	ID     string
	Weight int // Relative capacity multiplier (e.g., 1 for 16-core, 2 for 32-core)
}

type ringEntry struct {
	hash   uint64
	nodeID string
}

// BoundedHashRing implements consistent hashing with weighted virtual nodes
// and bounded-load spillover for hot-key protection.
type BoundedHashRing struct {
	mu            sync.RWMutex
	vnodesPerUnit int
	loadFactor    float64
	ring          []ringEntry
	nodes         map[string]NodeConfig
	activeLoad    map[string]int64
	totalLoad     int64
}

func NewBoundedHashRing(vnodesPerUnit int, loadFactor float64) *BoundedHashRing {
	if vnodesPerUnit <= 0 {
		vnodesPerUnit = DefaultVnodesPerWeight
	}
	if loadFactor < 1.0 {
		loadFactor = DefaultLoadFactor
	}
	return &BoundedHashRing{
		vnodesPerUnit: vnodesPerUnit,
		loadFactor:    loadFactor,
		nodes:         make(map[string]NodeConfig),
		activeLoad:    make(map[string]int64),
	}
}

// hash64 produces a uniform 64-bit unsigned integer from an arbitrary string.
func hash64(input string) uint64 {
	sum := sha256.Sum256([]byte(input))
	return binary.BigEndian.Uint64(sum[:8])
}

// AddNode inserts a physical node and its weighted virtual nodes onto the ring.
func (r *BoundedHashRing) AddNode(cfg NodeConfig) {
	if cfg.Weight <= 0 {
		cfg.Weight = 1
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	if _, exists := r.nodes[cfg.ID]; exists {
		return
	}
	r.nodes[cfg.ID] = cfg
	r.activeLoad[cfg.ID] = 0

	totalVnodes := r.vnodesPerUnit * cfg.Weight
	for i := 0; i < totalVnodes; i++ {
		vnodeKey := fmt.Sprintf("%s#%d", cfg.ID, i)
		r.ring = append(r.ring, ringEntry{
			hash:   hash64(vnodeKey),
			nodeID: cfg.ID,
		})
	}
	sort.Slice(r.ring, func(i, j int) bool {
		return r.ring[i].hash < r.ring[j].hash
	})
}

// RemoveNode evicts all virtual nodes belonging to nodeID from the ring.
func (r *BoundedHashRing) RemoveNode(nodeID string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if _, exists := r.nodes[nodeID]; !exists {
		return
	}
	r.totalLoad -= r.activeLoad[nodeID]
	delete(r.nodes, nodeID)
	delete(r.activeLoad, nodeID)

	filtered := r.ring[:0]
	for _, entry := range r.ring {
		if entry.nodeID != nodeID {
			filtered = append(filtered, entry)
		}
	}
	r.ring = filtered
}

// AcquireNode returns the clockwise owner for key respecting bounded-load caps.
// Callers MUST invoke ReleaseNode(nodeID) after the request completes.
func (r *BoundedHashRing) AcquireNode(key string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	nodeCount := len(r.nodes)
	if nodeCount == 0 {
		return "", ErrNoNodesAvailable
	}

	// Capacity cap: ceil(c * (totalLoad + 1) / N)
	maxPerNode := int64(math.Ceil(r.loadFactor * float64(r.totalLoad+1) / float64(nodeCount)))
	keyHash := hash64(key)

	// Binary search for the first vnode hash >= keyHash (wrap to 0 if at end).
	startIdx := sort.Search(len(r.ring), func(i int) bool {
		return r.ring[i].hash >= keyHash
	})
	if startIdx == len(r.ring) {
		startIdx = 0
	}

	// Walk clockwise, skipping duplicate physical nodes and overloaded nodes.
	visited := make(map[string]struct{}, nodeCount)
	for offset := 0; offset < len(r.ring); offset++ {
		candidate := r.ring[(startIdx+offset)%len(r.ring)].nodeID
		if _, seen := visited[candidate]; seen {
			continue
		}
		visited[candidate] = struct{}{}

		if r.activeLoad[candidate] < maxPerNode {
			r.activeLoad[candidate]++
			r.totalLoad++
			return candidate, nil
		}
		if len(visited) == nodeCount {
			break
		}
	}
	return "", ErrAllNodesSaturated
}

// ReleaseNode decrements in-flight load once a request finishes or times out.
func (r *BoundedHashRing) ReleaseNode(nodeID string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if load, ok := r.activeLoad[nodeID]; ok && load > 0 {
		r.activeLoad[nodeID] = load - 1
		r.totalLoad--
	}
}
```

**Banglish Explanation:**
Ei Go struct ta production cache router ba RPC load balancer er exact core pattern. `AddNode` e `cfg.Weight * 150` ta virtual node hash kore sorted slice e rakha hoyeche, jate `AcquireNode` `O(log(N * V))` binary search kore clockwise prothom node khuje pay. Jokhon hot key er karone primary node `maxPerNode` (`ceil(1.25 * (L + 1) / N)`) hit kore, loop ta automatically next distinct physical node e spill over kore — ar `visited` map ensure kore je eki overloaded physical node er onno vnode bar bar check na hoy. Request shesh hole `defer ring.ReleaseNode(nodeID)` call korlei load counter reset hoye jay.

### 4.2 Production TypeScript: Rendezvous (HRW) Hashing & Jump Consistent Hash

Jekhane apnar cluster size choto-to-medium (`N <= 500`) ar zero ring state chan, shekhane **Rendezvous (HRW)** best; ar jekhane millions of keys ke fixed logical shards e map korte chan `O(1)` memory te, shekhane **Jump Consistent Hash** unbeatable. Niche Node.js 20+ strict TypeScript e duitar-i clean implementation dewa holo:

```ts
import { createHash } from "node:crypto";

const JUMP_MULTIPLIER = 2862933555777941757n;
const UINT64_MASK = (1n << 64n) - 1n;
const TWO_POW_31 = 2147483648; // 2^31

/**
 * Computes a deterministic unsigned 64-bit BigInt hash from a UTF-8 string.
 * Production note: swap SHA-256 for xxHash64 / Murmur3 in ultra-hot loops.
 */
export function hashToUint64(input: string): bigint {
  const digest = createHash("sha256").update(input).digest();
  return digest.readBigUInt64BE(0);
}

/**
 * Rendezvous (Highest Random Weight) Hashing.
 * Selects the top `replicas` distinct nodes for `key` with zero ring state.
 * Time complexity: O(N log N) for full sort, O(N) when replicas === 1.
 */
export function rendezvousSelect(
  key: string,
  nodes: readonly string[],
  replicas = 1
): string[] {
  if (nodes.length === 0) {
    throw new Error("rendezvousSelect requires at least one node");
  }
  if (replicas < 1 || replicas > nodes.length) {
    throw new RangeError(
      `replicas (${replicas}) must be between 1 and nodes.length (${nodes.length})`
    );
  }

  // Fast O(N) path for single primary node lookup (no sorting allocation)
  if (replicas === 1) {
    let bestNode = nodes[0];
    let bestScore = hashToUint64(`${key}\0${bestNode}`);
    for (let i = 1; i < nodes.length; i++) {
      const candidate = nodes[i];
      const score = hashToUint64(`${key}\0${candidate}`);
      if (score > bestScore) {
        bestScore = score;
        bestNode = candidate;
      }
    }
    return [bestNode];
  }

  // Multi-replica path: score all nodes and return top K distinct hosts
  const scored = nodes.map((node) => ({
    node,
    score: hashToUint64(`${key}\0${node}`),
  }));
  scored.sort((a, b) => (a.score > b.score ? -1 : a.score < b.score ? 1 : 0));
  return scored.slice(0, replicas).map((item) => item.node);
}

/**
 * Google's Jump Consistent Hash (Lamping & Veach, 2014).
 * Maps a 64-bit key to a bucket in [0, numBuckets - 1] with O(ln N) time
 * and O(1) memory. Ideal for mapping keys to logical shards.
 */
export function jumpConsistentHash(key: bigint, numBuckets: number): number {
  if (!Number.isInteger(numBuckets) || numBuckets <= 0) {
    throw new RangeError(`numBuckets must be a positive integer, got ${numBuckets}`);
  }

  let k = key & UINT64_MASK;
  let b = -1;
  let j = 0;

  while (j < numBuckets) {
    b = j;
    // 64-bit unsigned LCG transition: k = (k * 2862933555777941757 + 1) mod 2^64
    k = (k * JUMP_MULTIPLIER + 1n) & UINT64_MASK;
    // Shift right by 33 bits to keep value in [0, 2^31 - 1]
    const denom = Number((k >> 33n) + 1n);
    j = Math.floor(((b + 1) * TWO_POW_31) / denom);
  }

  return b;
}
```

**Banglish Explanation:**
`rendezvousSelect` e null-byte separator (`\0`) use kora hoyeche jate `("ab", "c")` ar `("a", "bc")` er hash collide na kore (classic delimiter bug!). `replicas = 1` hole eta kono array sort na kore straight `O(N)` single pass e winner ber kore, ar `replicas = 3` dile top-3 distinct physical node return kore — Dynamo-style quorum writes er jonno ekdom ready. Ar `jumpConsistentHash` e JavaScript er standard `number` 53-bit precision e overflow kore bole `BigInt` ar `UINT64_MASK` use kora hoyeche, jate 64-bit LCG arithmetic Go/C++ reference implementation er shathe bit-for-bit match kore.

### 4.3 Production Envoy Proxy Config: Ring Hash & Maglev Load Balancing

Application code e ring na likhe onek shomoy Edge Proxy ba Service Mesh (Envoy / Istio) level e consistent hashing configure kora hoy, jate stateful microservices ba in-memory cache pods high locality pay:

```yaml
# envoy.yaml — Consistent hashing across cache-aware upstream pods
static_resources:
  listeners:
    - name: api_listener
      address:
        socket_address:
          address: 0.0.0.0
          port_value: 8080
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: ingress_http
                route_config:
                  name: local_route
                  virtual_hosts:
                    - name: product_service
                      domains: ["*"]
                      routes:
                        - match:
                            prefix: "/v1/products/"
                          route:
                            cluster: product_cache_cluster
                            timeout: 2s
                            # Route deterministically by tenant/product header; fallback to client IP
                            hash_policy:
                              - header:
                                  header_name: "x-product-id"
                                terminal: true
                              - connection_properties:
                                  source_ip: true
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router

  clusters:
    - name: product_cache_cluster
      connect_timeout: 0.5s
      type: STRICT_DNS
      # Use MAGLEV for O(1) lookup with fast table rebuilds, or RING_HASH for fine-grained ring size
      lb_policy: RING_HASH
      ring_hash_lb_config:
        minimum_ring_size: 1024
        maximum_ring_size: 65536
        hash_function: XX_HASH
      # Bounded-load equivalent in Envoy: limit max concurrent requests per upstream host
      circuit_breakers:
        thresholds:
          - priority: DEFAULT
            max_connections: 1024
            max_pending_requests: 512
            max_requests: 2048
      health_checks:
        - timeout: 1s
          interval: 5s
          unhealthy_threshold: 2
          healthy_threshold: 2
          http_health_check:
            path: "/healthz"
      load_assignment:
        cluster_name: product_cache_cluster
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address:
                      address: product-svc.internal
                      port_value: 9000
```

**Banglish Explanation:**
Ei Envoy configuration e `/v1/products/` traffic `x-product-id` header hash kore `RING_HASH` (using `XX_HASH`) diye upstream pod e pathano hocche. `x-product-id` header missing thakle second `hash_policy` (`source_ip`) fallback hishebe kaj korbe. `minimum_ring_size: 1024` ensure kore je 5 ta pod thakleo per-pod ~200 virtual entries toiri hoye load smooth thakbe. Ar `health_checks` kono pod unhealthy mark korle shudhu oi pod er ~`1/N` key neighbor pod e shift hobe — baki pod gulor local in-memory cache 100% warm thakbe!

## 5. System Designer's Trade-offs

Kon distribution strategy kon system e manabe sheta blindly choose kora uchit na. Niche 7 ta approach er side-by-side comparison dewa holo:

| Algorithm / Strategy | Lookup Time | Memory per Router | Key Movement on Add/Remove | Arbitrary Node Removal | Hot-Key Protection | Best Production Fit |
|---|---|---|---|---|---|---|
| **Modulo Hashing (`hash % N`)** | `O(1)` | `O(1)` | `~N/(N+1)` (90–99%) | No (remaps almost all) | None | Static fixed shard count that never changes |
| **Basic Hash Ring (no vnodes)** | `O(log N)` | `O(N)` | `~1/N` (uneven variance) | Yes | None | Pedagogical only — avoid in production |
| **Ring + Virtual Nodes** | `O(log(N * V))` | `O(N * V)` | `~1/N` (low variance) | Yes (smooth spread) | None | Memcached (Ketama), Cassandra, DynamoDB |
| **Bounded-Load Ring** | `O(log(N * V) + k)` | `O(N * V)` | `~1/N` + dynamic spillover | Yes | Strong (capped at `c * avg`) | CDNs (Vimeo/Google), read caches, stateless LBs |
| **Rendezvous (HRW) Hashing** | `O(N)` | `O(N)` | Exact `1/N` (optimal) | Yes (zero skew) | None | Small/medium clusters (`N <= 500`), replica selection |
| **Jump Consistent Hash** | `O(ln N)` | `O(1)` | Exact `1/N` | No (tail bucket only) | None | Mapping keys to fixed logical shards/buckets |
| **Fixed Hash Slots (Redis Cluster)** | `O(1)` | `O(16384)` (~32 KB) | Explicit slot migration | Yes (via control plane) | Manual slot move | Stateful KV clusters needing deterministic resharding |

### When to use Consistent Hashing

- **Distributed caching tiers (Memcached, CDN edge, in-memory L1 caches):** Jekhane nodes frequently scale up/down ba crash kore, ar cache hit ratio >95% dhore rakha critical.
- **Sticky / affinity-based Load Balancing:** Jekhane backend service local LRU cache, ML model weights, ba stateful session dhore rakhe (Envoy `RING_HASH` / `MAGLEV`).
- **Leaderless / peer-to-peer distributed databases:** Dynamo-style systems (Cassandra, ScyllaDB, Riak) jekhane kono single routing bottleneck chara je kono node coordinator hoye data locate korte pare.

### When NOT to use Consistent Hashing

- **Range queries are a primary access pattern:** Consistent hashing key gulo ke hash kore random order e choriye dey! Apni jodi `SELECT * FROM orders WHERE created_at BETWEEN t1 AND t2` chalate chan, tahole **range partitioning** use korun — hash partitioning e range query mane shob shard e scatter-gather ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)).
- **Small, static database shards with strict operational control:** Apnar jodi 8 ta PostgreSQL shard thake ar apni explicitly control korte chan kon tenant kon shard e jabe (regulatory data residency, noisy-neighbor isolation), tahole ekta **directory / lookup table** (ba fixed logical shards in etcd/ZooKeeper) ring hashing er cheye onek beshi debuggable.
- **Purely stateless microservices with no local state:** Plain REST API pods jader local cache nei tader jonno consistent hashing bekar complexity baray — **Power of Two Choices (P2C) / Least-Requests** load balancing onek bhalo tail latency dey!

### Pros & Cons

**Pros:**
- **Minimal key movement (`~1/N`):** Cluster resize korle ba node crash korle ~90%+ keys untouched thake, cache stampede ar massive network rebalancing bondho hoy.
- **Decentralized routing:** Shob router same hash function + node list jante parlei independently same decision ney — kono central routing hop lage na.
- **Natural multi-replica placement:** Ring borabor clockwise hete (ba HRW te top-K niye) easily `RF = 3` distinct physical node (or distinct availability zone) select kora jay.

**Cons:**
- **No range-scan locality:** Adjacent keys (`user:100`, `user:101`) completely different shard e thake.
- **Hot keys bypass hash balance:** Key distribution even holeo traffic distribution Zipfian hole single node melt down hote pare (unless bounded-load or key salting is added).
- **Membership consistency dependency:** Shob client er kache exact same node list na thakle temporary misrouting (stale reads / cache misses) hoy.

### Alternatives

- **Fixed Hash Slots / Logical Partitions (Redis Cluster, CockroachDB, Vitess):** Key ke fixed `M` ta logical bucket e hash korun (e.g. `16,384` slots via CRC16 or Jump Consistent Hash), ar ekta consensus-backed control plane (Raft/etcd) track korbe kon physical node kon slot own kore. Rebalancing tokhon controlled, resumable, ar auditable hoy.
- **Maglev Hashing (Google L4 LB):** Consistent hashing er table-driven variant. Protita node permutation sequence diye ekta fixed prime-sized lookup table (`M = 65537`) fill kore. Lookup exact **`O(1)`** array index — hardware-speed L4 packet forwarding er jonno ideal, kintu table rebuild time `O(M log M)` lage.
- **Directory-Based Partitioning:** Central metadata store (or cached routing table) e `tenant_id -> shard_id` mapping rakha. Enterprise multi-tenant SaaS e VIP customer ke dedicated shard e isolate korte eta superior.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Hot Keys (Celebrity / Viral SKU) Melting a Balanced Ring

- **Symptom:** Cluster er average CPU 25%, shob node e key count almost equal (~5M keys/node), kintu ekta single node (`cache-07`) 100% CPU, 10 Gbps NIC saturated, ar p99 latency 15ms theke 3.5s e jump koreche.
- **Root cause:** Consistent hashing shudhu **keys** evenly distribute kore, **requests** noy. Ekta single hot key (jemon Taylor Swift profile ba flash-sale product `sku:iphone-16`) 80,000 QPS generate korle tar hash shobshomoy `cache-07` ei land korbe.
- **Fix:** Stateless cache / LB layer e **Bounded-Load Consistent Hashing** (`c = 1.25`) enable korun jate excess traffic clockwise spillover hoy. Stateful DB / Redis write-heavy hot key hole **key salting / read-replica fan-out** (`sku:iphone-16#0` to `sku:iphone-16#9` read time e random suffix pick kore, ba L1 local in-process cache with 2–5s TTL add korun).

### Pitfall 2: Cascading Failure (Domino Crash) After One Node Dies

- **Symptom:** Ekta cache ba storage node hardware failure e down howar 2 minute por arekta node crash kore, tar 1 minute por tinti node crash kore — pura cluster collapse hoy.
- **Root cause:** Either virtual nodes khub kom chilo (`V = 1` ba `V = 5`), fole dead node er puro load tar ekta single clockwise neighbor e giye porlo; othoba cluster already 85% peak capacity te cholchilo, tai remaining nodes `1/(N-1)` extra load nite parlo na.
- **Fix:** Minimum `V = 150` vnodes (or HRW) use korun jate failure load shob `N - 1` survivors e evenly distribute hoy. Capacity planning e `N + 2` headroom rakhun (steady-state peak utilization <= 65%), ar load shedding / circuit breaking configure korun ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

### Pitfall 3: Vnode Explosion Causing Gossip Storm and Slow Repairs

- **Symptom:** 200-node Cassandra ba custom ring cluster e node join/leave korle gossip CPU spike kore, cluster convergence 30+ second ney, ar anti-entropy Merkle tree repair hours dhore chole.
- **Root cause:** Protita node e overkill virtual node count set kora hoyeche (jemon `V = 2,000` per node -> 400,000 ring entries!). Protita router e ring metadata megabytes e chole jay, gossip packet boro hoye jay, ar database token-range repair e protita choto vnode range alada kore stream korte giye massive overhead toiri hoy.
- **Fix:** Cache/LB ring e **`V = 100–200`** er moddhe thakun (er beshi variance reduction diminishing return dey: `V = 200` e ~7% std dev, `V = 2000` e ~2.2%, kintu 10x metadata cost). Stateful databases (Cassandra 4.0+) e deterministic token allocation algorithm (`allocate_tokens_for_local_replication_factor`) use kore **`V = 16`** rakhun — eta 256 random vnodes er cheyeo bhalo balance dey with 16x fewer ranges.

### Pitfall 4: Split-Brain Ring Views During Membership Churn

- **Symptom:** Rolling deployment ba auto-scaling er shomoy cache hit rate 98% theke 60% e neme jay, ar database e stale write ba duplicate key creation dekha jay.
- **Root cause:** Client A ar Client B alada ring topology dekhche (network partition ba slow gossip propagation er karone Client A notun `Node 11` ke ring e dekheche, kintu Client B ekhono dekhe ni; Details: [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection)). Dui client eki key dui alada node e likhche!
- **Fix:** Cache layer e strict deployment drain + gradual warm-up (double-read during migration window) use korun, ar aggressive health-check flapping bondho korte hysteresis (e.g., 3 consecutive failures before eviction) set korun. Stateful storage layer e **epoch / ring-version numbers** attach korun protita RPC te — wrong epoch dekhle receiving node request reject kore updated ring topology return korbe (just like Redis Cluster `MOVED` redirect).

### Pitfall 5: Ignoring Hardware Heterogeneity & Failure Domains (AZs)

- **Symptom:** Mixed instance fleet (`c6i.2xlarge` ar `c6i.8xlarge`) e choto instance gulo OOM kill hocche jokhon boro instance gulo 25% memory te idle; othoba ekta single AWS Availability Zone (AZ) down hole data unavailable hoye jacche.
- **Root cause:** Shob physical node ke equal vnode count dewa hoyeche, ar replica walk shudhu next distinct *physical host* check koreche — next distinct *AZ / rack* check kore ni!
- **Fix:** Node er RAM/CPU capacity onujayi vnode count proportionally weight korun (`vnodes = base * weight`). Replication walk e **rack/AZ-aware placement** enforce korun: clockwise hatar shomoy primary node je AZ te ache, shei AZ er onno host skip kore next different AZ er host select korun.

### 1-Minute Cheat Sheet

- **Core Problem:** Modulo hashing (`hash(k) % N`) remaps `~N/(N+1)` (90–99%) of keys whenever `N` changes, triggering cache stampedes and DB rebalancing storms.
- **Consistent Hash Ring:** Maps both keys and nodes to the same circular hash space (`0` to `2^32 - 1` or `2^64 - 1`); a key is owned by the first node found walking clockwise (`O(log(N*V))` binary search). Adding/removing a node moves only `~1/N` keys.
- **Virtual Nodes (Vnodes):** Assign `100–200` ring positions per physical node (caches/LBs) or `16` smart-allocated tokens (Cassandra 4+) to cut load variance to `< 8%`, spread failover across all survivors, and support weighted heterogeneous hardware.
- **Bounded-Load Consistent Hashing:** Caps any node at `ceil(c * (totalLoad + 1) / N)` (typically `c = 1.25`), spilling hot-key excess clockwise to the next under-loaded node — essential for CDNs and read caches under Zipfian skew.
- **Rendezvous (HRW) Hashing:** Computes `hash(key, node)` for every node and picks the highest score (`top-K` for replicas). Zero ring state, optimal `1/N` movement, `O(N)` lookup — ideal for `N <= 500`.
- **Jump Consistent Hash:** 5-line, `O(ln N)` time, `O(1)` memory algorithm with perfect uniformity, but ONLY supports sequential buckets `0 .. N-1` (no arbitrary middle-node removal) — ideal for logical shard mapping.
- **Production Reality:** Memcached uses Ketama ring, Envoy/Google use Ring Hash & `O(1)` Maglev tables, Cassandra/DynamoDB use 64-bit hash rings with AZ-aware clockwise replicas, and Redis Cluster uses `16,384` explicit hash slots instead of a ring.
- **Watch Out For:** Hash partitioning destroys range-query locality; hot keys still overload single nodes without bounded-load/salting; and ring membership drift across clients causes split-brain routing unless guarded by version epochs.
