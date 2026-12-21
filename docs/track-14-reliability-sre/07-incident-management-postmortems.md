---
title: "Incident Management & Postmortems"
description: "Design sustainable on-call rotations, severity tiers, incident command roles, runbooks, comms templates, and blameless postmortems."
---

# Incident Management & Postmortems

> Production e failure hobei — boro question holo raat 3 tay pager bajle apnar team ki panic kore blind guess marbe, naki calm, repeatable process diye 15 minute e service recover kore next week er jonno system aro strong korbe.

**Prerequisites:** [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets) · [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards) · [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering)

## 1. Core Intuition & Problem Statement

Apni jotoi fault-tolerant architecture banan — multi-AZ deployment, circuit breaker, automated failover — ekdin na ekdin production bhangbei. Bad config push, expired TLS certificate, upstream DNS outage, ba unexpected traffic spike er karone p99 latency 180ms theke 6.5s e jump korbe, ar checkout 5xx rate 0.1% theke 42% e uthe jabe.

Ei muhurte system er availability ar shudhu code er upore depend kore na — depend kore **human coordination system** er upore.

### Real-World Analogy: Hospital Emergency Room (ER)

Ekta hospital er ER e severe trauma patient ashle sob doctor eksathe chillachilli kore na. Triage nurse prothome severity classify kore, trauma lead command ney (nije sob procedure kore na, borong task delegate kore), specialist ra targeted action execute kore, liaison nurse family ke regular update dey, ebong pore Morbidity & Mortality (M&M) review te blameless learning hoy.

Production incident management exactly ei **Incident Command System (ICS)** model follow kore.

### What Breaks Without Structured Incident Management?

1. **Duplicate & Conflicting Actions:** Slack e 18 jon engineer join kore, kintu ke rollback korche ar ke DB restart korche keu jane na — conflicting change outage aro boro kore.
2. **Hero Culture & Burnout:** Sob kichu jana 2 jon senior engineer ke proti raat page kora hoy; 6 mash por tara resign korle institutional knowledge vanish hoye jay.
3. **Stakeholder Interruption Tax:** Leadership ar Support bar bar DM kore "ETA koto?" — context switching recovery 30–60 minute delay kore.
4. **Repeat Outages:** Outage fix kore sobai bhule jay; systemic weakness thakay 3 mash por eki failure abar production down kore.

### Where It Shows Up in Real Systems

Je kono system jar 99.95% SLO ache (mashe matro 21.9 min downtime budget, details in [Availability & Reliability Basics](/track-01-foundations/04-availability-reliability-basics)) — payment gateway, e-commerce checkout, cloud API — sekhane unstructured response mane ekta single outage ei puro quarter er error budget shesh.

## 2. Architecture & Visual Diagram

Ekti mature incident management loop 6 ta connected stage e kaj kore: detection, triage, coordinated mitigation, comms, blameless postmortem, ebong systemic feedback.

```mermaid
flowchart TD
    A["SLO Burn Alert (Prometheus)"] --> B["Escalation Policy (PagerDuty)"]
    B --> C["Primary On-Call Triage (5m SLA)"]
    C -->|"False Alarm"| D["Log Alert Noise & Tune Rule"]
    C -->|"Confirmed Impact"| E["Assign Severity (SEV-1 to SEV-4)"]
    E --> F["Open Incident Channel & Bridge"]
    F --> G["Incident Commander (IC)"]
    G --> H["Ops Lead (Runbook & Mitigation)"]
    G --> I["Comms Lead (Status Page & Execs)"]
    G --> J["Scribe (UTC Timeline)"]
    H --> K["Verify Metrics & Restore Service"]
    K --> L["Resolve & Close Comms"]
    L --> M["Blameless Postmortem (48h Draft)"]
    M --> N["Tracked Action Items (Owner + Due Date)"]
    N --> O["Update Runbooks, Alerts & Chaos Tests"]
    O -.->|"Closed Learning Loop"| A
```

### Walkthrough of the Incident Lifecycle

1. **Detection & Paging:** Alert firing symptom-based hote hoy (SLO burn rate, details in [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)). Primary 5 minute e ack na korle escalation policy automatically secondary te page kore.
2. **Triage & Severity:** On-call user impact verify kore objective severity matrix dekhe SEV-1 theke SEV-4 declare kore.
3. **Command & Mitigation:** SEV-1/SEV-2 te dedicated channel (`#inc-2026-0412`) ar bridge open hoy. IC coordination chalay, Ops Lead runbook follow kore service restore kore (rollback, failover, ba [Load Shedding](/track-14-reliability-sre/03-load-shedding-backpressure)), Comms Lead stakeholder update dey, ar Scribe UTC timeline lekhe.
4. **Learning Loop:** Resolution er 48h er moddhe blameless postmortem draft hoy. P0/P1 action item gulo runbook, alert threshold, ar [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) GameDay te feed back kore.

## 3. Deep Dive & Working Mechanism

### 3.1 Sustainable On-Call Design

Exhausted engineer raat 2 tay critical decision nite pare na — tai on-call system engineered hote hoy:

1. **Rotation Size & Cadence:** Single primary rotation e minimum **6–8 engineer** lagbe. 3 jon thakle proti 3 week e 1 week on-call pore, jeta chronic burnout toiri kore. Standard shift **7 days** (high-load team e 3–4 days split).
2. **Primary + Secondary Pairing:** Primary first responder (5–10m ack SLA); Secondary backup (15m auto-escalation target), usually ager ba porer week er primary jate context warm thake.
3. **Follow-the-Sun Rotation:** Team 2–3 timezone e thakle (US, EU, APAC) protiti region shudhu nijer daytime (8–12h) cover kore — nighttime pages 0 hoy, recovery speed 2x–3x bare.
4. **Alert Budget & Toil Cap:** Google SRE benchmark: 12-hour shift e maximum **2 ta actionable pages** sustainable. Weekly page count per engineer 6–10 cross korle feature work pause kore alert noise ar reliability debt fix korte hoy (see [SRE Principles, SLOs & Error Budgets](/track-14-reliability-sre/01-sre-principles-slos-error-budgets)).
5. **Handoff & Shadowing:** Shift change e 15-min handoff mandatory (open incidents, noisy alerts, risky deploys). Notun engineer prothome 2 shift **shadow**, tarpor 1 shift **reverse-shadow** kore primary te ashe.

### 3.2 Severity Levels (Objective Classification)

Severity always **measurable customer impact** diye define korte hoy, gut feeling diye noy:

| Severity | Customer Impact | Ack SLA | Comms Cadence | Escalation & Postmortem |
|---|---|---|---|---|
| **SEV-1 (Critical)** | Full outage, > 10% failed core traffic, data loss, or security breach | 5 min (24x7) | Every 15 min | IC + Ops + Comms + Execs; mandatory postmortem |
| **SEV-2 (Major)** | Core path degraded (p99 > 3x SLO), 1–10% users hit, no workaround | 15 min (24x7) | Every 30 min | IC + Ops + Comms; mandatory postmortem |
| **SEV-3 (Minor)** | Non-critical feature impaired, workaround exists | 1 business hr | Every 2 hr | Async on-call; lightweight review |
| **SEV-4 (Low)** | Minor bug or internal tooling glitch within SLO | Next business day | Daily ticket | Backlog ticket; no formal postmortem |

**Upgrade/Downgrade Rule:** Doubt thakle **higher severity declare korun**. Downgrade kora cheap (10 min por impact choto dekhle SEV-2 -> SEV-3), kintu late SEV-1 declaration 25 min critical recovery time nosto kore.

### 3.3 Incident Command Roles (ICS Adapted for Tech)

Boro incident e role separation coordination bottleneck eliminate kore:

```mermaid
sequenceDiagram
    participant Alert as Monitoring Alert
    participant OnCall as Primary On-Call
    participant IC as Incident Commander
    participant Ops as Operations Lead
    participant Comms as Comms Lead
    participant Status as Status Page

    Alert->>OnCall: Page SEV-1 Checkout 5xx Burn
    OnCall->>IC: Declare SEV-1 and request IC takeover
    IC->>Ops: Assign mitigation owner for Checkout API
    IC->>Comms: Assign internal and external updates every 15m
    Comms->>Status: Publish Investigating update
    Ops->>IC: Confirmed v2.14 deploy spiked DB locks
    IC->>Ops: Approve immediate rollback to v2.13
    Ops->>IC: Rollback complete and 5xx under 0.1 percent
    Comms->>Status: Publish Monitoring then Resolved update
    IC->>OnCall: Close bridge and schedule 48h postmortem
```

- **Incident Commander (IC):** Decision-maker ar orchestrator. 4+ jon join korlei IC **hands-off** thakbe (keyboard e SSH korbe na). IC role assign kore, risky decision approve kore (region failover, load shedding), debugging hypothesis 10–15 min e timebox kore, ar **max 4 hour** por fresh IC ke handoff kore.
- **Operations Lead (Ops Lead):** Technical mitigation er single owner. Runbook execute kore, SME der coordinate kore, ar IC ke crisp update dey.
- **Communications Lead (Comms Lead):** External status page, support macro, ar `#exec-incidents` channel manage kore jate engineers uninterrupted fix korte pare.
- **Scribe:** Real-time UTC timeline record kore — metric snapshot, hypothesis tested, decision taken. Etai postmortem er backbone.
- **Subject Matter Experts (SMEs):** Targeted domain specialist (DBA, Network, Redis owner) jara specific bottleneck solve kore bridge theke drop kore.

### 3.4 Communication Templates & Cadence

Golden rules: **predictable cadence**, **facts only (no speculation)**, ar **plain language**.

- **Internal Format (CAN — Conditions, Actions, Needs):**
  - *Conditions:* Checkout US-East e 38% HTTP 500 since 14:02 UTC.
  - *Actions:* Ops Lead `v2.14.3` rollback korche (ETA 5m); DBA lock tree inspect korche.
  - *Needs:* Payments SME to verify retry idempotency during queue replay.
- **External Status Page Lifecycle:**
  1. **Investigating (T+5 to T+10m):** Acknowledge impact without guessing cause; state next update time.
  2. **Identified:** State active mitigation (*"Rolling back recent release causing DB saturation"*).
  3. **Monitoring:** Confirm metrics recovered (< 0.1% 5xx) and hold 15–30 min bake window.
  4. **Resolved:** Close with concise summary and postmortem timeline for SEV-1.
- **No-News Rule:** Timer expire hole notun discovery na thakleo update post kortei hobe (*"Rollback 60% complete; next update in 15 min"*). Silence stakeholder panic double kore.

### 3.5 Runbooks (Executable Knowledge)

Runbook alert theke directly linked thakbe — 4-page wiki essay noy, borong exact executable playbook:

1. **Metadata & Scope:** Alert name, impacted SLO, blast radius.
2. **2-Minute Triage:** Dashboard URL + 2–3 read-only diagnostic commands (`psql`, `kubectl`, PromQL).
3. **Ordered Reversible Mitigations:** Rollback, feature flag kill-switch, canary abort (see [Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies)), ba failover (see [High Availability & Disaster Recovery](/track-14-reliability-sre/04-high-availability-disaster-recovery)).
4. **Verification Metric:** Exact healthy threshold (*"5xx < 0.2% for 5 min"*).
5. **Escalation Path:** Mitigation fail korle exact next escalation policy.

**Staleness Defense:** Runbook code repo te rakhun (docs-as-code) with `last_verified_gameday` date, ar quarterly GameDay te junior engineer ke diye test koran.

### 3.6 Blameless Postmortems & Action Item Tracking

**Psychological Safety:** "Blameless" mane accountability nei ta noy — mane amra dhore nei smart engineer o bad action nite pare jodi system tar samne trap rakhe. Engineer ke punish korle porer bar manush bhul **lukabe**, MTTD 5m theke 3h hoye jabe. Better question: *"Keno manual prod DDL allowed chilo? Keno PITR restore 45m laglo?"* (see [Backup, Recovery & PITR](/track-05-database-internals-scaling/04-backup-recovery-pitr)).

**Swiss Cheese Over Single Root Cause:** Complex system e incident multiple defense hole align hole ghote (jemon lock-heavy migration + tiny staging dataset + missing Postgres `lock_timeout` + unbounded pool queue). Linear "5 Whys" e atke na theke **Contributing Factors** map korun: trigger, amplifiers, detection gaps, ar mitigation blockers.

**SLA & Action Item Discipline:**
- Draft within **48 hours**, peer review within **5 business days**.
- Sections: Summary, SLO & Error Budget Impact, Contributing Factors, UTC Timeline, What Went Well / Poorly / Where We Got Lucky, Tracked Actions.
- **Cap at 3–5 P0/P1 SMART Actions:** Type tagged (`PREVENT`, `DETECT`, `MITIGATE`, `RUNBOOK`), single **Owner**, external **Issue ID**, ar **Due Date** (P0 <= 14–30 days). "Be more careful" kono valid action item noy.

### 3.7 Learning From Incidents (LFI) & Metrics Beyond MTTR

Shudhu **MTTR** (Mean Time To Recovery) track kora dangerous: ekta 5-min restart ar ekta 6-hour corruption er mean meaningless, ar fast-close pressure band-aid fix ke encourage kore.

Track these signals instead:
- **p50 / p90 MTTD & MTTA:** Detection ar human ack latency (SEV-1 MTTA < 5m).
- **p50 / p90 Time to Mitigate (TTM):** Impact start theke user bleeding stop porjonto somoy.
- **P0/P1 Action Closure Rate:** Target > 85% closed before due date.
- **Repeat Incident Rate:** Koto % incident ager 12 month er known failure mode repeat.
- **On-Call Interrupt Rate:** Off-hours pages per engineer per week (target <= 2).
- **Near-Miss Reviews & Monthly LFI Forum:** Lucky escape gulo review korun ebong cross-team 30-min forum e share korun jate onno service agei same trap fix korte pare.

## 4. Practical Examples (Code / SQL / Config)

### Example 1: Alertmanager Severity Routing & Executable Runbook (YAML)

Nicher config severity-based paging, alert-storm suppression (`inhibit_rules`), ebong Git-tracked executable runbook dekhay:

```yaml
# alertmanager-routing.yaml
global:
  resolve_timeout: 5m

route:
  receiver: "triage-slack-default"
  group_by: ["service", "cluster", "severity"]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    # SEV-1: Fast SLO burn -> immediate 24x7 PagerDuty + Slack incident bot
    - matchers: [severity = "sev1"]
      receiver: "pagerduty-sev1-primary"
      group_wait: 10s
      repeat_interval: 30m
      continue: true
    - matchers: [severity = "sev1"]
      receiver: "incident-bot-webhook"
    # SEV-2: Degraded core path -> page primary
    - matchers: [severity = "sev2"]
      receiver: "pagerduty-sev2-primary"
      repeat_interval: 1h
    # SEV-3/SEV-4: Never wake humans at night -> async ticket
    - matchers: [severity =~ "sev3|sev4"]
      receiver: "jira-async-ticket"

inhibit_rules:
  # Suppress noisy child SEV-2/SEV-3 alerts while a parent SEV-1 is active
  - source_matchers: [severity = "sev1"]
    target_matchers: [severity =~ "sev2|sev3"]
    equal: ["service", "cluster"]
```

```yaml
# runbooks/checkout-db-saturation.yaml
id: RB-CHECKOUT-004
title: "Checkout 5xx Spike — PostgreSQL Pool Exhaustion"
owner_team: "payments-platform"
last_verified_gameday: "2026-10-15"
escalation_policy: "EP-PAYMENTS-PRIMARY -> EP-DBA-ONCALL (10m)"

triage_checks:
  - step: 1
    check: "Confirm PgBouncer waiting clients > 50"
    cmd: "psql -h pgbouncer-ro.internal -p 6432 pgbouncer -c 'SHOW POOLS;'"
  - step: 2
    check: "Find queries or DDL locks running > 10s"
    cmd: "psql -h pg-primary.internal -c \"SELECT pid, now() - query_start AS dur, wait_event, left(query, 70) FROM pg_stat_activity WHERE state != 'idle' ORDER BY dur DESC LIMIT 8;\""

safe_mitigations:
  - order: 1
    action: "Rollback latest deploy if pushed within 30 min"
    cmd: "kubectl rollout undo deployment/checkout-api -n prod-payments"
  - order: 2
    action: "Terminate blocking migration or analytics backend"
    cmd: "psql -h pg-primary.internal -c 'SELECT pg_terminate_backend(<BLOCKING_PID>);'"
  - order: 3
    action: "Shed non-critical recommendation reads"
    cmd: "curl -sS -X POST https://flags.internal/v1/flags/shed-recs -d '{\"enabled\":true}'"

verification:
  metric: "checkout_http_5xx_ratio_5m < 0.002 for 5m"
  escalate_if_failed: "Page EP-DBA-ONCALL and upgrade to SEV-1"
```

**Banglish Explanation:** `inhibit_rules` database down hole 40 ta cascading alert theke on-call ke bachay, ar runbook e kono vague essay nei — shudhu exact triage command, ordered rollback, ar `last_verified_gameday` metadata ache jate CI stale runbook detect korte pare.

### Example 2: Incident Command State Machine & Comms Engine (TypeScript)

Ei TypeScript orchestrator ti severity policy, IC vs Ops role separation, mandatory `MONITORING` bake guard, ar overdue comms detection enforce kore:

```ts
// incident-orchestrator.ts (Node.js 20+, strict TypeScript)

export type Severity = "SEV-1" | "SEV-2" | "SEV-3" | "SEV-4";
export type IncidentState = "DECLARED" | "INVESTIGATING" | "IDENTIFIED" | "MONITORING" | "RESOLVED";

export interface IncidentRoles {
  commanderId: string;
  opsLeadId?: string;
  commsLeadId?: string;
}

export interface IncidentRecord {
  id: string;
  service: string;
  severity: Severity;
  state: IncidentState;
  roles: IncidentRoles;
  lastUpdateSentAtMs: number;
  resolvedAtMs?: number;
  timeline: ReadonlyArray<{ atIso: string; actorId: string; summary: string }>;
}

const COMMS_CADENCE_MIN: Readonly<Record<Severity, number>> = {
  "SEV-1": 15,
  "SEV-2": 30,
  "SEV-3": 120,
  "SEV-4": 1440,
};

const ALLOWED_TRANSITIONS: Readonly<Record<IncidentState, readonly IncidentState[]>> = {
  DECLARED: ["INVESTIGATING", "RESOLVED"],
  INVESTIGATING: ["IDENTIFIED", "MONITORING", "RESOLVED"],
  IDENTIFIED: ["MONITORING", "INVESTIGATING", "RESOLVED"],
  MONITORING: ["RESOLVED", "INVESTIGATING"], // Allow reopen on regression
  RESOLVED: [],
};

export function transitionIncident(
  inc: IncidentRecord,
  next: IncidentState,
  actorId: string,
  reason: string,
  nowMs: number = Date.now(),
): IncidentRecord {
  if (!ALLOWED_TRANSITIONS[inc.state].includes(next)) {
    throw new Error(`Invalid transition ${inc.id}: ${inc.state} -> ${next}`);
  }
  // Guard: SEV-1 must bake in MONITORING before closing
  if (inc.severity === "SEV-1" && next === "RESOLVED" && inc.state !== "MONITORING") {
    throw new Error(`SEV-1 ${inc.id} requires MONITORING verification before RESOLVED`);
  }
  return {
    ...inc,
    state: next,
    resolvedAtMs: next === "RESOLVED" ? nowMs : inc.resolvedAtMs,
    timeline: [
      ...inc.timeline,
      { atIso: new Date(nowMs).toISOString(), actorId, summary: `${inc.state} -> ${next}: ${reason}` },
    ],
  };
}

export function assignRoles(
  inc: IncidentRecord,
  patch: Partial<IncidentRoles>,
  actorId: string,
  nowMs: number = Date.now(),
): IncidentRecord {
  const roles: IncidentRoles = { ...inc.roles, ...patch };
  // Prevent SEV-1 command overload: IC must delegate hands-on Ops Lead
  if (inc.severity === "SEV-1" && roles.opsLeadId && roles.commanderId === roles.opsLeadId) {
    throw new Error(`Role conflict on ${inc.id}: IC (${roles.commanderId}) must not be Ops Lead`);
  }
  return {
    ...inc,
    roles,
    timeline: [
      ...inc.timeline,
      {
        atIso: new Date(nowMs).toISOString(),
        actorId,
        summary: `Roles: IC=${roles.commanderId}, Ops=${roles.opsLeadId ?? "none"}, Comms=${roles.commsLeadId ?? "none"}`,
      },
    ],
  };
}

export function isCommsOverdue(inc: IncidentRecord, nowMs: number = Date.now()): boolean {
  if (inc.state === "RESOLVED") return false;
  return nowMs - inc.lastUpdateSentAtMs >= COMMS_CADENCE_MIN[inc.severity] * 60_000;
}

export function formatCanUpdate(
  inc: IncidentRecord,
  conditions: string,
  actions: string,
  needs: string,
): string {
  return [
    `[${inc.id} | ${inc.severity} | ${inc.state}] Service: ${inc.service}`,
    `Conditions: ${conditions}`,
    `Actions: ${actions}`,
    `Needs: ${needs}`,
    `Next update in ${COMMS_CADENCE_MIN[inc.severity]}m (IC: ${inc.roles.commanderId})`,
  ].join("\n");
}
```

**Banglish Explanation:** High-stress SEV-1 e manush bake time charai incident close kore ba stakeholder update dite bhule jay. Ei immutable state machine guardrails code e enforce kore — ar `isCommsOverdue` Slack bot ke auto-reminder fire korate help kore.

### Example 3: Postmortem Action Item Tracker & Repeat-Failure Audit (PostgreSQL 16)

Google Doc e pore thaka action item close hoy na. Nicher schema + audit query weekly reliability review automate kore:

```sql
-- postmortem-tracker.sql (PostgreSQL 16)
CREATE TABLE incidents (
    incident_id       TEXT PRIMARY KEY,              -- e.g. 'INC-2026-0412'
    service_name      TEXT NOT NULL,
    severity          TEXT NOT NULL CHECK (severity IN ('SEV-1', 'SEV-2', 'SEV-3', 'SEV-4')),
    failure_mode_tag  TEXT NOT NULL,                 -- e.g. 'db-pool-exhaustion', 'bad-deploy'
    detected_at       TIMESTAMPTZ NOT NULL,
    mitigated_at      TIMESTAMPTZ,
    error_budget_min  NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (error_budget_min >= 0)
);

CREATE TABLE postmortem_action_items (
    action_id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    incident_id       TEXT NOT NULL REFERENCES incidents(incident_id) ON DELETE CASCADE,
    issue_key         TEXT NOT NULL UNIQUE,          -- Jira / Linear ticket key
    action_type       TEXT NOT NULL CHECK (action_type IN ('PREVENT', 'DETECT', 'MITIGATE', 'RUNBOOK')),
    priority          TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2')),
    owner_handle      TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('OPEN', 'IN_PROGRESS', 'DONE', 'WONT_FIX')),
    due_at            TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_inc_service_mode ON incidents (service_name, failure_mode_tag, detected_at DESC);
CREATE INDEX idx_open_actions_due ON postmortem_action_items (priority, due_at)
    WHERE status IN ('OPEN', 'IN_PROGRESS');

-- Query 1: Overdue P0/P1 action items for weekly reliability review
SELECT i.incident_id, i.service_name, a.issue_key, a.priority, a.owner_handle,
       ROUND(EXTRACT(EPOCH FROM (now() - a.due_at)) / 86400.0, 1) AS days_overdue
FROM postmortem_action_items AS a
JOIN incidents AS i ON i.incident_id = a.incident_id
WHERE a.status IN ('OPEN', 'IN_PROGRESS')
  AND a.priority IN ('P0', 'P1')
  AND a.due_at < now()
ORDER BY a.priority ASC, days_overdue DESC;

-- Query 2: Repeat failure modes in last 180 days with median Time To Mitigate (TTM)
SELECT service_name, failure_mode_tag, COUNT(*) AS repeat_count,
       ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (
           ORDER BY EXTRACT(EPOCH FROM (mitigated_at - detected_at)) / 60.0
       )::numeric, 1) AS p50_ttm_min,
       ROUND(SUM(error_budget_min), 1) AS budget_burned_min
FROM incidents
WHERE detected_at >= now() - INTERVAL '180 days'
  AND mitigated_at IS NOT NULL
GROUP BY service_name, failure_mode_tag
HAVING COUNT(*) >= 2
ORDER BY repeat_count DESC, budget_burned_min DESC;
```

**Banglish Explanation:** Query 1 weekly engineering review te overdue P0/P1 item flag kore jate reliability work backlog e hariye na jay. Query 2 noisy mean MTTR er bodole median TTM (`PERCENTILE_CONT(0.5)`) ar `failure_mode_tag` repeat count dekhay — jeta systemic architectural debt proof kore.

## 5. System Designer's Trade-offs

Organization er scale ar timezone onujayi 5 ta common incident operating model compare kora holo:

| Operating Model | Ownership & Escalation | SEV-1 Recovery Speed | Burnout Risk | Best Team Size | Cost |
|---|---|---|---|---|---|
| **Dev-Owns-Prod (YBIYRI)** | Product devs own code + primary on-call | Fast (deep code context) | Medium (high if alerts noisy) | 15–500+ | Low–Med |
| **Dedicated SRE / Ops Tier** | SRE primary; devs escalation only | Medium (handoff lag) | High for SRE (toil magnet) | 50–1,000+ | High |
| **Follow-the-Sun** | Regional shifts hand off every 8–12h | Very Fast (awake staff) | Very Low (zero night pages) | 30+ across 2–3 zones | High |
| **Hybrid (App Teams + SRE)** | Teams own app; SRE owns platform & IC coaching | Fast (context + process) | Low–Medium | 100+ | Med–High |
| **Ad-Hoc / Hero-Driven** | Whoever is online / knows code | Unpredictable | Extreme (2–3 heroes burn out) | < 8 (pre-PMF) | Lowest |

### When to use (Structured ICS + Dev-Owned On-Call)

- Production e paying customer ache ar 99.9%+ SLO maintain korte hoy.
- Team size 8+ engineers ebong multiple services/databases exist kore.
- Compliance (SOC 2, ISO 27001, PCI-DSS) formal timeline, comms SLA, ar postmortem trail chay.

### When NOT to use (Heavyweight Multi-Role Process)

- **3-person pre-launch startup:** 4 ta ICS role assign korar manush nei — ekjon fix, ekjon customer update enough.
- **Trivial SEV-4 bugs:** Minor UI issue te war-room ar 5-page postmortem korle process theater toiri hoy.
- **Planned maintenance:** Scheduled deploy ba migration e incident flow noy, change checklist use korun.

### Pros

- **Faster Mitigation:** Role clarity ar executable runbook 2-hour Slack chaos ke 15-min recovery te name.
- **Compounding Reliability:** Blameless postmortems + tracked actions outage ke permanent guardrail e convert kore.
- **Lower Attrition:** Alert budget, follow-the-sun, ar psychological safety on-call burnout komay.

### Cons

- **Training Overhead:** IC rotation, shadow shift, ar postmortem facilitation e regular engineering hours lage.
- **Bureaucracy Risk:** Severity threshold vague hole choto bug eo unnecessary war-room open hoy.
- **Culture Dependency:** Executive buy-in chara blameless review blame-game e degenerate kore.

### Alternatives

- **Outsourced Tier-1 NOC:** 24x7 vendor basic alert triage ar runbook chalay, confirmed SEV-1/SEV-2 escalate kore; novel failure e slow.
- **Automated Self-Healing & Auto-Rollback:** Canary breach korlei CI/CD auto-rollback kore (see [Deployment Strategies](/track-11-devops-cloud/06-deployment-strategies)). Human response replace kore na, kintu 60–80% routine pages eliminate kore.

## 6. Production Pitfalls & 1-Minute Cheat Sheet

### Pitfall 1: Debugging Root Cause Before Stopping the Bleeding

- **Symptom:** Checkout 5xx 45% e stuck 50 min dhore, kintu engineers heap dump ar trace ghatche exact bug khujter jonno.
- **Root cause:** Team "fix the bug" mindset e ache, "restore service" noy — ar IC 10–15m timebox enforce korche na.
- **Fix:** **Mitigate First** policy enforce korun: prothom 10 minute e reversible action (rollback, kill-switch, AZ drain, load shedding) diye traffic heal korun; forensic snapshot rekhe pore root cause debug korun.

### Pitfall 2: Postmortem Graveyard (Write-Once, Never-Fix)

- **Symptom:** Sundor 4-page postmortem lekha hoy, kintu 6 mash por eki Redis cache stampede abar SEV-1 ghotay.
- **Root cause:** Action items Google Doc e pore thake — no Jira ticket, no single owner, no sprint allocation.
- **Fix:** Action items 3–5 ta P0/P1 e cap korun, issue tracker e sync korun single owner + due date diye, ar sprint er 15–20% reliability capacity reserve korun.

### Pitfall 3: Alert Fatigue & Unactionable Night Pages

- **Symptom:** On-call engineer raat 1 ta, 2:40, ar 4:15 e "CPU 82%" alert e othe ja auto-resolve hoye jay; pore real SEV-1 snooze mere dey.
- **Root cause:** Cause-based metric thresholds paging korche symptom-based SLO burn er bodole (see [Alerting & Dashboards](/track-13-observability/05-alerting-and-dashboards)).
- **Fix:** Strict paging bar: *"Immediate human action na nile ki user impact hobe?"* No hole async ticket e pathan. Weekly review te top 3 noisy alerts delete ba tune korun.

### Pitfall 4: Disguised Blame ("Blameless in Name Only")

- **Symptom:** Postmortem e lekha: *"Engineer X forgot flag Y — Action: Be more careful."* Poroborti incident e engineers bhul report korte bhoy pay.
- **Root cause:** "Human error" ke final root cause baniye systemic guardrail miss kora hoyeche.
- **Fix:** Enforce **"Human error is a symptom, never a root cause."** "Be careful" reject kore engineering control add korun (CI gate, `lock_timeout`, dry-run check, least-privilege prod access).

### Pitfall 5: Stale Runbooks & Broken Escalation Chains

- **Symptom:** SEV-1 e secondary runbook khule dekhe deprecated command, 404 dashboard, ar 6 mash age resign kora DBA er phone number.
- **Root cause:** Runbook write-once wiki te pore chilo ar offboarding e PagerDuty clean kora hoyni.
- **Fix:** Runbook Git repo te rakhun with `last_verified_gameday`, 90 din por CI reminder din, quarterly [Chaos Engineering](/track-14-reliability-sre/06-chaos-engineering) GameDay te test korun, ar HR offboarding e rotation audit add korun.

### 1-Minute Cheat Sheet

- **Mitigate First, Debug Later:** Outage e prothom goal service heal kora (rollback, kill-switch, failover) — root cause analysis recovery er por.
- **Strict Role Separation:** SEV-1/SEV-2 e IC hands-off coordinate kore; Ops Lead fix chalay; Comms Lead status page/exec update dey; Scribe UTC timeline lekhe.
- **Objective Severity Matrix:** SEV-1 to SEV-4 measurable customer/SLO impact diye define korun; doubt thakle higher declare kore pore downgrade korun.
- **Predictable Comms Cadence:** SEV-1 every 15m, SEV-2 every 30m update — no-news holeo post korun; silence panic baray.
- **Sustainable On-Call Math:** Minimum 6–8 engineers per rotation, max 2 actionable pages per 12h shift, structured handoff, ar multi-timezone hole follow-the-sun.
- **Executable Runbooks:** Every paging alert directly runbook e link hobe: 2-min triage query, ordered reversible mitigation, verification threshold, ar escalation path.
- **Blameless != Zero Accountability:** Manush noy, missing system guardrail fix korun — human error always starting point, root cause noy.
- **Swiss Cheese Model:** Single root cause khujar bodole contributing factors (trigger, amplifiers, detection gaps, mitigation blockers) map korun.
- **Action Item Discipline:** 48h e postmortem draft; max 3–5 P0/P1 tracked tickets with single owner, due date, ar weekly overdue audit.
- **Measure Beyond MTTR:** Median/p90 MTTD, MTTA, Time to Mitigate (TTM), P0/P1 closure rate (> 85%), repeat incident rate, ar weekly off-hours page count track korun.
