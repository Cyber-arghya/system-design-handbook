---
title: "Supply Chain Security & Compliance"
description: "Secure software builds with SBOMs, Sigstore image signing, SLSA levels, tamper-evident audit logs, GDPR PII lifecycle controls, and SOC 2 engineering."
---

# Supply Chain Security & Compliance

> Apnar nijer code 100% bug-free holeo ekta compromised npm package, unsigned container image, ba leaked PII column puro production ar company reputation dhongsho korte pare — ei module e amra software supply chain hardening ar practical compliance engineering shikhbo.

**Prerequisites:** [Docker and Containers](/track-11-devops-cloud/02-docker-and-containers) · [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines) · [Security Fundamentals & Threat Modeling](/track-12-security/01-security-fundamentals-threat-modeling) · [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)

## 1. Core Intuition & Problem Statement

Modern backend application er 75%–90% code apni nije likhen na — sheta ashe open-source libraries, transitive dependencies, container base images, ar CI/CD build plugins theke. Ekta normal Node.js service er `package.json` e direct dependency thake 25 ta, kintu lockfile expand korle transitive dependency daray 600–1,200 ta. Apnar business logic jotoi secure hok, ei dependency chain ba CI pipeline er ekta step compromised hole attacker direct production cluster e code execute korte pare.

Ekta simple analogy bhabun: **pharmaceutical medicine manufacturing**. Pharmacy jodi shudhu tader bottling room lock kore, kintu raw chemical source verify na kore, batch list na rakhe, ar bottle e tamper-evident seal na lagay, tahole factory er bairei keu poison mix korte parbe. Software engineering e:
- **SBOM** holo medicine box er exact ingredient list (kon library, kon exact version, kon hash).
- **Sigstore / cosign** holo cryptographic seal ja prove kore container image ta truly apnar trusted CI factory theke ber hoyeche.
- **SLSA** holo factory safety certification level — build environment koto ta isolated ar unforgeable.
- **Audit logging ar GDPR / SOC 2** holo regulatory ledger ar privacy protocol, ja customer data protection prove kore.

Ei controls na thakle production e tin dhoroner major failure ghote:
1. **Silent Supply Chain Compromise:** 2020 er SolarWinds attack e attacker build server e backdoor inject kore legitimately signed binary 18,000+ org e ship korechilo. 2024 er XZ Utils (`CVE-2024-3094`) e ekjon maintainer 2 bochor trust build kore release tarball e SSH backdoor dhukiyechilo.
2. **Zero-Day Blindness:** Log4Shell (`CVE-2021-44228`) er por centralized SBOM chara enterprise gulor 10–14 din legechilo shudhu bujhte kon microservice e transitive `log4j-core` ache; SBOM catalog thakle eta 5-second query.
3. **Compliance Failure & Blocked Revenue:** GDPR Article 17 ("Right to Erasure") 30 diner moddhe execute na korle global revenue er 4% porjonto fine hote pare. Ar B2B enterprise customer ra SOC 2 Type II report chara security review pass koray na.

Real systems e ei layers kaj kore CI/CD pipelines, OCI container registries (ECR, GHCR, GAR), Kubernetes admission controllers (Kyverno), append-only audit stores, ar user deletion workflows e.

## 2. Architecture & Visual Diagram

Production supply chain ar compliance architecture duita parallel control plane niye kaj kore: **Build-to-Deploy Trust Chain** (source theke pod porjonto cryptographic verification) ar **Runtime Data & Audit Governance** (PII lifecycle, tamper-evident audit trail, ar SOC 2 evidence).

```mermaid
flowchart LR
    DEV["Developer PR (Peer Reviewed)"] --> CI["Hardened CI Runner (OIDC)"]
    CI --> SCA["SCA Scanner (Trivy / OSV)"]
    SCA -->|"Pass Gate"| BUILD["Container Build (Pinned Digest)"]
    BUILD --> SBOM["SBOM Generator (Syft CycloneDX)"]
    BUILD --> SIGN["Cosign Keyless (Fulcio + Rekor)"]
    BUILD --> SLSA["SLSA Provenance (in-toto)"]
    SBOM --> REG["OCI Registry (Image + Referrers)"]
    SIGN --> REG
    SLSA --> REG
    REG --> ADM["K8s Admission (Kyverno)"]
    ADM -->|"Verify Digest + Sig"| PROD["Production Cluster"]
    PROD -->|"Per-User DEK"| KMS["KMS Key Store (Crypto-Shred)"]
    PROD -->|"Append-Only"| AUDIT["Audit Ledger (Hash Chain + S3 WORM)"]
    AUDIT --> SOC["Compliance Evidence (SOC 2 / GDPR)"]
```

**Diagram Walkthrough:**
1. **Source & Hardened CI:** Branch protection mandatory peer review enforce kore. Merge hole ephemeral CI runner short-lived OIDC identity diye authenticate kore — static signing key CI secret e store hoy na.
2. **Scan, Inventory & Attest:** SCA scanner fixable Critical/High CVE block kore. Build complete hole `syft` CycloneDX SBOM banay, `cosign` Fulcio short-lived cert diye image digest sign kore Rekor transparency log e record kore, ar SLSA provenance OCI referrer hishebe attach hoy.
3. **Admission Gate:** Kyverno production cluster e unsigned ba mutable tag (`:latest`) deploy reject kore, ar verified SHA-256 digest enforce kore.
4. **Runtime Compliance Plane:** Services sensitive PII per-user DEK diye encrypt kore (GDPR crypto-shredding er jonno), ar security actions hash-chained audit ledger theke S3 Object Lock (WORM) e archive hoy.

## 3. Deep Dive & Working Mechanism

### 3.1 Dependency Vulnerability Scanning (SCA)

SCA tools (`trivy`, `grype`, `osv-scanner`, `govulncheck`) lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `go.sum`) ar OS packages (`apk`, `dpkg`) parse kore NVD, GHSA, ar OSV databases er sathe match kore. Naive scanning e ekta service e 150+ CVE alert ashe jar 85% unreachable — tai mature teams 4-layer filtering use kore:

1. **Deterministic Pinning:** Lockfile (`npm ci`, `go mod verify`) ar base image digest (`node:22-alpine@sha256:...`) pin kore dependency confusion ar tag mutation attack prevent kora.
2. **Reachability Analysis:** Call-graph scanners (jemon `govulncheck`) check kore vulnerable function ta apnar binary te ashole invoked hocche ki na.
3. **Risk Prioritization (EPSS + CISA KEV):** Raw CVSS shudhu theoretical impact dey. **EPSS** 0–1 probability dey next 30 dine exploitation er, ar **CISA KEV** active exploits track kore. Practical CI gate: block if `CVE in KEV` OR `(CVSS >= 7.0 AND fix_available AND reachable)`.
4. **VEX (Vulnerability Exploitability eXchange):** Non-applicable CVE gulo machine-readable OpenVEX document e `not_affected` mark kore false-positive noise bondho kora hoy.

### 3.2 Software Bill of Materials (SBOMs)

SBOM holo ekta software artifact er shob component, exact version, license, cryptographic hash, ar supplier relationship er machine-readable inventory. Duita standard dominate kore:
- **CycloneDX (OWASP):** Lightweight, security-first JSON/XML format; VEX ar CI/CD automation er jonno preferred.
- **SPDX (Linux Foundation / ISO 5962):** Deep open-source license compliance ar legal audit er jonno strong.

Prottek component canonical **PURL (Package URL)** diye identify hoy, jemon `pkg:npm/express@4.21.2`. SBOM **build time** e `syft` ba `trivy sbom` diye generate kore OCI referrer hishebe attach kora hoy ar central catalog (jemon Dependency-Track) e ingest kora hoy. Zero-day disclose hole rebuild charai seconds e blast radius query kora jay.

### 3.3 Image Signing with Sigstore & Cosign

Static GPG signing keys CI/CD te rotate kora kothin ar leak hole pura trust chain break hoy. **Sigstore** eta solve kore **keyless OIDC signing** diye:

```mermaid
sequenceDiagram
    participant CI as "CI Runner (GitHub Actions)"
    participant OIDC as "OIDC Provider"
    participant Fulcio as "Fulcio CA"
    participant Rekor as "Rekor Transparency Log"
    participant Reg as "OCI Registry"
    participant K8s as "Kyverno Admission"

    CI->>CI: "Generate ephemeral ECDSA keypair in RAM"
    CI->>OIDC: "Request signed OIDC JWT (repo, workflow, sha)"
    OIDC-->>CI: "Return short-lived OIDC JWT"
    CI->>Fulcio: "Send OIDC JWT + ephemeral public key"
    Fulcio-->>CI: "Issue X.509 cert valid for 10 minutes"
    CI->>CI: "Sign image SHA-256 digest"
    CI->>Rekor: "Submit signature + cert + digest"
    Rekor-->>CI: "Return signed inclusion proof (SET)"
    CI->>Reg: "Push signature bundle as OCI referrer"
    CI->>CI: "Discard ephemeral private key"
    K8s->>Reg: "Fetch image digest + signature bundle"
    K8s->>Rekor: "Verify timestamp within 10-min cert window"
    K8s-->>K8s: "Admit Pod if issuer and workflow match policy"
```

1. **Ephemeral Keypair:** `cosign` RAM e temporary ECDSA P-256 keypair banay; private key kokhono disk ba secret store e jay na.
2. **Workload Identity:** CI runner OIDC issuer theke signed JWT ney jekhane exact repo, workflow path, ar commit SHA embedded thake.
3. **Short-Lived Cert (Fulcio):** Fulcio JWT verify kore **10-minute** X.509 cert issue kore workflow identity SAN e diye.
4. **Transparency Log (Rekor):** Signature ar cert immutable Merkle-tree log Rekor e record hoy signed timestamp shoho.
5. **Post-Expiry Verification:** 6 mash por cert expire thakleo Kyverno Rekor inclusion proof verify kore confirm kore signature ta oi 10-min window ei create hoyechilo ar allowed workflow thekei esheche.

### 3.4 SLSA Levels (Supply-chain Levels for Software Artifacts)

Signature prove kore *ke* sign koreche; **SLSA v1.0 Build Track** signed **in-toto provenance** (source URI, commit SHA, builder ID, output digest) diye prove kore artifact ta *kivabe* tamper-free build hoyeche:
- **SLSA L0:** No provenance (e.g., laptop theke `docker push`).
- **SLSA L1:** Automated build provenance generate kore, kintu unsigned.
- **SLSA L2:** Hosted build service (GitHub Actions, Cloud Build) + cryptographically signed provenance.
- **SLSA L3:** Hardened, isolated, single-tenant builder (`slsa-github-generator`) jekhane user build script o signing material access korte pare na, tai provenance unforgeable.

Baseline target: standard microservices e **SLSA L2**, regulated fintech/healthcare ar shared SDKs e **SLSA L3**.

### 3.5 Tamper-Evident Audit Logging

Operational logs ([Logging](/track-13-observability/02-logging)) debugging er jonno; **Audit logs** security forensics ar compliance evidence er jonno — duita kokhono ek pipeline ba retention e mix korben na. Mandatory 6 fields: **Actor** (user/service + impersonator), **Action** (`role.granted`, `pii.exported`), **Target** (resource type + ID), **Context** (UTC ms timestamp, IP, trace ID, auth method), **Outcome** (`SUCCESS` / `DENIED`), ar redacted **State Diff**.

Tamper-evidence er jonno duita layer combine kora hoy:
1. **Hash Chaining:** Prottek row e `entry_hash = SHA256(prev_hash || seq_no || canonical_payload)`. Kono row edit/delete korle chain break hoy; hourly root hash external KMS diye sign kora hoy.
2. **WORM Archive:** [Transactional Outbox / CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc) diye separate security-owned AWS account er [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) bucket e **S3 Object Lock (Compliance Mode)** on kore 1–7 years retention e archive kora hoy — root account o delete korte pare na.

### 3.6 GDPR, PII Handling, Data Retention & Deletion

GDPR engineering level e 5 ta architectural constraint impose kore:
1. **Data Classification & Minimization:** Columns ke `Public`, `Internal`, `Confidential`, ar `Restricted PII` (email, phone, IP, national ID) e tag korun; unnecessary PII collect kora bondho korun.
2. **Pseudonymization vs Anonymization:** Pseudonymized data (UUID, salted hash) still GDPR scope e pore; irreversibly anonymized aggregates pore na.
3. **Retention TTL by Design:** Explicit retention SLA set korun (session logs 90d, tickets 2y, tax invoices 7y — legal obligation overrides erasure). Monthly PostgreSQL partition drops diye lock chara purge korun.
4. **Right to Erasure (Art. 17) & Crypto-Shredding:** 30 diner moddhe PII delete korte hoy, kintu immutable backups ([Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)) ar Kafka topics mutate kora risky. Solution: prottek user er jonno unique DEK generate kore KMS diye wrap kore separate key-store e rakhen ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)). Erasure request asle live PII tombstone korun ar user er DEK permanently destroy korun — backup restore korleo ciphertext unreadable thake.
5. **DSAR Pipeline:** Article 15/20 er jonno async export job shob service theke user PII collect kore signed, expiring JSON archive dey.

### 3.7 SOC 2 Basics for Engineers

SOC 2 enterprise B2B trust framework, 5 ta **Trust Services Criteria** niye: **Security** (mandatory), **Availability**, **Processing Integrity**, **Confidentiality**, ar **Privacy**.
- **Type I:** Point-in-time control design snapshot (fast, startup first audit).
- **Type II:** Continuous operating effectiveness over **3–12 months** (enterprise standard; auditors sample random PRs, access grants, and incidents across the window).

Engineers day-to-day maintain koren: **Change Management** (protected `main`, peer PR approval, CI gates), **Logical Access** (SSO + MFA, [RBAC / Least Privilege](/track-12-security/05-authorization-models), 24h offboarding, quarterly reviews), **Patch SLAs** (Critical 7d, High 30d), **Encryption**, ar **Automated Evidence** (Vanta/Drata/OPA API checks instead of manual screenshots).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Hardened CI Workflow (SCA + CycloneDX SBOM + Cosign Keyless + SLSA)

Ei GitHub Actions workflow ta third-party actions full commit SHA te pin kore, Trivy diye fixable Critical/High CVE block kore, Syft SBOM banay, ar Fulcio + Rekor diye keyless sign kore SLSA provenance attach kore.

```yaml
# .github/workflows/release-supply-chain.yml
name: Build, Scan, SBOM & Sign
on:
  push:
    branches: ["main"]

permissions:
  contents: read
  packages: write
  id-token: write       # Enables Sigstore Fulcio keyless OIDC token
  attestations: write   # Enables SLSA build provenance attestation

env:
  IMAGE: ghcr.io/${{ github.repository }}

jobs:
  release:
    runs-on: ubuntu-24.04
    steps:
      # Pin actions by immutable 40-char commit SHA, never mutable @v4 tags
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
      - uses: docker/login-action@74a5d142397b4f367a81961eba4e8cd7edddf772
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - id: build
        uses: docker/build-push-action@471d1dc4e07e5cdedd4c2171150001c434f0b7a4
        with:
          context: .
          push: true
          tags: ${{ env.IMAGE }}:sha-${{ github.sha }}

      - name: Trivy SCA gate (fail on fixable CRITICAL/HIGH)
        uses: aquasecurity/trivy-action@57a97c7e7821a5776cebc9bb87c984f69cba8f19
        with:
          image-ref: "${{ env.IMAGE }}@${{ steps.build.outputs.digest }}"
          severity: "CRITICAL,HIGH"
          ignore-unfixed: true
          exit-code: "1"

      - name: Generate CycloneDX SBOM
        uses: anchore/sbom-action@78fc58e266e87a38d4194b2137a3d4e9bcaf7ca1
        with:
          image: "${{ env.IMAGE }}@${{ steps.build.outputs.digest }}"
          format: "cyclonedx-json"
          output-file: "sbom.cdx.json"

      - uses: sigstore/cosign-installer@3454372f433991a036c05be3be303d3c8822c07a
      - name: Keyless sign digest and attest SBOM
        env:
          IMG_REF: "${{ env.IMAGE }}@${{ steps.build.outputs.digest }}"
        run: |
          cosign sign --yes "$IMG_REF"
          cosign attest --yes --type cyclonedx --predicate sbom.cdx.json "$IMG_REF"

      - name: Publish SLSA Build Provenance
        uses: actions/attest-build-provenance@1c608d11d69870c2092266b3f9a6f3abbf17002c
        with:
          subject-name: "${{ env.IMAGE }}"
          subject-digest: "${{ steps.build.outputs.digest }}"
          push-to-registry: true
```

**Banglish Explanation:** Ekhane `ignore-unfixed: true` ensure kore upstream patch chara CVE hotfix deploy indefinitely block korbe na, ar prottek step mutable tag er bodole exact `@sha256:...` digest operate korche.

### Example 2: Kubernetes Kyverno Policy Verifying Signed Images & SBOMs

Registry te sign korai enough na — production cluster e admission controller unsigned image reject na korle developer ba attacker bypass korte parbe.

```yaml
# k8s/policies/verify-supply-chain.yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: verify-production-images
spec:
  validationFailureAction: Enforce  # Roll out with Audit in staging first
  background: false
  rules:
    - name: verify-cosign-and-sbom
      match:
        any:
          - resources:
              kinds: ["Pod"]
              namespaces: ["production"]
      verifyImages:
        - imageReferences: ["ghcr.io/acme-corp/*"]
          mutateDigest: true        # Pin mutable tags to verified SHA-256 digest
          verifyDigest: true
          required: true
          attestors:
            - count: 1
              entries:
                - keyless:
                    issuer: "https://token.actions.githubusercontent.com"
                    subjectRegExp: "^https://github\\.com/acme-corp/.+/.github/workflows/release-supply-chain\\.yml@refs/heads/main$"
                    rekor:
                      url: "https://rekor.sigstore.dev"
          attestations:
            - predicateType: "https://cyclonedx.org/bom"
              attestors:
                - entries:
                    - keyless:
                        issuer: "https://token.actions.githubusercontent.com"
                        subjectRegExp: "^https://github\\.com/acme-corp/.+/.github/workflows/release-supply-chain\\.yml@refs/heads/main$"
```

**Banglish Explanation:** Kono pod jodi laptop theke pushed image use kore, tar certificate subject exact `release-supply-chain.yml@refs/heads/main` workflow er sathe match korbe na — Kyverno instant reject korbe. `mutateDigest: true` tag mutation attack bondho kore.

### Example 3: Append-Only Hash-Chained Audit Table (PostgreSQL 16)

SOC 2 ar forensic integrity er jonno audit table e DB-level mutation trigger ar hash-chain columns enforce kora hoy.

```sql
-- migrations/20260115_audit_logs.sql
CREATE TABLE audit_logs (
    seq_no        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id      UUID NOT NULL UNIQUE,
    occurred_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor_id      TEXT NOT NULL,
    action        TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id   TEXT NOT NULL,
    outcome       TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'DENIED')),
    ip_address    INET NOT NULL,
    metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
    prev_hash     CHAR(64) NOT NULL,
    entry_hash    CHAR(64) NOT NULL
);

CREATE INDEX idx_audit_actor_time ON audit_logs (actor_id, occurred_at DESC);

-- Block in-place UPDATE or DELETE from application database roles
CREATE OR REPLACE FUNCTION reject_audit_mutation() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are forbidden';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
```

**Banglish Explanation:** Application writer `pg_advisory_xact_lock` (ba per-tenant partition lock) niye previous `entry_hash` read kore `SHA256(prev_hash || canonical_json)` insert kore. Trigger DB admin/app bugs theke row tampering atkay, ar async CDC worker hourly snapshots S3 Object Lock (Compliance Mode) bucket e archive kore.

### Example 4: GDPR Per-User Crypto-Shredding & Erasure Service (TypeScript)

Per-user DEK separate key vault e store kore PII encrypt korle erasure request e DEK destroy korlei live DB ar historical backups eksathe compliant hoye jay.

```ts
// src/privacy/crypto-shred.ts
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Pool } from "pg";

const AES_ALGO = "aes-256-gcm";
const IV_BYTES = 12;
const DEK_BYTES = 32;

export interface KmsClient {
  wrapKey(plaintextDek: Buffer): Promise<Buffer>;
  unwrapKey(wrappedDek: Buffer): Promise<Buffer>;
}

export interface EncryptedField {
  ivHex: string;
  tagHex: string;
  cipherHex: string;
}

export class PiiVaultService {
  constructor(private readonly keyPool: Pool, private readonly appPool: Pool, private readonly kms: KmsClient) {}

  async encryptPii(userId: string, plaintext: string): Promise<EncryptedField> {
    const dek = await this.getOrCreateDek(userId);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(AES_ALGO, dek, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ivHex: iv.toString("hex"), tagHex: cipher.getAuthTag().toString("hex"), cipherHex: encrypted.toString("hex") };
  }

  async decryptPii(userId: string, field: EncryptedField): Promise<string | null> {
    const { rows } = await this.keyPool.query<{ wrapped_dek: Buffer | null; shredded_at: Date | null }>(
      "SELECT wrapped_dek, shredded_at FROM user_keys WHERE user_id = $1", [userId]
    );
    if (!rows[0] || rows[0].shredded_at !== null || !rows[0].wrapped_dek) return null;

    const dek = await this.kms.unwrapKey(rows[0].wrapped_dek);
    const decipher = createDecipheriv(AES_ALGO, dek, Buffer.from(field.ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(field.tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(field.cipherHex, "hex")), decipher.final()]).toString("utf8");
  }

  async eraseUser(userId: string, requestId: string): Promise<void> {
    // Step 1: Destroy DEK in isolated key database so historical backups become unreadable
    await this.keyPool.query(
      "UPDATE user_keys SET wrapped_dek = NULL, shredded_at = NOW(), request_id = $2 WHERE user_id = $1",
      [userId, requestId]
    );
    // Step 2: Tombstone live PII while preserving anonymized financial ledger foreign keys
    const client = await this.appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE users SET email_enc = NULL, name_enc = NULL, status = 'ERASED' WHERE id = $1", [userId]);
      await client.query(
        "INSERT INTO outbox_events (topic, payload) VALUES ('privacy.erased', $1::jsonb)",
        [JSON.stringify({ userId, requestId, erasedAt: new Date().toISOString() })]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw new Error(`GDPR erasure failed for ${userId}: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }

  private async getOrCreateDek(userId: string): Promise<Buffer> {
    const { rows } = await this.keyPool.query<{ wrapped_dek: Buffer | null }>(
      "SELECT wrapped_dek FROM user_keys WHERE user_id = $1 AND shredded_at IS NULL", [userId]
    );
    if (rows[0]?.wrapped_dek) return this.kms.unwrapKey(rows[0].wrapped_dek);
    const rawDek = randomBytes(DEK_BYTES);
    await this.keyPool.query(
      "INSERT INTO user_keys (user_id, wrapped_dek) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING",
      [userId, await this.kms.wrapKey(rawDek)]
    );
    return rawDek;
  }
}
```

**Banglish Explanation:** Notice korun `keyPool` ar `appPool` alada database — jeno primary DB backup restore korle shredded DEK accidentally fire na ashe. Live row tombstone howay invoice foreign key intact thake, ar outbox event search index/Redis cache asynchronously purge kore.

## 5. System Designer's Trade-offs

| Control Mechanism | Primary Threat / Mandate | Build & Runtime Overhead | Operational Complexity | Compliance Alignment |
|---|---|---|---|---|
| Lockfile SCA (`Trivy` / `OSV`) | Vulnerable direct & transitive packages | +15–45s CI; 0ms runtime | Low — CI step + policy threshold | SOC 2 Patch Management |
| SBOM + VEX (`Syft` CycloneDX) | Zero-day blast radius & license risk | +10–25s CI; ~500 KB/image | Medium — central SBOM catalog | EO 14028, EU CRA, SOC 2 |
| Cosign Keyless + Kyverno Gate | Unsigned/tampered images & rogue deploys | +5s CI; +30–80ms Pod admit | Medium — admission policy & break-glass | SOC 2 Change Management |
| SLSA Build Level 3 | Malicious build scripts forging provenance | +20–60s isolated builder | High — hardened reusable workflows | Enterprise / Gov Assurance |
| Hash-Chained Audit + S3 WORM | Insider log tampering & forensic gaps | +2–8ms DB write; S3 Lock cost | Medium — root hash anchor + cross-account | SOC 2 CC7.2, HIPAA, PCI-DSS |
| Per-User Crypto-Shredding | GDPR Art. 17 across immutable backups | +1–3ms KMS/cache decrypt | High — breaks SQL `LIKE` on PII | GDPR Art. 17, CCPA |

### When to use
- **Day 1 (Every Team):** Lockfile + digest pinning, SCA gating fixable Critical/KEV CVEs, protected `main` with peer PR review, ar dedicated append-only audit logs.
- **Growth / B2B SaaS:** Build-time CycloneDX SBOMs, Cosign keyless signing + Kyverno (`Audit` first, then `Enforce`), automated SOC 2 evidence collection, ar explicit data retention TTLs.
- **Regulated / EU Scale:** SLSA L2/L3 provenance, cross-account S3 Object Lock (Compliance Mode), ar per-user crypto-shredding for PII in backups and event streams.

### When NOT to use
- **SLSA L3 on Early MVPs:** Product-market fit er age custom isolated L3 builders banate weeks spend korben na; hosted GitHub Actions (L1/L2) sufficient.
- **Crypto-Shredding on Non-PII Data:** Catalog ba analytics dimension table per-user DEK diye encrypt korle SQL indexing nosto hoy without compliance benefit.
- **Hard CI Fails on Unfixed/Low CVEs:** Upstream fix chara CVE te build block korle engineers gate bypass korar rasta khujbe.

### Pros
- **Seconds-Level Zero-Day Triage:** SBOM index weeks er manual audit ke 5-second query te namay.
- **Zero Static Signing Keys:** Sigstore keyless OIDC eliminates GPG key rotation ar secret leaks.
- **Faster Enterprise Sales:** Continuous SOC 2 controls ar verifiable GDPR erasure audit prep time 80% komay.

### Cons
- **Admission Webhook Blast Radius:** Misconfigured Kyverno policy ba Rekor outage emergency hotfix pod scheduling block korte pare.
- **Encrypted PII Search Friction:** Direct `WHERE email = ...` chole na — HMAC blind index ba tokenized vault lagbe.
- **KMS API Cost at Scale:** Per-user DEK in-memory caching (short 5-min TTL) na korle millions of requests e KMS bill spike kore.

### Alternatives
- **Private KMS Signing vs Public Sigstore:** Air-gapped org jekhane public Rekor log e metadata pathano forbidden, shekhane `cosign sign --key awskms://...` + private Rekor use hoy.
- **Short Backup Retention vs Crypto-Shredding:** 7–14 day PITR backup TTL regulator accept korle live hard-delete + documented backup expiry simpler alternative.
- **Custom OPA/Terraform Evidence vs Vanta/Drata:** Large teams with GRC engineers often run [Infrastructure as Code & GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops) policy checks instead of SaaS compliance agents.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Mutable Container Tags Bypassing Signature Verification
- **Symptom:** CI image sign korlo ar deploy pass holo, kintu 2 din por pod restart howar por unverified code run hocche.
- **Root cause:** Manifest e `:v2.1` ba `:latest` tag use hoyechilo; admission controller SHA-256 digest e mutate kore ni, tai registry tag overwrite howay kubelet unsigned digest pull koreche.
- **Fix:** Always `@sha256:...` digest deploy korun, registry te Tag Immutability enable korun, ar Kyverno te `mutateDigest: true` enforce korun.

### Pitfall 2: CVE Alert Fatigue Causing Security Gate Bypass
- **Symptom:** SCA scanner 240 ta alert dey; devs frustrated hoye `exit-code: 0` kore dey ba CI check skip kore.
- **Root cause:** Unfixed OS CVEs, dev-only packages (`jest`, `eslint`), ar unreachable transitive functions sob eksathe deploy block korche.
- **Fix:** Production dependencies alada scan korun (`npm ci --omit=dev`), `ignore-unfixed: true` din, CISA KEV + EPSS + reachability (`govulncheck`) diye filter korun, ar OpenVEX e false positives record korun.

### Pitfall 3: PII Leaking into Logs & Primary DB Backups
- **Symptom:** GDPR erasure er por o Datadog logs, Sentry traces, ar 30-day DB backups e user email ar phone plaintext e roye geche.
- **Root cause:** Devs `logger.info("Order failed", { user })` kore raw ORM objects dump koreche, ar `user_keys` table primary DB er sathei backup hoyeche.
- **Fix:** Logger e strict allowlist redaction middleware lagan, Sentry scrubbing enable korun, ar `user_keys` separate key-store e isolate korun jate primary restore korleo shredded DEK fire na ashe.

### Pitfall 4: Audit Logs Mixed with Debug Logs or Mutable by App Roles
- **Symptom:** Incident investigation e suspicious admin login er log missing, ba 30-day rotation e SOC 2 audit evidence delete hoye geche.
- **Root cause:** Audit events stdout application log pipeline e pathano hoyechilo, ba app DB role er `DELETE` privilege chilo.
- **Fix:** Audit logs dedicated schema te isolate korun, DB mutation trigger + hash chaining lagan, ar cross-account S3 Object Lock (WORM) e archive korun.

### Pitfall 5: SOC 2 "Compliance Theater" Failing Type II Audits
- **Symptom:** Type I pass howar 6 mash por Type II audit e exceptions ashlo — ex-employee er VPN 3 weeks active chilo ar hotfix PR review chara merge hoyechilo.
- **Root cause:** Manual screenshots diye Type I pass kora hoyechilo, kintu automated guardrails enforce kora hoy ni.
- **Fix:** Branch protection Terraform e codify korun, IdP SCIM auto-offboarding on korun, quarterly access reviews automate korun, ar emergency break-glass deploy e post-hoc approval + alert mandate korun.

### 1-Minute Cheat Sheet
- **Pin every dependency:** Lockfiles (`npm ci`, `go.sum`), GitHub Actions by 40-char commit SHA, ar container images by `@sha256:` digest.
- **Triage CVEs by exploitability:** Block on **CISA KEV + high EPSS + reachable + fixable** CVEs; suppress verified non-exploitable findings with **VEX**.
- **Emit build-time SBOMs:** Generate CycloneDX/SPDX with `syft`, attach as OCI referrers, and index centrally for 5-second zero-day triage.
- **Sign keyless with Sigstore:** `cosign` + OIDC + Fulcio (10-min cert) + Rekor eliminates static CI keys; enforce at deploy time via Kyverno admission control.
- **Aim for SLSA L2/L3:** Hosted signed provenance = L2; hardened isolated reusable builder preventing script forgery = L3.
- **Protect audit log integrity:** Separate from debug logs, record 5W + redacted diff, enforce DB append-only triggers + SHA-256 hash chains + cross-account **S3 Object Lock (WORM)**.
- **Engineer GDPR erasure cleanly:** Classify PII, enforce partition-based retention TTLs, scrub logs/Sentry, and use **per-user DEK crypto-shredding** for immutable backups.
- **Balance erasure with legal retention:** Tombstone user PII while keeping anonymized foreign keys on financial/tax ledgers.
- **Automate SOC 2 Type II:** Enforce PR reviews, SSO + MFA, least-privilege IAM, 24h SCIM offboarding, and patch SLAs as code — never spreadsheets.
- **Maintain audited break-glass:** Keep an alerted emergency override for admission webhooks so a Rekor outage never deadlocks incident recovery.
