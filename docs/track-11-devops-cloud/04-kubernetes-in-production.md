---
title: "Kubernetes in Production"
description: "Run production Kubernetes reliably with QoS classes, HPA/VPA/CA/KEDA autoscaling, PDBs, scheduling rules, StatefulSets, Helm, Kustomize, and Operators."
---

# Kubernetes in Production

> Local cluster e ekta Pod deploy kora shohoj, kintu 50,000 RPS er traffic spike, node failure, ar zero-downtime cluster upgrade samlano puro onno khela — ei module e amra production-grade Kubernetes operations er protita building block shikhbo.

**Prerequisites:** [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers) · [Docker & Containers](/track-11-devops-cloud/02-docker-and-containers) · [Kubernetes Core Concepts](/track-11-devops-cloud/03-kubernetes-core-concepts)

## 1. Core Intuition & Problem Statement

Apni jokhon staging e ekta `Deployment` apply koren, shob green dekhay. Kintu production e koyek shoptaho por reality hit kore:

- Ekta background analytics Pod memory leak kore 12 GiB RAM kheye fele, ar Linux OOM killer node er critical Checkout API Pod ke kill kore dey ("noisy neighbor" problem).
- Flash sale e traffic 15x bere jay, kintu apnar CPU-based autoscaler scale korar agei Kafka consumer lag 2 million message e pouche jay.
- Cloud provider automatic security patch er jonno ekta worker node drain kore, ar apnar shob 3 ta replica oi ekta node ei chilo bole pura service 90 second er jonno down hoye jay.
- Database upgrade korar shomoy manually 5 ta YAML file edit korte giye production namespace e dev er config chole jay.

### Real-World Analogy: Commercial Airport Operations

Kubernetes core concepts (Pods, Services, Deployments) holo ekta airplane er basic flight mechanics. Kintu production Kubernetes holo ekta international airport er Air Traffic Control (ATC) ar ground operations system:

- **Requests, Limits & QoS** holo passenger baggage weight limits ar boarding priority — emergency flight (Guaranteed) ke kokhono bump kora hoy na, standby passenger (BestEffort) prothom e drop hoy.
- **Autoscaling (HPA, VPA, Cluster Autoscaler, KEDA)** holo runway capacity ar check-in counter management — holiday rush e extra counter khola (HPA), queue length dekhe counter khola (KEDA), ar puro terminal expand kora (Cluster Autoscaler).
- **PodDisruptionBudgets (PDB)** holo maintenance rule — ekshathe shob runway bondho kora jabe na, minimum 2 ta runway shobshomoy active thakte hobe.
- **Affinity, Taints & Tolerations** holo gate assignment rules — cargo plane shudhu cargo terminal e park korbe, ar wide-body jet alada runway pabe.
- **StatefulSets** holo assigned hangar slots — protita aircraft er nijer fixed ID ar dedicated maintenance bay ache.
- **Helm & Kustomize** holo standardized flight checklists ar airport-specific overrides — eki template use kore Dhaka, Singapore, ar Frankfurt airport e alada parameter diye deploy kora.
- **Operators & CRDs** holo autonomous autopilot system — je continuous loop e flight state monitor kore ar drift dekhlei nije theke correct kore.

### What Breaks Without Production Guardrails

Default Kubernetes manifest diye production chalale 4 ta predictable failure hoy:

1. **Cascading OOM Evictions:** Resource requests na thakle scheduler ekta 16 GiB node e 40 ta Pod bin-pack kore dey. Peak load e memory exhaustion hoye `kubelet` random Pod evict korte thake, jar fole traffic onno node e shift hoye domino effect create kore.
2. **Latency Spikes from CPU Throttling:** Bhul CPU limit set korle ekta Pod er p99 latency 25ms theke 450ms e jump kore, jodio node er total CPU utilization matro 30%.
3. **Voluntary Disruption Outages:** Node upgrade ba Spot instance termination er shomoy PDB ar topology spread na thakle ekshathe shob replica terminate hoye 503 error storm shuru hoy.
4. **Configuration Drift & Manual Toil:** Stateful workload (PostgreSQL, Kafka, Redis) manually scale ba failover korte giye split-brain ar data loss ghote.

Production Kubernetes shudhu container run korar tool na — eta ekta **declarative reliability platform**, jekhane scheduling, scaling, disruption safety, packaging, ar lifecycle automation shob code hishebe enforce kora hoy.

## 2. Architecture & Visual Diagram

Production Kubernetes cluster e ekta user request ba scaling event kivabe multiple control loops er moddhe diye flow kore, ta niche dekha jachhe.

```mermaid
flowchart TB
    subgraph GitOps["Packaging and Delivery Layer"]
        HELM["Helm Chart / Kustomize Overlay"]
        API["kube-apiserver (CRDs + Core APIs)"]
    end

    subgraph ControlLoops["Autonomous Control Loops"]
        OP["Custom Operator (Reconcile Loop)"]
        HPA["HPA / KEDA (Replica Scaling)"]
        VPA["VPA (Resource Rightsizing)"]
        CA["Cluster Autoscaler / Karpenter"]
        SCHED["kube-scheduler (Affinity + Taints)"]
    end

    subgraph WorkerPool["Multi-AZ Worker Nodes"]
        N1["AZ-a Node (Taint: workload=api)"]
        N2["AZ-b Node (Taint: workload=db)"]
        N3["AZ-c Spot Node (Taint: spot=true)"]
    end

    subgraph Guardrails["Runtime Safety and Storage"]
        PDB["PodDisruptionBudget (Voluntary Drain Guard)"]
        QOS["kubelet + cgroups v2 (QoS and OOM Order)"]
        PV["PersistentVolumes (StatefulSet PVCs)"]
    end

    HELM --> API
    API --> OP
    API --> HPA
    API --> VPA
    API --> SCHED
    HPA -->|"Scale Replicas"| API
    VPA -->|"Recommend CPU/Mem"| API
    SCHED -->|"Pending Pods"| CA
    CA -->|"Provision New Node"| N3
    SCHED -->|"Place Pods"| N1
    SCHED -->|"Place Stateful Pods"| N2
    PDB -->|"Block Unsafe Drain"| N1
    QOS -->|"Enforce Limits"| N1
    N2 --> PV
```

### Diagram Walkthrough

1. **Packaging and Delivery Layer:** Engineer ra raw YAML directly apply na kore **Helm** ba **Kustomize** diye environment-specific manifest render kore `kube-apiserver` e pathay (usually [GitOps](/track-11-devops-cloud/07-infrastructure-as-code-gitops) controller er madhyome).
2. **Autonomous Control Loops:** `kube-apiserver` e desired state store howar por alada control loops independent vabe kaj kore. **HPA** ar **KEDA** metric ba event queue depth dekhe replica count adjust kore; **VPA** historical usage dekhe CPU/Memory request tune kore; **Custom Operators** domain-specific CRD (jemon `PostgresCluster`) reconcile kore.
3. **Scheduling & Node Provisioning:** `kube-scheduler` protita new Pod er `requests`, `nodeAffinity`, `podAntiAffinity`, `topologySpreadConstraints`, ar `tolerations` check kore Multi-AZ worker node select kore. Kono node e capacity na thakle Pod `Pending` hoye jay, ar **Cluster Autoscaler** ba **Karpenter** cloud API call kore 30-90 second er moddhe notun node spin up kore.
4. **Runtime Safety & Storage:** Node er bhitore Linux `cgroups v2` ar `kubelet` **QoS classes** enforce kore. Node maintenance er shomoy **PodDisruptionBudget (PDB)** ensure kore je minimum healthy replicas always online thake. Stateful workload er jonno **StatefulSet** protita Pod ke tar nijer dedicated PersistentVolumeClaim (PVC) er shathe bind kore rakhe.

## 3. Deep Dive & Working Mechanism

### 3.1 Requests, Limits, and QoS Classes

Kubernetes e CPU holo **compressible resource** (throttle kora jay), ar Memory holo **incompressible resource** (over-allocate hole process kill korte hoy). Ei difference tai production stability er mool base.

- **`requests`:** Scheduler ei number dekhe decide kore kon node e Pod boshbe. Node er allocatable capacity theke shob Pod er `requests` minus hoy. Eita container ke guaranteed minimum resource dey (Linux `cpu.weight` ar scheduling reservation).
- **`limits`:** Runtime e `kubelet` Linux cgroups v2 diye hard ceiling enforce kore (cgroups er kernel internals jante dekhun [Linux for Backend Engineers](/track-11-devops-cloud/01-linux-for-backend-engineers)).
  - **CPU Limit Mechanics:** Linux Completely Fair Scheduler (CFS) default `100ms` period (`cpu.cfs_period_us = 100000`) e quota count kore. Ekta Pod er CPU limit `500m` (0.5 core) hole, shey proti 100ms window te shorboccho 50ms CPU time pabe. Multi-threaded app (jemon Node.js workers ba Go runtime with `GOMAXPROCS=8`) 4 ta thread e 12.5ms kore run korlei 50ms quota shesh! Baki 87.5ms puro Pod frozen thakbe — ekei **CFS CPU throttling** bole. Ejonno modern production practice holo: **always set CPU requests, kintu latency-sensitive app e CPU limits omit korun** (unless strict multi-tenant isolation dorkar hoy).
  - **Memory Limit Mechanics:** Memory limit cross korle Linux kernel container process ke `SIGKILL` (`Exit Code 137`, `OOMKilled`) diye instant kill kore. Memory limit always set kora uchit, ebong critical service er jonno `memory.request == memory.limit` rakha best practice.

Kubernetes automatically container er `requests` ar `limits` dekhe protita Pod ke 3 ta **Quality of Service (QoS)** class er ektay assign kore:

1. **`Guaranteed`:** Pod er *protita* container e CPU ar Memory duitar jonnoi `requests == limits` set thakle. Kernel `oom_score_adj` set kore `-997` (most protected). Node memory pressure e shobar sheshe evict hoy.
2. **`Burstable`:** Pod `Guaranteed` na, kintu ontoto ekta container e CPU ba Memory request ba limit set ache. `oom_score_adj` calculated hoy `2` theke `999` er moddhe (joto beshi memory request, score toto kom, mane kill howar chance kom).
3. **`BestEffort`:** Kono container ei kono `requests` ba `limits` nai. `oom_score_adj` set hoy `1000`. Node e memory komlei `kubelet` prothom e `BestEffort` Pod gulo evict kore.

**Eviction Order Under Node Memory Pressure (`memory.available < 100Mi`):**
`BestEffort` → `Burstable` (jara request er cheye beshi memory use korche, highest overage first) → `Guaranteed` (shudhu system daemon protect korar jonno last resort).

### 3.2 Autoscaling Stack: HPA, VPA, Cluster Autoscaler, and KEDA

Production workload ekta single autoscaler diye manage kora jay na. Amra 4 ta complementary layer use kori:

#### 1. Horizontal Pod Autoscaler (HPA)
HPA default proti **15 seconds** e Metrics Server ba Prometheus Adapter (dekhun [Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)) theke metrics pull kore ebong ei formula te desired replicas calculate kore:

`desiredReplicas = ceil(currentReplicas * (currentMetricValue / desiredMetricValue))`

- **Tolerance Band:** Default tolerance holo `0.1` (10%). Ratio `0.9` theke `1.1` er moddhe thakle HPA kono scaling action ney na, jate thrashing na hoy.
- **Stabilization Window:** Scale-up default `0s` (fast reaction to traffic spike), ar scale-down default `300s` (5 minute wait kore jate traffic oscillation e premature scale-down na hoy). `behavior.scaleUp` ar `behavior.scaleDown` policy diye per-minute rate limit kora jay (jemon max 50% scale-down per 60s).
- **Metric Types:** Resource metrics (CPU/Memory), Pod custom metrics (active HTTP connections, p95 latency), ar External metrics (SQS queue depth, ALB RequestCountPerTarget).

#### 2. Vertical Pod Autoscaler (VPA)
HPA replica baray, kintu VPA single Pod er `requests` ar `limits` rightsize kore. VPA er 3 ta component ache:
- **Recommender:** Historical CPU/Memory usage (Prometheus ba Metrics Server theke) analyze kore P95/P99 recommendation dey.
- **Updater:** Current Pod er resource recommendation theke onek deviate korle Pod evict kore (PDB respect kore).
- **Admission Controller:** Notun Pod create howar shomoy mutating webhook diye recommended `requests` inject kore dey.

**VPA Modes:** `Off` (shudhu recommendation dekhay — FinOps right-sizing er jonno safest, dekhun [Cloud Cost Optimization](/track-11-devops-cloud/09-cloud-cost-optimization)), `Initial` (shudhu Pod creation e apply kore), `Auto` / `Recreate` (running Pod evict kore update kore). Note: Kubernetes 1.27+ e **In-Place Pod Vertical Scaling** (`resizePolicy`) introduce hoyeche, ja beta/GA hote hote Pod restart charai memory/CPU resize korte dey.

**Critical Conflict Rule:** Ek e Pod e HPA ar VPA eksathe *CPU ba Memory metric* e chalaben na! HPA traffic barle replica barabe, VPA dekhbe per-Pod CPU kome geche tai request komiye debe — duijon mile infinite oscillation loop create korbe. HPA jodi custom metric (jemon RPS) e chole, shudhu tokhon VPA CPU/Memory te safely kaj korte pare.

#### 3. Cluster Autoscaler (CA) & Karpenter
HPA notun Pod create korleo existing nodes e space na thakle Pod `Pending` state e atke jay.
- **Cluster Autoscaler (CA):** Cloud provider er Auto Scaling Groups (ASG) ba Managed Node Groups er size baray/komay. Proti ~10s e unschedulable Pod check kore. Scale-up e **60-120 seconds** lage. Scale-down er jonno node utilization 10 minute dhore 50% er niche thakte hoy.
- **Karpenter (Modern Alternative on AWS/Cloud):** ASG bypass kore directly cloud Fleet API diye exact Pod requirement onujayi right-sized VM (jemon `c7g.2xlarge` Spot instance) **30-45 seconds** e provision kore. Consolidation engine automatic vabe fragmented nodes bin-pack kore 20-40% compute cost bachay.

#### 4. KEDA (Kubernetes Event-Driven Autoscaling)
Standard HPA `minReplicas: 1` er niche scale korte pare na ar external event source (Kafka consumer lag, RabbitMQ queue, Redis Stream, PostgreSQL query, cron schedule) er jonno custom metrics adapter setup kora jhamela.
- **How KEDA works:** KEDA ekta `ScaledObject` CRD watch kore. Queue empty thakle deployment ke **0 replicas** e scale-to-zero kore. Queue e 1 ta message ashlei KEDA 0 → 1 scale kore, ar 1 theke `maxReplicaCount` porjonto automatically ekta underlying Kubernetes HPA create kore handoff kore dey.
- Kafka consumer group lag (dekhun [Kafka Deep Dive](/track-08-async-messaging-streaming/03-kafka-deep-dive)) er jonno KEDA industry standard: `lagThreshold: "500"` set korle 5,000 lag holei 10 ta consumer Pod spin up hoye jay (capped by Kafka partition count!).

### 3.3 PodDisruptionBudgets (PDB)

Kubernetes e disruption dui dhoroner:
- **Involuntary Disruptions:** Hardware crash, kernel panic, AZ power outage, OOMKill. PDB egulo thamate pare na.
- **Voluntary Disruptions:** `kubectl drain`, Cluster Autoscaler scale-down, EKS/GKE node pool upgrade, VPA eviction. **PDB shudhu voluntary disruption control kore.**

PDB e duitar ekta field set kora jay:
- `minAvailable`: Integer (`2`) ba percentage (`80%`).
- `maxUnavailable`: Integer (`1`) ba percentage (`25%`).

**How Eviction API Enforces PDB:** Node drain korar shomoy Kubernetes Eviction API check kore `currentHealthy - 1 >= desiredHealthy`. Condition false hole eviction HTTP `429 Too Many Requests` return kore ar drain wait kore jotokkhon na onno node e notun Pod `Ready` hoy.

**Kubernetes 1.27+ `unhealthyPodEvictionPolicy`:** Default policy `IfHealthyBudget` hole, kono Pod `CrashLoopBackOff` e thakleo PDB budget block kore node drain atke dite pare. `AlwaysAllow` set korle unhealthy Pod gulo drain block kore na, kintu healthy Pod protect thake.

### 3.4 Scheduling: Affinity, Taints, Tolerations, and Topology Spread

Production multi-AZ cluster e shob Pod ek node ba ek Availability Zone e boshle High Availability (dekhun [High Availability & Disaster Recovery](/track-14-reliability-sre/04-high-availability-disaster-recovery)) bhenge pore. `kube-scheduler` duita phase e kaj kore: **Filtering (Predicates)** — kon node eligible, ar **Scoring (Priorities)** — eligible nodes er moddhe best konta.

1. **Node Affinity:** Pod bole dey shey kon node e jete chay.
   - `requiredDuringSchedulingIgnoredDuringExecution` (Hard rule — match na hole Pod `Pending` thakbe).
   - `preferredDuringSchedulingIgnoredDuringExecution` (Soft rule — weight `1-100` diye preference dey).
2. **Pod Affinity & Pod Anti-Affinity:** Onno Pod er label dekhe scheduling decide kore.
   - Example: Checkout API Pod e `podAntiAffinity` set korle dui ta replica ek e host (`topologyKey: kubernetes.io/hostname`) e boshbe na.
   - Warning: Large cluster (500+ nodes) e `podAntiAffinity` heavy computation kore; scheduler latency 10x barate pare.
3. **Topology Spread Constraints (Preferred Modern Approach):** `podAntiAffinity` shudhu "ekshathe thakbe na" bolte pare, kintu 6 ta Pod ke 3 ta AZ e evenly 2-2-2 vabe spread korar jonno `topologySpreadConstraints` use kora hoy:
   - `maxSkew: 1` (kono 2 ta AZ er moddhe Pod count difference 1 er beshi hobe na).
   - `whenUnsatisfiable: DoNotSchedule` (hard) ba `ScheduleAnyway` (soft).
4. **Taints and Tolerations:** Node bole dey kon Pod ke shey **repel** korbe.
   - Taint format: `key=value:effect`.
   - **`NoSchedule`:** Matching toleration chara notun Pod schedule hobe na.
   - **`PreferNoSchedule`:** Soft version; onno node na thakle schedule hote pare.
   - **`NoExecute`:** Notun Pod block korbe, *ebong* already running Pod jader toleration nai tader evict kore debe (`tolerationSeconds` diye graceful window dewa jay, default node unreachable taint e `300s`).
   - **Classic Production Pattern (Dedicated Node Pools):** GPU node e taint din `accelerator=nvidia:NoSchedule`, ebong ML inference Pod e matching `toleration` + `nodeAffinity` duitai din. Shudhu toleration dile ML Pod non-GPU node eo chole jete pare; shudhu affinity dile onno random Pod GPU node dokhol kore felbe!

### 3.5 StatefulSets

Stateless app er jonno `Deployment` er shob Pod interchangeable ("cattle"). Kintu Kafka broker, etcd node, Elasticsearch data node, ba PostgreSQL replica er khetre protita Pod er **unique identity ar persistent disk** dorkar ("pets").

StatefulSet 4 ta strict guarantee dey:
1. **Stable, Predictable Network Identity:** Pod er naam always `$(statefulset-name)-$(ordinal)` hoy, jemon `pg-cluster-0`, `pg-cluster-1`, `pg-cluster-2`. Ekta **Headless Service** (`clusterIP: None`) er shathe milie protita Pod stable DNS A/AAAA record pay: `pg-cluster-0.pg-headless.prod.svc.cluster.local`.
2. **Stable Persistent Storage:** `volumeClaimTemplates` diye protita ordinal er jonno dedicated PVC create hoy (`data-pg-cluster-0`, `data-pg-cluster-1`). `pg-cluster-1` crash hoye onno node e reschedule holeo Kubernetes oi exact `data-pg-cluster-1` EBS/PD volume kei notun node e attach kore (same AZ er bhitore!).
3. **Ordered Deployment & Scaling:** Default `podManagementPolicy: OrderedReady` te `0` Ready na howa porjonto `1` start hoy na. Scale-down reverse order e hoy (`2` → `1` → `0`). Jekhane quorum boot order matter kore na, shekhane `podManagementPolicy: Parallel` diye startup 3x fast kora jay.
4. **PVC Retention Policy:** StatefulSet delete korle ba scale down korle Kubernetes data loss bachate PVC delete kore na! Kubernetes 1.27+ e `persistentVolumeClaimRetentionPolicy` (`whenDeleted`, `whenScaled`) diye explicit cleanup policy set kora jay.

**At-Most-One Semantics Warning:** Kono worker node network partition e pore `NotReady` hole, StatefulSet controller automatically `pg-cluster-0` ke force-delete kore onno node e start korbe **na** — karon old node e process ekhono alive thakte pare, ar duto primary eksathe same disk write korle split-brain hoye database corrupt hobe (Raft/quorum semantics jante dekhun [Consensus: Raft & Paxos](/track-09-distributed-systems/05-consensus-raft-paxos)).

### 3.6 Helm and Kustomize

Production e ekta microservice er jonno 8-12 ta YAML resource lage (Deployment, Service, HPA, PDB, ServiceAccount, NetworkPolicy, ConfigMap, ServiceMonitor) — ebong dev, staging, prod-us, prod-eu 4 ta environment e deploy korte hoy. Raw YAML copy-paste korle config drift inevitable.

- **Helm (Package Manager + Go Templating):**
  - Manifest guloke reusable **Chart** e package kore (`Chart.yaml`, `values.yaml`, `templates/`).
  - Release lifecycle track kore cluster er Secret e (`helm upgrade --install`, `helm rollback`, `helm history`).
  - Third-party software (ingress-nginx, cert-manager, Prometheus stack, Karpenter) install korar de-facto standard.
  - Weakness: Complex Go templates (`if/else`, `range`, `nindent`) read o debug kora kothin, ar YAML indentation bug common.
- **Kustomize (Template-Free Declarative Overlays):**
  - Built directly into `kubectl` (`kubectl apply -k`). Kono template syntax nai — shob pure valid YAML.
  - Ekta `base/` directory te common manifests thake, ar `overlays/dev`, `overlays/prod` e `kustomization.yaml` diye patches (Strategic Merge Patch ba JSON 6902 Patch), image tags, replica counts, ar `configMapGenerator` (content hash suffix auto-add kore, jar fole ConfigMap change holei automatic rolling restart hoy!) apply kora hoy.
- **Production Hybrid Pattern:** Third-party charts render korte **Helm** use korun, ar apnar company-specific tweaks (extra sidecar, custom labels, security context) apply korte **Kustomize** (`helmCharts` inflator ba ArgoCD multi-source) use korun. Apnar nijer in-house microservices er jonno pure Kustomize ba ekta standardized internal Helm Library Chart best.

### 3.7 Operators and CRDs (Extending Kubernetes)

StatefulSet `pg-cluster-0` ar `pg-cluster-1` start korte pare, kintu shey jane na:
- Kivabe primary fail hole replica promote korte hoy?
- Kivabe WAL archiving S3 te configure korte hoy?
- Kivabe zero-downtime PostgreSQL minor version upgrade korte hoy?

Ei **Day-2 operational knowledge** ke code e encode korar pattern tai holo **Operator Pattern**.

```mermaid
sequenceDiagram
    participant User as Platform Engineer
    participant API as kube-apiserver
    participant Cache as Informer Local Cache
    participant Queue as Workqueue
    participant Reconciler as Operator Reconcile Loop

    User->>API: Apply Custom Resource (PostgresCluster)
    API-->>Cache: Watch Event (Added / Updated)
    Cache->>Queue: Enqueue Request Key (namespace/name)
    Queue->>Reconciler: Pop Key and Call Reconcile(ctx, req)
    Reconciler->>Cache: Read Desired Spec (Fast In-Memory)
    Reconciler->>API: Compare Actual Pods, PVCs, and Replication State
    Reconciler->>API: Create / Patch Resources or Promote Replica
    Reconciler->>API: Update CR Status Subresource (Ready: True)
```

Operator er 2 ta core building block:
1. **CustomResourceDefinition (CRD):** `kube-apiserver` ke ekta notun API type shekhay (jemon `apiVersion: postgresql.cnpg.io/v1`, `kind: Cluster`) OpenAPI v3 schema validation shoho.
2. **Custom Controller (Reconciliation Loop):**
   - **Level-Triggered (Not Edge-Triggered):** Controller event miss korleo problem nai, karon shey shobshomoy current actual state ke desired spec er shathe compare kore diff fix kore.
   - **Informer Cache & Workqueue:** Controller bar bar `kube-apiserver` e GET request mare na (API server overload hoye jabe). Shared Informer `ListAndWatch` diye in-memory cache maintain kore, ar Workqueue duplicate event deduplicate o exponential backoff retry kore.
   - **Status Subresource:** User write kore `.spec`, ar Operator write kore `.status`. Duto alada RBAC permission ar optimistic concurrency (`resourceVersion`) e chole jate conflict na hoy.
   - **Finalizers:** CR delete korle `deletionTimestamp` set hoy, kintu Kubernetes object ta database theke muche na jotokkhon na Operator external cleanup (jemon final S3 backup ba AWS RDS/DNS record delete) shesh kore `metadata.finalizers` list theke nijeke remove kore.

Popular battle-tested operators: **CloudNativePG** (PostgreSQL), **Strimzi** (Kafka), **cert-manager** (TLS certificates), **Prometheus Operator** (observability), ar **External Secrets Operator** (secret sync from Vault/AWS Secrets Manager).

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Production Stateless API with QoS, Topology Spread, Affinity, PDB, and HPA

Ei manifest e ekta latency-sensitive Checkout API er full production hardening dekha jachhe: `Guaranteed` memory, zero CPU throttling (no CPU limit), multi-AZ spread, dedicated node pool toleration, PDB drain protection, ar stabilized HPA.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-api
  namespace: payments-prod
  labels:
    app.kubernetes.io/name: checkout-api
spec:
  replicas: 6
  revisionHistoryLimit: 5
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0 # Never drop below desired capacity during rollout
      maxSurge: 25%
  selector:
    matchLabels:
      app.kubernetes.io/name: checkout-api
  template:
    metadata:
      labels:
        app.kubernetes.io/name: checkout-api
    spec:
      terminationGracePeriodSeconds: 45
      # Spread Pods evenly across Availability Zones and hosts
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: checkout-api
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: checkout-api
      # Attract Pods strictly to compute-optimized API nodes
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
              - matchExpressions:
                  - key: workload-pool
                    operator: In
                    values:
                      - api-compute
      # Match the taint on api-compute nodes so Pods are allowed to land there
      tolerations:
        - key: "workload-pool"
          operator: "Equal"
          value: "api-compute"
          effect: "NoSchedule"
      containers:
        - name: api
          image: registry.example.com/payments/checkout-api:v2.14.3
          ports:
            - name: http
              containerPort: 8080
          resources:
            requests:
              cpu: "500m"
              memory: "1Gi"
            limits:
              # Omit CPU limit to prevent Linux CFS 100ms throttling spikes;
              # Pin memory limit == request to avoid unexpected OOM eviction jumps.
              memory: "1Gi"
          readinessProbe:
            httpGet:
              path: /health/ready
              port: http
            periodSeconds: 5
            failureThreshold: 2
          livenessProbe:
            httpGet:
              path: /health/live
              port: http
            initialDelaySeconds: 15
            periodSeconds: 10
            failureThreshold: 3
          lifecycle:
            preStop:
              # Sleep allows kube-proxy / Ingress endpoints to drain in-flight traffic
              exec:
                command: ["/bin/sh", "-c", "sleep 10"]
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: checkout-api-pdb
  namespace: payments-prod
spec:
  minAvailable: 67% # Keeps at least 4 of 6 Pods alive during node upgrades
  unhealthyPodEvictionPolicy: AlwaysAllow # Prevents CrashLoopBackOff Pods from blocking drains
  selector:
    matchLabels:
      app.kubernetes.io/name: checkout-api
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: checkout-api-hpa
  namespace: payments-prod
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: checkout-api
  minReplicas: 6
  maxReplicas: 40
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0 # React immediately to traffic spikes
      policies:
        - type: Percent
          value: 100
          periodSeconds: 30
    scaleDown:
      stabilizationWindowSeconds: 300 # Prevent flapping during wave traffic
      policies:
        - type: Percent
          value: 15
          periodSeconds: 60
```

**Banglish Explanation:** Ekhane 4 ta production trick eksathe use kora hoyeche. Prothomoto, `preStop: sleep 10` dewa hoyeche karon Kubernetes e Pod termination ar EndpointSlice removal asynchronous — sleep na dile in-flight request 502 error khabe. Ditiyoto, `topologySpreadConstraints` ensure kore je 6 ta Pod 3 ta AZ te exact 2-2-2 vabe boshbe. Tritiyoto, `unhealthyPodEvictionPolicy: AlwaysAllow` thakay broken Pod node upgrade atkate parbe na. Choturthoto, HPA te fast scale-up (30s e double) kintu slow scale-down (5 minute stabilization, 15%/min) set kora hoyeche.

### Example 2: KEDA Event-Driven Consumer Scaling + StatefulSet with Persistent Storage

Prothom block e KEDA diye Kafka lag er upor depend kore 0 theke 24 replica porjonto event-driven scaling dekha jachhe. Ditiyo block e ekta StatefulSet ar Headless Service ache persistent volume claim retention policy shoho.

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: order-events-consumer-scaler
  namespace: orders-prod
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: order-events-consumer
  pollingInterval: 15 # Check Kafka lag every 15 seconds
  cooldownPeriod: 300 # Wait 5 minutes at zero lag before scaling down to 0
  minReplicaCount: 0 # Scale to zero when topic is idle (cost saving)
  maxReplicaCount: 24 # Match Kafka topic partition count; extra Pods stay idle
  fallback:
    failureThreshold: 3
    replicas: 4 # Safe fallback if Kafka metrics endpoint is unreachable
  triggers:
    - type: kafka
      metadata:
        bootstrapServers: kafka-0.kafka-headless.infra.svc.cluster.local:9092
        consumerGroup: order-fulfillment-v2
        topic: orders.created
        lagThreshold: "500" # Spawn 1 Pod per 500 lagging messages
        activationLagThreshold: "1" # Wake up from 0 as soon as 1 message arrives
---
apiVersion: v1
kind: Service
metadata:
  name: search-index-headless
  namespace: search-prod
spec:
  clusterIP: None # Headless service creates direct Pod DNS records
  publishNotReadyAddresses: true # Needed so peers can discover each other during bootstrap
  selector:
    app.kubernetes.io/name: search-index
  ports:
    - name: transport
      port: 9300
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: search-index
  namespace: search-prod
spec:
  serviceName: search-index-headless
  replicas: 3
  podManagementPolicy: OrderedReady
  persistentVolumeClaimRetentionPolicy:
    whenDeleted: Retain # Never wipe disks automatically on accidental StatefulSet delete
    whenScaled: Delete # Clean up unused replica disk when intentionally scaling down
  selector:
    matchLabels:
      app.kubernetes.io/name: search-index
  template:
    metadata:
      labels:
        app.kubernetes.io/name: search-index
    spec:
      containers:
        - name: node
          image: registry.example.com/search/engine:v8.15.0
          resources:
            requests:
              cpu: "2"
              memory: "8Gi"
            limits:
              cpu: "2"
              memory: "8Gi" # Strict Guaranteed QoS for stateful data nodes
          volumeMounts:
            - name: index-data
              mountPath: /var/lib/search/data
  volumeClaimTemplates:
    - metadata:
        name: index-data
      spec:
        accessModes: ["ReadWriteOnce"]
        storageClassName: gp3-encrypted
        resources:
          requests:
            storage: 200Gi
```

**Banglish Explanation:** KEDA `ScaledObject` e `maxReplicaCount: 24` topic er partition count er shathe milie rakha hoyeche — karon Kafka te partition er cheye beshi consumer Pod thakle extra Pod gulo idle boshe thake ar cloud bill baray. `fallback.replicas: 4` dewa hoyeche jate Kafka broker metrics temporarily unreachable hole KEDA blindly 0 e scale-down na kore dey. Niche StatefulSet e `Guaranteed` QoS (`requests == limits` for both CPU & Memory) dewa hoyeche jate search node kokhono memory pressure e evict na hoy, ar `whenDeleted: Retain` accidental delete theke 600 GiB data save korbe.

### Example 3: Kustomize Production Overlay & Go Operator Reconciler

Niche prothom e ekta Kustomize production overlay (`overlays/prod/kustomization.yaml`) dekha jachhe ja template charai base manifest patch kore, ar tarpor ekta production-style Go `controller-runtime` Operator reconcile loop dekha jachhe (finalizer + idempotent status update shoho).

```yaml
# overlays/prod/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: payments-prod
resources:
  - ../../base
images:
  - name: registry.example.com/payments/checkout-api
    newTag: v2.14.3
replicas:
  - name: checkout-api
    count: 6
configMapGenerator:
  - name: checkout-config
    behavior: merge
    literals:
      - LOG_LEVEL=info
      - DB_POOL_MAX=40
      - UPSTREAM_TIMEOUT_MS=1500
patches:
  - target:
      kind: Deployment
      name: checkout-api
    patch: |-
      - op: replace
        path: /spec/template/spec/containers/0/resources/requests/memory
        value: "1Gi"
```

```go
package controller

import (
	"context"
	"fmt"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/log"

	cachev1 "example.com/operator/api/v1"
)

const (
	redisFinalizer      = "cache.example.com/finalizer"
	requeueAfterError   = 10 * time.Second
	requeueDriftCheck   = 2 * time.Minute
)

// RedisClusterReconciler reconciles a RedisCluster custom resource.
type RedisClusterReconciler struct {
	client.Client
}

func (r *RedisClusterReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	logger := log.FromContext(ctx)

	// 1. Fetch desired state from Informer local cache (fast, no API server hit).
	var cluster cachev1.RedisCluster
	if err := r.Get(ctx, req.NamespacedName, &cluster); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil // Object already deleted; nothing to do.
		}
		return ctrl.Result{}, fmt.Errorf("fetch RedisCluster: %w", err)
	}

	// 2. Handle deletion gracefully via Finalizer before Kubernetes removes the CR.
	if !cluster.DeletionTimestamp.IsZero() {
		if controllerutil.ContainsFinalizer(&cluster, redisFinalizer) {
			if err := r.takeFinalSnapshot(ctx, &cluster); err != nil {
				logger.Error(err, "failed to create final backup snapshot")
				return ctrl.Result{RequeueAfter: requeueAfterError}, err
			}
			controllerutil.RemoveFinalizer(&cluster, redisFinalizer)
			if err := r.Update(ctx, &cluster); err != nil {
				return ctrl.Result{}, fmt.Errorf("remove finalizer: %w", err)
			}
		}
		return ctrl.Result{}, nil
	}

	// 3. Ensure Finalizer is registered on active resources (idempotent).
	if !controllerutil.ContainsFinalizer(&cluster, redisFinalizer) {
		controllerutil.AddFinalizer(&cluster, redisFinalizer)
		if err := r.Update(ctx, &cluster); err != nil {
			return ctrl.Result{}, fmt.Errorf("add finalizer: %w", err)
		}
		return ctrl.Result{Requeue: true}, nil
	}

	// 4. Reconcile underlying StatefulSet + Headless Service (idempotent CreateOrUpdate).
	readyNodes, err := r.ensureStatefulSet(ctx, &cluster)
	if err != nil {
		return ctrl.Result{RequeueAfter: requeueAfterError}, fmt.Errorf("reconcile statefulset: %w", err)
	}

	// 5. Update Status subresource only if observed state actually changed.
	desiredPhase := "Degraded"
	if readyNodes == cluster.Spec.Replicas {
		desiredPhase = "Ready"
	}
	if cluster.Status.Phase != desiredPhase || cluster.Status.ReadyReplicas != readyNodes {
		cluster.Status.Phase = desiredPhase
		cluster.Status.ReadyReplicas = readyNodes
		if err := r.Status().Update(ctx, &cluster); err != nil {
			return ctrl.Result{}, fmt.Errorf("update status subresource: %w", err)
		}
	}

	return ctrl.Result{RequeueAfter: requeueDriftCheck}, nil
}
```

**Banglish Explanation:** Kustomize overlay te `configMapGenerator` auto-hash generate kore (jemon `checkout-config-7f9k2d8b4c`), tai `DB_POOL_MAX` update korlei Deployment rollout trigger hoy — manually Pod restart korte hoy na. Ar Go Operator er `Reconcile` function ta 100% **idempotent**: 1 bar choluk ba 100 bar, same desired state converge kore. Notice step 2 te **Finalizer** check kora hoyeche jate `kubectl delete rediscluster prod-cache` dile age S3 snapshot neya hoy, tarpor object delete hoy. Ar step 5 e `r.Status().Update()` shudhu state change holei call hoy jate unnecessary etcd write loop na hoy.

## 5. System Designer's Trade-offs

Production Kubernetes e kon scaling ba packaging tool kokhon choose korben, ta ekta clear comparison table e dekha jak:

| Tool / Primitive | Primary Problem Solved | Scaling / Sync Speed | Operational Complexity | Key Limitation | Best Fit |
|---|---|---|---|---|---|
| **HPA** | Scale Pods horizontally on CPU, memory, or custom metrics | 15-45 seconds | Low | Cannot scale to zero; needs Metrics Server or custom adapter | Web APIs, gRPC services, stateless workers |
| **VPA** | Rightsize Pod CPU and memory requests automatically | Minutes (requires Pod restart unless In-Place enabled) | Medium | Conflicts with HPA on CPU/memory; evicts Pods in Auto mode | Stateful workloads, batch jobs, FinOps rightsizing (`Off` mode) |
| **Cluster Autoscaler** | Add or remove worker nodes via cloud node groups | 60-120 seconds | Medium | Rigid instance types tied to ASG/MIG definitions | Standard multi-AZ node pools with predictable VM shapes |
| **Karpenter** | Direct just-in-time node provisioning and bin-packing | 30-45 seconds | Medium | Deepest maturity on AWS EKS (Azure/GCP newer) | High-churn workloads, Spot savings, mixed CPU/GPU clusters |
| **KEDA** | Event-driven scaling with scale-to-zero (Kafka, SQS, Cron) | 15-30 seconds | Low-Medium | Extra cluster dependency; needs fallback config for broker outages | Async queue consumers, webhook processors, bursty batch jobs |
| **Helm** | Package, version, and distribute parameterized K8s apps | Instant (`helm upgrade`) | Medium | Complex Go templates are hard to lint and debug | Installing third-party infra charts and multi-customer SaaS apps |
| **Kustomize** | Patch base manifests per environment without templates | Instant (`kubectl apply -k`) | Low | No built-in release history or chart packaging registry | In-house microservices deployed via GitOps (ArgoCD / Flux) |
| **StatefulSet + Operator** | Run databases and brokers with automated Day-2 lifecycle | Minutes (quorum & backup safe) | High | Steep debugging curve during split-brain or storage failures | Self-hosted Postgres (CNPG), Kafka (Strimzi), or multi-cloud portability |

### When to use
- **Production Kubernetes with Full Guardrails:** Jokhon apnar 10+ microservices, heterogeneous compute needs (CPU, GPU, Spot, On-Demand), multi-team deployments, ar 99.95%+ availability SLA thake.
- **StatefulSets + Operators on K8s:** Jokhon cloud vendor lock-in avoid korte chan, data sovereignty requirement ache, ba dedicated SRE team ache jara storage latency ar backup drills own kore (dekhun [Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)).
- **KEDA + Karpenter Combo:** Event-driven microservices ar variable burst traffic e maximum elasticity ar 30-50% lower cloud bill er jonno.

### When NOT to use
- **Managed Databases over Self-Hosted StatefulSets:** Choto ba mid-sized engineering team (under 50 engineers) er jonno production PostgreSQL ba Kafka K8s StatefulSet e chalano almost always wrong choice — AWS RDS/Aurora, Cloud SQL, ba Confluent Cloud use korun, karon backup corruption ba EBS multi-AZ failover debug korte giye engineering velocity noshto hoy.
- **Custom Operators for Simple Apps:** Shudhu config sync ba simple deployment er jonno custom Go Operator likhben na — over-engineering! Helm/Kustomize + GitOps diyei 95% case solve hoy.
- **Kubernetes Itself:** Apnar jodi 1-3 ta monolith service ar 3 jon backend engineer thake, ECS Fargate, Cloud Run, ba Fly.io onek kom operational overhead e same reliability debe.

### Pros
- **Unified Declarative Control Plane:** Scheduling, autoscaling, self-healing, rollout safety, ar packaging ek e API model e chole.
- **High Resource Density & FinOps Efficiency:** Bin-packing, Spot tolerations, Karpenter consolidation, ar KEDA scale-to-zero diye compute cost 30-60% komano possible.
- **Zero-Downtime Maintenance:** PDB + `topologySpreadConstraints` + `preStop` hooks diye production traffic drop na korei weekly kernel patch ar cluster upgrade kora jay.

### Cons
- **Hidden Operational Complexity:** Cgroups throttling, kube-proxy conntrack exhaustion, PDB deadlocks, ar etcd latency debug korte deep Linux ar distributed systems knowledge lage.
- **Control Plane & Upgrade Tax:** Kubernetes proti 4 mash e minor version release kore (~14 month support window); deprecated APIs ar Operator CRD upgrade continuous engineering effort ney.
- **Misconfiguration Blast Radius:** Ekta bhul ClusterRole, missing Memory limit, ba bad PDB cluster-wide outage create korte pare.

### Alternatives
- **AWS ECS / Fargate & Google Cloud Run:** Stateless microservices ar serverless container workloads er jonno zero control-plane maintenance (dekhun [Serverless Architecture](/track-10-architecture-patterns/06-serverless-architecture)).
- **HashiCorp Nomad:** Lightweight scheduler jekhane K8s er complex networking/CRD overhead charai containers ar non-container binaries run kora jay.
- **Managed Platform-as-a-Service (Render, Railway, Fly.io):** Early-stage startup er jonno fastest time-to-production without hiring a platform team.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: CPU Limits Causing Severe p99 Latency Spikes (CFS Throttling)
- **Symptom:** Checkout API er average CPU matro 35%, node 60% idle, kintu p99 response time 40ms theke hothat 600ms e spike kore. Prometheus e `container_cpu_cfs_throttled_periods_total` 40% er upore.
- **Root cause:** `limits.cpu: "500m"` set kora chilo. Multi-threaded Go/Node/JVM runtime short burst e 100ms Linux CFS window er 50ms quota 15ms ei burn kore fele, ar baki 85ms kernel puro process freeze kore rakhe.
- **Fix:** Latency-sensitive stateless services theke `limits.cpu` remove korun, kintu realistic `requests.cpu` always rakhun (requests guaranteed CPU shares dey, ar node idle thakle burst korte dey). Strict multi-tenant isolation lagle `requests.cpu` enough boro rakhun ar container thread count (`GOMAXPROCS` via `automaxprocs`) match korun.

### Pitfall 2: PDB Deadlock Blocking Cluster Upgrades and Node Drains
- **Symptom:** EKS/GKE node pool upgrade 2 hours dhore stuck hoye ache. Logs e error: `Cannot evict pod as it would violate the pod's disruption budget`.
- **Root cause:** Ekta Deployment e `replicas: 1` ar PDB te `minAvailable: 1` (ba `replicas: 2` ar `minAvailable: 100%`) set kora ache. Allowed disruptions holo `0`, tai `kubectl drain` kokhonoi Pod evict korte pare na. Same issue hoy jokhon ekta Pod `CrashLoopBackOff` e thake ar default `IfHealthyBudget` policy drain block kore.
- **Fix:** Kokhono `replicas: 1` workload e `minAvailable: 1` diben na; minimum `replicas: 2` with `maxUnavailable: 1` ba `minAvailable: 50%` use korun. Kubernetes 1.27+ e `unhealthyPodEvictionPolicy: AlwaysAllow` enable korun jate broken Pods cluster maintenance freeze na kore.

### Pitfall 3: HPA and VPA Fighting in an Oscillation Loop
- **Symptom:** Pod replica count 4 theke 20 e uthche, abar 10 minute por 4 e namche, ar Pod gulo bar bar OOMKill ba Evict hoye restart hochhe — jodio user traffic completely flat.
- **Root cause:** Ek e Deployment e HPA (target CPU 60%) ar VPA (`updateMode: Auto`) duitai CPU metric er upor operate korche. Traffic barle HPA scale-up kore per-Pod CPU 30% e name; VPA sheta dekhe CPU request ardhek kore Pod evict kore; tokhon per-Pod CPU abar 75% hoye jay ar HPA abar scale-up kore.
- **Fix:** Same resource metric (CPU/Memory) e HPA ar VPA kokhono eksathe run korben na. Hoy VPA `Off` mode e rekhe monthly CI PR diye requests update korun, othoba HPA ke custom application metric (RPS, queue depth via KEDA) e shift kore VPA ke shudhu CPU/Memory rightsizing e use korun.

### Pitfall 4: Single-AZ Failure Wiping Out All Replicas Despite `replicas: 4`
- **Symptom:** Cloud provider er `us-east-1a` Availability Zone e network degradation hoy, ar apnar `replicas: 4` service 100% down hoye jay.
- **Root cause:** Deployment e `topologySpreadConstraints` ba `podAntiAffinity` chilo na. Scale-up er shomoy `us-east-1a` te recently provisioned khali node chilo, tai `kube-scheduler` bin-packing score er jonno 4 ta Pod kei ek e AZ te place kore diyechilo.
- **Fix:** Shob Tier-1 service e `topologySpreadConstraints` (`topologyKey: topology.kubernetes.io/zone`, `maxSkew: 1`, `whenUnsatisfiable: DoNotSchedule`) mandatory korun, ar Admission Controller (Kyverno ba OPA Gatekeeper) diye cluster level e enforce korun.

### Pitfall 5: Missing Graceful Shutdown (`preStop`) Causing 502 Errors on Deployments
- **Symptom:** Proti deployment ba HPA scale-down er shomoy load balancer 5-15 second er jonno 0.5% HTTP 502 Bad Gateway error log kore, jodio app code e zero bug ache.
- **Root cause:** Pod terminate howar shomoy `kubelet` SIGTERM pathano ar `kube-proxy` / Ingress controller er iptables/EndpointSlice theke Pod IP remove howa **concurrently** ghote. App 50ms e shutdown hoye jay, kintu Ingress controller er route table update hote 2-3 second lage — ei window te notun request dead Pod e giye 502 khay (rollout mechanics details dekhun [Deployment & Release Strategies](/track-11-devops-cloud/06-deployment-strategies)).
- **Fix:** Container e `lifecycle.preStop` hook (`sleep 10`) add korun, app code e `SIGTERM` catch kore in-flight requests drain korun, ar `terminationGracePeriodSeconds` ke `preStop + maxRequestTimeout` (jemon 45s) er cheye boro rakhun.

### 1-Minute Cheat Sheet

- **QoS Priority:** `Guaranteed` (`req == lim` for CPU and Memory) → `Burstable` → `BestEffort` (first to be OOM-evicted). Never ship `BestEffort` to production.
- **CPU vs Memory Limits:** Always set `requests.cpu`, `requests.memory`, and `limits.memory` (`req == lim` for critical apps). Omit `limits.cpu` on latency-sensitive apps to avoid Linux CFS 100ms throttling.
- **Autoscaling Layers:** HPA scales Pods on CPU/custom metrics; KEDA scales Pods on event queues down to 0; VPA rightsizes Pod resources (never combine with CPU HPA); Cluster Autoscaler / Karpenter provisions worker nodes.
- **PDB Golden Rule:** Always pair `replicas >= 2` with `PodDisruptionBudget` (`maxUnavailable: 1` or `minAvailable: 67%`), and set `unhealthyPodEvictionPolicy: AlwaysAllow`.
- **Multi-AZ Resilience:** Use `topologySpreadConstraints` (`topologyKey: topology.kubernetes.io/zone`, `maxSkew: 1`) instead of relying solely on heavy `podAntiAffinity`.
- **Dedicated Node Pools:** Combine Node **Taints** (repel unwanted Pods) + Pod **Tolerations** (allow landing) + **Node Affinity** (attract strictly to target pool).
- **StatefulSets:** Give stable Pod ordinals (`app-0`), Headless Service DNS, and sticky PVCs via `volumeClaimTemplates`. Set `persistentVolumeClaimRetentionPolicy` explicitly and prefer managed DBs unless you have dedicated SRE ownership.
- **Helm vs Kustomize:** Use **Helm** for packaging and third-party charts; use **Kustomize** for template-free environment overlays and auto-hashed ConfigMaps in GitOps pipelines.
- **Operators & CRDs:** Encode Day-2 operational runbooks (failover, backups, upgrades) in idempotent, level-triggered reconciliation loops backed by Informer caches, Status subresources, and Finalizers.
- **Zero-Downtime Rollouts:** Always configure `readinessProbe`, `maxUnavailable: 0`, `lifecycle.preStop` (`sleep 10`), and graceful `SIGTERM` draining together.
