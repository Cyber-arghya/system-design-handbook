---
title: "Graph Databases"
description: "Property graph model, Cypher queries, index-free adjacency, traversal costs, real-world use cases, and PostgreSQL recursive CTEs as an alternative."
---

# Graph Databases

> Jokhon data er cheye data er moddher relationship beshi important hoy — ar 4-hop SQL JOIN apnar database ke crawl koray — tokhon Graph Database game changer hoye daray. Ei module e amra dekhbo graph DB er bhitore ki chole, kokhon eta use korben, ar kokhon PostgreSQL recursive CTE diyei kaaj sere fela bhalo.

**Prerequisites:** [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta fintech app e real-time fraud detection build korchen. Apnar PostgreSQL database e 20 million user, 50 million device, 30 million bank card, ar 400 million transaction ache. Ekjon notun user `U_991` checkout button click korlo — apnar paase 50ms latency budget ache ei proshner uttor dewar jonno:

> *"Ei user ki kono known fraudster er sathe 3 hop er bhitore connected — same device, same phone number, same card, ba circular money transfer er maddhome?"*

Relational database e ei query likhte gele apnake 4 theke 6 ta self-join ar many-to-many junction table join korte hobe. 1-hop ar 2-hop query 8ms–25ms e hoye jay. Kintu jekhane-i apni 3-hop, 4-hop, ba variable-length path (`1..5` hops) e jaben, tokhon ki ghote?

- Protiti hop e database engine ke abar B-Tree index lookup korte hoy. Table e 400 million row thakle intermediate join result exponential bhabe fule uthe — 50,000 theke 8 million temporary row memory te spill kore.
- Query latency 20ms theke hothat 4.5 second e jump kore. Checkout timeout khay, payment fail hoy, ar fraudster taka niye chole jay.
- Schema rigid howay notun kono connection type add korte gele (jemon `SHARED_SHIPPING_ADDRESS` ba `REFERRED_BY`) abar notun junction table, foreign key, ar complex JOIN query likhte hoy.

**Analogy:** Ekta boro shohore apni jodi ekjon bondhur basha theke tar bondhur basha, tarpor tar bhai er basha khujte chan, tahole dui ta upay ache. **Relational approach** holo protiti bashay pouchhe abar puro shohore phonebook (B-Tree index) khule porer loker thikana khuje ber kora — shohore manush jotobar double hobe, phonebook khujteo totto beshi shomoy lagbe. **Graph database approach** holo protiti manush er hate tar sob bondhur bashar direct GPS pointer dewa thaka — apni phonebook na khulei ek basha theke arek bashay direct jump korben. Shohore 10 hajar manush thakuk ba 100 million, apnar 3 jon bondhu jump korte same shomoy lagbe.

Ei principle tai holo **Graph Database** er core superpower. Real-world production system e graph database shobcheye beshi dekha jay:

- **LinkedIn** — "2nd / 3rd degree connection" ar "People You May Know" (PYMK) calculate korte.
- **PayPal, Stripe, ar bKash-scale payment network** — real-time fraud ring ar money laundering cycle detect korte.
- **Netflix, Spotify, ar Amazon** — knowledge graph ar multi-hop product/content recommendation e.
- **Authorization engines (Google Zanzibar / SpiceDB / OpenFGA)** — nested folder, group, ar organization permission check korte ([Authorization Models](/track-12-security/05-authorization-models)).

## 2. Architecture & Visual Diagram

Production system e Graph Database pray kokhonoi apnar primary OLTP source of truth hoy na — eta beshirbhag shomoy **polyglot persistence** architecture er ekta specialized read/traversal engine hisebe kaaj kore. Nicher diagram e dekha jacche kivabe ekta native graph database (jemon Neo4j ba Memgraph) primary OLTP database er pashe boshe ebong bhitore kivabe direct pointer traversal chalay.

```mermaid
flowchart LR
  APP["Application / Fraud API"] -->|"Cypher over Bolt (TCP)"| QE["Query Planner & Execution Engine"]
  PG[("PostgreSQL Primary (OLTP Source of Truth)")] -->|"CDC Stream (Debezium + Kafka)"| SYNC["Graph Sync Worker"]
  SYNC -->|"Idempotent MERGE"| QE

  subgraph NGE["Native Graph Storage Engine"]
    IDX["Label / Property Index (Anchor Lookup)"]
    PC["Off-Heap Page Cache (Pinned Graph Records)"]
    NS[("Node Store (Fixed-Size 15B Records)")]
    RS[("Relationship Store (Fixed-Size 34B Doubly-Linked Records)")]
    PS[("Property Store (Key-Value Chain)")]
  end

  QE -->|"1. Find start node"| IDX
  IDX -->|"2. Direct physical record ID"| PC
  PC <--> NS
  PC <--> RS
  PC <--> PS
  NS -->|"First Rel Pointer O(1)"| RS
  RS -->|"Next Rel / Target Node Pointer O(1)"| NS
```

**Diagram walkthrough:**

- **PostgreSQL Primary + CDC Sync Worker:** Financial transaction ar user signup age PostgreSQL e ACID guarantee shoho commit hoy. Tarpor [Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) pipeline (Debezium + Kafka) sei change gulo ke sub-second lag e Graph DB te stream kore idempotent `MERGE` operation diye.
- **Bolt Protocol & Query Engine:** Application HTTP JSON er poriborte binary **Bolt protocol** (TCP connection pool) diye parameterized Cypher query pathay, ja serialization overhead komay.
- **Anchor Lookup (Label Index):** Query shuru korar jonno prothom starting node (`User {id: 'U_991'}`) khuje ber korte ekbar-i B-Tree/Range index use hoy. Eta query er ekmatro index lookup.
- **Fixed-Size Node & Relationship Stores:** Starting node peye gele ar kono global index touch kora hoy na. Protiti node record fixed-size (Neo4j classic format e 15 bytes) ar relationship record fixed-size (34 bytes). Record ID ke size diye gun korlei direct disk/memory byte offset pawa jay — `O(1)` pointer chase.
- **Off-Heap Page Cache:** Graph traversal random memory access kore. Tai native graph engine gulo hot node ar relationship store file gulo ke RAM er off-heap page cache e pin kore rakhe, jate 4-hop traversal disk I/O chharai 3ms–12ms e sesh hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 The Property Graph Model

Graph database er dui ta main data model ache: **RDF (Resource Description Framework)** triple store (`subject-predicate-object`, semantic web ar ontology er jonno) ebong **Labeled Property Graph (LPG)**. Modern backend system design e 95% khetre **Labeled Property Graph** use hoy (Neo4j, Amazon Neptune Property Graph, Memgraph, TigerGraph).

Property graph er charta building block ache:

1. **Nodes (Vertices):** Domain entity represent kore — jemon ekjon User, ekta Device, ekta Merchant, ba ekta Product.
2. **Labels:** Node ke category te group kore — jemon `:User`, `:Account`, `:FraudFlagged`. Ekta node er ekadhik label thakte pare (jemon `:User:Verified:Merchant`), ja SQL table er rigid single-type model er cheye flexible.
3. **Relationships (Edges):** Dui ta node ke connect kore. Protiti relationship er **exact ekta type** thake (jemon `:FOLLOWS`, `:USED_DEVICE`, `:TRANSFERRED`) ebong **direction** thake (source node theke target node). Kintu traversal er shomoy apni incoming, outgoing, ba undirected je kono dike same speed e jete paren.
4. **Properties:** Key-value pair (`amount: 45000`, `created_at: 1735603200`, `risk_score: 0.87`) ja **node ebong relationship duitar uporei** rakha jay. Relationship e property rakha ekta huge advantage: SQL e edge attribute rakhte alada junction table lagto, ar ekhane edge er sathei timestamp, weight, ba channel stored thake.

**Schema-optional vs Schema-enforced:** Property graph schema-less na — **schema-optional**. Production e apni kokhonoi constraint chhara graph chalan na. Protiti entity er unique natural key e **uniqueness constraint** (`CREATE CONSTRAINT user_id_unique FOR (u:User) REQUIRE u.id IS UNIQUE`) ebong anchor lookup property te **range index** define kora mandatory, nahole `MERGE` operation full label scan kore CPU burn korbe.

### 3.2 Cypher Query Language (and ISO GQL)

**Cypher** holo graph query korar declarative language (2024 e published **ISO GQL** standard er core syntax Cypher thekei inspired). SQL jemon table join describe kore, Cypher temni ASCII-art diye directly graph pattern describe kore:

- Node lekha hoy parenthesis e: `(u:User {id: 'U_991'})`
- Directed relationship lekha hoy arrow diye: `-[r:TRANSFERRED]->`
- Variable-length hop lekha hoy range diye: `-[:USED_DEVICE|USED_CARD*1..4]-(other:User)`

Protiti Cypher query char step e execute hoy:

1. **Anchor Selection:** Planner dekhe kon node er selectivity shobcheye bhalo (index lookup via `u.id = $userId`).
2. **Pattern Expansion (Expand All):** Anchor node theke relationship pointer follow kore neighbor node expand kore.
3. **Filtering & Aggregation:** `WHERE` predicate diye edge property filter kore (jemon `r.timestamp >= $cutoff`) ebong `WITH` clause diye intermediate result pipeline kore (SQL er CTE ba Unix pipe er moto).
4. **Projection & Ordering:** `RETURN`, `ORDER BY`, ar `LIMIT` diye final payload toiri kore.

Query optimize korar jonno Cypher e `EXPLAIN` (plan dekha without running) ar `PROFILE` (run kore actual **db hits** dekha) use hoy. Ekta healthy real-time Cypher query 500–5,000 db hits er bhitore thake; jodi `PROFILE` e 2,000,000 db hits dekhen, tar mane apnar query te index miss hocche ba kono unbounded path explosion ghotechhe.

### 3.3 Index-Free Adjacency: Why Graph Traversals Stay Fast

Relational database e JOIN kivabe kaaj kore? Dhorun `follows(follower_id, followee_id)` table e 100 million row ache, ebong `(follower_id, followee_id)` er upor B-Tree index ache ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).

- 1-hop query ("Alice kar kar ke follow kore?"): B-Tree root theke leaf e namte lage ~4 page read (`O(log N)`). Result: 200 jon user.
- 2-hop query ("Alice er friend-of-friend"): Sei 200 jon er protteker jonno abar B-Tree lookup = `200 * O(log N)`. Result: 40,000 row.
- 3-hop query: `40,000 * O(log N)` index probe + deduplication hash table. Table 10x boro hole B-Tree depth bare, cache hit ratio kome, ar disk random I/O spike kore.

Native Graph Database ei problem solve kore **Index-Free Adjacency** diye. Protiti node record tar nijer neighbor list er head pointer directly store kore. Relationship record gulo ekta **doubly-linked list** hisebe store hoy — protiti relationship record e thake:

- `start_node_id` (4 bytes) ebong `end_node_id` (4 bytes)
- `relationship_type_id` (2 bytes)
- `start_node_prev_rel_id` ebong `start_node_next_rel_id` (start node er adjacency chain)
- `end_node_prev_rel_id` ebong `end_node_next_rel_id` (end node er adjacency chain)
- `first_property_id` (edge property chain er pointer)

```mermaid
flowchart LR
  subgraph RDB["Relational DB (Global Index Lookup Per Hop)"]
    R1["Start: User U1"] -->|"B-Tree Lookup O(log N)"| B1["Index: follows"]
    B1 -->|"200 Neighbors"| B2["200x B-Tree Lookups O(200 log N)"]
    B2 -->|"40,000 Neighbors"| B3["40,000x B-Tree Lookups"]
  end

  subgraph GDB["Native Graph DB (Index-Free Adjacency)"]
    G1["Node Record U1 (Offset 15 * id)"] -->|"Direct Pointer O(1)"| REL1["Rel Record #402 (U1 -> U2)"]
    REL1 -->|"Next Rel Pointer O(1)"| REL2["Rel Record #819 (U1 -> U3)"]
    REL1 -->|"Target Node Offset O(1)"| G2["Node Record U2 (Offset 15 * id)"]
    G2 -->|"First Rel Pointer O(1)"| REL3["Rel Record #1205 (U2 -> U9)"]
  end
```

Ei architecture er mathematical consequence khub profound:

1. **Global Size Independence:** Graph e 1 million node thakuk ba 1 billion node, ekta node theke tar neighbor e jete cost always **`O(1)` per edge** (exact byte offset = `record_id * RECORD_SIZE`). Total traversal cost depends on **visited subgraph size `O(k)`**, total database size `N` er upor na.
2. **Dense Node Grouping:** Kono node er jodi 50,000 relationship thake (jemon `:FOLLOWS`, `:LIKED`, `:COMMENTED`), tahole sob relationship ekta chain e rakhle filter korte shomoy lagbe. Tai Neo4j er moto engine **relationship group records** use kore — type ebong direction onujayi alada chain (`:FOLLOWS` outgoing chain alada, `:USED_DEVICE` chain alada). Fole `:USED_DEVICE` traverse korar shomoy 50,000 `:FOLLOWS` edge skip kora jay `O(1)` e.

**Important caveat:** Shob "Graph Database" index-free adjacency dey na! Non-native graph DB (jemon JanusGraph on Cassandra/ScyllaDB ba Amazon Neptune's underlying B-Tree/quad-index engine) adjacency list ke underlying key-value ba wide-column store e index lookup diye simulate kore. Tara horizontally sharding shohoj kore, kintu multi-hop per-edge latency native graph engine er cheye 3x–10x beshi hoy.

### 3.4 Graph Traversal Costs, Supernodes & Distributed Sharding

Index-free adjacency kono magic bullet na. Graph traversal e tinta boro physics-level cost ache ja system designer ke hishab korte hoy:

#### 1. Exponential Branching Factor (`b^d`)

Jodi average user er 150 ta edge thake (branching factor `b = 150`):
- 1 hop: 150 nodes
- 2 hops: `150^2` = 22,500 nodes
- 3 hops: `150^3` = 3,375,000 nodes
- 4 hops: `150^4` = 506,250,000 nodes (RAM out-of-memory!)

Tai production e kokhonoi unbounded traversal (`-[*]->`) kora jay na. Always **hard hop limit** (`*1..3`), **relationship type filter**, ebong **bidirectional BFS** (start ar end duidik theke expand kora: `2 * b^(d/2)`, jekhane `d = 4` hole 506M er jaygay matro 45,000 node visit hoy!) use korte hoy.

#### 2. The Supernode (Dense Node) Problem

Social network e ekjon average user er 200 follower thake, kintu ekjon celebrity (ba e-commerce e `"Dhaka"` city node, ba payment system e ekta shared public Wi-Fi IP) er **10 million incoming edge** thakte pare. Jodi apnar traversal path kono supernode diye jay, tokhon ekta hop-ei 10 million edge expand hoye puro query thread lock kore fele ebong CPU/RAM spike hoy.

**Mitigation strategies:**
- **Avoid modeling low-cardinality enums as nodes:** `"Country:BD"` ba `"Currency:USD"` ke alada node na baniye node property hisebe rakhun.
- **Degree capping & Fan-out hubs:** Traversal er aage `COUNT { (n)--() } < 5000` check diye supernode skip korun, othoba time-bucketed intermediate node banan (`User -> DailyBucket_2026_12_19 -> Events`).
- **Direction & Relationship Type Isolation:** Celebrity node er incoming `:FOLLOWED_BY` edge 10M holeo outgoing `:FOLLOWS` edge hoyto 120 ta — shobshomoy relationship type ar direction explicitly specify korun.

#### 3. Distributed Graph Partitioning (The Minimum Edge-Cut Problem)

Relational ba Key-Value database shard kora relatively straight-forward ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)). Kintu graph shard kora **NP-hard** (minimum k-way graph cut problem). Keno?

Dhorun apnar 10 billion node graph ekta machine er RAM e dhore na, tai apni 8 ta shard e bhag korlen. Ekhon ekta 4-hop query chalanor shomoy Hop 1 Shard A te, Hop 2 Shard D te, Hop 3 Shard B te, ar Hop 4 Shard G te thakte pare. Protiti cross-shard hop ekta **network RPC round-trip (0.5ms–2ms)** — ja in-memory pointer chase (50 nanoseconds) er cheye **10,000x theke 40,000x slow**!

Ei karonei production e 90% Graph DB deployment **vertical scaling (scale-up)** kore — ekta boro machine (e.g., 512GB–2TB RAM, NVMe SSD) e puro hot graph page cache e rakhe ebong read traffic handle korte **read replicas** (full graph copy) add kore. Shudhu extreme scale (10B+ edges) e distributed graph engine (TigerGraph, Neo4j Fabric federated graphs, ba custom adjacency service over sharded KV like Meta's TAO) use hoy.

### 3.5 Core Real-World Use Cases

#### 1. Real-Time Fraud Ring Detection (Fintech / E-Commerce)

Individual fraudster ke rule engine diye dhora shohoj ("amount > $5,000 from new device"). Kintu organized **fraud rings** (synthetic identities, promo abuse, money laundering) dhora relational DB te khub kothin.

```mermaid
flowchart LR
  U1["User A (Verified)"] -->|"USED_DEVICE"| D1["Device D_88"]
  U2["User B (New Signup)"] -->|"USED_DEVICE"| D1
  U2 -->|"USED_CARD"| C1["Card BIN_4111"]
  U3["User C (Flagged Fraudster)"] -->|"USED_CARD"| C1
  U1 -->|"TRANSFERRED ($900, 10:02)"| U2
  U2 -->|"TRANSFERRED ($880, 10:15)"| U3
  U3 -->|"TRANSFERRED ($850, 10:29)"| U1
```

Graph DB te ekta single Cypher query 15ms er bhitore ei duita high-signal pattern catch korte pare:
- **Shared-identifier cluster:** Notun account `User B` kono flagged account `User C` er 2–3 hop er bhitore shared device, IP subnet, phone hash, ba card fingerprint diye linked kina.
- **Circular money flow (wash trading / layering):** Taka `A -> B -> C -> A` cycle e 24 ghontar bhitore ghurche kina, jekhane protiti hop e amount slightly kome (fee/commission cut).

#### 2. Social Networks & Mutual Connections

LinkedIn er "2nd degree connections", "14 mutual connections", ar shortest path ("You -> Rahim -> Karim -> Hiring Manager") classic graph problem. Tobe ekta critical architectural nuance ache: **News Feed generation** er jonno shudhu Graph DB use hoy na — Graph DB social graph store korleo high-QPS timeline fan-out usually Redis/Cassandra cache layer diye serve hoy ([Design a News Feed](/track-15-case-studies/02-news-feed)).

#### 3. Real-Time Recommendations & Knowledge Graphs

Batch ML model nightly run kore recommendation table pre-compute kore. Kintu ekjon user **ei muhurte** 3 ta hiking boot view korlo ar cart e tent add korlo — real-time session context niye recommendation dite Graph DB darun kaaj kore:

`Current User -> [:VIEWED] -> Product <- [:BOUGHT] <- Similar Users -> [:BOUGHT] -> Recommended Product` (filtered by in-stock + price range + not already purchased).

2025+ AI architecture e **GraphRAG** o khub popular hoyeche: [Vector Databases](/track-06-nosql-specialized-stores/10-vector-databases) diye semantically similar chunk khuje ber korar por Graph DB diye multi-hop entity relationship traverse kore LLM ke exact structured context dewa hoy.

### 3.6 Graph in SQL with Recursive CTEs: The Pragmatic Alternative

System designer hisebe ekta golden question sobshomoy ask korben: **"Amar ki sotti notun ekta Graph Database infrastructure operate korar dorkar ache, naki amar existing PostgreSQL diyei kaaj cholbe?"**

Notun database mane notun operational burden: backup/PITR, monitoring, CDC sync pipeline, eventual consistency bug, schema governance, ar on-call training. Jodi apnar graph chhoto theke medium size hoy (up to ~10M–50M edges) ebong query max 2–3 hop er bhitore bounded thake, tahole **PostgreSQL 16 with Recursive CTE** (`WITH RECURSIVE`) ekta rock-solid, zero-extra-infra solution.

Kivabe kaaj kore?
1. **Adjacency List Table:** Ekta normalized `graph_edges(from_id, to_id, edge_type, weight, created_at)` table banan.
2. **Dual Covering B-Tree Indexes:**
   - Outgoing traversal er jonno: `(from_id, edge_type, to_id) INCLUDE (weight, created_at)`
   - Incoming traversal er jonno: `(to_id, edge_type, from_id) INCLUDE (weight, created_at)`
   Index-Only Scan hole PostgreSQL heap table touch na korei traversal chalate pare ([Indexing Deep Dive](/track-04-relational-databases/02-indexing-deep-dive)).
3. **PostgreSQL 14+ Native `CYCLE` & `SEARCH` Clauses:** Aage recursive CTE te infinite loop atkate manual array check (`NOT (e.to_id = ANY(t.path))`) likhte hoto. Modern PostgreSQL e built-in `SEARCH BREADTH FIRST` ar `CYCLE to_id SET is_cycle USING path` ache, ja cleaner ebong optimizer-friendly.
4. **Hard Guards:** Always `WHERE depth < 3` ar `statement_timeout = '150ms'` set korun jate kono supernode query connection pool choke na kore.

**Crossover point (kokhon PostgreSQL chhere Native Graph DB te jaben?):**
- Jokhon apnar variable-length traversal regularly **4+ hops** e jay ebong p99 latency < 50ms maintain korte hoy.
- Jokhon edge table 100M+ row cross kore ebong B-Tree working set RAM er baire chole giye random disk I/O spike kore.
- Jokhon apnar team ke ad-hoc multi-hop pattern matching (shortest path, PageRank, community detection, fraud ring exploration) run korte hoy ja SQL e likhte 120 line unreadable recursive query hoye jay.

Jodi apnar graph shudhu **strict hierarchy / tree** hoy (jemon org chart, category tree, comment thread — jekhane cycle nai), tahole Graph DB ba recursive CTE er cheyeo **PostgreSQL `ltree` extension** ba **Closure Table** pattern aro faster (single indexed range query, < 2ms).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Real-Time Fraud Ring Detection in Cypher (Neo4j 5.x)

Nicher Cypher schema ar query gulo ekta fintech fraud detection graph er jonno design kora. Prothome uniqueness constraint ar index define kora hoyeche (mandatory for fast anchor lookup ebong idempotent writes), tarpor dui ta production query — ekta shared-identifier fraud ring detect korte, arekta circular money laundering cycle detect korte.

```text
// 1. Schema constraints & indexes (run once during migration)
CREATE CONSTRAINT account_id_unique IF NOT EXISTS
FOR (a:Account) REQUIRE a.id IS UNIQUE;

CREATE CONSTRAINT device_fp_unique IF NOT EXISTS
FOR (d:Device) REQUIRE d.fingerprint IS UNIQUE;

CREATE CONSTRAINT card_hash_unique IF NOT EXISTS
FOR (c:Card) REQUIRE c.hash IS UNIQUE;

// Range index for fast anchor filtering on flagged fraudsters
CREATE INDEX account_status_idx IF NOT EXISTS
FOR (a:Account) ON (a.riskStatus);

// 2. Idempotent ingestion from Kafka CDC event (safe on retries)
MERGE (src:Account {id: $sourceAccountId})
  ON CREATE SET src.createdAt = datetime($eventTime), src.riskStatus = 'CLEAN'
MERGE (dst:Account {id: $targetAccountId})
  ON CREATE SET dst.createdAt = datetime($eventTime), dst.riskStatus = 'CLEAN'
MERGE (dev:Device {fingerprint: $deviceFingerprint})
MERGE (src)-[u:USED_DEVICE]->(dev)
  ON CREATE SET u.firstSeen = datetime($eventTime), u.useCount = 1
  ON MATCH  SET u.lastSeen  = datetime($eventTime), u.useCount = u.useCount + 1
MERGE (src)-[tx:TRANSFERRED {txId: $txId}]->(dst)
  ON CREATE SET tx.amountCents = $amountCents, tx.createdAt = datetime($eventTime);

// 3. Real-time query: find if candidate account is within 3 hops of any CONFIRMED_FRAUD account
//    via shared Device or Card, skipping supernodes (> 500 linked accounts on a single device/card).
MATCH (candidate:Account {id: $accountId})
MATCH p = shortestPath(
  (candidate)-[:USED_DEVICE|USED_CARD*1..6]-(fraud:Account {riskStatus: 'CONFIRMED_FRAUD'})
)
WHERE candidate <> fraud
  AND all(n IN nodes(p) WHERE
    NOT (n:Device OR n:Card) OR COUNT { (n)<-[:USED_DEVICE|USED_CARD]-() } <= 500
  )
RETURN
  fraud.id AS linkedFraudAccount,
  length(p) / 2 AS accountHops,
  [n IN nodes(p) | coalesce(n.id, n.fingerprint, n.hash)] AS pathEntities
ORDER BY accountHops ASC
LIMIT 5;

// 4. Circular money-laundering detection: A -> B -> C -> A within 24 hours
//    where each hop retains at least 80% of the previous hop's amount (layering pattern).
MATCH (origin:Account {id: $accountId})
MATCH (origin)-[t1:TRANSFERRED]->(b:Account)-[t2:TRANSFERRED]->(c:Account)-[t3:TRANSFERRED]->(origin)
WHERE b <> origin AND c <> origin AND b <> c
  AND t1.createdAt >= datetime() - duration('PT24H')
  AND t2.createdAt >= t1.createdAt AND t2.createdAt <= t1.createdAt + duration('PT24H')
  AND t3.createdAt >= t2.createdAt AND t3.createdAt <= t1.createdAt + duration('PT24H')
  AND t2.amountCents >= toInteger(t1.amountCents * 0.80)
  AND t3.amountCents >= toInteger(t2.amountCents * 0.80)
RETURN
  [origin.id, b.id, c.id, origin.id] AS ringAccounts,
  [t1.amountCents, t2.amountCents, t3.amountCents] AS hopAmountsCents,
  duration.between(t1.createdAt, t3.createdAt).minutes AS cycleMinutes
LIMIT 10;
```

**Banglish explanation:**
- Query 2 te `MERGE` use kora hoyeche karon Kafka consumer at-least-once delivery dey — same event duibar asleo duplicate node ba edge create hobe na.
- Query 3 e `length(p) / 2` use kora hoyeche karon bipartite graph e `Account -> Device <- Account` dui ta edge mile ekta "account hop" hoy. Ar `COUNT { ... } <= 500` guard ta supernode (jemon kono cybercafe shared device ba corporate proxy) ke skip kore query explosion atkay.
- Query 4 e timestamp monotonicity (`t1 <= t2 <= t3`) ar amount retention check (`>= 80%`) diye false positive komano hoyeche — shadharon circular friend split ar real money-laundering layering alada kora jay.

### 4.2 Production TypeScript Client with Neo4j Driver (Timeouts, Pooling & Graceful Fallback)

Production service e raw query chalano enough na — connection pool tuning, per-query server-side timeout, read-replica routing, ebong graceful fallback dorkar jate Graph DB slow hole checkout API hang na kore.

```ts
// fraud-graph-client.ts — Production Neo4j Bolt client with strict timeouts & read routing
import neo4j, { Driver, Integer, Neo4jError } from 'neo4j-driver';

const QUERY_TIMEOUT_MS = 45; // Hard budget inside 50ms checkout SLA
const MAX_CONNECTION_POOL_SIZE = 50;
const CONNECTION_ACQUISITION_TIMEOUT_MS = 100;
const SUPERNODE_DEGREE_LIMIT = 500;

export interface FraudLinkHit {
  readonly linkedFraudAccount: string;
  readonly accountHops: number;
  readonly pathEntities: readonly string[];
}

export interface FraudCheckResult {
  readonly status: 'OK' | 'DEGRADED_TIMEOUT';
  readonly riskFlag: boolean;
  readonly hits: readonly FraudLinkHit[];
  readonly elapsedMs: number;
}

const FRAUD_PROXIMITY_CYPHER = `
  MATCH (candidate:Account {id: $accountId})
  MATCH p = shortestPath(
    (candidate)-[:USED_DEVICE|USED_CARD*1..6]-(fraud:Account {riskStatus: 'CONFIRMED_FRAUD'})
  )
  WHERE candidate <> fraud
    AND all(n IN nodes(p) WHERE
      NOT (n:Device OR n:Card) OR COUNT { (n)<-[:USED_DEVICE|USED_CARD]-() } <= $maxDegree
    )
  RETURN
    fraud.id AS linkedFraudAccount,
    toInteger(length(p) / 2) AS accountHops,
    [n IN nodes(p) | coalesce(n.id, n.fingerprint, n.hash)] AS pathEntities
  ORDER BY accountHops ASC
  LIMIT 5
`;

export class FraudGraphClient {
  private readonly driver: Driver;

  constructor(uri: string, username: string, password: string) {
    // Use neo4j+s:// scheme in production so the driver auto-routes reads to read replicas
    this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
      maxConnectionPoolSize: MAX_CONNECTION_POOL_SIZE,
      connectionAcquisitionTimeout: CONNECTION_ACQUISITION_TIMEOUT_MS,
      maxTransactionRetryTime: 30,
    });
  }

  async checkFraudProximity(accountId: string): Promise<FraudCheckResult> {
    if (!accountId.trim()) {
      throw new Error('accountId must be a non-empty string');
    }

    const startedAt = performance.now();
    // Execute on READ routing mode so traffic scales across read replicas
    const session = this.driver.session({
      defaultAccessMode: neo4j.session.READ,
      database: 'fraud',
    });

    try {
      const result = await session.executeRead(
        (tx) =>
          tx.run(FRAUD_PROXIMITY_CYPHER, {
            accountId,
            maxDegree: neo4j.int(SUPERNODE_DEGREE_LIMIT),
          }),
        { timeout: QUERY_TIMEOUT_MS }, // Server-side transaction abort on timeout
      );

      const hits: FraudLinkHit[] = result.records.map((record) => ({
        linkedFraudAccount: String(record.get('linkedFraudAccount')),
        accountHops: (record.get('accountHops') as Integer).toNumber(),
        pathEntities: record.get('pathEntities') as string[],
      }));

      return {
        status: 'OK',
        riskFlag: hits.length > 0,
        hits,
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    } catch (err: unknown) {
      const isTimeout =
        err instanceof Neo4jError &&
        (err.code === 'Neo.ClientError.Transaction.TransactionTimedOut' ||
          err.code === 'ServiceUnavailable');

      if (isTimeout) {
        // Fail-open or route to secondary async review queue instead of blocking checkout
        console.warn('Fraud graph lookup timed out; falling back to rule engine', {
          accountId,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
        return {
          status: 'DEGRADED_TIMEOUT',
          riskFlag: false,
          hits: [],
          elapsedMs: Math.round(performance.now() - startedAt),
        };
      }
      throw err;
    } finally {
      await session.close();
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}
```

**Banglish explanation:**
- `neo4j.session.READ` + `executeRead` use koray Neo4j cluster er read replica te query auto-route hoy, write leader er upor kono pressure pore na.
- `{ timeout: QUERY_TIMEOUT_MS }` server-side transaction timeout set kore — client timeout holeo server jeno background e runaway traversal na chalay.
- Timeout ba `ServiceUnavailable` hole checkout crash na kore `DEGRADED_TIMEOUT` return kore, jate upstream service rule-based fallback ba async manual review e pathate pare.

### 4.3 Graph Traversal in PostgreSQL 16 Using `WITH RECURSIVE` & Native `CYCLE` Detection

Apnar jodi existing PostgreSQL e 5–20 million edge thake ar 3-hop porjonto social recommendation ba dependency traversal dorkar hoy, tahole notun Graph DB na bosiye niche dewa pattern ta production e run korte paren.

```sql
-- 1. Adjacency list schema for a directed social/entity graph (PostgreSQL 16)
CREATE TABLE graph_edges (
  from_id    BIGINT      NOT NULL,
  to_id      BIGINT      NOT NULL,
  edge_type  SMALLINT    NOT NULL, -- 1 = FOLLOWS, 2 = USED_DEVICE, 3 = TRANSFERRED
  weight     REAL        NOT NULL DEFAULT 1.0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, edge_type, to_id)
);

-- Covering index for outgoing index-only scans (avoids heap fetches)
CREATE INDEX idx_edges_out_covering
  ON graph_edges (from_id, edge_type, to_id)
  INCLUDE (weight);

-- Reverse covering index for incoming / bidirectional traversal
CREATE INDEX idx_edges_in_covering
  ON graph_edges (to_id, edge_type, from_id)
  INCLUDE (weight);

-- 2. Bounded 3-hop BFS traversal with native PostgreSQL CYCLE detection
--    Finds "People You May Know" (2nd & 3rd degree connections ranked by mutual paths)
SET LOCAL statement_timeout = '150ms';

WITH RECURSIVE bfs(node_id, depth, root_id) AS (
  -- Anchor member: direct 1-hop follows of target user ($1 = 42001)
  SELECT
    e.to_id,
    1 AS depth,
    e.from_id AS root_id
  FROM graph_edges AS e
  WHERE e.from_id = 42001
    AND e.edge_type = 1

  UNION ALL

  -- Recursive member: expand up to depth 3, skipping supernodes via subquery cap
  SELECT
    e.to_id,
    b.depth + 1,
    b.root_id
  FROM bfs AS b
  JOIN graph_edges AS e
    ON e.from_id = b.node_id
   AND e.edge_type = 1
  WHERE b.depth < 3
    AND e.to_id <> b.root_id
)
SEARCH BREADTH FIRST BY node_id SET order_seq
CYCLE node_id SET is_cycle USING visited_path
SELECT
  bfs.node_id AS recommended_user_id,
  MIN(bfs.depth) AS min_hops,
  COUNT(*) AS connecting_paths
FROM bfs
WHERE NOT bfs.is_cycle
  AND bfs.depth >= 2
  -- Exclude users already directly followed at hop 1
  AND NOT EXISTS (
    SELECT 1
    FROM graph_edges AS direct
    WHERE direct.from_id = 42001
      AND direct.edge_type = 1
      AND direct.to_id = bfs.node_id
  )
GROUP BY bfs.node_id
ORDER BY min_hops ASC, connecting_paths DESC
LIMIT 20;
```

**Banglish explanation:**
- `INCLUDE (weight)` diye covering index banano hoyeche jate PostgreSQL shudhu B-Tree index page porei traversal sesh korte pare (Index-Only Scan), main table er heap page e random disk seek korte na hoy.
- `SEARCH BREADTH FIRST` ebong `CYCLE node_id SET is_cycle USING visited_path` PostgreSQL 14+ er SQL-standard feature. Cycle (jemon `A -> B -> A`) dekhe infinite recursion automatically bondho kore dey.
- `SET LOCAL statement_timeout = '150ms'` ekta mandatory safety net — jodi kono user celebrity node follow kore ar intermediate CTE row count explode kore, tahole query 150ms e cancel hoye baki OLTP traffic bachabe.

## 5. System Designer's Trade-offs

Kon data store choose korben sheta shudhu "graph data ache kina" tar upor depend kore na — depend kore **hop depth, latency SLA, edge volume, ar operational team capacity** er upor.

| Dimension | Native Graph DB (Neo4j / Memgraph) | Non-Native Distributed Graph (Amazon Neptune / JanusGraph) | PostgreSQL + Recursive CTE | Pre-computed Cache / Adjacency KV (Redis / DynamoDB) |
|---|---|---|---|---|
| **Storage Engine** | Fixed-size node & rel records with direct pointers | Quad-index B-Tree or Wide-Column (Cassandra/Scylla) | B-Tree heap + adjacency table | Key-value hash / sorted sets |
| **Traversal Mechanics** | Index-free adjacency (`O(1)` per edge) | Index lookup per hop (`O(log N)` per edge) | Repeated B-Tree index join per hop | Application-side multi-get per hop |
| **3–5 Hop p99 Latency (100M edges)** | 5ms–25ms (if working set in RAM) | 30ms–180ms (network/index overhead) | 400ms–10,000ms+ (spikes sharply) | 2ms–8ms (only for pre-computed 1–2 hop paths) |
| **Horizontal Write Scaling** | Hard (graph partitioning causes network hops; usually scale-up) | Moderate to Good (partitioned storage layer) | Moderate (sharding breaks cross-shard CTEs) | Excellent (linear sharding by user ID) |
| **Ad-Hoc Pattern Querying** | Excellent (Cypher / ISO GQL) | Good (Gremlin / openCypher) | Painful beyond 3 hops or dynamic edge types | Impossible (only serves pre-baked queries) |
| **Operational Overhead** | High (new DB cluster + CDC sync pipeline) | Medium (managed service, still needs sync) | Zero extra infra (already your OLTP DB) | Low–Medium (cache invalidation complexity) |
| **Typical Sweet Spot** | Real-time fraud rings, 3–6 hop traversal, < 2B edges in RAM | Huge graphs (5B+ edges) needing managed AWS integration | Org charts, 1–3 hop social/dependency queries, < 30M edges | Ultra-high QPS 1-hop feeds (500K+ RPS) |

### When to use

- Apnar core product query te **3 theke 6 hop variable-length traversal** ba **shortest-path / cycle detection** real-time e (< 50ms p99) korte hoy.
- Relationship schema rapidly evolve kore — notun entity type ba connection type pray protiti sprint e add hoy (knowledge graph, fraud intelligence, supply-chain impact analysis).
- Apnar data inherently network-shaped ar interconnected, ar SQL e query likhte gele 5+ table join ba complex recursive CTE lagche ja maintain kora impossible hoye jacche.

### When NOT to use

- Apnar workload mainly **1-hop lookup** ba **key-value fetch** (jemon "get user profile + last 20 orders") — relational DB ba DynamoDB onek sosta ar faster.
- Apnar workload **global analytical aggregation** (jemon "last 12 month er total revenue by region across 500M rows") — ekhane [Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) (ClickHouse, BigQuery) 100x better, karon graph DB full table scan e slow.
- Apnar graph ekta simple **tree / hierarchy** (categories, org chart, threaded comments) — PostgreSQL `ltree` ba Closure Table diye 2ms e solve hoy, separate Graph DB total over-engineering.
- Apnar high-throughput write ingestion (200,000+ writes/sec) lagbe ebong single-node write leader bottleneck hoye jabe — graph DB write scaling e weak.

### Pros

- **Predictable multi-hop latency:** Database 10x boro holeo local 3-hop traversal time pray constant thake (index-free adjacency).
- **Expressive query language:** 80-line SQL recursive CTE Cypher e 6 line e lekha jay, ja code review ar iteration speed dramatically baray.
- **First-class edge properties:** Relationship er upor weight, timestamp, confidence score, ar metadata directly store ar filter kora jay.
- **Built-in graph algorithms:** Shortest path, PageRank, Louvain community detection, betweenness centrality — fraud ar recommendation er jonno ready-to-use.

### Cons

- **Horizontal scaling nightmare:** Graph shard korle cross-shard edge traversal network hop e convert hoye main advantage noshto kore.
- **High RAM requirement:** Fast traversal er jonno active node + relationship store RAM page cache e fit korte hoy; disk spill hole random I/O latency 20x–50x bere jay.
- **Dual-database sync complexity:** Primary OLTP DB theke Graph DB te CDC sync lag, schema drift, ar partial failure handle korte extra engineering dorkar.
- **Smaller talent & ecosystem pool:** PostgreSQL er tulonay Cypher/GQL tuning, graph backup, ar production ops jana engineer onek kom.

### Alternatives

- **PostgreSQL + Recursive CTEs (`WITH RECURSIVE`):** Best default starting point for graphs under 30M edges and <= 3 hops.
- **PostgreSQL Apache AGE extension:** PostgreSQL er bhitorei openCypher support dey — separate cluster na bosiye graph query chalano jay (tobe native index-free adjacency er speed paben na).
- **Redis Sets / Sorted Sets (`SINTER`, `ZRANGE`):** 1-hop social graph ar instant mutual-friend count er jonno sub-millisecond alternative ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).
- **OLAP / Batch Graph Processing (Spark GraphX, DuckDB):** Real-time traversal na lege jodi nightly PageRank ba offline community detection lage, tahole batch engine use korun.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Pitfall 1 — Supernode Explosion (The Celebrity / Shared-IP Freeze):**
  - *Symptom:* 99% query 8ms e chole, kintu hothat ekta request 18 second hang kore ebong puro graph instance er CPU 100% spike kore onno sob user ke timeout khaway.
  - *Root cause:* Ekta node er 2M+ edge (jemon ekta shared corporate IP, default `"UNKNOWN"` device ID, ba celebrity user) traversal path e pore geche ebong unbounded expansion milioni intermediate path memory te load koreche.
  - *Fix:* Low-cardinality attribute ke node na baniye property rakhun, null/default value ke shared dummy node e connect kora bondho korun, ebong traversal e explicit degree cap (`COUNT { (n)--() } <= 500`) + server-side transaction timeout enforce korun.

- **Pitfall 2 — Unbounded Variable-Length Paths (`-[*]->`) Leading to OOM:**
  - *Symptom:* Graph DB pod `OOMKilled` hoye restart khacche, JVM heap ba off-heap memory graph saw-tooth pattern e crash korche.
  - *Root cause:* Developer `MATCH (a)-[:CONNECTED*]-(b)` likhechen max hop bound na diye, othoba `shortestPath` er jaygay all-paths expand korechen. Dense graph e 6 hop e path count billion cross kore.
  - *Fix:* Protiti variable-length pattern e strict upper bound (`*1..4`) mandatory korun, existence check er jonno `shortestPath` ba `EXISTS { ... }` use korun, ebong Neo4j e `dbms.memory.transaction.max_size` memory guard set korun jate single bad query puro server crash na kore.

- **Pitfall 3 — Missing Anchor Index & Full Label Scan on `MERGE`:**
  - *Symptom:* CDC ingestion worker lag continuous barche — 500 events/sec e graph DB CPU saturated hoye geche.
  - *Root cause:* `MERGE (u:User {id: $id})` run korar aage `:User(id)` te uniqueness constraint/index create kora hoy nai. Protiti event e DB puro `:User` label scan korche (`O(N)` per write).
  - *Fix:* Protiti `MERGE` anchor property te `UNIQUE` constraint banan, deployment CI te `EXPLAIN` check rakhun jate `NodeByLabelScan` production query te dhukte na pare, ebong CDC write gulo ke `UNWIND $batch` diye 200–500 event er micro-batch e commit korun.

- **Pitfall 4 — Using Graph DB as the Primary OLTP System of Record:**
  - *Symptom:* Financial balance update e race condition, slow bulk reporting query, ar schema migration e downtime hocche.
  - *Root cause:* Team puro application (billing, auth, audit log, ledger) Graph DB te rekhe diyeche, jekhane graph engine multi-entity financial ledger ba large analytical scan er jonno optimized na.
  - *Fix:* Polyglot persistence follow korun — PostgreSQL/OLTP store ke source of truth rakhun, ar Transactional Outbox + CDC diye shudhu graph-relevant entity ar edge (minimal properties, no big blobs) Graph DB te project korun.

- **Pitfall 5 — Working Set Exceeding RAM Page Cache (Random Disk I/O Cliff):**
  - *Symptom:* Dataset 20GB theke 80GB howar sathe sathe p99 traversal latency 12ms theke 650ms e jump koreche, even though query plan change hoy nai.
  - *Root cause:* Graph traversal inherently random-access pattern follow kore. Node + Relationship store file RAM er page cache e na dhorle protiti pointer hop NVMe disk read e convert hoy.
  - *Fix:* Node ar edge theke heavy payload (bio text, JSON blob, raw log) shoriye shudhu ID ar traversal-critical property rakhun (keep graph lean), page cache hit ratio monitor korun (target > 99%), ar hot working set size onujayi RAM size korun.

### 1-Minute Cheat Sheet

- **Core Value Proposition:** Graph DB stores relationships as first-class physical pointers (**index-free adjacency**), turning `O(log N)` per-hop B-Tree joins into `O(1)` pointer chases — query time depends on the visited subgraph, not total DB size.
- **Property Graph Anatomy:** Nodes (entities) + Labels (types/groups) + Directed Typed Relationships (edges) + Key-Value Properties on **both** nodes and relationships.
- **Cypher / ISO GQL Basics:** Declarative ASCII pattern matching `(a:Account)-[:TRANSFERRED]->(b:Account)`; always verify plans with `PROFILE` (watch `db hits`) and avoid `NodeByLabelScan`.
- **Golden Rule of Traversals:** Never run unbounded hops (`*`). Always cap depth (`*1..3`), filter edge types/directions early, and use bidirectional `shortestPath` to cut search space from `b^d` to `2 * b^(d/2)`.
- **Supernode Defense:** Never turn high-fan-in enums (`Country`, `Currency`, `Unknown_IP`) into nodes; cap traversal degree and enforce strict server-side query timeouts (< 50ms–150ms).
- **Scaling Reality:** Graphs are notoriously hard to shard because cross-shard edges turn 50ns RAM hops into 1ms network RPCs. Prefer **scale-up RAM + read replicas** before reaching for distributed graph sharding.
- **Pragmatic SQL Alternative:** Start with **PostgreSQL 16 `WITH RECURSIVE` + `CYCLE` + dual covering B-Tree indexes** if your graph has < 30M edges and <= 3 hops — avoid operating a second database until SQL actually hits a latency wall.
- **Architecture Pattern:** Keep your relational DB as OLTP source of truth and feed the Graph DB via **CDC (Debezium + Kafka)** with idempotent `MERGE` batches; keep heavy text/blobs out of the graph so the entire topology stays pinned in RAM page cache.
