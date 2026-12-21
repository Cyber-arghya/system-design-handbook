---
title: "DNS Deep Dive"
description: "Recursive vs iterative resolution, root/TLD/authoritative hierarchy, record types, TTL caching trade-offs, GeoDNS, failover, and DNS failure modes."
---

# DNS Deep Dive

> DNS holo internet er phonebook — kintu production system e eta shudhu name-to-IP lookup na, eta global traffic routing, failover, ar latency control er prothom gate. DNS bhangte 10 second lage, ar tar por apnar shob healthy server thakleo puro system invisible hoye jay.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)

## 1. Core Intuition & Problem Statement

Dhorun apnar e-commerce platform er API cholche `203.0.113.42` IP address e. Ek shoptaho por apni AWS Singapore region e notun load balancer boshale IP change hoye `198.51.100.19` hoye gelo. Jodi mobile app ar browser shorashori IP address hardcode korto, tahole protiti IP change, autoscaling, ba disaster recovery failover er shomoy koti koti user er app bhenge jeto. Manush o `142.250.195.46` mone rakhte pare na — manush mone rakhe `api.shopbd.com`.

Ekta shohoj analogy bhabun: **DNS (Domain Name System)** holo ekta globally distributed, hierarchical phonebook + traffic police. Apni jokhon phone e "Amma" call den, phone ta contact list theke number ta ber kore dial kore. Jodi Amma SIM change koren, apni shudhu contact er number update koren — naam same thake. DNS thik ei kaj tai kore, tobe ekta boro twist shoho: apni Dhaka theke `api.shopbd.com` khujle DNS apnake Singapore er server er IP dibe, ar apnar friend Berlin theke khujle same domain name er jonno Frankfurt er server er IP pabe.

DNS chhara ki ki bhenge jabe?

- **Zero portability:** Server replace, cloud region switch, ba CDN integration shob impossible hoye jabe, karon client gulo raw IP te bound thakbe.
- **No global traffic steering:** User ke kachakachi region e pathano, canary release e 5% traffic shift kora, ba unhealthy region theke traffic shore newa — kono tai protocol level e kora jabe na.
- **Hidden latency tax:** Protiti notun connection er age DNS lookup hoy. Jodi DNS slow hoy (ba cache miss kore 250ms khay), tahole apnar backend 15ms e respond korleo user er p99 latency 265ms+ e uthe jabe ([Latency & Percentiles](/track-01-foundations/03-performance-latency-throughput)).
- **Catastrophic blast radius:** DNS fail korle HTTP request apnar load balancer porjonto pouchabe-i na. 2016 e Dyn DNS e DDoS attack er karone Twitter, Spotify, Reddit, GitHub ghontar por ghonta down chilo; 2021 e BGP route withdraw howar por Facebook er authoritative DNS unreachable hoye puro company 6 ghonta internet theke harie giyechilo.

Real-world system e DNS shob jaygay ache: browser page load, mobile API call, microservice-to-microservice discovery (Kubernetes CoreDNS), email delivery (`MX`, SPF/DKIM), TLS certificate issuance (`CAA`, ACME DNS-01), ar multi-region disaster recovery failover. Tai system designer hisebe DNS er bhitore ki hoy, cache kothay thake, ar failover keno instant hoy na — egulo bujha mandatory.

## 2. Architecture & Visual Diagram

Jokhon apni browser e `https://api.shopbd.com/orders` type koren, TCP handshake ba TLS er age DNS resolution cholbe. Nicher sequence diagram ta ekta **cold-cache** (mane kono cache hit nai) DNS resolution er puro journey dekhay — ekhane client-to-resolver part ta **recursive**, ar resolver-to-hierarchy part ta **iterative**.

```mermaid
sequenceDiagram
  autonumber
  participant App as "Client App / Browser"
  participant Stub as "OS Stub Resolver"
  participant Rec as "Recursive Resolver (ISP / 1.1.1.1)"
  participant Root as "Root Nameserver (.)"
  participant TLD as "TLD Nameserver (.com)"
  participant Auth as "Authoritative NS (Route 53)"

  App->>Stub: Resolve api.shopbd.com (A record)
  Stub->>Rec: Recursive query (RD=1) for api.shopbd.com
  Rec->>Root: Iterative query for api.shopbd.com
  Root-->>Rec: Referral to .com TLD NS + glue IP
  Rec->>TLD: Iterative query for api.shopbd.com
  TLD-->>Rec: Referral to ns-12.awsdns.com + glue IP
  Rec->>Auth: Iterative query for api.shopbd.com
  Auth-->>Rec: Answer 198.51.100.19 (TTL 60s)
  Rec-->>Stub: Answer 198.51.100.19 (TTL 60s)
  Stub-->>App: 198.51.100.19
```

**Diagram walkthrough:**

1. **Client App → OS Stub Resolver (Step 1):** Browser age nijer in-memory DNS cache check kore. Miss hole OS er stub resolver (`getaddrinfo`) call kore, jeta `/etc/hosts` ar OS cache check kore.
2. **Stub Resolver → Recursive Resolver (Step 2):** OS nijer configured recursive resolver (ISP DNS, Cloudflare `1.1.1.1`, ba Google `8.8.8.8`) ke `RD=1` (Recursion Desired) flag diye bole: *"Tumi nije khuje amake final IP ta ene dao."*
3. **Recursive → Root → TLD → Authoritative (Steps 3–8):** Recursive resolver er cache e answer na thakle she **iterative** bhabe 3 ta hop kore:
   - **Root (`.`):** Final IP jaane na, kintu `.com` TLD nameserver er address dey.
   - **TLD (`.com`):** `shopbd.com` er IP jaane na, kintu `shopbd.com` er authoritative nameserver (`ns-12.awsdns.com`) er address dey.
   - **Authoritative NS:** Zone file er malik — final answer `198.51.100.19` ar `TTL=60s` return kore.
4. **Caching & Return (Steps 9–10):** Recursive resolver answer ta `60s` er jonno cache kore OS ke ferot dey. Poroborti 60 second er moddhe onno kono user same resolver diye query korle 1–5ms ei cached answer peye jabe — root/TLD/authoritative e ar jete hobe na.

## 3. Deep Dive & Working Mechanism

### 3.1 DNS Hierarchy: Root, TLD, and Authoritative Servers

DNS kono ekta central database na — eta ekta **inverted tree** (distributed hierarchical namespace). Protiti domain name er sheshe ekta implicit dot (`.`) thake: `api.shopbd.com.` ke right-to-left pora hoy:

```mermaid
flowchart TB
  ROOT["Root Zone (.) - 13 Logical Clusters (a-m.root-servers.net)"]
  ROOT --> COM["TLD: .com (Verisign)"]
  ROOT --> ORG["TLD: .org (PIR)"]
  ROOT --> BD["ccTLD: .bd (BTCL)"]
  COM --> SHOP["Authoritative Zone: shopbd.com"]
  SHOP --> APEX["shopbd.com (ALIAS -> ALB)"]
  SHOP --> API["api.shopbd.com (A -> GeoDNS / Latency)"]
  SHOP --> MAIL["mail.shopbd.com (MX / A)"]
```

- **Root Nameservers (`.`):** Prithibite 13 ta logical root server cluster ache (`a.root-servers.net` theke `m.root-servers.net`), karon classic 512-byte UDP DNS packet e 13 ta IPv4 address + overhead neatly fit korto. Kintu physically egulo shudhu 13 ta machine na — **BGP Anycast** ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)) use kore globally **1,800+ server instance** e distributed. Recursive resolver gulo startup ei root hint file (root server er IP list) load kore rakhe.
- **TLD (Top-Level Domain) Nameservers:** Generic TLD (`.com`, `.net`, `.io`, `.dev`) ar country-code TLD (`.bd`, `.uk`, `.jp`) manage kore registry operator ra (jemon `.com` chalay Verisign). TLD server jane protiti registered domain er `NS` (Name Server) record ar **glue record** (jodi NS domain ta nijeder zone er bhitorei hoy, jemon `ns1.shopbd.com`, tahole chicken-and-egg deadlock bhangar jonno TLD tar IP address o dey).
- **Authoritative Nameservers:** Domain owner er DNS provider (AWS Route 53, Cloudflare DNS, NS1, Google Cloud DNS, ba self-hosted BIND/PowerDNS). Ekhanei actual DNS zone records (`A`, `AAAA`, `MX`, `TXT`, routing rules) thake. Authoritative response e `AA=1` (Authoritative Answer) bit set thake.

### 3.2 Recursive vs Iterative Resolution & Transport Details

| Aspect | Recursive Query | Iterative Query |
|---|---|---|
| Who sends it? | Stub resolver (client/OS) → Recursive resolver | Recursive resolver → Root / TLD / Authoritative NS |
| Expectation | Resolver MUST return final answer or error (`NXDOMAIN`/`SERVFAIL`) | Server returns best info it has (answer OR referral to next tier) |
| Workload | Heavy work offloaded to recursive resolver | Minimal stateless work per authoritative server |
| Flag in DNS header | `RD=1` (Recursion Desired), `RA=1` (Recursion Available) | `RD=0` |

**Transport protocol (UDP, TCP, DoT, DoH):**

- **Default UDP Port 53:** DNS er 95%+ query UDP te chole, karon ekta single round-trip e query + response hoye jay — TCP 3-way handshake er 1 RTT overhead lage na ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)).
- **UDP 512-byte limit & EDNS0:** Classic DNS (RFC 1035) e UDP payload max 512 bytes. Modern DNS **EDNS0 (RFC 6891)** use kore UDP payload 1,232 bytes porjonto baray (IPv6 fragmentation avoid korte DNS Flag Day 2020 standard).
- **Automatic TCP Port 53 Fallback:** Response jodi EDNS0 limit cross kore (jemon onek gulo TXT record ba DNSSEC signature thakle), server response e `TC=1` (Truncated) flag set kore. Client tokhon automatically TCP port 53 e retry kore. Zone transfer (`AXFR`/`IXFR`) o shobshomoy TCP te hoy.
- **Encrypted DNS (DoT / DoH / DoQ):** Plain UDP/TCP port 53 unencrypted — ISP ba public Wi-Fi router apnar visit kora domain dekhte o spoof korte pare. Modern browser ar OS **DNS over HTTPS (DoH, port 443)**, **DNS over TLS (DoT, port 853)**, ar **DNS over QUIC (DoQ, port 853)** use kore privacy ar integrity ensure kore.

### 3.3 DNS Record Types Every System Designer Must Know

Protiti DNS record ke Resource Record (RR) bole, jar format: `(Name, Type, Class=IN, TTL, Value)`.

| Record | Full Name | Value / Target | Core Production Use Case |
|---|---|---|---|
| `A` | Address | IPv4 address (`198.51.100.19`) | Domain ke IPv4 server/LB e map kora. Multiple `A` record return korle round-robin DNS hoy. |
| `AAAA` | Quad-A | IPv6 address (`2001:db8::1`) | Dual-stack (IPv4 + IPv6) support; modern mobile network e **Happy Eyeballs (RFC 8305)** IPv6 ar IPv4 race kore faster ta pick kore. |
| `CNAME` | Canonical Name | Another domain (`shopbd.cloudfront.net`) | Subdomain ke CDN ba managed service er hostname e alias kora. **Zone apex (`shopbd.com`) e allowed na.** |
| `ALIAS` / `ANAME` | Virtual Alias (non-RFC standard) | Another domain resolved at authoritative NS | Zone apex (`shopbd.com`) ke dynamic cloud LB/CDN hostname e point kora (`Route 53 Alias`, `Cloudflare CNAME Flattening`). |
| `MX` | Mail Exchange | Priority + mail hostname (`10 aspmx.l.google.com`) | Email kon server receive korbe. Lower priority number = higher preference (10 age try hobe, fail hole 20). |
| `TXT` | Text | Arbitrary UTF-8 strings | Domain ownership verification (Google, Stripe), email security (**SPF**, **DKIM**, **DMARC**), ACME DNS-01 TLS challenge. |
| `NS` | Name Server | Authoritative NS hostname (`ns-12.awsdns.com`) | Domain ba subdomain delegation (e.g., `corp.shopbd.com` alada DNS zone e delegate kora). |
| `SRV` | Service Locator | `Priority Weight Port Target` | Hostname er shathe **port number** o return kore. Internal service discovery (Consul, Kubernetes headless service, SIP, XMPP, MongoDB `+srv`). |
| `CAA` | Certification Authority Authorization | `0 issue "letsencrypt.org"` | Kon Certificate Authority apnar domain er jonno TLS cert issue korte parbe sheta restrict kore ([TLS & HTTPS](/track-02-networking/05-tls-and-https)). |
| `SOA` | Start of Authority | Primary NS, admin email, serial, timers | Zone er metadata ar **negative caching TTL** (`MINIMUM` / negative TTL) define kore. |
| `HTTPS` / `SVCB` | Service Binding (RFC 9460) | ALPN (`h3`, `h2`), IP hints, ECH keys | Browser ke 1st lookup ei janay server **HTTP/3 (QUIC)** support kore kina — extra upgrade round-trip banchay ([HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)). |

**CNAME vs ALIAS — critical architectural distinction:**

RFC 1034 onujayi, kono name e `CNAME` thakle shei name e **onno kono record thakte parbe na** (no `NS`, no `SOA`, no `MX`, no `TXT`). Zone apex (`shopbd.com`) e `NS` ar `SOA` thaka mandatory — tai apex e `CNAME` dile zone RFC violate kore ar `MX` email delivery bhenge jay.

Er solution holo **ALIAS / ANAME / CNAME Flattening**: authoritative DNS provider nije backend e target hostname (jemon AWS ALB `my-alb-123.ap-southeast-1.elb.amazonaws.com`) resolve kore client ke direct **`A` / `AAAA` record** return kore. Client dekhe standard `A` record, RFC unbroken thake, ar extra CNAME resolution hop o banchay!

### 3.4 TTL and Multi-Layer Caching Trade-offs

DNS internet scale e tike ache shudhu **aggressive multi-layer caching** er karone. Protiti lookup e 4–5 ta independent cache layer thakte pare:

1. **Application / Runtime Cache:** Browser (Chrome caches up to ~1,000 entries, typically 60s), JVM (`networkaddress.cache.ttl` — purono Java version e SecurityManager thakle forever cache korto, modern Java default 30s), Go/Node HTTP keep-alive connection pool (socket open thakle DNS ar lookup-i hoy na!).
2. **OS Stub Resolver Cache:** Windows DNS Client, macOS `mDNSResponder`, Linux `systemd-resolved` ba `nscd`. (Note: default minimal Linux container e OS DNS cache thake na — protiti call direct resolver e jay!)
3. **Local / VPC Resolver Cache:** Corporate DNS forwarder, Kubernetes **NodeLocal DNSCache** / **CoreDNS**, ba AWS VPC `+2` resolver (`169.254.169.253`).
4. **ISP / Public Recursive Resolver Cache:** Cloudflare `1.1.1.1`, Google `8.8.8.8`, ISP resolver — lakh lakh user ekta shared cache share kore, tai hot domain er cache hit ratio **98%–99.9%** hoy.

**TTL (Time-To-Live)** holo authoritative server er deya countdown timer (seconds e), jeta bole cache ei record koto second rakhte parbe.

- **Low TTL (30s–60s):**
  - *Bhalo dik:* Failover ba IP migration 1–2 minute er moddhe beshirbhag user er kache propagate hoy.
  - *Kharap dik:* Authoritative DNS e query volume 10x–50x bere jay (Route 53 e $0.40 per million queries — billion query te bill baray), cache miss latency protiti 60s por por user ke hit kore, ar jodi authoritative DNS DDoS khay tahole 60 second er moddhei shob cache expire hoye pura site down hoye jabe.
- **High TTL (3,600s–86,400s / 1h–24h):**
  - *Bhalo dik:* Near-zero DNS lookup latency (almost 100% cache hit), authoritative provider 2 ghonta down thakleo cached user ra site access korte parbe, DNS bill kom.
  - *Kharap dik:* IP change ba emergency failover korte gele 24 ghonta porjonto purono dead IP te traffic jete thakbe.
- **Negative Caching (RFC 2308):** Jodi keu non-existent domain (`typo.shopbd.com`) query kore ar server `NXDOMAIN` return kore, shei "nai" answer tao cache hoy! Koto shomoy cache hobe? `min(SOA record TTL, SOA MINIMUM field)`. Eta beshi boro (e.g., 3,600s) rakhle notun service launch korar age keu mistakenly query korle launch er por 1 ghonta porjonto `NXDOMAIN` pabe. Best practice: SOA negative TTL **60s–300s** rakha.

**Pro Tip — The Pre-Migration TTL Lowering Playbook:** Production e planned IP migration korar 48 ghonta age TTL `3600s` theke komiye `60s` korun. Purono `3600s` cache expire hole traffic cutover korun. Cutover stable hole abar TTL bariye `300s`–`3600s` kore din.

### 3.5 Global Traffic Management: GeoDNS, Latency-Based, and Weighted Routing

Modern cloud DNS (Route 53, Cloudflare, NS1, Azure Traffic Manager) shudhu static `A` record dey na — dynamic routing policy execute kore:

```mermaid
flowchart LR
  U1["User in Dhaka (ECS: 103.x.x.0/24)"] --> R1["Recursive Resolver"]
  U2["User in Berlin (ECS: 84.x.x.0/24)"] --> R2["Recursive Resolver"]
  R1 --> AUTH["Smart Authoritative DNS (Route 53 / NS1)"]
  R2 --> AUTH
  HC["Global Health Checkers (every 10s)"] -. "monitors" .-> SG["ap-southeast-1 ALB (Healthy)"]
  HC -. "monitors" .-> EU["eu-central-1 ALB (Healthy)"]
  HC -. "health status" .-> AUTH
  AUTH -- "Latency / GeoDNS (38ms)" --> SG
  AUTH -- "Latency / GeoDNS (18ms)" --> EU
```

1. **GeoDNS (Geolocation Routing):** Client er IP geolocation database (MaxMind, Neustar) dekhe country/continent onujayi IP return kore.
   - *Use case:* Data residency compliance (GDPR — EU user er traffic strictly Frankfurt region e rakhbo), localized content/pricing, ba licensing restriction.
2. **Latency-Based Routing (LBR):** DNS provider globally protiti client network theke apnar protiti cloud region er real-world RTT (Round-Trip Time) measure kore table maintain kore. User je region theke lowest latency pabe, shei region er IP return kore.
   - *GeoDNS vs LBR nuance:* Geographic distance ar network latency ek na! Dhaka theke geographically Mumbai kache holeo submarine cable routing er karone Singapore (`ap-southeast-1`, ~40ms) onek shomoy Mumbai er cheye fast hoy. Performance er jonno **LBR**, compliance er jonno **GeoDNS**.
3. **Weighted Routing:** Same domain e multiple record set e weight assign kora (jemon `v1-alb` weight `95`, `v2-alb` weight `5`). Authoritative server probability `weight / sum(weights)` onujayi answer dey.
   - *Use case:* Blue/Green migration, multi-region canary rollout, ba uneven cluster capacity balance kora.
   - *Caveat:* DNS caching er karone traffic split exact 95/5 hoy na — ekta boro ISP resolver jodi `v2` cache kore, shei ISP er 100% user 60s er jonno `v2` te jabe. Fine-grained 1% canary er jonno L7 load balancer ba API gateway use korun ([Load Balancing](/track-02-networking/06-load-balancing)).
4. **EDNS Client Subnet (ECS — RFC 7871):** Ekta boro trap ache — authoritative server direct user er IP dekhe na, she dekhe **recursive resolver er IP**! User jodi Dhaka theke Google `8.8.8.8` use kore ar shei resolver instance ta Singapore ba Mumbai te thake, GeoDNS bhul location guess korte pare. **ECS** extension e recursive resolver client er anonymized subnet prefix (IPv4 `/24`, IPv6 `/56`) query te attach kore pathay, jate GeoDNS/LBR accurate decision nite pare. (Note: Privacy er karone Cloudflare `1.1.1.1` ECS support kore na — er jonno Cloudflare Anycast routing recommend kore.)

### 3.6 DNS Failover Mechanics

DNS failover mane unhealthy endpoint ke automatically DNS answer theke bad deya. Etar dui ta mode:

- **Active-Passive Failover:** Primary record (Singapore ALB) shobshomoy return hoy jodi health check pass kore. Health check fail korle (e.g., 3 consecutive failures at 10s interval = **30s detection time**) DNS automatic secondary record (Tokyo disaster recovery ALB) return kora shuru kore.
- **Active-Active Failover:** Multiple healthy region same time e traffic receive kore (LBR ba weighted routing diye). Ekta region fail korle health check oitake pool theke shoriye dey, ar baki region gulo traffic absorb kore.

**Failover RTO (Recovery Time Objective) Formula:**

```text
Effective Failover Time ≈ Health Detection Time + Control-Plane Propagation + Effective TTL
```

Concrete numbers diye dekhi:
- Health check interval `10s` × failure threshold `3` = `30s` detection.
- DNS control plane globally propagate korte = `10s–60s` (Route 53 SLA 60s).
- Record TTL = `60s`, kintu kichu stubborn ISP resolver ar mobile OS minimum 300s cache kore rakhe, ar existing HTTP/2 TCP connection close na howa porjonto client notun DNS lookup kore na!
- **Result:** DNS failover kokhonoi instant na — realistically **2 theke 5 minute** lage 95% traffic shift hote, ar 100% tail clear hote 15+ minute lagte pare. Sub-second failover chaile **BGP Anycast** ba **AWS Global Accelerator / Cloudflare Spectrum** lagbe ([High Availability & DR](/track-14-reliability-sre/04-high-availability-disaster-recovery)).

### 3.7 DNS as a Failure Point (Why "It's Always DNS")

SRE duniya te ekta famous haiku ache: *"It's not DNS / There's no way it's DNS / It was DNS."* Keno DNS eto boro failure point?

1. **Single DNS Provider Risk (Dyn 2016):** Apnar app multi-region, multi-AZ, auto-scaled — kintu domain er shob `NS` record ekta DNS provider er. Shei provider massive DDoS (Mirai botnet 1.2 Tbps) khele apnar app 100% healthy thakleo keu connect korte parbe na. **Mitigation:** Multi-provider authoritative DNS (e.g., Route 53 + NS1 / Cloudflare Secondary DNS) via zone transfer (`AXFR`) ba Infrastructure-as-Code (`OctoDNS` / Terraform).
2. **BGP / Authoritative Self-Hosting Coupling (Facebook 2021):** Authoritative nameserver er IP gulo jodi nijer backbone BGP route diye advertise hoy, ar ekta faulty config command BGP route withdraw kore, tahole authoritative DNS unreachable hoye jay — ar internal engineer der badge access/VPN tools o same DNS er upor nirbhor korle recovery hours lege jay.
3. **DNS Amplification & NXDOMAIN Water Torture DDoS:** Attacker random subdomain (`a8f92k.shopbd.com`, `x7k19p.shopbd.com`) diye million query pathay. Protiti query cache miss kore recursive resolver ke apnar authoritative server e hammer korte baddho kore ([Network Security & DDoS Protection](/track-12-security/08-network-security-ddos)).
4. **DNSSEC Misconfiguration:** DNSSEC cryptographic signature diye DNS spoofing atkay (`RRSIG`, `DNSKEY`, `DS` record). Kintu key rotation er shomoy parent zone e `DS` record update na korle ba signature expire hole validating resolver (`1.1.1.1`, `8.8.8.8`) response ke **`SERVFAIL`** bole reject kore — puro domain instantly dead!
5. **Internal DNS Bottleneck (Kubernetes CoreDNS):** Microservice architecture e protiti internal HTTP call DNS resolve kore. Default Linux/K8s `ndots:5` config er karone ekta external lookup (`api.stripe.com`) 1 ta query er bodole 5–10 ta search-domain query generate kore CoreDNS ke overwhelm kore dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Multi-Region DNS with Health-Checked Failover (Terraform / AWS Route 53)

Nicher Terraform configuration ta real production setup dekhay: apex domain e `ALIAS` (RFC-safe), API er jonno Latency-Based Routing + active HTTPS health check, canary deployment er jonno weighted record, ar security records (`MX`, `TXT` SPF, `CAA`).

```hcl
# dns.tf — Production Route 53 zone with apex ALIAS, latency routing, health checks, and security records
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }
}

resource "aws_route53_zone" "primary" {
  name = "shopbd.com"
}

# 1. Zone Apex ALIAS record (solves the RFC CNAME-at-apex restriction)
resource "aws_route53_record" "apex_a" {
  zone_id = aws_route53_zone.primary.zone_id
  name    = "shopbd.com"
  type    = "A"

  alias {
    name                   = var.cloudfront_domain_name # e.g. d111111abcdef8.cloudfront.net
    zone_id                = var.cloudfront_hosted_zone_id
    evaluate_target_health = false
  }
}

# 2. Active HTTPS Health Checks (3 failures * 10s = ~30s detection time)
resource "aws_route53_health_check" "sg_api" {
  fqdn              = "sg-alb.internal.shopbd.com"
  port              = 443
  type              = "HTTPS"
  resource_path     = "/healthz"
  request_interval  = 10
  failure_threshold = 3
  measure_latency   = true

  tags = {
    Name = "api-ap-southeast-1-health"
  }
}

resource "aws_route53_health_check" "eu_api" {
  fqdn              = "eu-alb.internal.shopbd.com"
  port              = 443
  type              = "HTTPS"
  resource_path     = "/healthz"
  request_interval  = 10
  failure_threshold = 3
  measure_latency   = true

  tags = {
    Name = "api-eu-central-1-health"
  }
}

# 3. Active-Active Latency-Based Routing with Automatic Failover
# Note: Low TTL (60s) balances failover speed vs authoritative query cost
resource "aws_route53_record" "api_sg" {
  zone_id         = aws_route53_zone.primary.zone_id
  name            = "api.shopbd.com"
  type            = "A"
  ttl             = 60
  records         = [var.sg_alb_eip]
  set_identifier  = "api-ap-southeast-1"
  health_check_id = aws_route53_health_check.sg_api.id

  latency_routing_policy {
    region = "ap-southeast-1"
  }
}

resource "aws_route53_record" "api_eu" {
  zone_id         = aws_route53_zone.primary.zone_id
  name            = "api.shopbd.com"
  type            = "A"
  ttl             = 60
  records         = [var.eu_alb_eip]
  set_identifier  = "api-eu-central-1"
  health_check_id = aws_route53_health_check.eu_api.id

  latency_routing_policy {
    region = "eu-central-1"
  }
}

# 4. Weighted Routing for Coarse Canary / Blue-Green Migration (90% v1 / 10% v2)
resource "aws_route53_record" "checkout_v1" {
  zone_id        = aws_route53_zone.primary.zone_id
  name           = "checkout.shopbd.com"
  type           = "A"
  ttl            = 60
  records        = [var.checkout_v1_ip]
  set_identifier = "checkout-v1-stable"

  weighted_routing_policy {
    weight = 90
  }
}

resource "aws_route53_record" "checkout_v2" {
  zone_id        = aws_route53_zone.primary.zone_id
  name           = "checkout.shopbd.com"
  type           = "A"
  ttl            = 60
  records        = [var.checkout_v2_ip]
  set_identifier = "checkout-v2-canary"

  weighted_routing_policy {
    weight = 10
  }
}

# 5. Email (MX), Anti-Spoofing (SPF TXT), and Certificate Authority Restriction (CAA)
resource "aws_route53_record" "mx" {
  zone_id = aws_route53_zone.primary.zone_id
  name    = "shopbd.com"
  type    = "MX"
  ttl     = 3600
  records = [
    "10 aspmx.l.google.com",
    "20 alt1.aspmx.l.google.com",
  ]
}

resource "aws_route53_record" "spf_txt" {
  zone_id = aws_route53_zone.primary.zone_id
  name    = "shopbd.com"
  type    = "TXT"
  ttl     = 3600
  records = ["v=spf1 include:_spf.google.com -all"]
}

resource "aws_route53_record" "caa" {
  zone_id = aws_route53_zone.primary.zone_id
  name    = "shopbd.com"
  type    = "CAA"
  ttl     = 3600
  records = [
    "0 issue \"amazon.com\"",
    "0 issue \"letsencrypt.org\"",
    "0 iodef \"mailto:security@shopbd.com\"",
  ]
}
```

Ekhane 3 ta production detail lokkho korun: (1) `shopbd.com` apex e `ALIAS` use kora hoyeche, tai same name e `MX`, `TXT`, ar `CAA` coexist korte parlo — `CNAME` dile eta fail korto. (2) `api.shopbd.com` e `ttl = 60` rakha hoyeche fail-over druto korar jonno, kintu static `MX`/`TXT`/`CAA` e `ttl = 3600` rakha hoyeche query cost ar cache miss komanor jonno. (3) `health_check_id` attach kora ache — Singapore ALB down hole 30s er moddhe Route 53 automatically Asian user der o Frankfurt e route korbe.

### 4.2 DNS-Aware HTTP Client & SRV/A Lookup Probe in Go

Production backend service e ekta classic bug holo: HTTP keep-alive connection pool purono IP hold kore rakhe, fole DNS failover holeo service dead backend e request pathate thake. Nicher Go code ta dekhay kivabe explicit DNS timeout, `SRV` service discovery, ar bounded connection lifetime configure korte hoy jate DNS TTL change respect hoy.

```go
// dns_client.go — Production HTTP transport with DNS timeout + bounded idle lifetime
// and a diagnostic resolver for A/AAAA and SRV records.
package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"time"
)

const (
	dnsLookupTimeout   = 2 * time.Second
	dialTimeout        = 3 * time.Second
	idleConnTimeout    = 45 * time.Second // Must be <= DNS TTL to pick up failover IPs
	maxIdleConnsPerHost = 64
)

// NewDNSAwareHTTPClient creates an HTTP client that avoids pinning connections
// to stale IP addresses indefinitely after a DNS failover or autoscaling event.
func NewDNSAwareHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   dialTimeout,
		KeepAlive: 30 * time.Second,
		// Custom resolver with strict timeout; avoids hanging goroutines on DNS loss
		Resolver: &net.Resolver{
			PreferGo: true,
		},
	}

	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dialCtx, cancel := context.WithTimeout(ctx, dnsLookupTimeout+dialTimeout)
			defer cancel()
			return dialer.DialContext(dialCtx, network, addr)
		},
		MaxIdleConns:          256,
		MaxIdleConnsPerHost:   maxIdleConnsPerHost,
		IdleConnTimeout:       idleConnTimeout,
		TLSHandshakeTimeout:   3 * time.Second,
		ResponseHeaderTimeout: 5 * time.Second,
		ForceAttemptHTTP2:     true,
	}

	return &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
	}
}

// InspectDomain measures DNS lookup latency and resolves A/AAAA + optional SRV records.
func InspectDomain(ctx context.Context, host string, srvService string) error {
	lookupCtx, cancel := context.WithTimeout(ctx, dnsLookupTimeout)
	defer cancel()

	resolver := &net.Resolver{PreferGo: true}
	start := time.Now()

	ips, err := resolver.LookupIPAddr(lookupCtx, host)
	elapsed := time.Since(start)
	if err != nil {
		return fmt.Errorf("A/AAAA lookup failed for %s after %v: %w", host, elapsed, err)
	}

	fmt.Printf("Resolved %s in %v:\n", host, elapsed.Round(time.Millisecond))
	for _, ip := range ips {
		fmt.Printf("  - %s\n", ip.IP.String())
	}

	if srvService != "" {
		cname, addrs, err := resolver.LookupSRV(lookupCtx, srvService, "tcp", host)
		if err != nil {
			return fmt.Errorf("SRV lookup failed for _%s._tcp.%s: %w", srvService, host, err)
		}
		fmt.Printf("SRV targets for %s:\n", cname)
		for _, srv := range addrs {
			fmt.Printf("  - %s:%d (priority=%d weight=%d)\n",
				srv.Target, srv.Port, srv.Priority, srv.Weight)
		}
	}
	return nil
}

func main() {
	client := NewDNSAwareHTTPClient()
	_ = client // Inject into service layer

	if err := InspectDomain(context.Background(), "cloudflare.com", ""); err != nil {
		log.Fatalf("DNS inspection error: %v", err)
	}
}
```

Ekhane mul sikkhonio bishoy: `IdleConnTimeout: 45 * time.Second` ar `dnsLookupTimeout = 2 * time.Second`. Jodi idle connection timeout na den ar continuous traffic thake, tahole HTTP/2 er single TCP connection ghontar por ghonta same old IP te chipke thakbe — DNS TTL `60s` holeo failover hobe na. (High-traffic steady connections er jonno periodic connection recycling ba Envoy/gRPC client-side DNS re-resolution use kora hoy.)

### 4.3 Debugging Resolution with `dig` & Fixing Kubernetes `ndots:5`

Production incident debug korte `dig` holo apnar best friend. Nicher command gulo dekhiye dey resolution chain er kothay problem:

```bash
# 1. Full iterative trace from Root -> TLD -> Authoritative (bypasses recursive cache)
dig +trace api.shopbd.com A

# 2. Query a specific resolver and inspect TTL, flags (aa, tc, rd, ra), and query time
dig @1.1.1.1 api.shopbd.com A +noall +answer +stats

# 3. Check authoritative NS directly to distinguish propagation delay vs broken zone
dig @ns-12.awsdns.com api.shopbd.com A +norecurse

# 4. Verify EDNS Client Subnet (ECS) GeoDNS response for a Dhaka IPv4 prefix
dig @ns-12.awsdns.com api.shopbd.com A +subnet=103.4.145.0/24 +short

# 5. Check SOA negative caching TTL (the last number in the SOA record)
dig shopbd.com SOA +short
```

Ar apni jodi Kubernetes e service chalan, default `/etc/resolv.conf` e `options ndots:5` thake. Mane je kono hostname e 5 tar kom dot thakle (jemon `api.stripe.com`, 2 ta dot), Pod age 3–4 ta cluster search domain (`api.stripe.com.default.svc.cluster.local`, `.svc.cluster.local`, `.cluster.local`) try kore — protiti lookup e 4x–8x extra `NXDOMAIN` query! Nicher Pod spec ta eta fix kore:

```yaml
# deployment-dns-optimized.yaml — Eliminating Kubernetes ndots:5 DNS amplification
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-worker
  namespace: production
spec:
  replicas: 6
  selector:
    matchLabels:
      app: payment-worker
  template:
    metadata:
      labels:
        app: payment-worker
    spec:
      # Override default ndots:5 so external FQDNs (api.stripe.com) resolve on the 1st query
      dnsConfig:
        options:
          - name: ndots
            value: "2"
          - name: single-request-reopen # Avoids Linux conntrack UDP race on parallel A+AAAA
          - name: timeout
            value: "2"
          - name: attempts
            value: "2"
      containers:
        - name: worker
          image: registry.shopbd.com/payment-worker:v2.4.1
          env:
            # Alternative without changing ndots: use a trailing dot for external FQDNs
            - name: STRIPE_API_HOST
              value: "api.stripe.com."
```

`ndots: "2"` ar `single-request-reopen` add korle external API call er CoreDNS query load instantly **70%–80% kome jay**, ar Linux kernel er infamous `conntrack` 5-second DNS timeout spike ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)) eliminate hoy.

## 5. System Designer's Trade-offs

DNS design e protiti decision latency, failover speed, cost, ar blast radius er moddhe balance kore:

| Dimension | Option A | Option B | Trade-off Summary | Best Choice When |
|---|---|---|---|---|
| **TTL Setting** | Low TTL (30s–60s) | High TTL (3,600s–86,400s) | Fast failover vs high query cost, more cache misses, & less resilience during authoritative outage | Low TTL for active-failover APIs; High TTL for static `MX`/`TXT`/`NS` & CDN assets |
| **Apex Aliasing** | `CNAME` (RFC standard) | `ALIAS` / CNAME Flattening | `CNAME` breaks zone apex & adds lookup hop; `ALIAS` works at apex but is provider-specific & can hurt ECS GeoDNS accuracy | `ALIAS` at zone apex (`shopbd.com`); `CNAME` on subdomains (`cdn.shopbd.com`) |
| **Global Routing** | GeoDNS (Location-based) | Latency-Based Routing (LBR) | GeoDNS enforces strict regional boundaries; LBR optimizes real network RTT regardless of borders | GeoDNS for GDPR/compliance; LBR for lowest user latency |
| **Global Failover** | DNS Health-Checked Failover | BGP Anycast / Global Accelerator | DNS is cheap & simple but converges in 2–5 min; Anycast converges in under 30s with static IPs but costs more & requires edge infra | DNS failover for RTO 5+ min; Anycast/Global L4 LB for strict sub-minute SLO |
| **Provider Topology** | Single Managed DNS (Route 53 only) | Multi-Provider Active-Active DNS (Route 53 + NS1/Cloudflare) | Single provider is easy to automate (supports proprietary ALIAS/LBR); Multi-DNS removes SPOF but limits proprietary routing features | Single provider for early/mid stage; Multi-DNS for Tier-0 financial/high-SLA platforms |
| **Service Discovery** | DNS (`SRV` / CoreDNS) | Client-Side Registry (Consul/Eureka) or Service Mesh (Envoy) | DNS is universal & zero-SDK but suffers from TTL staleness; Mesh gives instant endpoint updates & L7 load balancing with higher ops complexity | DNS for external clients & simple internal services; Mesh/gRPC xDS for high-churn microservices |

### When to use DNS-based routing & failover

- Multi-region web apps ar public APIs jekhane 2–5 minute failover RTO acceptable.
- Static assets, CDN origins, ar SaaS custom domains (`CNAME` / `ALIAS`).
- Regional compliance routing (GeoDNS) ar broad latency optimization (LBR).
- Low-budget global traffic distribution jekhane dedicated Anycast edge infra banano feasible na.

### When NOT to use DNS-based routing & failover

- **Sub-second failover requirement:** Payment gateway, trading engine, ba 99.999% availability SLA — DNS caching ar stubborn ISP resolver apnar SLO bhenge dibe.
- **Exact percentage traffic splitting (1% canary):** Resolver-level caching er karone 1% weight hothat 15% user traffic shift kore dite pare.
- **High-churn internal microservice fleets:** Pod gulo jodi protiti 30 second e scale up/down kore, DNS TTL stale IP te `502/Connection Refused` throw korbe ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).
- **Long-lived stateful connections (WebSockets, gRPC, DB pools):** TCP connection once established hoye gele DNS update korleo client purono server e stick thake.

### Pros of DNS-level traffic management

- **Zero data-plane bottleneck:** DNS shudhu control plane e thake (resolution time e) — actual request payload DNS server diye jay na, tai throughput virtually unlimited.
- **Universal client support:** Browser, mobile SDK, IoT device, `curl` — prithibir shob client out of the box DNS support kore, kono custom SDK lage na.
- **Extremely cost-effective:** Millions of queries just cents e serve hoy (Route 53 ~$0.40/million queries), L4/L7 proxy bandwidth fee nai.

### Cons / risks

- **Eventual consistency & TTL disobedience:** Client, ISP, ar OS resolver gulo apnar TTL ignore korte pare (minimum TTL clamping), tai instantaneous cutover guarantee kora jay na.
- **No visibility into downstream load:** Authoritative DNS server jane na kon backend server er CPU 95% e ache — she shudhu coarse health check (up/down) dekhe.
- **Cache-amplified misconfiguration:** Bhul IP push korle High TTL er karone rollback korleo ghontar por ghonta user ra bhul jaygay jete thakbe.

### Alternatives to DNS-based traffic steering

- **BGP Anycast + Global Edge L4 Proxy (AWS Global Accelerator, Cloudflare Magic Transit, Google Cloud Global LB):** Client ekta static Anycast IP te connect kore; edge PoP theke private fiber backbone diye healthy backend e route hoy. Failover 10–30 second e hoy, client DNS cache er upor kono dependence nai.
- **L7 Load Balancers & API Gateways (Envoy, Nginx, Kong):** Exact weighted canary (1%), circuit breaking, least-connections load balancing, ar instant health eviction ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)).
- **Control-Plane Service Discovery (xDS / Envoy Service Mesh / Consul):** Endpoint list push-based stream hoy, tai pod terminate hole milliseconds er moddhe traffic drain hoy.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Pitfall 1: Infinite / Stale DNS Caching in Application Runtime & Connection Pools.**
  *Symptom:* Regional failover trigger korlen, `dig` notun healthy IP dekhacche, kintu backend microservice gulo 30 minute por o dead IP te timeout khacche.
  *Root cause:* HTTP keep-alive connection pool open socket reuse kore (notun DNS lookup kore na), ba runtime DNS cache (jemon misconfigured JVM `networkaddress.cache.ttl=-1` ba Nginx `proxy_pass http://upstream;` without a `resolver` directive — Nginx startup e shudhu ekbar IP resolve kore!).
  *Fix:* HTTP client e `IdleConnTimeout` / connection max-lifetime DNS TTL er cheye kom ba shoman rakhun; Nginx e dynamic upstream er jonno explicit `resolver` + `valid=30s` + variable-based `proxy_pass` use korun; JVM e `networkaddress.cache.ttl=30` verify korun.

- **Pitfall 2: Kubernetes `ndots:5` & Linux `conntrack` 5-Second DNS Latency Spikes.**
  *Symptom:* Microservice p50 latency 12ms, kintu randomly 1% request exactly **5,012ms** (5 second spike!) ney, ar CoreDNS pod CPU 95% e thake.
  *Root cause:* Default `ndots:5` er karone external domain (`s3.amazonaws.com`) resolve korte 4 ta search-domain suffix × 2 (`A` + `AAAA`) = 8 ta UDP query ekshathe fire hoy. Same source port theke parallel `A` ar `AAAA` UDP packet gele Linux kernel `nf_conntrack` table e race condition hoye ekta packet drop hoy — client 5s timeout er por retry kore.
  *Fix:* Pod `dnsConfig` e `ndots: "2"` ar `single-request-reopen` set korun, external hostname e trailing dot (`.`) use korun, ar cluster e **NodeLocal DNSCache** enable korun.

- **Pitfall 3: Deploying a `CNAME` at the Zone Apex (`example.com`).**
  *Symptom:* Website CDN e point korar por company er shob incoming email bounce howa shuru korlo (`MX` lookup failed), ba DNS provider zone update reject korlo.
  *Root cause:* RFC 1034 strictly forbids `CNAME` from coexisting with `SOA`, `NS`, `MX`, or `TXT` at the same label. Kichu non-compliant setup e `CNAME` apex e force korle `MX` record override hoye jay.
  *Fix:* Zone apex e kokhonoi raw `CNAME` diben na — provider er **`ALIAS` / `ANAME` / CNAME Flattening** feature use korun, othoba apex ke static IP (`A` record) diye `www.example.com` e HTTP 301 redirect korun.

- **Pitfall 4: Authoritative DNS Single Point of Failure & High-TTL Rollback Trap.**
  *Symptom:* Bad deployment er karone wrong IP push hoyeche; 2 minute er moddhe DNS rollback korleo next 4 ghonta dhore 40% user broken page dekhche. Athoba single DNS provider outage e puro multi-region app unreachable.
  *Root cause:* Record er TTL `14400s` (4 hours) chilo, tai recursive resolver gulo bhul IP cache kore feleche — rollback korleo cached entry expire na howa porjonto purono bhul IP-i serve hobe.
  *Fix:* Planned cutover er 2× old-TTL age TTL `60s` e naman; critical domain er jonno dual DNS provider setup (secondary DNS via `AXFR` ba Terraform/OctoDNS) maintain korun, ar DNS change GitOps PR + automated zone validation diye deploy korun.

- **Pitfall 5: Negative Caching (`NXDOMAIN`) Storm During New Service Launch.**
  *Symptom:* Notun subdomain `v2.api.shopbd.com` create korlen, kintu kichu user ar monitoring agent next 1 ghonta dhore `DNS_PROBE_FINISHED_NXDOMAIN` error pacche.
  *Root cause:* Record create korar 5 minute age canary script ba user pre-emptively `v2.api.shopbd.com` hit korechilo. Zone er SOA `MINIMUM` (negative TTL) chilo `3600s`, tai recursive resolver 1 ghontar jonno "ei domain nai" cache kore rekheche.
  *Fix:* DNS record shobshomoy traffic/client rollout er age create korun, ar zone SOA negative caching TTL `60s–300s` er moddhe limit korun.

- **Pitfall 6: Forgotten DNSSEC `DS` Record During Registrar/NS Migration.**
  *Symptom:* DNS provider migrate korar 10 minute por Cloudflare `1.1.1.1` ar Google `8.8.8.8` user ra `SERVFAIL` pacche, kintu direct authoritative `dig` normal IP dekhacche!
  *Root cause:* Purono DNSSEC `DS` record registrar (TLD) e roye gese, kintu notun authoritative provider er key alada (ba DNSSEC off) — tai validating resolver cryptographic signature mismatch dekhe response drop kore.
  *Fix:* Nameserver migrate korar age (old TTL + safety buffer age) registrar theke DNSSEC disable/remove korun, othoba RFC 8901 multi-signer DNSSEC rollover follow korun.

### 1-Minute Cheat Sheet

- **Two-part lookup:** Client → Recursive Resolver is **recursive** (`RD=1`); Recursive Resolver → Root → TLD → Authoritative is **iterative** (`RD=0`).
- **3-tier hierarchy:** Root (`.` — 13 logical Anycast clusters) → TLD (`.com`, `.bd`) → Authoritative NS (zone owner).
- **Transport:** Default **UDP port 53** (EDNS0 max 1,232 bytes); automatic **TCP port 53** fallback on truncation (`TC=1`) or zone transfer; **DoH (443) / DoT (853)** for encrypted client queries.
- **Core records:** `A` (IPv4), `AAAA` (IPv6), `CNAME` (subdomain alias, **never at apex**), `ALIAS`/`ANAME` (apex-safe flattening), `MX` (mail), `TXT` (SPF/DKIM/verification), `NS` (delegation), `SRV` (host + port), `CAA` (allowed TLS CAs), `HTTPS` (HTTP/3 discovery).
- **Caching lives everywhere:** Browser → OS → VPC/CoreDNS → ISP/Public Recursive Resolver. Negative results (`NXDOMAIN`) are also cached via `SOA MINIMUM` TTL.
- **TTL trade-off:** Low TTL (30s–60s) = faster failover, higher cost & outage exposure; High TTL (1h–24h) = faster lookups & DDoS resilience, slow migration. Always lower TTL 24–48h *before* a planned cutover.
- **Routing policies:** **GeoDNS** for compliance/data residency, **Latency-Based** for fastest RTT, **Weighted** for coarse migration (not exact 1% canary), backed by **EDNS Client Subnet (ECS)** for accuracy.
- **DNS failover is NOT instant:** Detection (`30s`) + propagation (`60s`) + TTL (`60s–300s`) + open TCP sockets = realistic **2–5 minute** convergence. Use **BGP Anycast / Global Accelerator** for sub-minute RTO.
- **Never trust default app/K8s settings:** Bound HTTP idle connection lifetimes to respect DNS TTL, avoid Nginx startup-only DNS resolution, and tune Kubernetes `ndots:2` + `single-request-reopen`.
- **Avoid DNS SPOF:** Treat DNS as Tier-0 infrastructure — GitOps-managed zones, low negative TTL, multi-provider DNS for critical workloads, and extreme care with DNSSEC rollovers.
