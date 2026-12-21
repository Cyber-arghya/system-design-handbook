---
title: "Design a Video Streaming Platform (YouTube / Netflix)"
description: "End-to-end architecture for resumable uploads, distributed transcoding, HLS/DASH adaptive streaming, CDN caching, metadata DB, and view counting."
---

# Design a Video Streaming Platform (YouTube / Netflix)

> Ekta 2 GB raw video ke kivabe 50 million user-er kache zero buffering-e 4K theke 240p porjonto stream korben, ar kivabe millions of concurrent view counts track korben — ei module-e amra YouTube/Netflix-er moto video streaming platform-er full architecture design korbo.

**Prerequisites:** [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) · [CDN & Edge](/track-02-networking/08-cdn-and-edge) · [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive)

## 1. Core Intuition & Problem Statement

Video streaming platform-er core challenge holo **asymmetric read-to-write ratio** ar **massive byte volume**. Text ba image-er moto video ekbar upload korei directly serve kora jay na. Ekjon creator jokhon 1080p ba 4K resolution-e ekta `.mov` ba `.mp4` file upload kore, tokhon sheta mobile network-e cholbe na — file size onek boro ar codec browser-friendly na-o hote pare. Tai upload-er por video ke multiple resolution (240p, 360p, 720p, 1080p, 4K) ar multiple bitrate-e transcode kore choto choto 2–6 second-er segment-e vag korte hoy.

Etar pichoner simple analogy holo ekta **restaurant kitchen ar buffet counter**. Raw video holo boro ekta whole fish (raw ingredient), ja directly customer-er plate-e deya jay na. Kitchen (transcoding pipeline) shetake kete, ranna kore, choto choto portion-e (HLS/DASH segments) sajay. Tarpor waiter-ra (CDN edge servers) customer-er table-er kachei ready portion rekhe dey jate order korar sathe sathe serve kora jay, ar customer-er appetite (network bandwidth) onujayi portion size adjust hoy.

### Functional Requirements

- **Resumable Video Upload:** Creators large video files (up to 50 GB) upload korte parbe; network drop holeo jekhan theke sesh hoyeche shekhan theke resume korte parbe.
- **Distributed Transcoding:** Uploaded raw video automatically multiple codecs (H.264, H.265, AV1) ar resolutions-e convert hobe, plus thumbnail ar preview sprite sheet generate hobe.
- **Adaptive Bitrate Streaming (ABR):** Viewers-ra HLS (`.m3u8`) ba DASH (`.mpd`) use kore smooth playback pabe, jekhane network speed onujayi quality automatically switch hobe.
- **Video Metadata & Search:** Title, description, tags, duration, creator info save thakbe ar search/discovery-r jonno query kora jabe.
- **View Counting & Engagement:** Real-time-ish view count, likes, comments track hobe without slowing down video playback.

### Non-Functional Requirements

- **Availability over Consistency (AP):** Video playback ar metadata read-er jonno `99.99%` availability dorkar. View count ba newly uploaded video-r metadata 2–5 second eventual consistency hole kono somossa nei.
- **Low Playback Start Latency:** Time-to-First-Frame (TTFF) `< 500ms` (p95) ar rebuffering ratio `< 0.5%`.
- **Durability:** Uploaded raw ar transcoded video segments-er jonno `99.999999999%` (11 nines) durability via Object Storage.
- **Global Scale:** Multi-region CDN delivery jate user-er nearest edge POP theke video stream hoy.

### Out of Scope

- Live streaming (RTMP/WebRTC low-latency ingest) — ei design VOD (Video on Demand)-er upor focused.
- ML-based recommendation engine ar personalized home feed ranking (covered in [Design a News Feed](/track-15-case-studies/02-news-feed)).
- Ad insertion (SSAI/CSAI) ar copyright Content-ID audio fingerprinting.
- Billing, creator monetization, ar DRM key license server internals.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation)-er rules follow kore concrete numbers hisab kori (YouTube-scale mid-tier assumption):

- **DAU (Daily Active Users):** `100 million` viewers.
- **Watch Load:** Protita user average `5 videos/day` dekhe, average video length `6 minutes` (360 seconds).
  - Total views/day = `100M * 5 = 500 million views/day`.
  - Average View QPS = `500M / 86,400 ≈ 5,800 QPS` (Peak 3x = `~17,500 QPS`).
- **Upload Load:** `500,000 videos/day` upload hoy. Average raw video size = `500 MB` (6 min 1080p).
  - Upload QPS = `500,000 / 86,400 ≈ 5.8 uploads/sec` (Peak = `~18 uploads/sec`).
  - Daily Raw Storage = `500,000 * 500 MB = 250 TB/day`.
- **Transcoded Storage:** Protita video 5ta bitrate ladder-e (240p, 360p, 720p, 1080p, 4K) transcode hoy, ja raw size-er roughly `2.5x` total space ney.
  - Daily Transcoded Storage = `250 TB * 2.5 = 625 TB/day`.
  - Total Daily New Storage = `250 TB + 625 TB = 875 TB/day` (`~320 PB/year`).
- **Egress Bandwidth (Streaming):** Average streaming bitrate `3 Mbps` (720p/1080p mix).
  - Daily watch seconds = `500M * 360s = 1.8 * 10^11 seconds/day`.
  - Average Egress = `(1.8 * 10^11 * 3 Mbps) / 86,400s ≈ 6.25 Tbps`.
  - Peak Egress (3x) = `~18.75 Tbps` — etar `90%+` CDN edge serve korbe, origin-e ashbe matro `~1.8 Tbps`.
- **View Event Write QPS:** Playback shuru hole + protita 30s heartbeat-e ekta event gele:
  - Peak heartbeat events ≈ `500M * 12 / 86,400 * 3 ≈ 210,000 events/sec`.

## 2. Architecture & Visual Diagram

Nicher high-level architecture diagram-e dekha jacche kivabe **Control Plane** (API Gateway, Metadata Service, Upload Service), **Media Processing Plane** (Object Storage, Kafka, Transcoding DAG Workers), ar **Delivery & Analytics Plane** (CDN Edge, Origin Shield, View Counter Pipeline) eksathe kaj kore.

```mermaid
flowchart TB
    Creator["Creator Client"] -->|"1. Init & Chunk Upload"| APIGW["API Gateway"]
    Viewer["Viewer Player (HLS/DASH)"] -->|"2. Play & Manifest"| CDN["CDN Edge POPs"]
    Viewer -->|"3. Metadata & View Ping"| APIGW

    APIGW --> UploadSvc["Upload Service"]
    APIGW --> MetaSvc["Metadata Service"]
    APIGW --> ViewIngest["View Event Ingest"]

    UploadSvc -->|"Pre-signed URLs"| RawS3["Raw Object Storage (S3)"]
    RawS3 -->|"S3 Event"| Kafka["Kafka Event Bus"]

    Kafka --> TransOrchestrator["Transcoding Orchestrator"]
    TransOrchestrator --> Workers["FFmpeg Worker Pool (GPU/CPU)"]
    Workers -->|"Segments & Manifests"| ProcessedS3["Processed Storage (S3)"]

    CDN -->|"Cache Miss"| OriginShield["CDN Origin Shield"]
    OriginShield -->|"Fetch .m3u8 / .ts"| ProcessedS3

    MetaSvc --> RedisCache["Redis Cluster (Cache)"]
    MetaSvc --> MetaDB["PostgreSQL (Sharded)"]
    MetaSvc --> SearchIdx["Elasticsearch"]

    ViewIngest --> Kafka
    Kafka --> StreamAgg["Flink Stream Aggregator"]
    StreamAgg --> ViewRedis["Redis HyperLogLog & Counters"]
    StreamAgg -->|"Batch Flush"| MetaDB
```

### Primary Request Flow: Upload to Adaptive Playback

Ei `sequenceDiagram`-e amra ekta video upload theke transcoding sesh hoye viewer-er kache stream howa porjonto end-to-end flow dekhbo.

```mermaid
sequenceDiagram
    participant C as Creator
    participant API as Upload Service
    participant S3R as Raw S3 Bucket
    participant K as Kafka
    participant W as Transcode Workers
    participant S3P as Processed S3
    participant CDN as CDN Edge
    participant V as Viewer

    C->>API: POST /v1/videos/uploads (size, sha256)
    API-->>C: upload_id + pre-signed chunk URLs
    loop Every 10MB Chunk
        C->>S3R: PUT chunk_part_N (direct to S3)
        S3R-->>C: 200 OK (ETag)
    end
    C->>API: POST /v1/videos/uploads/{id}/complete (ETags)
    API->>S3R: CompleteMultipartUpload
    API->>K: Publish VideoUploadedEvent
    K->>W: Consume event and split GOP chunks
    par Parallel Transcode
        W->>S3P: Write 1080p, 720p, 360p segments
    end
    W->>S3P: Write master.m3u8 manifest
    W->>K: Publish VideoReadyEvent
    V->>CDN: GET /videos/{id}/master.m3u8
    CDN-->>V: 200 OK (master manifest)
    V->>CDN: GET /videos/{id}/1080p/seg_001.m4s
    CDN-->>V: 200 OK (Edge Cache Hit)
```

Diagram-ti dekhiye dey je heavy video bytes **kokhonoi** amader application server (API Gateway / Upload Service) diye pass hoy na. Creator directly S3-te chunk upload kore pre-signed URL diye, ar Viewer directly CDN Edge theke `.m3u8` ar `.m4s` segment pull kore. Application servers sudhu lightweight JSON control metadata handle kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Resumable Chunked Upload

Ekjon creator jokhon 10 GB-er ekta video upload kore, tokhon single HTTP `POST` request use korle 45 minutes por network drop hole puro 10 GB abar upload korte hobe. Ei jonno amra **Pre-signed Multipart Upload** (ba `tus` protocol) use kori:

1. **Upload Initiation:** Client `POST /v1/videos/uploads` call kore file size, MIME type, ar SHA-256 hash pathay. Server PostgreSQL-e ekta `DRAFT` video record create kore, S3 Multipart Upload ID generate kore, ar client-ke chunk size (e.g., `10 MB` per part) bole dey.
2. **Direct-to-S3 Chunking:** Client file-ke `10 MB` chunks-e vange ar Upload Service theke batch-e pre-signed S3 PUT URLs ney. Client parallel-e (e.g., 4 concurrent connections) directly S3-te chunks upload kore. Protita chunk success hole S3 ekta `ETag` (MD5 hash) return kore.
3. **Resuming After Failure:** Network disconnect hole client local storage-e (IndexedDB ba disk) kon `part_number` porjonto `ETag` peyeche ta save rakhe. Reconnect howar por client `GET /v1/videos/uploads/{id}/parts` call kore S3-er uploaded parts list check kore ar sudhu baki chunks upload kore.
4. **Completion & Idempotency:** Sob parts sesh hole client `complete` endpoint-e `part_number + ETag` list pathay. Server idempotency key check kore S3-er `CompleteMultipartUpload` call kore, jeta server-side-e sob chunks merge kore single raw object banay.

### 3.2 Distributed Transcoding Pipeline (DAG)

Single machine-e ekta 1-hour 4K video transcode korte 2–3 ghonta lagte pare. Production-e eta slow. Amra **Chunk-based Parallel DAG (Directed Acyclic Graph) Transcoding** use kori:

1. **GOP-Aligned Splitting:** Raw video S3-te ashar sathe sathe Orchestrator ekta lightweight **Probe Worker** chalay (`ffprobe`) video-r duration, resolution, audio tracks, ar Keyframe (IDR frame / GOP — Group of Pictures) positions ber korte. Tarpor video-ke exact keyframe boundaries-e 10–30 second-er choto choto raw chunks-e split kora hoy. Keyframe boundary chara split korle segment join korar somoy audio-video sync nosto hoy ar visual glitch dekha dey.
2. **Parallel Worker Fan-Out:** Protita split chunk-er jonno ekta Kafka message dispatch hoy. GPU/CPU-based FFmpeg workers (Kubernetes-e autoscaled via KEDA queue depth) parallel-e kaj kore:
   - **Video Ladder:** H.264 (universal compatibility), H.265/HEVC, ar AV1 (30–40% bitrate savings at scale) diye 240p, 360p, 480p, 720p, 1080p, ar 4K renditions banay.
   - **Audio Separation:** Audio track-ke alada kore AAC/Opus format-e encode kora hoy (128kbps, 256kbps), jate multi-language audio tracks easily swap kora jay.
   - **Thumbnails & Scrubbing Sprites:** Protita 5 second-e ekta small JPEG frame extract kore ekta single sprite sheet image + WebVTT file banano hoy, jate timeline-e mouse hover korle instant preview dekha jay.
3. **Segment Packaging (fMP4 / CMAF):** Output segments-ke **CMAF (Common Media Application Format)** fragmented MP4 (`.m4s`) hisabe save kora hoy. Etar boro subidha holo eki `.m4s` segment files **HLS** (`.m3u8`) ar **DASH** (`.mpd`) duita manifest-ei reuse kora jay — storage cost straight 50% kome jay!

### 3.3 Adaptive Bitrate Streaming (HLS / DASH)

Viewer jokhon play button click kore, player prothome `master.m3u8` (HLS) ba `manifest.mpd` (DASH) download kore. Ei master playlist-e kon kon resolution, codec, ar bandwidth available ache tar list thake (e.g., 1080p @ 5 Mbps, 720p @ 2.5 Mbps, 360p @ 800 Kbps).

1. **Initial Segment Fetch:** Player conservative estimate niye usually mid-tier (e.g., 480p/720p) segment `seg_001.m4s` request kore jate TTFF fast hoy.
2. **Buffer-Based + Throughput-Based ABR:** Protita 4-second segment download korte koto time laglo ar player-er local buffer-e koto second-er video jama ache (e.g., `buffer < 10s` vs `buffer > 25s`), sheta measure kore ABR algorithm next segment-er quality decide kore.
3. **Seamless Switching:** Protita rendition-er segments exact same timestamp-e keyframe (IDR) diye shuru hoy (GOP alignment). Tai player `seg_004.m4s` 1080p theke `seg_005.m4s` 360p-te switch korleo kono flicker ba audio pop hoy na.

### 3.4 CDN Strategy & Origin Shielding

Video delivery-te `90%+` cost ar latency depend kore CDN caching-er upor ([CDN & Edge](/track-02-networking/08-cdn-and-edge)).

- **Power-Law Distribution (Zipf's Law):** Platform-er total traffic-er `80%` ashe top `5%` viral/trending videos theke. Ei hot segments CDN Edge POPs-er NVMe SSD/RAM-e thake (`Cache-Control: public, max-age=31536000, immutable`), karon ekbar transcoded `.m4s` segment create hole sheta kokhono change hoy na.
- **Origin Shield (Mid-Tier Cache):** Long-tail videos (purono ba kom view howa video) Edge POP-e cache miss korle, 200ta edge POP directly S3-te hit korle S3 egress cost ar request load bere jabe. Tai Edge POPs prothome regional **Origin Shield** (high-capacity cache tier) check kore; shield-e miss hole tobei S3-te jay.
- **Prefetching:** User jokhon `seg_005.m4s` request kore, CDN edge server proactively S3/Origin Shield theke `seg_006.m4s` fetch kore rakhte pare (predictive prefetching), ja next segment-er latency near-zero kore dey.
- **Access Control:** Private/unlisted ba paid videos-er jonno CDN-level **Signed Cookies** (not signed URLs per segment) use kora hoy, jate protita `.m4s` segment-er URL static thake ar cache hit ratio nosto na hoy.

### 3.5 Metadata Database & Search

Video metadata (title, channel, privacy status, duration, manifest URL, counts) relational structure follow kore, tai **PostgreSQL** ekhane ideal choice.

- **Sharding Strategy:** Single Postgres instance 100M+ videos ar read/write load handle korte parbe na. Amra `video_id` (Snowflake ID ba UUIDv7 — see [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation)) diye range/hash sharding kori ([Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding)). Channel page-e "all videos of channel X" query fast korte `channel_id` secondary index ba dedicated `channel_videos` mapping table rakha hoy.
- **Read Scaling:** Video watch page-e metadata read-heavy (1000:1 read-to-write). Protita shard-er jonno multiple Read Replicas + **Redis Cluster** cache-aside pattern use kora hoy. Hot video metadata Redis-e 5 minute TTL diye cache thake, ar cache stampede thekate singleflight/probabilistic early expiration use hoy.
- **Full-Text Search:** Title, tags, ar auto-generated transcript search-er jonno PostgreSQL `LIKE` query scale kore na. Transcoding/metadata update event Kafka theke **Elasticsearch** indexer-e jay, ja inverted index maintain kore.

### 3.6 High-Throughput View Counting & Deduplication

Protita view-te directly PostgreSQL-e `UPDATE videos SET view_count = view_count + 1` chalale row-level lock contention-e database crash korbe (especially viral video-te 50,000 concurrent views/sec hole).

Amra **Async Stream Aggregation + Batch Flush** pipeline use kori:

1. **Client Heartbeat:** Player video `30 seconds` (ba 20% duration) play korar por `/v1/events/view` endpoint-e ekta event pathay (`video_id`, `session_id`, `user_id/ip_hash`, `timestamp`).
2. **Ingestion & Kafka:** View Ingest Service statelessly event validate kore `video-view-events` Kafka topic-e (`partition key = video_id`) produce kore.
3. **Deduplication & Aggregation (Flink / Stream Processor):**
   - Bot ba refresh-spam thekate Flink 1-hour sliding window-te `(video_id, user_id_or_ip_hash)` pair deduplicate kore (approximate deduplication-er jonno **HyperLogLog** ba **Bloom Filter** use kora jay — see [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures)).
   - Valid views-gulo 10-second tumbling window-te `video_id` onujayi sum kore.
4. **Two-Stage Persistence:**
   - **Real-time Display:** Aggregated delta Redis-e `HINCRBY` kore update hoy jate viewer updated count dekhte pay.
   - **Durable Storage:** Protita 30–60 seconds-e batched delta PostgreSQL-e bulk `UPDATE` hoy, ja DB write QPS-ke `200,000/sec` theke matro `~500 batch updates/sec`-e namiye ane.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 PostgreSQL Schema for Video Metadata & Multipart Uploads

Nicher SQL schema-te `videos`, `video_renditions`, ar `upload_sessions` tables define kora hoyeche. Ekhane `video_id` UUIDv7/Snowflake style `BIGINT` hisabe rakha hoyeche jate sharding ar B-tree index locality bhalo thake.

```sql
-- Core video metadata table (sharded by video_id in production)
CREATE TABLE videos (
    video_id        BIGINT PRIMARY KEY,
    channel_id      BIGINT NOT NULL,
    title           VARCHAR(200) NOT NULL,
    description     TEXT,
    status          VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT', 'UPLOADING', 'PROCESSING', 'READY', 'FAILED', 'DELETED')),
    visibility      VARCHAR(15) NOT NULL DEFAULT 'PRIVATE'
                    CHECK (visibility IN ('PUBLIC', 'UNLISTED', 'PRIVATE')),
    duration_sec    INTEGER DEFAULT 0,
    manifest_url    TEXT,
    thumbnail_url   TEXT,
    view_count      BIGINT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for channel studio listing sorted by newest first
CREATE INDEX idx_videos_channel_created ON videos (channel_id, created_at DESC);

-- Tracks individual transcoded ABR renditions for each video
CREATE TABLE video_renditions (
    rendition_id    BIGINT PRIMARY KEY,
    video_id        BIGINT NOT NULL REFERENCES videos(video_id) ON DELETE CASCADE,
    codec           VARCHAR(16) NOT NULL, -- e.g. 'h264', 'av1'
    resolution      VARCHAR(10) NOT NULL, -- e.g. '1080p', '720p', '360p'
    bitrate_kbps    INTEGER NOT NULL,
    segment_prefix  TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (video_id, codec, resolution)
);

-- Tracks resumable S3 multipart upload state
CREATE TABLE upload_sessions (
    upload_id       UUID PRIMARY KEY,
    video_id        BIGINT NOT NULL REFERENCES videos(video_id),
    s3_upload_id    TEXT NOT NULL,
    raw_s3_key      TEXT NOT NULL,
    total_size_bytes BIGINT NOT NULL,
    chunk_size_bytes INTEGER NOT NULL DEFAULT 10485760, -- 10 MB
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

Ei schema-te `videos.status` state machine enforce kore (`DRAFT` -> `UPLOADING` -> `PROCESSING` -> `READY`), ar `upload_sessions` table client disconnect holeo S3 multipart session track rakhe jate resume kora jay.

### 4.2 Resumable Upload Initiation & Completion API (TypeScript)

Ei Node.js/TypeScript service-ta S3 Multipart Upload initiate kore, pre-signed chunk URLs generate kore, ar completion-e idempotent bhabe Kafka event publish kore.

```ts
import { S3Client, CreateMultipartUploadCommand, CompleteMultipartUploadCommand, UploadPartCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Kafka } from "kafkajs";
import crypto from "node:crypto";

const CHUNK_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB per chunk
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024 * 1024; // 50 GB limit
const PRESIGNED_URL_TTL_SEC = 3600; // 1 hour

const s3 = new S3Client({ region: process.env.AWS_REGION ?? "us-east-1" });
const kafka = new Kafka({ clientId: "upload-service", brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"] });
const producer = kafka.producer();

interface InitUploadRequest {
  channelId: string;
  title: string;
  fileSizeBytes: number;
  mimeType: string;
}

interface CompletedPart {
  partNumber: number;
  etag: string;
}

export async function initiateResumableUpload(req: InitUploadRequest) {
  if (req.fileSizeBytes <= 0 || req.fileSizeBytes > MAX_VIDEO_SIZE_BYTES) {
    throw new Error(`Invalid file size: ${req.fileSizeBytes}. Must be between 1B and 50GB.`);
  }

  const uploadId = crypto.randomUUID();
  const videoId = generateSnowflakeId(); // Deterministic time-ordered 64-bit ID
  const rawS3Key = `raw/${req.channelId}/${videoId}/source.mp4`;

  // 1. Create S3 Multipart Upload session
  const createCmd = new CreateMultipartUploadCommand({
    Bucket: process.env.RAW_VIDEO_BUCKET,
    Key: rawS3Key,
    ContentType: req.mimeType,
  });
  const s3Res = await s3.send(createCmd);
  if (!s3Res.UploadId) throw new Error("Failed to initialize S3 multipart upload");

  const totalParts = Math.ceil(req.fileSizeBytes / CHUNK_SIZE_BYTES);

  // 2. Pre-sign first batch of part URLs (avoiding huge payloads for 5000+ parts)
  const initialBatchCount = Math.min(totalParts, 20);
  const presignedUrls = await Promise.all(
    Array.from({ length: initialBatchCount }, async (_, idx) => {
      const partNumber = idx + 1;
      const url = await getSignedUrl(
        s3,
        new UploadPartCommand({
          Bucket: process.env.RAW_VIDEO_BUCKET,
          Key: rawS3Key,
          UploadId: s3Res.UploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: PRESIGNED_URL_TTL_SEC }
      );
      return { partNumber, url };
    })
  );

  // Persist videoId, uploadId, and s3Res.UploadId to PostgreSQL (omitted for brevity)
  return { uploadId, videoId, chunkSizeBytes: CHUNK_SIZE_BYTES, totalParts, presignedUrls };
}

export async function completeResumableUpload(
  videoId: string,
  rawS3Key: string,
  s3UploadId: string,
  parts: CompletedPart[]
) {
  // Sort parts by partNumber as required by S3 CompleteMultipartUpload
  const sortedParts = [...parts]
    .sort((a, b) => a.partNumber - b.partNumber)
    .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));

  await s3.send(
    new CompleteMultipartUploadCommand({
      Bucket: process.env.RAW_VIDEO_BUCKET,
      Key: rawS3Key,
      UploadId: s3UploadId,
      MultipartUpload: { Parts: sortedParts },
    })
  );

  // Publish event to trigger distributed transcoding pipeline
  await producer.connect();
  await producer.send({
    topic: "video-uploaded",
    messages: [
      {
        key: videoId,
        value: JSON.stringify({ videoId, rawS3Key, uploadedAt: new Date().toISOString() }),
      },
    ],
  });

  return { videoId, status: "PROCESSING" };
}

function generateSnowflakeId(): string {
  return BigInt.asUintN(63, BigInt(Date.now()) << 22n | BigInt(crypto.randomInt(0, 4194304))).toString();
}
```

Ekhane lokkho korun, client-ke eksathe 5000ta pre-signed URL na diye prothome 20tar batch deya hocche (pagination-er moto baki URLs `/parts/urls` endpoint theke neya jabe), ar upload complete howar sathe sathe `video-uploaded` Kafka event trigger hocche.

### 4.3 Buffered View Counter Aggregator (Go)

Production-e view counting-er jonno protita request-e DB hit na kore Go worker-e in-memory batching + Redis HyperLogLog deduplication + periodic Postgres batch flush kora hoy:

```go
package viewcounter

import (
	"context"
	"fmt"
	"sync"
	"time"
)

const (
	FlushInterval    = 10 * time.Second
	MaxBatchVideos   = 5000
	DedupeWindowTTL  = 1 * time.Hour
)

type ViewEvent struct {
	VideoID   int64
	ViewerKey string // hashed userID or IP+UserAgent
}

type Store interface {
	AddUniqueView(ctx context.Context, videoID int64, viewerKey string, ttl time.Duration) (bool, error)
	BatchIncrementViews(ctx context.Context, deltas map[int64]int64) error
}

type ViewAggregator struct {
	mu      sync.Mutex
	counts  map[int64]int64
	store   Store
	flushCh chan struct{}
}

func NewViewAggregator(store Store) *ViewAggregator {
	return &ViewAggregator{
		counts:  make(map[int64]int64),
		store:   store,
		flushCh: make(chan struct{}, 1),
	}
}

// RecordView deduplicates via Redis/HLL and buffers valid views in memory.
func (a *ViewAggregator) RecordView(ctx context.Context, ev ViewEvent) error {
	isNew, err := a.store.AddUniqueView(ctx, ev.VideoID, ev.ViewerKey, DedupeWindowTTL)
	if err != nil {
		return fmt.Errorf("dedupe check failed for video %d: %w", ev.VideoID, err)
	}
	if !isNew {
		return nil // Duplicate view within deduplication window
	}

	a.mu.Lock()
	a.counts[ev.VideoID]++
	shouldFlush := len(a.counts) >= MaxBatchVideos
	a.mu.Unlock()

	if shouldFlush {
		select {
		case a.flushCh <- struct{}{}:
		default:
		}
	}
	return nil
}

// RunFlusher periodically flushes buffered view deltas to PostgreSQL and Redis.
func (a *ViewAggregator) RunFlusher(ctx context.Context) {
	ticker := time.NewTicker(FlushInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			_ = a.flush(context.Background())
			return
		case <-ticker.C:
			_ = a.flush(ctx)
		case <-a.flushCh:
			_ = a.flush(ctx)
		}
	}
}

func (a *ViewAggregator) flush(ctx context.Context) error {
	a.mu.Lock()
	if len(a.counts) == 0 {
		a.mu.Unlock()
		return nil
	}
	batch := a.counts
	a.counts = make(map[int64]int64)
	a.mu.Unlock()

	if err := a.store.BatchIncrementViews(ctx, batch); err != nil {
		// Re-merge failed batch back into counts so views are not lost
		a.mu.Lock()
		for vid, delta := range batch {
			a.counts[vid] += delta
		}
		a.mu.Unlock()
		return fmt.Errorf("batch flush failed: %w", err)
	}
	return nil
}
```

Ei Go aggregator-ta lock contention komay karon `a.counts` swap kore lock release kore dey, tarpor network I/O (`BatchIncrementViews`) lock-er baire chalay. Batch fail hole counts abar merge kore ney jate view loss na hoy.

## 5. System Designer's Trade-offs

Video streaming platform design korar somoy storage cost, compute cost, playback latency, ar compatibility-er moddhe boro trade-offs thake.

| Decision Area | Chosen Approach | Alternative | Pros of Chosen | Cons of Chosen |
|---|---|---|---|---|
| **Streaming Protocol** | HLS + DASH (CMAF `.m4s` segments) | Progressive MP4 download | Adaptive bitrate, fast seek, zero wasted bandwidth | Higher complexity (manifest + segmenter), more small files |
| **Transcoding Timing** | Eager (all renditions on upload) | Lazy / On-demand transcoding | Zero first-viewer latency, predictable playback | Wastes CPU/storage on videos with zero views |
| **Video Codec** | H.264 baseline + AV1 for top 10% hot videos | AV1 only for all videos | Universal device support + bandwidth savings on viral videos | Higher storage footprint for keeping dual codecs |
| **View Counting** | Kafka + Flink + Batched DB flush | Direct `UPDATE` in PostgreSQL | Handles 200k+ QPS without row lock contention | Eventual consistency (10–60s delay in count) |
| **Upload Architecture** | Direct-to-S3 Pre-signed Multipart | Proxy chunks through API server | Zero app-server bandwidth bottleneck, auto-scales | Harder to run real-time virus/content scan inline |

### When to use
- **CMAF (HLS + DASH):** Jokhon Web, iOS, Android, ar Smart TV sob platform-e single storage footprint diye stream korte chan.
- **Hybrid Transcoding (Eager 360p/720p + Lazy 4K/AV1):** Jokhon platform-e millions of user-generated videos upload hoy kintu `80%` video-te 100-er kom view ashe.

### When NOT to use
- **Full Eager 4K + AV1 Transcoding:** Choto startup ba internal enterprise video portal-e protita video-r jonno 4K AV1 encode korle GPU bill skyrocket korbe without ROI.
- **Direct-to-S3 Upload without Validation:** Strict compliance/DLP environment-e jekhane upload howar agei payload inspect kora mandatory, shekhane proxy upload ba inline edge scanning lagbe.

### Pros
- Pre-signed upload ar CDN delivery app servers-ke media bytes theke completely decouple kore.
- Chunk-level DAG transcoding 1-hour video-ke minutes-e ready kore dey.

### Cons
- Small segment files (`2–4s` per rendition) S3-te billions of objects create kore, ja S3 LIST operations ar metadata management complex kore.
- Multi-tier caching (Client -> CDN Edge -> Origin Shield -> S3) debugging kora hard jokhon stale manifest issue hoy.

### Alternatives
- **Managed Media Services (AWS MediaConvert, Cloudflare Stream, Mux):** Startup stage-e nijer FFmpeg cluster ar CDN Origin Shield na baniye managed pipeline use kora onek faster time-to-market dey, although scale-e per-minute transcoding cost beshi pore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls

1. **Keyframes Misaligned Across Bitrate Renditions**
   - **Symptom:** ABR quality 720p theke 1080p-te switch korle video 1–2 second freeze hoy, black frame ashe, ba audio desync hoy.
   - **Root Cause:** FFmpeg worker protita rendition alada GOP size (e.g., variable keyframe interval) diye encode koreche, tai `seg_005.m4s` 720p ar 1080p-r exact timestamp match kore na.
   - **Fix:** Sob rendition-e fixed GOP size enforce korun (e.g., `-g 48 -keyint_min 48 -sc_threshold 0` for 24fps, mane exact every 2 seconds-e IDR keyframe).

2. **Manifest Caching Causing Stuck Player or 404s**
   - **Symptom:** Video replace ba live-to-VOD convert korar por-o user purono segment URL fetch kore `404 Not Found` pay.
   - **Root Cause:** CDN `.m3u8` / `.mpd` manifest file-e `.m4s` segment-er moto `max-age=31536000` (1 year) cache header set koreche.
   - **Fix:** Immutable `.m4s` media segments-e long TTL (`max-age=31536000, immutable`) din, kintu dynamic/mutable `.m3u8` manifests-e short TTL (`max-age=5` ba versioned URL path `/v2/master.m3u8`) use korun.

3. **Transcoding Queue Starvation from Long 4K Uploads**
   - **Symptom:** Ekjon creator 4-hour 4K video upload korle baki sobar 2-minute short videos 30 minute dhore `PROCESSING` state-e atke thake.
   - **Root Cause:** Single FIFO Kafka queue-te boro video sob workers occupy kore fele (Head-of-Line blocking).
   - **Fix:** Video-ke 10–30 second chunks-e split kore dispatch korun + priority queues alada korun (e.g., `transcode-short-priority` vs `transcode-long-bulk`).

4. **Origin Stampede on Viral Video Release**
   - **Symptom:** Popular creator video publish korar 10 second-er moddhe 1 million user click korle S3 bucket 503 SlowDown error dey.
   - **Root Cause:** Sob CDN Edge POPs ekshathe cache miss hoye directly S3-te request pathay (thundering herd).
   - **Fix:** CDN **Request Collapsing** (coalescing) ar **Origin Shield** enable korun, jate ekta region-e 10,000 concurrent miss holeo S3-te matro 1ta request jay.

### 10x Scale Bottlenecks

Platform jokhon `10x` scale-e jay (`5 billion views/day`, `~180 Tbps` peak egress):
- **Public CDN Cost Explosion:** Commercial CDN egress bill unsustainable hoye jay. Netflix Open Connect ba YouTube GGC-er moto ISP data centers-er bhetore custom **Embedded CDN Appliances** deploy korte hoy.
- **S3 Object Count & Small File IOPS:** Billions of 2-second `.m4s` files S3 metadata overhead baray. **Byte-range requests** (`Range: bytes=0-524288`) use kore ekta single large `.mp4` file per rendition theke segments serve kora hoy, ja object count 100x komay.
- **Hot Shard on Viral Video Metadata:** Ekta viral video-r metadata row Redis-e hot key hoye single Redis node saturate korte pare. Local L1 in-memory cache (1–5s TTL) on API nodes + read replicas with consistent hashing solve kore.

### 1-Minute Cheat Sheet

- **Never proxy media through app servers:** Upload directly to S3 via pre-signed multipart URLs; stream directly from CDN Edge.
- **Resumable Uploads:** Split into `5–10 MB` chunks, track `ETag` per part, resume from last missing `partNumber`.
- **DAG Parallel Transcoding:** Probe with `ffprobe`, split at **IDR keyframes**, transcode chunks in parallel via Kafka + FFmpeg workers.
- **CMAF Packaging:** Use fragmented MP4 (`.m4s`) so one set of segments serves both **HLS** (`.m3u8`) and **DASH** (`.mpd`).
- **Fixed GOP Alignment:** Force `-sc_threshold 0` and fixed keyframe intervals (`2–4s`) so ABR switching never glitches.
- **CDN Tiering:** Edge POPs -> Regional Origin Shield (with Request Collapsing) -> Object Storage (S3).
- **Metadata & Search:** PostgreSQL sharded by `video_id` + Redis cache-aside + Elasticsearch for full-text search.
- **View Counting:** Never `UPDATE` DB per view; ingest via Kafka -> Flink/Redis HyperLogLog deduplication -> batch flush to DB every 10–60s.
