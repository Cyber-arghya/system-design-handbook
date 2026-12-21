---
title: "Backend Concurrency Models"
description: "How backend runtimes multiplex thousands of concurrent requests across OS threads, event loops, goroutines, and actors without stalling or corrupting state."
---

# Backend Concurrency Models

> Ekta 8-core server ki bhabe ekshathe 50,000 concurrent requests handle kore? Ei module e apni shikhben OS threads, Node.js event loop, Go goroutines, ar Actor model er internals — ar kon workload e kon model choose kora uchit.

**Prerequisites:** [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) · [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) · [Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)

## 1. Core Intuition & Problem Statement

Dhorun apnar 8-vCPU, 16 GB RAM server e peak hour e 4,000 RPS ashche. Proti request e PostgreSQL query (15 ms), Redis lookup (2 ms), external payment API call (80 ms), ar JSON serialization (1 ms) lage. Total latency = **98 ms**, kintu CPU actual kaj korche matro **1 ms** (~1%) — baki **97 ms** server sudhu network I/O wait korche. Server jodi blocking sequential hoy, tahole 8 cores e max throughput `8 * (1000 / 98) = 81 RPS` — 4,000 RPS er dharer kacheo jabe na.

### The Restaurant Kitchen Analogy

- **Thread-per-Request:** Proti order er jonno notun chef hire kora hoy. 5,000 order ashle 5,000 chef kitchen (RAM) bhoriye fele ar dhakka-dhakki (context switching) shuru hoy.
- **Event Loop (Node.js / Nginx):** Ekjon ultra-fast chef oven e timer set kore diye sathe sathe next order chop kore; timer bajle (I/O done) oi dish e fire ashe. Kintu shey nije 5 minute moshla batle (CPU work) puro kitchen theme jay.
- **M:N Green Threads (Go / Java Virtual Threads):** 8 jon chef (OS threads) ache ar 10,000 recipe card (goroutines) ekta smart manager (runtime scheduler) manage kore — dish oven e dhuklei chef instant next card ney.
- **Actor Model (Erlang BEAM / Akka):** Proti station er isolated workspace ar mailbox tray ache; keu onner state touch kore na, shob communication async message slip e hoy.

### Concurrency vs Parallelism

**Concurrency** holo ekshathe multiple task er progress manage kora (structure, e.g., single core e 1,000 open sockets interleave kora). **Parallelism** holo exact same instant e multiple CPU cores e multiple instruction run kora (execution).

### What Breaks Without the Right Model?

1. **The C10K Memory Wall:** Classic thread-per-request server e 10,000 concurrent connections (2 MB stack per OS thread) sudhu stack ei **20 GB RAM** kheye OOMKill hoy.
2. **Event Loop Starvation:** Node.js e ekta 120 ms sync bcrypt ba massive JSON parse chalale shob concurrent requests stall hoye p99 latency 15 ms theke 1,400 ms e jump kore.
3. **Silent Data Corruption:** Unsynchronized shared-memory balance updates e race condition hoye double-spend ghote.

Real systems e Nginx ar Node.js event loop chalay I/O gateways er jonno, Go goroutines chalay Docker/Kubernetes/Traefik e, ar WhatsApp/Discord million-level WebSockets ([Real-Time Communication](/track-02-networking/09-real-time-communication)) chalay Erlang BEAM ba Rust async runtimes e.

## 2. Architecture & Visual Diagram

Nicher diagram e 4-ta major concurrency model ki bhabe 10,000 incoming connections ke OS kernel ar CPU cores e map kore ta dekhano hoyeche.

```mermaid
flowchart TD
    Clients["Incoming Clients (10,000 Connections)"] --> LB["Load Balancer / Socket Queue"]

    subgraph TPR["1. Thread-per-Request"]
        direction TB
        T1["OS Thread 1 (1-8 MB Stack)"]
        TN["OS Thread N (Blocked on I/O)"]
    end

    subgraph EV["2. Event Loop (Node.js / libuv)"]
        direction TB
        JS["Single JS Thread (Call Stack + Microtasks)"]
        LOOP["libuv Event Loop (epoll / kqueue / IOCP)"]
        POOL["libuv Pool (Default 4 Threads: fs / dns / crypto)"]
        JS --> LOOP
        LOOP --> POOL
        POOL --> LOOP
    end

    subgraph GO["3. M:N Scheduler (Go Goroutines)"]
        direction TB
        GQ["Runnable Goroutines (2 KB Stack)"]
        SCHED["Go Scheduler (G-M-P + Netpoller)"]
        OSG["OS Threads = GOMAXPROCS (e.g. 8)"]
        GQ --> SCHED
        SCHED --> OSG
    end

    subgraph ACT["4. Actor Model (BEAM / Akka)"]
        direction TB
        MB1["Actor A Mailbox + Isolated State"]
        MB2["Actor B Mailbox + Isolated State"]
        BEAM["Preemptive Scheduler (Reductions)"]
        MB1 --> BEAM
        MB2 --> BEAM
    end

    LB --> TPR
    LB --> EV
    LB --> GO
    LB --> ACT

    TPR --> KERNEL["Linux Kernel (Scheduler + epoll + Sockets)"]
    EV --> KERNEL
    GO --> KERNEL
    ACT --> KERNEL
```

### Diagram Walkthrough

1. **Thread-per-Request:** Proti connection ekta OS thread pay; I/O wait e kernel thread ke `SLEEP` e pathiye context switch kore. 2,000–5,000 thread er por RAM ar scheduler overhead spike kore.
2. **Event Loop:** Non-blocking network sockets `epoll`/`kqueue`/`IOCP` e register thake. Single JS thread shob callback sequentially chalay, ar blocking `fs`/`dns`/`crypto` kaj 4-thread `libuv` pool e offload hoy.
3. **M:N Scheduler:** Lightweight 2 KB goroutines `GOMAXPROCS` shongkhok OS threads e multiplexed hoy; network I/O te goroutine `netpoller` e park hoy, OS thread block hoy na.
4. **Actor Model:** Shared memory nei. Proti actor private heap ar mailbox own kore; BEAM scheduler ~4,000 reductions por preempt kore fair latency guarantee kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Processes vs Threads

- **Process:** OS er resource isolation boundary — nijossho virtual address space (heap, stack, code), file descriptors, ar PID. Crash isolate thake, kintu `fork`/`exec` costly (~100–500 us) ar communication er jonno IPC (pipes, sockets, shared memory) lage.
- **OS Thread:** Ek-i process er bhitore **heap ar file descriptors share kore**, kintu nijossho **stack** (Linux default `ulimit -s` = 8 MB virtual, ~64 KB–2 MB active RSS), registers, ar program counter rakhe.
- **Context Switch Cost:** Direct register save/restore matro ~1–3 us, kintu hidden cost holo **L1/L2 CPU cache ar TLB invalidation** (10–30 us slow memory fetches). Process switch e page table (`CR3`) change howay TLB flush aro heavy.

### 3.2 Thread-per-Request, Thread Pools, & Virtual Threads

Classic Tomcat, Rails Puma, ar Apache `mpm_worker` bounded thread pool (e.g., `maxThreads=200`) use kore. Blocking syscall (`read`, JDBC) korle OS thread sleep kore.

- **Little's Law Bottleneck (`L = lambda * W`):** Downstream API 2 seconds slow hole 200 threads max `200 / 2 = 100 RPS` serve korte pare — CPU 5% idle thakleo queue overflow hoy.
- **Java 21+ Virtual Threads (Project Loom):** ~1 KB user-space virtual threads blocking I/O te OS carrier thread theke automatically unmount hoy. (Note: Java 21–23 e `synchronized` block er bhitore I/O carrier pin korto; Java 24 JEP 491 eta fix koreche, kintu native JNI calls ekhono pin kore.)

### 3.3 Event Loop & Node.js Internals (`libuv`)

Node.js non-blocking I/O chalay C library **`libuv`** diye:

1. **OS Multiplexing:** TCP/HTTP sockets non-blocking mode e `epoll_ctl` (Linux), `kqueue` (macOS/BSD), ba `IOCP` (Windows) e registered thake — zero waiting threads.
2. **The 6 `libuv` Phases:** Proti tick e run hoy: (1) **Timers** (`setTimeout`/`setInterval`), (2) **Pending Callbacks** (deferred TCP errors), (3) **Idle/Prepare** (internal), (4) **Poll** (`epoll_wait` kore ready network I/O callbacks chalay — main workhorse), (5) **Check** (`setImmediate`), (6) **Close Callbacks** (`socket.on('close')`).
3. **Microtask Priority:** Proti callback er por-e V8 completely drain kore `process.nextTick()` queue, tarpor Promise microtask queue (`.then`, `async`/`await`). Recursive `process.nextTick()` Poll phase ke forever starve kore!
4. **`libuv` Thread Pool (`UV_THREADPOOL_SIZE`):** Local file I/O (`fs`), `dns.lookup()`, `crypto.scrypt/pbkdf2`, ar `zlib` Linux e reliably async noy; egulo `libuv` er **default 4-thread pool** e chole (max 1,024). Ekshathe 20-ta `scrypt` ashle 16-ta queue te block hoy.

### 3.4 `async`/`await` Under the Hood

`async`/`await` notun OS thread banay na — eta **non-blocking state machine / continuation** er syntax:

- **JS / TypeScript:** `await` execution frame suspend kore, continuation ke Promise reaction list e attach kore, ar control event loop ke ferot dey. Resolve hole continuation **microtask queue** te schedule hoy.
- **Rust (`tokio`) / C#:** Compile-time e `async fn` zero-allocation state machine (`impl Future`) e compile hoy. Executor `poll()` kore; ready na hole `Poll::Pending` return kore `Waker` register kore, ready hole `Waker::wake()` task re-queue kore.
- **Colored Functions Hazard:** Async runtime e accidental sync blocking call (`fs.readFileSync`, `std::thread::sleep`) puro worker thread stall kore dey.

### 3.5 Goroutines & the Go Scheduler (G-M-P Model)

Go runtime **100,000+ goroutines** smoothly multiplex kore `GOMAXPROCS` OS threads e.

```mermaid
flowchart LR
    GRQ["Global Run Queue (GRQ)"]

    subgraph P1["Processor P1 (Logical Core)"]
        LRQ1["Local Run Queue (Max 256 G)"]
        G1["Running G"]
        M1["OS Thread M1"]
        LRQ1 --> G1
        G1 --- M1
    end

    subgraph P2["Processor P2 (Logical Core)"]
        LRQ2["Local Run Queue (Empty)"]
        M2["OS Thread M2 (Work Stealing)"]
        LRQ2 --- M2
    end

    NP["Netpoller (epoll / kqueue)"]

    GRQ --> LRQ1
    LRQ1 -. "Steal 50% Gs" .-> LRQ2
    G1 -. "Network I/O Wait" .-> NP
    NP -. "Socket Ready" .-> GRQ
```

1. **G-M-P Entities:** **G** (Goroutine, **2 KB** initial growable stack, ~100–200 ns user-space switch), **M** (OS thread), **P** (Logical processor + lock-free Local Run Queue of max 256 Gs; count = `GOMAXPROCS`).
2. **Work Stealing & Fairness:** M tar P er LRQ theke G pop kore (every 61 ticks GRQ check kore starvation avoid korte). P2 idle hole M2 GRQ -> Netpoller check kore, tarpor random P1 theke **50% Gs steal** kore.
3. **Netpoller vs Blocking Syscall:** Network I/O korle G **Netpoller** (`epoll`) e park hoy — M instant next G chalay. Blocking syscall (`cgo`, file I/O) 10 ms cross korle `sysmon` thread P ke M theke **handoff** kore arekta OS thread M2 ke dey.
4. **Async Preemption (Go 1.14+):** Tight CPU loop 10 ms er beshi cholle `sysmon` Unix `SIGURG` pathiye goroutine preempt kore.

### 3.6 The Actor Model

Erlang/OTP (BEAM), Elixir, Akka, ar Microsoft Orleans **zero shared mutable state** enforce kore:

- Proti actor lightweight (~2.6 KB BEAM heap), private state own kore, ar **FIFO Mailbox** theke ek shomoy ekta immutable message process kore — tai kono mutex lage na.
- **Location Transparency:** Local ar remote cluster node e message pathanor model identical.
- **Supervision Trees ("Let It Crash"):** Actor crash korle corrupted memory spread hoy na; parent supervisor clean state e restart kore.

### 3.7 CPU-Bound vs I/O-Bound Workloads

- **I/O-Bound (80–99% wait):** DB, Redis, HTTP calls. Concurrency overlaps wait time — 8 cores e 10,000–100,000 in-flight requests possible via event loops or goroutines.
- **CPU-Bound:** Video transcoding, image resizing, ML inference, Argon2/bcrypt hashing, PDF/ZIP compression. 8 cores e 8-tar beshi parallel kaj hobe na; 500 CPU threads context-switch thrashing e throughput **komiye dey**.
- **Rule:** Size CPU pools to `CPU cores` (or `cores - 1` for event loop headroom) and offload heavy CPU tasks to worker threads or async job queues ([Background Jobs & Scheduling](/track-08-async-messaging-streaming/07-background-jobs-scheduling)).

### 3.8 Race Conditions & Synchronization Primitives

- **Data Race:** Dui-ta thread ek-i memory address unsynchronized access kore (at least 1 write) — undefined behavior / crash.
- **Race Condition:** Timing-dependent logic bug even with atomic ops (check-then-act: `balance >= 100` check pass kore dui-ta thread balance minus korle negative balance). DB level e [Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking) ar multi-node e [Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks) use hoy.

| Primitive | Mechanism | Latency | Best Use Case |
|---|---|---|---|
| **Atomic / CAS** | CPU instruction (`LOCK CMPXCHG`), lock-free | ~5–20 ns | Counters, flags, metrics |
| **Mutex** | Exclusive critical section (1 holder) | ~15–50 ns (uncontended) | Multi-field struct mutations |
| **RWMutex** | Concurrent readers OR 1 exclusive writer | ~25–60 ns | 95%+ read-heavy in-memory caches |
| **Semaphore** | Up to `N` concurrent permit holders | ~30–100 ns | Capping DB / downstream API fan-out |
| **Bounded Channel** | Synchronized message pipe | ~50–150 ns | Worker pools, actor mailboxes, backpressure |

**Three Classic Hazards:** (1) **Deadlock** (circular lock wait — fix: strict canonical lock ordering, e.g., lower ID first), (2) **Lock Convoying** (never hold a mutex across network I/O; snapshot & unlock, or use striped/sharded locks), (3) **False Sharing** (two hot atomics on one 64-byte CPU cache line cause MESI invalidation storms — fix: 64-byte padding).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Bounded CPU Worker Pool in Node.js (TypeScript 20+)

Heavy CPU kaj (`scrypt`, image resize) event loop theke `worker_threads` e offload kora, bounded queue diye fast-fail backpressure (`503`) dewa ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

```ts
import { Worker } from "node:worker_threads";
import os from "node:os";

interface PendingTask<T> {
  payload: unknown;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_MAX_QUEUE = 200;
const DEFAULT_TIMEOUT_MS = 3_000;

export class CpuWorkerPool<TResult> {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly queue: PendingTask<TResult>[] = [];
  private readonly active = new Map<Worker, PendingTask<TResult>>();

  constructor(
    private readonly scriptPath: string,
    poolSize = Math.max(1, os.availableParallelism() - 1), // Reserve 1 core for event loop
    private readonly maxQueue = DEFAULT_MAX_QUEUE
  ) {
    for (let i = 0; i < poolSize; i++) this.spawnWorker();
  }

  private spawnWorker(): void {
    const worker = new Worker(this.scriptPath);
    worker.on("message", (res: TResult) => {
      const task = this.active.get(worker);
      if (!task) return;
      clearTimeout(task.timer);
      this.active.delete(worker);
      task.resolve(res);
      const next = this.queue.shift();
      next ? this.dispatch(worker, next) : this.idle.push(worker);
    });
    worker.on("error", (err: Error) => {
      const task = this.active.get(worker);
      if (task) {
        clearTimeout(task.timer);
        this.active.delete(worker);
        task.reject(err);
      }
      // Replace crashed worker to keep pool capacity intact
      this.workers.splice(this.workers.indexOf(worker), 1);
      void worker.terminate();
      this.spawnWorker();
    });
    this.workers.push(worker);
    this.idle.push(worker);
  }

  private dispatch(worker: Worker, task: PendingTask<TResult>): void {
    this.active.set(worker, task);
    worker.postMessage(task.payload);
  }

  public execute(payload: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<TResult> {
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(new Error("CPU_POOL_OVERLOADED")); // Fail fast -> HTTP 503
    }
    return new Promise<TResult>((resolve, reject) => {
      const task: PendingTask<TResult> = {
        payload,
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.queue.indexOf(task);
          if (idx !== -1) this.queue.splice(idx, 1);
          reject(new Error("CPU_TASK_TIMEOUT"));
        }, timeoutMs),
      };
      const worker = this.idle.pop();
      worker ? this.dispatch(worker, task) : this.queue.push(task);
    });
  }
}
```

**Banglish Explanation:** `os.availableParallelism() - 1` diye 1-ta core event loop er jonno free thake jate health checks ar fast I/O zero lag e chole. `maxQueue = 200` bound thakay traffic spike e OOM crash howar agei `CPU_POOL_OVERLOADED` diye fast-fail kore.

### Example 2: Bounded Semaphore Fan-Out with Context Cancellation (Go 1.22+)

Unbounded `go fetch()` downstream DB/API crash kore ar goroutine leak banay. Nicher code e buffered channel semaphore diye max concurrency cap, per-job timeout, ar lock-free `atomic.Int64` counter use kora hoyeche.

```go
package concurrency

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

const (
	DefaultMaxConcurrency = 32
	DefaultJobTimeout     = 2 * time.Second
)

type JobResult struct {
	ItemID string
	Data   string
	Err    error
}

type FetchFunc func(ctx context.Context, itemID string) (string, error)

// BatchFetch bounds parallel I/O calls via a channel semaphore and propagates cancellation.
func BatchFetch(ctx context.Context, ids []string, limit int, fetch FetchFunc) ([]JobResult, int64, error) {
	if limit <= 0 {
		limit = DefaultMaxConcurrency
	}
	results := make([]JobResult, len(ids))
	sem := make(chan struct{}, limit) // Counting semaphore
	var wg sync.WaitGroup
	var failed atomic.Int64

	for idx, id := range ids {
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			wg.Wait()
			return results, failed.Load(), fmt.Errorf("aborted: %w", ctx.Err())
		}

		wg.Add(1)
		go func(slot int, itemID string) {
			defer wg.Done()
			defer func() { <-sem }() // Guaranteed permit release

			jobCtx, cancel := context.WithTimeout(ctx, DefaultJobTimeout)
			defer cancel()

			data, err := fetch(jobCtx, itemID)
			if err != nil {
				failed.Add(1)
			}
			// Race-free without mutex: each goroutine writes to a unique slice index
			results[slot] = JobResult{ItemID: itemID, Data: data, Err: err}
		}(idx, id)
	}

	wg.Wait()
	return results, failed.Load(), ctx.Err()
}
```

**Banglish Explanation:** `sem` channel max 32 concurrent calls enforce kore; `results[slot]` pre-allocated unique index e write howay mutex lage na; `<-ctx.Done()` check thakay caller cancel hole baki goroutines spawn hoy na.

### Example 3: Lock-Free Actor Pattern in Go (Single-Owner Mailbox)

Hot mutable state (auction room, flash-sale seat count) mutex diye lock korar cheye single-owner goroutine + bounded mailbox clean ar deadlock-free.

```go
package actor

import (
	"context"
	"errors"
)

var (
	ErrMailboxFull      = errors.New("actor mailbox full")
	ErrInsufficientSeat = errors.New("insufficient seats")
)

type reserveCmd struct {
	qty   int
	reply chan error
}

type InventoryActor struct {
	mailbox chan reserveCmd
	done    chan struct{}
}

func NewInventoryActor(initialSeats, mailboxCap int) *InventoryActor {
	a := &InventoryActor{
		mailbox: make(chan reserveCmd, mailboxCap),
		done:    make(chan struct{}),
	}
	go a.loop(initialSeats)
	return a
}

func (a *InventoryActor) loop(seats int) {
	defer close(a.done)
	for cmd := range a.mailbox {
		if cmd.qty <= 0 || cmd.qty > seats {
			cmd.reply <- ErrInsufficientSeat
			continue
		}
		seats -= cmd.qty
		cmd.reply <- nil
	}
}

func (a *InventoryActor) Reserve(ctx context.Context, qty int) error {
	// Size-1 buffer ensures actor loop never blocks if caller times out
	replyCh := make(chan error, 1)
	select {
	case a.mailbox <- reserveCmd{qty: qty, reply: replyCh}:
	default:
		return ErrMailboxFull // Bounded backpressure
	}
	select {
	case err := <-replyCh:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (a *InventoryActor) Stop() {
	close(a.mailbox)
	<-a.done
}
```

**Banglish Explanation:** `seats` sudhu `loop()` stack e thakay data race impossible. Crucial detail: `replyCh` size-1 buffered — unbuffered hole caller timeout korar por actor loop `cmd.reply <- nil` e forever deadlock hoye jeto.

## 5. System Designer's Trade-offs

| Model (Examples) | Unit Memory | Switch Cost | I/O Concurrency / Node | CPU-Bound Fit | State Safety | Ops Complexity |
|---|---|---|---|---|---|---|
| **Multi-Process** (Gunicorn, PHP-FPM) | 30–150 MB | High (5–30 us, TLB) | Low (100–500) | Good (bypasses GIL) | High (isolated) | Low |
| **Thread-per-Request / Pool** (Tomcat, Puma) | 1–8 MB | Medium (1–10 us) | Medium (1k–5k) | Good | Low (manual locks) | Low–Medium |
| **Event Loop** (Node.js, Nginx, Redis) | 1–4 KB | Very Low | Very High (50k–200k+) | Poor (blocks loop) | High (single thread) | Medium |
| **M:N Green Threads** (Go, Java Virtual Threads, Tokio) | 1–4 KB | Very Low (100–200 ns) | Very High (100k–1M+) | Very Good (all cores) | Medium (channels + mutex) | Medium |
| **Actor Model** (BEAM/Elixir, Akka, Orleans) | ~2.6 KB | Very Low (preemptive) | Extreme (1M+ actors) | Weak–Moderate | Very High (no sharing) | High |

### When to Use

- **Event Loop:** I/O-heavy BFF APIs, API gateways, WebSockets jekhane per-request CPU time 5 ms er kom.
- **M:N Green Threads:** High-throughput microservices, proxies, fan-out aggregators, mixed I/O + CPU workloads needing tight p99 latency.
- **Actor Model:** Millions of stateful concurrent entities (chat rooms, game lobbies, IoT digital twins) needing fault isolation.
- **Multi-Process / Thread Pool:** Legacy monoliths, Python ML servers (GIL isolation), low-concurrency internal backends (under 200 RPS).

### When NOT to Use

- **Event Loop:** Heavy sync CPU tasks (video, ML, huge JSON/XML parsing) without dedicated worker offloading.
- **Thread-per-Request:** Long-lived idle connections (50,000+ WebSockets/SSE) — RAM burn hoy.
- **Actor Model:** Simple stateless CRUD APIs — mailbox ar supervision unnecessary overhead.
- **Async Rust / Go:** Small low-traffic prototypes where team velocity or Python data ecosystem matters more.

### Pros & Cons

- **Pros (Non-blocking / M:N):** 10x–50x higher connection density, lower cloud compute bill, clean backpressure, stable tail latency under I/O wait.
- **Cons (Non-blocking / M:N):** Harder debugging (async traces, goroutine leaks, deadlocks), subtle traps (`libuv` 4-thread bottleneck, carrier thread pinning).

### Alternatives

- **Horizontal Stateless Scaling:** More container replicas behind a load balancer — fast to ship, kintu 5x–10x beshi infra cost for I/O-bound traffic.
- **Async Queue Offloading:** Heavy jobs Kafka/SQS workers e push kora ([Async Processing Fundamentals](/track-08-async-messaging-streaming/01-async-processing-fundamentals)) jate HTTP tier ultra-light thake.
- **Serverless:** Spiky workloads e concurrency cloud runtime ke chere dewa ([Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture)), cold start ar invocation cost mene niye.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Event Loop Blocking & `libuv` Pool Exhaustion

- **Symptom:** Average latency 12 ms, kintu p99 intermittently 1,500 ms+ spike kore; Kubernetes liveness probe fail kore pod restart hoy, CPU usage 8-core node e matro 12% (1 core pegged).
- **Root Cause:** Sync CPU work (`JSON.parse` on 20 MB body, ReDoS regex, `bcrypt.hashSync`) JS thread block korche, othoba default 4-thread `libuv` pool saturated concurrent `dns.lookup()`/`fs`/`crypto` calls e.
- **Fix:** Alert on `nodejs_eventloop_lag_p99_seconds` above 50 ms ([Profiling & Performance Debugging](/track-13-observability/06-profiling-performance-debugging)). CPU work `worker_threads`/queues e shoran; `UV_THREADPOOL_SIZE` tune korun ar DNS cache korun.

### Pitfall 2: Unbounded Goroutine / Task Leaks

- **Symptom:** Memory steadily climbs hours dhore (no GC sawtooth), `go_goroutines` 500 theke 400,000 e giye OOMKill hoy.
- **Root Cause:** Unbounded `go sendLog()` calls without semaphore/timeout, othoba goroutine unbuffered channel send e forever blocked after receiver timed out.
- **Fix:** Bound every fan-out (`errgroup.SetLimit(N)` or semaphore), propagate `context` timeouts everywhere, use size-1 buffered reply channels, ar `/debug/pprof/goroutine` monitor korun.

### Pitfall 3: DB Connection Pool Starvation Under High App Concurrency

- **Symptom:** App smoothly 5,000 concurrent requests accept korche, kintu PostgreSQL e 90% requests `pool timeout after 5000ms` fail korche.
- **Root Cause:** 5,000 app tasks competing for 50 DB connections, tar moddhe kichu request DB transaction open rekhe 500 ms external HTTP call korche (idle-in-transaction).
- **Fix:** External network calls kokhono DB transaction er bhitore rakhben na; app-tier semaphore lagan ar PgBouncer transaction pooling configure korun ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)).

### Pitfall 4: Container CPU Throttling (`GOMAXPROCS` / Pool Mismatch)

- **Symptom:** Kubernetes pod e `limits.cpu: "2"`, kintu 40% avg CPU tei p99 400 ms+ ar container `nr_throttled` spiking.
- **Root Cause:** Runtime 64-core host dekhe 64 OS threads chalacche — 200 ms CFS quota matro 3 ms e burn hoye baki 97 ms kernel pod freeze kore rakhe.
- **Fix:** Match worker count to container cgroup quota (Go 1.25+ container-aware `GOMAXPROCS` or `automaxprocs`, JVM `-XX:ActiveProcessorCount`, explicit Node worker cap).

### Pitfall 5: Unbounded Actor Mailboxes & In-Memory Queues

- **Symptom:** Traffic burst e latency 30s+ jump kore ar node OOMCrash hoy.
- **Root Cause:** Producer consumer er cheye fast message pathay; unbounded mailbox RAM bhoriye GC pause baray, consumer aro slow hoy (death spiral).
- **Fix:** Every mailbox, channel, ar work queue **must be bounded** — full hole backpressure ba fast-fail `HTTP 429`/`503` apply korun ([Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure)).

### 1-Minute Cheat Sheet

- **Concurrency vs Parallelism:** Concurrency = managing many tasks via interleaving; Parallelism = running simultaneously on multiple CPU cores.
- **Process vs Thread:** Process = isolated memory (~5–30 us switch); OS Thread = shared heap + 1–8 MB stack (~1–10 us switch + cache cold penalty).
- **Thread-per-Request:** Clean blocking code up to ~1k–3k threads; Java 21+ Virtual Threads eliminate the blocking I/O wall.
- **Node.js `libuv`:** Network I/O uses `epoll`/`kqueue`/`IOCP` (non-blocking), while `fs`/`dns.lookup`/`crypto` share a **4-thread default pool** (`UV_THREADPOOL_SIZE`).
- **Microtasks Starve I/O:** `process.nextTick()` and Promise callbacks drain completely before the next event loop phase.
- **Go G-M-P Scheduler:** 2 KB growable goroutines (G) multiplex onto `GOMAXPROCS` threads (M) via logical processors (P) with 50% work stealing, netpoller, and 10 ms preemption.
- **Actor Model (BEAM / Akka):** Private state + FIFO mailbox + supervision trees ("let it crash") — unbeatable for millions of stateful sessions, overkill for basic CRUD.
- **CPU-Bound vs I/O-Bound:** I/O scales to tens of thousands of concurrent tasks; CPU scales only up to `CPU core count` — offload heavy CPU to bounded worker pools or queues.
- **Synchronization Priority:** Prefer no sharing (Actor/channels) over lock-free atomics over short-lived `Mutex`/`RWMutex` (never hold a lock across network I/O).
- **Golden Rule:** Bound every thread pool, semaphore, goroutine fan-out, and mailbox; propagate cancellation everywhere; size workers to container CPU quota, not host cores.
