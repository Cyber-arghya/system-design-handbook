---
title: "Caching Strategies"
description: "Master cache-aside, read-through, write-through, write-behind, write-around, and refresh-ahead patterns, consistency trade-offs, and production code."
---

# Caching Strategies

> Shudhu Redis boshalei system fast hoy na — data kivabe cache e load hobe ar database update hole cache kivabe sync thakbe, shetai ashol design. Ei module e amra 6 ta core caching strategy, tader consistency trade-off, ar production code shikhbo.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [Consistency Models](/track-09-distributed-systems/03-consistency-models)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekta flash sale cholche. Apni database er load komanor jonno Redis boshiyechen ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals) e amra dekhechi keno memory access 50x-100x faster). Kintu prothom din-ei tin ta boro jhamela dekha dilo:

- **Stale pricing:** Merchant ekta phone er daam 45,000 taka theke 42,000 taka korlo, kintu next 15 minute dhore customer ra purano 45,000 taka dekhte thaklo — karon cache update ba invalidate kora hoy nai.
- **Write bottleneck:** Protiti product view ar like counter direct PostgreSQL e `UPDATE` korche. Peak e 35,000 writes/sec ashay database write lock e atke p99 latency 12ms theke 1.6s e jump korlo.
- **Cache pollution:** Raat 2 tay ekta batch job 500,000 historical order archive insert korlo. Shob data cache e dhuke hot product page gulo evict kore dilo — sokale hit ratio 95% theke 41% e neme gelo.

Ei tin ta problem-i ekta basic proshno theke ashe: **application, cache, ar database er moddhe read ar write traffic er orchestration kivabe hobe?** Ei orchestration pattern gulokei bole **caching strategies** (ba caching topologies).

Ekta real-life analogy bhabun. Apnar office desk holo **cache** (hat er kache, 1 second e file pawa jay) ar building er basement e thaka archive room holo **database** (dur e, giye file ber korte 5 minute lage). Ekhon 6 bhabe kaaj kora jay:

1. **Cache-Aside:** Apni nijei age desk e file khujen. Na pele basement theke niye eshe desk e ekta copy rakhen, jate pore druto pan.
2. **Read-Through:** Apnar ekjon assistant (cache provider) ache. Apni shudhu assistant ke bolen "File 42 dao". Desk e thakle shey sathe sathe dey, na thakle nijei basement theke ene desk e rekhe apnake dey.
3. **Write-Through:** Notun memo likhle apni assistant ke den. Assistant age desk e update kore, tarpor sathe sathe basement eo file kore, duita kaaj shesh hole apnake "Done" bole.
4. **Write-Behind (Write-Back):** Assistant memo ta shudhu desk e likhe rakhe ar 1 second er moddhei apnake "Done" bole dey. Pore protiti 5 minute por shey 100 ta memo ekshathe bundle kore basement e giye joma diye ashe.
5. **Write-Around:** Apni nijei shorashori basement e file rekhe ashen, desk e chhoyan na — jate desk faltu kagoz diye bhore na jay. Pore jodi keu shei file chay, tokhon desk e ashbe.
6. **Refresh-Ahead:** Assistant kheyal rakhe je File 42 protidin 200 bar chaowa hoy. Tai shei copy tar meyad shesh howar agei assistant basement theke fresh copy ene desk e boshiye rakhe, jate apnake kokhono wait korte na hoy.

Real-world production system e ei strategy gulo sob jaygay ache — Meta er TAO social graph cache, Amazon DynamoDB Accelerator (DAX), Netflix EVCache, ar Instagram er view/like counter pipeline — protiti system workload onujayi alada strategy (ba ekadhik strategy er combination) choose kore. Bhul strategy choose korle hoy apnar financial data hariye jabe, noyto p99 latency spike kore user haraben.

## 2. Architecture & Visual Diagram

Caching strategy gulo bojhar shobcheye bhalo upay holo tader dui bhaage dekha: **Read Strategies** (data kivabe cache e load hoy) ar **Write Strategies** (mutation kivabe cache ar database e propagate hoy). Arekta crucial difference holo **ownership**: application nije cache ar DB duitai coordinate kore (look-aside), naki cache layer ta DB er samne ekta transparent proxy hisebe boshe (inline).

```mermaid
flowchart TB
  subgraph READ_GROUP["Read Strategies"]
    direction LR
    APP_R1["App Service"] -->|"1. Check / 3. Set"| C_R1[("Cache")]
    APP_R1 -->|"2. On miss: query"| DB_R1[("Database")]

    APP_R2["App Service"] -->|"1. Read only"| C_R2[("Read-Through / Refresh-Ahead Cache")]
    C_R2 -->|"2. Miss or pre-expiry refresh"| DB_R2[("Database")]
  end

  subgraph WRITE_GROUP["Write Strategies"]
    direction LR
    APP_W1["App Service"] -->|"1. Write"| C_W1[("Write-Through Cache")]
    C_W1 -->|"2. Sync write"| DB_W1[("Database")]

    APP_W2["App Service"] -->|"1. Fast write"| C_W2[("Write-Behind Cache")]
    C_W2 -. "2. Async batched flush" .-> DB_W2[("Database")]

    APP_W3["App Service"] -->|"1. Direct write (bypass cache)"| DB_W3[("Database")]
    APP_W3 -. "optional delete" .-> C_W3[("Write-Around Cache")]
  end
```

Nicher sequence diagram ta tinti critical path er timing difference clear kore: **Cache-Aside miss**, **Write-Through**, ar **Write-Behind**.

```mermaid
sequenceDiagram
  participant Client
  participant App as App Server
  participant Cache as Redis / Cache Layer
  participant DB as PostgreSQL

  Note over Client,DB: Pattern A - Cache-Aside (Read Miss)
  Client->>App: GET /products/42
  App->>Cache: GET product:42
  Cache-->>App: null (cache miss, 1ms)
  App->>DB: SELECT * FROM products WHERE id = 42
  DB-->>App: row data (12ms)
  App->>Cache: SET product:42 payload EX 300
  App-->>Client: 200 OK (total ~14ms)

  Note over Client,DB: Pattern B - Write-Through (Sync)
  Client->>App: PUT /products/42 (price=42000)
  App->>Cache: WriteThroughSet(product:42, payload)
  Cache->>DB: UPDATE products SET price = 42000
  DB-->>Cache: COMMIT OK (15ms)
  Cache-->>App: OK (cache updated + DB committed)
  App-->>Client: 200 OK (total ~17ms)

  Note over Client,DB: Pattern C - Write-Behind (Async)
  Client->>App: POST /products/42/view
  App->>Cache: INCR product:42:views
  Cache-->>App: OK (1ms)
  App-->>Client: 202 Accepted (total ~2ms)
  Cache-->>DB: Async batch flush every 5s (coalesced delta)
  DB-->>Cache: COMMIT OK
```

**Diagram walkthrough:**

- **Cache-Aside (Look-Aside)** e application code holo boss: shey cache ar database duitar shathei direct kotha bole. Cache miss hole 3 ta network round-trip lage (Cache check, DB read, Cache write).
- **Read-Through** ar **Refresh-Ahead** e application shudhu cache interface ke call kore; database load korar dayitto cache library ba proxy (jemon DynamoDB DAX ba Caffeine) er.
- **Write-Through** e write latency beshi, karon client response pawar age cache ar DB duitai synchronously update hoy.
- **Write-Behind** e client matro 1-2ms e response pay, karon DB write ta background e batch hoye jay — kintu er binimoye durability risk toiri hoy.
- **Write-Around** e write traffic cache ke bypass kore shorashori DB te jay, jate rarely-read data cache memory noshto na kore.

## 3. Deep Dive & Working Mechanism

Ekhon amra protiti strategy er under-the-hood step, latency math, edge case, ar consistency behavior detail e dekhbo.

### 3.1 Cache-Aside (Lazy Loading)

Cache-Aside holo industry te shobcheye beshi used general-purpose pattern. Eke **lazy loading** bola hoy karon data shudhu tokhon-i cache e load hoy jokhon kono request shei data ta khuje pay na.

**Read flow:**
1. Application `cache.get(key)` call kore (~0.5-1ms intra-AZ Redis latency).
2. **Cache hit** hole directly client ke return kore. Database ekbaro touch hoy na.
3. **Cache miss** hole application database e query chalay (~5-25ms depending on query complexity).
4. Database theke row pele application sheta serialize kore `cache.set(key, value, ttl)` diye cache e rakhe ar client ke return kore.

**Write flow:**
1. Application age database e `UPDATE` ba `INSERT` commit kore.
2. Commit successful hole application `cache.del(key)` chalay (overwrite na kore delete kora besi safe — karon dui concurrent write out-of-order e cache overwrite korle permanent stale data boshe jete pare).

**Keno eta eto popular?**
- **Cache memory efficient:** Shudhu je data asholei read hocche shetai RAM e jay. 10 million product er moddhe jodi 200,000 hot product thake, shudhu shei 200,000 tai cache e boshbe.
- **Graceful degradation:** Redis cluster jodi down hoy, application timeout catch kore shorashori DB theke serve korte pare (latency barbe, kintu hard outage hobe na jodi DB capacity thake).
- **Schema flexibility:** Cache e apni raw SQL row na rekhe pre-joined DTO ba rendered JSON object rakhte paren.

**Under-the-hood edge cases:**
- **Miss penalty:** Protiti cache miss e 3 ta hop lage (cache read + DB read + cache write). Cold start er shomoy hit ratio 0% thake, tai launch er sathe sathe DB te spike ashe.
- **Concurrent read-write race:** Thread A cache miss kore DB theke purano value `V1` pore. Tarpor Thread B DB te `V2` update kore ar cache `DEL` kore. Erpor slow Thread A eshe `V1` cache e `SET` kore dey! Ekhon TTL shesh na howa porjonto shobai purano `V1` dekhbe. Ei race condition er deep fix (versioned keys, Lua compare-and-set, CDC) amra [Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation) e cover korechi.
- **Cache stampede:** Ekta hot key expire hole eksathe 500 request miss kore DB te aghat korte pare — er solution (single-flight coalescing) [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes) e paben.

### 3.2 Read-Through

Read-Through er data flow Cache-Aside er motoi lazy, kintu **responsibility boundary** change hoye jay. Ekhane application database ke direct query kore na; application shudhu cache provider er kache data chay, ar miss hole **cache provider nijei** backing database theke load kore.

**Step-by-step mechanism:**
1. Application call kore `productCache.get("product:42")`.
2. Cache layer internal storage check kore. Hit hole immediately return kore.
3. Miss hole cache layer er registered `Loader` function (ba proxy connector, jemon AWS DynamoDB DAX ba Hazelcast `MapLoader`) backing DB theke key ta fetch kore.
4. Cache layer data ta nijeder memory te TTL shoho store kore ar application ke return kore.

**Cache-Aside theke difference kothay?**
- **Cleaner application code:** 15 ta microservice e alada alada `get -> miss -> query -> set` boilerplate likhte hoy na. Caching logic ekta central library ba proxy te thake.
- **Built-in request coalescing:** Bhalo Read-Through implementation (jemon Go `singleflight` wrapped loader ba Java Caffeine `LoadingCache`) ek-i key er jonno 100 ta simultaneous miss ashle 99 ta ke wait koriye matro **1 ta** DB query chalay.
- **Limitation:** Read-Through cache er data model database er key-value shape er shathe tightly coupled thake. Complex multi-table SQL join ba dynamic filter query Read-Through proxy diye handle kora kothin. Ta chhara cache provider down hole apnar read path break korte pare, jodi na explicit fallback circuit breaker thake.

### 3.3 Write-Through

Write-Through holo ekta **synchronous write strategy** jekhane write request cache er madhyome database e jay, ar duita layer update na howa porjonto caller ke success return kora hoy na.

**Step-by-step mechanism:**
1. Application `cache.writeThrough("product:42", updatedProduct)` call kore.
2. Cache layer (ba unified repository wrapper) age backing database e synchronous `UPSERT` / `UPDATE` execute kore (DB-first order safer, jate DB constraint violation ba rollback hole cache e invalid data na boshe).
3. Database transaction commit confirm korle cache layer same serialized value cache e `SET` kore.
4. Dui operation successful hole application ke `200 OK` return kora hoy.

**Latency & throughput math:**
Dhorun intra-AZ Redis write ney 0.8ms ar PostgreSQL indexed primary-key `UPDATE` ney 8ms (including WAL fsync).
- Direct DB write latency: `~8ms`.
- Write-Through latency: `0.8ms (App -> Cache) + 8ms (DB commit) + 0.8ms (Cache update) ≈ 9.6ms-12ms`.
Jodi cache provider separate network hop hoy (jemon DAX), write latency 15-25% barbe. Kintu er bodole apni ekta boro advantage pan: **write er sathe sathei cache warm thake**.

**Pairing rule:** Write-Through ke prai shob shomoy **Read-Through** (ba Cache-Aside read) er shathe pair kora hoy. Karon write-through diye data cache e rakhlen, kintu read path jodi cache na dekhe, tahole kono labh nai.

**Edge cases:**
- **Cache churn (pollution):** Protiti write cache e dhukche, even if shei record next 30 dine keu ekbaro read korbe na. Memory waste hoy ar hot keys evict hoye jay.
- **Partial failure (split state):** DB commit hoye gelo, kintu tar 2ms por network blip e Redis `SET` fail korlo. Ekhon DB te notun data, kintu cache e purano data theke jete pare! Tai production e Write-Through wrapper ke fail-safe invalidation retry ba bounded TTL rakhte hoy.

### 3.4 Write-Behind (Write-Back)

Write-Behind (hardware CPU cache er bhashay **Write-Back**) holo shobcheye aggressive write-optimization strategy. Ekhane application write kore **shudhu cache e**, ar cache sathe sathe success bole dey. Database update hoy pore, asynchronously, background worker er madhyome.

**Step-by-step mechanism:**
1. Application `cache.writeBehind(key, value)` call kore.
2. Cache memory te value update kore (ar key take ekta `dirty` set ba append-only queue te mark kore) ar ~1ms er moddhe caller ke `ACK` return kore.
3. Background flusher thread/worker duita trigger er jekono ektay flush kore: **time window** (jemon protiti 500ms-5s por) othoba **batch threshold** (jemon 1,000 dirty keys joma hole).
4. Flusher dirty keys gulo ke single bulk SQL query (`INSERT ... ON CONFLICT DO UPDATE` ba batched `UPDATE`) e DB te likhe dey.

**Keno eta write-heavy system e game-changer?**
Dui ta mechanism er jonno:
1. **Write Coalescing:** Ekta viral YouTube video te 1 second e 20,000 view ashlo. Direct DB write hole 20,000 ta row-lock `UPDATE` chalto — PostgreSQL crash korto. Write-Behind e memory te counter 20,000 bar increment hoy, ar 1 second sheshe DB te jay **matro 1 ta query**: `UPDATE videos SET views = views + 20000 WHERE id = 99`. Write amplification 20,000x kome gelo!
2. **Write Batching:** 500 ta alada user er session timestamp update korar jonno 500 ta network round-trip ar 500 ta disk fsync er bodole 1 ta multi-row `UPSERT` transaction e 500 ta row flush hoy — DB throughput 10x-50x bere jay.

**Durability & failure hazards (shobcheye boro risk):**
- **Node crash = data loss:** Flush howar age jodi Redis node OOM-killed hoy ba power loss hoy, tahole buffer e thaka last 5 second er write permanently hariye jabe!
- **Mitigation:** Durability improve korte Redis AOF (`appendfsync everysec`) + replica cluster ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)) othoba durable write-ahead message log hisebe Kafka ([Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)) use kora hoy.
- **Idempotency & ordering:** Background flusher jodi timeout hoye retry kore, tahole same delta duibar apply hoye counter double-count hote pare! Tai flusher ke absolute snapshot (latest value + monotonic version) pathate hoy othoba idempotent batch ID use korte hoy ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).
- **Backpressure:** Database jodi slow hoye jay (jemon migration ba failover er shomoy), dirty queue barote barote cache memory full hoye jete pare. Production Write-Behind e bounded buffer + backpressure policy thaka mandatory.

### 3.5 Write-Around

Write-Around holo Write-Through er thik ulto philosophy: **write korar shomoy cache ke completely bypass koro, shorashori database e likho.**

**Step-by-step mechanism:**
1. Application `DB.insert(record)` ba `DB.update(record)` chalay.
2. Notun record (insert) hole cache touch-i kora hoy na.
3. Existing record (update) hole jodi shei key cache e thakar chance thake, tahole `cache.del(key)` kore stale entry muche dewa hoy (ba short TTL er upor chhere dewa hoy jodi eventual consistency acceptable hoy).
4. Pore jodi kono reader shei record chay, tokhon Cache-Aside ba Read-Through miss hoye DB theke load kore.

**Keno eta dorkar?**
Large-scale system e onek data ache ja **write-once, read-rarely**: audit trails, webhook delivery logs, monthly PDF invoice metadata, sensor telemetry archive, chat message history older than 7 days. Ei data gulo Write-Through diye likhle cache er 80% memory cold data diye bhore jabe ar truly hot keys evict hoye jabe. Write-Around cache ke clean rakhe, hit ratio 95%+ e dhore rakhe.

**Trade-off:** Jodi kono user data write korar 100ms porei sheta read kore (jemon user ekta comment post kore sathe sathe page reload dilo), tahole prothom read ta guaranteed cache miss hobe ar DB hit korbe.

### 3.6 Refresh-Ahead

Refresh-Ahead (predictive pre-fetching) er goal holo **hot keys er jonno cache miss latency zero te namiye ana**. Standard TTL-based cache e ekta hot key protiti 60 second por expire hoy, ar expire howar sathe sathe prothom user (ba 500 concurrent user!) 40ms DB latency face kore.

**Step-by-step mechanism:**
1. Cache entry r shathe tar original TTL (dhorun `TTL = 60s`) ar **refresh-ahead factor** (dhorun `0.8`, mane remaining TTL 20% = `12s` er niche namle trigger hobe) set kora thake.
2. `t = 0s` e key populate hoy (`remaining = 60s`).
3. `t = 49s` e ekta read request ashe. Cache dekhe `remaining = 11s < 12s`.
4. Cache **sathe sathe current cached value return kore** (~1ms, user kono delay feel kore na).
5. Same shomoy cache background e ekta **asynchronous single-flight refresh** launch kore DB theke fresh data ante.
6. DB theke fresh value ashle cache key ta notun `TTL = 60s` diye overwrite hoye jay.

**Keno eta smart?**
Jodi kono key thanda hoye jay (mane last 12 second e keu ar request kore nai), tahole kono background refresh fire hoy na — key ta naturally expire hoye memory free kore dey. Ar je key ta truly hot (every second hit hocche), sheta kokhonoi user-facing miss hoy na!

HTTP layer eo thik ei concept tai `Cache-Control: max-age=60, stale-while-revalidate=30` hisebe kaaj kore ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)), ar probabilistic variant (XFetch) amra [Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes) e dekhi.

### 3.7 Consistency Implications Across All Six Strategies

Caching mane-i holo apni **ekta data r dui ta copy** rakhchen (Database + Cache). Distributed systems e dui copy thaklei consistency trade-off ashbe ([Consistency Models](/track-09-distributed-systems/03-consistency-models)). Nicher 4 ta dimension protiti strategy te kivabe behave kore ta bojha interview ar production — duitar jonnoi critical:

1. **Staleness Window:**
   - **Write-Through + Read-Through:** Lowest staleness (near-zero under single writer), karon protiti write cache update korei return kore.
   - **Cache-Aside + Delete on Write:** Short staleness window (milliseconds during race conditions), ar jodi `DEL` fail kore tobe TTL porjonto bounded staleness.
   - **Write-Around (without delete):** Full TTL duration porjonto stale read hote pare.
   - **Refresh-Ahead:** Refresh window er bhitore (ar DB update howar por next refresh porjonto) slightly stale data serve kore, kintu latency constant thake.
   - **Write-Behind:** Cache e thaka data DB er cheye **ahead** thake! Mane jodi onno kono microservice ba analytics BI tool direct PostgreSQL query kore, shey purano data dekhbe (DB is stale relative to cache!).

2. **Read-Your-Own-Writes (RYOW):**
   - User profile name update korlo ar sathe sathe refresh dilo. **Write-Through** e RYOW naturally guaranteed (jodi same cache cluster theke read kore).
   - **Cache-Aside** e DB Primary te write kore cache `DEL` korle RYOW kaaj kore — kintu jodi miss er por apnar app **Read Replica** theke query kore ar replica te 200ms replication lag thake ([Replication](/track-05-database-internals-scaling/02-replication)), tahole replica theke purano row ene abar cache e boshiye debe!
   - **Write-Behind** e cache er madhyome read korle RYOW thake, kintu cache node crash hole user je write ta "saved" dekhechilo sheta gayeb hoye jete pare (violating durability).

3. **The Dual-Write Atomicity Problem:**
   Redis ar PostgreSQL ekta single ACID transaction share kore na ([Transactions, ACID & Isolation Levels](/track-04-relational-databases/03-transactions-and-isolation)). Tai Write-Through ba Cache-Aside write path e duita independent network call thake: `DB write` ar `Cache write/delete`. Jekono ekta fail hole inconsistency toiri hoy.
   - **Rule of thumb:** Always treat the database as the source of truth (write DB first, then update/delete cache), always set a finite TTL as a safety net, ar mission-critical data r jonno Transactional Outbox + CDC (Debezium -> Kafka -> Cache updater) use korun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

4. **Crash Durability:**
   - Cache-Aside, Read-Through, Write-Through, Write-Around, Refresh-Ahead — ei 5 tay database WAL commit howar porei write acknowledged hoy, tai cache crash korleo **zero committed data loss**.
   - Shudhu **Write-Behind** e durability trade off kora hoy throughput er jonno. Ejonno banking ledger, order checkout, ba inventory reservation e kokhono Write-Behind use kora jabe na.

```mermaid
flowchart LR
  S["Write Arrives"] --> Q1{"Can you lose last few seconds of writes on crash?"}
  Q1 -->|"Yes (counters, telemetry)"| WB["Write-Behind (Async Batch)"]
  Q1 -->|"No (orders, profiles, prices)"| Q2{"Will new writes be read immediately & often?"}
  Q2 -->|"No (logs, archives, bulk)"| WA["Write-Around"]
  Q2 -->|"Yes"| Q3{"Need lowest staleness & uniform cache proxy?"}
  Q3 -->|"Yes"| WT["Write-Through + Read-Through"]
  Q3 -->|"No (general API, flexible DTOs)"| CA["Cache-Aside + Delete on Write"]
```

## 4. Practical Examples (Code / SQL / Config)

Niche choyta caching strategy-r production-style implementation dewa holo — TypeScript (Node.js 20+ with `ioredis` + `pg` interfaces) ar Go (1.22+) e. Protiti example e explicit timeout, error handling, named constants, ar concurrency safety include kora ache.

### 4.1 Cache-Aside & Write-Around (TypeScript)

Ekhane ekta `ProductCatalogService` ache je product read er jonno **Cache-Aside** (graceful fallback shoho — Redis down holeo DB theke serve korbe), price update e **DB-first + Cache Delete**, ar order audit log er jonno **Write-Around** use kore jate cold log data cache pollute na kore.

```ts
import type { Redis } from "ioredis";
import type { Pool } from "pg";

const PRODUCT_CACHE_TTL_SEC = 300;
const PRODUCT_CACHE_JITTER_MAX_SEC = 30;
const CACHE_OP_TIMEOUT_MS = 150;
const CACHE_KEY_PREFIX = "catalog:v1:product:";

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  updatedAt: string;
}

export interface AuditLogEntry {
  entityId: string;
  action: string;
  actorId: string;
  payloadJson: string;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Cache operation timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ProductCatalogService {
  constructor(
    private readonly redis: Redis,
    private readonly db: Pool,
  ) {}

  // PATTERN 1: Cache-Aside (Lazy Loading) on reads
  async getProductById(productId: string): Promise<Product | null> {
    const cacheKey = `${CACHE_KEY_PREFIX}${productId}`;

    // Step 1: Attempt cache read with a strict timeout; degrade gracefully on Redis failure
    try {
      const cached = await withTimeout(this.redis.get(cacheKey), CACHE_OP_TIMEOUT_MS);
      if (cached !== null) {
        return JSON.parse(cached) as Product;
      }
    } catch (err) {
      console.warn("[cache-aside] Redis read failed, falling back to DB", { productId, err });
    }

    // Step 2: Cache miss -> query primary database
    const result = await this.db.query<Product>(
      `SELECT id, name, price_cents AS "priceCents", updated_at AS "updatedAt"
       FROM products
       WHERE id = $1`,
      [productId],
    );

    const product = result.rows[0] ?? null;
    if (!product) {
      return null;
    }

    // Step 3: Populate cache with TTL + jitter to avoid synchronized expiry
    const jitter = Math.floor(Math.random() * PRODUCT_CACHE_JITTER_MAX_SEC);
    const ttlSeconds = PRODUCT_CACHE_TTL_SEC + jitter;
    try {
      await withTimeout(
        this.redis.set(cacheKey, JSON.stringify(product), "EX", ttlSeconds),
        CACHE_OP_TIMEOUT_MS,
      );
    } catch (err) {
      // Never fail the user read because cache population failed
      console.warn("[cache-aside] Redis populate failed", { productId, err });
    }

    return product;
  }

  // Cache-Aside write path: commit DB first, then delete cache key
  async updateProductPrice(productId: string, newPriceCents: number): Promise<void> {
    if (newPriceCents < 0) {
      throw new Error(`Invalid priceCents: ${newPriceCents}`);
    }

    const updated = await this.db.query(
      `UPDATE products
       SET price_cents = $1, updated_at = NOW()
       WHERE id = $2`,
      [newPriceCents, productId],
    );

    if (updated.rowCount === 0) {
      throw new Error(`Product not found: ${productId}`);
    }

    const cacheKey = `${CACHE_KEY_PREFIX}${productId}`;
    try {
      await withTimeout(this.redis.del(cacheKey), CACHE_OP_TIMEOUT_MS);
    } catch (err) {
      // Bounded TTL limits staleness; emit metric/alert in production for retry worker
      console.error("[cache-aside] Cache invalidation failed after DB commit", { productId, err });
    }
  }

  // PATTERN 5: Write-Around for write-once, read-rarely audit records
  async recordAuditLog(entry: AuditLogEntry): Promise<void> {
    // Bypass Redis completely so cold audit rows never evict hot product entries
    await this.db.query(
      `INSERT INTO product_audit_logs (entity_id, action, actor_id, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [entry.entityId, entry.action, entry.actorId, entry.payloadJson],
    );
  }
}
```

**Code walkthrough (Banglish):**
- `getProductById` e Redis call `150ms` timeout er bhitore wrap kora hoyeche. Redis slow ba down hole request hang hoye thake na — log kore directly PostgreSQL theke data niye ashe.
- `PRODUCT_CACHE_JITTER_MAX_SEC` (0-30s random jitter) jog kora hoyeche jate 10,000 product ek-i second e expire hoye DB crush na kore.
- `updateProductPrice` e age PostgreSQL commit hoy, tarpor `redis.del` chole — `redis.set` na. Karon dui concurrent update er moddhe `DEL` korle stale overwrite er risk onek kome.
- `recordAuditLog` purotai **Write-Around**: Redis touch-i kore na, tai hot catalog memory safe thake.

### 4.2 Read-Through & Write-Through Provider (TypeScript)

Ekhane ekta reusable `ThroughCache<T>` abstraction dekhabo. Application shudhu `cache.get(id)` ar `cache.put(id, value)` call kore — database backing store er loading ar synchronous write-through coordination cache provider nijei handle kore. Read-Through e **in-flight request coalescing** (`inFlightLoads`) add kora hoyeche jate same key er concurrent miss e matro 1 ta DB query chole.

```ts
import type { Redis } from "ioredis";

const DEFAULT_TTL_SECONDS = 600;

export interface BackingStore<T> {
  load(key: string): Promise<T | null>;
  save(key: string, value: T): Promise<void>;
}

export class ThroughCache<T> {
  // Coalesces concurrent misses for the same key within this process (single-flight)
  private readonly inFlightLoads = new Map<string, Promise<T | null>>();

  constructor(
    private readonly redis: Redis,
    private readonly store: BackingStore<T>,
    private readonly namespace: string,
    private readonly ttlSeconds: number = DEFAULT_TTL_SECONDS,
  ) {}

  private formatKey(key: string): string {
    return `${this.namespace}:${key}`;
  }

  // PATTERN 2: Read-Through with single-flight miss coalescing
  async get(key: string): Promise<T | null> {
    const redisKey = this.formatKey(key);
    const cached = await this.redis.get(redisKey);
    if (cached !== null) {
      return JSON.parse(cached) as T;
    }

    // Reuse an already running DB load for the same key to prevent stampedes
    const existingLoad = this.inFlightLoads.get(key);
    if (existingLoad) {
      return existingLoad;
    }

    const loadPromise = (async (): Promise<T | null> => {
      const fresh = await this.store.load(key);
      if (fresh !== null) {
        await this.redis.set(redisKey, JSON.stringify(fresh), "EX", this.ttlSeconds);
      }
      return fresh;
    })();

    this.inFlightLoads.set(key, loadPromise);
    try {
      return await loadPromise;
    } finally {
      this.inFlightLoads.delete(key);
    }
  }

  // PATTERN 3: Write-Through (synchronous DB commit + cache update)
  async put(key: string, value: T): Promise<void> {
    const redisKey = this.formatKey(key);

    // Step 1: Persist to source of truth first; abort if DB rejects/fails
    await this.store.save(key, value);

    // Step 2: Synchronously update cache so immediate reads are warm and consistent
    try {
      await this.redis.set(redisKey, JSON.stringify(value), "EX", this.ttlSeconds);
    } catch (err) {
      // If cache set fails after DB commit, attempt delete to avoid serving stale value
      await this.redis.del(redisKey).catch(() => undefined);
      console.error("[write-through] Cache update failed after DB write", { key, err });
      throw err;
    }
  }
}
```

**Code walkthrough (Banglish):**
- Caller service ke ar DB client inject korte hoy na — shey shudhu `userProfileCache.get(userId)` ar `userProfileCache.put(userId, profile)` call kore.
- `inFlightLoads` map ta ekta lightweight single-flight lock: ekta hot profile miss hole same Node.js process e 200 ta concurrent request ashleo DB query jabe matro **1 bar**.
- `put()` e **DB-first** order follow kora hoyeche. Jodi DB unique constraint error ba deadlock dey, tahole cache dirty hoy na. Ar jodi DB commit hoye Redis `SET` fail kore, catch block best-effort `DEL` kore stale entry muche dewar chesta kore.

### 4.3 Write-Behind Coalescing Flusher (Go 1.22+)

High-throughput counter (jemon video view count ba ad impression) e protiti event e PostgreSQL update kora osombhob. Niche Go e ekta production-grade **Write-Behind** buffer dekhano holo: memory te protiti key er delta coalesce hoy, ar protiti `2s` por othoba `500` unique dirty key joma hole ekta single batched PostgreSQL `INSERT ... ON CONFLICT DO UPDATE` e flush hoy. Graceful shutdown (`Close`) e baki data flush kore process bondho hoy.

```go
package cache

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"
)

const (
	flushInterval    = 2 * time.Second
	maxBatchSize     = 500
	maxBufferedKeys  = 50_000 // Backpressure ceiling to prevent OOM
	flushOpTimeout   = 5 * time.Second
)

var ErrBufferFull = errors.New("write-behind buffer capacity exceeded")

// BatchStore abstracts the batched PostgreSQL UPSERT call.
// Example SQL:
// INSERT INTO video_stats (video_id, views)
// SELECT * FROM unnest($1::text[], $2::bigint[])
// ON CONFLICT (video_id) DO UPDATE SET views = video_stats.views + EXCLUDED.views;
type BatchStore interface {
	FlushDeltas(ctx context.Context, deltas map[string]int64) error
}

// WriteBehindCounter coalesces rapid increments in memory and flushes asynchronously.
type WriteBehindCounter struct {
	mu      sync.Mutex
	dirty   map[string]int64
	store   BatchStore
	logger  *slog.Logger
	trigger chan struct{}
	stopCh  chan struct{}
	wg      sync.WaitGroup
}

func NewWriteBehindCounter(store BatchStore, logger *slog.Logger) *WriteBehindCounter {
	w := &WriteBehindCounter{
		dirty:   make(map[string]int64, maxBatchSize),
		store:   store,
		logger:  logger,
		trigger: make(chan struct{}, 1),
		stopCh:  make(chan struct{}),
	}
	w.wg.Add(1)
	go w.runFlusher()
	return w
}

// PATTERN 4: Write-Behind (Write-Back) fast path (< 1 microsecond in memory)
func (w *WriteBehindCounter) Increment(videoID string, delta int64) error {
	w.mu.Lock()
	if _, exists := w.dirty[videoID]; !exists && len(w.dirty) >= maxBufferedKeys {
		w.mu.Unlock()
		return ErrBufferFull
	}
	w.dirty[videoID] += delta
	shouldTrigger := len(w.dirty) >= maxBatchSize
	w.mu.Unlock()

	if shouldTrigger {
		select {
		case w.trigger <- struct{}{}:
		default: // Flush signal already queued
		}
	}
	return nil
}

func (w *WriteBehindCounter) runFlusher() {
	defer w.wg.Done()
	ticker := time.NewTicker(flushInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			w.flushOnce()
		case <-w.trigger:
			w.flushOnce()
		case <-w.stopCh:
			w.flushOnce() // Final drain before shutdown
			return
		}
	}
}

func (w *WriteBehindCounter) flushOnce() {
	// Swap map under lock so writers are never blocked during DB I/O
	w.mu.Lock()
	if len(w.dirty) == 0 {
		w.mu.Unlock()
		return
	}
	batch := w.dirty
	w.dirty = make(map[string]int64, maxBatchSize)
	w.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), flushOpTimeout)
	defer cancel()

	if err := w.store.FlushDeltas(ctx, batch); err != nil {
		w.logger.Error("write-behind flush failed; re-queuing deltas",
			slog.Int("keys", len(batch)),
			slog.Any("err", err),
		)
		// Merge failed batch back so increments are not silently dropped while process is alive
		w.requeue(batch)
	}
}

func (w *WriteBehindCounter) requeue(failed map[string]int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for id, delta := range failed {
		if len(w.dirty) >= maxBufferedKeys {
			w.logger.Error("dropping delta due to backpressure ceiling", slog.String("videoID", id))
			continue
		}
		w.dirty[id] += delta
	}
}

// Close flushes remaining buffered writes gracefully on SIGTERM.
func (w *WriteBehindCounter) Close() error {
	close(w.stopCh)
	w.wg.Wait()
	w.mu.Lock()
	remaining := len(w.dirty)
	w.mu.Unlock()
	if remaining > 0 {
		return fmt.Errorf("shutdown completed with %d unflushed keys", remaining)
	}
	return nil
}
```

**Code walkthrough (Banglish):**
- **Map swap trick:** `flushOnce()` lock dhore shudhu pointer swap kore (`batch := w.dirty; w.dirty = make(...)`) ar lock chhere dey. Ete DB flush e 50ms lagleo incoming `Increment()` call gulo 1 microsecond er beshi block hoy na.
- **Backpressure (`maxBufferedKeys = 50_000`):** DB 5 minute down thakle memory infinitely bere pod OOM-kill hobe na; `ErrBufferFull` return kore caller ke load shed korar signal debe.
- **Failure recovery + SIGTERM drain:** DB temporarily fail korle `requeue()` delta gulo abar buffer e jog kore dey, ar Kubernetes pod stop korar shomoy `Close()` last batch flush kore dey. Kintu mone rakhben: sudden `SIGKILL` ba hardware crash e RAM e thaka last 2 second er data harabei — eta Write-Behind er fundamental trade-off.

### 4.4 Refresh-Ahead Wrapper (TypeScript + Redis Pipeline)

Hot config ba homepage feed er jonno **Refresh-Ahead** kivabe banate hoy dekhun. Ekta single Redis pipeline e `GET` ar `PTTL` (remaining milliseconds) eksathe ana hoy jate extra network round-trip na lage. Remaining TTL 20% er niche namlei current data return hoye jay, ar background e deduplicated refresh chole.

```ts
import type { Redis } from "ioredis";

const REFRESH_THRESHOLD_RATIO = 0.2; // Refresh when <= 20% of TTL remains
const REFRESH_TIMEOUT_MS = 2_000;

export class RefreshAheadCache<T> {
  // Tracks keys currently refreshing in background to avoid duplicate DB calls
  private readonly refreshingKeys = new Set<string>();

  constructor(
    private readonly redis: Redis,
    private readonly loader: (key: string) => Promise<T | null>,
    private readonly ttlMs: number,
  ) {}

  // PATTERN 6: Refresh-Ahead for latency-sensitive hot keys
  async get(key: string): Promise<T | null> {
    // Pipeline GET + PTTL into one network round-trip (~1ms)
    const pipeline = this.redis.pipeline();
    pipeline.get(key);
    pipeline.pttl(key);
    const results = await pipeline.exec();

    const rawValue = results?.[0]?.[1] as string | null | undefined;
    const remainingMs = (results?.[1]?.[1] as number | undefined) ?? -2;

    if (rawValue !== null && rawValue !== undefined) {
      const refreshThresholdMs = this.ttlMs * REFRESH_THRESHOLD_RATIO;
      if (remainingMs > 0 && remainingMs <= refreshThresholdMs) {
        this.triggerBackgroundRefresh(key);
      }
      return JSON.parse(rawValue) as T;
    }

    // Cold miss: load synchronously so caller receives data
    const fresh = await this.loader(key);
    if (fresh !== null) {
      await this.redis.set(key, JSON.stringify(fresh), "PX", this.ttlMs);
    }
    return fresh;
  }

  private triggerBackgroundRefresh(key: string): void {
    if (this.refreshingKeys.has(key)) {
      return; // Another request already scheduled the background refresh
    }
    this.refreshingKeys.add(key);

    void (async () => {
      try {
        const fresh = await Promise.race([
          this.loader(key),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("refresh timeout")), REFRESH_TIMEOUT_MS),
          ),
        ]);
        if (fresh !== null) {
          await this.redis.set(key, JSON.stringify(fresh), "PX", this.ttlMs);
        }
      } catch (err) {
        // Keep serving existing cached value until hard TTL expires
        console.warn("[refresh-ahead] Background refresh failed", { key, err });
      } finally {
        this.refreshingKeys.delete(key);
      }
    })();
  }
}
```

**Code walkthrough (Banglish):**
- `redis.pipeline()` diye `GET` ar `PTTL` ek round-trip e ana hoyeche — latency overhead practically zero.
- `ttlMs = 60_000` hole `refreshThresholdMs = 12_000`. Mane 48 second par howar por prothom read ashlei user 1ms e answer pabe, ar background e fresh copy load hoye TTL abar 60s e reset hoye jabe.
- `refreshingKeys` set ensure kore je last 12 second e 500 request ashleo background DB refresh fire hobe shudhu **1 bar**.

## 5. System Designer's Trade-offs

Kono ekta "best" caching strategy nei — apnar read:write ratio, latency SLO ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)), ar data-loss tolerance decide korbe kon strategy choose korben.

| Strategy | Primary Path | Read Latency (Hit / Miss) | Write Latency | Consistency & Staleness | Data Loss Risk | Cache Pollution Risk | Best Fit Workload |
|---|---|---|---|---|---|---|---|
| **Cache-Aside** | Read (App-managed) | ~1ms / ~15-30ms | Direct DB + DEL (~10ms) | Eventual; bounded by TTL + race window | None (DB committed) | Low (lazy load only) | General read-heavy web APIs, product catalogs, user profiles |
| **Read-Through** | Read (Cache-managed) | ~1ms / ~15-30ms | Paired with Write-Through/Around | Same as Cache-Aside; built-in coalescing | None | Low (lazy load only) | Multi-service apps wanting uniform cache proxy (DAX, Caffeine) |
| **Write-Through** | Write (Sync) | ~1ms (usually warm) | Higher (~12-25ms, 2 hops) | Strongest RYOW; near-zero staleness | None (DB committed) | High (all writes cached) | Read-after-write critical state, session stores, config tables |
| **Write-Behind** | Write (Async) | ~1ms (warm) | Lowest (~1-2ms) | Cache ahead of DB; DB readers see stale | High on crash before flush | Medium-High | View/like counters, IoT telemetry, real-time analytics, gaming state |
| **Write-Around** | Write (Bypass) | ~1ms / ~15-30ms | Direct DB (~8-15ms) | Stale until TTL unless paired with DEL | None (DB committed) | Lowest (zero write noise) | Audit logs, order history, bulk imports, archival records |
| **Refresh-Ahead** | Read (Proactive) | ~1ms (p99 flat) / rare miss | Paired with DB write | Slightly stale inside refresh window | None | Low (only hot keys refreshed) | Predictably hot keys (homepage, exchange rates, feature flags) |

**Real-world combination rule:** Production e read ar write strategy ke pair kore use kora hoy:
- **Most common default:** `Cache-Aside (Reads)` + `DB Write + Cache Delete (Writes)`.
- **Strict read-after-write:** `Read-Through` + `Write-Through`.
- **High-write, low-read archive:** `Cache-Aside` + `Write-Around`.
- **Ultra-low p99 on hot catalog:** `Refresh-Ahead` + `Write-Around / CDC invalidation`.

**When to use**
- **Cache-Aside:** Default choice jokhon apnar read:write ratio 10:1 ba beshi, data shape complex (joined DTOs), ar Redis down holeo graceful DB fallback dorkar.
- **Read-Through + Write-Through:** Jokhon onek service ek-i key-value entity read/write kore, write er sathe sathe fresh read dorkar, ar apni managed proxy (jemon DynamoDB DAX) use korchen.
- **Write-Behind:** Jokhon write throughput database capacity chhariye geche (50k+ writes/sec), multiple updates coalesce kora jay, ar rare crash e koyek second er data loss business accept kore.
- **Write-Around:** Jokhon data write hoy onek beshi kintu read hoy khub kom (logs, receipts, bulk ETL), ar hot cache memory bachano priority.
- **Refresh-Ahead:** Jokhon hot keys er p99 latency strict (jemon under 5ms) ar TTL expiry spike (thundering herd) purotai eliminate korte chan.

**When NOT to use**
- **Write-Behind:** Financial transaction, payment balance, ticket seat inventory, ba legal compliance record e **kokhono** use korben na — ekta crash e money ba booking hariye jabe.
- **Write-Through:** Heavy bulk-insert pipeline ba rarely-read log table e use korben na — cache memory useless data diye bhore giye hot traffic slow kore debe.
- **Refresh-Ahead:** Massive long-tail keyspace (100M keys jekhane protiti key ghontay 1 bar hit hoy) e use korben na — unnecessary background query DB ke flood korbe.
- **Cache-Aside without TTL:** Kono key TTL chhara cache e rakhben na — ekta failed invalidation forever stale data serve korbe.

**Pros**
- Read latency 10x-100x komay ar database CPU 70-95% porjonto relieve kore.
- Write-Behind diye write-heavy workload e database scaling cost dramatically komano jay.
- Read ar write strategy mix-and-match kore protiti entity (product vs view count vs audit log) er jonno tailored behavior pawa jay.

**Cons**
- Dual-write failure, concurrency race condition, ar stale-data debugging system complexity onek bariye dey.
- RAM disk er cheye 20x-50x expensive — wrong strategy (jemon Write-Through on cold data) cloud bill double kore dey.
- Cache failure mode (cold start, stampede) properly handle na korle cache outage puro database ke niye dobe.

**Alternatives**
- **Database Read Replicas + Connection Pooling:** Jodi apnar bottleneck shudhu read throughput hoy ar 10-20ms query latency acceptable hoy, tahole cache er consistency complexity na niye PostgreSQL read replica add kora onek simple ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Materialized Views / CQRS Read Models:** Complex aggregation query r jonno Redis cache maintain korar cheye pre-computed read table ba CQRS projection onek reliable ([CQRS & Event Sourcing](/track-10-architecture-patterns/05-cqrs-event-sourcing)).
- **HTTP & CDN Edge Caching:** Public ba semi-static API response er jonno app-level Redis er age CDN + `stale-while-revalidate` boshale origin traffic 90% porjonto kome jay ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Dual-Write Invalidation Failure Causing Indefinite Stale Reads
- **Symptom:** Admin user er subscription plan "Free" theke "Pro" korlo, PostgreSQL e updated, kintu user next 6 ghonta dhore "Upgrade to Pro" paywall dekhche.
- **Root cause:** Application DB commit korar por `redis.del("user:42:plan")` call korlo, shei muhurte transient network blip e Redis command fail korlo. Key tar TTL chilo 24 hours (ba infinite), ar kono retry ba CDC pipeline chilo na.
- **Fix:** Protiti cached key te realistic bounded TTL + random jitter set korun (jemon 5-15 minute). Critical state (permissions, pricing, auth flags) er jonno app-level `DEL` er upor bhorsha na kore Transactional Outbox + CDC diye reliable cache invalidation chalun ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).

### Pitfall 2: Silent Data Loss in Write-Behind During Pod Restart or OOM
- **Symptom:** Ekta gaming leaderboard / view-counter service deploy korar por dekha gelo last 10 second er 120,000 event count harai gese.
- **Root cause:** Write-Behind buffer process memory te (ba persistence-less Redis e) dirty writes dhore rekhechilo. Kubernetes rolling deploy e `SIGTERM` handler chilo na, ba container OOM-killed hoye `SIGKILL` kheyeche — flush howar agei process mortey baki writes gayeb.
- **Fix:** Process-local Write-Behind e always `SIGTERM` graceful shutdown hook diye final `Close()` flush korun. Higher durability lagle buffer take Redis AOF (`everysec`) ba Apache Kafka topic e rakhun, ar financial/transactional state e Write-Behind avoid korun.

### Pitfall 3: Write-Through Cache Pollution Evicting Hot Production Keys
- **Symptom:** Protiti raat 3 tay nightly invoice generation job cholar 10 minute porei website er API p99 latency 40ms theke 480ms e jump kore ar Redis hit ratio 96% theke 39% e neme jay.
- **Root cause:** Invoice service same shared Redis cluster e **Write-Through** pattern diye 800,000 notun invoice cache e likhche. 4GB Redis memory full hoye LRU eviction hot homepage ar product catalog keys gulo ber kore dicche.
- **Fix:** Archival, batch, ar bulk-write workflow ke **Write-Around** e shift korun jate tara cache bypass kore. Jodi alada domain e Write-Through lagbei, tahole cache cluster/namespace isolate korun jate batch job hot user traffic ke evict na kore.

### Pitfall 4: Read Replica Lag Poisoning Cache-Aside With Stale Data
- **Symptom:** User nijeder bio edit kore "Save" click korlo, 200 OK pelo, kintu page reload dile abar purano bio dekhe — ar shei purano bio next 10 minute dhore stuck hoye thake!
- **Root cause:** Write path Primary DB te update kore Redis key `DEL` korlo. 50ms por reload request cache miss korlo, ar read path load-balanced **Read Replica** (jar replication lag 250ms) theke purano bio pore Redis e 10-minute TTL shoho `SET` kore dilo!
- **Fix:** Cache miss handler ke always Primary DB theke read korte din (hit ratio 95%+ hole primary er 5% miss load easily handle hoy), othoba short-lived "recently written" routing flag diye write er por 5 second primary theke read korun, othoba Write-Through use korun.

### Pitfall 5: Misconfigured Refresh-Ahead Amplifying Database Load
- **Symptom:** Refresh-Ahead enable korar por p99 latency komlo thik-i, kintu database QPS 3x bere gelo.
- **Root cause:** Engineer 50% refresh threshold diye puro 5-million key catalog e Refresh-Ahead on kore diyeche, ar background refresh e deduplication lock chilo na. Ete semi-warm keys gulo expire howar onek agei bar bar refresh hocchilo, ar ek-i key te multiple node theke parallel DB query jacchilo.
- **Fix:** Refresh-Ahead shudhu top hot keys e restrict korun, threshold tight rakhun (remaining TTL 10-20%), in-process deduplication (or distributed lease) lagan, ar background refresh worker pool e strict concurrency limit set korun.

### 1-Minute Cheat Sheet

- **Cache-Aside (Lazy Loading):** Default general-purpose strategy; app checks cache -> misses -> queries DB -> populates cache; writes commit DB first, then `DEL` cache.
- **Read-Through:** Cache library/proxy owns DB loading on miss; keeps service code clean and naturally supports single-flight request coalescing.
- **Write-Through:** Synchronous DB + cache write; gives warm cache and strongest Read-Your-Own-Writes, at the cost of higher write latency and potential cache pollution.
- **Write-Behind (Write-Back):** Write to cache fast (~1ms), flush asynchronously to DB in coalesced batches; massive write throughput gain, but risks data loss on crash before flush.
- **Write-Around:** Writes go straight to DB bypassing cache; prevents write-once/read-rarely data (logs, archives, bulk imports) from evicting hot keys.
- **Refresh-Ahead:** Proactively refreshes hot keys in the background before TTL expiry (e.g., at <= 20% remaining TTL), keeping p99 read latency flat.
- **Delete > Overwrite on Cache-Aside Writes:** Deleting a key after DB commit avoids out-of-order concurrent overwrites leaving stale values stuck in cache.
- **Never skip TTLs:** Even with explicit invalidation or Write-Through, always set a finite TTL + random jitter as a safety net against dual-write partial failures.
- **Never read from lagged Read Replicas on cache miss:** A stale replica read after a write will re-poison your cache for the entire TTL duration.
- **Mix strategies per entity:** Use Cache-Aside for product catalogs, Write-Behind for view counters, Write-Around for audit logs, and Refresh-Ahead for homepage configs — never force one pattern across an entire system.
