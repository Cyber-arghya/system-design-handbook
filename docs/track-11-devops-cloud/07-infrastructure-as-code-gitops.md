---
title: "Infrastructure as Code & GitOps"
description: "Declarative infrastructure with Terraform state, locking, modules, drift detection, policy as code, GitOps via Argo CD and Flux, and environment parity."
---

# Infrastructure as Code & GitOps

> Production server manual click kore configure korle 6 mash por keu janbe na kon firewall rule keno deya hoyechilo — ei module e shikhben kivabe Terraform, Policy as Code, ar GitOps diye repeatable, auditable, self-healing infrastructure banano jay.

**Prerequisites:** [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) · [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts) · [Kubernetes in Production](/track-11-devops-cloud/04-kubernetes-in-production) · [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines) · [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)

## 1. Core Intuition & Problem Statement

Dhorun apnar startup e ekta e-commerce platform cholche. Prothome ekjon senior engineer AWS console e dhuke click kore ekta VPC, duita subnet, ekta RDS PostgreSQL instance, ar tin-ta EC2 server banayechen. Ei approach ke bole **ClickOps**. Choto team e prothom 2 mash eta fast lage, kintu 6 mash por jokhon traffic 10x bere jay ar apnake onno AWS region e disaster recovery environment spin up korte hoy, tokhon real nightmare shuru hoy.

Keu mone rakhte pare na kon security group e port 5432 open kora hoyechilo, kon IAM role e s3 write permission deya ache, ba staging er PostgreSQL version 16.2 ar production er version 15.6 keno. Manual debugging er shomoy ekjon engineer production server e SSH kore ekta kernel parameter change korechilen, ar seta kono documentation e nei. Ei dhoroner unique, irreproducible server ke industry te bole **Snowflake Server**.

Ekta simple analogy bhabun: **Restaurant Recipe vs. Chef er Memory**.
- ClickOps holo chef er mathay thaka ekta secret recipe — chef chuti te gele ba company chere dile ranna ar same taste hoy na.
- **Infrastructure as Code (IaC)** holo ekta exact, version-controlled blueprint — jotobar run korben, exact same kitchen ar exact same dish produce korbe.
- **GitOps** holo ekjon tireless kitchen supervisor je proti 3 minute por por check kore actual dish ta recipe r sathe 100% match korche kina — keu hothat salt beshi dile ba manual edit korle supervisor automatically seta recipe onujayi fix kore dey.

IaC ar GitOps chara production system e char-ta boro jinish bhenge jay:
1. **Slow Disaster Recovery:** Manual console clicking diye ekta 80-resource production stack rebuild korte 6 theke 12 ghonta lage, ar human error er probability pray 100%. IaC diye same stack 12 theke 18 minute e exact replica hishebe launch kora jay (details in [High Availability & Disaster Recovery](/track-14-reliability-sre/04-high-availability-disaster-recovery)).
2. **Configuration Drift:** Staging e test pass korlo kintu production e crash korlo, karon staging ar production er IAM policy, TLS cipher, ba Kubernetes resource limit 3 mash dhore aste aste alada hoye geche.
3. **Zero Auditability & Broken Compliance:** SOC 2 ba PCI-DSS audit e auditor jokhon jiggesh kore *"14 tarikh rate production database er public access ke on korechilo?"*, ClickOps e CloudTrail log khujte ghonta par hoye jay. Git-backed IaC e prottek change ekta signed Pull Request, code review, ar commit hash er moddhe thake.
4. **High Blast Radius & Fear of Change:** Infrastructure touch korte team bhoy pay, tai security patch ar Kubernetes version upgrade mash er por mash delay hoy.

Real-world e Stripe, Shopify, Netflix, ar prottek modern cloud-native team duita complementary layer e infrastructure manage kore: **Terraform (or OpenTofu)** diye cloud foundational primitives (VPC, IAM, RDS, EKS cluster, S3 bucket) provision kora hoy, ar **GitOps (Argo CD ba Flux)** diye Kubernetes er bhetore application workload, Helm chart, network policy, ar config continuously reconcile kora hoy.

## 2. Architecture & Visual Diagram

Modern production platform e **Cloud Provisioning (IaC)** ar **Cluster Workload Delivery (GitOps)** eksathe kivabe kaj kore, sheta niche diagram e dekhano holo. Notice korun je human engineer kokhono production AWS console ba production `kubectl apply` directly chalay na — sob change Git repository r maddhome flow kore.

```mermaid
flowchart LR
    Dev["Engineer (PR)"] --> GitInfra["Infra Git Repo (Terraform)"]
    Dev --> GitApps["GitOps Repo (K8s Manifests)"]

    subgraph TerraformPipeline["Layer 1: Cloud IaC Pipeline"]
        GitInfra --> CIPlan["CI Plan + Policy Gate"]
        CIPlan --> PolicyCheck["Policy as Code (OPA / Checkov)"]
        PolicyCheck --> PRReview["Peer Review + Approval"]
        PRReview --> TFApply["Terraform Apply"]
        TFApply <--> StateBackend["Remote State (S3 + State Lock)"]
        TFApply --> CloudAPI["Cloud Provider API (AWS / GCP)"]
    end

    subgraph GitOpsLoop["Layer 2: Kubernetes GitOps Loop"]
        GitApps --> Controller["GitOps Controller (Argo CD / Flux)"]
        Controller --> Admission["Admission Policy (Kyverno / OPA)"]
        Admission --> K8sAPI["Kubernetes API Server"]
        K8sAPI --> LiveCluster["Live Cluster Workloads"]
        LiveCluster -. "Drift Detection (Every 3m)" .-> Controller
    end

    CloudAPI --> LiveCluster
```

### Architecture Walkthrough

1. **Two-Layer Separation of Concerns:** Foundational cloud resources (VPC, NAT Gateway, EKS control plane, RDS PostgreSQL, KMS keys) slow-changing ar high-blast-radius — egulo **Layer 1** e Terraform diye managed hoy. Application Deployments, Ingress routes, ConfigMaps, ar HPA rules dine 20-50 bar change hoy — egulo **Layer 2** e GitOps controller diye continuously sync hoy.
2. **Shift-Left Policy Gate:** Terraform plan generate howar sathe sathe **Policy as Code** engine (OPA Conftest ba Checkov) JSON plan inspect kore. Kono S3 bucket public thakle ba EBS volume unencrypted thakle PR merge howar agei CI pipeline block kore dey.
3. **Remote State & Locking:** `terraform apply` cholakalin remote backend (Amazon S3 native lockfile ba DynamoDB lock table) ekta distributed lock acquire kore, jate duijon engineer ba duita CI job eksathe same state corrupt na kore.
4. **Pull-Based Reconciliation:** Layer 2 te CI pipeline production Kubernetes cluster er admin credential rakhe na. Borong cluster er bhetore thaka **Argo CD** ba **Flux** controller GitOps repo poll kore (or Git webhook receive kore), desired state er sathe live cluster state compare kore, ar drift paoa matro automatically self-heal kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Declarative vs. Imperative Infrastructure

Infrastructure automation e duita fundamental paradigm ache:

- **Imperative (How to do it):** Apni exact step-by-step command likhen — *"Prothome VPC banao, tarpor subnet banao, tarpor security group add koro, tarpor 3-ta EC2 instance launch koro."* Bash script, AWS CLI script, ba raw Ansible task list er beshirbhag imperative. Problem holo **idempotency** maintain kora kothin: script ta second bar run korle ki duplicate EC2 instance toiri hobe, naki error throw korbe? Ar 3-ta server theke 2-ta te scale down korte hole apnake alada teardown logic likhte hoy.
- **Declarative (What the end state should be):** Apni shudhu desired end state describe koren — *"Amar `count = 3` web server chai, port 443 open thakbe, ar PostgreSQL 16.4 multi-AZ thakbe."* Tool (Terraform, Kubernetes, CloudFormation) nijei current state inspect kore, desired state er sathe diff ber kore, ar minimal API call sequence calculate kore target state e pouchay.

Declarative approach er largest advantage holo **Dependency Graph (DAG) resolution**. Terraform HCL file e resource gulo je kono order e likhle o, engine implicit reference (`aws_vpc.main.id`) analyze kore ekta Directed Acyclic Graph banay. Independent resource gulo parallel e create hoy (default parallelism `10`), ar dependent resource gulo exact topological order e create (and reverse order e destroy) hoy.

### 3.2 Terraform Internals: Providers, State, Locking, Modules & Workspaces

Terraform core binary nije AWS, GCP, ba Cloudflare er API jane na. Architecture ta plugin-based:

1. **Providers:** Provider holo ekta compiled Go binary je gRPC er maddhome Terraform Core er sathe kotha bole. Jokhon apni `terraform init` chalan, Terraform `.terraform.lock.hcl` file check kore exact provider version ar SHA-256 cryptographic hash verify kore download kore — jate team er sobar machine ar CI runner e exact same provider version chole.
2. **State File (`terraform.tfstate`):** Declarative tool er jonno **State** holo single source of truth mapping — apnar HCL code er logical name (`aws_db_instance.orders`) kon real cloud resource ID (`db-09a8f1c2d3`) er sathe linked, sheta state file e JSON format e stored thake. State file e attribute metadata, resource dependencies, ar performance er jonno cached cloud properties thake.
   - **Security warning:** State file e sensitive values (database password, TLS private key, API token) **plaintext** e thake even if variable `sensitive = true` mark kora thake! Tai `terraform.tfstate` kokhono Git e commit kora jabe na; eta always encrypted remote backend e (S3 with SSE-KMS, versioning enabled, public access blocked) rakhte hoy (see [Object Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3) and [Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
3. **State Locking:** Dhorun Engineer A ar Engineer B eksathe `terraform apply` chalalo. Lock na thakle duita process e same state read kore overwrite korbe — ekjoner resource orphaned hoye jabe (split-brain state corruption). Distributed locking (concept covered in [Leader Election & Distributed Locks](/track-09-distributed-systems/06-leader-election-distributed-locks)) ei race condition prevent kore.
   - **2025+ Best Practice:** Age AWS S3 backend e lock korar jonno alada [DynamoDB](/track-06-nosql-specialized-stores/02-key-value-stores-dynamodb) table lagto (`dynamodb_table`). Terraform `1.10+` e S3 native conditional writes (`If-None-Match`) use kore **`use_lockfile = true`** built-in locking support esheche — extra DynamoDB table maintain korar dorkar nei, cost o zero.
4. **Execution Lifecycle (4 Phases):**
   - `init`: Backend initialize kore, provider binary download kore, child modules fetch kore.
   - `refresh` (plan er bhetore automatically hoy): Cloud API call kore live state read kore ar state file er sathe compare kore. Large state (500+ resources) e refresh 2-4 minute lagte pare ar cloud API rate limit hit korte pare.
   - `plan`: Desired config, refreshed live state, ar dependency graph compare kore ekta immutable execution plan (`.tfplan`) generate kore — `+ create`, `~ update in-place`, `-/+ destroy and replace`.
   - `apply`: Saved `.tfplan` execute kore exact API calls run kore ar updated state remote backend e write kore.
5. **Modules (DRY Infrastructure):** Module holo reusable infrastructure package (e.g., `modules/rds-postgres`, `modules/eks-cluster`). Production team gulo internal module registry (Git tags like `?ref=v2.4.1`) use kore jate app developer der VPC subnet CIDR, KMS key rotation, ba backup retention window nije theke likhte na hoy. Always **pin module versions** to immutable Git tags or commit SHAs, never `main` branch.
6. **Workspaces vs. Directory Isolation:** Terraform Workspaces (`terraform workspace select prod`) same code diye multiple state files manage kore. Kintu production e **CLI Workspaces er cheye Directory/Folder Isolation** (`envs/dev`, `envs/staging`, `envs/prod`) onek beshi safe. Keno?
   - Workspace e bhul kore `prod` workspace selected thakle ekta command e prod destroy hoye jete pare.
   - Directory isolation e prod er jonno completely alada AWS account, alada S3 state bucket, alada IAM role, ar alada module version (`dev` e `v2.5.0-rc1` test kore tarpor `prod` e promote kora) use kora jay.

### 3.3 Drift Detection & Reconciliation

**Infrastructure Drift** mane apnar Git repo r desired state ar live cloud/cluster er actual state er moddhe mismatch. Real production environment e drift 3-ta common karone hoy:
- **Emergency Break-Glass Hotfix:** Raat 3-tay outage cholche; on-call engineer AWS console e giye RDS instance class `db.r6g.large` theke `db.r6g.2xlarge` kore dilen, ba `kubectl scale deployment api --replicas=20` chalalen, kintu shokale Git update korte bhule gelen.
- **External Controllers / Autoscalers:** Kubernetes HPA replica count change kore, ba AWS Auto Scaling Group desired capacity update kore — Terraform next apply te seta revert kore dite pare jodi `lifecycle` block e `ignore_changes` set kora na thake.
- **Cloud Provider Auto-Upgrades:** AWS minor engine version patch korlo ba default security group tag add korlo.

Drift detect korar standard engineering pattern duita:
1. **Scheduled Terraform Drift Detection:** CI pipeline (GitHub Actions / Spacelift / Atlantis / Terraform Cloud) proti 6 theke 24 ghonta por por `terraform plan -detailed-exitcode` run kore. Exit code `0` mane no drift, `1` mane error, ar **`2` mane drift detected** — tokhon Slack/PagerDuty alert trigger hoy (see [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)). Auto-applying Terraform drift blindly dangerous (unintended DB replacement ghotte pare), tai Terraform drift usually **alert + PR review** follow kore.
2. **Continuous GitOps Drift Remediation:** Kubernetes workload e Argo CD ba Flux proti 3 minute (default `timeout.reconciliation = 180s`) e live resource manifest er sathe Git manifest compare kore. `selfHeal: true` enabled thakle keu manual `kubectl edit` korar 5 second er moddhei controller seta Git state e force-revert kore dey.

```mermaid
sequenceDiagram
    participant Dev as Engineer
    participant CI as CI Runner
    participant Lock as S3 State Lock
    participant AWS as AWS API
    participant Argo as Argo CD Controller
    participant K8s as K8s Cluster

    Dev->>CI: Open PR and Merge Infra Change
    CI->>Lock: Acquire State Lock (If-None-Match)
    Lock-->>CI: Lock Acquired (Lock ID)
    CI->>AWS: Terraform Plan and Apply
    AWS-->>CI: Resources Provisioned
    CI->>Lock: Write New State and Release Lock

    Note over Argo,K8s: Continuous GitOps Reconciliation Loop
    Dev->>K8s: Manual kubectl edit (Out-of-band Drift)
    Argo->>K8s: Compare Live Manifest vs Git Desired State
    K8s-->>Argo: Status OutOfSync (Drift Detected)
    Argo->>K8s: Self-Heal Apply Git Manifest
    K8s-->>Argo: Status Synced
```

### 3.4 Policy as Code (PaC)

Manual PR review human bottleneck toiri kore — ekjon tired senior engineer 400-line Terraform plan review korar shomoy ekta `0.0.0.0/0` SSH ingress rule miss kortei paren. **Policy as Code** security, compliance, ar FinOps guardrails ke executable code e convert kore.

Production e Policy as Code duita stage e enforce hoy (Defense in Depth):
1. **Pre-Merge / Plan-Time (CI Gate):**
   - **OPA (Open Policy Agent) + Conftest** (Rego language) ba **Checkov / Trivy** diye `terraform plan -out=tfplan.binary && terraform show -json tfplan.binary` output evaluate kora hoy.
   - Example rules: kono RDS instance `publicly_accessible = true` hote parbe na; prottek resource e `owner`, `env`, ar `cost_center` tag thakte hobe (essential for [Cloud Cost Optimization (FinOps)](/track-11-devops-cloud/09-cloud-cost-optimization)); production e single-AZ database allowed na; monthly estimated cost increase (via Infracost) 25% er beshi hole FinOps approval lagbe.
2. **Runtime / Admission-Time (Kubernetes Gate):**
   - **Kyverno** (YAML-native, Kubernetes-focused) ba **OPA Gatekeeper** (Rego-based) Kubernetes **ValidatingAdmissionWebhook** ar **MutatingAdmissionWebhook** hishebe run kore.
   - Even if keu GitOps bypass kore directly pod create korar cheshta kore, Kubernetes API server request ta accept korar agei Kyverno check kore: container ki non-root user e cholche? `latest` image tag prohibited kina? Image ki company r signed container registry theke ashche (see [Supply Chain Security & Compliance](/track-12-security/09-supply-chain-security-compliance))? Violation thakle API server `403 Forbidden` return kore.

### 3.5 GitOps with Argo CD & Flux

**GitOps** (OpenGitOps CNCF specification) er char-ta strict principle ache:
1. **Declarative:** Entire system state declaratively described (Kubernetes YAML, Helm values, Kustomize overlays).
2. **Versioned & Immutable:** Desired state Git e stored — full history, cryptographic commit SHAs, easy `git revert` rollback.
3. **Pulled Automatically:** Software agents (Argo CD / Flux) cluster er bhetor theke Git pull kore.
4. **Continuously Reconciled:** Agents continuously actual state observe kore ar divergence thakle converge koray.

#### Push-Based CI/CD vs. Pull-Based GitOps

Traditional Push-based [CI/CD Pipelines](/track-11-devops-cloud/05-ci-cd-pipelines) e GitHub Actions ba Jenkins er kache production Kubernetes cluster er `kubeconfig` (cluster-admin token) thake. CI runner network e production cluster API endpoint exposed rakhte hoy, ar CI compromised hole attacker sob production cluster peye jay. Ar deploy sesh howar por CI ar jane na cluster e pore ki change holo.

Pull-based GitOps e CI pipeline shudhu container image build kore, scan kore, registry te push kore, ar GitOps config repo te image tag bump kore ekta commit/PR banay. Production cluster er credentials kokhono cluster er baire jay na.

#### Argo CD vs. Flux Architecture Internals

- **Argo CD:** Centralized hub-and-spoke model e besh popular. Ekta management cluster e Argo CD run kore 20-50 ta spoke cluster manage korte pare. Rich web UI, visual resource tree, RBAC SSO integration, **App-of-Apps** pattern, ar **ApplicationSet** (ekta template theke automatically multi-cluster / multi-PR preview environment generate kora) er jonno enterprise team e widely adopted. **Sync Waves** (`argocd.argoproj.io/sync-wave: "-1"`) diye ordering control kora jay — jemon DB migration Job (`wave -1`) success howar por app Deployment (`wave 0`) sync hobe, tarpor smoke test hook (`PostSync`) cholbe.
- **Flux (Flux v2):** Lightweight, toolkit-based, strictly Kubernetes-native (CRD-driven). Multiple specialized controllers (`source-controller`, `kustomize-controller`, `helm-controller`, `image-reflector-controller`) alada alada pod e chole. Built-in Web UI nei (third-party UI use korte hoy), kintu memory footprint kom (~250MB vs Argo CD's ~1-2GB at scale), multi-tenancy isolation stronger, ar native **SOPS / Mozilla KMS** decryption built-in ache.

Note: Advanced rollout patterns jemon Canary traffic shifting ar Blue-Green switching **Argo Rollouts** ba **Flagger** er maddhome GitOps er sathe integrate hoy — egulor detailed mechanics [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies) e covered ache.

### 3.6 Environment Parity (Dev / Staging / Prod)

Twelve-Factor App er **"Dev/Prod Parity"** principle bole: development, staging, ar production joto shombhob identical rakho — difference thakbe shudhu **scale ar data** te, architecture ba configuration mechanics e na.

Environment parity achieve korar 4-ta concrete pattern:
1. **Build Once, Promote Everywhere (Immutable Artifacts):** Same Docker image digest (`sha256:9f84...`) dev e test hoy, staging e promote hoy, ar prod e deploy hoy. Kokhono prod er jonno alada kore `docker build` kora jabe na.
2. **Base + Environment Overlays (Kustomize / Helm Values):** Shared manifest gulo `base/` directory te thake. `overlays/staging` ar `overlays/prod` shudhu environment-specific delta override kore (replica count `2` vs `12`, CPU limit `500m` vs `2000m`, domain name). Topology (sidecars, probes, NetworkPolicies, ServiceMesh config) 100% identical thake.
3. **Same IaC Modules with Parameterized Sizing:** Staging e SQLite ar prod e PostgreSQL use korle production-only query bug ar locking bug staging e dhora porbe na. Terraform module same thakbe — staging e `instance_class = "db.t4g.medium"`, prod e `instance_class = "db.r6g.2xlarge"`, kintu PostgreSQL major/minor version (`16.4`), parameter group, TLS enforcement, ar subnet tier layout identical.
4. **Ephemeral Preview Environments:** Argo CD `ApplicationSet` (Pull Request Generator) ar Terraform reusable modules diye prottek feature PR e automatically ekta isolated short-lived namespace + preview URL spin up hoy, ar PR merge/close howar sathe sathe auto-destroy hoy.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production Terraform Stack with S3 Native State Locking & Guardrails

Ei Terraform configuration e ekta production-grade AWS RDS PostgreSQL setup dekhano hoyeche: pinned provider version, encrypted S3 remote backend with Terraform `1.10+` native lockfile (`use_lockfile = true`), reusable module pattern, mandatory FinOps tags, ar `prevent_destroy` lifecycle safeguard.

```hcl
# envs/prod/orders-db/main.tf
terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.82"
    }
  }

  # Remote state stored in versioned, KMS-encrypted S3 bucket.
  # Terraform 1.10+ supports native S3 conditional write locking (no DynamoDB needed).
  backend "s3" {
    bucket       = "acme-terraform-state-prod-us-east-1"
    key          = "prod/orders-db/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    kms_key_id   = "alias/terraform-state-prod"
    use_lockfile = true
  }
}

provider "aws" {
  region = var.aws_region

  # Enforce mandatory FinOps and ownership tags on every provisioned resource.
  default_tags {
    tags = {
      Environment = "prod"
      Service     = "orders-api"
      CostCenter  = "CC-4102"
      ManagedBy   = "terraform"
      Repository  = "github.com/acme/infra-live"
    }
  }
}

# Consume a version-pinned internal module (never pin to a mutable branch like main).
module "orders_postgres" {
  source = "git::https://github.com/acme/terraform-modules.git//rds-postgres?ref=v3.2.1"

  identifier              = "prod-orders-pg"
  engine_version          = "16.4"
  instance_class          = var.db_instance_class
  allocated_storage_gb    = 200
  max_allocated_storage   = 1000
  multi_az                = true
  publicly_accessible     = false
  storage_encrypted       = true
  backup_retention_days   = 14
  deletion_protection     = true

  vpc_id                  = data.terraform_remote_state.network.outputs.vpc_id
  private_subnet_ids      = data.terraform_remote_state.network.outputs.db_subnet_ids
  allowed_security_groups = [data.terraform_remote_state.eks.outputs.node_sg_id]

  # Master credentials managed automatically by AWS Secrets Manager, never in tfvars.
  manage_master_user_password = true
}
```

**Keno eta production-ready?**
- **`use_lockfile = true`:** Remote state concurrent write prevent kore S3 native conditional put diye, ar `encrypt = true` with KMS state file ke at-rest encrypt kore.
- **`default_tags`:** Every AWS resource automatically FinOps cost attribution tags pay — untagged orphan resource create howa bondho hoy.
- **`manage_master_user_password = true`:** Database password Terraform variables ba state file e plaintext e expose hoy na; AWS Secrets Manager automatically secret create ar rotate kore.
- **`?ref=v3.2.1` + `deletion_protection = true`:** Immutable module version unexpected breaking upgrade atkay, ar `deletion_protection` accidental `terraform destroy` theke prod database bachay.

### Example 2: Argo CD GitOps Application with Self-Heal, Prune & Sync Waves

Ei YAML manifest e ekta production Kubernetes workload er jonno Argo CD `Application` CR ar Kustomize overlay layout dekhano hoyeche. Argo CD automatically Git repo track korbe, manual drift self-heal korbe, ar deleted resource prune korbe.

```yaml
# gitops-repo/clusters/prod-us-east-1/apps/orders-api.yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: orders-api-prod
  namespace: argocd
  # Finalizer ensures deleting the Application cleanly removes child K8s resources.
  finalizers:
    - resources-finalizer.argocd.argoproj.io
spec:
  project: commerce-platform
  source:
    repoURL: https://github.com/acme/gitops-manifests.git
    # Pin to release branch or immutable tag for production stability.
    targetRevision: main
    path: apps/orders-api/overlays/prod
  destination:
    server: https://kubernetes.default.svc
    namespace: orders-prod
  syncPolicy:
    automated:
      # Delete K8s resources removed from Git to prevent orphaned workloads.
      prune: true
      # Revert any out-of-band manual kubectl edits within seconds.
      selfHeal: true
      allowEmpty: false
    syncOptions:
      - CreateNamespace=false
      - PrunePropagationPolicy=foreground
      - PruneLast=true
      # Server-side apply avoids 262KB last-applied-configuration annotation limits.
      - ServerSideApply=true
    retry:
      limit: 5
      backoff:
        duration: 10s
        factor: 2
        maxDuration: 3m
  # Ignore replica count changes driven by HPA so Argo CD does not fight autoscaling.
  ignoreDifferences:
    - group: apps
      kind: Deployment
      jsonPointers:
        - /spec/replicas
```

**Key mechanics bujhe nin:**
- **`selfHeal: true` + `prune: true`:** Keu prod e manually ConfigMap edit korle Argo CD 5 second e revert kore debe, ar Git theke kono Service remove korle cluster thekeo clean up hobe.
- **`ignoreDifferences` on `/spec/replicas`:** Eta ekta critical production detail! Horizontal Pod Autoscaler (HPA) jokhon traffic barle pod 4 theke 15 kore dey, `ignoreDifferences` na thakle Argo CD etake "drift" bhebe abr 4 e namiye dibe — result e instant outage!
- **`ServerSideApply=true`:** Large CRD ar Helm manifest e classic client-side apply er 262 KB annotation size limit bypass kore ar field ownership conflict cleanly manage kore.

### Example 3: Policy as Code with Kyverno (Admission Guardrail) & Scheduled Drift Workflow

Nicher prothom block holo ekta **Kyverno `ClusterPolicy`** je Kubernetes API Server admission stage e insecure container deploy block kore. Ditiyo block holo GitHub Actions scheduled **Terraform Drift Detection** workflow.

```yaml
# platform/policies/enforce-pod-security.yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-hardened-containers
  annotations:
    policies.kyverno.io/title: Require Non-Root, Resource Limits, and Digest Images
    policies.kyverno.io/severity: high
spec:
  # Enforce rejects non-compliant workloads at API admission time (use Audit first during rollout).
  validationFailureAction: Enforce
  background: true
  rules:
    - name: disallow-latest-tag-and-untrusted-registry
      match:
        any:
          - resources:
              kinds:
                - Pod
              namespaces:
                - "orders-*"
                - "payments-*"
      validate:
        message: "Images must come from registry.acme.internal and must not use the mutable :latest tag."
        pattern:
          spec:
            containers:
              - image: "registry.acme.internal/*:* & !*:latest"
                securityContext:
                  runAsNonRoot: true
                  allowPrivilegeEscalation: false
                  readOnlyRootFilesystem: true
                resources:
                  requests:
                    memory: "?*"
                    cpu: "?*"
                  limits:
                    memory: "?*"
```

```yaml
# .github/workflows/terraform-drift-check.yaml
name: Scheduled Terraform Drift Detection

on:
  schedule:
    # Run every 6 hours to detect out-of-band console modifications early.
    - cron: "0 */6 * * *"
  workflow_dispatch:

permissions:
  id-token: write # Required for AWS OIDC short-lived credentials (no static AWS keys).
  contents: read

jobs:
  detect-drift:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    strategy:
      fail-fast: false
      matrix:
        stack: ["envs/prod/network", "envs/prod/orders-db", "envs/prod/eks-core"]
    steps:
      - name: Checkout Infra Repo
        uses: actions/checkout@v4

      - name: Configure AWS Credentials via OIDC
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/github-terraform-readonly
          aws-region: us-east-1

      - name: Setup Terraform
        uses: hashicorp/setup-terraform@v3
        with:
          terraform_version: "1.10.5"
          terraform_wrapper: false

      - name: Run Drift Check Plan
        working-directory: ${{ matrix.stack }}
        id: drift
        run: |
          terraform init -input=false -no-color
          # Exit code 0 = no changes, 1 = error, 2 = drift detected.
          set +e
          terraform plan -detailed-exitcode -input=false -no-color -lock-timeout=2m
          EXIT_CODE=$?
          set -e
          echo "exit_code=${EXIT_CODE}" >> "$GITHUB_OUTPUT"
          if [ "${EXIT_CODE}" -eq 1 ]; then
            echo "Terraform plan failed with error."
            exit 1
          fi

      - name: Alert On-Call on Drift
        if: steps.drift.outputs.exit_code == '2'
        env:
          SLACK_WEBHOOK_URL: ${{ secrets.INFRA_DRIFT_SLACK_WEBHOOK }}
        run: |
          curl -fsSL -X POST -H 'Content-type: application/json' \
            --data "{\"text\":\"[DRIFT DETECTED] Production stack ${{ matrix.stack }} diverged from Git. Inspect workflow run before next apply.\"}" \
            "$SLACK_WEBHOOK_URL"
```

**Security ar reliability highlight:**
- **Zero Static AWS Keys:** Drift workflow AWS **OIDC** (`id-token: write`) diye 15-minute short-lived read-only role assume kore — static `AWS_ACCESS_KEY_ID` leak howar risk zero.
- **Matrix per Small State Stack:** Ekta giant state file na rekhe `network`, `orders-db`, `eks-core` alada stack e split kora hoyeche — plan time 15 second e thake ar blast radius isolated thake.
- **Kyverno Rollout Pattern:** Notun policy deploy korar shomoy prothom 1-2 sopta `validationFailureAction: Audit` mode e chaliye existing violation fix korte hoy, tarpor `Enforce` mode e switch korte hoy — na hole live deployment pipeline hothat block hoye jabe.

## 5. System Designer's Trade-offs

Infrastructure provisioning ar continuous delivery r jonno market e onek tool ache. Niche production decision-making er jonno comparative matrix deya holo:

| Tool / Approach | Paradigm | State Management | Drift Self-Heal | Best Fit | Learning Curve & Overhead |
|---|---|---|---|---|---|
| **Terraform / OpenTofu** | Declarative IaC (HCL) | External state file (S3/GCS/TFC) | Detect via scheduled plan; manual/CI apply | Multi-cloud foundational infra (VPC, RDS, IAM, EKS) | Medium; state splitting and locking require discipline |
| **Pulumi / AWS CDK** | Declarative IaC (TypeScript, Go, Python) | External state (Pulumi Cloud / S3) or CloudFormation | Detect via refresh; Pulumi Deployments optional | App-heavy teams wanting real loops, unit tests, and typed SDKs | Medium; risk of over-engineered imperative logic in infra code |
| **Crossplane** | Kubernetes-native Control Plane IaC | etcd (Kubernetes CRDs) | Continuous reconciliation (every ~60s) | Platform teams building Internal Developer Platforms on K8s | High; requires running a resilient management K8s cluster |
| **Argo CD** | Pull-based GitOps (K8s workloads) | Git + live K8s etcd | Built-in (`selfHeal: true`, ~3m poll + webhook) | Multi-cluster K8s app delivery with rich UI and SSO | Medium; higher memory footprint at 1,000+ Applications |
| **Flux v2** | Pull-based GitOps (K8s toolkit) | Git + live K8s etcd | Built-in per Kustomization/HelmRelease | Lightweight, multi-tenant, CRD-first K8s GitOps | Medium; no native official UI, CLI/YAML heavy |
| **Ansible** | Hybrid (mostly imperative / procedural) | Stateless (queries target hosts live) | None natively (requires scheduled cron runs) | Bare-metal OS config, legacy VM patching, network switches | Low initially; slows down and drifts on large cloud fleets |

### When to Use
- **Terraform / OpenTofu + Argo CD (Industry Default Pair):** 90% cloud-native company r jonno optimal architecture — Terraform diye AWS/GCP/Azure foundation (see [Cloud Architecture Fundamentals](/track-11-devops-cloud/08-cloud-architecture-fundamentals)) ar Argo CD diye Kubernetes workloads manage korun.
- **Pulumi / CDK:** Team jodi 100% TypeScript/Go engineers hoy, HCL syntax learn korar time na thake, ar complex policy/abstraction logic real programming language e unit test korte chay.
- **Crossplane:** Jokhon apni ekta Internal Developer Platform (IDP) banachen jekhane developer ra single Kubernetes YAML (`kind: PostgresClaim`) commit korlei cloud RDS + secret + IRSA role continuously reconcile hoy.
- **Flux over Argo CD:** Jokhon apnar edge/IoT cluster e RAM tight, ba strict namespace-level multi-tenancy ar native Mozilla SOPS decryption lagbe.

### When NOT to Use
- **Single-developer throwaway prototype / hackathon:** 2-din er demo app er jonno full multi-account Terraform + Argo CD + Kyverno setup build kora pure over-engineering.
- **Managing K8s application releases inside Terraform (`kubernetes_deployment`):** Terraform diye app Docker image tag update korle slow state refresh, state lock contention, ar zero native rollout health check paben — Kubernetes workload delivery always GitOps (Argo CD/Flux) e rakhun.
- **Managing foundational cloud VPC/IAM inside Argo CD directly (without Crossplane):** Argo CD shudhu Kubernetes API objects bujhe, raw AWS API call korte pare na.

### Pros
- **Deterministic Reproducibility:** Entire production region minutes e rebuild kora possible; staging ar prod parity guaranteed.
- **Full Git Audit Trail & Instant Rollback:** Every change reviewed, policy-checked, ar `git revert` diye seconds e previous known-good state e fera jay.
- **Reduced Credential Surface Area:** Pull-based GitOps e production Kubernetes cluster admin credentials CI runner e rakhte hoy na.
- **Automated Guardrails:** Policy as Code human review error eliminate kore ar FinOps/security baseline enforce kore.

### Cons
- **State Blast Radius & Refactoring Friction:** Monolithic Terraform state split kora (`terraform state mv` ba `moved` / `removed` blocks) tricky ar error-prone.
- **Secret Management Complexity:** Git repo te plaintext secret rakha jay na — extra tooling (External Secrets Operator, Vault, SOPS, ba Sealed Secrets) setup korte hoy.
- **GitOps Sprawl & Merge Bottlenecks:** 50-ta microservice ekta single GitOps monorepo te concurrent CI commits push korle Git push race condition ar merge conflict toiri hoy.
- **Abstraction Leak:** Over-abstracted Terraform modules ba deeply nested Kustomize overlays debug korte junior engineers der kosto hoy.

### Alternatives
- **Cloud-Native IaC (AWS CloudFormation / Azure Bicep / Google Config Connector):** Single-cloud shop e vendor-managed state paoa jay (no S3 lockfile needed), kintu multi-cloud portability zero ar CloudFormation drift handling/speed Terraform er tulonay slow.
- **Managed PaaS (Render, Fly.io, Railway, Heroku):** Small-to-medium startup (under 15 engineers) jara Kubernetes ar Terraform operational tax nite chay na, tader jonno managed PaaS much higher velocity dey.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Monolithic Terraform State ("One Giant State File to Rule Them All")
- **Symptom:** Ekta choto security group rule change korte `terraform plan` 9 minute ney, AWS API throttling error (`RequestLimitExceeded`) ashe, ar ekjon engineer er apply lock puro company r 40-jon developer er deployment block kore dey.
- **Root Cause:** Network, EKS cluster, 15-ta RDS database, ar 30-ta microservice IAM role ekta single `terraform.tfstate` (1,500+ resources) e rakha hoyeche. Plan time linearly bare ar ekta typo puro stack er blast radius baray.
- **Fix:** State ke **blast radius ar rate of change** onujayi small stacks e split korun: `01-network` (changes quarterly), `02-data-stores` (changes monthly), `03-eks-cluster` (changes weekly), `04-app-iam` (changes daily). Cross-stack reference er jonno `terraform_remote_state` ba AWS SSM Parameter Store use korun.

### Pitfall 2: GitOps Controller Fighting Autoscalers (HPA / KEDA / VPA Loop)
- **Symptom:** Traffic spike e HPA deployment replicas 4 theke 16 e scale up kore, 2 minute por Argo CD abar 4 e scale down kore dey — pod thrashing hoy ar p99 latency 180ms theke 4.2s e jump kore.
- **Root Cause:** Git manifest e hardcoded `replicas: 4` deya ache ar Argo CD te `selfHeal: true` enabled, kintu `/spec/replicas` field ta `ignoreDifferences` e exclude kora hoyni.
- **Fix:** HPA-managed Deployments e Git manifest theke `spec.replicas` field completely omit korun, ar Argo CD `Application` spec e `ignoreDifferences` add korun `/spec/replicas` (and VPA er khetre container resource requests) er jonno.

### Pitfall 3: Secrets Leaked into Git or Terraform State
- **Symptom:** Security scanner alert dey je production Stripe API key ba RDS master password Git history te ba S3 state bucket e unencrypted plaintext e paoa geche.
- **Root Cause:** Engineer `kubernetes_secret` ba `aws_db_instance.password` directly Terraform variable ba raw Kubernetes `Secret` YAML e commit korechen (Base64 encoding in K8s YAML is NOT encryption!).
- **Fix:** Git e kokhono raw secret commit korben na. Kubernetes e **External Secrets Operator (ESO)** use kore AWS Secrets Manager / HashiCorp Vault theke runtime e secret sync korun, ba **Mozilla SOPS + KMS** diye encrypted file commit korun. Terraform e `manage_master_user_password = true` ar Terraform `1.10+` **ephemeral resources** (`ephemeral` blocks, je state file e store hoy na) use korun.

### Pitfall 4: Accidental Stateful Resource Replacement (`-/+ destroy and replace`)
- **Symptom:** Routine Terraform apply er por production RDS database ba S3 bucket deleted hoye notun blank resource create hoye jay — instant catastrophic data loss.
- **Root Cause:** Kono immutable attribute (jemon RDS `identifier`, `availability_zone`, ba KMS key ARN) change korle Terraform plan e `forces replacement` dekhay. Auto-apply CI pipeline ba hurried PR reviewer plan output er `1 to destroy` line ta miss korechen.
- **Fix:** Stateful resources (RDS, DynamoDB, S3, KMS, EKS node pools) e Terraform `lifecycle` block e `prevent_destroy = true` ar AWS level e `deletion_protection = true` enable korun. Policy as Code gate e rule add korun: production plan e stateful resource destroy thakle mandatory dual-approval + explicit override lagbe.

### Pitfall 5: Unpinned Module & Provider Versions ("Works Yesterday, Broken Today")
- **Symptom:** Kono code change charai Monday morning e Terraform plan fail korlo ba Argo CD Helm chart render error dilo.
- **Root Cause:** Terraform module `?ref=main` e pointed chilo, ba Helm chart version range `^2.0.0` chilo — upstream maintainer weekend e breaking schema change push korechen.
- **Fix:** Always `.terraform.lock.hcl` Git e commit korun, Terraform modules immutable semver Git tags (`?ref=v3.2.1`) ba 40-char commit SHAs te pin korun, ar Helm/container images exact version + SHA-256 digest e pin korun (Renovate ba Dependabot diye automated PR through upgrade korun).

### 1-Minute Cheat Sheet

- **Golden Split:** Use **Terraform / OpenTofu** for cloud foundation (VPC, IAM, RDS, EKS) and **Argo CD / Flux** for Kubernetes workloads — avoid managing K8s app deployments in Terraform.
- **Declarative > Imperative:** Declare the target state so the engine computes the DAG, handles idempotency, and shows exact diffs before mutation.
- **Protect State Like a Database:** Never commit `terraform.tfstate` to Git; store it in a versioned, KMS-encrypted remote backend with locking (`use_lockfile = true` in Terraform `1.10+` S3 backend) and split states by blast radius.
- **Directory Isolation > CLI Workspaces:** Separate `envs/dev`, `envs/staging`, and `envs/prod` into isolated directories, state buckets, and cloud accounts so a single command cannot wipe prod.
- **Drift Strategy:** Detect cloud IaC drift every 6-24 hours via read-only scheduled `terraform plan -detailed-exitcode` (exit code `2` = drift -> alert); auto-remediate K8s workload drift continuously with GitOps `selfHeal: true`.
- **Policy as Code (Defense in Depth):** Run OPA Conftest / Checkov on `terraform show -json` in CI pre-merge, and enforce Kyverno / OPA Gatekeeper webhooks at Kubernetes admission time (roll out in `Audit` mode before `Enforce`).
- **GitOps Pull Security:** Cluster-side agents pull from Git, keeping production `kubeconfig` credentials out of CI runners; always add `ignoreDifferences` for HPA-managed `/spec/replicas`.
- **Environment Parity:** Build immutable container images once (pin by SHA-256 digest), promote across overlays (`base/` + `overlays/prod`), and keep engine versions and topologies identical between staging and prod.
- **Zero Plaintext Secrets:** Use External Secrets Operator (ESO), Vault, SOPS, or Terraform `1.10+` ephemeral resources — never Base64 K8s Secrets or plaintext passwords in Git/tfvars.
- **Guard Stateful Infra:** Combine `deletion_protection = true` (cloud API) + `prevent_destroy = true` (Terraform lifecycle) + CI policy checks to make accidental database destruction impossible.
