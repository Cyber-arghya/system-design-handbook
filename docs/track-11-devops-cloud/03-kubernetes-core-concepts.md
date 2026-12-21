---
title: "Kubernetes Core Concepts"
description: "Learn Kubernetes architecture, Pods, Deployments, Services, Gateway API, ConfigMaps, Secrets, health probes, and namespace isolation."
---

# Kubernetes Core Concepts

> Single host e Docker chalano shohoj, kintu 50 ta microservice ar 300 ta container ke 24/7 zero-downtime e auto-heal, scale, ar route korar jonno Kubernetes er core primitives jana mandatory.

**Prerequisites:** [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) · [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) · [Load Balancing](/track-02-networking/06-load-balancing)

## 1. Core Intuition & Problem Statement

Apni jokhon [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) diye ekta backend service package koren, tokhon "works on my machine" problem solve hoy. Kintu production e ekta server e 3 ta container chalalei kaaj shesh hoy na. Dhorun apnar e-commerce platform e 15 ta microservice ache, ar flash sale er shomoy traffic 10x bere 25,000 requests per second e uthe gelo. Ekhon apnake 40 ta virtual machine er upor 200+ container manage korte hobe.

Bhabun, kono orchestrator na thakle ki ki bhenge porbe:

- **Manual Placement & Bin-Packing Failure:** Kon VM e 4 GB RAM khali ache ar kon VM CPU-saturated, sheta manually track kora impossible. Ek machine e extra container dile noisy neighbor problem e latency p99 80ms theke 1.4s e jump korbe.
- **No Auto-Healing:** Raat 3 tay ekta worker VM kernel panic kheye crash korle, oi VM er 12 ta container dead hoye thakbe jotokkhon na on-call engineer ghum theke uthe manually onno VM e restart dey.
- **Fragile Service Discovery:** Container crash kore onno VM e notun IP peye gele, baki 14 ta microservice er config update kore Nginx reload korte hobe.
- **Risky Deployments & Config Drift:** 40 ta server e SSH kore `docker pull` ar `.env` file copy korte gele half server e v2 ar half server e v1 cholbe, rollback kora nightmare hoye darabe.

**Simple Analogy — Air Traffic Control & Shipping Port:** Ekta Docker container holo standard shipping container. Docker Compose holo ekta chhoto warehouse manager je 5-6 ta container ekta dock e sajaye rakhe. Ar **Kubernetes (K8s)** holo pura international port er automated control tower. Apni control tower ke step-by-step order den na je "Crane 3 diye Container B ke Ship 2 te tolo" (imperative). Apni shudhu **desired state** declare koren: "Amar `checkout-api` er shobshomoy 6 ta healthy copy lagbe, ar tara port 8080 e traffic nibe" (declarative). Port er automated system continuous loop e check kore actual state ki ache — kono ship dube gele ba container nosto hole, she nijethekei onno healthy ship e notun copy launch kore desired state restore kore.

Real production systems e — Shopify, Spotify, Stripe, Pinterest, ar modern SaaS startup gulo te — Kubernetes compute layer er standard abstraction hishebe kaaj kore. AWS EKS, GCP GKE, ar Azure AKS er moto managed services Control Plane chalay, jate engineering team infrastructure babysitting chhere product logic e focus korte pare. Advanced production operations (autoscaling, PodDisruptionBudgets, StatefulSets, NetworkPolicies) amra [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) e detail e dekhbo; ei module e amra Kubernetes er foundational building blocks ar internal mechanics bujhbo.

## 2. Architecture & Visual Diagram

Kubernetes cluster dui ta clear plane e bhag kora thake: **Control Plane** (cluster er brain, je decision ney ar state rakhe) ar **Data Plane / Worker Nodes** (jeikhane apnar actual application containers run kore).

```mermaid
flowchart TB
    User["External Client"] --> GW["Gateway / Ingress Controller"]

    subgraph CP["Control Plane"]
        API["kube-apiserver (REST API)"]
        ETCD[("etcd (Raft Key-Value Store)")]
        SCHED["kube-scheduler"]
        CM["kube-controller-manager"]
        CCM["cloud-controller-manager"]
        API <--> ETCD
        SCHED <--> API
        CM <--> API
        CCM <--> API
    end

    subgraph N1["Worker Node 1"]
        K1["kubelet"]
        KP1["kube-proxy (iptables / IPVS)"]
        CRI1["containerd (CRI)"]
        P1["Pod: order-api-a (10.244.1.12)"]
        P2["Pod: order-api-b (10.244.1.15)"]
        K1 --> CRI1
        CRI1 --> P1
        CRI1 --> P2
    end

    subgraph N2["Worker Node 2"]
        K2["kubelet"]
        KP2["kube-proxy (iptables / IPVS)"]
        CRI2["containerd (CRI)"]
        P3["Pod: order-api-c (10.244.2.9)"]
        K2 --> CRI2
        CRI2 --> P3
    end

    K1 <--> API
    K2 <--> API
    KP1 <--> API
    KP2 <--> API
    GW --> KP1
    GW --> KP2
    KP1 --> P1
    KP1 --> P2
    KP2 --> P3
```

**Diagram Walkthrough:**

1. **Single Hub (`kube-apiserver`):** Kono component direct `etcd` er sathe kotha bole na. `kubectl`, `kube-scheduler`, `kube-controller-manager`, `kubelet`, ar `kube-proxy` — shobai HTTPS er maddhome `kube-apiserver` ke call kore ar Watch API diye state changes listen kore.
2. **State Persistence (`etcd`):** Cluster er shob object (Pods, Deployments, Services, ConfigMaps, Secrets) `etcd` te Raft consensus protocol diye store hoy (dekhun [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)). Production e typically 3 ba 5 ta `etcd` node thake quorum maintain korar jonno.
3. **Node Execution:** `kube-scheduler` jokhon ekta Pod ke Worker Node 1 e assign kore, tokhon Node 1 er `kubelet` watch event pay, `containerd` (Container Runtime Interface / CRI) ke bole image pull kore container start korte, ar regular interval e health probes chalay.
4. **Traffic Path:** External user er request age **Gateway** (ba Ingress) e ashe, sheta L7 HTTP routing kore target Service e pathay, ar `kube-proxy` (ba Cilium er moto eBPF dataplane) packet take healthy Pod IP te forward kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Control Plane & Worker Nodes Internals

Kubernetes er core magic holo **Reconciliation Loop** (level-triggered control loop). Protita controller continuous loop e check kore: `Actual State == Desired State?` Na hole diff calculate kore corrective action ney.

- **`kube-apiserver`:** Stateless HTTP/JSON ar Protobuf server. Request ashle 4 ta pipeline stage pass kore: **Authentication** (client cert, OIDC token, ServiceAccount JWT) -> **Authorization** (RBAC check) -> **Admission Control** (Mutating webhooks jemon sidecar injection, then Validating webhooks jemon policy check) -> **`etcd` write** with optimistic concurrency (`resourceVersion`).
- **`etcd`:** Distributed strongly consistent key-value store. Max single object size default 1.5 MB, recommended total DB size 8 GB er niche rakha bhalo; tai kkhonoi `etcd` te large binary blob ba log rakha jabe na.
- **`kube-scheduler`:** Unscheduled Pod (`spec.nodeName == ""`) khuje ber kore 2 phase e node select kore:
  1. **Filtering (Predicates):** Je node gulote enough free CPU/RAM nai, ba taint/affinity match kore na, shegulo bad dey.
  2. **Scoring (Priorities):** Baki eligible node guloke 0-100 score dey (e.g., spread pods across Availability Zones, avoid hot nodes, prefer nodes that already cached the container image). Highest scoring node e Pod bind kore.
- **`kube-controller-manager`:** Single binary te onek gulo controller run kore — Deployment controller, ReplicaSet controller, Node controller (node heartbeat 40s miss korle `Unknown` mark kore ar default 5 min por pods evict kore), ar EndpointSlice controller.
- **`cloud-controller-manager`:** Cloud-specific logic isolate kore — AWS ELB/ALB provision kora, cloud node delete hole cluster theke remove kora, ar persistent EBS/PD disk attach kora.
- **`kubelet`:** Protita worker node e systemd daemon hishebe chole. PodSpec pore CRI (`containerd` ba `CRI-O`) diye container chalay, CNI plugin (Calico, Cilium, AWS VPC CNI) diye Pod ke routable IP dey, ar CSI driver diye storage volume mount kore.
- **`kube-proxy`:** Protita node e thake ar `Service` er virtual IP (VIP) theke healthy Pod IP te traffic route korar jonno Linux kernel rules maintain kore. Legacy `iptables` mode e 5,000+ Services hole linear O(N) rule evaluation e latency bare; modern production cluster e `IPVS` (O(1) hash table) ba kube-proxy replacement hishebe **eBPF** (Cilium) use kora hoy.

### 3.2 Pods, ReplicaSets, and Deployments

Kubernetes e smallest deployable unit container na — sheta holo **Pod**.

- **Pod Architecture:** Ekta Pod holo ek ba ekadhik tightly coupled container er wrapper jara **ekta shared Linux Network Namespace** (same IP address, same port space, `localhost` diye direct communication), **shared IPC namespace**, ar optional **shared Volume** share kore. Protita Pod er bhitore Kubernetes silently ekta lightweight `pause` (sandbox) container chalay jar kaj holo Linux namespaces hold kore rakha jeno main app container crash kore restart nileo Pod er IP change na hoy.
- **Multi-Container Patterns:** 90% khetre 1 Pod = 1 Container. Multi-container Pod shudhu tightly coupled helper er jonno use hoy:
  - **Init Containers:** Main app start howar age sequentially run hoy ar complete hoy (e.g., wait for DB readiness, fetch TLS cert, seed config).
  - **Sidecar Containers (Native since K8s 1.29):** `initContainers` e `restartPolicy: Always` dile sheta native sidecar hoy — main app er age start hoy, app chola kalin log shipper ba proxy hishebe chole, ar app terminate hole clean exit kore.
- **Pods are Mortal (Cattle, not Pets):** Pod kkhonoi nije theke heal hoy na. Node morle Pod o more jay; notun Pod toiri hole she notun IP pay. Ei karone production e amra kkhonoi standalone bare Pod deploy kori na.
- **ReplicaSet:** ReplicaSet er ekmatro kaj holo label selector match kore emon exact `N` ta Pod running rakha. Pod crash korle ba node harale ReplicaSet controller `kube-apiserver` e notun Pod create kore.
- **Deployment:** Deployment holo ReplicaSet er upor declarative rollout manager. Apni jokhon container image `v1.4` theke `v1.5` e change koren, tokhon Deployment purono ReplicaSet (`v1.4`) ke directly edit kore na; borong ekta notun ReplicaSet (`v1.5`) create kore ar `maxSurge` / `maxUnavailable` budget mene gradual shift chalay. Purono ReplicaSet `replicas: 0` obosthay history te thake (`revisionHistoryLimit: 10`), tai `kubectl rollout undo` korle second er moddhe rollback possible. Advanced canary ar blue-green patterns er jonno dekhun [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies).

```mermaid
sequenceDiagram
    participant Dev as Engineer / CI
    participant API as kube-apiserver
    participant Dep as Deployment Controller
    participant RS as ReplicaSet Controller
    participant Sch as kube-scheduler
    participant Kub as kubelet

    Dev->>API: Apply Deployment (image v2, replicas 3)
    API-->>Dep: Watch event (Deployment updated)
    Dep->>API: Create new ReplicaSet v2 (replicas 1, maxSurge 1)
    API-->>RS: Watch event (RS v2 needs 1 Pod)
    RS->>API: Create Pod v2-a (nodeName empty)
    API-->>Sch: Watch event (Unscheduled Pod)
    Sch->>API: Bind Pod v2-a to Worker Node 2
    API-->>Kub: Watch event (Pod assigned to Node 2)
    Kub->>Kub: Pull v2 image, start container, run probes
    Kub->>API: Update Pod v2-a status Ready=True
    API-->>Dep: Watch event (v2-a Ready)
    Dep->>API: Scale RS v1 down to 2, scale RS v2 up to 2
```

### 3.3 Services, CoreDNS, and Ingress / Gateway API

Jehetu Pod IP ephemeral (restart ba reschedule holei change hoy), tai client kkhonoi hardcoded Pod IP te connect kore na. Eikhanei **Service** ashe — ekta stable virtual IP (`ClusterIP`) ar stable DNS name, ja label selector diye matching healthy Pods er upor L4 load balancing kore.

| Service Type | Scope & Behavior | Typical Use Case |
|---|---|---|
| `ClusterIP` (default) | Internal virtual IP, only reachable inside the cluster | Microservice-to-microservice calls (`payment-svc` -> `ledger-svc`) |
| `NodePort` | Opens a static port (`30000-32767`) on every worker node and routes to `ClusterIP` | Local dev, bare-metal clusters behind an external L4 LB |
| `LoadBalancer` | Extends `NodePort` by provisioning a cloud L4/L7 LB (AWS NLB, GCP LB) with public/VPC IP | Exposing an Ingress/Gateway controller or non-HTTP TCP service |
| `Headless` (`clusterIP: None`) | No VIP; DNS returns A/AAAA records of all ready Pod IPs directly | Stateful apps needing direct peer discovery (Kafka, Postgres, Redis Cluster) |

- **EndpointSlices & Traffic Routing:** Age Kubernetes `Endpoints` object use korto jekhane shob Pod IP ekta single object e thakto — 5,000 Pod scale korle ekta Pod change holei megabytes of data shob node e broadcast hoto. Modern Kubernetes **EndpointSlices** use kore (default max 100 endpoints per slice), jate updates incremental ar fast hoy.
- **CoreDNS & Service Discovery:** Cluster er bhitore **CoreDNS** pods run kore. Apni `payments` namespace e `billing-api` Service banale CoreDNS automatically FQDN register kore: `billing-api.payments.svc.cluster.local`. Same namespace er bhitore shudhu `http://billing-api` bollei `ndots:5` search path resolve kore dey (detail DNS mechanics er jonno dekhun [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) ar [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).
- **Ingress vs Gateway API (2025+ Standard):** Service holo L4 (TCP/UDP) abstraction — she HTTP path (`/api/v1/orders`), Host header, TLS termination, ba 90/10 canary weight bojhe na.
  - **Ingress (Legacy / Frozen):** Ekta single YAML object e TLS, host routing, ar controller-specific config rakhte hoy. Kintu Ingress spec khub limited — timeouts, header rewriting, retry, ba traffic splitting er jonno vendor-specific annotations (`nginx.ingress.kubernetes.io/...`) likhte hoy, ja non-portable ar error-prone.
  - **Gateway API (Modern Standard, GA since K8s 1.29+):** Role-oriented, extensible successor to Ingress (compare with [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)). Ekhane 3 ta clear resource thake:
    1. `GatewayClass` (Infrastructure provider define kore — e.g., Envoy Gateway, Cilium, AWS ALB, NGINX Gateway Fabric).
    2. `Gateway` (Platform team manage kore — listeners, ports 80/443, TLS certificates, cross-namespace policy).
    3. `HTTPRoute` / `GRPCRoute` / `TCPRoute` (Application dev team manage kore — path/header matching, weighted canary splits, request timeouts, retries — zero vendor annotations).

### 3.4 ConfigMaps and Secrets

Twelve-Factor App principle bole: build artifact (container image) staging ar production e bit-for-bit identical hote hobe; environment-specific config runtime e inject hobe.

- **ConfigMap:** Non-sensitive key-value configuration (feature flags, log level, upstream timeouts, Nginx config files). Max size 1 MiB (etcd limit er karone).
- **Secret:** Sensitive data (DB password, API key, TLS keypair). **Critical Fact:** Kubernetes Secrets default e **encrypted na — shudhu Base64 encoded**. Je keu `kubectl get secret -o yaml` ba `etcd` snapshot access korle 1 second e decode korte parbe. Production e 3 ta layer lagbe:
  1. `etcd` Encryption at Rest enable kora (KMS v2 provider — AWS KMS / GCP KMS).
  2. Strict RBAC (least privilege — shudhu target ServiceAccount read korte parbe).
  3. External Secret Store (AWS Secrets Manager, HashiCorp Vault) theke **External Secrets Operator (ESO)** ba **Secrets Store CSI Driver** diye sync kora — kkhonoi raw Secret Git e commit na kora (dekhun [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
- **Injection Mechanics (Env Vars vs Volume Mounts):**
  - `env` / `envFrom`: Pod start howar shomoy OS environment variable hishebe inject hoy. **Caveat:** ConfigMap ba Secret update korle running Pod er env var **kkhonoi update hoy na** — Pod restart korte hoy.
  - `volumeMounts`: Filesystem e file hishebe mount hoy (Secret uses `tmpfs` in-memory filesystem jate disk e na lekhe). ConfigMap/Secret update korle `kubelet` ~60-90 second er moddhe atomic symlink swap kore file update kore dey — **except** jodi apni `subPath` use koren (`subPath` updates block kore). Ar `immutable: true` set korle `kube-apiserver` er watch load drastically kome jay large clusters e.

### 3.5 Health Probes: Startup, Readiness, and Liveness

Container process running (`PID 1` alive) mane application healthy na. Process JVM GC pause e stuck thakte pare, deadlock e porte pare, ba database pool initialize korte 25 second somoy nite pare. Kubernetes ei 3 ta distinct problem solve korte 3 ta probe dey:

| Probe | Question Answered | Action on Failure | Best Use Case |
|---|---|---|---|
| **Startup Probe** | "App ki boot complete koreche?" | Delays liveness & readiness probes; kills container if `failureThreshold * periodSeconds` expires | Slow-starting JVM, Python ML model loading, cache warm-up (30-120s boot) |
| **Readiness Probe** | "App ki ekhon traffic handle korte parbe?" | Removes Pod IP from `EndpointSlice` (stops routing new requests); does **NOT** kill Pod | Temporary DB saturation, draining during shutdown, warm-up phase |
| **Liveness Probe** | "App ki deadlock ba unrecoverable crash state e?" | `kubelet` sends `SIGTERM` (then `SIGKILL`) and restarts container | Event-loop freeze, deadlock, corrupted in-memory state |

Protita probe 4 ta mechanism support kore: `httpGet` (200-399 = pass), `grpc` (native gRPC Health Checking Protocol), `tcpSocket` (TCP handshake succeeds), ar `exec` (command exits 0 — avoid high-frequency `exec` because forking processes inside containers spikes CPU).

**Golden Rule for Probe Tuning:**
- `readinessProbe` e lightweight local state + critical connection check rakhte paren, kintu `livenessProbe` e **kkhonoi external dependency (PostgreSQL, Redis, downstream HTTP API) check korben na**. Database 10 second slow hole shob Pod er liveness fail kore cluster-wide restart storm shuru hobe, ja outage ke 10x boro kore debe.
- `timeoutSeconds` default 1s — heavy GC ba brief CPU throttle e false positive avoid korte `2-3s` ar `failureThreshold: 3` set korun.

### 3.6 Namespaces, Labels, Selectors, and Annotations

- **Namespaces:** Ekta physical Kubernetes cluster ke multiple logical virtual clusters e bhag kore (e.g., `payments-prod`, `search-prod`, `observability`, `kube-system`).
  - **What Namespaces Isolate:** Resource names (dui namespace e `api-svc` thakte pare), DNS scope, RBAC permissions, `ResourceQuota` (max CPU/RAM per team), ar `LimitRange`.
  - **What Namespaces Do NOT Isolate by Default:** Network traffic! Default CNI configuration e `dev` namespace er ekta Pod `prod` namespace er DB Service e direct ping korte pare — network isolation er jonno `NetworkPolicy` lagbe (covered in [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)). Cluster-scoped objects (Nodes, PersistentVolumes, StorageClasses, GatewayClasses) kono namespace er bhitore thake na.
- **Labels & Selectors:** Labels holo indexed key-value pairs (`app.kubernetes.io/name: order-api`, `tier: backend`, `env: prod`) jeta Kubernetes er **loosely coupled glue**. Deployment tar Pods chine label selector diye, Service tar target Pods chine label selector diye. Equality-based (`env=prod`) ar set-based (`tier in (backend, worker)`) dui dhoroner selector support kore.
- **Annotations:** Non-identifying metadata jeta selector diye query kora jay na — jemon Git commit SHA, Prometheus scrape port, build timestamp, ba config checksum hash (`checksum/config: sha256...`).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production Namespace, ConfigMap, Secret Reference, and Deployment with Probes

Ei YAML manifest e ekta production-ready `order-api` service dekha jachhe: `immutable` ConfigMap, non-root security context, 3 ta health probe, zero-downtime `preStop` sleep hook, ar rolling update budget.

```yaml
# 1. Logical team boundary with clear labels
apiVersion: v1
kind: Namespace
metadata:
  name: commerce-prod
  labels:
    team: commerce
    env: production
---
# 2. Immutable ConfigMap reduces kube-apiserver watch overhead
apiVersion: v1
kind: ConfigMap
metadata:
  name: order-api-config-v3
  namespace: commerce-prod
immutable: true
data:
  LOG_LEVEL: "info"
  HTTP_PORT: "8080"
  DB_MAX_OPEN_CONNS: "25"
  UPSTREAM_TIMEOUT_MS: "1500"
---
# 3. Deployment managing ReplicaSets and zero-downtime rolling updates
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-api
  namespace: commerce-prod
  labels:
    app.kubernetes.io/name: order-api
    app.kubernetes.io/part-of: commerce
spec:
  replicas: 3
  revisionHistoryLimit: 5
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1        # Allow 1 extra Pod during rollout
      maxUnavailable: 0  # Never drop below 3 ready Pods
  selector:
    matchLabels:
      app.kubernetes.io/name: order-api
  template:
    metadata:
      labels:
        app.kubernetes.io/name: order-api
        app.kubernetes.io/version: "1.14.2"
      annotations:
        # Changing this hash forces a clean rolling restart on config updates
        config/checksum: "sha256-9f86d081884c7d65"
    spec:
      terminationGracePeriodSeconds: 45
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: order-api
          image: ghcr.io/acme/order-api:1.14.2
          ports:
            - name: http
              containerPort: 8080
              protocol: TCP
          envFrom:
            - configMapRef:
                name: order-api-config-v3
          env:
            # Secret synced externally via External Secrets Operator (not stored in Git)
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: order-api-db-secret
                  key: dsn
          resources:
            requests:
              cpu: "250m"
              memory: "256Mi"
            limits:
              memory: "512Mi"
          # Startup probe gives up to 60s (12 * 5s) for initial cold boot
          startupProbe:
            httpGet:
              path: /startupz
              port: http
            periodSeconds: 5
            timeoutSeconds: 2
            failureThreshold: 12
          # Readiness probe controls EndpointSlice traffic routing
          readinessProbe:
            httpGet:
              path: /readyz
              port: http
            periodSeconds: 5
            timeoutSeconds: 2
            successThreshold: 1
            failureThreshold: 2
          # Liveness probe restarts only on internal deadlock (no DB checks)
          livenessProbe:
            httpGet:
              path: /healthz
              port: http
            periodSeconds: 10
            timeoutSeconds: 2
            failureThreshold: 3
          lifecycle:
            preStop:
              exec:
                # Wait 10s so EndpointSlice removal propagates across kube-proxy nodes
                command: ["sh", "-c", "sleep 10"]
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
```

**Banglish Explanation:** Ekhane `maxUnavailable: 0` ar `maxSurge: 1` ensure kore je deploy chola kalin capacity kkhonoi 3 ta ready Pod er niche nambe na. `immutable: true` ConfigMap e version suffix (`v3`) use korle accidental live mutation bondho hoy ar rollout deterministic thake. Ar `preStop: sleep 10` khub important — Pod terminate shuru howar sathe sathe `kubelet` SIGTERM pathay, kintu `kube-proxy` ar Gateway er Endpoints update hote 2-5 second lagte pare; 10 second wait korle in-flight request ar race condition 502 error zero hoye jay.

### Example 2: Internal Service + Kubernetes Gateway API (`Gateway` & `HTTPRoute`)

Ei config e amra `ClusterIP` Service diye stable internal endpoint banachhi ar modern **Gateway API** diye external HTTPS traffic routing, timeout, ar 95/5 canary traffic split configure korchhi.

```yaml
# Stable internal L4 Service for the main release
apiVersion: v1
kind: Service
metadata:
  name: order-api-svc
  namespace: commerce-prod
spec:
  type: ClusterIP
  selector:
    app.kubernetes.io/name: order-api
  ports:
    - name: http
      port: 80
      targetPort: http
---
# Platform-managed Gateway (shared L7 entry point with TLS termination)
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: commerce-gateway
  namespace: gateway-infra
spec:
  gatewayClassName: envoy-gateway
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
      hostname: "api.acme.example"
      tls:
        mode: Terminate
        certificateRefs:
          - kind: Secret
            name: api-acme-tls-cert
      allowedRoutes:
        namespaces:
          from: Selector
          selector:
            matchLabels:
              team: commerce
---
# App-team-managed HTTPRoute with timeouts and canary traffic weighting
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: order-api-route
  namespace: commerce-prod
spec:
  parentRefs:
    - name: commerce-gateway
      namespace: gateway-infra
      sectionName: https
  hostnames:
    - "api.acme.example"
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /v1/orders
      timeouts:
        request: "5s"
        backendRequest: "3s"
      backendRefs:
        - name: order-api-svc
          port: 80
          weight: 95
        - name: order-api-canary-svc
          port: 80
          weight: 5
```

**Banglish Explanation:** Dekhun Gateway API te responsibility koto clean bhabe separated. Platform team `gateway-infra` namespace e TLS certificate ar `Gateway` manage kore (`allowedRoutes` diye shudhu `team: commerce` namespace ke attach korar permission dey). Application team kono TLS secret touch na korei nijeder `commerce-prod` namespace e `HTTPRoute` likhe path routing, request timeout, ar 95/5 canary split control korte pare — kono vendor-specific Ingress annotation chharai.

### Example 3: Go HTTP Server Implementing Probes & Graceful Shutdown

Kubernetes probe config bhalo holei hobe na — apnar application code e `/startupz`, `/readyz`, `/healthz` ar `SIGTERM` graceful drain thikmoto implement korte hobe.

```go
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	listenAddr        = ":8080"
	shutdownTimeout   = 25 * time.Second
	readHeaderTimeout = 5 * time.Second
)

type HealthState struct {
	started  atomic.Bool
	draining atomic.Bool
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	state := &HealthState{}

	mux := http.NewServeMux()

	// Startup probe: flips true once cache/schema warm-up finishes
	mux.HandleFunc("GET /startupz", func(w http.ResponseWriter, r *http.Request) {
		if !state.started.Load() {
			http.Error(w, "starting", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	// Readiness probe: fails immediately during graceful shutdown or unready state
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if !state.started.Load() || state.draining.Load() {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	// Liveness probe: checks ONLY process responsiveness (never external DB/Redis)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	mux.HandleFunc("GET /v1/orders", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           mux,
		ReadHeaderTimeout: readHeaderTimeout,
	}

	// Simulate warm-up (e.g., loading routing tables or opening DB connection pool)
	go func() {
		time.Sleep(3 * time.Second)
		state.started.Store(true)
		logger.Info("service warm-up complete")
	}()

	go func() {
		logger.Info("http server listening", "addr", listenAddr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server failed", "err", err)
			os.Exit(1)
		}
	}()

	// Trap SIGTERM from kubelet (after preStop hook completes)
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	sig := <-sigCh
	logger.Info("shutdown signal received", "signal", sig.String())

	// Mark unready immediately so readinessProbe removes Pod from EndpointSlices
	state.draining.Store(true)

	ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()

	// Drain in-flight HTTP requests before exiting
	if err := srv.Shutdown(ctx); err != nil {
		logger.Error("forced shutdown after timeout", "err", err)
		os.Exit(1)
	}
	logger.Info("graceful shutdown complete")
}
```

**Banglish Explanation:** Ei Go server e 3 ta probe alada atomic flag diye cleanly handle kora hoyeche. Warm-up cholakalin `/startupz` 503 dey, tai liveness probe prematurely Pod kill kore na. Deploy er shomoy `kubelet` jokhon `SIGTERM` pathay, tokhon `state.draining.Store(true)` sathe sathe `/readyz` ke 503 kore dey ar `srv.Shutdown(ctx)` maximum 25 second wait kore in-flight request finish korar jonno (`terminationGracePeriodSeconds: 45` er moddhei, 10s `preStop` + 25s drain = 35s < 45s).

## 5. System Designer's Trade-offs

Kubernetes powerful, kintu protita project e Kubernetes neowa engineering over-engineering er classic trap. Niche orchestration options er trade-off compare kora holo:

| Dimension | Kubernetes (EKS / GKE / AKS) | AWS ECS (Fargate) | HashiCorp Nomad | Docker Compose (Single VM) | Serverless (Cloud Run / Lambda) |
|---|---|---|---|---|---|
| **Operational Complexity** | High (upgrades, CNI, RBAC, YAML) | Low-Medium (AWS-managed control plane) | Low (single binary, simple HCL) | Very Low (1 YAML file) | Minimal (no cluster or nodes) |
| **Portability / Lock-in** | High portability across clouds & on-prem | High AWS lock-in | High portability (runs VMs, binaries, containers) | Portable, single-host only | Medium-High provider lock-in |
| **Ecosystem & Extensibility** | Massive (CRDs, Operators, Gateway API, Helm) | Good AWS native integration | Smaller ecosystem | Minimal | Good for stateless HTTP/events |
| **Scale Ceiling** | 5,000+ nodes, 150,000+ Pods per cluster | Thousands of tasks | 10,000+ nodes | 1 host (vertical limit only) | Auto-scales to zero and high bursts |
| **Baseline Cost Overhead** | Control plane fee (USD 73/mo) + system Pods | Pay only for task vCPU/RAM | Low overhead | Cheapest (USD 10-50/mo VM) | Pay per request/second; pricy at steady high load |

### When to use Kubernetes
- Apnar **10+ microservices** ba multiple independent engineering squads ache jara alada namespace e independent deploy cycle chay.
- Multi-cloud portability, hybrid on-prem + cloud deployment, ba custom platform automation (Operators, GitOps with Argo CD — dekhun [Infrastructure as Code & GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops)) lagbe.
- Stateful workloads, batch ML/GPU jobs, ar long-lived web services eksathe ek consistent control plane e chalate chan.

### When NOT to use Kubernetes
- **Early-stage startup (2-5 engineers, 1 monolith):** Kubernetes maintain korte 30-40% engineering velocity waste hobe; Managed PaaS ba Cloud Run onek better ROI dey.
- **Simple CRUD app with predictable low traffic (< 500 RPS):** Ekta managed container service (AWS ECS Fargate, Google Cloud Run, Fly.io) zero control-plane upgrade headache e same reliability dey.
- **Zero dedicated DevOps/Platform capacity:** K8s minor versions protibochor 3 bar release hoy ar support window ~14 month; upgrade skip korle cluster unsupported ar insecure hoye jay.

### Pros
- **Declarative Self-Healing:** Desired state model automated crash recovery, rolling updates, ar drift correction dey.
- **Unified Infrastructure API:** Networking (Gateway API), config, secrets, storage, ar compute ek standardized API te chole.
- **Vendor-Neutral Ecosystem:** Prometheus, OpenTelemetry, Envoy, Cilium, ar Argo CD out-of-the-box integrate hoy.

### Cons
- **Steep Learning Curve & Cognitive Load:** YAML sprawl, networking layers (Pod CIDR, Service VIP, CNI, Gateway), ar subtle failure modes debug kora kothin.
- **Day-2 Operations Tax:** Cluster upgrades, `etcd` backups, node patching, ar RBAC auditing continuous effort chay.
- **Resource Overhead:** System daemons (`kubelet`, `kube-proxy`, CoreDNS, CNI, metrics agent) protita node er 10-15% CPU/RAM kheye fele.

### Alternatives
- **Google Cloud Run / AWS App Runner:** Best choice for stateless HTTP services with scale-to-zero and zero cluster management.
- **AWS ECS on Fargate:** AWS-only teams der jonno 80% of Kubernetes benefits at 20% of the operational complexity.
- **HashiCorp Nomad:** Lightweight orchestrator jekhane non-containerized binaries ar containers eksathe low overhead e chalano dorkar.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Liveness Probe Checking Downstream Databases (Cascading Restart Storm)
- **Symptom:** PostgreSQL ba Redis 8 second er jonno slow hoye gele hothat apnar pura `order-api` fleet er 40 ta Pod eksathe `CrashLoopBackOff` e chole jay ar DB recovery howar poreo 10 minute outage chole.
- **Root cause:** Engineer `livenessProbe` endpoint (`/healthz`) er bhitore `SELECT 1` DB query bosiye rekheche. DB slow holei shob Pod er liveness probe timeout hoy, `kubelet` shob Pod kill kore restart dey, ar 40 ta Pod eksathe boot hoye connection pool storm diye DB ke abar crash koray.
- **Fix:** `livenessProbe` e **shudhu** process responsiveness check korun (in-memory deadlock check). Downstream dependency check shudhu `readinessProbe` e rakhun (ba circuit breaker use korun — dekhun [Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

### Pitfall 2: Updating a ConfigMap or Secret Without Triggering Pod Rollout
- **Symptom:** Apni `kubectl apply` kore ConfigMap e `UPSTREAM_TIMEOUT_MS` 1500 theke 3000 korlen, kintu 2 ghonta poro app purono 1500ms timeout ei fail korche.
- **Root cause:** ConfigMap ta `envFrom` diye environment variable hishebe mount kora chhilo. Linux process er environment variables start howar por immutable; Kubernetes automatically running Pods restart kore na.
- **Fix:** Immutable versioned ConfigMaps (`order-api-config-v4`) use korun, othoba Pod template annotation e config hash (`config/checksum`) bosiye deploy tool (Helm/Kustomize) diye automatic rolling restart trigger korun.

### Pitfall 3: Missing Startup Probe on Slow-Booting Applications
- **Symptom:** Java Spring Boot ba Python ML service local Docker e 45 second e start hoy, kintu Kubernetes e deploy korlei 30 second por kill hoye endless `CrashLoopBackOff` e pore jay.
- **Root cause:** `livenessProbe` (`initialDelaySeconds: 10`, `periodSeconds: 10`, `failureThreshold: 3`) app boot shesh howar agei 3 bar fail hoye `kubelet` ke container kill korte bole.
- **Fix:** `startupProbe` add korun generous budget diye (e.g., `periodSeconds: 5`, `failureThreshold: 24` = 120s boot window). Startup probe pass na kora porjonto Kubernetes liveness ar readiness probe disable kore rakhe.

### Pitfall 4: Dropped Requests (502 Bad Gateway) During Rolling Deployments
- **Symptom:** `maxUnavailable: 0` set korar poreo protita deployment e 0.5% to 2% requests `502 Bad Gateway` ba `Connection reset by peer` error pay.
- **Root cause:** Pod termination asynchronous. `kube-apiserver` eki shathe `kubelet` ke Pod stop korte bole ar `kube-proxy` / Gateway controller ke `EndpointSlice` theke Pod IP remove korte bole. Apnar app jodi 50ms e `SIGTERM` peye port close kore dey, kintu Gateway er rule update hote 2 second lage, tobe oi 2 second er moddhe asha shob traffic dead Pod e giye fail korbe.
- **Fix:** Container e `lifecycle.preStop` hook (`sleep 10`) add korun, app code e `SIGTERM` e graceful HTTP drain implement korun, ar ensure korun `terminationGracePeriodSeconds > preStop + app drain timeout`.

### Pitfall 5: Committing Base64 Kubernetes Secrets to Git
- **Symptom:** Security audit ba GitHub Secret Scanning alert dey je production database password public/private Git repo te leak hoyeche.
- **Root cause:** Oneke bhabe `kind: Secret` er `data:` field encrypted, kintu sheta plain Base64 encoding (`echo <value> | base64 -d` korlei plaintext ber hoye ashe).
- **Fix:** Kkhonoi plaintext ba Base64 `Secret` YAML Git e commit korben na. Production e **External Secrets Operator (ESO)**, **Sealed Secrets**, ba **SOPS** use korun, ar cluster e `etcd` KMS Encryption at Rest enable korun.

### 1-Minute Cheat Sheet

- **Declarative Control Loop:** Kubernetes continuous reconciliation loop e `Actual State` ke `Desired State` er sathe match kore; `kube-apiserver` holo single source of truth er front door, ar `etcd` (Raft) holo state store.
- **Control Plane vs Worker Node:** Control Plane (`apiserver`, `etcd`, `scheduler`, `controller-manager`) decision ney; Worker Node (`kubelet`, `kube-proxy`, `containerd`) workload chalay.
- **Pod != Container:** Pod holo smallest unit — shared IP, network namespace, ar optional volumes; Pods ephemeral, tai production e shobshomoy **Deployment** -> **ReplicaSet** -> **Pod** hierarchy use korun.
- **Service Discovery:** `Service` stable VIP (`ClusterIP`) ar CoreDNS name (`<svc>.<ns>.svc.cluster.local`) dey; modern clusters e **EndpointSlices** ar **IPVS / eBPF** diye L4 load balancing hoy.
- **Gateway API over Ingress:** New clusters e vendor-neutral **Gateway API** (`GatewayClass` -> `Gateway` -> `HTTPRoute`) use korun — platform team `Gateway` (TLS/listeners) ar app team `HTTPRoute` (paths/weights/timeouts) own kore.
- **ConfigMaps vs Secrets:** Env var mount live-reload hoy na (Pod restart lagbe); volume mount auto-sync hoy unless `subPath` is used; Secrets are **Base64, NOT encrypted** — use KMS + External Secrets Operator.
- **Probe Separation:** `startupProbe` protects slow boots, `readinessProbe` toggles `EndpointSlice` traffic (no kill), `livenessProbe` restarts deadlocked containers (NEVER check external DBs in liveness).
- **Zero-Downtime Shutdown Formula:** `preStop` sleep (5-10s) + graceful `SIGTERM` drain + `terminationGracePeriodSeconds` > sum of both + `maxUnavailable: 0`.
- **Namespaces & Labels:** Labels + selectors loosely bind Deployments, Services, and Pods; Namespaces isolate names, RBAC, and quotas, **not** pod-to-pod network traffic by default.
- **Know When to Skip K8s:** Small team ba single monolith er jonno Managed PaaS / Cloud Run / ECS Fargate use korun; K8s shines at multi-service scale, portability, and platform automation.
