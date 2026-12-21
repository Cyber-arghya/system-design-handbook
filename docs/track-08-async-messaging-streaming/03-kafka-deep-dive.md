---
title: "Apache Kafka Deep Dive"
description: "Master Apache Kafka internals: distributed commit log, partitions, producers, consumer groups, KRaft replication, log compaction, and EOS transactions."
---

# Apache Kafka Deep Dive

> Ei module e shikhben kivabe Apache Kafka append-only commit log theke million-events-per-second streaming platform hoy — partitions, producers, consumer groups, KRaft, log compaction, ar exactly-once transactions soho.

**Prerequisites:** [Asynchronous Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals) · [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs) · [Replication](/track-05-database-internals-scaling/02-replication)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e flash sale er somoy protishokonde 200,000 `OrderPlaced` event ashe. Ei ekta event dorkar char-ta service er: **Payment** (charge card), **Inventory** (reserve stock), **Fraud Detection** (score anomaly), ar **Analytics** (revenue metrics).

Traditional message queue (jemon RabbitMQ ba SQS — dekho [Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)) use korle duita wall e dhakka khaben:

1. **Destructive reads:** Message acknowledge holei delete hoye jay. Kal notun **Recommendation Service** ese bolle "last 7 din er `OrderPlaced` event replay dao", traditional queue seta parbe na.
2. **Fan-out explosion & throughput limit:** Proti consumer er jonno alada queue clone korte hoy, broker RAM e per-message ACK state track korte pressure bare, ar random disk I/O single node ke ~50,000 msg/sec e cap kore.

### The Simple Analogy: Bank er Ledger Book

Traditional queue holo **restaurant er order spike** — chef slip ta nilei spike theke sore jay, onno keu dekhte pay na. Apache Kafka holo **bank er permanent ledger book** (append-only log). Prottek notun transaction shesh page e sequential serial number (offset) diye lekha hoy ar retention period sesh na howa porjonto muche fela hoy na. Payment team page 104 porche, Analytics team page 89 porche, ar kal notun team page 1 theke sob replay korte parbe — keu karor position nosto kore na.

### What Breaks Without a Distributed Commit Log

- **No replay / time-travel:** Consumer bug downstream data corrupt korle manual database backfill chara recovery upay thake na.
- **Coupled consumer speeds:** Slow analytics consumer er backpressure fast payment pipeline ke degrade korte pare.
- **Latency spikes under load:** Broker-side per-message state tracking ar random disk writes p99 latency 20ms theke 500ms+ e pathiye dey.

### Where Kafka Shows Up in Real Systems

- **LinkedIn** (creator): 7 trillion+ messages/day activity tracking ar observability pipelines e.
- **Uber & Netflix:** Driver GPS pings, surge pricing, playback telemetry, ar real-time personalization.
- **Fintech & CDC:** Ledger streaming, fraud scoring, ar [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) pipelines (Debezium to Kafka).

## 2. Architecture & Visual Diagram

<KafkaRebalanceSimulator />

Kafka cluster e char-ta core actor kaj kore: **Producers** partition key hash kore direct leader broker e write kore, **Brokers** disk e commit log append ar replicate kore, **KRaft Controller Quorum** cluster metadata ar leader election manage kore, ar **Consumer Groups** independent offset track kore data pull kore.

```mermaid
flowchart LR
    P1["Producer A (Order API)"] -->|"key=order-42 -> P0"| B1
    P2["Producer B (Checkout)"] -->|"key=order-99 -> P1"| B2

    subgraph KC["Kafka Cluster (KRaft Mode)"]
        CTRL["KRaft Controller Quorum (Raft Log)"]
        B1["Broker 1 (P0 Leader, P1 Follower)"]
        B2["Broker 2 (P1 Leader, P2 Follower)"]
        B3["Broker 3 (P2 Leader, P0 Follower)"]

        B1 -->|"Replicate P0 (ISR)"| B3
        B2 -->|"Replicate P1 (ISR)"| B1
        B3 -->|"Replicate P2 (ISR)"| B2
        CTRL -.->|"Metadata & Election"| B1
        CTRL -.->|"Metadata & Election"| B2
        CTRL -.->|"Metadata & Election"| B3
    end

    subgraph CGA["Consumer Group A (Payments)"]
        CA1["Consumer A1 (P0, P1)"]
        CA2["Consumer A2 (P2)"]
    end

    subgraph CGB["Consumer Group B (Analytics)"]
        CB1["Consumer B1 (P0, P1, P2)"]
    end

    B1 -->|"Pull P0"| CA1
    B2 -->|"Pull P1"| CA1
    B3 -->|"Pull P2"| CA2
    B1 -->|"Pull P0"| CB1
    B2 -->|"Pull P1"| CB1
    B3 -->|"Pull P2"| CB1
```

### Architecture Walkthrough

1. **Direct Partitioned Writes:** Producer `order-42` key hash kore `P0` ber kore ar direct `P0` Leader **Broker 1** e write kore — kono central router hop nei.
2. **Leader-Follower Replication:** Broker 1 log e append korar por Follower **Broker 3** background fetch diye `P0` replicate kore ar **In-Sync Replicas (ISR)** set e thake.
3. **KRaft Quorum:** Kafka 3.3+ (4.0 e ZooKeeper completely removed) built-in Raft quorum diye metadata ar leader election chalay.
4. **Independent Pull Consumers:** Group A 2-ta consumer diye 3-ta partition parallel process korche; Group B 1-ta consumer diye nijeder offset e sob porche.

## 3. Deep Dive & Working Mechanism

### 3.1 The Distributed Commit Log & Why Disk Is Fast

"Disk slow" — eta random I/O er jonno sotti, sequential I/O er jonno noy. Modern NVMe sequential write 3–5 GB/sec (HDD teo 200+ MB/sec) touch kore. Kafka tin-ta OS trick use kore (dekho [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) ar [Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)):

1. **Append-Only Writes (`O(1)`):** Prottek record log file er sheshe append hoy — zero random seek, zero B-Tree page split.
2. **OS Page Cache (Tiny JVM Heap):** Message data JVM heap e na rekhe OS page cache e rakhe. Broker heap 6–8 GB e cap thake (no GC pause), baki 56 GB RAM OS page cache hoy, ar broker restart holeo cache warm thake.
3. **Zero-Copy (`sendfile`):** Normal server disk theke socket e data pathate 4 copies + 4 context switches kore. Kafka `sendfile()` diye direct Kernel Page Cache theke NIC buffer e data pathay — zero user-space copy, single broker easily 10 Gbps NIC saturate kore.

### 3.2 Topics, Partitions, Segments, and Offsets

- **Topic & Partition:** Topic logical stream (`orders.events.v1`), partition horizontal scaling unit (dekho [Partitioning and Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)). **Strict ordering shudhu single partition er bhitorei thake, cross-partition noy.**
- **Offset:** Partition-scoped immutable 64-bit integer (`0, 1, 2, ...`). Record expire holeo gap fill hoy na.
- **Disk Segments:** Prottek partition fixed-size segments e bhag thake (default `segment.bytes = 1 GB`, `segment.ms = 7d`). Prottek segment e 3-ta file: `.log` (compressed batches), `.index` (sparse offset-to-byte map, 4 KB stride, `O(log N)` binary search), ar `.timeindex` (timestamp-to-offset seek).
- **Partitioning:** `key` thakle `murmur2(key) % num_partitions` same entity ke same partition e rakhe. Key `null` hole **Sticky Partitioner** full batch ek partition e pathiye batching maximize kore, tarpor next partition e switch kore.

### 3.3 Producers: Acks, Batching, Compression, and Idempotence

Producer internal `RecordAccumulator` buffer use kore network overhead komay:

1. **Batching & Compression:** `batch.size` (prod: 64–256 KB) ar `linger.ms` (prod: 5–20 ms) tune korle matro 10ms latency trade kore throughput 5x–10x bare. `compression.type=lz4` (fast, low CPU) ba `zstd` (3x–5x network + disk savings) full batch compress kore.
2. **Durability (`acks`):**
   - `acks=0`: Fire-and-forget. Highest throughput, data loss on crash.
   - `acks=1`: Leader local write korlei ACK. Leader crash before replication causes data loss.
   - `acks=all` (`-1`): Leader + sob ISR replicas write korle ACK. Paired with `min.insync.replicas=2` and `replication.factor=3`, single broker crash e zero data loss.
3. **Idempotent Producer (`enable.idempotence=true`, default in Kafka 3.0+):**
   Retry er somoy duplicate write atkate (dekho [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)) broker producer ke 64-bit **Producer ID (PID)** dey. Producer proti `(PID, Partition)` e monotonically increasing **Sequence Number** pathay. Broker last 5 sequence numbers track kore — duplicate asle silent ACK diye drop kore, gap asle `OutOfOrderSequenceException` dey. Tai `max.in.flight.requests.per.connection` ceiling holo **5** (ordering + idempotence preserved).

### 3.4 Consumer Groups & Rebalancing

Core invariant: **Ekta consumer group e ekta partition at most ekjon consumer read kore.** 6 partitions + 3 consumers = 2 partitions each; 6 partitions + 10 consumers = **4 idle consumers**. Offsets internal compacted topic `__consumer_offsets` (50 partitions) e commit hoy.

#### Rebalancing Evolution

1. **Eager (Legacy Stop-the-World):** Sob consumer sob partition revoke kore, cluster pause hoy (30–60s at scale), sobai rejoin kore.
2. **Cooperative Sticky (`CooperativeStickyAssignor`):** Shudhu je partition move kora dorkar shudhu setai revoke hoy; baki consumer uninterrupted chole.
3. **Next-Gen Protocol (KIP-848, Kafka 4.0 GA):** Assignment logic server-side Group Coordinator e shift hoyeche — incremental heartbeat-driven diffs, no global sync barrier, sub-second rebalances.
4. **Static Membership (`group.instance.id`):** Rolling deploy e pod `session.timeout.ms` (e.g., 45s) er moddhe back korle kono rebalance ei hoy na.

#### Critical Liveness Timers

- `heartbeat.interval.ms` (3s) & `session.timeout.ms` (45s): Background thread liveness check.
- `max.poll.interval.ms` (5 min) & `max.poll.records` (500): Main loop duita `poll()` er majhe eto time exceed korle broker consumer ke hung dhore force rebalance kore.

### 3.5 Replication, ISR, High Watermark & KRaft Leader Election

Prottek partition e 1 Leader + `N - 1` Followers (`replication.factor = 3`). Writes ar normal reads Leader e jay (Kafka 2.4+ follower fetching cross-AZ egress komay).

```mermaid
sequenceDiagram
    participant P as Producer (acks=all)
    participant L as Partition Leader (Broker 1)
    participant F1 as Follower 1 (Broker 2)
    participant F2 as Follower 2 (Broker 3)
    participant C as Consumer

    P->>L: Produce Batch (offsets 100-102)
    L->>L: Append local log (LEO = 103)
    F1->>L: FetchRequest (offset 100)
    F2->>L: FetchRequest (offset 100)
    L-->>F1: Records 100-102
    L-->>F2: Records 100-102
    F1->>F1: Append local log (LEO = 103)
    F2->>F2: Append local log (LEO = 103)
    F1->>L: Next FetchRequest (offset 103)
    F2->>L: Next FetchRequest (offset 103)
    L->>L: Advance High Watermark (HW = 103)
    L-->>P: ProduceResponse OK
    C->>L: FetchRequest (offset 100)
    L-->>C: Return 100-102 (up to HW)
```

- **LEO vs HW:** **Log End Offset (LEO)** holo replica er last offset + 1. **High Watermark (HW)** holo sob ISR replica te safely replicated offset. **Consumer kokhono HW er upore dekhte pay na** — uncommitted dirty reads impossible.
- **ISR & Durability:** Je follower `replica.lag.time.max.ms` (default 30s) er moddhe catch up kore na, se ISR theke drop hoy. `replication.factor=3`, `min.insync.replicas=2`, `acks=all`, `unclean.leader.election.enable=false` ensures CP durability (dekho [CAP and PACELC](/track-09-distributed-systems/02-cap-and-pacelc)): 1 broker fail → writes continue; 2 brokers fail → `NotEnoughReplicasException` (availability traded for zero data loss).
- **KRaft (KIP-500):** ZooKeeper bad diye Kafka internal Raft quorum (dekho [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)) diye 3–5 controller node e `__cluster_metadata` topic maintain kore. Standby controllers warm in-memory state rakhe, tai failover **50–200ms** e hoy ar millions of partitions scale kore.

### 3.6 Retention, Log Compaction & Tiered Storage

1. **Delete Policy (`cleanup.policy=delete`, default):** Closed segment `retention.ms` (7d) ba `retention.bytes` exceed korle `O(1)` OS `unlink` hoy. **Tiered Storage (KIP-405)** closed segments [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) e offload kore — local NVMe te 24h hot data, S3 te multi-year history, 70%+ broker disk savings.
2. **Log Compaction (`cleanup.policy=compact`):** Changelog topics (`user.profiles`, `__consumer_offsets`, CDC) er jonno background **Log Cleaner** proti `key` er shudhu latest value rakhe. Key delete korte producer **tombstone** (`key=user-42, value=null`) pathay, ja `delete.retention.ms` (24h) porjonto theke offline consumers ke notify kore tarpor remove hoy. Hybrid `compact,delete` dead keys er infinite growth bondho kore.

### 3.7 Transactions & Exactly-Once Semantics (EOS)

Kafka EOS mane **atomic read-process-write**: input offset commit ar output records ekta atomic unit hishebe commit ba abort hoy (broad semantics er jonno dekho [Delivery Semantics & Ordering](/track-08-async-messaging-streaming/04-delivery-semantics-ordering)).

1. Producer persistent `transactional.id` set kore (auto-enables idempotence + `acks=all`).
2. **Transaction Coordinator** (`__transaction_state` topic) epoch bump kore purono zombie producer **fence** kore (`ProducerFencedException`).
3. Producer `beginTransaction()` kore output records lekhe ar `sendOffsetsToTransaction()` diye consumer offsets register kore.
4. `commitTransaction()` e Coordinator **2PC** chalay: `__transaction_state` e `PREPARE_COMMIT` → sob involved output partitions + `__consumer_offsets` e **COMMIT Control Marker** append → `COMPLETE_COMMIT`.
5. Downstream consumers `isolation.level=read_committed` set korle broker uncommitted/aborted records hide kore.

**Boundary:** Native EOS shudhu **Kafka-to-Kafka** pipeline e kaj kore. External Postgres DB ba Stripe API call korle DB-level idempotency key ba [Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) lagbe.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production KRaft Broker & Topic Config (Docker Compose + CLI)

```yaml
# docker-compose.kafka-kraft.yml — KRaft node with production durability guardrails
services:
  kafka-1:
    image: apache/kafka:3.9.0
    hostname: kafka-1
    ports:
      - "19092:19092"
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: "broker,controller"
      KAFKA_CONTROLLER_QUORUM_VOTERS: "1@kafka-1:9093,2@kafka-2:9093,3@kafka-3:9093"
      KAFKA_LISTENERS: "INTERNAL://0.0.0.0:9092,CONTROLLER://0.0.0.0:9093,EXTERNAL://0.0.0.0:19092"
      KAFKA_ADVERTISED_LISTENERS: "INTERNAL://kafka-1:9092,EXTERNAL://localhost:19092"
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "INTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT,EXTERNAL:PLAINTEXT"
      KAFKA_INTER_BROKER_LISTENER_NAME: "INTERNAL"
      KAFKA_CONTROLLER_LISTENER_NAMES: "CONTROLLER"
      CLUSTER_ID: "MkU3OEVBNTcwNTJENDM2Qk"
      # Durability guardrails: zero data loss on single-broker failure
      KAFKA_DEFAULT_REPLICATION_FACTOR: 3
      KAFKA_MIN_INSYNC_REPLICAS: 2
      KAFKA_UNCLEAN_LEADER_ELECTION_ENABLE: "false"
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: "false"
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 3
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 3
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 2
      KAFKA_COMPRESSION_TYPE: "producer"
      KAFKA_HEAP_OPTS: "-Xms2g -Xmx2g" # Keep heap small; leave bulk RAM for OS page cache
```

```bash
# Event stream topic (7d retention, 12 partitions)
kafka-topics.sh --bootstrap-server localhost:19092 --create \
  --topic orders.events.v1 --partitions 12 --replication-factor 3 \
  --config min.insync.replicas=2 --config retention.ms=604800000

# Compacted state changelog topic (latest value per customerId)
kafka-topics.sh --bootstrap-server localhost:19092 --create \
  --topic customers.state.v1 --partitions 12 --replication-factor 3 \
  --config cleanup.policy=compact --config min.insync.replicas=2 \
  --config delete.retention.ms=86400000
```

**Banglish Explanation:** `AUTO_CREATE_TOPICS_ENABLE=false` typo topic creation bondho kore, `UNCLEAN_LEADER_ELECTION_ENABLE=false` + `MIN_INSYNC_REPLICAS=2` silent data loss atkay, ar capped JVM heap OS page cache ke maximum RAM dey.

### Example 2: TypeScript Idempotent & Batched Producer

```ts
// src/messaging/order-producer.ts
import { Kafka, CompressionTypes, Partitioners, Producer, logLevel } from "kafkajs";

const ORDER_TOPIC = "orders.events.v1";
const SEND_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 8;

export interface OrderPlacedEvent {
  readonly eventId: string;
  readonly orderId: string;
  readonly customerId: string;
  readonly totalCents: number;
  readonly occurredAt: string;
}

export class OrderEventProducer {
  private readonly producer: Producer;
  private isConnected = false;

  constructor(brokers: readonly string[], clientId: string) {
    if (brokers.length === 0) throw new Error("Kafka broker list cannot be empty");

    const kafka = new Kafka({
      clientId,
      brokers: [...brokers],
      connectionTimeout: 5_000,
      requestTimeout: 15_000,
      logLevel: logLevel.WARN,
      retry: { initialRetryTime: 200, retries: MAX_RETRIES },
    });

    // Idempotent mode + maxInFlightRequests=5 preserves per-partition ordering across retries
    this.producer = kafka.producer({
      idempotent: true,
      maxInFlightRequests: 5,
      allowAutoTopicCreation: false,
      createPartitioner: Partitioners.DefaultPartitioner,
    });
  }

  async connect(): Promise<void> {
    if (this.isConnected) return;
    await this.producer.connect();
    this.isConnected = true;
  }

  async publishBatch(events: readonly OrderPlacedEvent[]): Promise<void> {
    if (events.length === 0) return;
    if (!this.isConnected) throw new Error("Producer not connected");

    const messages = events.map((event) => ({
      key: event.orderId, // Guarantees lifecycle ordering per order
      value: JSON.stringify(event),
      headers: { "event-id": event.eventId, "schema-version": "1" },
    }));

    await this.producer.send({
      topic: ORDER_TOPIC,
      acks: -1, // acks=all (leader + all ISR replicas)
      timeout: SEND_TIMEOUT_MS,
      compression: CompressionTypes.GZIP,
      messages,
    });
  }

  async disconnect(): Promise<void> {
    if (!this.isConnected) return;
    await this.producer.disconnect();
    this.isConnected = false;
  }
}
```

**Banglish Explanation:** `key: event.orderId` ensure kore ekta order er sob event same partition e giye strict order rakhbe. `idempotent: true`, `acks: -1`, ar `maxInFlightRequests: 5` retry holeo duplicate prevent kore. High-throughput prod e JSON er jaygay Protobuf/Avro + Schema Registry use korun (dekho [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution)).

### Example 3: Go Transactional EOS Stream Worker (`franz-go`)

```go
// cmd/scorer/main.go
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

const (
	inputTopic      = "orders.events.v1"
	outputTopic     = "orders.scored.v1"
	consumerGroup   = "fraud-scorer-v1"
	transactionalID = "fraud-scorer-txn-pod-0" // Stable per StatefulSet pod
	highRiskCents   = 500_000
	batchTimeout    = 5 * time.Second
)

type OrderEvent struct {
	OrderID    string `json:"orderId"`
	TotalCents int64  `json:"totalCents"`
}

type ScoredOrderEvent struct {
	OrderID   string `json:"orderId"`
	RiskLevel string `json:"riskLevel"`
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// GroupTransactSession commits output records + input consumer offsets atomically (2PC)
	session, err := kgo.NewGroupTransactSession(
		kgo.SeedBrokers("localhost:19092"),
		kgo.ConsumerGroup(consumerGroup),
		kgo.ConsumeTopics(inputTopic),
		kgo.TransactionalID(transactionalID),
		kgo.FetchIsolationLevel(kgo.ReadCommitted()),
		kgo.Balancers(kgo.CooperativeStickyBalancer()),
		kgo.ProducerBatchCompression(kgo.ZstdCompression()),
		kgo.ProducerLinger(10*time.Millisecond),
		kgo.RequireStableFetchOffsets(),
	)
	if err != nil {
		slog.Error("init transactional session failed", "err", err)
		os.Exit(1)
	}
	defer session.Close()

	for {
		fetches := session.PollFetches(ctx)
		if fetches.IsClientClosed() || errors.Is(ctx.Err(), context.Canceled) {
			break
		}
		if errs := fetches.Errors(); len(errs) > 0 {
			slog.Error("fetch errors", "errors", errs)
			continue
		}
		if !fetches.Empty() {
			if err := processAtomically(ctx, session, fetches); err != nil {
				slog.Error("transaction failed", "err", err)
			}
		}
	}
}

func processAtomically(ctx context.Context, session *kgo.GroupTransactSession, fetches kgo.Fetches) error {
	if err := session.Begin(); err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	txCtx, cancel := context.WithTimeout(ctx, batchTimeout)
	defer cancel()

	var produceErr error
	fetches.EachRecord(func(rec *kgo.Record) {
		if produceErr != nil {
			return
		}
		var order OrderEvent
		if err := json.Unmarshal(rec.Value, &order); err != nil {
			slog.Warn("malformed record skipped", "offset", rec.Offset)
			return
		}
		risk := "LOW"
		if order.TotalCents >= highRiskCents {
			risk = "HIGH"
		}
		payload, _ := json.Marshal(ScoredOrderEvent{OrderID: order.OrderID, RiskLevel: risk})
		out := &kgo.Record{Topic: outputTopic, Key: []byte(order.OrderID), Value: payload}
		if err := session.ProduceSync(txCtx, out).FirstErr(); err != nil {
			produceErr = fmt.Errorf("produce %s: %w", order.OrderID, err)
		}
	})

	commit := produceErr == nil
	committed, err := session.End(ctx, kgo.TransactionEndTry(commit))
	if err != nil {
		return fmt.Errorf("end tx (commit=%v): %w", commit, err)
	}
	if !committed && produceErr != nil {
		return produceErr
	}
	return nil
}
```

**Banglish Explanation:** `GroupTransactSession` `orders.scored.v1` write ar `orders.events.v1` offset commit ke ekta 2PC transaction e bind kore. Produce fail korle `session.End(..., false)` transaction abort kore dey — downstream `ReadCommitted` consumers kono partial write dekhe na ar batch clean bhabe reprocess hoy.

## 5. System Designer's Trade-offs

| Dimension | Apache Kafka | RabbitMQ | Amazon SQS | Redis Streams | NATS JetStream |
|---|---|---|---|---|---|
| **Storage Model** | Distributed commit log on disk | Smart broker queue (RAM + disk) | Managed cloud queue | In-memory radix tree + AOF | Append-only stream (file/RAM) |
| **Message Replay** | Native (days/months/S3 tiered) | No (only with RabbitMQ Streams) | No (deleted on ACK) | RAM-bounded (`MAXLEN`) | Yes (configurable retention) |
| **Throughput** | Very High (1M–10M+ msg/s) | Moderate (50K–150K msg/s) | Virtually unlimited | High (500K+ msg/s) | Very High (1M+ msg/s) |
| **p99 Latency** | 5–25 ms (batching) | 1–5 ms | 20–80 ms (HTTP) | 0.5–2 ms | 1–5 ms |
| **Ordering Scope** | Strict per partition | Single queue, single consumer | Per `MessageGroupId` (FIFO) | Per stream | Per stream |
| **Routing** | Topic + partition key | Rich exchanges (topic/headers) | Basic (pair with SNS) | Stream key | Subject wildcards (`orders.>`) |
| **Ops Overhead** | Medium–High | Medium | Zero (serverless) | Low–Medium | Low (single binary) |

### When to Use Apache Kafka

- **Multi-subscriber fan-out:** Ekta event stream billing, analytics, search indexing, ar ML pipelines independent speed e read korbe.
- **Event replay & auditability:** Consumer bug fix ba notun microservice backfill korte historical offset rewind korte hobe.
- **High-throughput ingestion & streaming:** 100K+ events/sec, CDC pipelines, clickstreams, ba Flink/Kafka Streams processing (dekho [Stream Processing](/track-08-async-messaging-streaming/08-stream-processing)).

### When NOT to Use Apache Kafka

- **Per-message retry/delay work queues:** Failed email job 5 min por retry korle partition offset block hoy (head-of-line blocking). Use RabbitMQ or SQS.
- **Low volume (under 1,000 msg/s) without infra team:** 3-broker Kafka cluster ops cost justify hoy na; managed SQS/SNS use korun.
- **Large binary payloads (over 1 MB):** Video/PDF S3 te rekhe Kafka te URI pathan (**Claim Check Pattern**).
- **Complex per-message routing:** RabbitMQ exchange bindings ba NATS subject wildcards far cleaner.

### Pros

- Linear horizontal throughput via partitions, sequential I/O, OS page cache, and zero-copy `sendfile`.
- Zero extra write amplification when adding new consumer groups.
- Durable retention, log compaction, and S3 tiered storage double as an event store.
- Rich ecosystem (KRaft, KIP-848, Kafka Connect, Schema Registry, Debezium, Flink).

### Cons

- No per-message ACK/NACK — poison pills require explicit Dead-Letter Topic (DLT) handling.
- Increasing partition count breaks key-hash locality (`murmur2(key) % N`) temporarily.
- Requires active monitoring of consumer lag, ISR health, disk I/O, and rebalances (dekho [Metrics and Prometheus](/track-13-observability/03-metrics-and-prometheus)).

### Alternatives

- **RabbitMQ / Amazon SQS:** Task queues, visibility timeouts, delayed per-message retries.
- **Redpanda:** C++ Kafka-API-compatible broker (no JVM, Seastar engine) for lower tail latency and simpler ops.
- **Amazon Kinesis / Google Pub/Sub:** Serverless managed streaming with zero broker management.
- **Apache Pulsar:** Decoupled serving brokers + BookKeeper storage for elastic scaling without partition rebalancing.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Rebalance Storm from Slow Consumer Processing

- **Symptom:** Consumer lag skyrocket kore, logs e continuous `Revoking previously assigned partitions` ar `CommitFailedException` ashe, ar messages bar bar duplicate process hoy.
- **Root cause:** Default `max.poll.records=500` batch process korte 1s/record lagle 500s hoy — exceeding default `max.poll.interval.ms=300s`. Coordinator consumer ke dead dhore kick out kore, rebalance trigger hoy, ar uncommitted batch abar onno consumer e reprocess hoy.
- **Fix:** `max.poll.records` komiye `50`–`100` korun, downstream HTTP/DB calls e strict timeouts din, `CooperativeStickyAssignor` (or KIP-848) use korun, ar rolling deploys e `group.instance.id` enable korun.

### Pitfall 2: Hot Partition Skew (The Celebrity Key Problem)

- **Symptom:** 24 partitions thakleo ekta broker er CPU 95%, disk fill hochhe, ar ekjon consumer er lag 5M — baki 23 partitions idle.
- **Root cause:** Low-cardinality ba skewed key (jemon enterprise `tenant_id` generating 80% traffic, `country_code`, ba empty string `""`) sob record ek partition e hash kore.
- **Fix:** High-cardinality key (`order_id`, `user_id`) use korun. Giant tenant er jonno **key salting** (`tenant_id + "#" + hash(entity_id) % 8`) apply korun ar Cruise Control diye leadership rebalance korun.

### Pitfall 3: Silent Data Loss from `acks=1` or Unclean Leader Election

- **Symptom:** Broker crash ba AZ outage er por cluster quickly up hoy, kintu reconciliation e 2,000 payment events missing pawa jay.
- **Root cause:** Producer `acks=1` use korchilo (leader crash korar age follower replicate korte pareni) ba `unclean.leader.election.enable=true` out-of-sync follower ke leader baniye committed data truncate koreche.
- **Fix:** Critical topics e enforce korun: `replication.factor=3`, `min.insync.replicas=2`, `unclean.leader.election.enable=false`, producer `acks=all` + `enable.idempotence=true`.

### Pitfall 4: Over-Partitioning (Too Many Partitions per Broker)

- **Symptom:** Team prottek topic e 200 partitions banay; cluster e 500 topics howar por broker memory pressure bare, p99 latency spike kore, ar disk I/O random hoye throughput 4x kome jay.
- **Root cause:** Proti partition alada open file descriptors (`.log`, `.index`, `.timeindex`), fetcher memory, ar producer batch buffer khay. Half-empty batches sequential I/O advantage nosto kore.
- **Fix:** Formula diye size korun: `Partitions = max(TargetThroughput / ProducerRate, TargetThroughput / ConsumerRate)`. Single broker e 4,000 partitions er niche rakhun; small topics 6–12 partitions diye shuru korun.

### Pitfall 5: Poison Pill Freezing a Partition

- **Symptom:** Ekta partition er consumer lag steadily barche ar ekta fixed offset e stuck, baki sob partition healthy.
- **Root cause:** Malformed JSON ba unexpected schema consumer crash koray before offset commit, tai restart loop e same offset infinite bar retry hoy.
- **Fix:** Non-retryable deserialization/validation errors catch kore bounded retries (e.g., 3x) er por headers, offset, ar error context soho **Dead-Letter Topic (DLT)** e publish korun, tarpor main offset commit korun.

### 1-Minute Cheat Sheet

- **Core abstraction:** Distributed append-only commit log — non-destructive reads, independent consumer offsets, full history replay.
- **Why disk is fast:** Sequential `O(1)` appends + OS Page Cache (keep JVM heap 6–8 GB) + Linux `sendfile()` zero-copy transfers.
- **Ordering & parallelism:** Strict ordering exists **only within a single partition**; active consumers in a group cannot exceed partition count.
- **Durability golden quartet:** `replication.factor=3`, `min.insync.replicas=2`, `unclean.leader.election.enable=false`, producer `acks=all`.
- **High-throughput producer tuning:** `enable.idempotence=true`, `linger.ms=5..20`, `batch.size=64KB..256KB`, `compression.type=lz4`/`zstd`, `max.in.flight.requests.per.connection <= 5`.
- **Rebalancing hygiene:** Avoid eager stop-the-world rebalances — use `CooperativeStickyAssignor` or KIP-848, bound `max.poll.records`, and set `group.instance.id` for rolling deploys.
- **KRaft (no ZooKeeper):** Internal Raft controller quorum replicates `__cluster_metadata` — 50–200ms controller failover and millions of partitions.
- **High Watermark (HW):** Consumers only read offsets replicated to all ISR members, preventing dirty reads on leader failover.
- **Delete vs Compact:** Use `cleanup.policy=delete` (+ S3 Tiered Storage) for event streams; `cleanup.policy=compact` (+ `null` tombstones) for latest-state changelogs.
- **EOS boundary:** Native Kafka transactions (`transactional.id` + 2PC + `read_committed`) guarantee atomic Kafka-to-Kafka pipelines; external DBs/APIs still need idempotency keys or Transactional Outbox.
