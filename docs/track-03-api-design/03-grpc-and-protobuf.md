---
title: "gRPC & Protocol Buffers"
description: "High-performance RPC over HTTP/2: Protobuf IDL, streaming modes, deadlines, status codes, interceptors, L7 load balancing, and gRPC-Web."
---

# gRPC & Protocol Buffers

> Microservices architecture e service-to-service communication jokhon REST ar JSON diye slow ar fragile hoye pore, tokhon gRPC ar Protocol Buffers strict contract, binary speed, ar native HTTP/2 streaming diye game change kore dey.

**Prerequisites:** [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution) · [Load Balancing](/track-02-networking/06-load-balancing) · [REST API Design](/track-03-api-design/01-rest-api-design)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform e ekta checkout request ashe. Checkout complete korte `Order Service` ke call korte hoy `Inventory Service`, `Pricing Service`, `Fraud Detection Service`, ar `Payment Service` ke — total 6 ta internal network hop. Shob service jodi JSON over HTTP/1.1 REST diye kotha bole, 10,000 RPS e ki problem shuru hoy?

- **Serialization CPU burn:** Protiti JSON payload e field name (`"customer_id"`, `"unit_price_cents"`, `"created_at_iso"`) bar bar text hisebe pathano hoy. Ekta 2 KB JSON object parse ar serialize korte backend fleet er 25%–40% CPU khoroch hoye jay.
- **Contract drift ar runtime crash:** `Pricing Service` team ekta field `"discount"` ke string theke number e change korlo, kintu `Order Service` (onno language e lekha) compile-time e kichu ter pelo na — Friday raate production e `NaN` bug ber holo.
- **No native streaming:** Fraud scoring engine jodi live transaction stream process korte chay, HTTP/1.1 request-response model e polling ba custom WebSocket glue code likhte hoy.
- **No built-in deadline propagation:** User er checkout timeout 800ms, kintu `Inventory Service` 2 second dhore slow query chalacche — caller agei cancel kore chole gese, tao downstream server zombie work kore database lock kore rakhche.

Ekta simple analogy bhabun: **REST + JSON** holo duto factory er moddhe English letter likhe courier pathano — manush porte pare, universal, kintu lekha-pora slow ar kono field bhul hole pore dhora pore. Ar **gRPC + Protocol Buffers** holo duto factory er moddhe ekta dedicated high-speed pneumatic tube ar standardized binary punch-card format — punch-card er schema duijoner kachei compile-time e fixed, tai dekha matro machine nanoseconds e decode kore fele, ar ekta tube diyei eksathe shoto shoto message duidike flow kore.

**gRPC** (Google Remote Procedure Call) holo CNCF-hosted ekta open-source RPC framework ja **HTTP/2** transport ar **Protocol Buffers (Protobuf)** binary Interface Definition Language (IDL) use kore. Eta remote network call ke code er bhitore ekta normal local function call er moto banay — `client.ReserveStock(ctx, req)` — kintu under the hood strongly typed binary framing, multiplexing, deadlines, cancellation, ar bidirectional streaming handle kore.

Real-world production e gRPC shob boro distributed system er internal backbone: Google er internal Stubby (gRPC er ancestor) protidin trillion-plus RPC handle kore; Uber, Netflix, Stripe, Dropbox, ar Kubernetes (etcd + CRI + CSI) tader internal control plane ar high-throughput service-to-service communication er jonno gRPC use kore.

## 2. Architecture & Visual Diagram

Nicher architecture diagram ta dekhay kivabe external browser ar REST client theke shuru kore internal polyglot microservice cluster porjonto gRPC traffic flow kore, ar kivabe `.proto` contract shob service ke sync e rakhe.

```mermaid
flowchart LR
  WEB["Browser App (gRPC-Web)"] --> ENVOY["Envoy Proxy (L7 HTTP/2 LB + Transcoder)"]
  REST["Public REST Client (JSON)"] --> ENVOY
  PROTO[("order.proto (IDL Contract)")] -. "buf generate (Go / TS / Java)" .-> GO_SVC["Order Service (Go)"]
  PROTO -. "buf generate" .-> TS_SVC["Notification Service (Node.js)"]
  ENVOY -- "HTTP/2 + Protobuf" --> GO_SVC
  GO_SVC -- "gRPC Unary / Stream" --> INV1["Inventory Pod 1 (Go)"]
  GO_SVC -- "gRPC Unary / Stream" --> INV2["Inventory Pod 2 (Go)"]
  GO_SVC -- "gRPC Server Stream" --> TS_SVC
```

**Architecture walkthrough:**

- **Single source of truth (`.proto`):** `order.proto` file e shob service method, request message, ar response message define kora thake. `buf` ba `protoc` compiler ei file theke Go, TypeScript, Java, Python, ba Rust er client stub ar server interface auto-generate kore.
- **Edge transcoding (Envoy):** Browser direct native gRPC bolte pare na, ar third-party partner ra REST/JSON prefer kore. [Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways) layer e **Envoy** gRPC-Web ar HTTP/JSON request ke native HTTP/2 gRPC te translate kore.
- **L7 HTTP/2 load balancing:** Envoy (ba service mesh sidecar) connection-level na, **per-RPC request level** e `Inventory Pod 1` ar `Inventory Pod 2` er moddhe traffic balance kore.
- **Polyglot internal mesh:** Go te lekha `Order Service` effortlessly Node.js er `Notification Service` ke call kore — zero manual HTTP client code, zero JSON parsing boilerplate.

Ebar dekhi ekta single gRPC call HTTP/2 wire er upor kivabe chole (headers, binary frame, deadline propagation, ar trailers):

```mermaid
sequenceDiagram
  participant C as Order Client
  participant S as Inventory Server
  participant DB as Stock DB
  C->>S: HEADERS (:method POST, :path /inventory.v1.InventoryService/Reserve, grpc-timeout 500m)
  C->>S: DATA (5-byte gRPC prefix + Protobuf binary payload)
  Note over S: Extract deadline from grpc-timeout (500ms budget)
  S->>DB: Query with remaining 470ms context deadline
  DB-->>S: Stock reserved (40ms)
  S-->>C: HEADERS (:status 200, content-type application/grpc)
  S-->>C: DATA (5-byte prefix + ReserveResponse Protobuf bytes)
  S-->>C: TRAILERS (grpc-status 0, grpc-message OK)
```

**Wire-level walkthrough:**

- Protiti gRPC call holo ekta HTTP/2 `POST` request, jar `:path` hoy `/<package>.<Service>/<Method>`.
- `grpc-timeout: 500m` header client er deadline server e pathay (`m` = milliseconds, `S` = seconds, `u` = microseconds).
- Response body pathanor por server HTTP/2 **HEADERS frame with END_STREAM flag** (jar nam **Trailers**) pathay, jekhane actual `grpc-status` code thake. Etar fole streaming response er majhkhane error holeo server HTTP status 200 pathiye dewar pore final trailer e error code janate pare.

## 3. Deep Dive & Working Mechanism

### 3.1 IDL and Code Generation

gRPC holo **schema-first (contract-first)**. Code lekhar age apni `.proto` file e data structure ar RPC signature likhen — etai holo Interface Definition Language (IDL). Modern 2025+ production team gulo `proto3` ba **Protobuf Editions (2023+)** use kore, ar tooling hisebe legacy `protoc` flags er cheye **Buf CLI (`buf lint`, `buf breaking`, `buf generate`)** prefer kore karon Buf CI pipeline e breaking schema change automatic block kore dey.

Code generation er pipeline ta 4 ta step e kaaj kore:

1. **Author the schema:** Service developer `orders/v1/order_service.proto` e `service` ar `message` likhe. Protiti field er ekta unique integer **field number (tag)** thake (`1`, `2`, `3`).
2. **Lint & breaking check:** CI te `buf lint` naming convention check kore ar `buf breaking` purono git commit er shathe compare kore ensure kore je kono field number reuse ba type change hoy nai.
3. **Compile to stubs:** `buf generate` language-specific plugin (`protoc-gen-go`, `protoc-gen-go-grpc`, `ts-proto`, ba `connect-es`) run kore strongly typed structs, serialization/deserialization methods, client stub, ar server interface generate kore.
4. **Wire encoding:** Runtime e Protobuf field name pathay na — shudhu `(field_number << 3) | wire_type` tag ar compact Varint/length-delimited bytes pathay. JSON er tulonay payload size **3x–10x chhoto** hoy ar CPU decode speed **5x–15x druto** hoy. Binary encoding er bit-level internals, Varint, ZigZag, ar backward/forward compatibility rules detail e shekha hoyeche [Data Serialization & Schema Evolution](/track-03-api-design/04-data-serialization-schema-evolution) module e.

### 3.2 The Four gRPC Communication Patterns

HTTP/2 ekta single TCP connection er bhitore hundreds of concurrent bidirectional **streams** multiplex korte pare ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)). Ei capability er upor bhitti kore gRPC 4 ta communication pattern dey:

1. **Unary RPC (1 request → 1 response):**
   Shobcheye common pattern (85%+ internal calls). Client ekta request pathay, server ekta response dey — thik standard function call er moto (`CreateOrder`, `GetUser`).
   - *Wire flow:* Client `HEADERS + DATA (END_STREAM)` → Server `HEADERS + DATA + TRAILERS (END_STREAM)`.

2. **Server-Streaming RPC (1 request → N responses):**
   Client ekta request pathay; server same HTTP/2 stream e sequence of messages push korte thake jotokkhon na data shesh hoy ba client cancel kore.
   - *Use cases:* Live stock ticker prices, real-time order status updates, large dataset export (100,000 rows chunk kore stream kora jate memory spike na hoy).
   - *Backpressure:* HTTP/2 per-stream `WINDOW_UPDATE` flow control frame automatic slow client ke protect kore — client read na korle server er `Send()` block kore, OOM crash hoy na ([Load Shedding, Backpressure & Overload Control](/track-14-reliability-sre/03-load-shedding-backpressure)).

3. **Client-Streaming RPC (N requests → 1 response):**
   Client ekta stream open kore multiple chunks pathay; shesh hole half-close (`CloseSend`) kore ar server single aggregated response dey.
   - *Use cases:* Large file/video chunk upload, IoT sensor telemetry batching, bulk CSV ingestion.

4. **Bidirectional Streaming RPC (N requests ↔ M responses):**
   Client ar server duijon-i independently ar asynchronously same HTTP/2 stream e message pathate ar receive korte pare. Order protiti direction er bhitore preserved thake, kintu duidiker read/write interleaved hote pare.
   - *Use cases:* Real-time chat backend relay, collaborative editing sync, live voice/LLM token streaming, high-frequency trading execution stream.

Protiti gRPC message er shamne ekta **5-byte length-prefixed frame** thake:
- **Byte 0 (1 byte):** Compressed flag (`0` = uncompressed, `1` = compressed via gzip/zstd declared in `grpc-encoding` header).
- **Bytes 1–4 (4 bytes):** Big-endian unsigned 32-bit integer — message length in bytes. Default max message size **4 MB** (`4,194,304` bytes), ja memory exhaustion atkanor jonno deliberate limit.

### 3.3 Deadlines and Cancellation

REST API te timeout holo ekta local client choice — client 500ms por connection close kore dileo server prayi jante pare na ar DB query chaliye jay. gRPC te **deadline** holo first-class protocol feature.

- **Deadline vs Timeout:** Client jokhon 500ms timeout set kore (`context.WithTimeout`), gRPC library ota ke ekta absolute wall-clock point e convert kore ar wire e relative remaining budget (`grpc-timeout: 500m`) hisebe pathay.
- **Deadline Propagation:** Service A jokhon Service B ke call kore 500ms deadline diye, ar Service B 120ms process korar por Service C ke call kore **same incoming `context.Context` pass kore**, tokhon gRPC automatic remaining **380ms** (`grpc-timeout: 380m`) Service C te pathay. Jodi Service C 400ms ney, 380ms er mathay puro call chain (A, B, ar C) eksathe `DEADLINE_EXCEEDED` diye terminate hoy.
- **Cascading Cancellation:** User browser tab close korle ba client `cancel()` call korle, HTTP/2 layer ekta `RST_STREAM (CANCEL)` frame pathay. Server er `ctx.Done()` channel sathe sathe close hoye jay — apni jodi shei `ctx` PostgreSQL query ba downstream RPC te pass koren, database query ta immediate abort hoye CPU ar lock free kore dey.

Deadline, retry budget, ar idempotency kivabe ekshathe cascading failure atkay tar deep dive ache [Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries) module e.

### 3.4 Status Codes and Rich Error Model

gRPC HTTP status code (`400`, `404`, `500`) application error er jonno use kore na — transport level e HTTP/2 status pray shobshomoy `200 OK` thake, ar actual RPC result ashe trailing header `grpc-status` (0–16) theke.

| Code | Name | Meaning | Safe to Retry? |
|---|---|---|---|
| `0` | `OK` | Success | N/A |
| `1` | `CANCELLED` | Client cancelled the RPC | No (caller aborted) |
| `3` | `INVALID_ARGUMENT` | Client sent malformed input (equivalent to HTTP 400) | No |
| `4` | `DEADLINE_EXCEEDED` | Timeout expired before completion | Only if idempotent |
| `5` | `NOT_FOUND` | Requested entity does not exist (HTTP 404) | No |
| `6` | `ALREADY_EXISTS` | Entity already exists (HTTP 409) | No |
| `7` | `PERMISSION_DENIED` | Authenticated caller lacks permission (HTTP 403) | No |
| `8` | `RESOURCE_EXHAUSTED` | Rate limit or quota exceeded (HTTP 429) | Yes, with backoff |
| `9` | `FAILED_PRECONDITION` | System state invalid for operation (e.g., empty cart) | No |
| `10` | `ABORTED` | Concurrency conflict / transaction abort | Yes, re-read & retry |
| `13` | `INTERNAL` | Server bug or invariant violation (HTTP 500) | Usually no |
| `14` | `UNAVAILABLE` | Transient network/server overload (HTTP 503) | Yes, with jitter backoff |
| `16` | `UNAUTHENTICATED` | Missing or invalid auth credentials (HTTP 401) | No (refresh token first) |

**Rich Error Details:** Plain `grpc-message` string human-readable holeo machine-parseable na. Production e Google AIP-193 standard follow kore `google.rpc.Status` proto use kora hoy, ja binary trailer `grpc-status-details-bin` e structured details attach kore — jemon `BadRequest` (field-level validation errors), `RetryInfo` (exact retry delay), ar `ErrorInfo` (machine-readable reason code jemon `"INSUFFICIENT_INVENTORY"`).

### 3.5 Interceptors (Middleware Chains)

REST framework e jemon Express/Gin middleware thake, gRPC te cross-cutting concerns handle korar jonno thake **Interceptors**. Interceptors 4 type er hoy:

- **Server Unary Interceptor** & **Server Stream Interceptor**
- **Client Unary Interceptor** & **Client Stream Interceptor**

Server interceptor chain ekta onion model e kaaj kore — request baire theke bhitore dhoke, business handler execute hoy, response bhitore theke baire ber hoy. Typical production chain order:

1. **Panic Recovery (outermost):** Handler crash korle goroutine/process na mere `codes.Internal` return kore.
2. **Distributed Tracing & Metrics:** Incoming `traceparent` metadata extract kore OpenTelemetry span start kore ([Distributed Tracing](/track-13-observability/04-distributed-tracing)), ar Prometheus histogram e RPC latency + status code record kore.
3. **Structured Logging:** Request method, peer IP, duration, status code, ar trace ID log kore (sensitive payload redact kore).
4. **Authentication & Authorization:** `authorization: Bearer <jwt>` metadata verify kore ar authenticated principal `context` e inject kore.
5. **Rate Limiting & Validation (innermost):** Per-tenant token bucket check ([Rate Limiting & Throttling](/track-03-api-design/06-rate-limiting)) ar `protovalidate` schema validation run kore business logic e dhokar agei.

### 3.6 gRPC Load Balancing Pitfalls (HTTP/2 Long-Lived Connections)

Eita holo production e gRPC deploy korar #1 unexpected trap — ar senior system design interview er favorite deep-dive question.

**Problem ta ki?** HTTP/1.1 e connection short-lived chilo ba protiti request er jonno separate connection pool slot use hoto, tai traditional **L4 (TCP) Load Balancer** (jemon AWS NLB, default Kubernetes `Service` kube-proxy iptables/IPVS) protiti new TCP connection ke round-robin e backend pod e pathiye bhalo load distribution dito.

Kintu gRPC **HTTP/2** use kore, ja ekta **single long-lived TCP connection** khule tar bhitore 100+ concurrent RPC multiplex kore! Ekhon dekhen ki disaster ghote jokhon Kubernetes e autoscaling hoy:

```mermaid
flowchart LR
  subgraph L4["Broken: L4 TCP Load Balancer"]
    direction LR
    C1["Client Pod A"] -- "1 sticky HTTP/2 TCP conn (1000 RPS)" --> KSVC["K8s ClusterIP (L4)"]
    KSVC -- "All 1000 RPS pinned here!" --> P1["Backend Pod 1 (CPU 98%)"]
    KSVC -. "0 RPS (newly scaled)" .-> P2["Backend Pod 2 (CPU 1%)"]
  end
  subgraph L7["Fixed: L7 HTTP/2 Proxy (Envoy)"]
    direction LR
    C2["Client Pod A"] -- "1 HTTP/2 conn (1000 RPS)" --> ENV["Envoy L7 Proxy"]
    ENV -- "500 RPS (RPC level)" --> P3["Backend Pod 1 (CPU 48%)"]
    ENV -- "500 RPS (RPC level)" --> P4["Backend Pod 2 (CPU 49%)"]
  end
```

1. `Client Pod A` start hoye Kubernetes ClusterIP (L4) er shathe ekta TCP connection banay; L4 shetake `Backend Pod 1` e route kore.
2. Traffic 5x bare → HPA notun `Backend Pod 2` ar `Backend Pod 3` launch kore.
3. Kintu `Client Pod A` er purono TCP connection ekhono alive! Tar shob 1,000 RPS still `Backend Pod 1` e jete thake; `Pod 2` ar `Pod 3` 0% traffic pay. `Pod 1` OOM/CPU throttle hoye crash korar aag porjonto load balance hoy na!

**3 ta production-proven solution:**

1. **L7 Proxy Load Balancing (Most common):** Envoy, Linkerd, Istio, NGINX (with `grpc_pass`), ba AWS ALB (HTTP/2 backend) use korun. L7 proxy client er HTTP/2 connection terminate kore, individual gRPC stream parse kore, ar backend pod pool e per-RPC **EWMA / Least-Request** algorithm e distribute kore ([Load Balancing](/track-02-networking/06-load-balancing)). Latency overhead matro ~0.5–1.5ms per hop.
2. **Client-Side Load Balancing (Thick Client / xDS):** Proxy hop avoid korte (ultra-low latency) client nijei service discovery (Kubernetes Headless Service DNS ba Envoy **xDS** control plane) theke shob backend pod IP list ney, protiti pod e TCP connection khule, ar client library (`round_robin` / `pick_first` / `weighted_round_robin`) per-RPC distribute kore. Control plane architecture er jonno dekhun [Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh).
3. **Server-Side Connection Aging (`MAX_CONNECTION_AGE`):** Even with L4 LB ba client-side DNS LB, gRPC server e `MaxConnectionAge: 5m` (plus jitter) ar `MaxConnectionAgeGrace: 30s` set korle server 5 minute por HTTP/2 `GOAWAY` frame pathay. Client in-flight RPC gulo gracefully shesh kore notun TCP connection khole — fole newly scaled pod gulo 5 minute er moddhei traffic peye jay.

### 3.7 gRPC-Web and Gateways

Browser er `fetch()` ar `XMLHttpRequest` API developer ke raw HTTP/2 frame control ba HTTP/2 **trailers** read korar access dey na. Tai browser direct native gRPC server ke call korte pare na. Ei gap bridge korar 3 ta standard pattern ache:

1. **gRPC-Web + Envoy Proxy:** Browser e `grpc-web` client HTTP/1.1 ba HTTP/2 diye `Content-Type: application/grpc-web+proto` (ba base64-encoded `grpc-web-text`) pathay. Envoy er built-in `envoy.filters.http.grpc_web` filter trailing `grpc-status` header ke response body er shesh length-prefixed frame (MSB flag `0x80`) hisebe encode kore browser e pathay. *Limitation:* Browser side e client-streaming ar bidi-streaming natively supported na (shudhu Unary ar Server-Streaming reliably chole).
2. **Connect Protocol (`connect-go` / `connect-es` by Buf):** Modern 2025+ alternative. Ekta single server simultaneous **gRPC**, **gRPC-Web**, ar browser-native **Connect (plain HTTP POST JSON/Protobuf)** speak kore — extra Envoy translation layer chharai browser direct type-safe RPC call korte pare ar `curl` diye JSON debug kora jay.
3. **gRPC-Gateway / Envoy JSON Transcoding:** Public external API jodi strict REST/JSON lagbe ([REST API Design](/track-03-api-design/01-rest-api-design)), kintu internal microservices gRPC use kore, tokhon `.proto` file e `google.api.http` annotation add kora hoy (jemon `option (google.api.http) = { post: "/v1/orders" body: "*" };`). Envoy `grpc_json_transcoder` ba Go `grpc-gateway` automatically external REST JSON request ke internal gRPC call e convert kore dey — same contract, zero duplicate handler code.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production `.proto` Contract (IDL with Unary, Server-Stream & HTTP Transcoding)

Nicher `order_service.proto` file ta dekhay kivabe versioned package (`orders.v1`), unary RPC, server-streaming RPC, explicit enums (zero value `UNSPECIFIED`), ar Google well-known types diye ekta production contract define korte hoy.

```proto
// proto/orders/v1/order_service.proto
syntax = "proto3";

package orders.v1;

import "google/protobuf/timestamp.proto";

option go_package = "github.com/acme/commerce/gen/orders/v1;ordersv1";

// OrderService manages checkout order creation and live status tracking.
service OrderService {
  // Unary RPC: creates an order with idempotency protection.
  rpc CreateOrder(CreateOrderRequest) returns (CreateOrderResponse);

  // Server-streaming RPC: pushes real-time fulfillment state transitions.
  rpc WatchOrderStatus(WatchOrderStatusRequest) returns (stream OrderStatusEvent);
}

enum OrderState {
  // Always reserve 0 as UNSPECIFIED so unset fields are never mistaken for a valid state.
  ORDER_STATE_UNSPECIFIED = 0;
  ORDER_STATE_PENDING = 1;
  ORDER_STATE_RESERVED = 2;
  ORDER_STATE_PAID = 3;
  ORDER_STATE_SHIPPED = 4;
  ORDER_STATE_CANCELLED = 5;
}

message OrderItem {
  string sku = 1;
  uint32 quantity = 2;
  // Store money in integer minor units (e.g., cents/paisa) to avoid IEEE-754 float drift.
  int64 unit_price_minor = 3;
}

message CreateOrderRequest {
  string idempotency_key = 1;
  string customer_id = 2;
  string currency_code = 3; // ISO-4217, e.g. "USD" or "BDT"
  repeated OrderItem items = 4;
}

message CreateOrderResponse {
  string order_id = 1;
  OrderState state = 2;
  int64 total_minor = 3;
  google.protobuf.Timestamp created_at = 4;
}

message WatchOrderStatusRequest {
  string order_id = 1;
}

message OrderStatusEvent {
  string order_id = 1;
  OrderState state = 2;
  string note = 3;
  google.protobuf.Timestamp updated_at = 4;
}
```

Ekhane 3 ta production best practice lokkho korun: (1) Package name e major version (`orders.v1`) ache, jate breaking change dorkar hole `orders.v2` side-by-side run kora jay ([API Contracts, Versioning & Evolution](/track-03-api-design/07-api-contracts-versioning)); (2) Enum `0` holo `UNSPECIFIED`, karon proto3 e unset enum default `0` hoy; (3) Money float na rekhe `int64` minor units e rakha hoyeche.

### 4.2 Production Go gRPC Server: Interceptors, Keepalive Aging & Rich Errors

Ei Go 1.22+ server example ta production er critical guardrails dekhay: structured unary interceptor (auth + timing + panic recovery), `MaxConnectionAge` diye HTTP/2 connection pinning prevention, deadline awareness, ar structured `google.rpc.BadRequest` error details.

```go
// cmd/orderserver/main.go
package main

import (
	"context"
	"log/slog"
	"net"
	"os"
	"runtime/debug"
	"time"

	ordersv1 "github.com/acme/commerce/gen/orders/v1"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	listenAddr            = ":50051"
	maxMsgSizeBytes       = 4 * 1024 * 1024 // 4 MiB hard cap against payload DoS
	maxConnAge            = 5 * time.Minute // forces graceful GOAWAY to rebalance across new pods
	maxConnAgeGrace       = 30 * time.Second
	keepalivePingInterval = 60 * time.Second
	keepalivePingTimeout  = 10 * time.Second
)

type orderServer struct {
	ordersv1.UnimplementedOrderServiceServer
	logger *slog.Logger
}

func (s *orderServer) CreateOrder(
	ctx context.Context,
	req *ordersv1.CreateOrderRequest,
) (*ordersv1.CreateOrderResponse, error) {
	// Abort early if caller's deadline has already expired before hitting the DB.
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}

	if req.GetIdempotencyKey() == "" || len(req.GetItems()) == 0 {
		return nil, invalidArgumentError("items", "order must contain at least one item and an idempotency_key")
	}

	var total int64
	for _, item := range req.GetItems() {
		total += int64(item.GetQuantity()) * item.GetUnitPriceMinor()
	}

	return &ordersv1.CreateOrderResponse{
		OrderId:    "ord_" + req.GetIdempotencyKey(),
		State:      ordersv1.OrderState_ORDER_STATE_PENDING,
		TotalMinor: total,
		CreatedAt:  timestamppb.Now(),
	}, nil
}

// invalidArgumentError attaches machine-readable field violations in grpc-status-details-bin.
func invalidArgumentError(field, description string) error {
	st := status.New(codes.InvalidArgument, "invalid order payload")
	br := &errdetails.BadRequest{
		FieldViolations: []*errdetails.BadRequest_FieldViolation{
			{Field: field, Description: description},
		},
	}
	detailed, err := st.WithDetails(br)
	if err != nil {
		return st.Err()
	}
	return detailed.Err()
}

// observabilityAndRecoveryInterceptor logs RPC telemetry and prevents panics from crashing the process.
func observabilityAndRecoveryInterceptor(logger *slog.Logger) grpc.UnaryServerInterceptor {
	return func(
		ctx context.Context,
		req any,
		info *grpc.UnaryServerInfo,
		handler grpc.UnaryHandler,
	) (resp any, err error) {
		start := time.Now()
		defer func() {
			if r := recover(); r != nil {
				logger.Error("grpc handler panic", "method", info.FullMethod, "panic", r, "stack", string(debug.Stack()))
				err = status.Error(codes.Internal, "internal server error")
			}
		}()

		// Enforce bearer token presence from incoming HTTP/2 headers (metadata).
		md, ok := metadata.FromIncomingContext(ctx)
		if !ok || len(md.Get("authorization")) == 0 {
			return nil, status.Error(codes.Unauthenticated, "missing authorization metadata")
		}

		resp, err = handler(ctx, req)
		code := status.Code(err)
		logger.Info("grpc_unary_complete",
			"method", info.FullMethod,
			"status", code.String(),
			"duration_ms", time.Since(start).Milliseconds(),
		)
		return resp, err
	}
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	lis, err := net.Listen("tcp", listenAddr)
	if err != nil {
		logger.Error("failed to bind TCP listener", "addr", listenAddr, "err", err)
		os.Exit(1)
	}

	server := grpc.NewServer(
		grpc.MaxRecvMsgSize(maxMsgSizeBytes),
		grpc.MaxSendMsgSize(maxMsgSizeBytes),
		grpc.KeepaliveParams(keepalive.ServerParameters{
			MaxConnectionAge:      maxConnAge,
			MaxConnectionAgeGrace: maxConnAgeGrace,
			Time:                  keepalivePingInterval,
			Timeout:               keepalivePingTimeout,
		}),
		grpc.ChainUnaryInterceptor(observabilityAndRecoveryInterceptor(logger)),
	)

	ordersv1.RegisterOrderServiceServer(server, &orderServer{logger: logger})
	logger.Info("gRPC OrderService listening", "addr", listenAddr)
	if err := server.Serve(lis); err != nil {
		logger.Error("gRPC server stopped", "err", err)
		os.Exit(1)
	}
}
```

Lakkho korun: `KeepaliveParams` e `MaxConnectionAge: 5 * time.Minute` ar `MaxConnectionAgeGrace: 30 * time.Second` dewar fole Kubernetes pod scale-up hole kono client ekta purono pod e chirodin pinned hoye thake na — 5 minute por `GOAWAY` frame peye smoothly reconnect kore.

### 4.3 Production TypeScript Client: Deadlines, Retryable Status Check & Stream Cancellation

Nicher Node.js 20+ TypeScript client example ta dekhay kivabe `@grpc/grpc-js` diye explicit deadline set korte hoy, auth metadata pathate hoy, retryable (`UNAVAILABLE`, `DEADLINE_EXCEEDED`) vs non-retryable (`INVALID_ARGUMENT`) status differentiate korte hoy, ar server stream ke clean bhabe cancel korte hoy.

```ts
// client/order-client.ts
import * as grpc from '@grpc/grpc-js';

const ORDER_SERVICE_ADDR = process.env.ORDER_SERVICE_ADDR ?? 'orders.internal:50051';
const DEFAULT_DEADLINE_MS = 500;
const RETRYABLE_CODES = new Set<grpc.status>([
  grpc.status.UNAVAILABLE,
  grpc.status.RESOURCE_EXHAUSTED,
]);

export interface CreateOrderInput {
  idempotencyKey: string;
  customerId: string;
  currencyCode: string;
  items: Array<{ sku: string; quantity: number; unitPriceMinor: number }>;
}

// Generic typed stub interface matching generated protoc/ts-proto client.
interface OrderServiceClient extends grpc.Client {
  createOrder(
    req: CreateOrderInput,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (err: grpc.ServiceError | null, res?: { orderId: string; totalMinor: number }) => void,
  ): grpc.ClientUnaryCall;
  watchOrderStatus(
    req: { orderId: string },
    metadata: grpc.Metadata,
  ): grpc.ClientReadableStream<{ orderId: string; state: string; note: string }>;
}

export async function createOrderWithDeadline(
  client: OrderServiceClient,
  input: CreateOrderInput,
  bearerToken: string,
  timeoutMs = DEFAULT_DEADLINE_MS,
): Promise<{ orderId: string; totalMinor: number }> {
  const metadata = new grpc.Metadata();
  metadata.set('authorization', `Bearer ${bearerToken}`);
  metadata.set('x-idempotency-key', input.idempotencyKey);

  // Absolute deadline timestamp sent over the wire as grpc-timeout header.
  const deadline = new Date(Date.now() + timeoutMs);

  return new Promise((resolve, reject) => {
    client.createOrder(input, metadata, { deadline }, (err, response) => {
      if (err) {
        // DEADLINE_EXCEEDED is safe to retry here only because idempotencyKey deduplicates on the server.
        const canRetry = RETRYABLE_CODES.has(err.code) || err.code === grpc.status.DEADLINE_EXCEEDED;
        reject(
          new Error(
            `gRPC CreateOrder failed [code=${grpc.status[err.code]} retryable=${canRetry}]: ${err.details}`,
          ),
        );
        return;
      }
      if (!response) {
        reject(new Error('gRPC CreateOrder returned empty response'));
        return;
      }
      resolve(response);
    });
  });
}

// Subscribe to a server-streaming RPC and cleanly send HTTP/2 RST_STREAM when AbortSignal fires.
export function watchOrderWithCancel(
  client: OrderServiceClient,
  orderId: string,
  bearerToken: string,
  signal: AbortSignal,
  onEvent: (event: { orderId: string; state: string; note: string }) => void,
): void {
  const metadata = new grpc.Metadata();
  metadata.set('authorization', `Bearer ${bearerToken}`);
  const stream = client.watchOrderStatus({ orderId }, metadata);

  stream.on('data', onEvent);
  stream.on('error', (err: grpc.ServiceError) => {
    // CANCELLED is expected when the caller intentionally aborts the stream.
    if (err.code !== grpc.status.CANCELLED) {
      console.error('Order stream error:', err.details);
    }
  });
  signal.addEventListener('abort', () => stream.cancel(), { once: true });
}

// Channel creation helper with client-side keepalive to detect half-open dead TCP sockets.
export function buildChannelOptions(): grpc.ChannelOptions {
  return {
    'grpc.keepalive_time_ms': 30_000,
    'grpc.keepalive_timeout_ms': 10_000,
    'grpc.keepalive_permit_without_calls': 0, // Avoid PING floods on idle connections
    'grpc.max_receive_message_length': 4 * 1024 * 1024,
  };
}
```

Ekhane ekta crucial detail holo `'grpc.keepalive_permit_without_calls': 0` — eta `1` kore rakhle thousand of idle client pod backend server e unnecessary HTTP/2 `PING` frame flood kore, ar server `ENHANCE_YOUR_CALM` (`GOAWAY`) diye connection drop kore dey.

### 4.4 Envoy Proxy Config: L7 HTTP/2 Load Balancing + gRPC-Web Bridge

Nicher Envoy config ta ekshathe duita production problem solve kore: (1) Browser er `gRPC-Web` request ke native HTTP/2 gRPC te translate kora, ar (2) Backend `order-service` pod gulor moddhe true per-RPC **L7 Least-Request** load balancing chalano.

```yaml
# envoy/envoy.yaml — L7 gRPC load balancer + gRPC-Web bridge
static_resources:
  listeners:
    - name: grpc_edge_listener
      address:
        socket_address: { address: 0.0.0.0, port_value: 8080 }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: grpc_ingress
                route_config:
                  name: local_route
                  virtual_hosts:
                    - name: order_backend
                      domains: ["*"]
                      routes:
                        - match: { prefix: "/orders.v1.OrderService/" }
                          route:
                            cluster: order_grpc_cluster
                            timeout: 2s # Hard cap; individual RPC grpc-timeout can be tighter
                            max_stream_duration:
                              grpc_timeout_header_max: 2s
                      cors:
                        allow_origin_string_match: [{ exact: "https://app.acme.example" }]
                        allow_methods: "POST, OPTIONS"
                        allow_headers: "content-type,x-grpc-web,x-user-agent,grpc-timeout,authorization"
                        expose_headers: "grpc-status,grpc-message,grpc-status-details-bin"
                http_filters:
                  - name: envoy.filters.http.grpc_web
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.grpc_web.v3.GrpcWeb
                  - name: envoy.filters.http.cors
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.cors.v3.Cors
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router

  clusters:
    - name: order_grpc_cluster
      type: STRICT_DNS
      lb_policy: LEAST_REQUEST # L7 per-RPC load balancing across all resolved pods
      typed_extension_protocol_options:
        envoy.extensions.upstreams.http.v3.HttpProtocolOptions:
          "@type": type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions
          explicit_http_config:
            http2_protocol_options: {} # Force upstream HTTP/2 for native gRPC
      health_checks:
        - timeout: 2s
          interval: 10s
          unhealthy_threshold: 2
          healthy_threshold: 2
          grpc_health_check: {} # Uses standard grpc.health.v1.Health/Check RPC
      load_assignment:
        cluster_name: order_grpc_cluster
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address: { address: order-service-headless.prod.svc.cluster.local, port_value: 50051 }
```

Lakkho korun: `order-service-headless` (Kubernetes Headless Service, `clusterIP: None`) use kora hoyeche jate `STRICT_DNS` shob individual pod IP resolve kore, ar `lb_policy: LEAST_REQUEST` protiti pod e active in-flight RPC count dekhe traffic distribute kore. Pashe `expose_headers` e `grpc-status`, `grpc-message`, ar `grpc-status-details-bin` na dile browser CORS error e status code porte pare na!

## 5. System Designer's Trade-offs

API protocol choice korar shomoy "gRPC always faster" bole blindly select kora bhul. Context onujayi gRPC, REST, GraphQL, ar Connect er tulona dekhi:

| Dimension | gRPC (Protobuf / HTTP/2) | REST (JSON / HTTP/1.1–3) | GraphQL (JSON / HTTP) | Connect (Protobuf or JSON / HTTP) |
|---|---|---|---|---|
| Payload format | Compact binary (3x–10x smaller) | Human-readable JSON text | Human-readable JSON text | Binary Protobuf or JSON |
| Contract & typing | Strict `.proto` IDL + codegen | Optional OpenAPI spec | Strict SDL schema + codegen | Strict `.proto` IDL + codegen |
| Streaming support | Native Unary, Server, Client, Bidi | SSE / WebSocket (separate stack) | Subscriptions (WS / SSE) | Unary + Streaming (HTTP/2) |
| Browser support | Needs Envoy gRPC-Web proxy | Native everywhere | Native everywhere | Native `fetch()` (no proxy) |
| HTTP / CDN caching | Poor (`POST` + binary body) | Excellent (`GET`, `ETag`, CDN) | Hard (mostly `POST`, custom cache) | Supports `GET` for idempotent RPCs |
| Load balancing | Requires L7 HTTP/2 LB or client LB | Works cleanly with L4 & L7 LB | Works cleanly with L4 & L7 LB | L7 for HTTP/2, L4 for HTTP/1.1 |
| Debugging & DX | Needs `grpcurl` / Buf Studio | Universal `curl` + browser DevTools | GraphiQL / Apollo Sandbox | Works with `curl` + `grpcurl` |
| Latency / CPU cost | Lowest (5x–15x faster parse) | Moderate–High JSON overhead | Higher (parse + resolver overhead) | Low (binary) / Moderate (JSON) |

### When to use gRPC & Protocol Buffers

- **Internal microservice-to-microservice communication (East-West traffic):** Jekhane low latency, high throughput (thousands of RPS), ar polyglot team (Go, Java, Rust, Python, Node.js) ache.
- **Strict API contract & high-velocity multi-team work:** `.proto` + `buf breaking` compile-time e breaking change atke dey.
- **Streaming workloads:** Real-time telemetry ingestion, server push updates, live chat/AI token streaming, ba large dataset chunked transfer.
- **Bandwidth-constrained mobile or IoT clients:** Binary encoding mobile cellular network e data transfer ar battery drain komay (native Android/iOS gRPC SDK direct HTTP/2 speak kore).

### When NOT to use gRPC

- **Public third-party developer APIs:** External customer ra `curl`, Postman, ar human-readable JSON expect kore — [REST API Design](/track-03-api-design/01-rest-api-design) ekhane clear winner.
- **Read-heavy, CDN-cacheable web APIs:** Protiti gRPC call `POST` method use kore, tai Cloudflare/Fastly CDN edge caching out-of-the-box kaaj kore na.
- **Flexible client-driven UI data aggregation:** Frontend team jodi single page e 10 ta relational entity theke exact subset field chay, [GraphQL](/track-03-api-design/02-graphql) better fit.
- **Tiny CRUD monolith or early-stage startup:** `.proto` build pipeline, codegen CI, ar L7 proxy maintain korar operational tax chhoto team er velocity komiye dey.

### Pros

- **3x–10x smaller wire payload ar 5x–15x lower serialization CPU** JSON er tulonay — high-QPS internal mesh e direct compute bill komay.
- **First-class deadlines, cancellation, ar flow control** — cascading failure prevent kora onek shohoj.
- **Single IDL theke polyglot SDK auto-generation** — manual HTTP client lekha ar drift er jhamela nai.
- **Full duplex HTTP/2 multiplexing** — connection overhead chharai parallel RPC ar streaming.

### Cons

- **Human unreadable on the wire:** Wireshark ba access log e binary bytes dekhe debug kora jay na; `grpcurl`, Postman gRPC, ba Server Reflection lagbe.
- **L4 load balancing pitfall:** Default Kubernetes ClusterIP / AWS NLB e silent traffic imbalance ghote — L7 proxy (Envoy/Istio) ba client-side xDS setup korar complexity bare.
- **Browser incompatibility:** Native gRPC browser e chole na; gRPC-Web proxy ba Connect protocol add korte hoy.
- **Protobuf schema discipline required:** Field number kokhono reuse kora jabe na, ar `optional` vs default zero-value semantics (`0`, `""`, `false`) niye subtle bug hoy.

### Alternatives

- **REST + OpenAPI + JSON:** Public API, CRUD app, ar CDN-cached endpoints er jonno universal default.
- **Connect-RPC (`connectrpc.com`):** Protobuf IDL ar gRPC compatibility rekhei browser-native HTTP/1.1 + JSON support dey — Envoy gRPC-Web proxy charai kaaj kore.
- **GraphQL:** Frontend-heavy BFF (Backend for Frontend) ar multi-client UI aggregation er jonno.
- **Async Messaging (Kafka / RabbitMQ):** Tightly coupled sync RPC er bodole eventual consistency ar decoupled event processing er jonno ([Event-Driven Architecture](/track-08-async-messaging-streaming/05-event-driven-architecture)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **HTTP/2 connection pinning behind L4 load balancer.**
  *Symptom:* Traffic spike e Kubernetes HPA 2 pod theke 10 pod e scale kore, kintu 2 ta purono pod 100% CPU te crush hoy ar 8 ta notun pod 0 RPS pay.
  *Root cause:* Client ekta long-lived HTTP/2 TCP connection khule purono pod e sticky hoye thake; L4 kube-proxy/NLB connection open howar por ar re-route kore na.
  *Fix:* L7 HTTP/2 load balancer (Envoy, Linkerd, Istio, NGINX) use korun, othoba client-side load balancing (headless DNS / xDS) + server-side `MaxConnectionAge` (e.g., 5m with jitter) enable korun.

- **Missing deadlines leading to cascading thread/DB exhaustion.**
  *Symptom:* Ekta downstream database slow hoye gele upstream 5 ta service er shob goroutine/worker pool hang hoye puro platform down hoye jay.
  *Root cause:* gRPC default e kono deadline set kore na (infinite timeout!). Client `context.Background()` pass korle slow RPC chirodin open thake.
  *Fix:* Client interceptor e mandatory default deadline enforce korun, protiti hop e incoming `ctx` propagate korun, ar non-idempotent call e blind retry bondho korun ([Resilience Patterns](/track-14-reliability-sre/02-resilience-patterns)).

- **Protobuf default zero-value ambiguity (missing vs explicitly 0).**
  *Symptom:* `UpdateProduct` RPC te user shudhu product title update korlo, kintu product er price silent bhabe `0` hoye gelo!
  *Root cause:* `proto3` e scalar field (`int64 price = 2`) pathano na hole default `0` deserialize hoy — server differentiate korte pare na user price `0` pathiyeche naki field tai omit koreche.
  *Fix:* Partial update RPC te `google.protobuf.FieldMask` use korun, ba explicit presence check er jonno `optional int64 price = 2;` declare korun (Protobuf 3.15+ ar Editions 2023 e native supported).

- **Oversized messages hitting the 4 MB limit or causing GC/OOM spikes.**
  *Symptom:* Bulk export RPC production e `RESOURCE_EXHAUSTED: grpc: received message larger than max (18432100 vs. 4194304)` error e fail kore; team blind bhabe limit 100 MB kore dile pod OOMKilled hoy.
  *Root cause:* Protobuf message parse korte puro binary payload + deserialized struct duitai ekshathe heap memory te allocate korte hoy (2x–4x payload size RAM peak).
  *Fix:* Default 4 MB cap rakhun; boro dataset ba file er jonno Unary RPC er bodole **Server-Streaming** ba **Client-Streaming** diye 64 KB–256 KB chunk e transfer korun, othoba S3 pre-signed URL pass korun.

- **Aggressive client keepalive causing `ENHANCE_YOUR_CALM` disconnects.**
  *Symptom:* Idle period e random `UNAVAILABLE: transport is closing` ar server log e HTTP/2 `GOAWAY (ENHANCE_YOUR_CALM)` spike dekha jay.
  *Root cause:* Client protiti 5 second e `keepalive_permit_without_calls=true` diye `PING` pathacche, ja server er `MinTime` enforcement policy (default 5 minutes) violate kore connection kill kore dey.
  *Fix:* Client ar server er keepalive `Time` ar `EnforcementPolicy.MinTime` explicitly align korun (e.g., client `Time: 60s`, server `MinTime: 30s`), ar `PermitWithoutStream` idle pool e `false` rakhun.

- **Reusing deleted Protobuf field numbers.**
  *Symptom:* Canary deployment e notun client purono server e call korle silent data corruption ba `WireType` parse error dekha jay.
  *Root cause:* Old deprecated field `string phone = 4;` delete kore onno developer `int64 loyalty_points = 4;` add koreche — rolling deploy er shomoy purono binary tag `4` ke string bhebe decode korche.
  *Fix:* Deleted field number ar name shobshomoy `reserved 4; reserved "phone";` diye lock korun, ar CI te `buf breaking` gate mandatory korun.

### 1-Minute Cheat Sheet

- **gRPC = HTTP/2 + Protobuf IDL:** Strongly typed binary RPC framework — East-West internal microservices er gold standard; public API er jonno REST bhalo.
- **4 RPC modes:** Unary (1→1), Server-Streaming (1→N), Client-Streaming (N→1), Bidirectional Streaming (N↔M) — shob same multiplexed HTTP/2 TCP connection e chole.
- **Wire format:** HTTP/2 `POST /<pkg>.<Service>/<Method>`, 5-byte length-prefixed Protobuf frame, ar final `grpc-status` code HTTP/2 **Trailers** e ashe.
- **Deadlines are mandatory:** Default timeout infinite — shobshomoy client e deadline set korun ar hop-to-hop `context` propagate korun jate cancellation downstream DB query porjonto cascade kore.
- **Status codes:** 0–16 canonical codes; only retry transient codes (`UNAVAILABLE`, `RESOURCE_EXHAUSTED`, `ABORTED`, idempotent `DEADLINE_EXCEEDED`), never `INVALID_ARGUMENT` ba `PERMISSION_DENIED`.
- **Rich errors:** Validation error ba retry delay pathate `google.rpc.Status` + `errdetails` (`grpc-status-details-bin`) use korun, plain string parse korben na.
- **Interceptors:** Auth, OpenTelemetry tracing, Prometheus metrics, logging, ar panic recovery centralize korar standard middleware hook.
- **Load balancing trap:** L4 TCP LB HTTP/2 long-lived connection pin kore dey — production e **L7 proxy (Envoy/Istio)** othoba **client-side LB + `MaxConnectionAge`** must.
- **Browsers need a bridge:** Browser HTTP/2 trailers access korte pare na — **Envoy gRPC-Web**, **Connect-RPC**, ba **gRPC-Gateway (JSON transcoding)** use korun.
- **Schema safety:** Enum `0` = `UNSPECIFIED`, `FieldMask`/`optional` for partial updates, `reserved` for deleted tags, ar CI te `buf breaking` chalano mandatory.
