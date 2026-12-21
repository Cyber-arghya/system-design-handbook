---
title: "TLS & HTTPS"
description: "How TLS 1.3 secures HTTP with hybrid crypto, PKI certificates, SNI, session resumption, mTLS, termination architectures, and ACME automation."
---

# TLS & HTTPS

> Plain HTTP internet e postcard er moto — rastay je keu porte ar bodle dite pare. Ei module e apni shikhben TLS kivabe TCP er upor encryption, integrity, ar identity verification boshiye HTTPS banay, ar production e latency na bariye kivabe TLS scale ar automate korte hoy.

**Prerequisites:** [OSI & TCP/IP Models](/track-02-networking/01-osi-and-tcp-ip-models) · [TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic) · [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta cafe er free Wi-Fi use kore apnar banking app e login korchen, ar app ta plain HTTP use korche. Apnar phone theke server porjonto packet gulo jabe Wi-Fi router, ISP gateway, ar 10–15 ta intermediate network hop par hoye. Plain HTTP te ei puro rasta ta unencrypted:

- **Eavesdropping (Confidentiality broken):** Cafe router er malik ba same Wi-Fi te thaka keu `tcpdump` chaliye apnar password, session cookie, ar API token plaintext e dekhe felte parbe.
- **Tampering (Integrity broken):** Ekta malicious ISP ba proxy response er moddhe crypto-miner JavaScript inject kore dite pare, ba apnar `amount=500` request ke modify kore `amount=50000` baniye dite pare — browser kichui bujhbe na.
- **Impersonation (Authentication broken):** DNS spoofing ba BGP hijacking kore keu nijeke `api.bank.com` dabi korte pare. Apni bhabben bank er sathe kotha bolchen, ashole attacker er server e credential pathacchen.

**HTTPS** mane kono alada application protocol na — eta simply **HTTP running inside a TLS (Transport Layer Security) tunnel**. TLS ei tinti problem eksathe solve kore:

1. **Confidentiality:** Strong symmetric encryption diye payload hide kore, jate network e keu packet capture korleo random noise chara kichu na dekhe.
2. **Integrity:** Protiti encrypted record er sathe ekta cryptographic authentication tag thake (AEAD). Ekta single bit flip korleo receiver connection drop kore dey.
3. **Authentication:** X.509 digital certificate ar Public Key Infrastructure (PKI) diye prove kore je apni ashol `api.bank.com` er sathei kotha bolchen (ar mTLS e server o verify kore client ke).

Ekta simple analogy bhabun: plain HTTP holo khola postcard. TLS holo ekta **tamper-proof armored briefcase**: prothome server tar government-issued passport (CA-signed certificate) dekhay jate apni confirm hon she ashol lok; tarpor apnara duijon mile shei moment er jonno ekta brand-new secret lock combination (ephemeral session key) toiri koren; erpor shob chithi shei briefcase e lock kore pathano hoy. Briefcase er seal bhanga thakle sathe sathe dhora pore.

Real-world production system e TLS shudhu security feature na — eta directly **latency, CPU cost, ar availability** ke impact kore. Dhaka theke US-East server e round-trip time (RTT) jodi 220ms hoy, tahole ekta old TLS 1.2 handshake TCP er upor aro 2 RTT (440ms) jog kore dey! Ar ekta expired TLS certificate puro production API ke ek second e 100% down kore dite pare — history te Microsoft Teams, Spotify, ar LinkedIn er moto giant company o certificate expiry te major outage kheyeche. Tai protiti backend ar system engineer er TLS er internals, termination architecture, ar automated renewal jana mandatory.

## 2. Architecture & Visual Diagram

Nicher diagram ta dekhay ekta modern production HTTPS request kivabe user browser theke Edge CDN, Load Balancer, ar Kubernetes Service Mesh par hoye application container porjonto jay — ar kon layer e kon dhoroner TLS active thake.

```mermaid
flowchart LR
  CLIENT["Browser / Mobile Client"] -->|"HTTPS (TLS 1.3 + SNI)"| EDGE["CDN Edge PoP"]
  EDGE -->|"TLS 1.3 (Pooled Origin Conn)"| LB["L7 Load Balancer"]
  LB -->|"TLS Bridging (Re-encrypted)"| INGRESS["Ingress Gateway (Envoy)"]
  INGRESS -->|"mTLS (Short-Lived SVID)"| SIDECAR["Service A Sidecar (Envoy)"]
  SIDECAR -->|"Plaintext HTTP (127.0.0.1)"| APP_A["Service A App"]
  SIDECAR -->|"mTLS (Zero-Trust East-West)"| SIDECAR_B["Service B Sidecar (Envoy)"]
  SIDECAR_B -->|"Plaintext HTTP (127.0.0.1)"| APP_B["Service B App"]
  ACME["ACME CA (Let's Encrypt)"] -. "Auto-renew public certs" .-> EDGE
  SPIRE["Internal CA (SPIRE / istiod)"] -. "Rotate 24h mTLS certs" .-> SIDECAR
  SPIRE -. "Rotate 24h mTLS certs" .-> SIDECAR_B
```

**Diagram walkthrough:**

- **Client to CDN Edge PoP:** User er kachakachi PoP (say 15–25ms dure) e prothom TLS 1.3 handshake complete hoy. Client `ClientHello` te **SNI** (Server Name Indication) pathay jate Edge bujhte pare kon domain er certificate serve korte hobe ([CDNs & Edge Computing](/track-02-networking/08-cdn-and-edge)).
- **CDN Edge to L7 Load Balancer:** Edge PoP already warm, long-lived TLS 1.3 connection pool maintain kore origin L7 Load Balancer er sathe. Fole user ke origin er sathe abar handshake RTT pay korte hoy na.
- **L7 Load Balancer to Ingress (TLS Bridging):** Load Balancer external TLS terminate kore WAF check ar path-based routing chalay, tarpor fresh TLS connection e internal Ingress e pathay ([Load Balancing](/track-02-networking/06-load-balancing)).
- **East-West Service Mesh (mTLS):** Cluster er bhitore Service A ar Service B er sidecar proxy gulo **mutual TLS (mTLS)** diye duijon duijonke authenticate kore ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)). Application code kono TLS logic na likhei `127.0.0.1` localhost e plain HTTP kotha bole.
- **Automated Certificate Control Planes:** Public-facing edge certificate gulo **ACME (Let's Encrypt)** diye auto-renew hoy, ar internal workload mTLS certificate gulo ekta internal CA (jemon `istiod` ba SPIRE) protiti 1–24 ghontay rotate kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Symmetric vs Asymmetric Cryptography (Hybrid Crypto)

TLS er bhitore ekta fundamental proshno ache: amra keno shob data asymmetric encryption (RSA ba ECC) diye encrypt kori na? Uttor ta holo **CPU performance**.

- **Asymmetric cryptography (Public-Key):** Dui ta mathematically linked key thake — ekta public key (shobai jante pare), ekta private key (shudhu owner er kache thake). RSA-2048 signing ba ECDHE key agreement korte ~0.1ms theke 2ms CPU time lage. 1 GB video stream asymmetric crypto diye encrypt korte gele server er CPU choke hoye jabe — eta symmetric crypto er cheye roughly **100x theke 1,000x slow**.
- **Symmetric cryptography (Shared Secret):** Ekta single secret key diye encryption ar decryption duitai hoy. Modern CPU te hardware acceleration (`AES-NI` on x86, ARMv8 crypto extensions) thakay **AES-128-GCM** ba **AES-256-GCM** ekta single CPU core e **3–5 GB/sec** speed e data encrypt korte pare. Hardware AES na thakle (purono mobile phone e) **ChaCha20-Poly1305** software ei blazing fast chole.

Tai TLS **Hybrid Cryptography** use kore:

1. **Handshake phase (Asymmetric):** Server tar identity prove korte asymmetric digital signature (ECDSA P-256 ba RSA-PSS) use kore, ar client-server mile **ECDHE (Elliptic Curve Diffie-Hellman Ephemeral)** — usually curve `X25519` — diye ekta shared session secret negotiate kore.
2. **Data transfer phase (Symmetric AEAD):** Shared secret theke **HKDF (HMAC-based Key Derivation Function)** diye symmetric session keys derive kora hoy. Erpor shob HTTP header ar body **AEAD (Authenticated Encryption with Associated Data)** cipher diye encrypt hoy, ja eksathe confidentiality ar tamper-proof integrity dey.

**Perfect Forward Secrecy (PFS):** Ephemeral Diffie-Hellman (ECDHE) er beauty holo protiti connection er jonno brand-new temporary key pair memory te toiri hoy ar handshake sheshe delete hoye jay. Jodi 2 bochor por kono attacker apnar server er long-term TLS private key churi kore, tobuo she purono recorded network traffic decrypt korte parbe na. Key storage ar KMS lifecycle niye details ache [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) module e.

### 3.2 TLS 1.2 vs TLS 1.3 Handshake

TCP 3-way handshake complete howar por ([TCP, UDP & QUIC](/track-02-networking/02-tcp-udp-quic)), TLS handshake shuru hoy. **TLS 1.2** (2008) e full handshake korte **2 RTT** lage; **TLS 1.3** (RFC 8446, 2018) eta komiye **1 RTT** e namiye eneche — ar returning client er jonno **0-RTT** support kore.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server

  Note over C,S: TLS 1.2 Full Handshake (2 RTT after TCP)
  C->>S: ClientHello (TLS 1.2, ciphers, SNI, ALPN)
  S->>C: ServerHello, Certificate, ServerKeyExchange, ServerHelloDone
  C->>S: ClientKeyExchange, ChangeCipherSpec, Finished
  S->>C: ChangeCipherSpec, Finished
  C->>S: Encrypted HTTP Request (starts after 2 TLS RTTs)

  Note over C,S: TLS 1.3 Full Handshake (1 RTT after TCP)
  C->>S: ClientHello (TLS 1.3, X25519 key_share, SNI, ALPN)
  S->>C: ServerHello (key_share), Encrypted Certificate, CertVerify, Finished
  C->>S: Finished + Encrypted HTTP Request (starts after 1 TLS RTT)
  S->>C: Encrypted HTTP Response
```

**TLS 1.3 1-RTT Handshake step-by-step:**

1. **Flight 1 (Client -> Server):** Client `ClientHello` pathay. Ekhane TLS 1.2 er cheye boro difference holo: client server er reply er jonno wait na korei **prothom packet ei** tar preferred key exchange group (`X25519` ba `P-256`) er public key share (`key_share` extension) pathiye dey. Sathe thake **SNI** (target domain) ar **ALPN** (`h2`, `http/1.1` negotiate korar jonno, jate extra round trip na lage — [HTTP/1.1, HTTP/2 & HTTP/3](/track-02-networking/04-http-evolution)).
2. **Flight 2 (Server -> Client):** Server cipher suite ar key group select kore `ServerHello` te nijer ephemeral `key_share` pathay. Ei muhurtei **server already shared secret calculate kore feleche!** Tai server er baki message gulo — `EncryptedExtensions`, server `Certificate` chain, `CertificateVerify` (server er private key diye transcript signature), ar `Finished` (MAC over entire handshake) — **shob encrypted obosthay** same flight e chole ashe. (TLS 1.2 e server certificate plaintext e jeto, fole network observer user kon exact domain visit korche sheta certificate dekhei bujhe felto.)
3. **Flight 3 (Client -> Server):** Client server er certificate chain verify kore, `CertificateVerify` signature check kore, shared secret derive kore, ar `Finished` message er **sathe eksathe prothom encrypted HTTP request** pathiye dey.

**Latency math in practice:** Dhorun user ar server er moddhe 1 RTT = 100ms.
- **TCP + TLS 1.2 + HTTP:** `100ms (TCP) + 200ms (TLS 1.2) + 100ms (HTTP)` = **400ms** Time to First Byte (TTFB).
- **TCP + TLS 1.3 + HTTP:** `100ms (TCP) + 100ms (TLS 1.3) + 100ms (HTTP)` = **300ms** TTFB (25% faster cold start).
- **QUIC (HTTP/3 + integrated TLS 1.3):** Transport ar crypto handshake merge hoye **1 RTT** total -> **200ms** TTFB!

**TLS 1.3 security cleanup:** TLS 1.2 te 30+ legacy cipher suite chilo, jar onek gulo vulnerable chilo (CBC padding oracles like POODLE/BEAST, RC4 bias, static RSA without PFS, SHA-1, TLS compression CRIME attack). TLS 1.3 shob legacy baggage fele diye matro **5 ta AEAD cipher suite** rekheche — shobcheye common tinti holo `TLS_AES_128_GCM_SHA256`, `TLS_AES_256_GCM_SHA384`, ar `TLS_CHACHA20_POLY1305_SHA256`. Static RSA key exchange permanently banned, so **PFS is mandatory in TLS 1.3**.

### 3.3 Certificates, Trust Chains & PKI

Server jodi bole "ami `api.example.com`" ar nijer ekta public key dey, client kivabe bishwash korbe je eta kono attacker er fake key na? Ei trust problem solve kore **PKI (Public Key Infrastructure)** ar **X.509 digital certificates**.

Ekta X.509 certificate holo ekta signed JSON/ASN.1 document er moto, jar moddhe thake:
- **Subject Alternative Names (SANs):** Exact domain list (`api.example.com`, `*.example.com`). Modern browsers legacy `CN` (Common Name) ignore kore — strictly SAN check kore.
- **Subject Public Key:** Server er ECDSA ba RSA public key.
- **Issuer:** Kon Certificate Authority (CA) eta sign koreche.
- **Validity Window:** `NotBefore` ar `NotAfter` UTC timestamps.
- **Digital Signature:** Issuer CA tar private key diye uporer shob field er hash sign koreche.

```mermaid
flowchart TD
  ROOT["Root CA (Offline HSM - Preinstalled in OS Trust Store)"] -->|"Signs Intermediate cert"| INTER["Intermediate CA (Online Issuing CA)"]
  INTER -->|"Signs Leaf cert"| LEAF["Leaf Certificate (api.example.com)"]
  CLIENT["Browser / Client"] -. "Trusts Root natively" .-> ROOT
  LEAF -. "Server sends Leaf + Intermediate" .-> CLIENT
```

**Keno Root CA direct leaf certificate sign kore na?** Root CA er private key offline air-gapped Hardware Security Module (HSM) e lock kora thake. Jodi kono Intermediate CA compromise hoy, Root CA shudhu shei Intermediate ke revoke korlei chole — world er koti koti OS ar browser er trust store update korte hoy na.

**Client-side 4-step certificate verification:**
1. **Chain building & signature check:** Leaf cert ke Intermediate CA er public key diye verify kore, Intermediate ke OS/browser er built-in **Root Trust Store** (Mozilla NSS, Apple Keychain, Linux `ca-certificates`) er Root CA diye verify kore.
2. **Hostname match:** Requested domain (`api.example.com`) leaf certificate er SAN list e match kore kina check kore.
3. **Validity window:** Current system clock `NotBefore <= now <= NotAfter` kina check kore. (Note: client er local clock bhul thakleo valid cert fail hoy!)
4. **Revocation & Certificate Transparency:** Certificate ta expire howar age revoke hoyeche kina check kore.

**Revocation trade-off — CRL vs OCSP vs OCSP Stapling:**
- **CRL (Certificate Revocation List):** CA ekta big list publish kore shob revoked cert serial number er. Scale e file size megabytes hoye jay.
- **OCSP (Online Certificate Status Protocol):** Client handshake er shomoy CA er OCSP responder ke HTTP call kore jiggesh kore "ei cert ta ekhono valid?" Problem: etate extra 50–150ms latency jog hoy, CA er OCSP server down hole soft-fail korte hoy, ar CA dekhe fele user kon website visit korche (privacy leak).
- **OCSP Stapling (Best practice):** Server nijei protiti koyek ghonta por por CA theke signed OCSP response fetch kore cache kore rakhe, ar TLS handshake er moddhei certificate er sathe "staple" kore client ke pathay. Client CA er public key diye OCSP signature verify kore — **zero extra RTT, zero privacy leak**.
- **Certificate Transparency (CT) & DNS CAA:** Modern browser (Chrome, Safari) require kore je protiti public cert public append-only **CT log** e record thakbe (Signed Certificate Timestamp — SCT). Fole kono rogue CA chupichupi apnar domain er cert issue korle apni CT monitor e sathe sathe alert paben. Sathe apni DNS e **CAA record** (`0 issue "letsencrypt.org"`) boshiye bole dite paren shudhu kon CA apnar domain er cert issue korar permission rakhe ([DNS Deep Dive](/track-02-networking/03-dns-deep-dive)).

### 3.4 SNI (Server Name Indication)

IPv4 address scarce, tai cloud load balancer ba CDN er ekta single IP address er pichone **1,000+ different domain** (`shop-a.com`, `api.shop-b.io`, `pay.shop-c.org`) host kora thake. HTTP/1.1 e eta virtual hosting diye chole `Host` header dekhe.

Kintu HTTPS e ekta chicken-and-egg problem dekha dey:
- Server kon TLS certificate pathabe sheta jante hole domain name jante hobe.
- Kintu HTTP `Host` header ta encrypted thake — TLS handshake complete na howa porjonto server `Host` header porte pare na!

Ei problem solve kore **SNI (Server Name Indication, RFC 6066)**. Client TLS handshake er ekdom prothom `ClientHello` message e plaintext extension hisebe target hostname (`api.shop-b.io`) pathiye dey. Server SNI pore exact matching certificate select kore `ServerHello` te pathay.

**SNI Privacy & Encrypted Client Hello (ECH):** TLS 1.3 server certificate encrypt korleo SNI extension plaintext e thakay ISP ba firewall observer dekhte pay apni `secret-journal.org` e connect korchen. Modern solution holo **ECH (Encrypted Client Hello)**: domain tar DNS `HTTPS` record e ekta public key publish kore; client shei key diye ashol `ClientHello` (including real SNI) encrypt kore ekta outer dummy SNI (jemon `cloudflare-ech.com`) er bhitore wrap kore pathay.

### 3.5 Session Resumption & 0-RTT Early Data

Ekta busy API gateway te jodi protiti short-lived mobile connection er jonno full TLS handshake chole, tahole duita problem hoy: protiti connection e extra 1–2 RTT latency, ar server e asymmetric ECDHE/ECDSA CPU overhead. **Session Resumption** purono negotiated secret reuse kore ei cost komay.

**TLS 1.2 Resumption Mechanisms:**
- **Session IDs (Stateful):** Server session state memory te rakhe ar client ke ekta 32-byte ID dey. Problem: multi-node load balancer fleet e client onno server e land korle cache miss hoy — synchronize korte Redis lagate hoy.
- **Session Tickets (RFC 5077, Stateless):** Server session state ke nijer secret **STEK (Session Ticket Encryption Key)** diye encrypt kore client ke ticket hisebe diye dey. Client next connection e ticket ferot pathay, je kono LB node shared STEK diye decrypt kore session resume kore. **Critical warning:** STEK jodi rotate na kora hoy, tahole attacker STEK churi kore purono shob resumed session decrypt korte parbe — PFS broken!

**TLS 1.3 PSK & 0-RTT Early Data:**
TLS 1.3 Session ID ar Session Ticket ke unify kore **PSK (Pre-Shared Key)** mechanism baniyeche. Full handshake sheshe server `NewSessionTicket` message pathay. Next connection e client PSK offer kore:
- **1-RTT Resumption (PSK + ECDHE):** Certificate verification ar signature skip hoy, kintu fresh ephemeral ECDHE key exchange kore PFS maintain kore.
- **0-RTT Early Data:** Client `ClientHello` er **sathe eksathe prothom packet ei** encrypted HTTP request pathiye dey (derived from PSK). Latency = 0 TLS RTT!

**The 0-RTT Replay Attack Caveat:** 0-RTT packet e server er fresh randomness (nonce) thake na. Ekta network attacker shei prothom TCP/QUIC packet capture kore 5 bar replay korle server 5 bar-i sheta valid decrypted request hisebe process korbe! Tai RFC 8446 strict rule bole:
- **0-RTT shudhu strictly safe ar idempotent request** (`GET /catalog`, `HEAD`) er jonno allow korun ([Idempotency, Timeouts & Retries in APIs](/track-03-api-design/05-idempotency-timeouts-retries)).
- Reverse proxy / CDN 0-RTT request e `Early-Data: 1` HTTP header add kore. Backend jodi non-idempotent endpoint (`POST /transfers`) e `Early-Data: 1` dekhe, sheta **HTTP `425 Too Early`** return kore client ke 1-RTT handshake complete kore retry korte bolbe.

### 3.6 Mutual TLS (mTLS)

Standard web HTTPS holo **one-way TLS**: browser verify kore server ashol kina, kintu server TLS layer e jaane na client ke (client authenticate hoy application layer e cookie, OAuth token, ba API key diye).

**Mutual TLS (mTLS)** e handshake er moddhei **ubhoy pokkho** nijeder X.509 certificate present kore:
1. Server `ServerHello` ar `Certificate` er sathe `CertificateRequest` message pathay, jekhane kon internal CA er signed client cert accept korbe sheta list thake.
2. Client tar nijer client certificate pathay ar client private key diye handshake transcript sign kore `CertificateVerify` pathay.
3. Server client cert er chain, expiry, ar identity (usually SAN URI, jemon `spiffe://prod.cluster/ns/payments/sa/checkout`) verify kore.

**mTLS kothay use hoy?**
- **Zero-Trust Microservices:** VPC perimeter er bhitore ekta compromised pod jeno onno service ke spoof korte na pare — Istio, Linkerd, ba Envoy sidecar automatic mTLS enforce kore.
- **Fintech & Open Banking B2B APIs:** Payment rail ar bank-to-bank API te stolen bearer token prevent korte **certificate-bound access tokens** (RFC 8705) use hoy — token thakleo client private key chara API call rejected.
- **IoT & Device Identity:** Factory-provisioned device certificate diye millions of sensor authenticate kora.

Production e long-lived static mTLS certificate manage kora nightmare (revocation khub hard). Modern architecture **SPIFFE / SPIRE** ba **Kubernetes cert-manager / Istio CA** use kore **short-lived certificates (1 hour to 24 hours TTL)** issue kore ar memory te automatically rotate kore.

### 3.7 TLS Termination Points: Edge, Load Balancer & Sidecar

System designer hisebe apnake decide korte hobe TLS tunnel ta **kothay shesh (terminate)** hobe:

1. **CDN Edge Termination:** Global user base er jonno shobcheye bhalo latency. User Dhaka theke 20ms durer Edge PoP e TLS handshake complete kore, US origin e 220ms RTT pay korte hoy na.
2. **L7 Load Balancer Termination (Offloading):** AWS ALB, Nginx, ba Envoy public TLS terminate kore, HTTP header inspect kore (WAF, rate limit, path routing), ar private VPC te backend server e plain HTTP pathay. App server er CPU bache ar cert ek jaygay manage hoy — kintu VPC compromise hole east-west traffic plaintext.
3. **TLS Bridging (Re-encryption):** L7 LB client TLS terminate kore, inspect kore, tarpor backend er sathe abar notun TLS/mTLS connection open kore. PCI-DSS, HIPAA, ar modern zero-trust environment e eta standard.
4. **L4 TLS Passthrough:** L4 Load Balancer (NLB, HAProxy TCP mode) traffic decrypt kore na — shudhu TCP packet ba SNI dekhe raw encrypted stream backend e forward kore. Backend er kachei private key thake (highest confidentiality), kintu LB kono HTTP header route, cache, ba WAF check korte pare na. Client real IP jante **PROXY Protocol** enable korte hoy.
5. **Sidecar Termination (Service Mesh):** Protiti pod er pashe Envoy proxy container thake ja transparent mTLS handle kore. Application developer ke certificate rotation ba TLS library configuration niye matha ghamate hoy na.

### 3.8 Automatic Certificate Management (ACME & Let's Encrypt)

Ager dine TLS certificate kena ar renew kora chilo manual ticket-driven kaaj: CSR generate koro, CA ke taka dao, domain email verify koro, PEM file SCP kore server e tulo, Nginx reload koro — bochore ekbar. Result? Certificate expire hoye production down howa chilo tech industry er shobcheye common avoidable incident.

**ACME (Automatic Certificate Management Environment, RFC 8555)** protocol — popularized by **Let's Encrypt** (free, automated, open CA) — ei puro workflow ke API-driven software loop baniye diyeche:
- Let's Encrypt **90-day short-lived certificates** issue kore (ar CA/Browser Forum ballot onujayi public certificate maximum validity 2029 er moddhe **47 days** e neme ashche — manual renewal practically impossible hoye jabe).
- ACME client (Certbot, Caddy, Kubernetes `cert-manager`) cert expiry er 30 din age automatic renewal run kore.

**Three ACME Domain Control Validation (DCV) Challenges:**

| Challenge | Kivabe Domain Ownership Prove Kore | Wildcard (`*.example.com`)? | Kokhon Use Korben |
|---|---|---|---|
| `HTTP-01` | ACME CA `http://<domain>/.well-known/acme-challenge/<token>` port 80 e GET kore | Na | Public single/multi-domain web server jekhane port 80 open |
| `DNS-01` | Client DNS API diye `_acme-challenge.<domain>` TXT record create kore | Hya (Mandatory for wildcards) | Wildcard certs, internal/private VPC servers, multi-region fleet |
| `TLS-ALPN-01` | Port 443 e special TLS handshake (`acme-tls/1` ALPN + self-signed token cert) | Na | Port 80 corporate firewall e block kintu port 443 open thakle |

Cloud-native setup e apni jodi AWS ALB ba CloudFront use koren, **AWS Certificate Manager (ACM)** DNS-01 validation diye zero-touch auto-renewal dey. Kubernetes e **cert-manager** standard — declarative YAML e certificate declare korlei background controller renew kore Kubernetes Secret update kore dey.

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production Nginx TLS 1.3 Configuration (OCSP Stapling, HSTS & Modern Ciphers)

Nicher Nginx config ta ekta production-hardened reverse proxy ([Proxies & API Gateways](/track-02-networking/07-proxies-and-api-gateways)) dekhaiche jekhane TLS 1.2 (strict AEAD only) ar TLS 1.3 enabled, OCSP stapling configured, HSTS enforce kora, ar 0-RTT early data safe handling dewa ache.

```nginx
# /etc/nginx/conf.d/api-https.conf
# Production TLS reverse proxy with HTTP/2, TLS 1.3, OCSP stapling, and HSTS.

# Redirect all plaintext port 80 traffic to HTTPS (except ACME HTTP-01 challenges)
server {
    listen 80;
    listen [::]:80;
    server_name api.example.com;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name api.example.com;

    # Always serve fullchain (leaf + intermediate CA), never just the leaf cert
    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

    # Allow only TLS 1.2 (for legacy clients) and TLS 1.3; disable TLS 1.0/1.1
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;

    # Session resumption: shared cache across worker processes; disable stateless
    # tickets unless STEK rotation is automated across all LB nodes
    ssl_session_cache   shared:TLS_CACHE:20m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    # OCSP Stapling: Nginx fetches and caches CA revocation status
    ssl_stapling on;
    ssl_stapling_verify on;
    ssl_trusted_certificate /etc/letsencrypt/live/api.example.com/chain.pem;
    resolver 1.1.1.1 8.8.8.8 valid=300s;
    resolver_timeout 5s;

    # Enforce HTTPS for 1 year in browsers to prevent SSL stripping attacks
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # Keep 0-RTT disabled by default; if enabled, always pass Early-Data header
    ssl_early_data off;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 3s;
        proxy_read_timeout 15s;
    }
}
```

Ekhane tinti critical production detail kheyal korun: prothomoto, `fullchain.pem` use kora hoyeche jate intermediate certificate missing na hoy; ditiyoto, `ssl_session_tickets off` kora hoyeche karon multi-node Nginx cluster e automatic STEK rotation chara stateless ticket PFS bhenge dey (tar bodole `shared:TLS_CACHE:20m` worker process gulor moddhe stateful cache share kore); tritiyoto, `Strict-Transport-Security` (HSTS) browser ke bole next 1 year ei domain e kokhono plain HTTP request na pathate, ja SSL stripping attack bondho kore ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)).

### 4.2 Go mTLS Server & Client (Strict TLS 1.3 + Identity Verification)

Service-to-service zero-trust communication e Go er standard `crypto/tls` package diye kivabe strict TLS 1.3 mutual TLS server ar client build korte hoy ta niche dekhano holo.

```go
// mtls_service.go — Production-grade Go mTLS server and client enforcing TLS 1.3.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"
)

const (
	serverAddr         = ":8443"
	caCertPath         = "/etc/certs/internal-ca.pem"
	serverCertPath     = "/etc/certs/payments-server.pem"
	serverKeyPath      = "/etc/certs/payments-server-key.pem"
	allowedClientSAN   = "checkout.internal.prod"
	serverReadTimeout  = 5 * time.Second
	serverWriteTimeout = 10 * time.Second
	serverIdleTimeout  = 60 * time.Second
)

func loadCertPool(pemPath string) (*x509.CertPool, error) {
	caBytes, err := os.ReadFile(pemPath)
	if err != nil {
		return nil, fmt.Errorf("read CA bundle %s: %w", pemPath, err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caBytes) {
		return nil, fmt.Errorf("parse CA PEM from %s failed", pemPath)
	}
	return pool, nil
}

func buildMTLSServer(caPool *x509.CertPool, serverCert tls.Certificate) *http.Server {
	tlsCfg := &tls.Config{
		MinVersion:   tls.VersionTLS13, // Enforces AEAD + Perfect Forward Secrecy
		Certificates: []tls.Certificate{serverCert},
		ClientCAs:    caPool,
		ClientAuth:   tls.RequireAndVerifyClientCert, // Mandatory mTLS check
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/v1/charge", func(w http.ResponseWriter, r *http.Request) {
		// Verify caller workload identity from verified client cert SAN
		if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
			http.Error(w, "missing verified client certificate", http.StatusUnauthorized)
			return
		}
		clientCert := r.TLS.VerifiedChains[0][0]
		if err := clientCert.VerifyHostname(allowedClientSAN); err != nil {
			http.Error(w, "caller identity not authorized", http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"authorized_via_mtls"}`))
	})

	return &http.Server{
		Addr:              serverAddr,
		Handler:           mux,
		TLSConfig:         tlsCfg,
		ReadHeaderTimeout: serverReadTimeout,
		WriteTimeout:      serverWriteTimeout,
		IdleTimeout:       serverIdleTimeout,
	}
}

func buildMTLSClient(caPool *x509.CertPool, clientCert tls.Certificate) *http.Client {
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{
			MinVersion:   tls.VersionTLS13,
			RootCAs:      caPool,                     // Trust only our internal CA
			Certificates: []tls.Certificate{clientCert},
			ServerName:   "payments.internal.prod",   // Explicit SNI + SAN verification
		},
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 20,
		IdleConnTimeout:     90 * time.Second,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   5 * time.Second,
	}
}

func main() {
	caPool, err := loadCertPool(caCertPath)
	if err != nil {
		log.Fatalf("CA init failed: %v", err)
	}
	serverCert, err := tls.LoadX509KeyPair(serverCertPath, serverKeyPath)
	if err != nil {
		log.Fatalf("server keypair load failed: %v", err)
	}

	srv := buildMTLSServer(caPool, serverCert)
	log.Printf("mTLS server listening on %s (TLS 1.3 enforced)", serverAddr)
	// Certs already attached in TLSConfig, so pass empty file paths here
	if err := srv.ListenAndServeTLS("", ""); err != nil {
		log.Fatalf("server stopped: %v", err)
	}
}
```

Ei Go implementation e ekta subtle security lesson ache: `tls.RequireAndVerifyClientCert` shudhu etuku ensure kore je client cert ta apnar internal CA sign koreche (**Authentication**). Kintu kon specific microservice `/v1/charge` call korte parbe (**Authorization**) sheta check korte handler e `clientCert.VerifyHostname(allowedClientSAN)` check kora hoyeche. Ar client side e `MaxIdleConnsPerHost: 20` diye connection reuse kora hoyeche jate protiti internal RPC te notun mTLS handshake na hoy.

### 4.3 Automated Wildcard Certificates via ACME DNS-01 (Kubernetes `cert-manager`)

Kubernetes cluster e zero-touch Let's Encrypt certificate automation er jonno `cert-manager` industry standard. Nicher YAML manifest ta `DNS-01` challenge (Route 53) use kore ekta ECDSA wildcard certificate issue korbe ar expiry er 30 din (720 hours) age automatically renew korbe.

```yaml
# cluster-issuer-and-cert.yaml — Automated Let's Encrypt ACME via DNS-01
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod-dns01
spec:
  acme:
    email: sre-alerts@example.com
    server: https://acme-v02.api.letsencrypt.org/directory
    privateKeySecretRef:
      name: letsencrypt-prod-account-key
    solvers:
      - dns01:
          route53:
            region: us-east-1
            # Uses IRSA (IAM Roles for Service Accounts) — no static AWS keys
            hostedZoneID: Z0123456789ABCDEF
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: api-wildcard-tls
  namespace: ingress-nginx
spec:
  secretName: api-wildcard-tls-secret
  duration: 2160h     # 90 days validity
  renewBefore: 720h   # Auto-renew 30 days before expiry
  privateKey:
    algorithm: ECDSA  # 5-10x faster TLS handshake signing than RSA-2048
    size: 256
    rotationPolicy: Always
  dnsNames:
    - "example.com"
    - "*.example.com"
  issuerRef:
    name: letsencrypt-prod-dns01
    kind: ClusterIssuer
```

Ekhane `algorithm: ECDSA` ar `size: 256` (P-256) choice ta deliberate: modern TLS 1.3 deployment e ECDSA certificate smaller (handshake bytes komay) ar RSA-2048/4096 er cheye signing CPU 5–10x kom khay. `rotationPolicy: Always` ensure kore je protiti renewal e brand-new private key generate hobe.

## 5. System Designer's Trade-offs

TLS architecture choose korar shomoy main tension holo **latency vs end-to-end encryption vs operational complexity**. Nicher table ta 5 ta common production pattern compare kore:

| Architecture Pattern | Handshake Latency (Global Users) | L7 Visibility (WAF, Path Routing) | End-to-End Encryption | Operational / Cert Complexity | Best Fit |
|---|---|---|---|---|---|
| **CDN Edge Termination + Origin Bridging** | Lowest (15–30ms local PoP) | Full (at Edge & LB) | Yes (2 encrypted hops) | Low (CDN manages Edge cert, ACME/ACM at origin) | Public SaaS, consumer web/mobile apps |
| **L7 LB Termination (Plaintext Backend)** | Medium (origin region RTT) | Full (at LB) | No (plaintext inside VPC) | Lowest (single cert on LB) | Internal tools, startups in trusted private VPC |
| **L7 LB TLS Bridging (Re-encryption)** | Medium (origin region RTT) | Full (at LB) | Yes (re-encrypted to pod) | Medium (public cert on LB + internal CA on pods) | Fintech, healthcare, PCI-DSS / HIPAA workloads |
| **L4 TLS Passthrough** | Medium (origin region RTT) | None (L4 TCP / SNI only) | Yes (single unbroken tunnel) | High (every app pod manages public key securely) | Strict compliance, custom TLS protocols, zero-trust LB |
| **Service Mesh Sidecar mTLS** | Low (+0.5–1.5ms per hop) | Full (Envoy L7 telemetry) | Yes (mutual auth east-west) | Medium-High (mesh control plane + sidecar memory) | Medium-to-large Kubernetes microservice fleets |

### When to use

- **Always use HTTPS (TLS 1.3)** for every public endpoint, API, webhook, and browser-facing asset — modern hardware e encryption CPU overhead prai 1–2% er beshi na, ar browser HTTP site ke "Not Secure" mark kore.
- **Edge Termination + Origin TLS Bridging** use korun jokhon global users thake ar apni p99 TTFB 200ms+ komate chan security compromise na korei.
- **mTLS (via Service Mesh or SPIFFE)** use korun regulated environment (fintech, healthcare), multi-tenant cluster, ba B2B partner API te jekhane network perimeter ke trust kora jay na.
- **ACME / Managed Certs (ACM, `cert-manager`)** use korun protiti production environment e — manual cert management er kono justification nai.

### When NOT to use

- **Every-service Sidecar mTLS in a 3-service startup:** 3–5 ta microservice er jonno Istio deploy korle engineering time ar sidecar RAM overhead (protiti pod e ~50–100 MB) benefit er cheye beshi hoye jay. Age simple LB TLS bridging + VPC security group diye shuru korun.
- **TLS 1.3 0-RTT Early Data on mutating APIs:** Payment, order creation, password reset, ba non-idempotent POST endpoint e 0-RTT kokhono enable korben na — replay attack diye duplicate transaction hote pare.
- **L4 Passthrough when you need L7 features:** Jodi rate limiting, JWT validation, WAF SQLi filtering, ba URL-path routing load balancer e korte chan, L4 passthrough use kora jabe na karon LB payload decrypt korte pare na.

### Pros

- **Complete transport security:** Confidentiality, tamper detection (AEAD), ar cryptographic identity ekta battle-tested standard layer e chole ashe.
- **Performance wins with TLS 1.3 + HTTP/2/3:** ALPN diye single handshake ei HTTP/2 ba HTTP/3 negotiate hoy; Edge termination + session resumption cold-connection latency drastically komay.
- **Zero-touch lifecycle with ACME:** Automated short-lived certificates human error ar annual renewal panic eliminate kore.

### Cons

- **Handshake latency & CPU spikes:** Cold connections still cost 1–2 RTT (TCP + TLS 1.3); DDoS handshake floods CPU exhaust korte pare jodi rate limiting ba edge absorption na thake.
- **Debugging & observability friction:** Encrypted traffic `tcpdump` e direct inspect kora jay na; debug korte application-level structured logging, Envoy tap, ba `SSLKEYLOGFILE` (dev environment e) lage.
- **Certificate & key lifecycle risk:** Expired cert, missing intermediate chain, ba misconfigured mTLS CA rotation puro cluster e cascading 503 outage ghotate pare.

### Alternatives

- **Network-Layer Encryption (WireGuard / IPsec / Cloud VPC Encryption):** Node-to-node transparent L3 encryption (jemon Cilium WireGuard in Kubernetes ba AWS Nitro in-transit VPC encryption). Application-level workload identity (mTLS SAN) dey na, kintu sidecar proxy overhead charai cluster er bhitore encryption-in-transit compliance fulfill kore.
- **Application-Layer Payload Encryption (JWE / Envelope Encryption):** Jokhon data asynchronous message queue (Kafka, SQS) ba untrusted intermediary par hoye jay, tokhon TLS shudhu hop-by-hop protect kore; end-to-end payload protection er jonno application-level envelope encryption lagbe ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Silent Certificate Expiry Outage**
  *Symptom:* Rat 3 tay hothat mobile app ar browser theke 100% API request fail hocche `ERR_CERT_DATE_INVALID` ba `x509: certificate has expired` error diye.
  *Root cause:* Manual cert renewal bhule gese, athoba automated ACME job 30 din age fail hoyechilo (firewall port 80 block hoyeche ba DNS API token expire hoyeche) kintu kono alert setup chilo na.
  *Fix:* ACME/`cert-manager` automate korun, ar Prometheus Blackbox Exporter diye protiti public/internal endpoint er `probe_ssl_earliest_cert_expiry` monitor korun — 21 din baki thakle warning ticket, 7 din baki thakle urgent on-call page ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

- **Incomplete Certificate Chain (Missing Intermediate CA)**
  *Symptom:* Laptop Chrome e site ekdom thik cholche, kintu Android app, Go/Java backend service, ar `curl` fail korche `unable to verify the first certificate` error e.
  *Root cause:* Server config e shudhu `cert.pem` (leaf) dewa hoyeche, `fullchain.pem` (leaf + intermediate) na. Desktop browsers AIA (Authority Information Access) extension diye background e missing intermediate fetch kore ney ba cache theke chalay, kintu backend HTTP client ar mobile SDK ta kore na.
  *Fix:* Shobshomoy full certificate chain serve korun ar CI/CD smoke test e `openssl s_client -connect api.example.com:443 -servername api.example.com` chaliye verify return code `0 (ok)` confirm korun.

- **Broken Session Resumption or Broken PFS via Misconfigured Session Tickets**
  *Symptom:* Multi-node Load Balancer fleet e TLS CPU spike komche na (0% resumption hit rate), athoba security audit e Perfect Forward Secrecy violation dhora porche.
  *Root cause:* Protiti LB instance alada random Session Ticket Encryption Key (STEK) generate koray client onno node e hit korle ticket decrypt hoy na. Abar static STEK file bake korle ar rotate na korle PFS break hoy.
  *Fix:* Multi-node LB fleet e centralized automatic STEK rotation (every 1–12 hours, keeping previous 1–2 keys for decrypting in-flight tickets) setup korun, athoba managed cloud LB / CDN use korun.

- **0-RTT Early Data Replay on Non-Idempotent Routes**
  *Symptom:* Flaky mobile network ba malicious replay er fole user er wallet theke ek-i payment duibar deduct hoyeche.
  *Root cause:* CDN ba reverse proxy te TLS 1.3 `0-RTT` globally on kora hoyeche, ar backend `POST /payments` route `Early-Data: 1` header check na korei execute koreche.
  *Fix:* Shudhu safe `GET`/`HEAD` route e 0-RTT allow korun, ar proxy/backend e `Early-Data: 1` + non-idempotent method dekhle `425 Too Early` return korun.

- **Missing SNI in Health Checks & Legacy Clients**
  *Symptom:* Load balancer target health check fail hocche, ba purono B2B webhook client `TLS alert 112 (unrecognized_name)` ba wrong certificate error pacche.
  *Root cause:* Raw IP address e HTTPS connect korle client `ClientHello` te SNI hostname pathay na, tai multi-tenant server default/fallback cert serve kore ba connection reject kore.
  *Fix:* Health checker e explicit SNI hostname configure korun (athoba dedicated internal health port/listener use korun), ar default catch-all TLS server block configure korun jate unexpected IP scans ke clean alert (`ssl_reject_handshake on` in Nginx) diye drop kora jay.

- **TLS Handshake CPU Storm During Traffic Surge**
  *Symptom:* Flash sale ba viral spike e backend CPU 100% e hit kore, p99 latency 150ms theke 4s e jump kore, even though application database idle.
  *Root cause:* Server slow RSA-4096 certificate use korche, HTTP keep-alive timeout khub kom (5s), ar TLS termination origin server ei hocche — fole protiti request e expensive asymmetric handshake hocche.
  *Fix:* Leaf cert ke **ECDSA P-256** te switch korun (5–10x faster signing), HTTP keep-alive ar session resumption tune korun, ar TLS termination CDN Edge ba dedicated L7 Load Balancer e offload korun.

### 1-Minute Cheat Sheet

- **HTTPS = HTTP inside TLS** — provides **Confidentiality** (AEAD symmetric crypto), **Integrity** (auth tag), and **Authentication** (X.509 PKI).
- **Hybrid Cryptography:** Asymmetric crypto (ECDHE X25519 + ECDSA/RSA-PSS) runs ONLY during the handshake; bulk data uses hardware-accelerated symmetric AEAD (`AES-GCM`, `ChaCha20-Poly1305`).
- **TLS 1.3 vs TLS 1.2:** TLS 1.3 cuts handshake from **2 RTT -> 1 RTT**, mandates **Perfect Forward Secrecy (PFS)**, encrypts server certificates in transit, and strips insecure legacy ciphers (CBC, RC4, SHA-1, static RSA).
- **PKI Chain:** Client trusts **Root CA** (OS trust store) -> verifies **Intermediate CA** -> verifies **Leaf Cert** (SAN hostname match + validity window + revocation). Always serve `fullchain.pem`, never leaf alone.
- **OCSP Stapling** lets the server cache and attach CA revocation proof in the handshake — zero extra client RTT and zero privacy leak.
- **SNI** sends target domain in plaintext inside `ClientHello` so one IP can host thousands of HTTPS domains; **ECH** encrypts it for privacy.
- **Session Resumption (TLS 1.3 PSK)** skips full cert verification on repeat visits; **0-RTT Early Data** saves 1 RTT but is vulnerable to **replay attacks** — restrict strictly to safe, idempotent requests (`GET`/`HEAD`) and reject mutating early data with `425 Too Early`.
- **mTLS** authenticates **both** server and client via X.509 certs — foundation of zero-trust microservices (service mesh sidecars + short-lived SPIFFE/SPIRE certs) and high-security B2B APIs.
- **Termination choices:** Edge CDN for lowest global latency, L7 LB Termination for simplicity, L7 Bridging for compliance + visibility, L4 Passthrough for unbroken end-to-end tunnels, Sidecar mTLS for east-west zero trust.
- **ACME (Let's Encrypt)** automates short-lived certs: `HTTP-01` for standard web servers on port 80, `DNS-01` for wildcards (`*.example.com`) and private servers, `TLS-ALPN-01` when port 80 is blocked — always pair automation with expiry monitoring alerts.
