#!/usr/bin/env node
/**
 * build-curriculum.mjs
 *
 * Single source of truth: CURRICULUM_PLAN.md.
 * Parses the approved track/module tables and (idempotently) generates:
 *   1. docs/.vitepress/curriculum.json   -> consumed by config.mts (nav + sidebar) and the validator
 *   2. docs/<track>/index.md             -> one overview page per track
 *   3. docs/index.md                     -> landing page (hero + one card per track)
 *
 * Re-running produces byte-identical output; files are only written when their content changes.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLAN_PATH = join(ROOT_DIR, 'CURRICULUM_PLAN.md');
const DOCS_DIR = join(ROOT_DIR, 'docs');
const CURRICULUM_JSON_PATH = join(DOCS_DIR, '.vitepress', 'curriculum.json');

const TRACK_HEADING_RE = /^### Track (\d+) — (.+)$/;
const TRACK_FOLDER_RE = /`docs\/(track-[a-z0-9-]+)\/`/;
const MODULE_ROW_RE = /^\| (\d+) \| `([a-z0-9-]+\.md)` \| ([^|]+?) \| (.+) \|$/;

/** Short Banglish taglines shown on the landing page cards and track overview pages. */
const TRACK_TAGLINES = Object.freeze({
  1: 'System design er mul vocabulary — scalability, latency, availability, estimation ar ekta repeatable design framework.',
  2: 'Packet theke protocol porjonto — TCP/QUIC, DNS, HTTP, TLS, load balancer, CDN ar real-time communication.',
  3: 'Service gulo kivabe kotha bole — REST, GraphQL, gRPC, idempotency, rate limiting, versioning ar webhooks.',
  4: 'PostgreSQL diye relational database er gobhire — indexing, transactions, MVCC, query planning ar migrations.',
  5: 'Database er bhitorer engine ar scaling — B-tree vs LSM, replication, sharding, backup ar distributed SQL.',
  6: 'Shothik kaaj er jonno shothik data store — DynamoDB, MongoDB, Cassandra, Elasticsearch, S3, OLAP, vector, geo.',
  7: 'Latency komano ar database bachano — caching strategy, invalidation, Redis ar cache stampede er moto failure mode.',
  8: 'Async system design — RabbitMQ, Kafka, delivery semantics, outbox/CDC, background jobs, stream ar batch processing.',
  9: 'Distributed systems er theory ja production e kaaje lage — CAP, consistency, clocks, Raft, sagas, CRDTs, quorums.',
  10: 'Backend architecture er pattern — microservices, DDD, hexagonal, service mesh, CQRS, serverless, multi-tenancy.',
  11: 'Code theke production — Linux, Docker, Kubernetes, CI/CD, deployment strategy, Terraform, cloud ar FinOps.',
  12: 'Secure by design — threat modeling, authentication, OAuth/OIDC, JWT, authorization, OWASP, secrets, supply chain.',
  13: 'System er bhitore ki hocche ta dekha — structured logging, Prometheus metrics, OpenTelemetry tracing, alerting, profiling.',
  14: 'Reliability engineering — SLOs, resilience patterns, load shedding, disaster recovery, load testing, chaos, incidents.',
  15: 'Shob concept ek sathe — 14 ta end-to-end real-world system design case study, requirements theke failure mode porjonto.',
  16: 'Interview er jonno prostuti — evaluation rubric, estimation drills, building blocks, follow-up questions ar practice plan.',
});

/** Navbar grouping: label -> track numbers. */
const NAV_GROUPS = Object.freeze([
  { text: 'Foundations', tracks: [1, 2, 3] },
  { text: 'Data', tracks: [4, 5, 6, 7] },
  { text: 'Distributed & Async', tracks: [8, 9] },
  { text: 'Architecture', tracks: [10] },
  { text: 'Operations', tracks: [11, 12, 13, 14] },
  { text: 'Case Studies', tracks: [15] },
  { text: 'Interview Prep', tracks: [16] },
]);

/** Writes a file only when its content differs (idempotent, avoids needless I/O). */
function writeIfChanged(filePath, content) {
  if (existsSync(filePath) && readFileSync(filePath, 'utf8') === content) return false;
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
  return true;
}

/** Parses CURRICULUM_PLAN.md into an array of tracks with their modules. */
function parsePlan(planText) {
  const tracks = [];
  let current = null;

  for (const rawLine of planText.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const heading = line.match(TRACK_HEADING_RE);
    if (heading) {
      current = { number: Number(heading[1]), title: heading[2].trim(), slug: null, modules: [] };
      tracks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('## ')) {
      current = null; // left the tracks section
      continue;
    }
    const folder = line.match(TRACK_FOLDER_RE);
    if (folder && !current.slug) {
      current.slug = folder[1];
      continue;
    }
    const row = line.match(MODULE_ROW_RE);
    if (row) {
      const file = row[2];
      current.modules.push({
        number: Number(row[1]),
        file,
        slug: file.replace(/\.md$/, ''),
        title: row[3].trim(),
        topics: row[4].trim(),
      });
    }
  }

  for (const track of tracks) {
    if (!track.slug) throw new Error(`Track ${track.number} ("${track.title}") has no docs/ folder line in the plan.`);
    if (track.modules.length === 0) throw new Error(`Track ${track.number} ("${track.title}") has no module rows.`);
    if (!TRACK_TAGLINES[track.number]) throw new Error(`Track ${track.number} has no tagline in TRACK_TAGLINES.`);
    track.modules.forEach((mod, index) => {
      if (mod.number !== index + 1) throw new Error(`Track ${track.number}: module numbering broken at "${mod.file}".`);
    });
  }
  return tracks;
}

const pad2 = (n) => String(n).padStart(2, '0');
const yamlString = (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const mermaidLabel = (value) => value.replace(/"/g, '#quot;');

function buildCurriculumJson(tracks) {
  const data = {
    $comment: 'GENERATED by scripts/build-curriculum.mjs from CURRICULUM_PLAN.md — do not edit by hand.',
    navGroups: NAV_GROUPS,
    tracks: tracks.map((t) => ({
      number: t.number,
      title: t.title,
      slug: t.slug,
      tagline: TRACK_TAGLINES[t.number],
      modules: t.modules.map(({ number, file, slug, title, topics }) => ({ number, file, slug, title, topics })),
    })),
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

function buildTrackIndex(track, tracks) {
  const position = tracks.indexOf(track);
  const previous = tracks[position - 1];
  const next = tracks[position + 1];
  const pathNodes = track.modules
    .map((m) => `  M${m.number}["${pad2(m.number)} · ${mermaidLabel(m.title)}"]`)
    .join('\n');
  const pathEdges = track.modules
    .slice(1)
    .map((m) => `  M${m.number - 1} --> M${m.number}`)
    .join('\n');
  const rows = track.modules
    .map((m) => `| ${pad2(m.number)} | [${m.title}](./${m.slug}) | ${m.topics} |`)
    .join('\n');
  const isCaseStudy = track.number === 15;
  const topicsHeader = isCaseStudy ? 'Key Concepts Exercised' : 'What You Will Learn';

  const navLinks = [
    previous ? `⬅️ Previous track: [Track ${pad2(previous.number)} — ${previous.title}](/${previous.slug}/)` : null,
    next ? `➡️ Next track: [Track ${pad2(next.number)} — ${next.title}](/${next.slug}/)` : null,
  ].filter(Boolean);

  return `---
title: ${yamlString(`Track ${pad2(track.number)} — ${track.title}`)}
description: ${yamlString(TRACK_TAGLINES[track.number])}
---

<!-- GENERATED by scripts/build-curriculum.mjs from CURRICULUM_PLAN.md — do not edit by hand. -->

# Track ${pad2(track.number)} — ${track.title}

> ${TRACK_TAGLINES[track.number]}

Ei track e mot **${track.modules.length} ta module** ache. Module gulo numbered order e porle concept gulo ekta arekta-r upor build hoy, tai shuru theke shesh porjonto ei order follow kora recommended.

## Learning Path

\`\`\`mermaid
flowchart TD
${pathNodes}
${pathEdges}
\`\`\`

## Modules

| # | Module | ${topicsHeader} |
|---|---|---|
${rows}

## How Each Module Is Structured

Protiti module same **6-section blueprint** follow kore, jate revision kora easy hoy:

1. **Core Intuition & Problem Statement** — real world e ki problem solve kore.
2. **Architecture & Visual Diagram** — Mermaid diagram diye internal mechanism.
3. **Deep Dive & Working Mechanism** — under the hood step-by-step breakdown.
4. **Practical Examples (Code / SQL / Config)** — copy-paste kora jay emon production example.
5. **System Designer's Trade-offs** — kokhon use korben, kokhon korben na.
6. **Production Pitfalls & 1-Minute Cheat Sheet** — common bhul ar quick revision.

${navLinks.join('  \n')}
`;
}

function buildHomePage(tracks) {
  const moduleCount = tracks.reduce((sum, t) => sum + t.modules.length, 0);
  const features = tracks
    .map(
      (t) => `  - icon: ${yamlString(pad2(t.number))}
    title: ${yamlString(`Track ${pad2(t.number)} · ${t.title}`)}
    details: ${yamlString(TRACK_TAGLINES[t.number])}
    link: /${t.slug}/
    linkText: ${yamlString(`${t.modules.length} modules →`)}`,
    )
    .join('\n');
  const trackRows = tracks
    .map((t) => `| ${pad2(t.number)} | [${t.title}](/${t.slug}/) | ${t.modules.length} |`)
    .join('\n');

  return `---
layout: home

hero:
  name: "System Design Handbook"
  text: "Backend Engineering, End to End"
  tagline: ${yamlString(`${tracks.length} tracks · ${moduleCount} modules — networking theke distributed systems, DevOps, security, observability ar 14 ta real-world case study. Banglish explanation, English technical terms.`)}
  actions:
    - theme: brand
      text: Start Learning →
      link: /${tracks[0].slug}/
    - theme: alt
      text: Case Studies
      link: /${tracks.find((t) => t.number === 15).slug}/
    - theme: alt
      text: Interview Prep
      link: /${tracks.find((t) => t.number === 16).slug}/

features:
${features}
---

<!-- GENERATED by scripts/build-curriculum.mjs from CURRICULUM_PLAN.md — do not edit by hand. -->

## How to Use This Handbook

Ei handbook ta bottom-up bhabe design kora: age foundations ar networking, tarpor data layer, caching, async systems, distributed theory, architecture, tarpor operations (DevOps, security, observability, reliability), ar shesh e case studies jekhane shob concept ek sathe kaaje lage.

| Track | Title | Modules |
|---|---|---|
${trackRows}

Protiti module er structure eki — **Core Intuition → Diagram → Deep Dive → Practical Examples → Trade-offs → Pitfalls & Cheat Sheet**. Tai je kono module e jump korleo apni jaanen kothay ki paben.

::: tip Search
Top-right corner e search (\`Ctrl + K\` / \`⌘ + K\`) diye je kono concept instantly khuje paben.
:::
`;
}

function main() {
  const tracks = parsePlan(readFileSync(PLAN_PATH, 'utf8'));
  const changed = [];

  if (writeIfChanged(CURRICULUM_JSON_PATH, buildCurriculumJson(tracks))) changed.push(CURRICULUM_JSON_PATH);
  for (const track of tracks) {
    const indexPath = join(DOCS_DIR, track.slug, 'index.md');
    if (writeIfChanged(indexPath, buildTrackIndex(track, tracks))) changed.push(indexPath);
  }
  const homePath = join(DOCS_DIR, 'index.md');
  if (writeIfChanged(homePath, buildHomePage(tracks))) changed.push(homePath);

  const moduleCount = tracks.reduce((sum, t) => sum + t.modules.length, 0);
  console.log(`Parsed ${tracks.length} tracks / ${moduleCount} modules from CURRICULUM_PLAN.md`);
  console.log(changed.length ? `Updated ${changed.length} file(s).` : 'Everything already up to date (no changes).');
}

main();
