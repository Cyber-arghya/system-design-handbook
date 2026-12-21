---
title: "Encryption & Secrets Management"
description: "Master encryption in transit and at rest, KMS envelope encryption, key rotation, Vault, Kubernetes secrets, and PII tokenization."
---

# Encryption & Secrets Management

> Apnar database backup leak hole ba Git repo compromise hole ki customer er sob sensitive data ar production credentials hacker er hate chole jabe? Ei module e amra shikhbo kivabe encryption in transit, envelope encryption, zero-downtime key rotation, Vault, Kubernetes secrets, ar PII tokenization diye production system ke cryptographically resilient banate hoy.

**Prerequisites:** [Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) · [TLS & HTTPS](/track-02-networking/05-tls-and-https) · [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)

## 1. Core Intuition & Problem Statement

Dhorun apni ekta fintech ba e-commerce platform chalachhen jekhane 5 million user er National ID (NID), phone number, bank account details, ar third-party payment gateway API keys stored ache. Ekdin duto ghotona ghotlo: ekjon engineer accidentally `.env` file ta private Git repo te push kore dilo, ar onno dike misconfigured cloud storage bucket theke ekta nightly PostgreSQL backup snapshot public hoye gelo. Jodi apnar system e proper encryption ar secrets management na thake, tahole minute er moddhe attacker production database e login korbe ar puro 5 million user er plaintext PII download kore felbe.

Simple ekta bank analogy chinta korun:
- **Encryption in transit** holo armored cash van — rasta diye taka (data) jawar somoy keu intercept kore dekhte ba bodlate parbe na.
- **Encryption at rest** holo bank er underground vault — chor building e dhukleo raw disk theke kichu porte parbe na.
- **KMS (Key Management Service)** holo master key room — vault er key kokhono desk er upor pore thake na, Hardware Security Module (HSM) er bhitore locked thake.
- **Secrets management** holo temporary keycard system — ekjon employee ke permanent master chabi na diye 1 hour er short-lived access badge dewa hoy, jar usage audit log e record thake.
- **PII Tokenization** holo coat-check token — apnar asol valuable item (credit card number ba NID) alada high-security vault e thake, ar puro application shudhu ekta meaningless receipt number (`tok_live_8f3a...`) niye kaj kore.

Proper encryption ar secrets management chhara production system e char-ti boro disaster hoy:
1. **Total breach from a single misconfiguration:** Ekta SQL injection ([Web Application Security (OWASP Top 10)](/track-12-security/06-web-application-security-owasp)) ba leaked S3 snapshot pura database plaintext e expose kore dey.
2. **Secret sprawl and impossible revocation:** Static database passwords 20 ta microservice er config file e hardcoded thakle, ekjon developer team chharle ba credential leak hole sob service downtime chhara rotate kora pray impossible hoye jay.
3. **Compliance failure:** PCI-DSS, GDPR, HIPAA, ar SOC 2 audit e clear key lifecycle, access auditing, ar PII isolation mandatory — na thakle enterprise deals block hoye jay ar heavy fine ase ([Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance)).
4. **Silent data tampering:** Authenticated encryption na use korle attacker ciphertext er bit flip kore payment amount ba role modify kore dite pare, ar app ter-o pabe na.

Real-world systems e ei building blocks protiti layer e thake: payment processors ([Payment System](/track-15-case-studies/10-payment-system)) card PAN tokenize kore, multi-tenant SaaS platforms tenant-specific keys diye envelope encryption kore, ar Kubernetes clusters short-lived Workload Identity diye secrets fetch kore static cloud keys chharai.

## 2. Architecture & Visual Diagram

Modern production architecture e security kokhono ekta single layer er upor rely kore na; eta **defense-in-depth** follow kore. Niche ekta production-grade microservice setup dekha jacche jekhane transit encryption, KMS envelope encryption, secrets management, ar PII tokenization eksathe kaj kore.

```mermaid
flowchart LR
    Client["Client Browser / Mobile App"] -->|"TLS 1.3 (HTTPS)"| Edge["API Gateway / Ingress"]
    Edge -->|"mTLS (Service Mesh)"| App["App Pod (Kubernetes)"]

    App -->|"OIDC JWT Auth (IRSA / Workload ID)"| Vault["Vault / Cloud Secret Manager"]
    Vault -->|"Dynamic Short-Lived DB Creds (1h TTL)"| App

    App -->|"GenerateDataKey / Decrypt"| KMS["Cloud KMS (KEK inside HSM)"]
    KMS -->|"Plaintext DEK + Encrypted DEK"| App

    App -->|"TLS + Field-Level Ciphertext (AES-256-GCM)"| DB["PostgreSQL (Disk / TDE Encrypted)"]
    App -->|"mTLS Detokenize / Tokenize"| TokVault["Isolated PII Token Vault (PCI Scope)"]
    DB -->|"Encrypted WAL & Snapshots"| Backup["Object Storage S3 (SSE-KMS)"]
```

### Architecture Walkthrough

1. **In-Transit Protection:** Client theke API Gateway porjonto TLS 1.3 use hoy. Cluster er bhitore pod-to-pod communication mTLS diye encrypted thake ([Service Discovery & Service Mesh](/track-10-architecture-patterns/04-service-discovery-service-mesh)), jeno compromised sidecar ba network sniffer plaintext traffic dekhte na pare.
2. **Zero Static Credentials:** App Pod er disk e ba Git repo te kono static database password ba AWS key thake na. Pod startup e Kubernetes projected ServiceAccount JWT diye Vault ba Cloud Secret Manager e authenticate kore ebong short-lived dynamic database credentials (for example, 1-hour TTL) ney.
3. **Envelope Encryption Boundary:** App sensitive columns (jemon NID ba bank account) locally encrypt kore ekta Data Encryption Key (DEK) diye. Sei DEK ta Cloud KMS er Hardware Security Module (HSM) er bhitore thaka Key Encryption Key (KEK) diye wrap kora thake. KEK kokhono HSM er baire ber hoy na.
4. **Layered At-Rest & Tokenization Isolation:** PostgreSQL e ciphertext + encrypted DEK store hoy, ar niche storage volume ebong S3 backups ([Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)) nijeder disk-level encryption e protected thake. Ultra-sensitive data jemon credit card Primary Account Number (PAN) core database e rakha-i hoy na — seta isolated PII Token Vault e thake, ar app database e shudhu opaque token save kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Encryption in Transit vs Encryption at Rest

Onek junior engineer bhabe "amra toh HTTPS on korechi ar AWS RDS e encryption checkbox tick diyechi, tahole amra safe!" — kintu ei duto alada threat model solve kore, ar dui-tar-i clear boundary ache.

**Encryption in Transit** network eavesdropping ar Man-in-the-Middle (MITM) tampering theke protect kore:
- **External edge:** TLS 1.3 enforce korun (TLS 1.0 ar 1.1 disabled). TLS 1.3 mandatory **ECDHE** key exchange use kore, ja **Perfect Forward Secrecy (PFS)** dey — mane aajke server er private key leak holeo attacker purano recorded network traffic decrypt korte parbe na ([TLS & HTTPS](/track-02-networking/05-tls-and-https)).
- **Internal east-west traffic:** VPC er bhitore plain HTTP ba unencrypted DB connection rakha ekta classic mistake. PostgreSQL connection e `sslmode=verify-full` set korun (shudhu `require` dile certificate hostname verify hoy na, MITM possible theke jay). Redis, Kafka, ar internal gRPC calls e TLS/mTLS enable korun.

**Encryption at Rest** physical media theft, leaked disk snapshots, decommissioned hard drives, ar unauthorized storage-bucket access theke protect kore:
- **Volume / Disk Encryption:** AWS EBS, GCP Persistent Disk, ba Linux `dm-crypt` / LUKS block-level e AES-256 XTS diye encrypt kore. Performance overhead hardware AES-NI instruction er karone 1% er niche.
- **Database TDE (Transparent Data Encryption):** Storage engine data pages, Write-Ahead Logs (WAL), temp files, ar backups ([Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)) encrypt kore.
- **Critical limitation:** Disk encryption ba TDE shudhu disk offline thakle protect kore! Database engine running obosthay OS automatically disk decrypt kore dey. Tai kono attacker jodi SQL injection pay, read-replica credential pay, ba rogue DBA `SELECT * FROM users` chalay, tahole TDE thaka sotteo se 100% plaintext data dekhte pabe. Sei gap fill korar jonnoi amader application-layer **envelope encryption** ar **field-level encryption** lage.

### 3.2 Envelope Encryption with KMS

Proshno holo: sob sensitive data encrypt korar jonno amra keno directly Cloud KMS (AWS KMS, GCP Cloud KMS, Azure Key Vault) er `Encrypt` API call kori na? Tin-ti hard engineering limit ache:
1. **Payload limit:** AWS KMS `Encrypt` API maximum **4 KB** payload accept kore. Apni 10 MB PDF ba 50 KB JSON encrypt korte parben na.
2. **Network latency:** Protiti KMS RPC call e 5 ms theke 15 ms round-trip latency jog hoy. Ekta API endpoint jodi 100 ta row return kore, 100 ta sequential KMS call mane 1 second+ latency spike.
3. **API rate limits & cost:** KMS quotas region-bhede 1,200 theke 50,000 requests/second e capped, ar per 10,000 requests e cost ($0.03 per 10k) high-throughput system e rapidly bill bariye dey.

**Envelope Encryption** ei tin-ti problem solve kore two-tier key hierarchy diye:
- **KEK (Key Encryption Key / Root Key):** HSM (FIPS 140-3 Level 3) er bhitore generate hoy ebong kokhono plaintext e HSM chhare na.
- **DEK (Data Encryption Key):** High-speed symmetric key (256-bit) ja data encrypt kore locally app memory te (AES-256-GCM hardware-accelerated throughput 2 to 5 GB/sec per CPU core, sub-microsecond per row).

Step-by-step envelope encryption write & read flow:

```mermaid
sequenceDiagram
    participant App as App Service
    participant Cache as Local DEK Cache
    participant KMS as Cloud KMS (KEK)
    participant DB as PostgreSQL

    Note over App,DB: Write Path (Encrypt Sensitive Field)
    App->>KMS: GenerateDataKey(KeyId, AES_256, EncryptionContext)
    KMS-->>App: PlaintextDEK + EncryptedDEK (wrapped by KEK)
    App->>App: Generate 96-bit random IV and AES-256-GCM encrypt with AAD
    App->>App: Zero out PlaintextDEK buffer in memory
    App->>DB: INSERT ciphertext, iv, auth_tag, encrypted_dek, key_version

    Note over App,DB: Read Path (Decrypt Sensitive Field)
    App->>DB: SELECT ciphertext, iv, auth_tag, encrypted_dek, key_version
    DB-->>App: Encrypted envelope row
    App->>Cache: Lookup PlaintextDEK by SHA-256(encrypted_dek)
    alt Cache Miss
        App->>KMS: Decrypt(EncryptedDEK, EncryptionContext)
        KMS-->>App: PlaintextDEK
        App->>Cache: Store PlaintextDEK (TTL 5m, max 1000 uses)
    end
    App->>App: AES-256-GCM decrypt and verify auth_tag + AAD
```

**Why AES-256-GCM + AAD matters:**
- **Authenticated Encryption (AEAD):** Plain AES-CBC shudhu confidentiality dey, integrity dey na (padding oracle attack er risk thake). **AES-256-GCM** (ba software-friendly **XChaCha20-Poly1305**) ciphertext er sathe ekta 128-bit authentication tag generate kore. Ciphertext er ekta bit change korleo decryption hard fail korbe.
- **Unique 96-bit IV / Nonce:** Protiti encryption call e CSPRNG (`crypto.randomBytes(12)`) diye fresh 12-byte IV banate hobe. Same DEK + same IV dui-bar use korle GCM er authentication key recover hoye jay ebong plaintext leak hoye jay.
- **AAD (Additional Authenticated Data):** Ciphertext ke tar context er sathe cryptographically bind kore — jemon `tenant:42|table:customers|col:nid|user:991`. Kono attacker jodi User A er encrypted NID copy kore User B er row te paste kore dey (confused deputy / ciphertext swapping attack), tahole AAD mismatch hoye decryption immediately fail korbe.
- **Encryption Context in KMS:** KMS `GenerateDataKey` ar `Decrypt` call e `EncryptionContext` (key-value metadata, jemon `tenant_id` ar `service`) pass korun. KMS eta AAD hishebe use kore ebong CloudTrail audit log e record kore.

### 3.3 Key Rotation (KEK vs DEK & Zero-Downtime Rollover)

Key rotation mane shudhu compliance checkbox tick dewa na — eta compromise er **blast radius** time-bound kore ebong cryptographic wear-out (NIST SP 800-38D onujayi single AES-GCM key with random 96-bit IV diye ~2^32 invocations er age key rotate kora mandatory) theke bachay.

Dui dhoroner key rotation alada vabe handle korte hoy:

1. **KEK Rotation (Automatic & Cheap):**
   AWS KMS e automatic rotation (every 90 to 365 days) enable korle KMS notun backing key material create kore kintu purano key versions internally store kore rakhe. Purano encrypted DEK er header e key version metadata thake, tai `Decrypt` call automatically purano backing key diye kaj kore, ar notun `GenerateDataKey` call latest key version use kore. Jodi compliance require kore jeno purano KEK version retire kora jay, tahole background job shudhu small encrypted DEK blobs gulo KMS `ReEncrypt` API diye re-wrap kore — terabytes of user data decrypt ba re-encrypt korar dorkar hoy na!
2. **DEK & Secret Rotation (Zero-Downtime Expand-Contract Pattern):**
   App-level signing keys ([JWTs & Session Management](/track-12-security/04-jwt-and-session-management)), HMAC blind-index keys, ba database passwords rotate korar somoy "swap immediately" korle active requests fail korbe. Standard zero-downtime 4-step pattern holo:
   - **Step 1 (Expand):** Notun key version `v2` introduce korun; system ekhon `v1` ar `v2` dui-tai read/verify korte pare, kintu write/encrypt kore shudhu `v1` diye (ensure kore sob running pods `v2` chine).
   - **Step 2 (Switch Write):** Config flip kore sob new writes `v2` diye encrypt korun ebong payload e `key_version: 2` tag store korun.
   - **Step 3 (Background Re-encryption):** Throttled background worker (`LIMIT 500` per batch, rate-limited jeno DB IOPS saturate na hoy) `WHERE key_version = 1` rows fetch kore decrypt -> re-encrypt with `v2` -> update kore.
   - **Step 4 (Contract & Retire):** Sob rows `v2` te migrate hoye gele ar grace period shesh hole `v1` disable korun, monitor korun 7 to 30 days kono decryption error ase kina, tarpor schedule deletion korun.

### 3.4 HashiCorp Vault & Cloud Secret Managers

Application er database password, Stripe API key, OAuth client secret, ar TLS certificates kothay thakbe? Hardcoded `.env` file ba CI/CD static variables scale korle nightmare hoye jay. Production e dui-ta dominant category ache:

**1. Cloud-Native Secret Managers (AWS Secrets Manager, GCP Secret Manager, Azure Key Vault):**
- Fully managed, multi-AZ HA, native IAM integration, ar built-in CloudTrail / Audit Logs.
- AWS Secrets Manager e automatic rotation Lambda templates thake (for example, RDS PostgreSQL er dual-user alternating rotation: `AWSCURRENT` ar `AWSPENDING` stage use kore downtime chhara password rotate kore).
- Pricing predictable (~$0.40 per secret/month + $0.05 per 10,000 API calls on AWS).

**2. HashiCorp Vault (or OpenBao):**
- Cloud-agnostic, multi-cloud ar on-premise environment er industry standard.
- **Seal / Unseal Architecture:** Vault startup e sealed thake. Tar storage backend (Integrated Raft Storage ba Consul) encrypted thake ekta master barrier key diye. Production e manual Shamir's Secret Sharing (5 key shares, threshold 3) er bodole **Auto-Unseal** (AWS KMS / GCP KMS / HSM) use kora hoy jeno node restart e human intervention na lage.
- **Dynamic Secrets (Vault's superpower):** Static password store korar bodole Vault er **Database Secrets Engine** runtime e PostgreSQL e login kore on-demand unique user banay (jemon `v-k8s-orders-a8f3c2`, TTL 1 hour, max TTL 24 hours). Protiti pod er nijoshwo unique DB user thake! Pod crash korle ba 1 hour por lease expire hole Vault automatically `DROP ROLE` chalaye dey. Compromise hole audit log theke exact kon pod theke attack hoyeche seta identify kora jay ebong ek click e lease revoke kora jay.
- **Transit Secrets Engine (Encryption-as-a-Service):** App direct cryptographic library manage na kore Vault Transit API diye encrypt/decrypt/rewrap korte pare (key material kokhono app memory te ase na, key rotation single API call e hoy).

### 3.5 Secrets in Kubernetes

Kubernetes e ekta dangerous misconception ache: onekei bhabe `kind: Secret` mane encrypted data! **Reality holo:** by default Kubernetes `Secret` shudhu Base64-encoded string, ja `etcd` te **plaintext** e store thake. Jekono keu `etcd` snapshot pale ba cluster e `get secrets` RBAC permission pale sob password dekhte pabe.

Production Kubernetes cluster e secrets secure korar 4-layer playbook ([Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production)):
1. **Encrypt `etcd` at Rest (KMS v2):** `kube-apiserver` e `--encryption-provider-config` diye `EncryptionConfiguration` set korun using `kms` v2 provider (AWS KMS, GCP KMS, ba Vault KMS plugin). K8s 1.29+ e KMS v2 stable, ja remote KMS calls komanor jonno local DEK hierarchy use kore ebong automatic key health check dey.
2. **Never Commit Raw Secrets to Git:** GitOps repos (ArgoCD / Flux) e plain YAML secrets rakha forbidden. Use korun **External Secrets Operator (ESO)** (je Cloud Secret Manager ba Vault theke secret pull kore K8s Secret e sync kore) othoba **Secrets Store CSI Driver** (ja secrets directly Pod er in-memory `tmpfs` volume e mount kore — `etcd` te kokhono likhe-i na!).
3. **Workload Identity (Zero Static Cloud Keys):** Pod ke AWS access key dewar bodole **EKS Pod Identity / IRSA** ba **GCP Workload Identity Federation** use korun. Kubernetes pod e ekta short-lived projected OIDC JWT mount kore (1-hour expiry), ja IAM role er sathe exchange kore temporary STS credentials ney.
4. **Mount as Files, Not Env Vars:** Environment variables (`envFrom: secretRef`) child processes e inherit hoy, `/proc/<pid>/environ` e visible thake, ar crash reporters ba debug endpoints accidentally dump kore dey. File mount (`tmpfs` RAM disk) use korle secret rotation e pod restart chharai app file reload korte pare (ESO/CSI automatic sync er sathe).

### 3.6 Field-Level Encryption & Tokenization of PII

Jokhon apni database e user er NID, SSN, phone number, ba bank account store koren, tokhon application-layer protection e duto complementary technique use hoy:

**1. Client-Side Field-Level Encryption (CSFLE) + Blind Indexing:**
- App specific columns encrypt kore database e insert korar agei. Database server, DBAs, ar BI analysts je read replica query kore, tara shudhu opaque `BYTEA` ciphertext dekhe.
- **Problem:** Ciphertext randomized (unique IV) howay `WHERE national_id = '1995...'` query ar kaj korbe na!
- **Solution — Blind Index:** Plaintext ke normalize korun (lowercase, trim whitespace/dashes), tarpor ekta separate KMS-backed **HMAC-SHA256** key (pepper) diye hash korun ebong first 16 bytes (128-bit) store korun ekta alada indexed column (`nid_blind_index`) e. Exact-match lookup ekhon `WHERE nid_blind_index = $1` diye B-Tree index e sub-millisecond e kaj kore, abar random IV thakay encrypted payload semantic security maintain kore. Note: low-entropy fields (jemon gender ba 4-digit PIN) e blind index use korben na, karon frequency analysis diye value guess kora jay.
- **Crypto-Shredding (GDPR Right to Erasure):** Protiti user ba tenant er jodi nijoshwo DEK thake, tahole user account delete request korle shudhu tar encrypted DEK key-store theke permanently delete kore dilei holo — 7 years er immutable backups ar Kafka archives thekeo oi user er data mathematically unrecoverable hoye jay.

**2. Vaulted Tokenization (for Ultra-Sensitive PII / PCI-DSS PAN):**
- Encryption ar tokenization er core difference: **encryption is reversible with a key** (ciphertext er bhitorei encrypted information ache); **tokenization is an opaque pointer** (random token `tok_pan_9f8a2c7e` er bhitore original card number er kono mathematical relationship nei).
- Original value thake ekta strictly isolated, network-segmented **Token Vault** microservice (ba managed vault jemon Stripe, Basis Theory, AWS Payment Cryptography) er bhitore, jekhane strict RBAC, rate limits, ar full audit trail enforce kora thake.
- Core application DB, Kafka events, analytics warehouse, ar support dashboards shudhu token store kore. Fole PCI-DSS audit scope 100 ta microservice theke kome shudhu 1 ta Token Vault service e neme ase.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Envelope Encryption with AES-256-GCM, AAD & DEK Caching (TypeScript)

Ei TypeScript module ta production-grade envelope encryption implement kore Node.js 20+ native `node:crypto` diye. Protiti write e fresh 96-bit IV generate hoy, AAD context bind hoy, ar DEK caching er karone KMS throttling chharai high throughput pawa jay — sathe `MAX_DEK_USES` enforce kore AES-GCM cryptographic safety margin maintain kora hoyeche.

```ts
import crypto from "node:crypto";

// Cryptographic constants following NIST SP 800-38D recommendations
const ALGORITHM = "aes-256-gcm" as const;
const IV_LENGTH_BYTES = 12; // 96-bit nonce for AES-GCM
const AUTH_TAG_LENGTH_BYTES = 16; // 128-bit authentication tag
const DEK_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes max lifetime in memory
const MAX_DEK_ENCRYPT_USES = 10_000; // Rotate DEK well below 2^32 GCM limit

export interface KmsClient {
  generateDataKey(
    keyId: string,
    context: Record<string, string>,
  ): Promise<{ plaintext: Buffer; ciphertextBlob: Buffer; keyVersion: number }>;
  decrypt(
    ciphertextBlob: Buffer,
    context: Record<string, string>,
  ): Promise<Buffer>;
}

export interface EncryptedEnvelope {
  keyVersion: number;
  encryptedDek: string; // Base64-encoded KMS-wrapped DEK
  iv: string; // Base64-encoded 96-bit random IV
  authTag: string; // Base64-encoded 128-bit GCM tag
  ciphertext: string; // Base64-encoded encrypted payload
}

interface CachedDek {
  plaintext: Buffer;
  ciphertextBlob: Buffer;
  keyVersion: number;
  expiresAt: number;
  usesRemaining: number;
}

export class EnvelopeEncryptor {
  private readonly writeDekCache = new Map<string, CachedDek>();
  private readonly readDekCache = new Map<string, { plaintext: Buffer; expiresAt: number }>();

  constructor(
    private readonly kms: KmsClient,
    private readonly kekId: string,
  ) {}

  private buildAad(context: Record<string, string>): Buffer {
    // Deterministic canonical serialization prevents AAD tampering
    const canonical = Object.keys(context)
      .sort()
      .map((k) => `${k}=${context[k]}`)
      .join("|");
    return Buffer.from(canonical, "utf8");
  }

  private async getWriteDek(contextKey: string, context: Record<string, string>): Promise<CachedDek> {
    const existing = this.writeDekCache.get(contextKey);
    const now = Date.now();
    if (existing && existing.expiresAt > now && existing.usesRemaining > 0) {
      existing.usesRemaining -= 1;
      return existing;
    }
    if (existing) {
      existing.plaintext.fill(0); // Wipe expired key material from heap
      this.writeDekCache.delete(contextKey);
    }

    const generated = await this.kms.generateDataKey(this.kekId, context);
    const entry: CachedDek = {
      plaintext: generated.plaintext,
      ciphertextBlob: generated.ciphertextBlob,
      keyVersion: generated.keyVersion,
      expiresAt: now + DEK_CACHE_TTL_MS,
      usesRemaining: MAX_DEK_ENCRYPT_USES - 1,
    };
    this.writeDekCache.set(contextKey, entry);
    return entry;
  }

  async encrypt(plaintext: string, context: Record<string, string>): Promise<EncryptedEnvelope> {
    if (!plaintext) {
      throw new Error("Plaintext must be non-empty");
    }
    const aad = this.buildAad(context);
    const dek = await this.getWriteDek(aad.toString("utf8"), context);
    const iv = crypto.randomBytes(IV_LENGTH_BYTES);

    const cipher = crypto.createCipheriv(ALGORITHM, dek.plaintext, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    cipher.setAAD(aad);

    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      keyVersion: dek.keyVersion,
      encryptedDek: dek.ciphertextBlob.toString("base64"),
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      ciphertext: encrypted.toString("base64"),
    };
  }

  async decrypt(envelope: EncryptedEnvelope, context: Record<string, string>): Promise<string> {
    const aad = this.buildAad(context);
    const dekCacheKey = crypto
      .createHash("sha256")
      .update(envelope.encryptedDek)
      .update(aad)
      .digest("hex");

    let plaintextDek: Buffer;
    const cached = this.readDekCache.get(dekCacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      plaintextDek = cached.plaintext;
    } else {
      if (cached) {
        cached.plaintext.fill(0);
        this.readDekCache.delete(dekCacheKey);
      }
      const dekBlob = Buffer.from(envelope.encryptedDek, "base64");
      plaintextDek = await this.kms.decrypt(dekBlob, context);
      this.readDekCache.set(dekCacheKey, {
        plaintext: plaintextDek,
        expiresAt: Date.now() + DEK_CACHE_TTL_MS,
      });
    }

    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      plaintextDek,
      Buffer.from(envelope.iv, "base64"),
      { authTagLength: AUTH_TAG_LENGTH_BYTES },
    );
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(), // Throws if ciphertext, IV, tag, or AAD was tampered with
    ]);
    return decrypted.toString("utf8");
  }
}
```

Lokkho korun: `buildAad` method ta sorted key-value string diye deterministic AAD banay, jeno ekta customer er encrypted field onno customer er row te copy korle `decipher.final()` immediately authentication error throw kore. Ar `readDekCache` e cache key er moddhe `aad` include kora hoyeche jeno context mismatch cache hit na hoy.

### Example 2: Kubernetes Secret Encryption at Rest (`etcd` KMS v2) & External Secrets Operator (YAML)

Niche duita production Kubernetes manifest dewa holo: prothomta `kube-apiserver` er `EncryptionConfiguration` (ja `etcd` te stored secrets ke AWS KMS v2 diye encrypt kore), ar ditiyota **External Secrets Operator (ESO)** config ja workload identity (IRSA) use kore AWS Secrets Manager theke auto-rotating secrets pull kore ebong pod e `tmpfs` file hishebe mount kore.

```yaml
# 1. kube-apiserver EncryptionConfiguration (etcd encryption at rest using KMS v2)
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
      - configmaps
    providers:
      - kms:
          apiVersion: v2
          name: aws-kms-provider
          endpoint: unix:///var/run/kmsplugin/socket.sock
          timeout: 3s
      # Fallback identity provider allows reading legacy unencrypted secrets during migration
      - identity: {}
---
# 2. External Secrets Operator: SecretStore using AWS IRSA / Pod Identity (zero static keys)
apiVersion: external-secrets.io/v1beta1
kind: SecretStore
metadata:
  name: aws-secretsmanager-store
  namespace: payments
spec:
  provider:
    aws:
      service: SecretsManager
      region: ap-southeast-1
      auth:
        jwt:
          serviceAccountRef:
            name: payments-api-sa
---
# 3. ExternalSecret syncing rotated credentials every 15 minutes
apiVersion: external-secrets.io/v1beta1
kind: ExternalSecret
metadata:
  name: payments-db-credentials
  namespace: payments
spec:
  refreshInterval: 15m
  secretStoreRef:
    name: aws-secretsmanager-store
    kind: SecretStore
  target:
    name: payments-db-secret
    creationPolicy: Owner
  dataFrom:
    - extract:
        key: prod/payments/postgres-app-user
---
# 4. Deployment mounting secret as read-only in-memory file (avoiding env vars)
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payments-api
  namespace: payments
spec:
  template:
    spec:
      serviceAccountName: payments-api-sa
      containers:
        - name: api
          image: registry.example.com/payments-api:v2.14.0
          volumeMounts:
            - name: db-creds
              mountPath: /var/run/secrets/db
              readOnly: true
      volumes:
        - name: db-creds
          secret:
            secretName: payments-db-secret
            defaultMode: 0400 # Owner read-only file permissions
```

Ei pattern e kono static AWS key ba DB password Git repo te thake na. `refreshInterval: 15m` thakay AWS Secrets Manager e credential rotate hole 15 minute er moddhe kubelet projected volume atomically update kore dey, ar app file-watcher diye notun connection pool open kore zero downtime e.

### Example 3: Field-Level Encrypted PII with Blind Index & Token Vault Schema (PostgreSQL 16)

Niche PostgreSQL 16 er schema design dekha jacche jekhane core `customers` table e NID field-level encrypted thake (with `key_version` for background key rotation ar `nid_blind_index` for exact lookups), ar ultra-sensitive payment PAN alada schema te isolated **Token Vault** e rakha hoy strict role separation soho.

```sql
-- Core application schema: stores encrypted PII envelope + blind index + opaque PAN token
CREATE TABLE customers (
    customer_id      UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL,
    email_domain     TEXT NOT NULL, -- Non-sensitive metadata safe for analytics
    -- JSONB holds encryptedDek, iv, authTag, ciphertext from EnvelopeEncryptor
    nid_envelope     JSONB NOT NULL,
    -- HMAC-SHA256(pepper, normalized_nid) truncated to 16 bytes for exact lookup
    nid_blind_index  BYTEA NOT NULL,
    -- Tracks active KEK/DEK version for zero-downtime background re-encryption
    key_version      SMALLINT NOT NULL DEFAULT 1,
    -- Opaque surrogate token referencing isolated token_vault (never stores raw PAN)
    card_pan_token   TEXT UNIQUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_tenant_nid_blind UNIQUE (tenant_id, nid_blind_index)
);

-- Fast exact-match lookup without decrypting every row
CREATE INDEX idx_customers_nid_blind ON customers (tenant_id, nid_blind_index);

-- Partial/composite index lets rotation worker fetch stale rows efficiently
CREATE INDEX idx_customers_key_rotation ON customers (key_version, customer_id)
    WHERE key_version < 2;

-- Isolated Token Vault schema (in production, place on a dedicated DB instance/VPC)
CREATE SCHEMA token_vault;

CREATE TABLE token_vault.pan_tokens (
    token_id         TEXT PRIMARY KEY, -- e.g. 'tok_pan_9f8a2c7e1b4d...'
    tenant_id        UUID NOT NULL,
    pan_last4        CHAR(4) NOT NULL, -- Safe display suffix for UI receipts
    pan_envelope     JSONB NOT NULL,   -- Encrypted with dedicated PCI-scoped KMS KEK
    key_version      SMALLINT NOT NULL DEFAULT 1,
    expires_at       TIMESTAMPTZ NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Strict least-privilege separation: core app role cannot read token_vault
REVOKE ALL ON SCHEMA token_vault FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA token_vault FROM PUBLIC;

-- Dedicated vault service role gets explicit table privileges only
CREATE ROLE token_vault_svc LOGIN;
GRANT USAGE ON SCHEMA token_vault TO token_vault_svc;
GRANT SELECT, INSERT, UPDATE ON token_vault.pan_tokens TO token_vault_svc;
```

Ekhane duto crucial engineering detail ache: prothomoto, `idx_customers_key_rotation` partial index ta rotation worker ke purano `key_version` er rows O(log N) e khuje ber korte help kore full table scan chharai. Ditiyoto, `customers` table e raw credit card number na rekhe `card_pan_token` rakhay analytics jobs ba core app compromise holeo attacker PAN pay na.

## 5. System Designer's Trade-offs

Sob data er jonno sobcheye heavy cryptographic mechanism use kora over-engineering, abar critical PII te shudhu disk encryption dewa dangerous under-engineering. Niche main approaches er trade-off matrix dewa holo:

| Approach | Protects Against | Latency Overhead | Queryability & Ops Complexity | Best Fit |
|---|---|---|---|---|
| **Disk / Volume & TDE Encryption** | Stolen disks, leaked EBS snapshots, physical disposal | < 1% CPU (AES-NI) | Full SQL queries (range, LIKE, JOIN); near-zero ops | Baseline mandatory layer for all databases & S3 buckets |
| **KMS Envelope Encryption (App/Object)** | Unauthorized storage reads, bucket misconfiguration | 5-15 ms on DEK cache miss; < 0.1 ms on hit | Per-object/blob; requires DEK caching & AAD discipline | Large files, S3 blobs, multi-tenant document payloads |
| **Field-Level Encryption (CSFLE) + Blind Index** | SQL injection dump, rogue DBA, leaked read replicas | 0.1-1 ms per row + KMS cache miss | Exact-match via blind index only (no range/prefix search) | High-sensitivity PII (NID, SSN, phone, tax ID, medical notes) |
| **Vaulted PII Tokenization** | Broad breach exposure, PCI-DSS scope sprawl | 3-15 ms internal RPC to Token Vault | Token equality joins only; separate HA vault service to run | Credit card PANs, bank routing numbers, regulated financial IDs |
| **Cloud Secret Manager + ESO (Static Rotated)** | Git secret leaks, manual password sprawl | Cache hit 0 ms; sync every 5-15m | Low ops; managed rotation lambdas; cloud vendor lock-in | Standard AWS/GCP workloads needing DB/API secrets |
| **HashiCorp Vault (Dynamic Secrets)** | Long-lived credential theft, lateral movement | 10-30 ms at lease creation; 0 ms during lease | High ops (Raft HA, auto-unseal, DR); cloud-agnostic | Large microservice fleets, strict zero-trust, multi-cloud |

### When to Use

- **Disk / TDE + TLS 1.3:** Always on, 100% of production systems — non-negotiable baseline.
- **Envelope Encryption + CSFLE:** Jokhon database compromise ba insider DBA threat model er part, ba GDPR crypto-shredding dorkar.
- **Vaulted Tokenization:** Jokhon PCI-DSS ba strict regulatory audit scope minimize korte chan (for example, payment processing platforms).
- **HashiCorp Vault Dynamic Secrets:** Jokhon 20+ microservices ache, multi-cloud/hybrid infra ache, ba per-workload short-lived DB/PKI credentials dorkar.

### When NOT to Use

- **Field-Level Encryption on searchable/sortable columns:** Jodi apnar `ORDER BY`, range queries (`BETWEEN`), ba fuzzy `LIKE '%foo%'` search lage, tahole randomized field encryption korle query engine kaaj korbe na.
- **Self-hosted HashiCorp Vault for a 3-person startup on AWS:** Vault HA cluster operate, upgrade, backup, ar unseal monitoring korte real SRE bandwidth lage — AWS Secrets Manager + KMS + IRSA 95% value dey zero operational burden e.
- **Direct KMS Encrypt API inside request hot paths:** High-QPS endpoints e envelope encryption + DEK caching chhara direct KMS call korle p99 latency spike ar throttling guaranteed.

### Pros & Cons Summary

- **Pros:** Blast radius drastically kome jay; single database dump ba Git leak ar company-ending event hoy na; regulatory audits (SOC 2, PCI-DSS, GDPR) smooth hoy; dynamic credentials diye compromised pod er access minutes er moddhe expire hoye jay.
- **Cons:** Debugging harder hoy (DB e plaintext dekha jay na); key loss mane permanent data loss (irrecoverable); blind index pepper rotate kora tricky (full re-indexing lage); KMS ba Vault outage hole cold-start pods decrypt korte pare na jodi proper caching ar fallback strategy na thake.

### Alternatives

- **Managed Payment Tokenization (Stripe / Adyen / AWS Payment Cryptography):** Nijera PCI Level 1 Token Vault build ar audit korar bodole managed tokenization API use korle compliance cost 10x kome jay.
- **Confidential Computing (AWS Nitro Enclaves / GCP Confidential VMs):** Jokhon "encryption in use" (even hypervisor ba cloud operator theke RAM protect kora) dorkar, tokhon hardware-attested enclaves use kora hoy.
- **Database-Native KMS Integration (MongoDB Queryable Encryption / PostgreSQL `pgcrypto`):** `pgcrypto` database er bhitorei encrypt kore (tai DB server key dekhe — DBA threat theke bachay na); MongoDB Queryable Encryption range queries support kore cryptographic overhead er binimoye.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Reusing Nonce / IV with AES-256-GCM

- **Symptom:** Encryption code silently works in staging and production for months, kintu security audit e CRITICAL vulnerability flag hoy — attacker dui-ta ciphertext XOR kore plaintext recover korte pare ebong valid authentication tags forge korte pare.
- **Root cause:** Developer static zero IV (`Buffer.alloc(12, 0)`), predictable counter across multiple stateless pods without coordination, ba same DEK diye 2^32 er beshi random 96-bit nonces generate koreche.
- **Fix:** Protiti encryption call e `crypto.randomBytes(12)` use korun, DEK caching e strict `MAX_DEK_ENCRYPT_USES` (jemon 10,000 to 1,000,000) ar short TTL (5-15 min) enforce korun, ar ultra-high-volume single-key use case e 192-bit nonce wala **XChaCha20-Poly1305** choose korun.

### Pitfall 2: Calling Cloud KMS Synchronously on Every Row or API Request

- **Symptom:** Traffic 5x barlei API p99 latency 80 ms theke 1,400 ms e jump kore ebong logs e `ThrottlingException: Rate exceeded` (AWS KMS) error flood hoy.
- **Root cause:** App directly KMS `Encrypt`/`Decrypt` call korche protiti row ba request e, local DEK caching ar envelope encryption use na kore.
- **Fix:** Envelope encryption implement korun ebong verified `EncryptionContext` saho in-memory bounded LRU DEK cache (TTL 5 min, max uses capped) add korun. KMS quota monitoring alert set korun 70% utilization e.

### Pitfall 3: Treating Kubernetes Secrets as Encrypted & Passing Them via Env Vars

- **Symptom:** Ekta minor SSRF ba debug endpoint crash dump e production DB password ar Stripe secret key leak hoye jay, othoba `etcd` backup theke sob cluster secrets plaintext e ber hoye ase.
- **Root cause:** Kubernetes `Secret` default e Base64-only (unencrypted in `etcd`), ar `envFrom` diye inject koray secrets `/proc/<pid>/environ`, child processes, ar error-tracking SDKs (Sentry/Datadog crash context) e captured hoye geche.
- **Fix:** `kube-apiserver` e KMS v2 `EncryptionConfiguration` enable korun, External Secrets Operator ba Secrets Store CSI Driver diye secrets `tmpfs` read-only file hishebe mount korun (`0400` permission), ar static cloud keys replace korun Workload Identity (IRSA / Pod Identity) diye.

### Pitfall 4: Key Rotation Without `key_version` Metadata Causes Outages

- **Symptom:** Security team scheduled key rotation chalano matroi 100% existing user logins ba PII reads `Unsupported state or unable to authenticate data` error diye fail korche.
- **Root cause:** Ciphertext record e kon key version diye encrypt kora hoyeche seta store kora chhilo na, ebong rotation e purano key immediately overwrite ba delete kore dewa hoyeche.
- **Fix:** Protiti encrypted payload e `key_version` (ar envelope encryption e `encrypted_dek`) embed korun. Always 4-stage Expand-Contract rollover follow korun (dual-read -> switch write -> background re-encrypt -> delayed retirement after 7-30 day grace period).

### Pitfall 5: Decrypted PII & Secrets Leaking into Logs, Traces, and Git History

- **Symptom:** Database ar KMS textbook-perfect encrypted thaka sotteo Elasticsearch / Datadog log index e plaintext NID, auth tokens, ar SQL bind parameters pore ache ([Logging](/track-13-observability/02-logging)).
- **Root cause:** HTTP request middleware raw request body log korche, ORM error logs SQL parameters print korche, ba developer `.env` commit kore pore `git rm` koreche (kintu Git history te secret still intact!).
- **Fix:** Structured logger e allowlist-based field redaction enforce korun, OpenTelemetry span attributes theke PII scrub korun, pre-commit ar CI pipeline e `gitleaks` / `trufflehog` secret scanning gate add korun, ar Git e leaked secret ke immediately compromised dhore rotate korun (shudhu history rewrite enough na).

### 1-Minute Cheat Sheet

- **Transit vs At Rest:** TLS 1.3 externally + mTLS/TLS internally (`sslmode=verify-full`) transit protect kore; Disk/TDE physical media protect kore; **only application-layer encryption/tokenization** compromised DB credentials ba SQL injection theke bachay.
- **Envelope Encryption:** KEK kokhono KMS HSM chhare na; local high-speed **AES-256-GCM** (256-bit DEK) data encrypt kore; KMS shudhu DEK wrap/unwrap kore.
- **AEAD Discipline:** Protiti encryption e unique 96-bit CSPRNG IV + mandatory **AAD** (`tenant_id|table|column|record_id`) use korun ciphertext swapping prevent korte.
- **Cache DEKs Safely:** Local DEK cache korle KMS throttling ar 10 ms RPC tax bache — kintu strict TTL (5 min) ar max-uses cap rakhen ebong expiry te key buffer zero-out korun.
- **Zero-Downtime Key Rotation:** Always `key_version` store korun; KEK rotate korle shudhu DEK re-wrap lage; DEK/secret rotate korle Expand-Contract (dual-read -> switch write -> background re-encrypt -> retire) follow korun.
- **Secrets Managers vs Vault:** Single-cloud simplicity er jonno Cloud Secret Manager + ESO; multi-cloud ba per-pod 1-hour **dynamic DB credentials** er jonno HashiCorp Vault.
- **Kubernetes Secrets:** Base64 encryption na! `etcd` e KMS v2 `EncryptionConfiguration` on korun, Workload Identity (IRSA/Pod ID) use korun, ar secrets `envFrom` er bodole `tmpfs` read-only file e mount korun.
- **Searchable Encrypted PII:** Randomized encryption + separate KMS-keyed **HMAC-SHA256 Blind Index** exact-match query enable kore frequency leak minimize kore (low-entropy fields e blind index avoid korun).
- **Tokenization vs Encryption:** Encryption key diye reversible; **Vaulted Tokenization** random opaque token dey ja PCI-DSS/compliance audit scope ekta isolated vault service e confine kore.
- **Crypto-Shredding & Logging Hygiene:** Per-user DEK delete korle backups thekeo GDPR erasure possible hoy; ar decrypted PII kokhono logs, traces, metrics, ba crash dumps e likhben na.
