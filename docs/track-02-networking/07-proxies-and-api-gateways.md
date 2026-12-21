---
title: "Proxies & API Gateways"
description: "Forward vs reverse proxies, API gateway responsibilities, the BFF pattern, gateway vs load balancer vs service mesh, and Nginx, Kong, and Envoy configs."
---

# Proxies & API Gateways

> Microservices architecture e client ke 25 ta internal service er IP ar auth logic chinte dile pura system fragile hoye jay — ei module e shikhben kivabe forward proxy, reverse proxy, API gateway, ar BFF traffic ke secure, clean, ar scalable rakhe.

**Prerequisites:** [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [Load Balancing](/track-02-networking/06-load-balancing)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform monolith theke 12 ta microservice e split hoyeche: `auth-service`, `catalog-service`, `cart-service`, `order-service`, `payment-service`, `review-service`, `shipping-service`, ar `notification-service`. Ekhon mobile app er ekta single Product Detail screen render korte client ke 4 ta alada service call korte hocche — product info, pricing, inventory count, ar top 5 reviews.

Kono intermediary layer chhara ki ki problem shuru hoy?

- **Auth ar security duplication:** Protiti microservice e JWT signature verify, API key check, CORS header, ar rate limiting alada kore likhte hoy. Node.js, Go, ar Python service e 3 rokom auth library maintain kora mane security bug er khola dawat.
- **Chatty mobile networks:** Ekta 4G user er mobile theke 4 ta sequential ba parallel HTTPS call korte gele protiti alada host er jonno DNS lookup, TCP handshake, ar TLS handshake er overhead lage — p99 latency 250ms theke 1.4s e jump kore.
- **Internal topology leak:** Client jodi direct `order-service.internal:8084` ba public IP jane, tahole backend service rename, split, ba port change korlei purono Android/iOS app break kore.
- **Protocol mismatch:** Internal microservice gulo fast binary [gRPC](/track-03-api-design/03-grpc-and-protobuf) te kotha bolte chay, kintu browser ar third-party partner HTTP/JSON chara kichu bojhe na.
- **Cross-cutting chaos:** Request tracing ID inject kora, structured access log neya, ba ekta abusive client ke edge e block kora — egulo 12 ta service e alada kore enforce kora impossible.

Ekta real-world analogy bhabun: ekta boro corporate office building e visitor ra direct 14-tola r Finance room ba 9-tola r HR desk e dhuke jete pare na. Ground floor e thake **Reception Desk** (Reverse Proxy / API Gateway). Reception visitor er ID card verify kore (authentication), appointment ache kina dekhe (authorization), ekjon manush beshi jhamela korle bhitore dhukte dey na (rate limiting), ar thik kon floor e jete hobe sheta bole dey (routing). Bhitorer department gulo floor change korleo visitor er kache building er address same thake.

Onnodike, office er employee ra jokhon bahirer internet access kore, tokhon company ekta **Security Gatekeeper** (Forward Proxy) boshaite pare — jeta employee er identity bahirer website theke lukiye rakhe, malicious domain block kore, ar outbound audit log rakhe.

Real production systems e ei layer ta shob jaygay ache: Netflix er Zuul ar Spring Cloud Gateway, Stripe er edge Envoy gateway, Shopify er Nginx edge fleet, ar Kong/AWS API Gateway hazar hazar SaaS backend er shamne primary front door hisebe kaaj kore.

## 2. Architecture & Visual Diagram

Nicher prothom diagram ta dekhay **Forward Proxy** ar **Reverse Proxy / API Gateway** er moddhe mul parthokko kothay — ekta client er pokkhe kaaj kore, onno ta server fleet er pokkhe.

```mermaid
flowchart LR
  subgraph ClientSide["Client Network (Corporate / Private)"]
    C1["Employee Laptop"]
    C2["Internal Worker"]
    FP["Forward Proxy (Squid / Envoy Egress)"]
    C1 --> FP
    C2 --> FP
  end

  FP -->|"HTTPS CONNECT / Outbound Policy"| INET(("Public Internet"))

  subgraph ServerSide["Cloud VPC (Production Backend)"]
    NLB["L4 Load Balancer (NLB)"]
    GW["API Gateway (Kong / Envoy / Nginx)"]
    WEB_BFF["Web BFF"]
    MOB_BFF["Mobile BFF"]
    S1["Catalog Service"]
    S2["Order Service"]
    S3["Payment Service"]
    REDIS[("Redis Rate Limit Store")]

    NLB --> GW
    GW --> REDIS
    GW --> WEB_BFF
    GW --> MOB_BFF
    GW --> S2
    WEB_BFF --> S1
    WEB_BFF --> S2
    MOB_BFF --> S1
    MOB_BFF --> S3
  end

  INET -->|"North-South Traffic (TLS 1.3)"| NLB
```

**Diagram walkthrough:**

- **Forward Proxy** client network er edge e boshe. Bahirer internet shudhu Forward Proxy er IP dekhe, employee laptop ba internal worker er private IP na. Egress firewall, URL filtering, ar outbound compliance audit ekhane hoy.
- **L4 Load Balancer** public internet theke raw TCP/TLS connection niye multiple stateless **API Gateway** node e distribute kore ([Load Balancing](/track-02-networking/06-load-balancing)).
- **API Gateway** TLS terminate kore, JWT/API key verify kore, **Redis** er shathe distributed rate limit check kore, ar path/header onujayi request route kore.
- **Web BFF** ar **Mobile BFF** gateway er pichone boshe client-specific data aggregation kore — mobile ke compact payload dey, web ke rich desktop view dey.
- **Backend Microservices** (`Catalog`, `Order`, `Payment`) private subnet e thake; public internet theke eder direct access bondho.

## 3. Deep Dive & Working Mechanism

### 3.1 Forward Proxy vs Reverse Proxy

Onk developer proxy boltei shudhu Nginx reverse proxy bojen, kintu architecture e dui dhoroner proxy completely alada trust boundary te kaaj kore.

**Forward Proxy (Client-side intermediary):**
Client jane she ekta proxy er maddhome internet e jacche (explicit proxy) othoba network router silently traffic proxy te pathay (transparent proxy). Origin server kono bhabei original client er IP jane na — she shudhu proxy er IP dekhe.

HTTPS traffic forward proxy diye jawar shomoy ekta special mechanism chole, jar naam **HTTP `CONNECT` tunnel**:

1. Client forward proxy ke plain HTTP request pathay: `CONNECT api.stripe.com:443 HTTP/1.1`.
2. Proxy policy check kore (`api.stripe.com` allowed kina). Allowed hole proxy `api.stripe.com:443` er shathe TCP connection khole.
3. Proxy client ke `HTTP/1.1 200 Connection Established` ferot dey.
4. Erpor client ar `api.stripe.com` direct end-to-end TLS handshake kore. Proxy shudhu encrypted TCP byte forward kore — payload porte pare na (jodi na corporate TLS-intercepting proxy custom root CA install kore thake).

Modern backend engineering e forward proxy er boro use case holo **egress gateway** — jekhane apnar Kubernetes cluster er microservice gulo third-party payment provider ba webhook target call korar shomoy fixed static IP use kore ar SSRF (Server-Side Request Forgery) attack theke internal metadata IP (`169.254.169.254`) block kore.

**Reverse Proxy (Server-side intermediary):**
Client mone kore she direct origin server er shathe kotha bolche (`https://api.example.com`), kintu ashole request ta prothom e reverse proxy te pouchay. Client pichoner backend server er IP, port, ba count kichui jane na.

Reverse proxy er core mechanical kaj gulo:

- **TLS termination:** Edge e TLS 1.3 decrypt kore, jate backend server er CPU handshake crypto te noshto na hoy ([TLS & HTTPS](/track-02-networking/05-tls-and-https)).
- **Connection pooling & multiplexing:** Client er shathe HTTP/2 ba HTTP/3 bole, ar pichoner backend er shathe persistent HTTP/1.1 keep-alive connection pool maintain kore — protiti request e notun TCP handshake korte hoy na.
- **Static response caching & compression:** `Cache-Control` header dekhe hot response memory/disk theke serve kore ar `gzip` / `brotli` compress kore ([HTTP & Edge Caching](/track-07-caching/06-http-and-edge-caching)).
- **Origin hiding & slow-client buffering:** Mobile user slow 3G te 500 KB request body 4 second dhore upload korle reverse proxy puro body buffer kore, tarpor backend worker ke 2ms e local LAN diye dey — backend thread pool slow client er jonno block hoy na.

### 3.2 API Gateway Responsibilities (Under the Hood)

Ekta **API Gateway** holo ekta specialized L7 reverse proxy ja microservice-aware application logic enforce kore. Ekta single HTTP request gateway te dhukar por backend e pouchate normally ei 7 ta pipeline stage diye jay:

```mermaid
sequenceDiagram
  autonumber
  participant Client as Mobile Client
  participant GW as API Gateway
  participant Auth as JWKS Cache / IdP
  participant RL as Redis Rate Limiter
  participant Up as Order Service

  Client->>GW: POST /v2/orders with Bearer JWT
  GW->>GW: Terminate TLS and strip untrusted X-User headers
  GW->>Auth: Verify JWT signature via cached JWKS
  Auth-->>GW: Valid claims (sub, tenant_id, scope)
  GW->>RL: Atomic token bucket check for tenant_id
  RL-->>GW: Allowed (remaining 94 of 100)
  GW->>GW: Inject X-User-Id, X-Request-Id, rewrite path
  GW->>Up: POST /internal/orders (timeout 2000ms)
  Up-->>GW: 201 Created (order JSON)
  GW->>GW: Add rate-limit headers and log metrics
  GW-->>Client: 201 Created
```

Protiti responsibility gobhire dekha jak:

1. **Dynamic Request Routing:** Path prefix (`/v2/orders/*`), hostname (`partner.api.com`), HTTP method, header (`X-API-Version: 2`), ba query parameter dekhe backend cluster select kore. Canary deployment er shomoy 95% traffic `v1` ar 5% traffic `v2` te split kora ekhane config change diyei hoy ([API Contracts & Versioning](/track-03-api-design/07-api-contracts-versioning)).
2. **Authentication & Coarse-Grained Authorization:** Gateway edge e **JWT signature** local memory te cached JWKS (JSON Web Key Set) diye verify kore — protiti request e Identity Provider call korte hoy na, tai latency < 1ms thake ([JWTs & Session Management](/track-12-security/04-jwt-and-session-management)). Valid hole gateway incoming untrusted `X-User-Id` header age **strip** kore, tarpor verified token theke trusted `X-User-Id` ar `X-Tenant-Id` inject kore backend e pathay. Fine-grained resource authorization ("user A ki order #991 cancel korte parbe?") kintu backend service er nijer dayitto, gateway er na.
3. **Rate Limiting & Quotas:** Per-IP, per-API-key, ba per-tenant limit enforce kore (jemon Free tier 60 req/min, Pro tier 2,000 req/min). Multi-node gateway fleet e shared state er jonno Redis Lua script ba sliding window counter use hoy; algorithm detail er jonno [Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting) dekhun.
4. **Request / Response Transformation & Protocol Translation:** Legacy header rename kora, response theke internal debug header (`X-Powered-By`, stack trace) remove kora, ar external REST/JSON request ke internal gRPC/Protobuf call e transcode kora (Envoy gRPC-JSON transcoder).
5. **Request Aggregation (Composition):** Client er 1 ta request ke 3–4 ta parallel internal call e fan-out kore single merged JSON response banano. Tobe heavy aggregation edge gateway te na kore BFF layer e rakha beshi maintainable — karon gateway config bloated hoye jay.
6. **Resilience & Overload Protection:** Per-route upstream timeout (`2s`), bounded retry (shudhu idempotent `GET`/`PUT` e, [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)), circuit breaker (upstream 5xx rate 50% cross korle fail fast), ar load shedding ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).
7. **Centralized Observability:** Protiti request e unique `X-Request-Id` ar W3C `traceparent` header generate/propagate kore, ar route-level p50/p95/p99 latency, status code count, ar upstream error metric Prometheus e emit kore ([Distributed Tracing](/track-13-observability/04-distributed-tracing)).

**Latency budget reality check:** Ekta well-tuned Envoy ba Nginx gateway per-request **0.5ms–2ms** overhead jog kore (local JWKS verify shoho). Kintu gateway jodi synchronous external auth server call kore ar synchronous Redis round-trip kore, tahole oi overhead **15ms–40ms** e uthe jete pare. Tai gateway er hot path e external network hop shobshomoy minimize korte hoy.

### 3.3 Backend-for-Frontend (BFF) Pattern

Dhorun apnar e-commerce app er 3 dhoroner client ache:

- **Desktop Web App:** 1920px screen, fast Wi-Fi, 50 ta product row, rich filter facets, cookie-based session auth.
- **iOS / Android Mobile App:** Chhoto screen, unstable 4G/3G, battery sensitive — 1 ta request e shudhu title, thumbnail URL, price, ar rating (4 KB payload, desktop er 80 KB payload na).
- **Third-Party Partner API:** OAuth2 client credentials, strict webhook/versioning contract, bulk endpoints.

Jodi shob client er jonno **ekta single general-purpose API Gateway** e aggregation ar response shaping likhen, tahole oi gateway ta ekta **distributed monolith** e porinoto hoy: mobile team chhoto field change korte chaile web team er deploy block hoy, ar gateway team bottleneck hoye pore.

**Sam Newman er Backend-for-Frontend (BFF) pattern** er solution simple: **protiti distinct user experience er jonno ekta alada thin backend service banan**, jeta shei client team nije own ar deploy kore.

```mermaid
flowchart TB
  WEB["Web Browser"] --> GW["Edge API Gateway (TLS, WAF, Rate Limit, Auth)"]
  MOB["iOS / Android App"] --> GW
  PARTNER["3rd-Party Partner"] --> GW

  GW --> WBFF["Web BFF (Owned by Web Team)"]
  GW --> MBFF["Mobile BFF (Owned by Mobile Team)"]
  GW --> ORD["Order Service (Public Partner API)"]

  WBFF --> CAT["Catalog Service"]
  WBFF --> REV["Review Service"]
  WBFF --> INV["Inventory Service"]

  MBFF --> CAT
  MBFF --> INV
  MBFF --> REC["Recommendation Service"]
```

**BFF er 4 ta golden rule:**

1. **Edge Gateway + BFF complement each other:** Edge API Gateway cross-cutting infra concerns (TLS, DDoS/WAF, global rate limiting, token validation) handle kore. BFF shudhu client-specific composition, field trimming, ar partial-failure fallback handle kore.
2. **One BFF per experience, not per device OS:** iOS ar Android jodi same screen flow share kore, ekta `Mobile BFF` enough — duita alada BFF banale unnecessary duplication hobe.
3. **Zero core business logic in BFF:** Price calculation, discount eligibility, ba inventory deduction kokhono BFF e likhben na. Shob domain logic downstream microservice e thakbe; BFF shudhu orchestrate ar format kore.
4. **Graceful degradation on partial failure:** Product page load e `Catalog Service` 200ms e respond korlo, kintu `Recommendation Service` 500ms timeout dilo — Mobile BFF puro page fail na kore product detail dekhiye `recommendations: []` ferot dey.

Alternative hisebe onek team [GraphQL](/track-03-api-design/02-graphql) federation use kore client-driven field selection er jonno, jekhane client nije bole kon field dorkar. Tobe GraphQL query complexity attack ar caching complexity thake, tai REST BFF ekhono mobile/web teams er kache khub popular.

### 3.4 API Gateway vs Load Balancer vs Service Mesh

System design interview ar production architecture review te ei tintar boundary niye shobcheye beshi confusion hoy. Mul parthokko ta holo **traffic direction (North-South vs East-West)** ar **responsibility layer**:

- **Load Balancer (L4 / L7):** Traffic distribution er machine. Client theke asha connection ba HTTP request ke healthy backend instance gulor moddhe evenly bhag kore dey (Round Robin, Least Connections, Power of Two Choices), health check chalay, ar rolling deploy er shomoy connection drain kore. Load balancer jane na "user Free plan naki Enterprise plan" ba "JWT claim e kon tenant ache". Deep dive: [Load Balancing](/track-02-networking/06-load-balancing).
- **API Gateway (North-South Edge):** External client theke apnar system er bhitore dhukar **single policy enforcement point**. Ekhane product-level API management hoy: API key, OAuth2/JWT verification, per-plan rate limiting, API versioning, request transformation, ar developer portal/analytics.
- **Service Mesh (East-West Internal):** Apnar cluster er bhitore **service-to-service** communication manage kore (`order-service` -> `inventory-service` -> `payment-service`). Usually protiti application pod er pashe ekta lightweight **Envoy sidecar proxy** (ba ambient/eBPF data plane) chole. Control plane (Istio, Linkerd, Cilium) automatically zero-trust mTLS certificate rotate kore, per-service retry/timeout/circuit-breaker apply kore, ar East-West distributed tracing collect kore. Deep dive: [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh).

Modern production Kubernetes stack e ei tinta eke opor ke replace kore na — **layered defense** hisebe ekshathe chole:

`Client -> Cloud L4 Load Balancer (AWS NLB) -> Edge API Gateway (Kong / Envoy Gateway) -> [Service Mesh Sidecars: BFF -> Order -> Payment]`

Kintu jodi apnar shudhu 3–5 ta service thake, tahole Service Mesh er operational overhead (sidecar RAM/CPU, control plane upgrades) justify hoy na — shudhu L4 LB + API Gateway enough.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Nginx as a Production Reverse Proxy & Lightweight Gateway

Chhoto theke medium scale e Nginx khub fast, predictable, ar low-memory reverse proxy hisebe kaaj kore (~20–30 MB RAM e 10,000+ concurrent connection). Nicher config ta production essentials dekhay: upstream keep-alive connection pooling, per-IP rate limiting, slow-client timeouts, untrusted header stripping, ar TLS 1.3 termination.

```nginx
# /etc/nginx/conf.d/api-gateway.conf
# Production-grade Nginx reverse proxy with keepalive pooling, rate limiting, and header hygiene.

# Define a shared-memory rate limit zone: 10 MB holds ~160,000 IP states; limit 20 req/sec per IP.
limit_req_zone $binary_remote_addr zone=api_per_ip:10m rate=20r/s;
limit_req_status 429;

# Upstream pool with persistent keepalive connections to avoid TCP handshake per request.
upstream order_backend {
    least_conn;
    server 10.0.12.10:8080 max_fails=3 fail_timeout=15s;
    server 10.0.12.11:8080 max_fails=3 fail_timeout=15s;
    keepalive 64;
    keepalive_timeout 60s;
}

server {
    listen 443 ssl;
    http2 on;
    server_name api.example.com;

    # TLS 1.3 and strong TLS 1.2 ciphers only.
    ssl_certificate     /etc/tls/api.example.com.crt;
    ssl_certificate_key /etc/tls/api.example.com.key;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 10m;

    # Protect backend workers from slowloris and oversized payloads.
    client_max_body_size    2m;
    client_body_timeout     10s;
    client_header_timeout   5s;
    send_timeout            15s;

    # Hide Nginx version from responses.
    server_tokens off;

    location /v1/orders {
        # Allow short bursts of 40 requests without artificial delay; reject above burst with 429.
        limit_req zone=api_per_ip burst=40 nodelay;

        # HTTP/1.1 + empty Connection header are mandatory for upstream keepalive to work.
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        # Propagate real client metadata and unique request correlation ID.
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-Id      $request_id;

        # Security hygiene: strip client-spoofed internal identity headers before forwarding.
        proxy_set_header X-User-Id   "";
        proxy_set_header X-Tenant-Id "";

        # Strict upstream timeouts prevent worker exhaustion when backend stalls.
        proxy_connect_timeout 2s;
        proxy_send_timeout    5s;
        proxy_read_timeout    5s;

        # Retry only on connection/timeout errors for idempotent requests, never blindly on 500.
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;

        # Strip /v1 prefix and route to internal service path.
        rewrite ^/v1/orders(.*)$ /internal/orders$1 break;
        proxy_pass http://order_backend;
    }
}
```

Ekhane duti subtle production detail kheyal korun: prothomoto, `proxy_http_version 1.1` ar `proxy_set_header Connection ""` na dile Nginx default HTTP/1.0 diye protiti backend call e connection close kore dey — fole upstream `keepalive 64` completely useless hoye jay ar ephemeral port exhaust hoy. Ditiyoto, `proxy_set_header X-User-Id ""` client er spoof kora header muche dey, jate attacker nijeke admin claim korte na pare.

### 4.2 Kong Gateway Declarative Config (DB-less Mode)

Production e Kong er **DB-less (declarative YAML)** mode khub popular, karon PostgreSQL control database down holeo gateway traffic serve korte thake ar pura config GitOps diye version-control kora jay. Nicher `kong.yaml` e JWT verification, Redis-backed rate limiting, header transformation, ar correlation ID plugin configure kora hoyeche.

```yaml
# kong.yaml — Declarative DB-less Kong 3.x configuration
# Validate with: kong config parse kong.yaml
_format_version: "3.0"
_transform: true

upstreams:
  - name: order-service-upstream
    algorithm: least-connections
    healthchecks:
      active:
        http_path: /healthz
        healthy:
          interval: 5
          successes: 2
        unhealthy:
          interval: 5
          http_failures: 3
          timeouts: 3
      passive:
        unhealthy:
          http_statuses: [502, 503, 504]
          http_failures: 5
    targets:
      - target: order-service-1.internal:8080
        weight: 100
      - target: order-service-2.internal:8080
        weight: 100

services:
  - name: order-service
    host: order-service-upstream
    protocol: http
    path: /internal/orders
    connect_timeout: 2000
    read_timeout: 5000
    write_timeout: 5000
    retries: 1
    routes:
      - name: orders-v2-route
        paths:
          - /v2/orders
        methods: ["GET", "POST"]
        strip_path: true
    plugins:
      # 1. Verify RS256 JWT at the edge before traffic reaches the backend.
      - name: jwt
        config:
          claims_to_verify:
            - exp
          header_names:
            - Authorization
          run_on_preflight: false

      # 2. Enforce shared rate limit across all Kong replicas using Redis.
      - name: rate-limiting
        config:
          minute: 120
          hour: 5000
          policy: redis
          redis_host: redis-ratelimit.internal
          redis_port: 6379
          redis_timeout: 200 # fail-fast if Redis stalls
          fault_tolerant: true # allow traffic instead of full outage if Redis is down
          limit_by: consumer

      # 3. Strip spoofable client headers and remove noisy upstream headers.
      - name: request-transformer
        config:
          remove:
            headers:
              - X-Internal-Admin
              - X-Debug-Bypass

      # 4. Inject a traceable correlation ID for end-to-end distributed tracing.
      - name: correlation-id
        config:
          header_name: X-Request-Id
          generator: uuid#counter
          echo_downstream: true
```

Lekkho korun `rate-limiting` plugin e `redis_timeout: 200` ar `fault_tolerant: true` deya hoyeche. Redis jodi hothat slow ba down hoy, tahole gateway 5 second hang kore pura API outage banabe na — 200ms pore fail-open kore legit traffic pass korbe (critical payment/login endpoint e apni `fault_tolerant: false` diye fail-closed choose korte paren).

### 4.3 Envoy Proxy as Edge API Gateway (Routing, Canary Split & Circuit Breaking)

Envoy modern cloud-native stack er de-facto data plane — Kubernetes Gateway API, Istio, AWS App Mesh, ar Stripe/Lyft er edge gateway shob Envoy er upor toiri. Nicher config ta canary traffic splitting (90/10), HTTP/2 upstream pooling, ar circuit breaker limits dekhay.

```yaml
# envoy.yaml — Edge Envoy 1.31 config with canary routing and upstream circuit breaking
static_resources:
  listeners:
    - name: public_https_listener
      address:
        socket_address:
          address: 0.0.0.0
          port_value: 8443
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: ingress_http
                generate_request_id: true
                use_remote_address: true
                stream_idle_timeout: 30s
                route_config:
                  name: api_routes
                  virtual_hosts:
                    - name: api_vhost
                      domains: ["api.example.com"]
                      routes:
                        - match:
                            prefix: "/v2/catalog"
                          route:
                            # Canary rollout: 90% stable, 10% canary release
                            weighted_clusters:
                              clusters:
                                - name: catalog_v1
                                  weight: 90
                                - name: catalog_v2_canary
                                  weight: 10
                            timeout: 2.5s
                            retry_policy:
                              retry_on: "connect-failure,reset,refused-stream"
                              num_retries: 2
                              per_try_timeout: 800ms
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router

  clusters:
    - name: catalog_v1
      type: STRICT_DNS
      connect_timeout: 1.5s
      lb_policy: LEAST_REQUEST
      circuit_breakers:
        thresholds:
          - priority: DEFAULT
            max_connections: 1024
            max_pending_requests: 512
            max_requests: 2048
            max_retries: 100 # cap retry amplification during outages
      load_assignment:
        cluster_name: catalog_v1
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address:
                      address: catalog-v1.internal
                      port_value: 8080

    - name: catalog_v2_canary
      type: STRICT_DNS
      connect_timeout: 1.5s
      lb_policy: LEAST_REQUEST
      load_assignment:
        cluster_name: catalog_v2_canary
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address:
                      address: catalog-v2.internal
                      port_value: 8080
```

Envoy er ekta darun feature holo `max_retries: 100` circuit breaker budget — upstream degrade hole retry storm puro cluster ke dhongsho korar agei Envoy extra retry block kore dey.

### 4.4 Mobile BFF Aggregator in TypeScript (Parallel Fan-Out with Graceful Degradation)

Nicher TypeScript example ta dekhay kivabe ekta **Mobile BFF** ekta single client call (`GET /mobile/products/:id`) receive kore 3 ta internal service parallel e call kore, strict per-dependency timeout enforce kore, ar optional dependency (`reviews`, `recommendations`) fail korleo core product data ferot dey.

```ts
// mobile-bff-product.ts — Mobile BFF aggregator with parallel fan-out and partial fallback.
// Node.js 20+ (uses built-in fetch and AbortSignal.timeout).

interface ProductCore {
  id: string;
  name: string;
  priceCents: number;
  thumbnailUrl: string;
  inStock: boolean;
}

interface ReviewSummary {
  averageRating: number;
  reviewCount: number;
}

interface MobileProductResponse {
  product: ProductCore;
  reviews: ReviewSummary | null; // null signals degraded non-critical widget
  recommendedIds: readonly string[];
  degradedWidgets: readonly string[];
}

const CRITICAL_TIMEOUT_MS = 1_200;
const OPTIONAL_TIMEOUT_MS = 450;

async function fetchJson<T>(
  url: string,
  timeoutMs: number,
  requestId: string,
): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'X-Request-Id': requestId, // propagate trace ID from API Gateway
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Upstream ${url} failed with HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function getMobileProductScreen(
  productId: string,
  requestId: string,
): Promise<MobileProductResponse> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(productId)) {
    throw new Error(`Invalid productId: ${productId}`);
  }

  // Fan out all three upstream calls concurrently so total latency = max(calls), not sum(calls).
  const [productResult, reviewResult, recResult] = await Promise.allSettled([
    fetchJson<ProductCore>(
      `http://catalog.internal:8080/products/${productId}`,
      CRITICAL_TIMEOUT_MS,
      requestId,
    ),
    fetchJson<ReviewSummary>(
      `http://reviews.internal:8080/products/${productId}/summary`,
      OPTIONAL_TIMEOUT_MS,
      requestId,
    ),
    fetchJson<{ ids: string[] }>(
      `http://recs.internal:8080/mobile-similar/${productId}?limit=4`,
      OPTIONAL_TIMEOUT_MS,
      requestId,
    ),
  ]);

  // Core product is mandatory; fail fast if catalog service is unavailable.
  if (productResult.status === 'rejected') {
    throw new Error(
      `Catalog dependency failed for requestId=${requestId}: ${String(productResult.reason)}`,
    );
  }

  const degradedWidgets: string[] = [];
  let reviews: ReviewSummary | null = null;
  if (reviewResult.status === 'fulfilled') {
    reviews = reviewResult.value;
  } else {
    degradedWidgets.push('reviews');
  }

  let recommendedIds: readonly string[] = [];
  if (recResult.status === 'fulfilled') {
    recommendedIds = recResult.value.ids;
  } else {
    degradedWidgets.push('recommendations');
  }

  return {
    product: productResult.value,
    reviews,
    recommendedIds,
    degradedWidgets,
  };
}
```

Ekhane `Promise.allSettled` ar differentiated timeout (`1200ms` critical vs `450ms` optional) khub important: `recs.internal` jodi 3 second hang kore, taholeo mobile user 450ms er beshi wait korbe na ar product kinte parbe — checkout conversion drop korbe na.

## 5. System Designer's Trade-offs

Proxy ar gateway ecosystem e tool selection purapuri apnar scale, traffic pattern, ar team maturity er upor nirbhor kore.

| Dimension | L4/L7 Load Balancer (NLB / ALB / HAProxy) | Nginx Reverse Proxy | Dedicated API Gateway (Kong / Envoy / AWS APIGW) | Backend-for-Frontend (BFF) | Service Mesh (Istio / Linkerd) |
|---|---|---|---|---|---|
| Primary traffic | North-South / internal LB | North-South edge | North-South API edge | Client-to-microservices | East-West service-to-service |
| Core job | Fast traffic distribution, health checks | TLS, static cache, simple routing, buffering | Auth, rate limit, quotas, API versioning, plugins | Client-specific aggregation & payload shaping | Zero-trust mTLS, internal retries, observability |
| Added latency (p99) | 0.2ms–1ms | 0.5ms–2ms | 1ms–5ms (more with external auth/Redis) | 5ms–30ms (fan-out + JSON transform) | 1ms–4ms per hop (sidecar) |
| Business/UI awareness | None | Minimal | Route & tenant level | High (view-model shaped per client) | None (service identity level) |
| Operational complexity | Low (often cloud-managed) | Low to Medium | Medium | Medium (one deployable per client type) | High (control plane + sidecar fleet) |
| Best fit | Fronting stateless fleets & gateways | Monolith / small microservice fleet | Multi-team APIs, public/partner APIs | Divergent Web, Mobile, TV clients | 20+ microservices needing strict mTLS & policies |

### When to use an API Gateway and BFF

- **API Gateway use korun jokhon:** 5+ microservices thake, public ba partner API expose korchen, multi-tenant rate limiting ar centralized JWT/API-key auth dorkar, ba protocol translation (REST -> gRPC) lagche.
- **BFF use korun jokhon:** Mobile, Web, ar TV client er payload size, latency budget, ar auth mechanism completely alada, ar client team gulo independently iterate korte chay.
- **Forward Proxy use korun jokhon:** Regulated enterprise egress traffic control, fixed outbound IP whitelist (partner bank API), ba SSRF protection dorkar.

### When NOT to use them

- **Single modular monolith + single web client:** Ekta simple Nginx reverse proxy ba cloud ALB enough. Dedicated Kong cluster + 2 ta BFF add korle shudhu latency, YAML complexity, ar failure point barben ([Monoliths vs Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices)).
- **High-throughput internal batch/streaming data:** 10 GB video upload ba Kafka event stream API Gateway er JSON middleware diye pathaben na — direct pre-signed Object Storage URL ba internal L4 path use korun.
- **Service-to-service (East-West) calls:** Internal `order-service` ke `inventory-service` call korar jonno public API Gateway ghure hairpin traffic pathaben na; direct internal service discovery ba service mesh use korun.

### Pros

- **Single policy enforcement point:** Auth, rate limit, TLS, CORS, ar audit logging ek jaygay audit ar update kora jay.
- **Backend decoupling:** Internal service split, rename, ba migration (Strangler Fig pattern) client ke na bhenge kora jay.
- **Better mobile UX:** BFF chatty multi-hop request ke ekta compact round-trip e niye ashe.

### Cons

- **Extra network hop & blast radius:** Gateway down mane puro company r API down — tai multi-AZ redundancy ar strict config validation mandatory.
- **Risk of "smart gateway" bloat:** Gateway plugin e business logic dhukale debug ar test kora nightmare hoye jay.
- **Deployment coupling:** Shared gateway config e ekta team er bad regex route shob team er latency spike korate pare.

### Alternatives

- **Cloud-Managed Gateways (AWS API Gateway, CloudFront + Lambda@Edge, Cloudflare Workers):** Zero server patching, built-in DDoS mitigation, pay-per-request — tobe high QPS (50k+ RPS) e self-hosted Envoy/Kong er cheye 3x–10x beshi expensive hote pare ar customization limited ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)).
- **GraphQL Federation (Apollo Router):** Multiple BFF maintain korar bodole unified supergraph schema dey, jekhane client exact field query kore — kintu caching ar query-depth limiting alada complexity ane.
- **Kubernetes Gateway API (Envoy Gateway / Cilium):** Separate Kong stack na chalaiye native Kubernetes CRD diye declarative North-South routing manage kora.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Header spoofing (trusting client-supplied identity headers).**
  *Symptom:* Ekjon unauthenticated ba low-privilege user `X-User-Id: admin-1` header pathiye onno user er data read/delete korte parche.
  *Root cause:* Backend service `X-User-Id` header ke blindly trust kore, kintu gateway incoming request theke oi header age strip kore nai (ba ekta unprotected route bypass hoye gese).
  *Fix:* Gateway te **shob** internal identity header (`X-User-Id`, `X-Tenant-Id`, `X-Roles`) unconditionally strip kore shudhu verified token theke overwrite korun; private subnet firewall/mTLS diye ensure korun kono client gateway bypass kore backend e dhukte na pare.

- **Gateway as a Distributed Monolith (business logic inside Lua/JS gateway plugins).**
  *Symptom:* Gateway CPU 85% e thake, p99 latency 400ms, ar billing team er minor feature change korte pura API Gateway redeploy korte hoy.
  *Root cause:* Pricing rules, complex DB lookups, ar multi-step workflows gateway plugin e lekha hoyeche.
  *Fix:* Gateway ke strictly **dumb on domain logic, smart on traffic policy** rakhun. Client-specific orchestration BFF e ar business rules microservice e shift korun.

- **Missing upstream keep-alive causing ephemeral port exhaustion.**
  *Symptom:* Traffic 3,000 RPS cross korlei gateway log e `cannot assign requested address` ar 502 Bad Gateway spike kore, jodio CPU matro 20%.
  *Root cause:* Reverse proxy upstream er shathe protiti request e notun TCP connection khulche ar close korche; ~28,000 ephemeral port 60 second `TIME_WAIT` e atke jacche.
  *Fix:* Nginx e `proxy_http_version 1.1`, `proxy_set_header Connection ""`, ar `keepalive 64+` enable korun (Envoy te default HTTP/1.1 & HTTP/2 connection pooling active thake).

- **Synchronous rate-limit / auth dependency taking down the entire edge.**
  *Symptom:* Redis rate-limit cluster 2 second slow howay shob API endpoint 504 Gateway Timeout dicche, jodio backend microservices 100% healthy.
  *Root cause:* Gateway er hot path e Redis ba external auth introspection call e 30s default timeout chilo ar fail-open fallback chilo na.
  *Fix:* Local in-memory JWKS verification use korun, Redis call e aggressive timeout (100ms–200ms) set korun, ar endpoint criticality onujayi explicit fail-open (catalog/read) vs fail-closed (login/payment) policy define korun.

- **Retry storms & mismatched timeout cascades.**
  *Symptom:* Ekta downstream service 15% slow hole puro platform cascade kore completely down hoye jay.
  *Root cause:* Client timeout 5s (3 retries), Gateway timeout 10s (3 retries), BFF timeout 15s (3 retries) — ekta failed request 27x amplification toiri kore ar gateway client timeout hoye jawar poreo dead request hold kore rakhe.
  *Fix:* Outer-to-inner shrinking timeout budget follow korun (`Client 4s > Gateway 3s > BFF 2s > Service 1s`), non-idempotent `POST` e blind retry bondho korun, ar Envoy `max_retries` circuit breaker budget boshan ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

- **Single-point-of-failure gateway or bad config rollout.**
  *Symptom:* Ekta broken regex route deploy korar 10 second er moddhe 100% production API 500 error dicche.
  *Root cause:* Config syntax/lint test ar canary gateway node chara shob gateway pod e ekshathe live reload push kora hoyeche.
  *Fix:* CI te `nginx -t` / `kong config parse` / Envoy config validation run korun, DB-less declarative GitOps use korun, ar gateway fleet multiple AZ te canary rollout korun.

### 1-Minute Cheat Sheet

- **Forward proxy** client er pokkhe kaaj kore (hides client IP, egress filtering, HTTPS `CONNECT` tunnel); **reverse proxy** server er pokkhe kaaj kore (hides backend IPs, TLS termination, caching, buffering).
- **API Gateway** = L7 microservice-aware reverse proxy: routing, JWT/API-key auth, rate limiting, header/protocol transformation, observability, ar circuit breaking handle kore.
- **Hot-path latency rule:** Edge e JWT local cached JWKS diye verify korun (< 1ms); protiti request e remote auth server call korben na.
- **Header hygiene:** Gateway te incoming client `X-User-Id` / `X-Tenant-Id` shobshomoy strip korun, tarpor verified token theke re-inject korun.
- **BFF (Backend-for-Frontend):** Web, Mobile, ar TV client er payload/auth alada hole protiti client experience er jonno alada thin BFF banan — core business logic BFF e rakhben na.
- **North-South vs East-West:** **Load Balancer** traffic distribute kore, **API Gateway** external North-South API policy enforce kore, **Service Mesh** internal East-West mTLS ar resilience manage kore.
- **Nginx keep-alive trap:** `upstream` e `keepalive` dileo `proxy_http_version 1.1` ar `proxy_set_header Connection ""` na dile TCP connection reuse hoy na.
- **Kong DB-less vs DB mode:** Production high availability r jonno DB-less declarative YAML + GitOps prefer korun jate control DB outage data plane ke na fele.
- **Graceful degradation in BFF:** `Promise.allSettled` + tight per-dependency timeout diye non-critical widget (reviews/recs) fail korleo core response serve korun.
- **Timeout budget:** Shobshomoy outer layer er cheye inner layer er timeout chhoto rakhun, ar retry budget cap korun jate retry storm na hoy.
