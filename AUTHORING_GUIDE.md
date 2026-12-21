# Authoring Guide — System Design Handbook

This guide is the contract for every module under `docs/track-*/`. The quality gate `npm run validate` enforces most of it automatically. The exemplar module is [`docs/track-01-foundations/01-what-is-system-design.md`](docs/track-01-foundations/01-what-is-system-design.md): match its depth, tone, and structure.

## 1. Language: Banglish + English Technical Terms

- **Explanations / prose:** Banglish = Bengali written in **Roman (English) letters**. Example: *"Jokhon traffic hothat 10x bere jay, tokhon single server ar handle korte pare na — tai amra horizontal scaling kori."*
- **Keep in English:** all headings, technical terms (load balancer, replication lag, idempotency key), code, code comments, table headers, Mermaid labels, and proper nouns.
- **Never** use Bengali script characters (the validator rejects them).
- **Tone:** a friendly senior engineer mentoring a junior. Crisp, concrete, no fluff. Explain the "why" before the "how". Use real numbers ("p99 200ms theke 1.2s e jump kore").

## 2. File Skeleton (exact)

```markdown
---
title: "<Module Title>"
description: "<one-line English summary, < 160 chars>"
---

# <Module Title>

> 1–2 line Banglish hook: ei module e ki shikhben ar keno important.

**Prerequisites:** [Linked Module](/track-xx-slug/module-slug) · ... (omit the line if none)

## 1. Core Intuition & Problem Statement
## 2. Architecture & Visual Diagram
## 3. Deep Dive & Working Mechanism
## 4. Practical Examples (Code / SQL / Config)
## 5. System Designer's Trade-offs
## 6. Production Pitfalls & 1-Minute Cheat Sheet
```

- The six H2 headings must match **character for character** and appear **in this order**. No other H2 headings. Use `###` / `####` freely inside sections.
- Target length: **2,500–4,500 words** per module (validator minimum: 1,800).

## 3. Section Requirements

| Section | Must contain | Validator minimum |
|---|---|---|
| 1. Core Intuition | Real-world problem, a simple analogy, what breaks without this concept, where it shows up in real systems | 150 words |
| 2. Architecture & Diagram | ≥ 1 Mermaid diagram (`flowchart`, `sequenceDiagram`, `erDiagram`, or `stateDiagram-v2`) + a short walkthrough of the diagram | 60 words + 1 diagram |
| 3. Deep Dive | Step-by-step mechanism under the hood, numbered steps, internals, numbers/limits, edge cases. Extra diagrams welcome | 500 words |
| 4. Practical Examples | ≥ 2 real, copy-pasteable, production-style code/config blocks with English inline comments, each with a Banglish explanation | 2 blocks of ≥ 3 lines |
| 5. Trade-offs | A Markdown comparison table + explicit **When to use**, **When NOT to use**, **Pros**, **Cons**, **Alternatives** | table ≥ 3 rows |
| 6. Pitfalls & Cheat Sheet | ≥ 4 real production pitfalls (symptom → root cause → fix), then a `### 1-Minute Cheat Sheet` with ≥ 6 bullets | 200 words |

### Example stack

- **TypeScript** (Node.js 20+, strict types), **Go** (1.22+), **PostgreSQL 16** SQL.
- Config: Nginx, Redis, Docker / Compose, Kubernetes YAML, Terraform (AWS provider), PromQL, GitHub Actions, k6.
- Code must be realistic: error handling, timeouts, named constants, no pseudo-code unless clearly labeled as a `text` algorithm sketch.

## 4. DRY Cross-Linking

- Every concept is taught in depth in exactly **one** module (see `CURRICULUM_PLAN.md`). Elsewhere, give a 1–2 sentence recap and **link** to the home module.
- Link format: absolute path without base and without `.md`, e.g. `[Consistent Hashing](/track-09-distributed-systems/10-consistent-hashing)`.
- Only link to pages listed in `docs/.vitepress/curriculum.json` (track overview: `/track-xx-slug/`).

## 5. Banned Content (validator-enforced)

- Placeholders: `TODO`, `TBD`, `Coming soon`, `lorem ipsum`.
- `etc.` — list items explicitly instead.
- `{{` outside fenced code blocks (Vue interpolation breaks VitePress). Put templates such as Helm / GitHub Actions expressions inside fenced blocks.
- Raw HTML-like text in prose such as `Map<K, V>` — wrap it in backticks.
- Fenced code blocks without a language tag (use `text` for plain output).

## 6. Mermaid Rules

- Quote any label containing spaces + punctuation, parentheses, slashes, colons, or commas: `A["API Gateway (Kong)"]`.
- No HTML tags in labels; use `<br/>` only if unavoidable, prefer short labels.
- Never use bare `end` as a node ID; avoid reserved words as IDs (`end`, `graph`, `subgraph`, `class`, `style`).
- In `sequenceDiagram`, avoid semicolons and `#` in message text.
- Validate with `npm run validate -- --file <path>`; the script parses every diagram with the real Mermaid parser.

## 7. Case Studies (Track 15) Mapping

| Blueprint section | Case-study content |
|---|---|
| 1. Core Intuition | Problem, functional + non-functional requirements, out-of-scope list, capacity estimation with numbers |
| 2. Architecture | High-level architecture diagram + main request flow sequence diagram |
| 3. Deep Dive | Component deep dives, data flows, scaling each tier, consistency choices |
| 4. Practical Examples | API contracts, database schema (SQL / NoSQL), key algorithms in TS or Go |
| 5. Trade-offs | Major design decisions with alternatives table |
| 6. Pitfalls & Cheat Sheet | Failure modes, bottlenecks at 10x scale, interview-ready summary |

## 8. Definition of Done for a Module

1. `npm run validate -- --file docs/<track>/<module>.md` prints `✔ PASS`.
2. All six sections are substantive (not padded), technically accurate, and current (2025+ practice).
3. Cross-links point to the concept's home module.
