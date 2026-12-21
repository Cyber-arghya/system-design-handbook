---
title: "Object & Blob Storage (S3)"
description: "Objects vs files vs blocks, erasure coding durability, S3 strong consistency, presigned URLs, multipart uploads, lifecycle tiers, and CDN media delivery."
---

# Object & Blob Storage (S3)

> Database e 10 MB er video ba user profile photo rakhle server, backup, ar bill — tin-tai crash kore. Object storage (Amazon S3, GCS, R2) kivabe exabyte scale e 11 nines durability diye cheap, fast, ar secure binary storage dey, shetai amra ei module e deep dive korbo.

**Prerequisites:** [Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics) · [The NoSQL Landscape & Choosing a Database](/track-06-nosql-specialized-stores/01-nosql-landscape) · [CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta EdTech platform ba e-commerce marketplace banacchen. Protidin user ra 50,000 product photo, PDF invoice, ar HD video lecture upload korche. Prothom dike ekjon junior engineer bhablo: "Cholen, binary file gulo PostgreSQL er `BYTEA` column e rakhi, othoba API server er local disk `/var/uploads/` e save kori."

Koyek mash er moddhei system e ki ki bhangbe dekhun:

- **Database bloat:** 500 GB image PostgreSQL e rakhle shared buffer pool binary data diye bhore jay, query cache eviction bere jay, ar daily backup 20 minute theke 6 ghontay chole jay. SSD database storage ($0.10–$0.25/GB/month) image rakhar jonno 5x–10x beshi dami.
- **Local disk traps:** API server 1 er disk e file save korle API server 2 shei file khuje pabe na. Auto-scaling e container terminate hole user er upload kora file chirotore hariye jabe.
- **Shared NFS bottleneck:** Network File System (NFS/EFS) mount korle millions of files e directory listing ar POSIX inode lock slow hoye jay — p99 latency 50ms theke 2 second e jump kore, ar single region e throughput limit hit kore.
- **Upload proxy overload:** User er 2 GB video jodi apnar Node.js API server diye pass hoye storage e jay, tahole matro 20 jon concurrent uploader-i apnar server er RAM ar network bandwidth choke kore debe.

Ei shob problem er solution holo **Object Storage** (ba Blob Storage) — jar industry standard holo **Amazon S3 (Simple Storage Service)**, ar tar API compatible ecosystem (Google Cloud Storage, Azure Blob Storage, Cloudflare R2, MinIO).

Ekta shohoj analogy dei: **Block storage** holo ekta khali notebook jekhane apni je kono page er je kono line kete change korte paren. **File storage** holo ekta filing cabinet jekhane drawer → folder → subfolder er hierarchy mene file rakhte hoy. Ar **Object storage** holo ekta bishal **valet parking garage**: apni gari (blob) ar tar details (metadata) valet er haate den, valet apnake ekta unique ticket (object key) dey. Gari ta garage er kon floor e, kon slot e ache sheta apnar janar dorkar nai — ticket dilei valet gari ene debe. Garage e 100 ta gari thakuk ba 100 billion gari, lookup speed same thake.

Real-world system e object storage prai protiti scale-out architecture er backbone: Netflix ar YouTube video segment rakhe object store e ([Design a Video Streaming Platform](/track-15-case-studies/05-video-streaming-platform)), Dropbox ar Google Drive user chunk rakhe ([Design Cloud File Storage](/track-15-case-studies/09-distributed-file-storage)), data lakehouse (Parquet, Apache Iceberg) petabyte analytics data rakhe ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)), ar PostgreSQL WAL archive theke shuru kore Docker image layer porjonto shob-i object storage e thake.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta production-grade media upload ar delivery architecture dekhay. Ekhane API server kokhono raw binary payload touch kore na — upload directly S3 te jay presigned URL diye, ar read serve hoy CDN edge theke.

```mermaid
flowchart LR
  CLIENT["Web / Mobile Client"]

  subgraph UPLOAD["Direct Upload Path (Control vs Data Plane)"]
    API["API Server (Auth + Sign)"]
    META[("PostgreSQL (File Metadata)")]
    RAW[("Private S3 Bucket (Raw Uploads)")]
    QUEUE["SQS Queue (S3 Event)"]
    WORKER["Media Worker (Scan / Transcode)"]
  end

  subgraph DELIVERY["CDN Media Delivery Path"]
    PROC[("Private S3 Bucket (Processed Media)")]
    CDN["CDN Edge (CloudFront + OAC)"]
  end

  CLIENT -- "1. Request upload URL" --> API
  API -- "2. Save pending record" --> META
  API -- "3. Return SigV4 Presigned URL" --> CLIENT
  CLIENT -- "4. Direct Multipart PUT" --> RAW
  RAW -- "5. ObjectCreated Event" --> QUEUE
  QUEUE -- "6. Consume job" --> WORKER
  WORKER -- "7. Read raw object" --> RAW
  WORKER -- "8. Write WebP / HLS" --> PROC
  WORKER -- "9. Mark status READY" --> META
  CLIENT -- "10. GET media via CDN" --> CDN
  CDN -- "11. Cache miss fetch (OAC)" --> PROC
```

**Diagram walkthrough:**

- **Control plane vs Data plane separation:** Client age API server ke bole, "Ami ekta 250 MB MP4 upload korte chai." API server JWT check kore, user er quota verify kore, PostgreSQL e ekta `PENDING` metadata row insert kore, ar locally ekta short-lived **Presigned URL** sign kore return kore.
- **Direct-to-S3 transfer:** Client tar 250 MB file API server ke bypass kore direct `Private S3 Bucket (Raw Uploads)` e multipart chunks hisebe upload kore. API server er memory ar network 0% use hoy binary transfer er jonno.
- **Event-driven post-processing:** Upload complete hole S3 automatically ekta `s3:ObjectCreated:CompleteMultipartUpload` event pathay **SQS Queue** te ([Message Queues: RabbitMQ & SQS](/track-08-async-messaging-streaming/02-message-queues-rabbitmq-sqs)). Background **Media Worker** file ta virus scan kore, thumbnail ba HLS video segment banay, processed bucket e write kore, ar PostgreSQL e record ta `READY` mark kore.
- **Private origin + CDN:** Duto S3 bucket-i 100% private (`Block Public Access` ON). End-user media view korle request age **CDN Edge** e jay. Cache hit hole edge thekei 15ms e serve hoy; cache miss hole CloudFront **Origin Access Control (OAC)** er cryptographically signed request diye private S3 theke object pull kore edge e cache kore ney.

## 3. Deep Dive & Working Mechanism

### 3.1 Objects vs Files vs Blocks

Storage system tinti fundamental paradigm e bhag kora hoy. Bhul layer choose korle performance ar bill duto-i kharap hoy:

1. **Block Storage (AWS EBS, NVMe SSD, SAN):**
   - Data fixed-size raw block e (typically 4 KB theke 64 KB) store hoy. Storage engine jane na kon file ba kon table ei block er bhitore ache — OS er filesystem (ext4, XFS) sheta manage kore.
   - **Strength:** Sub-millisecond latency (0.2ms–2ms), random in-place read/write, high IOPS (up to 64,000+ IOPS per EBS `io2` volume).
   - **Constraint:** Normally ekta single VM/AZ er sathe attached thake, capacity upfront provision korte hoy, ar cost beshi (~$0.08–$0.125/GB/month). Database storage engine ar OS boot disk er jonno ideal.

2. **File Storage (AWS EFS, NFSv4, SMB):**
   - Hierarchical directory tree (`/tenants/acme/reports/2025/q1.pdf`), POSIX permissions, file locking (`flock`), ar byte-range updates support kore.
   - **Strength:** Multiple EC2 instance ba Kubernetes pod eksathe same shared filesystem mount korte pare kono code change chharai.
   - **Constraint:** Deep directory tree ar millions of files e metadata server (inode lookup, directory lock) bottleneck hoye jay. Cost o high (~$0.30/GB/month for EFS Standard).

3. **Object Storage (Amazon S3, GCS, Azure Blob, Cloudflare R2):**
   - Flat namespace: ekta **Bucket** er bhitore **Object** thake. Protiti object e tin-ti jinish thake: **Key** (unique string identifier), **Value** (0 bytes theke 5 TB raw binary data), ar **Metadata** (system metadata like `Content-Type`, `ETag`, `Last-Modified`, plus custom `x-amz-meta-*` key-value pairs).
   - **Important illusion:** Key jodi `users/42/avatar.png` hoy, S3 console ota folder er moto dekhay thik-i, kintu bhitore kono real directory nai! Slash (`/`) shudhu ekta delimiter character. Tai apni `mv folder_a folder_b` korte parben na — million file thakle million ta `CopyObject` + `DeleteObject` call korte hobe.
   - **Immutability:** Object in-place edit kora jay na. Ekta 1 GB file er 10 byte change korte hole puro 1 GB object notun kore overwrite korte hoy.
   - **Access protocol:** Shob operation HTTP/HTTPS REST API (`PUT`, `GET`, `HEAD`, `DELETE`, `LIST`) diye chole. Latency block storage er cheye beshi (TTFB ~20ms–100ms for S3 Standard), kintu aggregate throughput practically unlimited (terabits per second across keys).

### 3.2 Durability Model & Erasure Coding (11 Nines Explained)

Amazon S3 Standard claim kore **99.999999999% (11 nines) annual durability**. Ei number tar mane ki? Jodi apni 10,000,000 (1 crore) object S3 te rakhen, tahole statistically **proti 10,000 bochore matro 1 ta object** haranor shombhabona thake.

Ekhane durability ar availability guliye felben na ([Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics)):
- **Durability (99.999999999%):** Data permanently noshto ba lost na howar guarantee.
- **Availability (99.99% for S3 Standard):** Request korle data takkhonik access korte parar guarantee (~52 minute downtime budget per year).

Naive bhabe durability barate gele manush **3x full replication** kore (protiti file 3 ta copy). Kintu 3x replication e **200% storage overhead** lage (1 PB data rakhte 3 PB raw disk kinte hoy), ar matro 2 ta simultaneous failure tolerate kora jay.

Modern object store (S3, GCS, Azure, MinIO) tar bodole **Reed-Solomon Erasure Coding** use kore:

1. **Chunking (`k` data shards):** Ekta incoming object ke `k` ta shoman data shard e bhag kora hoy (udaharonsworup, `k = 8` ba `k = 10`).
2. **Parity calculation (`m` parity shards):** Galois Field polynomial math use kore `m` ta mathematical parity shard calculate kora hoy (udaharonsworup, `m = 4`). Total shard = `k + m` (e.g., `RS(8, 4)` = 12 shards, storage overhead matro `12 / 8 = 1.5x`, ja 3x replication er ordhek!).
3. **Cross-AZ placement:** Ei `k + m` ta shard alada alada physical disk, rack, power supply, ar minimum **3 ta Availability Zone (AZ)** e chhoriye rakha hoy.
4. **Fault tolerance:** Je kono `m` ta shard hariye geleo (emonki ekta puro AZ fire ba flood e destroyed hoye geleo), baki je kono `k` ta shard diye original object 100% lossless bhabe reconstruct kora jay.
5. **Continuous integrity & self-healing:** Write korar shomoy end-to-end checksum (`CRC32C` ba `SHA-256`) verify hoy. Background scrubber daemon niyomito disk scan kore **bit rot** (silent hardware corruption) dhorle shathe shathe baki shard theke corrupted shard ta rebuild kore notun healthy drive e likhe fele.

```mermaid
flowchart LR
  OBJ["Incoming Object (80 MB)"] --> ENC["Reed-Solomon Encoder RS(8,4)"]
  ENC --> AZ1["AZ-1: Shards D1, D2, D3, P1"]
  ENC --> AZ2["AZ-2: Shards D4, D5, D6, P2"]
  ENC --> AZ3["AZ-3: Shards D7, D8, P3, P4"]
  AZ1 --> REC["Any 8 of 12 Shards Reconstruct 100% Data"]
  AZ2 --> REC
  AZ3 --> REC
```

> **Note on S3 Express One Zone:** S3 Express One Zone single-digit millisecond latency dey, ar intra-AZ erasure coding diye 11 nines disk-failure durability rakhe, kintu jehetu shob shard ekta single AZ e thake, puro AZ down ba destroyed hole data unavailable ba lost hote pare. Mission-critical system-of-record data r jonno always multi-AZ standard classes use korun.

### 3.3 S3 Consistency Model & Conditional Writes

System design interview te onek purono blog post pore candidate ra bolen "S3 eventual consistent for overwrites." **Eta 2020 er December theke ar shotti na!**

Aajker S3 er consistency guarantee gulo ekdom clear ([Consistency Models](/track-09-distributed-systems/03-consistency-models)):

- **Strong Read-After-Write Consistency (for ALL operations):** Notun object `PUT`, existing object overwrite `PUT`, ar `DELETE` — shob operation e 200 OK return korar shathe shathe je kono client `GET`, `HEAD`, ba `LIST` korle guaranteed latest version-i dekhbe. Kono stale read ba ghost deleted file ashar sujog nai, ar kono extra latency ba cost penalty o nai.
- **Strong LIST Consistency:** Object write ba delete korar 1 millisecond por `ListObjectsV2` call korleo updated list paben. Eta data lake ar Spark/EMR job er jonno game changer chilo (age S3Guard er moto DynamoDB metadata layer lagto).
- **Concurrent Overwrites (Last-Writer-Wins):** Jodi 2 ta client exact same millisecond e same key te blind `PUT` kore, tahole S3 er internal server timestamp onujayi je write ta pore commit hoyeche sheta win kore. Duto partial object kokhono mix (torn write) hobe na — object write always atomic.
- **Conditional Writes (Optimistic Concurrency Control — 2024+):**
  - `If-None-Match: *`: Shudhu tokhoni `PUT` ba `CompleteMultipartUpload` succeed korbe jodi oi key te kono object age theke na thake. Thakle S3 `412 Precondition Failed` return kore. Distributed deduplication, idempotent file ingestion, ar lock-free leader election e eta oshadharon kaaje lage.
  - `If-Match: "<etag>"`: Shudhu tokhoni overwrite korbe jodi current object er `ETag` apnar expected `ETag` er sathe match kore (Compare-And-Swap). Er fole Apache Iceberg ba Delta Lake er moto system ekhon external DynamoDB lock table chharai directly S3 te atomic metadata commit korte pare!
- **What remains eventually consistent:** Bucket-level configuration changes — jemon Bucket Policy update, CORS rule, Lifecycle rule, ba Cross-Region Replication (CRR) settings — propagate hote koyek second theke koyek minute lagte pare.

### 3.4 Request Rate Scaling & Partitioning Under the Hood

S3 bhitore ekta massive distributed key-value metadata index maintain kore, jekhane object key er lexicographical prefix onujayi partition split hoy:

- **Baseline rate per partitioned prefix:** Protiti partitioned prefix minimum **3,500 PUT/COPY/POST/DELETE** requests/sec ar **5,500 GET/HEAD** requests/sec handle korte pare.
- **Automatic horizontal scaling:** Kono prefix er traffic oi limit cross korle S3 background e prefix ta ke auto-split kore notun partition toiri kore. Kintu split hote koyek minute somoy lagte pare — oi warm-up window te sudden 50x spike asle S3 `503 Slow Down` return korte pare.
- **Prefix design best practice:** 2018 er age S3 te date-based prefix (`logs/2025/05/01/...`) hot partition toiri korto tai random hex hash age boshato. Ekhon normal workload e random hash dorkar nai, **tobe** jodi apnar workload instant 50,000+ RPS burst mare (jemon distributed ML checkpointing ba massive log ingestion), tahole multi-prefix spreading (`shard-00/` to `shard-ff/`) ekhono cold-partition `503 Slow Down` atkate help kore.
- **SSE-KMS rate limit trap:** Object jodi AWS KMS key diye encrypted thake ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)), tahole protiti `PUT`/`GET` KMS e `GenerateDataKey`/`Decrypt` call korte pare, jar default regional quota 5,500–30,000 RPS. **S3 Bucket Keys** enable korle S3 ekta short-lived bucket-level data key cache kore, ja KMS API call ar KMS bill duto-i **up to 99%** komiye dey.

### 3.5 Presigned URLs: Mechanics & Security

Presigned URL holo ekta standard S3 HTTP URL jar query string e AWS Signature Version 4 (**SigV4**) cryptographic signature attach kora thake.

Under the hood ki hoy:
1. Apnar backend server nijer IAM Role credentials (Access Key + Secret Key + Session Token) diye ekta **Canonical Request** string banay — jar bhitore HTTP method (`PUT` or `GET`), bucket, object key, expiration time (`X-Amz-Expires`), ar signed headers (`host`, `content-type`, `content-length`, `x-amz-checksum-sha256`) thake.
2. Backend locally **HMAC-SHA256** hashing kore signature calculate kore. **Kono network call S3 te korte hoy na** — signing time < 0.2ms!
3. Client ei URL e direct `PUT` korle S3 same credentials diye signature re-compute kore verify kore. Header ba body size 1 byte o tamper hole S3 `403 SignatureDoesNotMatch` diye reject kore.

**Critical security rules for Presigned URLs:**
- **Sign `Content-Length` and `Content-Type`:** Na hole attacker 1 MB avatar er URL niye 5 GB garbage upload kore apnar bill phatiye debe, ba `text/html` upload kore stored XSS attack chalabe. Browser form upload e size range enforce korte `Presigned POST` policy (`["content-length-range", 1024, 10485760]`) use korun.
- **Short TTL:** Upload URL 60–300 second, download URL 300–900 second er beshi rakhen na.
- **STS Credential Expiry Trap:** EC2 Instance Profile, ECS Task Role, ba Lambda Execution Role er temporary STS credentials normally 1–6 ghonta por rotate hoy. Apni jodi `ExpiresIn: 86400` (24 hours) diye presigned URL banan, kintu underlying STS token 45 minute por expire hoye jay, tahole **45 minute por-i presigned URL ta `403 ExpiredToken` diye fail korbe!** Max 7-day presigned URL shudhu long-lived IAM User key (not recommended) ba CloudFront Signed URL (RSA key pair) diye banano jay.

### 3.6 Multipart & Resumable Uploads

Single S3 `PUT` request er hard limit **5 GB**, ar AWS recommend kore **100 MB er upore** shob file multipart upload diye pathate.

**Hard limits to memorize:**
- Maximum object size: **5 TB**
- Maximum number of parts: **10,000** (Part numbers `1` through `10000`)
- Part size: **5 MB minimum** to **5 GB maximum** per part (shudhu last part 5 MB er kom hote pare)

```mermaid
sequenceDiagram
  participant C as Web Client
  participant API as Backend API
  participant S3 as Amazon S3

  C->>API: POST /uploads/init (filename, size, sha256)
  API->>S3: CreateMultipartUpload(Bucket, Key)
  S3-->>API: UploadId (abc-123)
  API-->>C: UploadId + Presigned URLs for Parts 1..N

  par Parallel Chunk Uploads (4-8 streams)
    C->>S3: PUT Part 1 (10 MB)
    S3-->>C: 200 OK + ETag-1
    C->>S3: PUT Part 2 (10 MB)
    S3-->>C: 200 OK + ETag-2
    C->>S3: PUT Part 3 (10 MB)
    S3-->>C: 503 / Network Timeout
  end

  C->>S3: Retry PUT Part 3 only (exponential backoff)
  S3-->>C: 200 OK + ETag-3

  C->>API: POST /uploads/complete (UploadId, Part ETags)
  API->>S3: CompleteMultipartUpload(UploadId, Parts 1..N)
  S3-->>API: 200 OK (Final Object ETag)
  API-->>C: Upload Confirmed
```

**Keno eta production e mandatory:**
1. **Parallel throughput:** Ekta single TCP stream 20 Mbps e upload hole, 6 ta parallel part upload 100+ Mbps saturates kore — upload time 5x kome jay.
2. **True resumability:** 4 GB video upload er 85% e Wi-Fi drop korle puro 4 GB abar pathate hoy na. Client `localStorage` ba backend DB te kon kon `(PartNumber, ETag)` complete hoyeche track rakhe (ba S3 er `ListParts` API call kore). Network phire ele shudhu missing part gulo upload kore.
3. **Stream unknown sizes:** Real-time video recording ba database dump (`pg_dump | aws s3 cp - s3://...`) e total file size age theke jana thake na; multipart upload memory te 10 MB buffer bhorlei ekta part flush kore dey.
4. **Atomic assembly:** `CompleteMultipartUpload` call korar ag porjonto kono reader partial object dekhte pay na. Assembly shesh hole ekdom atomically full object visible hoy.

**Hidden cost trap:** User browser tab close kore dile upload kora 80 ta part S3 te "incomplete multipart upload" hisebe pore thake. Egulo normal `LIST` e dekha jay na, kintu **S3 protiti incomplete part er jonno regular storage bill kate!** Tai bucket e `AbortIncompleteMultipartUpload` lifecycle rule (e.g., 7 days) set kora non-negotiable.

### 3.7 Storage Classes & Lifecycle Rules

Protiti object ke S3 Standard e rakha mane taka agun e porano ([Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)). Access frequency onujayi S3 storage classes (approximate US-East-1 2025 pricing):

| Storage Class | Storage Cost (per GB/mo) | Min Duration | Min Billable Size | Retrieval Speed | Availability SLA | Best Use Case |
|---|---|---|---|---|---|---|
| **S3 Standard** | ~$0.023 | None | None | Milliseconds | 99.99% (3+ AZ) | Active media, hot assets, frequent reads |
| **S3 Express One Zone** | ~$0.11 | None | None | Single-digit ms | 99.95% (1 AZ) | ML training data, interactive analytics scratch |
| **S3 Intelligent-Tiering** | Auto ($0.023 to $0.00099) | None (monitoring fee) | 128 KB (auto-tier) | ms (or hrs in archive) | 99.9% (3+ AZ) | Unpredictable access patterns, large objects |
| **S3 Standard-IA** | ~$0.0125 | 30 days | 128 KB | Milliseconds | 99.9% (3+ AZ) | Backups, older receipts, monthly access |
| **S3 One Zone-IA** | ~$0.010 | 30 days | 128 KB | Milliseconds | 99.5% (1 AZ) | Re-creatable thumbnails, secondary backups |
| **Glacier Instant Retrieval** | ~$0.004 | 90 days | 128 KB | Milliseconds | 99.9% (3+ AZ) | Medical images, news archives (quarterly read) |
| **Glacier Flexible Retrieval** | ~$0.0036 | 90 days | 40 KB metadata | 1 min to 12 hrs | 99.99% (3+ AZ) | Annual audits, disaster recovery snapshots |
| **Glacier Deep Archive** | ~$0.00099 | 180 days | 40 KB metadata | 12 to 48 hrs | 99.99% (3+ AZ) | 7–10 year legal/compliance retention ($1/TB/mo) |

**Lifecycle rule economics (do the math!):**
- **Early deletion penalty:** Standard-IA te ekta object rekhe 10 din por delete korle apnake baki 20 diner pro-rated charge dite hobe.
- **128 KB minimum trap:** Apnar jodi 50 million ta 10 KB JSON log file thake, segulo Standard-IA ba Glacier Instant e move korle bill komar bodole **bere jabe**! Karon protiti 10 KB object ke 128 KB hisebe charge kora hobe (12.8x inflation), plus transition request fee ($0.01–$0.02 per 1,000 objects). Solution: chhoto file gulo age Parquet ba `.tar.gz` batch e compact kore tarpor archive korun.
- **Versioning bloat:** Bucket versioning ON thakle `DELETE` call korle object actually delete hoy na — ekta **Delete Marker** boshe ar purono version ta `NoncurrentVersion` hoye storage khate thake. Always lifecycle rule e `NoncurrentVersionExpiration` (e.g., 30–90 days) ar `ExpiredObjectDeleteMarker` cleanup add korun.

### 3.8 Serving Media Through a CDN

Direct S3 URL (`https://my-bucket.s3.us-east-1.amazonaws.com/video.mp4`) theke end-user ke media serve kora 3 ta karone bad architecture:
1. **Latency:** Dhaka ba Singapore er user US-East-1 S3 theke fetch korle TCP + TLS handshake ar TTFB miliye 250ms–450ms waste hoy.
2. **Egress cost:** S3 theke direct internet egress ~$0.09/GB (100 TB monthly bandwidth = ~$9,000/month). CDN cache hit hole S3 origin egress $0 (CloudFront to S3 transfer in AWS is free!), ar Cloudflare R2 te egress completely $0.
3. **Security & Rate limits:** Public bucket accidentally listable ba scrapable hoye jay, ar viral video te single hot object S3 prefix throttle hit korte pare.

**Production CDN + S3 pattern** ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)):
- **Private Bucket + Origin Access Control (OAC):** S3 `Block Public Access` ON thakbe. Bucket policy shudhu apnar specific CloudFront distribution ARN ke `s3:GetObject` allow korbe (modern OAC SigV4 auth use kore, legacy OAI avoid korun).
- **Content-addressed immutable keys:** File update hole same key overwrite na kore content hash diye notun key banan (`media/u42/avatar-8f3a91c2.webp`). S3 object e `Cache-Control: public, max-age=31536000, immutable` set korun. Er fole CDN edge 1 bochor cache rakhbe — **kono cache invalidation API call lagbe na** ar hit ratio 98%+ thakbe.
- **Private / Paid media (Signed URL vs Signed Cookie):**
  - Single private file (PDF invoice, software download): **CloudFront Signed URL** use korun.
  - Adaptive bitrate video streaming (HLS `.m3u8` + 500 ta `.ts` segment): **CloudFront Signed Cookies** use korun. Ekta signed cookie diye `/courses/course-99/*` prefix er shob segment authorize kora jay, protiti chunk alada sign korte hoy na.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 TypeScript: Presigned Multipart Upload & Conditional Write Service

Nicher production-style TypeScript service ta AWS SDK v3 use kore:
1. Strict file size ar MIME type validation kore multipart upload initialize kore.
2. Short-lived presigned part URLs generate kore (`Content-Length` bound kore jate client size spoof korte na pare).
3. `CompleteMultipartUpload` e `If-None-Match: "*"` conditional header pass kore duplicate race condition atkay.
4. Error hole explicitly `AbortMultipartUpload` call kore orphan storage bill atkay.

```ts
// s3-upload-service.ts — Production presigned multipart upload & conditional write service
// Dependencies: @aws-sdk/client-s3, @aws-sdk/s3-request-presigner (Node.js 20+)

import {
  S3Client,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  PutObjectCommand,
  type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const MIN_PART_SIZE_BYTES = 5 * 1024 * 1024; // S3 hard minimum for non-final parts (5 MiB)
const DEFAULT_PART_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB balances parallelism and part count
const MAX_PARTS = 10_000; // S3 hard maximum part count
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB app-level limit
const PRESIGN_TTL_SECONDS = 300; // 5 minutes; always shorter than STS role rotation

const ALLOWED_MIME_TYPES = new Set([
  'video/mp4',
  'image/webp',
  'image/jpeg',
  'application/pdf',
]);

export interface InitUploadInput {
  readonly objectKey: string;
  readonly contentType: string;
  readonly fileSizeBytes: number;
}

export interface SignedPartUrl {
  readonly partNumber: number;
  readonly url: string;
  readonly expectedBytes: number;
}

export interface InitUploadResult {
  readonly uploadId: string;
  readonly objectKey: string;
  readonly partSizeBytes: number;
  readonly parts: readonly SignedPartUrl[];
}

export class S3MediaUploadService {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(bucket: string, region: string) {
    this.bucket = bucket;
    this.s3 = new S3Client({
      region,
      maxAttempts: 3, // Adaptive retry handles transient 503 Slow Down responses
    });
  }

  async initiateMultipartUpload(input: InitUploadInput): Promise<InitUploadResult> {
    if (!ALLOWED_MIME_TYPES.has(input.contentType)) {
      throw new Error(`Unsupported Content-Type: ${input.contentType}`);
    }
    if (input.fileSizeBytes <= 0 || input.fileSizeBytes > MAX_FILE_SIZE_BYTES) {
      throw new Error(`File size out of bounds: ${input.fileSizeBytes} bytes`);
    }

    const partSizeBytes = Math.max(
      MIN_PART_SIZE_BYTES,
      Math.max(DEFAULT_PART_SIZE_BYTES, Math.ceil(input.fileSizeBytes / MAX_PARTS)),
    );
    const totalParts = Math.ceil(input.fileSizeBytes / partSizeBytes);

    const createCmd = new CreateMultipartUploadCommand({
      Bucket: this.bucket,
      Key: input.objectKey,
      ContentType: input.contentType,
      // Immutable cache header works safely because objectKey includes a content/UUID hash
      CacheControl: 'public, max-age=31536000, immutable',
      ServerSideEncryption: 'aws:kms',
      BucketKeyEnabled: true, // Cuts KMS API calls and costs by up to 99%
    });

    const created = await this.s3.send(createCmd);
    if (!created.UploadId) {
      throw new Error('S3 CreateMultipartUpload returned empty UploadId');
    }

    const parts: SignedPartUrl[] = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      const remaining = input.fileSizeBytes - (partNumber - 1) * partSizeBytes;
      const expectedBytes = Math.min(partSizeBytes, remaining);

      const uploadPartCmd = new UploadPartCommand({
        Bucket: this.bucket,
        Key: input.objectKey,
        UploadId: created.UploadId,
        PartNumber: partNumber,
        // Binding ContentLength in the signature prevents oversized abuse per part
        ContentLength: expectedBytes,
      });

      const url = await getSignedUrl(this.s3, uploadPartCmd, {
        expiresIn: PRESIGN_TTL_SECONDS,
        signableHeaders: new Set(['content-length']),
      });

      parts.push({ partNumber, url, expectedBytes });
    }

    return {
      uploadId: created.UploadId,
      objectKey: input.objectKey,
      partSizeBytes,
      parts,
    };
  }

  async completeMultipartUpload(
    objectKey: string,
    uploadId: string,
    parts: readonly CompletedPart[],
  ): Promise<string> {
    if (parts.length === 0) {
      throw new Error('Cannot complete multipart upload with zero parts');
    }

    // S3 requires parts to be sorted strictly in ascending PartNumber order
    const sortedParts = [...parts].sort(
      (a, b) => (a.PartNumber ?? 0) - (b.PartNumber ?? 0),
    );

    try {
      const result = await this.s3.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: objectKey,
          UploadId: uploadId,
          MultipartUpload: { Parts: sortedParts },
          // Conditional write: fail with 412 if another writer already created this key
          IfNoneMatch: '*',
        }),
      );
      return result.ETag ?? '';
    } catch (error) {
      // Always clean up orphan parts if assembly fails permanently
      await this.abortUploadSafely(objectKey, uploadId);
      throw error;
    }
  }

  // Optimistic Concurrency Control (CAS) for updating a JSON manifest on S3 without a lock DB
  async updateManifestWithCas(
    objectKey: string,
    payload: Record<string, unknown>,
    expectedEtag: string,
  ): Promise<string> {
    const res = await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        Body: JSON.stringify(payload),
        ContentType: 'application/json',
        // Fails with 412 PreconditionFailed if object was modified since we read expectedEtag
        IfMatch: expectedEtag,
      }),
    );
    return res.ETag ?? '';
  }

  private async abortUploadSafely(objectKey: string, uploadId: string): Promise<void> {
    try {
      await this.s3.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: objectKey,
          UploadId: uploadId,
        }),
      );
    } catch (abortErr) {
      // Log for observability; bucket lifecycle rule acts as the final safety net
      console.error('Failed to abort multipart upload', { objectKey, uploadId, abortErr });
    }
  }
}
```

Ekhane duto subtle production detail lokkho korun:
- `signableHeaders: new Set(['content-length'])` pass kora hoyeche jate client jodi 10 MB er jaygay 500 MB body pathay, S3 directly `403 SignatureDoesNotMatch` diye reject kore.
- `CompleteMultipartUploadCommand` e `IfNoneMatch: '*'` ar `updateManifestWithCas` e `IfMatch: expectedEtag` use kora hoyeche — eta S3 er 2024+ native conditional write feature, jar fole duplicate overwrite ba lost update atkanor jonno alada DynamoDB lock table lagche na.

### 4.2 Terraform (HCL): Private S3 Bucket, Lifecycle Tiering & CloudFront OAC

Production e S3 bucket manually AWS Console e click kore banano dangerous (public leak ba lifecycle miss howar risk onek beshi). Nicher Terraform config ta complete security hardening, cost-saving lifecycle transitions, orphan multipart cleanup, ar CloudFront Origin Access Control (OAC) eksathe setup kore.

```hcl
# s3-media-cdn.tf — Hardened Private S3 + Lifecycle Rules + CloudFront OAC (Terraform AWS Provider v5+)

resource "aws_s3_bucket" "media" {
  bucket = "prod-edtech-media-assets-01"
}

# 1. Lock down public access completely — CDN accesses via OAC only
resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 2. Enforce bucket-owner ownership (disables legacy ACL headaches)
resource "aws_s3_bucket_ownership_controls" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# 3. Enable versioning to guard against accidental overwrite or deletion
resource "aws_s3_bucket_versioning" "media" {
  bucket = aws_s3_bucket.media.id
  versioning_configuration {
    status = "Enabled"
  }
}

# 4. Default encryption with KMS + S3 Bucket Key (saves up to 99% KMS cost)
resource "aws_s3_bucket_server_side_encryption_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    bucket_key_enabled = true
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = var.media_kms_key_arn # Customer-managed KMS key ARN
    }
  }
}

# 5. Lifecycle rules: stop orphan multipart leaks and auto-tier cold data
resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.media.id

  rule {
    id     = "abort-incomplete-multipart-and-cleanup-versions"
    status = "Enabled"
    filter {} # Applies to all objects in the bucket

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }

    noncurrent_version_expiration {
      noncurrent_days = 30 # Prevent versioned backups from growing infinitely
    }

    expiration {
      expired_object_delete_marker = true
    }
  }

  rule {
    id     = "tier-cold-archive-objects"
    status = "Enabled"

    filter {
      and {
        prefix                   = "archives/"
        object_size_greater_than = 131072 # Only tier objects > 128 KiB to avoid minimum-size billing trap
      }
    }

    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }

    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }

    transition {
      days          = 365
      storage_class = "DEEP_ARCHIVE"
    }
  }
}

# 6. CloudFront Origin Access Control (OAC) + least-privilege Bucket Policy
resource "aws_cloudfront_origin_access_control" "media_oac" {
  name                              = "prod-media-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_iam_policy_document" "allow_cloudfront_oac" {
  statement {
    sid       = "AllowCloudFrontServicePrincipalReadOnly"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.media.arn}/public/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      # Assumes aws_cloudfront_distribution.media_cdn attaches media_oac
      values   = [aws_cloudfront_distribution.media_cdn.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "media" {
  bucket = aws_s3_bucket.media.id
  policy = data.aws_iam_policy_document.allow_cloudfront_oac.json
}
```

Terraform config er duita crucial detail kheyal korun:
- `object_size_greater_than = 131072` (128 KiB) filter lagano hoyeche `tier-cold-archive-objects` rule e — er fole chhoto JSON/thumbnail file gulo Standard-IA ba Glacier e giye 128 KB minimum-size billing trap e porbe na.
- Bucket policy shudhu `/public/*` prefix e `s3:GetObject` allow kore ar `AWS:SourceArn` diye specific CloudFront distribution ke lock kore — onno kono AWS account er CloudFront distribution ei bucket read korte parbe na (Confused Deputy attack prevention).

## 5. System Designer's Trade-offs

Object storage shob storage problem er silver bullet na. Block, File, Object, ar Relational BLOB er moddhe exact trade-off niche compare kora holo:

| Dimension | Object Storage (S3 / R2 / GCS) | Block Storage (EBS / NVMe) | Network File Storage (EFS / NFS) | DB BLOB (`BYTEA` in Postgres) |
|---|---|---|---|---|
| **Data Model** | Flat bucket + key + blob + metadata | Fixed-size raw disk blocks | Hierarchical POSIX directories | Binary column inside relational row |
| **Typical Latency (TTFB)** | 20ms–100ms (Standard); < 5ms (Express) | 0.2ms–2ms | 1ms–10ms | 1ms–15ms (degrades as DB bloats) |
| **In-Place Partial Edit** | No (full object overwrite) | Yes (random block write) | Yes (POSIX byte-range write) | Yes (full TOAST rewrite internally) |
| **Max Scale** | Virtually unlimited (Exabytes) | TBs per volume (e.g., 64 TB EBS) | Petabytes (throughput/inode limits) | Practical limit: few TBs |
| **Durability Model** | 11 nines (cross-AZ erasure coding) | 3–5 nines (single-AZ replication) | 11 nines (regional multi-AZ) | Depends on WAL + snapshots |
| **Storage Cost (approx.)** | $0.001–$0.023 / GB / mo | $0.08–$0.125 / GB / mo | $0.30 / GB / mo (Standard) | $0.115+ / GB / mo (+ backup copies) |
| **Access Protocol** | HTTP/REST over internet or VPC | OS kernel block device (`/dev/nvme`) | POSIX mount (NFSv4 / SMB) | SQL connection pool |

### When to use Object Storage

- **User-generated media ar static assets:** Images, videos, audio, PDFs, firmware binaries, JS/CSS bundles.
- **Data lakes ar analytics:** Petabyte-scale Parquet, ORC, Iceberg, ba Delta Lake tables ([Columnar Storage & OLAP Warehouses](/track-06-nosql-specialized-stores/09-columnar-olap-warehouses)).
- **Backups, WAL archives, ar compliance logs:** Cheap multi-AZ durability + automated lifecycle archival to Glacier Deep Archive ([Backup, Recovery & Point-in-Time Restore](/track-05-database-internals-scaling/04-backup-recovery-pitr)).
- **Write-once, read-many (WORM) payloads:** Immutable artifacts jekhane in-place mutation dorkar nai.

### When NOT to use Object Storage

- **Transactional database storage engine:** Random 4 KB page updates ar sub-millisecond fsync er jonno block storage (EBS/NVMe) chara upay nai.
- **Frequent small in-place edits:** Protiti 100-byte append e puro 50 MB file overwrite kora insane overhead; use a database, WAL, or append-only log like Kafka.
- **Strict POSIX filesystem requirements:** Legacy enterprise apps jara `flock()`, symlinks, atomic `rename()` across directories, ar shared writable home directories expect kore — shekhane EFS/NFS lagbe.
- **Millions of tiny (< 4 KB) frequently queried records:** Per-request API cost ($0.005 per 1,000 PUTs) ar 50ms latency miliye key-value store (DynamoDB / Redis) onek better choice.

### Pros of Object Storage

- **Virtually infinite horizontal scale:** Disk full howa, volume resize kora, ba RAID rebuild korar kono operational chinta nai.
- **Unmatched cost-to-durability ratio:** 11 nines multi-AZ durability $0.023/GB/mo theke shuru kore $0.00099/GB/mo porjonto.
- **Decoupled compute and storage:** Compute node stateless thake; 10,000 Spark/ML worker parallel e same S3 bucket read korte pare.
- **Rich ecosystem:** Native event notifications, versioning, Object Lock (WORM ransomware protection), presigned URLs, ar seamless CDN integration.

### Cons / Risks

- **High internet egress fees (on AWS/GCP):** Storage sosta holeo AWS S3 theke direct internet download $0.09/GB — high-bandwidth media apps e egress bill storage bill er 10x–20x hoye jete pare.
- **No atomic directory rename or multi-object transactions:** Ekta folder rename korte million object copy + delete korte hoy.
- **Per-request pricing surprise:** Billion chhoto object write ba `LIST` korle storage bill $5 holeo API request bill $5,000 hoye jete pare.

### Alternatives

- **Cloudflare R2:** S3-compatible API with **$0 egress fees** — high-egress media, AI dataset distribution, ar multi-cloud workload er jonno massive cost saver.
- **Google Cloud Storage (GCS) / Azure Blob Storage:** Comparable durability ar tiering; GCS er strong global consistency ar Azure er native append blobs (for log files) specific ecosystem e bhalo fit kore.
- **MinIO / Ceph RGW (Self-hosted):** On-premise, air-gapped, ba Kubernetes bare-metal environment e S3-compatible object storage chalate hole industry standard.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Orphan incomplete multipart uploads silently inflating the bill.**
  *Symptom:* Dashboard dekhay bucket e total 2 TB visible object ache, kintu AWS monthly invoice e 18 TB S3 Standard storage charge esheche.
  *Root cause:* Mobile ar browser user ra upload er majhpoth e tab close kore ba network lose kore, ar backend `AbortMultipartUpload` call kore na. Incomplete parts normal `ListObjectsV2` e dekha jay na kintu full storage rate e bill hoy.
  *Fix:* Protiti bucket e Day 1 thekei `AbortIncompleteMultipartUpload` lifecycle rule (3–7 days) add korun, ar CloudWatch / S3 Storage Lens diye incomplete multipart bytes monitor korun.

- **Presigned URL failing prematurely with `403 ExpiredToken`.**
  *Symptom:* Backend 6-hour expiration (`expiresIn: 21600`) diye presigned URL generate korlo, kintu user ra 40 minute por-i `403 Forbidden (ExpiredToken)` error pacche.
  *Root cause:* ECS Task Role ba Lambda Execution Role er temporary STS credentials 1 ghonta por rotate hoy; presigned URL tar signer credential er lifetime exceed korte pare na.
  *Fix:* Upload URL er TTL 5–15 minute e rakhun. Jodi multi-hour download URL dorkar hoy, tahole S3 presigned URL er bodole **CloudFront Signed URL** (RSA key pair based, independent of STS) use korun.

- **Lifecycle tiering backfiring on millions of small files.**
  *Symptom:* Cost komanor jonno 100 million ta 8 KB webhook payload S3 Standard theke Glacier Instant Retrieval e move korar por monthly bill 4x bere gelo.
  *Root cause:* Standard-IA ar Glacier Instant er **128 KB minimum billable object size** ache (8 KB file ke 128 KB charge kore = 16x), plus transition API request fee ($0.02 per 1,000 requests = $2,000 just to move!).
  *Fix:* Lifecycle rule e `object_size_greater_than = 131072` (128 KiB) filter lagan. Chhoto file gulo batch job diye 64–256 MB Parquet ba compressed `.tar.gz` bundle e compact kore tarpor archive korun.

- **Proxying uploads through API servers instead of using presigned URLs.**
  *Symptom:* Marketing campaign e 500 user eksathe 100 MB video upload shuru korar sathe sathe API pod gulo OOMKilled hoye crash korche ar normal login/checkout API 504 timeout dicche.
  *Root cause:* API server binary payload buffer korche memory/tmp disk e, event loop ar network NIC saturate hoye geche.
  *Fix:* Control plane (auth, metadata, quota check, SigV4 signing) ar data plane (direct browser-to-S3 multipart upload) completely separate korun.

- **Unbounded versioned bucket & delete markers slowing `LIST` queries.**
  *Symptom:* Object count matro 50,000 holeo `ListObjectsV2` call 10 second nicche ar storage bill protimash e grow korche.
  *Root cause:* Bucket versioning ON kore daily overwrite/delete kora hocche, kintu noncurrent versions expire korar kono lifecycle rule nai — millions of old versions ar delete markers index pollute koreche.
  *Fix:* Lifecycle policy te explicit `NoncurrentVersionExpiration` (e.g., 30 days) ar `ExpiredObjectDeleteMarker: true` configure korun.

- **Publicly exposed S3 bucket or missing `Content-Type` / size enforcement.**
  *Symptom:* Competitor puro customer invoice archive download kore niye geche, ba attacker uploaded `.html` file serve kore domain e XSS chalayeche.
  *Root cause:* Bucket public rakha chilo, ba presigned URL e `Content-Type` ar `Content-Length` sign kora chilo na.
  *Fix:* Account-level `Block Public Access` ON korun, media serve korun CloudFront OAC diye, untrusted user uploads alada sandbox domain (`usercontent.example-cdn.com`) theke serve korun with `Content-Disposition: attachment` where appropriate, ar presigned URL/POST e strict MIME + size limits sign korun.

### 1-Minute Cheat Sheet

- **Objects vs Files vs Blocks:** Block = raw low-latency disk (DBs); File = shared POSIX hierarchy (EFS/NFS); Object = flat HTTP key-value blob store (infinite scale, immutable, cheap).
- **11 Nines Durability ≠ Availability:** Reed-Solomon erasure coding (`k` data + `m` parity shards across 3+ AZs) + bit-rot scrubbing 99.999999999% durability dey ~1.5x overhead e; availability SLA holo 99.99% (Standard).
- **S3 is Strongly Consistent (since Dec 2020):** All `PUT` (new + overwrite), `DELETE`, and `LIST` operations are strongly read-after-write consistent. Use `If-None-Match: *` and `If-Match: <etag>` for lock-free conditional writes (CAS).
- **Never proxy blobs through API servers:** Authenticate on API → return short-lived SigV4 **Presigned URL** (zero network call to sign) → client uploads directly to S3 → S3 Event → SQS → Worker processes asynchronously.
- **Multipart Upload rules:** Single `PUT` max 5 GB; use multipart above 100 MB (up to 5 TB, max 10,000 parts, 5 MB–5 GB per part). Enables parallel streams and per-part resumability.
- **Always abort orphan uploads:** Set an `AbortIncompleteMultipartUpload` lifecycle rule (3–7 days) on every bucket, or pay silently for invisible failed upload chunks.
- **Lifecycle & Tiering gotcha:** Watch out for **128 KB minimum billable size** and **30/90/180-day minimum storage durations** on IA/Glacier tiers — never transition millions of tiny files without compacting them first.
- **CDN + Private Origin:** Keep S3 100% private (`Block Public Access` ON), connect CloudFront via **OAC**, use content-hashed keys with `Cache-Control: public, max-age=31536000, immutable`, and use **Signed Cookies** for private HLS/DASH video streams.
- **Scale & Encryption limits:** Baseline 3,500 write / 5,500 read RPS per partitioned prefix; always enable **S3 Bucket Keys** with SSE-KMS to cut KMS API throttling and cost by up to 99%.
