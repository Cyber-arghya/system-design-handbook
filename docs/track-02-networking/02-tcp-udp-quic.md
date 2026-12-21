---
title: "TCP, UDP & QUIC"
description: "Transport layer protocols compared: TCP handshake, TIME_WAIT, flow and congestion control (CUBIC, BBR), Nagle, HoL blocking, UDP, and QUIC."
---

# TCP, UDP & QUIC

> Network e packet pathanor niyom-kanun-i decide kore apnar API koto fast, video call koto smooth, ar mobile user Wi-Fi theke 4G te switch korle connection tikbe kina. Ei module e amra transport layer er tin hero — TCP, UDP ar QUIC — er bhitore dhuke shikhbo.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)

## 1. Core Intuition & Problem Statement

IP layer (Layer 3) khub-i simple ekta kaaj kore: ekta packet ke source IP theke destination IP te pathanor best-effort chesta kore. Kintu IP kono guarantee dey na. Packet majhpothe hariye jete pare, ulta-palta order e pouchate pare, duplicate hoye jete pare, ba receiver er speed er cheye 10x fast pathiye receiver ke choke kore dite pare.

Dhorun apni ekta fintech app banachen jekhane user 50,000 taka transfer kortese, ar pashei ekta live cricket video call feature banachen. Dui jaygay IP er upore same niyom chalale ki hobe?

- **Payment API te** ekta packet harale ba order ulte gele JSON payload corrupt hoye jabe — apnar dorkar 100% reliable, ordered delivery.
- **Live video call e** 300ms aage harano ekta audio frame retransmit kore 400ms pore ashle sheta ar kono kaje lagbe na; ulta puro call freeze hoye jabe — apnar dorkar minimum latency, kichu packet drop holeo shomossha nai.
- **Mobile user** jodi lift theke ber hoye Wi-Fi theke 4G te switch kore, traditional connection er IP address change hoye jay ar active download ba API stream kete jay — apnar dorkar connection continuity ar fast setup.

Ekta analogy bhabun: **TCP** holo registered courier service with delivery receipt — protiti box number kora thake, kono box harale abar pathano hoy, receiver "ei box peyechi, ekhon arekta pathao" bole confirm kore, ar shob box thik order e sajano na howa porjonto receiver box khule na. **UDP** holo postcard pathano — box bhora, address likha, postbox e fela. Fast, kono overhead nai, kintu harale ba ulta order e pouchale post office er kono mathabyatha nai. Ar **QUIC** holo modern smart courier network — postcard er fast highway (UDP) use kore kintu nijer bhitore encryption, independent multi-lane delivery, ar address change holeo parcel track korar smart ID niye chole.

Ei transport-layer choice gulo real systems e direct business impact fele:

- Ekta e-commerce checkout page e protiti extra round-trip (RTT) 50–150ms jog kore; mobile network e 3 RTT handshake mane user screen shada dekhe thake ~400ms dhore, HTTP request pathanor agei.
- Microservice-to-microservice RPC te Nagle's algorithm ar Delayed ACK mile mysterious 40ms ba 200ms p99 spike toiri kore.
- High-throughput API gateway te connection pooling na korle `TIME_WAIT` socket jome giye ephemeral port shesh hoye jay ar server notun upstream call korte pare na.

Transport layer bujha mane network ke "black box" bhaba bondho kora — jate production e tail latency spike ba packet loss dekhle apni exact root cause dhorite paren.

## 2. Architecture & Visual Diagram

Nicher prothom diagram ta dekhay TCP+TLS 1.3 vs QUIC (1-RTT ar 0-RTT) er connection setup latency difference, ar ditiyo diagram ta dekhay HTTP/2 over TCP te Head-of-Line (HoL) blocking kivabe hoy ar QUIC kivabe independent streams diye sheta solve kore.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server

  Note over C,S: TCP + TLS 1.3 (2 RTT before HTTP request)
  C->>S: TCP SYN
  S->>C: TCP SYN-ACK
  C->>S: TCP ACK + TLS ClientHello
  S->>C: TLS ServerHello + Finished
  C->>S: TLS Finished + HTTP Request

  Note over C,S: QUIC Fresh Connection (1 RTT before HTTP request)
  C->>S: QUIC Initial (Crypto ClientHello + CID)
  S->>C: QUIC Initial + Handshake (ServerHello + Finished)
  C->>S: QUIC Handshake Finished + HTTP/3 Request

  Note over C,S: QUIC Resumed Connection (0 RTT)
  C->>S: QUIC Initial + 0-RTT Encrypted HTTP/3 Request
  S->>C: QUIC Handshake + HTTP/3 Response
```

```mermaid
flowchart LR
  subgraph TCP_PIPE["HTTP/2 over TCP (Single Ordered Byte Stream)"]
    direction LR
    S1["Stream A: pkt 1 (LOST)"] --> BUF["TCP Kernel Recv Buffer"]
    S2["Stream B: pkt 2 (arrived)"] --> BUF
    S3["Stream C: pkt 3 (arrived)"] --> BUF
    BUF --> STALL["All streams stalled until pkt 1 retransmits"]
  end

  subgraph QUIC_PIPE["HTTP/3 over QUIC (Independent Streams over UDP)"]
    direction LR
    Q1["Stream A: pkt 1 (LOST)"] --> QS1["Stream A waits for retransmit"]
    Q2["Stream B: pkt 2 (arrived)"] --> QS2["Stream B delivered immediately"]
    Q3["Stream C: pkt 3 (arrived)"] --> QS3["Stream C delivered immediately"]
  end
```

**Diagram walkthrough:**

- **Handshake RTT gap:** Classic TCP + TLS 1.3 te age TCP 3-way handshake (1 RTT) shesh hote hoy, tarpor TLS handshake (arek 1 RTT) — total **2 RTT** pore prothom application data jay (TLS 1.2 hole 3 RTT). QUIC transport ar TLS 1.3 ke ekshathe merge kore dey, tai fresh connection e **1 RTT**, ar repeat visitor er jonno **0 RTT** tei prothom byte pouchay. 100ms RTT er mobile link e eta shuru tei 100–200ms bachay.
- **Byte-stream vs multi-stream:** TCP er kache HTTP/2 er Stream A, B, C bole kichu nai — TCP dekhe shudhu ekta continuous byte sequence. Tai Stream A er ekta packet harale TCP kernel buffer Stream B ar Stream C er packet gulo application ke dite atke rakhe. QUIC protiti stream alada sequence number diye track kore, tai Stream A er packet loss Stream B ba C ke block kore na.

## 3. Deep Dive & Working Mechanism

### 3.1 TCP 3-Way Handshake and 4-Way Teardown

TCP ekta **connection-oriented, full-duplex, reliable byte-stream** protocol. Dui machine er moddhe kono data pathanor age tara sequence number ar window size synchronize kore **3-way handshake** diye:

1. **SYN (Client -> Server):** Client ekta random 32-bit Initial Sequence Number (`ISN_c`, dhorun `1000`) choose kore `SYN=1, seq=1000` pathay. Client state `SYN_SENT` e jay. Random ISN security er jonno critical — predictable sequence number hole attacker TCP session hijack korte pare.
2. **SYN-ACK (Server -> Client):** Server connection ta nijer **SYN queue** (incomplete connection queue) e rakhe, nijer random `ISN_s` (dhorun `5000`) pick kore, ar `SYN=1, ACK=1, seq=5000, ack=1001` pathay. Server state `SYN_RECEIVED` e jay.
3. **ACK (Client -> Server):** Client `ACK=1, seq=1001, ack=5001` pathay ar state `ESTABLISHED` e jay. Server ei ACK pele connection ke SYN queue theke **accept queue** (complete connection queue, controlled by `net.core.somaxconn` ar `listen(backlog)`) e move kore. Application `accept()` call kore socket descriptor hate pay.

Notice korun: **Client 3rd packet (ACK) er shathei application data piggyback korte pare**, kintu server 3rd ACK paoar age bujhte pare na client er address spoofed kina. Eijonnoi TCP handshake minimum 1 full RTT ney.

**Connection Teardown (4-Way FIN):**

TCP full-duplex mane duita independent directional stream (Client -> Server ar Server -> Client). Tai bondho korar shomoy duita dik alada bhabe close hoy:

1. Active closer (dhorun Client) `FIN` pathay (`FIN_WAIT_1`). Etar mane: "Amar ar pathanor data nai, kintu tumi ekhono pathate paro" (**half-close**).
2. Passive closer (Server) `ACK` pathay (`CLOSE_WAIT`). Client `FIN_WAIT_2` e wait kore. Server er application baki response data pathiye shesh kore.
3. Server er kaaj shesh hole shey `FIN` pathay (`LAST_ACK`).
4. Client last `ACK` pathay ar **`TIME_WAIT`** state e dhuke jay. Server ACK pele `CLOSED` hoye jay.

Jodi kono abnormal crash, process kill, ba firewall timeout hoy, gracefully 4-way FIN na kore ekta `RST` (Reset) segment pathiye connection instantaneously tear down kora hoy.

### 3.2 `TIME_WAIT` State: Why It Exists and When It Hurts

Onek backend engineer `ss -tan` run kore hajar hajar `TIME_WAIT` socket dekhe panic kore. Kintu `TIME_WAIT` kono bug na — eta TCP er deliberate safety mechanism. Je side prothom `FIN` pathay (**active closer**), shei side `TIME_WAIT` state e thake **`2 * MSL`** (Maximum Segment Lifetime) shomoy dhore. Linux kernel e eta hardcoded **60 seconds** (`TCP_TIMEWAIT_LEN = 60 * HZ`).

`TIME_WAIT` duita critical problem solve kore:

1. **Reliable final ACK delivery:** Step 4 e client je last `ACK` pathalo, sheta jodi network e hariye jay, tahole server timeout hoye abar `FIN` retransmit korbe. Client jodi `TIME_WAIT` e thake, shey abar `ACK` pathiye server ke cleanly close korte parbe. Client aghei `CLOSED` hoye gele server er retransmitted `FIN` er uttore `RST` pathato, jar fole server error log korto.
2. **Preventing old duplicate packets from corrupting a new connection:** Dhorun `10.0.1.5:51234 -> 10.0.2.8:5432` connection close holo, ar 2 second porei same 4-tuple diye notun connection open holo. Network router e aatke thaka purono connection er ekta delayed packet jodi ekhon pouchay ar sequence number window er moddhe pore, sheta notun connection er data silently corrupt kore dibe. `2 * MSL` wait korle network er shob purono in-flight packet expire hoye jay.

**Kokhon `TIME_WAIT` production e problem hoy?**

Ekta client host e outbound connection er jonno ephemeral port range Linux default e `32768–60999` (~28,232 ports). Dhorun apnar API server ekta single downstream Redis ba Postgres IP:port e protiti HTTP request er jonno notun TCP connection khule ar close kore (active closer = API server). Jodi traffic 500 RPS hoy:

```text
Active TIME_WAIT sockets = 500 conn/sec * 60 sec = 30,000 > 28,232 available ephemeral ports
```

Result: **`EADDRNOTAVAIL` (Cannot assign requested address)**! Ephemeral port shesh.

**Shothik fix (priority order e):**

1. **Connection pooling / HTTP Keep-Alive** ([Connection Management & Pooling](/track-04-relational-databases/07-connection-management-pooling)): Connection reuse korle port churn 500/sec theke 0/sec e neme ashe. Eta-i 99% case e real fix.
2. **Expand ephemeral port range:** `net.ipv4.ip_local_port_range = 10240 65535` (~55k ports).
3. **Enable `net.ipv4.tcp_tw_reuse = 1`:** Outbound client socket er jonno TCP Timestamps (RFC 7323) verify kore safely 1 second er beshi purono `TIME_WAIT` socket reuse korte dey. **Warning:** `tcp_tw_recycle` kokhono enable korben na — eta NAT er pichone thaka client der packet drop korto ar Linux 4.12 theke permanently remove kora hoyeche.
4. **Multiple backend IPs / ports:** 4-tuple `(src_ip, src_port, dst_ip, dst_port)` unique hote hoy, tai extra destination IP ba extra local interface port limit multiply kore dey.

### 3.3 Flow Control vs Congestion Control (Slow Start, CUBIC, BBR)

Interview ar production debugging e shobcheye beshi mix-up hoy **flow control** ar **congestion control** er moddhe. Duto ekdom alada problem solve kore:

- **Flow control** = sender ke *receiver* overwhelm kora theke atkano (end-to-end).
- **Congestion control** = sender ke *intermediate network (routers/links)* overwhelm kora theke atkano (network-wide).

Sender ekshomoy maximum koto unacknowledged bytes "in flight" rakhte parbe ta decide hoy ei formula diye:

```text
Effective Window = min(cwnd, rwnd)
```

#### Flow Control (`rwnd` & Sliding Window)

Protiti TCP ACK packet e receiver tar **Receive Window (`rwnd`)** advertise kore — mane receiver er kernel buffer e ekhono koto byte khali jayga ache. Original TCP header e window field 16-bit chilo (max 65,535 bytes = 64 KB), ja high-speed long-distance network er jonno chhoto. Modern TCP **Window Scaling** (RFC 7323, negotiated in SYN) use kore eta ke 1 GB porjonto scale kore.

Jodi receiver er application slow hoye jay (dhorun GC pause ba disk stall), receiver buffer bhore giye `rwnd = 0` pathay. Sender data pathano pause kore, ar periodically tiny **Zero Window Probe (ZWP)** packet pathiye check kore buffer khali holo kina.

#### Congestion Control (`cwnd`: Slow Start, CUBIC & BBR)

Network er router buffer koto boro sheta sender jaane na. Tai TCP **Congestion Window (`cwnd`)** dynamically estimate kore:

1. **Slow Start:** Notun TCP connection shuru hoy Initial Window `IW = 10` segments (RFC 6928, roughly `10 * 1460 bytes = 14.6 KB`). Protiti ACK ashle `cwnd` 1 MSS bare — jar mane **protiti RTT te `cwnd` double hoy** (exponential growth: 10 -> 20 -> 40 -> 80 segments). Eta cholte thake jotokkhon na `cwnd` slow-start threshold (`ssthresh`) cross kore ba packet loss hoy. Note: eijonnoi chhoto HTTP response (< 14 KB) 1 RTT tei complete hoy, kintu 50 KB response slow-start er karone extra RTT ney!
2. **Congestion Avoidance (AIMD):** `ssthresh` cross korle classical TCP (Reno) linear growth e jay (+1 MSS per RTT) ar loss hole `cwnd` ordhek kore dey (Additive Increase, Multiplicative Decrease).
3. **Fast Retransmit & Fast Recovery:** Timeout (RTO, minimum 200ms on Linux) er jonno wait na kore, sender jodi same sequence number er **3 ta duplicate ACK** pay, shey bujhe ekta packet harise ar immediately shei packet retransmit kore.

**CUBIC (Loss-Based, Linux Default):**

High-bandwidth, high-latency links (long fat networks, e.g., 10 Gbps with 80ms RTT -> Bandwidth-Delay Product = 100 MB) e classical Reno er linear growth khub slow — ekta loss er por full speed e firte ghonta lege jeto. **CUBIC** (RFC 9438) `cwnd` growth ke ekta cubic function of time since last loss event (`W(t) = C * (t - K)^3 + W_max`) hisebe model kore:
- Loss er por `cwnd` 30% komay (`beta = 0.7`, Reno er 50% er cheye gentler).
- Tarpor druto purono max window (`W_max`) er kachakachi uthe, `W_max` er pashe slow hoye carefully probe kore, ar loss na hole abar speed baray.
- **Core flaw of CUBIC:** Eta **loss-based**. Router queue purapuri bhore giye packet drop na kora porjonto CUBIC speed baratei thake. Deep router buffer thakle queue bhore latency 20ms theke 500ms+ e chole jay (**bufferbloat**). Abar mobile/Wi-Fi te random radio noise e 1% packet drop hole CUBIC bhebe ney network congested ar bandwidth crush kore dey.

**BBR (Model-Based, Bottleneck Bandwidth & RTT):**

Google 2016 e **BBR** (ekhon BBRv2 / BBRv3 actively deployed on YouTube, Google Cloud, Cloudflare) introduce kore. BBR packet loss er jonno wait kore na; shey continuous network model build kore duita metric measure kore:
- **`BtlBw`** (Bottleneck Bandwidth): maximum observed delivery rate.
- **`RTprop`** (Round-Trip Propagation Time): minimum observed RTT (when queues are empty).

BBR er goal holo exact **Bandwidth-Delay Product** (`BDP = BtlBw * RTprop`) poriman data in-flight rakha ar **packet pacing** use kore exact `BtlBw` rate e packet chhara — jate pipe 100% full thake kintu router queue 0% full thake. Result: YouTube er global measurement e BBR p95 latency 50%+ komiyeche ar lossy mobile link e CUBIC er cheye 2x–10x beshi throughput diyeche.

### 3.4 Nagle's Algorithm and the Delayed ACK Trap

1984 e John Nagle dekhen telnet session e user protiti keystroke e 1 byte data pathacche — 1 byte payload + 20 byte IP header + 20 byte TCP header = **41 bytes (4000% overhead!)**. Eta thamanor jonno **Nagle's Algorithm** ashe:

- Jodi connection e kono unacknowledged data in-flight thake **ebong** notun data 1 full MSS (~1,460 bytes) er cheye chhoto hoy, tahole sender shei chhoto data buffer kore rakhe jotokkhon na previous ACK ashe ba buffer 1 MSS purno hoy.

Sunle bhalo lage, kintu modern backend e eta **TCP Delayed ACK** er shathe mile ekta brutal deadlock banay. Delayed ACK er niyom holo: receiver protiti packet er jonno sathe sathe ACK na pathiye **40ms (Linux) ba 200ms (Windows)** wait kore, jate response data er shathe ACK piggyback kora jay.

Ekhon dekhun ki hoy jokhon apnar app ekta HTTP/RPC request dui chunk e `write()` kore (dhorun `write(headers)` then `write(small_body)`):

```text
t = 0ms   : Client sends write1 (headers, 200 bytes). Sent immediately (no unACKed data).
t = 0.2ms : Client calls write2 (body, 150 bytes). Nagle sees unACKed write1 and 150 < MSS -> HOLDS write2!
t = 0.5ms : Server receives write1. Incomplete request, so server cannot reply yet.
            Server's Delayed ACK holds the ACK for 40ms waiting for a second packet or app reply.
t = 40.5ms: Server Delayed ACK timer expires -> sends bare ACK.
t = 41ms  : Client receives ACK -> Nagle finally releases write2!
t = 41.5ms: Server gets complete request and responds.
```

Dekhlen? **0.5ms er LAN call 41.5ms hoye gelo** — puro 80x latency jump, ar CPU 0% idle! Eijonno Redis, PostgreSQL drivers, Go (`net.Dial` sets `TCP_NODELAY = true` by default), Nginx (`tcp_nodelay on`), ar Kafka shobai interactive request-response socket e **`TCP_NODELAY`** enable kore Nagle off kore rakhe.

### 3.5 Head-of-Line (HoL) Blocking

Head-of-Line blocking mane ekta queue er shobar samner item atke gele pichoner ready item gulo o ber hote pare na. Web networking e eta dui layer e dekha jay ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)):

1. **Application-layer HoL (HTTP/1.1):** Ekta TCP connection e ekshomoy shudhu ekta HTTP request-response cholte pare (pipelining practice e broken). Tai browser ekta domain e 6 ta parallel TCP connection khule.
2. **Transport-layer HoL (HTTP/2 over TCP):** HTTP/2 ekta TCP connection er bhitore 100 ta independent stream (HTML, CSS, 50 ta API call) multiplex kore. Kintu niche **TCP** ei 100 ta stream ke ekta single ordered byte stream hisebe dekhe. Dhorun Stream 1 er packet #42 network e drop holo, kintu Stream 2–50 er packets #43–#90 thik shomoy pouchiye gelo. TCP kernel packet #43–#90 ke receive buffer e atke rakhbe jotokkhon na #42 retransmit hoye ashe (at least 1 RTT, ba RTO hole 200ms+).

Real-world math: Mobile 4G te 2% packet loss hole HTTP/2 over TCP onek shomoy HTTP/1.1 (with 6 connections) er cheye slow hoye jay, karon 1 ta lost packet 100% streams ke freeze kore dey! Ei transport-level HoL blocking TCP er architecture e fundamental — TCP na palte eta fix kora impossible.

### 3.6 UDP: Minimalist Transport and Real-World Use Cases

**UDP (User Datagram Protocol)** transport layer er bare-minimum abstraction. TCP er 20-byte minimum header er tulonay UDP header matro **8 bytes** (Source Port, Dest Port, Length, Checksum). Kono handshake nai, kono state machine nai, kono retransmission nai, kono ordering nai, kono congestion control nai. Protiti `sendto()` call exact ekta discrete **datagram** pathay — byte stream na (message boundaries preserved thake).

**UDP kothay unbeatable?**

- **DNS Queries ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)):** Ekta single request packet ar ekta single response packet (1 RTT total). TCP handshake korle DNS lookup latency double hoye jeto. (Payload > 512 bytes / EDNS limit ba zone transfer e DNS TCP te fallback kore.)
- **Real-Time Audio / Video (VoIP, Zoom, WebRTC):** ([Real-Time Communication](/track-02-networking/09-real-time-communication)) Voice packet 20ms por por jay. Ekta packet harale 20ms er tiny glitch keu notice kore na, kintu TCP er moto retransmit korle 150ms stutter hoye kotha bujha jabe na.
- **Fast-Paced Multiplayer Games:** Server protiti 16ms–50ms e (20–60 Hz tick rate) world snapshot pathay. Snapshot #100 harale retransmit korar dorkar nai — 30ms porei fresher Snapshot #101 chole ashbe.
- **High-Volume Metrics & Telemetry (StatsD, OpenTelemetry UDP, Syslog):** App server jodi metrics collector down hole TCP buffer full hoye block hoye jay, sheta catastrophic. Fire-and-forget UDP te metric drop holeo core API healthy thake.
- **Modern Transport Substrates (QUIC, WireGuard, VXLAN):** OS kernel ar corporate middlebox gulo notun IP protocol number (TCP=6, UDP=17 chhara) block kore dey (**protocol ossification**). Tai QUIC ar WireGuard UDP ke carrier hisebe use kore user space e nijer reliability, crypto, ar congestion control implement kore.

**UDP MTU Rule:** Internet er standard Ethernet MTU holo **1,500 bytes**. IPv6 minimum MTU **1,280 bytes**; IP + UDP header bad dile safe UDP payload size **<= 1,200 bytes**. Etar cheye boro datagram pathale IP fragmentation hoy — ar 1 ta fragment harale puro datagram discard hoye jay.

### 3.7 QUIC: 0-RTT, Connection Migration, and Stream Multiplexing

**QUIC (RFC 9000, standardized 2021)** holo Google-originated, IETF-standardized general-purpose transport protocol ja **UDP er upore user space e** chole ebong **HTTP/3** er foundation.

#### 1. Merged Transport + TLS 1.3 Handshake (1-RTT & 0-RTT)

TCP te TLS 1.3 alada layer hisebe TCP er upore boshe, tai 2 RTT lage ([TLS & HTTPS](/track-02-networking/05-tls-and-https)). QUIC er moddhe TLS 1.3 natively embedded — unencrypted QUIC exist-i kore na! Header er metadata porjonto (packet numbers, ACK frames) encrypted thake, jate intermediate routers/ISPs packet inspect ba tamper na korte pare.

- **1-RTT Handshake:** Prothom bar connect korle Client `Initial` packet e TLS `ClientHello` + transport parameters pathay. Server ek flight ei `ServerHello`, certificate, ar `Finished` ferot pathay. 1 RTT shesh hotei encrypted HTTP/3 request chole jay.
- **0-RTT Handshake:** Client jodi age server er sathe connect kore thake, shey server er cryptographic session ticket cache kore rakhe. Poroborti bar Client `Initial` packet er shathei **0-RTT encrypted application data** pathiye dey — handshake complete howar agei!
- **0-RTT Replay Risk:** Network attacker 0-RTT packet copy kore server e abar pathate pare (replay attack). Tai 0-RTT te **shudhu strictly idempotent request** (`GET`, safe cache lookup) allow korte hoy — `POST /payments` ba state-mutating request kokhono 0-RTT te accept kora jabe na ([Idempotency, Timeouts & Retries](/track-03-api-design/05-idempotency-timeouts-retries)).

#### 2. Connection Migration via Connection ID (CID)

TCP connection identify hoy 4-tuple diye: `(Source IP, Source Port, Dest IP, Dest Port)`. Apni basar Wi-Fi theke rasta-y namlen, phone er IP `192.168.1.42` theke cellular `103.45.12.9` hoye gelo — TCP er kache purono connection dead! Video stream buffer hoye jay, file upload restart ney.

QUIC 4-tuple er upor depend kore na. Protiti QUIC connection er ekta explicit **Connection ID (CID)** thake (up to 20 bytes, typically 64-bit). Phone IP change korleo QUIC same CID diye notun IP theke packet pathay. Server `PATH_CHALLENGE` / `PATH_RESPONSE` frame diye verify kore notun IP valid (anti-spoofing), ar **zero handshake** e active streams seamlessly continue kore! Load balancer er jonno ektu extra care lage — L4 load balancer ke 4-tuple hash er bodole QUIC CID parse kore consistent backend e route korte hoy ([Load Balancing](/track-02-networking/06-load-balancing)).

#### 3. True Stream Multiplexing (Zero Transport HoL Blocking)

QUIC connection er bhitore lightweight independent streams create kora jay (client-initiated bidirectional stream IDs `0, 4, 8...`, server-initiated `1, 5, 9...`, unidirectional `2, 6...` / `3, 7...`). Protiti stream er nijer offset tracking ar flow control thake, plus ekta connection-level flow control thake.

Packet #10 (carrying Stream 4 data) jodi drop hoy, packet #11 (carrying Stream 8 data) sathe sathe decrypt hoye Stream 8 er application handler e deliver hoye jay. Shudhu Stream 4 wait kore packet #10 retransmit howar jonno. Plus, QUIC er packet numbers **monotonically increasing** — retransmitted data notun packet number pay. Ete TCP er "retransmission ambiguity problem" (original packet er ACK naki retransmitted packet er ACK?) dur hoy, jar fole QUIC er RTT estimation ar loss recovery TCP er cheye onek sharp.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Go: Production TCP Server & Client (`TCP_NODELAY`, Keepalive, Deadlines)

Nicher Go example ta dekhay kivabe production-grade TCP listener ar client configure korte hoy — Nagle disable (`SetNoDelay(true)`), dead peer detect korte TCP Keepalive, per-operation deadlines jate goroutine hang na kore, ar graceful shutdown.

```go
// tcp_tuning.go — Production TCP server and client with explicit socket options & timeouts.
// Run: go run tcp_tuning.go
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"time"
)

const (
	listenAddr        = "127.0.0.1:9090"
	dialTimeout       = 2 * time.Second
	ioDeadline        = 5 * time.Second
	keepAliveInterval = 30 * time.Second
	maxLineBytes      = 64 * 1024 // 64 KB cap to prevent memory exhaustion
)

// configureTCPSocket applies production transport tuning to an established TCPConn.
func configureTCPSocket(conn *net.TCPConn) error {
	// Disable Nagle's algorithm to avoid 40ms/200ms Delayed ACK latency stalls on small RPCs.
	if err := conn.SetNoDelay(true); err != nil {
		return fmt.Errorf("set TCP_NODELAY: %w", err)
	}
	// Enable OS-level keepalive probes to detect half-open connections (e.g. silent NAT drop).
	if err := conn.SetKeepAlive(true); err != nil {
		return fmt.Errorf("enable keepalive: %w", err)
	}
	if err := conn.SetKeepAlivePeriod(keepAliveInterval); err != nil {
		return fmt.Errorf("set keepalive period: %w", err)
	}
	return nil
}

func handleConn(conn *net.TCPConn) {
	defer conn.Close()
	if err := configureTCPSocket(conn); err != nil {
		log.Printf("socket config error from %s: %v", conn.RemoteAddr(), err)
		return
	}

	reader := bufio.NewReader(io.LimitReader(conn, maxLineBytes))
	for {
		// Always bound blocking reads so idle or slowloris clients cannot pin goroutines forever.
		if err := conn.SetReadDeadline(time.Now().Add(ioDeadline)); err != nil {
			return
		}
		line, err := reader.ReadString('\n')
		if err != nil {
			if !errors.Is(err, io.EOF) {
				log.Printf("read error from %s: %v", conn.RemoteAddr(), err)
			}
			return
		}

		if err := conn.SetWriteDeadline(time.Now().Add(ioDeadline)); err != nil {
			return
		}
		if _, err := conn.Write([]byte("ACK:" + line)); err != nil {
			log.Printf("write error to %s: %v", conn.RemoteAddr(), err)
			return
		}
	}
}

func runClient(ctx context.Context, addr string) error {
	dialer := &net.Dialer{
		Timeout:   dialTimeout,
		KeepAlive: keepAliveInterval,
	}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("dial %s: %w", addr, err)
	}
	tcpConn := rawConn.(*net.TCPConn)
	defer tcpConn.Close()

	if err := configureTCPSocket(tcpConn); err != nil {
		return err
	}

	// Reuse the single connection for multiple small RPCs — zero TIME_WAIT churn.
	reader := bufio.NewReader(tcpConn)
	for i := 1; i <= 3; i++ {
		_ = tcpConn.SetDeadline(time.Now().Add(ioDeadline))
		if _, err := fmt.Fprintf(tcpConn, "ping-%d\n", i); err != nil {
			return fmt.Errorf("write ping-%d: %w", i, err)
		}
		resp, err := reader.ReadString('\n')
		if err != nil {
			return fmt.Errorf("read resp-%d: %w", i, err)
		}
		fmt.Printf("server replied: %s", resp)
	}
	return nil
}

func main() {
	lc := net.ListenConfig{KeepAlive: keepAliveInterval}
	ln, err := lc.Listen(context.Background(), "tcp", listenAddr)
	if err != nil {
		log.Fatalf("listen failed: %v", err)
	}
	defer ln.Close()

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go handleConn(conn.(*net.TCPConn))
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := runClient(ctx, listenAddr); err != nil {
		log.Fatalf("client failed: %v", err)
	}
}
```

Ekhane lokkho korun tin-ta production detail: prothomoto, `SetNoDelay(true)` chhoto `ping-1\n` frame gulo ke Nagle buffer e atke thaka theke bachay; ditiyoto, ekta connection e 3 ta RPC reuse kora hoyeche jate `TIME_WAIT` churn na hoy; tritiyoto, `io.LimitReader` ar `SetReadDeadline` slowloris client ba dead peer theke server memory ar goroutine protect kore.

### 4.2 Go: MTU-Safe UDP Telemetry / State Sync with Sequence Tracking

UDP er nijer sequence number ba loss detection nai. Real-world multiplayer game ba telemetry agent kivabe 1200-byte MTU budget er bhitore custom binary header diye out-of-order ar dropped packet handle kore, ta nicher code e dekhano holo.

```go
// udp_state_sync.go — MTU-safe UDP datagram framing with sequence numbers & stale-packet drop.
package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"time"
)

const (
	// Keep datagrams <= 1200 bytes to guarantee zero IPv4/IPv6 fragmentation across the Internet.
	maxSafeUDPPayload = 1200
	headerBytes       = 12 // 4-byte uint32 seq + 8-byte int64 unix nano timestamp
)

type StatePacket struct {
	Seq       uint32
	SentNanos int64
	Payload   []byte
}

func encodePacket(pkt StatePacket) ([]byte, error) {
	totalLen := headerBytes + len(pkt.Payload)
	if totalLen > maxSafeUDPPayload {
		return nil, fmt.Errorf("packet size %d exceeds MTU-safe limit %d", totalLen, maxSafeUDPPayload)
	}
	buf := make([]byte, totalLen)
	binary.BigEndian.PutUint32(buf[0:4], pkt.Seq)
	binary.BigEndian.PutUint64(buf[4:12], uint64(pkt.SentNanos))
	copy(buf[12:], pkt.Payload)
	return buf, nil
}

func decodePacket(raw []byte) (StatePacket, error) {
	if len(raw) < headerBytes {
		return StatePacket{}, errors.New("truncated UDP datagram")
	}
	return StatePacket{
		Seq:       binary.BigEndian.Uint32(raw[0:4]),
		SentNanos: int64(binary.BigEndian.Uint64(raw[4:12])),
		Payload:   raw[12:],
	}, nil
}

// ReceiverLoop reads UDP datagrams, discards stale out-of-order ticks, and counts gaps.
func ReceiverLoop(conn *net.UDPConn, stopAfter time.Duration) (received, dropped, stale uint64) {
	buf := make([]byte, maxSafeUDPPayload)
	var highestSeq uint32
	hasFirst := false
	deadline := time.Now().Add(stopAfter)

	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(deadline)
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			break // timeout or socket closed
		}
		pkt, err := decodePacket(buf[:n])
		if err != nil {
			continue
		}
		if !hasFirst {
			highestSeq = pkt.Seq
			hasFirst = true
			received++
			continue
		}
		if pkt.Seq <= highestSeq {
			// Stale or duplicate packet arrived late; ignore instead of rolling back state.
			stale++
			continue
		}
		if pkt.Seq > highestSeq+1 {
			dropped += uint64(pkt.Seq - highestSeq - 1)
		}
		highestSeq = pkt.Seq
		received++
	}
	return received, dropped, stale
}
```

Ei pattern ta game engine ar live telemetry te standard: packet #105 pouche gele pore ashle packet #103 ke silently discard kora hoy (`stale++`), retransmit kore latency barano hoy na. Ar `maxSafeUDPPayload = 1200` guarantee kore kono router packet ta fragment korbe na.

### 4.3 Linux Kernel (`sysctl`) + Nginx HTTP/3 (QUIC) Production Config

Production edge proxy ba high-QPS API server e Linux kernel default tuning onek shomoy outdated thake (CUBIC default, small accept queue, limited ephemeral ports). Nicher config e **BBR congestion control** enable kora, `TIME_WAIT` ar accept queue tune kora, ebong **Nginx 1.25+ e HTTP/3 over QUIC** chalu korar exact setup dewa holo ([Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)).

```bash
# /etc/sysctl.d/99-transport-tuning.conf
# Apply live with: sudo sysctl --system

# 1. Switch TCP congestion control from loss-based CUBIC to model-based BBR
# BBR requires the Fair Queueing (fq) packet scheduler for accurate pacing.
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# 2. Enlarge SYN and accept queues to absorb sudden traffic bursts without SYN drops
net.core.somaxconn = 16384
net.ipv4.tcp_max_syn_backlog = 16384
net.core.netdev_max_backlog = 16384

# 3. Expand ephemeral port range and allow safe TIME_WAIT reuse for outbound clients
net.ipv4.ip_local_port_range = 10240 65535
net.ipv4.tcp_tw_reuse = 1

# 4. Increase UDP/TCP socket buffers (critical for high-throughput QUIC and BDP links)
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.ipv4.tcp_rmem = 4096 87380 16777216
net.ipv4.tcp_wmem = 4096 65536 16777216

# 5. Disable slow-start-after-idle so pooled HTTP/2 & gRPC connections stay fast
net.ipv4.tcp_slow_start_after_idle = 0
```

```nginx
# /etc/nginx/conf.d/edge-quic.conf — Dual-stack HTTP/2 (TCP) + HTTP/3 (QUIC over UDP 443)
server {
    # TCP listener for HTTP/2 fallback (always required for networks blocking UDP 443)
    listen 443 ssl;
    http2 on;

    # UDP listener for QUIC / HTTP/3 with SO_REUSEPORT across worker processes
    listen 443 quic reuseport;

    server_name api.example.com;

    # QUIC mandates TLS 1.3
    ssl_protocols TLSv1.3;
    ssl_certificate     /etc/ssl/certs/api.example.com.pem;
    ssl_certificate_key /etc/ssl/private/api.example.com.key;

    # Enable 0-RTT early data carefully: only safe when backend rejects non-idempotent 0-RTT
    ssl_early_data on;
    quic_retry on; # Stateless address validation to mitigate UDP amplification DDoS
    quic_gso on;   # UDP Generic Segmentation Offload to cut QUIC user-space CPU cost

    # Disable Nagle on TCP connections for low-latency API responses
    tcp_nodelay on;

    location / {
        # Tell browsers that HTTP/3 (h3) is available on UDP 443 for the next 24 hours
        add_header Alt-Svc 'h3=":443"; ma=86400' always;

        # Forward early-data signal so upstream rejects 0-RTT on POST/DELETE (425 Too Early)
        proxy_set_header Early-Data $ssl_early_data;
        proxy_pass http://api_upstream;
    }
}
```

Ekhane duita critical detail ache:
1. `net.ipv4.tcp_slow_start_after_idle = 0` — default Linux config e ekta pooled TCP connection 1 RTO (~200ms) idle thaklei `cwnd` abar 10 segments e reset kore dey! Eta off korle long-lived connection pool (gRPC, Postgres, HTTP keep-alive) peak throughput dhore rakhe.
2. Nginx e `Early-Data $ssl_early_data` header pass kora hoyeche jate backend application non-idempotent route (`POST /orders`) e 0-RTT request ashle HTTP `425 Too Early` return kore replay risk block korte pare. Ar `quic_gso on` Linux kernel er UDP GSO use kore QUIC er CPU overhead 30–50% komay.

## 5. System Designer's Trade-offs

Transport protocol choose korar shomoy kono ekta protocol shob jaygay best na. Nicher matrix ta TCP, UDP, ar QUIC er core trade-offs compare kore:

| Dimension | TCP | UDP | QUIC (over UDP) |
|---|---|---|---|
| Header overhead | 20–60 bytes | 8 bytes | ~20–40 bytes (incl. UDP + CID) |
| Handshake latency (with TLS 1.3) | 2 RTT (1 TCP + 1 TLS) | 0 RTT (no handshake) | 1 RTT fresh, 0 RTT resumed |
| Reliability & ordering | Full reliable, strictly ordered byte stream | None (app must build if needed) | Full reliable per stream, unordered across streams |
| Head-of-Line (HoL) blocking | Yes (1 lost packet stalls entire connection) | No | No across streams (only within the affected stream) |
| Connection migration | No (bound to IP+port 4-tuple) | Stateless (app handles) | Yes (via 64-bit Connection ID) |
| Congestion control | Kernel-space (CUBIC, BBR) | None built-in | User-space pluggable (CUBIC, BBR) |
| Encryption | Optional (external TLS layer) | Optional (DTLS) | Mandatory TLS 1.3 built into transport |
| CPU cost at high throughput | Low (mature NIC hardware offload: TSO/GRO) | Very low | Higher (user-space crypto + syscalls; improving with GSO/eBPF) |
| Corporate firewall traversal | ~99.9% allowed (port 80/443) | Often blocked or rate-limited | ~90–95% allowed; ~5–10% blocked on UDP 443 |

### When to use

- **TCP:** Internal datacenter / VPC microservice calls (gRPC over HTTP/2, Postgres, Redis, Kafka), file transfer over stable wired links, ebong public APIs jekhane universal firewall compatibility ar low CPU overhead priority.
- **UDP:** Sub-50ms real-time media (VoIP, WebRTC video calls), multiplayer game state ticks, DNS lookups, ar high-volume fire-and-forget telemetry/metrics jekhane stale data retransmit korar cheye drop kora bhalo.
- **QUIC (HTTP/3):** Public-facing web/mobile edge traffic (CDN, API gateway, video streaming playback like YouTube/Instagram) jekhane user ra high-latency, lossy 4G/5G/Wi-Fi networks e thake ar frequent network switching kore ([Video Streaming Platform](/track-15-case-studies/05-video-streaming-platform)).

### When NOT to use

- **Avoid TCP** for interactive voice/video calls or 60Hz game loops — packet loss e retransmission ar HoL blocking jitter 500ms+ e niye jabe.
- **Avoid raw UDP** for financial transactions, CRUD APIs, ba ordered messaging — apnake nijeke reliability, congestion control, ar encryption rebuild korte hobe (essentially poorly reinventing QUIC).
- **Avoid QUIC** as the *only* protocol without TCP fallback (corporate networks UDP 443 drop kore) ebong ultra-high-throughput internal datacenter links (10–100 Gbps East-West traffic) jekhane kernel TCP + hardware TSO/GRO CPU efficiency te QUIC ke haray.

### Pros

- **TCP:** Battle-tested 40+ years, hardware-accelerated on every NIC, universal firewall passage, zero extra user-space runtime needed.
- **UDP:** Zero handshake latency, minimal 8-byte header, exact message framing, complete control over retry/drop semantics.
- **QUIC:** Faster cold connections (1-RTT / 0-RTT), eliminates cross-stream HoL blocking, seamless Wi-Fi-to-4G migration, always encrypted, evolves at app release speed instead of OS kernel speed.

### Cons

- **TCP:** Slow 2–3 RTT cold start with TLS, transport-level HoL blocking under HTTP/2, breaks on IP change, slow protocol evolution due to middlebox ossification.
- **UDP:** No congestion control (easy to accidentally self-DDoS your own network), no delivery/ordering guarantees, prone to amplification attacks if unauthenticated.
- **QUIC:** 1.5x–2x higher CPU usage than tuned kernel TCP at identical Gbps (though UDP GSO/GRO narrows the gap), stateful L4 load balancing requires CID-aware routing, ~5–10% enterprise firewalls block UDP 443.

### Alternatives

- **WebRTC (ICE + DTLS + SRTP / SCTP over UDP):** Browser-to-browser peer-to-peer media ar partially reliable data channel er jonno industry standard ([Real-Time Communication](/track-02-networking/09-real-time-communication)).
- **MPTCP (Multipath TCP):** Single TCP connection ke Wi-Fi ar cellular duita path e simultaneously chalanor kernel extension (Apple Siri / iCloud use kore), kintu middlebox support limited.
- **SCTP (Stream Control Transmission Protocol):** Telecom signaling e multi-streaming ar multi-homing dey, kintu public internet NAT/firewall blockage er karone web e adopt hoy nai (QUIC er spiritual ancestor).
- **RDMA / RoCE (Remote Direct Memory Access):** AI training cluster ar ultra-low-latency trading datacenter e kernel bypass kore microsecond-level transfer dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Ephemeral port exhaustion from `TIME_WAIT` flood.**
  *Symptom:* Load spike er shomoy API server Redis, Postgres, ba downstream microservice e call korte giye `EADDRNOTAVAIL` / `Cannot assign requested address` error dey, ar `ss -s` e 28,000+ `TIME_WAIT` socket dekhay.
  *Root cause:* Protiti incoming request e notun outbound TCP connection open kore close kora hocche (connection pooling / HTTP Keep-Alive off). Active closer hisebe API server protiti closed socket 60 second `TIME_WAIT` e dhore rakhche.
  *Fix:* HTTP client e persistent Keep-Alive agent (`maxSockets`) ebong DB/Redis e connection pool enable korun. Secondary defense hisebe `net.ipv4.ip_local_port_range = 10240 65535` ar `net.ipv4.tcp_tw_reuse = 1` set korun.

- **Mysterious 40ms or 200ms p99 latency spikes on LAN RPCs.**
  *Symptom:* Internal service call er p50 latency 1ms, kintu specific small POST/RPC endpoint e latency exact 40ms (Linux) ba 200ms (Windows) e stick hoye thake, CPU ar DB load low thaka shotteo.
  *Root cause:* Nagle's algorithm + TCP Delayed ACK deadlock. Client dui separate `write()` call e header ar chhoto body pathacche; Nagle second write hold kore ache ACK er jonno, ar server er Delayed ACK hold kore ache 40ms/200ms.
  *Fix:* Shob interactive RPC, database, cache, ar HTTP socket e `TCP_NODELAY` enable korun (ba write gulo `writev()` / single buffer e coalesce kore pathan).

- **Accept queue overflow causing silent 1-second connection stalls.**
  *Symptom:* Traffic burst e client er p99 connect time hothat 1,000ms (ba 3,000ms) e jump kore, kintu app CPU normal. `netstat -s | grep -i listen` e `times the listen queue of a socket overflowed` counter barche.
  *Root cause:* Linux `net.core.somaxconn` (older defaults 128) ba app `listen(backlog)` chhoto thakay accept queue bhore geche. Kernel incoming ACK drop korche, ar client TCP initial SYN retransmit timeout (1s -> 2s -> 4s exponential backoff) e porche.
  *Fix:* `net.core.somaxconn` ebong `net.ipv4.tcp_max_syn_backlog` baran (e.g., `16384`), application er listen backlog match korun, ebong event loop / accept worker thread block hote diben na.

- **CUBIC throughput collapse and bufferbloat on mobile networks.**
  *Symptom:* Datacenter e API super fast, kintu 4G/5G user der video start time slow ar p99 latency 2s+, even though user er link e plenty bandwidth ache.
  *Root cause:* Loss-based CUBIC random wireless packet loss ke network congestion bhebe `cwnd` bar bar 30% cut kore dey, ar cellular tower er deep buffer bhore giye bufferbloat create kore.
  *Fix:* Edge servers ar CDN origin e `net.core.default_qdisc = fq` ebong `net.ipv4.tcp_congestion_control = bbr` enable korun; mobile edge e QUIC + BBR deploy korun.

- **QUIC deployment breaking users behind strict corporate firewalls.**
  *Symptom:* HTTP/3 launch korar por 5–8% enterprise office user er page 5–10 second hang hoye thake ba timeout khay.
  *Root cause:* Corporate firewall UDP port 443 silently drop korche (no ICMP unreachable), ar client TCP fallback korte onek deri korche.
  *Fix:* Shobshomoy TCP 443 (HTTP/2) active rakhun, `Alt-Svc` header diye QUIC advertise korun, ar client SDK te **Happy Eyeballs** race (QUIC ar TCP parallel try with ~200ms head start for QUIC) use korun.

- **0-RTT replay vulnerability causing duplicate charges or actions.**
  *Symptom:* QUIC / TLS 1.3 0-RTT enable korar por intermittent duplicate order creation ba double wallet debit dekha jacche.
  *Root cause:* Network attacker ba flaky mobile radio 0-RTT packet duplicate kore pathiyeche, ar server non-idempotent `POST` request ke 0-RTT early data te execute kore diyeche ([Network Security & DDoS](/track-12-security/08-network-security-ddos)).
  *Fix:* Edge proxy theke `Early-Data: 1` header forward korun; backend shudhu safe/idempotent `GET`/`HEAD` request 0-RTT te allow korbe, ar mutating request e HTTP `425 Too Early` return korbe (plus business-level idempotency keys enforce korun).

### 1-Minute Cheat Sheet

- **TCP** = reliable, ordered byte stream, 20B+ header, 3-way handshake (1 RTT), 4-way FIN teardown; **UDP** = unreliable datagrams, 8B header, 0 handshake; **QUIC** = encrypted, multi-stream reliable transport over UDP.
- **`TIME_WAIT` (2*MSL = 60s)** active closer e thake delayed duplicate packet atkate ar final ACK retransmit korte — port exhaustion fix holo **connection pooling**, `tcp_tw_recycle` na.
- **`Effective Window = min(cwnd, rwnd)`** — `rwnd` receiver ke bachay (flow control), `cwnd` network routers ke bachay (congestion control).
- **Slow Start** `IW=10` (~14.6 KB) theke shuru kore protiti RTT te double hoy; pooled connection e `tcp_slow_start_after_idle = 0` set korun.
- **CUBIC** loss-based (bufferbloat + wireless loss sensitive); **BBR** model-based (`BtlBw` + `RTprop` pacing) — mobile/WAN p99 latency ar throughput e game-changer.
- **Nagle + Delayed ACK** mile 40ms/200ms mystery stall banay — interactive API/RPC socket e shobshomoy **`TCP_NODELAY`** on rakhun.
- **TCP-level HoL blocking** HTTP/2 er ekta lost packet diye shob multiplexed stream freeze kore dey; **QUIC** independent streams diye eta eliminate kore.
- **QUIC 1-RTT / 0-RTT** TLS 1.3 ke transport e merge kore latency komay — kintu 0-RTT replayable, tai shudhu idempotent requests allow korun (`425 Too Early` for writes).
- **QUIC Connection Migration** IP+port 4-tuple er bodole **Connection ID (CID)** use kore — Wi-Fi -> 4G switch e active calls/streams kete jay na.
- **UDP safe payload <= 1,200 bytes** (IP fragmentation erate); production QUIC deployment e shobshomoy **TCP 443 fallback** rakhun.
