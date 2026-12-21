---
title: "HTTP & Edge Caching"
description: "Master HTTP Cache-Control, ETag revalidation, stale-while-revalidate, Vary cache keys, private vs shared caches, and Nginx proxy caching."
---

# HTTP & Edge Caching

> Protiti request jodi browser theke Dhaka, Singapore, ba Virginia er origin server obdhi pouchay, tahole apni network latency ar server bill dutoi noshto korchen. HTTP caching protocol ar edge proxy use kore apni 80%–98% read traffic origin e pouchhanor agei serve korte paren — ei module e amra tar purata mechanics shikhbo.

**Prerequisites:** [Caching Fundamentals](/track-07-caching/01-caching-fundamentals) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta e-commerce platform chalachhen jekhane ekta flash sale shuru hoyeche. 100,000 jon user eki shomoye `GET /api/v1/products/iphone-16` ar homepage er JS/CSS bundle load korche. Apnar backend e khub bhalo Redis cache ache, PostgreSQL tuned, kintu tarpor-o origin server er CPU 95% e uthe gelo ar p99 latency 180ms theke 2.4s e jump korlo. Keno?

Karon protiti request **ekdom origin server porjonto esheche**. User er browser ar apnar API server er majhkhane TCP handshake, TLS negotiation, cross-region network RTT (Dhaka theke US-East e ~240ms), load balancer parsing, JSON serialization, ar outbound bandwidth — shob kichu protiti user er jonno repeat hocche. Emonki ekta 150 KB product JSON jodi 100,000 bar origin theke pathano hoy, sheta shudhu ekta endpoint er jonno **15 GB egress bandwidth** khoroch kore fele.

Application-level cache (Redis ba in-memory map) apnar database bachay, kintu **HTTP & Edge Caching** apnar puro origin fleet ar network path bachay. HTTP specification (RFC 9111) er bhitorei ekta standard, declarative caching protocol built-in ache. Apnar origin server shudhu response header e bole dey: *"Ei response ta ke cache korte parbe, kotokkhon fresh thakbe, expire hole kivabe verify korbe, ar origin down thakle purono copy chalano jabe kina."*

Ekta real-world analogy bhabun. Dhorun ekta famous bakery shokal 8-tay menu publish kore. Protiti customer jodi main kitchen e giye chef ke jiggesh kore "Ajker price koto?", tahole chef ranna korte parbe na. Tar bodole bakery jodi:

1. **Customer er pocket e ekta printed menu card dey** (Browser private cache) jar upore lekha *"Valid for 10 minutes"* — tahole customer 10 minute kitchen e jabe na.
2. **Protiti para-r mor e ekta notice board lagay** (CDN / Edge shared cache) jar upore lekha *"Valid for 1 hour, update background e hobe"* — tahole 10,000 customer notice board dekhei chole jabe; kitchen e shudhu ghontay ekbar phone ashbe.
3. **Menu er niche ekta version number likhe dey**, jemon `v42` (`ETag`). 10 minute por customer phone kore bole "Amar kache `v42` ache, kichu change hoyeche?" Chef bole "Na, same" (`304 Not Modified`) — puro menu abar porte holo na.

HTTP caching chhara production e ki bhenge jay?

- **Origin overload & egress cost explosion:** Static asset ar read-heavy public API traffic origin cluster ke drown kore dey; cloud egress bill (typically $0.08–$0.09 per GB) exponentially bere jay.
- **Unavoidable physics latency:** Speed of light ke bypass kora jay na. User theke origin 10,000 km dure thakle protiti uncached round-trip e 150–250ms fixed tax dite hoy.
- **Origin outage = total site blackout:** Edge layer e stale fallback na thakle 30-second origin deploy glitch ba DB failover o user der jonno full `502 Bad Gateway` hoye jay.

Real world e Netflix, Cloudflare, GitHub, Shopify, ar Stripe er moto company gulo multi-tier HTTP caching chara choltei pare na — static JS/CSS er jonno 99.9%+ hit ratio, public catalog API er jonno 90%+ edge offload, ar authenticated API er jonno conditional `ETag` revalidation use kore bandwidth 60%–80% komay.

## 2. Architecture & Visual Diagram

Modern web request path e HTTP caching ekta layer na — eta ekta **multi-tier cache hierarchy** ([Caching Fundamentals](/track-07-caching/01-caching-fundamentals)). Request browser theke ber hoye origin e pouchhanor age koyekta cache boundary cross kore:

```mermaid
flowchart LR
  U["User Browser (Private Cache)"] -->|"1. Cache miss or expired"| EDGE["CDN Edge PoP (Shared Cache)"]
  EDGE -->|"2. Edge miss (Shield or Origin)"| NGINX["Origin Reverse Proxy (Nginx Cache)"]
  NGINX -->|"3. Proxy miss (Lock coalescing)"| APP["Stateless API Origin"]
  APP -->|"4. App cache / DB"| DB[("Redis / PostgreSQL")]
  APP -. "Cache-Control, ETag, Vary" .-> NGINX
  NGINX -. "X-Cache-Status + Headers" .-> EDGE
  EDGE -. "Age, Cache-Control" .-> U
```

**Diagram walkthrough:**

- **Tier 1 — Browser Private Cache:** User er nijer device e thake. Shobcheye fast (0ms network RTT, disk ba RAM theke < 2ms e serve hoy). Ekhane `private` ar `public` dui dhoroner response-i store kora jay, karon eta single user er jonno isolated.
- **Tier 2 — CDN Edge PoP (Shared Cache):** User er kachakachi geographical location e thake (10–30ms RTT). Onek user same cached object share kore ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)). Tai ekhane shudhu non-personalized, shared response store kora safe.
- **Tier 3 — Origin Reverse Proxy (Nginx / Varnish):** Apnar data center ba VPC er entry point e boshe ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)). CDN miss hole ba multi-CDN setup e origin shield hisebe kaaj kore. `proxy_cache_lock` diye request coalescing kore origin app ke stampede theke bachay.
- **Tier 4 — Origin App + Data Tier:** Shudhu cache miss ba revalidation request ekhane ashe. Origin server response er shathe authoritative caching headers (`Cache-Control`, `CDN-Cache-Control`, `ETag`, `Last-Modified`, `Vary`) pathay, ja uporer shob tier er behavior control kore.

Nicher sequence diagram ta dekhay kivabe ekta cached response er lifecycle chole — initial `200 OK`, fresh hit, stale `ETag` revalidation (`304 Not Modified`), ar background `stale-while-revalidate`:

```mermaid
sequenceDiagram
  participant B as Browser
  participant E as Edge Cache
  participant O as Origin API

  B->>E: GET /api/products/42
  E->>O: GET /api/products/42 (MISS)
  O-->>E: 200 OK (s-maxage=60, swr=300, ETag v1)
  E-->>B: 200 OK (max-age=10, ETag v1, Age 0)

  Note over B,E: Within 10s - Browser serves locally (0ms RTT)

  B->>E: GET /api/products/42 (after 15s, If-None-Match v1)
  E-->>B: 304 Not Modified (HIT from Edge, 0B body)

  Note over E,O: At 75s - Edge copy is stale (inside 300s swr window)

  B->>E: GET /api/products/42
  E-->>B: 200 OK (STALE served immediately, 18ms)
  E->>O: Async GET /api/products/42 (If-None-Match v1)
  O-->>E: 200 OK (ETag v2, fresh body)
```

Ei sequence ta kheyal korun: second request e browser 15 second por revalidate korlo, kintu Edge er kache ekhono fresh copy (60s `s-maxage`) thakay origin ke touch-i korlo na — shudhu `304 Not Modified` pathiye dilo. Ar 75 second e Edge copy expire howar por-o user ke wait korte holo na; Edge immediately stale response dilo ar background e origin theke `v2` fetch kore cache refresh korlo.

## 3. Deep Dive & Working Mechanism

HTTP caching ke bujhte hole RFC 9111 (HTTP Caching) er 6 ta core building block step by step bujhte hobe. Ekhane shobcheye beshi bug hoy header er subtle interaction na bujhar karone.

### 3.1 `Cache-Control` Directives in Depth

`Cache-Control` holo modern HTTP caching er primary control plane. Purono HTTP/1.0 er `Expires` ar `Pragma: no-cache` ekhon legacy fallback matro; `Cache-Control` thakle RFC 9111 onujayi `Expires` ignore kora hoy.

Response `Cache-Control` directive gulo ke 4 ta category te bhag kora jay:

#### A. Cacheability & Scope Directives

1. **`public`**: Explicit permission je kono cache (browser, CDN, corporate proxy) response ta store korte pare — emonki jokhon request e `Authorization` header thake ba response status code normally non-cacheable hoy. **Danger:** Authenticated endpoint e bhule `public` dile ek user er data onno user er kache leak hobe.
2. **`private`**: Shudhu single-user client cache (browser) store korte parbe. Kono shared cache (CDN, Nginx reverse proxy, ISP proxy) eta store korbe na. User profile, cart, dashboard API er jonno eta mandatory jodi browser caching chan.
3. **`no-store`**: Sabcheye strict directive. Kono cache — browser ba shared — response er kono ongsho disk ba memory te persist korbe na. Banking transaction receipt, OTP response, password reset token, ar sensitive PII er jonno `Cache-Control: no-store` use korun.
4. **`no-cache`**: Eta shobcheye beshi misunderstood directive! `no-cache` mane *"cache korbe na"* **NA**. Er ashol mane: *"Cache store korte parbe, kintu protiti request e fresh use korar age origin (ba upstream cache) er shathe revalidate korte hobe (`If-None-Match` / `If-Modified-Since`)."* Origin jodi `304 Not Modified` dey, tahole cached body reuse hoy. HTML entry point (`index.html`) er jonno `no-cache` ideal pattern.

#### B. Freshness Lifetime Directives

Cache kivabe decide kore ekta stored response **fresh** naki **stale**? RFC 9111 er simple formula:

```text
current_age = max(0, response_time - date_header) + age_header + resident_time
is_fresh    = current_age < freshness_lifetime
```

- **`max-age=<seconds>`**: Response generate howar por koto second fresh thakbe (browser ar shared cache duitar jonnoi default). Example: `max-age=300` mane 5 minute.
- **`s-maxage=<seconds>`**: Shudhu **shared caches** (CDN, reverse proxy) er jonno `max-age` ke override kore. Browser `s-maxage` ignore kore. Eta khub powerful: apni `Cache-Control: public, max-age=30, s-maxage=3600` dile CDN 1 ghonta cache rakhbe (origin offload), kintu browser matro 30 second rakhbe — fole apni CDN purge korle 30 second er moddhei shob user notun content pabe!
- **`CDN-Cache-Control` & `Surrogate-Control` (Targeted Cache Control — RFC 9213):** Real production e onek shomoy CDN ar reverse proxy er jonno alada TTL lage. `CDN-Cache-Control: max-age=86400` header ta Cloudflare, Fastly, Akamai, ar CloudFront standard hisebe support kore, ar eta downstream browser e pathanor age strip kora ba ignore kora hoy. Ete origin shohojei browser (`Cache-Control: public, max-age=60`) ar CDN (`CDN-Cache-Control: max-age=3600`) er policy decouple korte pare.

#### C. Revalidation & Mutation Directives

- **`must-revalidate`**: Response stale hoye gele cache kono obosthatei stale copy serve korte parbe na — origin unreachable holeo na (barong `504 Gateway Timeout` return korbe). Financial quote ba strict inventory display te eta lage.
- **`proxy-revalidate`**: `must-revalidate` er motoi, kintu shudhu shared cache er jonno apply hoy.
- **`immutable`**: Browser ke bole *"freshness lifetime er bhitore ei URL er content kokhonoi change hobe na, tai user reload button click korleo conditional revalidation (`If-None-Match`) pathio na."* Content-hashed static asset (`/static/app.8f3c2a1b.js`) er jonno `Cache-Control: public, max-age=31536000, immutable` holo gold standard (1 year = 31,536,000 seconds).
- **`no-transform`**: Intermediate proxy ba mobile carrier gateway ke image re-compress kora ba HTML/JS minify kora theke atkay.

#### D. Freshness Precedence Rule (RFC 9111)

Shared cache jokhon freshness lifetime calculate kore, tokhon priority order holo:
1. Targeted header (`CDN-Cache-Control` / `Cloudflare-CDN-Cache-Control`, if supported by that CDN)
2. `s-maxage`
3. `max-age`
4. `Expires` minus `Date`
5. Heuristic freshness (rarely desired — jemon `Last-Modified` age er 10% — tai production e always explicit `Cache-Control` din).

### 3.2 `ETag`, `Last-Modified` & Conditional Requests

Jokhon cached response stale hoye jay (ba `no-cache` set thake), tokhon puro payload abar download korar dorkar nai jodi origin e data change na hoye thake. Ekhanei **Conditional Requests (RFC 9110)** ashe.

#### Two Validator Types

1. **Time-based validator — `Last-Modified`:**
   - Origin pathay: `Last-Modified: Sat, 19 Dec 2026 14:00:00 GMT`
   - Client pore revalidate korar shomoy pathay: `If-Modified-Since: Sat, 19 Dec 2026 14:00:00 GMT`
   - **Limitation:** Resolution matro **1 second**. Ek second e resource duibar update hole `Last-Modified` dhorar upay nai. Ta chara distributed server cluster e clock skew thakle ba file regenerate hole (content same thakleo timestamp change hole) false cache miss hoy.

2. **Content-based validator — `ETag` (Entity Tag):**
   - Origin content er hash ba database row version theke ekta opaque string banay: `ETag: "sha256-9f86d081884c"` ba `ETag: "v42"`.
   - Client pore pathay: `If-None-Match: "sha256-9f86d081884c"`.
   - Origin check kore: current ETag ki client er ETag er shoman?
     - **Match:** Origin return kore `304 Not Modified` with **empty body** (0 bytes payload) plus updated `Cache-Control` / `Date` headers. Client er cache timer reset hoy ar purono body reuse kore.
     - **Mismatch:** Origin return kore `200 OK` with notun body ar notun `ETag`.

#### Strong vs Weak ETags

HTTP dui dhoroner ETag define kore:

- **Strong ETag (`"abc123"`):** Byte-for-byte identical guarantee. Range requests (`Range: bytes=0-1023`, resume-able video/file download) ar `If-Match` optimistic locking er jonno strong ETag lagbe.
- **Weak ETag (`W/"abc123"`):** Semantically equivalent, kintu byte-for-byte identical na-o hote pare (jemon JSON key order change hoyeche ba on-the-fly gzip compression byte alada koreche). Nginx ba reverse proxy jokhon response ke dynamically gzip kore, tokhon strong ETag ke automatically weak ETag (`W/"..."`) e downgrade kore dey — karon compressed bytes ar uncompressed bytes same na!

**RFC 9110 Precedence Rule:** Request e jodi `If-None-Match` ar `If-Modified-Since` dutoi thake, tahole server **shudhu `If-None-Match` evaluate korbe** ar `If-Modified-Since` ignore korbe. Shudhu `If-None-Match` absent thaklei `If-Modified-Since` check hobe.

**Bonus pattern — Optimistic Concurrency Control:** `ETag` shudhu `GET` caching e na, `PUT` / `PATCH` write conflict (lost update) atkateo use hoy. Client `If-Match: "v42"` pathay; database e version already `"v43"` hoye gele server `412 Precondition Failed` return kore ([REST API Design](/track-03-api-design/01-rest-api-design)).

### 3.3 `stale-while-revalidate` & `stale-if-error` (RFC 5861)

Standard TTL caching er ekta boro problem ache: **latency cliff**. Dhorun `s-maxage=60`. Prothom 60 second shob request 15ms e edge cache theke serve holo. 61st second e je unlucky user ashbe, tar request cache miss hoye origin e jabe — take 250ms wait korte hobe. P99 tail latency spike kore jay ([Latency & Percentiles](/track-01-foundations/03-performance-latency-throughput)).

RFC 5861 ei problem er duita brilliant extension dey:

#### 1. `stale-while-revalidate=<seconds>` (SWR)

Example header:
`Cache-Control: public, s-maxage=60, stale-while-revalidate=300`

Timeline ta kheyal korun:
- **`0s – 60s` (Fresh window):** Cache directly serve kore; origin e kono request jay na.
- **`60s – 360s` (Stale-while-revalidate window = 300s):** Request ashle cache **immediately stale copy return kore** (latency 15ms-i thake!) ar **asynchronously background e** origin e ekta revalidation request (`If-None-Match`) pathay. Background fetch shesh hole cache entry update hoye age `0` e reset hoye jay.
- **`> 360s` (Expired beyond SWR):** Cache ar stale copy dite parbe na; synchronous blocking fetch korte hobe origin theke.

Er fole hot endpoints er p99 latency practically flat thake — user kokhonoi synchronous origin fetch er penalty pay na, jotokkhon periodic traffic ashche.

#### 2. `stale-if-error=<seconds>` (SIE)

Example header:
`Cache-Control: public, s-maxage=60, stale-while-revalidate=300, stale-if-error=86400`

Jodi revalidation er shomoy origin server `500`, `502`, `503`, `504` return kore ba TCP timeout khay, tahole cache error ta user ke na dekhiye **24 ghonta (86,400s) porjonto purono stale copy serve korte parbe**.

Production resilience e eta game-changer. Apnar origin database jodi 5 minute er jonno failover kore, product catalog, blog post, ar marketing page gulo user der kache **100% up** thakbe!

### 3.4 `Vary` Header & Cache Key Explosion

By default, ekta HTTP cache response store kore **Method + Scheme + Host + Path + Query String** ei key er under e (jemon `GET https://api.example.com/v1/products?page=1`).

Kintu dhorun eki URL e ek browser `Accept-Encoding: br` (Brotli) support kore, ar ek purono client `Accept-Encoding: gzip` support kore. Edge cache jodi Brotli-compressed response store kore gzip-only client ke diye dey, tahole client garbage binary pabe ar crash korbe!

Ei problem solve kore **`Vary`** response header. Origin bole dey:

```http
Vary: Accept-Encoding
```

Ekhon cache key er shathe request er `Accept-Encoding` header er value add hoye jay:
- Key 1: `GET|https://api.example.com/v1/products|br`
- Key 2: `GET|https://api.example.com/v1/products|gzip`

#### The Cache Key Explosion Trap

`Vary` khub powerful, kintu bhul header e `Vary` dile apnar cache hit ratio 95% theke **< 2%** e neme jabe. Keno? Cardinality math dekhun:

- `Vary: Accept-Encoding` → 3–4 ta distinct variant (`br`, `gzip`, `zstd`, identity). Hit ratio: **~95%+**.
- `Vary: Accept-Language` → browser raw header pathay jemon `en-US,en;q=0.9,bn;q=0.8` ar `en-GB,en;q=0.7`. Thousands of combinations! Hit ratio drop kore **~25%** e.
- `Vary: User-Agent` → hazar hazar browser version, OS build, mobile model string (e.g., Chrome 131.0.6778.85 vs 131.0.6778.86). Millions of unique keys! Hit ratio: **< 1%**, ar cache eviction thrashing shuru hoy.
- `Vary: Cookie` → protiti user er unique session cookie thake. Shared cache practically **useless** hoye jay; protiti user alada cache entry toiri kore RAM/disk bhore fele.

**Production Fix — Edge Normalization:**
1. Kono high-cardinality header (`User-Agent`, `Cookie`, `X-Forwarded-For`) kokhonoi `Vary` te diben na.
2. Device-specific response lagle Edge/Nginx e `User-Agent` ke 2–3 ta bucket e normalize korun (`X-Device-Type: mobile | desktop`), ar tarpor `Vary: X-Device-Type` use korun.
3. Language er jonno URL path (`/en/products`, `/bn/products`) use kora `Vary: Accept-Language` er cheye onek beshi cache-friendly.
4. `Accept-Encoding` o Edge e normalize korun (jemon `br` support korle always `br`, nahole `gzip`, nahole empty) jate `gzip, deflate, br` ar `br, gzip` duita alada cache entry na banay.

### 3.5 Private vs Shared Caches & Security Boundaries

HTTP caching e shobcheye bhoyonkor bug latency na — **data leakage**. Jokhon User A er sensitive data (invoice, account email, CSRF token) CDN ba Nginx shared cache e store hoye User B ke serve hoye jay, sheta ekta Sev-1 security incident ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).

RFC 9111 shared cache er jonno kichu strict default rules define kore:

1. **`Authorization` header rule:** Request e `Authorization` header thakle shared cache response ta **store korbe na**, jotokkhon na response explicit bhabe `public`, `s-maxage`, ba `must-revalidate` bole. Kintu onek app cookie-based auth use kore (`Cookie: session_id=...`) — ar RFC 9111 onujayi `Cookie` header thakleo default rule e cache stop howa guaranteed na, jodi na CDN/proxy config explicitly `Cookie` dekhe bypass kore!
2. **`Set-Cookie` danger:** Response e `Set-Cookie` header thakle shared cache jodi oita cache kore fele, tahole User A er session cookie User B er browser e set hoye jabe (instant account takeover!). Production CDN ar Nginx e always ensure korte hoy je `Set-Cookie` thakle response cache hobe na, ba public static/catalog endpoint kokhonoi `Set-Cookie` emit korbe na.
3. **Personalized vs Public split (Donut / Edge Split pattern):** Ekta e-commerce product page er 95% content (title, image, description, price) shob user er jonno same, ar 5% (user name, cart count, personalized recommendation) user-specific. Puro HTML page `private` korle apni edge caching haraben. Tar bodole:
   - Static shell + product catalog JSON → `Cache-Control: public, max-age=60, s-maxage=3600, stale-while-revalidate=300` (Edge cached, zero cookie dependency).
   - User cart + profile widget → separate endpoint `GET /api/v1/me/cart` with `Cache-Control: private, no-store` (never shared-cached).

### 3.6 Nginx Proxy Cache Internals

Application origin er shamne Nginx ke ekta high-performance HTTP reverse proxy cache (origin shield) hisebe deploy kora industry standard. Nginx kivabe internally kaaj kore?

1. **Two-tier storage architecture:**
   - **Shared Memory Zone (`keys_zone=api_cache:50m`):** Cache key (MD5 hash), metadata, TTL, ar LRU list RAM e thake. 1 MB RAM e roughly **8,000 keys** dhore; tai `50m` zone e ~400,000 active cache keys track kora jay.
   - **Disk Storage (`levels=1:2`, `max_size=10g`):** Actual HTTP response headers ar body local NVMe/SSD te file hisebe store hoy. `levels=1:2` mane 2-level nested directory (`/var/cache/nginx/api/c/29/b7f54b...`) toiri hoy jate ekta single folder e lakho file jome filesystem inode lookup slow na hoy.
2. **Cache Manager & Cache Loader:** Nginx start hole `cache loader` background e disk theke metadata memory te load kore. Runtime e `cache manager` process periodically check kore: `inactive` timeout par howa entry delete kore ar disk usage `max_size` exceed korle LRU (Least Recently Used) order e evict kore ([Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)).
3. **Stampede protection (`proxy_cache_lock on`):** Ekta hot URL expire hole eki milliseconds e 500 ta concurrent request ashle ki hobe? `proxy_cache_lock on` korle Nginx shudhu **prothom 1 ta request** origin e pathay; baki 499 ta request memory te wait kore (`proxy_cache_lock_timeout 5s`). Prothom request cache populate korar shathe shathe baki 499 ta cache thekei serve hoye jay. Eta holo built-in request coalescing ([Distributed Caching Failure Modes](/track-07-caching/05-distributed-caching-failure-modes)).
4. **Zero-latency background refresh (`proxy_cache_background_update on`):** `proxy_cache_use_stale updating` er shathe eta on korle Nginx RFC 5861 er `stale-while-revalidate` natively implement kore — stale response client ke immediately diye background subrequest diye origin theke update ane.
5. **Conditional origin fetch (`proxy_cache_revalidate on`):** Stale object refresh korar shomoy Nginx origin ke `If-None-Match` / `If-Modified-Since` pathay. Origin `304 Not Modified` dile Nginx disk e existing body rekhe shudhu metadata/TTL update kore — origin network bandwidth ar CPU dutoi bache!

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Nginx Origin Shield & Proxy Cache Config

Nicher `nginx.conf` ta ekta real-world production reverse proxy cache setup — ekhane immutable static asset, SWR-enabled public catalog API, ar uncacheable authenticated API tinta-i properly isolated, stampede-protected, ar observable (`X-Cache-Status`) kora hoyeche.

```nginx
# /etc/nginx/conf.d/edge-cache.conf
# Define disk cache zone:
# - levels=1:2 avoids putting 100k+ files in one flat directory
# - keys_zone=api_cache:64m stores ~512k cache keys in shared RAM
# - max_size=20g caps SSD usage via LRU eviction
# - inactive=24h drops items untouched for 24 hours
# - use_temp_path=off writes directly to cache dir to avoid cross-fs copy
proxy_cache_path /var/cache/nginx/api
    levels=1:2
    keys_zone=api_cache:64m
    max_size=20g
    inactive=24h
    use_temp_path=off;

upstream origin_api {
    server 10.0.1.10:3000 max_fails=3 fail_timeout=15s;
    server 10.0.1.11:3000 max_fails=3 fail_timeout=15s;
    keepalive 64; # reuse TCP connections to origin
}

# Normalize Accept-Encoding to prevent cache key fragmentation
map $http_accept_encoding $norm_encoding {
    default "";
    "~*br"  "br";
    "~*gzip" "gzip";
}

# Bypass cache if the client sends Authorization or a session cookie
map $http_authorization $has_auth {
    default 1;
    ""      0;
}

map $cookie_session_id $has_session_cookie {
    default 1;
    ""      0;
}

server {
    listen 443 ssl http2;
    server_name api.example.com;

    # 1. Public read-heavy catalog API with SWR + stampede protection
    location /api/v1/catalog/ {
        proxy_pass http://origin_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header Accept-Encoding $norm_encoding;

        proxy_cache api_cache;
        # Explicit cache key with normalized encoding (never raw User-Agent/Cookie)
        proxy_cache_key "$scheme|$request_method|$host|$uri|$is_args$args|$norm_encoding";
        proxy_cache_methods GET HEAD;

        # Never serve or store cached responses for authenticated requests
        proxy_cache_bypass $has_auth $has_session_cookie;
        proxy_no_cache $has_auth $has_session_cookie $upstream_http_set_cookie;

        # Default fallback TTLs only if origin omits Cache-Control
        proxy_cache_valid 200 206 1m;
        proxy_cache_valid 301 302 10m;
        proxy_cache_valid 404 30s;

        # Stampede protection (single-flight request coalescing)
        proxy_cache_lock on;
        proxy_cache_lock_age 5s;
        proxy_cache_lock_timeout 5s;

        # Serve stale during origin outage OR while updating in background (SWR + SIE)
        proxy_cache_use_stale error timeout invalid_header updating
                              http_500 http_502 http_503 http_504;
        proxy_cache_background_update on;

        # Use If-None-Match / If-Modified-Since when revalidating with origin
        proxy_cache_revalidate on;

        # Timeouts so slow origin does not exhaust Nginx workers
        proxy_connect_timeout 2s;
        proxy_read_timeout 5s;

        # Expose cache hit/miss state for observability & debugging
        add_header X-Cache-Status $upstream_cache_status always;
    }

    # 2. Private / authenticated endpoints: explicitly disable shared caching
    location /api/v1/me/ {
        proxy_pass http://origin_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_cache off;
        add_header X-Cache-Status "BYPASS-PRIVATE" always;
    }

    # 3. Content-hashed static assets: aggressive 1-year immutable caching
    location /static/ {
        proxy_pass http://origin_api;
        proxy_cache api_cache;
        proxy_cache_key "$scheme|$host|$uri|$norm_encoding";
        proxy_cache_valid 200 365d;
        proxy_cache_lock on;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-Cache-Status $upstream_cache_status always;
    }
}
```

**Banglish explanation:**
Ei config e char-ta critical production pattern kheyal korun:
1. **`map $http_accept_encoding $norm_encoding`:** Client `gzip, deflate, br` pathak ba `br, gzip` pathak — duto-i `"br"` e normalize hocche. Fole cache key explode korbe na.
2. **`proxy_cache_bypass` + `proxy_no_cache`:** Request e `Authorization` header ba `session_id` cookie thakle, othoba origin response e `Set-Cookie` thakle, Nginx sheta kokhonoi shared cache e dhokabe na.
3. **`proxy_cache_lock on` + `proxy_cache_background_update on`:** Hot key expire hole 1 ta background request origin e jabe ar baki shob user immediately stale data pabe — p99 latency flat thakbe ar origin CPU safe thakbe.
4. **`X-Cache-Status`:** Protiti response e `HIT`, `MISS`, `STALE`, `REVALIDATED`, ba `BYPASS` dekha jay, ja Prometheus/log pipeline e feed kore apni exact cache hit ratio monitor korte paren ([Observability Fundamentals](/track-13-observability/01-observability-fundamentals)).

### 4.2 TypeScript Origin Handler: `ETag`, Conditional `304`, and Targeted Cache Headers

Origin server e kivabe cleanly strong/weak `ETag` generate korte hoy, RFC 9110 precedence rule mene `If-None-Match` vs `If-Modified-Since` evaluate korte hoy, ar public vs private endpoints e type-safe `Cache-Control` header set korte hoy — ta nicher Node.js 20+ TypeScript module e dekhano holo.

```ts
// src/http/cache-headers.ts
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_DAY = 86_400;

export interface CachePolicy {
  visibility: "public" | "private" | "no-store";
  maxAgeSeconds?: number;
  sharedMaxAgeSeconds?: number;
  cdnMaxAgeSeconds?: number;
  staleWhileRevalidateSeconds?: number;
  staleIfErrorSeconds?: number;
  mustRevalidate?: boolean;
  noCache?: boolean;
  immutable?: boolean;
  varyHeaders?: readonly string[];
}

export function buildCacheControlHeader(policy: CachePolicy): string {
  if (policy.visibility === "no-store") {
    return "no-store";
  }

  const directives: string[] = [policy.visibility];

  if (policy.noCache) {
    directives.push("no-cache");
  }
  if (policy.maxAgeSeconds !== undefined) {
    directives.push(`max-age=${Math.max(0, Math.floor(policy.maxAgeSeconds))}`);
  }
  if (policy.visibility === "public" && policy.sharedMaxAgeSeconds !== undefined) {
    directives.push(`s-maxage=${Math.max(0, Math.floor(policy.sharedMaxAgeSeconds))}`);
  }
  if (policy.staleWhileRevalidateSeconds !== undefined) {
    directives.push(`stale-while-revalidate=${policy.staleWhileRevalidateSeconds}`);
  }
  if (policy.staleIfErrorSeconds !== undefined) {
    directives.push(`stale-if-error=${policy.staleIfErrorSeconds}`);
  }
  if (policy.mustRevalidate) {
    directives.push("must-revalidate");
  }
  if (policy.immutable) {
    directives.push("immutable");
  }

  return directives.join(", ");
}

/** Generate a deterministic strong or weak ETag from serialized payload bytes. */
export function computeETag(body: Buffer, weak = false): string {
  const digest = createHash("sha256").update(body).digest("base64url").slice(0, 22);
  return weak ? `W/"${digest}"` : `"${digest}"`;
}

/** RFC 9110 weak comparison: strip optional W/ prefix before matching opaque tags. */
function weakETagMatches(ifNoneMatchHeader: string, currentETag: string): boolean {
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === "*") {
    return true;
  }

  const normalize = (tag: string): string => tag.trim().replace(/^W\//, "");
  const target = normalize(currentETag);

  return trimmed
    .split(",")
    .map(normalize)
    .some((candidate) => candidate === target);
}

/**
 * Evaluate conditional GET/HEAD headers strictly following RFC 9110 Section 13.2.2:
 * If-None-Match takes precedence over If-Modified-Since when both are present.
 */
export function isNotModified(
  req: IncomingMessage,
  currentETag: string,
  lastModified: Date
): boolean {
  const ifNoneMatch = req.headers["if-none-match"];
  if (typeof ifNoneMatch === "string" && ifNoneMatch.length > 0) {
    return weakETagMatches(ifNoneMatch, currentETag);
  }

  const ifModifiedSince = req.headers["if-modified-since"];
  if (typeof ifModifiedSince === "string" && ifModifiedSince.length > 0) {
    const clientTimeMs = Date.parse(ifModifiedSince);
    if (Number.isNaN(clientTimeMs)) {
      return false; // Malformed HTTP-date: ignore header per RFC 9110
    }
    // Truncate resource timestamp to whole seconds (HTTP-date resolution)
    const resourceSeconds = Math.floor(lastModified.getTime() / 1000);
    const clientSeconds = Math.floor(clientTimeMs / 1000);
    return resourceSeconds <= clientSeconds;
  }

  return false;
}

export interface ProductPayload {
  id: string;
  name: string;
  priceCents: number;
  updatedAt: Date;
}

/** Example handler serving a cacheable public catalog product with conditional 304 support. */
export function sendCatalogProduct(
  req: IncomingMessage,
  res: ServerResponse,
  product: ProductPayload
): void {
  const body = Buffer.from(
    JSON.stringify({
      id: product.id,
      name: product.name,
      priceCents: product.priceCents,
      updatedAt: product.updatedAt.toISOString(),
    }),
    "utf8"
  );

  const etag = computeETag(body, true); // Weak ETag safe with downstream gzip/br compression
  const policy: CachePolicy = {
    visibility: "public",
    maxAgeSeconds: SECONDS_PER_MINUTE,           // Browser fresh for 60s
    sharedMaxAgeSeconds: 5 * SECONDS_PER_MINUTE, // Shared proxies fresh for 5m
    cdnMaxAgeSeconds: 15 * SECONDS_PER_MINUTE,   // CDN PoP fresh for 15m
    staleWhileRevalidateSeconds: 10 * SECONDS_PER_MINUTE,
    staleIfErrorSeconds: SECONDS_PER_DAY,
    varyHeaders: ["Accept-Encoding"],
  };

  res.setHeader("Cache-Control", buildCacheControlHeader(policy));
  if (policy.cdnMaxAgeSeconds !== undefined) {
    res.setHeader(
      "CDN-Cache-Control",
      `max-age=${policy.cdnMaxAgeSeconds}, stale-while-revalidate=${policy.staleWhileRevalidateSeconds}`
    );
  }
  res.setHeader("ETag", etag);
  res.setHeader("Last-Modified", product.updatedAt.toUTCString());
  res.setHeader("Vary", (policy.varyHeaders ?? []).join(", "));
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (isNotModified(req, etag, product.updatedAt)) {
    // 304 MUST include caching headers (Cache-Control, ETag, Vary) and NO body
    res.statusCode = 304;
    res.end();
    return;
  }

  res.statusCode = 200;
  res.setHeader("Content-Length", body.byteLength);
  res.end(body);
}
```

**Banglish explanation:**
Ekhane kichu subtle engineering detail kheyal korun ja real production e bug atkay:
- **`isNotModified` precedence:** RFC 9110 onujayi `If-None-Match` thakle `If-Modified-Since` check kora hoy na, ar `Last-Modified` millisecond theke second e truncate kora hoyeche (karon HTTP-date format e sub-second thake na; truncate na korle `resourceMs > clientMs` hoye protiti request false-miss hoto!).
- **Weak ETag for JSON APIs:** `computeETag(body, true)` weak ETag generate kore, karon Cloudflare ba Nginx response ke Brotli/gzip korleo weak comparison (`W/"..."`) valid thake.
- **304 response headers:** `304 Not Modified` pathanor shomoy-o `Cache-Control`, `ETag`, `Last-Modified`, ar `Vary` header pathate hoy, jate browser ar edge cache tader TTL timer reset korte pare.

### 4.3 Wire-Level HTTP Revalidation Trace

Nicher HTTP trace ta dekhay browser ar CDN edge er moddhe actual wire headers kivabe exchange hoy:

```http
# --- 1. Initial Request (Cache MISS at CDN Edge) ---
GET /api/v1/catalog/sku-9001 HTTP/2
Host: api.example.com
Accept-Encoding: br, gzip

# --- Origin -> Edge -> Browser Response ---
HTTP/2 200 OK
Content-Type: application/json; charset=utf-8
Content-Encoding: br
Content-Length: 412
Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=600, stale-if-error=86400
CDN-Cache-Control: max-age=900, stale-while-revalidate=600
ETag: W/"4b227777d4dd1fc61c6f88"
Last-Modified: Sat, 19 Dec 2026 14:10:00 GMT
Vary: Accept-Encoding
Age: 0
X-Cache-Status: MISS

# --- 2. Follow-up Request after 75s (Browser stale, Edge still FRESH) ---
GET /api/v1/catalog/sku-9001 HTTP/2
Host: api.example.com
Accept-Encoding: br, gzip
If-None-Match: W/"4b227777d4dd1fc61c6f88"
If-Modified-Since: Sat, 19 Dec 2026 14:10:00 GMT

# --- Edge responds directly with 304 (Origin untouched, 0-byte body) ---
HTTP/2 304 Not Modified
Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=600, stale-if-error=86400
ETag: W/"4b227777d4dd1fc61c6f88"
Vary: Accept-Encoding
Age: 75
X-Cache-Status: HIT
```

**Banglish explanation:**
Second response e `Age: 75` header ta dekhun — RFC 9111 onujayi shared cache response e `Age` header add kore jate browser bujhte pare object ta edge e already 75 second dhore boshe ache. Jodi browser er `max-age=60` hoy ar Edge `Age: 75` pathay, tahole browser oita abar stale mone korbe; tai `max-age` ar `s-maxage` er shathe `Age` er interaction bujha khub dorkar (jemon browser fresh rakhte `CDN-Cache-Control` use kora ba browser `max-age` ke appropriate rakha).

## 5. System Designer's Trade-offs

Kon endpoint e kon HTTP caching policy bosaben? Niche 5 ta standard pattern er side-by-side comparison dewa holo:

| Strategy | Typical Header | Origin Offload | Max Staleness | Best Fit | Primary Risk |
|---|---|---|---|---|---|
| Content-hashed immutable | `public, max-age=31536000, immutable` | 99.9%+ | Zero (URL changes on edit) | JS/CSS bundles, fonts, versioned media | Unhashed URL e bhule dile broken client permanently stuck |
| Short TTL + SWR + SIE | `public, max-age=30, s-maxage=300, stale-while-revalidate=600, stale-if-error=86400` | 95%–99% | Up to `s-maxage + swr` | Product catalog, news articles, public feeds | Price/inventory update kichu minute delay dekhaite pare |
| Always revalidate (`no-cache` + `ETag`) | `public, no-cache` + `ETag` | 0% request count, 70%–95% bandwidth | Zero (always verified) | `index.html`, frequently changing configs, docs | Protiti request e 1 RTT network trip lagbei |
| Private browser cache | `private, max-age=60` | 40%–70% (repeat navigations) | 60s per user | User profile, notification preferences, recent orders | Multi-device user onno device e update korle 60s stale |
| Uncacheable (`no-store`) | `no-store` | 0% | Zero | Checkout, payment status, OTP, auth tokens, bank ledger | Full origin load ar latency protiti request e |

### When to use HTTP & Edge Caching

- **Read-heavy public or semi-public data:** E-commerce catalog, landing pages, media, public APIs, documentation, ar news feeds jekhane read:write ratio 100:1 ba tar beshi.
- **Global user base:** User ra origin region theke 100ms+ dure thakle edge caching latency 5x–10x komay.
- **Spiky / viral traffic:** Flash sales, breaking news, ba marketing drops jekhane origin auto-scaling (2–5 minute lag) traffic spike dhorar agei crash kore jabe — edge cache millisecond e 100x burst absorb kore.
- **High bandwidth payloads:** Large JSON lists, images, video chunks (HLS/DASH segments), JS/CSS bundles jekhane cloud egress bill boro cost driver.

### When NOT to use Shared Edge Caching

- **Strict real-time transactional data:** Live stock order book, seat availability during checkout, payment authorization, bank balance — ekhane 1 second staleness o double-booking ba financial loss korte pare.
- **Highly personalized per-user responses:** User-specific timeline, private inbox, admin dashboard — shared cache e hit ratio close to 0% hobe, ulto PII leakage er catastrophic risk thakbe.
- **Non-idempotent write endpoints:** `POST`, `PUT`, `PATCH`, `DELETE` — HTTP caching designed for safe `GET` and `HEAD` requests.
- **Dynamic high-cardinality search queries:** Arbitrary free-text search with 10 filter parameters ar pagination — unique URL combinations eto beshi je edge cache hit ratio 10% er niche thakbe ar memory pollution hobe (ekhane application-level Redis/Elasticsearch cache bhalo kaaj kore).

### Pros

- **Lowest possible latency:** Browser cache = 0ms network RTT; CDN edge = 10–30ms RTT globally.
- **Massive cost & origin reduction:** 95% edge hit ratio mane apnar origin fleet 20x chhoto rakha jay ar cloud egress bill dramatically kome.
- **Built-in resilience:** `stale-if-error` origin outage ke user der kach theke hide kore dey.
- **Standardized & zero-client-code:** Browsers, CDNs, proxies, mobile HTTP clients shobai RFC 9111 out of the box obey kore.

### Cons

- **Eventual consistency & hard invalidation:** Browser e `max-age=3600` diye felle apni user er browser force-purge korte parben na; shudhu CDN purge kora jay ([Eviction Policies & Cache Invalidation](/track-07-caching/03-eviction-and-invalidation)).
- **Security blast radius:** Ekta bhul `Cache-Control: public` ba `Set-Cookie` caching bug hajar hajar user er account expose kore dite pare.
- **Debugging complexity:** Multi-tier cache (Browser → CDN → Nginx → Redis) e stale data kon layer theke ashche ta khuje ber korte `Age`, `X-Cache-Status`, ar `CF-Cache-Status` header trace korte hoy.

### Alternatives

- **Application-level distributed cache (Redis / Memcached):** Personalized data, partial objects, complex invalidation (tag-based ba CDC-driven), ar cross-endpoint shared state er jonno HTTP cache er bodole Redis use korun ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)).
- **Edge Compute + KV / Cache API (Cloudflare Workers, Fastly Compute):** Jokhon standard HTTP header enough na (jemon JWT verify kore user-tier onujayi alada cached variant serve kora ba HTML er bhitore dynamic user widget inject kora — ESI / Edge-Side Includes).
- **Surrogate-Key / Cache Tag Invalidation (Fastly, Cloudflare Enterprise):** Short TTL er bodole long TTL (`s-maxage=86400`) diye database update howar shathe shathe webhook/API call e specific tag (e.g. `product-42`) globally purge kora (~150ms propagation).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **PII / Cross-user data leakage in shared cache.**
  *Symptom:* User B logged in kore nijeke na dekhe User A er name, email, ba order history dekhte pacche.
  *Root cause:* Authenticated API endpoint e bhule `Cache-Control: public` set chilo, othoba CDN/Nginx rule cookie-based auth request ke cache kore feleche (ba `Set-Cookie` header shoho response store koreche).
  *Fix:* Shob authenticated endpoint e default middleware diye `Cache-Control: private, no-store` set korun. Nginx e `proxy_no_cache $http_authorization $cookie_session_id $upstream_http_set_cookie` enforce korun, ar public catalog API ke cookie-free subdomain (`public-api.example.com`) e rakha best practice.

- **`Vary: User-Agent` or `Vary: Cookie` cache key explosion.**
  *Symptom:* CDN/Nginx cache enable korar por-o origin load kome nai, hit ratio 3%–8% e atke ache, ar cache eviction rate skyrocket korche.
  *Root cause:* Origin framework ba SEO middleware `Vary: User-Agent`, `Vary: Cookie`, ba raw `Vary: Accept-Language` add koreche, jar fole protiti user unique cache key toiri korche.
  *Fix:* `Vary` ke strictly `Accept-Encoding` (ar khub dorkar hole normalized low-cardinality custom header) e limit korun. Edge/Nginx e `Accept-Encoding` ke `br` / `gzip` / empty te normalize korun.

- **Confusing `no-cache` with `no-store` (or assuming `max-age=0` disables caching).**
  *Symptom:* Sensitive user financial page back-button press korle ba shared kiosk computer e browser disk cache theke dekha jacche, jodio engineer `Cache-Control: no-cache` ba `max-age=0` diyechilo.
  *Root cause:* `no-cache` ar `max-age=0` dutoi response ke disk e **store** korte dey — shudhu network e use korar age revalidation force kore.
  *Fix:* Sensitive data jar kono copy disk e thaka uchit na, shekhane **always** `Cache-Control: no-store` use korun.

- **Unhashed mutable file cached with `immutable` + long `max-age`.**
  *Symptom:* Critical bug fix deploy korar poreo 40% user 3 din dhore purono broken JavaScript chalacche ar checkout fail hocche; CDN purge korleo kaj hocche na.
  *Root cause:* `index.html` ba unhashed `/app.js` file e `Cache-Control: public, max-age=31536000, immutable` dewa hoyechilo. CDN purge korleo user er browser er local cache purge kora jay na!
  *Fix:* Long `max-age` + `immutable` **shudhu** content-hashed filenames (`/app.9c4a1f.js`) e din. Entrypoint `index.html` e always `Cache-Control: public, no-cache` (ba `max-age=0, must-revalidate`) + `ETag` din.

- **Origin thundering herd on hot edge object expiry.**
  *Symptom:* Protiti 5 minute por por (exact TTL boundary te) origin API er CPU 15% theke 100% spike kore ar 502 error dey.
  *Root cause:* Hot endpoint (`s-maxage=300`) expire hole hazar hazar concurrent request eksathe origin e dhuke pore, karon request coalescing ar background refresh off chilo.
  *Fix:* Nginx e `proxy_cache_lock on`, `proxy_cache_background_update on`, ar `proxy_cache_use_stale updating` enable korun; HTTP header e `stale-while-revalidate` add korun; ar CDN e Origin Shield + Request Collapsing on korun.

- **Broken `Age` interaction between `s-maxage` and browser `max-age`.**
  *Symptom:* Browser protiti request e CDN e hit korche, browser cache e hit hocche na, jodio header e `max-age=60, s-maxage=3600` ache.
  *Root cause:* Object ta CDN e 120 second dhore cached thakle CDN response e `Age: 120` pathay. Browser dekhe `Age (120) >= max-age (60)`, tai browser response ta ke immediately stale dhore ney!
  *Fix:* Targeted header `CDN-Cache-Control: max-age=3600` use korun ar CDN config e `Cache-Control: public, max-age=60` separate rakhun (ba CDN edge e browser `max-age` fresh rakhar jonno `CDN-Cache-Control` + `Age` behavior verify korun), othoba browser revalidation cheap rakhte strong/weak `ETag` enable korun.

### 1-Minute Cheat Sheet

- **Multi-tier hierarchy:** Browser (private, 0ms RTT) → CDN Edge (shared, 10–30ms) → Nginx Origin Shield (shared, coalescing) → Origin App + Redis/DB.
- **`no-store` vs `no-cache`:** `no-store` = never write to disk/memory (sensitive data); `no-cache` = store allowed, must revalidate with origin before serving (`index.html`).
- **Decouple browser and edge TTLs:** Use `Cache-Control: public, max-age=30, s-maxage=3600` or RFC 9213 `CDN-Cache-Control` so you can purge the CDN quickly without trapping browsers in stale content.
- **Immutable static assets:** Always content-hash filenames (`app.<hash>.js`) and serve with `public, max-age=31536000, immutable`.
- **Conditional revalidation:** Prefer `ETag` (`If-None-Match`) over `Last-Modified` (`If-Modified-Since`) because `Last-Modified` only has 1-second precision; `If-None-Match` wins when both are sent.
- **Hide tail latency & survive outages:** Pair `stale-while-revalidate` (async background refresh) with `stale-if-error` (serve stale on origin `5xx`/timeout).
- **Protect cache hit ratio:** Keep `Vary` minimal (`Vary: Accept-Encoding`); never `Vary` on `User-Agent`, `Cookie`, or raw `Accept-Language`.
- **Prevent PII leaks:** Authenticated endpoints must emit `Cache-Control: private, no-store`; never let shared caches store responses with `Set-Cookie` or `Authorization`.
- **Nginx origin shield must-haves:** `proxy_cache_lock on` (anti-stampede), `proxy_cache_revalidate on` (304 savings), `proxy_cache_background_update on` (SWR), `proxy_cache_use_stale` (SIE), and `X-Cache-Status` header for observability.
- **Split public shell from private state:** Cache the 95% shared product/page payload at the edge and fetch the 5% user-specific state (cart, profile) from a separate `private, no-store` endpoint.
