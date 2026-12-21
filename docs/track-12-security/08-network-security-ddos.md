---
title: "Network Security & DDoS Protection"
description: "Defense-in-depth networking: VPC segmentation, security groups, WAF, L3/L4/L7 DDoS mitigation, identity-aware proxies, and service mTLS."
---

# Network Security & DDoS Protection

> Application code jotoi secure hok, apnar network layer jodi open thake ar DDoS traffic directly origin server e hit kore, tahole 30 seconds er moddhe pura production down hoye jabe — ei module e shikhben kivabe defense-in-depth network architecture ar zero-trust service communication build korte hoy.

**Prerequisites:** [OSI and TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [TLS and HTTPS](/track-02-networking/05-tls-and-https) · [Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) · [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta fintech payment platform launch korlen. Authentication solid, SQL injection prevent kora, password Argon2 diye hashed. Kintu ekdin raat 2 tay dui ta incident ekshathe ghotlo:

1. **External Flood:** Ekta botnet 400 Gbps UDP amplification ar 1.2 million requests/sec HTTP/2 flood pathalo apnar API endpoint e. Apnar load balancer er NIC saturate hoye gelo, legitimate user der checkout p99 latency 180ms theke 14s e jump korlo, tarpor 504 Gateway Timeout shuru holo.
2. **Lateral Movement:** Ekta staging bastion server er leaked SSH key diye attacker VPC te dhuklo. Flat network howay oi single compromised VM theke attacker direct production PostgreSQL port `5432` ar internal Redis port `6379` e connect kore customer ledger dump kore nilo.

Ei dui ta failure e application-level bug chilo na — egulo chilo **network architecture failure**. Application security apnar logic ke bachay, kintu network security decide kore *ke kotha bolte parbe, kon layer e malicious packet drop hobe, ar ekta component compromise hole blast radius koto boro hobe*.

### The Medieval Castle Analogy

Ekta well-secured distributed system ke **layered medieval castle** hishebe chinta korun:

- **Outer Moat & Drawbridge (Anycast Edge + DDoS Scrubbing):** 10,000 enemy soldier ashle tara castle er main gate e pouchhanor agei moat er baire absorb ar filter hoye jay.
- **Gatehouse Inspection (WAF & Load Balancer):** Jara bridge par hoye ashe, tader bag check kora hoy — weapon (SQLi payload, credential stuffing bot) thakle gate ei block.
- **Inner Walls & Compartments (VPC Subnets, Security Groups, NACLs):** Castle er vitorer kitchen theke direct treasury vault e kono dorja thake na. Prottek zone isolated.
- **Verified Staff Passes (Identity-Aware Proxy & mTLS):** Keu vitor e dhuke porleo prottek room e dhokar age dui pashe cryptographic ID check hoy (mutual TLS), ar admin der jonno shared master key (bastion SSH) er bodole short-lived identity-verified session use hoy.

Ei approach ke bole **Defense-in-Depth** combined with **Zero Trust Networking** — network location ("VPC er vitor theke ashche") kokhonoi trust er proman noy.

### What Breaks Without Proper Network Security

- **Flat VPC Blast Radius:** Public internet-facing web server compromise hole attacker straight database, message broker, ar internal admin API scan korte pare.
- **Origin Saturation under DDoS:** Edge scrubbing chara 50 Gbps traffic o apnar standard 10 Gbps cloud instance NIC ar NAT Gateway ke completely choke kore dey.
- **Unrestricted Egress (Data Exfiltration):** Outbound traffic lock down na korle compromised container easily attacker er C2 server e reverse shell khule database backup upload kore dite pare.
- **Credential Sprawl via Bastions:** Static SSH keys developer laptop e thakle employee offboarding ba laptop theft instant production breach e convert hoy.
- **Plaintext East-West Traffic:** Internal microservices HTTP te kotha bolle ekta rogue pod ba compromised node packet sniffing (ARP spoofing / tcpdump) kore JWT token ar PII churi korte pare.

Real-world systems like Cloudflare, AWS, Google (BeyondCorp), Stripe, ar Monzo prottekta layer e strict isolation enforce kore — edge e terabits per second DDoS absorb kore, VPC te private-only data tiers rakhe, ar pod-to-pod traffic e automatic mTLS run kore.

## 2. Architecture & Visual Diagram

Nicher architecture diagram ta ekta production-grade, defense-in-depth network topology dekhachhe — public internet theke shuru kore edge DDoS scrubbing, WAF inspection, tiered VPC subnets, identity-aware admin access, ar zero-trust mTLS service mesh porjonto.

```mermaid
flowchart TB
    Internet["Public Internet & Botnets"] --> Edge["Anycast CDN & DDoS Scrubbing (L3/L4)"]
    Edge --> WAF["Managed WAF & Bot Filter (L7)"]
    WAF --> ALB["Application Load Balancer (Public Subnet)"]

    Admin["Engineer Laptop"] --> IdP["Identity Provider (SSO + MFA)"]
    IdP --> IAP["Identity-Aware Proxy (Short-Lived Cert)"]

    subgraph VPC["Production VPC (10.20.0.0/16)"]
        subgraph PubSub["Public Subnets (10.20.1.0/24)"]
            ALB
            NAT["NAT Gateway (Controlled Egress)"]
        end

        subgraph AppSub["Private App Subnets (10.20.10.0/24)"]
            API["API Service (Envoy Sidecar)"]
            Pay["Payment Service (Envoy Sidecar)"]
            API <-->|"mTLS (SPIFFE SVID)"| Pay
        end

        subgraph DataSub["Isolated Data Subnets (10.20.20.0/24)"]
            DB["PostgreSQL Primary (Port 5432)"]
            Cache["Redis Cluster (Port 6379)"]
        end

        ALB -->|"TLS + SG Allow 443"| API
        IAP -->|"Authorized Session"| API
        Pay -->|"TLS + SG Allow 5432"| DB
        API -->|"TLS + SG Allow 6379"| Cache
        API -->|"Outbound Only"| NAT
    end
```

### Diagram Walkthrough

1. **Edge Absorption (L3/L4/L7):** Shob external traffic age Anycast CDN ar scrubbing center e hit kore ([CDN & Edge](/track-02-networking/08-cdn-and-edge)). Volumetric UDP flood ar TCP SYN flood ekhanei drop hoy, origin IP kokhonoi public internet e expose hoy na.
2. **Public Subnet Minimalism:** Public subnet e shudhu `Application Load Balancer` ar `NAT Gateway` thake. Kono application server, worker, ba database er public IP nei.
3. **Private App & Isolated Data Tiers:** Application pods private subnet e thake jekhane internet theke direct inbound route nei. Database ar Redis arekta isolated subnet e thake jar route table e kono internet gateway ba NAT gateway o nei — database physically internet e outbound connection korte parbe na.
4. **Zero-Trust Admin Path:** Engineer laptop direct SSH port `22` te connect kore na. Identity Provider (SSO + hardware MFA) verify korar por Identity-Aware Proxy short-lived cryptographic session issue kore.
5. **East-West mTLS:** `API Service` ar `Payment Service` er moddhe prottekta RPC call sidecar proxy diye mutual TLS (mTLS) e encrypted ar mutually authenticated hoy.

## 3. Deep Dive & Working Mechanism

Ekhon amra 6 ta core building block step-by-step internals shoho dissect korbo — real numbers, packet flow, ar failure mechanics shoho.

### 3.1 Network Segmentation & Private Subnets

Cloud networking e ([Cloud Architecture Fundamentals](/track-11-devops-cloud/08-cloud-architecture-fundamentals)) isolation er foundation holo **VPC (Virtual Private Cloud)** ar tar vitore **CIDR-based subnet segmentation**.

Ekta standard production VPC ke 3 ta distinct trust tier e vag kora hoy:

1. **Public Subnet (DMZ):** Route table e `0.0.0.0/0` target kora thake `Internet Gateway (IGW)` te. Ekhane shudhu internet-facing Load Balancers ar NAT Gateways boshe. Public subnet e app server rakha anti-pattern.
2. **Private Application Subnet:** Route table e `0.0.0.0/0` point kore `NAT Gateway` te (outbound-only internet access, jemon third-party Stripe API call ba OS security patch). Inbound internet traffic route table level ei impossible.
3. **Isolated Data Subnet:** Route table e kono default internet route (`0.0.0.0/0`) thake na — shudhu local VPC CIDR (`10.20.0.0/16`) ar **VPC Endpoints** (PrivateLink) thake S3, KMS, ba Secrets Manager e private backbone diye access korar jonno.

**Why VPC Endpoints Matter:** Apnar app jodi S3 ba Secrets Manager e NAT Gateway diye call kore, tahole duita somoshya hoy: prothomto per-GB NAT data processing cost ($0.045/GB + transfer), ditiyoto outbound traffic public IP range e ber hoye jay. Gateway/Interface VPC Endpoint use korle traffic cloud provider er private backbone er baire jay na, ar endpoint policy diye specific bucket ba secret ARN lock kora jay.

**Kubernetes Pod-Level Segmentation:** VPC subnet macro-segmentation dey, kintu ekta Kubernetes cluster er vitore 40 ta microservice same node subnet share kore ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)). Default Kubernetes behavior holo **allow-all** — `marketing-service` pod direct `billing-db` pod e connect korte pare. Eita bondho korte **NetworkPolicy** (Calico ba Cilium CNI diye enforced) use korte hoy: prothom default-deny policy apply korun namespace e, tarpor explicit pod-label allow rules likhun.

### 3.2 Firewalls: Stateful Security Groups vs Stateless NACLs

Cloud VPC te duita distinct firewall layer thake, ar eder behavior difference na bujhle production outage ghotano khub sohoj:

1. **Security Groups (SG) — Stateful, Instance/ENI Level:**
   - **Stateful** mane holo apni jodi inbound port `443` allow koren, tahole sei TCP connection er return traffic (ephemeral port `32768–65535`) automatically allow hoye jay. Firewall conntrack table e connection state rakhe.
   - Shudhu **Allow** rules support kore (implicit Deny-All at the end). Explicit Deny rule lekha jay na.
   - **SG Chaining (Killer Feature):** IP address er bodole source hishebe arekta Security Group ID reference kora jay. Jemon `db-sg` rule hobe: *"Allow TCP 5432 ONLY from `app-sg`"*. Auto-scaling e 50 ta notun app pod ashleo IP update korte hoy na.
2. **Network ACLs (NACL) — Stateless, Subnet Level:**
   - **Stateless** mane inbound ar outbound rules alada vabe evaluate hoy. Inbound port `443` allow korle outbound ephemeral ports `1024–65535` explicit allow korte hobe, noile response packet silently drop hobe!
   - Both **Allow** and **Deny** rules support kore, numbered priority order e evaluate hoy (lowest rule number wins).
   - **Real Use Case:** Emergency incident e ekta specific abusive `/24` IP block ke subnet boundary te instant drop korte NACL explicit `DENY` use hoy, karon Security Group e deny rule nei.

**Egress Filtering Rule:** Beshi engineer inbound lock kore kintu outbound `0.0.0.0/0` (All Traffic) open rekhe dey. Production high-security tier e outbound o restrict korte hoy — payment service shudhu port `5432` to `db-sg`, port `443` to `stripe-egress-proxy`, ar UDP/TCP `53` to VPC DNS resolver e kotha bolte parbe.

### 3.3 WAF (Web Application Firewall) Rules

L3/L4 firewall shudhu IP ar port dekhe. Kintu port `443` er vitore HTTPS decrypt korar por je SQL injection (`' OR 1=1--`), path traversal (`../../etc/passwd`), ba credential stuffing POST request ashe, sheta Security Group dhorbe na. Ei L7 inspection er kaj kore **WAF** ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).

WAF evaluation pipeline e 4 ta layer e rules chole:

1. **IP Reputation & Geo-Blocking:** Known Tor exit nodes, bullet-proof hosting ASNs, ar threat-intelligence bot IPs immediately block ba challenge kora hoy.
2. **Rate-Based Rules:** Per-IP ba per-session-cookie sliding window counter (e.g., `/api/v1/login` e 5 minute e > 20 requests hole 429 return ba JS challenge). Detailed rate-limiting algorithms shikhben [Rate Limiting](/track-03-api-design/06-rate-limiting) e.
3. **Managed Rule Sets (OWASP CRS):** Pre-built regex ar libinjection parsers ja SQLi, XSS, SSRF, Log4Shell (`jndi:ldap`), ar malformed HTTP headers detect kore.
4. **Bot Management & Fingerprinting:** Modern attackers residential proxy use kore IP rotate kore. Tai WAF shudhu IP dekhe na — **JA3/JA4 TLS fingerprint** (ClientHello cipher suite order, TLS extensions), HTTP/2 frame ordering, ar client JS challenge (Turnstile / proof-of-work) check kore headless browser ar Go/Python script detect kore.

**Safe WAF Rollout Pattern:** Kokhonoi notun WAF rule directly `BLOCK` mode e deploy korben na. Prothome 48–72 hours **`COUNT` (Monitor) mode** e chalie logs analyze korun. False positive (jemon rich-text editor e user HTML likhle XSS rule trigger howa) khuje specific URI ba header exclusion add korun, tarpor `BLOCK` e switch korun.

### 3.4 DDoS Attack Taxonomy & Multi-Layer Mitigation

Distributed Denial of Service (DDoS) attack target er availability destroy korte 3 ta OSI layer target kore:

| Category | OSI Layer | Primary Metric | Classic Attack Vectors | Resource Exhausted |
|---|---|---|---|---|
| **Volumetric** | L3 / L4 | Gbps / Tbps | UDP flood, DNS/NTP/Memcached amplification | Internet pipe, ingress NIC, ISP transit links |
| **Protocol (State Exhaustion)** | L3 / L4 | Mpps (Packets/sec) | TCP SYN flood, ACK flood, Ping of Death, Smurf | Firewall conntrack table, kernel SYN backlog, LB CPU |
| **Application (L7)** | L7 | RPS (Requests/sec) | HTTP GET/POST flood, Slowloris, HTTP/2 Rapid Reset, GraphQL depth bomb | App worker threads, DB connection pool, TLS handshake CPU |

#### How Each Attack Works & How Mitigation Stops It

1. **Volumetric Amplification (e.g., DNS/Memcached):** Attacker apnar server er IP spoof kore open UDP reflector e 60-byte query pathay; reflector apnar server e 3,000-byte response pathay (**50x amplification**, Memcached e up to 50,000x!).
   - *Mitigation:* Single datacenter e 10 Gbps link diye 800 Gbps flood thamanor kono upay nei. Dorkar **Anycast Scrubbing Network** (Cloudflare, AWS Shield Advanced, Akamai Prolexic). BGP Anycast diye same IP prefix global 300+ PoP (Points of Presence) e advertise hoy — attack traffic nearest PoP e absorb hoy, XDP/eBPF packet filters wire-speed e malformed UDP drop kore, ar shudhu clean traffic GRE tunnel ba private interconnect diye origin e jay.
2. **Protocol / SYN Flood:** TCP 3-way handshake e ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)) attacker lakho spoofed `SYN` packet pathay kintu kokhonoi final `ACK` pathay na. Server er kernel `SYN_RECV` backlog queue (default often 1024–4096 entries) 1 second ei fill hoye jay ar legitimate user connect korte pare na.
   - *Mitigation:* **SYN Cookies** (`net.ipv4.tcp_syncookies = 1`). Backlog full hole kernel state memory te allocate na kore initial sequence number (ISN) er vitore cryptographic hash encode kore `SYN-ACK` pathay. Legitimate client `ACK` ferot pathale hash verify kore connection materialize hoy; spoofed attacker kono `ACK` pathay na tai zero server RAM consume hoy. Edge load balancers o **SYN Proxy** mode e origin ke shield kore.
3. **L7 Application Flood & HTTP/2 Rapid Reset (CVE-2023-44487):** Attacker legitimate TLS handshake complete kore ekta single HTTP/2 connection e lakho `HEADERS` frame pathiye instantly `RST_STREAM` frame pathay. Concurrency limit (`MAX_CONCURRENT_STREAMS = 100`) break hoy na, kintu backend prottek cancelled stream er jonno work start kore CPU 100% kore fele (2023 e Google/Cloudflare e 398M RPS record attack ei technique e hoyechilo).
   - *Mitigation:* Edge proxy te per-connection `RST_STREAM` rate threshold enforce kora (abuse korle `GOAWAY` diye TCP close kora), expensive endpoints (`/search`, `/checkout`) e CDN caching + WAF rate rules + adaptive [Load Shedding & Backpressure](/track-14-reliability-sre/03-load-shedding-backpressure) enforce kora.

**Critical Origin Protection Rule:** Apnar origin ALB/EC2 jodi direct public IP diye reachable thake, tahole attacker DNS history (SecurityTrails, Shodan) theke origin IP ber kore Cloudflare/CDN bypass kore direct origin e attack korbe! Tai origin ALB security group e **shudhu CDN/CloudFront prefix list allow** korte hobe, othoba mutual TLS (Authenticated Origin Pulls) enforce korte hobe.

### 3.5 Bastion Hosts vs Identity-Aware Proxies (IAP)

Production private subnet e kono public IP nei — tahole engineer ra emergency database migration ba debug session kibhabe korbe? Dui ta architecture ache:

#### Traditional Bastion Host (Jump Box)
Public subnet e ekta hardened Linux VM thake jekhane port `22` (SSH) open thake (ideally restricted to corporate VPN IP). Engineer prothome Bastion e SSH kore, tarpor Bastion theke private server e hop kore.

**Why Bastions Are Becoming Legacy:**
- **Public Attack Surface:** Port `22` internet e exposed (or VPN-exposed) thake — continuous brute-force, zero-day OpenSSH CVEs, ar OS patching overhead.
- **Static Key Sprawl:** Developers `id_rsa` key copy kore rakhe; SSH agent forwarding (`ssh -A`) enable thakle compromised bastion theke engineer er local SSH agent hijack kora jay.
- **Weak Auditability:** Standard SSH logs bole *"user `ubuntu` logged in at 14:02"*, kintu she ki SQL query chalalo ba ki file copy korlo tar structured audit trail thake na.

#### Identity-Aware Proxy (IAP) & Session Brokers
Modern Zero Trust platforms (Google BeyondCorp IAP, AWS Systems Manager Session Manager, Teleport, Tailscale SSH, Cloudflare Access) completely public port `22` eliminate kore dey:

1. **No Inbound Ports:** Target private server e kono inbound port `22` open thake na. Server e ekta lightweight agent (jemon SSM Agent) outbound HTTPS `443` diye control plane er shathe persistent WebSocket/gRPC tunnel khule rakhe.
2. **Short-Lived Identity Certificates:** Engineer `tsh login` ba `aws ssm start-session` chalale IdP (Okta/Google Workspace + WebAuthn MFA) verify kore **4–8 hour TTL** wala short-lived X.509/SSH certificate issue kore ([Authentication](/track-12-security/02-authentication)). Static key er kono dorkar nei.
3. **Per-Request Authorization & Full Audit:** Policy engine check kore engineer er RBAC role + device posture (disk encrypted? OS patched?) + active on-call/ticket approval (Just-In-Time access). Full terminal session playback ar executed SQL queries immutable audit log e record hoy.

### 3.6 Mutual TLS (mTLS) Between Services

Standard HTTPS holo **one-way TLS** — client verify kore server er certificate (browser verifies `api.stripe.com`), kintu server jane na client ke. Microservices er east-west traffic e ekta compromised pod jodi internal API call kore, one-way TLS sheta atkate parbe na.

**mTLS (Mutual TLS)** e TLS handshake er somoy **ubhoy pokkho** certificate present ar verify kore:

```mermaid
sequenceDiagram
    participant CA as Internal CA (SPIRE / Istio)
    participant A as Order Service (Client)
    participant B as Payment Service (Server)

    CA->>A: Issue Short-Lived SVID Cert (TTL 24h)
    CA->>B: Issue Short-Lived SVID Cert (TTL 24h)
    A->>B: ClientHello (TLS 1.3 + Supported Ciphers)
    B->>A: ServerHello + Server Cert + CertificateRequest
    A->>A: Verify Payment Service Cert against Trust Bundle
    A->>B: Client Cert + CertificateVerify (Signed Proof)
    B->>B: Verify Order Service SPIFFE ID & Policy
    Note over A,B: Encrypted Bidirectional Channel Established
    A->>B: gRPC ChargeRequest (Authenticated Identity)
    B->>A: gRPC ChargeResponse
```

#### Under the Hood of Production mTLS

1. **Workload Identity (SPIFFE / SVID):** IP address ephemeral (pod restart holei change hoy). Tai mTLS certificate er SAN (Subject Alternative Name) URI te cryptographic workload identity thake, jemon `spiffe://prod.cluster/ns/payments/sa/order-service`.
2. **Automated Short-Lived Rotation:** Manual cert renewal production e 100% outage ghotay. Cert-manager, SPIRE, ba Istio Citadel control plane automatic 24-hour TTL certificate mint kore ar 12-hour mark e zero-downtime memory te rotate kore — disk e private key kokhonoi lekha hoy na.
3. **Mesh Enforcement vs App-Level mTLS:** Prottek microservice (Go, Node, Python) e manual TLS reload code likha nightmare. Tai production Kubernetes e **Service Mesh** (Envoy sidecar via Istio/Linkerd, ba sidecarless Cilium/Istio Ambient Mesh) transparent vabe TCP socket intercept kore mTLS terminate kore ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)).
4. **Performance Overhead:** Modern AES-NI hardware acceleration ar TLS 1.3 (1-RTT handshake + HTTP/2 connection pooling) er karone persistent connection e mTLS CPU overhead matro **1–3%** ar per-request latency overhead **< 0.5ms**. Shudhu connection churn (new TCP connection per request) holei handshake latency spike kore (5–15ms).

## 4. Practical Examples (Code / SQL / Config)

Niche 3 ta production-grade implementation dewa holo: Terraform diye VPC segmentation + WAF, Kubernetes + Istio diye strict mTLS + L4/L7 authorization, ar Go diye zero-trust mTLS server/client with strict TLS 1.3 configuration.

### 4.1 Terraform: Tiered Security Groups & AWS WAFv2 Rate-Limit + Managed Rules

Ei Terraform config ta dekhaiche kivabe SG chaining kore database isolate korte hoy (kono hardcoded IP chara), ar WAFv2 te per-IP login rate limit + OWASP Managed Rule Set (`COUNT` vs `BLOCK`) enforce korte hoy.

```hcl
# Production Security Groups: ALB -> App -> PostgreSQL (Zero Hardcoded IPs)

resource "aws_security_group" "alb_sg" {
  name        = "prod-alb-sg"
  description = "Allow HTTPS only from CloudFront managed prefix list"
  vpc_id      = aws_vpc.prod.id

  ingress {
    description     = "HTTPS from CDN edge only (prevents direct origin bypass)"
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront.id]
  }

  egress {
    description     = "Forward only to app tier on port 8080"
    from_port       = 8080
    to_port         = 8080
    protocol        = "tcp"
    security_groups = [aws_security_group.app_sg.id]
  }
}

resource "aws_security_group" "db_sg" {
  name        = "prod-postgres-sg"
  description = "Allow PostgreSQL strictly from application security group"
  vpc_id      = aws_vpc.prod.id

  ingress {
    description     = "PostgreSQL from app tier only"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.app_sg.id]
  }

  # Zero egress rules: isolated database cannot initiate outbound internet calls
}

# AWS WAFv2 Web ACL protecting the public ALB from L7 floods and OWASP payloads
resource "aws_wafv2_web_acl" "prod_api_waf" {
  name        = "prod-api-waf"
  scope       = "REGIONAL"
  description = "L7 DDoS rate-limit and OWASP protection"

  default_action {
    allow {}
  }

  # Rule 1: Strict rate limit on authentication endpoints (50 reqs / 5 min / IP)
  rule {
    name     = "rate-limit-login-endpoint"
    priority = 10

    action {
      block {
        custom_response {
          response_code = 429
        }
      }
    }

    statement {
      rate_based_statement {
        limit              = 50
        evaluation_window_sec = 300
        aggregate_key_type = "IP"

        scope_down_statement {
          byte_match_statement {
            search_string         = "/api/v1/auth/"
            positional_constraint = "STARTS_WITH"
            field_to_match {
              uri_path {}
            }
            text_transformation {
              priority = 0
              type     = "LOWERCASE"
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "RateLimitLogin"
      sampled_requests_enabled   = true
    }
  }

  # Rule 2: AWS Managed OWASP Core Rule Set (SQLi, XSS, LFI)
  rule {
    name     = "aws-managed-common-rules"
    priority = 20

    override_action {
      none {} # Set to count {} during initial 72h shadow rollout
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesCommonRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "AWSCommonRuleSet"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "ProdApiWaf"
    sampled_requests_enabled   = true
  }
}
```

**Banglish Explanation:**
Prothom block e kheyal korun `alb_sg` kono `0.0.0.0/0` allow kore na — shudhu CloudFront prefix list allow kore, jate attacker CDN bypass kore origin IP te direct DDoS na korte pare. Ditiyo block `db_sg` e kono `egress` rule e nei — mane database compromise holeo data exfiltrate korar kono outbound route pabe na. Ar WAFv2 te `/api/v1/auth/` path er jonno tight `50 reqs / 5 min` limit ar OWASP common rules duitai decoupled priority te set kora ache.

### 4.2 Kubernetes + Istio: Default-Deny NetworkPolicy & Strict mTLS Authorization

VPC segmentation er por cluster er vitore pod-to-pod isolation ar strict mTLS enforce korar jonno ei duita manifest production e standard pattern.

```yaml
# 1. Kubernetes L3/L4 NetworkPolicy: Default deny all ingress/egress in payments namespace
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-all
  namespace: payments
spec:
  podSelector: {}
  policyTypes:
    - Ingress
    - Egress
---
# 2. Explicit L4 allow: payment-service accepts TCP 8443 only from order-service pods
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-orders-to-payments
  namespace: payments
spec:
  podSelector:
    matchLabels:
      app: payment-service
  policyTypes:
    - Ingress
    - Egress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: checkout
          podSelector:
            matchLabels:
              app: order-service
      ports:
        - protocol: TCP
          port: 8443
  egress:
    # Allow DNS resolution to kube-dns and DB port 5432 to isolated RDS subnet
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
      ports:
        - protocol: UDP
          port: 53
    - to:
        - ipBlock:
            cidr: 10.20.20.0/24
      ports:
        - protocol: TCP
          port: 5432
---
# 3. Istio PeerAuthentication: Reject plaintext, require STRICT mTLS in namespace
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: payments-strict-mtls
  namespace: payments
spec:
  mtls:
    mode: STRICT
---
# 4. Istio AuthorizationPolicy: L7 identity check using SPIFFE principal + HTTP method
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: payment-charge-policy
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
              - "cluster.local/ns/checkout/sa/order-service"
      to:
        - operation:
            methods: ["POST"]
            paths: ["/v1/charges"]
```

**Banglish Explanation:**
Ekhane amra duita complementary layer ekshathe use korchi: `NetworkPolicy` Linux kernel (eBPF/iptables) level e L3/L4 packets drop kore — jodi `analytics` namespace er kono pod `payment-service` er IP te ping ba SYN pathay, packet pod er network stack ei pouchhabe na. Ar `PeerAuthentication` (`STRICT`) + `AuthorizationPolicy` ensure kore je shudhu `checkout` namespace er `order-service` ServiceAccount cryptographic mTLS cert diye `POST /v1/charges` call korte parbe — even `DELETE /v1/charges` korleo Envoy sidecar 403 return korbe.

### 4.3 Go: Strict TLS 1.3 mTLS Server with SPIFFE Identity Verification & Timeouts

Service mesh chara jodi standalone Go microservice e direct mTLS implement korte hoy (jemon internal control plane ba payment HSM proxy), tahole TLS 1.3, client CA verification, peer identity check, ar Slowloris-resistant HTTP timeouts mandatory.

```go
package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"
)

const (
	listenAddr          = ":8443"
	serverCertPath      = "/etc/certs/payment-server.crt"
	serverKeyPath       = "/etc/certs/payment-server.key"
	clientCAPath        = "/etc/certs/internal-ca.crt"
	allowedClientSPIFFE = "spiffe://prod.cluster/ns/checkout/sa/order-service"
)

// verifyClientIdentity enforces SPIFFE URI matching during the TLS handshake.
func verifyClientIdentity(rawCerts [][]byte, verifiedChains [][]*x509.Certificate) error {
	if len(verifiedChains) == 0 || len(verifiedChains[0]) == 0 {
		return errors.New("missing verified client certificate chain")
	}

	leafCert := verifiedChains[0][0]
	for _, uri := range leafCert.URIs {
		if uri.String() == allowedClientSPIFFE {
			return nil
		}
	}
	return fmt.Errorf("unauthorized client identity: expected %s", allowedClientSPIFFE)
}

func buildMTLSConfig() (*tls.Config, error) {
	serverCert, err := tls.LoadX509KeyPair(serverCertPath, serverKeyPath)
	if err != nil {
		return nil, fmt.Errorf("load server keypair: %w", err)
	}

	caBytes, err := os.ReadFile(clientCAPath)
	if err != nil {
		return nil, fmt.Errorf("read client CA bundle: %w", err)
	}

	clientCAPool := x509.NewCertPool()
	if !clientCAPool.AppendCertsFromPEM(caBytes) {
		return nil, errors.New("failed to parse client CA PEM")
	}

	return &tls.Config{
		MinVersion:            tls.VersionTLS13, // Enforce TLS 1.3 only (no weak ciphers)
		Certificates:          []tls.Certificate{serverCert},
		ClientCAs:             clientCAPool,
		ClientAuth:            tls.RequireAndVerifyClientCert,
		VerifyPeerCertificate: verifyClientIdentity,
	}, nil
}

func main() {
	tlsCfg, err := buildMTLSConfig()
	if err != nil {
		log.Fatalf("mTLS configuration failed: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/charges", func(w http.ResponseWriter, r *http.Request) {
		// Limit request body to 64 KB to block L7 memory exhaustion floods
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"authorized"}`))
	})

	// Explicit timeouts defend against Slowloris and idle connection exhaustion
	srv := &http.Server{
		Addr:              listenAddr,
		Handler:           mux,
		TLSConfig:         tlsCfg,
		ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 14, // 16 KB max header size
	}

	log.Printf("Starting strict mTLS server on %s", listenAddr)
	if err := srv.ListenAndServeTLS("", ""); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server exited with error: %v", err)
	}
}
```

**Banglish Explanation:**
Ei Go server ta duita critical security guarantee dey: prothomto `tls.RequireAndVerifyClientCert` + `VerifyPeerCertificate` diye shudhu CA-signed valid cert noy, exact `allowedClientSPIFFE` identity o match kore (mane same CA er onno kono service certificate diyeo connect kora jabe na). Ditiyoto `ReadHeaderTimeout: 3s`, `MaxHeaderBytes: 16KB`, ar `http.MaxBytesReader` (64 KB) L7 Slowloris ar payload-bloat DDoS attack theke goroutine ar RAM bachay. Production e certificate zero-downtime rotate korte `GetCertificate` callback use korte hoy static `Certificates` slice er bodole.

## 5. System Designer's Trade-offs

Network security controls shob shomoy latency, operational complexity, ar cloud cost er shathe trade-off kore. Nicher table e key architectural choices compare kora holo:

| Security Mechanism | Primary Protection Scope | Latency Overhead | Operational Complexity | Best-Fit Environment |
|---|---|---|---|---|
| **VPC Subnets + Security Groups** | L3/L4 macro isolation & blast-radius control | ~0 ms (hypervisor/eBPF) | Low (declarative IaC) | Mandatory baseline for every cloud workload |
| **Network ACLs (Stateless)** | Emergency IP blocklist at subnet edge | ~0 ms | Medium (stateless return rules error-prone) | Rapid `/24` abuse blocking & compliance DMZ |
| **Managed Cloud WAF + Anycast CDN** | L3/L4 volumetric DDoS + L7 OWASP & bots | +5 to +25 ms (edge hop) | Medium (rule tuning, false-positive triage) | All public APIs, web apps, checkout flows |
| **Bastion Host (Jump Box)** | SSH/DB access into private subnets | +2 to +10 ms | High (OS patching, key rotation, audit gaps) | Legacy VMs where agent install is impossible |
| **Identity-Aware Proxy (IAP / SSM)** | Zero-trust admin & internal app access | +10 to +30 ms | Low-Medium (managed control plane + IdP) | Modern cloud teams, SOC 2 / PCI-DSS audits |
| **Service Mesh mTLS (Istio / Cilium)** | East-west encryption & workload identity | +0.5 to +2 ms per hop | High (CA lifecycle, sidecar RAM/CPU) | Multi-team microservices, regulated fintech/health |

### Bastion Host vs Identity-Aware Proxy (IAP)

- **When to use IAP:** Almost shob modern AWS/GCP/Kubernetes workload e. Zero public ports open, IdP/MFA-backed short-lived sessions, ar automatic session recording compliance audit 10x sohoj kore.
- **When NOT to use IAP:** Air-gapped on-premise bare-metal racks jekhane outbound HTTPS control-plane connectivity strictly prohibited, ba legacy network appliances jekhane proxy agent support nei.
- **Pros of IAP:** Eliminates port `22` brute-force, eliminates static SSH keys, provides instant offboarding via IdP revocation.
- **Cons of IAP:** Control plane dependency — jodi apnar IdP (Okta) ba cloud SSM control plane outage e jay, emergency break-glass access atke jete pare (tai isolated break-glass procedure dorkar).
- **Alternatives:** WireGuard-based mesh VPN (Tailscale / Headscale) with ACL tags, ba Teleport short-lived SSH certificates.

### Service Mesh mTLS vs Application-Level TLS vs Network-Only Isolation

- **When to use Service Mesh mTLS:** 15+ microservices, multi-tenant cluster, PCI-DSS / HIPAA compliance requirement ("all cardholder data encrypted in transit"), ba strict east-west zero trust dorkar hole.
- **When NOT to use Service Mesh mTLS:** Early-stage 3-service modular monolith. Sidecar proxies per pod 50–100 MB RAM ar 0.1–0.2 vCPU khoroch kore — choto team er jonno operational tax unnecessary.
- **Pros:** Language-agnostic (Go, Java, Python, Node shob automatic mTLS pay), automated 24h cert rotation, unified L7 authorization policies.
- **Cons:** Debugging TLS handshake failures ar asymmetric routing hard hoy; control plane misconfiguration pura cluster east-west traffic break korte pare.
- **Alternatives:** VPC Lattice / AWS Nitro Enclaves automatic encryption (WireGuard/IPsec transparent encryption at VPC/CNI layer via Cilium IPsec/WireGuard) — jeta encryption dey sidecar RAM overhead charai, jodio L7 SPIFFE identity granularly enforce korte mesh lage.

### Managed WAF + CDN vs Self-Hosted Reverse Proxy Filtering

- **When to use Managed Edge (Cloudflare / CloudFront + Shield):** Public-facing services jekhane 50+ Gbps volumetric flood ba botnet risk ache. Edge network capacity apnar single VPC pipe er cheye 1,000x beshi.
- **When NOT to use Managed Edge:** Internal-only B2B VPN APIs ba ultra-low-latency HFT trading links jekhane extra 15ms TLS termination hop unacceptable.
- **Pros:** Terabit-scale Anycast absorption, continuously updated threat feeds, zero server maintenance.
- **Cons:** Per-million-request + bandwidth pricing spike kore heavy attack ba viral event e (cost-protection caps check korun); false positive e legitimate API client block hote pare.
- **Alternatives:** Dedicated BGP scrubbing provider (Akamai Prolexic, Path.net) for bare-metal / colocation datacenters.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Real Production Pitfalls

#### 1. Direct-to-Origin DDoS Bypass (The Leaked Origin IP)
- **Symptom:** Apni Cloudflare ba CloudFront + WAF boshiyechen, tarporo DDoS attack e origin ALB 100% CPU hoye 503 dicche, kintu CDN dashboard e traffic normal dekhachhe.
- **Root Cause:** Origin load balancer public IP diye internet theke directly accessible chilo (`0.0.0.0/0` on port `443`). Attacker historical DNS record, SSL certificate transparency logs, ba outbound email headers (`SPF/MX`) theke origin IP ber kore CDN bypass kore direct attack korlo.
- **Fix:** Origin ALB Security Group lock down korun jate **shudhu CDN provider er official IP prefix list** (e.g., AWS CloudFront Managed Prefix List) allow thake, ebong secret custom header (`X-Origin-Verify`) ba Cloudflare Authenticated Origin Pulls (mTLS) enforce korun.

#### 2. NAT Gateway Port Exhaustion & Self-Inflicted DDoS
- **Symptom:** Traffic 5x barle private subnet er microservice gulo external payment API call korte giye intermittent `connection timeout` ar `SYN` drop dekhaiche, jodio CPU ar RAM 30% er niche.
- **Root Cause:** Single AWS NAT Gateway per destination IP/port max **55,000 concurrent connections** support kore (ephemeral port limit). HTTP keep-alive disabled thakle ba short-lived connection burst hole SNAT port table exhaust hoye `ErrorPortAllocation` spike kore.
- **Fix:** Outbound HTTP client e persistent connection pooling (`MaxIdleConnsPerHost`) enable korun, internal AWS API calls (S3, DynamoDB, KMS, SQS) er jonno **VPC Endpoints** use korun (NAT bypass), ar multi-AZ NAT Gateways + secondary Elastic IPs attach korun.

#### 3. Over-Aggressive WAF Blocking Legitimate Payloads (False Positive Outage)
- **Symptom:** Notun OWASP WAF rule deploy korar 10 minute por enterprise B2B webhook ar rich-text blog save endpoint `403 Forbidden` return korche, customer support ticket flood hocche.
- **Root Cause:** Generic SQLi/XSS regex rules normal English text (jemon `"SELECT your plan from the list"` ba GraphQL/JSON nested quotes) ke attack hishebe flag kore straight `BLOCK` kore diyeche.
- **Fix:** Shob notun WAF rule minimum **48–72 hours `COUNT` mode** e run korun, WAF logs (Athena/BigQuery/SIEM) query kore false-positive URIs ar headers identify korun, narrow scope-down exclusions add korun, tarpor gradually `BLOCK` e promote korun.

#### 4. mTLS Certificate Expiration Outage (The 3 AM Cluster Meltdown)
- **Symptom:** Kono code deploy hoy ni, kintu exact midnight UTC te shob microservice-to-microservice gRPC call `x509: certificate has expired` diye fail korte shuru korlo ar pura system down.
- **Root Cause:** Internal Root CA ba intermediate signing cert 1-year validity te manually generate kora hoyechilo, ar cert-manager / Istio rotation monitor ba alert configure kora chilo na.
- **Fix:** Workload certs er jonno automated short-lived rotation (12–24h TTL) enforce korun, Root/Intermediate CA expiry er jonno Prometheus metric alert set korun (`x509_cert_not_after - time() < 30 days` warning, `< 7 days` critical), ar zero-downtime dual-CA trust bundle rotation practice korun.

#### 5. Stateless NACL Ephemeral Port Lockout
- **Symptom:** Engineer ekta suspicious IP block korte NACL edit korar sathe sathe pura subnet er outbound HTTPS calls ar incoming API responses completely hang hoye gelo.
- **Root Cause:** NACL stateless. Outbound rule e `DENY` rule number lower priority te boshiye ba ephemeral return ports (`1024–65535`) allow korte bhule jawar karone TCP return packets silently drop hoyeche.
- **Fix:** Routine service-to-service access er jonno **stateful Security Groups** use korun; NACL shudhu coarse subnet-level emergency blocks er jonno rakhun, ar change korar age rule number ordering + ephemeral return ports double-check korun.

### 1-Minute Cheat Sheet

- **Defense-in-Depth Stack:** Anycast Scrubbing (L3/L4) -> WAF & Bot Filter (L7) -> Public ALB Only -> Private App Subnets -> Isolated Data Subnets -> mTLS East-West.
- **Zero Public App/DB IPs:** Public subnet e shudhu Load Balancer ar NAT Gateway thakbe; database subnet e kono internet route (`0.0.0.0/0`) thakbe na.
- **SG vs NACL:** Security Groups are **stateful**, allow-only, and support **SG-to-SG chaining**; NACLs are **stateless**, numbered, and support explicit **Deny** (don't forget return ephemeral ports `1024–65535`).
- **Lock Down Egress:** Outbound `0.0.0.0/0` open rakhben na — compromised pod er reverse shell ar data exfiltration atkate strict egress + VPC Endpoints use korun.
- **Never Expose Origin IP:** Origin ALB e shudhu CDN managed prefix list + mTLS/secret header allow korun jate attacker CDN bypass korte na pare.
- **DDoS Mitigation by Layer:** Volumetric (Gbps) -> Anycast CDN/Scrubbing; Protocol/SYN (Mpps) -> SYN Cookies & SYN Proxy; Application (RPS) -> WAF Rate Rules, Caching, HTTP/2 `RST_STREAM` limits, & Load Shedding.
- **WAF Rollout Rule:** Always deploy new WAF rules in `COUNT` mode for 48–72 hours first, tune false positives, then switch to `BLOCK`.
- **Kill Static Bastions:** Replace public port `22` SSH jump boxes with **Identity-Aware Proxies** (SSM Session Manager, IAP, Teleport) backed by SSO + MFA + short-lived certs + session recording.
- **Zero-Trust East-West:** Network location is not identity — enforce **STRICT mTLS** with automated short-lived SPIFFE certificates (24h TTL) via Service Mesh (Envoy/Istio) or strict TLS 1.3 verification.
- **Monitor Certs & SNAT Ports:** Alert on CA expiry (`< 30d`), WAF block spikes, NAT Gateway `ErrorPortAllocation`, and TCP `SYN` backlog drops before users notice.
