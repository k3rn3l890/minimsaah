#!/usr/bin/env node
/**
 * MINIMSAAH — media audit.
 *
 * Reads every PUBLISHED story through the public Supabase API and asks the
 * same resolver the site uses what each card will show. It reports:
 *   - real covers vs branded fallbacks
 *   - dead image links (404/410 and other HTTP failures)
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
  { table: 'articles', type: 'article', label: 'Articles', order: 'published_at', select: 'id,slug,title,cover_image' },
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
  const cfg = await resolveConfig();
  console.log('MINIMSAAH media audit');
  console.log('  site:   ' + SITE);
  console.log('  config: ' + cfg.source);
  console.log('  urls:   ' + (CHECK_URLS ? 'checked' : 'skipped'));
  console.log('');

  const totals = { rows: 0, real: 0, fallback: 0, issues: 0, dead: 0, notes: 0 };
  const issues = [];
  const fallbacks = [];
  const notes = [];

  for (const spec of TABLES) {
    const rows = await fetchRows(cfg, spec);
    totals.rows += rows.length;
    let real = 0;
    let fallback = 0;
    let tableIssues = 0;

    for (const row of rows) {
      const issue = M.coverIssue(row);
      const cover = M.realCover(row, spec.type);
      const videoLink = row.video_url || row.embed_url || '';

      if (M.hasDemoVideo(videoLink)) {
        notes.push({ type: spec.type, row, reason: 'demo-video-link', detail: 'placeholder YouTube link (dQw4w9WgXcQ)' });
        totals.notes += 1;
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
  }

  console.log('');
  console.log(
    'TOTAL: ' + totals.rows + ' published — ' + totals.real + ' real, ' +
    totals.fallback + ' branded fallback, ' + totals.issues + ' issue' +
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
export { TABLES, loadMedia, resolveConfig, fetchRows, checkImage };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error('media audit failed:', (e && e.message) || e);
    process.exitCode = 1;
  });
}
