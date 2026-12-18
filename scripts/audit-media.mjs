#!/usr/bin/env node
/**
 * MINIMSAAH — media audit.
 *
 * Reads every PUBLISHED story through the public Supabase API and asks the
 * same resolver the site uses what each card will show. It reports:
 *   - real covers vs branded fallbacks
 *   - dead image links (404/410 and other HTTP failures)
 *   - inline figure metadata and dead inline images in article bodies
 *   - the exact mistakes that caused missing/wrong thumbnails:
 *     demo video stills, provider mismatches, wrong-video stills, bad assets
 *
 * Usage:
 *   npm run audit:media
 *   npm run audit:media -- --strict      (also fail on branded fallbacks)
 *   npm run audit:media -- --no-urls     (skip network image checks)
 *
 * Config: SUPABASE_URL + SUPABASE_ANON_KEY when present. Otherwise the
 * script reads the public anon config from the live search page (that key is
 * already public in every page). Read-only: it never writes to the database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = (process.env.SITE_URL || 'https://minimsaah.vercel.app').replace(/\/$/, '');
const STRICT = process.argv.includes('--strict');
const CHECK_URLS = !process.argv.includes('--no-urls');

const TABLES = [
  { table: 'articles', type: 'article', label: 'Articles', order: 'published_at', select: 'id,slug,title,cover_image,body' },
  { table: 'videos', type: 'video', label: 'Videos', order: 'published_at', select: 'id,slug,title,thumbnail,video_url,embed_url' },
  { table: 'documentaries', type: 'documentary', label: 'Documentaries', order: 'published_at', select: 'id,slug,title,cover_image,video_url,embed_url' },
  { table: 'events', type: 'event', label: 'Events', order: 'date', select: 'id,slug,title,cover_image' },
];

function loadMedia() {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/media.js'), 'utf8');
  const win = {};
  const fn = new Function('window', src + '\nreturn window.MinimsaahMedia;');
  return fn(win);
}

function loadArticleBody() {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/article-body.js'), 'utf8');
  const win = {};
  const fn = new Function('window', src + '\nreturn window.MinimsaahArticleBody;');
  return fn(win);
}

// Pure checks for figure lines inside one article body. The network pass runs
// separately so this can be tested without touching an image host.
function auditInlineFigures(AB, body) {
  const analysis = AB.analyze(body || '');
  const figures = analysis.figures;
  const issues = [];
  const limit = AB.FIGURE_LIMIT || 30;
  if (figures.length > limit) {
    issues.push({ reason: 'too-many-inline-figures', detail: figures.length + ' figures' });
  }
  const problemReasons = {
    'loose-image-url': 'loose-inline-url',
    'malformed-figure': 'malformed-inline-figure',
    'markdown-image-link': 'markdown-inline-link',
    'image-url-in-text': 'inline-url-in-text',
    'unsafe-image-url': 'unsafe-inline-url',
  };
  for (const p of analysis.problems) {
    issues.push({
      reason: problemReasons[p.kind] || p.kind,
      detail: 'line ' + (p.lineIndex + 1),
      url: p.kind === 'loose-image-url' ? (figures[p.figureIndex] || {}).src : undefined,
    });
  }
  figures.forEach((fig, index) => {
    // Loose and unsafe lines are already reported above; adding alt/size noise
    // here would bury the actual fix.
    if (fig.loose || !fig.src) return;
    const detail = 'figure ' + (index + 1);
    if (!String(fig.alt || '').trim()) {
      issues.push({ reason: 'missing-inline-alt', detail, url: fig.src });
    } else if (!(fig.width && fig.height)) {
      issues.push({ reason: 'missing-inline-size', detail, url: fig.src });
    }
  });
  return { figures, issues, problems: analysis.problems };
}

async function resolveConfig() {
  const envUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const envKey = process.env.SUPABASE_ANON_KEY || '';
  if (envUrl && envKey) return { url: envUrl, key: envKey, source: 'environment' };

  const res = await fetch(SITE + '/search', { redirect: 'follow' });
  if (!res.ok) throw new Error('Could not read live config: HTTP ' + res.status);
  const html = await res.text();
  const m = html.match(/window\.__SUPABASE_URL = '([^']+)'; window\.__SUPABASE_ANON_KEY = '([^']+)';/);
  if (!m) throw new Error('Could not find the public Supabase config on ' + SITE + '/search');
  return { url: m[1].replace(/\/$/, ''), key: m[2], source: 'live page (public anon key)' };
}

async function fetchRows(cfg, spec) {
  const url = cfg.url + '/rest/v1/' + spec.table +
    '?select=' + spec.select +
    '&status=eq.PUBLISHED' +
    '&order=' + spec.order + '.desc' +
    '&limit=1000';
  const res = await fetch(url, {
    headers: { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(spec.table + ': HTTP ' + res.status + (body ? ' — ' + body.slice(0, 160) : ''));
  }
  return res.json();
}

async function checkImage(url) {
  if (!url) return { ok: false, reason: 'empty' };
  if (url.charAt(0) === '/') return { ok: true, skipped: 'site-relative' };
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(12000) : undefined;
  try {
    const head = await fetch(url, { method: 'HEAD', redirect: 'follow', signal });
    if (head.ok) return { ok: true, status: head.status };
    if (head.status === 403 || head.status === 405) {
      const get = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'follow',
        signal,
      });
      return { ok: get.ok || get.status === 206, status: get.status };
    }
    return { ok: false, status: head.status };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'network error' };
  }
}

function line(row) {
  return (row.slug || row.id || '(no slug)') + ' — ' + (row.title || '(no title)');
}

async function main() {
  const M = loadMedia();
  const AB = loadArticleBody();
  const cfg = await resolveConfig();
  console.log('MINIMSAAH media audit');
  console.log('  site:   ' + SITE);
  console.log('  config: ' + cfg.source);
  console.log('  urls:   ' + (CHECK_URLS ? 'checked' : 'skipped'));
  console.log('');

  const totals = { rows: 0, real: 0, fallback: 0, issues: 0, dead: 0, notes: 0, figures: 0, figureIssues: 0 };
  const issues = [];
  const fallbacks = [];
  const notes = [];

  for (const spec of TABLES) {
    const rows = await fetchRows(cfg, spec);
    totals.rows += rows.length;
    let real = 0;
    let fallback = 0;
    let tableIssues = 0;
    let tableFigures = 0;

    for (const row of rows) {
      const issue = M.coverIssue(row);
      const cover = M.realCover(row, spec.type);
      const videoLink = row.video_url || row.embed_url || '';

      if (M.hasDemoVideo(videoLink)) {
        notes.push({ type: spec.type, row, reason: 'demo-video-link', detail: 'placeholder YouTube link (dQw4w9WgXcQ)' });
        totals.notes += 1;
      }

      // Inline figures live inside articles.body. Check their metadata and,
      // optionally, that each unique image URL still resolves.
      if (spec.table === 'articles') {
        const inline = auditInlineFigures(AB, row.body);
        tableFigures += inline.figures.length;
        totals.figures += inline.figures.length;
        for (const f of inline.issues) {
          issues.push({ type: spec.type, row, reason: f.reason, detail: f.detail, url: f.url });
          totals.issues += 1;
          totals.figureIssues += 1;
          tableIssues += 1;
        }
        if (CHECK_URLS) {
          const checked = new Set();
          for (const fig of inline.figures) {
            if (!fig.src || checked.has(fig.src)) continue;
            checked.add(fig.src);
            const check = await checkImage(fig.src);
            if (!check.ok) {
              const reason = check.error ? 'unreachable-inline-image' : 'dead-inline-image';
              issues.push({ type: spec.type, row, reason, detail: check.error || ('HTTP ' + check.status), url: fig.src });
              totals.issues += 1;
              totals.figureIssues += 1;
              tableIssues += 1;
              if (!check.error) totals.dead += 1;
            }
          }
        }
      }

      if (issue) {
        issues.push({ type: spec.type, row, reason: issue });
        totals.issues += 1;
        tableIssues += 1;
      }

      if (!cover) {
        fallback += 1;
        totals.fallback += 1;
        fallbacks.push({ type: spec.type, row, issue });
        continue;
      }

      real += 1;
      totals.real += 1;

      if (CHECK_URLS) {
        const check = await checkImage(cover);
        if (!check.ok) {
          const reason = check.error ? 'unreachable-image' : 'dead-image';
          issues.push({ type: spec.type, row, reason, detail: check.error || ('HTTP ' + check.status), url: cover });
          totals.issues += 1;
          tableIssues += 1;
          if (!check.error) totals.dead += 1;
        }
      }
    }

    console.log(
      spec.label.padEnd(15) +
      String(rows.length).padStart(3) + ' published  |  ' +
      String(real).padStart(2) + ' real  |  ' +
      String(fallback).padStart(2) + ' fallback  |  ' +
      String(tableIssues).padStart(2) + ' issue' + (tableIssues === 1 ? '' : 's')
    );
    if (spec.table === 'articles') {
      console.log('               ' + String(tableFigures).padStart(3) + ' inline figure' + (tableFigures === 1 ? '' : 's'));
    }
  }

  console.log('');
  console.log(
    'TOTAL: ' + totals.rows + ' published — ' + totals.real + ' real, ' +
    totals.fallback + ' branded fallback, ' + totals.figures + ' inline figure' +
    (totals.figures === 1 ? '' : 's') + ', ' + totals.issues + ' issue' +
    (totals.issues === 1 ? '' : 's') + (totals.dead ? ', ' + totals.dead + ' dead link' + (totals.dead === 1 ? '' : 's') : '')
  );

  if (fallbacks.length) {
    console.log('');
    console.log('BRANDED FALLBACK (intentional when no real photo exists)');
    for (const f of fallbacks) {
      console.log('  [' + f.type + '] ' + line(f.row) + (f.issue ? '  (cover issue: ' + f.issue + ')' : ''));
    }
  }

  if (notes.length) {
    console.log('');
    console.log('NOTES (not an image failure, but needs a real video link)');
    for (const n of notes) console.log('  [' + n.type + '] ' + line(n.row) + ' — ' + n.detail);
  }

  if (issues.length) {
    console.log('');
    console.log('ISSUES');
    for (const i of issues) {
      console.log('  [' + i.type + '] ' + line(i.row) + ' — ' + i.reason + (i.detail ? ' (' + i.detail + ')' : ''));
      if (i.url) console.log('      ' + i.url);
    }
  }

  const failed = totals.issues > 0 || (STRICT && (totals.fallback > 0 || totals.notes > 0));
  console.log('');
  console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
  if (!failed && totals.fallback > 0) {
    console.log('Fallbacks are allowed. Run with --strict to require a real photo on every row.');
  }
  process.exitCode = failed ? 1 : 0;
}

// Exported for smoke tests; running the file directly performs the audit.
export { TABLES, loadMedia, loadArticleBody, auditInlineFigures, resolveConfig, fetchRows, checkImage };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error('media audit failed:', (e && e.message) || e);
    process.exitCode = 1;
  });
}
