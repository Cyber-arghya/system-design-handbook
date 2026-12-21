---
title: "OSI & TCP/IP Models"
description: "Layer-by-layer networking responsibilities, packet encapsulation, URL-to-response walkthrough, IP/CIDR/subnetting, NAT, and ports and sockets."
---

# OSI & TCP/IP Models

> Network ke "magic wire" bhebe coding korle production e latency spike, port exhaustion, ar silent packet drop debug kora impossible — ei module e amra browser er URL bar theke server er socket porjonto puro packet journey ta layer-by-layer khule dekhbo.

**Prerequisites:** [Performance: Latency, Throughput & Percentiles](/track-01-foundations/03-performance-latency-throughput)

## 1. Core Intuition & Problem Statement

Dhorun apnar checkout microservice staging e 100% pass koreche, kintu production e Black Friday er din hothat `ECONNRESET` ar `ETIMEDOUT` error barche. CPU 20%, memory 30%, database query 4ms — tobuo user page load korte 15 second lagche ba request fail hocche. Kothay problem?

Karon ta application code e na, **network stack** e:

- Apnar private subnet er shob container ekta single NAT Gateway diye payment provider ke call korche — ar 55,000 concurrent outbound connection e ephemeral port shesh hoye gese.
- Load balancer ta L4 mode e cholche, kintu backend server e `somaxconn` queue chhoto thakay SYN packet silently drop hocche.
- VPN tunnel er karone Path MTU 1500 byte theke 1420 byte e neme esheche, ar firewall ICMP message block koray boro JSON response hang hoye jacche.

Ei dhoroner production incident solve korar jonno apnake jante hobe data kibhabe ekta application theke ber hoye electric signal ba light pulse hoye duniya ghurte ghurte onno server er process e pouchay.

**Layered networking models** (OSI ar TCP/IP) ei complexity ke manage korar jonno banano hoyeche. Ekta analogy dei: dhorun apni Dhaka theke London e ekta confidential chithi pathaben.

1. Apni Bangla ba English e chithi likhlen (**Application layer**).
2. Chithi ta encrypt kore sealed kham e dhukalen (**Presentation / TLS**).
3. Kham er opore recipient er naam ar apartment number likhlen jate building e dhuke thik manush paay (**Transport / Port**).
4. Boro courier envelope e London er street address ar postcode likhlen jate international sorting hub shothik shohor e pathay (**Network / IP**).
5. Delivery truck er driver shudhu airport theke next depot er address dekhe parcel transfer kore (**Data Link / MAC**).
6. Airplane, road, ar fuel diye parcel ta physically move kore (**Physical layer**).

Protiti layer shudhu nijer kaaj niye chinta kore ar upor-nicher layer ke ekta clean interface dey. Apni jodi chithir bhasha change koren (HTTP/1.1 theke HTTP/3), tahole fiber optic cable ba Ethernet switch change korte hoy na. Abr Wi-Fi theke 5G te switch korle browser er HTML parser change korte hoy na. Ei **separation of concerns** chhara aajker global internet toiri kora shombhob chilo na.

System design interview ar real production debugging e ei model gulo protidin ashe: "Amra ki L4 na L7 load balancer nibo?", "VPC te `/16` CIDR ke kibhabe subnet e bhag korbo?", "Ekta single Node.js server 65,535 er beshi connection handle korte pare ki na?" — ei shob proshner uttor ei module er core concept gulo thekei ashe.

## 2. Architecture & Visual Diagram

Nicher duti diagram e amra dekhbo (1) OSI 7-layer model er shathe real-world TCP/IP 4-layer stack er mapping ebong packet encapsulation flow, ar (2) browser e ekta URL type korle end-to-end kon kon network step execute hoy.

```mermaid
flowchart TB
  subgraph OSI["OSI 7-Layer Reference Model"]
    L7["L7: Application (HTTP, DNS, gRPC)"]
    L6["L6: Presentation (TLS, JSON, Protobuf)"]
    L5["L5: Session (Session state, RPC)"]
    L4["L4: Transport (TCP, UDP — Ports)"]
    L3["L3: Network (IPv4, IPv6 — IP Address)"]
    L2["L2: Data Link (Ethernet, Wi-Fi — MAC)"]
    L1["L1: Physical (Fiber, Copper, Radio)"]
    L7 --> L6 --> L5 --> L4 --> L3 --> L2 --> L1
  end

  subgraph TCPIP["TCP/IP 4-Layer Practical Stack"]
    T4["Application Layer (HTTP, TLS, DNS)"]
    T3["Transport Layer (TCP, UDP, QUIC)"]
    T2["Internet Layer (IP, ICMP, BGP)"]
    T1["Network Access Layer (Ethernet, ARP, PHY)"]
    T4 --> T3 --> T2 --> T1
  end

  subgraph PDU["Encapsulation (Bytes on the Wire)"]
    P4["App Payload (HTTP Request)"]
    P3["TCP Header (20B) + Payload = Segment"]
    P2["IP Header (20B) + Segment = Packet"]
    P1["Eth Header (14B) + Packet + FCS (4B) = Frame"]
    P4 --> P3 --> P2 --> P1
  end

  L7 -. "maps to" .-> T4
  L4 -. "maps to" .-> T3
  L3 -. "maps to" .-> T2
  L2 -. "maps to" .-> T1
  T4 -. "produces" .-> P4
  T3 -. "wraps into" .-> P3
  T2 -. "wraps into" .-> P2
  T1 -. "wraps into" .-> P1
```

**Diagram walkthrough:**

- **OSI model** holo 7-layer conceptual vocabulary — system engineer ra eta use kore exact layer indicate korte ("L4 load balancer", "L7 WAF", "L3 VPC router").
- **TCP/IP model** holo actual internet er implementation — ekhane OSI er L7, L6, ar L5 mile ekta **Application Layer** hoye geche, ar L2 + L1 mile **Network Access Layer**.
- **Encapsulation** flow dekhacche kivabe protiti layer nijer header add kore: HTTP payload → TCP **Segment** (+20B) → IP **Packet** (+20B) → Ethernet **Frame** (+14B header, +4B FCS trailer). Receiver side e thik ulto process (decapsulation) hoye original payload ta app process e pouchay.

## 3. Deep Dive & Working Mechanism

### 3.1 Layer-by-Layer Responsibilities (OSI vs TCP/IP)

System design e protiti layer er responsibility, addressing unit, ar common hardware/software clear thaka dorkar:

| OSI Layer | TCP/IP Layer | PDU Name | Addressing | Key Protocols | Typical Devices / Infra |
|---|---|---|---|---|---|
| L7 Application | Application | Data / Message | Hostname, URI | HTTP/1.1, HTTP/2, HTTP/3, DNS, gRPC, SMTP | Reverse Proxy, API Gateway, CDN, Web Server |
| L6 Presentation | Application | Data | Encoding / Cipher | TLS 1.3, Gzip/Brotli, UTF-8, Protobuf | TLS Terminator, App Runtime |
| L5 Session | Application | Data | Session ID | RPC session, WebSocket framing, NetBIOS | App Runtime, Session Store |
| L4 Transport | Transport | Segment (TCP) / Datagram (UDP) | Port (16-bit) | TCP, UDP, QUIC (over UDP) | L4 Load Balancer (NLB), Stateful Firewall |
| L3 Network | Internet | Packet | IPv4 (32-bit) / IPv6 (128-bit) | IP, ICMP, BGP, OSPF, IPSec | Router, VPC Route Table, NAT Gateway |
| L2 Data Link | Network Access | Frame | MAC Address (48-bit) | Ethernet (802.3), Wi-Fi (802.11), ARP, VLAN | L2 Switch, NIC, Wireless AP |
| L1 Physical | Network Access | Bits / Signals | None (voltage/light) | 10GbE Fiber, Cat6A Copper, 5G Radio | Fiber Transceiver, Repeater, Hub |

Protiti layer er asol kaj ta bujhe nin:

- **L1 (Physical):** Raw `0` ar `1` bit ke electrical voltage (copper), light pulse (fiber optic), ba radio wave (Wi-Fi/5G) te convert kore. Ekhane packet ba address er kono dharona nai.
- **L2 (Data Link):** Ek-i local network (broadcast domain) er bhitore ekta device theke next hop e frame pathay **MAC address** (e.g., `00:1A:2B:3C:4D:5E`) use kore. **ARP (Address Resolution Protocol)** ekta IP address er corresponding MAC address khuje ber kore. Frame er sheshe 4-byte **FCS (Frame Check Sequence)** thake error detection er jonno.
- **L3 (Network):** Multiple network er moddhe end-to-end routing kore **IP address** use kore. Protiti hop e router packet er destination IP dekhe, routing table theke next hop decide kore, L2 Ethernet header ta replace kore notun next-hop MAC boshay, ar IP header er **TTL (Time to Live)** 1 komay (TTL 0 hole packet drop hoy jate infinite routing loop na hoy).
- **L4 (Transport):** Host-to-host delivery ke **process-to-process** delivery te convert kore **port number** diye. TCP reliable, ordered byte stream ar congestion control dey; UDP lightweight, connectionless datagram dey ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)).
- **L5–L7 (Session, Presentation, Application):** Modern stack e TLS encryption (L6), connection/session management (L5), ar application protocol jemon HTTP/gRPC (L7) ekshathe application runtime ba proxy te handle hoy.

### 3.2 Encapsulation, MTU, MSS, and Packet Overhead

Jokhon apnar API server ekta 1,000-byte JSON response send kore, sheta raw wire e 1,000 byte hisebe jay na. Protiti layer nijer control metadata wrap kore:

1. **Application payload:** HTTP response headers + JSON body = 1,000 bytes.
2. **L4 Encapsulation:** Kernel 20-byte **TCP header** (source port, dest port, sequence number, ack number, flags, window size, checksum) add kore. TCP options (timestamps, SACK) thakle header 32–60 bytes hote pare. Total segment = 1,020 bytes.
3. **L3 Encapsulation:** Kernel 20-byte **IPv4 header** (source IP, dest IP, TTL, protocol=6 for TCP, checksum) add kore. IPv6 header fixed 40 bytes. Total packet = 1,040 bytes.
4. **L2 Encapsulation:** NIC 14-byte **Ethernet header** (dest MAC 6B, src MAC 6B, EtherType 2B) ar 4-byte **FCS trailer** add kore. Total frame = 1,058 bytes.

**MTU (Maximum Transmission Unit)** holo ekta single L2 frame e maximum koto byte L3 packet dhora jay. Standard Ethernet e **MTU = 1,500 bytes**.

- **MSS (Maximum Segment Size)** = `MTU - IP header - TCP header`.
- IPv4 + standard TCP te: `1500 - 20 - 20 = 1460 bytes`.
- IPv6 + standard TCP te: `1500 - 40 - 20 = 1440 bytes`.
- Cloud data center er internal network (jemon AWS VPC intra-AZ traffic) e **Jumbo Frames (MTU = 9,000 bytes)** support kore, ja high-throughput database replication ba Kafka broker traffic e per-packet CPU overhead 6x porjonto komay.

Jodi kono intermediate tunnel (WireGuard, IPSec VPN, VXLAN overlay in Kubernetes) extra encapsulation header (e.g., 50–80 bytes) add kore, tahole effective **Path MTU** 1500 theke kome 1420–1450 hoye jay. IPv4 packet e **DF (Don't Fragment)** bit set thakle router packet drop kore sender ke `ICMP Type 3 Code 4 (Fragmentation Needed)` pathay — etake bole **Path MTU Discovery (PMTUD)**.

### 3.3 End-to-End Walkthrough: What Happens When You Type a URL

Dhorun apni browser e `https://api.shopbd.com/v1/orders/42` likhe Enter chaplen. Cold connection (konokichu cached nai) e shuru theke shesh porjonto exact sequence ta erokom:

```mermaid
sequenceDiagram
  participant B as Browser
  participant DNS as Recursive DNS Resolver
  participant GW as Home Router / NAT
  participant Edge as Cloud Edge / L7 LB
  participant App as Backend API Server

  B->>DNS: 1. UDP Port 53 Query api.shopbd.com (A / AAAA)
  DNS-->>B: 2. Response 203.0.113.50 (TTL 300s)
  B->>GW: 3. TCP SYN (src 192.168.1.10:52341 -> 203.0.113.50:443)
  GW->>Edge: 4. SNAT TCP SYN (src 198.51.100.7:41002 -> 203.0.113.50:443)
  Edge-->>GW: 5. TCP SYN-ACK
  GW-->>B: 6. Reverse NAT TCP SYN-ACK
  B->>Edge: 7. TCP ACK + TLS 1.3 ClientHello (SNI api.shopbd.com)
  Edge-->>B: 8. TLS 1.3 ServerHello + Cert + Finished
  B->>Edge: 9. TLS Finished + Encrypted HTTP/2 GET /v1/orders/42
  Edge->>App: 10. L7 Proxy Forward over private VPC (10.0.2.15:8080)
  App-->>Edge: 11. HTTP 200 OK JSON Payload
  Edge-->>B: 12. Encrypted HTTP/2 200 OK Response
```

Step-by-step ki ghote (with realistic latency budget for a 30ms RTT link):

1. **URL Parsing & HSTS Check (~0.1ms):** Browser protocol (`https`), host (`api.shopbd.com`), default port (`443`), ar path (`/v1/orders/42`) parse kore. HSTS preload list check kore insure kore je plain HTTP port `80` e request jabe na.
2. **DNS Resolution (~15–40ms cold, <1ms cached):** Browser age nijer DNS cache check kore → tarpor OS cache (`/etc/hosts` + systemd-resolved) → tarpor ISP/8.8.8.8 recursive resolver e UDP port 53 (ba DoH) query pathay. Resolver root → `.com` TLD → authoritative nameserver ghure `203.0.113.50` return kore ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)).
3. **Routing & ARP Lookup (~1–2ms if uncached):** OS routing table check kore dekhe `203.0.113.50` local subnet (`192.168.1.0/24`) e nai, tai default gateway (`192.168.1.1`) er dike pathate hobe. Gateway er MAC address ARP cache e na thakle local LAN e ARP broadcast pathiye MAC collect kore.
4. **TCP 3-Way Handshake (1 RTT ≈ 30ms):** OS ekta ephemeral port (e.g., `52341`) allocate kore `SYN` pathay. Home router SNAT kore private source IP (`192.168.1.10:52341`) ke public IP (`198.51.100.7:41002`) e translate kore. Server `SYN-ACK` dey, client `ACK` pathay ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)).
5. **TLS 1.3 Handshake (1 RTT ≈ 30ms):** Client `ClientHello` te SNI (`api.shopbd.com`), ALPN (`h2`), ar Diffie-Hellman key share pathay. Server certificate ar `ServerHello` return kore. Shared symmetric session key derive hoye encrypted channel ready hoy ([TLS & HTTPS](/track-02-networking/05-tls-and-https)).
6. **HTTP Request & Load Balancing (~30–50ms):** Client encrypted `GET /v1/orders/42` frame pathay ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)). Cloud Edge / L7 Load Balancer TLS terminate kore, HTTP path ar header dekhe healthy backend instance (`10.0.2.15:8080`) e private VPC connection pool diye request forward kore ([Load Balancing](/track-02-networking/06-load-balancing)).
7. **Backend Execution & Response (~5–20ms):** Backend server er event loop (`epoll`/`kqueue`) socket readable notification pay, bytes read kore, DB/cache query kore, `200 OK` JSON response write kore.
8. **Decapsulation & Rendering (~5ms):** Response frame gulo router, NAT, ar NIC diye client e fere → kernel TCP reorder + TLS decrypt kore → browser JSON/HTML parse kore UI te dekhay.

**Total Time to First Byte (TTFB):** Cold connection e `~20ms (DNS) + 30ms (TCP) + 30ms (TLS) + 45ms (HTTP + App) ≈ 125ms`. Warm keep-alive connection e DNS, TCP, TLS skip hoy, tai TTFB neme ashe `~45ms` e — etai keno connection pooling ar HTTP/2 multiplexing production latency 60%+ komay.

### 3.4 IP Addressing, CIDR, Subnets, and NAT

#### IPv4 vs IPv6 and Private Address Ranges

- **IPv4:** 32-bit address (`2^32 = 4,294,967,296` total addresses), dotted-decimal format (`203.0.113.50`). Public IPv4 address officially exhausted — tai aajker internet NAT ar IPv6 er upor nirbhorshil.
- **IPv6:** 128-bit address (`3.4 × 10^38` addresses), hex format (`2001:db8:85a3::8a2e:370:7334`). NAT lagena, protiti container ba IoT device nijer globally routable address pete pare.
- **RFC 1918 Private IPv4 Ranges** (public internet e route hoy na, internal VPC/LAN e use hoy):
  - `10.0.0.0/8` — 16,777,216 IPs (cloud VPC er default choice)
  - `172.16.0.0/12` — 1,048,576 IPs (Docker default bridge network `172.17.0.0/16`)
  - `192.168.0.0/16` — 65,536 IPs (home/office router)
- **Special Ranges:** `127.0.0.0/8` (loopback / localhost), `169.254.0.0/16` (link-local, AWS/GCP EC2 instance metadata service lives at `169.254.169.254`).

#### CIDR Notation & Subnet Math

**CIDR (Classless Inter-Domain Routing)** ekta IP range ke `<base-ip>/<prefix-length>` format e lekhe. Prefix length `/N` mane prothom `N` bit holo **network prefix** (fixed), baki `32 - N` bit holo **host bits** (assignable).

- Total IPs in a `/N` block = `2^(32 - N)`.
- Standard usable hosts = `2^(32 - N) - 2` (prothom IP = network address, shesh IP = broadcast address).
- **Cloud VPC Gotcha (AWS/Azure/GCP):** AWS protiti subnet e **5 ta IP reserve kore**: `.0` (network), `.1` (VPC router), `.2` (VPC DNS), `.3` (future use), ar last IP (broadcast). Tai ekta `/24` subnet e 256 total IP thakleo AWS e usable IP shudhu **251 ta**, ar ekta `/28` subnet e 16 er moddhe shudhu **11 ta** usable!

Common CIDR reference table for cloud architecture:

| CIDR Prefix | Subnet Mask | Total IPs | Usable (Standard) | Usable (AWS VPC) | Typical Use Case |
|---|---|---|---|---|---|
| `/16` | `255.255.0.0` | 65,536 | 65,534 | 65,531 | Entire production VPC |
| `/20` | `255.255.240.0` | 4,096 | 4,094 | 4,091 | Large Kubernetes (EKS) worker subnet |
| `/24` | `255.255.255.0` | 256 | 254 | 251 | Standard app / public ALB subnet per AZ |
| `/26` | `255.255.255.192` | 64 | 62 | 59 | Small database or cache subnet |
| `/28` | `255.255.255.240` | 16 | 14 | 11 | Transit Gateway attachment / minimal subnet |
| `/32` | `255.255.255.255` | 1 | 1 | 1 | Exact single host (firewall allowlist rule) |

**Longest Prefix Match (LPM):** Jokhon ekta router er route table e multiple matching CIDR thake (e.g., `0.0.0.0/0 → NAT GW`, `10.0.0.0/16 → Local`, `10.0.5.0/24 → VPN Peer`), router shobshomoy **shobcheye boro prefix length (most specific route)** select kore. Tai `10.0.5.42` jabe VPN Peer e (`/24` beats `/16` and `/0`).

#### NAT (Network Address Translation)

NAT holo IP packet er header rewrite kore ekta IP/port ke onno IP/port e map korar mechanism:

1. **SNAT (Source NAT / PAT / Masquerade):** Private subnet er server (`10.0.10.25:51200`) jokhon public internet (`52.94.236.248:443`) e request pathay, NAT Gateway source IP:port rewrite kore nijer public IP (`54.210.12.8:34011`) boshay ar kernel er **conntrack (connection tracking) table** e mapping save rakhe. Return packet ashle table dekhe reverse translate kore `10.0.10.25:51200` e ferot dey.
2. **DNAT (Destination NAT):** Public IP te incoming packet (`54.210.12.8:443`) ashle router/LB destination IP rewrite kore private backend (`10.0.10.25:8080`) e pathay. Port forwarding ar L4 load balancing e eta use hoy.
3. **NAT Throughput & Port Limit:** Ekta single NAT public IP theke kono **specific destination IP + port** (e.g., Stripe API `54.187.205.235:443`) e maximum ~55,000–64,512 concurrent TCP connection khola jay (ephemeral port count er karone). Scale barale multiple Elastic IP attach korte hoy ba NAT Gateway shoriye VPC Endpoint (AWS PrivateLink) use korte hoy ([Cloud Architecture Fundamentals](/track-11-devops-cloud/08-cloud-architecture-fundamentals)).

### 3.5 Ports, Sockets, and the 5-Tuple

Ekta server e ekshathe Nginx (443), PostgreSQL (5432), Redis (6379), ar SSH (22) cholte pare karon **16-bit port number** (`0–65535`) operating system ke bole dey packet ta kon process e deliver hobe:

- **Well-Known Ports (`0–1023`):** System/privileged port (Linux e bind korte root ba `CAP_NET_BIND_SERVICE` lage) — SSH (22), DNS (53), HTTP (80), HTTPS (443).
- **Registered Ports (`1024–49151`):** Application service port — PostgreSQL (5432), Redis (6379), Kafka (9092), HTTP alt (8080).
- **Ephemeral / Dynamic Ports (`49152–65535` IANA, Linux default `32768–60999`):** Client outbound connection kholar shomoy OS automatically ekta free ephemeral port assign kore.

#### The 5-Tuple & The "65,535 Connection Limit" Myth

Protiti active TCP connection uniquely identified hoy ekta **5-tuple** diye:

```text
(protocol, src_ip, src_port, dst_ip, dst_port)
Example: (TCP, 198.51.100.7, 52341, 203.0.113.50, 443)
```

Interview te khub common ekta trap proshno: *"Ekta server jodi port 443 e listen kore, sheta ki maximum 65,535 ta concurrent connection handle korte pare?"*

**Na! Eta ekta myth.** Port `443` holo `dst_port`. Client ra different `src_ip` ar different `src_port` niye connect kore — protiti `(src_ip, src_port)` combination ekta unique 5-tuple toiri kore! Ekta well-tuned Linux server (sufficient RAM + high file descriptor limit `ulimit -n`) ekta single port `443` ei **1,000,000+ concurrent WebSocket/TCP connection** dhore rakhte pare (WhatsApp, Discord, Phoenix/Elixir servers routinely do this).

**65,535 limit ta kothay hit kore?** Outbound side e! Jodi ekta **reverse proxy (Nginx)** ekta single upstream backend (`10.0.2.15:8080`) e nijera ekta local IP (`10.0.1.5`) theke connection khole, tahole `src_ip`, `dst_ip`, `dst_port` tinoi fixed — change hoy shudhu `src_port` (Linux default `32768–60999` = **28,232 connections max**!). Eita fix korte hoy HTTP keep-alive connection pool diye, `ip_local_port_range` bariye (`1024 65535`), ba proxy te multiple local source IPs bind kore.

#### OS Socket Lifecycle Under the Hood

Linux e "everything is a file" — ekta **socket** holo ekta kernel file descriptor (FD) jar sathe duto ring buffer thake: `SO_RCVBUF` (incoming data) ar `SO_SNDBUF` (outgoing data) ([Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)).

Server side TCP socket lifecycle:

1. `socket(AF_INET, SOCK_STREAM, 0)` — kernel e socket structure ar FD create hoy.
2. `bind(fd, 0.0.0.0:8080)` — specific IP interface ar port claim kore (`0.0.0.0` mane shob network interface; `127.0.0.1` mane shudhu loopback).
3. `listen(fd, backlog)` — socket ke passive listening state e ney ebong kernel e duto queue create kore:
   - **SYN Queue** (`tcp_max_syn_backlog`): half-open connection (`SYN` received, `SYN-ACK` sent, waiting for `ACK`).
   - **Accept Queue** (`min(backlog, net.core.somaxconn)`): handshake complete hoye geche, app `accept()` call korar jonno wait korche.
4. `accept(fd)` — Accept Queue theke ekta established connection ber kore **notun ekta FD** return kore oi specific client er jonno. Listening socket ta open-i thake notun client accept korar jonno.
5. `read(client_fd)` / `write(client_fd)` — kernel buffer ar user-space memory er moddhe byte copy hoy.
6. `close(client_fd)` — TCP `FIN` pathiye connection teardown shuru kore ar FD free kore.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 TypeScript: CIDR Subnet Calculator & Longest Prefix Match (LPM) Router

Cloud architecture design korar shomoy subnet overlap check kora, AWS usable host count hishab kora, ar routing table kibhabe LPM execute kore ta bujha khub dorkari. Nicher production-style TypeScript utility ta 32-bit bitwise operations diye exact IPv4 CIDR parsing ar LPM routing implement kore.

```ts
// cidr-router.ts — IPv4 CIDR calculator (with AWS reserved IP check) & LPM router.
// Run: npx tsx cidr-router.ts

const IPV4_BITS = 32;
const AWS_RESERVED_IPS_PER_SUBNET = 5; // .0 network, .1 router, .2 DNS, .3 reserved, last broadcast
const STANDARD_RESERVED_IPS = 2;       // network + broadcast

interface CidrBlock {
  readonly cidr: string;
  readonly networkInt: number;
  readonly broadcastInt: number;
  readonly prefixLength: number;
  readonly totalAddresses: number;
  readonly usableStandard: number;
  readonly usableAwsVpc: number;
}

interface RouteEntry {
  readonly destination: CidrBlock;
  readonly nextHop: string;
  readonly description: string;
}

function ipToUint32(ip: string): number {
  const octets = ip.split('.');
  if (octets.length !== 4) {
    throw new Error(`Invalid IPv4 address: "${ip}"`);
  }

  let result = 0;
  for (const raw of octets) {
    if (!/^\d+$/.test(raw)) throw new Error(`Non-numeric octet "${raw}" in "${ip}"`);
    const value = Number(raw);
    if (value < 0 || value > 255) {
      throw new Error(`Octet out of range (0-255): ${value} in "${ip}"`);
    }
    // Unsigned shift keeps the 32-bit integer non-negative in JS
    result = ((result << 8) | value) >>> 0;
  }
  return result;
}

function uint32ToIp(value: number): string {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ].join('.');
}

function parseCidr(cidr: string): CidrBlock {
  const [ipPart, prefixPart] = cidr.split('/');
  if (!ipPart || prefixPart === undefined) {
    throw new Error(`Invalid CIDR notation: "${cidr}"`);
  }

  const prefixLength = Number(prefixPart);
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > IPV4_BITS) {
    throw new Error(`Prefix length must be 0..32, got "${prefixPart}"`);
  }

  const ipInt = ipToUint32(ipPart);
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (IPV4_BITS - prefixLength)) >>> 0;
  const networkInt = (ipInt & mask) >>> 0;
  const hostMask = (~mask) >>> 0;
  const broadcastInt = (networkInt | hostMask) >>> 0;
  const totalAddresses = 2 ** (IPV4_BITS - prefixLength);

  return {
    cidr: `${uint32ToIp(networkInt)}/${prefixLength}`,
    networkInt,
    broadcastInt,
    prefixLength,
    totalAddresses,
    usableStandard: prefixLength >= 31 ? totalAddresses : Math.max(0, totalAddresses - STANDARD_RESERVED_IPS),
    usableAwsVpc: prefixLength >= 31 ? 0 : Math.max(0, totalAddresses - AWS_RESERVED_IPS_PER_SUBNET),
  };
}

function containsIp(block: CidrBlock, ip: string): boolean {
  const ipInt = ipToUint32(ip);
  return ipInt >= block.networkInt && ipInt <= block.broadcastInt;
}

function cidrsOverlap(a: CidrBlock, b: CidrBlock): boolean {
  return a.networkInt <= b.broadcastInt && b.networkInt <= a.broadcastInt;
}

function lookupLongestPrefixMatch(routes: readonly RouteEntry[], destinationIp: string): RouteEntry | null {
  let bestMatch: RouteEntry | null = null;
  for (const route of routes) {
    if (!containsIp(route.destination, destinationIp)) continue;
    if (bestMatch === null || route.destination.prefixLength > bestMatch.destination.prefixLength) {
      bestMatch = route;
    }
  }
  return bestMatch;
}

// --- Demo: VPC route table & overlap validation ---
const vpcSubnets = [
  parseCidr('10.0.1.0/24'),  // Public AZ-a
  parseCidr('10.0.10.0/24'), // Private App AZ-a
  parseCidr('10.0.20.0/26'), // Private DB AZ-a
];

console.table(
  vpcSubnets.map((s) => ({
    cidr: s.cidr,
    first: uint32ToIp(s.networkInt),
    last: uint32ToIp(s.broadcastInt),
    usableAwsVpc: s.usableAwsVpc,
  }))
);

console.log('Overlap check (10.0.1.0/24 vs 10.0.10.0/24):', cidrsOverlap(vpcSubnets[0], vpcSubnets[1]));

const routeTable: RouteEntry[] = [
  { destination: parseCidr('0.0.0.0/0'), nextHop: 'nat-0a1b2c3d', description: 'Default internet via NAT GW' },
  { destination: parseCidr('10.0.0.0/16'), nextHop: 'local', description: 'Local VPC traffic' },
  { destination: parseCidr('10.0.50.0/24'), nextHop: 'vgw-9f8e7d6c', description: 'On-prem datacenter VPN' },
];

for (const target of ['10.0.50.12', '10.0.10.99', '52.94.236.248']) {
  const matched = lookupLongestPrefixMatch(routeTable, target);
  console.log(`${target} -> ${matched?.nextHop} (${matched?.destination.cidr}: ${matched?.description})`);
}
```

Ekhane lokkho korun: `10.0.50.12` tinoi route er sathe match kore (`0.0.0.0/0`, `10.0.0.0/16`, `10.0.50.0/24`), kintu **Longest Prefix Match** shobcheye boro prefix `/24` select kore VPN gateway te pathay. Ar `>>> 0` JavaScript e signed 32-bit bitwise integer ke unsigned e rakhe, jate `192.x.x.x` ba `203.x.x.x` er IP negative number hoye na jay.

### 4.2 Go: TCP Socket Server with 5-Tuple Inspection, Deadlines & Graceful Shutdown

HTTP framework (Express, Gin, Fiber) er niche ashole ki chole sheta dekhar best upay holo ekta raw L4 TCP socket server lekha. Nicher Go server ta `socket -> bind -> listen -> accept` lifecycle, per-connection read/write deadline (slowloris protection), ar 5-tuple logging dekhay.

```go
// tcp_echo_server.go — Production-style L4 TCP server demonstrating socket lifecycle,
// 5-tuple inspection, timeouts, and graceful shutdown.
// Run: go run tcp_echo_server.go
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

const (
	listenAddr        = "0.0.0.0:9000" // 0.0.0.0 binds all NICs; 127.0.0.1 would block container/LAN traffic
	maxConcurrentConn = 1000           // Protects FD table (ulimit -n) from unbounded growth
	readTimeout       = 10 * time.Second
	writeTimeout      = 5 * time.Second
	shutdownGrace     = 10 * time.Second
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// ListenConfig enables TCP keepalive probes to detect dead half-open peers
	lc := net.ListenConfig{
		KeepAlive: 30 * time.Second,
	}

	listener, err := lc.Listen(ctx, "tcp", listenAddr)
	if err != nil {
		log.Fatalf("failed to bind/listen on %s: %v", listenAddr, err)
	}
	log.Printf("L4 TCP server listening on %s (max concurrent=%d)", listener.Addr(), maxConcurrentConn)

	// Semaphore limits active connections so we never exhaust OS file descriptors
	sem := make(chan struct{}, maxConcurrentConn)
	var wg sync.WaitGroup

	// Stop accepting new sockets when shutdown signal arrives
	go func() {
		<-ctx.Done()
		log.Println("shutdown signal received; closing listener")
		_ = listener.Close()
	}()

	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				break
			}
			log.Printf("accept error: %v", err)
			continue
		}

		select {
		case sem <- struct{}{}:
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer func() { <-sem }()
				handleConnection(c)
			}(conn)
		default:
			// Shed load immediately when FD budget is full rather than queuing forever
			log.Printf("connection limit reached; rejecting %s", conn.RemoteAddr())
			_ = conn.Close()
		}
	}

	// Wait for in-flight connections to finish cleanly within the grace period
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
		log.Println("all connections drained cleanly")
	case <-time.After(shutdownGrace):
		log.Println("shutdown grace period elapsed; exiting")
	}
}

func handleConnection(conn net.Conn) {
	defer conn.Close()

	// Log the full 5-tuple: (protocol, remoteIP:remotePort -> localIP:localPort)
	log.Printf("accepted 5-tuple=(TCP, %s -> %s)", conn.RemoteAddr(), conn.LocalAddr())

	scanner := bufio.NewScanner(conn)
	for {
		// Prevent idle or slow clients from pinning a socket FD forever
		if err := conn.SetReadDeadline(time.Now().Add(readTimeout)); err != nil {
			log.Printf("set read deadline failed: %v", err)
			return
		}

		if !scanner.Scan() {
			if err := scanner.Err(); err != nil {
				log.Printf("read error from %s: %v", conn.RemoteAddr(), err)
			}
			return
		}

		payload := scanner.Text()
		if err := conn.SetWriteDeadline(time.Now().Add(writeTimeout)); err != nil {
			return
		}
		if _, err := fmt.Fprintf(conn, "ACK [%s]: %s\n", conn.RemoteAddr(), payload); err != nil {
			log.Printf("write error to %s: %v", conn.RemoteAddr(), err)
			return
		}
	}
}
```

Ei code e tin-ta real production lesson ache:
1. `0.0.0.0:9000` bind koray Docker/Kubernetes pod er baire theke traffic dhukte pare; `127.0.0.1` dile container er bhitorei atke thakto.
2. `sem` channel diye concurrent socket limit koray traffic spike e OS er `EMFILE: too many open files` error hoye server crash kore na.
3. `SetReadDeadline` ar `KeepAlive` dead client (jemon user er mobile tunnel e dhuke network harale) detect kore zombie socket cleanup kore.

### 4.3 Terraform (AWS): Multi-AZ VPC Subnetting, Route Tables & NAT Gateway

Real production infrastructure e CIDR planning ar NAT configuration kivabe dekhte hoy ta nicher AWS Terraform blueprint e dekhano holo. Ekhane ekta `/16` VPC ke public (load balancer + NAT GW) ar private (app servers) `/24` subnet e bhag kora hoyeche.

```hcl
# network.tf — Production AWS VPC layout: /16 VPC, public + private /24 subnets, IGW, and NAT GW.

locals {
  vpc_cidr             = "10.20.0.0/16"  # 65,536 IPs — room for multiple AZs and EKS pods
  public_subnet_cidr   = "10.20.1.0/24"  # 251 usable IPs for ALB and NAT Gateway
  private_subnet_cidr  = "10.20.11.0/24" # 251 usable IPs for backend app instances (no public IP)
  availability_zone_a  = "ap-southeast-1a"
}

resource "aws_vpc" "main" {
  cidr_block           = local.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "prod-vpc" }
}

# Internet Gateway allows direct public routing for subnets with a 0.0.0.0/0 -> IGW route
resource "aws_internet_gateway" "igw" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "prod-igw" }
}

resource "aws_subnet" "public_a" {
  vpc_id                  = aws_vpc.main.id
  cidr_block              = local.public_subnet_cidr
  availability_zone       = local.availability_zone_a
  map_public_ip_on_launch = true
  tags                    = { Name = "prod-public-az-a", Tier = "public" }
}

resource "aws_subnet" "private_a" {
  vpc_id                  = aws_vpc.main.id
  cidr_block              = local.private_subnet_cidr
  availability_zone       = local.availability_zone_a
  map_public_ip_on_launch = false # Backend servers must never receive public IPs
  tags                    = { Name = "prod-private-az-a", Tier = "private" }
}

# Elastic IP + NAT Gateway lives in the PUBLIC subnet so it can reach the IGW
resource "aws_eip" "nat_a" {
  domain = "vpc"
  tags   = { Name = "prod-nat-eip-a" }
}

resource "aws_nat_gateway" "nat_a" {
  allocation_id = aws_eip.nat_a.id
  subnet_id     = aws_subnet.public_a.id
  depends_on    = [aws_internet_gateway.igw]
  tags          = { Name = "prod-nat-gw-a" }
}

# Public route table: 10.20.0.0/16 -> local (implicit), 0.0.0.0/0 -> IGW
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.igw.id
  }
}

# Private route table: outbound internet traffic undergoes SNAT through NAT Gateway
resource "aws_route_table" "private_a" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.nat_a.id
  }
}

resource "aws_route_table_association" "public_a" {
  subnet_id      = aws_subnet.public_a.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "private_a" {
  subnet_id      = aws_subnet.private_a.id
  route_table_id = aws_route_table.private_a.id
}
```

Ekhane architecture ta notice korun: private subnet er backend server (`10.20.11.x`) er kono public IP nai, tai internet theke keu direct SSH ba port scan korte parbe na. Kintu backend jokhon external payment API call korbe, private route table er `0.0.0.0/0` traffic ke public subnet er `aws_nat_gateway` e pathabe, jekhane SNAT hoye `aws_eip.nat_a` diye ber hobe. Production HA er jonno protiti AZ te alada NAT Gateway rakha uchit jate ekta AZ down hole onno AZ er outbound internet na kate.

### 4.4 Linux Network & Socket Diagnostics Cheat Commands

Production incident e layer-by-layer debug korte ei command gulo protidin kaje lage:

```bash
# L2/L3: Check interfaces, assigned IP/CIDR, and MTU
ip addr show

# L3: Inspect kernel routing table (Longest Prefix Match rules)
ip route show

# L4: Inspect active sockets, listening queues (Recv-Q / Send-Q), and port states
ss -tulnp
ss -s

# L4: Check ephemeral port range and accept queue limit (somaxconn)
sysctl net.ipv4.ip_local_port_range net.core.somaxconn

# L3/L4: Trace packet hops and test Path MTU (DF bit set with 1472B ICMP payload + 28B header = 1500B)
ping -M do -s 1472 -c 3 api.shopbd.com
```

## 5. System Designer's Trade-offs

Network architecture e protiti layer er decision latency, cost, security, ar operational simplicity er moddhe trade-off create kore:

| Decision Dimension | Option A | Option B | Trade-off Summary | Best Fit |
|---|---|---|---|---|
| Routing & LB Layer | L4 (TCP/UDP packet-level) | L7 (HTTP/gRPC app-level) | L4 ultra-low latency (microseconds), TLS pass-through; L7 URL/header routing, WAF, auth, kintu extra CPU + TLS termination | L4 for raw TCP/DB/game servers; L7 for web APIs & microservices |
| Outbound Internet Access | Private Subnet + NAT Gateway | Public IP per Instance | NAT hides backends & gives static allowlist IP, kintu $0.045/hr + $0.045/GB data cost ar port limit ache | Private + NAT for production backends; Public IP only for edge/LB |
| Addressing Protocol | IPv4 (32-bit + NAT) | Dual-Stack / IPv6 (128-bit) | IPv4 universal legacy support, kintu IP scarcity + NAT cost; IPv6 eliminates NAT & private overlap, kintu legacy clients fail | Dual-stack for modern internet-facing edge; IPv4 internally until team ready |
| Subnet Sizing | Small subnets (`/26`, 59 AWS IPs) | Large subnets (`/20`, 4,091 AWS IPs) | Chhoto subnet blast radius komay, kintu Kubernetes pod scaling e IP exhaustion hoy; boro subnet waste kore address space | `/20`–`/22` for K8s/container tiers; `/24`–`/26` for LBs & databases |
| Frame Size (MTU) | Standard Ethernet (1,500B) | Jumbo Frames (9,000B) | Standard works everywhere on public internet; Jumbo reduces packet rate & CPU 6x inside DC, kintu misconfig causes blackholes | 1,500B for internet traffic; 9,000B inside controlled VPC/storage networks |
| Troubleshooting Model | OSI 7-Layer Vocabulary | TCP/IP 4-Layer Implementation | OSI isolates exact failure layer cleanly (L2 ARP vs L3 Route vs L4 Port vs L7 HTTP); TCP/IP matches actual OS kernel code | Use OSI for communication & debugging; TCP/IP when tuning kernel stack |

### When to use Strict Layered Isolation & Private Subnet + NAT

- Production backend service, database, cache, ar internal microservice — egulo kokhonoi public subnet e direct internet exposure pawa uchit na ([Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)).
- External vendor (bank, payment gateway) jodi fixed static IP allowlisting chay — NAT Gateway er Elastic IP ekta single predictable egress IP dey.
- Multi-team debugging e OSI layer diye bottom-up (`L1 → L2 → L3 → L4 → L7`) ba top-down isolate korle root cause 5x druto pawa jay.

### When NOT to use NAT Gateways or Complex Custom Subnetting

- High-bandwidth internal AWS traffic (jemon EC2 theke S3 ba DynamoDB e terabytes data transfer) — NAT Gateway diye pathale $0.045/GB data processing bill akashchumbi hoye jabe (use **VPC Gateway/Interface Endpoints** instead).
- Tiny hobby project ba single-VM staging environment jekhane ekta reverse proxy + firewall (`ufw`/Security Group) enough — NAT Gateway er monthly fixed cost (~$32/AZ/month) unnecessary.
- Pure internet-facing traffic e Jumbo Frames (9000 MTU) enable korben na — public internet er router 1500B er beshi drop korbe.

### Pros of Layered Networking & Clean CIDR/NAT Architecture

- **Modularity & upgradability:** L7 e HTTP/2 theke HTTP/3 te migrate korle ba L1 e copper theke fiber e gele baki stack untouched thake.
- **Defense in depth:** Private subnet + security group + L7 gateway milie multi-layer security boundary toiri hoy.
- **Predictable scaling:** Clean non-overlapping `/16` VPC ar `/20`–`/24` subnet planning thakle future VPC peering, Transit Gateway, ar multi-region expansion pain-free hoy.

### Cons

- **Header & encapsulation tax:** Protiti layer header bytes ar CPU cycles consume kore (small 10-byte payload e 58-byte L2/L3/L4 header mane >80% overhead).
- **NAT bottlenecks & hidden cloud bills:** Stateful NAT conntrack table memory khay, outbound port exhaustion create kore, ar cloud provider e per-GB egress charge kore.
- **Cross-layer debugging friction:** Application developer ra often L7 HTTP 502 dekhe app code e bug khuje, jokhon asol problem L3 route table ba L4 `somaxconn` overflow.

### Alternatives

- **VPC Endpoints / PrivateLink:** NAT Gateway bypass kore AWS S3, DynamoDB, ba SaaS provider e direct private L3 routing — zero NAT data fee ar better latency.
- **IPv6 Egress-Only Internet Gateway:** IPv6-native cluster e stateful NAT chharai outbound-only internet access pawa jay (no port exhaustion, zero per-GB NAT gateway fee).
- **Service Mesh / L7 Overlay (Envoy, Cilium eBPF):** Traditional iptables-based NAT ar L4 kube-proxy replace kore direct socket-level eBPF routing dey, ja Kubernetes cluster e latency ar conntrack overhead komay ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **NAT Gateway Ephemeral Port Exhaustion (SNAT Limit).**
  *Symptom:* Peak traffic e external API call (e.g., Stripe, Twilio, ba third-party webhook) hothat timeout ba `ECONNRESET` dey, ar CloudWatch e `ErrorPortAllocation` metric spike kore.
  *Root cause:* Ekta single NAT Gateway IP theke ekta specific destination `IP:443` e maximum ~55,000 concurrent connection khola jay. Short-lived connection (keep-alive off) + `TIME_WAIT` port gulo quickly exhaust kore fele.
  *Fix:* Outbound HTTP client e connection pooling (`keep-alive`) enable korun, NAT Gateway e additional secondary Elastic IP attach korun (protiti IP +55k ports), ar AWS service call er jonno VPC Endpoint use korun.

- **Subnet IP Exhaustion in Kubernetes / Auto-Scaling Groups.**
  *Symptom:* Traffic spike e auto-scaler notun pod ba EC2 instance launch korte giye `InsufficientFreeAddressesInSubnet` error diye fail kore, jodio cluster CPU capacity available.
  *Root cause:* VPC design er shomoy `/26` (59 usable IPs) ba `/24` (251 usable IPs) subnet neya hoyechilo, ar AWS VPC CNI protiti pod ke alada VPC IP assign kore — 20 ta node e 15 ta kore pod holei 300 IP shesh.
  *Fix:* Container/Kubernetes worker tier er jonno minimum `/20` (4,091 IPs) ba `/19` subnet allocate korun, VPC CIDR overlap avoid korun, ar high-density cluster e EKS prefix delegation ba IPv6 cluster use korun.

- **Path MTU Blackhole (Hanging Large Responses).**
  *Symptom:* `ping` ar chhoto health-check (`GET /health`, 200 bytes) 100% kaaj kore, kintu TLS handshake ba 5 KB JSON response hang hoye timeout hoy.
  *Root cause:* VPN tunnel ba overlay network er karone link MTU 1420 bytes, kintu sender 1500-byte packet (DF bit set) pathacche ar over-aggressive firewall shob ICMP packet block kore diyeche — tai `ICMP Fragmentation Needed` message sender er kache pouchacche na.
  *Fix:* Firewall/Security Group e `ICMP Type 3 Code 4` (IPv4) ar `ICMPv6 Packet Too Big` allow korun, ebong VPN/tunnel gateway te TCP **MSS Clamping** (e.g., 1380 bytes) configure korun.

- **Accept Queue Overflow (`somaxconn`) & File Descriptor Exhaustion (`EMFILE`).**
  *Symptom:* Load test ba flash sale e server CPU 40% thakar poreo client ra random connection timeout (`SYN` retransmit 1s → 3s → 7s) face kore, ba app logs e `accept4: too many open files` dekha jay.
  *Root cause:* Default OS `ulimit -n` (often 1,024) ba kernel `net.core.somaxconn` (purono Linux e 128) burst traffic er connection backlog handle korte pare na — Accept Queue full hole kernel incoming `ACK`/`SYN` silently drop kore.
  *Fix:* systemd unit e `LimitNOFILE=1048576` set korun, `net.core.somaxconn=4096+` ar `net.ipv4.tcp_max_syn_backlog=4096+` tune korun, ar `ss -lnt` diye `Recv-Q` vs `Send-Q` monitor korun.

- **Binding to `127.0.0.1` Inside Containers or Wrong Interface.**
  *Symptom:* Container er bhitore `curl localhost:8080` 200 OK dey, kintu Load Balancer health check fail kore ar host machine theke `Connection refused` ashe.
  *Root cause:* App server `127.0.0.1:8080` (loopback interface) e bind koreche, ja container network namespace er baire theke reachable na.
  *Fix:* Containerized service ke `0.0.0.0:<port>` e bind korun, ar external access control korar kaaj ta OS/cloud firewall (Security Group / NetworkPolicy) er upor charun.

- **Reverse Proxy Outbound Port Exhaustion to a Single Upstream.**
  *Symptom:* Nginx/Envoy proxy te 30k+ RPS e upstream backend e `Cannot assign requested address` (`EADDRNOTAVAIL`) error ashe.
  *Root cause:* Proxy theke single upstream `(dst_ip, dst_port)` e protiti request e notun TCP connection khulche — Linux er default `ip_local_port_range` (`32768–60999`) matro 28,232 ta ephemeral port dey.
  *Fix:* Nginx e `proxy_http_version 1.1; proxy_set_header Connection "";` + `upstream { keepalive 256; }` diye persistent connection pool on korun, ar kernel e `ip_local_port_range="1024 65535"` expand korun ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).

### 1-Minute Cheat Sheet

- **OSI (7 layers)** holo debugging ar communication er vocabulary (`L1 Physical → L2 Data Link → L3 Network → L4 Transport → L5 Session → L6 Presentation → L7 Application`); **TCP/IP (4 layers)** holo actual internet stack.
- **Encapsulation:** App Data → TCP Segment (+20B) → IP Packet (+20B IPv4 / +40B IPv6) → Ethernet Frame (+14B header + 4B FCS). Standard **MTU = 1,500B**, IPv4/TCP **MSS = 1,460B**.
- **URL-to-Response path:** URL parse/HSTS → DNS (UDP 53) → ARP (gateway MAC) → TCP 3-way handshake (1 RTT) → TLS 1.3 handshake (1 RTT) → HTTP request → L7 LB → App socket → Response. Warm keep-alive saves 2+ RTTs.
- **CIDR math:** `/N` prefix e total IP = `2^(32 - N)`. Standard usable = `total - 2`, kintu **AWS VPC 5 ta IP reserve kore** (`/24` = 251 usable, `/28` = 11 usable).
- **Routing rule:** Router shobshomoy **Longest Prefix Match (LPM)** follow kore — `/24` always beats `/16`, ar `0.0.0.0/0` holo last-resort default route.
- **RFC 1918 Private Ranges:** `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`. Never overlap VPC CIDRs across regions/environments jodi future e peering korte chan.
- **NAT:** SNAT private outbound traffic ke public IP te translate kore (conntrack table + ~55k port limit per destination tuple per NAT IP); DNAT public VIP theke private backend e forward kore.
- **5-Tuple:** `(protocol, src_ip, src_port, dst_ip, dst_port)` uniquely ekta TCP connection identify kore. Inbound server port `443` 1M+ connection dhorte pare; 65,535 port limit shudhu **outbound** client/proxy side e apply hoy.
- **Socket lifecycle:** `socket() → bind() → listen() → accept() → read()/write() → close()`. Protect `ulimit -n` (FD limit) ar `somaxconn` (accept queue).
- **Layer-by-layer debugging:** `ip addr` (L2/L3) → `ip route` (L3) → `ping -M do` (MTU/L3) → `ss -tulnp` (L4 sockets) → `curl -v` (L7 HTTP/TLS).
