---
title: "Load Balancing"
description: "L4 vs L7 load balancing, routing algorithms, health checks, sticky sessions, connection draining, GSLB, and Nginx, HAProxy, Envoy, and cloud LBs."
---

# Load Balancing

> Ekta single server kokhono-i million request handle korte pare na, abar crash korle puro app down hoye jay. Load balancer holo traffic police je incoming request ke healthy backend server gulor moddhe smartly distribute kore — horizontal scaling ar high availability er mul bhitti.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic) · [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [TLS & HTTPS](/track-02-networking/05-tls-and-https)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce checkout API ekta 8-vCPU server e cholche. Normal dine 800 RPS (requests per second) ashe, CPU utilization 35%, p99 latency 45ms — shob smooth. Tarpor Eid flash sale shuru holo ar 2 minute er moddhe traffic 800 RPS theke 12,000 RPS e jump korlo. Ekta single server er moddhe ki ghotbe?

- **CPU ar memory saturate hoye jabe:** Request queue barote barote p99 latency 45ms theke 8.5s e uthe jabe, tarpor OOM killer process mere felbe.
- **Single Point of Failure (SPOF):** Flash sale na thakleo oi ekta server e kernel panic, disk failure, ba deployment restart hole puro company 100% down.
- **Zero-downtime deploy impossible:** Notun version deploy korte gele process stop kore abar start korte hobe — oi 10–30 second e shob user error dekhbe.

Solution ta amra [Scalability Fundamentals](/track-01-foundations/02-scalability-fundamentals) e dekhechi: **horizontal scaling** — ekta boro server er bodole 20 ta chhoto stateless server chalano. Kintu ekhane ekta immediate proshno ashe: **client kon IP te request pathabe?** Apni client ke 20 ta server er IP hardcoded dite parben na — ekta server mara gele ba autoscaler notun 10 ta server add korle client janbe kivabe?

Ei jaygatei **Load Balancer (LB)** ashe. Load balancer holo client ar backend server pool er majhkhane thaka ekta dedicated network component (software, hardware, ba managed cloud service) ja:

1. Client der ekta **single stable entry point** (Virtual IP ba hostname) dey.
2. Protiti incoming connection ba request ke **algorithm** onujayi backend server e route kore.
3. Backend gulo beche ache kina **health check** diye monitor kore, ar unhealthy server ke traffic theke automatically bad dey.
4. Deployment ba scale-in er shomoy **connection draining** kore jate kono running request majhpothe kete na jay.

Ekta real-world analogy bhabun: ekta boro airport er immigration hall. 2,000 passenger ekshathe namlo. Jodi shobai randomly je kono line e darato, tahole 3 ta counter e 400 jon kore jam hoto ar onno 10 ta counter khali thakto — abar ekta counter er computer hang korle oi line er shobai atke jeto. Tar bodole shuru te ekjon **queue coordinator (Load Balancer)** thake je passenger der dekhe je counter ta faka ba druto cholche shekhane pathay, kono counter bondho hole shekhane ar keu pathay na, ar shift change er shomoy officer ke bole "apnar current passenger shesh kore uthen, ami notun keu pathacchi na" (connection draining).

Real production system e load balancing ekta single box na — eta multi-layered infrastructure. Google, Netflix, Stripe, ba Cloudflare er moto system e apnar ekta request prothom e **Global LB (Anycast / GeoDNS)** diye nearest region e jay, tarpor **L4 LB (ECMP + Maglev/NLB)** diye region er bhitore distribute hoy, ar sheshe **L7 LB (Envoy / ALB / Nginx)** diye exact microservice pod e pouchay.

## 2. Architecture & Visual Diagram

<LoadBalancerSimulator />

Nicher diagram ta ekta production-grade multi-tier load balancing architecture dekhacche — global routing theke shuru kore regional L4, application-aware L7, ar active/passive health checking porjonto.

```mermaid
flowchart TB
  CLIENTS["Global Clients (Web / Mobile / IoT)"] --> GSLB["Global LB (GeoDNS / Anycast BGP)"]

  GSLB --> R1_EDGE["Region A: L4 LB Tier (ECMP + NLB)"]
  GSLB --> R2_EDGE["Region B: L4 LB Tier (ECMP + NLB)"]

  subgraph REG_A["Region A (ap-southeast-1)"]
    R1_EDGE --> L7_1["L7 LB Node 1 (Envoy / ALB)"]
    R1_EDGE --> L7_2["L7 LB Node 2 (Envoy / ALB)"]

    L7_1 --> API_1["API Pod 1 (Healthy)"]
    L7_1 --> API_2["API Pod 2 (Healthy)"]
    L7_2 --> API_2
    L7_2 --> API_3["API Pod 3 (Draining)"]
    L7_1 -. "ejected (unhealthy)" .-> API_4["API Pod 4 (Unhealthy)"]

    HC["Active Health Prober (/readyz)"] -. "HTTP 200 every 5s" .-> API_1
    HC -. "HTTP 200 every 5s" .-> API_2
    HC -. "HTTP 503" .-> API_4
  end

  subgraph REG_B["Region B (eu-west-1)"]
    R2_EDGE --> L7_B["L7 LB Tier"]
    L7_B --> API_B["API Pool (Healthy)"]
  end
```

**Diagram walkthrough:**

- **Global LB (GSLB):** User er geographic location ba network latency dekhe nearest healthy region select kore (Dhaka user ke `ap-southeast-1` Singapore e, London user ke `eu-west-1` e). Region A puro down hole GSLB automatically 100% traffic Region B te shift kore.
- **L4 LB Tier (ECMP + NLB):** Transport layer e (TCP/UDP) ultra-high throughput (millions of packets per second) handle kore ar traffic ke multiple stateless L7 LB node e bhag kore dey. Ekhane multiple L4 node active-active chole jate LB nijei SPOF na hoy.
- **L7 LB Tier (Envoy / ALB / Nginx):** TLS terminate kore ([TLS & HTTPS](/track-02-networking/05-tls-and-https)), HTTP header, URL path (`/api/v1/orders`), ba gRPC method pore smart routing kore, ar backend er sathe persistent connection pool maintain kore.
- **Active Health Prober + Passive Outlier Detection:** `API Pod 4` health check fail koray L7 LB take pool theke eject koreche — kono user request okhane jabe na. `API Pod 3` deployment er jonno draining state e ache, tai she shudhu old in-flight request shesh korche, notun request pacche na.

## 3. Deep Dive & Working Mechanism

### 3.1 L4 vs L7 Load Balancing

Load balancer kon OSI layer e packet inspect kore routing decision ney, tar upor bhitti kore dui dhoroner LB ache: **Layer 4 (Transport)** ar **Layer 7 (Application)**.

#### Layer 4 (Transport Layer — TCP / UDP)

L4 LB shudhu **IP header ar TCP/UDP header** dekhe — mane source IP, source port, destination IP, destination port, ar protocol (the 5-tuple). Payload er bhitore ki ache (HTTP path, cookie, JSON body, TLS SNI) sheta dekhe na, decrypt o kore na.

L4 packet forwarding tin bhabe hote pare:

1. **NAT / Packet Rewriting (DNAT + SNAT):** LB packet er destination IP change kore selected backend er IP boshay (DNAT), ar response jate LB diyei fire ashe shejonno source IP change kore nijer IP boshay (SNAT). Duto diker traffic-i LB diye pass kore.
2. **Direct Server Return (DSR / Direct Routing):** Request packet LB te ashe, LB shudhu Layer 2 MAC address (ba IPIP/GRE tunnel header) rewrite kore backend e pathay — destination IP Virtual IP (VIP)-i thake. Backend er loopback interface e VIP configured thake, tai backend response **sorasori client e pathay**, LB bypass kore! Video streaming ba CDN download er moto asymmetric traffic (chhoto request, 100 MB response) e DSR LB er outbound bandwidth 90%+ bachay.
3. **L4 TCP Proxy (Delayed Binding):** LB client er sathe ekta TCP handshake kore, backend er sathe arekta TCP handshake kore, ar duto socket er moddhe raw byte stream copy kore.

**Numbers:** Modern kernel-bypass (DPDK / XDP / eBPF) ba hardware-offloaded L4 LB (jemon AWS NLB ba Google Maglev) single node e **10M+ packets/sec** ar **millions of concurrent TCP connections** handle korte pare, extra latency shudhu **< 0.1–0.5 ms**.

#### Layer 7 (Application Layer — HTTP/1.1, HTTP/2, HTTP/3, gRPC, WebSocket)

L7 LB holo ekta full **reverse proxy**. Client er sathe TCP + TLS handshake terminate kore, HTTP request ta parse kore (method, host, path, headers, cookies), routing rule evaluate kore, ar tarpor selected backend er sathe separate upstream TCP/TLS connection diye request forward kore.

L7 je shob kaaj korte pare ja L4 kokhono parbe na:

- **Content-based routing:** `/api/payments/*` pathabe Payment Service e, `/api/catalog/*` pathabe Catalog Service e, `Host: admin.app.com` pathabe internal cluster e.
- **Request-level multiplexing:** HTTP/2 ba gRPC client ekta single TCP connection e 1,000 ta concurrent request pathale L4 shobgulo **ekta-i** backend e pathabe (karon TCP connection ekta!). L7 protiti HTTP/2 stream alada kore parse kore 20 ta backend e soman bhabe distribute korte pare.
- **TLS termination & offloading:** Expensive TLS handshake LB tier e shesh kore backend er CPU bachay (ba backend e mTLS re-encrypt kore).
- **Header manipulation, compression, WAF, canary routing:** `X-Forwarded-For` inject kora, `X-Canary: true` header thakle 5% traffic v2 te pathano, Gzip/Brotli compress kora.

**Numbers:** L7 parsing, TLS crypto, ar user-space memory buffering er karone protiti L7 node typically **50k–200k RPS** handle kore (CPU core ar TLS resumption rate er upor nirbhor kore), ar extra latency **0.5–3 ms** add kore.

### 3.2 Load Balancing Algorithms

Request kon backend server e jabe, sheta thik korar algorithm gulo bujha khub-i important — bhul algorithm choose korle 20 ta server thakar poreo 2 ta server melt down hote pare.

#### 1. Round Robin (RR)
Protiti notun request sequence onujayi porer server e jay: `S1 → S2 → S3 → S1 → S2 → S3`.
- **State:** Ekta simple atomic counter (`idx++ % N`). `O(1)` time.
- **Problem:** Dhore ney shob server er hardware soman ar protiti request er cost soman. Jodi Request A 2ms lage (health ping) ar Request B 4,000ms lage (PDF report export), tahole `S1` e shob heavy request porle `S1` choke korbe kintu RR tokhono oke request pathatei thakbe.

#### 2. Weighted Round Robin (WRR)
Protiti server ke capacity onujayi weight dewa hoy — jemon 16-vCPU server er weight `4`, 4-vCPU server er weight `1`.
- **Naive WRR trap:** `S1(4), S2(1)` hole naive WRR pathay `S1, S1, S1, S1, S2` — mane `S1` e 4 ta burst ekshathe pore!
- **Smooth WRR (Nginx implementation):** Current weight track kore burst smooth kore: `S1, S1, S2, S1, S1`. Canary deployment e 95/5 ba 90/10 traffic split korar jonno WRR standard choice.

#### 3. Least Connections (and Weighted Least Connections)
LB protiti backend e currently koyta **in-flight (active) request ba open connection** ache sheta track kore, ar je server e shobcheye kom active connection ache take notun request dey. Weighted variant e `active_connections / weight` minimum dekha hoy.
- **Keno bhalo:** Long-running request (streaming, file upload, slow DB query) ba uneven request cost thakle naturally busy server ke avoid kore.
- **Trap (Fast-Failure Black Hole):** Jodi `S3` crash-loop e thake ba immediate HTTP `500` return kore 1ms e, tahole `S3` er active connection sobshomoy `0` thakbe! Least Connections bhabbe "`S3` ekdom faka, shob traffic oke dao!" — fole **100% traffic broken server e chole jabe** (eta passive health check diye atkate hoy).

#### 4. Least Response Time (EWMA / Peak EWMA)
Active connection shudhu koyta request cholche sheta bole, server koto **slow** hoye geche sheta bole na (jemon noisy neighbor VM ba GC pause). Least Response Time protiti backend er **Exponentially Weighted Moving Average (EWMA)** latency track kore, ar score calculate kore: `score = ewma_latency * (active_connections + 1)`.
- **Peak EWMA (Finagle / Envoy / Linkerd):** Recent latency spike ke beshi weight dey jate slow hote shuru korlei (p99 bere gelei) traffic immediately onno healthy node e shift hoy.

#### 5. IP Hash
Client er source IP hash kore server select kore: `server = servers[hash(client_ip) % N]`.
- **Use case:** Same client ke same server e pathano (basic session affinity).
- **Major flaws:**
  1. **Corporate NAT / Mobile CGNAT skew:** Ekta university campus ba Grameenphone CGNAT er 50,000 user ekta-i public IP share kore — hash korle 50,000 jon ekta single backend e giye shetake mere felbe!
  2. **Rehashing storm:** Ekta server add ba remove korle `N` change hoy (`% 10` → `% 9`), fole prai **90% client notun server e map hoye jay**, local cache ba session shob miss hoy.

#### 6. Consistent Hashing (with Virtual Nodes & Bounded Loads)
IP Hash er rehashing storm solve kore **Consistent Hashing**. Server ar request key (jemon `user_id` ba `cache_key`) dutoi ekta hash ring (`0` to `2^32 - 1`) e map kora hoy. Ekta server add ba remove hole shudhu `1/N` fraction key move hoy, baki shob intact thake. Ring distribution even rakhte protiti physical server er jonno 100–200 ta **virtual nodes** rakha hoy, ar hot key thekate **Consistent Hashing with Bounded Loads** (Google er 2016 paper — kono server average load er `1.25x` er beshi nibe na) use kora hoy.
- Deep internals, ring math, ar virtual node tuning er jonno dekhun [Consistent Hashing & Data Distribution](/track-09-distributed-systems/10-consistent-hashing).

#### 7. Power of Two Random Choices (P2C)
Modern distributed load balancers (Envoy, Linkerd, HAProxy, Nginx) er favorite algorithm.
- **Kivabe kaaj kore:** Shob `N` ta server scan na kore (ja lock contention create kore ar stale global state e herd behavior toiri kore), P2C **randomly 2 ta server pick kore**, tader active load (ba EWMA score) compare kore, ar **jeita kom loaded take select kore**.
- **Math er magic (Mitzenmacher's Theorem):** Pure random selection e `n` ta server e maximum queue length hoy `O(log n / log log n)`. Shudhu 2 ta random choice niye better ta pick korle maximum queue length exponentially kome **`O(log log n)`** hoye jay! 10,000 server er cluster e `log2(10000) ≈ 13`, kintu `log2(log2(10000)) ≈ 3.7`.
- **Keno distributed LB te best:** Jokhon apnar 50 ta independent Envoy instance thake, global Least Connections korle shob 50 ta Envoy ekshathe same "least loaded" server e jump kore (**thundering herd**). P2C kono cross-LB coordination chharai `O(1)` time e thundering herd completely eliminate kore!

### 3.3 Active vs Passive Health Checks

Backend mara gele LB jodi janbe na, tahole user error dekhte thakbe. Production LB duto complementary health check mechanism ekshathe chalay:

#### Active Health Checks (Proactive Probing)
LB periodically (jemon proti 5 second e) protiti backend e synthetic probe pathay:
- **TCP probe:** Just TCP 3-way handshake succeed korlei healthy (fast, kintu deadlocked application detect korte pare na).
- **HTTP/gRPC probe:** `GET /readyz` pathiye HTTP `200 OK` expect kore (ba gRPC Health Checking Protocol `grpc.health.v1.Health/Check`).
- **Thresholds:** Single packet drop e server eject korle flapping hoy. Tai `unhealthy_threshold: 3` (porpor 3 bar fail hole eject) ar `healthy_threshold: 2` (porpor 2 bar pass hole restore) set kora hoy.

**Critical distinction — Liveness vs Readiness:**
- `/healthz` (**Liveness**): Process ta ki alive ar deadlock-free? Fail korle orchestrator (Kubernetes) container **restart** korbe.
- `/readyz` (**Readiness**): Process ta ki **traffic receive korar jonno ready**? Startup warmup, cache preload, ba graceful draining er shomoy `/readyz` returns `503 Service Unavailable`, jate LB traffic soray kintu container kill na kore.

**Shallow vs Deep Health Checks:** Kokhono-i `/healthz` ba `/readyz` er bhitore external database ba downstream API query korben na! Dhorun PostgreSQL 5 second er jonno hiccup korlo. Jodi protiti API pod er `/readyz` DB ping kore `503` return kore, tahole LB **100% API pod ke unhealthy mark kore eject kore dibe**, ar Kubernetes shob pod restart korbe — 5 second er chhoto hiccup 30 minute er total outage e convert hobe!

#### Passive Health Checks (Outlier Detection)
Active check 5 second por por chole — majher 5 second e 5,000 RPS er system e 25,000 request ekta broken node e giye fail hote pare! **Passive health check** (Envoy te **Outlier Detection**) live production traffic monitor kore:
- Jodi kono backend porpor 5 ta HTTP `5xx` (ba connection timeout / reset) dey, LB **millisecond er moddhe** oke temporarily eject kore (jemon 30 second er jonno).
- Protiti re-ejection e penalty time multiply hoy (`30s → 60s → 90s`).
- **Max Ejection Percent & Panic Threshold:** Jodi 100 ta backend er moddhe 60 ta network glitch er karone 5xx dite thake, LB jodi shob eject kore dey tahole baki 40 tar upor 2.5x load pore shegulo-o crash korbe (cascading failure). Tai production LB te `max_ejection_percent: 30` (30% er beshi node eject kora jabe na) ar `healthy_panic_threshold: 50%` (healthy node 50% er niche namle LB panic mode e giye health status ignore kore shob node e traffic distribute kore) set kora hoy.

### 3.4 Sticky Sessions (Session Affinity)

Sticky session mane holo ekjon user er shob subsequent request **same backend server** e route kora.

**Kivabe implement hoy:**
1. **LB-generated Cookie (Most common at L7):** Prothom request e LB backend `S2` select kore, ar response e `Set-Cookie: AWSALB=<encrypted-token-for-S2>; HttpOnly; Secure; SameSite=Lax` add kore dey. Porer protiti request e browser cookie ta pathay, LB decrypt kore sorasori `S2` te route kore.
2. **Application Cookie:** Backend nijei `JSESSIONID` ba custom cookie set kore; LB cookie value hash/table lookup kore route kore.
3. **Source IP / Header Consistent Hashing:** Cookie support na thakle (non-browser API client, raw TCP) source IP ba `X-User-ID` header hash kore affinity maintain kore.

**Keno Sticky Sessions avoid kora uchit (Stateless-First Rule):**
- **Uneven load / Hot-spotting:** 10 jon power user ba batch script same node e stick hoye shei node er CPU 95% kore felbe, jokhon baki node 15% e boshe ache.
- **Autoscaling inefficiency:** Notun 10 ta node add korleo existing sticky user ra purono node ei thakbe — purono node er load kombe na.
- **Crash impact:** Je node e session state in-memory chilo sheta crash korle oi node er shob user logged out hoye jabe ba cart data harabe.

**Better architecture:** Application server ke 100% **stateless** banan, ar session/cart state shared low-latency store jemon Redis e rakhun ([Redis Deep Dive](/track-07-caching/04-redis-deep-dive)). Sticky session shudhu tokhon-i justifiable jokhon: (a) local large read-only cache warmth matter kore (jemon ML inference model cache, jekhane consistent hashing + fallback use hoy), (b) legacy third-party app rewrite kora jachhe na, ba (c) stateful long-lived connections like WebSockets handshake routing ([Real-Time Communication](/track-02-networking/09-real-time-communication)).

### 3.5 Connection Draining (Graceful Shutdown)

Production e din e 50 bar deploy hoy ar autoscaler protighontay pod scale-in kore. Jodi kono server hotat `kill -9` diye bondho kora hoy, tahole oi muhurte je 40 ta checkout request server e process hocchilo shob client `502 Bad Gateway` ba `Connection Reset by Peer` pabe. **Connection Draining** (AWS te *Deregistration Delay*) ei zero-downtime guarantee dey.

```mermaid
sequenceDiagram
  participant Client
  participant LB as Load Balancer
  participant Pod as Backend Pod (Stopping)
  participant Orch as Orchestrator (K8s / ASG)

  Orch->>Pod: Mark Terminating + Run preStop hook
  Orch->>LB: Remove Pod from EndpointSlice / Target Group
  Note over LB,Pod: Propagation lag (1-5s) while LB nodes sync
  Pod->>Pod: Return 503 on /readyz + Sleep 10s (preStop)
  Client->>LB: New Request REQ-101 (during sync window)
  LB->>Pod: Forward REQ-101 (Pod still accepts safely)
  Note over LB: LB enters Draining State (no new requests)
  Orch->>Pod: Send SIGTERM (after preStop completes)
  Pod->>Client: Finish in-flight Request REQ-101 (HTTP 200)
  Pod->>LB: Send Connection close / HTTP2 GOAWAY
  Note over Pod: Wait up to Drain Timeout (30-60s)
  Pod->>Orch: Exit cleanly (code 0)
```

**Step-by-step zero-downtime draining sequence:**

1. **Deregister first:** Orchestrator target ke deregister kore ar pod er `/readyz` endpoint immediately `503` return korte shuru kore.
2. **Handle async propagation delay (`preStop` sleep):** Distributed system e LB (ba Kubernetes `kube-proxy` / Envoy EDS) pod remove howar khobor pete **1–5 second** lagte pare. Pod jodi immediate `SIGTERM` e listener close kore dey, tahole oi 1–5 second e asha request gulo `ECONNREFUSED` error khabe! Tai Kubernetes e `preStop: sleep 10` hook rakha hoy — pod 10 second porjonto notun request o accept kore jate race condition na hoy.
3. **Stop new requests, finish in-flight:** LB pod ke **draining** state e rakhe — kono notun request pathay na, kintu active TCP/HTTP request gulo complete hote dey (`deregistration_delay`, typically **30–60s**).
4. **Close persistent connections cleanly:** HTTP/1.1 e response e `Connection: close` header pathano hoy; HTTP/2 te server `GOAWAY` frame pathay jate client/LB notun stream onno healthy connection e khule.
5. **Hard deadline:** Drain timeout (jemon 60s) perole baki stuck connection force-close kore process exit `0` kore. Detail deployment patterns er jonno dekhun [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies).

### 3.6 Global vs Local Load Balancing & Making the LB Highly Available

#### Global Server Load Balancing (GSLB)
Multiple region (US-East, EU-West, AP-Southeast) e deploy thakle user ke shothik region e pathanor duto main pattern ache:

1. **DNS-based GSLB (GeoDNS / Latency-Based Routing):** AWS Route 53, Cloudflare DNS, ba NS1 user er resolver location ba real-time latency measurement dekhe nearest region er IP return kore.
   - *Limitation:* DNS TTL caching ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)). Apni TTL 60s dileo onek ISP resolver 5–15 minute cache kore rakhe — region down hole failover slow hoy.
2. **Anycast BGP (Single Global IP):** Same IP address (jemon `198.51.100.10`) prithibir 100+ edge PoP theke BGP route diye advertise kora hoy. Internet router gulo automatically shortest BGP path diye nearest healthy PoP te packet pathay. PoP down hole BGP route withdraw hoy ar **seconds er moddhe** traffic next nearest PoP te shift hoy — kono DNS TTL wait nai! Google Cloud Global External ALB, AWS Global Accelerator, ar Cloudflare Anycast use kore.

#### Local Load Balancing & Eliminating LB as a SPOF
Ekta single load balancer machine rakhle shetai notun SPOF hoye jabe! Production e LB tier nijei redundant thake:
- **Active-Passive (VRRP / Keepalived):** Duto LB node same Virtual IP (VIP) share kore. Primary node heartbeat pathate thake; 3 second heartbeat miss korle Secondary node gratuitous ARP pathiye VIP take over kore. Simple, kintu throughput ekta machine er capacity te limited.
- **Active-Active (BGP + ECMP):** Edge router gulo **Equal-Cost Multi-Path (ECMP)** routing diye same VIP er traffic 4, 8, ba 64 ta stateless L4 LB node e 5-tuple hash kore distribute kore. Ekta LB node mara gele BGP session drop hoy ar router remaining node e traffic shift kore. (Consistent hashing inside L4 LB — jemon Google Maglev ba Facebook Katran — ensure kore jate ekta LB add/remove hole existing TCP connections break na hoy!)
- **Client-Side Load Balancing (Service Mesh / gRPC):** Microservice-to-microservice internal call e kono central LB box na rekhe protiti caller (ba tar Envoy sidecar) service discovery theke healthy endpoint list pay ar local P2C algorithm chalay. Ek hop network latency bache ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).

### 3.7 Production Load Balancers Landscape: Nginx, HAProxy, Envoy & Cloud LBs

| Tool / Platform | Layer | Architecture & Core Strengths | Best Fit Use Case |
|---|---|---|---|
| **Nginx (OSS / Plus)** | L7 + L4 (`stream`) | Event-driven, non-blocking worker processes; static files + reverse proxy + caching; active health checks require Nginx Plus or third-party module | Traditional web apps, static + API gateway hybrid, small-to-medium teams |
| **HAProxy** | L4 + L7 | Ultra-low-latency C engine; rock-solid active/passive health checks, stick-tables, rich ACLs, built-in stats dashboard, zero-downtime seamless reloads | High-throughput on-prem / bare-metal L4/L7 routing, database read-pool LB |
| **Envoy Proxy** | L7 + L4 | Modern C++ proxy built for cloud-native; dynamic config via **xDS APIs** (no reloads!), native HTTP/2, HTTP/3, gRPC, P2C, outlier detection, OpenTelemetry tracing | Kubernetes Ingress/Gateway API, service mesh (Istio, Consul), gRPC microservices |
| **AWS NLB** | L4 (TCP/UDP/TLS) | Powered by AWS Hyperplane; handles millions of RPS, ultra-low latency, static IP per AZ, preserves client IP, supports PrivateLink | Ultra-high throughput TCP/UDP, IoT, gaming, fronting Envoy/Ingress clusters |
| **AWS ALB** | L7 (HTTP/HTTPS/gRPC) | Fully managed L7; path/host/header routing, Cognito/OIDC auth, WAF integration, Lambda targets; scales automatically (needs pre-warming for sudden 100x spikes) | Standard AWS web/REST/gRPC APIs with minimal operational overhead |
| **GCP Cloud Load Balancing** | Global L7 & L4 | Single Global **Anycast IP** built on Google Maglev + GFE; instant autoscaling without pre-warming; cross-region automatic spillover | Global multi-region apps needing single IP and fast regional failover |
| **Cloudflare LB** | Global L7 + Anycast | 300+ edge PoPs, built-in DDoS mitigation, WAF, edge caching + origin steering | Public internet-facing apps needing DDoS protection + global edge acceleration |

Note: Reverse proxy ar API Gateway er extra responsibilities (authentication, rate limiting, request transformation, BFF) detail e cover kora hoyeche [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) module e.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Nginx L7 Load Balancer Config

Nicher `nginx.conf` e ekta real-world production L7 setup dekhano hoyeche: `least_conn` routing, passive health checks (`max_fails` + `fail_timeout`), **upstream HTTP/1.1 keepalive pooling** (port exhaustion atkanor jonno mandatory!), TLS 1.3 termination, strict upstream timeouts, ar proper client IP forwarding.

```nginx
# /etc/nginx/nginx.conf — Production L7 Load Balancer for Checkout API

worker_processes auto; # match CPU core count
worker_rlimit_nofile 65535; # raise file descriptor limit for high concurrency

events {
    worker_connections 16384;
    use epoll; # Linux event notification mechanism
    multi_accept on;
}

http {
    # Log upstream timing to diagnose slow backends vs LB overhead
    log_format lb_json escape=json
      '{"time":"$time_iso8601","status":$status,"req_time":$request_time,'
      '"upstream_addr":"$upstream_addr","upstream_status":"$upstream_status",'
      '"upstream_time":"$upstream_response_time","req_id":"$request_id"}';

    access_log /var/log/nginx/access.log lb_json;

    upstream checkout_backends {
        # Route to backend with fewest active requests (better than round-robin for mixed latencies)
        least_conn;

        # Passive health checks: mark down for 30s after 3 consecutive failures within 30s
        server 10.0.1.11:8080 weight=4 max_fails=3 fail_timeout=30s;
        server 10.0.1.12:8080 weight=4 max_fails=3 fail_timeout=30s;
        server 10.0.1.13:8080 weight=2 max_fails=3 fail_timeout=30s;

        # Backup node receives traffic only when all primary servers are unavailable
        server 10.0.1.99:8080 backup;

        # CRITICAL: Reuse TCP connections to backends to avoid TIME_WAIT port exhaustion
        keepalive 128;
        keepalive_requests 10000;
        keepalive_timeout 60s;
    }

    server {
        listen 443 ssl;
        http2 on;
        server_name api.shop.example.com;

        # Modern TLS 1.2/1.3 configuration
        ssl_certificate     /etc/nginx/certs/fullchain.pem;
        ssl_certificate_key /etc/nginx/certs/privkey.pem;
        ssl_protocols       TLSv1.2 TLSv1.3;
        ssl_session_cache   shared:SSL:50m;
        ssl_session_timeout 1d;

        # Reject oversized payloads early at the LB edge
        client_max_body_size 2m;
        client_body_timeout 10s;

        location /api/v1/checkout {
            proxy_pass http://checkout_backends;

            # Required for upstream keepalive connections to actually work
            proxy_http_version 1.1;
            proxy_set_header Connection "";

            # Preserve client metadata and trace correlation ID
            proxy_set_header Host              $host;
            proxy_set_header X-Real-IP         $remote_addr;
            proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_set_header X-Request-ID      $request_id;

            # Strict timeouts prevent hung backends from exhausting LB worker slots
            proxy_connect_timeout 2s;
            proxy_send_timeout    5s;
            proxy_read_timeout    15s;

            # Safe retry ONLY on connection error/timeout (never retry non-idempotent POST after body sent)
            proxy_next_upstream error timeout http_502 http_503;
            proxy_next_upstream_tries 2;
            proxy_next_upstream_timeout 4s;
        }
    }
}
```

**Banglish breakdown:** Ekhane tinta production detail khub critical:
1. `keepalive 128` er sathe `proxy_http_version 1.1` ar `proxy_set_header Connection ""` na dile Nginx protiti backend request e notun TCP connection khulbe ar close korbe — 5,000 RPS e 10 second er moddhei LB er ephemeral port shesh hoye `Cannot assign requested address` error ashbe!
2. `proxy_next_upstream` default e non-idempotent `POST` request retry kore na (jate double payment na hoy); shudhu safe failure (`error`, `timeout`, `502`, `503`) e maximum 2 bar try korbe.
3. Custom JSON log e `$request_time` (total client time) ar `$upstream_response_time` (backend time) dutoi thake — duto minus korlei bojha jay latency ta backend er naki LB queue er!

### 4.2 Envoy Proxy: P2C + Active Health Check + Passive Outlier Detection

Cloud-native ar Kubernetes architecture e **Envoy** holo de-facto standard L7 proxy. Nicher config e dekhun kivabe Envoy ekshathe **Power of Two Random Choices (`LEAST_REQUEST` with `choice_count: 2`)**, **Active HTTP `/readyz` checks**, **Passive Outlier Detection**, ar **Panic Threshold** configure kore.

```yaml
# envoy-lb.yaml — Envoy L7 LB with P2C, active health checks, and outlier detection
static_resources:
  listeners:
    - name: https_listener
      address:
        socket_address: { address: 0.0.0.0, port_value: 8443 }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: ingress_http
                drain_type: MODIFY_ONLY # send GOAWAY / Connection: close during graceful drain
                route_config:
                  name: local_route
                  virtual_hosts:
                    - name: order_api
                      domains: ["api.shop.example.com"]
                      routes:
                        - match: { prefix: "/api/v1/orders" }
                          route:
                            cluster: order_service
                            timeout: 10s
                            retry_policy:
                              retry_on: "connect-failure,refused-stream,reset"
                              num_retries: 2
                              per_try_timeout: 3s
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router

  clusters:
    - name: order_service
      type: STRICT_DNS
      connect_timeout: 2s

      # Power of Two Random Choices (P2C) over active request count
      lb_policy: LEAST_REQUEST
      least_request_lb_config:
        choice_count: 2

      # Panic threshold: if < 50% hosts are healthy, ignore health status to avoid overload cascade
      common_lb_config:
        healthy_panic_threshold:
          value: 50.0

      # Active health checks against shallow /readyz endpoint
      health_checks:
        - timeout: 2s
          interval: 5s
          unhealthy_threshold: 3
          healthy_threshold: 2
          http_health_check:
            path: "/readyz"
            expected_statuses:
              - start: 200
                end: 201

      # Passive health checks (Outlier Detection) for sub-second fault isolation
      outlier_detection:
        consecutive_5xx: 5             # eject immediately after 5 consecutive 5xx responses
        interval: 10s                  # analysis sweep interval
        base_ejection_time: 30s        # 1st ejection = 30s, 2nd = 60s, 3rd = 90s
        max_ejection_percent: 30       # never eject more than 30% of the cluster
        enforcing_consecutive_5xx: 100 # 100% enforcement probability

      # Circuit breaker limits prevent runaway connection/request queues
      circuit_breakers:
        thresholds:
          - priority: DEFAULT
            max_connections: 1024
            max_pending_requests: 512
            max_requests: 2048
            max_retries: 32

      load_assignment:
        cluster_name: order_service
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address: { address: orders-svc.prod.svc.cluster.local, port_value: 8080 }
```

**Banglish breakdown:** Ekhane `retry_on: "connect-failure,refused-stream,reset"` lokkho korun — HTTP/2 ba gRPC te backend gracefully shutdown korar shomoy `REFUSED_STREAM` frame pathay, jeta **guaranteed unprocessed**. Envoy oi stream ta automatically onno healthy pod e retry kore, fole user zero error dekhe! Ar `outlier_detection` + `healthy_panic_threshold: 50.0` aksathe thakay single bad pod millisecond e isolate hoy, abar database outage e shob pod ekshathe eject howar bhoy-o thake na.

### 4.3 Power of Two Random Choices (P2C) + EWMA Load Balancer in Go

Under the hood modern load balancer (Envoy, Linkerd, client-side gRPC balancer) kivabe lock-free **P2C + EWMA latency** score calculate kore ar **graceful connection draining** handle kore, sheta nicher Go 1.22+ implementation e dekhun.

```go
// p2c_lb.go — Production-style Power of Two Random Choices (P2C) + EWMA Load Balancer with Draining
package loadbalancer

import (
	"errors"
	"math"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// DefaultEWMADecay controls how fast old latency observations fade (10s half-life window).
	DefaultEWMADecay = 10 * time.Second
	// InitialLatencyNs avoids div-by-zero / zero-cost bias for brand-new backends during warm-up.
	InitialLatencyNs = float64(5 * time.Millisecond)
	// PenaltyScore pushes overloaded or uninitialized nodes behind healthy ones.
	PenaltyScore = math.MaxFloat64 / 2
)

var (
	ErrNoHealthyBackends = errors.New("loadbalancer: no healthy backends available")
	ErrDrainTimeout      = errors.New("loadbalancer: drain timeout exceeded with in-flight requests")
)

// Backend represents a single upstream server tracked by the load balancer.
type Backend struct {
	Addr     string
	inflight atomic.Int64 // live concurrent requests
	healthy  atomic.Bool
	draining atomic.Bool

	mu         sync.Mutex
	ewmaNs     float64   // exponentially weighted moving average latency in nanoseconds
	lastUpdate time.Time // timestamp of the last latency observation
}

func NewBackend(addr string) *Backend {
	b := &Backend{
		Addr:       addr,
		ewmaNs:     InitialLatencyNs,
		lastUpdate: time.Now(),
	}
	b.healthy.Store(true)
	return b
}

// ObserveLatency updates the time-decayed EWMA latency after a request completes.
func (b *Backend) ObserveLatency(rtt time.Duration) {
	now := time.Now()
	b.mu.Lock()
	defer b.mu.Unlock()

	dt := now.Sub(b.lastUpdate).Seconds()
	if dt < 0 {
		dt = 0
	}
	// Weight decays exponentially based on elapsed time since last observation
	weight := math.Exp(-dt / DefaultEWMADecay.Seconds())
	b.ewmaNs = b.ewmaNs*weight + float64(rtt.Nanoseconds())*(1.0-weight)
	b.lastUpdate = now
}

// LoadScore combines EWMA latency and active concurrency (lower is better).
func (b *Backend) LoadScore() float64 {
	if !b.healthy.Load() || b.draining.Load() {
		return PenaltyScore
	}
	b.mu.Lock()
	latency := b.ewmaNs
	b.mu.Unlock()

	active := float64(b.inflight.Load() + 1) // +1 ensures latency breaks ties when idle
	return latency * active
}

// Drain marks the backend as draining and waits until all in-flight requests finish or timeout.
func (b *Backend) Drain(timeout time.Duration) error {
	b.draining.Store(true)
	deadline := time.Now().Add(timeout)
	for b.inflight.Load() > 0 {
		if time.Now().After(deadline) {
			return ErrDrainTimeout
		}
		time.Sleep(25 * time.Millisecond)
	}
	return nil
}

// P2CBalancer distributes requests using Power of Two Random Choices over EWMA load scores.
type P2CBalancer struct {
	mu       sync.RWMutex
	backends []*Backend
}

func NewP2CBalancer(addrs []string) *P2CBalancer {
	nodes := make([]*Backend, 0, len(addrs))
	for _, a := range addrs {
		nodes = append(nodes, NewBackend(a))
	}
	return &P2CBalancer{backends: nodes}
}

// Pick selects a backend and returns a release callback that must be invoked when the request finishes.
func (lb *P2CBalancer) Pick() (selected *Backend, done func(rtt time.Duration), err error) {
	lb.mu.RLock()
	candidates := make([]*Backend, 0, len(lb.backends))
	for _, b := range lb.backends {
		if b.healthy.Load() && !b.draining.Load() {
			candidates = append(candidates, b)
		}
	}
	lb.mu.RUnlock()

	n := len(candidates)
	if n == 0 {
		return nil, nil, ErrNoHealthyBackends
	}

	if n == 1 {
		selected = candidates[0]
	} else {
		// Pick two distinct random backends in O(1) without global sorting
		i := rand.IntN(n)
		j := rand.IntN(n - 1)
		if j >= i {
			j++
		}
		if candidates[i].LoadScore() <= candidates[j].LoadScore() {
			selected = candidates[i]
		} else {
			selected = candidates[j]
		}
	}

	selected.inflight.Add(1)
	done = func(rtt time.Duration) {
		selected.inflight.Add(-1)
		selected.ObserveLatency(rtt)
	}
	return selected, done, nil
}
```

**Banglish breakdown:** Ei Go implementation e koyekta subtle engineering trick ache:
1. `LoadScore()` e `ewmaNs * (inflight + 1)` use kora hoyeche — fole duto backend-i jodi idle (`inflight == 0`) thake, tobuo faster backend ta win korbe, ar ekta backend slow hote shuru korlei tar score bere giye traffic automatically onno node e shift hobe.
2. `InitialLatencyNs = 5ms` dewa hoyeche jate notun boot howa cold server er latency `0` dekhe shob traffic ekshathe tar upor giye thundering herd na banay.
3. `Drain(timeout)` call korle `draining` atomic flag `true` hoye jay — notun `Pick()` call oke ar select korbe na, kintu `inflight` count `0` na howa porjonto (ba timeout na howa porjonto) gracefully wait korbe.

## 5. System Designer's Trade-offs

Load balancing design e prothom boro trade-off holo **L4 vs L7 vs Global vs Client-Side** — protiti layer er nijosho latency, visibility, ar operational cost ache.

| Dimension | L4 Load Balancer (NLB / HAProxy TCP) | L7 Load Balancer (ALB / Nginx / Envoy) | Global LB (GeoDNS / Anycast) | Client-Side LB (gRPC / Service Mesh) |
|---|---|---|---|---|
| **OSI Layer** | Layer 4 (TCP / UDP) | Layer 7 (HTTP/1.1, HTTP/2, HTTP/3, gRPC) | DNS / BGP (Layer 3–7) | Application / Sidecar (L7) |
| **Throughput per node** | Very High (1M–10M+ PPS) | Moderate (50k–200k RPS) | Internet-scale | Scales linearly with callers |
| **Added latency** | < 0.1–0.5 ms | 0.5–3 ms | Cuts WAN RTT by 50–150 ms | 0 extra network hops (0.2–1 ms local proxy) |
| **HTTP/2 & gRPC multiplexing** | Broken (pins entire TCP conn to 1 backend) | Full per-request / per-stream balancing | Routes to region only | Full per-RPC balancing |
| **TLS termination** | Optional pass-through (end-to-end encrypted) | Terminates & inspects traffic (can re-encrypt) | Edge TLS termination (Anycast L7) | Native mTLS between pods |
| **Content-based routing** | None (IP + Port only) | Path, Host, Header, Cookie, Method | Geo / Latency / Health | Full L7 + traffic splitting |
| **Operational complexity** | Low | Low (managed) to Medium (self-hosted) | Medium (multi-region failover testing) | High (service discovery + control plane) |

Algorithm choice er khetreo trade-off clear:

| Algorithm | Best When | Blind Spot / Failure Mode |
|---|---|---|
| **Round Robin / Smooth WRR** | Homogeneous stateless APIs with uniform latency (~5–20ms) | Slow requests pile up on unlucky servers |
| **Least Connections** | Mixed request durations (uploads, long polls, DB-heavy endpoints) | Broken server returning fast `500`s attracts 100% traffic without outlier detection |
| **P2C + EWMA Latency** | Large clusters, microservices, multi-LB active-active fleets | Slightly more complex metrics/tuning; needs warm-up initial latency |
| **Consistent Hashing** | Stateful shards, distributed caches, sticky affinity without cookies | Hot keys still overload one node unless Bounded Loads are enabled |

### When to use

- **L4 Load Balancer:** Jokhon ultra-high throughput (millions of RPS), non-HTTP protocol (Postgres/Redis TCP, MQTT, DNS, VoIP/UDP gaming), end-to-end TLS pass-through (strict compliance jekhane LB decrypt korte parbe na), ba Envoy/Kubernetes Ingress cluster er shamne front-door lagbe.
- **L7 Load Balancer:** Prai shob modern HTTP/REST/GraphQL/gRPC web application er jonno default choice — path/host routing, canary release, HTTP/2 multiplexing, TLS termination, ar rich observability (status code, p99 latency per route) dorkar hole.
- **Global LB (GSLB / Anycast):** Jokhon apnar user multiple continent e thake (latency SLO tight) ba single-region outage survive korte hobe (active-active multi-region HA — dekhun [High Availability & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery)).
- **Client-Side LB / Service Mesh:** High-throughput internal microservices (especially gRPC) jekhane central LB er extra network hop ar bottleneck avoid korte chan.

### When NOT to use

- **L7 LB for raw non-HTTP TCP/UDP or massive streaming:** Video streaming media bytes ba raw database replication traffic L7 diye nile unnecessary CPU/memory burn hobe — ekhane L4 (or DSR) use korun.
- **Sticky Sessions for regular web apps:** Session data backend RAM e rekhe sticky session chalano anti-pattern — Redis/DB te session rakhun ar stateless thakun.
- **Self-hosted LB clusters for small teams:** 5 jon er startup e BGP + Keepalived + custom Nginx fleet manage korar cheye AWS ALB/NLB ba Cloudflare use kora onek beshi reliable ar cheap.
- **Single-hop L4 LB directly in front of gRPC backends:** gRPC persistent HTTP/2 connection use kore; L4 LB use korle 10 ta pod er moddhe 1 ta pod 100% load pabe!

### Pros

- **Horizontal scalability:** Traffic 10x barle shudhu backend pool e server add korun — client er kichu change korte hoy na.
- **High availability & fault isolation:** Active + passive health check unhealthy node second er moddhe isolate kore.
- **Zero-downtime operations:** Rolling deploy, blue-green release, ar canary testing smooth hoy connection draining er madhyome.
- **Security & TLS offloading:** Backend server gulo private subnet e thake; TLS handshake, DDoS absorption ([Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)), ar rate limiting ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)) edge e handle hoy.

### Cons

- **Extra network hop & latency:** Protiti L7 LB hop typically 0.5–3ms add kore; chained LB (Cloudflare → NLB → Envoy → Sidecar) e latency ar debugging complexity jog hoy.
- **New bottleneck if misconfigured:** Connection limit, ephemeral port exhaustion, ba cloud LB pre-warming miss korle LB nijei bottleneck hoye daray.
- **Cost at high bandwidth:** Managed cloud LBs (jemon AWS ALB LCU charges + cross-AZ data transfer fees) high-traffic system e monthly bill significant kore felte pare.

### Alternatives

- **DNS Round Robin:** Konokichu proxy chharai DNS e multiple `A` record return kora. Zero extra hop ar free, kintu health check slow (TTL cache) ar uneven distribution — serious production e standalone LB hisebe recommended na.
- **Queue-based Load Leveling:** Asynchronous workload (video transcoding, email, webhook processing) e LB er bodole message queue (Kafka / SQS / RabbitMQ) use korun jekhane worker ra nijer capacity onujayi pull kore.
- **Direct Client-Side Smart Drivers:** Database cluster (Cassandra, MongoDB, Redis Cluster) e separate LB na rekhe topology-aware client driver use kora hoy je sorasori right shard/leader e connect kore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Deep health checks causing total cluster collapse.**
  *Symptom:* Downstream database ba Redis 5 second slow howar sathe sathe puro API fleet 503 dite shuru korlo, Kubernetes shob pod restart dilo, ar 5 second er blip 25 minute outage e porinoto holo.
  *Root cause:* `/healthz` ba `/readyz` endpoint er bhitore `SELECT 1` DB query rakha hoyechilo. DB slow hole shob pod ekshathe health check fail kore, LB 100% backend eject kore dey.
  *Fix:* `/healthz` ar `/readyz` shobshomoy **shallow** rakhun (process alive, local config loaded, not draining). External dependency health alada observability metric e monitor korun, ar LB te `healthy_panic_threshold` (e.g. 50%) enable rakhun.

- **L4 Load Balancer breaking HTTP/2 and gRPC load distribution.**
  *Symptom:* Apni gRPC service 2 pod theke 20 pod e autoscale korlen, kintu CPU graph e dekhchen shudhu purono 2 ta pod 95% CPU te cholche ar notun 18 ta pod 0% idle!
  *Root cause:* gRPC long-lived persistent HTTP/2 TCP connection e hundreds of RPC multiplex kore ([gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf)). L4 LB (jemon AWS NLB ba default Kubernetes `ClusterIP` Service) shudhu **new TCP connection** balance kore, existing connection er request na.
  *Fix:* gRPC/HTTP/2 er jonno **L7 LB** (Envoy, AWS ALB with gRPC target) ba **client-side load balancing** (headless K8s Service + gRPC resolver / service mesh) use korun, ar gRPC server e `MaxConnectionAge` (e.g. 5m) set korun jate connection periodically reconnect hoy.

- **502 Bad Gateway bursts during zero-downtime rolling deploys.**
  *Symptom:* Protiti deploy e 3–8 second er jonno 0.5%–2% request `502 Bad Gateway` ba `ECONNRESET` return kore, jodio health check ar rolling update enabled.
  *Root cause:* Orchestrator (Kubernetes) pod terminate korar signal ar LB/EndpointSlice update korar signal **asynchronously** pathay. Pod `SIGTERM` peye 100ms e socket close kore dey, kintu LB er routing table update hote 2–4 second lage — oi gap e LB dead pod e traffic pathay.
  *Fix:* Pod e `preStop` lifecycle hook e `sleep 10` (ba 15s) add korun, `/readyz` immediately `503` korar por `SIGTERM` handle kore in-flight request drain korun (30–60s timeout), ar LB `deregistration_delay` match korun.

- **Upstream keepalive missing on L7 LB causing ephemeral port exhaustion.**
  *Symptom:* Traffic 4,000 RPS cross korlei Nginx/Envoy log e `99: Cannot assign requested address` ar `502` spike dekha jay, jodio LB CPU matro 30%.
  *Root cause:* L7 LB backend er sathe protiti request e notun TCP connection khule close korche. Protiti closed socket Linux kernel e 60 second `TIME_WAIT` state e thake ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)). ~28,000 ephemeral port 60s e 460 new conn/sec ei shesh hoye jay!
  *Fix:* Upstream connection pooling enable korun (Nginx e `keepalive 128` + `proxy_http_version 1.1` + `proxy_set_header Connection ""`), ar LB host e `net.ipv4.ip_local_port_range` widen korun.

- **Fast-failure black hole with Least Connections.**
  *Symptom:* Ekta backend pod e misconfigured secret er karone protiti request 2ms e HTTP `500` return korche, ar hothat dekha gelo puro production er 80% traffic oi ekta broken pod e chole geche!
  *Root cause:* Healthy pod gulo request process korte 80ms ney (active connections ~15), kintu broken pod 2ms e `500` diye connection free kore dey (active connections ~0). Least Connections algorithm broken pod ke "shobcheye free" bhebe beshi beshi traffic pathay.
  *Fix:* Shobshomoy **passive health check / outlier detection** (`consecutive_5xx: 5`, `max_fails=3`) enable rakhun jate fast-failing node millisecond e eject hoy.

- **Sticky sessions + corporate NAT causing single-node meltdown.**
  *Symptom:* Peak office hour e ekta specific backend node er memory 100% hoye crash kore, baki 9 ta node 20% load e thake.
  *Root cause:* IP Hash ba long-lived sticky session cookie use koray ekta corporate proxy / CGNAT IP er hazar hazar user (ba ekta heavy API client) same backend node e pin hoye geche.
  *Fix:* Application ke stateless kore session state Redis e move korun. Affinity laglei IP hash er bodole fine-grained `user_id` consistent hashing with bounded loads use korun.

### 1-Minute Cheat Sheet

- **L4 vs L7:** L4 (TCP/UDP) = ultra-fast (< 0.5ms), millions of PPS, protocol-agnostic, connection-level only. L7 (HTTP/gRPC) = content routing, TLS termination, HTTP/2 request multiplexing, rich observability, 0.5–3ms overhead.
- **HTTP/2 & gRPC rule:** Kokhono-i persistent HTTP/2 ba gRPC traffic L4 LB diye balance korben na — L7 proxy (Envoy/ALB) ba client-side LB use korun.
- **Default algorithm pick:** Mixed latency microservice e **Power of Two Random Choices (P2C) + EWMA** (ba `least_conn` + outlier detection) best; cache/shard affinity te **Consistent Hashing with Bounded Loads**.
- **Active + Passive health checks:** Active (`/readyz` every 5s) catches silent hangs & startup; Passive (outlier detection on consecutive `5xx`/timeouts) isolates fast-failing nodes in milliseconds.
- **Shallow health checks only:** `/healthz` ar `/readyz` e kokhono DB/Redis ping korben na, ar LB te `max_ejection_percent` + `healthy_panic_threshold` set rakhun.
- **Avoid sticky sessions:** Stateless backends + Redis session store always win on resilience and autoscaling.
- **Zero-downtime draining:** Deregister + fail `/readyz` → `preStop` sleep (10s) to beat LB propagation lag → `SIGTERM` → finish in-flight requests + send `GOAWAY` / `Connection: close` → exit cleanly.
- **Upstream keepalive is mandatory:** L7 LB theke backend e persistent connection pool na rakhle `TIME_WAIT` ephemeral port exhaustion hobe.
- **Global vs Local:** Anycast BGP gives single global IP + sub-second failover (no DNS TTL lag); GeoDNS is simpler/cheaper but bounded by ISP resolver caching.
- **No LB SPOF:** Edge e Active-Active **BGP + ECMP** (cloud NLB/Maglev) ba Active-Passive **VRRP/Keepalived** diye LB tier ke redundant rakhun.
