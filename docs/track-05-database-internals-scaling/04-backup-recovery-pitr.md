---
title: "Backup, Recovery & Point-in-Time Restore"
description: "Logical vs physical backups, WAL archiving and PITR, RPO/RTO targets, cloud snapshots, restore drills, and pgBackRest / pg_dump setups."
---

# Backup, Recovery & Point-in-Time Restore

> Replication apnake hardware crash theke bachay, kintu bhul kore `DELETE` ba `DROP TABLE` chalale shei disaster shob replica te millisecond e chhoriye dey. Ei module e shikhben kivabe production-grade backup, WAL archiving, ar Point-in-Time Recovery (PITR) design kore data loss er haat theke system bachaben.

**Prerequisites:** [Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm) · [Replication](/track-05-database-internals-scaling/02-replication) · [Availability, Reliability & Durability](/track-01-foundations/04-availability-reliability-basics)

## 1. Core Intuition & Problem Statement

Dhorun shokal 11:14 AM e apnar fintech platform e ekjon engineer ekta hotfix migration run korlo. Tar target chilo purono expired session delete kora, kintu bhul terminal tab e production PostgreSQL e `DELETE FROM invoices;` chole gelo — `WHERE` clause ta missing! 4 second er moddhe 2.4 million invoice row gayeb.

Prothom je kotha ta junior engineer der mathay ashe: *"Chinta nai, amader to streaming read replica ache — okhan theke data niye ashi!"* Kintu real world e streaming replica 80 millisecond er moddhei sei same `DELETE` WAL record ta apply kore felse. **Replication kono backup na.** Replication apnake machine failure theke high availability dey, kintu human error, buggy application deploy, silent data corruption, ba ransomware attack shob replica te instantly mirror kore dey.

Ekta solid backup ar recovery architecture na thakle ki ki bhenge pore:

- **Nightly dump gap (huge data loss):** Jodi shudhu protidin raat 2:00 AM e ekta `pg_dump` cron chole, tahole shokal 11:14 AM er incident e apni **9 ghonta 14 minute er paid order, user signup, ar financial ledger entry** permanently haraben.
- **Unacceptable downtime:** 2 TB database jodi plain SQL dump theke restore korte jan, index rebuild shoho 12 theke 18 ghonta lege jete pare — tokhon business er shob operation bondho.
- **Schrodinger's backup:** 6 mash dhore nightly backup job "green" dekhacche, kintu ashol disaster er din restore korte giye dekha gelo backup file corrupted, encryption key missing, ba disk space sesh howay file truncate hoye gese.
- **Region ba account compromise:** Jodi backup gulo primary database er same server ba same AWS account e unprotected thake, tahole ekta ransomware attack ba leaked admin credential database ar backup dui-i eksathe delete kore dite pare.

Ekta shohoj analogy bhabun: ekta **video game er checkpoint ar replay log**. Protiti raat 2:00 AM e apni game er full state save korchen — eta holo apnar **Base Backup**. Tarpor 2:00 AM theke protiti second e apni je button press korchen, tar exact timestamped log alada jaigay record hocche — eta holo **Write-Ahead Log (WAL) Archive**. Ekhon shokal 11:14:02 AM e jodi bhul kore character mere felen, apni 2:00 AM er save file load kore replay log ta 11:13:59 AM porjonto fast-forward chalaben. Thik accident er 3 second age game state restore hoye jabe — etai **Point-in-Time Recovery (PITR)**.

Real production e eta shudhu theoretical best practice na, survival requirement. 2017 e GitLab er famous incident e production database accidentally `rm -rf` hoye gechilo, ar 5 ta backup mechanism er moddhe 4 ta-i fail korechilo — fole 6 ghontar user data haraye gese. Payment system, e-commerce order ledger, healthcare record, ar SaaS platform er jonno strict recovery SLA (jemon RPO 1 minute, RTO 30 minute) ar automated restore verification industry standard.

## 2. Architecture & Visual Diagram

Nicher architecture diagram ta ekta production PostgreSQL cluster er complete backup, continuous WAL archiving, immutable off-site storage, PITR recovery, ar automated restore-drill pipeline dekhay.

```mermaid
flowchart LR
  subgraph PROD["Production VPC (Primary Region)"]
    APP["App Services"] --> PG_PRI[("PostgreSQL Primary\nPGDATA + pg_wal")]
    PG_PRI -. "streaming replication" .-> PG_STBY[("Hot Standby Replica")]
    PG_PRI -->|"archive-push (continuous WAL)"| ARCH["pgBackRest Agent"]
    PG_STBY -->|"scheduled full/diff/incr"| BKP_AGENT["Backup Runner"]
  end

  subgraph REPO["Isolated Security Account (Immutable Storage)"]
    S3_PRI[("S3 Primary Repo\nObject Lock + KMS")]
    S3_DR[("S3 Cross-Region DR\nCRR Replica")]
    S3_PRI -. "async cross-region replication" .-> S3_DR
  end

  ARCH -->|"TLS + zstd + AES-256"| S3_PRI
  BKP_AGENT -->|"parallel upload"| S3_PRI

  subgraph RECOVERY["Recovery & Verification VPC"]
    PITR_NODE[("PITR Recovery Host\nrecovery_target_time")]
    DRILL_JOB["Automated Restore Drill\n(Nightly / Weekly)"]
    PROM["Prometheus & Alerts"]
  end

  S3_PRI -->|"base backup + WAL replay"| PITR_NODE
  S3_PRI -->|"verify + test restore"| DRILL_JOB
  DRILL_JOB -->|"RTO / RPO / integrity metrics"| PROM
```

**Diagram walkthrough:**

- **PostgreSQL Primary & Standby:** Primary live traffic serve kore ar protiti completed 16 MB WAL segment continuous bhabe **pgBackRest Agent** diye archive kore. Heavy base backup (Full, Differential, Incremental) standby replica theke neya hoy, jate primary er disk I/O ar CPU spike na kore ([Replication](/track-05-database-internals-scaling/02-replication)).
- **Isolated S3 Repository with Object Lock:** Backup ar WAL segment gulo production AWS/GCP account theke completely alada ekta **security/backup account** e store hoy ([Object & Blob Storage (S3)](/track-06-nosql-specialized-stores/08-object-storage-s3)). S3 Object Lock (WORM — Write Once, Read Many) enable thakay ransomware ba compromised root key diyeo backup delete kora jay na, ar KMS diye client/server-side encryption enforce hoy ([Encryption & Secrets Management](/track-12-security/07-encryption-secrets-management)).
- **Cross-Region DR Bucket:** Puro region (jemon `ap-southeast-1`) down hole jate backup survive kore, shejonno asynchronous cross-region replication arekta geographically distant region e copy rakhe.
- **PITR Recovery Host:** Disaster hole fresh host e base backup + exact target timestamp porjonto WAL replay kore data recover kora hoy — broken primary disk age overwrite kora hoy na.
- **Automated Restore Drill:** Nightly ba weekly ephemeral environment e automatically latest backup restore kore data integrity check chalay ar measured RTO/RPO metric **Prometheus** e pathay ([Metrics & Prometheus](/track-13-observability/03-metrics-and-prometheus)).

## 3. Deep Dive & Working Mechanism

### 3.1 RPO & RTO for Databases

Backup architecture design shuru hoy tool diye na — dui-ta business metric diye: **RPO** ar **RTO**.

1. **RPO (Recovery Point Objective):** Disaster hole maximum **koto shomoyer data harano** business afford korte parbe.
   - Nightly `pg_dump` at 02:00 UTC → worst-case **RPO = 24 hours**.
   - Physical base backup + WAL archiving with `archive_timeout = 60s` → worst-case **RPO <= 60 seconds** (active WAL segment flush howar age primary disk completely destroy hole).
   - Synchronous standby + streaming WAL receiver (`pg_receivewal --synchronous`) → **RPO = 0 seconds** (zero committed transaction loss), kintu write latency bare.

2. **RTO (Recovery Time Objective):** Incident declare korar por **koto shomoyer moddhe** database abar production read/write traffic serve korte parbe.
   - RTO shudhu file download time na! Real RTO er formula:
     `Total RTO = Detection Time + Decision Time + Provisioning + Base Backup Restore + WAL Replay + Verification + App Cutover + Cache Warmup`

Concrete numbers diye dekhi ekta **2 TB PostgreSQL database** er recovery math:

- **Logical restore (`pg_restore -j 8`):** Data insert + B-tree/GIN index rebuild mile average ~40 MB/s effective throughput. `2,000,000 MB / 40 MB/s ≈ 50,000 seconds ≈ 13.9 hours`. Jodi apnar SLA RTO 1 hour hoy, tahole logical backup completely disqualify!
- **Physical restore (`pgBackRest --process-max=8` from S3):** 10 Gbps network link e compressed backup ~600 MB/s effective rate e download ar decompress hoy. `2,000,000 MB / 600 MB/s ≈ 3,333 seconds ≈ 55 minutes`. Tarpor 12 GB archived WAL replay at ~200 MB/s ≈ `60 seconds`. Total technical restore ≈ **~56 minutes**.
- **Cloud volume snapshot restore (EBS / PD):** Storage control plane 2–5 minute er moddhe snapshot theke notun volume attach kore DB boot kore dey. Kintu lazy block hydration er karone prothom 30–60 minute e cold read p99 latency 5ms theke 50ms+ e jump korte pare (Fast Snapshot Restore ba pre-warming chhara).

Multi-region failover ar full disaster recovery tiers (Backup & Restore vs Pilot Light vs Warm Standby vs Active-Active) niye aro bistarito ache [High Availability, Disaster Recovery & Multi-Region](/track-14-reliability-sre/04-high-availability-disaster-recovery) module e.

### 3.2 Logical vs Physical Backups

Database backup duita fundamentally alada layer e kaaj kore: **SQL/row layer (Logical)** ar **raw filesystem/page layer (Physical)**.

#### Logical Backups (`pg_dump`, `pg_dumpall`, `mysqldump`)

Logical backup database er sathe normal client connection open kore, ekta `REPEATABLE READ` snapshot transaction shuru kore ([Concurrency Control: MVCC & Locking](/track-04-relational-databases/04-concurrency-control-mvcc-locking)), ar protiti table scan kore DDL (`CREATE TABLE`, `CREATE INDEX`) ar data (`COPY` stream) export kore.

- **Format choice matters (`pg_dump`):**
  - Plain SQL (`-Fp`): human-readable, kintu single-threaded restore (`psql`), parallel kora jay na.
  - Custom (`-Fc`): compressed single archive file, `pg_restore` diye parallel restore (`-j N`) ar single-table selective restore support kore.
  - Directory (`-Fd`): ekta folder e protiti table alada compressed file hisebe dump kore — **dump ar restore dui-tai parallel** (`-j 4`) kora jay, production logical backup er best format.
- **Under-the-hood strengths:**
  - **Portable:** PostgreSQL 14 (x86_64) theke PostgreSQL 16 (ARM64 Graviton) e directly restore kora jay.
  - **Bloat-free & smaller:** Dead tuples ar raw B-tree index pages copy hoy na — shudhu live rows ar `CREATE INDEX` statement save hoy. Ekta 500 GB bloated DB er compressed logical dump matro 80–120 GB hote pare.
  - **Granular restore:** Ekta matro accidentally dropped table (`-t public.invoices`) ba specific schema restore kora shohoj.
- **Under-the-hood limits:**
  - **MVCC Bloat Trap:** Dump joto ghonta dhore chole, tar `REPEATABLE READ` transaction active thake — fole `autovacuum` shei snapshot er por create howa dead tuples clean korte pare na. High-write table e 3 ghontar `pg_dump` massive table bloat create kore.
  - **No PITR:** Logical dump shudhu dump start howar exact muhurter snapshot dey; majhkhaner kono timestamp e jawa jay na.
  - **Slow restore:** Restore er shomoy protiti row re-insert, constraint check, ar protiti index scratch theke build korte hoy.

#### Physical Backups (`pg_basebackup`, `pgBackRest`, `WAL-G`, `XtraBackup`)

Physical backup SQL layer bypass kore directly disk theke `PGDATA` directory er raw binary files (8 KB heap pages, B-tree index pages, `pg_xact` commit logs, visibility maps) byte-for-byte copy kore.

**Torn-Page Problem & Consistent Fuzzy Copy:**
Database live writes accept korar shomoy physical file copy korle ekta serious problem hoy: backup tool jokhon ekta 8 KB page porche, thik shei muhurte OS page cache 4 KB flush kore dise — fole backup file e half-old, half-new **torn page** dhuke jete pare! PostgreSQL eta cleanly solve kore **Backup Label + Full Page Writes** mechanism diye:

1. Backup tool `SELECT pg_backup_start('label', false);` call kore. Postgres ekta checkpoint trigger kore ar start **LSN (Log Sequence Number)** record kore.
2. `full_page_writes = on` thakay, checkpoint er por kono 8 KB page e prothom bar modification hole Postgres shudhu delta na likhe **puro 8 KB page er clean image** WAL e likhe dey ([Storage Engines: B-Trees vs LSM-Trees](/track-05-database-internals-scaling/01-storage-engines-btree-vs-lsm)).
3. Backup tool parallel worker diye `PGDATA` er shob data file copy kore (ei copy ta inherently "fuzzy", mane different files different point in time er).
4. Copy shesh hole `SELECT pg_backup_stop();` call kora hoy. Postgres ekta end-of-backup WAL record lekhe, `backup_label` content return kore, ar wait kore joto shomoy na start LSN theke stop LSN porjonto shob WAL segment archive hoy.
5. Restore er shomoy Postgres `backup_label` pore start checkpoint LSN theke minimum stop LSN porjonto WAL replay kore. WAL e thaka full-page images shob torn page overwrite kore dey — fole database 100% consistent state e pouchay!

#### Full, Differential & Incremental Physical Backups

Protidin 2 TB Full backup neya expensive ar slow. Tai physical backup tools tin-ta tier combine kore:

- **Full Backup:** Puro `PGDATA` copy kore (baseline). Usually weekly (e.g., Sunday 02:00 UTC).
- **Differential Backup:** Last **Full** backup er por theke shudhu je files/pages change hoise shegulo copy kore. Restore korte shudhu `1 Full + 1 Diff` lage (fast RTO). Usually daily.
- **Incremental Backup:** Last **je kono** backup (Full, Diff, ba Incr) er por theke changed files/pages copy kore. Fastest backup ar smallest storage, kintu restore e chain (`Full + Diff + Incr1 + Incr2`) apply korte hoy.
- **Block-Level Incremental (PostgreSQL 17+ & pgBackRest):** Traditional file-level incremental e 1 GB relation file er matro ekta 8 KB page change holeo puro 1 GB file copy korte hoto. PostgreSQL 17 er `summarize_wal = on` + `pg_basebackup --incremental` (ar pgBackRest er page-level delta checksum) shudhu modified 8 KB blocks copy kore, storage ar network bandwidth 80–95% komiye dey.

### 3.3 WAL Archiving & Point-in-Time Recovery (PITR) Internals

WAL archiving ar PITR ekshathe kaaj kore database ke ekta **time machine** baniye dey. Nicher sequence diagram e puro lifecycle ta trace kora holo — normal operation theke shuru kore accidental `DELETE` er 3 second age restore ar timeline branching porjonto.

```mermaid
sequenceDiagram
  participant App as "Application"
  participant Pri as "PG Primary (TL 1)"
  participant Repo as "S3 Backup Repo"
  participant Rec as "PITR Recovery Host"

  Note over Pri,Repo: "02:00 UTC — Scheduled Base Backup"
  Pri->>Repo: "Full Base Backup (Start LSN 0/4000000)"
  loop "Continuous WAL Archiving (every 16 MB or 60s)"
    App->>Pri: "COMMIT transactions"
    Pri->>Repo: "archive-push WAL segment (00000001...)"
  end
  App->>Pri: "11:14:02 UTC — Accidental DELETE FROM invoices"
  Pri->>Repo: "archive-push WAL containing DELETE"

  Note over Repo,Rec: "11:20 UTC — Incident Declared, PITR Started"
  Repo->>Rec: "Restore 02:00 Base Backup to clean PGDATA"
  Rec->>Rec: "Write recovery.signal + target_time 11:13:59 UTC"
  loop "Archive Recovery Replay"
    Rec->>Repo: "archive-get WAL segments sequentially"
    Rec->>Rec: "Replay WAL records up to 11:13:59 UTC"
  end
  Rec->>Rec: "Pause at target (verify row counts via SQL)"
  Rec->>Rec: "Promote -> Switch to Timeline 2 (00000002)"
  Rec->>Repo: "Upload 00000002.history + new Timeline 2 WAL"
```

#### Step-by-Step WAL Archiving Mechanics

1. **WAL Generation:** Protiti `INSERT`, `UPDATE`, `DELETE`, ar DDL commit howar age `pg_wal/` directory te 16 MB segment file e sequential binary log hisebe lekha hoy (e.g., `000000010000000A0000004F`).
2. **Segment Switch & `archive_timeout`:** Jokhon 16 MB segment bhore jay — othoba low-traffic database e `archive_timeout = 60` second par hoy — Postgres current segment close kore notun segment open kore ar `pg_wal/archive_status/<segment>.ready` file toiri kore.
3. **Archiver Process:** Dedicated `archiver` background process `.ready` file dekhe `archive_command` chalay (jemon `pgbackrest --stanza=prod archive-push %p`).
4. **Durability Handshake:** `archive_command` jodi **exit code 0** return kore (mane WAL segment safely S3 te upload ar checksum-verified hoise), shudhu tokhon-i Postgres `.ready` ke `.done` e rename kore ar segment ta recycle korar permission dey. Exit code non-zero hole Postgres retry korte thake — ar local `pg_wal/` disk full howar risk thake.
5. **Async Spooling for High Write Throughput:** Single-threaded `archive_command` high-write load e (jemon 150 MB/s WAL generation during bulk load) S3 network latency er karone pechone pore jete pare. `pgBackRest` er `archive-async=y` + `process-max=4` parallel background thread e multiple WAL segment eksathe upload kore, fole `archive_command` millisecond e return kore.

#### Step-by-Step PITR Execution & Recovery Targets

Incident hole PITR 6 ta strict step follow kore:

1. **Preserve the crime scene:** Kokhonoi broken production primary er disk overwrite korben na. Fresh host ba volume provision korun — forensic audit ar fallback er jonno original data lagte pare.
2. **Restore base backup:** Incident timestamp er **age** neya latest valid Full (+ Diff/Incr) backup restore korun.
3. **Choose exact recovery target:** Postgres 5 dhoroner target support kore:
   - `recovery_target_time`: e.g. `'2026-12-19 11:13:59+00'` (most common for human errors).
   - `recovery_target_xid`: exact transaction ID (jodi `pg_waldump` diye exact bad transaction ID ber koren).
   - `recovery_target_lsn`: exact WAL byte offset (e.g. `'A/4F1280C0'`).
   - `recovery_target_name`: named restore point ja risky migration er thik age `SELECT pg_create_restore_point('pre_v42_migration');` diye create kora hoyechilo ([Schema Design Patterns & Zero-Downtime Migrations](/track-04-relational-databases/06-schema-design-and-migrations)).
   - `recovery_target = 'immediate'`: base backup consistent howar shathe shathe stop (minimum WAL replay).
4. **Always use `recovery_target_action = 'pause'`:** Default `'pause'` mode e Postgres target e pouche read-only state e theme jay. Apni SQL query chaliye verify korte paren lost rows fire esheche kina. Jodi dekhen bad `DELETE` ta 11:13:55 e hoyechilo, apni target adjust kore abar replay korte paren — kintu age promote kore felle oi instance e r pichone fera jay na.
5. **Surgical extraction vs Full cutover:** Shudhu ekta table er data harale, puro database rollback korle 11:14 theke 11:25 porjonto onno shob table er valid orders harabe! Tai best practice holo PITR instance theke `pg_dump -t public.invoices` diye shudhu lost rows export kore live production primary te merge kora. Puro database corrupted hole tokhon PITR instance ke `SELECT pg_wal_replay_resume();` diye promote kore app traffic cutover kora hoy.
6. **Timeline Branching (`00000001` -> `00000002`):** Promotion er shathe shathe Postgres timeline ID 1 theke 2 te increment kore ar `00000002.history` file archive e upload kore (ja record kore timeline 2 kon exact LSN e timeline 1 theke branch korlo). Keno? Karon timeline 1 er 11:14:02 porer WAL gulo S3 te ekhono ache! Timeline ID alada na hole notun primary er WAL filename purono broken timeline er WAL file ke overwrite kore repo corrupt kore felto.

### 3.4 Cloud Snapshots & Storage-Level Backups

Modern cloud environment e (AWS EBS, GCP Persistent Disk, Azure Managed Disks, ZFS/LVM) storage-level snapshot onek fast RTO dey, kintu tader internal mechanics na bujhe use korle silent corruption hoy.

- **Copy-on-Write (CoW) Incremental Storage:** Prothom EBS snapshot puro allocated disk blocks S3 te copy kore. Porer protiti snapshot shudhu last snapshot er por changed blocks upload kore. Ekta 2 TB volume e jodi protidin 20 GB data modify hoy, tahole 30 din er daily snapshot 60 TB na — matro ~2.6 TB storage ney. Delete korleo AWS block reference count maintain kore, tai purono snapshot delete korle notun snapshot bhange na.
- **Crash-Consistent vs Application-Consistent Snapshots:**
  - *Crash-consistent:* Live running database er disk e direct snapshot. Eta **shudhu tokhon-i safe** jokhon `PGDATA`, `pg_wal`, ar shob tablespace **ekta single volume** e thake (ba atomic multi-volume snapshot group use hoy). Boot korle Postgres crash-recovery chalaye uncommitted dirty state clean kore. Jodi `PGDATA` volume A te ar `pg_wal` volume B te thake ar tader snapshot 1 second gap e neya hoy, tahole restored DB **silently corrupted** hote pare!
  - *Application-consistent (Hybrid Snapshot + PITR):* Snapshot trigger korar age `pg_backup_start()`, snapshot create (API call returns in 1–2 seconds once CoW point-in-time is frozen), tarpor `pg_backup_stop()` kore `backup_label` save korun. Ete apni 2-minute fast snapshot restore **ar** 1-minute RPO continuous WAL PITR dui-tai ekshathe pan! AWS RDS Automated Backups internally thik ei hybrid pattern-i use kore.
- **Lazy Hydration (Cold Block Latency Trap):** EBS snapshot theke 2 TB volume create korte 2 minute lagleo, blocks ashole S3 tei thake ar first disk read e on-demand download hoy. Fole failover er por prothom 30–60 minute e database read latency 2ms theke 40–80ms e spike kore! Solution: critical DR snapshot e **Fast Snapshot Restore (FSR)** enable kora (pre-warmed, extra hourly cost), othoba restore er por `fio` / `pg_prewarm` diye hot tables pre-read kora.
- **Log-Structured Cloud Storage (Aurora / AlloyDB / Neon):** AWS Aurora ar Neon traditional disk snapshot ar WAL archiving ke storage layer ei merge kore felse. Database compute node shudhu redo log records 6-way replicated storage nodes e pathay; storage layer continuous background e page materialize kore. Fole **zero-copy instant cloning** ar **backtrack** (seconds er moddhe rewind) possible hoy.
- **The 3-2-1-1-0 Backup Rule:**
  - **3** copies of data (live DB + 2 backup copies)
  - **2** different storage types/tiers (e.g., local NVMe/EBS + S3 Object Storage)
  - **1** off-site / cross-region copy (region outage survival)
  - **1** immutable / air-gapped copy (S3 Object Lock Compliance mode in a separate AWS account — ransomware immunity)
  - **0** errors verified via automated restore drills

### 3.5 Backup Verification & Automated Restore Drills

Engineering team gulor shobcheye dangerous illusion holo: *"Amader backup cron daily success mail pathay, mane amra safe."* **An untested backup is not a backup — it is an unverified hypothesis.**

Production verification 3 ta layer e sajate hoy:

1. **Layer 1 — Repository & Checksum Verification (Daily, fast):**
   `pgbackrest --stanza=prod verify` S3 repo er protiti backup manifest, file size, SHA-1/SHA-256 checksum, ar continuous WAL sequence check kore (kono missing WAL segment hole sathe sathe alert dey). Ete database spin up korte hoy na.
2. **Layer 2 — Automated Ephemeral Restore Drill (Weekly or Nightly):**
   Ekta CI/CD pipeline ba Kubernetes CronJob isolated VPC te fresh container/VM launch kore, latest backup + recent WAL restore kore, Postgres boot kore, ar verify kore:
   - Cluster cleanly recovery complete kore online esheche kina (`pg_is_in_recovery() = false`).
   - Measured restore duration apnar **RTO budget** er niche ache kina.
   - Latest restored record timestamp vs live DB time apnar **RPO budget** er niche ache kina.
   - Critical tables e row-count invariants ar `amcheck` extension (`bt_index_check`) diye B-tree corruption check pass korche kina.
   - Result Prometheus metric hisebe push hoy; drill fail korle ba 7 din kono drill run na hole PagerDuty/Slack alert fire kore ([Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).
3. **Layer 3 — Quarterly Human GameDay Drill:**
   Automated script shob kichu catch kore na — jemon stale runbook command, expired KMS key permission, ba on-call engineer er muscle memory. Protiti quarter e ekjon on-call engineer real runbook follow kore staging environment e fresh region theke PITR execute kore ar gap gulo postmortem document e fix kore ([Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering), [Incident Management & Postmortems](/track-14-reliability-sre/07-incident-management-postmortems)).

## 4. Practical Examples (Code / SQL / Config)

### 4.1 Production pgBackRest & PostgreSQL 16 WAL Archiving Config

Nicher configuration ta ekta production PostgreSQL 16 primary er jonno **pgBackRest + S3 + zstd compression + AES-256 encryption + async WAL archiving** setup dekhay. Retention policy set kora hoyeche jate 4 week Full backup ar 14 din Differential backup thake, ar `archive_timeout = 60` guarantee kore je low-traffic shomoyeo worst-case RPO 1 minute er beshi hobe na.

```ini
# /etc/pgbackrest/pgbackrest.conf — Production PostgreSQL 16 backup repo on S3
[global]
# Store backups in an isolated backup-only S3 bucket with Object Lock enabled
repo1-type=s3
repo1-s3-bucket=acme-prod-pg-backups-immutable
repo1-s3-region=ap-southeast-1
repo1-s3-endpoint=s3.ap-southeast-1.amazonaws.com
repo1-s3-key-type=auto
repo1-path=/pgbackrest/orders-db

# Encrypt backups at rest before leaving the DB host (passphrase via KMS/secret manager)
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=REPLACE_VIA_ENV_PGBACKREST_REPO1_CIPHER_PASS

# zstd gives ~3x faster compression/decompression than gzip with better ratio
compress-type=zst
compress-level=3

# Retention: keep 4 weekly full backups and 14 differential backups; auto-expire older WAL
repo1-retention-full=4
repo1-retention-diff=14

# Parallelism and async WAL spooling so archive_command never stalls the primary
process-max=4
archive-async=y
spool-path=/var/spool/pgbackrest
archive-push-queue-max=20GiB
start-fast=y
log-level-console=info
log-level-file=detail

[orders-prod]
pg1-path=/var/lib/postgresql/16/main
pg1-port=5432
pg1-user=postgres
```

Ei config er shathe match kore `postgresql.conf` e WAL archiving ar crash-safety parameter gulo set korte hoy:

```ini
# /etc/postgresql/16/main/conf.d/99-backup-pitr.conf
wal_level = replica                # Required for physical backups, PITR, and streaming replicas
archive_mode = on                  # Enable continuous WAL archiving
archive_command = 'pgbackrest --stanza=orders-prod archive-push %p'
archive_timeout = 60               # Force WAL segment switch every 60s -> caps RPO at ~1 minute
full_page_writes = on              # Mandatory to prevent torn pages during physical backups
wal_compression = zstd             # Shrinks full-page images in WAL by 50-70%
max_wal_size = 8GB                 # Reduces checkpoint frequency under heavy write load
checkpoint_completion_target = 0.9 # Spreads checkpoint disk writes smoothly
```

Ekhane lokkho korun: `archive-push-queue-max=20GiB` ekta vital safety valve — jodi S3 outage hoye archive push fail korte thake, pgBackRest unlimited disk khaye primary crash korar age alertable threshold e queue cap korbe.

### 4.2 Executing a Point-in-Time Restore (PITR) Runbook

Dhorun 11:14:02 UTC te `DELETE FROM invoices;` accidental migration chole gese. Nicher runbook script ta dekhay kivabe safe bhabe ekta **isolated recovery host** e thik 11:13:59 UTC te database restore kore, paused state e data verify kore, tarpor decision nite hoy (full promote naki surgical table export).

```bash
#!/usr/bin/env bash
# pitr-restore-runbook.sh — Safe Point-in-Time Recovery to an isolated host
set -euo pipefail

readonly STANZA="orders-prod"
readonly PGDATA="/var/lib/postgresql/16/main"
readonly TARGET_TIME="2026-12-19 11:13:59+00"
readonly EXPORT_FILE="/tmp/recovered_invoices_20261219.dump"

# 1. Inspect available backups and confirm WAL archive covers TARGET_TIME
pgbackrest --stanza="${STANZA}" info

# 2. Ensure PostgreSQL is stopped on the isolated recovery host before restoring
systemctl stop postgresql@16-main

# 3. Restore base backup + configure recovery_target_time with target-action=pause
#    --delta skips already matching files if reusing a warm standby disk
pgbackrest --stanza="${STANZA}" \
  --delta \
  --type=time \
  --target="${TARGET_TIME}" \
  --target-action=pause \
  --process-max=4 \
  restore

# 4. Start PostgreSQL — it enters archive recovery, replays WAL up to TARGET_TIME, and pauses
systemctl start postgresql@16-main

# 5. Wait until recovery reaches the paused state at TARGET_TIME
until sudo -u postgres psql -tAc "SELECT pg_is_wal_replay_paused();" | grep -qx "t"; do
  echo "Replaying WAL toward ${TARGET_TIME}..."
  sleep 3
done

# 6. Verify recovered data in read-only paused mode BEFORE promoting
sudo -u postgres psql -d orders -c "
  SELECT count(*) AS invoice_rows,
         max(updated_at) AS latest_invoice_ts
  FROM public.invoices;
"

# 7a. Option A (Surgical Recovery): dump only the accidentally deleted table for live merge
sudo -u postgres pg_dump -d orders -Fc -t public.invoices -f "${EXPORT_FILE}"
echo "Surgical dump ready at ${EXPORT_FILE}"

# 7b. Option B (Full Cutover): uncomment ONLY if replacing the entire production primary
# sudo -u postgres psql -c "SELECT pg_wal_replay_resume();"
```

Khub important ekta habit: boro kono schema migration ba cleanup script run korar thik age live primary te ekta named restore point baniye rakhun:

```sql
-- Create a named PITR restore point immediately before a risky production migration
SELECT pg_create_restore_point('before_invoice_cleanup_20261219');

-- After a full cutover, inspect the new timeline ID to confirm clean branching
SELECT timeline_id, redo_lsn, checkpoint_time
FROM pg_control_checkpoint();
```

Named restore point thakle incident er por exact second khojar tension thake na — directly `--type=name --target="before_invoice_cleanup_20261219"` diye millisecond-accurate restore kora jay.

### 4.3 Production Logical Backup & Selective Restore with `pg_dump`

Chhoto-majhari database (< 100 GB), major version upgrade, ba compliance archival er jonno logical backup khub useful. Nicher script ta parallel directory format (`-Fd`), zstd compression, lock timeout protection, ar SHA-256 checksum verification shoho ekta production-ready `pg_dump` + selective `pg_restore` workflow dekhay.

```bash
#!/usr/bin/env bash
# logical-backup.sh — Hardened parallel pg_dump with checksum and selective restore example
set -euo pipefail

readonly DB_HOST="${DB_HOST:?DB_HOST must be set}"
readonly DB_NAME="orders"
readonly DB_USER="backup_ro"
readonly BACKUP_ROOT="/var/backups/pg-logical"
readonly TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
readonly DUMP_DIR="${BACKUP_ROOT}/${DB_NAME}_${TIMESTAMP}"
readonly JOBS=4

mkdir -p "${DUMP_DIR}"

# Guard against blocking production DDL: abort dump if table metadata lock takes > 10s
export PGOPTIONS="-c lock_timeout=10000 -c statement_timeout=3600000"

# Run parallel directory-format dump with zstd compression (PostgreSQL 16+)
# Read from a dedicated replica whenever possible to avoid MVCC bloat on primary
pg_dump \
  --host="${DB_HOST}" \
  --username="${DB_USER}" \
  --dbname="${DB_NAME}" \
  --format=directory \
  --jobs="${JOBS}" \
  --compress=zstd:3 \
  --no-owner \
  --no-privileges \
  --verbose \
  --file="${DUMP_DIR}"

# Generate SHA-256 manifest of all dumped files for integrity verification
(cd "${DUMP_DIR}" && sha256sum ./* > SHA256SUMS)

# Verify archive structure by listing table of contents without touching any database
pg_restore --list "${DUMP_DIR}" > "${DUMP_DIR}/toc.txt"
echo "Logical backup completed and verified: ${DUMP_DIR}"

# Example: Selective parallel restore of a single table into a staging database
# pg_restore --host=staging-db --username=postgres --dbname=orders_staging \
#   --jobs=4 --table=invoices --schema=public --single-transaction "${DUMP_DIR}"
```

Ekhane `PGOPTIONS="-c lock_timeout=10000"` keno deya hoyeche? Karon `pg_dump` protiti table er upor `ACCESS SHARE` lock ney. Jodi thik shei shomoy kono `ALTER TABLE` (`ACCESS EXCLUSIVE` lock) queue te wait korte thake, `pg_dump` tar pechone atke giye poroborti shob app query block kore dite pare! 10-second `lock_timeout` shei cascading outage prevent kore.

### 4.4 Automated Restore-Drill Verifier & Prometheus Metric Exporter

Restore drill automate na korle sheta 2 mash por keu r chalay na. Nicher TypeScript (Node.js 20+) verifier ta ephemeral restored PostgreSQL instance er against e connect hoye recovery status, actual RPO lag, measured RTO budget, ar B-tree index integrity (`amcheck`) validate kore, tarpor Prometheus Node Exporter textfile metric write kore.

```ts
// verify-restore-drill.ts — Validates a freshly restored PostgreSQL 16 instance against RTO/RPO SLAs
// Run: npx tsx verify-restore-drill.ts
import { writeFile } from 'node:fs/promises';
import { Client } from 'pg';

interface DrillConfig {
  readonly connectionString: string;
  readonly restoreDurationSeconds: number;
  readonly maxAllowedRtoSeconds: number;
  readonly maxAllowedRpoSeconds: number;
  readonly minExpectedInvoices: number;
  readonly metricsOutputPath: string;
}

interface DrillResult {
  readonly passed: boolean;
  readonly rtoSeconds: number;
  readonly rpoSeconds: number;
  readonly invoiceRowCount: number;
  readonly corruptedIndexes: number;
  readonly failures: readonly string[];
}

const QUERY_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;

async function runRestoreVerification(cfg: DrillConfig): Promise<DrillResult> {
  const client = new Client({
    connectionString: cfg.connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: QUERY_TIMEOUT_MS,
  });

  const failures: string[] = [];
  let rpoSeconds = Number.POSITIVE_INFINITY;
  let invoiceRowCount = 0;
  let corruptedIndexes = 0;

  await client.connect();
  try {
    // 1. Confirm the restored instance exited recovery and is promoted
    const recoveryRes = await client.query<{ in_recovery: boolean }>(
      'SELECT pg_is_in_recovery() AS in_recovery;'
    );
    if (recoveryRes.rows[0]?.in_recovery !== false) {
      failures.push('Database is still in recovery mode instead of promoted');
    }

    // 2. Measure actual RPO using the freshest business timestamp in the restored DB
    const freshnessRes = await client.query<{ row_count: string; lag_seconds: number | null }>(`
      SELECT count(*)::text AS row_count,
             EXTRACT(EPOCH FROM (now() - max(created_at)))::double precision AS lag_seconds
      FROM public.invoices;
    `);
    invoiceRowCount = Number(freshnessRes.rows[0]?.row_count ?? 0);
    rpoSeconds = Math.max(0, Math.round(freshnessRes.rows[0]?.lag_seconds ?? 999_999));

    if (invoiceRowCount < cfg.minExpectedInvoices) {
      failures.push(`Invoice count ${invoiceRowCount} below floor ${cfg.minExpectedInvoices}`);
    }
    if (rpoSeconds > cfg.maxAllowedRpoSeconds) {
      failures.push(`Measured RPO ${rpoSeconds}s exceeds SLA ${cfg.maxAllowedRpoSeconds}s`);
    }
    if (cfg.restoreDurationSeconds > cfg.maxAllowedRtoSeconds) {
      failures.push(
        `Measured RTO ${cfg.restoreDurationSeconds}s exceeds SLA ${cfg.maxAllowedRtoSeconds}s`
      );
    }

    // 3. Run amcheck B-tree structural verification on critical indexes
    const indexesRes = await client.query<{ index_name: string }>(`
      SELECT (schemaname || '.' || indexname) AS index_name
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename IN ('invoices', 'ledger_entries');
    `);

    for (const row of indexesRes.rows) {
      try {
        await client.query('SELECT bt_index_check(index => $1::regclass);', [row.index_name]);
      } catch (err) {
        corruptedIndexes += 1;
        const message = err instanceof Error ? err.message : String(err);
        failures.push(`Index corruption on ${row.index_name}: ${message}`);
      }
    }
  } finally {
    await client.end();
  }

  return {
    passed: failures.length === 0,
    rtoSeconds: cfg.restoreDurationSeconds,
    rpoSeconds,
    invoiceRowCount,
    corruptedIndexes,
    failures,
  };
}

async function exportPrometheusMetrics(path: string, result: DrillResult): Promise<void> {
  const nowUnix = Math.floor(Date.now() / 1000);
  const body = [
    '# HELP db_backup_drill_success 1 if latest automated restore drill passed all checks, 0 otherwise',
    '# TYPE db_backup_drill_success gauge',
    `db_backup_drill_success ${result.passed ? 1 : 0}`,
    '# HELP db_backup_drill_rto_seconds Measured restore duration in seconds',
    '# TYPE db_backup_drill_rto_seconds gauge',
    `db_backup_drill_rto_seconds ${result.rtoSeconds}`,
    '# HELP db_backup_drill_rpo_seconds Measured data freshness lag in seconds',
    '# TYPE db_backup_drill_rpo_seconds gauge',
    `db_backup_drill_rpo_seconds ${result.rpoSeconds}`,
    '# HELP db_backup_drill_last_run_timestamp_seconds Unix timestamp of last drill completion',
    '# TYPE db_backup_drill_last_run_timestamp_seconds gauge',
    `db_backup_drill_last_run_timestamp_seconds ${nowUnix}`,
    '',
  ].join('\n');

  await writeFile(path, body, 'utf8');
}

async function main(): Promise<void> {
  const config: DrillConfig = {
    connectionString: process.env.RESTORED_DATABASE_URL ?? 'postgres://verifier@127.0.0.1:5433/orders',
    restoreDurationSeconds: Number(process.env.RESTORE_DURATION_SECONDS ?? '0'),
    maxAllowedRtoSeconds: 1800, // 30-minute RTO SLA
    maxAllowedRpoSeconds: 300,  // 5-minute RPO SLA
    minExpectedInvoices: 100_000,
    metricsOutputPath: process.env.METRICS_OUT ?? '/var/lib/node_exporter/backup_drill.prom',
  };

  const result = await runRestoreVerification(config);
  await exportPrometheusMetrics(config.metricsOutputPath, result);

  if (!result.passed) {
    console.error('Restore drill FAILED:', result.failures);
    process.exitCode = 1;
    return;
  }
  console.log('Restore drill PASSED:', {
    rtoSeconds: result.rtoSeconds,
    rpoSeconds: result.rpoSeconds,
    invoiceRowCount: result.invoiceRowCount,
  });
}

main().catch((err) => {
  console.error('Fatal drill runner error:', err);
  process.exitCode = 1;
});
```

Ei script tar beauty holo `db_backup_drill_last_run_timestamp_seconds` metric ta: jodi cron job silently crash kore ar 8 din dhore run-i na hoy, Prometheus alert (`time() - db_backup_drill_last_run_timestamp_seconds > 691200`) sathe sathe team ke page korbe!

## 5. System Designer's Trade-offs

Protiti backup mechanism RPO, RTO, restore granularity, portability, ar operational cost er moddhe different trade-off kore. Real production systems pray-i ekta-r beshi mechanism combine kore (jemon Physical + WAL archiving for PITR, plus weekly logical dump for long-term compliance archival).

| Strategy | Typical RPO | Typical RTO (1 TB DB) | PITR Support | Selective / Cross-Version Restore | Cost & Operational Complexity |
|---|---|---|---|---|---|
| Logical (`pg_dump -Fd`) | 1–24 hours | 4–12 hours (index rebuild) | No | Yes (single table, PG 14 -> 16) | Low cost, simple setup |
| Physical + WAL (`pgBackRest` / `WAL-G`) | 10–60 seconds (0s w/ sync) | 20–45 minutes | Yes (second-level) | No (full cluster, same major PG) | Medium storage cost, medium ops |
| Cloud Disk Snapshot (crash-consistent) | 1–24 hours | 3–10 min boot (slow cold reads) | No | No (full volume only) | Low ops, snapshot storage cost |
| Hybrid: Cloud Snapshot + WAL Archive (RDS) | <= 5 minutes | 5–20 minutes | Yes (second-level) | No (full cluster clone) | Managed cost, very low ops |
| Log-Structured Cloud DB (Aurora / Neon) | <= 1–5 seconds | 1–5 minutes (instant clone) | Yes (sub-second backtrack) | Partial (instant branch + dump) | Higher storage/compute spend, minimal ops |

### When to use Physical Backup + Continuous WAL Archiving (PITR)

- Production transactional database jekhane **RPO < 5 minute** mandatory (fintech, e-commerce, SaaS, healthcare).
- Database size **100 GB er beshi**, jekhane logical `pg_restore` er RTO business SLA break kore.
- Accidental `DELETE` / `DROP` / bad migration theke exact second e rewind korar requirement thake.

### When to use Logical Backups (`pg_dump`)

- Chhoto database (< 50–100 GB) jekhane 30-minute restore time acceptable.
- Major database version upgrade (PostgreSQL 14 -> 16), cross-cloud migration, ba dev/staging environment seeding.
- Long-term regulatory archive (5–7 years) jekhane future e purono PostgreSQL binary version na thakleo plain SQL/CSV data pora jabe.

### When NOT to use each approach

- **Do NOT use `pg_dump` alone** for large (> 100 GB) or write-heavy production OLTP databases — long-running `REPEATABLE READ` snapshots cause severe MVCC bloat, RPO is measured in hours, and restore takes half a day.
- **Do NOT use uncoordinated cloud disk snapshots** when `PGDATA` and `pg_wal` live on separate volumes without atomic snapshot groups or `pg_backup_start()`/`pg_backup_stop()` bracketing — you risk silent corruption.
- **Do NOT self-host pgBackRest** if a small team is already on managed RDS / Cloud SQL / Aurora and built-in PITR + cross-region backup copy satisfies compliance — operational overhead is rarely worth it until scale or custom retention demands it.

### Pros of Physical Backup + WAL PITR

- **Second-level precision:** Accidental data destruction er thik 1 second age state recover kora jay.
- **Fast, predictable RTO:** Index rebuild chhara direct binary page restore koray multi-terabyte database 30–60 minute e back ashe.
- **Offloadable:** Base backup standby replica theke neya jay, fole primary er user latency affected hoy na.

### Cons & Risks

- **Zero portability across major versions:** PostgreSQL 15 er physical backup PostgreSQL 16 binary te boot korbe na (same major version ar same CPU architecture mandatory).
- **WAL burst storage spikes:** Bulk data backfill ba `REINDEX` chalale ek ghontay 100+ GB WAL generate hoye archive pipeline backlog ar S3 cost spike korte pare.
- **Full-cluster restore overhead:** Ekta chhoto 50 MB table restore korteo puro 2 TB cluster ephemeral host e restore kore tarpor table extract korte hoy.

### Alternatives & Complementary Patterns

- **Delayed Standby Replica (`recovery_min_apply_delay = '4h'`):** Ekta dedicated streaming replica ja primary theke deliberately 4 ghonta pechone thake. Accidental `DROP TABLE` hole kono S3 download chharai 2 minute er moddhe delayed replica pause kore lost table extract kora jay! (Kintu eta disk failure ba 4 ghontar por caught howa bug theke bachay na — tai PITR er complement, replacement na.)
- **CDC / Event Log Archival:** Debezium ba transactional outbox diye database changes immutable Kafka/Iceberg lake e stream korle specific entity history reconstruct kora jay ([Dual Writes, Transactional Outbox & CDC](/track-08-async-messaging-streaming/06-transactional-outbox-cdc)).
- **Copy-on-Write Database Branching (Neon, Aurora Fast Clone, ZFS):** Instant zero-copy branch toiri kore risky migration test kora ba second er moddhe rollback kora.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Common Production Pitfalls

- **Treating streaming replication as a backup ("Amader to replica ache").**
  *Symptom:* Accidental `UPDATE users SET role = 'guest';` (missing `WHERE`) chalano matro shob read replica eo same corrupted data dekha jay; rollback korar kono upay nai.
  *Root cause:* Replication high availability er jonno — eta valid SQL write ar human mistake er moddhe parthokko korte pare na.
  *Fix:* Continuous WAL archiving + immutable off-site base backup (PITR) mandatory korun; optionally critical DB te 4-hour delayed standby rakhun.

- **`archive_command` silently stalling and filling up `pg_wal/` disk.**
  *Symptom:* Production primary hothat crash kore `PANIC: could not write to file "pg_wal/...": No space left on device` error diye, karon `pg_wal/` directory 200 GB hoye gese.
  *Root cause:* S3 permission change, expired credential, ba network blip er karone `archive_command` non-zero exit code return korchilo, fole Postgres kono WAL segment recycle korte pare nai.
  *Fix:* `pg_stat_archiver.failed_count` ar `pg_wal` disk usage er upor high-severity alert set korun; `pgBackRest` e `archive-async=y` ar `archive-push-queue-max` configure korun.

- **Missing WAL gap breaks the entire PITR chain.**
  *Symptom:* Base backup cleanly restore holo, kintu WAL replay er majhe `FATAL: requested WAL segment 000000010000000A0000009C has already been removed` diye recovery abort hoye gelo.
  *Root cause:* Manual script diye purono WAL file delete kora hoyeche, othoba `archive_command` e `|| true` diye error swallow kora hoyechilo.
  *Fix:* Kokhonoi `archive_command` e error ignore korben na; backup tool (`pgBackRest` / `WAL-G`) ke retention manage korte din ar daily `pgbackrest verify` chalun.

- **Uncoordinated multi-volume cloud snapshots causing silent corruption.**
  *Symptom:* EBS snapshot theke DB restore korar por boot korte giye `invalid page in block 48219` ba `could not locate a valid checkpoint record` error ashe.
  *Root cause:* `PGDATA` ar `pg_wal` duita alada EBS volume e chilo, ar tader snapshot 2–3 second gap e neya hoyechilo — fole disk state physically inconsistent.
  *Fix:* `PGDATA` ar `pg_wal` ke ekta single volume e rakhun, atomic multi-volume snapshot group use korun, othoba `pg_backup_start()` / `pg_backup_stop()` + archived WAL combine korun.

- **EBS snapshot lazy hydration destroying p99 latency right after failover.**
  *Symptom:* Disaster er por 4 minute e notun DB online ashlo, kintu live traffic switch korar sathe sathe query p99 latency 8ms theke 650ms e jump kore app timeout hoye gelo.
  *Root cause:* Restored cloud volume er blocks S3 te cold chilo; production random I/O protiti uncached block first-time fetch korte giye massive latency hit khelo.
  *Fix:* Tier-1 production snapshot e Fast Snapshot Restore (FSR) enable korun, othoba traffic cutover er age `pg_prewarm` / parallel block read chalaye hot working set hydrate korun.

- **Ransomware or leaked admin keys wiping production DB and backups together.**
  *Symptom:* Attacker compromised IAM role diye primary RDS cluster delete korlo ar shathe shathe S3 backup bucket er shob object purge kore dilo — company bankrupt risk e.
  *Root cause:* Backup repository primary production cloud account er bhitorei chilo ar delete permission open chilo.
  *Fix:* Backup gulo dedicated isolated security account e rakhun, **S3 Object Lock (Compliance mode)** enable korun, ar production DB host ke shudhu `s3:PutObject` / `s3:GetObject` din — kokhonoi `s3:DeleteObject` na.

- **Long-running `pg_dump` triggering MVCC bloat and DDL lock pileups.**
  *Symptom:* Nightly 2:00 AM `pg_dump` cholar shomoy database size 40 GB bere jay ar deploy pipeline er migration hang hoye pura site freeze hoye jay.
  *Root cause:* `pg_dump` er long `REPEATABLE READ` snapshot `autovacuum` ke dead tuples clean korte dey na, ar tar `ACCESS SHARE` lock pending `ALTER TABLE` er shathe queue congestion toiri kore.
  *Fix:* `pg_dump` always dedicated read replica theke chalun (with `hot_standby_feedback` carefully tuned), `lock_timeout` set korun, ar > 100 GB DB te physical backup e move korun.

### 1-Minute Cheat Sheet

- **Replication ≠ Backup:** Replication human error ar ransomware millisecond e mirror kore; data recovery er jonno independent, immutable backup must.
- **RPO** = maximum acceptable data loss (time); **RTO** = maximum acceptable downtime. Always calculate RTO with real network + WAL replay + cache warmup math.
- **Logical backup (`pg_dump -Fd`)**: portable across major versions, selective table restore, bloat-free — kintu slow restore (> 100 GB e impractical) ar PITR support kore na.
- **Physical backup (`pgBackRest` / `WAL-G`)**: raw binary file copy + `full_page_writes = on` + `backup_label` — multi-TB DB 30–60 minute e restore hoy ar second-level PITR dey.
- **WAL Archiving + PITR**: Base backup + continuous archived WAL segments = time machine. `archive_timeout = 60` low-traffic DB er RPO ~1 minute e cap kore.
- **Always restore with `recovery_target_action = 'pause'`:** Read-only SQL diye data verify kore tarpor promote korun; promotion timeline ID (`1 -> 2`) increment kore repo corruption thekay.
- **Cloud Snapshots:** Crash-consistent only if `PGDATA` + `pg_wal` atomic volume e thake; lazy hydration theke bachte FSR ba pre-warming plan rakhun.
- **3-2-1-1-0 Rule:** 3 copies, 2 media types, 1 off-site/cross-region, **1 immutable/air-gapped (Object Lock)**, **0 errors** after automated verification.
- **Delayed Standby (`recovery_min_apply_delay = '4h'`):** Accidental `DROP`/`DELETE` theke minute er moddhe surgical recovery er secret weapon (PITR er complement).
- **An untested backup is not a backup:** Daily checksum verification + automated weekly restore drill (exporting RTO/RPO metrics) + quarterly human GameDay drill mandatory.
