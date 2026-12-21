---
title: "High Availability, Disaster Recovery & Multi-Region"
description: "Design resilient multi-AZ and multi-region systems using RPO/RTO targets, DR topologies, cross-region replication, global routing, and cell architectures."
---

# High Availability, Disaster Recovery & Multi-Region

> Single server ba single data center kokhono 100% reliable hoy na — ei module e shikhben kivabe Multi-AZ High Availability, RPO/RTO-driven Disaster Recovery, Multi-Region data replication, global traffic routing, ar Cell-based architecture diye regional outage er moddheo system alive rakha jay.

**Prerequisites:** [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) · [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) · [Load Balancing](/track-02-networking/06-load-balancing) · [Replication](/track-05-database-internals-scaling/02-replication) · [Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)

## 1. Core Intuition & Problem Statement

Dhorun apnar fintech checkout platform AWS `us-east-1` er ekta single Availability Zone (AZ) e chole. Sob thikthak cholchilo — p99 latency 45ms, error rate 0.01%. Hothat ekdin dupur bela oi data center er backup generator fail korlo ar fiber cut hoye gelo. 30 second er moddhe apnar API, primary PostgreSQL database, ar Redis cache sob unreachable. Protiti minute downtime e company er $50,000 transaction loss hocche, customer support queue overflow korche, ar on-call engineer ra backup theke notun region e database restore korte giye dekhlo script ta 6 mash age theke broken!

Ekhanei duto alada kintu complementary engineering discipline ashe:

- **High Availability (HA):** Routine hardware failure, rack power loss, ba ekta puro Availability Zone down hoye geleo system er **automatically ar seamlessly** kaj chaliye jawar khomota — manual intervention charai, zero ba near-zero downtime e.
- **Disaster Recovery (DR):** Catastrophic event — jemon ekta puro cloud region outage, regional natural disaster, ba ransomware/accidental database drop — ghotle kivabe predetermined time (**RTO**) er moddhe ar acceptable data loss limit (**RPO**) er bhitore business restore kora jay.

### Real-World Analogy

Commercial aircraft design bhabun. Ekta plane e duita ba charta engine thake, dual hydraulic lines thake, ar redundant flight computers thake — eta holo **High Availability**: akashe ekta engine bondho hoye geleo plane safely urte thake. Kintu jodi destination airport e cyclone er karone runway bondho thake, tokhon pilot pre-planned alternate airport e divert kore passenger der safely namay — eta holo **Disaster Recovery**. Apni jodi alternate airport e landing gear er fuel reserve na rakhen ba divert plan kokhono simulator e practice na koren, tahole emergency te disaster inevitable.

### What Breaks Without Proper HA & DR?

1. **Single Point of Failure (SPOF):** Ekta AZ, ekta NAT Gateway, ekta primary DB, ba ekta control-plane dependency puro platform ke down kore dey.
2. **Correlated Blast Radius:** Ekta bad config deployment ba noisy tenant sob customer er traffic crash kore dey, karon system ta isolated failure domains e bhag kora nei.
3. **Unbounded Data Loss & Downtime:** Clear RPO ar RTO contract chara engineering team blind hoye thake — hoy over-engineering kore 5x cloud bill khay, na hoy actual outage e 8 ghonta offline thake.

### Where This Shows Up in Production

- **Payment & Banking Platforms (Stripe, Adyen):** Multi-AZ synchronous commits + Multi-Region warm standby ba active-active failover with strict RPO near zero.
- **Global SaaS & Cloud Providers (AWS, Slack, Shopify):** Cell-based architectures (Slack cells, Shopify Pods) jate ekta database shard ba bad release maximum 1%–5% customer affect kore.
- **Streaming & Consumer Apps (Netflix, Uber):** Multi-region active-active with automated regional evacuation (Netflix "Kong" / region failover under 10 minutes) so viewers barely notice a regional outage.

## 2. Architecture & Visual Diagram

Nicher diagram e ekta production-grade **Multi-Region, Multi-AZ, Cell-Based Active-Active** architecture dekhano hoyeche. Global traffic layer healthy region choose kore, region er bhitore thin Cell Router deterministic bhabe user ke specific Cell e pathay, ar protiti Cell nijer multi-AZ stack niye independent bhabe run kore.

```mermaid
flowchart TD
    Users["Global Users"] --> GlobalRouter["Global Traffic Layer (Anycast / DNS Health Checks)"]

    GlobalRouter -->|"Healthy: US Traffic"| RegA_Router["Region US-East: Thin Cell Router"]
    GlobalRouter -->|"Healthy: EU Traffic"| RegB_Router["Region EU-West: Thin Cell Router"]

    subgraph RegionA["Region A: us-east-1 (Multi-AZ)"]
        RegA_Router --> CellA1["Cell 1 (AZ-a / AZ-b / AZ-c)"]
        RegA_Router --> CellA2["Cell 2 (AZ-a / AZ-b / AZ-c)"]
        CellA1 --> DBA1["Cell 1 DB Primary + Sync Standby"]
        CellA2 --> DBA2["Cell 2 DB Primary + Sync Standby"]
    end

    subgraph RegionB["Region B: eu-west-1 (Multi-AZ)"]
        RegB_Router --> CellB1["Cell 1 Replica / Active Peer"]
        RegB_Router --> CellB2["Cell 2 Replica / Active Peer"]
        CellB1 --> DBB1["Cell 1 Regional DB + Sync Standby"]
        CellB2 --> DBB2["Cell 2 Regional DB + Sync Standby"]
    end

    DBA1 <-->|"Async Cross-Region Replication (Lag < 1s)"| DBB1
    DBA2 <-->|"Async Cross-Region Replication (Lag < 1s)"| DBB2
```

### Diagram Walkthrough

1. **Global Traffic Layer:** User er request prothom Anycast endpoint (jemon AWS Global Accelerator ba Cloudflare Anycast) athoba Route 53 latency/health-checked DNS e ashe. Health checks protiti region er deep readiness probe check kore.
2. **Regional Entry & Thin Cell Router:** Traffic healthy region e dhukar por ekta stateless, minimal-logic **Cell Router** request er `tenant_id` ba `user_id` inspect kore exact target Cell e forward kore. Router e kono heavy business logic thake na, tai eta break howar probability khub kom.
3. **Multi-AZ Cell Isolation:** Protiti Cell (Cell 1, Cell 2) nijeder compute pool, cache, ar Multi-AZ database primary + synchronous standby niye gathito. `us-east-1a` down holeo Cell 1 er traffic `us-east-1b` ar `us-east-1c` e seamlessly shift hoy.
4. **Cross-Region Replication:** Protiti Cell er data asynchronously (ba globally distributed SQL hole Raft quorum er maddhome) peer region e replicate hoy. Jodi puro `us-east-1` outage hoy, Global Traffic Layer US traffic ke `eu-west-1` e route kore dey.

## 3. Deep Dive & Working Mechanism

### 3.1 High Availability Within a Region (Multi-AZ)

Ekta cloud region normally 3 ba tar beshi **Availability Zones (AZs)** niye toiri. Protiti AZ physically alada data center facility — independent power substations, cooling systems, flood plains, ar redundant metro dark-fiber links thake. AZ gulor moddhe network round-trip time (RTT) khub kom, typically **0.5ms to 2ms**, ja synchronous replication ke practical kore tole.

Multi-AZ HA build korar 4 ta core principle ache:

1. **Minimum 3 AZs for Quorum:** Stateful distributed systems (etcd, Kafka KRaft, CockroachDB, Patroni/PostgreSQL with Raft) e split-brain avoid korar jonno odd number quorum (`2f + 1`) lage. 2 ta AZ thakle 1 ta down hole quorum (`2/2`) haray; 3 ta AZ thakle 1 ta puro AZ fail korleo baki 2 ta AZ quorum (`2/3`) maintain kore write accept korte pare. Details jonno dekhun [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos).
2. **N+1 / Static Stability Capacity Provisioning:** Apnar 3 ta AZ e total 60 ta app instance lagle, protiti AZ e 20 ta na rekhe **30 ta kore (total 90 ta)** rakhte hobe. Keno? Karon ekta AZ fail korle baki 2 ta AZ e `30 + 30 = 60` ta instance **age thekei warm obosthay ready thakbe**. Eke **Static Stability** bole — outage er somoy autoscaler ba cloud control plane (jemon EC2 `RunInstances` API) fail korleo apnar data plane 100% traffic handle korte parbe.
3. **Zonal Affinity vs Cross-AZ Load Balancing:** Cross-AZ data transfer cloud e expensive (AWS e typically `$0.01/GB` each direction, mane `$0.02/GB` per cross-AZ hop) ar latency add kore. Tai modern microservice mesh e **Topology-Aware Routing** (zonal affinity) use kora hoy: AZ-a er service A joto sombhob AZ-a er service B ke call korbe, ar shudhu local zone unhealthy holei cross-AZ failover korbe.
4. **Zonal Shift for Gray Failures:** Onek somoy ekta AZ puro down hoy na, borong **gray failure** dekhay — jemon 15% packet loss ba elevated p99 latency (20ms theke 800ms). Standard binary health checks eta dhorte pare na. Tai AWS ARC Zonal Shift ba custom load balancer zonal drain use kore engineering team 60 second er moddhe ekta degraded AZ theke sob traffic shoriye nite pare.

### 3.2 RPO & RTO Targets: Turning Reliability into Numbers

DR architecture kokhono guesswork diye design kora uchit na; eta business impact theke derived duto hard metric diye drive hoy (SLO ar error budget er shathe aligned — dekhun [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)):

- **RPO (Recovery Point Objective):** Disaster ghotar age **koto somoyer data lose kora acceptable**? Jodi apni protiti ghontay database snapshot nen, tahole worst-case RPO = 1 hour. Jodi synchronous replication thake, RPO = 0.
- **RTO (Recovery Time Objective):** Incident detect howar por theke **koto somoyer moddhe system abar production traffic serve korte parbe**? Ete failover detection, DB promotion, infrastructure scaling, DNS propagation, ar smoke verification sob time include thake.

Real production e RTO er bhitore hidden time thake jake **WRT (Work Recovery Time)** bole — infrastructure up howar por data consistency verify kora, backlog queues drain kora, ar cache warm-up kora.

| Service Tier | Example Workload | Target RPO | Target RTO | Typical DR Pattern |
|---|---|---|---|---|
| **Tier-0 (Mission Critical)** | Payments ledger, auth token service | 0 to 5 seconds | Under 60 seconds | Active-Active or Multi-Region Sync/Semi-Sync |
| **Tier-1 (Revenue Critical)** | E-commerce checkout, ride dispatch | Under 1 minute | 5 to 15 minutes | Warm Standby |
| **Tier-2 (Important)** | Merchant dashboard, reporting API | 5 to 15 minutes | 15 to 60 minutes | Pilot Light |
| **Tier-3 (Internal / Batch)** | BI analytics, internal admin tools | 4 to 24 hours | 4 to 24 hours | Backup & Restore |

### 3.3 The Four Disaster Recovery Strategies

DR strategies ekta continuum e thake — cost ar operational complexity barle RPO ar RTO kome:

1. **Backup & Restore:** Data regularly cross-region object storage e copy hoy (jemon [Object Storage S3](/track-06-nosql-specialized-stores/08-object-storage-s3) Cross-Region Replication + PostgreSQL WAL archiving for [Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)). DR region e kono live compute ba DB running thake na. Disaster hole Terraform/IaC diye infrastructure provision kore backup restore kora hoy. **RPO: hours, RTO: hours to 1 day.**
2. **Pilot Light:** Gas stove er pilot light er moto — shudhu core stateful data layer (database read replica, object storage replication) secondary region e continuously running ar synced thake. Compute layer (app servers, workers) scale-to-zero obosthay thake (pre-built AMIs / container images ready thake). Failover er somoy replica promote kore compute fleet spin up kora hoy. **RPO: minutes, RTO: 10–30 minutes.**
3. **Warm Standby:** Secondary region e puro application stack live running thake, kintu **scaled-down capacity** te (jemon production er 15%–25% footprint) ar continuous synthetic/canary traffic receive kore. Failover e DB promote kore compute auto-scale (ba pre-warmed capacity scale-out) korlei production traffic serve kora jay. **RPO: seconds to minutes, RTO: 2–10 minutes.**
4. **Multi-Site Active-Active:** Duto ba tar beshi region eksathe 100% live user traffic serve kore. Konota "backup" na — sobai active. Ekta region puro vanish hoye gele baki region gulo instant (seconds er moddhe) excess traffic absorb kore ney (provided capacity headroom ache). **RPO: near-zero to 0, RTO: near-zero to seconds.**

### 3.4 Multi-Region Data Replication & Failover Mechanics

Stateless microservice ke multi-region e deploy kora sohoj; ashol hard problem holo **stateful data**. Physics ekhane hard limit set kore: New York (`us-east-1`) theke Frankfurt (`eu-central-1`) fiber optic e round-trip latency **~85ms**, ar US theke Singapore **~220ms**. Ei latency er karone data replication e 4 ta distinct pattern use hoy (see [CAP & PACELC](/track-09-distributed-systems/02-cap-and-pacelc) and [Replication](/track-05-database-internals-scaling/02-replication)):

1. **Active-Passive (Async Cross-Region Streaming):** Ekta Primary region sob write accept kore, ar WAL/binlog asynchronously Secondary region e stream kore (typical lag 100ms–2s). Secondary region local read serve korte pare, kintu writes primary te forward korte hoy.
   - **Risk:** Sudden primary region outage e last 1–2 second er uncommitted-to-replica writes hariye jete pare (non-zero RPO).
2. **Active-Active Multi-Leader (Eventually Consistent):** Proti region locally write accept kore (p99 write under 15ms) ar background e asynchronously sync kore (jemon [DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) Global Tables, Cassandra multi-DC).
   - **Risk:** Duto region e ekshathe same record update hole **write conflict** hoy. Resolution er jonno Last-Write-Wins (LWW, timestamp-based — data overwrite risk ache) athoba [CRDTs](/track-09-distributed-systems/08-conflict-resolution-crdts) use korte hoy. Financial balance er jonno eta unsafe.
3. **Globally Distributed Consensus (NewSQL):** [CockroachDB ba Google Cloud Spanner](/track-05-database-internals-scaling/05-newsql-distributed-sql) Raft/Paxos consensus group 3+ region e span kore. Strong consistency ar RPO = 0 dey, kintu protiti cross-region commit e **1 to 2 cross-region RTT (100ms–250ms)** wait korte hoy.
4. **Geo-Partitioning (Home-Region Pinning):** Practical sweet spot! Protiti user ba tenant er ekta **Home Region** assign kora hoy (jemon EU user -> `eu-west-1`, US user -> `us-east-1`). Normal operation e user er reads ar writes tar Home Region e locally execute hoy (fast latency + GDPR data residency compliance), ar metadata async backup thake failover er jonno.

#### Failover Sequence & Split-Brain Prevention

Active-Passive failover er sobcheye boro danger holo **Split-Brain** — jokhon network partition er karone Secondary nijeke Primary promote kore fele, kintu old Primary ekhono kichu isolated client theke write nicche! Nicher sequence diagram e **fencing token / epoch** diye safe failover mechanism dekhano holo:

```mermaid
sequenceDiagram
    participant Health as Global Health Controller
    participant Coord as Distributed Coordinator
    participant OldPri as Region A Primary (us-east-1)
    participant NewPri as Region B Replica (eu-west-1)
    participant Router as Global Traffic Layer

    Health->>OldPri: Deep health probe (3 consecutive timeouts)
    Health->>Coord: Propose failover from Epoch 41 to Epoch 42
    Coord->>OldPri: Fence request (set read-only / revoke lease)
    Note over OldPri: Blocks writes if reachable or lease expires in 10s
    Coord->>NewPri: Wait for WAL apply + Promote with Epoch 42
    NewPri-->>Coord: Promoted (writable at Epoch 42)
    Coord->>Router: Shift 100% traffic to Region B
    Router-->>NewPri: Live production read/write traffic
```

Step-by-step ki ghotche:
1. **Multi-Point Verification:** Ekta single probe fail korlei failover trigger kora hoy na (flapping prevent korar jonno). Multiple independent vantage points theke consecutive failure confirm korte hoy.
2. **Fencing (STONITH / Lease Revocation):** New Primary ke write allow korar age Old Primary ke **fence** korte hoy — hoy explicitly read-only mode e pathiye, na hoy tar time-bounded leader lease expire howa porjonto wait kore (see [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)).
3. **Epoch Increment:** DB promotion er shathe ekta monotonically increasing `epoch` number (41 -> 42) increment hoy. Old Primary konodin network heal kore fire asleo, tar stale epoch 41 dekhe storage/routing layer write reject korbe.
4. **Traffic Shift & Controlled Failback:** Global router traffic shift kore. Old region recover korar por **kokhono sathe sathe failback kora uchit na** — age old primary ke new primary er replica hishebe resync korte hoy, replication lag zero hole planned maintenance window te switch back korte hoy.

### 3.5 Global Traffic Routing

Traffic kivabe user theke healthy region e pouchay, tar upor RTO heavily depend kore:

1. **DNS-Based Routing (AWS Route 53, Cloudflare DNS):**
   - **Latency-Based Routing:** User ke lowest-latency region er IP dey.
   - **Geolocation / Geoproximity Routing:** Country/continent onujayi route kore (compliance ar data sovereignty er jonno essential).
   - **Failover / Weighted Routing:** Health check fail korle automatically secondary IP return kore, ba gradual canary shift (10% -> 50% -> 100%) korte dey.
   - **Limitation:** DNS record TTL (even 30s ba 60s set korleo) onek ISP resolver, corporate proxy, ar client OS/JVM cache respect kore na. Tai DNS failover e real-world convergence time **2 to 10 minutes** lege jete pare.
2. **Anycast + Edge Acceleration (AWS Global Accelerator, Cloudflare Anycast):**
   - BGP Anycast diye global static IP announce kora hoy. User er packet sobcheye kacher Edge PoP (Point of Presence) e dhoke, sekhan theke cloud provider er private fiber backbone diye target region e jay.
   - **Advantage:** Client IP change hoy na, tai DNS TTL caching er jhamela nei. Regional failover **under 30 seconds** e converge kore, ar TCP/TLS handshake edge e terminate howay latency 20%–40% kome.
3. **Application-Level Routing:**
   - Edge worker (jemon Cloudflare Workers) ba regional reverse proxy JWT/cookie theke `home_region` pore request direct target region e proxy kore ba HTTP `307 Temporary Redirect` dey. Geo-partitioned active-active systems e eta khub effective.

### 3.6 Cell-Based Architecture & Blast Radius Control

Multi-AZ ar Multi-Region hardware/datacenter outage solve kore, kintu production e **60%+ major outages hoy software bug, bad config push, schema migration, ba poison-pill traffic** er karone! Multi-region deployment e jodi ekta bad config shob region e eksathe push koren, tahole global outage guaranteed.

Etar solution holo **Cell-Based Architecture** — macro-level [Bulkhead Pattern](/track-14-reliability-sre/02-resilience-patterns):

- **What is a Cell?** Ekta Cell holo system er ekta **complete, self-contained, fixed-size instance** (compute, cache, database, queue) ja total user base er ekta fixed subset (jemon 5% tenants) serve kore. Cell gulo kono state share kore na — ekta Cell er DB ar ekta Cell ke chine na.
- **Blast Radius Formula:** System e $N$ ta independent Cell thakle, ekta single Cell failure er maximum blast radius holo $1 / N$.
  - 1 monolithic cluster: blast radius = **100%**.
  - 20 cells: blast radius = **5%**.
  - 100 cells: blast radius = **1%**.
- **Scale Out by Adding Cells, Not Growing Cells:** Ekta Cell ke kokhono infinite scale kora hoy na. Protiti Cell er maximum load test kore fixed upper bound set kora hoy (jemon max 50,000 RPS or 100,000 users). Traffic barle cell boro na kore notun Cell add kora hoy.
- **Wave / Ring Deployments:** Notun code ba config prothom **Canary Cell (Cell 0 — internal users)** e deploy hoy, tarpor 1% cell, tarpor 10%, tarpor baki gulo (region by region). Kono bug thakle first wave ei detect hoye halt hoy.
- **Shuffle Sharding (Combinatorial Isolation):** Jodi 8 ta worker pool thake ar protiti tenant ke 1 ta worker dey, tahole ekta noisy tenant `1/8` (12.5%) customer affect kore. Kintu jodi protiti tenant ke **2 ta worker er unique combination** assign kora hoy, tahole total possible combinations holo `C(8, 2) = 28`. Ekta noisy tenant er shathe arekjon tenant er duto worker e exact overlap howar probability matro `1/28` (**3.5%**), ar baki 96.5% tenant at least 1 ta clean healthy worker pabe! Route 53, AWS Hyperplane, ar Cortex/Mimir ei technique use kore.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Multi-Region Active-Passive Failover with Terraform (AWS Route 53 + Health Checks)

Nicher Terraform configuration e ekta production-ready DNS failover setup ache jekhane `us-east-1` primary region ar `eu-west-1` warm standby secondary region. Deep `/health/ready` endpoint 3 ta consecutive 10-second interval e fail korle Route 53 automatically secondary region e failover kore.

```hcl
# Terraform (AWS Provider 5.x) — Multi-Region Health-Checked DNS Failover

locals {
  domain_name         = "api.payments.example.com"
  health_check_path   = "/health/ready" # Deep check: verifies local DB + cache quorum
  failover_ttl_sec    = 30              # Low TTL to speed up DNS failover convergence
  health_interval_sec = 10              # Fast health check interval (10s)
  failure_threshold   = 3               # 30s detection window avoids transient flapping
}

# Primary region (us-east-1) deep health check from multiple global vantage points
resource "aws_route53_health_check" "primary_us_east" {
  fqdn              = "us-east-1-alb.payments.example.com"
  port              = 443
  type              = "HTTPS"
  resource_path     = local.health_check_path
  request_interval  = local.health_interval_sec
  failure_threshold = local.failure_threshold
  measure_latency   = true

  # Require majority of global health checkers to agree before marking unhealthy
  regions = ["us-east-1", "us-west-1", "eu-west-1", "ap-southeast-1"]

  tags = {
    Name = "payments-api-us-east-1-health"
    Tier = "tier-0"
  }
}

# Secondary region (eu-west-1) health check so we never fail over to a dead standby
resource "aws_route53_health_check" "secondary_eu_west" {
  fqdn              = "eu-west-1-alb.payments.example.com"
  port              = 443
  type              = "HTTPS"
  resource_path     = local.health_check_path
  request_interval  = local.health_interval_sec
  failure_threshold = local.failure_threshold
  regions           = ["us-east-1", "us-west-1", "eu-west-1", "ap-southeast-1"]

  tags = {
    Name = "payments-api-eu-west-1-health"
    Tier = "tier-0"
  }
}

# Primary DNS record: serves traffic while primary health check passes
resource "aws_route53_record" "api_primary" {
  zone_id         = var.hosted_zone_id
  name            = local.domain_name
  type            = "A"
  set_identifier  = "primary-us-east-1"
  health_check_id = aws_route53_health_check.primary_us_east.id

  failover_routing_policy {
    type = "PRIMARY"
  }

  alias {
    name                   = var.primary_alb_dns_name
    zone_id                = var.primary_alb_zone_id
    evaluate_target_health = true
  }
}

# Secondary DNS record: automatically promoted when primary fails health checks
resource "aws_route53_record" "api_secondary" {
  zone_id         = var.hosted_zone_id
  name            = local.domain_name
  type            = "A"
  set_identifier  = "secondary-eu-west-1"
  health_check_id = aws_route53_health_check.secondary_eu_west.id

  failover_routing_policy {
    type = "SECONDARY"
  }

  alias {
    name                   = var.secondary_alb_dns_name
    zone_id                = var.secondary_alb_zone_id
    evaluate_target_health = true
  }
}
```

**Banglish Explanation:** Ekhane 2 ta subtle production detail ache. Prothomoto, `health_check_path` hishebe `/health/ready` use kora hoyeche (shudhu HTTP 200 ping na), jate app process alive thakleo DB connection pool dead hole failover trigger hoy. Dwitiyoto, `regions` list e 4 ta independent region dewa hoyeche ar `failure_threshold = 3` (10s x 3 = 30s) rakha hoyeche — er fole ekta single network glitch e false failover hoy na.

### Example 2: Deterministic Cell Router with Shuffle Sharding (Go)

Nicher Go implementation e ekta stateless, thread-safe **Cell Router** dekhano hoyeche ja **Shuffle Sharding** use kore protiti tenant ke `k` ta independent Cell er deterministic subset assign kore. Ekta Cell unhealthy ba noisy neighbor er karone degraded hole router automatically tenant er assigned healthy backup cell e route kore — kono external database lookup charai (pure static stability!).

```go
package cellrouter

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"sync"
)

const (
	// DefaultReplicaCells defines how many cells each tenant is assigned via shuffle sharding.
	// With 16 total cells and 2 cells per tenant, C(16, 2) = 120 unique virtual shards.
	DefaultReplicaCells = 2
)

var (
	ErrInvalidTenantID  = errors.New("tenantID must not be empty")
	ErrNoHealthyCells   = errors.New("no healthy cells available for tenant")
	ErrInsufficientPool = errors.New("total cells must be >= replica count")
)

// Cell represents a self-contained failure domain (compute + cache + DB shard).
type Cell struct {
	ID       string
	Endpoint string
	Healthy  bool
}

// ShuffleRouter deterministically maps tenants to isolated subsets of cells.
type ShuffleRouter struct {
	mu           sync.RWMutex
	cells        []Cell
	replicaCount int
}

// NewShuffleRouter constructs a router with static cell topology.
func NewShuffleRouter(cells []Cell, replicaCount int) (*ShuffleRouter, error) {
	if replicaCount <= 0 {
		replicaCount = DefaultReplicaCells
	}
	if len(cells) < replicaCount {
		return nil, ErrInsufficientPool
	}
	copied := make([]Cell, len(cells))
	copy(copied, cells)
	return &ShuffleRouter{
		cells:        copied,
		replicaCount: replicaCount,
	}, nil
}

// SetCellHealth updates a cell's health status from out-of-band health probes.
func (r *ShuffleRouter) SetCellHealth(cellID string, healthy bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.cells {
		if r.cells[i].ID == cellID {
			r.cells[i].Healthy = healthy
			return nil
		}
	}
	return fmt.Errorf("unknown cell ID: %s", cellID)
}

// Route returns the primary healthy Cell for a given tenant using deterministic shuffle sharding.
func (r *ShuffleRouter) Route(tenantID string) (Cell, error) {
	if tenantID == "" {
		return Cell{}, ErrInvalidTenantID
	}

	r.mu.RLock()
	defer r.mu.RUnlock()

	assignedIndices := r.selectIndices(tenantID, len(r.cells), r.replicaCount)
	for _, idx := range assignedIndices {
		if r.cells[idx].Healthy {
			return r.cells[idx], nil
		}
	}
	return Cell{}, fmt.Errorf("%w: tenant=%s", ErrNoHealthyCells, tenantID)
}

// selectIndices picks k distinct deterministic cell indices using Fisher-Yates style hashing.
func (r *ShuffleRouter) selectIndices(tenantID string, total, k int) []int {
	pool := make([]int, total)
	for i := 0; i < total; i++ {
		pool[i] = i
	}

	selected := make([]int, 0, k)
	for round := 0; round < k; round++ {
		// Derive deterministic hash per round so each tenant gets a unique combination
		sum := sha256.Sum256([]byte(fmt.Sprintf("%s:round:%d", tenantID, round)))
		val := binary.BigEndian.Uint64(sum[:8])
		pick := int(val % uint64(len(pool)))

		selected = append(selected, pool[pick])
		// Swap-remove picked index to guarantee distinct cells
		pool[pick] = pool[len(pool)-1]
		pool = pool[:len(pool)-1]
	}
	return selected
}
```

**Banglish Explanation:** Ei Cell Router er sobcheye boro strength holo **Zero External Dependencies** on the request path. Routing decision pure SHA-256 hash diye in-memory compute hoy (sub-microsecond latency). 16 ta Cell ar tenant proti 2 ta assigned cell thakle `C(16, 2) = 120` ta unique virtual shard toiri hoy. Jodi `tenant-bad` tar primary cell crash koray, tahole onno 99% tenant er jonno at least 1 ta clean healthy cell available thakbe, ar router automatically failover kore debe.

### Example 3: Split-Brain Safe Multi-Region Write Client with Epoch Fencing (TypeScript)

Multi-region failover er somoy purono primary region network heal kore abar online ashte pare. Nicher TypeScript client protiti write operation er age region health + monotonic **fencing epoch** verify kore ar bounded timeout enforce kore, jate stale primary region kokhono silent split-brain write accept na kore.

```typescript
// TypeScript (Node.js 20+) — Epoch-Fenced Multi-Region Write Client

const REQUEST_TIMEOUT_MS = 2_500;
const MAX_ACCEPTABLE_LAG_MS = 1_000;

interface RegionEndpoint {
  readonly region: string;
  readonly baseUrl: string;
  readonly role: "primary" | "standby";
}

interface RegionStatusResponse {
  readonly writable: boolean;
  readonly fencingEpoch: number;
  readonly replicationLagMs: number;
}

interface WritePayload {
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly amountCents: number;
}

export class FencedMultiRegionClient {
  private currentEpoch: number;
  private activeRegion: RegionEndpoint;
  private readonly regions: readonly RegionEndpoint[];

  constructor(regions: readonly RegionEndpoint[], initialEpoch: number) {
    if (regions.length < 2) {
      throw new Error("Multi-region client requires at least 2 regions");
    }
    const primary = regions.find((r) => r.role === "primary");
    if (!primary) {
      throw new Error("At least one region must be designated primary");
    }
    this.regions = regions;
    this.activeRegion = primary;
    this.currentEpoch = initialEpoch;
  }

  // Executes a write with fencing epoch header so a stale primary rejects it with 409/412
  public async writeLedgerEntry(payload: WritePayload): Promise<{ region: string; epoch: number }> {
    if (!payload.idempotencyKey) {
      throw new Error("idempotencyKey is required for safe cross-region retries");
    }

    try {
      return await this.sendWrite(this.activeRegion, payload);
    } catch (primaryErr: unknown) {
      // Fail over ONLY if a peer region has been promoted to a strictly higher epoch
      const promoted = await this.discoverPromotedPrimary();
      if (!promoted) {
        throw new Error(
          `Write failed in ${this.activeRegion.region} and no higher-epoch primary found: ${String(primaryErr)}`
        );
      }
      this.activeRegion = promoted.endpoint;
      this.currentEpoch = promoted.epoch;
      return await this.sendWrite(this.activeRegion, payload);
    }
  }

  private async sendWrite(
    target: RegionEndpoint,
    payload: WritePayload
  ): Promise<{ region: string; epoch: number }> {
    const response = await fetch(`${target.baseUrl}/v1/ledger/entries`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": payload.idempotencyKey,
        // Server validates X-Fencing-Epoch >= local cluster epoch; stale primary rejects writes
        "X-Fencing-Epoch": String(this.currentEpoch),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Region ${target.region} rejected write with HTTP ${response.status}`);
    }
    return { region: target.region, epoch: this.currentEpoch };
  }

  private async discoverPromotedPrimary(): Promise<{ endpoint: RegionEndpoint; epoch: number } | null> {
    for (const candidate of this.regions) {
      if (candidate.region === this.activeRegion.region) continue;
      try {
        const res = await fetch(`${candidate.baseUrl}/v1/cluster/status`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) continue;

        const status = (await res.json()) as RegionStatusResponse;
        const isSafePromotion =
          status.writable &&
          status.fencingEpoch > this.currentEpoch &&
          status.replicationLagMs <= MAX_ACCEPTABLE_LAG_MS;

        if (isSafePromotion) {
          return { endpoint: candidate, epoch: status.fencingEpoch };
        }
      } catch {
        // Candidate unreachable; continue inspecting remaining regions
      }
    }
    return null;
  }
}
```

**Banglish Explanation:** Ekhane duita critical safety mechanism ache: (1) Protiti write e `Idempotency-Key` thake (dekhun [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), jate primary timeout howar por new primary te retry korleo duplicate charge na hoy; (2) `X-Fencing-Epoch` header ar `status.fencingEpoch > this.currentEpoch` check ensure kore je client kokhono stale primary ba unpromoted replica te blindly write korbe na.

## 5. System Designer's Trade-offs

Multi-Region ar DR architecture sobsomoy **Availability, Consistency, Latency, ar Cloud Cost** er moddhe ekta engineering trade-off. Over-design korle apni 3x infrastructure bill diben ar operational complexity te dube jaben; under-design korle ekta regional outage company bondho kore dite pare.

### DR Strategy Comparison Matrix

| Dimension | Backup & Restore | Pilot Light | Warm Standby | Multi-Site Active-Active |
|---|---|---|---|---|
| **Target RPO** | Hours (1h – 24h) | Minutes (1m – 15m) | Seconds to Minutes | Near-Zero to 0 |
| **Target RTO** | Hours (4h – 24h) | 10 – 30 minutes | 2 – 10 minutes | Seconds (Near-Zero) |
| **Relative Cost** | 1.05x – 1.15x (Lowest) | 1.25x – 1.4x | 1.5x – 1.8x | 2.2x – 3.5x (Highest) |
| **Data Replication** | Periodic snapshots + WAL to S3 | Continuous async DB replication | Continuous async DB replication | Active-Active multi-leader or global consensus |
| **Failover Effort** | Manual IaC deploy + DB restore | Automated/semi-auto scale-up + promote | Automated scale-out + promote + DNS/Anycast shift | Automated traffic shift (already live) |
| **Consistency Risk** | Point-in-time loss since last backup | Minor async lag loss | Minimal async lag loss | Write conflicts (eventual) or high latency (sync) |
| **Best Fit Workload** | Internal tools, BI, dev/staging | Tier-2 SaaS, moderate SLA apps | Tier-1 e-commerce, fintech APIs | Tier-0 global payments, streaming, ride-sharing |

### When to Use Multi-Region Active-Active & Cells

- **Hard Regulatory or SLA Mandate:** Jokhon contract e `99.99%` (52 min/year downtime) ba `99.995%` availability SLA dewa thake, ar single region cloud SLA (`99.95%`–`99.99%`) math onujayi enough hoy na.
- **Global Low-Latency User Base:** Apnar user jodi North America, Europe, ar Asia te equally spread thake ar local p99 under 50ms maintain korte hoy.
- **High Blast-Radius Sensitivity:** Multi-tenant SaaS jekhane ekta large enterprise customer er traffic spike onno 10,000 customer ke down korte parbe na (Cell-based + Shuffle Sharding).

### When NOT to Use Multi-Region Active-Active

- **Early-Stage Startups / Low Traffic:** 95% application er jonno solid **Single-Region Multi-AZ (3 AZs) + Automated Cross-Region Backups** more than enough. Premature multi-region active-active engineering velocity 50% komiye dey.
- **Strict Global Serializable Transactions with Low Write Latency:** Jodi apnar single row e global concurrent writes thake (jemon flash-sale inventory counter) ar 10ms write latency dorkar hoy, tahole multi-region active-active speed-of-light physics break korte parbe na — regional pinning ba Warm Standby better.
- **No Automated Testing / Game Days Culture:** Jodi apnar team regular failover drill (see [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering)) chalate na pare, tahole complex active-active setup nijeri outage er main karon hoye darabe.

### Pros & Cons

**Pros:**
- Single AZ, full cloud region outage, ba bad software push er somoy business continuity guarantee kore.
- Geo-routing ar local reads/writes er karone global user der latency dramatically kome.
- Cell-based architecture blast radius ke mathematically `1/N` e cap kore ar scaling ke predictable banay.

**Cons:**
- Infrastructure cost 1.5x to 3x+ bere jay (duplicate compute, cross-AZ/cross-region data transfer fees, global DB replication).
- Data consistency, conflict resolution, schema migration synchronization, ar distributed debugging exponentially hard hoye jay.
- Hidden regional coupling (shared control plane, global auth DB, third-party webhook IP allowlists) failover er somoy surprise failure create kore.

### Alternatives

- **Multi-AZ Single-Region + Cross-Region PITR Backups:** 80% reliability benefit matro 20% complexity ar cost e.
- **Read-Only Global Replicas + Edge Caching:** Read-heavy apps (news, catalogs, docs) e write single region e rekhe [CDN & Edge](/track-02-networking/08-cdn-and-edge) + cross-region read replicas diye global speed pawa jay.
- **Managed Globally Distributed Databases:** Nije custom replication na likhe DynamoDB Global Tables, Aurora Global Database, CockroachDB Dedicated, ba Cloud Spanner use kora.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Control-Plane Dependency During Failover (Violating Static Stability)

- **Symptom:** Region A down howar por Pilot Light / Warm Standby failover run korlen, kintu Region B te autoscaling fail korlo — `InsufficientInstanceCapacity` ba cloud control plane API timeout dicche!
- **Root Cause:** Regional outage er somoy sob company eksathe secondary region e notun VM/container launch korte chay, fole cloud control plane congested hoye jay ba capacity exhausted hoye jay.
- **Fix:** Tier-0/Tier-1 service er jonno **Static Stability** follow korun — secondary region (ba surviving AZs) e failover traffic handle korar moto minimum capacity age thekei pre-provisioned rakhun, jate data plane recovery er jonno control plane API call na lage.

### Pitfall 2: Split-Brain Writes After Network Partition

- **Symptom:** Network glitch 2 minute por thik hoye gelo, kintu customer complaint korche order duplicate hoyeche, ledger balance negative hoye geche, ar database replica sync broken.
- **Root Cause:** Automated failover script Secondary region ke promote koreche, kintu Old Primary ke properly fence koreni. Partitioned clients purono primary te write koreche ar notun clients new primary te write koreche.
- **Fix:** Automated promotion e strict **fencing token / epoch** ar time-bounded leader leases enforce korun. Active-Passive DR e jodi automatic fencing 100% guarantee kora na jay, tahole automated detection + **one-click human-approved failover** use korun instead of naive auto-failover.

### Pitfall 3: DNS TTL Caching Trap

- **Symptom:** Route 53 failover complete dekhaiche, kintu 20 minute por-o 35% mobile ar enterprise traffic purono dead region er IP te hit kore timeout khacche.
- **Root Cause:** Apni DNS TTL 30s set korechilen, kintu aggressive ISP recursive resolvers, legacy corporate firewalls, ar misconfigured JVM/Go HTTP clients DNS response ghontar por ghonta cache kore rakhe.
- **Fix:** Sub-minute RTO lagle DNS er opor rely na kore **BGP Anycast** (AWS Global Accelerator, Cloudflare Anycast) use korun jekhane client IP static thake. App client gulo te explicit connection max-lifetime ar DNS refresh policy configure korun.

### Pitfall 4: Cross-AZ Chatty Traffic Bill & Latency Explosion

- **Symptom:** Multi-AZ rollout korar por monthly AWS bill 40% bere gelo ("DataTransfer-Regional-Bytes"), ar microservice chain er p99 latency 35ms theke 140ms e jump korlo.
- **Root Cause:** Ekta single user request 15 ta internal RPC call kore, ar default round-robin load balancer protiti hop e randomly onno AZ e request pathay — per hop 1–2ms latency ar `$0.02/GB` transfer charge accumulate hoy.
- **Fix:** Kubernetes Topology Aware Hints, Envoy Locality Weighted Load Balancing, ba AWS ALB zonal affinity enable korun jate intra-AZ traffic prefer hoy ar shudhu local AZ unhealthy holei cross-AZ hop hoy.

### Pitfall 5: Untested Backups & Silent Replication Drift

- **Symptom:** Production DB corruption er por DR restore run korle 3 ghonta por restore script fail kore ("missing WAL segment" ba "IAM KMS key unavailable in DR region").
- **Root Cause:** Backup job green chilo, kintu kokhono actually DR region e restore kore verify kora hoyni; KMS encryption keys region-scoped chilo, ar DR region e schema/env-var config drift hoye gechilo.
- **Fix:** Weekly automated **backup restore verification** pipeline chalan (ephemeral DB te restore kore row counts + checksum verify kore destroy korun) ar quarterly **Game Days** (dekhun [Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)) e actual regional failover drill korun.

### 1-Minute Cheat Sheet

- **HA vs DR:** HA = automatic survival of routine/AZ failures (within region); DR = planned recovery from catastrophic/regional failures bounded by RPO & RTO.
- **RPO & RTO:** RPO = max acceptable data loss (time); RTO = max acceptable downtime from detection to full working recovery (including cache warm-up and verification).
- **Multi-AZ Rule of 3:** Stateful consensus systems need at least 3 AZs (`2f + 1` quorum) so 1 full AZ failure preserves availability without split-brain.
- **Static Stability:** Provision `N+1` capacity ahead of time so surviving AZs or failover regions absorb load without needing cloud control-plane APIs during an outage.
- **DR Ladder (Cheapest -> Fastest):** Backup & Restore (hours) -> Pilot Light (10–30m) -> Warm Standby (2–10m) -> Active-Active (seconds).
- **Speed of Light Limit:** Cross-ocean RTT is 80ms–220ms; strong global sync commits pay this latency on every write, while async replication risks minor RPO loss or write conflicts.
- **DNS vs Anycast:** DNS failover suffers from sticky ISP/client TTL caching (2–10m convergence); Anycast keeps a static IP and shifts traffic in under 30 seconds.
- **Prevent Split-Brain:** Never promote a standby without fencing the old primary (read-only lock, lease expiry, and monotonic fencing epochs).
- **Cell-Based Blast Radius:** Partition systems into independent, fixed-size Cells behind a thin stateless router; `N` cells cap max blast radius at `1/N`.
- **Shuffle Sharding:** Assigning `k` cells out of `N` per tenant creates `C(N, k)` virtual shards, drastically isolating noisy neighbors.
- **Unverified DR Is Not DR:** Automate continuous backup restore tests and run regular regional evacuation drills — untested runbooks always fail at 3 AM.
