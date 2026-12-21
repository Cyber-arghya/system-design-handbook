---
title: "Service Discovery & Service Mesh"
description: "How microservices find each other dynamically via registries and secure, route, and observe east-west traffic with sidecar and ambient service meshes."
---

# Service Discovery & Service Mesh

> Microservices world e container IP protidin change hoy, ar service-to-service network call unreliable. Ei module e apni shikhben kivabe dynamic service discovery kaj kore, kobe sidecar ba ambient service mesh dorkar hoy, ar kobe mesh add kora pura overkill.

**Prerequisites:** [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) · [TLS and HTTPS](/track-02-networking/05-tls-and-https) · [Load Balancing](/track-02-networking/06-load-balancing) · [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)

## 1. Core Intuition & Problem Statement

Monolith theke [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) architecture e gele in-process function call hoye jay network call. Akhon dhorun apnar `order-service` ke `payment-service` call korte hobe. Purano VM era te `payment-service` chilo fixed IP `10.0.1.24:8080` te, config file e hardcode kore dilei cholto.

Kintu modern cloud ar Kubernetes environment e IP address ephemeral. Auto-scaling trigger hole 3 ta pod theke 15 ta pod hoy, deploy korle purano pod terminate hoye notun IP niye pod uthe, ar node crash korle scheduler pod ke onno machine e move kore. Hardcoded IP dilei protita deployment e `ECONNREFUSED` error ashbe. Ei prothom problem tar solution holo **Service Discovery** — ekta live phonebook jekhane service gulo nijer address register kore ar caller ra healthy instance er current IP:Port khuje pay.

Bhalo analogy holo ride-sharing app er driver dispatch. Apni driver er personal bashar address mukhosto rakhen na; app (service registry) live GPS ar availability check kore apnake closest active driver er sathe connect kore dey. Driver offline gele dispatch list theke instant remove hoye jay.

Kintu service khuje pawa sudhu prothom step. Jokhon apnar system e 40 ta microservice (Go, Node.js, Python, Java mix) ek-onno ke call kore — jake **east-west traffic** bole — tokhon aro boro kichu operational problem matha chara diye uthe:

- **Zero-trust security (mTLS):** Internal network e plain HTTP rakhle ekta compromised pod puro cluster sniff korte parbe. Kintu 40 ta alada service e TLS certificate issue, rotate, ar verify kora manual bhabe nightmare.
- **L7 traffic control:** Canary deployment e 5% traffic `v2` te pathano, specific header match kore staging e route kora, ba smart [Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries) ar circuit breaking implement kora.
- **Consistent observability:** Protita language SDK te alada kore Prometheus metrics, golden signals, ar [Distributed Tracing](/track-13-observability/04-distributed-tracing) context propagation maintain korte gele team velocity 30–40% pore jay.

Ei cross-cutting networking logic gulo application code theke ber kore infrastructure layer e niye jawar pattern holo **Service Mesh**. Application sudhu `http://payment-service/charge` call kore; mesh er proxy transparently mTLS encrypt kore, L7 load balance kore, retry kore, ar telemetry emit kore.

Real production e Netflix (Eureka + Zuul), Uber, Airbnb, ar Stripe er moto scale-heavy company ra ei duo (Service Discovery + Service Mesh) er opor depend kore — tobe chhoto 5-service team er jonno full service mesh ulto latency ar operational headache baraye dey.

## 2. Architecture & Visual Diagram

Service mesh architecture duto distinct plane e bhag kora thake: **Control Plane** (brain — config, identity CA, routing policy distribute kore, live traffic touch kore na) ar **Data Plane** (muscle — actual network packet intercept, encrypt, route, ar measure kore). Niche traditional **Sidecar Mesh** (Istio / Linkerd) er request flow dekhano holo.

```mermaid
flowchart LR
    subgraph CP["Control Plane (istiod / Linkerd)"]
        REG["Service Registry (K8s API / Consul)"]
        CA["Certificate Authority (SPIFFE mTLS)"]
        XDS["Config Push (xDS API)"]
    end

    subgraph PodA["Order Service Pod"]
        AppA["Order App Container"]
        ProxyA["Sidecar Proxy (Envoy)"]
        AppA -->|"1. Plaintext localhost"| ProxyA
    end

    subgraph PodB["Payment Service Pod"]
        ProxyB["Sidecar Proxy (Envoy)"]
        AppB["Payment App Container"]
        ProxyB -->|"3. Plaintext localhost"| AppB
    end

    REG --> XDS
    CA -->|"Short-lived X.509 Certs"| ProxyA
    CA -->|"Short-lived X.509 Certs"| ProxyB
    XDS -->|"Routes, Endpoints, Retries"| ProxyA
    XDS -->|"AuthZ Policies"| ProxyB

    ProxyA -->|"2. mTLS L7 Traffic (HTTP/2 / gRPC)"| ProxyB
```

Diagram tar flow ta bujhe nin:

1. **Discovery & Config Sync:** Control plane (`istiod` ba Linkerd control plane) Kubernetes API server ba Consul registry watch kore healthy pod endpoint list collect kore, ar gRPC stream (**xDS API**) diye sob sidecar proxy te real-time push kore.
2. **Identity Issuance:** Control plane er built-in CA protita workload ke SPIFFE identity-based short-lived X.509 certificate (typically 24-hour TTL) dey.
3. **Transparent Interception:** `Order App` jokhon `http://payment-service:8080/charge` call kore, pod er network namespace e thaka `iptables` (ba eBPF) rule outbound packet ke silently local `Envoy Sidecar` er port e redirect kore.
4. **Secure East-West Hop:** `ProxyA` nijer local xDS endpoint table theke healthy `Payment` pod select kore, mutual TLS handshake kore, L7 policy (retry, timeout, canary split) apply kore, ar `ProxyB` te pathay. `ProxyB` certificate verify kore authorization policy check kore, tarpor loopback diye `Payment App` e deliver kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Client-Side vs Server-Side Service Discovery

Service discovery dui bhabe kaj korte pare — caller nije registry query korbe, naki ekta intermediate router/load balancer sei kaj korbe.

**Client-Side Discovery:**
Caller service er bhitorei ekta discovery library ba local agent thake. Caller direct **Service Registry** (jemon Consul ba Netflix Eureka) ke query kore healthy instance list ane, local memory te cache kore, ar nijei load balancing algorithm (Round-Robin, Least-Request, EWMA) chaliye ekta target IP pick kore.

- **Step 1:** Target service startup e registry te `POST /register` (IP, port, metadata, health check URL) kore.
- **Step 2:** Registry periodically health check kore (active HTTP/TCP probe ba passive TTL heartbeat) ar failed instance deregister kore.
- **Step 3:** Caller registry theke live endpoint list watch kore (long polling ba streaming) ar direct target pod IP te TCP connection khole.
- **Benefit:** Extra network hop nai — latency 0.5–1ms kom thake, ar client smart L7 load balancing korte pare.
- **Drawback:** Protita language (Go, Node, Python, Java) er jonno discovery + load-balancing logic maintain korte hoy (jodi na sidecar use koren).

**Server-Side Discovery:**
Caller registry ke chine na. Caller sudhu ekta stable virtual IP (VIP) ba DNS name (jemon `payment-service.default.svc.cluster.local`) te request pathay. Majhkhane thaka **Router / Load Balancer** (jemon Kubernetes `kube-proxy`, AWS ALB/NLB, ba Envoy ingress) registry query kore healthy backend e packet forward kore.

- **Benefit:** Application code 100% discovery-agnostic — je kono language theke plain HTTP/gRPC client diyei call kora jay.
- **Drawback:** Load balancer infrastructure operate korte hoy, ar L4 server-side discovery (jemon default `kube-proxy`) long-lived HTTP/2 ba [gRPC & Protocol Buffers](/track-03-api-design/03-grpc-and-protobuf) connection e uneven load distribution toiri kore.

### 3.2 Service Registries Under the Hood: Consul vs Kubernetes DNS

Service registry ekta high-availability distributed metadata store. Ekhane CAP theorem er tradeoff directly dekha jay: network partition hole registry ki stale data serve korbe (AP) naki write block korbe (CP)?

**HashiCorp Consul (CP Registry + Gossip Health):**
Consul duto protocol combine kore:
1. **Raft Consensus (Servers):** 3 ba 5 ta Consul server node [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos) chaliye strongly consistent service catalog ar KV store maintain kore.
2. **SWIM Gossip Protocol (Agents):** Protita worker node e thaka lightweight Consul client agent [Quorums, Gossip & Failure Detection](/track-09-distributed-systems/09-quorums-gossip-failure-detection) chaliye sub-second theke 2–3 second er moddhe node crash detect kore, server quorum e flood na korei.
3. **Interface:** Consul DNS interface (`payment.service.consul`, A + SRV records) ar HTTP Blocking Query API (`?index=42&wait=5m`) dutoi dey. Blocking query diye client change howar sathe sathei push-style update pay without polling storm.
4. **Strength:** Multi-cloud, hybrid VM + Kubernetes, ar bare-metal environment e Consul shine kore.

**Kubernetes DNS (CoreDNS) + EndpointSlices + kube-proxy:**
Kubernetes er bhitore alada external registry lagena — `etcd` backed API server nijei registry.
1. Jokhon `Deployment` er pod Ready probe pass kore, EndpointSlice controller tar Pod IP ke `EndpointSlice` object e add kore (per slice max 100 endpoints, large scale e API payload chhoto rakhar jonno).
2. **CoreDNS** cluster er bhitore `service.namespace.svc.cluster.local` query pele `ClusterIP` (virtual IP) return kore (default cache TTL 5–30s). Headless service (`clusterIP: None`) hole CoreDNS directly sob healthy Pod IP return kore (client-side discovery er moto).
3. **kube-proxy** (IPVS, nftables, ba Cilium eBPF kube-proxy replacement) protita node e kernel-level NAT rule program kore jate `ClusterIP:80` e jawa packet random/round-robin bhabe ekta healthy backend `PodIP:8080` te DNAT hoy.
4. **Limitation:** `kube-proxy` purely **L4 (TCP/UDP)** level e kaj kore. Ekbar TCP connection establish hoye gele oi connection er sob HTTP/2 ba gRPC stream ekta single backend pod ei jete thake — auto-scale kore 10 ta notun pod anleo purano connection gulo rebalance hoy na.

### 3.3 Sidecar Proxy Mechanics (Envoy & Linkerd2-proxy)

Sidecar pattern ei L4 limitation ar polyglot library pain dutoi solve kore. Pod create howar somoy Kubernetes **Mutating Admission Webhook** automatically pod spec e duto extra container inject kore:

1. **Init container (`istio-init` ba `linkerd-init`):** Pod start howar age `NET_ADMIN` capability niye pod network namespace e `iptables` NAT rule bosay (ba CNI plugin use kore privileged init container avoid kore). Rule bola thake: inbound port `15006` e, outbound port `15001` e redirect koro (sidecar nijer UID `1337` bade, jate infinite loop na hoy).
2. **Sidecar proxy container (`envoy` ba `linkerd2-proxy`):** Application er pashapashi run hoy, loopback interface share kore.

**Resource footprint & latency numbers (2025 production benchmarks):**
- **Envoy (Istio sidecar):** Written in C++. Memory typically **50–120 MB RAM** per pod (cluster size ar xDS config scope onujayi aro barte pare), CPU **10–50m** idle, added p99 latency **1.5–4 ms** per hop (client proxy + server proxy milie).
- **Linkerd2-proxy:** Written in Rust, ultra-specialized for mesh data plane. Memory typically **15–40 MB RAM** per pod, added p99 latency **0.8–2 ms** per hop, ar minimal config complexity.

```mermaid
sequenceDiagram
    participant AppA as Order App
    participant SidecarA as Envoy Sidecar (Order)
    participant SidecarB as Envoy Sidecar (Payment)
    participant AppB as Payment App

    AppA->>SidecarA: HTTP/1.1 POST /charge (intercepted via iptables)
    Note over SidecarA: Lookup xDS endpoints, pick healthy pod via EWMA
    SidecarA->>SidecarB: mTLS Handshake + HTTP/2 Stream (SPIFFE ID verified)
    SidecarB->>AppB: Localhost POST /charge
    AppB-->>SidecarB: 503 Service Unavailable
    Note over SidecarA: Retry policy triggers (max 2 retries, 200ms perTryTimeout)
    SidecarA->>SidecarB: Retry 1 to different healthy Payment pod
    SidecarB->>AppB: Localhost POST /charge
    AppB-->>SidecarB: 200 OK
    SidecarB-->>SidecarA: 200 OK (mTLS)
    SidecarA-->>AppA: 200 OK + traceparent header propagated
```

### 3.4 Istio & Linkerd Core Features in Depth

Service mesh sudhu packet forward kore na — production reliability ar zero-trust er 4 ta pillar handle kore:

1. **Automatic mTLS & Workload Identity (SPIFFE):**
   Standard [TLS and HTTPS](/track-02-networking/05-tls-and-https) e sudhu server nijer identity prove kore. **Mutual TLS (mTLS)** e client ar server dujonei certificate present kore. Istio ar Linkerd protita Kubernetes ServiceAccount ke cryptographic **SPIFFE ID** (`spiffe://cluster.local/ns/payments/sa/payment-svc`) encode kora short-lived cert dey ar automatically rotate kore (typically every 12–24 hours) without pod restart. Er opor L7 `AuthorizationPolicy` boshano jay: jemon *"sudhu `order-service` `POST /charge` call korte parbe, `analytics-service` noy."*

2. **L7 Load Balancing, Retries & Circuit Breaking:**
   Sidecar proxy HTTP/2 ar gRPC frame bujhte pare, tai protita individual RPC request alada backend pod e distribute kore (HTTP/2 connection pinning solved). Power-of-Two-Choices (P2C) + EWMA (Exponentially Weighted Moving Average) algorithm diye slowest pod automatically avoid kore.
   - **Retries:** Transient 502/503/504 ba `reset` error e bounded retry kore with jitter ar `perTryTimeout`. Safe retry sudhu idempotent endpoint er jonno enable kora uchit.
   - **Outlier Detection (Circuit Breaking):** Kono pod consecutive 5 ta 5xx return korle Envoy take 30 second er jonno load-balancing pool theke eject kore dey — [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns) app code e na likhei.

3. **Traffic Splitting & Progressive Delivery:**
   Kubernetes default Service weight-based traffic split korte pare na (replica count er ratio te split hoy — 1% canary korte 99 ta v1 pod lagbe!). Mesh e `VirtualService` ba Kubernetes Gateway API `HTTPRoute` diye exact 99% `v1` / 1% `v2` split, header-based routing (`x-canary-user: true`), traffic mirroring (shadow traffic production load test er jonno), ar fault injection (chaos testing e 5% request e 500ms delay add kora) kora jay. Aro details er jonno [Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies) dekhun.

4. **Golden Signals Telemetry:**
   Protita sidecar automatically RED metrics (Rate, Errors, Duration histogram) Prometheus format e expose kore ar OpenTelemetry span emit kore. Ekta critical catch: mesh L7 hop trace korleo app er bhitore incoming `traceparent` / `b3` header ke outgoing request e forward korte hoy, noile distributed trace chain bhenge jay.

### 3.5 Sidecarless & Ambient Service Mesh (The Modern Evolution)

Sidecar architecture er tinti boro pain point ache:
- **Memory & CPU tax:** 1,000 ta pod er cluster e 1,000 ta Envoy sidecar = 80–120 GB extra RAM.
- **Lifecycle friction:** Sidecar upgrade korte hole puro cluster er application pod restart korte hoy; short-lived Kubernetes `Job` pod sidecar running thakar karone `Completed` state e jete pare na.
- **Double parsing overhead:** Sudhu mTLS dorkar holeo heavy L7 HTTP parser protita pod e run korte hoy.

Ei problem solve korte 2024–2025 e **Sidecarless / Ambient Mesh** production-ready hoyeche (Istio Ambient Mode CNCF GA, ar Cilium Service Mesh):

1. **Split L4 and L7 Data Plane (Istio Ambient Mode):**
   - **ztunnel (Zero-Trust Tunnel — L4 per node):** Rust e lekha ultra-lightweight DaemonSet agent (node proti 1 ta, ~15–30 MB RAM). Eta pod er network namespace e eBPF/CNI diye traffic intercept kore, **HBONE** (HTTP-Based Overlay Network Environment — HTTP/2 CONNECT over mTLS on port 15008) tunnel diye node-to-node encrypt kore, ar L4 authorization + basic TCP metrics dey. **90% memory savings** jodi sudhu mTLS + L4 policy lage.
   - **Waypoint Proxy (L7 optional, per namespace/service):** Jodi kono specific service er L7 traffic splitting, HTTP retries, ba header-based authz lage, tokhon sudhu sei service er jonno ekta shared Envoy **Waypoint** deployment spin up hoy (Kubernetes Gateway API standard use kore). Baki service gulo L7 proxy er overhead pay na.
2. **eBPF-Powered Mesh (Cilium Service Mesh):**
   Cilium Linux kernel er bhitore eBPF program attach kore socket-level load balancing, WireGuard/IPsec node encryption, ar Hubble observability dey without per-pod sidecars, ar L7 policy dorkar hole per-node Envoy instance use kore.

### 3.6 When a Service Mesh Is Overkill

Service mesh free lunch noy — eta cluster e ekta complex distributed system jog kore. Niche dekhun kokhon mesh neya uchit **noy**:

- **Small service count (< 10–15 services):** 6 ta service thakle Kubernetes native `Service` + `NetworkPolicy` + standard Go/TS HTTP client middleware (timeouts, retries, OpenTelemetry SDK) onek simpler ar faster.
- **Single-language homogeneous stack:** Pura company jodi sudhu Go ba sudhu TypeScript use kore, ekta shared internal HTTP/gRPC client library (`pkg/rpcclient`) maintain kora 10x easier than operating Istio control plane upgrades.
- **No dedicated platform/SRE bandwidth:** Mesh upgrade, cert debugging, ar Envoy memory tuning er jonno at least 1–2 jon experienced platform engineer lage. Chhoto product team mesh niye bosle feature delivery theme jabe.
- **Ultra-low-latency trading / real-time media (< 1ms budget):** Extra TCP/HTTP proxy hop + TLS termination tail latency budget kheye felbe; ekhane kernel-bypass ba direct client-side discovery better.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Client-Side Service Discovery with Consul in Go (Blocking Queries + EWMA-ready Round-Robin)

Hybrid VM ba multi-cluster environment e Go microservice kivabe Consul API theke healthy endpoints live watch kore, local atomic cache e rakhe, ar Consul temporary down holeo stale-while-revalidate pattern e survive kore:

```go
package discovery

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"
	"time"

	consul "github.com/hashicorp/consul/api"
)

const (
	defaultQueryWait    = 30 * time.Second
	retryBackoff        = 2 * time.Second
	healthCheckTimeout  = 5 * time.Second
)

// Endpoint represents a single healthy service instance from Consul.
type Endpoint struct {
	ID      string
	Address string
	Port    int
}

func (e Endpoint) Addr() string {
	return fmt.Sprintf("%s:%d", e.Address, e.Port)
}

// ConsulResolver watches healthy instances via Consul blocking queries
// and serves them lock-free using atomic snapshots.
type ConsulResolver struct {
	client      *consul.Client
	serviceName string
	tag         string
	endpoints   atomic.Pointer[[]Endpoint]
	rrCounter   atomic.Uint64
	logger      *slog.Logger
}

func NewConsulResolver(consulAddr, serviceName, tag string, logger *slog.Logger) (*ConsulResolver, error) {
	cfg := consul.DefaultConfig()
	cfg.Address = consulAddr

	client, err := consul.NewClient(cfg)
	if err != nil {
		return nil, fmt.Errorf("init consul client: %w", err)
	}

	r := &ConsulResolver{
		client:      client,
		serviceName: serviceName,
		tag:         tag,
		logger:      logger,
	}
	empty := make([]Endpoint, 0)
	r.endpoints.Store(&empty)
	return r, nil
}

// Watch runs a background blocking query loop until ctx is canceled.
// If Consul is briefly unreachable, existing cached endpoints stay active.
func (r *ConsulResolver) Watch(ctx context.Context) error {
	var lastIndex uint64

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		qCtx, cancel := context.WithTimeout(ctx, defaultQueryWait+healthCheckTimeout)
		opts := (&consul.QueryOptions{
			WaitIndex: lastIndex,
			WaitTime:  defaultQueryWait,
			// AllowStale lets follower servers answer reads, scaling discovery reads horizontally.
			AllowStale: true,
		}).WithContext(qCtx)

		// passingOnly=true filters out unhealthy instances automatically.
		entries, meta, err := r.client.Health().Service(r.serviceName, r.tag, true, opts)
		cancel()

		if err != nil {
			r.logger.Warn("consul watch failed, retaining cached endpoints",
				"service", r.serviceName, "error", err)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(retryBackoff):
				continue
			}
		}

		if meta.LastIndex == lastIndex {
			continue
		}
		lastIndex = meta.LastIndex

		next := make([]Endpoint, 0, len(entries))
		for _, entry := range entries {
			addr := entry.Service.Address
			if addr == "" {
				// Fall back to node address when service address is omitted.
				addr = entry.Node.Address
			}
			next = append(next, Endpoint{
				ID:      entry.Service.ID,
				Address: addr,
				Port:    entry.Service.Port,
			})
		}

		r.endpoints.Store(&next)
		r.logger.Info("updated service endpoints", "service", r.serviceName, "count", len(next))
	}
}

// Next returns the next healthy endpoint using lock-free round-robin.
func (r *ConsulResolver) Next() (Endpoint, error) {
	listPtr := r.endpoints.Load()
	if listPtr == nil || len(*listPtr) == 0 {
		return Endpoint{}, errors.New("no healthy endpoints available")
	}
	list := *listPtr
	idx := r.rrCounter.Add(1) - 1
	return list[idx%uint64(len(list))], nil
}
```

**Kivabe kaj kore:** Ekhane `WaitIndex` + `WaitTime` diye Consul er **blocking query** use kora hoyeche — mane kono instance add/remove holei millisecond er moddhe response ashe, kintu idle thakle 30s wait kore network noise komay. `AllowStale: true` deway Consul follower server gulo read serve korte pare, leader bottleneck hoy na. Ar `atomic.Pointer` use koray hot path `Next()` call e kono mutex lock contention nai, plus Consul momentarily down holeo last known healthy endpoints memory te theke jay.

### Example 2: Istio Production Policy (Strict mTLS, Canary Split, Bounded Retries & Circuit Breaking)

Ekhane `payments` namespace er jonno production-safe Istio manifest dewa holo: strict mTLS, 90/10 canary traffic splitting, header-based QA override, bounded retries, ar Envoy outlier detection (circuit breaker):

```yaml
# 1. Enforce STRICT mTLS for all workloads in the payments namespace
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: payments-strict-mtls
  namespace: payments
spec:
  mtls:
    mode: STRICT
---
# 2. L7 Authorization: only order-service may call POST /v1/charges
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: allow-order-to-payment
  namespace: payments
spec:
  selector:
    matchLabels:
      app: payment-service
  action: ALLOW
  rules:
    - from:
        - source:
            principals:
              - "cluster.local/ns/orders/sa/order-service"
      to:
        - operation:
            methods: ["POST"]
            paths: ["/v1/charges"]
---
# 3. DestinationRule: define v1/v2 subsets, connection limits, and outlier detection
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: payment-service-dr
  namespace: payments
spec:
  host: payment-service.payments.svc.cluster.local
  trafficPolicy:
    connectionPool:
      tcp:
        maxConnections: 200
        connectTimeout: 500ms
      http:
        http1MaxPendingRequests: 100
        http2MaxRequests: 1000
        maxRequestsPerConnection: 100
    outlierDetection:
      # Eject any pod returning 5 consecutive 5xx errors for 30s
      consecutive5xxErrors: 5
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50
  subsets:
    - name: v1
      labels:
        version: v1
    - name: v2
      labels:
        version: v2
---
# 4. VirtualService: canary routing + safe retry budget
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata:
  name: payment-service-vs
  namespace: payments
spec:
  hosts:
    - payment-service.payments.svc.cluster.local
  http:
    # Internal QA traffic with header always hits v2
    - match:
        - headers:
            x-canary-cohort:
              exact: "internal-qa"
      route:
        - destination:
            host: payment-service.payments.svc.cluster.local
            subset: v2
    # General traffic: 90% stable v1, 10% canary v2
    - route:
        - destination:
            host: payment-service.payments.svc.cluster.local
            subset: v1
          weight: 90
        - destination:
            host: payment-service.payments.svc.cluster.local
            subset: v2
          weight: 10
      timeout: 1.5s
      retries:
        attempts: 2
        perTryTimeout: 400ms
        # Only retry safe transport/gateway failures; avoid retrying non-idempotent timeouts blindly
        retryOn: connect-failure,refused-stream,unavailable,retriable-status-codes
```

**Keno ei config production-ready:** Prothomoto `maxEjectionPercent: 50` dewa hoyeche jate widespread outage e Envoy sob pod eject kore cluster ke zero-capacity na kore dey. Dwitiyoto `timeout: 1.5s` always `(attempts + 1) * perTryTimeout` (3 × 400ms = 1.2s) er cheye boro rakha hoyeche jate retry complete howar age overall timeout na kate. Tritiyoto `AuthorizationPolicy` explicit SPIFFE principal verify kore — IP spoofing korleo `analytics-service` payment endpoint hit korte parbe na.

### Example 3: Istio Ambient Mode (Sidecarless L4 + Opt-in L7 Waypoint via Gateway API)

Modern 2025+ Kubernetes cluster e sidecar RAM tax avoid kore kibhabe namespace ke Ambient Mesh e enroll korben ar sudhu proyojoniyo service e Kubernetes Gateway API diye L7 Waypoint attach korben:

```yaml
# 1. Enroll the entire namespace in Ambient Mode (L4 mTLS via per-node ztunnel, zero sidecars)
apiVersion: v1
kind: Namespace
metadata:
  name: checkout
  labels:
    istio.io/dataplane-mode: ambient
    # Opt-in this namespace to use a shared L7 waypoint proxy when needed
    istio.io/use-waypoint: checkout-waypoint
---
# 2. Deploy a shared L7 Waypoint proxy using the standard Kubernetes Gateway API
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: checkout-waypoint
  namespace: checkout
  labels:
    istio.io/waypoint-for: service
spec:
  gatewayClassName: istio-waypoint
  listeners:
    - name: mesh
      port: 15008
      protocol: HBONE
---
# 3. Standard Gateway API HTTPRoute for L7 canary traffic splitting (mesh-portable)
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: cart-service-canary
  namespace: checkout
spec:
  parentRefs:
    - group: ""
      kind: Service
      name: cart-service
      port: 8080
  rules:
    - backendRefs:
        - name: cart-service-v1
          port: 8080
          weight: 95
        - name: cart-service-v2
          port: 8080
          weight: 5
      timeouts:
        request: 1s
        backendRequest: 300ms
```

**Key insight:** Namespace e `istio.io/dataplane-mode: ambient` label bosalei kono pod restart charai sob pod instant node-level `ztunnel` diye mTLS pay. Ar Kubernetes **Gateway API** (`Gateway` + `HTTPRoute`) use koray config vendor-neutral thake — future e Istio theke Cilium ba Envoy Gateway te migrate korleo route definition change korte hoy na.

## 5. System Designer's Trade-offs

Kon architecture choose korben seta team size, protocol (HTTP/1.1 vs gRPC), compliance requirement (PCI-DSS/SOC2 mTLS), ar infrastructure footprint er opor depend kore.

| Approach | Discovery Layer | L7 Routing & gRPC LB | Automatic mTLS | Memory Overhead (500 Pods) | Operational Complexity | Best Fit |
|---|---|---|---|---|---|---|
| **K8s DNS + kube-proxy (Server-Side)** | CoreDNS + EndpointSlices | No (L4 only; gRPC pins) | No (manual certs) | ~0 MB extra | Very Low | Small K8s teams (< 15 services), HTTP/1.1 workloads |
| **Consul + Client-Side SDK** | Consul Raft + Gossip | Yes (in-app library) | Optional (Consul Connect) | ~5–10 MB per app | Medium | Hybrid VM + K8s, multi-cloud, single-language stacks |
| **Sidecar Mesh (Istio / Linkerd)** | K8s API + xDS Push | Yes (full L7 + canary) | Yes (SPIFFE auto-rotate) | 15–60 GB (30–120 MB/pod) | High (Istio) / Medium (Linkerd) | Strict zero-trust, polyglot microservices (20+ services) |
| **Ambient / Sidecarless Mesh (Istio Ambient / Cilium)** | K8s API + eBPF/HBONE | Opt-in via Waypoint | Yes (L4 ztunnel / WireGuard) | 1–3 GB (per-node agents) | Medium–High | Large K8s fleets wanting mTLS everywhere without sidecar RAM tax |
| **API Gateway + App Middleware** | Gateway + K8s Service | North-South only | Edge TLS only | Minimal (gateway pods) | Low | Monoliths, modular monoliths, startups |

- **When to use a Service Mesh:**
  - Apnar 20+ polyglot microservices ache (Go, Node, Python, Java) ar protita team e alada kore retries, circuit breaking, mTLS, ar metrics maintain kora bottleneck hoye geche.
  - Compliance (SOC2, HIPAA, PCI-DSS, Zero-Trust mandate) er jonno cluster er bhitore encrypted service-to-service traffic + identity-based authorization compulsory.
  - Heavy gRPC / HTTP/2 east-west traffic ache jekhane `kube-proxy` L4 load balancing uneven pod CPU saturation create korche.
  - Canary rollout, traffic shadowing, ar chaos fault injection platform level e standardize korte chan.

- **When NOT to use a Service Mesh (Overkill Zone):**
  - Apnar 10 tar kom service ba ekta [Monoliths, Modular Monoliths & Microservices](/track-10-architecture-patterns/01-monolith-vs-microservices) modular monolith ache.
  - Dedicated SRE / Platform team nai — Istio control plane upgrade, CNI conflict, ar Envoy debugging junior product team er jonno boro productivity sink.
  - Sudhu north-south routing (external client theke internal service) lagle ekta [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) (Kong, Envoy Gateway, NGINX) diyei kaj hoye jay.
  - Sub-millisecond latency-critical path (high-frequency trading, game state sync) jekhane extra proxy hop unacceptable.

- **Pros:**
  - Uniform zero-trust mTLS ar automatic certificate rotation without touching application code.
  - Language-agnostic L7 load balancing (especially critical for gRPC), retries, circuit breaking, ar canary traffic control.
  - Out-of-the-box golden signals metrics ar topology visibility across every service edge.

- **Cons:**
  - Non-trivial CPU, memory, ar 1–4 ms per-hop p99 latency overhead (sidecar model e sobcheye beshi).
  - Debugging complexity bere jay: ekta 503 error app theke ashlo, naki local Envoy, naki remote Envoy, naki RBAC policy deny korlo — seta trace korte skill lage.
  - Control plane misconfiguration (e.g., bad `PeerAuthentication` ba global `VirtualService`) cluster-wide blast radius toiri korte pare.

- **Alternatives:**
  - **gRPC Client-Side Lookaside LB (xDS-enabled gRPC / proxyless gRPC):** gRPC library nijei control plane theke xDS config niye load balance ar mTLS kore without any sidecar container.
  - **Cloud-Native VPC Mesh (AWS VPC Lattice / GCP Traffic Director):** Cloud provider managed L7 discovery + routing; infrastructure operate korte hoy na, kintu cloud lock-in ache.
  - **Cilium NetworkPolicy + WireGuard Transparent Encryption:** Sudhu encrypted east-west traffic ar L3/L4 firewall lagle full L7 service mesh charai kernel-level encryption pawa jay.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Retry Storm Amplification (Cascading Outage)
- **Symptom:** Ekta downstream database slow howar 30 second er moddhe puro microservice cluster CPU 100% e chole jay ar total traffic 10x–20x spike kore.
- **Root cause:** Application HTTP client e 2 ta retry (3 total attempts) configured ache, abar Envoy `VirtualService` eo 2 ta retry (3 attempts) configured ache — fole single hop e `3 * 3 = 9` attempts hoy, ar 3-layer call chain (`A -> B -> C`) e retries multiply hoye worst-case `9^3 = 729x` exponential amplification create kore!
- **Fix:** Retry policy ek jaygay rakhun (mesh layer e rakhle app client er retry disable korun), strict **retry budget** (max 10–20% extra traffic) enforce korun, ar non-idempotent `POST` endpoint e `5xx` retry off rakhun jodi na idempotency key thake.

### Pitfall 2: Sidecar Startup Race Condition & Job Hang
- **Symptom:** Deployment rollout er somoy pod `CrashLoopBackOff` e pore (`connection refused` during DB migration or config fetch), ar Kubernetes `CronJob` kaj shesh koreo `Running` state e atke thake.
- **Root cause:** Classic container startup e application container Envoy sidecar ready howar agei outbound network call kore (iptables packet Envoy te pathay kintu Envoy port 15001 ekhono bind hoyni). Job shesh holeo sidecar container exit kore na.
- **Fix:** Kubernetes 1.29+ **Native Sidecar Containers** (`initContainers` with `restartPolicy: Always`) enable korun — Kubernetes guarantee kore sidecar `Ready` howar por app start hobe ar main Job container exit korle sidecar gracefully terminate hobe. Purano K8s e `holdApplicationUntilProxyStarts: true` use korun.

### Pitfall 3: HTTP/2 & gRPC Connection Pinning Behind kube-proxy
- **Symptom:** Traffic spike e HPA `payment-service` ke 2 ta pod theke 20 ta pod e scale korlo, kintu purano 2 ta pod 95% CPU te fry hocche ar notun 18 ta pod 0% idle boshe ache.
- **Root cause:** Kubernetes default `ClusterIP` (`kube-proxy`) L4 TCP connection level e load balance kore. HTTP/2 ar gRPC single persistent TCP connection e thousand of requests multiplex kore, tai notun pod ashleo existing TCP stream migrate hoy na.
- **Fix:** L7-aware proxy (Linkerd, Istio, ba Ambient Waypoint) use korun, othoba headless Kubernetes Service (`clusterIP: None`) + gRPC client-side round-robin balancer + `MAX_CONNECTION_AGE` (e.g., 5 minutes) server setting diye periodic connection cycling force korun.

### Pitfall 4: xDS Memory Bloat in Large Clusters
- **Symptom:** Cluster 150+ microservice e pouchhanor por protita Envoy sidecar 500 MB–1 GB RAM kheye OOMKill hocche ar `istiod` CPU spike korche.
- **Root cause:** Default configuration e `istiod` cluster er **sob** service er endpoint ar route config **protita** Envoy sidecar e push kore — `O(N^2)` config distribution, jodio `order-service` matro 4 ta upstream service call kore.
- **Fix:** Istio `Sidecar` resource diye `egress.hosts` explicit dependencies e scope korun (e.g., sudhu `./*` ar `payments/*`), othoba **Ambient Mode** e migrate korun jekhane node-level `ztunnel` on-demand config handle kore.

### Pitfall 5: Strict mTLS Rollout Blackout & Health Probe Failure
- **Symptom:** Namespace e `PeerAuthentication: STRICT` apply korar sathe sathe legacy non-mesh caller theke 100% request fail kore ba kubelet liveness probe fail hoye sob pod restart loop e pore.
- **Root cause:** `STRICT` mode plaintext connection instantly reject kore. Non-mesh workload (jemon Prometheus scraper ba legacy VM) er kache valid SPIFFE cert nai, ar kubelet direct Pod IP te plaintext HTTP probe pathay.
- **Fix:** Always phased rollout korun: prothom `PERMISSIVE` mode e mesh metrics diye verify korun 100% expected callers mTLS use korche kina, health probe rewriting enabled ache kina check korun, tarpor namespace-by-namespace `STRICT` flip korun. See [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) for certificate lifecycle hygiene.

### 1-Minute Cheat Sheet

- **Service Discovery solves "where is it?":** Dynamic IP mapping via registries (Consul, Kubernetes CoreDNS + EndpointSlices) with active/passive health checks.
- **Client-Side vs Server-Side:** Client-side = zero extra hop + smart LB, but per-language SDK burden; Server-side = language-agnostic VIP/DNS, but L4 proxies pin HTTP/2 & gRPC connections.
- **Consul vs K8s DNS:** Use K8s DNS inside pure Kubernetes; choose Consul (Raft catalog + SWIM gossip health) for multi-cloud, hybrid VM + K8s, or cross-cluster discovery.
- **Control Plane vs Data Plane:** Control plane (`istiod`, Consul servers) distributes config and certs and stays off the request hot path; data plane (Envoy, `linkerd2-proxy`, `ztunnel`) handles live packets.
- **Core Service Mesh Superpowers:** Zero-trust mTLS with SPIFFE auto-rotation, L7 gRPC/HTTP2 load balancing, canary traffic splitting, bounded retries, outlier detection, and automatic RED metrics.
- **Sidecar vs Ambient Mesh:** Sidecars cost 30–120 MB RAM per pod and complicate pod lifecycles; Ambient Mesh splits L4 mTLS into per-node `ztunnel` (~20 MB/node) and makes L7 Envoy Waypoints opt-in.
- **Standardize on Gateway API:** Write new L7 mesh routing (`HTTPRoute`) with Kubernetes Gateway API instead of vendor-locked CRDs for portability.
- **Never Double-Retry:** Configure retries in either the mesh OR the app SDK — never both — and keep overall timeout larger than `attempts * perTryTimeout`.
- **Scope xDS Config:** In Istio sidecar mode at scale (> 50 services), define `Sidecar` egress scopes to prevent `O(N^2)` Envoy memory blowups.
- **Know When Mesh Is Overkill:** Under 10–15 services, single language, or no platform team? Stick to K8s Services, NetworkPolicies, and a clean shared HTTP/gRPC client library.
