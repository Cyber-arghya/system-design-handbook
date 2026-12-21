---
title: "Design a News Feed (Twitter / Instagram)"
description: "End-to-end architecture for a scalable News Feed system covering hybrid fan-out, timeline caching, ML ranking, media CDN, and cursor pagination."
---

# Design a News Feed (Twitter / Instagram)

> Ei module e amra shikhbo kivabe 500M+ daily active user er jonno ekta sub-200ms News Feed system design korte hoy — hybrid fan-out, Redis timeline cache, ranking, media storage, ebong cursor pagination shoho.

**Prerequisites:** [Caching Strategies](/track-07-caching/02-caching-strategies) · [Redis Deep Dive](/track-07-caching/04-redis-deep-dive) · [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive) · [Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3) · [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta social platform chalachhen jekhane protidin koti koti manush photo, video, ar text post kore, ar tara tader friend ba favourite creator der follow kore. Ekjon user jokhon app open kore, tokhon se tar "Home Feed" e tar followed account gulor recent ebong relevant post gulo dekhte chay — ota 200ms er moddhe load hote hobe.

Eta ke ekta **Newspaper Delivery vs. Library Lookup** er sathe tulona kora jay. Jodi apni prottek shokale prottek subscriber er bashay newspaper pouchiye den (Fan-out on Write), tahole subscriber ghum theke uthei ready paper pay. Kintu ekjon celebrity er jodi 50 million subscriber thake, tahole ekta post er jonno 50 million bashay paper pathate gele apnar delivery truck crash korbe. Abr jodi subscriber nije library te giye tar 500 ta followed author er boi khuje ber kore (Fan-out on Read), tahole protibar app open korle 500 ta database query korte hobe, ja khub slow. Real-world News Feed ei duto approach er smart combination.

### Functional Requirements

- **Create Post:** User text, image, ba short video post korte parbe.
- **Follow / Unfollow:** User onno user ke follow ba unfollow korte parbe.
- **Home Timeline:** User tar followed account gulor post dekhbe (chronological ba ML-ranked order e) infinite scroll pagination shoho.
- **Post Engagement Enrichment:** Feed e prottek post er sathe latest like count, comment count, ebong author profile info thakbe.

### Non-Functional Requirements

- **Low Latency:** Home Feed load p99 latency `< 200ms` hote hobe; post creation `< 500ms`.
- **Read-Heavy Workload:** Read-to-write ratio pray `100:1`. System read throughput er jonno heavily optimized thakte hobe.
- **High Availability:** `99.99%` availability; feed stale holeo cholbe, kintu blank screen dekhano jabe na.
- **Eventual Consistency:** Normal user er post follower der feed e `< 5 seconds` er moddhe pouchalei cholbe; tobe author nijer post sathe sathe dekhbe (read-your-own-writes).

### Out of Scope

- Direct messaging (1-on-1 ba group chat), push notification delivery, full-text search, ad auctioning engine, ebong raw video transcoding codec internals.

### Back-of-the-Envelope Capacity Estimation

Amra [Back-of-the-Envelope Estimation](/track-01-foundations/05-back-of-the-envelope-estimation) er niyom mene konkret number calculate kori:

- **Traffic (QPS):**
  - Daily Active Users (DAU) = `500 million`.
  - Prottek user gore dine `5 bar` feed refresh kore -> `2.5 billion` feed reads/day.
  - Average Read QPS = `2.5B / 86,400 ≈ 29,000 QPS`. Peak Read QPS (3x) ≈ `87,000 QPS`.
  - Dhore nei 10% user dine `2 ta` kore post kore -> `100 million` new posts/day.
  - Average Write QPS = `100M / 86,400 ≈ 1,150 QPS`. Peak Write QPS (3x) ≈ `3,500 QPS`.
- **Storage (Metadata + Media):**
  - Prottek post metadata (ID, user ID, text, media URL, timestamp) = `1 KB`.
  - Daily metadata = `100M * 1 KB = 100 GB/day` -> `36.5 TB/year`.
  - Dhore nei 25% post e image (`500 KB` avg) ebong 5% post e video (`5 MB` avg) thake.
  - Daily media = `(25M * 500 KB) + (5M * 5 MB) = 12.5 TB + 25 TB = 37.5 TB/day` -> `~13.7 PB/year`.
- **Timeline Cache (Redis RAM):**
  - Amra cache e puro post na rekhe shudhu `8-byte` Snowflake post ID + `8-byte` score/timestamp rakhi = `16 bytes` per entry.
  - Active 500M user er jonno max `500` post ID cache korle: `500M * 500 * 16 bytes = 4 TB` raw data.
  - Redis data structure overhead (Sorted Set pointers, keys) dhore ~2x lagbe -> `~8 TB RAM` (sharded across a Redis cluster of ~130 nodes with 64 GB RAM each).
- **Bandwidth:**
  - Read metadata egress: `29,000 QPS * 20 posts/page * 1 KB ≈ 580 MB/s` (`4.6 Gbps`).
  - Media egress (CDN): `29,000 QPS * 5 images/page * 200 KB (compressed) ≈ 29 GB/s` (`232 Gbps`) — eta CDN edge theke serve hoy, origin theke noy.

## 2. Architecture & Visual Diagram

<NewsFeedFanoutSimulator />

Nicher architecture diagram e pura News Feed system er write path (Post Creation + Async Fan-out) ebong read path (Hybrid Feed Assembly + Ranking + Hydration) dekhano hoyeche.

```mermaid
flowchart TD
    Client["Client App (iOS / Web)"] -->|"Media Upload (Pre-signed URL)"| S3["Object Storage (S3)"]
    S3 -->|"Media Fetch"| CDN["CDN Edge (CloudFront)"]
    Client -->|"Media Download"| CDN
    Client -->|"HTTPS API"| GW["API Gateway / Load Balancer"]

    GW -->|"POST /posts"| PostSvc["Post Service"]
    GW -->|"GET /feed"| FeedSvc["Feed Service"]
    GW -->|"POST /follow"| GraphSvc["Social Graph Service"]

    PostSvc -->|"Write Post"| PostDB["Post Store (Cassandra)"]
    PostSvc -->|"Publish PostCreated"| Kafka["Event Bus (Kafka)"]
    PostSvc -->|"Write Author Cache"| Redis["Timeline Cache (Redis Cluster)"]

    Kafka --> FanoutWorker["Hybrid Fan-out Workers"]
    FanoutWorker -->|"Check Follower Count"| GraphDB["Graph Store (Redis / MySQL)"]
    FanoutWorker -->|"Push ID (Normal User)"| Redis
    FanoutWorker -->|"Update Celeb List (Celebrity)"| CelebCache["Celebrity Post Cache (Redis)"]

    FeedSvc -->|"1. Fetch Precomputed IDs"| Redis
    FeedSvc -->|"2. Fetch Followed Celebs"| GraphDB
    FeedSvc -->|"3. Fetch Celeb Post IDs"| CelebCache
    FeedSvc -->|"4. Score & Re-rank"| RankSvc["ML Ranking Service"]
    FeedSvc -->|"5. Hydrate Post + User + Counts"| PostDB
    FeedSvc -->|"Hydrate Hot Posts"| PostCache["Post & User Cache (Redis)"]
```

### Primary Request Flow (Write & Read Path)

Write ebong Read path eksathe kivabe kaj kore sheta nicher sequence diagram e step-by-step dekhano holo:

```mermaid
sequenceDiagram
    participant U as User Client
    participant GW as API Gateway
    participant PS as Post Service
    participant K as Kafka
    participant FW as Fan-out Worker
    participant R as Redis Timeline
    participant FS as Feed Service
    participant RK as Ranking Service
    participant DB as Post Store

    Note over U,R: Write Path (Post Creation)
    U->>GW: POST /v1/posts (text, media_key)
    GW->>PS: Forward request
    PS->>DB: Insert post with Snowflake ID
    PS->>R: ZADD author own timeline (read-your-writes)
    PS->>K: Publish PostCreated event
    PS-->>U: 201 Created (post_id)

    K->>FW: Consume PostCreated
    FW->>FW: Check author follower_count
    alt Normal User (followers under 10k)
        FW->>R: Pipeline ZADD to follower timelines
    else Celebrity (followers 10k or more)
        FW->>R: ZADD to celebrity_posts:{author_id}
    end

    Note over U,DB: Read Path (Home Feed)
    U->>GW: GET /v1/feed?cursor=last_id
    GW->>FS: Forward request
    FS->>R: ZREVRANGE user timeline (top 500 IDs)
    FS->>R: Fetch recent posts of followed celebrities
    FS->>FS: Merge & deduplicate candidate IDs
    FS->>RK: Rank candidate IDs (50ms timeout)
    RK-->>FS: Top 20 ranked post IDs
    FS->>DB: Batch hydrate posts, authors, like counts
    FS-->>U: 200 OK (20 hydrated posts + next_cursor)
```

Diagram walkthrough: User jokhon post kore, `Post Service` synchronously database e save kore ebong author er nijer timeline e add kore `201 Created` return kore dey, jate user nijer post sathe sathe dekhte pay. Baki follower der kache pouchhanor kaj asynchronous vabe `Kafka` diye `Fan-out Worker` kore. Abr read path e, `Feed Service` Redis theke precomputed timeline ar followed celebrity der recent post merge kore, `Ranking Service` diye top 20 ta select kore, ebong batch e hydrate kore client e pathay.

## 3. Deep Dive & Working Mechanism

### 3.1 Fan-out on Write vs. Fan-out on Read

News Feed design er sobcheye boro proshno holo: post ke kokhon follower der timeline e dhukabo — write time e naki read time e?

- **Fan-out on Write (Push Model):** Jokhon User A ekta post kore, background worker A er shob follower (dhorun 500 jon) er Redis timeline e `post_id` push kore dey. Read time e User B jokhon feed khole, tokhon tar Redis key `feed:B` theke shudhu `ZREVRANGE` korlei 5ms e feed chole ashe. Kintu jodi ekjon celebrity (jemon 50M follower) post kore, tahole 50 million Redis write korte hobe — ete Kafka lag bere jabe ebong Redis cluster overwhelm hoye jabe (eta ke **Hot-key / Write Amplification** bole).
- **Fan-out on Read (Pull Model):** Write time e kono fan-out hoy na; shudhu Post DB te save hoy. Read time e User B jader follow kore (dhorun 400 jon), tader shobar recent post query kore memory te merge kora hoy. Ete write khub fast, kintu read time e 400 ta partition query korte giye p99 latency `500ms-2s` e uthe jay.

### 3.2 Hybrid Fan-out Architecture (The Celebrity Problem)

Amra duto model er best part merge kore **Hybrid Fan-out** use kori:

1. **Threshold Classification:** Prottek user er profile e ekta flag thake `is_celebrity` (ba `fanout_tier`). Dhore nei threshold holo `10,000` followers (eta system load onujayi tune kora jay).
2. **Normal Users (`< 10,000` followers):** Pure **Push Model**. Post korle Kafka worker follower der active Redis timeline e `post_id` push kore dey. Inactive user (jara last 30 days e login koreni) der timeline e push skip kora hoy — tara login korle pull fallback diye timeline rebuild hoy.
3. **Celebrities (`>= 10,000` followers):** Pure **Pull Model**. Celebrity post korle follower der timeline e push hoy na. Shudhu celebrity er nijer `celebrity_posts:{author_id}` Redis list e add hoy.
4. **Read-time Merge:** User B jokhon feed request kore, `Feed Service` parallel e duita kaj kore: (a) Redis theke `feed:B` (normal followee der pushed posts) fetch kore, ebong (b) User B je koyjon celebrity ke follow kore (sadharonto `< 50` jon), tader `celebrity_posts:{celeb_id}` theke recent post ID gulo ane. Erpor memory te ekta **k-way merge** kore candidate pool toiri hoy.
5. **Dynamic Promotion/Demotion:** Ekjon normal user jokhon 10,000 follower cross kore, tokhon ekta async job take `is_celebrity = true` mark kore ebong tar notun post ar push hoy na; purano pushed ID gulo TTL diye expire hoye jay.

### 3.3 Timeline Cache & Post Hydration

Redis timeline cache e kokhonoi full post JSON rakha uchit na. Keno?

1. **Memory Cost:** Ekta full post JSON `1-2 KB` hoy, kintu ekta `post_id` + `timestamp` shudhu `16 bytes` — mane **100x kom RAM** lage.
2. **Data Staleness:** User jodi post edit kore, delete kore, ba post e 10,000 like pore, tahole 1 million follower er cached JSON update kora impossible.

Tai timeline cache e shudhu `(post_id, score)` rakha hoy Redis Sorted Set (`ZSET`) e, ebong prottek user er timeline max `800` items e cap (`ZREMRANGEBYRANK key 0 -801`) kora thake. Details er jonno [Redis Deep Dive](/track-07-caching/04-redis-deep-dive) ebong [Caching Strategies](/track-07-caching/02-caching-strategies) dekhun.

**Post Hydration:** Candidate `post_id` gulo select howar por, `Feed Service` batch e (`MGET` / `IN (...)`) actual content hydrate kore:
- **Post Cache (Redis):** Hot/recent post er text, media URLs. Cache miss hole Cassandra/Postgres theke read-through kore.
- **User Cache (Redis):** Author name, handle, avatar URL, verified badge.
- **Engagement Counter Cache:** Like, comment, repost count (Redis hash ba write-behind counter service).
- **Deleted / Blocked Filtering:** Hydration er somoy kono post `deleted = true` ba author blocked/muted thakle sheta response theke drop kora hoy.

### 3.4 Feed Ranking & Scoring Pipeline

Modern Twitter/Instagram feed shudhu chronological noy — relevance onujayi ranked hoy. Ranking pipeline 3 ta stage e kaj kore:

1. **Candidate Generation (~500–800 posts):** Redis precomputed timeline + celebrity pull + optional "In-Network / Out-of-Network" discovery candidates theke ~500 ta `post_id` collect kora hoy.
2. **Scoring (ML Inference):** `Ranking Service` lightweight feature vector (author-viewer affinity, post age with time-decay, early engagement velocity, media type preference) diye prottek post ke `0.0 - 1.0` score dey. Etar jonno strict `50ms` timeout budget thake.
3. **Re-ranking & Business Rules:** Same author er 3-4 ta post porpor ashle diversity rule diye spread kora hoy, already seen post filter kora hoy, ebong top `20` ta post return kora hoy.
4. **Graceful Degradation:** Jodi `Ranking Service` slow hoye jay ba `50ms` timeout cross kore, `Feed Service` circuit breaker trigger kore ebong fallback hishebe pure **reverse-chronological order** e top 20 post return kore.

### 3.5 Media Storage, Processing & CDN Delivery

Image ar video kokhonoi application server er moddhe diye stream kora uchit na, karon ete API server er network socket ebong memory exhaust hoye jay.

1. **Pre-signed URL Upload:** Client age `POST /v1/media/presigned-url` call kore ekta short-lived S3 pre-signed PUT URL ney. Tarpor client directly [Object Storage & S3](/track-06-nosql-specialized-stores/08-object-storage-s3) e media upload kore.
2. **Async Media Processing:** S3 upload complete hole S3 Event -> Kafka te message jay. Media worker image ke multiple resolution e resize kore (`WebP`/`AVIF` format e convert kore, EXIF GPS metadata strip kore) ebong NSFW/safety check chalay.
3. **CDN Edge Caching:** Processed media immutable content-hashed URL (jemon `https://cdn.example.com/img/a9f3c2_720w.webp`) diye serve hoy, jate [CDN & Edge Caching](/track-02-networking/08-cdn-and-edge) layer e `Cache-Control: public, max-age=31536000, immutable` set kora jay ebong `95%+` traffic edge thekei serve hoy.

### 3.6 Cursor-Based Pagination & Consistency

Traditional SQL `OFFSET 20 LIMIT 20` pagination live News Feed e vishon vabe break kore. Dhorun user Page 1 (posts 1-20) dekhche. Emon somoy 5 ta notun post ashlo. User scroll kore Page 2 (`OFFSET 20`) chaile ager Page 1 er last 5 ta post abar Page 2 te duplicate hoye ashbe!

**Solution:**
- **Chronological Feed:** Amra [Unique ID Generation](/track-09-distributed-systems/11-unique-id-generation) (Snowflake ID, ja roughly time-ordered) ke cursor hishebe use kori: `GET /v1/feed?cursor=1849203948102&limit=20`. Query hobe `WHERE post_id < cursor ORDER BY post_id DESC LIMIT 20`. Notun post ashleo cursor change hoy na, tai duplicate ba skip hoy na.
- **Ranked Feed:** Ranked feed e score dynamic howay Snowflake ID cursor kaaj kore na. Ekhane duita pattern choley: (a) **Session Snapshot:** First page load e top 200 ranked IDs ekta short-lived Redis list `feed_session:{user_id}:{session_id}` (TTL 15 min) e save kore integer offset diye paginate kora; ebong (b) **Seen-ID Filtering:** Client ba server e ekta Bloom Filter ba Redis Set e last 24h er `seen_post_ids` rakha jate scroll ba refresh korle same post repeat na hoy. Dekhun [Probabilistic Data Structures](/track-09-distributed-systems/12-probabilistic-data-structures).

### 3.7 Scaling Strategy & Consistency Model

- **Database Sharding:** `posts` table shard kora hoy `post_id` (Cassandra ba Sharded Postgres) diye jate read/write evenly distribute hoy. `follows` graph shard kora hoy `user_id` diye (duita projection: `following_by_user` ebong `followers_by_user`) jate duidiker lookup single shard e hoy. Aro details er jonno [Partitioning & Sharding](/track-05-database-internals-scaling/03-partitioning-and-sharding) dekhun.
- **Consistency Model:** Feed ekta classic AP system ([Consistency Models](/track-09-distributed-systems/03-consistency-models)). Follower der jonno **Eventual Consistency** (`1-5s` lag acceptable). Tobe author er jonno **Read-Your-Own-Writes** guarantee korte `Post Service` synchronously author er nijer Redis timeline e post add kore.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 API Contracts (HTTP REST)

Client theke post creation ebong cursor-based feed retrieval er production API contract:

```http
### 1. Request a Pre-signed URL for Media Upload
POST /v1/media/presigned-url HTTP/1.1
Host: api.socialfeed.example.com
Authorization: Bearer eyJhbGciOiJFZERTQSIs...
Content-Type: application/json

{
  "content_type": "image/webp",
  "file_size_bytes": 420500,
  "checksum_sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
}

### 2. Create a Post (Idempotent via Idempotency-Key)
POST /v1/posts HTTP/1.1
Host: api.socialfeed.example.com
Authorization: Bearer eyJhbGciOiJFZERTQSIs...
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
Content-Type: application/json

{
  "text": "Launching our new hybrid fan-out pipeline today!",
  "media_keys": ["uploads/u_48291/a9f3c2.webp"]
}

### 3. Get Home Feed (Cursor Pagination)
GET /v1/feed?limit=20&cursor=1894512093847121920&mode=ranked HTTP/1.1
Host: api.socialfeed.example.com
Authorization: Bearer eyJhbGciOiJFZERTQSIs...
```

Ekhane `Idempotency-Key` network retry er somoy duplicate post create howa theke bachay, ar `cursor` parameter infinite scroll e consistent pagination ensure kore.

### 4.2 Database Schema (PostgreSQL 16)

Posts ebong Social Graph er jonno sharded relational schema (Cassandra use korle `follows` er partition key hobe `followee_id` ebong `follower_id` duita separate table e):

```sql
-- Users table with celebrity fan-out tier flag
CREATE TABLE users (
    user_id         BIGINT PRIMARY KEY,          -- Snowflake ID
    username        VARCHAR(32) NOT NULL UNIQUE,
    follower_count  INTEGER NOT NULL DEFAULT 0,
    is_celebrity    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Posts table partitioned/sharded by post_id or created_at
CREATE TABLE posts (
    post_id         BIGINT PRIMARY KEY,          -- Time-ordered Snowflake ID
    author_id       BIGINT NOT NULL,
    body            VARCHAR(500) NOT NULL,
    media_urls      JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_deleted      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Composite index for User Profile Timeline queries (Pull / Profile page)
CREATE INDEX idx_posts_author_created ON posts (author_id, post_id DESC)
    WHERE is_deleted = FALSE;

-- Social Graph: who follows whom (sharded by followee_id for fan-out lookup)
CREATE TABLE follows (
    followee_id     BIGINT NOT NULL,
    follower_id     BIGINT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (followee_id, follower_id)
);

-- Reverse index to quickly fetch all accounts (and celebrities) a user follows
CREATE INDEX idx_follows_follower ON follows (follower_id, followee_id);
```

`idx_posts_author_created` partial index shudhu active post gulo index kore, ar `follows` table er duita index duto direction ei (`getFollowers` ebong `getFollowing`) O(log N) lookup dey.

### 4.3 Hybrid Fan-out & Feed Merge Service (TypeScript)

Nicher TypeScript implementation e Hybrid Fan-out worker ebong Read-path k-way merge + ranking timeout fallback dekhano hoyeche:

```ts
import type { Redis } from 'ioredis';

const CELEBRITY_FOLLOWER_THRESHOLD = 10_000;
const TIMELINE_MAX_ITEMS = 800;
const FANOUT_BATCH_SIZE = 500;
const RANKING_TIMEOUT_MS = 50;
const TIMELINE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface PostCreatedEvent {
  postId: string;       // 64-bit Snowflake ID as string
  authorId: string;
  createdAtMs: number;
}

export interface GraphRepository {
  getAuthorFanoutMeta(authorId: string): Promise<{ followerCount: number; isCelebrity: boolean }>;
  getActiveFollowersBatch(authorId: string, cursor: string | null, limit: number): Promise<{ ids: string[]; nextCursor: string | null }>;
  getFollowedCelebrities(userId: string): Promise<string[]>;
}

export interface RankingClient {
  scoreCandidates(userId: string, postIds: string[], signal: AbortSignal): Promise<string[]>;
}

export class NewsFeedEngine {
  constructor(
    private readonly redis: Redis,
    private readonly graphRepo: GraphRepository,
    private readonly rankingClient: RankingClient
  ) {}

  // Write Path: Hybrid Fan-out Worker invoked by Kafka consumer
  async handlePostCreated(event: PostCreatedEvent): Promise<void> {
    const meta = await this.graphRepo.getAuthorFanoutMeta(event.authorId);

    // Always push to celebrity cache if threshold met; skip massive follower fan-out
    if (meta.isCelebrity || meta.followerCount >= CELEBRITY_FOLLOWER_THRESHOLD) {
      const celebKey = `celeb_posts:${event.authorId}`;
      await this.redis
        .multi()
        .zadd(celebKey, event.createdAtMs, event.postId)
        .zremrangebyrank(celebKey, 0, -(TIMELINE_MAX_ITEMS + 1))
        .expire(celebKey, TIMELINE_TTL_SECONDS)
        .exec();
      return;
    }

    // Normal user: Fan-out on Write in pipelined batches to avoid Redis blocking
    let cursor: string | null = null;
    do {
      const batch = await this.graphRepo.getActiveFollowersBatch(event.authorId, cursor, FANOUT_BATCH_SIZE);
      if (batch.ids.length === 0) break;

      const pipeline = this.redis.pipeline();
      for (const followerId of batch.ids) {
        const timelineKey = `feed:${followerId}`;
        pipeline.zadd(timelineKey, event.createdAtMs, event.postId);
        pipeline.zremrangebyrank(timelineKey, 0, -(TIMELINE_MAX_ITEMS + 1));
      }
      await pipeline.exec();
      cursor = batch.nextCursor;
    } while (cursor !== null);
  }

  // Read Path: Merge precomputed timeline + celebrity pull + ranked fallback
  async getHomeFeedIds(userId: string, cursorScore: number | null, limit: number): Promise<string[]> {
    const maxScore = cursorScore !== null ? `(${cursorScore}` : '+inf';
    const candidateLimit = Math.min(limit * 5, 200);

    // 1. Fetch precomputed timeline & followed celebrity list in parallel
    const [pushedIds, celebIds] = await Promise.all([
      this.redis.zrevrangebyscore(`feed:${userId}`, maxScore, '-inf', 'LIMIT', 0, candidateLimit),
      this.graphRepo.getFollowedCelebrities(userId),
    ]);

    // 2. Pull recent post IDs from followed celebrities via Redis pipeline
    const celebPipeline = this.redis.pipeline();
    for (const celebId of celebIds) {
      celebPipeline.zrevrangebyscore(`celeb_posts:${celebId}`, maxScore, '-inf', 'LIMIT', 0, 20);
    }
    const celebResults = celebIds.length > 0 ? await celebPipeline.exec() : [];

    // 3. Merge & deduplicate candidate IDs
    const candidateSet = new Set<string>(pushedIds);
    if (celebResults) {
      for (const [err, ids] of celebResults) {
        if (!err && Array.isArray(ids)) {
          for (const id of ids) candidateSet.add(String(id));
        }
      }
    }

    // Sort chronologically (Snowflake IDs are lexicographically time-ordered for same length)
    const chronological = Array.from(candidateSet).sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1));
    if (chronological.length === 0) return [];

    // 4. Rank with strict 50ms timeout; fallback to chronological order on failure
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RANKING_TIMEOUT_MS);
    try {
      const ranked = await this.rankingClient.scoreCandidates(userId, chronological, controller.signal);
      return ranked.slice(0, limit);
    } catch {
      return chronological.slice(0, limit);
    } finally {
      clearTimeout(timer);
    }
  }
}
```

Ei code e `pipeline()` use kore network round-trip komano hoyeche, `zremrangebyrank` diye timeline memory bounded rakha hoyeche, ebong `AbortController` diye `50ms` er moddhe ranking response na ashle gracefully chronological fallback return kora hoyeche.

## 5. System Designer's Trade-offs

Prottek architectural decision er ekta cost ache. Nicher table e News Feed er core trade-off gulo tulona kora holo:

| Design Choice | Latency (Read) | Write Cost | Storage / RAM | Complexity | Best Fit |
|---|---|---|---|---|---|
| **Fan-out on Write (Push)** | Very Low (`< 20ms`) | Very High for hubs | High (`O(N * F)`) | Low | Small-to-medium apps, `< 10k` max followers |
| **Fan-out on Read (Pull)** | High (`200ms - 2s`) | Very Low (`O(1)`) | Low (`O(N)`) | Low | Write-heavy systems, niche forums |
| **Hybrid Fan-out** | Low (`< 50ms`) | Bounded | Medium | High | Twitter / Instagram scale (`100M+` DAU) |
| **Store IDs Only in Redis** | +1 hop hydration | Low | Very Low (`16B/item`) | Medium | Production feeds with mutable counts |
| **Store Full JSON in Redis** | Ultra Low (0 hop) | High on edits/likes | Huge (`100x` RAM) | Low | Immutable static feeds |
| **Chronological vs. ML Ranked** | `+30-50ms` for ML | Same | Needs feature store | High | Engagement-driven consumer apps |

### When to use
- **Hybrid Fan-out** use korun jokhon system read-heavy (`50:1` or higher) ebong user distribution e power-law skew thake (kichu celebrity er million followers, bakider kom).
- **Cursor Pagination** use korun shob live/infinite-scroll feed e jekhane real-time inserts hoy.

### When NOT to use
- Jodi apnar user base choto hoy (`< 100K` DAU) ebong kono celebrity problem na thake, tahole Hybrid Fan-out er complexity niben na — simple PostgreSQL + Redis cache diyei kaj cholbe.
- Live feed e kokhonoi `OFFSET/LIMIT` SQL pagination use korben na.

### Pros
- Sub-200ms read latency even at `87,000+` peak QPS.
- Celebrity post korle Kafka queue ar Redis cluster freeze hoy na.
- Ranking service down holeo chronological fallback diye system `99.99%` available thake.

### Cons
- Duita code path (Push + Pull) maintain korte hoy ebong threshold crossing (promotion/demotion) handle korte hoy.
- Redis cluster e multi-terabyte RAM lagbe (jodio inactive user eviction diye eta komano jay).

### Alternatives
- **Graph + Pull-only with Distributed Cache (Facebook TAO style):** Precomputed timeline er bodole ultra-fast distributed graph/object cache use kora, jekhane pull query parallel in-memory RPC diye `30ms` e hoy.
- **Kafka Streams / Flink Materialized Views:** Traditional worker er bodole stream processor diye real-time timeline materialize kora.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Production Pitfalls & 10x Scaling Bottlenecks

1. **Pitfall 1: Celebrity Fan-out Thundering Herd & Kafka Lag**
   - **Symptom:** Ekjon celebrity (20M followers) post korle Kafka consumer lag `500,000+` e uthe jay, ebong normal user der post delivery 10 minute delay hoy.
   - **Root Cause:** Celebrity user ke `is_celebrity` flag kora hoyni ba threshold onek beshi rakha hoyeche, tai worker 20M Redis write korte giye block hoye geche.
   - **Fix:** Strict `10,000` follower threshold enforce korun, Kafka topic ke `normal_fanout` ebong `priority_fanout` e split korun, ebong celebrity threshold cross korle instant promotion trigger korun.

2. **Pitfall 2: Redis OOM & Eviction Storm at 10x Scale**
   - **Symptom:** Redis cluster memory 100% fill hoye active user der timeline key evict hoye jachhe, fole cache miss bere DB crash korche.
   - **Root Cause:** 10x scale e inactive/bot user der timeline e o post push kora hochhe, jara bochorer por bochor app open kore na.
   - **Fix:** Active-user filter lagan (shudhu last 14–30 days e active user der Redis e push korun), prottek `ZSET` e `800` item cap rakhun, ebong inactive user return korle Pull fallback diye timeline rebuild korun.

3. **Pitfall 3: Duplicate or Missing Posts During Infinite Scroll**
   - **Symptom:** User scroll korte korte same post duibar dekhe ba majher kichu post miss kore.
   - **Root Cause:** `OFFSET/LIMIT` pagination use kora, othoba ranked feed e Page 1 theke Page 2 te jawar majhe ML score change howa.
   - **Fix:** Chronological feed e Snowflake ID cursor (`post_id < cursor`) use korun; ranked feed e session snapshot cache (`feed_session:{id}`) ebong `seen_post_ids` Bloom Filter diye deduplicate korun.

4. **Pitfall 4: Cascading Timeout from Ranking or Hydration**
   - **Symptom:** ML Ranking Service GPU overload howay API Gateway er thread pool full hoye puro site 504 Gateway Timeout dicche.
   - **Root Cause:** `Feed Service` theke `Ranking Service` e synchronous call e kono strict timeout ba circuit breaker chilo na.
   - **Fix:** Ranking call e `50ms` strict timeout + circuit breaker lagan. Timeout hole sathe sathe chronological order e return korun; Post Hydration e partial failure holeo available post gulo return korun.

5. **Pitfall 5: Hot-Key Contention on Viral Celebrity Posts**
   - **Symptom:** Ekta viral post er `post_id` ba `celeb_posts:{id}` key Redis er ekta single shard e 100% CPU spike korche.
   - **Root Cause:** Consistent hashing e ekta key always ekta single Redis primary node e thake.
   - **Fix:** Celebrity cache keys ke `celeb_posts:{id}:{0..N}` e shard korun (read replicas ba local in-memory L1 cache in `Feed Service` with `5s` TTL use korun).

### 1-Minute Cheat Sheet

- **Workload Profile:** News Feed is heavily read-dominant (`100:1` read-to-write); optimize aggressively for read latency (`< 200ms` p99).
- **Hybrid Fan-out:** Push (Fan-out on Write) for normal users (`< 10k` followers); Pull (Fan-out on Read) for celebrities (`>= 10k` followers) merged at read time.
- **Timeline Cache:** Store only `(post_id, score)` (`16 bytes`) in Redis Sorted Sets (`ZSET`), capped at `500-800` items per active user — never store full post JSON.
- **Inactive Users:** Skip pushing to users inactive for `> 14-30 days` to save `60%+` Redis RAM; rebuild lazily on login.
- **Post Hydration:** Batch fetch mutable post text, author info, and like counts during read time so edits, deletes, and counts stay fresh.
- **ML Ranking Fallback:** Use a 3-stage pipeline (Candidate Gen -> Scoring -> Re-ranking) with a strict `50ms` timeout and automatic chronological fallback.
- **Media Pipeline:** Upload directly to S3 via Pre-signed URLs, resize/strip EXIF asynchronously via Kafka, and serve immutable URLs via CDN.
- **Pagination:** Never use `OFFSET/LIMIT`. Use Snowflake ID cursors for chronological feeds and session snapshots + `seen_ids` Bloom filters for ranked feeds.
- **Consistency:** Eventual consistency (`< 5s`) for followers; synchronous read-your-own-writes for the post author.
