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

## Cloudflare Pages Deployment (`handbook.arghya.bond`)

This repository is configured with `base: '/'` in [`docs/.vitepress/config.mts`](./docs/.vitepress/config.mts) for **Cloudflare Pages** on a custom domain (`https://handbook.arghya.bond`).

1. In Cloudflare Dashboard, go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Select `Cyber-arghya/system-design-handbook` (`main` branch).
3. Use these build settings:
   - **Build command:** `npm run validate -- --strict && npm run docs:build`
   - **Build output directory:** `docs/.vitepress/dist`
   - **Environment variable:** `NODE_VERSION` = `22`
4. Under **Custom domains**, add `handbook.arghya.bond`.
5. Every push to `main` automatically validates, builds, and deploys to `https://handbook.arghya.bond`.
