---
title: "CI/CD Pipelines"
description: "Continuous integration, trunk-based development, pipeline stages, GitHub Actions, artifact versioning, environment promotion, and OIDC security."
---

# CI/CD Pipelines

> Code merge korar por manually SSH kore server restart korar din shesh — ei module e shikhben kivabe fast, deterministic, ar zero-secret CI/CD pipeline design korte hoy ja daily 50+ production deploy safe rakhe.

**Prerequisites:** [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) · [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) · [OAuth2 & OIDC](/track-12-security/03-oauth2-and-oidc)

## 1. Core Intuition & Problem Statement

Dhorun apnar team e 12 jon backend engineer ekta payment API te kaj korche. Prottek engineer alada feature branch e 2 shoptaho dhore code likhche. Release er ager raate sobai eksathe branch merge korte boshlo — 47 ta merge conflict, broken unit test, Staging e kaj kore kintu Production e dependency mismatch er karone crash kore. Tarpor ekjon senior engineer laptop theke `docker build` chaliye manually production cluster e push korlo, ar bhule local `.env` er test config dhuke gelo.

Ei chaos er mul karon holo **batch size boro howa** ar **manual, non-repeatable delivery**. Software delivery te risk linear noy, quadratic bhabe bare: 200 ta commit eksathe release korle kon commit ta bug create korlo sheta khuje ber korte ghontar por ghonta lage, ar rollback kora pray impossible hoye jay.

Ekta simple analogy bhabun: modern car factory er assembly line. Ekta gari purota shesh howar por ekbar e test kora hoy na. Proti step e automated robotic check ache — chassis weld thik ache kina, brake pressure pass korlo kina, sensor calibrate holo kina. Konokhane defect dhora porle assembly line sathe sathe theme jay (**Andon cord**), jate faulty gari showroom e na pouchay. **CI/CD pipeline** holo software engineering er shei automated assembly line.

- **Continuous Integration (CI):** Engineers din e ekbar ba tar beshi main branch (trunk) e choto choto verified change integrate kore. Proti commit e automated lint, build, test, ar security scan chole.
- **Continuous Delivery (CD):** Prottek green commit ekta immutable, deployable artifact toiri kore ja jekono muhurte production e jete pare — production push ta manual approval gate er pore hote pare.
- **Continuous Deployment:** Approval gate o automated — shob test, security scan, ar staging verification pass korle code automatically production e rollout hoy.

CI/CD chara real production system e ja bhange:

1. **Integration hell:** Long-lived branches diverge hoye giye merge er somoy subtle logic bug toiri kore.
2. **Configuration drift ar "works on my machine":** Developer er laptop e Node 20.11 ache, build server e 20.18, ar production image e outdated OpenSSL library.
3. **High Change Failure Rate (CFR) ar slow MTTR:** DORA metrics onujayi elite team gulo daily multiple times deploy kore, lead time under 1 hour rakhe, ar failed deploy under 15 minute e recover kore. Manual deploy e MTTR ghontar por ghonta chole jay.
4. **Static credential leak:** Hardcoded AWS access key ba CI secret e rakha long-lived IAM user key ekbar leak hole pura cloud account compromised hoy.

Real world e protita scalable tech company — GitHub, Stripe, Shopify, Google, Netflix — protidin hajar hajar deploy kore shudhu ei karone je tader pipeline choto change ke fast feedback diye verify kore, ekbar build kora immutable artifact ke environment e promote kore, ar zero long-lived cloud key use kore.

## 2. Architecture & Visual Diagram

Ekta production-grade CI/CD pipeline duto clear phase e bhag thake: **Continuous Integration (Build & Verify)** ar **Continuous Delivery (Promote & Deploy)**. Niche puro end-to-end flow ta dekha jacche — commit theke shuru kore immutable artifact promotion ar OIDC cloud authentication porjonto.

```mermaid
flowchart LR
    Dev["Developer PR / Push"] --> CI_Gate["CI Trigger (GitHub Actions)"]

    subgraph CI_Pipeline["CI Phase (Fast Feedback: 3-8 min)"]
        direction TB
        Lint["Lint, Format & Typecheck"]
        Test["Unit & Integration Tests"]
        Build["Build OCI Image (Buildx)"]
        Scan["SAST, SCA & Container CVE Scan"]
        Lint --> Build
        Test --> Build
        Build --> Scan
    end

    CI_Gate --> Lint
    CI_Gate --> Test

    Scan --> Registry["Artifact Registry (Immutable sha256 Digest)"]
    OIDC["Cloud OIDC STS (15-min Short-Lived Token)"] -. "Federated Auth" .-> Registry
    OIDC -. "Scoped Role" .-> ProdDeploy

    subgraph CD_Pipeline["CD Phase (Build Once, Deploy Many)"]
        direction TB
        Staging["Deploy to Staging (Same Digest)"]
        Smoke["Automated Smoke & Contract Tests"]
        Gate["Approval / SLO Gate"]
        ProdDeploy["Deploy to Production (Same Digest)"]
        Staging --> Smoke --> Gate --> ProdDeploy
    end

    Registry --> Staging
```

### Diagram Walkthrough

1. **Parallel Fast-Fail CI:** Developer PR open korle ba `main` e merge korle `Lint` ar `Test` job parallel e start hoy. Syntax error ba failing unit test thakle 60–90 second er moddhei pipeline fail kore — expensive Docker build run kore compute waste kore na.
2. **Deterministic Build & Security Gate:** Lint ar Test pass korle container image build hoy, tarpor SAST (static code security), SCA (dependency vulnerabilities), ar container image CVE scan chole. Critical CVE thakle artifact registry te push e hoy na.
3. **Immutable Artifact Registry:** Image push howar somoy mutable tag noy, content-addressed **SHA-256 digest** (`image@sha256:...`) record kora hoy. Cloud registry access er jonno static secret key er bodole OIDC provider short-lived token issue kore.
4. **Environment Promotion (Build Once, Deploy Many):** Staging e exact shei `sha256` digest deploy hoy, automated smoke test ar API contract check chole, tarpor approval ba SLO check pass korle **exact same digest** Production e promote hoy — kono rebuild charai.

## 3. Deep Dive & Working Mechanism

### 3.1 Continuous Integration Principles & Trunk-Based Development

Continuous Integration shudhu GitHub Actions YAML file lekha noy — eta ekta engineering discipline. Panchta core principle chara CI tool install korleo apni "Continuous Integration Theater" paben:

1. **Keep the build green:** `main` branch broke hole new feature merge bondho kore shobar age fix ba revert kora highest priority. Broken trunk e onno developer ra branch katle failure multiply hoy.
2. **Fast feedback loop (under 10 minutes):** Pipeline 35 minute lagle developer context switch kore onno kaj e chole jay, failure fix korte 3 ghonta delay hoy. Target rakha uchit: lint under 1 minute, unit tests under 3 minutes, full PR check under 8 minutes.
3. **Deterministic, hermetic builds:** Lockfile (`package-lock.json`, `pnpm-lock.yaml`, `go.sum`) strictly enforce korte hoy (`npm ci`, `go build -mod=readonly`). Build machine er global state er upor depend korle build reproducible hoy na.
4. **Small batch sizes:** 2,000 line er giant PR review kora impossible, bug review te dhora pore na. 100–300 line er choto PR fast review hoy ar revert kora trivial.
5. **Test in a production-like clone:** Integration test e real PostgreSQL ba Redis container (service containers ba Testcontainers) use korun, in-memory SQLite mock diye PostgreSQL JSONB query test korle production e bug miss hoy.

#### Trunk-Based Development

Traditional **GitFlow** e `main`, `develop`, `release/*`, `hotfix/*`, ar week-long `feature/*` branch thake. Team size 8+ holei GitFlow merge queue ar rebase hell create kore.

**Trunk-Based Development** e sobai ekta single shared branch (`main`) e merge kore:

- **Short-lived feature branches:** Branch lifetime max 24–48 hours. Ekta boro feature 2 shoptaho lagle sheta choto choto non-breaking PR e bhag kore daily merge kora hoy.
- **Feature Flags & Branch by Abstraction:** Incomplete feature ke production user theke lukiye rakhar jonno code e runtime feature flag (`if flags.IsEnabled("new_checkout", userID)`) use kora hoy. Ete code daily integrate hoy, merge conflict zero hoy, ar release time e shudhu flag flip korlei feature on hoy.
- **Merge Queue:** Busy repo te (50+ PR/day) duto PR alada bhabe green hote pare kintu eksathe merge hole semantically break korte pare (semantic merge conflict). GitHub Merge Queue PR gulo ke sequential temporary merge commit e batch kore CI run kore — green holei `main` e fast-forward kore.

### 3.2 Anatomy of Pipeline Stages

Ekta mature backend service er pipeline 5 ta well-defined stage follow kore, jeikhane cheapest ar fastest check gulo shobar age chole (**fail-fast ordering**):

1. **Stage 1 — Lint, Format & Static Analysis (30s–90s):**
   - Formatter check (`prettier --check`, `gofmt -l`), linter (`eslint`, `golangci-lint`), ar strict typecheck (`tsc --noEmit`).
   - Cost almost zero, developer feedback instant.
2. **Stage 2 — Automated Testing Pyramid (1–5 min):**
   - **Unit tests:** Pure business logic, zero external network I/O, parallel execution.
   - **Integration tests:** Ephemeral Postgres/Redis containers spun up inside CI runner to verify SQL migrations, transactions, and queries.
   - **Contract tests:** OpenAPI ba Protobuf breaking-change check (`buf breaking`, `oasdiff`) jate downstream consumer break na hoy.
3. **Stage 3 — Immutable Build & Packaging (1–3 min):**
   - Multi-stage Docker build (builder stage compile kore, minimal distroless/alpine runtime image produce kore — detail [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) e ache).
   - Layer caching (Buildx registry cache ba GHA cache) use kore rebuild time 4 minute theke 35 second e namiye ana hoy.
   - Generate **SBOM (Software Bill of Materials)** in CycloneDX or SPDX format jate zero-day vulnerability (jemon Log4Shell) ashle 10 second e jana jay kon service affected.
4. **Stage 4 — Security Scanning (1–2 min):**
   - **Secrets scanning:** `gitleaks` ba `trufflehog` check kore kono API key commit hoyeche kina.
   - **SAST (Static Application Security Testing):** Semgrep ba CodeQL source code e SQL injection, SSRF, unsafe deserialization khoje.
   - **SCA (Software Composition Analysis):** Dependency tree te known CVE check (`npm audit`, `govulncheck`, Trivy fs scan).
   - **Container Image Scan:** Built OCI image scan kore OS package vulnerability (`CRITICAL`/`HIGH` with available fix) thakle pipeline fail koray. Supply chain security er deep dive [Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance) e dekhte paren.
5. **Stage 5 — Deploy & Verify (2–10 min):**
   - Database schema migration run (expand-and-contract pattern, detail [Schema Design & Migrations](/track-04-relational-databases/06-schema-design-and-migrations) e ache).
   - Artifact rollout (rolling, blue-green, ba canary — detail [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies) e ache).
   - Automated post-deploy smoke test ar Prometheus error-rate check.

### 3.3 GitHub Actions Execution Model & Internals

GitHub Actions event-driven DAG (Directed Acyclic Graph) execution engine hishebe kaj kore:

- **Workflow → Jobs → Steps:** Ekta workflow file (`.github/workflows/*.yml`) multiple `jobs` define kore. By default shob job **parallel** e alada clean ephemeral VM (runner) e chole. `needs: [lint, test]` diye dependency edge define kora hoy.
- **Concurrency Control:** Ekta PR e developer 2 minute e 3 ta commit push korle purono stale run cancel na korle runner queue jam hoye jay. PR workflow e `cancel-in-progress: true` use korun, kintu **production deploy workflow e `cancel-in-progress: false`** rakhun — mid-deploy cancel korle half-applied state toiri hoy!
- **Caching Strategy:** `actions/cache` ba `setup-node` / `setup-go` built-in cache lockfile hash (`hashFiles('**/package-lock.json')`) ke key hishebe use kore. Cache hit hole `npm ci` 65s theke 12s e neme ashe.
- **Matrix Builds:** Shudhu tokhon e matrix (`node-version: [20, 22]`) use korun jokhon apni public library ba multi-runtime tool ship korchen. Internal microservice e production runtime exact ekta version hole single target run kora faster ar cheaper.
- **Reusable Workflows (`workflow_call`):** 20 ta microservice thakle 20 bar 150-line YAML copy-paste korben na. Central platform repo te reusable workflow rakhun, jate security patch ba scanner upgrade 1 ta PR e shob service e apply hoy.

### 3.4 Artifact Versioning & Immutability

CI/CD er ekta golden rule: **Build Once, Deploy Many**. Code ekbar e compile ar package hobe, ar shei exact binary/container image protita environment e promote hobe.

Keno mutable tag (jemon `:latest`, `:staging`, `:prod`) dangerous?

Dhorun `api:prod` tag ke apni ajke v2.4.0 e point korlen. Kichu khon por v2.4.0 e memory leak dhora porlo, ar Kubernetes node scale-up hoye notun pod pull korte gelo. Jodi tag overwrite hoye thake ba cache mismatch hoy, cluster er ek node e v2.3.9 ar arek node e v2.4.0 cholte thakbe — ar emergency rollback e `api:prod` kon exact commit chilo sheta keu bolte parbe na.

**Best-practice versioning hierarchy:**

1. **Human-readable tags (metadata):**
   - SemVer tag (`v2.4.1`) release tracking er jonno.
   - Short Git SHA + timestamp (`sha-a1b2c3d`) commit traceability er jonno.
2. **Machine-enforced immutable digest (source of truth):**
   - OCI registry content-addressable hash: `123456789012.dkr.ecr.us-east-1.amazonaws.com/payments-api@sha256:9f86d081884c7d65...`.
   - Digest image er exact layer manifest hash kore. Keu registry te tag overwrite korleo digest change hobe na — cryptographic guarantee je staging e ja test hoyeche, production e bit-for-bit tai run hocche.
3. **Provenance Attestation (SLSA):**
   - Build system cryptographic signature (`cosign` ba GitHub `actions/attest-build-provenance`) attach kore ja prove kore ei digest kon exact Git commit ar kon CI workflow theke build hoyeche.

### 3.5 Environment Promotion Mechanics

Environment promotion mane code re-compile kora noy — immutable artifact digest ke lower environment theke higher environment e move kora:

- **Artifact vs Config Separation (Twelve-Factor App):** Docker image er bhitore kakhono `prod.env` ba database URL bake korben na. Image completely environment-agnostic thake; runtime e Kubernetes ConfigMap, Secrets Manager, ba environment variables inject hoy.
- **Promotion Flow (`dev` → `staging` → `production`):**
  1. `main` e merge hole CI build + scan kore digest produce kore, auto-deploy hoy `staging` e.
  2. `staging` e automated E2E smoke test, synthetic transaction, ar latency check chole.
  3. **Promotion Gate:** GitHub Environments protection rules diye `production` environment e required reviewer (regulated domain jemon FinTech e separation of duties er jonno), wait timer, ba automated SLO error-budget check ([SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)) bosano jay.
  4. **GitOps Promotion Alternative:** Direct `kubectl apply` er bodole CI shudhu GitOps config repo te `values-prod.yaml` er image digest update kore PR/commit kore, ar Argo CD cluster reconcile kore. GitOps internals [Infrastructure as Code & GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops) e detail cover kora hoyeche.

### 3.6 Pipeline Security: OIDC Federation & Supply Chain Hardening

CI/CD pipeline attacker der jonno **crown jewel target** — karon pipeline er kache source code, build artifacts, ar production cloud deploy permission thake.

Purono anti-pattern chilo: AWS IAM user banano, long-lived `AWS_ACCESS_KEY_ID` ar `AWS_SECRET_ACCESS_KEY` generate kore GitHub Secrets e save kora. Problem holo:

- Static key rotate korte engineers bhule jay (bochorer por bochor same key thake).
- Ekta compromised dependency ba malicious PR log e secret leak korle attacker unlimited time er jonno prod access peye jay.
- Same key staging, prod, ar PR build sob jaigay reuse hoy (blast radius huge).

**Modern Solution — OIDC Workload Identity Federation:**

GitHub Actions built-in OIDC Identity Provider (IdP) run kore. Cloud provider (AWS IAM, GCP Workload Identity Federation, Azure Federated Credentials) GitHub er public JWKS key trust kore.

```mermaid
sequenceDiagram
    participant Runner as "GitHub Actions Runner"
    participant GHOIDC as "GitHub OIDC Provider"
    participant AWSSTS as "AWS STS / IAM"
    participant ECR_EKS as "AWS ECR & EKS"

    Runner->>GHOIDC: Request signed OIDC JWT (aud=sts.amazonaws.com)
    GHOIDC-->>Runner: Return short-lived JWT (repo, env, ref, sha claims)
    Runner->>AWSSTS: AssumeRoleWithWebIdentity(RoleArn, JWT)
    AWSSTS->>AWSSTS: Verify JWT signature against GitHub JWKS
    AWSSTS->>AWSSTS: Check Trust Policy (repo + environment=production)
    AWSSTS-->>Runner: Return temporary STS credentials (TTL 15 min)
    Runner->>ECR_EKS: Push image digest / Deploy with temp credentials
    ECR_EKS-->>Runner: Success (credentials auto-expire after job)
```

Ei flow te **zero static secrets** store korte hoy! Protita job shudhu tar nijer scoped IAM role assume korte pare:
- `staging` job shudhu `arn:aws:iam::111122223333:role/ci-deploy-staging` assume korte parbe.
- `production` job er JWT claim e `sub: repo:acme/payments-api:environment:production` thaklei keu `ci-deploy-prod` role pabe — kono feature branch ba fork PR kokhonoi prod role assume korte parbe na.

**Additional Pipeline Hardening Rules (Mandatory in 2025+):**

1. **Least-Privilege `GITHUB_TOKEN`:** Workflow top level e `permissions: contents: read` set korun; shudhu specific job e ja dorkar (jemon `id-token: write`, `packages: write`) tai grant korun.
2. **Pin Third-Party Actions to Full 40-char Commit SHA:** `uses: some-org/action@v2` mutable tag — maintainer account hijack hole `v2` tag malicious code e point korte pare (exactly what happened in the March 2025 `tj-actions/changed-files` supply-chain incident). Tai always pin korun: `uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2`.
3. **Avoid `pull_request_target` with Untrusted Checkout:** Public ba fork-enabled repo te `pull_request_target` base branch er secrets access pay. Okhane PR head code checkout kore `npm install` chalano mane RCE (Remote Code Execution) + secret theft.
4. **Script Injection Prevention:** Untrusted PR title, branch name, ba commit message direct shell command e interpolate korben na — always `env:` variable diye pass korun jate shell metacharacter execute na hoy.
5. **Secrets Management:** Runtime application secrets (DB password, Stripe key) CI env var e na rekhe cloud secrets manager (AWS Secrets Manager, HashiCorp Vault) theke runtime e fetch korun — detail [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management) e ache.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production GitHub Actions CI/CD Workflow (OIDC + Immutable Digest Promotion)

Nicher `.github/workflows/ci-cd.yml` file ta ekta real-world Node.js/TypeScript microservice er complete pipeline dekhay: parallel lint + integration test, pinned action SHAs, least-privilege permissions, Trivy CVE scan, OIDC AWS auth, immutable `sha256` digest output, ar staging → production promotion.

```yaml
name: CI/CD Payments API

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]

# Default to minimal read-only permissions across all jobs
permissions:
  contents: read

# Cancel stale PR runs, never cancel in-flight main deployments
concurrency:
  group: ci-cd-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

env:
  AWS_REGION: us-east-1
  ECR_REPOSITORY: payments-api
  NODE_VERSION: "20.18.1"

jobs:
  lint-and-typecheck:
    name: Lint & Typecheck
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Setup Node.js with npm cache
        uses: actions/setup-node@39370e3970a6d050c480ffad7ff0ed4d3fdee5af # v4.1.0
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - name: Install dependencies deterministically
        run: npm ci --ignore-scripts

      - name: Run ESLint and TypeScript check
        run: |
          npm run lint
          npm run typecheck

  test-integration:
    name: Unit & Postgres Integration Tests
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_USER: ci_user
          POSTGRES_PASSWORD: ci_password
          POSTGRES_DB: payments_test
        ports:
          - 5432:5432
        options: >-
          --health-cmd="pg_isready -U ci_user -d payments_test"
          --health-interval=5s
          --health-timeout=5s
          --health-retries=10
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Setup Node.js
        uses: actions/setup-node@39370e3970a6d050c480ffad7ff0ed4d3fdee5af # v4.1.0
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - name: Install dependencies
        run: npm ci --ignore-scripts

      - name: Run migrations and test suite
        env:
          DATABASE_URL: postgres://ci_user:ci_password@127.0.0.1:5432/payments_test
        run: |
          npm run db:migrate
          npm test -- --ci --coverage

  build-scan-push:
    name: Build, Scan & Push Immutable Image
    needs: [lint-and-typecheck, test-integration]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    permissions:
      contents: read
      id-token: write       # Required for OIDC JWT issuance
      security-events: write
      attestations: write   # Required for SLSA build provenance
    outputs:
      image_uri: ${{ steps.emit.outputs.image_uri }}
      git_sha: ${{ github.sha }}
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Configure AWS credentials via OIDC (no static keys)
        uses: aws-actions/configure-aws-credentials@e3dd6a429d7300a6a4c196c26e071d42e0343502 # v4.0.2
        with:
          role-to-assume: ${{ vars.AWS_CI_BUILD_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 900 # 15-minute short-lived session

      - name: Login to Amazon ECR
        id: login-ecr
        uses: aws-actions/amazon-ecr-login@062b18b96a7aff071d4dc91bc00c4c1a7945b076 # v2.0.1

      - name: Setup Docker Buildx
        uses: docker/setup-buildx-action@c47758b77c9736f4b2ef4073d4d51994fabfe349 # v3.7.1

      - name: Build local image for pre-push vulnerability scan
        uses: docker/build-push-action@2cdde995de11925a030ce8070c3d77a54ff2b830 # v6.9.0
        with:
          context: .
          load: true
          tags: local-scan:${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            GIT_SHA=${{ github.sha }}

      - name: Scan image for CRITICAL/HIGH CVEs with Trivy
        uses: aquasecurity/trivy-action@6c175e9c408446c506b82442006684f840033828 # v0.28.0
        with:
          image-ref: local-scan:${{ github.sha }}
          format: table
          exit-code: "1"
          ignore-unfixed: true
          severity: CRITICAL,HIGH

      - name: Push immutable image to ECR and capture SHA-256 digest
        id: push
        uses: docker/build-push-action@2cdde995de11925a030ce8070c3d77a54ff2b830 # v6.9.0
        with:
          context: .
          push: true
          tags: |
            ${{ steps.login-ecr.outputs.registry }}/${{ env.ECR_REPOSITORY }}:sha-${{ github.sha }}
          cache-from: type=gha

      - name: Emit immutable digest URI for downstream environments
        id: emit
        run: |
          IMAGE_URI="${{ steps.login-ecr.outputs.registry }}/${{ env.ECR_REPOSITORY }}@${{ steps.push.outputs.digest }}"
          echo "image_uri=${IMAGE_URI}" >> "$GITHUB_OUTPUT"

  deploy-staging:
    name: Deploy to Staging
    needs: [build-scan-push]
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    environment:
      name: staging
      url: https://staging-api.example.com
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Assume Staging Deploy Role via OIDC
        uses: aws-actions/configure-aws-credentials@e3dd6a429d7300a6a4c196c26e071d42e0343502 # v4.0.2
        with:
          role-to-assume: ${{ vars.AWS_STAGING_DEPLOY_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 900

      - name: Deploy exact digest to EKS staging cluster
        env:
          IMAGE_URI: ${{ needs.build-scan-push.outputs.image_uri }}
        run: |
          aws eks update-kubeconfig --name staging-cluster --region "$AWS_REGION"
          kubectl -n payments set image deployment/payments-api api="$IMAGE_URI"
          kubectl -n payments rollout status deployment/payments-api --timeout=300s

      - name: Run automated smoke and version verification
        env:
          TARGET_URL: https://staging-api.example.com/healthz
          EXPECTED_SHA: ${{ needs.build-scan-push.outputs.git_sha }}
        run: npx tsx scripts/verify-release.ts

  deploy-production:
    name: Promote Exact Digest to Production
    needs: [build-scan-push, deploy-staging]
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    environment:
      name: production   # Protected in GitHub Settings with Required Reviewers
      url: https://api.example.com
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2

      - name: Assume Production Deploy Role via OIDC
        uses: aws-actions/configure-aws-credentials@e3dd6a429d7300a6a4c196c26e071d42e0343502 # v4.0.2
        with:
          role-to-assume: ${{ vars.AWS_PROD_DEPLOY_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 900

      - name: Promote exact verified digest to EKS production cluster
        env:
          IMAGE_URI: ${{ needs.build-scan-push.outputs.image_uri }}
        run: |
          aws eks update-kubeconfig --name prod-cluster --region "$AWS_REGION"
          kubectl -n payments set image deployment/payments-api api="$IMAGE_URI"
          kubectl -n payments rollout status deployment/payments-api --timeout=300s

      - name: Run post-deploy production smoke verification
        env:
          TARGET_URL: https://api.example.com/healthz
          EXPECTED_SHA: ${{ needs.build-scan-push.outputs.git_sha }}
        run: npx tsx scripts/verify-release.ts
```

**Keno ei workflow production-grade?**
- **Zero static secrets:** `AWS_CI_BUILD_ROLE_ARN` ba deploy role ARN public metadata (`vars.*`), secret noy — authentication purotai 15-minute OIDC JWT diye hoy.
- **Scan before push:** Image push korar agei `local-scan` Trivy diye check hoy — vulnerable image kokhonoi ECR e dhoke na.
- **Immutable promotion:** `deploy-staging` ar `deploy-production` duto job e `build-scan-push` er exact `image_uri` (`registry/repo@sha256:...`) receive kore. Production e kono rebuild hoy na.
- **`npm ci --ignore-scripts`:** Supply-chain defense — malicious package er `postinstall` script CI runner e blindly run korte parbe na.

---

### Example 2: Scoped AWS IAM OIDC Trust Policy (Terraform)

OIDC setup korar somoy shobcheye boro bhul holo overly broad `sub` wildcard (`repo:acme/*`) dewa. Niche Terraform configuration dekhacche kivabe `production` deploy role ke strictly ekta repo ar ekta protected GitHub Environment e lock korte hoy.

```hcl
# 1. Register GitHub Actions as a trusted OIDC Identity Provider (once per AWS account)
resource "aws_iam_openid_connect_provider" "github_actions" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # AWS automatically validates GitHub's root CA chain, thumbprint kept for compatibility
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

# 2. Strict trust policy: ONLY the protected "production" environment of one repo can assume this role
data "aws_iam_policy_document" "github_prod_trust" {
  statement {
    sid     = "AllowGitHubProductionEnvironmentOnly"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github_actions.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Exact match (NOT StringLike with wildcard) prevents feature branches or forks from assuming prod role
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:acme-corp/payments-api:environment:production"]
    }
  }
}

resource "aws_iam_role" "prod_deployer" {
  name                 = "ci-deploy-payments-prod"
  assume_role_policy   = data.aws_iam_policy_document.github_prod_trust.json
  max_session_duration = 3600 # Hard cap: 1 hour max even if caller requests more

  tags = {
    Service   = "payments-api"
    ManagedBy = "terraform"
  }
}

# 3. Least-privilege inline policy: only describe EKS cluster (RBAC inside EKS scopes namespace access)
data "aws_iam_policy_document" "prod_deployer_permissions" {
  statement {
    sid       = "AllowDescribeProdClusterOnly"
    effect    = "Allow"
    actions   = ["eks:DescribeCluster"]
    resources = ["arn:aws:eks:us-east-1:111122223333:cluster/prod-cluster"]
  }
}

resource "aws_iam_role_policy" "prod_deployer_policy" {
  name   = "eks-describe-prod-only"
  role   = aws_iam_role.prod_deployer.id
  policy = data.aws_iam_policy_document.prod_deployer_permissions.json
}
```

**Keno ei Terraform pattern critical?**
Ekhane `StringEquals` diye exact `repo:acme-corp/payments-api:environment:production` enforce kora hoyeche. GitHub Settings e `production` environment e **Required Reviewers** ar **Deployment branch policy (`main` only)** on thakle, kono rogue PR ba staging job kokhonoi AWS STS theke production credential pabe na.

---

### Example 3: Post-Deploy Release Verification Gate (TypeScript)

`kubectl rollout status` green howa mane shudhu pod `Running` state e esheche — tar mane ei noy je traffic properly serve hocche ba expected commit live hoyeche. Nicher TypeScript script ta promotion gate hishebe live `/healthz` endpoint poll kore, HTTP 200, exact `gitSha` match, ar database readiness verify kore explicit timeout ar retry shoho.

```ts
// scripts/verify-release.ts
// Run via: TARGET_URL=https://staging-api.example.com/healthz EXPECTED_SHA=<sha> npx tsx scripts/verify-release.ts

interface HealthResponse {
  readonly status: "ok" | "degraded" | "down";
  readonly gitSha: string;
  readonly checks: {
    readonly database: "up" | "down";
    readonly redis: "up" | "down";
  };
}

const MAX_ATTEMPTS = 12;
const RETRY_DELAY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 4_000;

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchHealth(url: string): Promise<HealthResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", "Cache-Control": "no-cache" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Health endpoint returned HTTP ${response.status}`);
    }

    return (await response.json()) as HealthResponse;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyRelease(): Promise<void> {
  const targetUrl = requireEnv("TARGET_URL");
  const expectedSha = requireEnv("EXPECTED_SHA");

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const payload = await fetchHealth(targetUrl);

      const isHealthy =
        payload.status === "ok" &&
        payload.checks.database === "up" &&
        payload.checks.redis === "up";
      const shaMatches = payload.gitSha === expectedSha;

      if (isHealthy && shaMatches) {
        console.log(
          `[PASS] Verified live release at ${targetUrl} (gitSha=${payload.gitSha}, attempt=${attempt}/${MAX_ATTEMPTS})`,
        );
        return;
      }

      console.warn(
        `[WAIT] Attempt ${attempt}/${MAX_ATTEMPTS}: status=${payload.status}, liveSha=${payload.gitSha}, expectedSha=${expectedSha}`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[RETRY] Attempt ${attempt}/${MAX_ATTEMPTS} failed: ${message}`);
    }

    if (attempt < MAX_ATTEMPTS) {
      await sleep(RETRY_DELAY_MS);
    }
  }

  throw new Error(
    `Release verification failed after ${MAX_ATTEMPTS} attempts for ${targetUrl} (expected gitSha=${expectedSha})`,
  );
}

verifyRelease().catch((err: unknown) => {
  console.error("[FAIL]", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
```

**Kivabe eta production outage bachay?**
- Load balancer cache ba stale ingress target er karone purono version serve hote thakle `payload.gitSha !== expectedSha` sathe sathe dhora pore.
- `AbortController` er strict 4-second timeout prevent kore hung TCP connection er karone CI job 15 minute dhore stuck hoye thaka.
- Non-zero exit code (`process.exit(1)`) staging job ke fail koray, fole `deploy-production` job automatically block hoye jay.

## 5. System Designer's Trade-offs

Branching model ar CI/CD execution strategy choose kora direct impact fele team velocity, deployment safety, ar operational overhead er upor.

### Branching & Delivery Model Comparison

| Dimension | Trunk-Based Development | GitHub Flow | GitFlow | GitOps Pull-Based CD |
|---|---|---|---|---|
| **Branch Lifetime** | Hours to 1–2 days max | 1–5 days (short feature branches) | Weeks (`develop`, `release/*`, `hotfix/*`) | Same as Trunk-Based / GitHub Flow for app code; dedicated config repo |
| **Release Frequency** | Multiple times per day (Continuous) | Daily to weekly | Weekly to monthly scheduled trains | Continuous reconciliation every 1–3 minutes |
| **Merge Conflict Risk** | Very low (small frequent merges) | Low to moderate | High (long-lived branches diverge) | Very low for app; declarative diffs for manifests |
| **Prerequisite Maturity** | High (fast CI, feature flags, automated tests) | Medium (PR reviews, basic CI) | Low (manual QA cycles tolerated) | High (Kubernetes, Argo CD/Flux, immutable artifacts) |
| **Best Fit** | SaaS backends, high-velocity web APIs | Small-to-mid startups (2–15 devs) | Versioned packaged software (mobile SDKs, on-prem appliances) | Multi-cluster Kubernetes platforms with strict audit trails |

### Push-Based CI/CD vs Pull-Based GitOps CD

- **Push-Based CD (jemon GitHub Actions direct `kubectl` / ECS deploy):**
  - **When to use:** Small-to-medium teams (under 30 engineers), single cloud region, serverless/ECS/Cloud Run deployments, ba jokhon fast setup ar single UI te build + deploy logs dekha priority hoy.
  - **When NOT to use:** 50+ microservices across multiple Kubernetes clusters jekhane CI runner ke private VPC er bhitore cluster API access dewa security risk create kore.
  - **Pros:** Simple setup, zero extra cluster operator maintain korte hoy na, linear debugging (ekta workflow run e build theke deploy porjonto sob log).
  - **Cons:** CI runner er network reachability lagbe private cluster porjonto; manual `kubectl edit` korle configuration drift detect hoy na.
  - **Alternatives:** Pull-based GitOps (Argo CD, Flux CD) jekhane cluster er bhitore thaka controller Git repo watch kore pull kore — CI runner er kache cluster credentials e lage na.

### Managed CI Runners vs Self-Hosted Runners

- **When to use Managed Runners (GitHub-hosted / GitLab SaaS):** 90% team er default choice — zero VM patching, clean ephemeral environment per job, elastic concurrency.
- **When NOT to use Managed Runners:** Heavy Rust/C++ monorepo build jekhane 32-core NVMe cache lage, GPU ML test suite, ba strict data-residency requirement jekhane build private VPC er baire jete parbe na.
- **Pros (Self-hosted):** 3x–5x cheaper at high build volume (100k+ minutes/month), direct private network access, custom hardware (ARM64/GPU).
- **Cons (Self-hosted):** Persistent runner reuse korle cross-job secret leakage risk (always use ephemeral auto-scaling runners like Kubernetes Actions Runner Controller), maintenance overhead.
- **Alternatives:** Managed high-spec third-party runners (Buildjet, Depot, RunsOn, Blacksmith) jara ephemereal AWS spot/bare-metal VM e 2x faster build dey self-hosting er ops burden charai.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Mutable `:latest` Docker Tag Breaking Emergency Rollback

- **Symptom:** Production e new deploy er por 5xx error spike korlo. On-call engineer Kubernetes deployment restart korlo ba purono manifest re-apply korlo, kintu broken version e run hote thaklo — rollback holo na.
- **Root cause:** Manifest e `image: payments-api:latest` (ba `:prod`) use kora hoyechilo. CI purono `:latest` tag overwrite kore diyeche, tai cluster purono working binary ar khuje pacche na.
- **Fix:** Always immutable content digest (`image@sha256:...`) deploy korun. Tag shudhu human debugging er jonno rakhun (`sha-a1b2c3d`, `v1.8.2`), ar registry te **Tag Immutability** setting enable korun (AWS ECR e built-in toggle ache).

### Pitfall 2: Rebuilding Artifacts Per Environment ("Passed Staging, Crashed in Prod")

- **Symptom:** Staging e shob integration ar load test 100% green, kintu 20 minute pore production deploy korar sathe sathe container crash loop e pore gelo (`TypeError: ... is not a function`).
- **Root cause:** `deploy-staging` ar `deploy-production` alada kore `docker build` chalieche. Ei 20 minute er moddhe ekta unpinned transitive npm dependency minor patch publish koreche ba base Alpine image update hoyeche.
- **Fix:** Strict **Build Once, Deploy Many** enforce korun. Ekta upstream `build` job immutable `sha256` digest output korbe; `staging` ar `production` job shudhu shei exact digest reference kore deploy korbe, runtime config inject kore.

### Pitfall 3: Overly Broad OIDC Trust Policy Exposing Production Role

- **Symptom:** Security audit e dhora porlo je ekta junior developer er unreviewed feature branch PR staging ar production AWS IAM role assume korte parche.
- **Root cause:** Terraform IAM trust policy te `StringLike` condition e `repo:acme-corp/payments-api:*` dewa hoyechilo. Wildcard `*` mane jekono branch, jekono PR, jekono workflow run prod role assume korte parbe.
- **Fix:** Production role er trust policy te `StringEquals` diye exact `repo:org/repo:environment:production` match enforce korun, ar GitHub Environment e `main` branch protection + required reviewers enable korun.

### Pitfall 4: Unpinned Third-Party Actions & `pull_request_target` Injection

- **Symptom:** External fork theke ekta innocent-looking typo fix PR ashlo, ar 5 minute er moddhe organization er npm publish token ba Slack webhook exfiltrate hoye gelo.
- **Root cause:** Workflow e `on: pull_request_target` use kore PR er untrusted head commit checkout kore `npm test` chalano hoyechilo — fole attacker malicious `package.json` script diye base repo er secrets read kore niyeche. Ar third-party actions mutable `@v3` tag e chilo.
- **Fix:** Fork PR e `on: pull_request` use korun (ja read-only token pay ar secrets pay na). Protita third-party action full 40-char commit SHA te pin korun ar Dependabot/Renovate diye SHA updates automate korun.

### Pitfall 5: Slow, Flaky 45-Minute Pipelines Killing Trunk-Based Development

- **Symptom:** Engineers PR merge korar age 45 minute wait korte birokto hoye "Re-run failed jobs" button click korte thake, boro boro 1,500-line PR batch kore, ar flaky test ignore kora shuru kore.
- **Root cause:** Shob E2E browser test, un-cached Docker build, ar sequential integration test ekta single monolithic job e run hocche. Shared staging DB test data collision korche.
- **Fix:** Test suite ke shard kore parallel jobs e chalun, Docker Buildx + dependency caching enable korun (target: PR feedback under 8 minutes), isolated ephemeral DB container per run use korun, ar flaky test dhora porle 24 hour er moddhe quarantine or fix korun.

---

### 1-Minute Cheat Sheet

- **CI vs CD:** CI continuously integrates small verified commits into `main`; Continuous Delivery keeps every commit deployable; Continuous Deployment auto-pushes green commits to production.
- **Trunk-Based Development:** Keep feature branches under 24–48 hours, merge daily into `main`, and hide incomplete work behind runtime feature flags instead of long-lived GitFlow branches.
- **Fail-Fast Stage Order:** Run cheapest checks first (Lint/Typecheck → Unit/Integration Tests → Build → Security Scan → Deploy) so broken PRs fail within 60–90 seconds.
- **Build Once, Deploy Many:** Compile and build the OCI container image exactly once, capture its immutable `sha256` digest, and promote that exact digest from `staging` to `production`.
- **Never Deploy `:latest`:** Mutable tags break reproducibility and emergency rollbacks; enable registry tag immutability and deploy by digest.
- **Zero Static Cloud Keys:** Replace long-lived AWS/GCP/Azure IAM keys with **OIDC workload identity federation** issuing 15-minute short-lived STS tokens scoped to exact `repo:org/name:environment:prod`.
- **Harden Every Workflow:** Set default `permissions: contents: read`, pin third-party actions to full 40-char commit SHAs, and never run untrusted PR code inside `pull_request_target`.
- **Concurrency Safety:** Set `cancel-in-progress: true` for PR validation pipelines to save compute, but strictly `cancel-in-progress: false` for deployment pipelines to avoid half-applied states.
- **Verify Live Behavior, Not Just Pod Status:** Pair rollout checks with automated post-deploy smoke tests that validate HTTP 200, dependency readiness, and exact live `gitSha` match.
- **Target Metrics (DORA):** Keep PR CI feedback under 8–10 minutes, deploy in small batches daily, and track Lead Time for Changes, Change Failure Rate, and MTTR to continuously tune the pipeline.
