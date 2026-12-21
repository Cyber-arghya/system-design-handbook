---
title: "HTTP/1.1, HTTP/2 & HTTP/3"
description: "HTTP request/response anatomy, methods, status codes, keep-alive, HTTP/2 multiplexing and HPACK, HTTP/3 over QUIC, and production headers and cookies."
---

# HTTP/1.1, HTTP/2 & HTTP/3

> Internet er prai shob web app, mobile API, ar microservice eke oporer sathe HTTP diye kotha bole — kintu HTTP/1.1 theke HTTP/2 ar HTTP/3 e keno jete holo, ar protocol layer er bhul config kivabe p99 latency 5x bariye dey, shetai ei module e shikhben.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic) · [DNS Deep Dive](/track-02-networking/03-dns-deep-dive)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout page load hote 45 ta asset lage — HTML, CSS, JavaScript bundle, product image, font, ar 4 ta API call. Apnar server er response time matro 20ms, kintu Dhaka te ekjon 4G mobile user er kache page load hote 3.8 second lagche. Keno? Server slow na — **application protocol er bottleneck** apnar puro network pipe ke jam kore rekheche.

1997 shale jokhon HTTP/1.1 design kora hoyechilo, ekta web page e thakto ekta HTML file ar 2–3 ta chhoto GIF image. Tokhon ekta TCP connection e ekta request pathiye response ashar jonno wait kora reasonable chilo. Kintu 2025 er modern web app ar microservice architecture e:

- Ekta single page load e 60–120 ta HTTP request hoy, ar browser proti origin e max 6 ta parallel TCP connection kholte pare. Baki request gulo queue te boshe thake.
- Protiti HTTP/1.1 request e same 1–2 KB header (`Cookie`, `User-Agent`, `Accept`, `Authorization`) plain text e bar bar pathano hoy — mobile uplink e eta huge waste.
- Ekta slow API response ba ekta lost TCP packet puro connection er baki request gulo ke atke dey (**Head-of-Line blocking**).
- User jokhon Wi-Fi chhere 5G te switch kore, TCP connection mara jay, ar notun kore TCP + TLS handshake korte 2–3 RTT (150–300ms) nosto hoy.

Ekta simple analogy bhabun. **HTTP/1.1** holo ekta single-lane toll booth: ekta truck (slow response) atke gele pichoner shob gari daraye thake, tai rasta 6 lane (6 parallel TCP connection) banate holo. **HTTP/2** holo ekta high-speed freight train: ekta single track (1 TCP connection) e onek gulo container (streams) eksathe cholte pare, ar ticket (headers) compressed thake — kintu track e ekta pathor porle (1 lost TCP packet) puro train theme jay. **HTTP/3** holo multi-lane highway over QUIC/UDP: protiti stream independent, ekta gari puncture hole onno lane er gari na theme chole jay, ar license plate (Connection ID) same thakay highway change korleo (Wi-Fi to 5G) journey break hoy na.

Real system e HTTP evolution shob jaygay impact fele: browser-to-CDN latency, API gateway to microservice connection pooling, gRPC (ja HTTP/2 er upor chole), ar global mobile app er tail latency ([Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)). Status code, idempotency, cookie flag, ba keep-alive timeout bhul bujhle production e silent retry storm, session hijack, ba random `502 Bad Gateway` er mukhomukhi hote hoy.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay HTTP/1.1, HTTP/2, ar HTTP/3 kivabe transport, encryption, framing, ar header compression layer gulo ke alada bhabe organize kore.

```mermaid
flowchart TB
  subgraph H1Stack["HTTP/1.1 Stack"]
    H1App["Text Requests (Sequential per Conn)"]
    H1Pool["6 Parallel TCP Connections per Origin"]
    H1TLS["TLS 1.2 or 1.3"]
    H1TCP["TCP (Stream Oriented)"]
    H1App --> H1Pool --> H1TLS --> H1TCP
  end

  subgraph H2Stack["HTTP/2 Stack"]
    H2App["Multiplexed Binary Streams (1, 3, 5)"]
    H2HPACK["HPACK Header Compression"]
    H2Frame["Binary Framing Layer"]
    H2TLS["TLS 1.2 or 1.3 (ALPN h2)"]
    H2TCP["Single TCP Connection (TCP HOL Risk)"]
    H2App --> H2HPACK --> H2Frame --> H2TLS --> H2TCP
  end

  subgraph H3Stack["HTTP/3 Stack"]
    H3App["Independent HTTP/3 Streams"]
    H3QPACK["QPACK Header Compression"]
    H3QUIC["QUIC (TLS 1.3 Built-in, No Cross-Stream HOL)"]
    H3UDP["UDP (Port 443, Connection ID Migration)"]
    H3App --> H3QPACK --> H3QUIC --> H3UDP
  end
```

**Diagram walkthrough:**

- **HTTP/1.1** plain-text message pathay. Concurrency pawar jonno browser ke ekta domain er against e 6 ta alada TCP + TLS connection maintain korte hoy, jar mane 6 bar handshake ar 6 ta alada TCP congestion window.
- **HTTP/2** application layer e ekta **Binary Framing Layer** add kore, jekhane ekta single TCP connection er bhitore shoto shoto stream parallel e chole ar **HPACK** repeated header compress kore. Kintu niche ekhono TCP thakay ekta lost packet shob stream ke atke dey.
- **HTTP/3** TCP ke purotayi replace kore **QUIC over UDP** diye ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)). TLS 1.3 QUIC er bhitorei integrated thake ([TLS & HTTPS](/track-02-networking/05-tls-and-https)), header compression er jonno out-of-order friendly **QPACK** use hoy, ar packet loss shudhu affected stream ke impact kore.

Connection setup ar multiplexing latency er difference ta nicher sequence diagram e dekha jay (dhorun 1 RTT = 50ms):

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Edge Server

  Note over C,S: HTTP/2 over TCP + TLS 1.3 (2 RTT before first request)
  C->>S: TCP SYN
  S-->>C: TCP SYN-ACK
  C->>S: TCP ACK + TLS ClientHello (ALPN h2)
  S-->>C: TLS ServerHello + Finished
  C->>S: Stream 1 GET /app.js + Stream 3 GET /style.css
  S-->>C: Interleaved DATA frames (Stream 1 and Stream 3)

  Note over C,S: HTTP/3 over QUIC (1 RTT initial, 0-RTT on resume)
  C->>S: QUIC Initial + TLS 1.3 ClientHello
  S-->>C: QUIC Handshake + TLS Finished + Alt-Svc Confirmed
  C->>S: Stream 0 GET /app.js + Stream 4 GET /style.css
  S-->>C: Independent QUIC Streams (Loss on Stream 0 does not block Stream 4)
```

## 3. Deep Dive & Working Mechanism

### 3.1 HTTP Request & Response Anatomy

Wire er upor HTTP/1.1 message ekdom human-readable ASCII text, jekhane protiti line CRLF (`\r\n`) diye shesh hoy, ar header block er por ekta khali line (`\r\n\r\n`) body ke alada kore.

```text
POST /v1/orders HTTP/1.1
Host: api.shop.example
Content-Type: application/json
Content-Length: 48
Idempotency-Key: ord_9f82a1c4
Authorization: Bearer eyJhbGciOi...

{"sku":"BOOK-42","qty":2,"currency":"BDT"}
```

Response tar structure oo same — status line, response headers, blank line, tarpor optional body:

```text
HTTP/1.1 201 Created
Date: Sat, 19 Dec 2026 09:15:00 GMT
Content-Type: application/json
Location: /v1/orders/ord_10492
Content-Length: 39
Cache-Control: no-store

{"orderId":"ord_10492","status":"PAID"}
```

Protiti HTTP message er 4 ta part thake:

1. **Start line:** Request e `METHOD target HTTP-version`; response e `HTTP-version status-code reason-phrase`. HTTP/2 ar HTTP/3 e ei start line ar `Host` header ke pseudo-headers (`:method`, `:scheme`, `:authority`, `:path`, `:status`) hisebe binary frame e pathano hoy, ar reason phrase (jemni `Created`) bad dewa hoyeche.
2. **Headers:** Case-insensitive key-value metadata (`Content-Type` ar `content-type` same). HTTP/2 ar HTTP/3 e shob header name lowercase howa mandatory.
3. **Framing / Body boundary:** Receiver kivabe bujhbe ekta message kothay shesh holo? HTTP/1.1 e duita mechanism ache:
   - **`Content-Length`:** Exact byte count age theke jana thakle (jemni 48 byte JSON payload).
   - **`Transfer-Encoding: chunked`:** Streaming response er khetre total size age jana na thakle protiti chunk er age hex size pathano hoy, ar `0\r\n\r\n` diye shesh kora hoy.
   - HTTP/2 ar HTTP/3 e `Transfer-Encoding: chunked` **strictly forbidden** — karon binary `DATA` frame e nijeder length field ar `END_STREAM` flag thake.
4. **Message body:** Optional binary ba text payload (JSON, Protobuf, HTML, file bytes). `HEAD` response, `204 No Content`, ar `304 Not Modified` e kokhono body thake na.

### 3.2 HTTP Methods, Safety & Idempotency

HTTP method shudhu naming convention na — eta browser, CDN, reverse proxy, ar retry library ke bole kon request ta cache kora jabe ar network failure e kon request ta safely retry kora jabe.

Dui ta formal property (RFC 9110) bujha khub jaruri:

- **Safe:** Method ta server er state change korar kotha na (read-only semantics). Search crawler ba browser prefetch shudhu safe method auto-call korte pare.
- **Idempotent:** Ek-i request 1 bar pathale server er state ja hoy, 5 bar pathaleo server er state **exact same** thake. Mone rakhun: idempotency server state er upor, response status code er upor na — prothom `DELETE /items/7` `200 OK` dite pare ar ditiyo ta `404 Not Found`, tobuo `DELETE` idempotent karon item 7 deleted obosthay-i ache.

| Method | Safe | Idempotent | Cacheable (default) | Request Body | Typical Use Case |
|---|---|---|---|---|---|
| `GET` | Yes | Yes | Yes | Avoid | Resource fetch kora |
| `HEAD` | Yes | Yes | Yes | No | Metadata check (`Content-Length`, `ETag`) body chhara |
| `OPTIONS` | Yes | Yes | No | No | CORS preflight ar allowed methods check |
| `PUT` | No | Yes | No | Yes | Full resource replace ba client-chosen ID te create |
| `DELETE` | No | Yes | No | Avoid | Resource remove kora |
| `POST` | No | No | Only with explicit headers | Yes | Notun resource create, payment charge, non-idempotent action |
| `PATCH` | No | No (depends) | No | Yes | Partial update (`{"price": 500}` idempotent, `{"delta": +10}` non-idempotent) |
| `CONNECT` | No | No | No | Tunnel | Forward proxy er moddhe diye TLS tunnel establish kora |
| `TRACE` | Yes | Yes | No | No | Loopback diagnostic (production e security karone disable thake) |

API design e `POST` ke retry-safe banate hole client-generated `Idempotency-Key` header use korte hoy — er full implementation [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries) ar [REST API Design](/track-03-api-design/01-rest-api-design) module e cover kora ache.

### 3.3 Status Code Semantics That Drive System Behavior

Status code 5 ta class e bhag kora, ar intermediate infrastructure (CDN, load balancer, API client) ei code dekhe automated decision ney:

1. **1xx (Informational):** Request process hocche, final response ekhono ashe nai.
   - `100 Continue`: Boro file upload er age client `Expect: 100-continue` pathay; auth fail hole server 50MB body receive korar agei `401` diye reject korte pare.
   - `101 Switching Protocols`: HTTP/1.1 connection ke WebSocket e upgrade korte use hoy ([Real-Time Communication](/track-02-networking/09-real-time-communication)).
   - `103 Early Hints`: Server HTML generate korte 200ms shomoy nile, sei wait time ei `Link: </app.css>; rel=preload` pathiye dey jate browser age thekei CSS/JS download shuru korte pare.
2. **2xx (Success):**
   - `200 OK`: Standard success with response body.
   - `201 Created`: Notun resource toiri hoyeche; `Location` header e new URI dewa best practice.
   - `202 Accepted`: Request queue te neya hoyeche, processing async e cholbe.
   - `204 No Content`: Success, kintu response body nei (jemni `DELETE` ba save action).
   - `206 Partial Content`: `Range: bytes=0-1048575` request er response — video seeking ar resumable download er foundation.
3. **3xx (Redirection):**
   - `301 Moved Permanently` vs **`308 Permanent Redirect`**: Purono browser `301` pele `POST` ke `GET` e convert kore fele; `308` method ar body strict bhabe preserve kore.
   - `302 Found` vs **`307 Temporary Redirect`**: Same distinction — `307` guarantee dey `POST` `POST`-i thakbe.
   - `304 Not Modified`: Conditional `GET` (`If-None-Match`) e resource change hoy nai; server body na pathiye bandwidth bachay ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
4. **4xx (Client Error — generally DO NOT auto-retry):**
   - `400 Bad Request`: Malformed syntax ba invalid JSON.
   - **`401 Unauthorized` vs `403 Forbidden`**: `401` mane "tumi ke jani na" (missing/expired credentials, unauthenticated); `403` mane "tumi ke jani, kintu ei kaaj er permission nai" (unauthorized).
   - `404 Not Found` / `405 Method Not Allowed` / `409 Conflict` (optimistic lock mismatch ba duplicate email) / `412 Precondition Failed` (`If-Match` ETag mismatch) / `413 Content Too Large` / `422 Unprocessable Content` (valid JSON, kintu business validation fail).
   - **`429 Too Many Requests`**: Rate limit hit koreche ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)). Eta retry-able, **kintu** `Retry-After` header mene exponential backoff + jitter diye.
5. **5xx (Server Error — retry cautiously for idempotent requests):**
   - `500 Internal Server Error`: Unhandled server crash.
   - **`502 Bad Gateway`**: Reverse proxy / LB upstream server theke invalid ba truncated response peyeche (often upstream crash ba keep-alive timeout race).
   - **`503 Service Unavailable`**: Server overloaded ba maintenance e ache; `Retry-After` header thakte pare.
   - **`504 Gateway Timeout`**: Proxy upstream er response er jonno wait kore timeout kheyeche.

### 3.4 HTTP/1.1 Keep-Alive, Pipelining & Connection Reuse

HTTP/1.0 e default behavior chilo **protiti request er jonno notun TCP connection** — request shesh holei server connection close kore dito. Ekta 100ms RTT link e 30 ta resource load korte shudhu TCP + TLS handshake ei 6–9 second kete jeto, ar protiti connection TCP slow start (initial cwnd ~10 packets / 14.6 KB) diye shuru howay bandwidth utilize hoto na.

HTTP/1.1 duita boro improvement anlo:

- **Persistent Connections (`Connection: keep-alive` by default):** Ekta TCP connection open rekhe tar upor eker por ek request pathano hoy. TCP handshake, TLS handshake, ar TCP slow start cost amortize hoye jay.
- **HTTP Pipelining (Failed Experiment):** Theory te client response er jonno wait na korei ekta connection e `GET /a`, `GET /b`, `GET /c` porpor pathate parto. Kintu server ke **exact same order e** response pathate hoto — `/a` jodi 2 second ney ar `/b` 5ms ney, tobuo `/b` 2 second atke thakto (Application-layer Head-of-Line blocking). Tarpor onek corporate proxy pipelining break korto, tai modern browser gulo pipelining permanently disable kore diyeche.

Browser er workaround chilo **6 parallel TCP connections per origin** (RFC 2616 e chilo 2, pore modern browser 6 e bariyeche). Front-end engineer ra aro parallelism pawar jonno **Domain Sharding** korto (`img1.cdn.example`, `img2.cdn.example`, `img3.cdn.example`) jate 6 × 3 = 18 connection khola jay.

Backend microservice-to-microservice communication e **connection pooling** (keep-alive reuse) equally critical: pool chhara proti internal call e ephemeral port exhaust hoye `TIME_WAIT` socket jome jay ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)), ar CPU er 30–50% shudhu repeated TLS handshake e nosto hoy.

### 3.5 HTTP/2: Binary Framing, Multiplexing, HPACK & Server Push

2015 shale RFC 7540 (updated to RFC 9113) HTTP/2 introduce kore — semantic layer (method, status code, header, URI) exact same rekhe **wire representation** puro change kore dey.

#### 1. Binary Framing & Stream Multiplexing

HTTP/2 te text line er jaygay shob kichu chhoto binary **Frame** e pathano hoy (9-byte header: 24-bit length, 8-bit type, 8-bit flags, 31-bit Stream ID). Ekta single TCP connection er bhitore multiple bidirectional **Streams** parallel e chole:

- Client-initiated stream ID **odd** (`1, 3, 5, ...`), server-initiated stream ID **even** (`2, 4, 6, ...`), ar Stream `0` connection-level control frame er jonno reserved.
- Core frame types: `HEADERS` (compressed header block), `DATA` (body chunk), `SETTINGS` (negotiate `MAX_CONCURRENT_STREAMS`, typically 100–256), `WINDOW_UPDATE` (per-stream ar connection-level flow control — default window 65,535 bytes), `PING` (RTT measurement ar keep-alive), `RST_STREAM` (ekta single stream cancel kora puro connection na bhenge), ar `GOAWAY` (graceful shutdown — server bole "Stream ID N er por ar notun stream nibona").
- **Impact:** Ekta 5MB image Stream 1 e slowly download howar majheo Stream 3 er 2KB JSON API call er frame gulo interleave hoye 15ms ei client e pouchhe jay. Application-layer HOL blocking gone! Domain sharding ar dorkar nei — borong HTTP/2 te domain sharding **harmful**, karon multiple TCP connection khulle multiplexing ar header compression efficiency nosto hoy.

#### 2. HPACK Header Compression

HTTP/1.1 e protiti request e 800 byte – 2 KB header repeat hoto. General-purpose gzip/DEFLATE diye TLS er bhitore header compress kora jay na **CRIME attack** er karone (attacker chosen plaintext inject kore compressed size dekhe secret session cookie byte-by-byte ber kore felte pare).

HTTP/2 er solution holo **HPACK** (RFC 7541), jar 3 ta component ache:

1. **Static Table:** 61 ta shobcheye common header name/value pre-indexed (jemni index `2` = `:method: GET`, index `8` = `:status: 200`). Shudhu 1 byte index pathalei hoy.
2. **Dynamic Table:** Connection-scoped FIFO table (default max 4,096 bytes) jekhane custom header (`authorization`, `cookie`, `x-tenant-id`) prothom bar literal pathiye table e save kora hoy, ar porer shob request e shudhu 1–2 byte index reference pathano hoy.
3. **Static Huffman Coding:** Literal string gulo static frequency table diye compress hoy, ar secret-bearing header er jonno `"never-indexed"` bit set kora jay jate sensitive token dynamic table e na dhoke.

Result: average header overhead 800+ byte theke **30–80 byte** e neme ashe (85–95% reduction).

#### 3. Server Push — And Why It Was Deprecated

HTTP/2 te ekta ambitious feature chilo **Server Push**: browser `GET /index.html` pathale server HTML pathanor agei `PUSH_PROMISE` frame diye proactive bhabe `/app.css` ar `/bundle.js` push kore dito.

Kintu production e Server Push fail korlo 3 ta karone:

- **Cache blindness:** Server jaane na browser er cache e `/app.css` age thekei ache kina. Push kora byte gulo browser cache e thakle puro bandwidth waste hoto, ar `RST_STREAM` pathate pathate data already wire e chole ashto.
- **CDN & Origin mismatch:** Origin push korleo CDN edge ba load balancer er majhe caching semantics conflict korto.
- **Better alternative:** Chrome 106 (October 2022) HTTP/2 Server Push support completely **remove** kore diyeche. Modern replacement holo **`103 Early Hints`**: server HTML render howar agei `103` response e `Link: </app.css>; rel=preload; as=style` pathay. Browser nijer cache check kore — jodi file ta cache e na thake shudhu tokhon-i fetch kore. Zero wasted bandwidth.

#### 4. The Remaining Bottleneck: TCP-Level Head-of-Line Blocking

HTTP/2 application-layer HOL solve korleo niche ekhono **single TCP connection** ache. TCP ekta strict in-order byte stream guarantee dey. Jodi 100 ta multiplexed HTTP/2 stream er moddhe Stream 1 er ekta packet network e drop hoy, tahole operating system kernel Stream 3, 5, 7 er already-arrived packet gulo ke HTTP/2 layer e deliver korbe na jotokkhon na Stream 1 er packet retransmit hoye ashe.

Real benchmark e **2% packet loss** (typical congested cellular network) hole ekta single TCP connection er upor HTTP/2 er performance onek shomoy 6-connection HTTP/1.1 er cheyeo kharap hoye jay! Ei exact problem ta solve korar jonno-i HTTP/3 esheche.

### 3.6 HTTP/3 Over QUIC

2022 shale standardized (RFC 9114) HTTP/3 transport layer e TCP bad diye **QUIC over UDP** use kore. QUIC er internal mechanics ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)) er upor HTTP/3 je superpower gulo pay:

1. **Zero Cross-Stream Head-of-Line Blocking:** QUIC er bhitorei stream concept native. Stream 0 er packet loss hole shudhu Stream 0 pause hoy; Stream 4 ar Stream 8 er already-received frame gulo instantly application e deliver hoy. Lossy 4G/5G network e page load time 15–30% porjonto kome jay.
2. **Faster Handshake (1-RTT & 0-RTT):** QUIC transport handshake ar TLS 1.3 handshake ke ekshathe merge kore. First visit e shudhu **1 RTT** (TCP + TLS 1.3 er 2 RTT ar TCP + TLS 1.2 er 3 RTT er tulonay). Repeat visit e **0-RTT** possible — prothom packet ei HTTP `GET` request pathano jay (kintu 0-RTT data replay-attack vulnerable, tai shudhu **safe / idempotent** request 0-RTT te pathano uchit, non-idempotent `POST` na).
3. **Connection Migration:** TCP connection identify hoy 4-tuple `(src IP, src port, dst IP, dst port)` diye. Mobile Wi-Fi theke cellular e gele IP change hoy ar TCP connection dead. QUIC connection identify hoy 64-bit **Connection ID (CID)** diye — IP change holeo active download ba API call uninterrupted chole.
4. **QPACK Header Compression:** HTTP/2 er HPACK QUIC e kaj kore na karon HPACK assume kore shob frame strict order e arrive korbe; QUIC e Stream 4 jodi Stream 0 er age arrive kore ar Stream 0 er dynamic table update er upor depend kore, tahole HOL blocking abar fire ashbe! **QPACK** (RFC 9204) etake solve kore duita dedicated unidirectional control stream (Encoder stream & Decoder stream) use kore, ar `SETTINGS_QPACK_BLOCKED_STREAMS` diye limit kore koyta stream dynamic table sync er jonno wait korte parbe (0 set korle zero blocking).
5. **Discovery & Graceful Fallback (`Alt-Svc` + HTTPS DNS):** Client prothom bar jaane na server HTTP/3 support kore kina. Dui bhabe discover kore:
   - Server HTTP/2 response e header pathay: `Alt-Svc: h3=":443"; ma=86400` ("next 24 hour amar UDP 443 e HTTP/3 paba").
   - DNS e `HTTPS` (Type 65) record e `alpn="h3,h2"` thakle prothom connection ei HTTP/3 try korte pare ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)).
   - Corporate firewall 3–7% network e UDP port 443 block kore. Client **Happy Eyeballs** race chalay: QUIC attempt ar TCP/HTTP/2 attempt parallel (ba short delay te) chalay, jeta age connect hoy sheta use kore.

### 3.7 Cookies & Headers That Matter in Production

HTTP stateless protocol — server by default jaane na ager request ke korechilo. State maintain, security enforce, caching control, ar observability enable korar jonno **Cookies** ar key **HTTP Headers** system design er backbone.

#### Cookies & Hardened Attributes

Server `Set-Cookie` header diye browser e chhoto state (max **4,096 bytes per cookie**, typically 50+ cookies per domain) store kore, ar browser matching protiti request e `Cookie` header automatically pathay:

```text
Set-Cookie: __Host-sid=9f3c7a2e8b1d; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax
```

Protiti security attribute er exact kaaj:

- **`HttpOnly`:** JavaScript (`document.cookie`) ei cookie read korte parbe na — XSS attack e session theft atkay ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).
- **`Secure`:** Shudhu HTTPS connection e pathano hobe, plaintext HTTP te kokhono leak hobe na.
- **`SameSite=Lax` (recommended default) / `Strict` / `None`:** Cross-site request e cookie jabe kina control kore, ja CSRF attack block kore. `SameSite=None` use korle `Secure` mandatory.
- **`__Host-` prefix:** Browser-enforced rule — cookie oboshshoi `Secure`, `Path=/`, ar kono `Domain` attribute chhara hote hobe. Ete compromised subdomain (`blog.shop.example`) main domain er session cookie overwrite (cookie tossing) korte pare na.
- **Session vs JWT architecture:** Cookie te opaque session ID rakhben naki signed JWT — er trade-off [JWTs & Session Management](/track-12-security/04-jwt-and-session-management) module e detail ache.

#### Production Headers Every Systems Engineer Must Know

| Category | Header | Keno Important |
|---|---|---|
| Routing & Proxy | `Host` (`:authority`), `Forwarded` / `X-Forwarded-For` / `X-Forwarded-Proto` | Virtual hosting ar reverse proxy er pichone real client IP/scheme track kora ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)). Client-supplied `X-Forwarded-For` trust korben na — edge proxy overwrite korbe. |
| Caching & Revalidation | `Cache-Control`, `ETag`, `If-None-Match`, `Vary` | CDN ar browser cache hit ratio 90%+ rakha; `Vary: Accept-Encoding` bhul korle gzip response non-gzip client e chole jete pare ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)). |
| Compression | `Accept-Encoding: zstd, br, gzip`, `Content-Encoding` | JSON/HTML payload 70–85% chhoto kore; 2025+ e Brotli (`br`) static assets e ar Zstandard (`zstd`) dynamic API response e best speed-to-ratio dey. |
| Observability | `traceparent` (W3C Trace Context), `X-Request-Id` | End-to-end request hop correlate kora ([Distributed Tracing](/track-13-observability/04-distributed-tracing)). |
| Resilience | `Idempotency-Key`, `Retry-After` | Safe retry on `POST` ar `429`/`503` backoff coordination. |
| Security | `Strict-Transport-Security` (HSTS), `Content-Security-Policy` (CSP), `X-Content-Type-Options: nosniff` | Protocol downgrade (SSL stripping), XSS, ar MIME-sniffing attack bondho kore. |
| CORS | `Origin`, `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials` | Cross-origin browser API call control; `Access-Control-Allow-Origin: *` ar `Allow-Credentials: true` eksathe allowed na. |

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Edge Config: Nginx with HTTP/3 (QUIC), HTTP/2, Early Hints & Upstream Keep-Alive

Nicher Nginx configuration ta ekta real edge reverse proxy setup dekhay: client-facing side e **HTTP/3 (UDP 443) + HTTP/2 (TCP 443)** eksathe run korche, `Alt-Svc` header diye browser ke HTTP/3 advertise korche, ar upstream backend pool e **HTTP/1.1 persistent keep-alive** use kore TCP handshake overhead eliminate korche.

```nginx
# /etc/nginx/conf.d/api-edge.conf — Nginx 1.25+ with HTTP/2, HTTP/3 (QUIC), and upstream keep-alive

upstream api_backend {
    server 10.0.1.11:8080 max_fails=3 fail_timeout=15s;
    server 10.0.1.12:8080 max_fails=3 fail_timeout=15s;

    # Keep 64 idle TCP connections open per worker to avoid per-request handshakes
    keepalive 64;
    # Must be slightly LESS than upstream app keepAliveTimeout (e.g. Node/Go 65s)
    keepalive_timeout 60s;
    keepalive_requests 10000;
}

server {
    # QUIC / HTTP/3 listener on UDP 443 (reuseport improves multi-core packet distribution)
    listen 443 quic reuseport;
    # HTTP/2 + HTTP/1.1 fallback listener on TCP 443
    listen 443 ssl;
    http2 on;

    server_name api.shop.example;

    # TLS 1.3 is mandatory for HTTP/3 (QUIC); keep TLS 1.2 for legacy HTTP/2 clients
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_certificate /etc/certs/fullchain.pem;
    ssl_certificate_key /etc/certs/privkey.pem;
    # Enable QUIC 0-RTT carefully; we expose $ssl_early_data to backend so it blocks 0-RTT on unsafe methods
    ssl_early_data on;

    # Advertise HTTP/3 availability for 24 hours so HTTP/2 clients upgrade on next request
    add_header Alt-Svc 'h3=":443"; ma=86400' always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;

    # Tune client-side idle timeouts and HTTP/2 concurrent stream limit
    keepalive_timeout 65s;
    http2_max_concurrent_streams 128;

    location /v1/ {
        proxy_pass http://api_backend;

        # CRITICAL: Nginx defaults to HTTP/1.0 + "Connection: close" toward upstreams!
        # Without these two lines, upstream keepalive pool above does NOTHING.
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        # Propagate client metadata and 0-RTT warning header to the application
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Early-Data $ssl_early_data;

        proxy_connect_timeout 2s;
        proxy_send_timeout 10s;
        proxy_read_timeout 15s;
    }
}
```

Ekhane duto subtle production detail lokkho korun:

1. **`proxy_http_version 1.1` + `proxy_set_header Connection ""`**: Nginx default e upstream e HTTP/1.0 pathay ar `Connection: close` lagay. Ei duita line na dile `keepalive 64` directive thaka shotteo protiti backend request e notun TCP connection khulbe.
2. **`Early-Data $ssl_early_data`**: QUIC 0-RTT enable korle backend service er jana dorkar request ta 0-RTT te esheche kina. Non-idempotent `POST` jodi `Early-Data: 1` niye ashe, backend `425 Too Early` return kore replay attack thekay.

### 4.2 TypeScript: Method-Safe Retrying HTTP Client & Hardened Cookie / ETag Handler

Nicher TypeScript (Node.js 20+) code ta duita critical HTTP concept dekhhacche: (1) ekta production-safe HTTP client ja method idempotency ar `Retry-After` header honor kore retry kore, ar (2) ekta server helper ja `__Host-` hardened cookie ar `ETag` / `304 Not Modified` conditional response handle kore.

```ts
// http-patterns.ts — Method-aware retry client + ETag & hardened cookie helpers (Node 20+)
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);
const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RETRY_AFTER_MS = 15_000;

interface RequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  headers?: Record<string, string>;
  body?: string;
  idempotencyKey?: string;
  maxRetries?: number;
  timeoutMs?: number;
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(dateMs - Date.now(), 0), MAX_RETRY_AFTER_MS);
  }
  return null;
}

export async function resilientFetch(url: string, opts: RequestOptions): Promise<Response> {
  const maxRetries = opts.maxRetries ?? 3;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Never auto-retry POST/PATCH unless caller supplies an explicit Idempotency-Key
  const canRetry =
    IDEMPOTENT_METHODS.has(opts.method) || Boolean(opts.idempotencyKey);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...opts.headers,
  };
  if (opts.idempotencyKey) {
    headers['Idempotency-Key'] = opts.idempotencyKey;
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: opts.method,
        headers,
        body: opts.body,
        signal: controller.signal,
      });

      const shouldRetry =
        canRetry && attempt < maxRetries && RETRYABLE_STATUSES.has(response.status);
      if (!shouldRetry) {
        return response;
      }

      // Drain body before retrying so underlying keep-alive connection returns to pool
      await response.body?.cancel();

      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      const backoffMs = retryAfterMs ?? Math.min(200 * 2 ** attempt, 4_000);
      const jitterMs = Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, backoffMs + jitterMs));
    } catch (err: unknown) {
      if (!canRetry || attempt === maxRetries) {
        throw err;
      }
      const backoffMs = Math.min(200 * 2 ** attempt, 4_000) + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Unreachable retry loop termination for ${opts.method} ${url}`);
}

export function writeJsonWithEtag(
  req: IncomingMessage,
  res: ServerResponse,
  payload: unknown,
  sessionToken?: string
): void {
  const body = JSON.stringify(payload);
  // Weak ETag suffices for semantically equivalent JSON responses
  const etag = `W/"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 16)}"`;

  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  res.setHeader('Vary', 'Accept-Encoding, Authorization');

  if (sessionToken) {
    // __Host- prefix enforces Secure + Path=/ + no Domain attribute in modern browsers
    res.setHeader(
      'Set-Cookie',
      `__Host-sid=${sessionToken}; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax`
    );
  }

  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    res.end(); // 304 MUST NOT send a message body
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}
```

Ei pattern ta real API client e duita classic outage thekay: prothomoto, `POST /payments` e `Idempotency-Key` chhara accidental retry korle double charge hoto, ja `canRetry` guard bondho kore; ditiyoto, retry korar age `response.body?.cancel()` call na korle Node.js/Undici connection pool leak kore hang hoye jay.

### 4.3 Go: Tuned HTTP/2 & Keep-Alive Connection Pool (Fixing Go's Default Trap)

Go er standard library `http.DefaultTransport` e `MaxIdleConnsPerHost` er default value matro **2**! Ekta microservice jokhon onno ekta internal service e 500 RPS pathay, tokhon 498 ta concurrent connection request shesh howar por idle pool e fit na hoye **close** hoye jay — result e `TIME_WAIT` exhaustion ar massive latency spike. Nicher Go code ta production-tuned `http.Client` ar safe body draining dekhay.

```go
// httpclient.go — Production-tuned Go HTTP client with proper keep-alive reuse and HTTP/2 support
package httpclient

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

const (
	dialTimeout         = 2 * time.Second
	tlsHandshakeTimeout = 3 * time.Second
	responseHeaderWait  = 5 * time.Second
	idleConnTimeout     = 55 * time.Second // Lower than server keep-alive (e.g. 60s)
	maxIdleConnsTotal   = 256
	maxIdleConnsPerHost = 64 // Override Go's default of 2 to prevent connection churn
	maxDrainBytes       = 1 << 20 // 1 MiB cap when discarding unread body bytes
)

// NewProductionClient builds a reusable HTTP client supporting HTTP/1.1 keep-alive and HTTP/2.
// Reuse a single client instance across goroutines; it is safe for concurrent use.
func NewProductionClient() *http.Client {
	transport := &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   dialTimeout,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   tlsHandshakeTimeout,
		ResponseHeaderTimeout: responseHeaderWait,
		IdleConnTimeout:       idleConnTimeout,
		MaxIdleConns:          maxIdleConnsTotal,
		MaxIdleConnsPerHost:   maxIdleConnsPerHost,
		MaxConnsPerHost:       128,
		ExpectContinueTimeout: 1 * time.Second,
	}

	return &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
	}
}

// FetchOrder demonstrates mandatory body draining so the TCP/HTTP2 connection is actually reused.
func FetchOrder(ctx context.Context, client *http.Client, endpoint string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("execute request: %w", err)
	}
	defer func() {
		// CRITICAL: If caller returns early (e.g., on 500) without draining resp.Body,
		// Go refuses to reuse the HTTP/1.1 keep-alive connection and closes the socket.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxDrainBytes))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status %d from %s", resp.StatusCode, endpoint)
	}

	return io.ReadAll(resp.Body)
}
```

Lokkho korun `defer` block e `io.Copy(io.Discard, ...)` keno ache: error path e jodi apni shudhu `resp.Body.Close()` call koren kintu unread bytes drain na koren, tahole Go HTTP/1.1 transport connection ta discard kore notun TCP connection kholbe. Eita Go production service e shobcheye common connection-reuse bug.

## 5. System Designer's Trade-offs

HTTP version choose kora shudhu "latest = best" na — client environment, network loss rate, load balancer type, ar internal vs external hop dekhe decision nite hoy.

| Dimension | HTTP/1.1 | HTTP/2 | HTTP/3 (over QUIC) |
|---|---|---|---|
| Transport Protocol | TCP | TCP (single connection) | QUIC over UDP |
| Wire Format | Plain text (ASCII) | Binary frames | Binary frames |
| Concurrency | 1 active req/conn (6 conns/origin) | 100+ multiplexed streams on 1 conn | 100+ independent streams on 1 conn |
| Header Compression | None (plain text repeat) | HPACK (in-order dynamic table) | QPACK (out-of-order safe) |
| Handshake Latency (with TLS) | 2–3 RTT (TCP + TLS) | 2–3 RTT (TCP + TLS) | 1 RTT initial, 0-RTT resume |
| Head-of-Line Blocking | App-layer + TCP-layer | TCP-layer only | None across streams |
| Connection Migration | No (IP change drops conn) | No (IP change drops conn) | Yes (64-bit Connection ID) |
| L4 Load Balancing Behavior | Spreads naturally across connections | Pins all streams of 1 client to 1 backend | Requires CID-aware L4 LB or L7 edge termination |
| CPU & Ecosystem Maturity | Lowest CPU, universal support | Low-medium CPU, universal support | Higher user-space CPU (UDP/crypto), 3–7% UDP blocks |

### When to use each version

- **HTTP/3 at the Public Edge (CDN / API Gateway):** Mobile-heavy user base, emerging markets (higher packet loss, Wi-Fi ↔ 4G/5G switching), ar global web apps — Cloudflare/Fastly/AWS CloudFront e HTTP/3 enable kora almost free win, with automatic HTTP/2 fallback.
- **HTTP/2 for Public Fallback & Service-to-Service (gRPC / Mesh):** Reliable datacenter network jekhane packet loss < 0.01% ar bidirectional streaming ba gRPC ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)) dorkar. L7 load balancer (Envoy, Nginx) oboshshoi use korun jate multiplexed streams backend pods e evenly distribute hoy.
- **HTTP/1.1 for Simple Internal Hops (LB to Upstream on LAN):** Edge L7 load balancer theke same-VPC backend server e persistent keep-alive pool (`keepalive 64`) khub simple, ultra-low CPU, debuggable, ar TCP RTT < 0.5ms hole HTTP/2 multiplexing er benefit minimal.

### When NOT to use HTTP/2 or HTTP/3

- **HTTP/2 behind a pure L4 Load Balancer:** Ekta client 10,000 RPS ekta long-lived HTTP/2 connection diye pathale L4 LB shob traffic **ekta single backend pod** e pathabe — baki 19 ta pod idle boshe thakbe ([Load Balancing](/track-02-networking/06-load-balancing)). Ekhane L7 proxy ba client-side load balancing lagbe.
- **HTTP/3 inside a low-loss private datacenter:** Private VPC te packet loss near-zero ar connection migration dorkar nei. Kernel-space TCP with hardware offload (TSO/GRO) user-space QUIC er cheye 2–3x kom CPU te beshi throughput dey.
- **HTTP/3 as the ONLY protocol:** Enterprise firewall ar kichu ISP UDP 443 block ba throttle kore — HTTP/2 fallback chhara 3–7% user completely disconnect hoye jabe.

### Pros of upgrading to HTTP/2 and HTTP/3

- **Lower tail latency:** Multiplexing ar 1-RTT/0-RTT handshake mobile p95/p99 page load 20–40% porjonto komay.
- **Massive header bandwidth savings:** HPACK/QPACK cookie-heavy API call er uplink overhead 85%+ komay.
- **Simpler front-end architecture:** Domain sharding, CSS sprite sheet, ar aggressive file concatenation er hack gulo ar lage na.

### Cons / Risks

- **HTTP/2 L4 imbalance & Rapid Reset DoS:** Single TCP connection e massive concurrency thakay malicious client rapid `HEADERS` + `RST_STREAM` flood (CVE-2023-44487) diye server CPU saturate korte pare — strict rate limits ar updated proxy version lagbe.
- **HTTP/3 observability & firewall friction:** UDP packet inspection purono IDS/WAF tool e limited; QUIC handshake encrypted thakay network debugging e `qlog` lagte pare.
- **0-RTT replay risk:** QUIC 0-RTT blindly shob endpoint e allow korle attacker payment ba transfer request replay korte pare.

### Alternatives

- **WebSockets / SSE / WebRTC:** Server-initiated real-time push ba sub-50ms bidirectional media er jonno standard HTTP request-response er cheye better ([Real-Time Communication](/track-02-networking/09-real-time-communication)).
- **gRPC over HTTP/2:** Internal microservice e typed binary schema (Protobuf) ar streaming chaile JSON-over-HTTP er cheye strong alternative ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)).
- **CDN Edge Termination:** Origin server e HTTP/3 maintain na kore CDN edge e HTTP/3 terminate kore origin e HTTP/2 ba pooled HTTP/1.1 pathano ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Keep-Alive Timeout Race Condition (Intermittent `502 Bad Gateway`).**
  *Symptom:* High load e randomly 0.1% request `502 Bad Gateway` return kore, kintu backend application log e kono error nei.
  *Root cause:* Upstream server (jemni Node.js default `keepAliveTimeout` = 5s) idle TCP connection ta close kore FIN packet pathacche, thik same millisecond e Load Balancer (AWS ALB default idle timeout = 60s) oi same connection e notun request pathiye diyeche.
  *Fix:* Upstream server er keep-alive timeout **always greater** rakhun Load Balancer/Proxy er idle timeout er cheye (jemni ALB 60s hole Node.js `server.keepAliveTimeout = 65_000` ar `server.headersTimeout = 66_000`).

- **HTTP/2 Pinning Behind an L4 Load Balancer.**
  *Symptom:* Kubernetes e 20 ta pod scale-out korar poreo 2 ta pod e CPU 95% ar baki 18 ta pod 3% e idle.
  *Root cause:* Client microservice ekta long-lived HTTP/2 (ba gRPC) TCP connection open koreche; L4 LB per-connection route kore, per-request na, tai notun pod gulo kono traffic pay na.
  *Fix:* L7 load balancer (Envoy, Nginx, ALB) use korun ja HTTP/2 terminate kore per-stream load balance kore, othoba client-side load balancing + periodic connection max-age (`MAX_CONNECTION_AGE`) set korun.

- **Cookie Bloat & Missing `HttpOnly` / `SameSite` Flags.**
  *Symptom:* Protiti API request e 8–12 KB header jacche, mobile upload slow, ar HTTP/1.1 proxy te occasionally `431 Request Header Fields Too Large` error asche; security audit e session hijack risk dhora porche.
  *Root cause:* Marketing script ar backend shob kichu root domain (`.shop.example`) cookie te store koreche, ja protiti static asset ar API call e auto-attach hoy; session cookie te `HttpOnly` ba `__Host-` prefix nei.
  *Fix:* Static assets alada cookieless domain ba CDN theke serve korun, session cookie te chhoto opaque ID rekhe `Secure; HttpOnly; SameSite=Lax` ar `__Host-` prefix enforce korun, ar total cookie size 1 KB er niche rakhun.

- **Auto-Retrying Non-Idempotent `POST` Requests or Ignoring `Retry-After`.**
  *Symptom:* Downstream latency spike er shomoy customer der card 2–3 bar charge hoye gese, ar rate-limited service recover korte parche na.
  *Root cause:* Generic HTTP client wrapper timeout/502 holei shob method (including `POST`) blindly retry korche, ar `429` er `Retry-After` header ignore kore instant tight-loop retry flood korche.
  *Fix:* Shudhu safe/idempotent method (`GET`, `PUT`, `DELETE`) ba explicit `Idempotency-Key` thaklei retry korun, ar `429`/`503` e `Retry-After` + exponential backoff with jitter follow korun.

- **Enabling HTTP/2 Server Push or Neglecting `proxy_http_version 1.1` in Reverse Proxies.**
  *Symptom:* Reverse proxy add korar por backend e `TIME_WAIT` socket 25,000+ chhariye geche ar p99 latency 15ms theke 140ms e jump koreche.
  *Root cause:* Nginx default e upstream e HTTP/1.0 + `Connection: close` pathay; developer `keepalive 64` likheo `proxy_http_version 1.1` ar `proxy_set_header Connection ""` dite bhule geche.
  *Fix:* Reverse proxy te upstream keep-alive explicitly verify korun (`ss -s` ba Nginx stub_status diye active vs accepted connections ratio check korun), ar HTTP/2 Server Push er bodole `103 Early Hints` use korun.

- **Blindly Allowing QUIC 0-RTT on State-Changing Endpoints.**
  *Symptom:* Security pentest e ekta valid HTTP/3 checkout request network-level capture kore 20ms pore replay kore duplicate order create kora geche.
  *Root cause:* Edge proxy te `ssl_early_data on` chilo kintu backend `Early-Data: 1` header check kore unsafe method reject kore nai.
  *Fix:* Shudhu safe `GET`/`HEAD` request e 0-RTT allow korun; `Early-Data: 1` header shoho kono `POST`/`PUT`/`PATCH`/`DELETE` ashle `425 Too Early` return korun jate client 1-RTT te safely resend kore.

### 1-Minute Cheat Sheet

- **HTTP/1.1** = plain-text, 1 active request per TCP connection, persistent `keep-alive` default; browsers open 6 parallel connections per origin to work around app-layer HOL blocking.
- **Safe vs Idempotent:** `GET`/`HEAD`/`OPTIONS` are safe & idempotent; `PUT`/`DELETE` are idempotent (not safe); `POST` is neither (needs `Idempotency-Key` for safe retries).
- **Status codes that trip engineers up:** `401` = unauthenticated, `403` = forbidden; `307`/`308` preserve HTTP method (unlike `302`/`301`); `429`/`503` honor `Retry-After`; `304` and `204` have no body.
- **HTTP/2** = binary framing + multiplexed streams on 1 TCP connection + **HPACK** header compression (static table + FIFO dynamic table + Huffman). Solves app-layer HOL, **still suffers TCP-layer HOL** under packet loss.
- **HTTP/2 Server Push is deprecated** (removed from Chrome in 2022) because of cache blindness; use **`103 Early Hints`** instead.
- **HTTP/3** = runs over **QUIC (UDP)** with built-in TLS 1.3: zero cross-stream HOL blocking, 1-RTT/0-RTT handshakes, **Connection ID migration** (Wi-Fi ↔ 5G), and **QPACK** header compression.
- **HTTP/3 discovery & fallback:** Advertise via `Alt-Svc: h3=":443"` and DNS `HTTPS` records; always keep HTTP/2 over TCP 443 for networks blocking UDP.
- **Connection reuse rule:** Always configure upstream `keepAliveTimeout` **higher** than your proxy/LB idle timeout to prevent intermittent `502` races, and always drain response bodies in clients (Go/Node) so sockets return to the pool.
- **Hardened session cookies:** Always set `Secure; HttpOnly; SameSite=Lax` and prefer the `__Host-` prefix (`Path=/`, no `Domain`) to prevent XSS theft, CSRF, and subdomain cookie tossing.
- **Architecture sweet spot:** Terminate **HTTP/3 + HTTP/2 at the CDN/Edge**, use **L7 load balancing** for HTTP/2/gRPC services, and keep tuned **keep-alive pools** on internal hops.
