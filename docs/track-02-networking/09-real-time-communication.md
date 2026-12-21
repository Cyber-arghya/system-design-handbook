---
title: "Real-Time Communication"
description: "Short polling, long polling, Server-Sent Events, WebSockets, WebRTC, and scaling persistent real-time connections in production."
---

# Real-Time Communication

> Standard HTTP holo request-response: client jiggesh na korle server kichu pathate pare na. Kintu chat, live stock ticker, AI token streaming, ar video call e server ke instant data push korte hoy — ei module e amra protiti real-time protocol er internals ar million-connection scaling blueprint shikhbo.

**Prerequisites:** [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [Load Balancing](/track-02-networking/06-load-balancing)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta live ride-tracking ar support chat feature banacchen. Driver er GPS location protiti 2 second e update hoy, ar support agent reply dile passenger er screen e 200ms er moddhe dekha jete hobe. Traditional REST API diye apni jodi eta banan, ki problem hobe?

HTTP er mul model holo **client-initiated request-response**: browser ekta request pathay, server ekta response dey, kaaj shesh. Server er kache notun message ashleo she nije theke client er browser e push korte pare na. Tai naive developer prothome ja kore: `setInterval(() => fetch('/messages'), 1000)` — mane protiti client proti second e server ke jiggesh korche, "Notun kichu ache?"

Ebar number diye dekhi ki ghotbe jodi 100,000 active user thake:

- Proti second e **100,000 HTTP request** server e hit korche, jodio 98% response-i khali (`200 OK []`).
- Protiti HTTP/1.1 request e ~600–800 bytes header (cookies, User-Agent, Authorization JWT) pathano lagche — mane shudhu empty header overhead-i ~70 MB/sec wasted bandwidth.
- Database ba cache e unnecessary 100,000 QPS read load porche, CPU 100% e uthe jabe, ar cloud bill skyrocket korbe.
- Tar upor average latency 500ms ar worst-case 1,000ms (jodi polling interval 1s hoy), ja chat ba multiplayer game er jonno sluggish feel kore.

Ekta simple analogy bhabun. Dhorun apni ekta courier parcel er jonno wait korchen:

- **Short Polling:** Apni proti 5 minute por por gate e giye guard ke jiggesh korchen, "Parcel esheche?" — 99% shomoy uttor "Na". Guard tired, apnio tired.
- **Long Polling:** Apni guard er pashe dariye thaken; parcel ashlei guard apnake hate diye dey, tarpor apni abar giye daray thaken.
- **Server-Sent Events (SSE):** Apni guard ke apnar intercom number diye ashen. Joto bar parcel ashe, guard intercom e bole dey — ek-tarfa announcement.
- **WebSockets:** Apni ar guard ekta open two-way walkie-talkie channel khule rakhen — dui dik thekei instant kotha bola jay, kono dial kora chhara.
- **WebRTC:** Guard ke bypass kore apni ar delivery rider direct phone call e kotha bolchen — minimum latency, majhe kono server relay chhara (jodi network allow kore).

Real production system e real-time communication shob jaygay: WhatsApp ar Slack er messaging ([Design a Chat System](/track-15-case-studies/03-chat-messaging-system)), ChatGPT er token-by-token streaming, Uber er live driver map ([Design a Ride-Sharing Service](/track-15-case-studies/06-ride-sharing-service)), Google Docs er live cursor sync ([Design a Collaborative Editor](/track-15-case-studies/13-collaborative-document-editor)), stock trading dashboards, ar Zoom ba Google Meet er video call.

Kintu ekta boro trap ache: **long-lived connection mane stateful server.** Stateless REST server er moto ekta load balancer er piche 10 ta node boshalei hoy na — User A jodi Server 1 e connected thake ar User B thake Server 2 te, tahole Server 1 kivabe Server 2 er client ke message pathabe? Ei stateful scaling problem tai ei module er second half er mul focus.

## 2. Architecture & Visual Diagram

Prothome dekhi char-ta HTTP-originated real-time pattern er wire-level timeline kivabe alada hoy.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server

  Note over C,S: Short Polling (repeated requests, mostly empty)
  C->>S: GET /updates
  S-->>C: 200 OK (empty)
  C->>S: GET /updates (after 2s)
  S-->>C: 200 OK (event 1)

  Note over C,S: Long Polling (server holds request until data or timeout)
  C->>S: GET /updates?since=1
  Note right of S: Holds connection open up to 30s
  S-->>C: 200 OK (event 2)
  C->>S: GET /updates?since=2 (immediate re-open)

  Note over C,S: Server-Sent Events (one-way HTTP stream)
  C->>S: GET /events (Accept text/event-stream)
  S-->>C: 200 OK (stream open)
  S-->>C: data event 3
  S-->>C: data event 4

  Note over C,S: WebSocket (HTTP Upgrade to full-duplex TCP frames)
  C->>S: GET /ws (Upgrade websocket)
  S-->>C: 101 Switching Protocols
  C->>S: WS Frame (client message)
  S-->>C: WS Frame (server push)
```

Ebar dekhi ekta production-scale distributed WebSocket architecture kivabe 500,000+ concurrent user handle kore jokhon single server e shob connection dhore na.

```mermaid
flowchart LR
  C1["Client A (Mobile)"] --> LB["L4 / L7 Load Balancer"]
  C2["Client B (Browser)"] --> LB
  C3["Client C (Desktop)"] --> LB

  LB --> GW1["WS Gateway 1 (100k conns)"]
  LB --> GW2["WS Gateway 2 (100k conns)"]

  GW1 <--> BUS["Pub/Sub Backplane (Redis / NATS)"]
  GW2 <--> BUS

  GW1 --> PRES[("Presence & Session Store (Redis)")]
  GW2 --> PRES

  GW1 --> API["Core Domain Services"]
  GW2 --> API
  API --> BUS
  API --> DB[("PostgreSQL Primary")]
```

**Diagram walkthrough:**

- **Clients** TLS-encrypted persistent connection (`wss://`) open kore **Load Balancer** er through te ([TLS & HTTPS](/track-02-networking/05-tls-and-https), [Load Balancing](/track-02-networking/06-load-balancing)).
- **WS Gateways** holo dedicated stateful connection-termination tier. Era kono heavy business logic chalay na; eder kaaj shudhu socket hold kora, heartbeat check kora, auth token verify kora, ar frame forward kora.
- **Pub/Sub Backplane (Redis Pub/Sub, Redis Streams, ba NATS)** cross-node message routing kore. Client A (GW1) jokhon Room 42 te message pathay, GW1 sheta backplane er `room:42` channel e publish kore; GW2 shei channel e subscribed thakay instant Client B er socket e frame push kore dey.
- **Presence & Session Store** track kore kon user online ache ar kon gateway/room e ache, TTL-based heartbeat diye stale entry expire kore.
- **Core Domain Services + PostgreSQL** message persist kore, authorization check kore, ar async event emit kore — jate connection gateway crash korleo business state safe thake.

## 3. Deep Dive & Working Mechanism

### 3.1 Short Polling

Short polling holo shobcheye simple pattern: client ekta fixed interval e (jemon proti 3s ba 10s e) normal `GET` request pathay.

**Step-by-step flow:**
1. Client timer fire kore ar `GET /api/jobs/42/status` pathay (conditional header `If-None-Match` ba `?since=<cursor>` shoho).
2. Server database ba cache query kore current state return kore (`200 OK` ba `304 Not Modified`).
3. Client response render kore ar next timer schedule kore.

**Numbers & Limits:**
- Average delivery latency holo `interval / 2`; worst-case latency holo full `interval` + network RTT.
- HTTP/1.1 keep-alive use korleo protiti poll e full HTTP request/response header exchange hoy (~500–1,000 bytes).
- **Kobe eta bhalo?** Low-frequency status check (jemon 10–30 second por por async PDF export ba CI build job complete hoyeche kina check kora), jekhane stateless REST + CDN/HTTP caching use kora onek shohoj.

### 3.2 Long Polling (Comet)

Long polling short polling er empty-response waste komay server-side wait add kore.

**Step-by-step flow:**
1. Client `GET /api/messages?cursor=901` pathay.
2. Server check kore `cursor > 901` er kono notun message ache kina.
3. Jodi data thake, server sathe sathe `200 OK` diye return kore.
4. Jodi data **na thake**, server response na pathiye HTTP request take memory te hold kore rakhe (typically **25–55 seconds** timeout, jate intermediate proxy/LB er 60s idle timeout hit na hoy).
5. Majhe notun data ashle server pending request take wake kore response flush kore, ar connection release hoy. Timeout hole server `204 No Content` ba empty `200 OK` pathay.
6. Client response pawa matroi **immediately** abar notun `GET` request pathay updated cursor niye.

**Edge cases & pitfalls:**
- **Message burst problem:** Response pawar por client next `GET` pathate 50ms lage. Ei 50ms gap e 3 ta message ashle, server ke cursor-based buffer rakhte hobe, noyto message miss hobe.
- **Concurrency model:** Thread-per-request server (purono blocking Tomcat/Apache) long polling e mara jay, karon 10,000 held request mane 10,000 OS thread (~10 GB stack RAM). Event-loop ba goroutine runtime (Node.js, Go, Netty) must.
- **Real-world usage:** AWS SQS `WaitTimeSeconds=20` long polling use kore, ar Socket.IO firewall-restricted network e WebSocket fail korle automatically HTTP long polling e fallback kore.

### 3.3 Server-Sent Events (SSE)

SSE holo W3C standard protocol ja plain HTTP er upor diye **unidirectional (server -> client)** continuous event stream dey. Browser e built-in `EventSource` API thake — kono third-party library lage na.

**Step-by-step wire mechanics:**
1. Client normal HTTP request pathay: `GET /api/stream` with `Accept: text/event-stream`.
2. Server respond kore `200 OK` ar header `Content-Type: text/event-stream`, `Cache-Control: no-cache`, ar `Connection: keep-alive`.
3. Server HTTP response body bondho na kore chunked transfer encoding (HTTP/1.1) ba DATA frames (HTTP/2) diye UTF-8 text block pathate thake. Protiti event double newline (`\n\n`) diye terminate hoy:

```text
id: 1042
event: price_tick
retry: 3000
data: {"symbol":"NVDA","price":142.50}

: keepalive comment ignored by client

```

4. **Automatic reconnection & resumption:** Network drop hole `EventSource` nijei `retry` millisecond (default ~3s) por reconnect kore ar automatically HTTP header `Last-Event-ID: 1042` pathay. Server ei ID dekhe missed event gulo replay kore dite pare.
5. **Client -> Server communication:** SSE ek-tarfa; client kono data pathate chaile normal HTTP `POST` request pathay. Onek system (jemon LLM chat UIs — ChatGPT, Claude) prompt pathay `POST` diye ar streaming token receive kore SSE response diye.

**Critical HTTP/1.1 vs HTTP/2 limit:**
- **HTTP/1.1 e boro trap:** Browsers ekta domain e max **6 ta concurrent TCP connection** allow kore. User jodi apnar app er 6 ta tab khole ar protiti tab e 1 ta SSE connection thake, tahole 7th tab ba normal API call completely freeze hoye jabe!
- **HTTP/2 & HTTP/3 e solution:** HTTP/2 multiplexing ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)) ekta single TCP connection er bhitore default **100 ta concurrent stream** chalate pare (`SETTINGS_MAX_CONCURRENT_STREAMS`). Tai production e SSE **oboshshoi HTTP/2 ba HTTP/3** er upor run kora uchit.

### 3.4 WebSockets (RFC 6455)

WebSocket holo **full-duplex, bidirectional, message-oriented** protocol ja ekta single TCP connection er upor chole. Handshake shudhu HTTP diye shuru hoy, kintu handshake complete hole HTTP shesh — connection ta raw binary WebSocket frame protocol e switch kore jay.

#### 1. The Opening Handshake (HTTP Upgrade)

Client ekta HTTP/1.1 `GET` request pathay `Upgrade: websocket` header shoho:

```http
GET /ws/chat HTTP/1.1
Host: chat.example.com
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
Sec-WebSocket-Version: 13
Origin: https://app.example.com
```

Server `Sec-WebSocket-Key` er sathe RFC 6455 magic GUID (`258EAFA5-E914-47DA-95CA-C5AB0DC85B11`) concatenate kore SHA-1 hash kore Base64 encode kore `Sec-WebSocket-Accept` header e return kore:

```http
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
```

Ei `101 Switching Protocols` response er por same TCP socket e ar kono HTTP header thake na. (Note: RFC 8441 HTTP/2 er upor `Extended CONNECT` diye WebSocket support define koreche, kintu production proxy ar load balancer ecosystem e ekhono `HTTP/1.1 Upgrade` over TLS (`wss://`) shobcheye battle-tested default.)

#### 2. Binary Framing & Overhead

HTTP er protiti request e 500–800 bytes header lagleo, WebSocket er protiti frame header matro **2 to 14 bytes**:

- **FIN bit (1 bit):** Eta ki message er final fragment kina (boro message multiple frame e split kora jay).
- **Opcode (4 bits):** `0x1` = UTF-8 text, `0x2` = binary (Protobuf/MessagePack), `0x8` = Close, `0x9` = Ping, `0xA` = Pong.
- **MASK bit (1 bit) + 4-byte Masking Key:** Client-to-server protiti frame **must be XOR-masked** (RFC 6455 security rule, purono buggy transparent proxy te cache poisoning atkate). Server-to-client frame unmasked hoy, tai server push overhead matro **2 bytes** (payload < 126 bytes hole).
- **Payload length:** 7-bit (0–125 bytes), 7+16-bit (up to 64 KB), ba 7+64-bit (up to 2^63 bytes).

Per-message overhead 800 bytes theke 2–6 bytes e neme ashay high-frequency updates (trading order book, multiplayer game ticks, live typing) e bandwidth ar CPU parsing cost 95%+ kome jay.

#### 3. Heartbeats (Ping / Pong) & Dead Connection Detection

TCP ekta silent failure trap ache: dhorun user er mobile subway tunnel e dhuklo ba Wi-Fi router unplug hoye gelo. Client kono TCP `FIN` ba `RST` packet pathate parlo na. Server er OS kernel e socket ta ghontar por ghonta `ESTABLISHED` state e pore thakbe — eke **half-open (zombie) connection** bole.

Ei problem solve korte **application-level heartbeats** mandatory:
1. Server protiti `25–30 seconds` por por `Ping` control frame (`0x9`) pathay (ba JSON `{"type":"ping"}` jodi browser JS-level visibility dorkar hoy, karon browser WebSocket API native Ping/Pong event expose kore na).
2. Client `Pong` (`0xA`) reply dey.
3. Jodi server `10 seconds` (ba 2 missed intervals) er moddhe Pong na pay, server socket ta force-close (`terminate()`) kore memory ar presence state clean kore dey.
4. Heartbeat arekta kaaj kore: AWS ALB, Cloudflare, ba corporate NAT gateway er **idle timeout (typically 60s)** reset kore connection alive rakhe.

### 3.5 WebRTC Overview

WebSockets ar SSE duitai **TCP-based** ar **server-mediated** (shob data server hoye jay). Ebar bhabun ekta live video call ba cloud gaming stream:

- TCP reliable, tai ekta packet drop hole TCP retransmits kore ar shob porer frame atke dey — **head-of-line blocking** ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)). Video call e 200ms purono lost frame retransmit korar cheye skip kore latest frame dekhano onek bhalo!
- 1080p video (~3–5 Mbps per peer) jodi central server hoye relay hoy, bandwidth cost ar extra network hop latency duitai bhoyonkor hoye jay.

**WebRTC (Web Real-Time Communication)** browser ar mobile app er moddhe direct **peer-to-peer (P2P)** low-latency audio, video, ar arbitrary data channel (`RTCDataChannel`) dey — **UDP** er upor built.

```mermaid
sequenceDiagram
  participant A as Peer A (Behind NAT)
  participant SIG as Signaling Server (WebSocket)
  participant STUN as STUN / TURN Server
  participant B as Peer B (Behind NAT)

  A->>STUN: Binding Request
  STUN-->>A: Public IP and Port (ICE Candidate)
  B->>STUN: Binding Request
  STUN-->>B: Public IP and Port (ICE Candidate)

  A->>SIG: SDP Offer + ICE Candidates
  SIG->>B: Forward SDP Offer + ICE Candidates
  B->>SIG: SDP Answer + ICE Candidates
  SIG->>A: Forward SDP Answer + ICE Candidates

  Note over A,B: ICE Connectivity Checks (NAT Hole Punching)
  A<<->>B: Direct Encrypted Media (SRTP / DTLS over UDP)
```

**Core building blocks of WebRTC:**

1. **Signaling (Out-of-Band):** WebRTC nije discovery kore na. Peer A ar Peer B ke prothome ekta existing channel (usually **WebSocket** ba HTTP) diye **SDP (Session Description Protocol)** Offer/Answer (codec, resolution, encryption fingerprint) ar **ICE candidates** (potential IP:port pairs) exchange korte hoy.
2. **NAT Traversal (ICE, STUN, TURN):** Besirbhag user home router ba carrier-grade NAT (CGNAT) er piche thake, oder public IP nai ([OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models)).
   - **STUN (Session Traversal Utilities for NAT):** Lightweight server ja client ke bole dey, "Internet theke tomar public IP ar port eta dekha jacche." 80–85% call e STUN + UDP hole punching diye direct P2P connect hoye jay.
   - **TURN (Traversal Using Relays around NAT):** Strict corporate firewall ba symmetric NAT e direct P2P fail korle (remaining ~15–20% cases), TURN server media packet relay kore. TURN bandwidth-heavy ar expensive — tai production e shudhu fallback hisebe use hoy.
   - **ICE (Interactive Connectivity Establishment):** Shob candidate (host local IP, STUN reflexive IP, TURN relay IP) test kore lowest-latency working path select kore.
3. **Transport & Security:** Encryption mandatory — **DTLS** key exchange kore, audio/video chole **SRTP** (Secure Real-time Transport Protocol) over UDP te, ar arbitrary data (`RTCDataChannel`) chole **SCTP over DTLS/UDP** te (configurable reliable/ordered or unreliable/unordered).
4. **Group Calls: Mesh vs SFU vs MCU:**
   - **Mesh (P2P):** Protiti peer baki shobai ke separate stream upload kore (`N - 1` uplinks). 4–5 jon er beshi hole client CPU ar uplink bandwidth crash kore.
   - **SFU (Selective Forwarding Unit — Zoom, Google Meet, LiveKit):** Protiti peer shudhu **1 ta** stream (ba simulcast low/med/high layers) server e upload kore; SFU decode na korei packet gulo onno peer der forward kore. Low CPU, 50–100+ participant easily scale hoy.
   - **MCU (Multipoint Control Unit):** Server shob stream decode kore ekta single mixed video frame e re-encode kore. Client bandwidth kom lage kintu server GPU/CPU cost prochur.

### 3.6 Scaling WebSocket Servers (100k to 10M+ Connections)

Ekta single server e 100k–500k concurrent WebSocket rakha possible, kintu production e multi-node cluster chhara high availability ar 1M+ scale pawa jay na. Scaling e 4 ta core engineering problem solve korte hoy:

#### 1. Connection Limits & OS Tuning

Protiti TCP connection Linux e ekta **file descriptor (FD)** ar kernel socket buffer consume kore ([Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)):

- **File Descriptor Limit (`nofile`):** Default Linux limit prayi `1,024` ba `4,096`. Eke `1,048,576` (`ulimit -n` + `fs.file-max` + systemd `LimitNOFILE`) korte hoy, noyto `EMFILE: too many open files` error e new connection reject hobe.
- **Memory per Connection:** Kernel TCP receive/send buffer (`rmem`/`wmem`) + TLS state + application object (Go struct ba Node.js socket) mile protiti idle connection **15 KB – 60 KB** RAM ney.
  - 100,000 connections x 40 KB = **~4 GB RAM** (shudhu idle connections; active send buffers aro RAM ney).
  - Go, Rust, Elixir (BEAM), ba Netty/Java te memory footprint Node.js er cheye 2–4x kom hoy, tai extreme connection density te Go/Elixir/Rust popular (WhatsApp Erlang/BEAM, Discord Elixir/Rust).
- **Ephemeral Port Exhaustion (The 64k Myth vs Reality):**
  - Inbound server port `443` e theoretical limit 65,535 **na** — TCP connection uniquely identify hoy 4-tuple `(src_ip, src_port, dst_ip, dst_port)` diye. Million client er alada `src_ip` thakay ekta server `443` e easily 1M+ connection accept korte pare.
  - **Asol 64k limit kothay hit kore?** Load balancer (Nginx/Envoy) theke backend WS gateway er moddhe! Karon LB er nijer `src_ip` ekta, ar backend er `(dst_ip, dst_port)` ekta — tai ekta LB IP theke ekta backend instance e max **~60,000** outbound TCP connection (`ip_local_port_range`) open kora jay. Fix: LB te multiple source IP assign kora, backend e multiple listening port bind kora, ba **L4 DSR (Direct Server Return)** / multiple LB instances use kora.

#### 2. Pub/Sub Fan-Out (Cross-Node Message Routing)

Client A connected `GW1` e, Client B ar C connected `GW2` ar `GW3` te. Era shobai `room:99` er member. Message routing er 3 ta pattern ache:

| Pattern | Mechanism | Pros | Cons |
|---|---|---|---|
| **Redis Pub/Sub** | Gateway subscribes to active room channels; publisher calls `PUBLISH room:99 msg` | Sub-millisecond latency, super simple ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)) | Fire-and-forget (no persistence); single Redis node bottlenecks around ~500k–1M msg/sec; use Redis 7+ **Sharded Pub/Sub** (`SPUBLISH`/`SSUBSCRIBE`) across Redis Cluster |
| **NATS / NATS JetStream** | Lightweight subject-based pub/sub mesh (`room.99`) | Millions of msg/sec, hierarchical wildcards, low RAM, optional persistence | Extra infrastructure component to operate |
| **Kafka + Consumer per Gateway** | Partitioned topic by `room_id` or `gateway_id` | Durable replay, massive throughput ([Apache Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)) | Higher tail latency (10–50ms); per-gateway consumer group management complex |

**Optimization tip:** Protiti client er jonno alada Redis subscription na khule **gateway-level local multiplexing** korun. `GW1` e jodi 500 jon user `room:99` e thake, `GW1` Redis e `room:99` e **matro 1 bar** subscribe korbe, message ashle local in-memory `Set` e loop kore 500 socket e push korbe.

#### 3. Sticky Routing & Load Balancer Behavior

- **Pure WebSocket (`wss://`):** Ekbar TCP connection + HTTP `101 Upgrade` complete hole puro session ta same TCP socket e same backend gateway te thake — L4 ba L7 load balancer naturally connection take pin kore rakhe. Ekhane sticky session cookie dorkar hoy na!
- **Kokhon Sticky Session lagbe?** Jodi apni **Socket.IO** ba **HTTP Long Polling** use koren (jekhane handshake 2–3 ta separate HTTP request e hoy, ba polling e proti bar notun HTTP request ashe), tokhon L7 load balancer e cookie-based ba `ip_hash` sticky routing mandatory ([Load Balancing](/track-02-networking/06-load-balancing)).
- **Load Balancing Algorithm:** Round-robin use korben na! Long-lived connection e ekta pod restart hoye notun ashle round-robin tar upor kom load dey na, old pod gulo overloaded thake. Always **`least_connections`** (ba Power of Two Choices) use korun.

#### 4. Graceful Deployment & Avoiding Reconnect Storms

Stateless REST pod kill korle client next request e onno pod e jay. Kintu 100k WebSocket thaka ekta gateway pod jodi `SIGKILL` koren:
- 100k client eksathe disconnect hoye `0ms` por reconnect korbe — TLS handshake CPU spike (thundering herd) e baki healthy gateway gulo o crash korbe!
- **Fix:** Rolling deploy e gateway `SIGTERM` pele: (1) LB health check fail kore notun connection neya bondho kore, (2) existing client der `Close (1001 Going Away)` pathay **staggered batches** e (jemon 2,000 conn/sec over 50s), ar (3) client oboshshoi **exponential backoff + full jitter** (e.g., random `1s..15s`) use kore reconnect korbe.

### 3.7 Choosing the Right Mechanism

System design interview ar real architecture e bhul protocol select kora shobcheye common mistake. Nicher decision rule gulo follow korun:

1. **Audio / video / ultra-low-latency P2P (< 50ms) lagbe?** -> **WebRTC** (with WebSocket signaling + STUN/TURN + SFU for group calls).
2. **High-frequency bidirectional data lagbe?** (Chat, multiplayer game, collaborative editor, live whiteboarding) -> **WebSockets**.
3. **Shudhu Server -> Client real-time push lagbe?** (AI/LLM token streaming, live news/sports feed, notification bell, stock ticker, CI log tailing) -> **SSE over HTTP/2**. Client action er jonno normal REST `POST` use korun — WebSocket er state complexity bachbe.
4. **Update rare (every 10–60s) ba strict legacy proxy environment?** -> **Short Polling** (ba **Long Polling** jodi immediate wake-up dorkar hoy ar SSE/WS blocked thake).
5. **Server-to-server async notification?** -> Browser protocol na; **Webhooks** ([Webhooks & Outbound Event Delivery](/track-03-api-design/08-webhooks)) ba message broker use korun.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production WebSocket Gateway with Heartbeats, Backpressure & Redis Pub/Sub (TypeScript)

Nicher Node.js 20+ TypeScript server ta dekhaiche kivabe ekta production WebSocket gateway design korte hoy: heartbeat diye zombie connection detect kora, slow consumer er jonno `bufferedAmount` backpressure check kora, local room fan-out, ar Redis Pub/Sub diye multi-instance scaling.

```ts
// ws-gateway.ts — Multi-node WebSocket gateway with heartbeats, backpressure, and Redis Pub/Sub.
// Dependencies: npm install ws ioredis
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import Redis from 'ioredis';

const PORT = Number(process.env.PORT ?? 8080);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const HEARTBEAT_INTERVAL_MS = 25_000; // Keeps NAT/LB idle timers (usually 60s) alive
const MAX_BUFFERED_BYTES = 256 * 1024; // 256 KB per-socket backpressure threshold
const MAX_PAYLOAD_BYTES = 64 * 1024; // Reject oversized frames before parsing

interface TrackedSocket extends WebSocket {
  isAlive: boolean;
  userId: string;
  rooms: Set<string>;
}

interface OutboundMessage {
  room: string;
  sender: string;
  text: string;
  ts: number;
}

// Separate Redis clients are mandatory: a subscribed client cannot execute PUBLISH commands.
const redisPub = new Redis(REDIS_URL);
const redisSub = new Redis(REDIS_URL);

// Local in-memory multiplexing: 1 Redis subscription per active room on this node.
const roomSubscribers = new Map<string, Set<TrackedSocket>>();

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: MAX_PAYLOAD_BYTES,
});

async function joinRoom(ws: TrackedSocket, room: string): Promise<void> {
  let members = roomSubscribers.get(room);
  if (!members) {
    members = new Set();
    roomSubscribers.set(room, members);
    await redisSub.subscribe(`room:${room}`); // Subscribe once for the entire gateway node
  }
  members.add(ws);
  ws.rooms.add(room);
}

async function leaveAllRooms(ws: TrackedSocket): Promise<void> {
  for (const room of ws.rooms) {
    const members = roomSubscribers.get(room);
    if (!members) continue;
    members.delete(ws);
    if (members.size === 0) {
      roomSubscribers.delete(room);
      await redisSub.unsubscribe(`room:${room}`); // Prevent leaked subscriptions
    }
  }
  ws.rooms.clear();
}

// Fan-out messages received from Redis backplane to locally connected sockets.
redisSub.on('message', (channel: string, rawPayload: string) => {
  const room = channel.replace(/^room:/, '');
  const members = roomSubscribers.get(room);
  if (!members) return;

  for (const client of members) {
    if (client.readyState !== WebSocket.OPEN) continue;

    // Backpressure guard: disconnect slow consumers before send buffers cause OOM.
    if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
      console.warn(`Dropping slow consumer user=${client.userId} buffered=${client.bufferedAmount}`);
      client.close(1008, 'Slow consumer');
      continue;
    }
    client.send(rawPayload);
  }
});

wss.on('connection', (socket: WebSocket, req: http.IncomingMessage) => {
  const ws = socket as TrackedSocket;
  // In production, validate a signed JWT from header/subprotocol or short-lived ticket.
  const url = new URL(req.url ?? '/ws', 'http://localhost');
  const userId = url.searchParams.get('userId');
  if (!userId) {
    ws.close(1008, 'Missing authentication');
    return;
  }

  ws.isAlive = true;
  ws.userId = userId;
  ws.rooms = new Set();

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', async (data) => {
    try {
      const msg = JSON.parse(data.toString()) as { type: string; room?: string; text?: string };
      if (msg.type === 'join' && msg.room) {
        await joinRoom(ws, msg.room);
      } else if (msg.type === 'chat' && msg.room && msg.text) {
        const outbound: OutboundMessage = {
          room: msg.room,
          sender: ws.userId,
          text: msg.text.slice(0, 2_000),
          ts: Date.now(),
        };
        // Publish to Redis so all gateway instances (including this one) receive it consistently.
        await redisPub.publish(`room:${msg.room}`, JSON.stringify(outbound));
      }
    } catch (err) {
      console.error(`Malformed message from user=${ws.userId}`, err);
      ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON payload' }));
    }
  });

  ws.on('close', () => {
    void leaveAllRooms(ws);
  });
});

// Active heartbeat sweep: terminate half-open TCP sockets that missed a pong.
const heartbeatTimer = setInterval(() => {
  for (const socket of wss.clients) {
    const ws = socket as TrackedSocket;
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_INTERVAL_MS);

// Graceful shutdown: stop accepting new connections and close existing sockets cleanly.
async function shutdown(): Promise<void> {
  clearInterval(heartbeatTimer);
  wss.close();
  for (const client of wss.clients) {
    client.close(1001, 'Server restarting');
  }
  await Promise.all([redisPub.quit(), redisSub.quit()]);
  server.close(() => process.exit(0));
}

process.on('SIGTERM', () => void shutdown());
server.listen(PORT, () => console.log(`WS gateway listening on :${PORT}`));
```

Ekhane tinti production pattern lokkho korun: (1) `redisPub` ar `redisSub` duita alada client, karon Redis e subscribed connection normal command run korte pare na; (2) `client.bufferedAmount > MAX_BUFFERED_BYTES` check kore slow mobile client ke disconnect kora hocche jate ekta slow consumer server er full heap memory kheye OOM crash na ghotay ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)); ar (3) `roomSubscribers` local multiplexing kore, jate 500 user ek room e thakleo Redis e shudhu 1 ta subscription thake.

### 4.2 Resumable Server-Sent Events (SSE) Endpoint with `Last-Event-ID` (TypeScript)

Server-to-client streaming (jemon AI response, live order status, ba notification feed) er jonno WebSocket overkill. Nicher zero-dependency Node.js SSE handler ta properly `Last-Event-ID` replay, keepalive comment frame, ar reverse proxy buffering disable (`X-Accel-Buffering: no`) implement kore.

```ts
// sse-server.ts — Production SSE stream with Last-Event-ID replay and keepalive comments.
import http from 'node:http';
import { EventEmitter } from 'node:events';

const PORT = Number(process.env.PORT ?? 8081);
const KEEPALIVE_MS = 20_000;
const RETRY_HINT_MS = 3_000;
const RING_BUFFER_SIZE = 500;

interface StreamEvent {
  id: number;
  event: string;
  payload: Record<string, unknown>;
}

const bus = new EventEmitter();
const recentEvents: StreamEvent[] = [];
let nextEventId = 1;

function publishEvent(event: string, payload: Record<string, unknown>): void {
  const item: StreamEvent = { id: nextEventId++, event, payload };
  recentEvents.push(item);
  if (recentEvents.length > RING_BUFFER_SIZE) {
    recentEvents.shift(); // Bounded memory replay buffer
  }
  bus.emit('event', item);
}

function formatSseFrame(item: StreamEvent): string {
  return `id: ${item.id}\nevent: ${item.event}\ndata: ${JSON.stringify(item.payload)}\n\n`;
}

const server = http.createServer((req, res) => {
  if (req.url !== '/events' || req.method !== 'GET') {
    res.writeHead(404);
    res.end();
    return;
  }

  // Required headers for reliable SSE through Nginx, Envoy, and CDNs.
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // Disable Nginx response buffering so events flush immediately
  });

  // Instruct browser EventSource on reconnect delay.
  res.write(`retry: ${RETRY_HINT_MS}\n\n`);

  // Replay missed events if client reconnected with Last-Event-ID.
  const rawLastId = req.headers['last-event-id'];
  const lastId = typeof rawLastId === 'string' ? Number.parseInt(rawLastId, 10) : NaN;
  if (Number.isFinite(lastId)) {
    for (const ev of recentEvents) {
      if (ev.id > lastId) {
        res.write(formatSseFrame(ev));
      }
    }
  }

  const onEvent = (item: StreamEvent): void => {
    const ok = res.write(formatSseFrame(item));
    if (!ok) {
      // Socket kernel buffer is full; in production apply backpressure or drop non-critical updates.
      console.warn('SSE backpressure detected on client connection');
    }
  };

  bus.on('event', onEvent);

  // Comment frames (leading colon) keep intermediaries from closing idle streams.
  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, KEEPALIVE_MS);

  // Always clean up listeners and timers when client disconnects.
  req.on('close', () => {
    clearInterval(keepAlive);
    bus.off('event', onEvent);
  });
});

// Demo producer emitting a simulated tick every 5 seconds.
setInterval(() => {
  publishEvent('ticker', { symbol: 'BTC-USD', ts: Date.now() });
}, 5_000);

server.listen(PORT, () => console.log(`SSE server listening on :${PORT}`));
```

Ei pattern er beauty holo: kono external library nai, normal HTTP auth cookie/Bearer header ar rate-limiter middleware ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)) out-of-the-box kaaj kore, ar `Last-Event-ID` thakay mobile network switch (Wi-Fi -> 5G) er shomoy 2 second er missed event automatically recover hoye jay.

### 4.3 Production Nginx Reverse Proxy Config for WebSockets & SSE

Real-time app localhost e perfectly chole, kintu Nginx ba API Gateway er piche deploy korlei 60 second por disconnect hoye jay ba SSE event batch hoye 30 second por eksathe ashe. Nicher Nginx config ta ei shob production trap fix kore ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).

```nginx
# nginx.conf — High-concurrency reverse proxy for WebSocket and SSE backends.
worker_processes auto;
worker_rlimit_nofile 262144; # Raise per-worker file descriptor limit

events {
  worker_connections 65536; # Each proxied WS/SSE consumes 2 FDs (client + upstream)
  use epoll;
}

http {
  # Map Upgrade header safely: "upgrade" for WS, empty for normal HTTP keepalive.
  map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
  }

  upstream ws_gateways {
    least_conn; # Never use round-robin for long-lived stateful connections
    server 10.0.1.10:8080 max_fails=3 fail_timeout=10s;
    server 10.0.1.11:8080 max_fails=3 fail_timeout=10s;
  }

  upstream sse_backends {
    least_conn;
    server 10.0.2.10:8081;
    server 10.0.2.11:8081;
    keepalive 64;
  }

  server {
    listen 443 ssl;
    http2 on;
    server_name realtime.example.com;

    ssl_certificate     /etc/ssl/certs/realtime.crt;
    ssl_certificate_key /etc/ssl/private/realtime.key;

    # WebSocket endpoint: HTTP/1.1 Upgrade + extended read timeout
    location /ws {
      proxy_pass http://ws_gateways;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

      proxy_connect_timeout 5s;
      proxy_read_timeout 120s; # Must exceed application heartbeat interval (25s)
      proxy_send_timeout 60s;
      proxy_buffering off;
    }

    # SSE endpoint: disable buffering and chunked compression to prevent event stalling
    location /events {
      proxy_pass http://sse_backends;
      proxy_http_version 1.1;
      proxy_set_header Connection ''; # Required for HTTP/1.1 upstream keepalive
      proxy_set_header Host $host;

      proxy_buffering off; # Critical: flush each SSE chunk immediately
      proxy_cache off;
      gzip off; # Gzip buffers bytes until block fills, adding seconds of delay
      proxy_read_timeout 300s;
    }
  }
}
```

Ekhane 3 ta detail miss korle production e bug guaranteed: (1) `worker_connections` er ordhek holo real client limit, karon protiti proxied connection 2 ta FD ney (ekta client-facing, ekta upstream-facing); (2) SSE te `proxy_buffering off` ar `gzip off` na dile Nginx 4 KB buffer fill na howa porjonto event hold kore rakhe — chat token stream completely stuck hoye jay; ar (3) `proxy_read_timeout` oboshshoi application heartbeat interval er cheye boro hote hobe (jemon 25s heartbeat hole 90–120s timeout).

## 5. System Designer's Trade-offs

Protiti real-time mechanism alada latency, complexity, ar infrastructure cost niye ashe. Nicher comparison table ta interview ar production design review duitay-i reference hisebe use korun:

| Dimension | Short Polling | Long Polling | Server-Sent Events (SSE) | WebSockets | WebRTC |
|---|---|---|---|---|---|
| **Direction** | Client -> Server | Client -> Server | Server -> Client (1-way) | Full-duplex (2-way) | Full-duplex P2P / SFU |
| **Underlying Protocol** | HTTP/1.1, H2, H3 | HTTP/1.1, H2, H3 | HTTP/2 or HTTP/3 (preferred) | TCP (HTTP/1.1 Upgrade) | UDP (SRTP, DTLS, SCTP) |
| **Typical Latency** | High (`interval / 2`, 1s–30s) | Low (~RTT) | Low (~RTT) | Very Low (~RTT, 2B framing) | Ultra-Low (direct P2P, no TCP HoL) |
| **Per-Message Overhead** | High (~500–800 B headers) | High (~500–800 B per cycle) | Low (few bytes text frame) | Minimal (2–14 bytes binary) | Minimal (UDP/SRTP headers) |
| **Binary Data Support** | Yes | Yes | Text/UTF-8 only (Base64 needed) | Native binary & text | Native media + binary DataChannel |
| **Auto-Reconnect** | Manual timer | Manual loop | Built-in (`EventSource` + `Last-Event-ID`) | Manual (needs backoff + jitter) | Complex (ICE restart) |
| **Proxy / Firewall / CDN** | Universal | High | High (needs buffering off) | Moderate (some corp proxies strip Upgrade) | Hard (needs STUN + TURN relay fallback) |
| **Server Scaling Cost** | Stateless (easy, high QPS) | Stateful held requests | Stateful streams (easy HTTP LB) | Stateful sockets + Pub/Sub backplane | Signaling + TURN/SFU media servers |
| **Primary Use Case** | Low-frequency job status | Legacy fallback, queue polling | AI streaming, tickers, live feeds | Chat, collab editing, multiplayer | Video/voice calls, screen sharing |

### When to use each real-time mechanism

- **Use SSE** jokhon data flow primarily server -> client (LLM token streaming, live sports/stock updates, dashboard metrics, order status tracking) ar HTTP/2 available. Client theke occasional write normal REST `POST` diye pathan.
- **Use WebSockets** jokhon client ar server duidikei high-frequency, low-latency message exchange hoy (10+ messages/minute per user: chat, collaborative docs, multiplayer games, interactive trading).
- **Use WebRTC** jokhon sub-100ms audio/video streaming ba loss-tolerant real-time data lagbe jekhane TCP head-of-line blocking unacceptable.
- **Use Short / Long Polling** jokhon update frequency kom (every 10–60s), stateless REST architecture rakha priority, ba strict enterprise firewall e WebSocket blocked.

### When NOT to use WebSockets or WebRTC

- **Simple notification bell (1 notification every 10 minutes):** Ek million user er jonno persistent WebSocket cluster ar Redis Pub/Sub maintain kora pure over-engineering; SSE ba mobile push notifications (APNs/FCM) use korun ([Design a Notification System](/track-15-case-studies/04-notification-system)).
- **CRUD forms ar standard API traffic:** WebSocket e HTTP status code, CDN caching ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)), REST rate limiting, ar browser dev-tool ergonomics haray — protiti API WebSocket e niye jawa antipattern.
- **One-to-many broadcast video (100,000 viewers watching 1 streamer):** WebRTC SFU 100k viewer er jonno prohibitive cost; 3–10 second latency acceptable hole **HLS / LL-HLS / DASH over CDN** use korun ([Design a Video Streaming Platform](/track-15-case-studies/05-video-streaming-platform)).

### Pros of persistent real-time protocols (SSE / WebSockets / WebRTC)

- Sub-second push latency — empty polling request ar wasted database QPS 95%+ kome.
- WebSockets ar WebRTC te per-message framing overhead negligible, tai mobile battery ar bandwidth save hoy.
- SSE existing HTTP infrastructure (TLS, HTTP/2 multiplexing, standard auth headers, WAF) reuse kore.

### Cons / operational costs

- **Stateful infrastructure:** Deployment, autoscaling, ar load balancer draining onek beshi complex stateless HTTP er cheye.
- **Memory & FD pressure:** Idle user-o server RAM ar file descriptor hold kore rakhe.
- **Fan-out & ordering complexity:** Cross-node pub/sub backplane, reconnect gap recovery, ar duplicate message handling build korte hoy.

### Alternatives to classic WebSockets & SSE

- **WebTransport (over HTTP/3 / QUIC):** Modern W3C standard ja ekta QUIC connection e multiple independent reliable streams + unreliable UDP datagrams dey — TCP head-of-line blocking chhara WebSocket er future successor. Browser ar CDN support 2025+ e grow korche, kintu corporate UDP blocking er jonno WebSocket fallback ekhono dorkar.
- **gRPC Bidirectional Streaming:** Backend microservice-to-microservice real-time streaming er jonno WebSocket er cheye onek superior — strongly typed Protobuf, HTTP/2 multiplexing, ar built-in flow control ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)).
- **MQTT (over TCP or WebSockets):** IoT device ar unreliable 2G/3G mobile network er jonno built — tiny 2-byte header, QoS 0/1/2 delivery levels, ar native topic pub/sub.
- **Managed Real-Time Services (Ably, Pusher, AWS API Gateway WebSockets, LiveKit):** Chhoto team hole day-one e nijer million-connection gateway ar TURN cluster na baniye managed service diye product ship kora smarter trade-off.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Reconnect Thundering Herd (Deploy or Network Blip Outage).**
  *Symptom:* Ekta gateway pod restart hole ba 2-second Redis blip hole puro cluster 5 minute er jonno down hoye jay; LB CPU 100% e uthe jay.
  *Root cause:* 100,000 client er shobai `onclose` e immediately (`setTimeout(..., 1000)` with fixed delay) reconnect korche, fole eksathe 100,000 TLS handshake + JWT verification + DB history sync hit korche.
  *Fix:* Client e **exponential backoff with full jitter** (e.g. `random(0, min(30s, 1s * 2^attempt))`) implement korun, ar server shutdown e staggered connection draining chalan.

- **Half-Open (Zombie) Connections Leaking RAM & Stale Presence.**
  *Symptom:* Dashboard dekhay 200,000 user online ar server RAM steadily barche, jodio actual active traffic kom; user offline hoyeo "Online" badge dekhay.
  *Root cause:* Mobile client network switch korle ba battery die hole TCP `FIN` ashe na; application-level Ping/Pong timeout na thakay socket ghontar por ghonta open thake.
  *Fix:* Server-side periodic `Ping` (every 25–30s) + strict `Pong` deadline (10s) implement kore missed client ke `terminate()` korun, ar Redis presence key e matching TTL (e.g. 45s) set korun.

- **Reverse Proxy Buffering Stalling SSE & Idle Timeouts Killing WebSockets.**
  *Symptom:* Localhost e AI chat token smooth stream hoy, kintu production e 15 second kichu ashe na, tarpor puro paragraph eksathe appear hoy; WebSocket exact 60 second por disconnect hoy.
  *Root cause:* Nginx/CDN response buffering ar `gzip` SSE chunk hold kore rakhe; AWS ALB/Nginx er default 60s idle timeout heartbeat chhara WebSocket close kore dey.
  *Fix:* SSE response e `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, ar Nginx e `proxy_buffering off; gzip off;` set korun. WebSocket e `proxy_read_timeout` heartbeat interval er at least 3x rakhun.

- **Slow Consumer OOM Crash (Missing Backpressure).**
  *Symptom:* High-traffic event (jemon live sports goal) er shomoy gateway pod gulo `OOMKilled` hoye crash loop e pore.
  *Root cause:* Server fast rate e message push korche kintu 3G mobile client read korte parche na; Node.js/Go per-socket outbound write buffer unbounded bhabe grow kore full RAM kheye fele.
  *Fix:* Push korar age per-socket `bufferedAmount` (ba Go e bounded buffered channel with `select/default`) check korun; threshold (e.g. 256 KB) cross korle non-critical update drop korun ba slow consumer ke close kore reconnect e latest snapshot fetch korte bolun.

- **HTTP/1.1 6-Connection Browser Limit Freezing Multi-Tab SSE Apps.**
  *Symptom:* User app er 6 ta browser tab open korle 7th tab infinite spinner e atke jay, kono API call complete hoy na.
  *Root cause:* Browser HTTP/1.1 e per-origin max 6 TCP connection allow kore; protiti tab er SSE stream 1 ta connection permanently occupy kore rakhe.
  *Fix:* SSE endpoint oboshshoi **HTTP/2 ba HTTP/3** (TLS required) er upor serve korun, jekhane ekta TCP connection e 100+ concurrent stream multiplex hoy; legacy HTTP/1.1 support lagle browser `BroadcastChannel` / `SharedWorker` diye sob tab e ekta shared SSE connection use korun.

- **Load Balancer Ephemeral Port Exhaustion at ~60k Connections.**
  *Symptom:* Backend gateway te plenty RAM ar CPU thaka shottweo ~60,000 concurrent connection e notun client `502 Bad Gateway` pacche (`Cannot assign requested address`).
  *Root cause:* Single Nginx/HAProxy IP theke single backend `ip:port` e outbound TCP connection max ~60k ephemeral port (`ip_local_port_range`) porjonto limited.
  *Fix:* Multiple backend gateway instance add korun, LB node horizontal scale korun, backend e multiple ports listen koran, ba L4 Direct Server Return (DSR) use korun.

### 1-Minute Cheat Sheet

- **Short Polling:** Simple, stateless, high wasted QPS; use only for infrequent status checks (every 10–60s).
- **Long Polling:** Server holds HTTP request until event or 25–55s timeout; good fallback when SSE/WS blocked, requires async runtime (Go/Node/Netty) + cursor replay.
- **SSE (`EventSource`):** Best default for **1-way server -> client** streaming (AI tokens, live feeds, notifications); built-in reconnect + `Last-Event-ID`; **must run over HTTP/2+** to avoid browser 6-connection limit.
- **WebSockets (`wss://`):** Full-duplex TCP frames (2–14 B overhead) after HTTP `101 Switching Protocols` Upgrade; best for **bidirectional high-frequency** apps (chat, games, collab docs).
- **Heartbeats are non-negotiable:** Send Ping every 25–30s to kill half-open zombie TCP sockets and reset 60s NAT/ALB idle timeouts.
- **WebRTC:** UDP-based P2P/SFU for sub-100ms audio/video (no TCP head-of-line blocking); needs WebSocket signaling (SDP + ICE), **STUN** for public IP discovery, and **TURN** relay fallback (~15–20% strict NATs).
- **Scaling WebSockets:** Separate stateful **WS Gateways** from stateless core APIs; route cross-node messages via **Redis Sharded Pub/Sub or NATS** with local per-room multiplexing.
- **OS & LB Tuning:** Raise `ulimit -n` / `fs.file-max`, budget ~20–50 KB RAM per connection, use **`least_conn`** (never round-robin), and watch LB-to-backend ~60k ephemeral port limits.
- **Protect the Gateway:** Enforce per-socket backpressure (`bufferedAmount` cap) so slow 3G clients never OOM the node.
- **Graceful Deploys:** Drain sockets in staggered batches and enforce **exponential backoff + full jitter** on every client to prevent reconnect thundering herds.
