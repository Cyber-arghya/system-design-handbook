import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';
import curriculum from './curriculum.json' with { type: 'json' };

const promqlGrammar = JSON.parse(
  readFileSync(fileURLToPath(new URL('./promql.tmLanguage.json', import.meta.url)), 'utf8'),
);

/**
 * All navigation (navbar + sidebar) is derived from curriculum.json, which is generated from
 * CURRICULUM_PLAN.md by `npm run curriculum`. Never hand-edit track/module lists here.
 */

const REPO_BASE = '/';
const SITE_URL = 'https://handbook.arghya.bond';
const SITE_TITLE = 'System Design Handbook';
const SITE_DESCRIPTION =
  'A production-grade System Design & Backend Engineering Handbook — networking, databases, caching, async systems, distributed systems, DevOps, security, observability, reliability, and real-world case studies.';

/** Set SDH_ALLOW_PENDING_LINKS=1 during track-by-track authoring so links to not-yet-written planned modules do not fail the build. */
const ALLOW_PENDING_LINKS = process.env.SDH_ALLOW_PENDING_LINKS === '1';

type Module = { number: number; slug: string; title: string };
type Track = { number: number; title: string; slug: string; modules: Module[] };

const tracks = curriculum.tracks as Track[];
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Slugs of every planned track and module (exact path correctness is enforced by scripts/validate-content.mjs). */
const PLANNED_SLUGS: ReadonlySet<string> = new Set(tracks.flatMap((t) => [t.slug, ...t.modules.map((m) => m.slug)]));

function isPlannedLink(url: string): boolean {
  const segments = url
    .split('#')[0]
    .replace(/\.(md|html)$/, '')
    .replace(/\/index$/, '')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..');
  const last = segments.at(-1);
  return last !== undefined && PLANNED_SLUGS.has(last);
}

function buildSidebar(): DefaultTheme.SidebarItem[] {
  return tracks.map((track) => ({
    text: `${pad2(track.number)} · ${track.title}`,
    collapsed: true,
    items: [
      { text: 'Track Overview', link: `/${track.slug}/` },
      ...track.modules.map((m) => ({ text: `${pad2(m.number)}. ${m.title}`, link: `/${track.slug}/${m.slug}` })),
    ],
  }));
}

function buildNav(): DefaultTheme.NavItem[] {
  const byNumber = new Map(tracks.map((t) => [t.number, t]));
  const pick = (nums: number[]) =>
    nums.map((n) => {
      const t = byNumber.get(n)!;
      return { text: `${pad2(t.number)} · ${t.title}`, link: `/${t.slug}/` };
    });

  return [
    { text: 'Home', link: '/' },
    {
      text: 'Core & Data',
      items: pick([1, 2, 3, 4, 5, 6, 7]),
    },
    {
      text: 'Distributed & Ops',
      items: pick([8, 9, 10, 11, 12, 13, 14]),
    },
    { text: 'Case Studies', link: '/track-15-case-studies/', activeMatch: '^/track-15-case-studies/' },
    { text: 'Interview Prep', link: '/track-16-interview-prep/', activeMatch: '^/track-16-interview-prep/' },
    {
      text: 'Interactive Lab',
      items: [
        { text: 'Calculators & Simulators', link: '/tools' },
        { text: 'Skill Roadmap & Progress', link: '/roadmap' },
        { text: 'Outage Mini-Game', link: '/outage-lab' },
        { text: 'Pre-Interview Wall Posters', link: '/posters' },
      ],
    },
  ];
}

/** Canonical OS path for docs/ (fixes Windows lowercase drive-letter mismatch in VitePress resolvePageImports). */
const CANONICAL_SRC_DIR = realpathSync.native(fileURLToPath(new URL('..', import.meta.url)));

export default withMermaid(
  defineConfig({
    srcDir: CANONICAL_SRC_DIR,
    base: REPO_BASE,
    lang: 'en-US',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    appearance: 'dark',
    cleanUrls: true,
    lastUpdated: false,
    sitemap: { hostname: SITE_URL },
    ignoreDeadLinks: ALLOW_PENDING_LINKS ? [(url: string) => isPlannedLink(url)] : false,
    head: [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
      ['meta', { name: 'theme-color', content: '#5f67ee' }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:url', content: SITE_URL }],
      ['meta', { property: 'og:title', content: SITE_TITLE }],
      ['meta', { property: 'og:description', content: SITE_DESCRIPTION }],
      ['meta', { property: 'og:image', content: `${SITE_URL}/og-cover.png` }],
      ['meta', { property: 'og:image:width', content: '1200' }],
      ['meta', { property: 'og:image:height', content: '630' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
      ['meta', { name: 'twitter:title', content: SITE_TITLE }],
      ['meta', { name: 'twitter:description', content: SITE_DESCRIPTION }],
      ['meta', { name: 'twitter:image', content: `${SITE_URL}/og-cover.png` }],
    ],
    markdown: {
      lineNumbers: false,
      languages: [promqlGrammar],
    },
    themeConfig: {
      siteTitle: SITE_TITLE,
      nav: buildNav(),
      sidebar: buildSidebar(),
      search: {
        provider: 'local',
        options: {
          detailedView: false,
          _render(src, env, md) {
            const html = md.render(src, env);
            if (env.frontmatter?.search === false) return '';
            return html.replace(/<pre[\s\S]*?<\/pre>/g, '');
          },
        },
      },
      outline: { level: [2, 3], label: 'On this page' },
      docFooter: { prev: 'Previous module', next: 'Next module' },
      footer: {
        message: 'Built with VitePress & Mermaid.js',
        copyright: 'System Design & Backend Engineering Handbook',
      },
    },
    mermaid: {
      securityLevel: 'strict',
    },
    mermaidPlugin: {
      class: 'mermaid sdh-diagram',
    },
    vite: {
      optimizeDeps: { include: ['mermaid'] },
      build: { chunkSizeWarningLimit: 4096 },
    },
  }),
);
