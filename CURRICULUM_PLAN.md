# System Design & Backend Engineering Handbook — Master Curriculum Plan

> **Status:** APPROVED (2026-12-19) — all 15 tracks approved as-is, plus Track 16 (Interview Prep Appendix). Language: Banglish explanations + English technical terms. Stack: TypeScript + Go + PostgreSQL.

| Setting | Value |
|---|---|
| Site generator | VitePress + `vitepress-plugin-mermaid` + `mermaid` |
| Repo / base path | `system-design-handbook` → `base: '/system-design-handbook/'` |
| Language style | **Banglish explanations** (Bengali in Roman script) + English headings, technical terms, and code |
| Theme | Dark by default, local search, full multi-track sidebar |
| Scope | **16 Tracks · 132 Modules** (113 concept modules + 14 end-to-end case studies + 5 interview-prep modules) |
| Primary example languages | SQL (PostgreSQL), TypeScript (Node.js), Go, plus Nginx / Redis / Docker / Kubernetes YAML / Terraform / PromQL config |

---

## 0. Design Principles of This Curriculum

1. **Bottom-up learning path.** Foundations → Networking → APIs → Data → Caching → Async → Distributed theory → Architecture → Ops (DevOps, Security, Observability, Reliability) → Case studies that combine everything.
2. **One concept, one home (DRY).** Each concept is taught in depth in exactly one module; other modules link to it instead of re-explaining it. Examples:
   - Consistent hashing → taught in `track-09/10`, referenced by load balancing, sharding, caching.
   - TLS → taught in `track-02/05`, referenced by security modules.
   - Resilience patterns (timeouts, retries, circuit breakers) → taught in `track-14/02`, referenced by API and microservice modules.
   - Idempotency keys → taught in `track-03/05`, referenced by async messaging and the payment case study.
3. **Mandatory 6-section blueprint in every module** (including case studies):
   1. Core Intuition & Problem Statement
   2. Architecture & Visual Diagram (at least one valid Mermaid diagram)
   3. Deep Dive & Working Mechanism
   4. Practical Examples (Code / SQL / Config)
   5. System Designer's Trade-offs (comparison table: when to use / when NOT to use / pros / cons / alternatives)
   6. Production Pitfalls & 1-Minute Cheat Sheet
4. **How case studies map to the blueprint:** §1 = requirements + capacity estimation, §2 = high-level architecture, §3 = component deep dives and request flows, §4 = API contracts, data schemas, and key code, §5 = design decisions and alternatives, §6 = failure modes, scaling bottlenecks, and an interview-ready summary.

---

## 1. Folder Structure

```text
system-design-handbook/
├── .github/workflows/deploy.yml
├── .gitignore
├── README.md
├── CURRICULUM_PLAN.md
├── package.json
└── docs/
    ├── .vitepress/config.mts
    ├── index.md                                  # Hero + one card per track
    ├── track-01-foundations/
    ├── track-02-networking/
    ├── track-03-api-design/
    ├── track-04-relational-databases/
    ├── track-05-database-internals-scaling/
    ├── track-06-nosql-specialized-stores/
    ├── track-07-caching/
    ├── track-08-async-messaging-streaming/
    ├── track-09-distributed-systems/
    ├── track-10-architecture-patterns/
    ├── track-11-devops-cloud/
    ├── track-12-security/
    ├── track-13-observability/
    ├── track-14-reliability-sre/
    ├── track-15-case-studies/
    └── track-16-interview-prep/
```

Each track folder also gets an `index.md` overview page (track goals, learning order, module list) so every sidebar group has a landing page.

---

## 2. Tracks & Modules

### Track 01 — Foundations of System Design
`docs/track-01-foundations/` · 6 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-what-is-system-design.md` | What Is System Design? | Functional vs non-functional requirements · quality attributes (scalability, availability, latency, durability, maintainability, cost) · the design lifecycle · real-world design vs interview design · reading an architecture diagram |
| 2 | `02-scalability-fundamentals.md` | Scalability Fundamentals | Vertical vs horizontal scaling · stateless vs stateful services · the scale cube (X/Y/Z axis) · Amdahl's Law and the Universal Scalability Law · shared-nothing architecture · scaling stages from 1 user to 10M users |
| 3 | `03-performance-latency-throughput.md` | Performance: Latency, Throughput & Percentiles | Latency vs throughput vs bandwidth · latency numbers every engineer should know · percentiles (p50/p95/p99/p999) and why averages lie · tail latency amplification under fan-out · Little's Law · queueing basics and utilization vs latency curve |
| 4 | `04-availability-reliability-basics.md` | Availability, Reliability & Durability | The "nines" and downtime budgets · MTBF / MTTR · availability of components in series vs parallel · redundancy and single points of failure · durability vs availability · intro to SLI/SLO/SLA (full depth in Track 14) |
| 5 | `05-back-of-the-envelope-estimation.md` | Back-of-the-Envelope Estimation | Powers of two and unit cheat sheet · DAU → QPS → peak QPS · storage and bandwidth estimation · memory sizing for caches · server count estimation · three fully worked examples |
| 6 | `06-system-design-framework.md` | A Repeatable System Design Framework | Step 1 requirements & scope · Step 2 estimation · Step 3 API design · Step 4 data model · Step 5 high-level design · Step 6 deep dives & bottlenecks · articulating trade-offs · common anti-patterns in design reviews and interviews |

### Track 02 — Networking & Communication
`docs/track-02-networking/` · 9 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-osi-and-tcp-ip-models.md` | OSI & TCP/IP Models | Layer-by-layer responsibilities · encapsulation · what happens when you type a URL (end-to-end walkthrough) · IP addressing, CIDR, subnets, NAT · ports and sockets |
| 2 | `02-tcp-udp-quic.md` | TCP, UDP & QUIC | TCP 3-way handshake and teardown · TIME_WAIT · flow control and congestion control (slow start, CUBIC, BBR) · Nagle's algorithm · head-of-line blocking · UDP use cases · QUIC: 0-RTT, connection migration, stream multiplexing |
| 3 | `03-dns-deep-dive.md` | DNS Deep Dive | Recursive vs iterative resolution · root/TLD/authoritative servers · record types (A, AAAA, CNAME, ALIAS, MX, TXT, NS, SRV) · TTL and caching trade-offs · GeoDNS, latency-based and weighted routing · DNS failover · DNS as a failure point |
| 4 | `04-http-evolution.md` | HTTP/1.1, HTTP/2 & HTTP/3 | Request/response anatomy · methods, safety, idempotency · status code semantics · keep-alive and connection reuse · HTTP/2 multiplexing, HPACK, server push (and its deprecation) · HTTP/3 over QUIC · cookies and headers that matter |
| 5 | `05-tls-and-https.md` | TLS & HTTPS | Symmetric vs asymmetric crypto · TLS 1.2 vs 1.3 handshake · certificates, chains, and PKI · SNI · session resumption · mTLS · TLS termination points (edge, LB, sidecar) · automatic certificate management (ACME / Let's Encrypt) |
| 6 | `06-load-balancing.md` | Load Balancing | L4 vs L7 · algorithms (round robin, weighted, least connections, least response time, IP hash, consistent hashing, power of two choices) · active/passive health checks · sticky sessions · connection draining · global vs local LB · Nginx / HAProxy / Envoy / cloud LBs |
| 7 | `07-proxies-and-api-gateways.md` | Proxies & API Gateways | Forward vs reverse proxy · API gateway responsibilities (routing, auth, rate limiting, transformation, aggregation) · Backend-for-Frontend (BFF) · gateway vs service mesh vs load balancer · Kong / Envoy / Nginx examples |
| 8 | `08-cdn-and-edge.md` | CDNs & Edge Computing | Push vs pull CDN · PoPs and anycast · cache keys and variants · purge / invalidation strategies · origin shielding · signed URLs · edge compute (Workers / Lambda@Edge) · dynamic content acceleration |
| 9 | `09-real-time-communication.md` | Real-Time Communication | Short polling · long polling · Server-Sent Events · WebSockets (handshake, framing, heartbeats) · WebRTC overview · scaling WebSocket servers (pub/sub fan-out, sticky routing, connection limits) · choosing the right mechanism |

### Track 03 — API Design & Service Communication
`docs/track-03-api-design/` · 8 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-rest-api-design.md` | REST API Design | Resource modeling and naming · HTTP verbs and status codes · filtering, sorting · pagination (offset vs cursor/keyset) · error format (RFC 9457 Problem Details) · HATEOAS (pragmatic view) · bulk and long-running operations (202 + polling) |
| 2 | `02-graphql.md` | GraphQL | Schema, queries, mutations, subscriptions · resolvers · the N+1 problem and DataLoader · query complexity / depth limiting · persisted queries · caching challenges · federation for multi-team graphs |
| 3 | `03-grpc-and-protobuf.md` | gRPC & Protocol Buffers | IDL and code generation · unary, server-streaming, client-streaming, bidi-streaming · deadlines and cancellation · status codes · interceptors · gRPC load balancing pitfalls (HTTP/2 long-lived connections) · gRPC-Web and gateways |
| 4 | `04-data-serialization-schema-evolution.md` | Data Serialization & Schema Evolution | JSON vs Protobuf vs Avro vs MessagePack · binary encoding internals · backward / forward / full compatibility · field numbering and tag reuse rules · schema registries · size and CPU benchmarks |
| 5 | `05-idempotency-timeouts-retries.md` | Idempotency, Timeouts & Retries in APIs | Why networks force retries · idempotency keys (storage, TTL, response replay) · natural vs synthetic idempotency · exponential backoff with jitter · retry budgets and retry storms · client-side vs server-side timeouts · deadline propagation |
| 6 | `06-rate-limiting.md` | Rate Limiting & Throttling | Token bucket · leaky bucket · fixed window · sliding window log · sliding window counter · distributed rate limiting with Redis + Lua · per-user / per-IP / per-tenant limits · `429` and `RateLimit-*` headers · rate limiting at edge vs app |
| 7 | `07-api-contracts-versioning.md` | API Contracts, Versioning & Evolution | OpenAPI-first design · URI vs header vs media-type versioning · non-breaking vs breaking changes · deprecation and sunset policy · consumer-driven contract testing (Pact) · API linting and governance |
| 8 | `08-webhooks.md` | Webhooks & Outbound Event Delivery | Webhook vs polling · delivery guarantees and retries · HMAC signature verification · replay protection · ordering and deduplication on the receiver · webhook delivery service design · dead-letter handling |

### Track 04 — Relational Databases
`docs/track-04-relational-databases/` · 7 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-relational-model-and-normalization.md` | The Relational Model & Normalization | Tables, keys (primary, foreign, natural, surrogate) · constraints · 1NF → BCNF with examples · denormalization trade-offs · join types · UUID vs bigint keys |
| 2 | `02-indexing-deep-dive.md` | Indexing Deep Dive | B+tree structure · hash, GIN, GiST, BRIN indexes · composite indexes and column order · covering indexes (`INCLUDE`) · partial and expression indexes · selectivity and cardinality · write cost of indexes · reading `EXPLAIN ANALYZE` |
| 3 | `03-transactions-and-isolation.md` | Transactions, ACID & Isolation Levels | Atomicity, consistency, isolation, durability explained · read uncommitted → serializable · anomalies: dirty read, non-repeatable read, phantom, lost update, write skew · SSI in PostgreSQL · choosing an isolation level |
| 4 | `04-concurrency-control-mvcc-locking.md` | Concurrency Control: MVCC & Locking | Two-phase locking · MVCC in PostgreSQL (xmin/xmax, snapshots, VACUUM, bloat) · row vs table locks · `SELECT ... FOR UPDATE / SKIP LOCKED` · optimistic locking with version columns · deadlock detection and prevention · advisory locks |
| 5 | `05-query-optimization.md` | Query Planning & Optimization | Planner and statistics · join algorithms (nested loop, hash, merge) · sequential vs index vs bitmap scans · N+1 queries from ORMs · keyset pagination · slow query logs and `pg_stat_statements` · common rewrite patterns |
| 6 | `06-schema-design-and-migrations.md` | Schema Design Patterns & Zero-Downtime Migrations | Soft deletes · audit/history tables · polymorphic associations · JSONB vs columns · enums vs lookup tables · time-series in SQL · table partitioning · expand/contract migrations · backfills without locking · online schema change tools |
| 7 | `07-connection-management-pooling.md` | Connection Management & Pooling | Cost of a Postgres connection · application pools vs PgBouncer (session / transaction / statement modes) · sizing formula · prepared statements with poolers · serverless connection storms · RDS Proxy |

### Track 05 — Database Internals & Scaling
`docs/track-05-database-internals-scaling/` · 5 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-storage-engines-btree-vs-lsm.md` | Storage Engines: B-Trees vs LSM-Trees | Pages and buffer pool · write-ahead log (WAL) · B-tree updates in place · LSM: memtable, SSTables, compaction strategies (size-tiered, leveled) · read / write / space amplification · bloom filters in LSM reads · RocksDB, InnoDB, Postgres heap |
| 2 | `02-replication.md` | Replication | Single-leader, multi-leader, leaderless · synchronous vs asynchronous vs semi-sync · replication lag effects · read-your-writes, monotonic reads · failover and promotion · logical vs physical replication · Postgres streaming replication setup |
| 3 | `03-partitioning-and-sharding.md` | Partitioning & Sharding | Vertical vs horizontal partitioning · range, hash, directory/lookup-based sharding · choosing a shard key · hotspots and celebrity problem · cross-shard queries and joins · resharding strategies · Citus / Vitess overview |
| 4 | `04-backup-recovery-pitr.md` | Backup, Recovery & Point-in-Time Restore | Logical vs physical backups · WAL archiving and PITR · RPO / RTO for databases · backup verification and restore drills · snapshots in the cloud · pgBackRest / `pg_dump` examples |
| 5 | `05-newsql-distributed-sql.md` | NewSQL & Distributed SQL | Why distributed SQL · Google Spanner and TrueTime · CockroachDB / YugabyteDB / TiDB architecture · range-based sharding with Raft · distributed transactions and latency costs · when Postgres + sharding is still better |

### Track 06 — NoSQL & Specialized Data Stores
`docs/track-06-nosql-specialized-stores/` · 11 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-nosql-landscape.md` | The NoSQL Landscape & Choosing a Database | Data model taxonomy (KV, document, wide-column, graph, search, time-series) · BASE vs ACID · access-pattern-first modeling · polyglot persistence · decision flowchart for choosing a database |
| 2 | `02-key-value-stores-dynamodb.md` | Key-Value Stores & DynamoDB | Partition key and sort key · single-table design · GSIs and LSIs · capacity modes and adaptive capacity · hot partitions · conditional writes and transactions · TTL and streams |
| 3 | `03-document-databases-mongodb.md` | Document Databases & MongoDB | Document modeling: embed vs reference · schema validation · indexes · aggregation pipeline · replica sets and write concerns · sharded clusters · multi-document transactions |
| 4 | `04-wide-column-stores-cassandra.md` | Wide-Column Stores & Cassandra | Ring architecture · partition and clustering keys · query-first data modeling · tunable consistency (ONE, QUORUM, ALL) · tombstones and compaction · lightweight transactions · ScyllaDB |
| 5 | `05-search-engines-elasticsearch.md` | Search Engines & Elasticsearch | Inverted index · analyzers and tokenizers · relevance scoring (TF-IDF, BM25) · shards and replicas · near-real-time refresh · keeping search in sync with the DB (dual write vs CDC) · OpenSearch |
| 6 | `06-time-series-databases.md` | Time-Series Databases | Time-series workload characteristics · TimescaleDB hypertables · InfluxDB / Prometheus TSDB · compression (delta-of-delta, Gorilla) · downsampling and retention policies · high-cardinality problems |
| 7 | `07-graph-databases.md` | Graph Databases | Property graph model · Cypher queries · index-free adjacency · graph traversal costs · use cases (social, fraud, recommendations) · graph in SQL with recursive CTEs as an alternative |
| 8 | `08-object-storage-s3.md` | Object & Blob Storage (S3) | Objects vs files vs blocks · durability model (erasure coding) · S3 consistency model · presigned URLs · multipart and resumable uploads · storage classes and lifecycle rules · serving media through a CDN |
| 9 | `09-columnar-olap-warehouses.md` | Columnar Storage & OLAP Warehouses | OLTP vs OLAP · row vs column storage · column compression and vectorized execution · star / snowflake schemas · ClickHouse, BigQuery, Snowflake, Redshift · data lakes and lakehouses (Parquet, Iceberg) |
| 10 | `10-vector-databases.md` | Vector Databases & Semantic Search | Embeddings · distance metrics · exact vs approximate nearest neighbor · HNSW and IVF indexes · pgvector · hybrid (keyword + vector) search · RAG retrieval architecture |
| 11 | `11-geospatial-indexing.md` | Geospatial Indexing | Geohash · quadtrees · Google S2 and Uber H3 · R-trees · PostGIS queries · Redis GEO · proximity search at scale |

### Track 07 — Caching
`docs/track-07-caching/` · 6 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-caching-fundamentals.md` | Caching Fundamentals | Why caching works (locality, skewed access) · the cache hierarchy (CPU → browser → CDN → app → DB buffer) · hit ratio math and its effect on latency · what to cache and what not to · local (in-process) vs distributed caches |
| 2 | `02-caching-strategies.md` | Caching Strategies | Cache-aside · read-through · write-through · write-behind (write-back) · write-around · refresh-ahead · consistency implications of each · code for each pattern |
| 3 | `03-eviction-and-invalidation.md` | Eviction Policies & Cache Invalidation | LRU, LFU, FIFO, ARC, W-TinyLFU · TTL design and jitter · explicit invalidation vs expiry · versioned / namespaced keys · CDC-driven invalidation · race conditions between DB update and cache delete |
| 4 | `04-redis-deep-dive.md` | Redis Deep Dive | Data structures (strings, hashes, lists, sets, sorted sets, streams, bitmaps, HyperLogLog) · single-threaded event loop and I/O threads · persistence (RDB, AOF) · pipelining and Lua scripting · Sentinel vs Redis Cluster (hash slots) · memory management and eviction · Valkey |
| 5 | `05-distributed-caching-failure-modes.md` | Distributed Caching Failure Modes | Cache stampede / thundering herd · request coalescing (single-flight) · probabilistic early expiration · cache penetration and negative caching · cache avalanche · hot keys and key splitting · cold start and cache warming |
| 6 | `06-http-and-edge-caching.md` | HTTP & Edge Caching | `Cache-Control` directives · `ETag` / `Last-Modified` and conditional requests · `stale-while-revalidate` / `stale-if-error` · `Vary` and cache key explosion · private vs shared caches · Nginx proxy cache configuration |

### Track 08 — Asynchronous Systems, Messaging & Streaming
`docs/track-08-async-messaging-streaming/` · 9 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-async-processing-fundamentals.md` | Asynchronous Processing Fundamentals | Sync vs async request handling · producer / consumer model · queues as buffers and shock absorbers · back-pressure · point-to-point vs pub/sub · temporal decoupling · when async makes things worse |
| 2 | `02-message-queues-rabbitmq-sqs.md` | Message Queues: RabbitMQ & SQS | AMQP model (exchanges, bindings, queues) · exchange types · acknowledgements and prefetch · dead-letter queues · priority and delayed messages · SQS standard vs FIFO · visibility timeout |
| 3 | `03-kafka-deep-dive.md` | Apache Kafka Deep Dive | The distributed commit log · topics, partitions, offsets · producers (acks, batching, idempotent producer) · consumer groups and rebalancing · replication, ISR, leader election (KRaft) · retention and log compaction · transactions and exactly-once |
| 4 | `04-delivery-semantics-ordering.md` | Delivery Semantics & Ordering | At-most-once · at-least-once · effectively-exactly-once · idempotent consumers and dedup stores · ordering guarantees per partition / key · poison messages · retry topics and DLQs |
| 5 | `05-event-driven-architecture.md` | Event-Driven Architecture | Events vs commands vs queries · event notification vs event-carried state transfer · choreography vs orchestration · event schema design and versioning · schema registry · eventual consistency UX |
| 6 | `06-transactional-outbox-cdc.md` | Dual Writes, Transactional Outbox & CDC | The dual-write problem · transactional outbox pattern · polling publisher vs log tailing · Debezium CDC from Postgres WAL · inbox pattern for consumers · ordering and replay |
| 7 | `07-background-jobs-scheduling.md` | Background Jobs & Distributed Scheduling | Job queues (BullMQ, Sidekiq, Celery) · job lifecycle, retries, and timeouts · delayed and recurring jobs · Postgres-as-a-queue (`SKIP LOCKED`) · distributed cron and leader-based schedulers · workflow engines (Temporal) |
| 8 | `08-stream-processing.md` | Stream Processing | Bounded vs unbounded data · event time vs processing time · windows (tumbling, sliding, session) · watermarks and late data · stateful processing and checkpoints · Kafka Streams and Apache Flink · Lambda vs Kappa architecture |
| 9 | `09-batch-processing-data-pipelines.md` | Batch Processing & Data Pipelines | MapReduce model · Apache Spark (RDDs, DataFrames, shuffles) · ETL vs ELT · orchestration (Airflow) · data quality and idempotent pipelines · backfills · batch vs streaming decision guide |

### Track 09 — Distributed Systems Theory & Patterns
`docs/track-09-distributed-systems/` · 12 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-distributed-systems-fundamentals.md` | Distributed Systems Fundamentals | Why distribute · the 8 fallacies of distributed computing · partial failure · system models (synchronous, asynchronous, partially synchronous) · crash vs Byzantine faults · the two generals problem |
| 2 | `02-cap-and-pacelc.md` | CAP Theorem & PACELC | Precise CAP definitions · why "pick two" is misleading · CP vs AP systems in practice · PACELC: latency vs consistency in normal operation · classifying real databases |
| 3 | `03-consistency-models.md` | Consistency Models | Linearizability · sequential consistency · causal consistency · eventual consistency · session guarantees (read-your-writes, monotonic reads/writes, writes-follow-reads) · strong vs eventual cost comparison |
| 4 | `04-time-clocks-ordering.md` | Time, Clocks & Ordering | Physical clocks and NTP drift · why timestamps lie · Lamport clocks · vector clocks · hybrid logical clocks · happens-before relation · TrueTime |
| 5 | `05-consensus-raft-paxos.md` | Consensus: Raft & Paxos | The consensus problem and FLP impossibility · Raft leader election, log replication, safety · membership changes · Paxos overview · quorum math · etcd and ZooKeeper as consensus services |
| 6 | `06-leader-election-distributed-locks.md` | Leader Election, Leases & Distributed Locks | Lease-based leadership · fencing tokens · distributed locks with etcd / ZooKeeper / Postgres · the Redlock debate · split-brain scenarios · lock-free alternatives |
| 7 | `07-distributed-transactions-sagas.md` | Distributed Transactions & Sagas | Two-phase commit and its blocking problem · 3PC · Saga pattern (orchestration vs choreography) · compensating transactions · TCC (Try-Confirm-Cancel) · semantic locks and isolation in sagas |
| 8 | `08-conflict-resolution-crdts.md` | Conflict Resolution & CRDTs | Concurrent writes · last-write-wins and data loss · version vectors and siblings · CRDTs (G-Counter, PN-Counter, OR-Set, LWW-Register, sequence CRDTs) · operational transformation · local-first software |
| 9 | `09-quorums-gossip-failure-detection.md` | Quorums, Gossip & Failure Detection | Quorum reads/writes (R + W > N) · sloppy quorums and hinted handoff · read repair and anti-entropy with Merkle trees · gossip protocols · SWIM membership · heartbeats and phi-accrual failure detectors |
| 10 | `10-consistent-hashing.md` | Consistent Hashing & Data Distribution | Problems with modulo hashing · the hash ring · virtual nodes · bounded-load consistent hashing · rendezvous (HRW) hashing · jump consistent hash · usage in LBs, caches, and databases |
| 11 | `11-unique-id-generation.md` | Unique ID Generation at Scale | Auto-increment limits · UUIDv4 vs UUIDv7 · ULID · Twitter Snowflake · ticket servers and range allocation · index locality and sortability · clock-skew handling |
| 12 | `12-probabilistic-data-structures.md` | Probabilistic Data Structures | Bloom filters (and counting / cuckoo filters) · Count-Min Sketch · HyperLogLog · Top-K / heavy hitters · MinHash for similarity · error-bound math and sizing |

### Track 10 — Architecture Patterns & Backend Engineering
`docs/track-10-architecture-patterns/` · 9 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-monolith-vs-microservices.md` | Monoliths, Modular Monoliths & Microservices | Monolith strengths · modular monolith · microservice benefits and real costs · service decomposition by business capability · data ownership (database-per-service) · distributed monolith anti-pattern · team topology / Conway's Law |
| 2 | `02-domain-driven-design.md` | Domain-Driven Design | Ubiquitous language · bounded contexts and context maps · entities, value objects, aggregates · aggregate design rules · domain events · anti-corruption layer |
| 3 | `03-clean-hexagonal-architecture.md` | Clean & Hexagonal Architecture | Layered architecture · ports and adapters · dependency inversion · use cases / application services · testing strategy per layer · project folder structure in TypeScript and Go |
| 4 | `04-service-discovery-service-mesh.md` | Service Discovery & Service Mesh | Client-side vs server-side discovery · service registries (Consul, Kubernetes DNS) · sidecar proxies · Istio / Linkerd features (mTLS, retries, traffic splitting) · sidecarless / ambient mesh · when a mesh is overkill |
| 5 | `05-cqrs-event-sourcing.md` | CQRS & Event Sourcing | Command / query separation · read models and projections · event store design · snapshots · rebuilding projections · eventual consistency of read side · when NOT to use event sourcing |
| 6 | `06-serverless-architecture.md` | Serverless Architecture | FaaS execution model · cold starts and mitigation · event sources and triggers · concurrency limits · state management · cost model vs containers · serverless anti-patterns |
| 7 | `07-backend-concurrency-models.md` | Backend Concurrency Models | Processes vs threads · thread-per-request · event loop (Node.js internals, libuv) · async/await · goroutines and the Go scheduler · actor model · CPU-bound vs I/O-bound workloads · race conditions and synchronization primitives |
| 8 | `08-multi-tenancy-saas.md` | Multi-Tenancy & SaaS Architecture | Silo vs pool vs bridge models · tenant isolation (row-level security, schema-per-tenant, DB-per-tenant) · noisy neighbors · tenant-aware routing · per-tenant limits and billing metering · tenant data migration |
| 9 | `09-legacy-migration-strangler-fig.md` | Legacy Modernization & the Strangler Fig | Big-bang rewrite risks · strangler fig pattern · branch by abstraction · parallel run and shadow traffic · data migration and dual-reads · decommissioning |

### Track 11 — DevOps, Containers & Cloud
`docs/track-11-devops-cloud/` · 9 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-linux-for-backend-engineers.md` | Linux for Backend Engineers | Processes, signals, and graceful shutdown · file descriptors and `ulimit` · `epoll` and I/O models · memory (virtual memory, page cache, OOM killer) · namespaces and cgroups (container foundations) · essential debugging commands |
| 2 | `02-docker-and-containers.md` | Docker & Containers | Images, layers, and union filesystems · multi-stage builds · non-root and distroless images · layer caching · container networking and volumes · Docker Compose for local dev · image security scanning |
| 3 | `03-kubernetes-core-concepts.md` | Kubernetes Core Concepts | Control plane and nodes · Pods, ReplicaSets, Deployments · Services and Ingress / Gateway API · ConfigMaps and Secrets · liveness / readiness / startup probes · namespaces and labels |
| 4 | `04-kubernetes-in-production.md` | Kubernetes in Production | Requests, limits, and QoS classes · HPA / VPA / Cluster Autoscaler / KEDA · PodDisruptionBudgets · affinity, taints, tolerations · StatefulSets · Helm and Kustomize · operators and CRDs |
| 5 | `05-ci-cd-pipelines.md` | CI/CD Pipelines | Continuous integration principles · trunk-based development · pipeline stages (lint, test, build, scan, deploy) · GitHub Actions workflows · artifact versioning · environment promotion · pipeline security (OIDC to cloud, no long-lived keys) |
| 6 | `06-deployment-strategies.md` | Deployment & Release Strategies | Recreate · rolling · blue-green · canary with automated analysis · feature flags and dark launches · rollback strategies · coupling deployments with DB migrations safely |
| 7 | `07-infrastructure-as-code-gitops.md` | Infrastructure as Code & GitOps | Declarative vs imperative · Terraform (providers, state, locking, modules, workspaces) · drift detection · policy as code · GitOps with Argo CD / Flux · environment parity |
| 8 | `08-cloud-architecture-fundamentals.md` | Cloud Architecture Fundamentals | Regions and availability zones · VPC, subnets, route tables, NAT, security groups · managed vs self-hosted services · IAM fundamentals · shared responsibility model · Well-Architected Framework pillars |
| 9 | `09-cloud-cost-optimization.md` | Cloud Cost Optimization (FinOps) | Cost drivers (compute, storage, egress, managed service premiums) · rightsizing · spot / preemptible instances · reserved capacity and savings plans · storage tiering · cost allocation tags · cost-aware architecture decisions |

### Track 12 — Security
`docs/track-12-security/` · 9 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-security-fundamentals-threat-modeling.md` | Security Fundamentals & Threat Modeling | CIA triad · defense in depth · least privilege · zero trust principles · STRIDE threat modeling · attack surface reduction · security in the SDLC |
| 2 | `02-authentication.md` | Authentication | Password storage (Argon2id, bcrypt, salting, peppering) · session-based auth · token-based auth · MFA / TOTP · passkeys and WebAuthn · account recovery and brute-force protection |
| 3 | `03-oauth2-and-oidc.md` | OAuth 2.0 & OpenID Connect | Roles and flows · authorization code + PKCE · client credentials · device flow · scopes and consent · ID tokens vs access tokens · SSO and identity providers · common OAuth vulnerabilities |
| 4 | `04-jwt-and-session-management.md` | JWTs & Session Management | JWT structure and signing algorithms (HS256 vs RS256 vs EdDSA) · validation checklist · revocation strategies · refresh token rotation and reuse detection · cookie security flags · where to store tokens in browsers |
| 5 | `05-authorization-models.md` | Authorization Models | ACLs · RBAC · ABAC · ReBAC and Google Zanzibar (SpiceDB / OpenFGA) · policy engines (OPA / Cedar) · row-level security in Postgres · centralized vs embedded authorization |
| 6 | `06-web-application-security-owasp.md` | Web Application Security (OWASP Top 10) | Injection (SQL, command) · XSS and CSP · CSRF · SSRF · broken access control and IDOR · CORS done right · security headers · input validation and output encoding |
| 7 | `07-encryption-secrets-management.md` | Encryption & Secrets Management | Encryption in transit vs at rest · envelope encryption with KMS · key rotation · HashiCorp Vault and cloud secret managers · secrets in Kubernetes · field-level encryption and tokenization of PII |
| 8 | `08-network-security-ddos.md` | Network Security & DDoS Protection | Network segmentation and private subnets · firewalls and security groups · WAF rules · DDoS types (volumetric, protocol, L7) and mitigation · bastion hosts vs identity-aware proxies · mTLS between services |
| 9 | `09-supply-chain-security-compliance.md` | Supply Chain Security & Compliance | Dependency vulnerability scanning · SBOMs · image signing (Sigstore / cosign) · SLSA levels · audit logging · GDPR / PII handling, data retention and deletion · SOC 2 basics for engineers |

### Track 13 — Observability
`docs/track-13-observability/` · 6 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-observability-fundamentals.md` | Observability Fundamentals | Monitoring vs observability · logs, metrics, traces, profiles · cardinality and cost · Golden Signals, RED, USE methods · instrumentation strategy · OpenTelemetry architecture (SDK, collector, exporters) |
| 2 | `02-logging.md` | Logging at Scale | Structured logging (JSON) · log levels and what to log · correlation / request IDs · centralized pipelines (Fluent Bit → Loki / Elasticsearch) · sampling and retention · PII redaction |
| 3 | `03-metrics-and-prometheus.md` | Metrics & Prometheus | Counters, gauges, histograms, summaries · pull vs push model · PromQL essentials · recording rules · label cardinality control · long-term storage (Thanos / Mimir) |
| 4 | `04-distributed-tracing.md` | Distributed Tracing | Traces, spans, attributes · W3C Trace Context propagation · OpenTelemetry instrumentation in Node.js and Go · head vs tail sampling · Jaeger / Tempo · linking traces with logs and metrics (exemplars) |
| 5 | `05-alerting-and-dashboards.md` | Alerting & Dashboards | Symptom-based vs cause-based alerts · SLO burn-rate alerting (multi-window, multi-burn-rate) · alert routing and deduplication (Alertmanager) · alert fatigue · dashboard design hierarchy · runbook links |
| 6 | `06-profiling-performance-debugging.md` | Profiling & Performance Debugging | CPU and memory profiling · flame graphs · Go pprof and Node.js profiling · memory leak hunting · continuous profiling (Pyroscope) · eBPF-based observability · a systematic performance debugging method |

### Track 14 — Reliability Engineering & SRE
`docs/track-14-reliability-sre/` · 7 modules

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-sre-principles-slos-error-budgets.md` | SRE Principles, SLOs & Error Budgets | SLI selection · writing SLOs · SLAs and penalties · error budgets and policies · toil reduction · reliability vs feature velocity |
| 2 | `02-resilience-patterns.md` | Resilience Patterns | Timeouts everywhere · retries with backoff and jitter (applied view) · circuit breakers (states and tuning) · bulkheads · fallbacks and graceful degradation · hedged requests · implementation in TypeScript and Go |
| 3 | `03-load-shedding-backpressure.md` | Load Shedding, Backpressure & Overload Control | Why systems collapse under overload (metastable failures) · admission control · priority-based shedding · adaptive concurrency limits · queue management (CoDel, LIFO under load) · client-side throttling |
| 4 | `04-high-availability-disaster-recovery.md` | High Availability, Disaster Recovery & Multi-Region | HA within a region (multi-AZ) · RPO / RTO targets · DR strategies (backup-restore, pilot light, warm standby, active-active) · multi-region data replication · global traffic routing · cell-based architecture and blast radius |
| 5 | `05-capacity-planning-load-testing.md` | Capacity Planning & Load Testing | Demand forecasting · headroom and N+1/N+2 planning · load vs stress vs soak vs spike tests · k6 scripts · finding the knee of the curve · autoscaling policies and their limits |
| 6 | `06-chaos-engineering.md` | Chaos Engineering | Principles and steady-state hypothesis · blast radius control · fault injection (latency, errors, node kill, network partition) · game days · tooling (Chaos Mesh, Litmus, AWS FIS) |
| 7 | `07-incident-management-postmortems.md` | Incident Management & Postmortems | On-call design · severity levels · incident roles (commander, comms, ops) · communication templates · runbooks · blameless postmortems and action item tracking · learning from incidents |

### Track 15 — End-to-End Real-World Case Studies
`docs/track-15-case-studies/` · 14 modules — each one follows the 6-section blueprint and links back to the concept modules it uses.

| # | File | Title | Key Concepts Exercised |
|---|---|---|---|
| 1 | `01-url-shortener.md` | Design a URL Shortener (TinyURL / Bitly) | Base62 encoding, ID generation, read-heavy caching, 301 vs 302, analytics pipeline, custom aliases, expiry |
| 2 | `02-news-feed.md` | Design a News Feed (Twitter / Instagram) | Fan-out on write vs read, hybrid fan-out for celebrities, timeline cache, ranking, media storage, pagination |
| 3 | `03-chat-messaging-system.md` | Design a Chat System (WhatsApp / Slack) | WebSockets at scale, presence, message ordering and IDs, delivery receipts, offline sync, group chat fan-out, E2E encryption overview |
| 4 | `04-notification-system.md` | Design a Notification System | Multi-channel (push, SMS, email), templates, user preferences, priority queues, rate limiting, retries and dedup, provider failover |
| 5 | `05-video-streaming-platform.md` | Design a Video Streaming Platform (YouTube / Netflix) | Resumable uploads, transcoding pipeline, adaptive bitrate (HLS/DASH), CDN strategy, metadata DB, view counting |
| 6 | `06-ride-sharing-service.md` | Design a Ride-Sharing Service (Uber / Lyft) | Location ingestion, geospatial indexing (H3), driver matching, trip state machine, surge pricing, ETA |
| 7 | `07-search-autocomplete.md` | Design Search Autocomplete (Typeahead) | Trie with top-K caching, data collection pipeline, ranking, sharding the trie, client debouncing, CDN/browser caching |
| 8 | `08-web-crawler.md` | Design a Web Crawler | URL frontier, politeness and robots.txt, DNS caching, dedup with Bloom filters and content hashing, distributed workers, freshness |
| 9 | `09-distributed-file-storage.md` | Design Cloud File Storage (Google Drive / Dropbox) | Chunking and dedup, metadata service, sync protocol, conflict handling, block storage on S3, sharing and permissions |
| 10 | `10-payment-system.md` | Design a Payment System (Stripe) | Idempotency keys, double-entry ledger, payment state machine, PSP integration, reconciliation, exactly-once money movement, PCI scope |
| 11 | `11-ticket-booking-flash-sale.md` | Design Ticket Booking & Flash Sales (Ticketmaster) | Seat inventory contention, reservations with TTL holds, virtual waiting room, optimistic vs pessimistic locking, bot protection |
| 12 | `12-distributed-key-value-store.md` | Design a Distributed Key-Value Store (Dynamo) | Consistent hashing, replication, quorums, vector clocks, hinted handoff, Merkle-tree anti-entropy, gossip membership |
| 13 | `13-collaborative-document-editor.md` | Design a Collaborative Editor (Google Docs) | OT vs CRDTs, real-time sync over WebSockets, cursor presence, version history, offline editing, document sharding |
| 14 | `14-ad-click-aggregator.md` | Design an Ad Click Event Aggregator | High-volume ingestion with Kafka, stream aggregation windows, exactly-once counting, late events, OLAP storage, reconciliation with batch |

### Track 16 — Interview Prep Appendix
`docs/track-16-interview-prep/` · 5 modules — builds on Track 01 Module 06 (the design framework) without repeating it.

| # | File | Title | Subtopics |
|---|---|---|---|
| 1 | `01-how-interviews-are-evaluated.md` | How System Design Interviews Are Evaluated | Interview formats (product design, infra design, API design) · evaluation rubric (problem navigation, solution design, technical depth, communication) · junior vs senior vs staff signals · 45-minute time plan · red flags interviewers watch for |
| 2 | `02-requirements-estimation-drills.md` | Requirements & Estimation Drills | Clarifying-question checklist · turning vague prompts into scoped requirements · 8 timed estimation drills with worked answers · sanity-checking numbers · presenting estimates concisely |
| 3 | `03-building-blocks-decision-guide.md` | Building Blocks Decision Guide | Requirement → component mapping (cache, queue, search, blob store, CDN, DB type) · numbers to memorize · default architecture skeleton · how to justify each box on the whiteboard |
| 4 | `04-deep-dive-questions-trade-off-phrasebook.md` | Deep-Dive Questions & Trade-off Phrasebook | 40 common interviewer follow-ups with model answers · trade-off phrasing patterns · handling "what if traffic 10x?" and "what if this node dies?" · recovering from mistakes mid-interview |
| 5 | `05-practice-plan-problem-bank.md` | Practice Plan & Problem Bank | 8-week study plan mapped to Tracks 01–15 · 30 practice problems with hints and key concepts · mock interview checklist · self-review scoring sheet |

---

## 3. Navigation Plan (for Phase 1)

- **Top navbar:** Home · Foundations · Data (Tracks 04–07) · Distributed & Async (Tracks 08–09) · Architecture (Track 10) · Operations (Tracks 11–14) · Case Studies · Interview Prep.
- **Sidebar:** one collapsible group per track, modules in the numbered order above.
- **Landing page:** Hero section ("System Design & Backend Engineering Handbook") plus 16 feature cards, one per track, each linking to its track overview.

## 4. Execution Order After Approval

1. **Phase 1:** Scaffold the project (Node.js, VitePress, mermaid plugin, config, landing page, track index pages).
2. **Phase 2:** Write content **one track at a time** (Track 01 → Track 16). After each track, check every file in it for all 6 sections, a valid Mermaid diagram, real code, a trade-offs table, and a cheat sheet, and run a build.
3. **Phase 3:** Final `npm run docs:build` with zero dead links or errors.
4. **Phase 4:** GitHub Actions deploy workflow, `.gitignore`, `README.md`, `git init` + initial commit, and push instructions.

## 5. Approved Decisions (2026-12-19)

1. **Scope:** All 15 original tracks (127 modules) approved as-is.
2. **Language style:** Banglish explanations (Bengali written in Roman script) + English headings, technical terms, and code.
3. **Code languages:** TypeScript + Go + PostgreSQL, plus Nginx / Redis / Docker / Kubernetes / Terraform / PromQL config.
4. **Additions:** Track 16 — Interview Prep Appendix (5 modules). Final total: **16 tracks · 132 modules**.
