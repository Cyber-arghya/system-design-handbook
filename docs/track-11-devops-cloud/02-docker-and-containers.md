---
title: "Docker & Containers"
description: "Deep dive into OCI images, OverlayFS layers, multi-stage builds, distroless security, layer caching, networking, volumes, Docker Compose, and CVE scanning."
---

# Docker & Containers

> "Amar laptop e to thik e cholche, production e keno crash korlo?" — ei classic engineering nightmare ke root theke solve korar jonno containers ar Docker er internal mechanics, production-grade build pipeline, networking, ar security hardening ei module e shikhben.

**Prerequisites:** [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) · [OSI and TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models)

## 1. Core Intuition & Problem Statement

Dhorun apnar team ekta Node.js + PostgreSQL backend service build korche. Developer A er MacBook e Node 22.11 ar OpenSSL 3.2 install kora, Developer B er Ubuntu machine e Node 20.10, ar production EC2 server e purono Debian er sathe outdated shared library `libssl.so.1.1`. Code git e push korar por staging e build fail kore, othoba production e runtime e obscure native binding crash hoy. Ei problem ke bola hoy **environment drift** ar **dependency hell**.

Purono dine er solution chilo **Virtual Machine (VM)** — proti service er jonno alada guest OS, alada kernel, ar hypervisor layer. Kintu ekta VM boot hote 30–60 second lage, idle obosthay 512 MB–2 GB RAM kheye ney, ar ekta 16 GB host e apni maximum 8–12 ta VM chalate parben. Microservices era te jokhon traffic spike korle 5 second er moddhe 20 ta notun API instance scale-out korte hoy, VM architecture tokhon khub slow ar expensive hoye jay.

**Simple Analogy:** Shipping industry er kotha bhabun. 1950 er aage proti ship e alada alada size er barrel, sack, ar wooden crate manually load korte hoto — loading e 7 din lagto, jinish bhenge jeto. Tarpor ashlo **standard intermodal shipping container**. Container er bhetore electronics thakuk ba coffee beans, bahirer dimension ar locking mechanism 100% identical. Crane, truck, ship, ar train sobai same interface diye container handle kore.

**Docker & OCI Containers** software delivery te thik ei kajtai kore. Apni application binary, runtime, system libraries, ar config sob ekta immutable artifact (**container image**) er moddhe package koren. Sei image laptop, CI runner, bare-metal server, ba Kubernetes node jekhanei run koruk — behavior bit-for-bit identical thake. Ar VM er moto alada kernel boot korar dorkar hoy na; container direct host er Linux kernel share kore, tai startup time **150–300 ms** ar memory overhead matro koyek megabyte.

### Containers Chhara Ki Break Kore

- **Non-deterministic deployments:** Staging e test kora dependency version ar production er version mismatch hoye silent runtime bugs toiri kore.
- **Slow developer onboarding:** Notun engineer join kore local e Postgres, Redis, Kafka, ar right runtime version setup kortei 2–3 din noshto kore.
- **Poor bin-packing & high cloud bills:** Ekta host e multiple service run korle port conflict, library collision, ar noisy neighbor issue dekha dey; tai team alada VM nite baddho hoy, ja compute cost 3x–5x bariye dey.
- **Slow rollback & autoscaling:** Traffic 10x barle VM image bake ar boot hote 2 minute lagle p99 latency 200 ms theke 4 second e jump kore ar SLA breach hoy.

Real-world production systems e container sob jaygay ache: stateless REST/gRPC APIs, background workers, CI build runners, local development stacks, ar [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts) er scheduling unit hishebe.

## 2. Architecture & Visual Diagram

Onek beginner mone kore Docker ekta lightweight virtual machine. Asol sattyo holo: **Linux kernel e "container" bole kono alada object nei.** Container holo Linux kernel er koyekta primitive — `namespaces` (isolation), `cgroups v2` (CPU/RAM limits), `OverlayFS` (layered filesystem), ar `seccomp`/`capabilities` (security boundary) — er combination, jeta amra [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) e details e dekhechi.

Docker engine ei kernel primitives guloke manage korar jonno modular runtime stack use kore:

```mermaid
flowchart TB
    CLI["Docker CLI / BuildKit Client"] -->|"REST API over unix socket"| DOCKERD["dockerd (Docker Daemon)"]
    DOCKERD -->|"gRPC API"| CONTAINERD["containerd (Image & Lifecycle Manager)"]
    CONTAINERD -->|"Forks shim per container"| SHIM["containerd-shim-runc-v2"]
    SHIM -->|"Spawns OCI container"| RUNC["runc (OCI Low-Level Runtime)"]

    subgraph HOST["Linux Host Kernel (Shared Across All Containers)"]
        direction TB
        NS["Namespaces: PID, NET, MNT, UTS, IPC, USER"]
        CG["cgroups v2: CPU Quota, Memory Max, PIDs Limit"]
        OVL["OverlayFS Mount: lowerdir + upperdir -> merged"]
        NET["Bridge Network: docker0 + veth pairs + iptables NAT"]
    end

    RUNC -->|"Creates isolated process"| C1["Container A (API Service, PID 1)"]
    RUNC -->|"Creates isolated process"| C2["Container B (Redis Cache, PID 1)"]
    C1 --- NS
    C1 --- OVL
    C2 --- CG
    C2 --- NET
```

### Architecture Walkthrough

1. **Client-Daemon Split:** Jokhon apni `docker run` ba `docker build` chalaben, `docker` CLI local Unix socket (`/var/run/docker.sock`) diye `dockerd` daemon ke request pathay.
2. **containerd & Shim:** `dockerd` direct container start kore na; she `containerd` ke call kore. `containerd` OCI image pull kore, filesystem unpack kore, ar proti container er jonno ekta lightweight `containerd-shim-runc-v2` process spawn kore. Shim thakar karone `dockerd` restart holeo running containers crash kore na.
3. **runc & Kernel Primitives:** `runc` Linux syscalls (`clone`, `unshare`, `pivot_root`) diye namespaces, cgroups, ar OverlayFS mount setup kore, application process ke container er `PID 1` hishebe `exec` kore, tarpor `runc` nijei exit hoye jay.
4. **Shared Kernel:** Container A ar Container B duijonei host er same Linux kernel e normal process hishebe run kore — kintu tara nijeder alada root filesystem, alada IP address, ar alada process tree dekhe.

## 3. Deep Dive & Working Mechanism

Ei section e amra container er bhetorer 7 ta critical mechanism step-by-step inspect korbo, jegulo production e image size, build speed, security posture, ar runtime stability decide kore.

### 3.1 OCI Images, Layers, and Union Filesystems (OverlayFS)

Ekta Docker image kono monolithic `.iso` file noy. OCI (Open Container Initiative) specification onujayi, ekta image tin-ta JSON/binary part niye gothito:

1. **Image Manifest (`manifest.json`):** Image er architecture (`linux/amd64`, `linux/arm64`), config blob er SHA-256 digest, ar ordered layer digests er list dhore rakhe.
2. **Image Config:** Default `ENTRYPOINT`, `CMD`, `ENV`, `USER`, `WORKDIR`, ar `ExposedPorts` er metadata thake.
3. **Read-Only Layer Tarballs (`diff_id`):** Dockerfile er proti filesystem-modifying instruction (`FROM`, `RUN`, `COPY`, `ADD`) ekta notun immutable tar archive layer toiri kore. Proti layer content-addressable — tar SHA-256 hash diye identify hoy.

Container start korar somoy Linux kernel er **OverlayFS** union filesystem sob read-only image layer ke stack kore ekta single unified directory tree banay:

- **`lowerdir`:** Image er sob read-only layers bottom-to-top stack kora thake (e.g., `layer3:layer2:layer1`). Multiple containers jodi same base image use kore (say 15 ta microservice `node:22-slim` share korche), disk ar page cache e `lowerdir` matro **ekbar** store hoy!
- **`upperdir`:** Container start hole kernel ekta empty read-write directory attach kore. Container runtime e je kono file create, modify, ba delete korle sob change sudhu `upperdir` e lekha hoy.
- **`merged`:** Eita container er unified view (`/`) — `upperdir` upore, `lowerdir` niche.
- **`workdir`:** Atomic rename ar metadata operation er jonno OverlayFS er internal scratch directory.

**Copy-on-Write (CoW) & Whiteout Mechanics:**
1. Container jodi `lowerdir` er ekta file sudhu read kore, kernel direct `lowerdir` theke serve kore — zero copy overhead.
2. Container jodi `lowerdir` er ekta 500 MB SQLite file e matro 4 KB edit kore, OverlayFS puro 500 MB file ta prothombar `lowerdir` theke `upperdir` e copy kore (**copy-up**), tarpor 4 KB modify kore. Ei karone database files kokhono container er writable layer e rakha uchit noy.
3. Container jodi `lowerdir` er kono file delete kore, `lowerdir` immutable howay file ta ashole delete hoy na; `upperdir` e same name er ekta `0/0` character device (**whiteout file**) create hoy ja `merged` view theke file ta hide kore dey.

> **Critical Insight:** Ei whiteout behavior er karone ek layer e `COPY secret.key .` kore porer layer e `RUN rm secret.key` korle secret ta image theke muche jay na! Secret tar ager `lowerdir` layer tarball e permanently theke jay, ar je keu `docker save` diye extract korte pare.

### 3.2 Multi-Stage Builds

Traditional single-stage Dockerfile e compiler (`gcc`, `go`, `tsc`), build headers, package manager cache, ar `devDependencies` sob final production image e theke jay. Result? Ekta simple 15 MB Go binary er image hoye jay **850 MB**, ar ekta TypeScript API image hoye jay **1.2 GB**.

**Multi-stage build** ekta single Dockerfile er moddhe multiple `FROM` stage define korte dey:

```mermaid
flowchart LR
    SRC["Source Code + .dockerignore"] --> BUILDER["Stage 1: Builder (node:22-bookworm, ~1.1 GB)"]
    CACHE["BuildKit Cache Mount (/root/.npm)"] -.->|"Persists across builds"| BUILDER
    BUILDER -->|"npm ci + tsc build -> dist/"| PRODDEPS["Stage 2: Prod Deps (npm ci --omit=dev)"]
    BUILDER -->|"COPY --from=builder /app/dist"| RUNTIME["Stage 3: Runtime (distroless/nodejs22, ~140 MB)"]
    PRODDEPS -->|"COPY --from=prod-deps /app/node_modules"| RUNTIME
    RUNTIME -->|"Trivy Scan + Sign"| REG["Container Registry (ECR / GHCR)"]
```

- **Stage 1 (`builder`):** Heavy SDK image use kore TypeScript compile ba Go static binary build kore (`CGO_ENABLED=0`).
- **Stage 2 (`runtime`):** Ekdom minimal base image (`distroless` ba `scratch`) theke start kore `COPY --from=builder` diye sudhu compiled binary/JS ar production dependencies copy kore.
- **Concrete Impact:** Image size **1.1 GB theke 140 MB** (Node.js) ba **850 MB theke 18 MB** (Go) te neme ashe. Registry pull time 45 second theke 2 second e neme ashe — ja Kubernetes autoscaling er cold start latency dramatically komay.

### 3.3 Non-Root Execution & Distroless Images

Default bhabe Docker container er process `UID 0` (`root`) hishebe run kore. Jodi apnar web app e RCE (Remote Code Execution) vulnerability thake ar attacker container theke kernel vulnerability diye escape korte pare, container er `UID 0` host er `UID 0` er sathe match kore jay (unless user namespaces active thake).

Production hardening er jonno 4 ta defense-in-depth layer mandatory:

1. **Non-Root User:** Runtime stage e always non-privileged numeric UID use korun (`USER 10001:10001` ba distroless er `USER nonroot`, jar UID `65532`). Numeric UID dile Kubernetes `runAsNonRoot: true` admission check username resolve na korei verify korte pare.
2. **Distroless Images:** Google er `gcr.io/distroless/*` ba Chainguard er minimal images e kono shell (`/bin/sh`, `bash`), `curl`, `apt`, `apk`, ba package manager thake na — sudhu apnar runtime (e.g., `node` binary, `glibc`, `ca-certificates`, `tzdata`) thake. Attacker RCE peleo reverse shell spawn korte ba `curl` diye malware download korte pare na.
   - Static Go/Rust binary er jonno: `gcr.io/distroless/static-debian12:nonroot` (~2.5 MB, includes `ca-certificates` ar timezone data — `scratch` er cheye better karon HTTPS calls er jonno TLS root CAs pre-installed thake).
   - Node.js er jonno: `gcr.io/distroless/nodejs22-debian12:nonroot`.
3. **Drop Linux Capabilities:** Default container e 14 ta Linux capabilities (`CAP_NET_RAW`, `CAP_CHOWN`, `CAP_SETUID` soho) thake. Runtime e `--cap-drop=ALL` diye sob drop korun; jodi low port bind korte hoy tahole sudhu `CAP_NET_BIND_SERVICE` add korun, othoba app ke port `8080` e run korun.
4. **Read-Only Root Filesystem:** `--read-only` flag (ba Kubernetes e `readOnlyRootFilesystem: true`) dile attacker runtime e filesystem e binary drop korte pare na. App er jodi temp directory lage, sudhu `/tmp` ke `tmpfs` mount hishebe din.

### 3.4 BuildKit & Layer Caching Mechanics

Docker build slow hoye jawar 90% karon holo **layer cache invalidation**. Build engine top-to-bottom instruction execute kore. Kono ekta layer er input change hole (e.g., `COPY` kora kono file er checksum change hole), **oi layer ar tar nicher SOB layer er cache invalidate hoye jay**.

**Golden Ordering Rule:** Least frequently changing instructions upore rakhun, most frequently changing instructions niche:
1. `FROM` base image (pinned by digest, changes monthly).
2. System packages installation (changes rarely).
3. Dependency manifests (`package.json`, `package-lock.json`, `go.mod`, `go.sum`) copy kore install kora (changes weekly).
4. Application source code (`COPY src/ ./src/`) ar build step (changes every commit).

**Modern BuildKit Superpowers (Default in Docker 23+):**
- **Parallel DAG Execution:** Independent build stages (e.g., frontend build stage ar backend build stage) ekshathe parallel e execute hoy. Unused stages skip hoye jay.
- **Cache Mounts (`--mount=type=cache`):** `package.json` e ekta choto package add korle `npm ci` layer invalidate hoy, kintu `--mount=type=cache,target=/root/.npm` dile downloaded tarball cache host/CI e persist kore! Ete 3 minute er clean install 15 second e shesh hoy.
- **Secret Mounts (`--mount=type=secret`):** Private npm registry token ba GitHub token build-time e `/run/secrets/npmrc` e temporarily mount hoy — final image ba layer history te 0 bytes leak hoy.
- **`.dockerignore` File:** Build start howar age Docker CLI puro build context daemon e pathay. `.dockerignore` e `.git`, `node_modules`, `dist`, `.env`, `*.log` na thakle 600 MB context upload hotei 20 second noshto hoy ar `.git` er change e cache break hoy.
- **External CI Cache (`--cache-from` / `--cache-to`):** Ephemeral GitHub Actions runner e local cache thake na. `type=gha` ba `type=registry,mode=max` use korle remote registry te intermediate layers cache hoy.

### 3.5 Container Networking & Storage Volumes

#### Container Networking Modes

Linux Network Namespace diye proti container nijessho loopback (`lo`), routing table, ar virtual Ethernet interface (`eth0`) pay. Host er sathe connect hoy ekta **`veth` pair** (virtual cable — ek matha container er `eth0`, arek matha host er Linux bridge e plug kora).

| Network Driver | How It Works | Service Discovery | Typical Use Case |
|---|---|---|---|
| **Default `bridge` (`docker0`)** | NAT via `iptables` (`172.17.0.0/16`) | IP only (NO embedded DNS) | Legacy single-container tests (avoid in prod) |
| **User-Defined `bridge`** | Isolated Linux bridge + Docker DNS at `127.0.0.11` | Automatic DNS by container/service name | Local multi-service stacks & Compose |
| **`host`** | Shares host network namespace directly (zero NAT) | Host `localhost` / ports | Ultra-low-latency proxies, high PPS workloads |
| **`none`** | Only `lo` interface, zero external NIC | None | Air-gapped batch processing, untrusted code sandbox |
| **`overlay`** | VXLAN encapsulation across multiple hosts | Distributed DNS | Multi-host Swarm clusters (Kubernetes uses CNI instead) |

**Embedded DNS Mechanism:** User-defined bridge e container er `/etc/resolv.conf` point kore `nameserver 127.0.0.11` e. Jokhon `api` container `postgres:5432` e connect korte chay, embedded DNS resolver container name ke current bridge subnet IP (`172.18.0.3`) e resolve kore — jar details [DNS Deep Dive](/track-02-networking/03-dns-deep-dive) er resolution principles follow kore.

**Port Publishing Security Trap:** `docker run -p 5432:5432 postgres` dile Docker `0.0.0.0:5432` e bind kore ar direct `iptables` `PREROUTING` rule insert kore — ja UFW/firewalld rules bypass kore database ke public internet e expose kore dite pare! Local/private service bind korte always explicit loopback din: `-p 127.0.0.1:5432:5432`.

#### Persistent Storage: Volumes vs Bind Mounts vs `tmpfs`

Container delete korle tar OverlayFS `upperdir` permanently muche jay. Stateful data persist korte ba CoW overhead avoid korte 3 dhoroner mount use hoy:

1. **Named Volumes (`pg_data:/var/lib/postgresql/data`):** Docker engine manage kore (`/var/lib/docker/volumes/`). Host OS path independent, backup/migration friendly, macOS/Windows Docker Desktop e bind mount er cheye 5x–10x faster I/O. Database data ar stateful caches er default choice.
2. **Bind Mounts (`./src:/app/src:ro`):** Host er exact directory container e mount hoy. Hot-reload local dev ar host config file inject korar jonno ideal. Security er jonno write lagbe na emon mount e always `:ro` (read-only) din.
3. **`tmpfs` Mounts (`type=tmpfs,target=/tmp,tmpfs-size=64m`):** Pure RAM-backed filesystem — disk e ek byte o lekha hoy na, container stop hole data vanish hoy. Temporary uploads, TLS session caches, ar read-only rootfs er `/tmp` directory er jonno perfect.

### 3.6 Docker Compose for Reproducible Local Dev

Real backend system e single container chalaile chole na — API server, PostgreSQL, Redis, ar background worker ekshathe lagte pare. **Docker Compose (v2, `docker compose`)** ekta declarative YAML file diye puro multi-container topology define kore.

Key production-grade Compose patterns:
- **Deterministic Startup Ordering:** Shudhu `depends_on: [postgres]` dile Compose container *start* howar sathe sathei API launch kore dey — tokhon Postgres recovery/init shesh koreni, tai API crash kore. Always `healthcheck` define kore `depends_on` e `condition: service_healthy` use korun.
- **Network Segmentation:** `frontend_net` (reverse proxy + API) ar `backend_net` (API + Postgres + Redis, `internal: true`) alada network rakhle database direct external network theke unreachable thake.
- **Resource Guardrails:** `deploy.resources.limits` diye local dev e memory leak thakle puro laptop freeze howa theke bachan.
- **Compose Profiles & Watch:** Optional tools (e.g., pgAdmin, Mailpit, Jaeger) ke `profiles: ["debug"]` e rakhun jate normal `docker compose up` lightweight thake. File sync er jonno `develop.watch` use korle macOS e slow bind mount chharai hot-reload pawa jay.

### 3.7 Image Security Scanning & Supply Chain Integrity

Base image e purono `openssl`, `glibc`, ba `zlib` thakle apnar clean application code thaka sotteo production vulnerable hoye jay. Supply chain security er deeper concepts [Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance) e cover kora ache; container workflow te 4 ta concrete control enforce korte hoy:

1. **Pin Base Images by Digest:** `FROM node:22-slim` mutable tag — upstream e silent change hole build reproducibility noshto hoy. Production Dockerfile e `FROM node:22.14.0-bookworm-slim@sha256:...` use korun ar Renovate/Dependabot diye automated PR e update korun.
2. **Automated CVE Scanning (Trivy / Grype):** Build howar por registry te push korar *aage* image scan korun. `CRITICAL` ba `HIGH` fixed CVE pele CI pipeline hard-fail korbe (`--exit-code 1`).
3. **SBOM Generation (Syft):** Proti release image er jonno Software Bill of Materials (SPDX/CycloneDX JSON) generate kore attach korun. Notun zero-day CVE (e.g., Log4Shell ba XZ Utils style) ber hole 10 second e query korte parben kon kon deployed image affected.
4. **Image Signing (Cosign / Sigstore):** Private key ba keyless OIDC diye registry te image digest sign korun, ar Kubernetes admission controller (Kyverno/OPA) diye unsigned image deploy block korun.

## 4. Practical Examples (Code / SQL / Config)

Niche 3 ta copy-pasteable, production-ready artifact dewa holo: ekta hardened multi-stage Node.js/TypeScript Dockerfile, ekta full local dev Docker Compose stack, ar ekta CI build + Trivy security scanning script.

### Example 1: Hardened Multi-Stage Dockerfile (TypeScript + Distroless + BuildKit)

Ei Dockerfile e 3 ta isolated stage ache: `builder` TypeScript compile kore, `prod-deps` sudhu runtime dependencies install kore BuildKit cache mount use kore, ar final `runtime` stage Google er non-root distroless image e matro compiled JS ar production `node_modules` copy kore.

```dockerfile
# syntax=docker/dockerfile:1.7
# Pin base images with explicit version + SHA-256 digest for reproducible builds
ARG NODE_IMAGE=node:22.14.0-bookworm-slim@sha256:6b8e04d7f328748f48f9a1f10b7d1a8d2c9c4e6b7a3f5d1e2c8b9a0f4e3d2c1b
ARG DISTROLESS_IMAGE=gcr.io/distroless/nodejs22-debian12:nonroot@sha256:a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff

# ------------------------------------------------------------------------------
# Stage 1: Compile TypeScript with devDependencies + BuildKit cache/secret mount
# ------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS builder
WORKDIR /app

# Copy only dependency manifests first to maximize Docker layer cache hits
COPY package.json package-lock.json ./

# Mount npm cache across builds and optionally inject private registry token safely
# Secret is mounted only during this RUN command and never written to any layer
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false \
    npm ci --ignore-scripts

# Copy compiler config and source code after dependencies are cached
COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Install lean production-only dependencies
# ------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./

RUN --mount=type=cache,target=/root/.npm \
    --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false \
    npm ci --omit=dev --ignore-scripts

# ------------------------------------------------------------------------------
# Stage 3: Minimal Distroless Runtime (No shell, no apt, non-root UID 65532)
# ------------------------------------------------------------------------------
FROM ${DISTROLESS_IMAGE} AS runtime
WORKDIR /app

# Runtime configuration: cap V8 heap cleanly and disable dev behaviors
ENV NODE_ENV=production \
    PORT=8080 \
    NODE_OPTIONS="--max-old-space-size=384 --enable-source-maps"

# Copy immutable build artifacts owned by nonroot (65532:65532)
COPY --from=prod-deps --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=builder --chown=65532:65532 /app/dist ./dist
COPY --chown=65532:65532 package.json ./package.json

EXPOSE 8080

# Explicitly run as non-root numeric UID for Kubernetes runAsNonRoot validation
USER 65532:65532

# Exec-form CMD ensures node runs directly as PID 1 and receives SIGTERM cleanly
# Distroless nodejs22 already sets ENTRYPOINT ["/nodejs/bin/node"]
CMD ["dist/server.js"]
```

**Keno ei structure production-ready:**
- `package.json` ar `package-lock.json` source code er *aage* copy koray code edit korleo `npm ci` layer cache hit kore.
- `--mount=type=secret` use koray private registry token kokhonoi image history ba `lowerdir` layer e leak hoy na.
- Distroless image e `/bin/sh` nei, `USER 65532:65532` non-root, ar exec-form `CMD` thakay graceful shutdown signal (`SIGTERM`) direct Node.js process e pouchay.
- Build context clean rakhte pashei ekta `.dockerignore` file rakhun (`node_modules`, `dist`, `.git`, `.env*`, `coverage`, `*.md`).

### Example 2: Production-Grade Local Dev `docker-compose.yml`

Ei Compose stack e ekta backend API, PostgreSQL 16, ar Redis 7 ache — healthcheck-driven startup ordering, network isolation, read-only root filesystem, `tmpfs`, loopback-only DB port binding, ar bounded log rotation shoho.

```yaml
name: order-service-local

services:
  api:
    build:
      context: .
      dockerfile: Dockerfile
      target: runtime
    ports:
      # Bind only to localhost so local dev service is not exposed on LAN
      - "127.0.0.1:8080:8080"
    environment:
      NODE_ENV: development
      PORT: "8080"
      DATABASE_URL: "postgres://app_user:${POSTGRES_PASSWORD:-local_dev_only}@postgres:5432/orders?sslmode=disable"
      REDIS_URL: "redis://redis:6379/0"
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    networks:
      - edge_net
      - data_net
    # Hardening parity with production Kubernetes Pod Security Standards
    read_only: true
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    tmpfs:
      - /tmp:size=64M,noexec,nosuid
    deploy:
      resources:
        limits:
          cpus: "1.0"
          memory: 512M
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    restart: unless-stopped

  postgres:
    image: postgres:16.6-alpine
    environment:
      POSTGRES_USER: app_user
      POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:-local_dev_only}"
      POSTGRES_DB: orders
    ports:
      # Loopback-only binding prevents UFW bypass exposure on public interfaces
      - "127.0.0.1:5432:5432"
    volumes:
      - pg_data:/var/lib/postgresql/data
      - ./db/init.sql:/docker-entrypoint-initdb.d/01-init.sql:ro
    networks:
      - data_net
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app_user -d orders"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s
    deploy:
      resources:
        limits:
          cpus: "1.0"
          memory: 1G

  redis:
    image: redis:7.4-alpine
    command: ["redis-server", "--appendonly", "yes", "--maxmemory", "128mb", "--maxmemory-policy", "allkeys-lru"]
    volumes:
      - redis_data:/data
    networks:
      - data_net
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 2s
      retries: 5

networks:
  edge_net:
    driver: bridge
  data_net:
    driver: bridge
    # Prevents database and Redis containers from initiating outbound internet traffic
    internal: true

volumes:
  pg_data:
  redis_data:
```

**Keno ei Compose setup reliable:**
- `postgres` ar `redis` er `healthcheck` green na howa porjonto `api` start hoy na — zero startup race condition.
- `data_net` e `internal: true` set koray DB containers internet e outbound call korte pare na, kintu `api` duita network e join koray `postgres:5432` ar `redis:6379` DNS diye connect korte pare.
- Local dev er sathe production hardening (`read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`) parity rakhle "local e chollo, prod read-only FS e crash korlo" type bug code commit korar aagei dhora pore.

### Example 3: CI Build, Trivy CVE Gate, SBOM & Cosign Verification Script

[CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines) e image registry te push howar aage automated build, cache reuse, vulnerability gating, SBOM generation, ar cryptographic signing er standard script:

```bash
#!/usr/bin/env bash
set -euo pipefail

# Immutable tag derived from Git commit SHA (never deploy mutable :latest in prod)
readonly IMAGE_REPO="ghcr.io/acme/order-api"
readonly GIT_SHA="${GITHUB_SHA:-$(git rev-parse --short=12 HEAD)}"
readonly IMAGE_TAG="${IMAGE_REPO}:${GIT_SHA}"
readonly CACHE_REF="${IMAGE_REPO}:buildcache"

echo "[1/5] Building container image with BuildKit and registry layer cache..."
docker buildx build \
  --platform linux/amd64 \
  --cache-from "type=registry,ref=${CACHE_REF}" \
  --cache-to "type=registry,ref=${CACHE_REF},mode=max" \
  --tag "${IMAGE_TAG}" \
  --load \
  .

echo "[2/5] Scanning image with Trivy (fail on fixable HIGH or CRITICAL CVEs)..."
trivy image \
  --severity HIGH,CRITICAL \
  --ignore-unfixed \
  --exit-code 1 \
  --no-progress \
  "${IMAGE_TAG}"

echo "[3/5] Generating SPDX SBOM artifact for supply-chain traceability..."
syft "${IMAGE_TAG}" -o spdx-json=sbom.spdx.json

echo "[4/5] Pushing verified image and capturing immutable digest..."
docker push "${IMAGE_TAG}"
readonly IMAGE_DIGEST="$(docker inspect --format='{{index .RepoDigests 0}}' "${IMAGE_TAG}")"
echo "Published immutable artifact: ${IMAGE_DIGEST}"

echo "[5/5] Signing image digest and attaching SBOM attestation via Cosign..."
cosign sign --yes "${IMAGE_DIGEST}"
cosign attest --yes --predicate sbom.spdx.json --type spdxjson "${IMAGE_DIGEST}"
```

**Execution flow:** Prothome `--cache-from`/`--cache-to` diye remote registry layer cache reuse kore build fast rakha hoy. Tarpor push korar *aagei* Trivy scan chaliye kono fixable `HIGH`/`CRITICAL` CVE thakle build fail kora hoy (`--exit-code 1`). Scan pass korle Syft diye SBOM banano hoy, image push kore exact `@sha256:` digest ber kora hoy, ar Cosign diye digest ar SBOM duitai cryptographically sign kora hoy.

## 5. System Designer's Trade-offs

Container adoption ar base image selection e sobcheye boro architectural trade-off holo **debuggability vs attack surface & image size**, ebong **shared-kernel density vs hardware-level isolation**.

### Base Image Strategy Comparison

| Base Image Strategy | Typical Final Size | Attack Surface (CVEs) | Shell & Debug Tools | libc Compatibility | Best For |
|---|---|---|---|---|---|
| **Full OS (`node:22-bookworm`)** | 900 MB – 1.2 GB | High (80–200+ CVEs) | Full (`bash`, `curl`, `apt`, `gcc`) | Standard `glibc` | Builder stage only; never production runtime |
| **Slim Debian (`node:22-slim`)** | 190 MB – 280 MB | Medium (15–40 CVEs) | Minimal (`sh`, `apt`) | Standard `glibc` | Apps needing native `glibc` libs or occasional shell exec |
| **Alpine (`node:22-alpine`)** | 110 MB – 160 MB | Low (0–10 CVEs) | Minimal (`ash`, `apk`) | `musl libc` (subtle DNS/perf diffs) | Lightweight containers when `musl` is thoroughly tested |
| **Distroless (`distroless/nodejs22`)** | 120 MB – 150 MB (Go: 15 MB) | Very Low (0–3 CVEs) | None (no shell, no pkg mgr) | Standard `glibc` | Production microservices (Node, Java, Python, Go) |
| **Scratch (`FROM scratch`)** | 5 MB – 20 MB | Minimal (app binary only) | None (no CA certs or tzdata) | Static binary only (`CGO_ENABLED=0`) | Static Go/Rust binaries with bundled certs or internal RPC |

> **Alpine `musl` Warning:** Onek engineer blind bhabe `alpine` choose kore karon size choto. Kintu `musl libc` er DNS resolver parallel A/AAAA query kore ebong `glibc` er memory allocator (`malloc`) theke multi-threaded workloads e slow hote pare; native C/C++ Node addons (`sharp`, `bcrypt`) prebuilt `glibc` wheel na peye source theke compile hote giye build time 5x bariye dey. Production e `glibc`-based **Distroless** ba **Debian Slim** prayi safer ar faster hoy.

### When to Use Containers

- **Stateless & horizontally scaled services:** Web APIs, gRPC microservices, background job workers, stream consumers.
- **Reproducible CI/CD & local dev:** Dev, staging, ar prod e identical binary + OS dependency guarantee korte.
- **High-density compute utilization:** Ekta VM ba bare-metal node e 20–100 ta isolated workload bin-pack kore cloud cost komate.
- **Polyglot architectures:** Ekta team Go, arekta team Python ML, arekta team Node.js chalacche — unified deployment artifact hishebe OCI image.

### When NOT to Use Standard Containers

- **Untrusted multi-tenant code execution:** Apni jodi user-submitted arbitrary code (online IDE, serverless sandbox, AI code interpreter) run koren, shared Linux kernel boundary sufficient noy — ekta kernel zero-day escape puro host compromise korbe.
- **Kernel-level customization:** Service er jodi custom Linux kernel module, specific kernel version, ba raw hardware passthrough lage, standard container kaj korbe na.
- **Simple single-binary legacy monolith on 1 static server:** Kono 1-person internal cron script er jonno full container + registry + orchestration pipeline maintain kora needless operational complexity.
- **Ultra-strict stateful database storage on unoptimized overlay:** Container er writable layer e database run kora anti-pattern; managed DB (RDS/Cloud SQL) ba carefully tuned dedicated storage volumes + Kubernetes StatefulSets dorkar.

### Pros & Cons

**Pros:**
- Sub-second startup (150–300 ms) ar negligible CPU/RAM overhead compared to VMs.
- Immutable, content-addressable OCI artifacts make rollbacks instant ([Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)).
- Universal ecosystem standard — same image local Docker Desktop, ECS, Cloud Run, ar Kubernetes sob jaygay chole.
- Layer deduplication saves gigabytes of disk and registry bandwidth across microservices.

**Cons:**
- Shared Linux kernel means weaker isolation boundary than hardware-virtualized VMs.
- Debugging distroless containers requires ephemeral debug containers (`kubectl debug`) or structured observability ([Logging](/track-13-observability/02-logging)) instead of `docker exec -it sh`.
- Poorly written Dockerfiles silently leak secrets, bloat registries, and destroy CI build speed.
- Single-host Docker has no built-in multi-node scheduling, self-healing, or zero-downtime rolling orchestration (sei jonno Kubernetes ba ECS lage).

### Alternatives

- **Virtual Machines (EC2, Compute Engine):** Stronger hardware hypervisor isolation, full custom kernel support; trade-off holo 30–60s boot time ar higher RAM overhead.
- **MicroVMs (AWS Firecracker, Kata Containers, gVisor):** Container UX er sathe VM-grade kernel isolation (~125 ms boot time, ~5 MB memory overhead). Untrusted multi-tenant workloads ar serverless platforms (AWS Lambda, Fly.io) er gold standard.
- **Serverless Functions (AWS Lambda, Cloud Functions):** Zero container/host patching overhead, scale-to-zero economics — details [Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture) e.
- **WebAssembly (WASM / WASI):** Millisecond cold starts ar capability-based sandboxing edge compute er jonno, kintu mature server ecosystem ar POSIX compatibility ekhono containers er cheye limited.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: PID 1 Zombie Processes & 10-Second Force Kills (`SIGKILL`)

- **Symptom:** Rolling deployment er somoy in-flight HTTP requests `502 Bad Gateway` return kore, ar proti container stop hote exact 10 second delay hoy.
- **Root Cause:** Dockerfile e shell form `CMD npm start` ba `CMD node dist/server.js` likhle Docker `/bin/sh -c "node dist/server.js"` ke `PID 1` hishebe start kore. `/bin/sh` OS signal forward kore na; tai `docker stop` ba Kubernetes `SIGTERM` pathale `node` process kokhonoi signal pay na. 10 second grace period shesh hole orchestrator `SIGKILL` diye process ke brutally kill kore dey, active DB transactions ar HTTP sockets mid-flight drop hoy.
- **Fix:** Always JSON exec-form use korun (`CMD ["dist/server.js"]` with `ENTRYPOINT ["/nodejs/bin/node"]`) jate app direct `PID 1` hoy, othoba `--init` (`tini`) use korun zombie child reaping er jonno. Application code e explicit `SIGTERM` handler likhe server close + connection drain korun.

### Pitfall 2: Silent OOMKill (Exit Code 137) From Host-Aware Runtimes

- **Symptom:** 512 MB container memory limit dewa sotteo traffic barlei container sudden crash kore exit code `137` (`128 + 9 SIGKILL`) niye restart hoy, kintu app logs e kono OutOfMemory error thake na.
- **Root Cause:** On-host Node.js V8, older JVM, ba Go runtime host er total physical RAM (e.g., 64 GB node) dekhe heap size auto-calculate kore, container er cgroup memory limit (`512 MB`) ignore kore. Heap 512 MB cross korar sathe sathei Linux kernel OOM killer process terminate kore dey.
- **Fix:** Always explicit runtime memory ceiling set korun cgroup limit er 70–80% e — Node.js e `NODE_OPTIONS="--max-old-space-size=384"` (512 MB container er jonno), Go 1.19+ e `GOMEMLIMIT=400MiB`, ar Java e `-XX:MaxRAMPercentage=75.0`.

### Pitfall 3: Secrets Baked Forever Into Intermediate Image Layers

- **Symptom:** Security audit e image registry theke `.env`, private SSH key, ba `NPM_TOKEN` leak dhora pore — jodio developer Dockerfile er sheshe `RUN rm -f .env ~/.npmrc` chaliechilo.
- **Root Cause:** OverlayFS layers immutable. Layer 4 e file add kore Layer 5 e delete korle sudhu whiteout marker create hoy; Layer 4 er `.tar.gz` blob e secret plain text e permanently store theke jay ar `docker history` / `docker save` diye trivial bhabe recover kora jay. Same problem hoy `ARG SECRET_KEY` use korle — `ARG` values image config metadata te plain text e lekha thake.
- **Fix:** Build-time secrets er jonno strictly BuildKit `--mount=type=secret` use korun. Runtime secrets kokhonoi image e bake korben na; environment variables ba secret volumes diye runtime e inject korun ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).

### Pitfall 4: Host Disk Exhaustion From Unbounded Container Logs & CoW Writes

- **Symptom:** Production node e `No space left on device` error ashe, notun containers schedule hote pare na, ar database crash kore — jodio app data choto.
- **Root Cause:** Docker er default `json-file` logging driver kono size limit chharai `/var/lib/docker/containers/<id>/*-json.log` e stdout/stderr write korte thake. High-traffic API 10 GB/day log korle 3 dine root disk 100% full hoye jay. Pasapashi, app jodi container er writable `upperdir` e large temp uploads ba cache write kore, host disk fill hoy ar OverlayFS performance degrade kore.
- **Fix:** Daemon config (`/etc/docker/daemon.json`) ba Compose e always log rotation enforce korun (`max-size: "10m"`, `max-file: "3"`). Temp files er jonno bounded `tmpfs` mount din, ar persistent writes named volume e rakhun.

### Pitfall 5: Broken Layer Cache & Mutable `:latest` Tag Drift

- **Symptom:** Ek line typo fix korleo CI Docker build e 6–8 minute lage, ar ekbar production e rollback korar por o purono broken code deploy hoye jay.
- **Root Cause:** Dockerfile e `COPY . .` dependency install (`npm ci` / `go mod download`) er aage likhle proti single commit e dependency layer invalidate hoy. Ar `:latest` mutable tag deploy korle cluster er duto node duita alada image digest pull korte pare, ar rollback korle konta ager version chilo seta track kora jay na.
- **Fix:** Dependency manifest copy + install sob somoy source code copy er aage rakhun, `.dockerignore` maintain korun, `--mount=type=cache` enable korun, ar production e strictly immutable Git SHA tags (`:a1b2c3d`) ba `@sha256:` digests deploy korun.

### 1-Minute Cheat Sheet

- **Containers are isolated Linux processes**, not VMs: they share the host kernel via `namespaces` (visibility), `cgroups v2` (CPU/RAM caps), and `OverlayFS` (layered CoW filesystem).
- **Never delete secrets in a later layer:** OverlayFS deletion creates whiteout markers while leaving original blobs intact; use BuildKit `--mount=type=secret` for build secrets and runtime injection for app secrets.
- **Always use multi-stage builds:** Keep compilers, SDKs, and `devDependencies` in builder stages; copy only compiled binaries/runtime artifacts into minimal runtime stages (cuts image size 5x–50x).
- **Harden the runtime stage:** Use Distroless or slim base images pinned by `@sha256:` digest, run as numeric non-root `USER`, enable `readOnlyRootFilesystem`, and drop all Linux capabilities (`--cap-drop=ALL`).
- **Optimize layer caching:** Order Dockerfile instructions from least-changed to most-changed, maintain a strict `.dockerignore`, and use BuildKit `--mount=type=cache` plus registry caching in CI.
- **Use exec-form `ENTRYPOINT`/`CMD`:** Avoid shell form (`CMD npm start`) so your app runs as `PID 1`, receives `SIGTERM` immediately, and drains connections gracefully instead of waiting 10s for `SIGKILL`.
- **Size runtime memory to cgroups:** Set `NODE_OPTIONS=--max-old-space-size`, `GOMEMLIMIT`, or `-XX:MaxRAMPercentage` to 70–80% of the container memory limit to avoid silent Exit Code 137 OOMKills.
- **Understand network & volume primitives:** Use user-defined bridge networks for automatic embedded DNS (`127.0.0.11`), bind local dev ports to `127.0.0.1`, use named volumes for DB state, and `tmpfs` for ephemeral scratch writes.
- **Make local dev deterministic with Compose:** Pair `healthcheck` with `depends_on: condition: service_healthy`, isolate DBs on `internal: true` networks, and match production security flags locally.
- **Gate the supply chain in CI:** Scan every image with Trivy/Grype (`--exit-code 1` on fixable `HIGH`/`CRITICAL` CVEs), generate an SPDX SBOM with Syft, and sign immutable digests with Cosign before deployment.
