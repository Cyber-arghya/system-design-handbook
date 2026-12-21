---
title: "Profiling & Performance Debugging"
description: "CPU and memory profiling, flame graphs, Go pprof, Node.js profiling, Pyroscope continuous profiling, eBPF, and systematic performance debugging."
---

# Profiling & Performance Debugging

> Metrics bole day service slow, tracing bole day kon microservice slow — kintu **profiling** bole day exact kon line of code CPU burn korche ba memory leak korche. Ei module e amra CPU/memory profiling, flame graphs, Go `pprof`, Node.js profiling, Pyroscope continuous profiling, eBPF observability, ar systematic performance debugging method shikhbo.

**Prerequisites:** [Observability Fundamentals](/track-13-observability/01-observability-fundamentals) · [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) · [Distributed Tracing](/track-13-observability/04-distributed-tracing) · [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)

## 1. Core Intuition & Problem Statement

Dhorun apnar checkout microservice er p99 latency hothat 120ms theke 1.8s e jump korlo, ar Kubernetes pod gulo protidin 4 ghonta por por `OOMKilled` (exit code 137) hoye restart hocche. Apni [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus) dashboard khulen: CPU 95% pegged, RSS memory continuously barche. Apni [Distributed Tracing](/track-13-observability/04-distributed-tracing) open koren: `POST /api/v1/checkout` span er moddhe `PricingService.CalculateDiscount` span ta 1.4 seconds nicche. Kintu er pore? Span er bhitore 300 line business logic, regex parsing, JSON serialization, ar mutex lock ache — exact kon function ba memory allocation culprit, ta logs, metrics, ba traces konotai bolte parbe na.

Ekhanei **profiling** (observability er 4th pillar) ashe.

### Simple Analogy: CCTV vs. Stop-Motion X-Ray

Metrics holo ekta factory er speedometer ar temperature gauge ("machine gorom hoye geche"). Traces holo conveyor belt er barcode scanner ("Station 3 e parcel 40 second atke chilo"). Ar **profiling** holo Station 3 er opor bosano high-speed camera ja proti 10 millisecond e snapshot ney: worker ki boltu tighten korche, naki tool khuje pacche na, naki onno worker er jonno wait korche.

### What Breaks Without Profiling

1. **Guesswork-Driven Optimization (Cargo Cult Tuning):** Profiling chara engineers onuman kore cache add kore, worker pool baray, ba database index change kore. Real bottleneck jodi JSON unmarshaling ba regex backtracking hoy, tahole database scale koreo latency 1ms kombe na — shudhu cloud bill 3x barbe.
2. **Silent Memory Leaks & Crash Loops:** Staging e 10 minute load test e choto leak dhora pore na, kintu production e 12 ghonta por container OOMKill khay. Continuous profiling chara crash howar ager heap state pawa impossible.
3. **Hidden Tail Latency (p99 Spikes):** Average CPU 35% thakleo ekta single-threaded event loop block (Node.js) ba Stop-The-World (STW) garbage collection pause (Go/JVM) p99 latency ke 50ms theke 900ms e niye jete pare. [Performance, Latency & Throughput](/track-01-foundations/03-performance-latency-throughput) e amra dekhechi tail latency kibhabe user experience nosto kore.
4. **Cloud Cost Bleed:** Boro fleet (e.g., 500 pods) e ekta inefficient `fmt.Sprintf` ba repeated `RegExp` compilation 25% extra CPU kheye felte pare — bochore lakho dollar waste.

Real-world production systems e Google (Google-Wide Profiling / GWP), Meta (Strobelight), Uber, ar Grafana Labs sobai always-on continuous profiling chalay jate code-level regression deploy howar koyek minute er moddhei dhora pore.

## 2. Architecture & Visual Diagram

Modern production profiling architecture dui bhabe kaaj kore: language-native runtime profilers (jemon Go `pprof` ba Node.js V8 Inspector) ebong kernel-level **eBPF continuous profiling** (jemon Grafana Alloy + Pyroscope). Niche ekta production-grade continuous profiling & correlation pipeline dekhano holo.

```mermaid
flowchart LR
    subgraph Node["Kubernetes Worker Node"]
        AppGo["Go Service (pprof / SDK)"]
        AppNode["Node.js Service (V8 Inspector)"]
        Kernel["Linux Kernel (perf_event + eBPF)"]
        Agent["Grafana Alloy (eBPF + Scrape Agent)"]
        AppGo -->|"Push / Scrape pprof"| Agent
        AppNode -->|"V8 CPU / Heap Profiles"| Agent
        Kernel -->|"19Hz Stack Samples + DWARF Symbols"| Agent
    end

    subgraph Backend["Observability Storage Backend"]
        Pyroscope["Grafana Pyroscope (Profile Store)"]
        Prom["Prometheus (Metrics)"]
        Tempo["Tempo / Jaeger (Traces)"]
    end

    subgraph UI["Engineer Investigation Workflow"]
        Grafana["Grafana UI (Flame Graphs + Diff View)"]
    end

    Agent -->|"gRPC / HTTP Profiles + Pod Labels"| Pyroscope
    Pyroscope --> Grafana
    Prom -->|"CPU / RSS Anomaly Alert"| Grafana
    Tempo -->|"Span-to-Profile Link (profile_id)"| Grafana
```

### Architecture Walkthrough

1. **Dual Collection Path:** Go service gulo lightweight push SDK (`pyroscope-go`) ba scrape endpoint diye detailed runtime profiles (CPU, heap, goroutines, mutex) pathay. Pasapashi node-level **Grafana Alloy** DaemonSet Linux kernel er `perf_event_open` ar eBPF program attach kore kono code change charai sob container (Go, Node.js, Rust, C++, Python) er CPU stack sample kore (typically 19Hz — prime number jate periodic timer er sathe lockstep bias na hoy).
2. **Symbolization & Labeling:** Raw memory addresses (e.g., `0x55a8f1c2`) ke agent ba backend binary symbol table (ELF/DWARF, Go pclntab, V8 perf map) diye human-readable function name e convert kore ebong Kubernetes metadata (`service`, `pod`, `namespace`, `git_sha`) attach kore.
3. **Triangulation in Grafana:** Alert ashe Prometheus theke ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)), engineer trace open kore slow span identify kore, ar direct link click kore oi exact 15-second window er **Flame Graph** ar **Differential Flame Graph** (before vs. after deploy) dekhe root cause pin-point kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Sampling vs. Instrumentation Profiling

Profiler build korar duita fundamental approach ache:

1. **Instrumentation Profiling:** Compiler ba runtime prottek function entry ar exit e timer hook inject kore. Ete exact call count ar nanosecond duration pawa jay, kintu overhead **10%–300%** porjonto hote pare. Choto hot-loop function (e.g., 5ns helper called 10 million times/sec) e instrumentation timer call nijei function er cheye 10x besi time ney — etake **Observer Effect** bole. Production e full instrumentation kokhono chalano uchit na.
2. **Statistical Sampling Profiling:** OS timer (`SIGPROF` signal ba hardware PMU interrupt via `perf_event`) fixed interval e (e.g., Go `pprof` e 100Hz = every 10ms; eBPF continuous profiling e 19Hz = every ~52ms) running thread ke interrupt kore current call stack record kore. Overhead matro **0.5%–2% CPU**. Statistical law onujayi, je function 40% CPU khacche, 30 second e 3,000 samples nile tar pray ~1,200 ta sample oi function er stack e porbe.

### 3.2 CPU Profiling: On-CPU vs. Off-CPU

CPU profiler sudhu **On-CPU** time dekhe — mane thread jokhon actually CPU core e instructions execute korche. Kintu ekta HTTP handler jodi 500ms ney ar CPU profile e matro 12ms dekhay, tahole baki 488ms kothay gelo?

Seta holo **Off-CPU** time: thread scheduler theke blocked hoye sleep korche:
- **Mutex / Lock Contention:** Onno goroutine ba thread er lock release howar wait (Go `mutex` profile).
- **Network / Disk I/O Wait:** PostgreSQL query response, Redis round-trip, ba disk `fsync` wait (Go `block` profile ba eBPF `sched_switch` off-CPU profiler).
- **CPU Throttling (CFS Quota):** Container Kubernetes CPU limit (e.g., `limits.cpu: 500m`) cross korle Linux Completely Fair Scheduler (CFS) thread ke runnable thaka sotteo next 100ms period porjonto pause kore rakhe (`nr_throttled` metric baray).

Golden rule: CPU high + latency high hole **On-CPU profile** dekhen; CPU low + latency high hole **Off-CPU / Block / Mutex / Trace** dekhen.

### 3.3 Memory Profiling: Allocations, Live Heap & GC Pressure

Memory profiling e duto distinct view thake, ar duto gulie fela common junior mistake:

- **`inuse_space` / `inuse_objects` (Live Heap):** Garbage Collector (GC) run korar poreo ekhono je memory live ache (reachable from GC roots: globals, stack variables, active closures). **Memory leak** khujte eta lagbe.
- **`alloc_space` / `alloc_objects` (Cumulative Allocations):** Process start howar por total koto byte allocate hoyeche — jodio 99% short-lived ar GC diye free hoye geche. High `alloc_space` (e.g., 500 MB/sec per pod) mane **GC Pressure**: CPU er 30%–40% business logic er bodole Garbage Collector mark-and-sweep kortei khoroch hoye jacche, ar tail latency spike korche.

Go runtime memory profiling e default sampling rate `runtime.MemProfileRate = 512 * 1024` (proti 512 KB allocation e average ekta sample). Node.js (V8) e sampling heap profiler Poisson distribution use kore default 512 KB interval e allocate howa object track kore without freezing the event loop.

### 3.4 Reading Flame Graphs & Differential Flame Graphs

Brendan Gregg er invented **Flame Graph** holo hazar hazar stack trace ke ekta visual chart e compress korar best way. Flame graph porar 4 ta strict rules:

1. **Y-Axis = Call Stack Depth:** Niche caller (e.g., `main` -> `http.ServeHTTP`), opore callee (leaf function ja actually CPU te cholche). (Grafana Pyroscope ar Chrome DevTools default e **Icicle Graph** dekhay — ulto, root opore ar leaf niche — concept exact same.)
2. **X-Axis = Total Sample Proportion (Alphabetical, NOT Time!):** Bam theke dane time cholche na! Frame gulo alphabetically sort kora thake jate identical stack frames merge hoye boro horizontal bar toiri kore.
3. **Width = Resource Cost:** Ekta box joto boro (wide), sei function + tar children toto besi CPU/memory khacche. **Wide flat plateaus** (choura chhad) khujun — mane oi leaf function nijei heavy kaj korche (self time high), kono child ke call na korei.
4. **Colors Are Usually Cosmetic:** Standard flame graphs e warm colors (red/orange/yellow) random ba package-wise dewa hoy contrast er jonno; color mane "hot/bad" na — **width** mane hot! Exception holo **Differential Flame Graph**, jekhane blue = baseline theke kom resource (improvement) ar red = baseline theke besi resource (regression).

```text
Flame Graph Reading Example (CPU Profile, 100% = 4,000 samples):

|             json.Unmarshal (38%)             | regex.Compile (24%) | crypto.SHA256 (12%) |
|        OrderHandler.ParseBody (40%)          |  Validator (26%)    |   AuthCheck (15%)   |
|                        http.HandlerFunc.ServeHTTP (85%)                                  |
|                                   runtime.goexit (100%)                                  |
```

Ekhane `regex.Compile` ekta wide plateau: `Validator` prottek HTTP request e regex compile korche instead of package-level `regexp.MustCompile`! Ekta 2-line fix e 24% fleet CPU save hoye jabe.

### 3.5 Go `pprof` vs. Node.js V8 Profiling Internals

Duto ecosystem er runtime model ([Backend Concurrency Models](/track-10-architecture-patterns/07-backend-concurrency-models)) alada, tai profiling mechanics o alada:

#### Go (`runtime/pprof` & `net/http/pprof`)
Go built-in low-overhead profiler dey kono third-party agent charai:
- **`profile` (CPU):** `SIGPROF` 100Hz sampling (30s default capture).
- **`heap` / `allocs`:** Live objects (`inuse_space`) vs. total allocations (`alloc_space`).
- **`goroutine`:** Sob active goroutine er stack dump. 500 goroutine theke 50,000 e gele goroutine leak confirm!
- **`block`:** Goroutine channel send/receive ba `select` e koto nanosecond block chilo (`runtime.SetBlockProfileRate(1)` ba sampling rate set korte hoy).
- **`mutex`:** `sync.Mutex` / `sync.RWMutex` lock contention (`runtime.SetMutexProfileFraction(5)` mane 1 in 5 contention events record korbe).
- **`trace` (`runtime/trace`):** Execution tracer ja goroutine scheduling, GC STW pauses, syscall latency microsecond timeline e dekhay (`go tool trace`).

#### Node.js (V8 Engine)
Node.js single-threaded JavaScript Event Loop + libuv thread pool er opor chole:
- **Event Loop Lag Monitoring:** CPU heavy synchronous code (e.g., `JSON.parse` on 50MB payload, synchronous `bcrypt`, catastrophic regex) Event Loop block korle sob concurrent HTTP requests freeze hoye jay. `perf_hooks.monitorEventLoopDelay()` diye p99 event loop lag track kora mandatory (healthy < 10ms; > 50ms mane blocking code ache).
- **V8 Sampling CPU Profiler (`--cpu-prof` / `inspector`):** V8 internal sampler thread diye JS + C++ native frames capture kore `.cpuprofile` format e (Chrome DevTools, Speedscope, ba `0x` diye flame graph dekha jay).
- **V8 Sampling Heap Profiler vs. Full Heap Snapshot:**
  - `HeapProfiler.startSampling` (low overhead, ~1–2% CPU) production e safe — allocation flame graph dey.
  - `HeapProfiler.takeHeapSnapshot` full GC trigger kore ar heap serialize kore — 2GB heap er jonno **5–15 seconds process freeze** ar temporary 2x RAM spike hoy! Tai full snapshot sudhu isolated canary pod ba traffic drained instance e niben.

### 3.6 Memory Leak Hunting: Step-by-Step Methodology

Memory leak bolte bojhay garbage-collectable na howa unnecessary references, jar fole heap baseline time er sathe continuously bare (classic **sawtooth pattern** healthy GC; **upward staircase pattern** = leak).

1. **Confirm Real Leak vs. RSS Caching:** Go runtime OS ke unused memory immediately ferot na diye `MADV_FREE` / `MADV_DONTNEED` lazy release kore; Linux container memory metric e `container_memory_working_set_bytes` dekhun (page cache exclude kore), ar runtime metric e `go_memstats_heap_inuse_bytes` ba V8 `heapUsed` (post-GC) dekhun.
2. **Differential Heap Comparison (The Golden Technique):**
   - **Go:** Service warm up howar por (t = 10 min) `heap_t1.pb.gz` nen. 30–60 minute traffic er por `heap_t2.pb.gz` nen. Run korun: `go tool pprof -http=:8080 -base heap_t1.pb.gz heap_t2.pb.gz`. Sudhu je allocation gulo `t1` theke `t2` te bereche seguloi dekhabe!
   - **Node.js (3-Snapshot Technique):** Traffic drained staging/canary pod e: Snapshot 1 (baseline) -> 1000 requests send korun -> Snapshot 2 -> aro 1000 requests send korun -> Snapshot 3. Chrome DevTools e "Objects allocated between Snapshot 1 and Snapshot 2" filter korun — warmup cache noise bad giye exact leaked closure/object beriye ashbe.
3. **Top Culprits by Runtime:**
   - **Go:** Unbounded goroutine waiting on unbuffered channel (`ch <- val` with no receiver), unclosed `http.Response.Body`, forgotten `time.NewTicker` without `Stop()`, sub-slicing a 10MB byte slice (`small := huge[:10]`) ja puro 10MB backing array pin kore rakhe, unbounded `map[string]T` cache without eviction.
   - **Node.js:** EventEmitter listeners added per request without `removeListener` (`MaxListenersExceededWarning`), closures capturing entire `req`/`res` objects in module-level arrays, `Map` / `Set` caches without LRU bound (instead use bounded LRU or `WeakMap`), forgotten `setInterval` timers.

### 3.7 Continuous Profiling (Pyroscope) & eBPF-Based Observability

Ad-hoc profiling er boro problem: incident hoy rat 3 tay, pod 3:02 te OOMKill hoye restart hoye jay, ar engineer sokal 9 tay ese `pprof` hit korle fresh healthy pod dekhe!

**Continuous Profiling** (Grafana Pyroscope, Parca, Datadog Continuous Profiler) 24/7 background e tiny overhead (< 1% CPU, < 1% RAM) e 10–15 second window er profiles collect kore time-series storage e save kore (compressed column/trie format e). Er benefits:
- **Time-Travel Debugging:** Gotokal rat 3:01 er exact flame graph open kora jay.
- **Deploy Regression Diffs:** `v2.4.1` vs `v2.4.2` differential flame graph 1 click e pawa jay.
- **Span Profiles:** OpenTelemetry trace span er sathe `pyroscope.profile.id` link kore specific slow HTTP request er exact CPU flame graph dekha jay.

#### How eBPF Profiling Works Under the Hood

**eBPF (Extended Berkeley Packet Filter)** holo Linux kernel er sandboxed virtual machine ja kernel reboot ba module compile charai safe bytecode run korte dey:

1. **Verification:** User-space loader (e.g., Grafana Alloy) eBPF bytecode kernel e pathay. **eBPF Verifier** statically prove kore je program e kono infinite loop, out-of-bounds memory read, ba kernel crash risk nai.
2. **Attachment:** Program `perf_event` hardware timer (19Hz) ba `kprobe`/`uprobe` hook e attach hoy.
3. **In-Kernel Aggregation:** Timer fire korle eBPF program current process er PID, kernel stack, ar user-space stack walk kore (using frame pointers `-fno-omit-frame-pointer` or `.eh_frame` DWARF unwinding) ebong ekta **eBPF Map** (`BPF_MAP_TYPE_HASH`) e `stack_id -> count` increment kore. Proti sample user-space e pathano hoy na — 15 second por aggregated map ta batch read kora hoy, jar fole overhead ultra-low (< 1% CPU).
4. **Zero-Instrumentation Multi-Language Coverage:** Kono SDK import, code change, ba pod restart lagena. Ekta node e thaka Go, Rust, C++, Java, Python, ar Node.js sob service ek sathe profile hoy (Node.js/JVM JIT symbols er jonno `--perf-basic-prof` ba `perf-map-agent` lagte pare).

### 3.8 A Systematic Performance Debugging Method

Panic kore random config tweak korar bodole senior engineers **scientific, top-down methodology** follow kore:

```mermaid
flowchart TD
    Start["1. Define Symptom and SLO Impact"] --> Scope["2. Isolate Layer via RED Metrics and Traces"]
    Scope --> USE["3. Check Resource Saturation via USE Method"]
    USE --> Decision{"CPU High or Off-CPU Wait?"}
    Decision -->|"High CPU / High Allocs"| OnCPU["4a. Capture On-CPU and Alloc Flame Graph"]
    Decision -->|"Low CPU / High Latency"| OffCPU["4b. Capture Block, Mutex, Traces, I/O Stats"]
    Decision -->|"Rising Heap / OOMKill"| MemDiff["4c. Run Differential Heap Profile"]
    OnCPU --> Hyp["5. Form Quantified Hypothesis"]
    OffCPU --> Hyp
    MemDiff --> Hyp
    Hyp --> Verify["6. Apply Minimal Fix and Benchmark Diff"]
    Verify --> Check{"Met SLO Target?"}
    Check -->|"No"| Scope
    Check -->|"Yes"| Guard["7. Add Regression Benchmark and Alert"]
```

#### Step-by-Step Framework
1. **Quantify the Symptom:** "App slow" bola cholbe na. Bolun: "`POST /checkout` p99 jumped from 140ms to 1.6s at 2,500 RPS after deploy `sha-9a8f`."
2. **RED Method (Service Layer):** Rate, Errors, Duration check kore confirm korun kon endpoint ar kon downstream dependency slow.
3. **USE Method (Infrastructure Layer — Brendan Gregg):** Prottek hardware/kernel resource (CPU, Memory, Disk I/O, Network, Connection Pools) er jonno 3 ta jinish check korun:
   - **Utilization:** Resource koto % busy (e.g., CPU 92%, DB pool 48/50).
   - **Saturation:** Extra work queue hoye wait korche kina (Linux CPU run queue length, Kubernetes CFS `nr_throttled`, Node.js Event Loop lag, TCP listen backlog drops).
   - **Errors:** Hardware/network errors, OOMKills, timeout counts.
4. **Profile Before Patching:** Flame graph ba differential heap profile diye **exact top 1–2 hotspots** ber korun (Pareto rule: 80% cost usually 2–3 functions theke ashe).
5. **Quantified Hypothesis:** "Regex compilation takes 24% CPU; hoisting `regexp.MustCompile` to package init should drop CPU from 85% to ~65% and p99 by ~30%."
6. **Verify with Differential Proof:** Fix deploy kore load test ([Capacity Planning & Load Testing](/track-14-reliability-sre/05-capacity-planning-load-testing)) ba canary diff flame graph diye confirm korun — jodi metric na kome, revert korun.
7. **Prevent Regression:** Go `testing.B` benchmark (with `-benchmem`) ba CI performance budget add korun.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production-Safe Go `pprof` Admin Server + Pyroscope Continuous Profiling

Ei Go setup ta production e safe: `pprof` endpoint kokhono public port e expose kora hoy na (strictly `127.0.0.1:6060` loopback bind, jate sudhu `kubectl port-forward` diye access kora jay), mutex/block sampling rate properly tuned thake, ar Grafana Pyroscope SDK background e continuous CPU, heap, goroutine, ar mutex profiles push kore.

```go
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/pprof"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/grafana/pyroscope-go"
)

const (
	// Bind pprof strictly to localhost so external traffic cannot trigger DoS captures.
	pprofBindAddr = "127.0.0.1:6060"
	// Sample 1 in 5 mutex contention events (low overhead in production).
	mutexProfileFraction = 5
	// Record blocking events averaging >= 10 microseconds (10_000 ns).
	blockProfileRateNs = 10_000
	shutdownTimeout    = 10 * time.Second
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	// Enable mutex and block profiling with production-safe sampling rates.
	runtime.SetMutexProfileFraction(mutexProfileFraction)
	runtime.SetBlockProfileRate(blockProfileRateNs)

	// Start continuous profiling pushing to Grafana Pyroscope.
	pyroscopeURL := os.Getenv("PYROSCOPE_SERVER_ADDRESS")
	if pyroscopeURL == "" {
		pyroscopeURL = "http://pyroscope.observability.svc.cluster.local:4040"
	}

	profiler, err := pyroscope.Start(pyroscope.Config{
		ApplicationName: "checkout-api",
		ServerAddress:   pyroscopeURL,
		Tags: map[string]string{
			"env":     os.Getenv("APP_ENV"),
			"version": os.Getenv("GIT_SHA"),
		},
		ProfileTypes: []pyroscope.ProfileType{
			pyroscope.ProfileCPU,
			pyroscope.ProfileAllocObjects,
			pyroscope.ProfileAllocSpace,
			pyroscope.ProfileInuseObjects,
			pyroscope.ProfileInuseSpace,
			pyroscope.ProfileGoroutines,
			pyroscope.ProfileMutexCount,
			pyroscope.ProfileMutexDuration,
			pyroscope.ProfileBlockCount,
			pyroscope.ProfileBlockDuration,
		},
	})
	if err != nil {
		logger.Error("failed to start pyroscope profiler", "error", err)
	} else {
		defer func() {
			if stopErr := profiler.Stop(); stopErr != nil {
				logger.Error("failed to stop pyroscope profiler", "error", stopErr)
			}
		}()
	}

	// Register pprof handlers on a dedicated ServeMux (never http.DefaultServeMux).
	adminMux := http.NewServeMux()
	adminMux.HandleFunc("/debug/pprof/", pprof.Index)
	adminMux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	adminMux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	adminMux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	adminMux.HandleFunc("/debug/pprof/trace", pprof.Trace)

	adminServer := &http.Server{
		Addr:              pprofBindAddr,
		Handler:           adminMux,
		ReadHeaderTimeout: 5 * time.Second,
		// WriteTimeout must exceed typical 30s CPU profile duration.
		WriteTimeout: 90 * time.Second,
	}

	go func() {
		logger.Info("starting localhost pprof admin server", "addr", pprofBindAddr)
		if serveErr := adminServer.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			logger.Error("pprof admin server failed", "error", serveErr)
		}
	}()

	// Wait for SIGINT/SIGTERM for graceful shutdown.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh

	ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := adminServer.Shutdown(ctx); err != nil {
		logger.Error("admin server shutdown error", "error", err)
	}
}
```

**Banglish Explanation:** Ekhane 3 ta production discipline follow kora hoyeche: (1) `http.DefaultServeMux` use kora hoyni, karon `import _ "net/http/pprof"` korle accidently public router e debug endpoint expose hoye jete pare; (2) `WriteTimeout: 90s` rakha hoyeche jate 30–60 second er CPU profile capture korar somoy HTTP server connection cut kore na dey; (3) `blockProfileRateNs` 10 microsecond e set kora hoyeche (`1` set korle sob nanosecond block record korte giye overhead bere jabe).

### Example 2: Node.js 20+ Safe On-Demand CPU Profiler & Event Loop Lag Guard (TypeScript)

Production Node.js service e `monitorEventLoopDelay` continuous event loop lag measure kore, ar ekta concurrency-guarded programmatic profiler (`node:inspector/promises`) bounded time (max 30s) er jonno low-overhead CPU profile ba sampling heap profile capture kore disk e likhe — full heap snapshot freeze charai.

```ts
import { Session } from "node:inspector/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_CAPTURE_SECONDS = 30;
const EVENT_LOOP_RESOLUTION_MS = 20;
const LAG_WARN_THRESHOLD_MS = 50;
const HEAP_SAMPLE_INTERVAL_BYTES = 512 * 1024; // 512 KB, matches Go MemProfileRate

let isCaptureActive = false;

// Continuously monitor Node.js event loop lag to detect synchronous CPU blocking.
export function startEventLoopMonitor(intervalMs = 10_000): () => void {
  const histogram = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
  histogram.enable();

  const timer = setInterval(() => {
    const p99Ms = histogram.percentile(99) / 1e6;
    const maxMs = histogram.max / 1e6;
    if (p99Ms > LAG_WARN_THRESHOLD_MS) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "event_loop_lag_detected",
          p99_ms: Number(p99Ms.toFixed(2)),
          max_ms: Number(maxMs.toFixed(2)),
        })
      );
    }
    histogram.reset();
  }, intervalMs);

  // Do not prevent graceful process exit.
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram.disable();
  };
}

// Capture a bounded V8 CPU profile safely without overlapping sessions.
export async function captureCpuProfile(
  durationSec: number,
  outputDir: string
): Promise<string> {
  if (durationSec <= 0 || durationSec > MAX_CAPTURE_SECONDS) {
    throw new RangeError(`durationSec must be between 1 and ${MAX_CAPTURE_SECONDS}`);
  }
  if (isCaptureActive) {
    throw new Error("A profiling session is already in progress on this process");
  }

  isCaptureActive = true;
  const session = new Session();
  try {
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");

    await new Promise((resolve) => setTimeout(resolve, durationSec * 1_000));

    const { profile } = await session.post("Profiler.stop");
    await session.post("Profiler.disable");

    const filePath = path.join(outputDir, `cpu-${Date.now()}.cpuprofile`);
    await writeFile(filePath, JSON.stringify(profile), "utf8");
    return filePath;
  } finally {
    session.disconnect();
    isCaptureActive = false;
  }
}

// Capture a low-overhead sampling heap profile (safe in production unlike full snapshots).
export async function captureSamplingHeapProfile(
  durationSec: number,
  outputDir: string
): Promise<string> {
  if (durationSec <= 0 || durationSec > MAX_CAPTURE_SECONDS) {
    throw new RangeError(`durationSec must be between 1 and ${MAX_CAPTURE_SECONDS}`);
  }
  if (isCaptureActive) {
    throw new Error("A profiling session is already in progress on this process");
  }

  isCaptureActive = true;
  const session = new Session();
  try {
    session.connect();
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: HEAP_SAMPLE_INTERVAL_BYTES,
    });

    await new Promise((resolve) => setTimeout(resolve, durationSec * 1_000));

    const { profile } = await session.post("HeapProfiler.stopSampling");
    await session.post("HeapProfiler.disable");

    const filePath = path.join(outputDir, `heap-${Date.now()}.heapprofile`);
    await writeFile(filePath, JSON.stringify(profile), "utf8");
    return filePath;
  } finally {
    session.disconnect();
    isCaptureActive = false;
  }
}
```

**Banglish Explanation:** Node.js e ek sathe duto `inspector` session khulle overhead spike kore ar session conflict hoy — tai `isCaptureActive` lock ar `MAX_CAPTURE_SECONDS` guard dewa hoyeche. `captureSamplingHeapProfile` V8 er Poisson sampling use kore (`.heapprofile` output Chrome DevTools Memory tab e directly load kora jay) ja full `takeHeapSnapshot` er moto event loop freeze kore na.

### Example 3: Kubernetes eBPF Continuous Profiling (Grafana Alloy) & Go Differential Leak Hunt

Kono app code change charai puro Kubernetes cluster e eBPF CPU profiling chalanor jonno Grafana Alloy configMap (Kubernetes DaemonSet e mounted) ar Go memory leak hunting CLI workflow niche dewa holo.

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: alloy-ebpf-profiler-config
  namespace: observability
data:
  config.alloy: |
    // Discover all pods running on the local Kubernetes worker node.
    discovery.kubernetes "local_pods" {
      role = "pod"
      selectors {
        role  = "pod"
        field = "spec.nodeName=" + sys.env("HOSTNAME")
      }
    }

    // Keep only running production pods and attach clean service labels.
    discovery.relabel "prod_targets" {
      targets = discovery.kubernetes.local_pods.targets

      rule {
        source_labels = ["__meta_kubernetes_pod_phase"]
        regex         = "Running"
        action        = "keep"
      }
      rule {
        source_labels = ["__meta_kubernetes_namespace"]
        target_label  = "namespace"
      }
      rule {
        source_labels = ["__meta_kubernetes_pod_label_app"]
        target_label  = "service_name"
      }
    }

    // Kernel-level eBPF CPU profiler (19Hz prime frequency avoids timer lockstep).
    pyroscope.ebpf "cluster_cpu" {
      targets          = discovery.relabel.prod_targets.output
      forward_to       = [pyroscope.write.central.receiver]
      sample_rate      = 19
      collect_interval = "15s"
      demangle         = "simplified"
      python_enabled   = true
    }

    pyroscope.write "central" {
      endpoint {
        url = "http://pyroscope-distributor.observability.svc.cluster.local:4040"
      }
    }
```

```bash
# 1. Forward localhost pprof port from a suspected leaking Kubernetes pod
kubectl port-forward pod/checkout-api-7f9b6c-x2k9p 6060:6060 -n production &

# 2. Capture baseline live heap (inuse_space) after pod warmup
curl -fsS "http://127.0.0.1:6060/debug/pprof/heap" -o heap_t1.pb.gz

# 3. Wait 30 minutes under live traffic, then capture second snapshot
sleep 1800
curl -fsS "http://127.0.0.1:6060/debug/pprof/heap" -o heap_t2.pb.gz

# 4. Launch interactive differential Flame Graph showing ONLY memory growth
go tool pprof -http=127.0.0.1:8081 -inuse_space -diff_base=heap_t1.pb.gz heap_t2.pb.gz

# 5. Also check goroutine leak count and top blocking call stacks
curl -fsS "http://127.0.0.1:6060/debug/pprof/goroutine?debug=1" | head -n 40
```

**Banglish Explanation:** Alloy ConfigMap e `field = "spec.nodeName=" + sys.env("HOSTNAME")` filter khub crucial — eta ensure kore prottek DaemonSet pod sudhu nijer node er container gulo profile korbe, Kubernetes API server e unnecessary watch load create korbe na. Ar `go tool pprof -diff_base=heap_t1.pb.gz heap_t2.pb.gz` command ta `t1` theke `t2` er moddhe exact kon function live heap increase koreche seta red-highlighted flame graph e dekhay.

## 5. System Designer's Trade-offs

Kon profiling tool kothay use korben tar comparison niche dewa holo:

| Profiling Approach | Runtime / CPU Overhead | Code Changes Needed | Visibility Depth | Production Always-On Safe? | Best Use Case |
|---|---|---|---|---|---|
| **eBPF Continuous Profiling (Alloy / Parca)** | Very Low (0.5%–1% CPU) | None (DaemonSet) | On-CPU + Kernel + Native + Go/Python/Rust | Yes (24/7 fleet-wide) | Multi-language K8s fleet CPU cost optimization & deploy diffs |
| **Language SDK Continuous (Pyroscope SDK)** | Low (1%–2% CPU) | Small init block | CPU + Heap/Allocs + Goroutines + Mutex + Span links | Yes (24/7) | Deep Go/Java/Node memory leaks, lock contention, trace correlation |
| **Ad-hoc Runtime Profiler (`pprof` / V8 Inspector)** | Low–Medium (1%–5% during capture) | Endpoint / flag | Full runtime internals (CPU, heap, block, trace) | On-demand only | Live incident deep-dive on a specific hot pod |
| **Full V8 Heap Snapshot / JVM Heap Dump** | Extreme (5–30s STW pause, 2x RAM) | None | Exact object retention graph & dominator tree | No (drain traffic first) | Pinpointing subtle closure/reference chain leaks |
| **Distributed Tracing Spans (OTel)** | Low (1%–3% with head/tail sampling) | Middleware / SDK | Cross-service RPC & DB latency, not line-level CPU | Yes (sampled) | Finding *which* service or SQL query is slow before profiling |
| **Linux `perf` + Manual Flame Graphs** | Low (1%–2%) | None (root/CAP_PERFMON) | Full OS kernel + user-space hardware PMU counters | Ad-hoc / short runs | Kernel/syscall/CPU cache-miss debugging on bare metal or VMs |

### When to Use Continuous Profiling & eBPF
- Apnar microservices fleet e 10+ services ba 50+ pods cholche jekhane 10% CPU reduction mane bochore thousands of dollars compute savings ([Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)).
- Production e intermittent p99 spikes ba midnight OOMKills hoy jegulo local machine ba staging e reproduce kora jay na.
- Apni polyglot stack (Go + Node.js + Python + C++ sidecars) run koren ebong kono app team ke code change na koriye baseline CPU visibility chan (eBPF).

### When NOT to Use
- **Premature Optimization Stage:** Early-stage startup er low-traffic CRUD app e (CPU 5%, p99 30ms) complex continuous profiling cluster operate korar ops burden justify hoy na — simple metrics ar on-demand `pprof` / `--cpu-prof` enough.
- **Database Query Bottlenecks:** Jekhane 95% request time PostgreSQL sequential scan e jacche, sekhane app CPU profiling korle kichu paben na — age [Query Optimization](/track-04-relational-databases/05-query-optimization) (`EXPLAIN ANALYZE`) ar distributed tracing dekhun.
- **Restricted Serverless / Sandboxed Runtimes:** AWS Lambda ba Fargate er moto managed environments e kernel-level eBPF (`CAP_BPF` / `CAP_PERFMON`) allowed na; sekhane language SDK profiling use korte hoy.

### Pros
- **Eliminates Guesswork:** Exact file name, line number, ar percentage resource cost proof dey — performance debate 5 minute e settle hoy.
- **Connects Code to Cloud Bill:** Direct dollar attribution possible ("`MarshalJSON` costs 18% of our $20k/mo EKS bill").
- **Catches Ephemeral Incidents:** Always-on profiling pod crash ba OOMKill er ager last 60 seconds preserve kore rakhe.

### Cons
- **Storage & Cardinality Cost:** Continuous profiling high-cardinality labels (jemon `user_id` ba `request_id` tag hisebe dile) Pyroscope index explode kore dey — Prometheus label rules ekhaneo applicable.
- **Symbolization Complexity:** Stripped binaries, missing frame pointers, ba containerized JIT runtimes (Node.js/V8, JVM) e eBPF stack trace `unknown` dekhate pare jodi symbol pipeline thik na thake.
- **Security Sensitivity:** Profiling agents eBPF er jonno privileged Linux capabilities (`CAP_PERFMON`, `CAP_BPF`, `CAP_SYS_PTRACE`) chay, ar heap dumps e customer PII/secrets thakte pare.

### Alternatives
- **Cloud-Managed Profilers:** Google Cloud Profiler, AWS CodeGuru Profiler, Datadog Continuous Profiler — self-hosted Pyroscope maintain korar ops overhead komay, kintu per-host/per-GB pricing beshi.
- **Execution Tracers (`go tool trace`, Perfetto, Chrome Tracing):** Microsecond concurrency scheduling ar GC STW timeline bojhar jonno sampling profiler er cheye better, kintu heavy data volume er jonno sudhu 1–5 second short captures er jonno.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Exposing `/debug/pprof` on the Public Internet Port
- **Symptom:** External attacker `/debug/pprof/profile?seconds=60` ba `/debug/pprof/heap` e concurrent requests pathiye service CPU saturate kore, athoba `/debug/pprof/cmdline` o memory dump theke internal topology o secrets leak hoy.
- **Root Cause:** Go code e blank import `import _ "net/http/pprof"` korle handlers automatically `http.DefaultServeMux` e register hoye jay, ar public HTTP server `nil` handler diye `http.ListenAndServe(":8080", nil)` chalale sob public traffic `/debug/pprof` peye jay.
- **Fix:** Kokhono `http.DefaultServeMux` public server e use korben na. Dedicated `http.NewServeMux()` baniye `pprof` ke strictly `127.0.0.1:6060` e bind korun, ar Kubernetes NetworkPolicy / Ingress rules diye `/debug/*` block korun.

### Pitfall 2: Taking Full V8 Heap Snapshots on Live Production Node.js Pods
- **Symptom:** Memory leak investigate korte giye engineer live pod e `v8.writeHeapSnapshot()` ba Chrome Inspector `takeHeapSnapshot` trigger korlo — sathay sathay pod 12 seconds freeze hoye health-check fail kore, Load Balancer 502/504 throw kore, ar extra serialization RAM er jonno pod `OOMKilled` hoye jay.
- **Root Cause:** Full heap snapshot stop-the-world GC chalay ebong puro object graph serialize korte ~1.5x–2x current heap memory allocate kore.
- **Fix:** Live traffic pod e sobsomoy **V8 Sampling Heap Profiler** (`HeapProfiler.startSampling`) use korun. Full heap snapshot lagle age pod ke Kubernetes Service endpoint theke remove korun (label change kore traffic drain) ebong temporary memory limit barano canary pod e snapshot nen.

### Pitfall 3: Optimizing On-CPU Functions When the Bottleneck is Off-CPU
- **Symptom:** Checkout latency 1.5s, engineer CPU flame graph dekhe `json.Marshal` optimize kore 15% CPU komalo, kintu p99 latency ekhono 1.48s ei roye gelo.
- **Root Cause:** Request er 92% time CPU te na, borong `sync.Mutex` contention, database connection pool exhaustion, DNS lookup, ba Kubernetes CFS CPU throttling e blocked chilo — jegulo standard On-CPU sampling profile e invisible thake.
- **Fix:** Latency high kintu CPU utilization low (< 50%) dekhle age Distributed Tracing span breakdown, Go `block`/`mutex` profiles, Node.js `monitorEventLoopDelay`, ar container `container_cpu_cfs_throttled_periods_total` metric check korun.

### Pitfall 4: Broken eBPF Flame Graphs Due to Missing Frame Pointers or Stripped Symbols
- **Symptom:** Grafana Pyroscope e eBPF profiler deploy korar por flame graph e function name er bodole sudhu `[unknown]`, `0x7f8a12b4`, ba single-frame flat bars dekhacche.
- **Root Cause:** GCC/Clang `-fomit-frame-pointer` (historical default on x86_64) frame pointer register (`RBP`) optimize kore fele, tai kernel eBPF unwinder stack walk korte pare na; ar Docker build e `strip` binary theke symbol table muche fele.
- **Fix:** Native C/C++/Rust binaries compile korun `-fno-omit-frame-pointer` (Go 1.7+ default e frame pointers preserve kore) ebong debug symbols retain korun ba separate debuginfo upload korun. Node.js e V8 JIT frames resolve korte `--perf-basic-prof` (production e file rotation soho) ba Pyroscope/Node SDK use korun.

### Pitfall 5: Chasing High RSS Without Checking Garbage Collector vs. Live Heap
- **Symptom:** Go service er pod memory 1.2 GB RSS dekhacche ar team panic kore memory leak khujche, kintu `inuse_space` stable 300 MB te atke ache.
- **Root Cause:** Go default `GOGC=100` heap double na howa porjonto GC chalay na, ebong container memory limit (`cgroup`) na jana thakle runtime proactively OS ke pages release kore na.
- **Fix:** Go 1.19+ e container memory limit er ~80%–85% e **`GOMEMLIMIT`** set korun (e.g., 1 GiB pod limit e `GOMEMLIMIT=850MiB`) — eta OOMKill prevent kore ar soft memory ceiling enforce kore. Leak confirm korte sobsomoy post-GC `heap_inuse` / `heapUsed` differential compare korun, raw RSS na.

### 1-Minute Cheat Sheet

- **4th Pillar Role:** Metrics = *something is slow*, Traces = *which service/span is slow*, Logs = *what error happened*, **Profiles = *which exact function & line burns CPU/RAM***.
- **Sampling vs. Instrumentation:** Production e always **statistical sampling** (19Hz eBPF or 100Hz `pprof`, < 2% overhead) — never full function instrumentation.
- **Reading Flame Graphs:** Y-axis = call stack depth; **X-axis = alphabetical proportion (NOT time!)**; look for **wide flat plateaus**; colors are cosmetic except in **Differential Flame Graphs** (red = regression, blue = improvement).
- **On-CPU vs. Off-CPU:** High CPU + High Latency -> On-CPU & `alloc_space` profiles. Low CPU + High Latency -> Off-CPU (`block`, `mutex`, traces, DB pool, CFS throttling).
- **Memory Profiling Split:** `inuse_space` = live retained objects (**hunt memory leaks**); `alloc_space` = total allocation rate (**hunt GC CPU pressure & tail latency**).
- **Memory Leak Proof:** Never guess from 1 snapshot — take two snapshots 30 min apart and run **differential profiling** (`go tool pprof -diff_base=t1.pb.gz t2.pb.gz` or Chrome 3-Snapshot diff).
- **Go Production Defaults:** Bind `pprof` to `127.0.0.1` only, use a custom `ServeMux`, set `GOMEMLIMIT` to ~85% of container RAM limit, and sample `mutex`/`block` profiles safely.
- **Node.js Production Rules:** Always track `monitorEventLoopDelay()` (alert if p99 > 50ms); use `HeapProfiler.startSampling` in production and **never** take full `takeHeapSnapshot` on live traffic pods.
- **Continuous Profiling + eBPF:** Use Grafana Alloy + Pyroscope (19Hz prime rate) for zero-code 24/7 fleet CPU profiling so midnight OOMKills and deploy regressions are captured before pods restart.
- **Debugging Discipline:** Follow **RED -> USE -> Profile -> Hypothesize -> Diff-Verify**; never optimize a function without proving it accounts for a meaningful share (typically > 10%) of total resource cost.
