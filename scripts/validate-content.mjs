#!/usr/bin/env node
/**
 * validate-content.mjs — quality gate for every handbook module.
 *
 * Usage:
 *   node scripts/validate-content.mjs                 # validate every module file that exists
 *   node scripts/validate-content.mjs --track 3       # validate one track (all its planned modules must exist)
 *   node scripts/validate-content.mjs --file docs/track-01-foundations/01-what-is-system-design.md
 *   node scripts/validate-content.mjs --strict        # every planned module in every track must exist
 *
 * Exit code 0 = all checks passed, 1 = at least one error.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = join(ROOT_DIR, 'docs');
const curriculum = JSON.parse(readFileSync(join(DOCS_DIR, '.vitepress', 'curriculum.json'), 'utf8'));

const REQUIRED_H2 = Object.freeze([
  '## 1. Core Intuition & Problem Statement',
  '## 2. Architecture & Visual Diagram',
  '## 3. Deep Dive & Working Mechanism',
  '## 4. Practical Examples (Code / SQL / Config)',
  "## 5. System Designer's Trade-offs",
  '## 6. Production Pitfalls & 1-Minute Cheat Sheet',
]);
const MIN_TOTAL_WORDS = 1800;
const MIN_SECTION_WORDS = Object.freeze([150, 60, 500, 150, 120, 200]);
const MIN_CODE_BLOCKS_IN_EXAMPLES = 2;
const MIN_CHEAT_SHEET_BULLETS = 6;
const MIN_PITFALL_BULLETS = 4;
const MIN_TRADEOFF_TABLE_ROWS = 3;
const MIN_BANGLISH_HITS = 40;
const BANNED_PROSE_PATTERNS = Object.freeze([
  { re: /\bTODO\b/, label: 'TODO placeholder' },
  { re: /\bTBD\b/, label: 'TBD placeholder' },
  { re: /coming soon/i, label: '"Coming soon" placeholder' },
  { re: /\betc\.?(?=[\s,;:)]|$)/i, label: '"etc." (list everything explicitly)' },
  { re: /lorem ipsum/i, label: 'lorem ipsum' },
  { re: /\[placeholder\]|<placeholder>/i, label: 'placeholder marker' },
  { re: /\{\{/, label: '"{{" outside code fences (Vue interpolation breaks the build; use a fenced block or <span v-pre>)' },
  { re: /[\u0980-\u09FF]/, label: 'Bengali script character (use Romanized Banglish only)' },
]);
const TRADEOFF_KEYWORDS = Object.freeze([/when to use/i, /when not to use/i, /\bpros?\b/i, /\bcons?\b/i, /alternative/i]);
const BANGLISH_WORDS = Object.freeze([
  'ami', 'amra', 'apni', 'apnar', 'kora', 'kori', 'kore', 'korte', 'korbe', 'korben', 'hoy', 'hoye', 'hobe', 'hocche',
  'ei', 'eta', 'ekta', 'kintu', 'jodi', 'tahole', 'mane', 'kono', 'shob', 'onek', 'thake', 'theke', 'jonno', 'diye',
  'kivabe', 'keno', 'ache', 'nai', 'na', 'ar', 'o', 'ta', 'gulo', 'jokhon', 'tokhon', 'ebong', 'shudhu', 'karon',
  'dorkar', 'pare', 'parbe', 'lage', 'chai', 'bujhte', 'dekhi', 'dekhbo', 'mone', 'rakhun', 'kokhon', 'sathe',
]);
const BANGLISH_SET = new Set(BANGLISH_WORDS);

// ---------------------------------------------------------------- mermaid parser (jsdom-backed)
let mermaidInstance = null;
async function getMermaid() {
  if (mermaidInstance) return mermaidInstance;
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
  for (const key of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'SVGElement', 'DOMParser', 'Node']) {
    if (!(key in globalThis) || key === 'window' || key === 'document') {
      Object.defineProperty(globalThis, key, { value: dom.window[key] ?? dom.window, configurable: true, writable: true });
    }
  }
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
  mermaidInstance = mermaid;
  return mermaid;
}

// ---------------------------------------------------------------- markdown helpers
/** Splits markdown into H2 sections while tracking fenced code blocks. */
function analyzeMarkdown(text) {
  const lines = text.split(/\r?\n/);
  const sections = []; // { heading, lines: [], codeBlocks: [{lang, code}], proseLines: [] }
  const preamble = { heading: null, lines: [], codeBlocks: [], proseLines: [] };
  let current = preamble;
  let fence = null; // { marker, lang, buffer }
  let inFrontmatter = lines[0] === '---';
  let frontmatterClosed = !inFrontmatter;

  lines.forEach((line, index) => {
    if (!frontmatterClosed) {
      if (index > 0 && line === '---') frontmatterClosed = true;
      return;
    }
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})\s*([\w+-]*)/);
    if (fence) {
      if (fenceMatch && fenceMatch[2][0] === fence.marker[0] && fenceMatch[2].length >= fence.marker.length && line.trim() === fenceMatch[2]) {
        current.codeBlocks.push({ lang: fence.lang, code: fence.buffer.join('\n'), line: fence.line });
        fence = null;
      } else {
        fence.buffer.push(line);
      }
      current.lines.push(line);
      return;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[2], lang: fenceMatch[3].toLowerCase(), buffer: [], line: index + 1 };
      current.lines.push(line);
      return;
    }
    if (/^## /.test(line)) {
      current = { heading: line.trim(), lines: [], codeBlocks: [], proseLines: [], line: index + 1 };
      sections.push(current);
      return;
    }
    current.lines.push(line);
    current.proseLines.push({ text: line, line: index + 1 });
  });
  return { preamble, sections, unclosedFence: fence };
}

const stripInlineCode = (s) => s.replace(/`[^`]*`/g, ' ');
const wordCount = (s) => (s.match(/[A-Za-z0-9][\w'’-]*/g) || []).length;

function sectionWords(section) {
  return wordCount(section.lines.join('\n'));
}

function countBanglish(proseText) {
  let hits = 0;
  for (const token of proseText.toLowerCase().match(/[a-z]+/g) || []) {
    if (BANGLISH_SET.has(token)) hits += 1;
  }
  return hits;
}

/** Collects internal markdown links (excluding images and external URLs) from prose lines. */
function collectInternalLinks(proseLines) {
  const links = [];
  for (const { text, line } of proseLines) {
    for (const match of stripInlineCode(text).matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const url = match[1];
      if (/^(https?:|mailto:|#)/i.test(url)) continue;
      links.push({ url, line });
    }
  }
  return links;
}

const PLANNED_PATHS = new Set(
  curriculum.tracks.flatMap((t) => [`/${t.slug}/`, `/${t.slug}/index`, ...t.modules.map((m) => `/${t.slug}/${m.slug}`)]),
);

function resolveLink(url, fileRel) {
  const clean = url.split('#')[0].replace(/\.(md|html)$/, '');
  if (clean === '') return null; // same-page anchor
  if (clean.startsWith('/')) return clean;
  const fileDir = posix.dirname(`/${fileRel}`);
  return posix.normalize(posix.join(fileDir, clean));
}

// ---------------------------------------------------------------- module validation
async function validateModule(filePath, moduleMeta) {
  const errors = [];
  const warnings = [];
  const fileRel = relative(DOCS_DIR, filePath).split('\\').join('/');
  const text = readFileSync(filePath, 'utf8');
  const { preamble, sections, unclosedFence } = analyzeMarkdown(text);

  if (unclosedFence) errors.push(`Unclosed code fence starting at line ${unclosedFence.line}.`);

  // H1 title
  const h1 = preamble.proseLines.find((l) => /^# /.test(l.text));
  if (!h1) errors.push('Missing H1 title (# ...) before section 1.');
  else if (moduleMeta && !h1.text.includes(moduleMeta.title.split(' (')[0].split(':')[0].trim())) {
    warnings.push(`H1 "${h1.text}" does not contain the planned title "${moduleMeta.title}".`);
  }

  // Exact 6 H2 sections, in order
  const headings = sections.map((s) => s.heading);
  if (headings.length !== REQUIRED_H2.length || headings.some((h, i) => h !== REQUIRED_H2[i])) {
    errors.push(`H2 headings must be exactly the 6 blueprint headings in order.\n      found:    ${JSON.stringify(headings)}\n      expected: ${JSON.stringify(REQUIRED_H2)}`);
  }
  const byHeading = new Map(sections.map((s) => [s.heading, s]));
  const sec = (i) => byHeading.get(REQUIRED_H2[i]);

  // Word counts
  const totalWords = wordCount(text);
  if (totalWords < MIN_TOTAL_WORDS) errors.push(`Too shallow: ${totalWords} words (minimum ${MIN_TOTAL_WORDS}).`);
  REQUIRED_H2.forEach((heading, i) => {
    const s = sec(i);
    if (s && sectionWords(s) < MIN_SECTION_WORDS[i]) {
      errors.push(`Section "${heading}" too short: ${sectionWords(s)} words (minimum ${MIN_SECTION_WORDS[i]}).`);
    }
  });

  // Mermaid: at least one in section 2, all must parse
  const allBlocks = [preamble, ...sections].flatMap((s) => s.codeBlocks);
  const mermaidBlocks = allBlocks.filter((b) => b.lang === 'mermaid');
  if (sec(1) && !sec(1).codeBlocks.some((b) => b.lang === 'mermaid')) errors.push('Section 2 has no ```mermaid diagram.');
  if (mermaidBlocks.length) {
    const mermaid = await getMermaid();
    for (const block of mermaidBlocks) {
      try {
        await mermaid.parse(block.code);
      } catch (error) {
        const message = String(error?.message ?? error).split('\n').slice(0, 4).join(' | ');
        errors.push(`Invalid Mermaid syntax in block at line ${block.line}: ${message}`);
      }
    }
  }

  // Code blocks must declare a language
  for (const block of allBlocks) {
    if (!block.lang) errors.push(`Code fence at line ${block.line} has no language tag (use text, sql, ts, go, yaml, bash...).`);
  }

  // Section 4: real code
  if (sec(3)) {
    const codeBlocks = sec(3).codeBlocks.filter((b) => b.lang && b.lang !== 'mermaid' && b.code.trim().split('\n').length >= 3);
    if (codeBlocks.length < MIN_CODE_BLOCKS_IN_EXAMPLES) {
      errors.push(`Section 4 needs at least ${MIN_CODE_BLOCKS_IN_EXAMPLES} real code/config blocks (>= 3 lines each); found ${codeBlocks.length}.`);
    }
  }

  // Section 5: trade-off table + keywords
  if (sec(4)) {
    const proseText = sec(4).proseLines.map((l) => l.text).join('\n');
    const tableRows = sec(4).proseLines.filter((l) => /^\s*\|.*\|\s*$/.test(l.text) && !/^\s*\|[\s:|-]+\|\s*$/.test(l.text));
    if (tableRows.length < MIN_TRADEOFF_TABLE_ROWS + 1) errors.push(`Section 5 needs a Markdown comparison table with >= ${MIN_TRADEOFF_TABLE_ROWS} data rows.`);
    for (const keyword of TRADEOFF_KEYWORDS) {
      if (!keyword.test(proseText)) errors.push(`Section 5 must cover ${keyword.source.replace(/\\b|\?/g, '')}.`);
    }
  }

  // Section 6: pitfalls + cheat sheet bullets
  if (sec(5)) {
    const s6Lines = sec(5).proseLines.map((l) => l.text);
    const cheatIndex = s6Lines.findIndex((l) => /^#{3,4} .*cheat sheet/i.test(l));
    if (cheatIndex === -1) {
      errors.push('Section 6 needs a "### ... Cheat Sheet" sub-heading.');
    } else {
      const isBullet = (l) => /^\s*([-*]|\d+\.)\s+\S/.test(l);
      const cheatBullets = s6Lines.slice(cheatIndex).filter(isBullet).length;
      const pitfallBullets = s6Lines.slice(0, cheatIndex).filter(isBullet).length;
      const pitfallTableRows = s6Lines.slice(0, cheatIndex).filter((l) => /^\s*\|.*\|\s*$/.test(l)).length;
      if (cheatBullets < MIN_CHEAT_SHEET_BULLETS) errors.push(`Cheat sheet needs >= ${MIN_CHEAT_SHEET_BULLETS} bullets; found ${cheatBullets}.`);
      if (pitfallBullets < MIN_PITFALL_BULLETS && pitfallTableRows < MIN_PITFALL_BULLETS + 2) {
        errors.push(`Pitfalls part of section 6 needs >= ${MIN_PITFALL_BULLETS} pitfalls (bullets or table rows).`);
      }
    }
  }

  // Banned prose patterns (outside code fences and inline code)
  const allProse = [preamble, ...sections].flatMap((s) => s.proseLines);
  for (const { text: lineText, line } of allProse) {
    const prose = stripInlineCode(lineText);
    for (const { re, label } of BANNED_PROSE_PATTERNS) {
      if (re.test(prose)) errors.push(`Line ${line}: ${label} -> "${lineText.trim().slice(0, 100)}"`);
    }
  }

  // Banglish density
  const banglishHits = countBanglish(allProse.map((l) => stripInlineCode(l.text)).join('\n'));
  if (banglishHits < MIN_BANGLISH_HITS) errors.push(`Explanations do not look like Banglish (only ${banglishHits} Banglish words; minimum ${MIN_BANGLISH_HITS}).`);

  // Internal links must target planned pages
  for (const { url, line } of collectInternalLinks(allProse)) {
    if (url.startsWith('/system-design-handbook/')) {
      errors.push(`Line ${line}: link "${url}" must not include the base path; use "/track-.../module-slug".`);
      continue;
    }
    const target = resolveLink(url, fileRel);
    if (target && !PLANNED_PATHS.has(target)) errors.push(`Line ${line}: internal link "${url}" -> "${target}" is not a planned page.`);
  }

  return { fileRel, errors, warnings, totalWords, banglishHits, mermaidCount: mermaidBlocks.length };
}

// ---------------------------------------------------------------- CLI
function parseArgs(argv) {
  const opts = { tracks: [], files: [], strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict') opts.strict = true;
    else if (arg === '--track') opts.tracks.push(Number(argv[++i]));
    else if (arg === '--file') opts.files.push(resolve(ROOT_DIR, argv[++i]));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = []; // { path, meta, required }

  for (const track of curriculum.tracks) {
    const trackRequested = opts.tracks.includes(track.number);
    for (const mod of track.modules) {
      const path = join(DOCS_DIR, track.slug, mod.file);
      const explicitlyRequested = opts.files.some((f) => resolve(f) === resolve(path));
      const required = opts.strict || trackRequested || explicitlyRequested;
      const selected = opts.files.length || opts.tracks.length ? trackRequested || explicitlyRequested : true;
      if (selected) targets.push({ path, meta: mod, required });
    }
  }
  for (const file of opts.files) {
    if (!targets.some((t) => resolve(t.path) === resolve(file))) targets.push({ path: file, meta: null, required: true });
  }

  let errorCount = 0;
  let checked = 0;
  let missing = 0;
  for (const target of targets) {
    if (!existsSync(target.path)) {
      if (target.required) {
        errorCount += 1;
        console.log(`✖ MISSING  ${relative(ROOT_DIR, target.path)}`);
      } else {
        missing += 1;
      }
      continue;
    }
    const result = await validateModule(target.path, target.meta);
    checked += 1;
    const status = result.errors.length ? '✖ FAIL' : '✔ PASS';
    console.log(`${status}  ${result.fileRel}  (${result.totalWords} words, ${result.mermaidCount} diagrams, banglish=${result.banglishHits})`);
    for (const e of result.errors) console.log(`    error: ${e}`);
    for (const w of result.warnings) console.log(`    warn:  ${w}`);
    errorCount += result.errors.length;
  }

  console.log(`\nChecked ${checked} module(s); ${missing} planned module(s) not written yet; ${errorCount} error(s).`);
  process.exit(errorCount ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
