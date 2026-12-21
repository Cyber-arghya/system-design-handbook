---
title: "Linux for Backend Engineers"
description: "Master Linux processes, signals, file descriptors, epoll I/O, virtual memory, OOM killer, namespaces, cgroups, and production debugging."
---

# Linux for Backend Engineers

> Production backend code cloud e ba container e choluk, shob kichur niche ekta Linux kernel thake — ei module e process, signal, file descriptor, `epoll`, memory, namespace/cgroup ar debugging er real internals shikhben.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [OSI and TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [Backend Concurrency Models](/track-10-architecture-patterns/07-backend-concurrency-models)

## 1. Core Intuition & Problem Statement

Apni Go, Node.js, Java, ba Python e darun clean backend service likhlen, local machine e shob unit test pass korlo, ar staging e load test e p99 latency chilo 25ms. Kintu production e deploy korar 15 minute por hothat alert bajlo: server `502 Bad Gateway` dicche, logs e `accept4: too many open files`, ar kichukkhon por pod `Exit Code 137` diye crash korlo. Application code e kono bug nei — problem ta holo apnar service ar tar niche thaka **Linux kernel** er moddhe mismatch.

Backend engineer ra onek shomoy OS ke ekta invisible black box vabe. Kintu protita HTTP request, database query, log write, ar container restart directly Linux kernel er system calls (syscalls) diye execute hoy. Ekta simple hotel analogy bhabun: apnar backend application holo hotel er chef, ar Linux kernel holo hotel er manager je kitchen space (virtual memory), stove (CPU time), storage pantry (page cache), order slips (file descriptors), ar fire drill evacuation (signals) control kore. Chef jodi na jane manager koto gulo order slip allow kore ba fire alarm bajle ki korbe, tahole rush hour e puro kitchen freeze hoye jabe.

Linux er core primitives na bujhle production e je real failure gulo hoy:

- **Dropped in-flight requests on deploy:** Deployment er shomoy orchestrator `SIGTERM` pathay, kintu process signal ignore korle 30 second pore `SIGKILL` diye forcefully process mere fele. Result: half-written payments ar 502 error spike.
- **Connection collapse at ~1,000 concurrent users:** Default `ulimit -n` (open file descriptor limit) onek Linux distro te matro `1024`. Protita TCP socket ar open file ekta FD ney, tai 1,000 er beshi connection aslei server notun request reject kore.
- **Mysterious latency spikes and OOM crashes:** Memory leak na thakleo container memory limit cross korle Linux **OOM Killer** silently process terminate kore dey. Abar tight CPU quota r karone average CPU 30% thakleo p99 latency 40ms theke 900ms e jump kore.
- **Container magic confusion:** Docker ar Kubernetes kono magical VM noy — egulo shudhu Linux **namespaces** (isolation) ar **cgroups** (resource limits) er upore banano abstraction.

Ei fundamentals jana thakle apni shudhu faster code likhben na, production incident e 5 minute e root cause ber korte parben — Nginx, PostgreSQL, Redis, Kafka, Docker, ar Kubernetes shob kichui ei same kernel primitives er upor chole.

## 2. Architecture & Visual Diagram

Nicher diagram e dekha jacche ekta backend application process (User Space) kibhabe system calls diye Linux Kernel er 4 ta core subsystem — Process/Signal manager, VFS/Network I/O (`epoll` + File Descriptors), Memory Manager (Virtual Memory + Page Cache + OOM Killer), ar Isolation/Resource Control (Namespaces + cgroups v2) — er sathe interact kore.

```mermaid
flowchart TB
    subgraph US["User Space (Isolated by Namespaces)"]
        APP["Backend Process (Go / Node.js / JVM)"]
        SIG["Signal Handler (SIGTERM / SIGINT)"]
        LOOP["Event Loop / Worker Pool"]
    end

    subgraph KERNEL["Linux Kernel Space"]
        PROC["Process Scheduler & Signals (PID Table)"]
        VFS["VFS & Per-Process FD Table (RLIMIT_NOFILE)"]
        EPOLL["epoll Instance (RB-Tree + Ready List)"]
        NET["TCP/IP Stack (SYN & Accept Queues)"]
        MM["Virtual Memory Manager (Page Tables & RSS)"]
        PC["Page Cache (Clean & Dirty Pages)"]
        OOM["OOM Killer (oom_score Evaluation)"]
        CG["cgroups v2 Hierarchy (cpu.max / memory.max)"]
    end

    subgraph HW["Hardware Resources"]
        CPU["CPU Cores"]
        RAM["Physical RAM"]
        DISK["NVMe / SSD Storage"]
        NIC["Network Interface (NIC)"]
    end

    APP -->|"Syscalls (read / write / epoll_wait)"| VFS
    SIG <-->|"SIGTERM / SIGKILL"| PROC
    LOOP -->|"epoll_ctl / epoll_wait"| EPOLL
    VFS --> EPOLL
    EPOLL <--> NET
    NET <--> NIC
    APP -->|"malloc / mmap"| MM
    VFS -->|"Buffered Disk I/O"| PC
    MM <--> RAM
    PC <--> RAM
    PC -->|"fsync / Writeback"| DISK
    MM -->|"Memory Exhausted"| OOM
    OOM -.->|"SIGKILL (Exit 137)"| PROC
    CG -->|"Throttle / Cap"| PROC
    CG -->|"Enforce Limit"| MM
    PROC --> CPU
```

**Diagram Walkthrough:**

1. **Boundary crossing (User Space to Kernel Space):** Apnar app direct hardware touch korte pare na. Network packet pora, file open kora, ba memory allocate korar jonno **syscall** (`read`, `write`, `accept4`, `epoll_wait`, `mmap`) diye kernel e dhukte hoy.
2. **Everything flows through FDs and `epoll`:** Socket hok ba disk file, kernel protita open resource ke ekta integer **File Descriptor (FD)** hishebe track kore. High-concurrency servers `epoll` use kore thousands of FDs monitor kore without blocking a thread per connection.
3. **RAM is shared between Process Heap and Page Cache:** Physical RAM er ekta boro ongsho Linux automatically **Page Cache** hishebe use kore disk reads accelerate korar jonno. Kintu container er `cgroups v2` limit (`memory.max`) cross korle **OOM Killer** activate hoye `SIGKILL` pathay.
4. **Containers live inside Namespaces + cgroups:** User Space er box ta dekhacche je apnar app actually host kernel e ekta normal process, kintu **Namespaces** tar visibility isolate kore ar **cgroups v2** tar CPU/RAM quota enforce kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Processes, Signals, and Graceful Shutdown

Linux e protita running program ekta **process**, jar unique integer **PID** (Process ID) thake ar kernel er `task_struct` e tar state, memory map, open FDs, ar signal handlers store kora hoy. Notun process toiri hoy `fork()` (parent er copy banay using Copy-on-Write) ar `execve()` (notun binary load kore) syscalls diye.

Process lifecycle e duita state production e khub critical:

- **Zombie Process (`Z` state):** Ekta child process terminate howar poreo tar exit status parent process `wait()` / `waitpid()` syscall diye read na kora porjonto process table e entry ta theke jay. Zombie memory khay na, kintu PID slot dokhol kore rakhe (`kernel.pid_max`, usually 32,768 ba 4,194,304). Parent mara gele orphan child gulo **PID 1** (init / systemd) er kache reparent hoy, je regularly `wait()` kore zombie reap kore. Container er moddhe jodi apnar app PID 1 hoye jay ar child reap na kore, zombie accumulate hote pare.
- **Signals:** Signals holo asynchronous software interrupts ja kernel ba onno process kono target process ke pathay.

Backend engineers der jonno 5 ta essential signal:

1. **`SIGTERM` (15):** Polite termination request. Process eta catch kore cleanup (in-flight request finish, DB connection close, buffer flush) korte pare. Kubernetes, systemd, ar Docker stop prothome `SIGTERM` pathay.
2. **`SIGINT` (2):** Interactive interrupt (`Ctrl+C` terminal theke). Local development e graceful shutdown trigger kore.
3. **`SIGKILL` (9):** Immediate kernel termination. Process eta catch, block, ba ignore korte pare na. Cleanup er kono shujog nei; exit status hoy `128 + 9 = 137`.
4. **`SIGHUP` (1):** Historically terminal hangup, kintu modern daemons (Nginx, Prometheus, HAProxy) eta use kore config hot-reload korar jonno without dropping connections.
5. **`SIGPIPE` (13):** Closed TCP socket ba pipe e write korar try korle kernel eta pathay. Unhandled thakle process crash kore — tai production servers (Go runtime, Node.js, Nginx) `SIGPIPE` ignore kore ar `EPIPE` error handle kore.

**Graceful Shutdown er Exact Timeline (Zero-Downtime Deploys):**

Kubernetes ba Load Balancer er niche deployment er shomoy shudhu `SIGTERM` catch korlei hobe na — network propagation asynchronous! Nicher sequence ta dekhen:

```mermaid
sequenceDiagram
    participant Orch as "Orchestrator (K8s / systemd)"
    participant LB as "Load Balancer / Ingress"
    participant App as "Backend Process"
    participant DB as "PostgreSQL / Redis"

    Orch->>LB: Remove pod IP from endpoint list
    Orch->>App: Send SIGTERM (T = 0s)
    App->>App: Mark /healthz/ready as 503 Unready
    Note over LB,App: Drain delay (5s) while LB updates routing table
    LB->>App: Last in-flight request arrives during propagation
    App->>App: Stop accepting new connections (server.Shutdown)
    App->>DB: Finish in-flight queries (up to 20s)
    DB-->>App: Query results returned
    App-->>LB: HTTP 200 OK sent to client
    App->>DB: Close connection pools cleanly
    App-->>Orch: Exit code 0 (before 30s grace period)
```

Dhyan din: `SIGTERM` asha ar Load Balancer er routing table update howa **parallel** e ghote. App jodi `SIGTERM` peyei 0 millisecond e listener bondho kore dey, tahole LB je request gulo next 1–3 second e pathabe shegulo `Connection Refused` (502) khabe. Tai best practice holo: readiness probe fail kora + 5 second drain wait (`preStop` hook ba in-app delay), tarpor listener stop kore 15–20 second in-flight request drain kora, ar shob sheshe exit `0` — purota `terminationGracePeriodSeconds` (default 30s) er moddhe. Eishob orchestration details ar deployments niye aro deep discussion ache [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) module e.

### 3.2 File Descriptors and `ulimit`

Linux er core philosophy: **"Everything is a file."** Regular disk file, directory, pipe, Unix domain socket, TCP/UDP network socket, ar `epoll` instance — shob kichui kernel ekta non-negative integer **File Descriptor (FD)** diye represent kore. Protita process start howar shomoy default 3 ta FD pay: `0` (`stdin`), `1` (`stdout`), ar `2` (`stderr`).

Under the hood, kernel 3 ta data structure maintain kore:
1. **Per-process FD Table:** Integer FD (`3`, `4`, `5`...) ke pointer hishebe map kore Open File Description e.
2. **System-wide Open File Table:** Current file offset, status flags (`O_NONBLOCK`, `O_APPEND`), ar inode/socket pointer hold kore.
3. **Inode / Socket Table:** Actual disk metadata ba kernel TCP socket buffers (`sk_buff`).

**Limits jevabe kaj kore:**
- **Soft limit vs Hard limit (`RLIMIT_NOFILE`):** Protita process er `soft` limit holo current enforced cap, ar `hard` limit holo ceiling ja non-root process barate pare na (soft limit ke hard limit porjonto barano jay). Default soft limit onek system e `1024` — jar mane apnar API server matro ~1,000 concurrent TCP connection handle korar porei `EMFILE (Too many open files)` throw korbe!
- **System-wide cap (`fs.file-max`):** Puro Linux host e shob process miliye total koto FDs open hote parbe. Eta hit korle kernel `ENFILE (File table overflow)` dey. Modern high-traffic server e `fs.file-max` usually `1,000,000` theke `2,000,000+` set kora hoy, ar per-process `LimitNOFILE` (systemd) set kora hoy `65,536` ba `1,048,576`.
- **Network Queues & Ephemeral Ports:** Socket open korar sathe duita critical kernel parameter jorito:
  - `net.core.somaxconn`: Listen socket er **accept queue** (completed 3-way TCP handshake) size. Old default chilo `128` (modern kernels 5.4+ e `4096`), high-burst API servers e `16384`–`65535` recommend kora hoy. Queue full hole kernel incoming ACK drop kore ba `RST` pathay (details in [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)).
  - `net.ipv4.ip_local_port_range`: Outbound connection (app theke DB, Redis, ba downstream microservice) korar shomoy Linux je ephemeral port choose kore (default `32768 60999` = ~28,231 ports). Port range `10240 65535` e barano jay, kintu real solution holo persistent connection pooling (see [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

### 3.3 `epoll` and Linux I/O Models

Apnar backend jodi 50,000 concurrent WebSocket ba HTTP keep-alive connection handle korte chay (famous **C10K / C100K problem**), tahole classical **Blocking I/O (1 thread per connection)** fail kore. Keno? Protita Linux OS thread er default user-space stack `8 MB` virtual memory ney (ar resident memory + kernel stack ~16–64 KB), plus 50,000 thread er context switching CPU cache (L1/L2/TLB) thrash kore fele.

Linux e I/O evolution 4 ta stage e esheche:

1. **Blocking I/O:** Thread `read(fd)` call kore ar kernel e sleep e chole jay jotokkhon na data ashe. Simple kintu thread count connection count er sathe linearly bare.
2. **Non-Blocking I/O (`O_NONBLOCK`):** Data na thakle `read(fd)` immediately `EAGAIN` / `EWOULDBLOCK` return kore. Loop e poll korle CPU 100% burn hoy (busy-waiting).
3. **I/O Multiplexing — `select` and `poll`:** Ekta thread e onek FD watch kora jay. Kintu `select()` e hard `FD_SETSIZE = 1024` limit ache, ar `select`/`poll` duitai protibar syscall e **puro FD array user space theke kernel space e copy kore** ar $O(N)$ linear scan kore dekhe kon socket ready. 50,000 idle connection er moddhe 10 ta active holeo kernel protibar 50,000 FD scan kore!
4. **`epoll` (Event Poll):** Linux 2.6 theke modern high-performance backend er backbone (Nginx, Redis, Node.js `libuv`, Go `netpoller`, Netty). `epoll` tin ta syscall diye kaj kore:
   - `epoll_create1(0)`: Kernel e ekta epoll instance toiri kore jar bhitore duita structure thake: ekta **Red-Black Tree** (monitored FDs, $O(\log N)$ insert/delete) ar ekta **Ready List** (doubly linked list).
   - `epoll_ctl(epfd, EPOLL_CTL_ADD, fd, event)`: Socket ta ekbari kernel er RB-tree te register kora hoy ar kernel ekta callback hook attach kore NIC interrupt path e.
   - `epoll_wait(epfd, events, maxevents, timeout)`: Jokhon NIC e packet ashe, kernel callback directly ready socket ta **Ready List** e push kore dey. `epoll_wait` shudhu oi ready list return kore — complexity **$O(K)$** where $K$ holo active connections, total $N$ er upor depend kore na!

**Level-Triggered (LT) vs Edge-Triggered (ET):**
- **Level-Triggered (default):** Socket buffer e unread data thakle protibar `epoll_wait` oi FD report korbe. Safer, bug-resistant.
- **Edge-Triggered (`EPOLLET`):** Kernel shudhu **state transition** (empty theke readable) e ekbari notify kore. Application ke mandatory non-blocking loop e `EAGAIN` pawa porjonto shob data drain korte hoy; na korle baki data hang hoye thakbe. Fewer syscalls, maximum throughput (Nginx ar Go netpoller ET use kore).

**Modern Frontier — `io_uring` (Linux 5.1+):** `epoll` shudhu network socket ar pipe er jonno non-blocking; regular disk file e `epoll` kaj kore na (always returns ready, tarpor `read()` block kore). `io_uring` user space ar kernel space er moddhe duita lock-free **ring buffers** (Submission Queue ar Completion Queue) share kore. Ekta syscall e hundred ta disk + network I/O operations batch submit kora jay, zero-copy ar true async disk I/O support shoho.

### 3.4 Virtual Memory, Page Cache, and the OOM Killer

Linux kono process ke direct physical RAM address dey na. Protita process pay ekta private **Virtual Address Space** (64-bit Linux e 128 TB user space), ja hardware **MMU (Memory Management Unit)** ar **Page Tables** (4 KB pages, ba 2 MB HugePages) diye physical RAM frames e map kore.

**Demand Paging & Memory Metrics:**
Process jokhon `malloc(1 GB)` call kore, Linux sathe sathe 1 GB physical RAM allocate kore na — shudhu virtual memory range reserve kore. Jokhon app actually kono page e first time write kore, CPU ekta **Minor Page Fault** trigger kore, ar kernel tokhon ekta physical 4 KB page allocate kore map kore dey. Disk theke page load korte hole take bole **Major Page Fault** (1000x slower, millisecond range).

Ei karone `top` ba `ps` e 3 ta alada memory metric dekha jay:
- **VSZ (Virtual Set Size):** Total virtual address space mapped (shared libraries, reserved heap, mmap files). Debugging e eta prai meaningless — ekta Go binary easily 2 GB VSZ dekhate pare jodio actual RAM use 40 MB.
- **RSS (Resident Set Size):** Actual physical RAM pages currently loaded for this process (includes shared libraries counted across processes).
- **PSS (Proportional Set Size):** Shared library memory ke process count diye vag kore actual fair RAM footprint dekhay (`/proc/<pid>/smaps_rollup`). Capacity planning er jonno PSS most accurate.

**The Page Cache (Linux er Secret Weapon):**
Linux unused physical RAM ke "wasted RAM" mone kore. Tai disk theke kono file porle (PostgreSQL table page, Kafka log segment, static asset), kernel sheta **Page Cache** e rekhe dey. Next read directly RAM theke serve hoy (~100 nanoseconds vs ~100 microseconds on NVMe — 1000x faster!).
- **Writes & Dirty Pages:** Normal `write()` syscall data disk e lekhe na; age Page Cache e likhe page take **dirty** mark kore ar immediately return kore. Kernel background threads (`writeback`) asynchronously dirty pages disk e flush kore (`vm.dirty_ratio`, `vm.dirty_background_ratio`). Database durability r jonno (WAL commit), PostgreSQL explicit `fsync()` call kore kernel ke force kore dirty pages physical disk e persist korte (see [Storage Engines: B-Tree vs LSM](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).
- **Reclaimable:** App er beshi RAM lagle kernel automatically clean Page Cache evict kore dey. Tai `free -h` te `free` column 100 MB dekhleo panic korben na — always **`available`** column dekhen!

**Swap, Overcommit, and the OOM Killer:**
- **Swap (`vm.swappiness`):** Anonymous memory (heap/stack) RAM theke disk swap space e move kora. Latency-sensitive backend services (Redis, Kafka, Kubernetes nodes, DBs) e swap off (`swapoff -a`) ba `vm.swappiness=1` rakha hoy, karon swapping p99 latency 10ms theke seconds e niye jay.
- **Overcommit (`vm.overcommit_memory`):** Default `0` (heuristic overcommit) allow kore processes total physical RAM er cheye beshi virtual memory reserve korte, karon most processes allocated memory r shob page touch kore na. Kintu shobai eksathe touch korle physical RAM (ba cgroup `memory.max`) furiye jay.
- **OOM Killer:** Memory completely exhausted hole ar page cache reclaim koreo space na paile, Linux kernel **OOM Killer** invoke kore. Kernel protita process er `oom_score` (0 to 1000, based on RAM usage percentage + `/proc/<pid>/oom_score_adj` from `-1000` to `+1000`) calculate kore ar highest score process ke **`SIGKILL` (Exit Code 137)** diye mere fele. Critical daemon (e.g., `sshd` ba `kubelet`) ke `-1000` diye protect kora hoy.

### 3.5 Namespaces and cgroups (Container Foundations)

Docker container kono miniature virtual machine noy — container er kono guest OS kernel nei. Container holo ekta regular Linux process jar upore duita kernel mechanism apply kora hoyeche (full container runtime workflow covered in [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers)):

1. **Namespaces (What a process can SEE — Isolation):**
   Kernel `clone()` / `unshare()` syscalls diye process ke global system resources er ekta isolated view dey:
   - **`pid`:** Container er bhitore app nijeke **PID 1** hishebe dekhe, host er onno process dekhte pay na (host e tar actual PID hoyto `48219`).
   - **`net`:** Nijer virtual network interface (`eth0`), IP address, routing table, `iptables`/`nftables` rules, ar port space (port `8080` duita container e clash kore na).
   - **`mnt`:** Isolated filesystem mount points (`chroot` / `pivot_root` + OverlayFS image layers).
   - **`uts`:** Isolated hostname ar domain name.
   - **`ipc`:** Isolated System V IPC ar POSIX message queues / shared memory.
   - **`user`:** Container er bhitore UID `0` (root) ke host e unprivileged UID `100000` e map kore (rootless containers security boundary).
   - **`cgroup`:** Container shudhu nijer cgroup hierarchy root dekhte pay.

2. **cgroups v2 (What a process can USE — Resource Control & Accounting):**
   Modern Linux (Ubuntu 22.04+, Debian 12+, Kubernetes 1.25+) unified **cgroups v2** (`/sys/fs/cgroup/`) use kore resource limits enforce korar jonno:
   - **CPU (`cpu.max`):** Format `$MAX $PERIOD` in microseconds, e.g., `50000 100000` mane protita 100ms period e container maximum 50ms CPU time (0.5 core) use korte parbe. Ekta 8-thread runtime jodi prothom 10ms e 5 ta core use kore 50ms quota shesh kore fele, baki **90ms pura process frozen (throttled)** thakbe! Ei throttling dekha jay `cpu.stat` er `nr_throttled` ar `throttled_usec` e.
   - **Memory (`memory.max` & `memory.high`):** `memory.high` soft throttling threshold (kernel aggressive memory reclaim start kore); `memory.max` hard cap — eta cross korle container-level **OOM Killer** trigger hoy even if host e 64 GB free RAM thake! Note: cgroup memory accounting e **Page Cache + Anonymous Heap** duitai count hoy.
   - **PIDs (`pids.max`):** Fork bomb prevent korar jonno max processes/threads limit.
   - **PSI (Pressure Stall Information):** cgroups v2 er killer observability feature (`/proc/pressure/cpu`, `/proc/pressure/memory`, `/proc/pressure/io` ar per-cgroup `cpu.pressure`, `memory.pressure`). Eta exact percentage dekhay koto time process CPU, RAM, ba Disk I/O er jonno wait kore stalled chilo (`some` vs `full`).

### 3.6 Essential Production Debugging Commands (USE Method)

Production server slow ba unresponsive hole randomly commands run korben na. Brendan Gregg er **USE Method** follow korun — protita resource (CPU, Memory, Disk, Network, FDs) er jonno 3 ta jinish check korun: **Utilization** (koto % busy), **Saturation** (queue e koto wait korche), ar **Errors** (kernel drops, OOM, timeouts).

- **System-wide 30-second pulse:** `uptime` (1/5/15 min load average — run queue + uninterruptible disk sleep `D` state tasks), `dmesg -T | tail` (kernel OOM kills, hardware errors, TCP SYN floods), `vmstat 1 5` (runnable procs `r`, blocked I/O `b`, swap in/out `si`/`so`, context switches `cs`, CPU `us`/`sy`/`id`/`wa`).
- **Memory & Process inspection:** `free -h` (`available` column check korun), `ps aux --sort=-%mem | head -n 15`, `pidstat -u -r -d 1` (per-process CPU, memory page faults, disk I/O).
- **Network & Sockets:** `ss -s` (total socket summary), `ss -tulnp` (listening TCP/UDP ports + owning PIDs), `ss -ant state established` / `state time-wait` (socket state breakdown), `ss -lnt` (`Recv-Q` vs `Send-Q` — `Recv-Q` jodi `Send-Q` er kache jay, accept queue overflow hocche!).
- **Open Files & Limits:** `cat /proc/<pid>/limits` (exact active soft/hard `Max open files`), `ls /proc/<pid>/fd | wc -l` (current open FD count), `lsof -p <pid>` (exact open files and sockets).
- **Deep Syscall & CPU Tracing:** `strace -f -c -p <pid>` (syscall frequency & time summary — note: `strace` pauses process via `ptrace`, so high-QPS production e brief sampling chara avoid korun; zero-overhead production profiling er jonno `perf` ar eBPF tools use korun — details in [Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging)).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production Go HTTP Server with Graceful Shutdown & Signal Handling

Ei Go 1.22+ server ta dekhaiche kibhabe `SIGTERM`/`SIGINT` handle korte hoy, readiness probe immediately fail korte hoy, Load Balancer routing update er jonno brief drain window rakhte hoy, ar in-flight requests cleanly finish kore exit `0` korte hoy.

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
	listenAddr         = ":8080"
	readHeaderTimeout  = 5 * time.Second
	readTimeout        = 15 * time.Second
	writeTimeout       = 15 * time.Second
	idleTimeout        = 60 * time.Second
	lbDrainDelay       = 5 * time.Second  // Wait for Load Balancer / K8s kube-proxy to remove pod
	shutdownTimeout    = 20 * time.Second // Must finish before K8s 30s terminationGracePeriodSeconds
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	var isReady atomic.Bool
	isReady.Store(true)

	mux := http.NewServeMux()
	// Readiness probe returns 503 immediately on SIGTERM so LB stops routing new traffic
	mux.HandleFunc("GET /healthz/ready", func(w http.ResponseWriter, r *http.Request) {
		if !isReady.Load() {
			http.Error(w, "shutting down", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ready"))
	})

	mux.HandleFunc("GET /api/orders", func(w http.ResponseWriter, r *http.Request) {
		// Propagate request context to downstream DB/HTTP calls so cancellations are respected
		select {
		case <-time.After(150 * time.Millisecond):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case <-r.Context().Done():
			http.Error(w, "request cancelled", http.StatusGatewayTimeout)
		}
	})

	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           mux,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
	}

	// Listen for SIGTERM (orchestrator) and SIGINT (Ctrl+C)
	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("http server starting", "addr", listenAddr, "pid", os.Getpid())
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		logger.Error("server crashed unexpectedly", "error", err)
		os.Exit(1)
	case <-sigCtx.Done():
		logger.Info("termination signal received, starting graceful drain")
	}

	// Step 1: Fail readiness probe immediately
	isReady.Store(false)

	// Step 2: Keep accepting already-routed packets while LB endpoints converge
	logger.Info("waiting for load balancer drain", "delay", lbDrainDelay.String())
	time.Sleep(lbDrainDelay)

	// Step 3: Stop accepting new connections and wait for active handlers to complete
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown timed out, forcing close", "error", err)
		_ = srv.Close()
		os.Exit(1)
	}

	// Step 4: Close DB pools / Kafka producers / telemetry exporters here
	logger.Info("server shutdown completed cleanly")
}
```

**Banglish Explanation:**
Ei pattern ta protita production microservice e thaka uchit. `SIGTERM` pawa matroi `isReady` false kore dewa hoyeche jate Kubernetes readiness probe fail kore ar pod ke Service endpoints theke shoriye dey. Tarpor `lbDrainDelay` (5s) wait kora hoyeche karon `kube-proxy` ba AWS ALB routing table update hote 1–3 second lage. Erpor `srv.Shutdown()` notun connection neya bondho kore ar existing HTTP requests complete howar jonno `20s` porjonto wait kore. Total budget `5s + 20s = 25s`, ja Kubernetes er default `30s` `SIGKILL` deadline er agei safely shesh hoy.

### Example 2: Production Linux Kernel Tuning (`sysctl`) & `systemd` cgroup v2 Service Unit

High-concurrency backend node er jonno default Linux limits onek conservative thake. Nicher `sysctl` configuration ar `systemd` service unit ta real production workloads (10,000+ concurrent connections) er jonno FD, TCP queues, swap, ar cgroup v2 memory/CPU limits configure kore.

```ini
# /etc/sysctl.d/99-backend-tuning.conf
# Apply immediately with: sudo sysctl --system

# System-wide maximum open file descriptors across all processes
fs.file-max = 2097152

# Maximum completed TCP connections waiting in the listen() accept queue
net.core.somaxconn = 32768

# Maximum half-open (SYN_RECV) connections before SYN cookies kick in
net.ipv4.tcp_max_syn_backlog = 32768
net.ipv4.tcp_syncookies = 1

# Expand ephemeral port range for outbound calls (DB, Redis, microservices)
net.ipv4.ip_local_port_range = 10240 65535

# Reduce FIN_WAIT_2 timeout from 60s to 15s to reclaim stale sockets faster
net.ipv4.tcp_fin_timeout = 15

# Allow reusing TIME_WAIT sockets for outbound connections safely (requires tcp_timestamps=1)
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_timestamps = 1

# Keep latency-sensitive app heap in RAM; only swap under extreme memory pressure
vm.swappiness = 1
```

```ini
# /etc/systemd/system/order-api.service
[Unit]
Description=Order API Backend Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=orderapi
Group=orderapi
ExecStart=/usr/local/bin/order-api

# Graceful shutdown via SIGTERM, then SIGKILL after 30s if hung
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=on-failure
RestartSec=2s

# Raise per-process RLIMIT_NOFILE soft & hard limits from 1024 to 1,048,576
LimitNOFILE=1048576

# cgroups v2 resource isolation & protection
CPUAccounting=true
CPUQuota=200%
MemoryAccounting=true
MemoryHigh=1536M
MemoryMax=2048M
TasksMax=4096

# Hardening: prevent privilege escalation & restrict filesystem writes
NoNewPrivileges=true
ProtectSystem=strict
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

**Banglish Explanation:**
Prothom config (`sysctl`) host-level kernel knobs tune kore: `fs.file-max` ar `somaxconn` baranor fole flash-sale traffic burst e TCP handshake drop hoy na, ar `vm.swappiness = 1` ensure kore je kernel unnecessarily application heap disk e swap korbe na. Ditiyo config (`systemd`) directly cgroups v2 ar `RLIMIT_NOFILE` configure kore: `LimitNOFILE=1048576` dile ar `EMFILE` error ashbe na, `MemoryHigh=1536M` soft reclaim trigger kore, ar `MemoryMax=2048M` hard cap ensure kore jate ekta leaky service puro host crash korte na pare. `NoNewPrivileges=true` ar `ProtectSystem=strict` container charao strong kernel sandboxing dey.

### Example 3: 60-Second Linux Production Incident Triage Playbook

Production alert bajle ssh/exec kore randomly guess korar bodole ei structured read-only triage commands run korun. Protita command ekta specific kernel subsystem check kore without disturbing the workload.

```bash
#!/usr/bin/env bash
# Production 60-Second Linux Triage Checklist (Safe, Read-Only)
# Usage: TARGET_PID=12345 ./triage.sh

set -euo pipefail
TARGET_PID="${TARGET_PID:-1}"

echo "=== 1. System Load & Recent Kernel Errors (OOM / SYN Flood) ==="
uptime
dmesg -T --level=err,crit,alert,emerg | tail -n 20 || true

echo "=== 2. CPU, Run Queue, Swap & Context Switches (5 samples) ==="
vmstat 1 5

echo "=== 3. Memory Overview (Check 'available', NOT 'free') ==="
free -h

echo "=== 4. Socket Summary & Listen Accept Queue Saturation ==="
ss -s
# Compare Recv-Q (current queued) vs Send-Q (somaxconn backlog limit)
ss -lnt

echo "=== 5. Top TCP Connection States (Watch for TIME_WAIT / CLOSE_WAIT leaks) ==="
ss -ant | awk 'NR>1 {print $1}' | sort | uniq -c | sort -rn

echo "=== 6. Per-Process File Descriptor Usage vs RLIMIT_NOFILE ==="
if [ -d "/proc/${TARGET_PID}" ]; then
  OPEN_FDS=$(ls "/proc/${TARGET_PID}/fd" 2>/dev/null | wc -l)
  echo "PID ${TARGET_PID} Open FDs: ${OPEN_FDS}"
  grep -E "Max open files|Max processes" "/proc/${TARGET_PID}/limits"
  echo "OOM Score: $(cat /proc/${TARGET_PID}/oom_score) (adj: $(cat /proc/${TARGET_PID}/oom_score_adj))"
fi

echo "=== 7. cgroups v2 CPU Throttling & Memory Pressure (PSI) ==="
if [ -f /sys/fs/cgroup/cpu.stat ]; then
  grep -E "nr_throttled|throttled_usec" /sys/fs/cgroup/cpu.stat || true
  cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.max 2>/dev/null || true
fi
head -n 3 /proc/pressure/cpu /proc/pressure/memory /proc/pressure/io 2>/dev/null || true
```

**Banglish Explanation:**
Ei script ta 60 second er moddhe 80% Linux production mystery solve kore dey. Step 1 `dmesg` e instantly dekhay kernel kono process OOM kill korse kina. Step 4 er `ss -lnt` e jodi dekhen `Recv-Q` barche ar `Send-Q` er shoman hoye geche, bujhben apnar app `accept()` slow korche ba `somaxconn` choto. Step 5 e jodi hazar hazar `CLOSE_WAIT` socket dekhen, tahole eta confirm **application bug** — remote client connection close kore diyeche kintu apnar code `close()` call koreni (FD leak!). Step 7 e `nr_throttled` ar PSI (`/proc/pressure/*`) dekhe instantly bujha jay container CPU/RAM quota te choke korche kina.

## 5. System Designer's Trade-offs

Linux backend design e shobcheye boro architectural trade-off hoy **I/O Concurrency Model** ar **Resource Isolation Strategy** select korar shomoy. Nicher table e Linux er 5 ta I/O model compare kora holo:

| I/O Model | Mechanism | Max Concurrent Connections | CPU & Memory Overhead | Disk I/O Support | Real-World Users |
|---|---|---|---|---|---|
| **Blocking I/O (Thread-per-Conn)** | 1 OS thread sleeps in `read()` per socket | ~1,000–5,000 | High (thread stacks + context switching) | Native blocking | Legacy Apache `prefork`, simple Java BIO |
| **`select` / `poll`** | Single thread scans all FDs linearly every call | `select`: 1,024 hard cap; `poll`: ~5,000 | High $O(N)$ copy + scan per syscall | Limited (blocks on regular files) | Legacy CLI tools, portable POSIX utilities |
| **`epoll` (Level-Triggered)** | Kernel RB-tree + ready list; notifies while data remains | 100,000–1,000,000+ | Low $O(K)$ active events; extra syscalls | Network/pipes only (disk needs thread pool) | Redis, HAProxy, Python `asyncio` |
| **`epoll` (Edge-Triggered)** | Notifies only on state change; must drain until `EAGAIN` | 1,000,000+ | Very low syscalls; high implementation complexity | Network/pipes only (disk needs thread pool) | Nginx, Go `netpoller`, Netty (Linux transport) |
| **`io_uring` (Linux 5.1+)** | Shared user/kernel lock-free ring buffers; batched async | 1,000,000+ | Lowest (near-zero syscall overhead) | True async disk + network I/O | ScyllaDB, TigerBeetle, modern PostgreSQL/Nginx modules |

### Architectural Guidance

- **When to use `epoll` (via Go runtime, Node.js `libuv`, Nginx, or Netty):** Default choice for 95% of network-bound backend services (REST/gRPC APIs, reverse proxies, chat/WebSocket gateways, connection pools) serving thousands of concurrent sockets.
- **When to use `io_uring`:** Ultra-low-latency storage engines, high-throughput NVMe databases (ScyllaDB, ClickHouse), or proxy servers pushing >1M IOPS where syscall overhead itself becomes the bottleneck.
- **When NOT to use raw `epoll` / `io_uring` directly:** Application business logic e manual `epoll` loop lekha unproductive ar bug-prone (Edge-Triggered partial reads easily cause silent hangs). Proven runtimes (Go goroutines + `netpoller`, Rust `tokio`, Java Virtual Threads) use korun jara under the hood `epoll` abstract kore.
- **When NOT to disable swap or set tight `cpu.max` limits:** Batch processing nodes ba memory-spiky analytics workers e `MemoryHigh` + controlled swap crash er cheye better; abar bursty microservices e over-aggressive Kubernetes CPU limits (`cpu.max`) unnecessary latency spikes create kore.

### Summary of Pros, Cons, and Alternatives

- **Pros of Linux-native tuning & container primitives (namespaces + cgroups v2):** Zero virtualization hypervisor tax (<1% overhead vs VMs), sub-second startup, granular per-service resource caps, rich observability via `/proc` and `/sys/fs/cgroup`, and automatic Page Cache acceleration.
- **Cons:** Shared host kernel means a kernel panic or unpatched kernel CVE affects all containers on the host; misconfigured `cgroups` (too-tight CPU quota or unawareness of Page Cache in `memory.max`) causes silent throttling or OOM kills; default distro limits (`ulimit -n 1024`) are unsafe for production.
- **Alternatives:**
  - **MicroVMs (Firecracker / Kata Containers):** Multi-tenant untrusted code execution (e.g., AWS Lambda, serverless sandboxes) e Linux namespaces er cheye stronger hardware-level isolation dorkar hole.
  - **Kernel-Bypass Networking (DPDK / XDP / eBPF):** Millions of packets per second (L4 load balancers, DDoS mitigation) handle korte kernel TCP stack er overhead bypass korar jonno (see [Network Security & DDoS](/track-12-security/08-network-security-ddos)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: `EMFILE: Too many open files` Under Traffic Spike
- **Symptom:** Traffic 1,000 concurrent users cross korlei API server logs e `accept4: too many open files` ba `EMFILE` throw kore ar notun connections fail hoy, jodio CPU 15% ar RAM 30% free.
- **Root Cause:** Default per-process soft limit `RLIMIT_NOFILE` onek Linux environment e `1024` thake. Protita incoming TCP socket, outbound DB/Redis socket, open log file, ar `epoll` FD oi same 1024 bucket share kore.
- **Fix:** Process startup unit e `LimitNOFILE=1048576` (systemd) ba container daemon config e `nofile` ulimit set korun, host e `fs.file-max` baran, ar `/proc/<pid>/limits` verify korun. Sathe `ss -ant` diye `CLOSE_WAIT` FD leak check korun.

### Pitfall 2: Exit Code 137 (`OOMKilled`) Despite Low Application Heap
- **Symptom:** Container hothat restart hoy `Exit Code 137 (OOMKilled)` diye, kintu Prometheus e Node.js heap ba JVM heap matro 60% dekhaiche.
- **Root Cause:** Linux cgroup `memory.max` shudhu app heap noy — native off-heap memory (CGO, Buffer allocations, thread stacks) ar non-reclaimable kernel memory + active Page Cache shoho count kore. Ta chara older runtimes host RAM dekhe heap size calculate korle container limit cross kore fele.
- **Fix:** `dmesg -T | grep -i oom` ba container events check korun. Runtime ke container-aware limit din (Go `GOMEMLIMIT`, Node.js `--max-old-space-size`, JVM `-XX:MaxRAMPercentage=75.0`) jate GC trigger hoy `memory.max` er ~75–80% e, ar large file streaming e unnecessary memory buffering avoid korun.

### Pitfall 3: 502 Bad Gateway Bursts on Every Deployment
- **Symptom:** Rolling deploy er shomoy 2–5 second er jonno 1%–5% requests `502 Bad Gateway` ba `Connection Reset by Peer` error dey.
- **Root Cause:** Dui ta common karone hoy: (1) Dockerfile e shell form `CMD node server.js` likhle `/bin/sh` hoy **PID 1**, ja `SIGTERM` child process e forward kore na — tai 30s pore `SIGKILL` diye app mara pore; (2) App `SIGTERM` peyei immediately socket close kore, Load Balancer routing table update howar agei.
- **Fix:** Always Dockerfile e exec form `CMD ["node", "server.js"]` (ba lightweight init like `tini`) use korun jate app PID 1 hoye `SIGTERM` pay. App er bhitore readiness probe fail kore 5s drain wait korun, tarpor graceful shutdown run korun.

### Pitfall 4: p99 Latency Spikes at Low Average CPU (cgroups CPU Throttling)
- **Symptom:** Service er average CPU utilization matro 25%, kintu p99 latency intermittently 30ms theke 400ms+ e spike kore.
- **Root Cause:** cgroups v2 `cpu.max` (Kubernetes `limits.cpu`) ekta 100ms sliding window (CFS/EEVDF period) enforce kore. Multi-threaded runtime (Go GC, JVM JIT, Node worker threads) jodi 4 cores e 25ms burst kore 100ms quota consume kore fele, kernel baki 75ms puro container freeze kore rakhe.
- **Fix:** `/sys/fs/cgroup/cpu.stat` e `nr_throttled` ar `throttled_usec` monitor korun. Go apps e `GOMAXPROCS` (automaxprocs) container CPU quota onujayi set korun, ar latency-critical services e overly tight CPU limits remove kore proper CPU requests + autoscaling use korun.

### Pitfall 5: Outbound Connection Failures (`EADDRNOTAVAIL`) from `TIME_WAIT` Exhaustion
- **Symptom:** High-QPS microservice downstream API ba database e connect korar shomoy `cannot assign requested address (EADDRNOTAVAIL)` throw kore.
- **Root Cause:** Protita outbound request e notun TCP connection khule close korle socket 60 second er jonno `TIME_WAIT` state e thake. 500 req/s e 60 second e 30,000 socket `TIME_WAIT` e jome default ephemeral port range (~28,231 ports) shesh kore dey.
- **Fix:** Protita HTTP client ar DB driver e **HTTP Keep-Alive / Connection Pooling** enable korun (eta 99% port churn eliminate kore). Secondary mitigation hishebe `net.ipv4.ip_local_port_range = 10240 65535` ar `net.ipv4.tcp_tw_reuse = 1` configure korun.

### 1-Minute Cheat Sheet

- **Signals & Shutdown:** Always handle `SIGTERM` + `SIGINT`; fail readiness probe -> wait ~5s for LB drain -> `server.Shutdown()` for in-flight requests -> exit `0` before `SIGKILL` (Exit Code `137`). Never use shell-form `CMD` in containers or PID 1 will swallow `SIGTERM`.
- **File Descriptors:** Every TCP socket and open file consumes an FD. Raise `RLIMIT_NOFILE` (`LimitNOFILE=1048576`) and `fs.file-max`; verify live limits via `/proc/<pid>/limits`.
- **TCP Queues:** Watch `ss -lnt` (`Recv-Q` vs `Send-Q`). If `Recv-Q` saturates, increase `net.core.somaxconn` and investigate slow `accept()` loops.
- **`epoll` vs `select`/`poll`:** `select` caps at 1,024 FDs and scans $O(N)$; `epoll` uses a kernel RB-tree + ready list for $O(K)$ active-event notifications (1M+ sockets). `io_uring` adds batched, true async disk + network I/O.
- **Memory & Page Cache:** Ignore `VSZ` and `free` RAM; monitor `RSS`/`PSS` and `free -h`'s **`available`** column. Linux caches disk reads in Page Cache and flushes dirty pages via writeback or explicit `fsync()`.
- **OOM Killer:** Triggered when RAM or cgroup `memory.max` is exhausted; kills highest `oom_score` process with `SIGKILL` (Exit 137). Set container-aware runtime heap ceilings (`GOMEMLIMIT`, `--max-old-space-size`, `MaxRAMPercentage`).
- **Containers = Namespaces + cgroups v2:** Namespaces (`pid`, `net`, `mnt`, `uts`, `ipc`, `user`, `cgroup`) control **visibility**; cgroups v2 (`cpu.max`, `memory.max`, `memory.high`, `pids.max`) enforce **resource limits**.
- **CPU Throttling & PSI:** Check `/sys/fs/cgroup/cpu.stat` (`nr_throttled`) and `/proc/pressure/*` (PSI) whenever p99 latency spikes despite low average CPU.
- **Socket State Clues:** High `TIME_WAIT` = missing outbound keep-alive/pooling; high `CLOSE_WAIT` = application bug failing to close sockets (FD leak).
- **60-Second Triage Order:** `uptime` -> `dmesg -T` -> `vmstat 1` -> `free -h` -> `ss -s` & `ss -lnt` -> `/proc/<pid>/limits` -> `/sys/fs/cgroup/cpu.stat` & `/proc/pressure/*`.
