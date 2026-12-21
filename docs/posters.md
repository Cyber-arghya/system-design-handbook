---
title: "Pre-Interview Visual Wall Posters"
description: "Single-page 5-minute pre-interview visual comparison matrices across databases, consistency models, messaging, caching, load balancing, and resilience."
---

# Pre-Interview Visual Wall Posters

> Interview-er 5 minute age puro handbook revise korar jonno 6-ta master comparison matrix ek page-e. Proyojon hole uporer navbar-er **Sidebar / Outline** hide ba **Fullscreen** icon click kore full-width dekhun!

---

## Poster 1 · Database & Storage Picker

| Workload / Pattern | Best Choice | Why | Avoid When | Deep Dive |
|---|---|---|---|---|
| Relational ACID, complex joins, transactions | **PostgreSQL 16** | MVCC, rich indexes (B+Tree, GIN, GiST), SQL | Massive global write scale (&gt;50k write QPS) | [Track 04](/track-04-relational-databases/) |
| Predictable single-digit ms KV / single-table at massive scale | **DynamoDB** | Serverless, auto-sharded, consistent single-digit ms | Ad-hoc multi-attribute queries & joins | [Track 06 M02](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) |
| High write throughput, time-ordered / wide-column | **Cassandra / ScyllaDB** | Leaderless ring, linear write scale, tunable quorum | Complex joins, strong multi-row ACID | [Track 06 M04](/track-06-nosql-specialized-stores/04-wide-column-stores-cassandra) |
| Flexible nested documents, rapid schema iteration | **MongoDB** | Rich document model, aggregation pipeline | Heavy cross-collection normalized joins | [Track 06 M03](/track-06-nosql-specialized-stores/03-document-databases-mongodb) |
| Full-text search, faceted filtering, log search | **Elasticsearch / OpenSearch** | Inverted index, BM25 relevance, aggregations | Primary source of truth (use CDC from DB) | [Track 06 M05](/track-06-nosql-specialized-stores/05-search-engines-elasticsearch) |
| Analytics, aggregations over billions of rows | **ClickHouse / BigQuery** | Columnar storage, vectorized execution, compression | Single-row OLTP updates/deletes | [Track 06 M09](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses) |
| Semantic / AI RAG similarity search | **pgvector / Qdrant / Pinecone** | HNSW / IVF approximate nearest neighbor | Exact relational reporting | [Track 06 M10](/track-06-nosql-specialized-stores/10-vector-databases) |
| Blobs, images, videos, backups | **S3 / Cloudflare R2** | 11 nines durability, cheap, CDN-friendly | Low-latency small structured records | [Track 06 M08](/track-06-nosql-specialized-stores/08-object-storage-s3) |

---

## Poster 2 · Consistency & CAP / PACELC Matrix

| Model | Guarantee | Latency Cost | Typical System | Deep Dive |
|---|---|---|---|---|
| **Linearizability (Strong)** | Every read sees latest completed write globally | High (consensus / quorum RTT) | Spanner, etcd, CockroachDB | [Track 09 M03](/track-09-distributed-systems/03-consistency-models) |
| **Sequential** | All nodes see same order of ops (not tied to wall-clock) | Medium–High | ZooKeeper (default reads) | [Track 09 M03](/track-09-distributed-systems/03-consistency-models) |
| **Causal** | Causally related ops seen in order everywhere | Low (local reads + vector/HLC) | MongoDB causal sessions, CRDTs | [Track 09 M03](/track-09-distributed-systems/03-consistency-models) |
| **Eventual** | Replicas converge when writes stop | Lowest (local read, async repl) | DynamoDB eventual, Cassandra `ONE` | [Track 09 M02](/track-09-distributed-systems/02-cap-and-pacelc) |
| **Read-Your-Writes** | User always sees their own updates | Low (pin user to primary briefly) | Session-pinned read replicas | [Track 05 M02](/track-05-database-internals-scaling/02-replication) |

---

## Poster 3 · APIs, Real-Time & Async Messaging

| Need | Best Protocol / Tool | Why | Watch Out For | Deep Dive |
|---|---|---|---|---|
| Public CRUD API, cacheable, standard | **REST + OpenAPI** | Universal tooling, HTTP caching, simple | Over-fetching / under-fetching | [Track 03 M01](/track-03-api-design/01-rest-api-design) |
| Flexible client-driven UI queries | **GraphQL** | Single endpoint, exact fields | N+1 resolvers (use DataLoader), caching | [Track 03 M02](/track-03-api-design/02-graphql) |
| Internal service-to-service, low latency | **gRPC + Protobuf** | Binary, HTTP/2 multiplexing, strict contracts | L4 LB sticky HTTP/2 connections | [Track 03 M03](/track-03-api-design/03-grpc-and-protobuf) |
| Server → Browser live feed (1-way) | **SSE (Server-Sent Events)** | Plain HTTP, auto-reconnect, firewall friendly | Max 6 connections/domain on HTTP/1.1 | [Track 02 M09](/track-02-networking/09-real-time-communication) |
| Bi-directional chat / gaming / collab | **WebSockets** | Full-duplex, low overhead framing | Stateful connections (needs Redis pub/sub) | [Track 02 M09](/track-02-networking/09-real-time-communication) |
| Task queue, complex routing, DLQ | **RabbitMQ / SQS** | Per-message ACK, competing consumers | No long-term replay after ACK | [Track 08 M02](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) |
| High-throughput event log + replay | **Apache Kafka** | Partitioned append-only log, consumer groups | Consumer count ≤ Partition count | [Track 08 M03](/track-08-async-messaging-streaming/03-kafka-deep-dive) |

---

## Poster 4 · Caching Strategies & Failure Mitigations

| Pattern / Problem | Mechanism | Trade-off | Deep Dive |
|---|---|---|---|
| **Cache-Aside** | App checks Redis → miss → reads DB → populates Redis | Simple, resilient to cache down; slight stale risk | [Track 07 M02](/track-07-caching/02-caching-strategies) |
| **Write-Through** | App writes Cache + DB synchronously | Cache always warm & consistent; higher write latency | [Track 07 M02](/track-07-caching/02-caching-strategies) |
| **Write-Behind** | App writes Cache → async batch flush to DB | Ultra-fast writes; data loss risk if cache crashes | [Track 07 M02](/track-07-caching/02-caching-strategies) |
| **Cache Stampede** | Hot key expires → 1,000 requests hit DB at once | Fix: **Single-Flight coalescing + TTL Jitter** | [Track 07 M05](/track-07-caching/05-distributed-caching-failure-modes) |
| **Cache Penetration** | Requests for non-existent IDs bypass cache every time | Fix: **Bloom Filter + Negative Caching (short TTL)** | [Track 07 M05](/track-07-caching/05-distributed-caching-failure-modes) |

---

## Poster 5 · Numbers Every Systems Engineer Should Know

| Metric | Approximate Value |
|---|---|
| L1 / L2 CPU cache | 1 ns / 4 ns |
| RAM access | ~100 ns |
| Redis / Memcached (same AZ) | 0.3 – 1 ms |
| NVMe SSD random read | ~25 – 100 µs |
| Cross-AZ network RTT | 0.5 – 2 ms |
| Cross-continent RTT (US ↔ EU / Asia) | 80 – 150 ms |
| 1 Day in seconds | `86,400` (~`10^5` for quick mental math) |
| 1 Million requests/day | ~`12 RPS` avg (~`36 RPS` at 3x peak) |
| `99.9%` availability (3 nines) | `8.76 hours/year` downtime (`43.8 min/month`) |
| `99.99%` availability (4 nines) | `52.6 minutes/year` downtime (`4.38 min/month`) |

---

## Poster 6 · Resilience & Overload Checklist

1. **Timeouts everywhere** — never leave an HTTP/DB/gRPC client without connect + read timeout.
2. **Exponential Backoff + Full Jitter** — prevents synchronized retry storms.
3. **Retry Budgets** — cap retries at ≤ 10–20% of normal traffic; never retry non-idempotent POST without `Idempotency-Key`.
4. **Circuit Breaker** — fail fast (`Open`) when downstream error rate spikes, probe gently (`Half-Open`).
5. **Bulkheads & Load Shedding** — isolate thread/connection pools per dependency; shed low-priority traffic (`503`) before collapsing.
6. **Deep Dive:** [Track 14 · Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) & [Load Shedding](/track-14-reliability-sre/03-load-shedding-backpressure).
