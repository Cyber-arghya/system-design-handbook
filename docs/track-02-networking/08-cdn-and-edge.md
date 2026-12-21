---
title: "CDNs & Edge Computing"
description: "Push vs pull CDNs, PoPs and Anycast routing, cache keys, purge strategies, origin shielding, signed URLs, edge compute, and dynamic content acceleration."
---

# CDNs & Edge Computing

> Alor goti (speed of light) amra barate parbo na — tai server ke user er kache niye jete hoy. Ei module e amra dekhbo kivabe CDN ar Edge Computing global latency 300ms theke 20ms e namiye ane, origin ke banchay, ar user er door-step e code run kore.

**Prerequisites:** [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform er shob server AWS `us-east-1` (Virginia, USA) te host kora. Apnar ekjon customer Dhaka theke apnar homepage khullo. Ekta single network round-trip (RTT) Dhaka theke Virginia te jete ar firte fiber-optic cable e physics er niyom onujayi prai **220ms–260ms** shomoy ney — karon glass fiber e alor goti vacuum er tulonay prai 31% kom (~200,000 km/sec), tar upor submarine cable gulo shorol rekha borabor jay na, ar router-to-router switching delay jog hoy ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)).

Ekhon hishab korun ekta plain HTTPS page load korte koto RTT lage:

1. **TCP 3-way handshake:** 1 RTT (~240ms)
2. **TLS 1.3 handshake:** 1 RTT (~240ms; TLS 1.2 hole 2 RTT = ~480ms)
3. **HTML GET request:** 1 RTT (~240ms)
4. **HTML parse kore CSS, JS bundle, hero image fetch:** aro 1–2 RTT (~240ms–480ms)

Server er CPU jodi **1ms** e response ready koreo dey, tao Dhaka er user tar screen e prothom pixel dekhte **1 second er beshi** wait korche! Ar shudhu latency na — dhorun apnar flash sale e 100,000 user eksathe 2 MB er hero banner ar JS bundle download korche:

- **Bandwidth bottleneck:** 100,000 × 2 MB = 200 GB traffic ekta single origin theke ber korte gele apnar origin NIC saturate hoye jabe.
- **Cloud egress bill shock:** AWS S3 ba EC2 theke direct internet egress prai $0.09/GB — 100 TB monthly media transfer e shudhu egress bill-i ~$9,000!
- **Availability risk:** Ekta viral spike ba volumetric DDoS attack straight apnar origin load balancer ke down kore dibe.

Ekta simple analogy bhabun: **central factory vs local neighborhood convenience store**. Apnar jodi ekta biscuit lagto ar tar jonno Dhaka theke Gazipur er factory te jete hoto, tahole rastay 3 ghonta nosto hoto ar factory gate e lakh lakh manush er jam lagto. Er poriborte factory truck diye shob neighbourhood er dokane biscuit stock kore rakhe. Apni pasher dokan theke 2 minute e kine anen — **CDN (Content Delivery Network)** thik ei kaaj tai internet er jonno kore.

**Edge Computing** ei idea ke ek dhap aage niye jay: local dokan shudhu ready-made biscuit (static cache) bikri kore na, chhoto microwave ar counter o rakhe jate apnar jonno instant coffee (auth check, A/B test routing, geo-redirect, personalized HTML fragment) okhanei baniye dite pare — factory te call korar dorkar nei.

Real world e Netflix er global video traffic er 90%+ ISP er bhitore boshano Open Connect appliances theke serve hoy, Cloudflare er 330+ city te Point of Presence (PoP) ache jekhane millisecond er bhitore request terminate hoy, ar Shopify, Discord, Stripe er moto company gulo static asset, DDoS mitigation, ar lightweight edge logic er jonno CDN ke frontend er prothom shield hisebe use kore.

## 2. Architecture & Visual Diagram

Nicher diagram ta ekta modern production CDN architecture dekhache — jekhane Anycast routing, Edge PoPs (local cache + edge compute), Tiered Origin Shield, ar Dynamic Content Acceleration (DCA) eksathe kaaj kore.

```mermaid
flowchart LR
  U1["User (Dhaka)"] --> ANY["BGP Anycast IP"]
  U2["User (London)"] --> ANY
  U3["User (Tokyo)"] --> ANY

  ANY --> POP1["Edge PoP (Singapore)"]
  ANY --> POP2["Edge PoP (London)"]
  ANY --> POP3["Edge PoP (Tokyo)"]

  subgraph EDGE["Edge PoP Internals"]
    TLS["TLS Termination + WAF"]
    WORK["Edge Compute (Worker)"]
    L1[("L1 Edge Cache (NVMe/RAM)")]
    TLS --> WORK
    WORK --> L1
  end

  POP1 -. "internals" .-> EDGE

  POP1 -- "Cache Miss (Static)" --> SHIELD["Origin Shield PoP (L2 Cache + Coalescing)"]
  POP2 -- "Cache Miss (Static)" --> SHIELD
  POP3 -- "Cache Miss (Static)" --> SHIELD

  POP1 -- "Uncacheable API (Private Backbone DCA)" --> LB["Origin Load Balancer"]

  SHIELD -- "Single Coalesced Fetch" --> LB
  SHIELD -- "Media Fetch (OAC)" --> S3[("Object Storage (S3)")]
  LB --> API["Origin API Cluster"]
```

**Diagram walkthrough:**

- **BGP Anycast IP:** Dhaka, London, ar Tokyo er shob user eki IP address e connect kore, kintu Border Gateway Protocol (BGP) network-layer routing protiti user ke topologically shobcheye kacher healthy Edge PoP e pathay.
- **Edge PoP Internals:** Protiti PoP e prothom e TCP ar TLS terminate hoy (15–30ms RTT), tarpor WAF malicious traffic filter kore, **Edge Compute** lightweight logic (auth token validation, cache key rewrite, geo header injection) chalay, ar **L1 Edge Cache** theke HIT hole direct user ke response pherot dey.
- **Origin Shield (L2 Cache):** L1 e cache miss hole 300 ta PoP direct origin ke hit kore na. Shob miss prothome ekta designated **Origin Shield PoP** e jay, jekhane L2 cache check hoy ar concurrent miss gulo ke **coalesce** kore ekta single origin fetch e convert kora hoy.
- **Dynamic Content Acceleration (DCA):** Je request gulo cache kora jay na (jemon `POST /v1/checkout`), shegulo edge theke pre-warmed persistent connection ar smart private backbone routing diye origin load balancer e pouchay.
- **Origin Layer:** S3 object storage (Origin Access Control diye locked, public access bondho) ar stateless API servers shudhu cache-miss ar uncacheable write traffic handle kore — normal traffic er 90%–99% agei edge e absorb hoye jay.

## 3. Deep Dive & Working Mechanism

### 3.1 Push vs Pull CDN

CDN e content kivabe edge server e pouchay tar opor bhitti kore dui dhoroner model ache: **Pull CDN** ar **Push CDN**.

**Pull CDN (Lazy / On-Demand Population):**
Ekhane apni origin e file upload kore boshe thaken; CDN nije theke kichu copy kore na.
1. Dhaka er prothom user `/static/hero.webp` request korlo.
2. Nearest Edge PoP (dhorun Dhaka ba Singapore) tar local cache check korlo -> **Cache MISS**.
3. PoP origin server theke file ta pull (fetch) korlo, response header er `Cache-Control` / `s-maxage` dekhlo, local SSD/RAM e save korlo, ar user ke return korlo.
4. Poroborti 50,000 user oi same PoP theke **Cache HIT** pabe 15ms e, origin e kono request jabe na.

**Push CDN (Proactive / Pre-Populated):**
Ekhane apnar CI/CD pipeline ba media ingestion service file ready howar sathe sathe CDN er storage API / SFTP / object sync diye content push kore dey, ar CDN background e global PoP gulo te replicate kore rakhe.
- **First-byte experience:** Prothom user o Cache HIT pay — cold-start latency zero.
- **Trade-off:** Storage ar global replication bandwidth er taka agei dite hoy, emon file er jonno o ja hoyto Brazil er keu konodin download korbe na.

| Aspect | Pull CDN | Push CDN |
|---|---|---|
| How content enters CDN | On first user request (lazy) | Explicitly uploaded by origin/CI pipeline |
| First-request latency | Higher (origin round-trip on miss) | Low (already staged near edge) |
| Storage footprint | Only hot/requested objects cached | Entire uploaded catalog stored |
| Invalidation workflow | TTL, versioned URLs, or purge API | Re-push new file or delete via API |
| Ideal workload | Web apps, JS/CSS/images, e-commerce catalogs, APIs | Large binaries (game patches, OS ISOs, 4K VOD libraries) |

Modern web architecture e **90%+ workload Pull CDN** use kore (CloudFront, Cloudflare, Fastly), karon eta zero-maintenance ar shudhu hot data store kore. Push model shudhu tokhon-i make sense kore jokhon object gulo massive (500 MB–50 GB game update, Netflix er pre-positioned popular show) ar origin ke cold miss er load dewa jabe na.

### 3.2 PoPs, Peering, and Anycast Routing

Ekta **Point of Presence (PoP)** holo ekta edge data center rack (ba full cage) ja major city er Internet Exchange Point (IXP) ba Tier-1 ISP network er pashe bosano thake. Boro CDN provider der (Cloudflare, Akamai, Fastly, CloudFront) 100 theke 4,000+ PoP thake.

Ekta PoP er bhitore single server thake na — thake ekta cluster of caching servers (often 10–100 machines). Jodi protiti machine same 500 MB file cache kore, tahole PoP er RAM/NVMe waste hobe. Tai PoP er bhitore L4/L7 edge router **Consistent Hashing** ([Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing)) use kore URL hash onujayi specific cache server e request pathay — fole 100 ta machine er aggregate memory ekta giant shared cache pool er moto kaaj kore.

User kivabe shothik PoP khuje pay? Dui ta primary routing mechanism ache:

1. **GeoDNS / Latency-Based DNS Routing (e.g., AWS CloudFront, Akamai):**
   User `cdn.example.com` resolve korle authoritative DNS server requester er recursive resolver IP (ba EDNS Client Subnet — `ECS`) dekhe nearest PoP er unicast IP return kore ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)).
   - *Limitation:* DNS TTL cache hoye thake (30s–300s). Ekta PoP crash korle TTL expire na howa porjonto user dead IP te hit korte pare. User jodi public resolver (jemon `1.1.1.1` ba `8.8.8.8`) use kore ar `ECS` off thake, tahole resolver er location bhul PoP pick korte pare.

2. **BGP Anycast Routing (e.g., Cloudflare, Fastly):**
   Global 300+ PoP **eki IP prefix** (dhorun `104.16.0.0/24`) BGP diye internet router gulo ke announce kore. Internet er BGP routing table automatic bhabe lowest AS-path (topologically closest) PoP e packet pathay.
   - *Automatic Failover:* Ekta PoP power-off hole ba fiber cut hole tar BGP session drop kore, ar 2–10 second er bhitore router gulo traffic next-nearest PoP e shift kore dey — kono DNS TTL wait nei!
   - *DDoS Absorption:* Ekta 2 Tbps volumetric DDoS attack shob 300+ PoP e spread hoye jay — protiti PoP shudhu chhoto ekta slice absorb kore ([Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)).
   - *Anycast Trade-off:* BGP shortest AS-path dekhe, actual millisecond latency ba congestion dekhe na. Majhe majhe Dhaka er ekta ISP er peering policy er karone traffic Singapore (45ms) na giye Frankfurt (160ms) e chole jete pare ("tromboning"). Boro CDN gulo BGP community tuning ar traffic engineering diye eta fix kore. Long-lived TCP connection chola kalin BGP route flap korle packet onno PoP e giye TCP `RST` khate pare — tai Anycast network stability khub critical.

### 3.3 Cache Keys and Variants

CDN cache holo ekta distributed key-value store. Request ashle CDN ekta **Cache Key** compute kore check kore object ta local cache e ache kina.

By default, beshirbhag CDN er cache key hoy:

```text
Cache Key = (scheme) + (host) + (normalized path) + (full query string)
```

For example: `https://cdn.shop.com/img/shoe.webp?w=600&q=80`.

Kintu real production e default cache key duita major problem toiri kore:

1. **Query String Fragmentation:**
   Marketing team Facebook ad e link dilo: `https://shop.com/products/123?fbclid=IwAR3x9...&utm_source=fb`. Protiti user er `fbclid` unique! Jodi query string cache key er part hoy, tahole **protiti user er jonno alada cache entry** toiri hobe — cache hit ratio 95% theke direct **0%** e neme jabe.
   - **Solution:** Cache policy te **allowlist** mode use korun — shudhu content change kore emon query params (jemon `page`, `sort`, `w`, `format`) cache key te rakhun, baki shob (`utm_*`, `fbclid`, `gclid`, `ref`) strip/ignore korun.

2. **HTTP `Vary` Header & Variants:**
   Ek-i URL `/app.js` er multiple representation thakte pare — ekta user Brotli (`br`) support kore, purono client shudhu `gzip` support kore; ba `/img/hero.jpg` Chrome e `image/avif` hisebe ar Safari te `image/webp` hisebe serve korte chan. Origin tokhon response e `Vary` header pathay:
   - `Vary: Accept-Encoding` -> CDN safe bhabe 2–3 ta variant (`br`, `gzip`, `identity`) normalize kore rakhe.
   - `Vary: User-Agent` -> **Disaster!** Internet e lakh lakh distinct `User-Agent` string ache. Protiti browser minor version er jonno alada variant store hole cache explode kore ar hit ratio destroy hoye jay. Er poriborte Edge Compute diye `User-Agent` ke 3 ta coarse bucket (`desktop`, `mobile`, `tablet`) e normalize kore custom header (`X-Device-Type`) e likhe shetar opor cache key banano uchit.
   - `Vary: Cookie` -> Almost never cacheable; shudhu specific cookie (jemon `currency=BDT` ba `locale=en`) extract kore cache key te include korun.

HTTP caching headers (`Cache-Control: public, max-age=60, s-maxage=86400, stale-while-revalidate=300`, `ETag`, `If-None-Match`) er full mechanics [HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching) module e details e discuss kora hoyeche. Ekhane mone rakhar core distinction holo: `max-age` browser + CDN duijon kei control kore, ar `s-maxage` (shared max-age) shudhu CDN/proxy cache er TTL override kore — fole browser e 60s rekhe CDN e 24 hours cache rakha jay!

### 3.4 Purge & Invalidation Strategies

Phil Karlton er famous quote: *"There are only two hard things in Computer Science: cache invalidation and naming things."* Global 300+ PoP e data cached thakle product er price ba breaking news change hole kivabe purono content shoraben?

Pach ta production strategy ache, best theke riskiest order e:

1. **Content-Hashed (Immutable) URLs — Zero Purge Needed (Gold Standard):**
   Static JS, CSS, font, image er filename e content er SHA-256 hash boshan: `/assets/app.8f3a91c2.js`. Response header din:
   `Cache-Control: public, max-age=31536000, immutable` (1 year).
   Notun code deploy hole filename change hoye `/assets/app.4b7e10d9.js` hoy. Purono file purge korar kono dorkar-i nei! Zero invalidation lag, zero stale risk, near-100% cache hit ratio.

2. **TTL + `stale-while-revalidate` (SWR):**
   HTML page ba semi-dynamic API response (product catalog, news homepage) er URL hash kora jay na. Ekhane short `s-maxage=60` er sathe `stale-while-revalidate=300` ar `stale-if-error=86400` din. 60 second por user request korle CDN **instantly stale copy return kore** (0ms wait) ar background e async bhabe origin theke fresh copy fetch kore cache update kore. Origin down thakleo `stale-if-error` 24 ghonta porjonto last good copy serve kore uptime bachay.

3. **Surrogate-Key / Cache-Tag Invalidation (Tag-Based Purge):**
   Dhorun product `#42` er price change holo. Product `#42` dekha jay `/products/42`, `/category/shoes`, `/deals`, ar `/api/v1/featured` — char ta alada URL e! URL list track kora nightmare.
   Origin response dewar shomoy tag header lagay:
   `Cache-Tag: product-42, category-shoes, homepage` (Fastly te `Surrogate-Key`, Cloudflare Enterprise te `Cache-Tag`).
   Price update howar sathe sathe backend CDN API te ekta call kore: `PURGE tag=product-42`. CDN 150ms–2s er bhitore global shob PoP theke `product-42` tagged shob page eksathe invalidate kore dey. (CDN user er kache response pathanor age `Surrogate-Key` header strip kore dey jate internal tags leak na hoy.)

4. **Single-URL & Prefix Purge:**
   Exact URL (`/pricing`) ba prefix (`/blog/*`) purge kora. Fastly/Cloudflare e global propagation prai **150ms–5s**, AWS CloudFront e typically **5–30s**. Prefix/wildcard purge onek provider rate-limit kore ba extra charge kore (e.g., CloudFront e prothom 1,000 invalidation path/month free, tarpor $0.005/path — wildcard `/*` ekta path hisebe count hoy kintu origin er jonno dangerous).

5. **Soft Purge vs Hard Purge:**
   - **Hard Purge:** Cache entry immediately delete kore dey. Traffic beshi thakle porer millisecond ei shob PoP miss khabe ar origin e thundering herd attack hobe.
   - **Soft Purge:** Cache entry delete kore na, shudhu **stale** mark kore dey. Next request e CDN origin ke `If-None-Match: "etag-xyz"` conditional request pathay (content unchanged hole lightweight `304 Not Modified` ashe) ba `stale-while-revalidate` use kore smoothly refresh kore. High-traffic system e **always prefer Soft Purge**.

### 3.5 Origin Shielding (Tiered Caching)

Dhorun apnar site e 250 ta global PoP active ache, ar apni ekta notun homepage article publish korlen (ba cache purge korlen). Traffic spike er shomoy 250 ta PoP-i ek-i second e miss khabe — mane apnar origin server e **250 ta duplicate request** eksathe hit korbe same ekta URL er jonno! Eta ekta distributed cache stampede ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).

**Origin Shielding** (AWS CloudFront e *Origin Shield*, Cloudflare e *Tiered Cache*, Fastly e *Shielding*) er solution:

- Apni apnar origin er shobcheye kache ekta (ba regional 2–3 ta) dedicated **Shield PoP** designate koren (jemon origin `ap-southeast-1` Singapore e hole Singapore Shield PoP).
- Shob edge PoP cache miss hole direct origin e jay na — tara Shield PoP ke query kore.
- **Request Coalescing (Collapsed Forwarding):** Shield PoP e jodi same cache key er jonno 100 ta edge PoP theke concurrent miss ashe, Shield PoP ekta in-flight lock ney, **shudhu 1 ta request** origin e pathay, response peye L2 cache e store kore, ar oi 1 ta response 100 ta edge PoP ke fan-out kore dey!

```mermaid
sequenceDiagram
  participant D as User (Dhaka)
  participant T as User (Tokyo)
  participant P1 as Edge PoP (Mumbai)
  participant P2 as Edge PoP (Tokyo)
  participant S as Origin Shield (Singapore)
  participant O as Origin Server (Singapore)

  par Concurrent Requests on Cold Cache
    D->>P1: GET /api/catalog (MISS)
    T->>P2: GET /api/catalog (MISS)
  end

  par Both PoPs Forward to Shield
    P1->>S: GET /api/catalog (L2 MISS)
    P2->>S: GET /api/catalog (Coalesced - waits on lock)
  end

  S->>O: Single GET /api/catalog
  O-->>S: 200 OK (JSON + s-maxage=300)
  Note over S: Stores in L2 Cache

  par Fan-out Response to Waiting PoPs
    S-->>P1: 200 OK
    S-->>P2: 200 OK
  end

  P1-->>D: 200 OK (Stored in L1)
  P2-->>T: 200 OK (Stored in L1)
```

**Numbers that matter:**
- Origin requests easily **70%–95% kome jay** (especially long-tail content ar post-purge recovery te).
- Cloud egress cost (S3 -> Internet) dramatically drop kore.
- **Trade-off:** Jodi Shield PoP eo L2 miss hoy, tahole extra 1 ta network hop (typically 5–30ms) add hoy, ar CloudFront e Origin Shield er jonno extra fee ($0.0075–$0.01 per 10,000 shield requests) lage. High-traffic origin protect korte ei chhoto fee 100× worth it.

### 3.6 Signed URLs & Signed Cookies

Public static asset cache kora shohoj, kintu **paid ba private content** (jemon Udemy er paid video course, Netflix er `.m4s` stream chunks, private invoice PDF) kivabe CDN diye serve korben? Jodi origin server diye stream koren, CDN er kono labh nei. Jodi CDN e public rakhen, URL share korlei shobai free te download korbe!

Solution holo **Cryptographic Signing at Origin, Verification at Edge**:

1. User apnar Origin API te login kore paid video dekhte chay. Origin database check kore: "Ei user ki course ta kinse?" -> Yes.
2. Origin tar private key (RSA-2048/Ed25519 ba shared HMAC-SHA256 secret) diye ekta short-lived **Signed URL** generate kore user ke dey:
   ```text
   https://cdn.example.com/courses/sysdesign/lec08.mp4?exp=1766160000&ip=103.42.10.5&kid=key-2026-q4&sig=8a9c4e...
   ```
3. User direct CDN Edge PoP e request pathay.
4. Edge PoP public key (ba shared secret) diye signature mathematically verify kore + `exp` (expiration timestamp) ar optional client IP check kore — **origin e kono DB call chhara, < 1ms e!**
5. Valid hole Edge PoP cached video chunk 15ms e stream kore; tampered ba expired hole Edge ei `403 Forbidden` return kore.

**Signed URL vs Signed Cookie:**
- **Signed URL:** Ekta single file download (private PDF, software installer, single MP4) er jonno perfect. Kintu adaptive bitrate video streaming (HLS/DASH, [Video Streaming Platform](/track-15-case-studies/05-video-streaming-platform)) e 1 ghontar video te 4-second er **900+ segment file** (`.ts` / `.m4s`) thake! Protiti segment URL sign kora ar `.m3u8` manifest rewrite kora messy.
- **Signed Cookie:** Origin user er browser e ekta `HttpOnly; Secure` cookie set kore dey jekhane wildcard policy (`https://cdn.example.com/courses/sysdesign/*`) sign kora thake. Browser automatic bhabe shob 900 ta video segment request e oi cookie pathay, ar CDN Edge verify kore serve kore!
- **Operational Must-Haves:**
  - Always include a `kid` (Key ID) parameter jate zero-downtime key rotation kora jay (new + old key overlap window rakhben).
  - Never include signature query params (`sig`, `exp`, `Policy`) in the **Cache Key**! Ta na hole protiti user er unique signature alada cache entry banabe ar cache hit ratio 0% hoye jabe.
  - Keep expiration short (e.g., 5–15 minutes for downloads, 1–2 hours for video sessions) ar allow 30–60 seconds clock-skew tolerance.

### 3.7 Edge Compute (Workers, CloudFront Functions & Lambda@Edge)

Traditional CDN shudhu cache proxy chilo — logic chalate hole origin e jete hoto. **Edge Compute** apnar JavaScript/TypeScript, Rust, ba Go (compiled to WebAssembly) code directly global 300+ PoP e run korar shujog dey.

Edge runtime gulo dui ta architecture e bhag hoy:

1. **V8 Isolates / WebAssembly Sandboxes** (Cloudflare Workers, Fastly Compute, AWS CloudFront Functions, Deno Deploy):
   - Protiti tenant er jonno alada OS container ba VM launch hoy na. Ekta single multi-tenant V8 process er bhitore lightweight memory-isolated **Isolate** (or Wasm sandbox) create hoy.
   - **Cold start:** **0–5ms** (virtually invisible).
   - **Memory overhead:** ~2–5 MB per isolate (vs 50–128 MB for a container/microVM).
   - **Limits:** Strict CPU time budget (CloudFront Functions < 1ms, Cloudflare Workers 10ms–50ms default / up to 30s unbound, memory ~128 MB), no raw filesystem, restricted Node.js native addons.

2. **Regional Edge Containers / MicroVMs** (AWS Lambda@Edge, Vercel Serverless Functions):
   - Full Node.js / Python runtime (AWS Firecracker microVM). Regional edge caches (~13 locations) e run hoy, shob 600+ PoP e na.
   - **Cold start:** **50–300ms**.
   - **Limits:** Higher memory (128 MB–10 GB), up to 5s (`viewer-request`) or 30s (`origin-request`) timeout, full npm ecosystem support.

**Execution Lifecycle Hooks (4 Intercept Points):**

```mermaid
flowchart LR
  U["Client"] -- "1. viewer-request" --> VR["Edge Hook: Auth / URL Rewrite"]
  VR --> CACHE{"Edge Cache Lookup"}
  CACHE -- "HIT" --> VRES["4. viewer-response: Security Headers"]
  CACHE -- "MISS" --> OR["2. origin-request: Sign / Route Origin"]
  OR --> ORIG["Origin Server"]
  ORIG --> ORES["3. origin-response: Transform / Set TTL"]
  ORES --> STORE["Store in Edge Cache"]
  STORE --> VRES
  VRES --> U
```

- **`viewer-request` (runs on every request, even HITs):** JWT signature verification ([JWTs & Session Management](/track-12-security/04-jwt-and-session-management)), signed URL validation, A/B test bucket assignment (cookie/header), bot detection, query string normalization, geo-redirect (`/ -> /bd/`).
- **`origin-request` (runs ONLY on Cache MISS):** Dynamic origin selection (blue/green origin routing), AWS SigV4 signing, fallback origin switching.
- **`origin-response` (runs ONLY on Cache MISS):** Injecting/overriding `Cache-Control` or `Surrogate-Key`, edge-side HTML streaming/injection, image format conversion.
- **`viewer-response` (runs on every response):** Adding security headers (`Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`), CORS headers, `Server-Timing` telemetry.

**The Golden Rule of Edge Compute (Data Gravity):**
Compute 15ms dure thakleo apnar **primary relational database** (PostgreSQL) jodi `us-east-1` e thake, tahole edge theke database e 4 ta sequential query korle `4 × 240ms = 960ms` lagbe — ja origin API er cheyeo slow! Edge compute shudhu tokhon-i fast jokhon data **stateless** (JWT crypto, URL rules), **cached at edge**, ba **globally replicated edge KV/DB** (Cloudflare KV, Durable Objects, Turso/LibSQL read replicas, DynamoDB Global Tables) e thake.

### 3.8 Dynamic Content Acceleration (DCA)

Onek engineer bhabe: *"Amar API pura dynamic (`POST /v1/orders`, `/v1/me/balance`), cache kora jay na — tahole CDN diye ki labh?"*
Asol kotha holo: **Dynamic Content Acceleration (DCA)** uncacheable API traffic er p95 latency o **30%–60% komiye dey**. Kivabe?

1. **Local TCP & TLS Termination (Last-Mile Optimization):**
   Dhaka theke Virginia direct connect korle TCP + TLS 1.3 handshake e `2 × 240ms = 480ms` kharach hoy. CDN thakle user local PoP (20ms RTT) er sathe handshake kore -> `2 × 20ms = 40ms`! Shudhu handshake ei **440ms bachlo**.
2. **Persistent, Pre-Warmed Edge-to-Origin Connection Pools:**
   Edge PoP ar Origin er moddhe already open, warmed-up HTTP/2 (ba HTTP/3) TLS connection pool thake jekhane TCP congestion window (`cwnd`) already boro (no slow-start penalty — [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)). User request PoP e pouchalei existing connection diye zero-handshake e origin e chole jay.
3. **Smart Middle-Mile Routing (Private Backbone):**
   Public internet BGP shudhu hop count dekhe, packet loss ba congestion dekhe na. Cloudflare Argo Smart Routing, Akamai SureRoute, ba AWS Global Accelerator real-time telemetry diye thousand of paths probe kore ar private fiber backbone diye congested ISP hop bypass kore — long-haul latency aro 15%–35% komay ar packet loss prai zero kore.
4. **Protocol Upgrades & Compression:**
   Last-mile (mobile 4G/5G with 2% packet loss) e CDN client er sathe **HTTP/3 (QUIC 0-RTT)** ar **TCP BBR** bole, jodio apnar legacy origin shudhu HTTP/1.1 support kore ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)). Sathe edge e Brotli/Zstd compression ar `103 Early Hints` diye browser ke CSS/font preload korte help kore.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Edge Compute: Cloudflare Worker for Signed URLs & Cache Key Normalization

Nicher TypeScript Cloudflare Worker ta duita critical production kaaj ek-i sathe edge e kore:
1. Private `/media/*` path er jonno **HMAC-SHA256 Signed URL** verify kore (timing-safe Web Crypto `verify` use kore, expiration ar key rotation `kid` support shoho).
2. Signature ar marketing tracking params (`utm_*`, `fbclid`, `gclid`) **cache key theke strip kore**, jate protiti user er unique signed URL same cached object hit kore (95%+ cache hit ratio maintain kore).

```ts
// worker.ts — Production Cloudflare Worker: Signed URL Verification + Clean Cache Key
export interface Env {
  ORIGIN_BASE_URL: string;
  // JSON map of Key ID -> HMAC secret for zero-downtime key rotation, e.g. {"k2026q4":"..."}
  SIGNING_KEYS_JSON: string;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
]);

const SIGNATURE_PARAMS = new Set(['exp', 'kid', 'sig']);
const CLOCK_SKEW_SECONDS = 30;
const EDGE_CACHE_TTL_SECONDS = 3600;

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function verifySignedUrl(url: URL, keysJson: string): Promise<{ ok: boolean; reason?: string }> {
  const expParam = url.searchParams.get('exp');
  const kid = url.searchParams.get('kid');
  const sigHex = url.searchParams.get('sig');

  if (!expParam || !kid || !sigHex) {
    return { ok: false, reason: 'missing_signature_params' };
  }

  const expiresAt = Number(expParam);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(expiresAt) || expiresAt + CLOCK_SKEW_SECONDS < nowSeconds) {
    return { ok: false, reason: 'url_expired' };
  }

  let keyMap: Record<string, string>;
  try {
    keyMap = JSON.parse(keysJson) as Record<string, string>;
  } catch {
    return { ok: false, reason: 'invalid_key_store' };
  }

  const secret = keyMap[kid];
  if (!secret) {
    return { ok: false, reason: 'unknown_key_id' };
  }

  const sigBytes = hexToBytes(sigHex);
  if (!sigBytes) {
    return { ok: false, reason: 'malformed_signature' };
  }

  // Canonical string signed by the origin: "<pathname>:<exp>"
  const payload = `${url.pathname}:${expParam}`;
  const encoder = new TextEncoder();

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  // crypto.subtle.verify performs constant-time comparison internally
  const valid = await crypto.subtle.verify('HMAC', cryptoKey, sigBytes, encoder.encode(payload));
  return valid ? { ok: true } : { ok: false, reason: 'signature_mismatch' };
}

function buildNormalizedCacheKey(requestUrl: URL): string {
  const cleanUrl = new URL(requestUrl.toString());
  const sortedEntries = Array.from(cleanUrl.searchParams.entries())
    .filter(([key]) => !TRACKING_PARAMS.has(key) && !SIGNATURE_PARAMS.has(key))
    .sort(([a], [b]) => a.localeCompare(b));

  cleanUrl.search = '';
  for (const [key, value] of sortedEntries) {
    cleanUrl.searchParams.append(key, value);
  }
  return cleanUrl.toString();
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const url = new URL(request.url);

    // 1. Enforce Signed URL check on protected media paths before cache lookup
    if (url.pathname.startsWith('/media/')) {
      const check = await verifySignedUrl(url, env.SIGNING_KEYS_JSON);
      if (!check.ok) {
        return new Response(JSON.stringify({ error: check.reason }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
    }

    // 2. Build normalized cache key (strips sig/exp/utm_* so all authorized users share one cache entry)
    const cacheKeyUrl = buildNormalizedCacheKey(url);
    const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });
    const cache = caches.default;

    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const hitHeaders = new Headers(cachedResponse.headers);
      hitHeaders.set('X-Edge-Cache', 'HIT');
      return new Response(cachedResponse.body, {
        status: cachedResponse.status,
        headers: hitHeaders,
      });
    }

    // 3. Cache MISS: fetch from origin with timeout protection
    const originUrl = new URL(url.pathname + url.search, env.ORIGIN_BASE_URL);
    // Strip auth signature params before forwarding if origin does not need them
    for (const p of SIGNATURE_PARAMS) {
      originUrl.searchParams.delete(p);
    }

    const originResp = await fetch(originUrl.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });

    const responseToReturn = new Response(originResp.body, originResp);
    responseToReturn.headers.set('X-Edge-Cache', 'MISS');

    // Only cache successful, non-personalized responses
    if (originResp.status === 200 && !originResp.headers.has('Set-Cookie')) {
      const cacheHeaders = new Headers(responseToReturn.headers);
      cacheHeaders.set(
        'Cache-Control',
        `public, max-age=60, s-maxage=${EDGE_CACHE_TTL_SECONDS}, stale-while-revalidate=300`
      );
      const responseToCache = new Response(responseToReturn.clone().body, {
        status: originResp.status,
        headers: cacheHeaders,
      });
      // Non-blocking background write to edge cache
      ctx.waitUntil(cache.put(cacheKey, responseToCache));
    }

    return responseToReturn;
  },
};
```

**Keno eta production-ready?**
- `crypto.subtle.verify` constant-time comparison kore, tai timing-attack possible na.
- `SIGNING_KEYS_JSON` e multiple `kid` rakha jay — notun secret deploy kore purono ta 2 ghonta por remove korle kono active user break korbe na.
- `Set-Cookie` thakle response cache kora bondho rakha hoyeche, jate accidental private data leakage na hoy.
- `ctx.waitUntil(cache.put(...))` async bhabe cache populate kore, tai user response wait kore na.

### 4.2 Infrastructure as Code: AWS CloudFront with Origin Shield, OAC & Cache Policy

Nicher Terraform configuration ta ekta production AWS CloudFront distribution setup kore: S3 bucket private thake (**Origin Access Control — OAC** diye locked), **Origin Shield** `ap-southeast-1` e enabled thake, ar custom **Cache Policy** query string allowlist + Brotli/Gzip compression enforce kore.

```hcl
# cdn.tf — AWS CloudFront with S3 Origin Access Control, Origin Shield, and Signed URLs

resource "aws_cloudfront_origin_access_control" "media_oac" {
  name                              = "media-s3-oac"
  description                       = "Restrict S3 media bucket access strictly to CloudFront"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_cache_policy" "normalized_assets" {
  name        = "normalized-static-and-media-policy"
  min_ttl     = 60
  default_ttl = 86400     # 24 hours at edge when origin omits Cache-Control
  max_ttl     = 31536000  # 1 year for content-hashed immutable assets

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    # Ignore all cookies to prevent cache fragmentation on static assets
    cookies_config {
      cookie_behavior = "none"
    }

    # Allowlist only headers that genuinely change representation
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Origin", "Access-Control-Request-Method"]
      }
    }

    # Allowlist only image-resizing params; ignore utm_*, fbclid, sig, exp
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["w", "q", "format"]
      }
    }
  }
}

resource "aws_cloudfront_distribution" "media_cdn" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3" # Enable HTTP/3 (QUIC) on the last mile
  price_class         = "PriceClass_All"
  comment             = "Production media CDN with Origin Shield"

  origin {
    domain_name              = aws_s3_bucket.media.bucket_regional_domain_name
    origin_id                = "s3-media-origin"
    origin_access_control_id = aws_cloudfront_origin_access_control.media_oac.id

    # Origin Shield collapses misses from 600+ PoPs into Singapore before hitting S3
    origin_shield {
      enabled              = true
      origin_shield_region = "ap-southeast-1"
    }
  }

  default_cache_behavior {
    target_origin_id       = "s3-media-origin"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = aws_cloudfront_cache_policy.normalized_assets.id

    # Require CloudFront Signed URLs or Signed Cookies for private media
    trusted_key_groups = [aws_cloudfront_key_group.media_signers.id]
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate.cdn_cert.arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}
```

**Ei Terraform config e ki ki important:**
- `http_version = "http2and3"` enable koray mobile user ra QUIC 0-RTT ar packet-loss resilience pay.
- `origin_shield` `ap-southeast-1` e set koray global shob edge PoP er miss ek jaygay collapse hoye S3 te jay — S3 `GET` request ar egress cost drastically kome.
- `aws_cloudfront_origin_access_control` (OAC, purono OAI er modern replacement) SigV4 diye S3 access sign kore, fole S3 bucket 100% private rakha jay ar keu CDN bypass kore direct bucket scrape korte pare na ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)).

### 4.3 Self-Hosted Shield / Edge Cache Mechanics in Nginx

CDN er bhitore request coalescing, stale-while-revalidate, ar origin shielding kivabe kaaj kore ta bujhar best upay holo ekta real **Nginx caching reverse proxy** config dekha (onek company proprietary PoP ba mid-tier Origin Shield hisebe Nginx ba Varnish run kore).

```nginx
# /etc/nginx/conf.d/origin-shield.conf
# Mid-tier Origin Shield with Request Coalescing, SWR, and Safe Cache Keys

proxy_cache_path /var/cache/nginx/shield
                 levels=1:2
                 keys_zone=shield_cache:256m
                 max_size=50g
                 inactive=24h
                 use_temp_path=off;

upstream origin_api {
    server 10.0.12.21:8080 max_fails=3 fail_timeout=15s;
    server 10.0.12.22:8080 max_fails=3 fail_timeout=15s;
    # Pre-warmed keepalive pool prevents TCP/TLS slow-start to origin
    keepalive 128;
}

server {
    listen 443 ssl;
    http2 on;
    server_name shield.example.com;

    ssl_certificate     /etc/ssl/certs/shield.crt;
    ssl_certificate_key /etc/ssl/private/shield.key;
    ssl_protocols       TLSv1.3 TLSv1.2;

    location /api/v1/catalog/ {
        proxy_pass http://origin_api;
        proxy_http_version 1.1;
        proxy_set_header Connection ""; # Required for upstream keepalive pool

        proxy_cache shield_cache;
        # Custom cache key: ignore marketing params, include only $arg_page and $arg_sort
        proxy_cache_key "$scheme$host$uri?page=$arg_page&sort=$arg_sort";

        # Request Coalescing (Collapsed Forwarding): only 1 request hits origin on miss
        proxy_cache_lock on;
        proxy_cache_lock_age 5s;
        proxy_cache_lock_timeout 5s;

        # Serve stale content while updating in background OR if origin is down (5xx/timeout)
        proxy_cache_background_update on;
        proxy_cache_use_stale error timeout invalid_header updating http_500 http_502 http_503 http_504;

        # Revalidate with If-None-Match / If-Modified-Since instead of full re-download
        proxy_cache_revalidate on;

        # Never cache responses that set user cookies or carry Authorization
        proxy_no_cache $http_authorization $upstream_http_set_cookie;
        proxy_cache_bypass $http_authorization;

        proxy_connect_timeout 2s;
        proxy_read_timeout 5s;

        # Strip internal cache-tag headers before replying to public edge/users
        proxy_hide_header Surrogate-Key;
        add_header X-Shield-Cache $upstream_cache_status always;
    }
}
```

**Key mechanics dekhen:**
- `proxy_cache_lock on` holo Request Coalescing — 500 ta concurrent miss ashleo shudhu **1 ta request** `origin_api` te jabe; baki 499 ta 5s lock e wait kore same cached response peye jabe.
- `proxy_cache_background_update on` + `proxy_cache_use_stale ... updating` mile `stale-while-revalidate` implement kore.
- `keepalive 128` + `proxy_set_header Connection ""` origin er sathe persistent HTTP/1.1 connection pool rakhe (Dynamic Content Acceleration er core building block).

## 5. System Designer's Trade-offs

Proti ti CDN ar Edge pattern er nijossho sweet spot ar cost/complexity trade-off ache. Nicher table ta design decision nite help korbe:

| Pattern / Architecture | Best For | Latency Impact | Origin Load Reduction | Primary Cost Driver | Main Limitation |
|---|---|---|---|---|---|
| **Pull CDN (Standard)** | Web assets, images, public APIs | 250ms -> 20ms on HIT | High (85%–98%) | Egress GB + request count | Cold miss pays origin RTT; stampede on global purge |
| **Pull CDN + Origin Shield** | Global high-traffic sites, S3 media, post-purge protection | +10–30ms on L2 miss; 20ms on L1 HIT | Very High (95%–99.9%) | Egress + small shield request fee | Extra hop on cold miss; shield region must be near origin |
| **Push CDN** | Massive predictable files (game patches, OS updates, VOD) | 20ms even for 1st user | Maximum (~99.9%) | Storage GB across PoPs + replication | Wastes storage on cold/unrequested files; complex CI sync |
| **Edge Compute (V8 Isolates / Wasm)** | Auth check, A/B routing, header/HTML rewrite, URL signing | 0–5ms cold start, 15–30ms total | Moderate–High (blocks bad traffic at edge) | Invocations + CPU milliseconds | Strict CPU/RAM caps; slow if querying centralized origin DB |
| **Regional Edge (Lambda@Edge)** | Complex Node/Python SSR, heavy transforms needing npm packages | 50–300ms cold start | Moderate | GB-seconds + invocations | Slower cold starts; runs in ~13 regional caches, not all PoPs |
| **Dynamic Content Acceleration (DCA)** | Uncacheable mutations (`POST /checkout`), personalized APIs | 30%–60% latency reduction | Low (all requests still reach origin) | Per-GB smart-routing surcharge | Does not reduce origin DB/CPU load; adds bandwidth cost |

### When to use
- **Global or geographically spread users:** User ar origin er distance > 1,000 km holei CDN latency visibly improve kore.
- **Read-heavy static & semi-static workloads:** Images, JS/CSS bundles, fonts, HLS/DASH video chunks, product catalogs, public documentation, news articles.
- **Origin protection & cost control:** Cloud object storage (S3/GCS) egress $0.09/GB theke CDN (Cloudflare R2 + CDN $0 egress, ba CloudFront/Fastly bulk tiers $0.01–$0.04/GB) e shift korle 50%–90% bandwidth bill bache, sathe Anycast volumetric DDoS absorb kore.
- **Edge Compute:** Stateless request inspection (JWT/HMAC validation, geo-routing, bot filtering, A/B bucketing, security headers) ja origin e pathale unnecessary latency ar load bare.

### When NOT to use
- **Internal / single-region B2B intranet apps:** Shob user ar server jodi ek-i city/VPC te thake (jemon internal admin tool inside corporate VPN), CDN extra network hop ar cache debugging complexity jog korbe, kono latency labh hobe na.
- **Strictly real-time, per-user transactional state with zero cacheability & tight budgets:** Low-volume write-heavy internal APIs jekhane latency budget generous (e.g., 500ms) — extra DCA fee waste hobe.
- **Chatty database-backed business logic on Edge Compute:** Ekta endpoint jodi PostgreSQL e 6 ta join/write query kore, sheta edge e run korle reverse performance regression hobe — server ke database er pashe rakhun!
- **Highly sensitive compliance workloads (strict data residency):** Jodi regulatory law bole health/banking data kono third-party PoP er memory ba TLS termination point e decrypt hote parbe na, tokhon standard multi-tenant CDN bypass korte hoy (ba dedicated sovereign/on-prem edge use korte hoy).

### Pros
- **Physics-beating user experience:** Local TCP/TLS termination + L1 caching p99 latency 10× porjonto komay.
- **Massive horizontal scale for free:** Sudden 100× viral traffic spike origin e touch na korei 300+ PoP e absorb hoye jay.
- **Built-in resilience:** `stale-if-error` origin downtime er shomoy read-only graceful degradation dey; Anycast automatic PoP failover dey.
- **Security perimeter at scale:** WAF, rate limiting ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)), bot management, ar Tbps-scale DDoS mitigation origin theke onek dure run hoy.

### Cons
- **Cache invalidation complexity:** Stale data bugs ("Price update korlam kintu user ekhono purono daam dekhe!") production e khub common ar debug kora tricky.
- **Debugging & observability friction:** Issue ta browser cache, Edge PoP L1, Origin Shield L2, naki origin app e — seta trace korte proper `X-Cache`, `Age`, `Via`, ar `Server-Timing` header instrumentation lagbe.
- **Vendor lock-in on Edge Compute:** Cloudflare Workers KV/Durable Objects, Fastly VCL/Compute, ar CloudFront Functions er APIs alada; non-standard runtime APIs use korle migration kothin hoy.
- **Surprise egress bills:** Viral unthrottled 4K video ba hotlinking (onno website apnar CDN image embed korle) overnight bill 10× kore dite pare.

### Alternatives
- **Multi-Region Active-Active Origins + GeoDNS:** Global low latency for **write-heavy** dynamic apps jekhane CDN cache kaj kore na ([High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery)). Costly ar database replication complex, kintu dynamic writes fast kore.
- **Global Anycast L4 Accelerators (AWS Global Accelerator, GCP Cloud Load Balancing):** Caching chara shudhu Anycast entry + private backbone routing — gaming (UDP), VoIP, ar WebSocket ([Real-Time Communication](/track-02-networking/09-real-time-communication)) er jonno better fit.
- **Self-Hosted Reverse Proxy Cluster (Nginx / Varnish / Traffic Server):** Massive scale (jemon Wikimedia, Netflix Open Connect) e third-party CDN egress cost avoid korte nijer PoP hardware + peering chalano — huge operational overhead, only viable at tens of Tbps scale.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Caching Private User Data & `Set-Cookie` Leakage
- **Symptom:** User B homepage ba `/api/profile` open kore User A er naam, email, ba shopping cart dekhte pay — critical security incident!
- **Root cause:** Origin accidentally `Cache-Control: public, max-age=300` pathiyeche (ba CDN rule "Force Cache Everything" on kora chilo) emon ekta endpoint e ja `Cookie` ba `Authorization` header diye personalized HTML/JSON return kore, othoba response e `Set-Cookie: session_id=...` thakleo CDN cache kore felse.
- **Fix:** Personalized endpoint e strictly `Cache-Control: private, no-store` set korun. CDN policy te rule rakhen jate `Set-Cookie` ba `Authorization` thakle **never cache** hoy. Public HTML shell ar private user data alada korun (cached static/SSR shell + client-side `/api/me` fetch, ba Edge ESI/streaming injection).

### Pitfall 2: Cache Key Fragmentation (Hit Ratio Collapse)
- **Symptom:** CDN dashboard e Cache Hit Ratio hothat 95% theke 10% e neme geche, origin CPU 90% e spike korche, ar CDN bill bere geche — jodio traffic volume same.
- **Root cause:** Marketing campaign unique query parameters (`?fbclid=...`, `?gclid=...`, `?utm_source=...`) add koreche, othoba origin `Vary: User-Agent` ba `Vary: Cookie` emit korche, othoba Signed URL er `sig` ar `exp` params default cache key te dhuke geche. Protiti request unique key banacche.
- **Fix:** CDN Cache Policy te query string **allowlist** mode enforce korun (shudhu `w`, `q`, `page`, `sort` er moto meaningful params rakhun). `Vary` header strictly `Accept-Encoding` e limit korun; device/geo branching lagle Edge Compute diye 2–3 ta coarse bucket e normalize korun. Signed URL signature params cache key theke exclude korun.

### Pitfall 3: Blanket Hard Purge Thundering Herd
- **Symptom:** Deploy script ba CMS button "Purge All (`/*`)" click korar 5 second por origin database CPU 100% e uthe jay, connection pool exhaust hoy, ar users `502`/`504` error dekhe.
- **Root cause:** Hard purge korle global 300+ PoP er shob cached object eksathe delete hoye jay. Peak traffic e thousands of requests eksathe L1 miss kore origin e direct hit kore (cache stampede).
- **Fix:** Static assets e **content-hashed filenames** (`app.<hash>.js`) use korun jate deploy e purge-i na lage. Dynamic pages e `/*` hard purge bondho kore **Surrogate-Key / Cache-Tag** diye targeted **Soft Purge** korun. Sathe **Origin Shield + Request Coalescing** enable rakhun jate concurrent miss collapse hoye 1 ta origin request hoy.

### Pitfall 4: The Edge-to-Origin Database Latency Trap
- **Symptom:** Team REST API handler ke `us-east-1` container theke Edge Compute (Cloudflare Workers / Vercel Edge) e migrate korlo "faster latency" er ashay, kintu p95 latency 180ms theke bere **850ms** hoye gelo!
- **Root cause:** Edge Worker user theke 15ms dure run hocche thik-i, kintu protiti request e 4 ta sequential SQL query korte `us-east-1` er primary PostgreSQL e round-trip korche (`4 × 200ms = 800ms`). Age API server DB er pashe chilo (`4 × 1ms = 4ms` + 1 user RTT `200ms` = `204ms`).
- **Fix:** **Keep compute close to the data it queries.** Edge Compute shudhu stateless logic, edge-cached reads, ba globally replicated edge stores (KV, read replicas) er jonno use korun. Multi-query transactional endpoints primary database er region ei rakhun ar samne DCA + Edge Caching boshan.

### Pitfall 5: Origin Bypass (Direct-to-Origin Attack & Egress Leak)
- **Symptom:** CDN e strict WAF ar rate-limit thaka sotteo attacker origin server down kore diyeche, ba S3 bucket e unexplained $4,000 direct egress charge esheche.
- **Root cause:** Origin load balancer er public IP DNS history (Certificate Transparency / Shodan) theke leak hoyeche ar port 443 shobar jonno open chilo — attacker `Host: example.com` spoofing kore direct origin IP te attack korche, CDN bypass kore!
- **Fix:** Origin firewall / Security Group e shudhu CDN provider er published IP ranges allow korun, ar best practice hisebe **mTLS (Authenticated Origin Pulls)** ba secret custom header (`X-Origin-Verify`) enforce korun. S3/GCS origin er jonno public access completely block kore **Origin Access Control (OAC)** use korun.

### 1-Minute Cheat Sheet

- **Why CDN exists:** Speed of light in fiber (~200,000 km/s) creates 200ms+ transoceanic RTTs; CDNs move TLS termination, caching, and lightweight compute to PoPs 10–30ms from the user.
- **Pull vs Push:** Default to **Pull CDN** (lazy population, stores only hot objects); use **Push CDN** only for massive, predictable catalogs (game patches, 4K VOD).
- **Anycast vs GeoDNS:** **BGP Anycast** shares one IP across 300+ PoPs for instant failover (2–10s) and DDoS absorption; **GeoDNS** routes via DNS replies and is limited by DNS TTLs and resolver location.
- **Cache Key discipline:** Allowlist only content-changing query params (`w`, `page`, `sort`), strip tracking (`utm_*`, `fbclid`) and signature params (`sig`, `exp`), and avoid `Vary: User-Agent` or `Vary: Cookie`.
- **Invalidation hierarchy:** Content-hashed immutable URLs (best, zero purge) > `s-maxage` + `stale-while-revalidate` > Soft Purge by `Cache-Tag` / `Surrogate-Key` > Hard Purge `/*` (avoid in peak traffic).
- **Origin Shielding:** Funnel misses from 300+ edge PoPs through a mid-tier Shield PoP with **Request Coalescing** (`proxy_cache_lock`) to turn 300 duplicate origin fetches into 1.
- **Private content at edge:** Use **Signed URLs** for single files and **Signed Cookies** for multi-segment HLS/DASH video streams; rotate keys via `kid` and never put signatures in the cache key.
- **Edge Compute rule of thumb:** V8 Isolates / Wasm give 0–5ms cold starts for auth, A/B routing, geo-redirects, and header/HTML transforms — but never run chatty multi-query DB logic far away from your primary database.
- **Dynamic Content Acceleration (DCA):** Even uncacheable `POST` APIs get 30%–60% faster via local TCP/TLS termination, HTTP/3 last-mile, pre-warmed edge-to-origin pools, and smart private backbone routing.
- **Lock down the origin:** Block direct public access using S3 OAC, CDN IP allowlists, and mTLS (Authenticated Origin Pulls) so attackers and scrapers can never bypass your CDN.
