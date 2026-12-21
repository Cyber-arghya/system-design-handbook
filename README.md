# System Design & Backend Engineering Handbook

A production-grade, interactive **System Design & Backend Engineering Handbook** built with **VitePress** and **Mermaid.js**, featuring **16 Tracks** and **132 Modules** (including **14 end-to-end real-world case studies** and a **5-module interview prep appendix**).

- **Language Style:** Clear Banglish explanations (Bengali in Roman script) paired with English headings, technical terms, and production code/config.
- **Primary Stack:** TypeScript (Node.js 20+), Go (1.22+), PostgreSQL 16, plus Nginx, Redis, Docker, Kubernetes, Terraform, PromQL, and GitHub Actions.
- **Theme:** Dark mode by default (`appearance: 'dark'`), full multi-track sidebar navigation, and built-in local search (`Ctrl+K` / `⌘+K`).

---

## Curriculum Overview

| Track | Title | Modules |
|---|---|---|
| 01 | Foundations of System Design | 6 |
| 02 | Networking & Communication | 9 |
| 03 | API Design & Service Communication | 8 |
| 04 | Relational Databases | 7 |
| 05 | Database Internals & Scaling | 5 |
| 06 | NoSQL & Specialized Data Stores | 11 |
| 07 | Caching | 6 |
| 08 | Asynchronous Systems, Messaging & Streaming | 9 |
| 09 | Distributed Systems Theory & Patterns | 12 |
| 10 | Architecture Patterns & Backend Engineering | 9 |
| 11 | DevOps, Containers & Cloud | 9 |
| 12 | Security | 9 |
| 13 | Observability | 6 |
| 14 | Reliability Engineering & SRE | 7 |
| 15 | End-to-End Real-World Case Studies | 14 |
| 16 | Interview Prep Appendix | 5 |
| **Total** | **16 Tracks** | **132** |

See [CURRICULUM_PLAN.md](./CURRICULUM_PLAN.md) for the complete module list and [AUTHORING_GUIDE.md](./AUTHORING_GUIDE.md) for the 6-section module blueprint.

---

## Local Development

Requires **Node.js 20+**.

```bash
# 1. Install dependencies
npm install

# 2. Start local dev server with hot reload
npm run docs:dev

# 3. Validate all 132 modules (6-section blueprint, Mermaid syntax, internal links, Banglish density)
npm run validate -- --strict

# 4. Build static site (outputs to docs/.vitepress/dist)
npm run docs:build

# 5. Preview the production build locally
npm run docs:preview
```

### Regenerating Navigation & Track Pages

`CURRICULUM_PLAN.md` is the single source of truth. After editing it, run:

```bash
npm run curriculum
```

This idempotently regenerates `docs/.vitepress/curriculum.json`, `docs/index.md`, and every `docs/track-*/index.md`.

---

## Cloudflare Deployment (`handbook.arghya.bond`)

This repository is configured with `base: '/'` in [`docs/.vitepress/config.mts`](./docs/.vitepress/config.mts) and [`wrangler.jsonc`](./wrangler.jsonc) for **Cloudflare Workers Static Assets** on `https://handbook.arghya.bond`.

### Future Update Methods

#### Method 1 (Recommended / Default): Local Test First → Deploy via `npm run deploy`
**Mandatory Rule:** Never deploy directly after an edit. Always test locally first, confirm everything looks and works right, and only then run `npm run deploy` so small `git push` commits do not waste builds:

```bash
# 1. Validate all 132 modules
npm run validate -- --strict

# 2. Build & preview locally (verify UI, diagrams, and tools on localhost first)
npm run docs:build
npm run docs:preview

# 3. Only after local check passes, deploy to https://handbook.arghya.bond
npm run deploy
```

#### Method 2 (Optional): Auto-Deploy on `git push`
If you ever want automatic builds on every push to `main`:
1. In Cloudflare Dashboard, go to **Compute (Workers & Pages)** → **`system-design-handbook`** → **Settings → Build → Connect Git**.
2. Select `Cyber-arghya/system-design-handbook` (`main` branch).
3. Set **Build command:** `npm run validate -- --strict && npm run docs:build` and **Build output directory:** `docs/.vitepress/dist`.
4. To skip a build on a specific commit, include `[skip ci]` in the commit message.
