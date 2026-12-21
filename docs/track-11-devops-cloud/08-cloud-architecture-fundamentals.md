---
title: "Cloud Architecture Fundamentals"
description: "Regions, AZs, VPC networking, IAM least privilege, shared responsibility, managed vs self-hosted trade-offs, and Well-Architected pillars."
---

# Cloud Architecture Fundamentals

> Cloud e server spin up kora 2 minute er kaj, kintu resilient, secure, ar cost-predictable cloud architecture design korai real engineering — ei module e apni Region/AZ topology, VPC networking, IAM, Shared Responsibility, Managed vs Self-Hosted, ar Well-Architected Framework er core mechanics shikhben.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [Load Balancing](/track-02-networking/06-load-balancing) · [Infrastructure as Code & GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce startup e ekta PostgreSQL database, 4 ta API server, ar ekta Redis cache ase — shob gulo ekta cloud region er ekta single Availability Zone (AZ) er default public subnet e chalano. Shuru te shob smooth chole: latency 25ms, setup time 15 minutes. Tarpor ekdin oi specific data center e power distribution unit fail korlo (ba fiber cut holo), ar puro site 3 ghonta down. Kichudin por dekhen kono ek developer accidentally `0.0.0.0/0` diye PostgreSQL port `5432` open rekhechilo, ar ekta leaked IAM key diye attacker crypto-miner launch kore $18,000 bill baniye diyeche.

Cloud architecture fundamentals ei tin dhoroner catastrophic failure prevent korar blueprint: **availability failure** (single AZ outage), **network exposure** (flat public network), ar **identity blast radius** (over-privileged static credentials).

### Simple Analogy: Modern Airport Security & City Planning

Ekta production cloud account ke modern international airport ar city grid er moto bhabun:
- **Regions** holo alada alada desh ba distant city (Singapore vs Frankfurt) — ekta city te cyclone hole onno city unaffected thake, abar local users er kachakachi thakle travel time (network latency) kom hoy.
- **Availability Zones (AZs)** holo ekta city r moddhe 3 ta alada power grid ar flood plain e toiri airport terminal, jar moddhe dedicated high-speed underground rail (low-latency fiber) ache.
- **VPC & Subnets** holo airport er security zones: check-in lobby (**Public Subnet**), boarding gate (**Private App Subnet**), ar air-traffic control vault (**Isolated Data Subnet**). Public lobby theke keu directly vault e dhukte pare na.
- **Route Tables & NAT** holo directional signage ar one-way security doors — private zone theke staff baire theke patch download korte parbe (outbound via NAT), kintu baire theke keu directly private zone e dhukte parbe na.
- **Security Groups & IAM** holo boarding pass ar biometric badge verification: network level e konta kon port e kotha bolte parbe, ar identity level e kon service kon API call korte parbe.

### What Breaks Without Proper Cloud Architecture

1. **Single-AZ Outages Become Full Outages:** AWS `us-east-1`, GCP `us-central1`, ba Azure `eastus` e individual AZ degradation bochhore koyekbar hoy. Single AZ deployment mane 99.9% SLA o hold kora impossible.
2. **Flat Networks Amplify Breaches:** Database ar internal admin panel public subnet e thakle ekta application bug ba credential leak direct internet-facing database compromise e convert hoy.
3. **Unbounded Blast Radius:** Static root/admin keys application container e thakle ekta SSRF ba log leak puro AWS/GCP account wipe kore dite pare.
4. **Hidden Operational & Cost Debt:** Self-hosted Kubernetes ba self-hosted Kafka chhoto team e chalate giye 60% engineering time patching ar on-call firefighting e chole jay, abar wrong NAT/cross-AZ traffic design e monthly cloud bill 3x bere jay.

### Where It Shows Up in Real Systems

Protita serious cloud system — fintech payment platform theke SaaS analytics, video streaming, ar ride-sharing backend — ei exact building blocks er upor daray. AWS, GCP, ar Azure er naming alada holeo (AWS VPC vs GCP VPC, AWS Security Group vs Azure NSG, AWS IAM Role vs GCP Service Account), underlying distributed networking ar isolation model practically identical. High-level availability targets er jonno [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics) ar disaster recovery RTO/RPO math er jonno [High Availability & Disaster Recovery](/track-14-reliability-sre/04-high-availability-disaster-recovery) dekhun.

## 2. Architecture & Visual Diagram

Nicher diagram e ekta production-ready **Multi-AZ Three-Tier Cloud VPC Architecture** dekhano hoyeche (AWS terminology te, kintu GCP/Azure e exact equivalent component ache). Traffic Internet Gateway diye public subnet er Load Balancer e ashe, tarpor private subnet er stateless app servers e jay, ar database purely isolated data subnet e thake kono internet route chharai.

```mermaid
flowchart TD
    Users["Internet Clients"] --> Edge["CDN and WAF (Edge PoP)"]
    Edge --> IGW["Internet Gateway (IGW)"]

    subgraph VPC["Production VPC (10.0.0.0/16)"]
        subgraph AZA["Availability Zone A"]
            PubA["Public Subnet A (10.0.1.0/24)"]
            ALBA["ALB Node A"]
            NATA["NAT Gateway A"]
            PrivA["Private App Subnet A (10.0.11.0/24)"]
            AppA["App Containers / Pods A"]
            DataA["Isolated Data Subnet A (10.0.21.0/24)"]
            DBPrimary["Managed DB Primary"]
        end

        subgraph AZB["Availability Zone B"]
            PubB["Public Subnet B (10.0.2.0/24)"]
            ALBB["ALB Node B"]
            NATB["NAT Gateway B"]
            PrivB["Private App Subnet B (10.0.12.0/24)"]
            AppB["App Containers / Pods B"]
            DataB["Isolated Data Subnet B (10.0.22.0/24)"]
            DBStandby["Managed DB Standby"]
        end

        S3EP["Gateway VPC Endpoint (S3)"]
    end

    IGW --> ALBA
    IGW --> ALBB
    ALBA --> AppA
    ALBB --> AppB
    AppA --> DBPrimary
    AppB --> DBPrimary
    DBPrimary -- "Sync Replication" --> DBStandby
    AppA -- "Outbound Updates" --> NATA
    AppB -- "Outbound Updates" --> NATB
    NATA --> IGW
    NATB --> IGW
    AppA -- "Private Route" --> S3EP
    AppB -- "Private Route" --> S3EP
    S3EP --> S3Bucket["Object Storage (S3)"]
```

### Walkthrough of the Architecture

1. **Edge & Entry Layer:** User request age Edge PoP (CDN + WAF) diye filter hoy, tarpor VPC r **Internet Gateway (IGW)** diye Public Subnet er **Application Load Balancer (ALB)** node gulo te pouchay. CDN caching er detail [CDN & Edge](/track-02-networking/08-cdn-and-edge) e ar DDoS/WAF protection [Network Security & DDoS](/track-12-security/08-network-security-ddos) e cover kora hoyeche.
2. **Public Subnets (Minimal Footprint):** Public subnet e shudhu internet-facing entry/exit resources thake — Load Balancer ar **NAT Gateway**. Kono application server ba database ekhane thake na.
3. **Private App Subnets (Zero Public IP):** App containers private IP (`10.0.11.x`, `10.0.12.x`) pay. Inbound traffic shudhu ALB Security Group theke allowed. Outbound internet calls (third-party payment API, webhook delivery) local AZ er NAT Gateway diye ber hoy, jate AZ-A fail korleo AZ-B er outbound path unbroken thake.
4. **Isolated Data Subnets (Air-Gapped from Internet):** Managed database primary (AZ-A) ar synchronous standby (AZ-B) er route table e kono IGW ba NAT route nei — shudhu local VPC CIDR (`10.0.0.0/16`) route ache.
5. **Private Cloud Service Access (VPC Endpoint):** App server jokhon S3 te upload/download kore, traffic NAT Gateway diye ghure internet e na giye **Gateway VPC Endpoint** diye direct cloud provider backbone e jay — zero NAT per-GB processing fee ar lower latency.

## 3. Deep Dive & Working Mechanism

### 3.1 Regions, Availability Zones, and Edge Locations

Cloud providers physical infrastructure ke tin ta nested isolation tier e divide kore:

1. **Region:** Independent geographic area (jemon `ap-southeast-1` Singapore, `eu-central-1` Frankfurt, `us-east-1` N. Virginia). Protita region physically isolated — separate control plane (with few global exceptions like IAM, Route 53, CloudFront), separate power/cooling, ar separate legal jurisdiction.
   - **Selection criteria:** User latency (round-trip time ~1ms per 100 km fiber), regulatory data residency (GDPR in EU, RBI in India, PDPA in Singapore), service availability (notun managed services age major regions e ashe), ar pricing (example: `us-east-1` on average 15%–25% cheaper than `ap-southeast-1` ba `sa-east-1`).
2. **Availability Zone (AZ):** Ekta region er bhitore 3 theke 6 ta physically distinct data center cluster (typically 10–100 km apart). Protita AZ er own redundant power substation, cooling, ar fiber trunk ache, kintu private high-bandwidth fiber diye connected jate cross-AZ RTT **0.5ms–2ms** er moddhe thake.
   - **AZ ID vs AZ Name:** Important internal detail — apnar AWS account er `us-east-1a` ar onno company r `us-east-1a` same physical facility na o hote pare (providers randomize mapping to balance load). Cross-account VPC sharing ba peering e always **AZ ID** (`use1-az1`) match korun.
   - **Cross-AZ Data Transfer Tax:** Multi-AZ resilience free noy. AWS e cross-AZ traffic **$0.01/GB each direction** (effectively $0.02/GB round-trip for a sender-receiver pair across AZs). Chatty microservice mesh ba un-tuned Kafka broker cross-AZ traffic e monthly hajar dollar burn kore — etar deep optimization [Cloud Cost Optimization (FinOps)](/track-11-devops-cloud/09-cloud-cost-optimization) e ache.
3. **Edge Locations (PoPs) & Local Zones:** 400+ global Points of Presence jekhane DNS, CDN caching, TLS termination, ar WAF execution user er 5–20ms kache hoy. Local Zones compute ke metro cities e niye ashe jekhane full region nei (sub-10ms gaming ba live broadcast workloads).

| Topology | Fault Domain Survived | Typical Inter-Node RTT | Write Consistency | Cost Overhead |
|---|---|---|---|---|
| Single AZ | Single VM / rack failure | < 0.5 ms | Strong (local) | 1x baseline |
| Multi-AZ (Active-Active / Standby) | Entire data center outage | 0.5–2 ms | Synchronous replication feasible | ~1.3x–2x + cross-AZ transfer |
| Multi-Region (Active-Passive) | Regional outage / control plane | 40–150 ms | Async replication (RPO > 0) | ~1.5x–2x + cross-region transfer |
| Multi-Region (Active-Active) | Zero-downtime regional failover | 40–150 ms | Eventual or consensus-heavy | ~2.5x–3x + high engineering complexity |

Database replication mechanics er jonno [Replication](/track-05-database-internals-scaling/02-replication) dekhun.

### 3.2 VPC, Subnets, Route Tables, NAT, and Security Groups

Ekta **Virtual Private Cloud (VPC)** holo cloud provider er multi-tenant physical network er upor Software-Defined Networking (SDN) overlay — logically isolated apnar nijessho virtual data center.

#### CIDR Planning & Reserved IPs

VPC toiri korar somoy ekta RFC 1918 private CIDR block choose korte hoy (usually `/16`, jemon `10.0.0.0/16` = 65,536 IPs). Chhoto CIDR (`/24`) nile koyek mash por Kubernetes pod IP exhaustion e porben (EKS VPC CNI protita pod ke real VPC IP dey). Abar overlap-free CIDR plan kora mandatory: `prod` `10.0.0.0/16`, `staging` `10.1.0.0/16`, `shared-services` `10.2.0.0/16` — nahole future e VPC Peering ba Transit Gateway connect korte parben na.

Protita subnet e cloud provider kichu IP reserve kore rakhe. AWS e protita subnet theke **5 ta IP** reserved:
- `.0` — Network address
- `.1` — VPC Router
- `.2` — VPC DNS Server
- `.3` — Reserved for future use
- `.255` (in a `/24`) — Network broadcast address

Tai ekta `/24` subnet (256 total IPs) e usable host IP thake **251 ta**, ar ekta `/28` subnet (16 total) e shudhu **11 ta**.

#### Route Tables & Longest-Prefix Match

Protita subnet exactly ekta **Route Table** er sathe associated thake. Packet ber howar somoy VPC router destination IP ke route table er sob entries er sathe compare kore **Longest-Prefix Match** rule apply kore:
1. `10.0.0.0/16 -> local` (always highest priority for intra-VPC traffic; cannot be deleted)
2. `pl-63a5400a (S3 prefix list) -> vpce-0abc123` (Gateway VPC Endpoint beats `0.0.0.0/0` because S3 CIDRs like `/16` or `/20` are more specific than `/0`)
3. `0.0.0.0/0 -> igw-xxxx` (Public subnet) OR `0.0.0.0/0 -> nat-xxxx` (Private subnet) OR omitted completely (Isolated DB subnet).

#### Internet Gateway vs NAT Gateway vs VPC Endpoints

- **Internet Gateway (IGW):** Horizontally scaled, redundant, managed 1:1 NAT device. Subnet public hoy jokhon tar route table e `0.0.0.0/0 -> igw` thake **ebong** instance er ekta public IPv4 (ba Elastic IP) assign kora thake.
- **NAT Gateway:** Private subnet er resources ke outbound internet access dey (OS security patches, Stripe/Twilio API calls), kintu inbound unsolicited connections block kore. **Crucial rule:** NAT Gateway zonal resource — ekta AZ te thake. Single NAT Gateway use korle oi AZ down hole sob AZ er private subnets er outbound internet bondho hoye jabe, ar onno AZ theke traffic pathate extra cross-AZ fee lagbe. Production e **1 NAT Gateway per AZ** deploy korun.
  - Pricing trap: AWS NAT Gateway charges ~$0.045/hour (~$32/month per AZ) **plus $0.045/GB data processed**. 20 TB/month S3 ba ECR image pull NAT diye gele shudhu NAT data processing bill e ~$900/month ashe!
- **VPC Endpoints (PrivateLink):** Traffic VPC chhere public internet e na giye AWS/GCP backbone diye cloud services e jay:
  - **Gateway Endpoints (Free):** S3 ar DynamoDB er jonno — route table entry add kore, zero hourly ba per-GB cost. Always enable!
  - **Interface Endpoints (PrivateLink):** ENI create kore subnet e (Secrets Manager, SQS, ECR, KMS, STS er jonno). Hourly cost (~$7.2/month per AZ per service) + $0.01/GB — high-volume traffic e NAT ($0.045/GB) theke 4.5x cheaper, ar strict compliance e public internet path completely eliminate kore.

#### Security Groups vs Network ACLs (Stateful vs Stateless)

| Feature | Security Group (SG) | Network ACL (NACL) |
|---|---|---|
| Attachment level | ENI (EC2, ALB, RDS, Pod) | Subnet level |
| Statefulness | **Stateful** (return traffic auto-allowed) | **Stateless** (explicit inbound AND outbound rules required, including ephemeral ports `1024-65535`) |
| Rule types | Allow rules only (implicit deny) | Allow AND Deny rules (numbered evaluation order) |
| Rule evaluation | All rules evaluated together | First matching rule wins (lowest number first) |
| SG referencing | Can reference another SG ID (`sg-alb` -> `sg-app`) | IP / CIDR blocks only |

**Best practice:** Daily micro-segmentation Security Group chaining diye korun (`sg-alb` -> `sg-app` -> `sg-db`, IP hardcode na kore). NACL shudhu coarse-grained explicit blocklists (jemon emergency IP range ban) ba strict compliance guardrail er jonno use korun.

### 3.3 IAM Fundamentals & Policy Evaluation

**Identity and Access Management (IAM)** cloud er real perimeter. Network firewall breach holeo tight IAM least-privilege blast radius minimize kore. Authorization models er theoretical background [Authorization Models](/track-12-security/05-authorization-models) e ar secrets lifecycle [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) e dekhun.

#### Core IAM Primitives

- **Principals:** Who is making the request — IAM Users (avoid for workloads; human access should use SSO/OIDC), IAM Roles (temporary STS tokens, 15 min to 12 hours), Federated Identities (GitHub Actions OIDC, Okta/Google Workspace SAML).
- **Policies:** JSON documents defining `Effect` (`Allow`/`Deny`), `Action` (`s3:GetObject`), `Resource` (`arn:aws:s3:::prod-invoices/2026/*`), ar `Condition` (`aws:SecureTransport: true`, `aws:PrincipalOrgID`).
  - **Identity-based policy:** Attached to a Role/User/Group.
  - **Resource-based policy:** Attached directly to a resource (S3 bucket policy, KMS key policy, SQS queue policy) — enables cross-account access without role switching.
  - **Permissions Boundary:** Maximum permission ceiling a delegated role can ever hold (prevents privilege escalation when devs create IAM roles).
  - **Service Control Policy (SCP):** Organization/OU level guardrail across AWS accounts (jemon "no principal in prod OU can disable CloudTrail or launch resources outside `ap-southeast-1`").

#### Exact Policy Evaluation Logic

Protita cloud API call (e.g. `s3:PutObject`) execute howar age IAM engine exact ei pipeline follow kore:

```mermaid
flowchart TD
    Req["Incoming Cloud API Request"] --> ExpDeny{"Explicit Deny in Any Policy?"}
    ExpDeny -- "Yes" --> Deny1["DENY (Final)"]
    ExpDeny -- "No" --> SCP{"Allowed by Org SCP?"}
    SCP -- "No" --> Deny2["DENY (Blocked by Org Guardrail)"]
    SCP -- "Yes" --> ResPol{"Same-Account Resource Policy Allows?"}
    ResPol -- "Yes" --> Allow1["ALLOW"]
    ResPol -- "No" --> PermBound{"Within Permissions Boundary?"}
    PermBound -- "No" --> Deny3["DENY (Exceeds Boundary)"]
    PermBound -- "Yes" --> IdPol{"Allowed by Identity Policy?"}
    IdPol -- "Yes" --> Allow2["ALLOW"]
    IdPol -- "No" --> ImpDeny["IMPLICIT DENY (Default)"]
```

Key invariant: **Explicit Deny always wins** over any Allow, ar kono policy match na korle default decision **Implicit Deny**. Modern Kubernetes workloads e static access keys er bodole **IRSA (IAM Roles for Service Accounts)** / **EKS Pod Identity** / **GCP Workload Identity** use korun — pod runtime e projected OIDC JWT token exchange kore short-lived STS credentials pay, ja auto-rotate hoy.

### 3.4 Shared Responsibility Model

Cloud e migrate korlei security cloud provider er headache hoye jay na. **Shared Responsibility Model** clearly draw kore konta provider own kore (**Security OF the Cloud**) ar konta apni own koren (**Security IN the Cloud**).

- **Provider always owns (Security OF the Cloud):** Physical data center security, hardware lifecycle, network cabling, hypervisor layer, ar managed service host OS patching.
- **Customer always owns (Security IN the Cloud):** Customer data classification, IAM policies & MFA, encryption key strategy (KMS), application code vulnerabilities (SQLi, SSRF), public bucket misconfigurations, ar firewall/SG rules.

Boundary ta service model onujayi shift kore:
1. **IaaS (EC2, Compute Engine, Self-Hosted DB on VM):** Apni guest OS patching, kernel tuning, disk encryption setup, backup cron, firewall (`iptables` + SG), runtime, ar app shob manage koren.
2. **Managed / PaaS (RDS, Cloud SQL, EKS Control Plane, ElastiCache):** Provider host OS, DB engine patching, automated snapshots, ar Multi-AZ failover handle kore. Apni schema, query performance, parameter groups, encryption-at-rest toggle, backup retention, ar network access (SG/VPC) manage koren.
3. **Serverless / Abstracted (S3, DynamoDB, Lambda, SQS):** Provider underlying compute, scaling, OS, ar hardware redundancy purotai own kore. Apni IAM least privilege, bucket policies, TLS enforcement, input validation, ar concurrency/throttling limits own koren.

Important nuance: **Shared Responsibility ≠ Shared Blame.** S3 bucket publicly open rekhe user PII leak hole 100% fault customer er — cloud provider S3 Block Public Access tool diyeche, enable kora apnar dayitto.

### 3.5 Managed vs Self-Hosted Services

Backend engineers bar bar ekta architectural crossroads e ashen: *"PostgreSQL ki RDS e chalabo naki EC2 te nijera install korbo? Kafka ki MSK/Confluent Cloud nibo naki K8s e Strimzi diye host korbo?"*

Decision ta **Total Cost of Ownership (TCO)** diye measure korte hoy, shudhu raw EC2 hourly bill diye noy:

`TCO = Infrastructure Bill + Engineering Toil (FTE Cost) + Downtime Risk Cost`

Example calculation:
- Ekta `db.r6g.xlarge` Multi-AZ RDS PostgreSQL er cost ~$690/month. Equivalent 2x `r6g.xlarge` EC2 instances + EBS gp3 storage + snapshot storage er raw infra cost ~$450/month.
- Paper e RDS ~$240/month (~53%) expensive mone hoy.
- Kintu self-hosted PostgreSQL e Patroni/etcd failover setup, WAL archiving to S3, Point-in-Time Recovery (PITR) testing, minor/major version upgrades, OS security patching, ar 3 AM split-brain debugging e ekjon senior SRE/backend engineer er kompokkhe 15–20 hours/month lagbe ($1,500–$3,000+ engineering time).
- **Crossover point:** Jokhon managed service markup ekta dedicated platform team er salary cross kore (usually >$50k–$100k/month spend on a single subsystem like Kafka or Elasticsearch) **athoba** apnar custom kernel/extension/storage layout lagbe ja managed service block kore, tokhon self-hosting make sense kore.

### 3.6 Well-Architected Framework Pillars

AWS, GCP, ar Azure sobai **6-Pillar Well-Architected Framework** follow kore — eta architecture review er structured checklist:

1. **Operational Excellence:** Infrastructure as Code (Terraform/OpenTofu), automated CI/CD, small reversible releases, runbooks, game days, ar blameless postmortems. Metric: deployment frequency & MTTR.
2. **Security:** Strong identity foundation (zero static keys, short-lived STS), defense in depth (WAF -> ALB -> SG -> IAM -> KMS), encryption in transit (TLS 1.3) & at rest (AES-256 with KMS CMK), centralized audit trails (CloudTrail, VPC Flow Logs).
3. **Reliability:** Automatic recovery from failure (health checks, Multi-AZ failover), horizontal scaling, eliminate single points of failure, automated backup + periodic restore drills, quotas & bulkhead isolation.
4. **Performance Efficiency:** Right compute/storage selection (Graviton/ARM64 for 20% better price-perf, NVMe vs gp3 EBS, CDN edge caching), mechanical sympathy, regular load testing.
5. **Cost Optimization:** Pay for consumption, rightsizing via CPU/memory metrics, Commitment discounts (Savings Plans / Reserved Instances for baseline), Spot instances for stateless fault-tolerant batch/workers, S3 lifecycle tiering, eliminating NAT & cross-AZ waste.
6. **Sustainability:** Minimize idle resources, adopt energy-efficient silicon (ARM64 Graviton uses up to 60% less energy per compute unit than comparable x86), aggressive data retention policies (avoid storing petabytes of unqueried debug logs forever), scale-to-zero for non-prod environments.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production Multi-AZ VPC, Subnets, NAT, VPC Endpoint & Stateful Security Groups (Terraform)

Nicher Terraform configuration ta real-world three-tier VPC network build kore: 2 ta AZ te Public, Private App, ar Isolated Data subnets; per-AZ NAT Gateway; free S3 Gateway VPC Endpoint; ar SG-to-SG chaining (konokhane database IP hardcode kora nei, ar DB subnet e kono internet route nei).

```hcl
# Production 3-Tier Multi-AZ VPC (AWS Terraform Provider >= 5.0)
terraform {
  required_version = ">= 1.7.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.60"
    }
  }
}

locals {
  project_name = "checkout-prod"
  vpc_cidr     = "10.0.0.0/16"
  azs          = ["ap-southeast-1a", "ap-southeast-1b"]
  # Dedicated /24 subnets per tier per AZ (251 usable IPs each)
  public_cidrs = ["10.0.1.0/24", "10.0.2.0/24"]
  app_cidrs    = ["10.0.11.0/24", "10.0.12.0/24"]
  data_cidrs   = ["10.0.21.0/24", "10.0.22.0/24"]
}

resource "aws_vpc" "main" {
  cidr_block           = local.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true
  tags                 = { Name = "${local.project_name}-vpc" }
}

resource "aws_internet_gateway" "igw" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.project_name}-igw" }
}

# --- Subnets (Public, Private App, Isolated Data) ---
resource "aws_subnet" "public" {
  count                   = length(local.azs)
  vpc_id                  = aws_vpc.main.id
  cidr_block              = local.public_cidrs[count.index]
  availability_zone       = local.azs[count.index]
  map_public_ip_on_launch = false # Assign public IPs explicitly on ALB/NAT only
  tags                    = { Name = "${local.project_name}-pub-${count.index}" }
}

resource "aws_subnet" "app" {
  count             = length(local.azs)
  vpc_id            = aws_vpc.main.id
  cidr_block        = local.app_cidrs[count.index]
  availability_zone = local.azs[count.index]
  tags              = { Name = "${local.project_name}-app-${count.index}" }
}

resource "aws_subnet" "data" {
  count             = length(local.azs)
  vpc_id            = aws_vpc.main.id
  cidr_block        = local.data_cidrs[count.index]
  availability_zone = local.azs[count.index]
  tags              = { Name = "${local.project_name}-data-${count.index}" }
}

# --- Per-AZ NAT Gateways (Eliminates Cross-AZ NAT SPOF & Transfer Tax) ---
resource "aws_eip" "nat" {
  count  = length(local.azs)
  domain = "vpc"
  tags   = { Name = "${local.project_name}-nat-eip-${count.index}" }
}

resource "aws_nat_gateway" "nat" {
  count         = length(local.azs)
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  depends_on    = [aws_internet_gateway.igw]
  tags          = { Name = "${local.project_name}-nat-${count.index}" }
}

# --- Route Tables ---
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.igw.id
  }
}

resource "aws_route_table_association" "public" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "app" {
  count  = length(local.azs)
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.nat[count.index].id
  }
}

resource "aws_route_table_association" "app" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.app[count.index].id
  route_table_id = aws_route_table.app[count.index].id
}

# Isolated Data Route Table: local VPC CIDR only, zero internet egress
resource "aws_route_table" "data" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.project_name}-data-rt" }
}

resource "aws_route_table_association" "data" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.data[count.index].id
  route_table_id = aws_route_table.data.id
}

# Free Gateway Endpoint for S3: bypasses NAT ($0.045/GB saved)
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.ap-southeast-1.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = aws_route_table.app[*].id
}

# --- Stateful Security Group Chaining (ALB -> App -> DB) ---
resource "aws_security_group" "alb" {
  name        = "${local.project_name}-alb-sg"
  description = "Allow HTTPS inbound from Internet to ALB"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_security_group" "app" {
  name        = "${local.project_name}-app-sg"
  description = "Allow traffic only from ALB on app port 8080"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "app_from_alb" {
  security_group_id            = aws_security_group.app.id
  referenced_security_group_id = aws_security_group.alb.id
  from_port                    = 8080
  to_port                      = 8080
  ip_protocol                  = "tcp"
}

resource "aws_security_group" "db" {
  name        = "${local.project_name}-db-sg"
  description = "Allow PostgreSQL 5432 only from App Security Group"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.app.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}
```

Ei config e kheyal korun: `aws_subnet.public` e `map_public_ip_on_launch = false` rakha hoyeche jate accidentally launched VM public IP na pay, ar `aws_vpc_endpoint.s3` automatically `app` route table gulo te S3 prefix list inject kore — fole app pods S3 call korle NAT Gateway bypass kore free private backbone use korbe.

### Example 2: Least-Privilege IAM Policy & OIDC Trust Policy (Zero Static Keys)

Nicher JSON pair dekhaiche kivabe ekta Kubernetes pod (EKS IRSA) ba workload ke short-lived IAM Role dewa hoy — kono hardcoded `AWS_ACCESS_KEY_ID` chharai, strict S3 prefix scope, KMS key binding, ar mandatory TLS (`aws:SecureTransport`) enforcement shoho.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowScopedInvoiceReadWrite",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::prod-checkout-invoices/receipts/*",
      "Condition": {
        "Bool": {
          "aws:SecureTransport": "true"
        },
        "StringEquals": {
          "s3:x-amz-server-side-encryption": "aws:kms"
        }
      }
    },
    {
      "Sid": "AllowKMSForInvoiceKeyOnly",
      "Effect": "Allow",
      "Action": [
        "kms:Decrypt",
        "kms:GenerateDataKey"
      ],
      "Resource": "arn:aws:kms:ap-southeast-1:123456789012:key/a1b2c3d4-5678-90ab-cdef-111122223333",
      "Condition": {
        "StringEquals": {
          "kms:ViaService": "s3.ap-southeast-1.amazonaws.com"
        }
      }
    },
    {
      "Sid": "DenyUnencryptedOrWrongRegion",
      "Effect": "Deny",
      "Action": "*",
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": "ap-southeast-1"
        }
      }
    }
  ]
}
```

Ekhane tin ta production security pattern eksathe kaj korche:
1. **Prefix-level scoping:** `s3:*` on `*` na diye shudhu `GetObject` ar `PutObject` allow kora hoyeche specific `receipts/*` prefix e — delete (`s3:DeleteObject`) allowed noy.
2. **Defense in depth via Conditions:** Unencrypted upload (`aws:kms` header chara) ba non-HTTPS call automatically rejected hobe, ar KMS key shudhu S3 service er madhyomei invoke kora jabe (`kms:ViaService`).
3. **Explicit Deny Guardrail:** Konokarone role compromise holeo attacker onno kono region (jemon `us-east-1`) e stealth resources access korte parbe na.

### Example 3: Production Cloud SDK Client Using Short-Lived IAM Role Credentials (TypeScript)

Application code e static credentials pass na kore default credential provider chain (EC2 IMDSv2 / ECS Task Role / EKS Pod Identity / Workload Identity) use kora ar explicit request timeout + region validation enforce kora production standard:

```ts
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";

const ALLOWED_REGION = "ap-southeast-1";
const INVOICE_BUCKET = "prod-checkout-invoices";
const KMS_KEY_ID = process.env.INVOICE_KMS_KEY_ID;
const REQUEST_TIMEOUT_MS = 5_000;

if (!KMS_KEY_ID) {
  throw new Error("Missing required environment variable: INVOICE_KMS_KEY_ID");
}

// Never pass static accessKeyId/secretAccessKey in production code.
// The SDK resolves short-lived STS tokens automatically from IAM Role / Pod Identity.
const s3Client = new S3Client({
  region: ALLOWED_REGION,
  maxAttempts: 3,
});

const stsClient = new STSClient({
  region: ALLOWED_REGION,
  maxAttempts: 2,
});

// Startup health probe: fail fast if IAM Role / OIDC projection is misconfigured
export async function verifyWorkloadIdentity(): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const identity = await stsClient.send(new GetCallerIdentityCommand({}), {
      abortSignal: controller.signal,
    });
    if (!identity.Arn || !identity.Arn.includes(":assumed-role/")) {
      throw new Error(`Expected short-lived IAM Role, got: ${identity.Arn ?? "unknown"}`);
    }
    return identity.Arn;
  } finally {
    clearTimeout(timer);
  }
}

export async function storeEncryptedReceipt(
  orderId: string,
  payload: Uint8Array
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(orderId)) {
    throw new Error(`Invalid orderId format: ${orderId}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    // Matches IAM policy conditions: prefix "receipts/*" and SSE-KMS encryption
    await s3Client.send(
      new PutObjectCommand({
        Bucket: INVOICE_BUCKET,
        Key: `receipts/${orderId}.pdf`,
        Body: payload,
        ContentType: "application/pdf",
        ServerSideEncryption: "aws:kms",
        SSEKMSKeyId: KMS_KEY_ID,
      }),
      { abortSignal: controller.signal }
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchReceiptBytes(orderId: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: INVOICE_BUCKET,
        Key: `receipts/${orderId}.pdf`,
      }),
      { abortSignal: controller.signal }
    );
    if (!response.Body) {
      throw new Error(`Empty S3 body for orderId=${orderId}`);
    }
    return await response.Body.transformToByteArray();
  } finally {
    clearTimeout(timer);
  }
}
```

Startup e `verifyWorkloadIdentity()` call korle container boot howar 1 second er moddhei confirm hoy je service ta short-lived IAM role (`:assumed-role/`) diye cholche, kono accidental developer static IAM user key diye noy — ar `AbortController` hung network socket theke app ke bachay. S3 internals ar durability mechanics er jonno [Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3) dekhun.

## 5. System Designer's Trade-offs

Cloud architecture design e sobcheye boro recurring trade-off holo **Self-Hosted (IaaS)** vs **Managed Services (PaaS)** vs **Serverless Managed** — ar tar sathe Multi-AZ vs Multi-Region topology.

| Dimension | Self-Hosted on VMs (IaaS) | Managed Services (RDS, EKS, MSK) | Serverless Managed (Lambda, DynamoDB, SQS) |
|---|---|---|---|
| Operational Overhead | High (OS patching, HA failover, upgrades, backups) | Medium (config, scaling, schema, minor maintenance) | Very Low (code, IAM, event triggers, quotas) |
| Control & Tuning | Full (kernel sysctl, custom extensions, disk RAID) | Moderate (exposed parameter groups & flags) | Limited (runtime limits, fixed timeout/memory bands) |
| Scaling Speed | Minutes (VM boot + AMI provisioning) | Seconds to minutes (node/instance scale-up) | Milliseconds to seconds (auto-burst) |
| Predictable Steady Cost | Lowest raw compute cost at large scale | 20%–50% managed premium over raw VMs | High cost at sustained 24/7 high throughput |
| Bursty / Low-Traffic Cost | Poor (pay 24/7 for idle capacity) | Moderate (minimum instance always running) | Best (scale-to-zero, pay per invocation/GB) |
| Vendor Lock-in | Low (portable Terraform/Ansible + Linux) | Low-to-Medium (standard wire protocols: Postgres, Kafka) | High (proprietary APIs, triggers, DynamoDB data model) |
| Shared Responsibility | Customer owns OS up to App | Provider owns OS/Engine HA; customer owns config/data | Provider owns infrastructure/runtime; customer owns code/IAM |

Serverless cold starts ar event-driven scaling patterns er full deep dive [Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture) e ar container orchestration trade-offs [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts) e dekhun.

### When to Use Managed Services + Standard Multi-AZ Cloud VPC

- **Startup to mid-size engineering teams (< 100 engineers):** Undifferentiated heavy lifting (Postgres failover, Redis clustering, Kubernetes control plane upgrades) cloud provider ke outsource korle product velocity 2x–3x bare.
- **Compliance-heavy workloads (PCI-DSS, SOC 2, HIPAA):** Managed services pre-certified infrastructure, automated KMS encryption, ar built-in audit logging (CloudTrail) dey, ja audit cycle mash theke shoptaho te namiye ane.
- **99.9% to 99.99% availability targets:** Single-region Multi-AZ architecture 95% SaaS ar e-commerce workloads er SLA meet kore without multi-region consistency headaches.

### When NOT to Use (or When to Go Self-Hosted / Multi-Region)

- **Extreme scale cost crossover:** Apnar managed Kafka ba Elasticsearch bill jodi $80k+/month cross kore ar dedicated infra team thake, self-hosting on bare-metal/EC2 instances 40%–60% infra spend save korte pare.
- **Custom kernel / hardware requirements:** Specific Postgres C extensions not supported by RDS, ultra-low-latency DPDK networking, ba specialized on-prem GPU clusters er jonno IaaS/bare-metal lagbe.
- **Strict 99.995%+ availability or global sub-50ms write latency:** Ekhane single-region Multi-AZ enough noy — Active-Active Multi-Region topology design korte hobe (sacrificing strong global consistency or paying consensus latency).

### Pros

- Rapid provisioning via IaC (minutes instead of months of hardware procurement).
- Strong physical & logical blast-radius boundaries (Regions, AZs, VPCs, Accounts/OUs).
- Pay-as-you-go elasticity aligns infrastructure spend with actual user growth.
- Battle-tested managed primitives (S3 11 nines durability, Multi-AZ RDS failover in ~60 seconds).

### Cons

- Pricing opacity: data egress ($0.09/GB to internet), NAT Gateway processing ($0.045/GB), ar cross-AZ transfer ($0.02/GB round-trip) bill quietly blow up kore.
- Misconfiguration risk: ekta bhul S3 bucket policy ba `0.0.0.0/0` SG rule minutes er moddhe automated scanners detect kore exploit kore.
- Partial vendor lock-in: deep proprietary services (DynamoDB Streams, Step Functions, IAM condition nuances) cloud migration hard kore dey.

### Alternatives

- **Hybrid Cloud (On-Prem + Cloud Bursting):** Core predictable workloads own colocation rack e (lower steady-state cost, zero egress surprises) ar seasonal peak ba global edge cloud e (AWS Direct Connect / Cloud Interconnect diye connected).
- **Cloud-Agnostic Kubernetes Core + Managed Data:** Stateless compute Kubernetes e portable rakha ar stateful databases (RDS/Cloud SQL) managed use kora — lock-in ar ops toil er practical middle ground.
- **Multi-Account Isolation (Landing Zone):** Single mega-VPC r bodole AWS Organizations / GCP Folders diye separate `prod`, `staging`, `security-audit`, ar `shared-network` accounts chalano — blast radius ar billing isolation onek strong hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Single NAT Gateway Across Multiple AZs

- **Symptom:** AZ-A te outage hole AZ-B er healthy app pods gulo o Stripe, Auth0, ba external webhooks call korte giye timeout khay; normal dineo monthly bill e mysterious "DataTransfer-Regional-Bytes" spike dekha jay.
- **Root Cause:** Cost bachanor jonno sob private subnet route table ekta single NAT Gateway (AZ-A te placed) er dike point kora hoyeche. AZ-B theke outbound traffic age AZ-A te cross-AZ hop kore ($0.02/GB), ar AZ-A fail korle sob AZ er egress dead hoye jay.
- **Fix:** Production e **per-AZ NAT Gateway** deploy korun ar protita AZ er private route table ke tar local AZ er NAT Gateway te route korun. S3 ar DynamoDB er jonno free **Gateway VPC Endpoints** attach korun jate bulk traffic NAT touch e na kore.

### Pitfall 2: CIDR Block Exhaustion & Overlapping VPCs

- **Symptom:** Traffic spike e Kubernetes HPA notun pod schedule korte pare na (`InsufficientFreeAddressesInSubnet` error); ba M&A / microservice expansion er somoy `prod` ar `analytics` VPC peer kora jay na.
- **Root Cause:** Shuru te chhoto subnet (`/26` = 59 usable IPs) neya hoyechilo, ar duita VPC kei default `10.0.0.0/16` CIDR dewa hoyechilo.
- **Fix:** VPC te always `/16` CIDR allocate korun ar app/K8s subnets kompokkhe `/22` (1,019 usable IPs) ba `/21` (2,043 usable IPs) rakhun. Organization-wide IPAM (IP Address Management) sheet maintain korun jate kono duita VPC overlap na kore (`10.0.0.0/16`, `10.1.0.0/16`, `10.2.0.0/16`).

### Pitfall 3: Long-Lived Static IAM Access Keys in CI/CD or Containers

- **Symptom:** Security incident e ekta leaked GitHub secret ba Docker layer theke attacker 20 minute er moddhe prod S3 buckets download kore ar `p4d.24xlarge` GPU instances launch kore.
- **Root Cause:** Developers quick fix hishebe IAM User create kore `AdministratorAccess` static key `.env` ba GitHub Actions secret e rekhechilo, jar kono expiry ba rotation nei.
- **Fix:** Workloads er jonno static IAM keys completely ban korun. Compute e **IAM Roles (IMDSv2, ECS Task Role, EKS Pod Identity / IRSA)** ar CI/CD te **OIDC federation** (GitHub Actions -> `sts:AssumeRoleWithWebIdentity`) enforce korun, ar AWS Config / SCP diye root user + static key creation block korun.

### Pitfall 4: Unintended Cross-AZ Chatty Traffic Bill Shock

- **Symptom:** Microservices ar Redis/Kafka cluster Multi-AZ deploy korar por EC2 bill same ache, kintu monthly network bill $400 theke $6,500 e jump koreche.
- **Root Cause:** Default Kubernetes Service / load balancer round-robin protita internal RPC call 66% time (in a 3-AZ cluster) onno AZ te pathay — 100 MB/s internal traffic mane ~260 TB/month, jar 66% cross-AZ hole ~$3,400/month shudhu cross-AZ transfer fee.
- **Fix:** Topology-aware routing enable korun (Kubernetes **Topology Aware Hints** / Envoy locality-weighted load balancing, Kafka `client.rack` follower fetching, ALB cross-zone load balancing evaluate kora) jate normal operation e traffic local AZ er moddhei thake, shudhu local AZ unhealthy hole fail-over kore.

### Pitfall 5: Assuming "Managed Service" Means "Automatically Resilient & Secure"

- **Symptom:** Regional maintenance ba accidental `DROP TABLE` e 6 ghontar data loss hoy, ba RDS snapshot public access e expose hoy.
- **Root Cause:** Team bhebechilo RDS/S3 managed bole backup, encryption, Multi-AZ failover, ar deletion protection automatic. Default configurations onek somoy Single-AZ, `deletion_protection = false`, ba S3 Versioning disabled thake.
- **Fix:** Shared Responsibility checklist IaC module e bake korun: `multi_az = true`, `deletion_protection = true`, automated cross-region snapshot copy, KMS encryption enabled, S3 Block Public Access account-wide on, ar quarterly restore drill. Threat modeling er full workflow [Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) e dekhun.

### 1-Minute Cheat Sheet

- **Regions vs AZs:** Region = geographic isolation + data residency (40–150ms apart); AZ = isolated data center cluster inside a region (0.5–2ms apart, $0.01/GB each way cross-AZ transfer).
- **Three-Tier VPC Rule:** Public subnet = ALB & NAT only; Private App subnet = stateless compute (no public IP); Isolated Data subnet = databases & caches (no IGW, no NAT).
- **Subnet Math:** AWS reserves 5 IPs per subnet (`.0`, `.1`, `.2`, `.3`, broadcast); `/24` yields 251 usable IPs. Always reserve non-overlapping `/16` VPC CIDRs per environment.
- **NAT & Endpoints:** Run 1 NAT Gateway per AZ in production; attach free Gateway VPC Endpoints for S3 and DynamoDB to dodge the $0.045/GB NAT processing fee.
- **SG vs NACL:** Security Groups are **stateful** (attached to ENIs, allow-only, support SG-to-SG chaining); NACLs are **stateless** (attached to subnets, allow + explicit deny, require ephemeral return ports).
- **IAM Policy Evaluation:** `Explicit Deny` always wins -> check Org SCP & Permissions Boundary -> check Identity/Resource Allow -> otherwise `Implicit Deny`.
- **Zero Static Keys:** Never embed IAM access keys in code, images, or CI secrets — use short-lived STS credentials via Instance Profiles, IRSA/Pod Identity, and OIDC federation.
- **Shared Responsibility:** Provider secures **OF** the cloud (physical, hypervisor, managed OS); you always secure **IN** the cloud (data, IAM, encryption, SG rules, app code).
- **Managed vs Self-Hosted:** Measure TCO = Infra + Engineering Toil + Downtime Risk. Default to managed services until managed markup exceeds a dedicated platform team's cost or you hit hard customization limits.
- **Well-Architected 6 Pillars:** Operational Excellence, Security, Reliability, Performance Efficiency, Cost Optimization, and Sustainability — review every major design against all six before launch.
