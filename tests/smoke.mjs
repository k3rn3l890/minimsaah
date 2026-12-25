/**
 * MINIMSAAH — smoke tests (Phase 2).
 * Run with: npm test  (node --test tests/smoke.mjs)
 * Plain Node asserts, zero network, zero database. Milliseconds.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// ---- browser stubs for IIFE scripts (admin.js, embeds.js) ----
function browserStubs() {
  const store = {};
  const stubWindow = { __API_BASE__: '' };
  const stubLocation = { hostname: 'test', pathname: '/', search: '' };
  const stubLocalStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const stubDocument = {
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      setAttribute() {},
      appendChild() {},
      addEventListener() {},
    }),
    body: { appendChild() {} },
    getElementById: () => null,
  };
  return { stubWindow, stubLocation, stubLocalStorage, stubDocument, store };
}

function loadBrowserScript(relPath, stubs) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const fn = new Function('window', 'location', 'document', 'localStorage', 'fetch', src);
  fn(stubs.stubWindow, stubs.stubLocation, stubs.stubDocument, stubs.stubLocalStorage, () => {
    throw new Error('network disabled in tests');
  });
  return stubs.stubWindow;
}

let Admin;
let Embeds;
let Lib;
let Media;
let Search;
let ArticleBody;
before(() => {
  Admin = loadBrowserScript('admin/js/admin.js', browserStubs()).Admin;
  Embeds = loadBrowserScript('assets/js/embeds.js', browserStubs()).MinimsaahEmbeds;
  Lib = loadBrowserScript('assets/js/lib.js', browserStubs()).MinimsaahLib;
  Media = loadBrowserScript('assets/js/media.js', browserStubs()).MinimsaahMedia;
  Search = loadBrowserScript('assets/js/search.js', browserStubs()).MinimsaahSearch;
  ArticleBody = loadBrowserScript('assets/js/article-body.js', browserStubs()).MinimsaahArticleBody;
});

// ---- 1. sitemap helpers ----
describe('sitemap helpers', () => {
  const sm = require('../scripts/sitemap.js');

  it('safeSlug accepts good slugs', () => {
    assert.equal(sm.safeSlug('hello-world-1'), 'hello-world-1');
  });

  it('safeSlug rejects evil slugs', () => {
    assert.equal(sm.safeSlug('../../etc/passwd'), '');
    assert.equal(sm.safeSlug('a b'), '');
    assert.equal(sm.safeSlug('..'), '');
    assert.equal(sm.safeSlug('x'.repeat(201)), '');
    assert.equal(sm.safeSlug(''), '');
  });

  it('esc neutralises HTML', () => {
    assert.equal(sm.esc('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('headBlock escapes evil titles and sets canonical', () => {
    const html = sm.headBlock(
      'article',
      sm.TYPES.article,
      { title: 'Hi <b>there</b>', excerpt: 'd', slug: 'x' },
      'https://minimsaah.vercel.app/article/x'
    );
    assert.ok(!html.includes('<b>there</b>'));
    assert.ok(html.includes('rel="canonical"'));
    assert.ok(html.includes('application/ld+json'));
  });

  it('TYPES covers all four story kinds', () => {
    assert.deepEqual(Object.keys(sm.TYPES).sort(), ['article', 'documentary', 'event', 'video']);
  });

  it('headBlock falls back to a PNG social card, never the demo still', () => {
    const html = sm.headBlock(
      'video',
      sm.TYPES.video,
      { title: 'T', description: 'd', video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      'https://minimsaah.vercel.app/video/x'
    );
    assert.ok(html.includes('og:image" content="https://minimsaah.vercel.app/assets/img/fallback-video.png"'));
    assert.ok(!html.includes('dQw4w9WgXcQ'));
  });
});

// ---- 2. inject-env stamp ----
describe('inject-env stamp', () => {
  const inj = require('../scripts/inject-env.js');

  it('stampContent adds a stamp', () => {
    const out = inj.stampContent('<script src="/assets/js/app.js"></script>', 'abc123');
    assert.ok(out.includes('/assets/js/app.js?v=abc123'));
  });

  it('stampContent replaces an old stamp (idempotent)', () => {
    const once = inj.stampContent('<script src="/assets/js/app.js?v=old1"></script>', 'new9');
    assert.ok(once.includes('?v=new9'));
    assert.ok(!once.includes('?v=old1'));
    const twice = inj.stampContent(once, 'new9');
    assert.equal(twice, once);
  });

  it('stampContent leaves non-script text alone', () => {
    assert.equal(inj.stampContent('<p>hello</p>', 'z'), '<p>hello</p>');
  });

  it('stampContent stamps compiled CSS links (immutable cache)', () => {
    assert.equal(
      inj.stampContent('<link rel="stylesheet" href="/assets/css/tailwind.css">', 'abc123'),
      '<link rel="stylesheet" href="/assets/css/tailwind.css?v=abc123">'
    );
    const once = inj.stampContent('<link rel="stylesheet" href="/assets/css/tailwind.css?v=old1">', 'new9');
    assert.ok(once.includes('?v=new9'));
    assert.ok(!once.includes('?v=old1'));
  });

  it('buildTag returns letters and digits only', () => {
    assert.match(inj.buildTag(), /^[A-Za-z0-9]+$/);
  });

  it('pinned tag tracks package.json version with SRI', () => {
    const pkg = require('../package.json');
    const ver = String(pkg.dependencies['@supabase/supabase-js']).replace(/^[\^~>=<\s]+/, '');
    assert.ok(ver.length > 0);
    assert.equal(inj.supabaseVersion(), ver);
    const tag = inj.pinnedSupabaseTag();
    assert.ok(tag.includes(`@supabase/supabase-js@${ver}`));
    assert.ok(tag.includes('integrity="sha384-'));
  });

  it('verifyCommittedPlaceholders passes on clean tree', () => {
    assert.equal(inj.verifyCommittedPlaceholders(), 0);
  });
});

// ---- 3. shared input checker ----
describe('Admin.cleanField', () => {
  const cases = [
    [{ v: '<script>alert(1)</script>', o: { label: 'Title', max: 200, noCode: true }, want: false }, 'blocks code signs'],
    [{ v: 'Hello World', o: { label: 'Title', max: 200, noCode: true }, want: true }, 'passes clean title'],
    [{ v: 'a'.repeat(201), o: { label: 'Title', max: 200, noCode: true }, want: false }, 'blocks over max'],
    [{ v: 'Bad Slug!', o: { label: 'Slug', slug: true }, want: false }, 'blocks bad slug'],
    [{ v: 'good-slug-1', o: { label: 'Slug', slug: true }, want: true }, 'passes good slug'],
    [{ v: 'not-an-email', o: { label: 'Email', email: true }, want: false }, 'blocks bad email'],
    [{ v: 'http://x.com', o: { label: 'Link', urlHttps: true }, want: false }, 'blocks http link'],
    [{ v: 'https://x.com', o: { label: 'Link', urlHttps: true }, want: true }, 'passes https link'],
    [{ v: '12a', o: { label: 'Code', digits: true }, want: false }, 'blocks non-digits'],
    [{ v: '5', o: { label: 'N', intRange: [0, 10] }, want: true }, 'passes in-range int'],
    [{ v: '99', o: { label: 'N', intRange: [0, 10] }, want: false }, 'blocks out-of-range int'],
    [{ v: 'X', o: { label: 'S', oneOf: ['A', 'B'] }, want: false }, 'blocks bad choice'],
    [{ v: '', o: { label: 'Req' }, want: false }, 'blocks empty required'],
  ];
  for (const [{ v, o, want }, name] of cases) {
    it(name, () => {
      assert.equal(Admin.cleanField(v, o).ok, want);
    });
  }

  it('lowercases emails', () => {
    assert.equal(Admin.cleanField('A@B.CO', { label: 'Email', email: true }).value, 'a@b.co');
  });

  it('cleanSearch strips wildcards and code signs, caps length', () => {
    assert.equal(Admin.cleanSearch('ab%cd_ef', 100), 'abcdef');
    assert.equal(Admin.cleanSearch('<b>x</b>', 100), 'bx/b');
    assert.equal(Admin.cleanSearch('y'.repeat(500), 100).length, 100);
  });
});

// ---- 4. budget helper ----
describe('Admin.budget', () => {
  it('allows N then blocks', () => {
    assert.equal(Admin.budget('smoke-a', 2, 60000), true);
    assert.equal(Admin.budget('smoke-a', 2, 60000), true);
    assert.equal(Admin.budget('smoke-a', 2, 60000), false);
  });

  it('keys are independent', () => {
    assert.equal(Admin.budget('smoke-b', 1, 60000), true);
  });
});

// ---- 5. video link helpers ----
describe('MinimsaahEmbeds', () => {
  it('checkVideoLink passes a good YouTube link', () => {
    const r = Embeds.checkVideoLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(r.ok, true);
  });

  it('checkVideoLink blocks malformed links', () => {
    assert.equal(Embeds.checkVideoLink('https://www.youtube.com/watch?v=short').ok, false);
    assert.equal(Embeds.checkVideoLink('https://www.tiktok.com/@a/video/123').ok, false);
    assert.equal(Embeds.checkVideoLink('https://evil.example.com/x').ok, false);
  });

  it('cleanVideoUrl rebuilds short YouTube links', () => {
    assert.equal(
      Embeds.cleanVideoUrl('https://youtu.be/dQw4w9WgXcQ?t=30'),
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    );
  });

  it('cleanVideoUrl unifies phone hosts and drops junk', () => {
    assert.equal(
      Embeds.cleanVideoUrl('https://m.tiktok.com/@a/video/1234567890123456789?lang=en'),
      'https://www.tiktok.com/@a/video/1234567890123456789'
    );
    assert.equal(Embeds.cleanVideoUrl('junk'), '');
  });

  it('thumbnailUrl has no fake default (unknown means empty)', () => {
    assert.equal(Embeds.thumbnailUrl({}), '');
  });

  it('createIframe is sandboxed with title and lazy load', () => {
    const els = [];
    const fakeDoc = {
      createElement: (tag) => {
        const el = {
          tag,
          attrs: {},
          style: {},
          setAttribute(k, v) { this.attrs[k] = v; },
          addEventListener() {},
        };
        els.push(el);
        return el;
      },
    };
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/embeds.js'), 'utf8');
    const fn = new Function('window', 'document', 'fetch', src);
    const win = {};
    const origDoc = globalThis.document;
    try {
      globalThis.document = fakeDoc;
      fn(win, fakeDoc, () => { throw new Error('no network'); });
    } finally {
      if (origDoc === undefined) delete globalThis.document;
      else globalThis.document = origDoc;
    }
    const E = win.MinimsaahEmbeds;
    const f = E.createIframe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'youtube');
    assert.ok(f);
    assert.ok(String(f.attrs.sandbox).includes('allow-scripts'));
    assert.ok(!String(f.attrs.sandbox).includes('allow-top-navigation'));
    assert.ok(f.attrs.title.length > 0);
    assert.equal(f.attrs.loading, 'lazy');
    assert.equal(E.createIframe('javascript:alert(1)', 'youtube'), null);
  });
});

// ---- 8b. shared media resolver (missing/wrong thumbnails) ----
describe('MinimsaahMedia', () => {
  const YT = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  const YT_ID = 'jNQXAC9IVRw';
  const YT_OTHER = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
  const TIKTOK = 'https://www.tiktok.com/@nkminimsaah/video/7691091832557587733';
  const DEMO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const DEMO_THUMB = 'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg';
  const ytThumb = (id) => 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg';

  it('maps table and page types to one branded fallback each', () => {
    assert.equal(Media.typeKey('articles'), 'article');
    assert.equal(Media.typeKey('article'), 'article');
    assert.equal(Media.typeKey('videos'), 'video');
    assert.equal(Media.typeKey('documentaries'), 'documentary');
    assert.equal(Media.typeKey('events'), 'event');
    assert.equal(Media.typeKey('nonsense'), 'article');
    assert.equal(Media.fallbackFor('videos'), '/assets/img/fallback-video.svg');
    assert.equal(Media.fallbackFor('documentaries'), '/assets/img/fallback-documentary.svg');
    assert.equal(Media.fallbackFor('events'), '/assets/img/fallback-event.svg');
  });

  it('cleanCover allows https and site-relative paths only', () => {
    assert.equal(Media.cleanCover('https://x.test/a.jpg'), 'https://x.test/a.jpg');
    assert.equal(Media.cleanCover(' /assets/img/a.jpg '), '/assets/img/a.jpg');
    assert.equal(Media.cleanCover('http://x.test/a.jpg'), '');
    assert.equal(Media.cleanCover('javascript:alert(1)'), '');
    assert.equal(Media.cleanCover('data:image/png;base64,x'), '');
    assert.equal(Media.cleanCover('//evil.test/a.jpg'), '');
    assert.equal(Media.cleanCover(''), '');
  });

  it('keeps a stored real cover', () => {
    assert.equal(Media.realCover({ cover_image: 'https://x.test/c.jpg' }, 'article'), 'https://x.test/c.jpg');
    assert.equal(Media.realCover({ coverImage: 'https://x.test/c.jpg' }, 'event'), 'https://x.test/c.jpg');
    assert.equal(Media.realCover({ thumbnail: 'https://x.test/t.jpg' }, 'video'), 'https://x.test/t.jpg');
  });

  it('derives a real YouTube thumbnail when no cover is stored', () => {
    assert.equal(Media.realCover({ video_url: YT }, 'video'), ytThumb(YT_ID));
    assert.equal(Media.realCover({ videoUrl: YT }, 'documentary'), ytThumb(YT_ID));
    assert.equal(
      Media.realCover({ video_url: 'https://www.youtube-nocookie.com/embed/' + YT_ID }, 'video'),
      ytThumb(YT_ID)
    );
  });

  it('rejects the demo video and its still', () => {
    assert.equal(Media.realCover({ video_url: DEMO }, 'video'), '');
    assert.equal(Media.realCover({ thumbnail: DEMO_THUMB, video_url: TIKTOK }, 'video'), '');
    assert.equal(Media.coverFor({ video_url: DEMO }, 'video'), '/assets/img/fallback-video.svg');
  });

  it('rejects a YouTube still on a TikTok row', () => {
    const row = { video_url: TIKTOK, thumbnail: ytThumb(YT_ID) };
    assert.equal(Media.coverIssue(row), 'provider-mismatch');
    assert.equal(Media.realCover(row, 'video'), '');
  });

  it('drops a still from another YouTube video, then derives the right one', () => {
    const row = { video_url: YT_OTHER, thumbnail: ytThumb(YT_ID) };
    assert.equal(Media.coverIssue(row), 'video-mismatch');
    assert.equal(Media.realCover(row, 'video'), ytThumb('aaaaaaaaaaa'));
  });

  it('rejects the accidental 1x1 white upload', () => {
    const row = { cover_image: 'https://x.test/b40a89a6-ff09-4fbc-bc96-a392a642e771.png' };
    assert.equal(Media.isBadCover(row.cover_image), true);
    assert.equal(Media.coverIssue(row), 'bad-cover');
    assert.equal(Media.realCover(row, 'article'), '');
  });

  it('coverIssue names each bad state and clears a good cover', () => {
    assert.equal(Media.coverIssue({}), '');
    assert.equal(Media.coverIssue({ cover_image: 'https://x.test/c.jpg' }), '');
    assert.equal(Media.coverIssue({ cover_image: 'http://x.test/c.jpg' }), 'bad-cover');
    assert.equal(Media.coverIssue({ thumbnail: DEMO_THUMB }), 'demo-thumbnail');
  });

  it('coverFor always returns a usable image', () => {
    assert.equal(Media.coverFor({}, 'article'), '/assets/img/fallback-article.svg');
    assert.equal(Media.coverFor({ title: 'T' }, 'event'), '/assets/img/fallback-event.svg');
    assert.equal(Media.coverFor({ cover_image: 'https://x.test/c.jpg' }, 'article'), 'https://x.test/c.jpg');
  });

  it('hasDemoVideo spots the placeholder link', () => {
    assert.equal(Media.hasDemoVideo(DEMO), true);
    assert.equal(Media.hasDemoVideo(YT), false);
    assert.equal(Media.hasDemoVideo(''), false);
  });

  function fakeImg(src) {
    const handlers = {};
    return {
      attrs: { src: src },
      complete: false,
      naturalWidth: 1,
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(ev, fn) { (handlers[ev] || (handlers[ev] = [])).push(fn); },
      fire(ev) { (handlers[ev] || []).forEach((fn) => fn()); },
      get src() { return this.attrs.src; },
      set src(v) { this.attrs.src = v; },
    };
  }

  it('applyFallback swaps a broken image once', () => {
    const img = fakeImg('https://x.test/missing.jpg');
    Media.applyFallback(img, 'video');
    assert.equal(img.attrs['data-fallback'], '/assets/img/fallback-video.svg');
    img.fire('error');
    assert.equal(img.src, '/assets/img/fallback-video.svg');
    img.fire('error');
    assert.equal(img.src, '/assets/img/fallback-video.svg');
  });

  it('applyFallback repairs a cached broken image immediately', () => {
    const img = fakeImg('https://x.test/missing.jpg');
    img.complete = true;
    img.naturalWidth = 0;
    Media.applyFallback(img, 'article');
    assert.equal(img.src, '/assets/img/fallback-article.svg');
  });

  it('hydrate arms every data-media-type image', () => {
    const a = fakeImg('https://x.test/a.jpg');
    const b = fakeImg('https://x.test/b.jpg');
    const root = { querySelectorAll: () => [a, b] };
    assert.equal(Media.hydrate(root), 2);
    assert.equal(a.attrs['data-fallback-wired'], '1');
    assert.equal(b.attrs['data-fallback-wired'], '1');
  });
});

// ---- 9. search engine (Phase 4) ----
describe('MinimsaahSearch', () => {
  it('buildTextFilter produces no outer parentheses (Supabase wraps .or())', () => {
    const articles = Search.buildTextFilter('articles', 'andre');
    assert.ok(articles.startsWith('title.ilike.'), 'starts with column filter: ' + articles);
    assert.ok(articles.endsWith('.ilike.%andre%'), 'ends with pattern: ' + articles);
    assert.equal(articles.match(/\(/g)?.length ?? 0, 0, 'no opening parens');
    assert.equal(articles.match(/\)/g)?.length ?? 0, 0, 'no closing parens');
    assert.ok(articles.includes('excerpt.ilike.%andre%'), 'includes excerpt: ' + articles);
    assert.ok(articles.includes('body.ilike.%andre%'), 'includes body: ' + articles);
  });

  it('buildTextFilter uses title + description for videos/documentaries/events', () => {
    const v = Search.buildTextFilter('videos', 'x');
    assert.ok(v.includes('title.ilike.%x%') && v.includes('description.ilike.%x%'), v);
    assert.ok(!v.includes('body.'), 'no body for videos: ' + v);
    const e = Search.buildTextFilter('events', 'x');
    assert.ok(e.includes('title.ilike.%x%') && e.includes('description.ilike.%x%'), e);
    assert.ok(!e.includes('body.'), 'no body for events: ' + e);
  });

  it('cleanSearchTerm escapes wildcard and code characters', () => {
    assert.equal(Search.cleanSearchTerm(' andre '), 'andre');
    assert.equal(Search.cleanSearchTerm('%andre%'), 'andre');
    assert.equal(Search.cleanSearchTerm('a_b'), 'ab');
    assert.equal(Search.cleanSearchTerm("x'\"<>()"), 'x');
    assert.equal(Search.cleanSearchTerm(''), '');
    assert.equal(Search.cleanSearchTerm(null), '');
  });

  it('toResult sets type, label and detail-page URL per table', () => {
    const a = Search.toResult({ title: 'T', slug: 's', id: '1' }, 'articles');
    assert.equal(a.type, 'article');
    assert.equal(a.label, 'Article');
    assert.equal(a.url, '/article.html?slug=s');
    const v = Search.toResult({ title: 'V', slug: 's', id: '2' }, 'videos');
    assert.equal(v.type, 'video');
    assert.equal(v.label, 'Video');
    assert.equal(v.url, '/video.html?slug=s');
    const d = Search.toResult({ title: 'D', slug: 's', id: '3' }, 'documentaries');
    assert.equal(d.type, 'documentary');
    assert.equal(d.label, 'Documentary');
    assert.equal(d.url, '/documentary.html?slug=s');
    const ev = Search.toResult({ title: 'E', slug: 's', id: '4' }, 'events');
    assert.equal(ev.type, 'event');
    assert.equal(ev.label, 'Event');
    assert.equal(ev.url, '/event.html?slug=s');
  });

  it('toResult preserves a stored cover image', () => {
    const withCover = Search.toResult({ title: 'T', slug: 's', id: '1', cover_image: 'https://example.com/c.jpg' }, 'articles');
    assert.equal(withCover.cover, 'https://example.com/c.jpg');
    const withThumb = Search.toResult({ title: 'V', slug: 's', id: '2', thumbnail: 'https://example.com/t.jpg' }, 'videos');
    assert.equal(withThumb.cover, 'https://example.com/t.jpg');
  });

  it('toResult derives a YouTube thumbnail when no cover is stored', () => {
    const yt = Search.toResult({ title: 'V', slug: 's', id: '1', video_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', embed_url: '' }, 'videos');
    assert.ok(yt.cover.includes('img.youtube.com/vi/jNQXAC9IVRw/hqdefault.jpg'), yt.cover);
  });

  it('toResult rejects the seed-data demo YouTube placeholder', () => {
    const demo = Search.toResult({ title: 'V', slug: 's', id: '1', video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', embed_url: 'https://www.youtube.com/embed/dQw4w9WgXcQ' }, 'videos');
    assert.equal(demo.cover, '', 'demo placeholder must not become a thumbnail: ' + demo.cover);
  });

  it('toResult returns empty cover for non-playable rows without stored image', () => {
    const art = Search.toResult({ title: 'A', slug: 's', id: '1' }, 'articles');
    assert.equal(art.cover, '');
    const evt = Search.toResult({ title: 'E', slug: 's', id: '2' }, 'events');
    assert.equal(evt.cover, '');
  });

  it('toResult always gives the card a usable image plus the real cover', () => {
    const art = Search.toResult({ title: 'A', slug: 's', id: '1' }, 'articles');
    assert.equal(art.cover, '', 'real cover stays empty');
    assert.equal(art.image, '/assets/img/fallback-article.svg', 'card image falls back');
    assert.equal(art.fallback, '/assets/img/fallback-article.svg');
    const vid = Search.toResult(
      { title: 'V', slug: 's', id: '2', video_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
      'videos'
    );
    assert.ok(vid.image.includes('img.youtube.com/vi/jNQXAC9IVRw/hqdefault.jpg'), vid.image);
    const demo = Search.toResult(
      { title: 'V', slug: 's', id: '3', video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      'videos'
    );
    assert.equal(demo.cover, '');
    assert.equal(demo.image, '/assets/img/fallback-video.svg');
  });

  it('filterByType maps table-name pills to singular result types', () => {
    const rows = [
      Search.toResult({ title: 'A', slug: 'a', id: '1' }, 'articles'),
      Search.toResult({ title: 'V', slug: 'v', id: '2' }, 'videos'),
      Search.toResult({ title: 'D', slug: 'd', id: '3' }, 'documentaries'),
      Search.toResult({ title: 'E', slug: 'e', id: '4' }, 'events'),
    ];
    assert.equal(Search.filterByType(rows, 'all').length, 4);
    assert.deepEqual(Search.filterByType(rows, 'videos').map((r) => r.type), ['video']);
    assert.deepEqual(Search.filterByType(rows, 'events').map((r) => r.type), ['event']);
    assert.equal(Search.filterByType(rows, 'documentaries')[0].title, 'D');
    assert.equal(Search.filterByType(rows, 'articles')[0].title, 'A');
  });

  it('extractYouTubeId parses watch, embed, shorts and youtu.be URLs', () => {
    const E = Search.extractYouTubeId;
    assert.equal(E('https://www.youtube.com/watch?v=abc123DEfgh'), 'abc123DEfgh');
    assert.equal(E('https://youtu.be/abc123DEfgh'), 'abc123DEfgh');
    assert.equal(E('https://www.youtube.com/embed/abc123DEfgh'), 'abc123DEfgh');
    assert.equal(E('https://www.youtube.com/shorts/abc123DEfgh'), 'abc123DEfgh');
    assert.equal(E('not a url'), null);
    assert.equal(E(''), null);
  });

  it('scoreResult: title match > body match > tag match', () => {
    const tOnly = Search.scoreResult({ title: 'Andre Ayew', excerpt: 'football', tags: ['sport'] }, 'andre');
    assert.equal(tOnly.score, 2);
    const bOnly = Search.scoreResult({ title: 'Football News', excerpt: 'Andre Ayew plays', tags: ['sport'] }, 'andre');
    assert.equal(bOnly.score, 1);
    const tagOnly = Search.scoreResult({ title: 'Football News', excerpt: 'sports', tags: ['andre'] }, 'andre');
    assert.equal(tagOnly.score, 0.5);
    const none = Search.scoreResult({ title: 'Football', excerpt: 'sports', tags: ['sport'] }, 'andre');
    assert.equal(none.score, 0);
  });

  it('fetchTable is exposed as a function', () => {
    assert.equal(typeof Search.fetchTable, 'function');
    assert.equal(typeof Search.searchAll, 'function');
    assert.equal(typeof Search.addRecentSearch, 'function');
    assert.equal(typeof Search.getRecentSearches, 'function');
  });

  it('recent searches persist in localStorage (max 8)', () => {
    const store = {};
    const stubs = browserStubs();
    stubs.stubLocalStorage.getItem = (k) => (k in store ? store[k] : null);
    stubs.stubLocalStorage.setItem = (k, v) => { store[k] = String(v); };
    stubs.stubLocalStorage.removeItem = (k) => { delete store[k]; };
    const S2 = loadBrowserScript('assets/js/search.js', stubs).MinimsaahSearch;
    for (let i = 0; i < 10; i++) S2.addRecentSearch('term' + i);
    const recents = S2.getRecentSearches();
    assert.ok(recents.length <= 8, 'recents capped at 8, got ' + recents.length);
    assert.equal(recents[0], 'term9', 'most recent first');
    S2.clearRecentSearches();
    assert.equal(S2.getRecentSearches().length, 0, 'cleared');
  });
});

// ---- 10. search page UI guards ----
describe('search.html UI', () => {
  const searchHtml = fs.readFileSync(path.join(ROOT, 'search.html'), 'utf8');

  it('state panels can be hidden (two-class .hidden beats Tailwind)', () => {
    assert.ok(searchHtml.includes('.loading-state.hidden,'), 'loading-state hidden rule');
    assert.ok(searchHtml.includes('.empty-state.hidden,'), 'empty-state hidden rule');
    assert.ok(searchHtml.includes('.error-state.hidden,'), 'error-state hidden rule');
    assert.ok(searchHtml.includes('.stats-badge.hidden'), 'stats-badge hidden rule');
  });

  it('type filter resets to pageSize, not zero results', () => {
    assert.ok(searchHtml.includes('showing = pageSize;'), 'filter sets showing = pageSize');
  });

  it('spinner only turned off by latest in-flight request', () => {
    assert.ok(searchHtml.includes('if (myRequest === requestId) setLoading(false);'), 'finally guards setLoading');
  });

  it('recent searches skip short terms when saving', () => {
    assert.ok(searchHtml.includes('if (clean.length >= 2) S.addRecentSearch(clean);'), 'length guard on save');
  });

  it('recent chips skip short terms when rendering', () => {
    assert.ok(searchHtml.includes('if (term.length < 2) return;'), 'length guard on render');
  });

  it('empty-state default copy never shows an empty quoted term', () => {
    assert.ok(!searchHtml.includes('<span id="empty-term"></span>'), 'no dead empty-term span');
    assert.ok(searchHtml.includes('Try different words, check spelling, or browse below.'), 'sensible default copy');
  });

  it('no header-search or type-chip leftovers in search.html', () => {
    assert.ok(!searchHtml.includes('header-search'), 'no header-search reference');
    assert.ok(!searchHtml.includes('type-chip'), 'no type-chip class reference');
  });
});

// ---- 7a. mobile search access ----
describe('mobile search access', () => {
  const pages = [
    'index.html', 'search.html', 'article.html', 'video.html', 'documentary.html',
    'event.html', 'articles.html', 'videos.html', 'documentaries.html',
  ];

  it('every public nav keeps the search trigger visible on mobile', () => {
    for (const rel of pages) {
      const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const m = html.match(/<button id="search-trigger"[^>]*class="([^"]*)"/);
      assert.ok(m, `${rel}: search trigger present`);
      const cls = m[1];
      assert.ok(/(^|\s)flex(\s|$)/.test(cls), `${rel}: trigger uses flex`);
      assert.ok(!/(^|\s)hidden(\s|$)/.test(cls), `${rel}: trigger is not hidden by default`);
      assert.ok(/(^|\s)w-12(\s|$)/.test(cls), `${rel}: 48px mobile touch target`);
    }
  });

  it('search.html has no mobile-only display override', () => {
    const html = fs.readFileSync(path.join(ROOT, 'search.html'), 'utf8');
    assert.ok(!html.includes('#search-trigger{display:flex !important;}'), 'override removed');
  });

  it('mobile nav spacer does not compete with the trigger', () => {
    for (const rel of pages) {
      const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!html.includes('pointer-events-none" aria-hidden="true"></div>\n</nav>'), `${rel}: no mobile spacer`);
    }
  });
});

// ---- 7b. inline article images ----
describe('article body renderer', () => {
  it('renders plain lines as escaped paragraphs', () => {
    const html = ArticleBody.render('Hello <script>alert(1)</script>\nSecond line');
    assert.ok(html.includes('<p>Hello &lt;script&gt;alert(1)&lt;/script&gt;</p>'));
    assert.ok(html.includes('<p>Second line</p>'));
    assert.ok(!html.includes('<script>'), 'no raw script tag');
  });

  it('keeps legacy whole-line tokens: caption doubles as alt text', () => {
    const html = ArticleBody.render('Before\n![Ghana <b>fans</b>](https://example.com/a.jpg)\nAfter');
    assert.ok(html.includes('<figure class="article-figure">'));
    assert.ok(html.includes('src="https://example.com/a.jpg"'));
    assert.ok(html.includes('alt="Ghana &lt;b&gt;fans&lt;/b&gt;"'));
    assert.ok(html.includes('article-figure-label">Fig. 01</span> Ghana &lt;b&gt;fans&lt;/b&gt;'));
    assert.ok(html.includes('width="1200" height="675"'), 'legacy fallback reserves a ratio');
    assert.ok(!html.includes('is-ratio-locked'), 'legacy tokens keep intrinsic sizing');
    assert.ok(html.indexOf('<p>Before</p>') < html.indexOf('<figure'));
    assert.ok(html.indexOf('<figure') < html.indexOf('<p>After</p>'));
  });

  it('separates alt text from an optional visible caption', () => {
    const html = ArticleBody.render('![Ghana fans](https://example.com/a.jpg "Fans at the stadium")');
    assert.ok(html.includes('alt="Ghana fans"'));
    assert.ok(html.includes('Fans at the stadium'));
    assert.ok(!html.includes('alt="Fans at the stadium"'), 'caption is not reused as alt');
  });

  it('suppresses the caption when the title is present but empty', () => {
    const html = ArticleBody.render('![Alt only](https://example.com/a.jpg "")');
    assert.ok(html.includes('alt="Alt only"'));
    assert.ok(!html.includes('<figcaption>'));
  });

  it('uses stored dimensions for exact layout reservation', () => {
    const html = ArticleBody.render('![Wide](https://example.com/a.jpg "Wide"){width=1600 height=900}');
    assert.ok(html.includes('width="1600" height="900"'));
    assert.ok(html.includes('loading="lazy"'));
    assert.ok(html.includes('decoding="async"'));
    assert.ok(html.includes('is-ratio-locked'), 'frame reserves the declared ratio');
    assert.ok(html.includes('aspect-ratio:1600 / 900'), 'ratio is locked inline');
  });

  it('classifies tall images as portrait and reserves their real ratio', () => {
    const html = ArticleBody.render('![Tall](https://example.com/a.jpg "Tall"){width=800 height=1200}');
    assert.ok(html.includes('article-figure--portrait'));
    assert.ok(html.includes('width="800" height="1200"'));
  });

  it('falls back safely when dimensions are missing or invalid', () => {
    const missing = ArticleBody.render('![A](https://example.com/a.jpg "A")');
    assert.ok(missing.includes('width="1200" height="675"'));
    const invalid = ArticleBody.render('![A](https://example.com/a.jpg "A"){width=999999 height=-2}');
    assert.ok(invalid.includes('width="1200" height="675"'));
    assert.ok(!invalid.includes('is-ratio-locked'), 'invalid dimensions do not lock a fake ratio');
  });

  it('numbers figures in document order', () => {
    const html = ArticleBody.render([
      '![One](https://example.com/1.jpg)',
      '![Two](https://example.com/2.jpg "Second")',
      '![Three](https://example.com/3.jpg)',
    ].join('\n'));
    assert.ok(html.includes('Fig. 01'));
    assert.ok(html.includes('Fig. 02'));
    assert.ok(html.includes('Fig. 03'));
    assert.ok(html.includes('data-article-gallery="1"'), 'adjacent figures form a gallery');
    assert.ok(html.includes('data-gallery-count="3"'), 'gallery knows its count');
  });

  it('groups adjacent figures (blank lines allowed) into a mosaic gallery', () => {
    const body = [
      '![First](https://e.com/1.jpg "First caption"){width=1200 height=800}',
      '',
      '![Second](https://e.com/2.jpg "Second caption"){width=800 height=1200}',
    ].join('\n');
    const html = ArticleBody.render(body);
    assert.ok(html.includes('class="article-gallery article-gallery--2"'));
    assert.ok(html.includes('data-article-gallery="1"'));
    assert.ok(html.includes('data-gallery-count="2"'));
    assert.equal((html.match(/class="article-figure article-gallery-item/g) || []).length, 2);
    assert.ok(html.includes('data-gallery-open="1"'), 'gallery link opens the lightbox');
    assert.ok(html.includes('data-gallery-index="0"'));
    assert.ok(html.includes('data-gallery-index="1"'));
    assert.ok(html.includes('aria-label="Open image 1 of 2: First"'));
    assert.ok(html.includes('aria-label="Open image 2 of 2: Second"'));
    assert.ok(html.includes('href="https://e.com/1.jpg"'));
    assert.ok(html.includes('article-gallery-zoom'));
    assert.ok(html.includes('Fig. 01') && html.includes('Fig. 02'));
    assert.ok(html.includes('First caption') && html.includes('Second caption'));
    assert.ok(html.includes('is-ratio-locked'), 'explicit dimensions still reserve ratios');
  });

  it('paragraphs split galleries and single figures stay legacy-shaped', () => {
    const body = [
      '![One](https://e.com/1.jpg)',
      '![Two](https://e.com/2.jpg)',
      '',
      'A paragraph breaks the run.',
      '',
      '![Three](https://e.com/3.jpg)',
    ].join('\n');
    const html = ArticleBody.render(body);
    assert.equal((html.match(/data-article-gallery=/g) || []).length, 1, 'only the adjacent pair is a gallery');
    assert.ok(html.includes('data-gallery-count="2"'));
    assert.ok(html.includes('class="article-figure"'), 'the lone trailing figure is a plain figure');
    assert.ok(!html.includes('data-gallery-open="1" data-gallery-index="2"'));
    assert.ok(html.indexOf('A paragraph breaks the run.') > html.indexOf('data-article-gallery'));
    assert.ok(html.indexOf('Fig. 03') > html.indexOf('A paragraph breaks the run.'));
  });

  it('numbers single figures and galleries together in document order', () => {
    const html = ArticleBody.render([
      '![Solo](https://e.com/solo.jpg)',
      '',
      'Break.',
      '',
      '![A](https://e.com/a.jpg)',
      '![B](https://e.com/b.jpg)',
    ].join('\n'));
    const labels = [...html.matchAll(/Fig\.\s*(\d+)/g)].map((m) => m[1]);
    assert.deepEqual(labels, ['01', '02', '03']);
  });

  it('escapes gallery text and keeps unsafe or malformed images from joining a gallery', () => {
    const xss = ArticleBody.render(
      '![A <b> & "quoted"](https://e.com/a.jpg "<script>alert(1)</script>")\n' +
      '![B](https://e.com/b.jpg "Safe")'
    );
    assert.ok(xss.includes('data-gallery-count="2"'));
    assert.ok(!xss.includes('<script>'), 'caption HTML is escaped');
    assert.ok(xss.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(xss.includes('alt="A &lt;b&gt; &amp; &quot;quoted&quot;"'));

    const broken = ArticleBody.render([
      '![One](https://e.com/1.jpg)',
      '![Bad](javascript:alert(1))',
      '![Two](https://e.com/2.jpg)',
    ].join('\n'));
    assert.ok(!broken.includes('data-article-gallery'), 'unsafe figure breaks the gallery run');
    assert.ok(broken.includes('Image unavailable'));
    assert.ok(!broken.includes('javascript:'));

    const malformed = ArticleBody.render([
      '![One](https://e.com/1.jpg)',
      '![Broken](https://e.com/missing.png',
      '![Two](https://e.com/2.jpg)',
    ].join('\n'));
    assert.ok(!malformed.includes('data-article-gallery'), 'malformed line breaks the gallery run');
    assert.ok(malformed.includes('Image unavailable'));
  });

  it('accepts root-relative images and empty captions', () => {
    const relative = ArticleBody.render('![Team](/assets/img/a.jpg)');
    assert.ok(relative.includes('src="/assets/img/a.jpg"'));
    const noCaption = ArticleBody.render('![](https://example.com/a.jpg)');
    assert.ok(noCaption.includes('alt=""'));
    assert.ok(!noCaption.includes('<figcaption>'));
  });

  it('accepts URLs with balanced parentheses', () => {
    const html = ArticleBody.render('![Crowd](https://upload.wikimedia.org/a_(1).jpg)');
    assert.ok(html.includes('src="https://upload.wikimedia.org/a_(1).jpg"'));
  });

  it('rejects URLs with whitespace', () => {
    assert.equal(ArticleBody.cleanUrl('https://example.com/a b.jpg'), '');
    const html = ArticleBody.render('![Crowd](https://example.com/a b.jpg)');
    assert.ok(html.includes('Image unavailable'), 'malformed token shows a neutral card');
    assert.ok(!html.includes('<img'), 'no image is attempted');
    assert.ok(!html.includes('a b.jpg'), 'raw URL is not printed');
  });

  it('renders a bare image URL line as a legacy figure', () => {
    const url = 'https://example.com/legacy-photo.png';
    const html = ArticleBody.render('Before\n' + url + '\nAfter');
    assert.ok(html.includes('<figure class="article-figure">'));
    assert.ok(html.includes('src="' + url + '"'));
    assert.ok(html.indexOf('<p>Before</p>') < html.indexOf('<figure'));
    assert.ok(html.indexOf('<figure') < html.indexOf('<p>After</p>'));
    assert.ok(!html.includes('<p>' + url + '</p>'), 'URL is not printed as text');
  });

  it('renders a parenthesised image URL line as a legacy figure', () => {
    const url = 'https://example.com/wrapped-photo.jpg';
    const html = ArticleBody.render('(' + url + ')');
    assert.ok(html.includes('<figure class="article-figure">'));
    assert.ok(html.includes('src="' + url + '"'));
    assert.ok(!html.includes('(' + url + ')'), 'wrapper is not printed');
  });

  it('listFigures includes legacy loose URL lines', () => {
    const figs = ArticleBody.listFigures('Intro\n(https://e.com/a.png)\n![Wrapped](https://e.com/b.jpg)');
    assert.equal(figs.length, 2);
    assert.equal(figs[0].loose, true);
    assert.equal(figs[0].src, 'https://e.com/a.png');
    assert.equal(figs[0].lineIndex, 1);
    assert.equal(figs[1].loose, undefined);
  });

  it('never prints a malformed image token or its URL', () => {
    const html = ArticleBody.render('![Broken](https://e.com/missing.png');
    assert.ok(html.includes('Image unavailable'));
    assert.ok(!html.includes('!['), 'no raw token');
    assert.ok(!html.includes('https://e.com/missing.png'), 'no raw URL');
  });

  it('rejects unsafe image URLs instead of rendering them', () => {
    for (const bad of [
      '![x](javascript:alert(1))',
      '![x](data:text/html;base64,AAAA)',
      '![x](//evil.example/a.jpg)',
    ]) {
      const html = ArticleBody.render(bad);
      assert.ok(!html.includes('<img'), `no img for ${bad}`);
      assert.ok(!html.includes('src='), `no src for ${bad}`);
    }
  });

  it('only treats a whole line as an image', () => {
    const html = ArticleBody.render('Text before ![x](https://example.com/a.jpg) after');
    assert.ok(!html.includes('<figure'));
    assert.ok(html.includes('!['), 'token stays as text');
  });

  it('parse returns ordered paragraph/image blocks and skips blank lines', () => {
    const blocks = ArticleBody.parse('One\n![Cap](https://e.com/a.jpg)\n\nTwo');
    assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'image', 'paragraph']);
    assert.equal(blocks[1].caption, 'Cap');
    assert.equal(blocks[1].lineIndex, 1);
  });

  it('analyze reports loose URLs, malformed tokens, links and prose URLs', () => {
    const analysis = ArticleBody.analyze([
      'Intro (https://e.com/inline.png) still prose',
      '(https://e.com/loose.png)',
      '[Photo](https://e.com/link.jpg)',
      '![Broken](https://e.com/broken.png',
      '![Good](https://e.com/good.jpg "Good"){width=800 height=600}',
    ].join('\n'));
    assert.deepEqual(
      analysis.problems.map((p) => p.kind),
      ['image-url-in-text', 'loose-image-url', 'markdown-image-link', 'malformed-figure']
    );
    assert.equal(analysis.figures.length, 2, 'loose and good lines are figures');
    assert.equal(analysis.figures[0].loose, true);
    assert.equal(analysis.figures[1].alt, 'Good');
  });

  it('updateFigure converts a loose URL line in place', () => {
    const body = 'Intro\n(https://e.com/legacy.png)\nOutro';
    const next = ArticleBody.updateFigure(body, 0, {
      alt: 'Legacy photo',
      caption: '',
      width: 623,
      height: 359,
      hasCaption: true,
    });
    assert.equal(next.split('\n')[0], 'Intro');
    assert.equal(next.split('\n')[2], 'Outro');
    assert.equal(
      next.split('\n')[1],
      '![Legacy photo](https://e.com/legacy.png ""){width=623 height=359}'
    );
  });

  it('serializes a figure token with alt, caption, dimensions and escapes', () => {
    const token = ArticleBody.serializeFigure({
      alt: 'A "quoted" [alt]',
      caption: 'Caption with "quotes"',
      url: 'https://example.com/a_(1).jpg',
      width: 800,
      height: 600,
      hasCaption: true,
    });
    const parsed = ArticleBody.parseFigureLine(token);
    assert.equal(parsed.alt, 'A "quoted" [alt]');
    assert.equal(parsed.caption, 'Caption with "quotes"');
    assert.equal(parsed.url, 'https://example.com/a_(1).jpg');
    assert.equal(parsed.width, 800);
    assert.equal(parsed.height, 600);
  });

  it('serializes a caption-free new figure without reusing alt as caption', () => {
    const token = ArticleBody.serializeFigure({
      alt: 'Alt only',
      caption: '',
      url: 'https://example.com/a.jpg',
      width: 800,
      height: 600,
      hasCaption: false,
    });
    const parsed = ArticleBody.parseFigureLine(token);
    assert.equal(parsed.alt, 'Alt only');
    assert.equal(parsed.caption, '');
    assert.equal(parsed.hasCaption, true, 'empty title is deliberate');
  });

  it('updateFigure patches one line and keeps the rest of the body intact', () => {
    const body = 'Intro\n![Old](https://e.com/a.jpg)\nOutro';
    const next = ArticleBody.updateFigure(body, 0, { alt: 'New alt', caption: 'New cap', width: 1000, height: 500, hasCaption: true });
    assert.equal(next.split('\n')[0], 'Intro');
    assert.equal(next.split('\n')[2], 'Outro');
    assert.ok(next.split('\n')[1].includes('![New alt]'));
    assert.ok(next.split('\n')[1].includes('"New cap"'));
    assert.ok(next.split('\n')[1].includes('{width=1000 height=500}'));
  });

  it('moveFigure moves a figure one content line at a time', () => {
    const body = 'Intro\n![One](https://e.com/1.jpg)\nMiddle\n![Two](https://e.com/2.jpg)\nOutro';
    const down = ArticleBody.moveFigure(body, 0, 1);
    assert.ok(down.indexOf('Middle') < down.indexOf('![One]'));
    const up = ArticleBody.moveFigure(body, 0, -1);
    assert.ok(up.indexOf('![One]') < up.indexOf('Intro'));
  });

  it('removeFigure deletes the line and collapses one blank gap', () => {
    const body = 'Intro\n\n![One](https://e.com/1.jpg)\n\nOutro';
    const next = ArticleBody.removeFigure(body, 0);
    assert.ok(!next.includes('![One]'));
    assert.ok(next.includes('Intro\n\nOutro'), 'one gap kept, no double blank');
  });

  it('hydrate marks a failed image broken without collapsing the frame', () => {
    const status = { hidden: true };
    const fig = {
      classes: [],
      classList: { add(c) { this.owner.classes.push(c); } },
      querySelector() { return status; },
    };
    fig.classList.owner = fig;
    let errorHandler = null;
    const img = {
      attrs: {},
      getAttribute(k) { return this.attrs[k] || null; },
      setAttribute(k, v) { this.attrs[k] = v; },
      closest(sel) { return sel === '.article-figure' ? fig : null; },
      addEventListener(ev, cb) { if (ev === 'error') errorHandler = cb; },
      complete: true,
      naturalWidth: 0,
    };
    const scope = { querySelectorAll() { return [img]; } };
    assert.equal(ArticleBody.hydrate(scope), 1);
    assert.ok(fig.classes.includes('is-broken'));
    assert.equal(status.hidden, false);
    assert.equal(ArticleBody.hydrate(scope), 0, 'wiring is idempotent');
    assert.equal(typeof errorHandler, 'function');
  });

  it('renders an empty state for an empty body', () => {
    assert.ok(ArticleBody.render('').includes('No content.'));
  });

  it('article page loads the shared renderer, styles and reader layer', () => {
    const t = fs.readFileSync(path.join(ROOT, 'article.html'), 'utf8');
    assert.ok(t.includes('/assets/js/article-body.js'), 'renderer script');
    assert.ok(t.includes('/assets/css/article-body.css'), 'figure styles');
    assert.ok(t.includes('MinimsaahArticleBody'), 'renderer used');
    assert.ok(t.includes('MinimsaahArticleBody.hydrate'), 'body figures use the inline fallback');
    assert.ok(t.includes('article-body--editorial'), 'editorial figure bleed');
    assert.ok(t.includes('/assets/css/article-reader.css'), 'reader styles loaded');
    assert.ok(t.includes('/assets/js/article-reader.js'), 'reader script loaded');
    assert.ok(t.includes('MinimsaahArticleReader'), 'reader initialized');
    assert.ok(t.includes('<meta name="referrer" content="no-referrer">'), 'image hosts get no reader referrer');
    assert.ok(
      t.indexOf('MinimsaahArticleBody.hydrate(body)') < t.indexOf('initReader(body);'),
      'reader initializes after the body is rendered and hydrated'
    );
    for (const rel of ['index.html', 'articles.html', 'video.html', 'documentary.html', 'event.html', 'search.html']) {
      const other = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!other.includes('article-reader'), `${rel} must not load article-only reader assets`);
    }
  });

  it('figure styles reserve ratios, center portraits, style galleries and drop decoration', () => {
    const css = fs.readFileSync(path.join(ROOT, 'assets/css/article-body.css'), 'utf8');
    assert.ok(css.includes('article-figure--portrait'), 'portrait treatment');
    assert.ok(css.includes('is-ratio-locked'), 'declared ratio reservation');
    assert.ok(css.includes('is-broken'), 'neutral broken state');
    assert.ok(css.includes('article-gallery-grid'), 'gallery grid styles');
    assert.ok(css.includes('data-gallery-count="4"'), '4-image mosaic layout');
    assert.ok(css.includes('article-gallery--many'), '5+ image mosaic layout');
    assert.ok(css.includes('article-gallery-zoom'), 'zoom affordance');
    assert.ok(css.includes('prefers-reduced-motion'), 'gallery motion respects reduced motion');
    assert.ok(!css.includes('scale(1.02)'), 'no hover zoom');
    assert.ok(!css.includes("figcaption::before"), 'no decorative side stripe');
  });

  it('admin article form offers upload, insertion and preview', () => {
    const t = fs.readFileSync(path.join(ROOT, 'admin/article-form.html'), 'utf8');
    assert.ok(t.includes('id="inline-file"'), 'upload input');
    assert.ok(t.includes('id="inline-insert"'), 'insert button');
    assert.ok(t.includes('id="body-preview"'), 'body preview');
    assert.ok(t.includes('/assets/js/article-body.js'), 'preview renderer');
  });
});


// ---- 7c. article reader layer: progress bar + <dialog> gallery lightbox ----
function makeReaderDom() {
  const doc = { activeElement: null };

  function matches(el, sel) {
    sel = String(sel || '').trim();
    if (!sel) return false;
    if (sel.includes(':not(')) {
      if (sel.startsWith('[tabindex]')) {
        return el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1';
      }
      return false;
    }
    if (sel === 'button') return el.tagName === 'BUTTON';
    if (sel === '[href]') return el.hasAttribute('href');
    if (sel === 'input' || sel === 'select' || sel === 'textarea') {
      return el.tagName === sel.toUpperCase();
    }
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    if (sel.startsWith('[') && sel.endsWith(']')) {
      const inner = sel.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) return el.hasAttribute(inner);
      const k = inner.slice(0, eq);
      const v = inner.slice(eq + 1).replace(/^"|"$/g, '');
      return el.getAttribute(k) === v;
    }
    if (/^[a-z][a-z0-9-]*$/i.test(sel)) return el.tagName === sel.toUpperCase();
    return false;
  }
  function matchesAny(el, selector) {
    return String(selector).split(',').some((s) => matches(el, s));
  }
  function makeText(text) {
    return {
      nodeType: 3,
      _text: String(text),
      parentNode: null,
      get textContent() { return this._text; },
    };
  }
  function make(tag) {
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      _attrs: {},
      _className: '',
      style: {},
      hidden: false,
      disabled: false,
      open: false,
      inert: false,
      tabIndex: 0,
      children: [],
      parentNode: null,
      _listeners: {},
      focusCalls: 0,
      focus() { this.focusCalls++; doc.activeElement = this; },
      click() { this.dispatch('click', { target: this, button: 0 }); },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      setAttribute(k, v) {
        v = String(v);
        this._attrs[k] = v;
        if (k === 'id') this.id = v;
        if (k === 'class') this._className = v;
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k === 'class') return this._className || null;
        return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
      },
      hasAttribute(k) {
        if (k === 'id') return !!this.id;
        if (k === 'class') return !!this._className;
        return Object.prototype.hasOwnProperty.call(this._attrs, k);
      },
      removeAttribute(k) {
        delete this._attrs[k];
        if (k === 'id') this.id = '';
        if (k === 'class') this._className = '';
      },
      addEventListener(type, fn) {
        (this._listeners[type] = this._listeners[type] || []).push(fn);
      },
      dispatch(type, ev) {
        ev = ev || {};
        ev.type = type;
        ev.target = ev.target || this;
        ev.preventDefault = ev.preventDefault || function () { this.defaultPrevented = true; };
        ev.stopPropagation = ev.stopPropagation || function () { this.stopped = true; };
        for (const fn of (this._listeners[type] || []).slice()) fn(ev);
        return ev;
      },
      descendants(out) {
        out = out || [];
        for (const c of this.children) {
          if (c.nodeType === 1) {
            out.push(c);
            if (c.descendants) c.descendants(out);
          }
        }
        return out;
      },
      querySelectorAll(sel) {
        return this.descendants().filter((n) => matchesAny(n, sel));
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      closest(sel) {
        let n = this;
        while (n && n.nodeType === 1) {
          if (matchesAny(n, sel)) return n;
          n = n.parentNode;
        }
        return null;
      },
      contains(node) {
        let n = node;
        while (n) {
          if (n === this) return true;
          n = n.parentNode;
        }
        return false;
      },
      getBoundingClientRect() { return { top: 0, height: 1000, width: 800 }; },
      showModal() { this.open = true; },
      close() {
        if (!this.open) return;
        this.open = false;
        this.dispatch('close', { target: this });
      },
    };
    Object.defineProperty(el, 'className', {
      get() { return this._className; },
      set(v) { this._className = String(v || ''); },
    });
    Object.defineProperty(el, 'classList', {
      value: {
        _list() { return new Set(String(el._className || '').split(/\s+/).filter(Boolean)); },
        add(c) { const s = this._list(); s.add(c); el._className = [...s].join(' '); },
        remove(c) { const s = this._list(); s.delete(c); el._className = [...s].join(' '); },
        contains(c) { return this._list().has(c); },
        toggle(c, force) {
          const s = this._list();
          const on = force === undefined ? !s.has(c) : !!force;
          if (on) s.add(c); else s.delete(c);
          el._className = [...s].join(' ');
          return on;
        },
      },
    });
    Object.defineProperty(el, 'textContent', {
      get() {
        let out = this._text || '';
        for (const c of this.children) out += c.textContent || '';
        return out;
      },
      set(v) {
        this._text = String(v == null ? '' : v);
        this.children.length = 0;
      },
    });
    return el;
  }

  doc.body = make('body');
  doc.documentElement = make('html');
  doc.body.parentNode = doc.documentElement;
  doc.createElement = (tag) => make(tag);
  doc.createElementNS = (ns, tag) => make(tag);
  doc.getElementById = (id) => {
    const all = [doc.body].concat(doc.body.descendants());
    return all.find((n) => n.id === id) || null;
  };
  return { doc, make, makeText };
}

function loadArticleReader() {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/article-reader.js'), 'utf8');
  return new Function('window', src);
}

describe('article reader layer', () => {
  it('progress bar appears only with content and tracks article position', () => {
    const env = makeReaderDom();
    const win = { document: env.doc, innerHeight: 800, scrollY: 0, requestAnimationFrame: (cb) => cb(), addEventListener() {} };
    win.HTMLDialogElement = function () {};
    win.HTMLDialogElement.prototype.showModal = function () {};
    loadArticleReader()(win);
    const R = win.MinimsaahArticleReader;

    const emptyRoot = env.make('div');
    R.init(emptyRoot);
    assert.equal(env.doc.getElementById('mm-reading-progress'), null, 'no bar for empty content');

    env.doc = makeReaderDom().doc;
    const env2 = makeReaderDom();
    win.document = env2.doc;
    const root = env2.make('div');
    root.textContent = 'Story content';
    env2.doc.body.appendChild(root);
    const res = R.init(root);
    assert.equal(res.progress, true);
    const bar = env2.doc.getElementById('mm-reading-progress');
    assert.ok(bar, 'progress bar created');
    assert.equal(bar.getAttribute('role'), 'progressbar');
    assert.equal(bar.getAttribute('aria-valuemin'), '0');
    assert.equal(bar.getAttribute('aria-valuemax'), '100');
    assert.ok(Number(bar.getAttribute('aria-valuenow')) >= 0);
    const fill = bar.querySelector('.mm-reading-progress-bar');
    assert.ok(fill && /%$/.test(fill.style.width), 'fill width set');
    assert.equal(R.init(root).reused, true, 'idempotent per root');
    assert.equal(env2.doc.body.querySelectorAll('#mm-reading-progress').length, 1, 'single bar');
  });

  it('opens gallery in a native dialog with caption, counter and focus management', () => {
    const env = makeReaderDom();
    const { doc, make, makeText } = env;
    const win = {
      document: doc,
      innerHeight: 800,
      scrollY: 0,
      requestAnimationFrame: (cb) => cb(),
      addEventListener() {},
    };
    win.HTMLDialogElement = function () {};
    win.HTMLDialogElement.prototype.showModal = function () {};
    loadArticleReader()(win);
    const R = win.MinimsaahArticleReader;

    const root = make('div');
    const gallery = make('div');
    gallery.setAttribute('data-article-gallery', '1');
    gallery.setAttribute('data-gallery-count', '2');
    const links = [];
    const caps = ['First caption', 'Second caption'];
    const srcs = ['https://e.com/1.jpg', 'https://e.com/2.jpg'];
    for (let i = 0; i < 2; i++) {
      const item = make('figure');
      item.className = 'article-figure article-gallery-item';
      const link = make('a');
      link.setAttribute('href', srcs[i]);
      link.setAttribute('data-gallery-open', '1');
      link.setAttribute('data-gallery-index', String(i));
      const img = make('img');
      img.setAttribute('src', srcs[i]);
      img.setAttribute('alt', 'Alt ' + (i + 1));
      img.complete = true;
      img.naturalWidth = 100;
      link.appendChild(img);
      const cap = make('figcaption');
      const label = make('span');
      label.className = 'article-figure-label';
      label.textContent = 'Fig. 0' + (i + 1);
      cap.appendChild(label);
      cap.appendChild(makeText(' ' + caps[i]));
      item.appendChild(link);
      item.appendChild(cap);
      gallery.appendChild(item);
      links.push(link);
    }
    root.appendChild(gallery);
    doc.body.appendChild(root);

    const init = R.init(root);
    assert.equal(init.galleries, 1);
    for (const l of links) assert.equal(l.getAttribute('aria-haspopup'), 'dialog');

    doc.activeElement = links[0];
    const ev = root.dispatch('click', { target: links[0], button: 0 });
    assert.equal(ev.defaultPrevented, true, 'gallery click hijacked');
    const dialog = doc.getElementById('mm-lightbox');
    assert.ok(dialog, 'lightbox dialog created');
    assert.equal(dialog.open, true, 'showModal opened');
    assert.ok(doc.documentElement.classList.contains('mm-lightbox-open'));
    assert.equal(root.inert, true, 'background inert');
    assert.equal(dialog.querySelector('#mm-lightbox-img').getAttribute('src') || dialog.querySelector('#mm-lightbox-img').src, srcs[0]);
    assert.equal(dialog.querySelector('#mm-lightbox-img').alt, 'Alt 1');
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '1 / 2');
    assert.equal(dialog.querySelector('#mm-lightbox-caption').textContent, 'First caption');
    assert.equal(doc.activeElement, dialog.querySelector('[data-lightbox-close]'), 'focus moves into dialog');

    // Keyboard navigation + Tab wrap.
    dialog.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '2 / 2');
    assert.equal(dialog.querySelector('#mm-lightbox-img').alt, 'Alt 2');
    dialog.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '1 / 2');

    const zoom = dialog.querySelector('[data-lightbox-zoom]');
    const closeBtn = dialog.querySelector('[data-lightbox-close]');
    const nextBtn = dialog.querySelector('[data-lightbox-next]');
    doc.activeElement = nextBtn;
    const tabEv = dialog.dispatch('keydown', { key: 'Tab' });
    assert.equal(tabEv.defaultPrevented, true, 'Tab wraps at last control');
    assert.equal(doc.activeElement, zoom, 'focus wrapped to first control');
    const shiftTabEv = dialog.dispatch('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(shiftTabEv.defaultPrevented, true, 'Shift+Tab wraps at first control');
    assert.equal(doc.activeElement, nextBtn);

    // Zoom via button, image click and wheel.
    zoom.click();
    assert.ok(dialog.classList.contains('is-zoomed'));
    assert.equal(zoom.getAttribute('aria-pressed'), 'true');
    assert.equal(zoom.getAttribute('aria-label'), 'Zoom out');
    zoom.click();
    assert.ok(!dialog.classList.contains('is-zoomed'));
    const stage = dialog.querySelector('.mm-lightbox-stage');
    const wheelIn = stage.dispatch('wheel', { deltaY: -120 });
    assert.equal(wheelIn.defaultPrevented, true);
    assert.ok(dialog.classList.contains('is-zoomed'));
    stage.dispatch('wheel', { deltaY: 120 });
    assert.ok(!dialog.classList.contains('is-zoomed'), 'wheel out resets zoom');

    // Touch swipe moves between images.
    dialog.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
    dialog.dispatch('touchend', { changedTouches: [{ clientX: 100, clientY: 202 }] });
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '2 / 2');
    dialog.dispatch('touchstart', { touches: [{ clientX: 100, clientY: 200 }] });
    dialog.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 201 }] });
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '1 / 2');
    // Short or vertical swipes do nothing.
    dialog.dispatch('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
    dialog.dispatch('touchend', { changedTouches: [{ clientX: 120, clientY: 101 }] });
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '1 / 2');

    // Escape closes, clears zoom/background and restores focus to the trigger.
    dialog.dispatch('keydown', { key: 'Escape' });
    assert.equal(dialog.open, false);
    assert.ok(!doc.documentElement.classList.contains('mm-lightbox-open'));
    assert.equal(root.inert, false);
    assert.equal(doc.activeElement, links[0], 'focus restored to trigger');

    // Backdrop click closes too.
    root.dispatch('click', { target: links[1], button: 0 });
    assert.equal(dialog.open, true);
    assert.equal(dialog.querySelector('#mm-lightbox-counter').textContent, '2 / 2', 'opens at clicked image');
    dialog.dispatch('click', { target: dialog });
    assert.equal(dialog.open, false);

    // Native cancel event closes via the same path.
    root.dispatch('click', { target: links[0], button: 0 });
    assert.equal(dialog.open, true);
    dialog.dispatch('cancel', {});
    assert.equal(dialog.open, false);
    assert.equal(doc.activeElement, links[0]);
    assert.ok(closeBtn && nextBtn, 'controls exist');
  });

  it('falls back to plain links when native dialog is unsupported', () => {
    const env = makeReaderDom();
    const win = { document: env.doc, innerHeight: 800, scrollY: 0, requestAnimationFrame: (cb) => cb(), addEventListener() {} };
    loadArticleReader()(win);
    const R = win.MinimsaahArticleReader;
    assert.equal(R._isDialogSupported(), false);
    const root = env.make('div');
    const gallery = env.make('div');
    gallery.setAttribute('data-article-gallery', '1');
    const link = env.make('a');
    link.setAttribute('data-gallery-open', '1');
    link.setAttribute('href', 'https://e.com/1.jpg');
    gallery.appendChild(link);
    root.appendChild(gallery);
    env.doc.body.appendChild(root);
    const res = R.init(root);
    assert.equal(res.galleries, 0);
    const ev = root.dispatch('click', { target: link, button: 0 });
    assert.notEqual(ev.defaultPrevented, true, 'plain link keeps working');
    assert.equal(env.doc.getElementById('mm-lightbox'), null, 'no dialog created');
  });

  it('reader assets carry accessible dialog, keyboard, swipe, zoom and reduced-motion rules', () => {
    const js = fs.readFileSync(path.join(ROOT, 'assets/js/article-reader.js'), 'utf8');
    assert.ok(js.includes("setAttribute('role', 'progressbar')"));
    assert.ok(js.includes("setAttribute('aria-valuenow'"));
    assert.ok(js.includes("createElement('dialog')"));
    assert.ok(js.includes('showModal()'));
    assert.ok(js.includes('mm-lightbox-open'));
    assert.ok(js.includes("key === 'Escape'") && js.includes("key === 'ArrowLeft'") && js.includes("key === 'ArrowRight'"));
    assert.ok(js.includes("key === 'Tab'"));
    assert.ok(js.includes("addEventListener('touchstart'") && js.includes("addEventListener('touchend'"));
    assert.ok(js.includes("addEventListener('wheel'"));
    assert.ok(js.includes("classList.toggle('is-zoomed'"));
    assert.ok(js.includes('aria-pressed'));
    assert.ok(js.includes('naturalWidth === 0'), 'broken image falls back to the plain link');
    assert.ok(js.includes('restoreFocus'));
    assert.ok(js.includes('inert = true'));
    const css = fs.readFileSync(path.join(ROOT, 'assets/css/article-reader.css'), 'utf8');
    assert.ok(css.includes('.mm-reading-progress'));
    assert.ok(css.includes('position: fixed'));
    assert.ok(css.includes('dialog.mm-lightbox'));
    assert.ok(css.includes('::backdrop'));
    assert.ok(css.includes('is-zoomed'));
    assert.ok(css.includes('safe-area-inset'));
    assert.ok(css.includes('prefers-reduced-motion'));
  });
});

// ---- 8a. media.js loading + admin publish guards ----
describe('media wiring and admin guards', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('every public page that renders covers loads media.js', () => {
    const pages = [
      'index.html', 'search.html', 'article.html', 'video.html', 'documentary.html',
      'event.html', 'articles.html', 'videos.html', 'documentaries.html',
      'admin/article-form.html', 'admin/video-form.html',
      'admin/documentary-form.html', 'admin/event-form.html',
    ];
    for (const rel of pages) {
      assert.ok(read(rel).includes('/assets/js/media.js'), `${rel} must load media.js`);
    }
  });

  it('media.js loads before the scripts that delegate to it', () => {
    for (const rel of ['index.html', 'video.html', 'documentary.html', 'admin/video-form.html', 'admin/documentary-form.html']) {
      const t = read(rel);
      assert.ok(t.indexOf('/assets/js/media.js') < t.indexOf('/assets/js/embeds.js'), `${rel}: media before embeds`);
    }
    for (const rel of ['search.html', 'article.html', 'video.html', 'documentary.html', 'event.html', 'articles.html', 'videos.html', 'documentaries.html']) {
      const t = read(rel);
      assert.ok(t.indexOf('/assets/js/media.js') < t.indexOf('/assets/js/lib.js'), `${rel}: media before lib`);
    }
  });

  it('admin forms block bad covers and make empty covers deliberate', () => {
    for (const rel of ['admin/article-form.html', 'admin/event-form.html']) {
      const t = read(rel);
      assert.ok(t.includes('coverIssue('), `${rel}: bad-cover guard`);
      assert.ok(t.includes('window.confirm('), `${rel}: fallback confirm`);
    }
    for (const rel of ['admin/video-form.html', 'admin/documentary-form.html']) {
      const t = read(rel);
      assert.ok(t.includes('coverIssue('), `${rel}: mismatched-cover guard`);
      assert.ok(t.includes('hasDemoVideo('), `${rel}: demo-video guard`);
      assert.ok(t.includes('window.confirm('), `${rel}: fallback confirm`);
    }
  });

  it('media audit covers every table and uses the site resolver', async () => {
    const audit = await import('../scripts/audit-media.mjs');
    assert.deepEqual(
      audit.TABLES.map((t) => t.type),
      ['article', 'video', 'documentary', 'event']
    );
    const M = audit.loadMedia();
    assert.equal(typeof M.coverFor, 'function');
    assert.equal(M.coverFor({}, 'video'), '/assets/img/fallback-video.svg');
    assert.equal(
      M.coverIssue({ thumbnail: 'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }),
      'demo-thumbnail'
    );
  });

  it('media audit reads article bodies and flags figure metadata', async () => {
    const audit = await import('../scripts/audit-media.mjs');
    const AB = audit.loadArticleBody();
    assert.equal(AB.FIGURE_LIMIT, 30, 'shared figure cap');
    const good = audit.auditInlineFigures(
      AB,
      '![Alt](https://e.com/a.jpg "Cap"){width=800 height=600}'
    );
    assert.equal(good.figures.length, 1);
    assert.deepEqual(good.issues, []);

    const missingAlt = audit.auditInlineFigures(
      AB,
      '![](https://e.com/a.jpg "Cap"){width=800 height=600}'
    );
    assert.equal(missingAlt.issues[0].reason, 'missing-inline-alt');

    const missingSize = audit.auditInlineFigures(AB, '![Alt](https://e.com/a.jpg "Cap")');
    assert.equal(missingSize.issues[0].reason, 'missing-inline-size');

    const unsafe = audit.auditInlineFigures(AB, '![Alt](javascript:alert(1))');
    assert.equal(unsafe.issues[0].reason, 'unsafe-inline-url');

    const tooMany = audit.auditInlineFigures(
      AB,
      Array.from({ length: 31 }, (_, i) => `![A${i}](https://e.com/${i}.jpg "C"){width=10 height=10}`).join('\n')
    );
    assert.equal(tooMany.issues[0].reason, 'too-many-inline-figures');

    const loose = audit.auditInlineFigures(AB, '(https://e.com/legacy.png)');
    assert.equal(loose.figures.length, 1, 'loose URL still counts as a figure');
    assert.equal(loose.figures[0].loose, true);
    assert.equal(loose.issues[0].reason, 'loose-inline-url');

    const malformed = audit.auditInlineFigures(AB, '![Broken](https://e.com/missing.png');
    assert.equal(malformed.figures.length, 0);
    assert.equal(malformed.issues[0].reason, 'malformed-inline-figure');

    const prose = audit.auditInlineFigures(AB, 'Photo: https://e.com/inline.png is in this line');
    assert.equal(prose.issues[0].reason, 'inline-url-in-text');
  });

  it('admin article form manages alt, captions, dimensions and figure order', () => {
    const t = fs.readFileSync(path.join(ROOT, 'admin/article-form.html'), 'utf8');
    for (const id of ['inline-alt', 'inline-caption', 'inline-url', 'inline-dims', 'inline-figures', 'inline-cancel']) {
      assert.ok(t.includes(`id="${id}"`), `missing #${id}`);
    }
    assert.ok(t.includes('serializeFigure'), 'writes the extended figure token');
    assert.ok(t.includes('currentAnalysis'), 'reads figures back through the shared analyzer');
    assert.ok(t.includes('moveFigure'), 'reorders figures');
    assert.ok(t.includes('removeFigure'), 'removes figures');
    assert.ok(t.includes('bodyFigures'), 'validates figures before save');
    assert.ok(t.includes("cStatus.value==='PUBLISHED'"), 'publish-only figure guards');
  });

  it('admin article form ships live preview, validation, picker and paste guard', () => {
    const t = fs.readFileSync(path.join(ROOT, 'admin/article-form.html'), 'utf8');
    for (const id of [
      'preview-panel', 'body-preview', 'checklist', 'check-items', 'preview-close',
      'add-image', 'inline-editor', 'media-modal', 'media-grid', 'pick-image',
    ]) {
      assert.ok(t.includes(`id="${id}"`), `missing #${id}`);
    }
    assert.ok(t.includes('analyze('), 'shared body analysis');
    assert.ok(t.includes('loose-image-url'), 'warns about loose URLs');
    assert.ok(t.includes('malformed-figure'), 'warns about broken tokens');
    assert.ok(t.includes("addEventListener('paste'"), 'intercepts pasted image URLs');
    assert.ok(t.includes('ensureFigureHealth'), 'checks images before publishing');
    assert.ok(t.includes('startFigureEdit'), 'fixes figures from the checklist');
    assert.ok(t.includes('openMediaPicker'), 'in-form media picker');
    assert.ok(t.includes('supaList'), 'picker reads the media table');
    assert.ok(t.includes("searchFields:['original_name','filename','alt','caption']"), 'picker search fields');
    assert.ok(t.includes('limit:48'), 'picker pages 48 at a time');
    assert.ok(t.includes('Adjacent figures form a gallery'), 'gallery copy');
  });

  it('admin media picker supports debounced search, paging, upload and focus trap', () => {
    const t = fs.readFileSync(path.join(ROOT, 'admin/article-form.html'), 'utf8');
    for (const id of [
      'media-search', 'media-prev', 'media-next', 'media-page-info', 'media-status',
      'media-upload', 'media-upload-btn', 'media-close',
    ]) {
      assert.ok(t.includes(`id="${id}"`), `missing #${id}`);
    }
    assert.ok(t.includes('},250);'), 'debounced search');
    assert.ok(t.includes('mediaQuery=String(mediaSearch.value'), 'sanitized query');
    assert.ok(t.includes('var seq=++mediaReqSeq'), 'stale response guard');
    assert.ok(t.includes('mediaLastFocus'), 'focus restore');
    assert.ok(t.includes('mediaModal.contains(active)'), 'focus trap');
    assert.ok(t.includes("if(e.key==='Escape')"), 'Escape closes the picker');
    assert.ok(t.includes('Admin.supaUpload(f,null,{imagesOnly:true})'), 'upload inside the picker');
    assert.ok(t.includes('mediaLoadMedia') || t.includes('function loadMedia'), 'paged load');
    assert.ok(t.includes('mediaUploading'), 'picker upload busy state');
  });

  it('admin article form guards dirty work, double-submits and metadata length', () => {
    const t = fs.readFileSync(path.join(ROOT, 'admin/article-form.html'), 'utf8');
    assert.ok(t.includes("window.addEventListener('beforeunload'"), 'unsaved-changes guard');
    assert.ok(t.includes('e.preventDefault()') && t.includes("e.returnValue=''"), 'browser prompt');
    assert.ok(t.includes('dirty=false'), 'cleared after successful save');
    assert.ok(t.includes('function markDirty()'), 'shared dirty helper');
    for (const flag of ['mediaUploading', 'inlineUploading', 'inlineInserting', 'coverUploading']) {
      assert.ok(t.includes(`var ${flag}=false`), `busy flag ${flag}`);
    }
    assert.ok(t.includes('id="inline-alt" maxlength="300"'), 'alt length cap');
    assert.ok(t.includes('id="inline-caption" maxlength="300"'), 'caption length cap');
    assert.ok(t.includes('alt.length>300') && t.includes('caption.length>300'), 'JS enforces caps');
    assert.ok(t.includes("max:100000"), 'body character cap');
    assert.ok(t.includes('FIGURE_LIMIT'), 'figure count cap');
  });

  it('admin upload measures images, caps delivery size and stores dimensions', () => {
    const js = fs.readFileSync(path.join(ROOT, 'admin/js/admin.js'), 'utf8');
    assert.ok(js.includes('async function optimizeImage'), 'optimizer exists');
    assert.ok(js.includes('IMAGE_MAX_EDGE = 2000'), 'longest edge capped');
    assert.ok(js.includes('IMAGE_MAX_PIXELS'), 'decode bomb guard');
    assert.ok(js.includes('width: width, height: height'), 'media rows store dimensions');
    assert.ok(js.includes('optimizeImage: optimizeImage'), 'optimizer exposed for admin pages');
    assert.ok(js.includes('IMAGE_MAX_BYTES = 8 * 1024 * 1024'), 'hard 8 MB cap unchanged');
  });
});

// ---- 8. shared page library (Phase 4) ----
describe('MinimsaahLib', () => {
  it('esc matches the per-page original', () => {
    assert.equal(Lib.esc('<b>"x"&</b>'), '&lt;b&gt;&quot;x&quot;&amp;&lt;/b&gt;');
    assert.equal(Lib.esc(null), '');
    assert.equal(Lib.esc(undefined), '');
  });

  it('normRow maps snake_case to camelCase, keeps both', () => {
    const r = Lib.normRow({ first_name: 'A', title: 'T' });
    assert.equal(r.firstName, 'A');
    assert.equal(r.first_name, 'A');
    assert.equal(r.title, 'T');
    assert.equal(Lib.normRow(null), null);
    assert.deepEqual(Lib.normRow([1]), [1]);
  });

  it('fmtDate formats en-GB or returns input', () => {
    assert.equal(Lib.fmtDate('2026-01-05'), '5 Jan 2026');
  });

  it('show toggles hidden', () => {
    let v = null;
    Lib.show({ classList: { toggle: (c, off) => { v = off; } } }, false);
    assert.equal(v, true);
  });

  it('safeSlug encodes slug-or-id, empty on bad', () => {
    assert.equal(Lib.safeSlug({ slug: 'a-b' }), 'a-b');
    assert.equal(Lib.safeSlug({ id: 'x' }), 'x');
    assert.equal(Lib.safeSlug({}), '');
  });

  it('durLabel formats m:ss, empty when unknown', () => {
    assert.equal(Lib.durLabel(312), '5:12');
    assert.equal(Lib.durLabel({ duration: 486 }), '8:06');
    assert.equal(Lib.durLabel(null), '');
    assert.equal(Lib.durLabel(0), '');
  });

  it('cleanQuery matches the page filter cleaner', () => {
    assert.equal(Lib.cleanQuery('  Hello%_World  '), 'hello%_world'.replace(/[%_]/g, ''));
    assert.equal(Lib.cleanQuery('y'.repeat(500)).length, 100);
  });

  it('sortFeaturedFirst puts featured first, dateless last', () => {
    const rows = [
      { t: 'plain-new', publishedAt: '2026-09-19' },
      { t: 'feat-old', featured: true, publishedAt: '2020-01-01' },
      { t: 'nodate' },
    ];
    assert.deepEqual(Lib.sortFeaturedFirst(rows).map((x) => x.t), ['feat-old', 'plain-new', 'nodate']);
  });

  it('fetchPublished strict throws on failure, [] when empty', async () => {
    const stubs = browserStubs();
    stubs.stubWindow.SupabaseDB = {
      isEnabled: () => true,
      client: () => ({ from: () => { throw new Error('down'); } }),
    };
    const L2 = loadBrowserScript('assets/js/lib.js', stubs).MinimsaahLib;
    await assert.rejects(L2.fetchPublished('articles', 'published_at', 100, { strict: true }), /not found/);
    const calm = await L2.fetchPublished('articles', 'published_at', 100);
    assert.deepEqual(calm, []);
  });

  it('fetchPublished pages with offset via range (stable server order)', async () => {
    const seen = [];
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: String(i), slug: `s-${i}` }));
    const stubs = browserStubs();
    stubs.stubWindow.SupabaseDB = {
      isEnabled: () => true,
      client: () => ({
        from: (table) => ({
          select: () => ({
            eq: () => ({
              order: (field, opts) => {
                seen.push({ table, field, asc: opts.ascending });
                return {
                  limit: async (n) => ({ error: null, data: rows.slice(0, n) }),
                  range: async (a, b) => ({ error: null, data: rows.slice(a, b + 1) }),
                };
              },
            }),
          }),
        }),
      }),
    };
    const L2 = loadBrowserScript('assets/js/lib.js', stubs).MinimsaahLib;
    const p1 = await L2.fetchPublished('articles', 'published_at', 100);
    const p2 = await L2.fetchPublished('articles', 'published_at', 100, { offset: 100 });
    const p3 = await L2.fetchPublished('articles', 'published_at', 100, { offset: 200 });
    assert.equal(p1.length, 100);
    assert.equal(p1[0].id, '0');
    assert.equal(p2[0].id, '100');
    assert.equal(p3.length, 50);
    assert.ok(seen.every((s) => s.field === 'published_at' && s.asc === false));
  });

  it('makePager appends pages in order and ends on a short page', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: String(i), slug: `s-${i}` }));
    const stubs = browserStubs();
    stubs.stubWindow.SupabaseDB = {
      isEnabled: () => true,
      client: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async (n) => ({ error: null, data: rows.slice(0, n) }),
                range: async (a, b) => ({ error: null, data: rows.slice(a, b + 1) }),
              }),
            }),
          }),
        }),
      }),
    };
    const L2 = loadBrowserScript('assets/js/lib.js', stubs).MinimsaahLib;
    const pager = L2.makePager('videos', 'published_at', 100, 0);
    assert.equal(pager.done(), false);
    const a = await pager.next();
    const b = await pager.next();
    assert.equal(a.length + b.length, 200);
    assert.equal(a[0].id, '0');
    assert.equal(b[0].id, '100');
    assert.equal(pager.done(), false);
    const c = await pager.next();
    assert.equal(c.length, 50);
    assert.equal(pager.done(), true);
    assert.deepEqual(await pager.next(), []);
  });

  it('makePager fails closed (errors end paging, rows stay)', async () => {
    const stubs = browserStubs();
    stubs.stubWindow.SupabaseDB = {
      isEnabled: () => true,
      client: () => ({ from: () => { throw new Error('down'); } }),
    };
    const L2 = loadBrowserScript('assets/js/lib.js', stubs).MinimsaahLib;
    const pager = L2.makePager('articles', 'published_at', 100, 100);
    assert.deepEqual(await pager.next(), []);
    assert.equal(pager.done(), true);
  });

  it('coverFor never returns empty and setCover writes it', () => {
    assert.equal(Lib.coverFor({}, 'article'), '/assets/img/fallback-article.svg');
    assert.equal(Lib.coverFor({}, 'documentary'), '/assets/img/fallback-documentary.svg');
    assert.equal(Lib.coverFor({ coverImage: 'https://x.test/c.jpg' }, 'article'), 'https://x.test/c.jpg');
    const img = {
      attrs: {},
      getAttribute(k) { return this.attrs[k] || null; },
      get src() { return this.attrs.src; },
      set src(v) { this.attrs.src = v; },
    };
    const src = Lib.setCover(img, { title: 'T' }, 'video', 'T');
    assert.equal(src, '/assets/img/fallback-video.svg');
    assert.equal(img.src, '/assets/img/fallback-video.svg');
    assert.equal(img.alt, 'T');
  });
});

// ---- 9. shared detail loader (Phase 4) ----
describe('MinimsaahLib detail loader', () => {
  function stubsWith(over) {
    const store = {};
    const stubWindow = Object.assign({ __API_BASE__: '' }, over && over.window);
    const stubLocation = Object.assign(
      { hostname: 'test', pathname: '/', search: '' }, over && over.location);
    const calls = [];
    const els = {};
    function el(id) {
      if (!els[id]) {
        els[id] = {
          id,
          classList: {
            add: (c) => calls.push([id, 'add', c]),
            remove: (c) => calls.push([id, 'remove', c]),
            toggle: () => {},
          },
          appendChild: (c) => calls.push([id, 'append', c && c.textContent]),
          textContent: '',
        };
      }
      return els[id];
    }
    const stubDocument = {
      getElementById: (id) => el(id),
      createElement: () => ({ style: {}, setAttribute() {}, className: '', textContent: '' }),
    };
    return {
      stubWindow, stubLocation, stubDocument, calls,
      stubLocalStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
      },
    };
  }

  function loadLib(stubs, fetchImpl) {
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/lib.js'), 'utf8');
    stubs.stubWindow.location = stubs.stubLocation;
    const fn = new Function('window', 'location', 'document', 'localStorage', 'fetch', 'navigator', src);
    fn(stubs.stubWindow, stubs.stubLocation, stubs.stubDocument, stubs.stubLocalStorage,
      fetchImpl || (() => { throw new Error('network disabled in tests'); }));
    return stubs.stubWindow.MinimsaahLib;
  }

  function supaStub(rows) {
    return {
      isEnabled: () => true,
      client: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => rows instanceof Error
                  ? { error: rows, data: null }
                  : { error: null, data: rows },
              }),
            }),
          }),
        }),
      }),
    };
  }

  it('getSlug reads ?slug=', () => {
    const s = stubsWith({ location: { search: '?slug=abc-1' } });
    assert.equal(loadLib(s).getSlug(), 'abc-1');
    const s2 = stubsWith({});
    assert.equal(loadLib(s2).getSlug(), null);
  });

  it('loadOne normalizes author and counts via POST /api/view', async () => {
    const posts = [];
    const s = stubsWith({
      location: { search: '?slug=x' },
      window: {
        SupabaseDB: supaStub(
          { id: '1', slug: 'x', first_name: 'A', author: { first_name: 'B', last_name: 'C' } }),
      },
    });
    const L = loadLib(s, async (url, opts) => {
      posts.push([url, opts]);
      return { ok: true, json: async () => ({ ok: true }) };
    });
    const row = await L.loadOne({
      table: 'articles', select: '*,author:users(first_name,last_name)',
      withAuthor: true, view: 'articles',
    });
    assert.equal(row.firstName, 'A');
    assert.equal(row.author.lastName, 'C');
    assert.equal(posts.length, 1);
    assert.equal(posts[0][0], '/api/view');
    assert.equal(posts[0][1].method, 'POST');
    assert.deepEqual(JSON.parse(posts[0][1].body), { table: 'articles', id: '1' });
  });

  it('countView throttles to one count per row per 5 minutes', async () => {
    const posts = [];
    const s = stubsWith({});
    const L = loadLib(s, async (url) => { posts.push(url); return { ok: true }; });
    await L.countView('videos', 'abc');
    await L.countView('videos', 'abc');
    assert.equal(posts.length, 1);
    assert.equal(posts[0], '/api/view');
    await L.countView('videos', 'other');
    assert.equal(posts.length, 2);
  });

  it('countView never throws and ignores bad input', async () => {
    const s = stubsWith({});
    const L = loadLib(s, async () => { throw new Error('down'); });
    await L.countView('articles', 'x');
    await L.countView('', '');
    await L.countView(null, null);
  });

  it('loadOne throws not found on miss and on missing slug', async () => {
    const s = stubsWith({
      location: { search: '?slug=gone' },
      window: { SupabaseDB: supaStub(new Error('no row')) },
    });
    await assert.rejects(loadLib(s).loadOne({ table: 'events' }), /not found/);
    const s2 = stubsWith({ window: { SupabaseDB: supaStub({}) } });
    await assert.rejects(loadLib(s2).loadOne({ table: 'events' }), /not found/);
  });

  it('loadOne throws without Supabase (no legacy fetch fallback)', async () => {
    const s = stubsWith({ location: { search: '?slug=y' } });
    s.stubWindow.SupabaseDB = { isEnabled: () => false };
    let fetched = false;
    const L = loadLib(s, async () => { fetched = true; return { ok: true, json: async () => ({}) }; });
    await assert.rejects(L.loadOne({ table: 'events' }), /not found/);
    assert.equal(fetched, false);
  });

  it('setPageState toggles the right nodes', () => {
    const s = stubsWith({});
    const L = loadLib(s);
    L.setPageState('content');
    assert.ok(s.calls.some((c) => c[0] === 'loading' && c[1] === 'add' && c[2] === 'hidden'));
    assert.ok(s.calls.some((c) => c[0] === 'content' && c[1] === 'remove'));
    s.calls.length = 0;
    L.setPageState('error');
    assert.ok(s.calls.some((c) => c[0] === 'error' && c[1] === 'remove'));
  });

  it('renderTags writes #-spans, bindShareCopy wires the button', () => {
    const s = stubsWith({});
    const L = loadLib(s);
    L.renderTags(['a', 'b']);
    assert.deepEqual(
      s.calls.filter((c) => c[1] === 'append').map((c) => c[2]),
      ['#a', '#b']);
    let wiredId = null;
    let wiredFn = null;
    const doc2 = {
      getElementById: (id) => {
        wiredId = id;
        return {
          innerHTML: '<iconify-icon></iconify-icon>',
          addEventListener: (ev, fn) => { if (ev === 'click') wiredFn = fn; },
        };
      },
      createElement: () => ({}),
    };
    const s2 = stubsWith({});
    s2.stubDocument = doc2;
    const ok = loadLib(s2).bindShareCopy();
    assert.equal(ok, true);
    assert.equal(wiredId, 'share-copy');
    assert.equal(typeof wiredFn, 'function');
  });

  it('bindShareCopy returns false when the button is missing', () => {
    const s = stubsWith({});
    s.stubDocument.getElementById = () => null;
    assert.equal(loadLib(s).bindShareCopy(), false);
  });

  it('show() ignores missing nodes, fmtDate returns input on bad date', () => {
    const s = stubsWith({});
    const L = loadLib(s);
    assert.doesNotThrow(() => L.show(null, true));
    assert.doesNotThrow(() => L.show({}, true));
    assert.equal(L.fmtDate('not-a-date'), 'not-a-date');
  });
});

// ---- 6. log-event door rejection paths (no network) ----
describe('api/log-event door', () => {
  let handler;
  before(async () => {
    ({ default: handler } = await import('../api/log-event.js'));
  });

  function mockRes() {
    const res = { statusCode: 0, body: null, headers: {}, ended: false };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.end = () => { res.ended = true; return res; };
    return res;
  }

  it('answers OPTIONS preflight with 204 + no-store', async () => {
    const res = mockRes();
    await handler({ method: 'OPTIONS', headers: {} }, res);
    assert.equal(res.statusCode, 204);
    assert.equal(res.ended, true);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });

  it('sets no-store on rejection paths', async () => {
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, socket: {} }, res);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });

  it('returns 500 without server env', async () => {
    const keepUrl = process.env.SUPABASE_URL;
    const keepKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = mockRes();
      await handler({ method: 'POST', headers: {}, body: { event: 'nope' } }, res);
      assert.equal(res.statusCode, 500);
    } finally {
      if (keepUrl !== undefined) process.env.SUPABASE_URL = keepUrl;
      if (keepKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = keepKey;
    }
  });

  it('rejects bad event names with fixed words', async () => {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    try {
      const res = mockRes();
      await handler({ method: 'POST', headers: {}, body: { event: 'nope' } }, res);
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, { error: 'Bad request' });
    } finally {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it('rejects over-long email with fixed words', async () => {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    try {
      const res = mockRes();
      await handler(
        { method: 'POST', headers: {}, body: { event: 'login_failed', email: 'a'.repeat(321) } },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, { error: 'Bad request' });
    } finally {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it('rejects malformed email with fixed words', async () => {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    try {
      const res = mockRes();
      await handler(
        { method: 'POST', headers: {}, body: { event: 'login_failed', email: 'not-an-email' } },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, { error: 'Bad request' });
    } finally {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });

  it('rejects control characters in detail', async () => {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    try {
      const res = mockRes();
      await handler(
        { method: 'POST', headers: {}, body: { event: 'site_error', detail: 'bad\u0007char' } },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, { error: 'Bad request' });
    } finally {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
  });
});

// ---- 6b. view-count door (no network; validation paths only) ----
describe('api/view door', () => {
  let viewHandler;
  before(async () => {
    ({ default: viewHandler } = await import('../api/view.js'));
  });

  function mockRes() {
    const res = { statusCode: 0, body: null, headers: {}, ended: false };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.end = () => { res.ended = true; return res; };
    return res;
  }

  function withEnv(fn) {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    return fn().finally(() => {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    });
  }

  it('answers OPTIONS preflight with 204 + no-store', async () => {
    const res = mockRes();
    await viewHandler({ method: 'OPTIONS', headers: {} }, res);
    assert.equal(res.statusCode, 204);
    assert.equal(res.ended, true);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });

  it('rejects non-POST with 405', async () => {
    const res = mockRes();
    await viewHandler({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 405);
  });

  it('returns 500 without server env', async () => {
    const keepUrl = process.env.SUPABASE_URL;
    const keepKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = mockRes();
      await viewHandler({ method: 'POST', headers: {}, body: { table: 'articles', id: 'x' } }, res);
      assert.equal(res.statusCode, 500);
    } finally {
      if (keepUrl !== undefined) process.env.SUPABASE_URL = keepUrl;
      if (keepKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = keepKey;
    }
  });

  it('rejects tables outside the allow-list', async () => {
    await withEnv(async () => {
      const res = mockRes();
      await viewHandler({ method: 'POST', headers: {}, body: { table: 'users', id: 'abc' } }, res);
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, { error: 'Bad request' });
    });
  });

  it('rejects malformed ids', async () => {
    await withEnv(async () => {
      for (const id of ['', 'a'.repeat(65), '../../etc', 'a;b', null]) {
        const res = mockRes();
        await viewHandler({ method: 'POST', headers: {}, body: { table: 'videos', id } }, res);
        assert.equal(res.statusCode, 400);
      }
    });
  });
});

// ---- 7. admin delete door rejection paths (no network) ----
describe('api/admin/delete door', () => {
  let delHandler;
  before(async () => {
    ({ default: delHandler } = await import('../api/admin/delete.js'));
  });

  function mockRes() {
    const res = { statusCode: 0, body: null, headers: {}, ended: false };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.end = () => { res.ended = true; return res; };
    return res;
  }

  it('rejects non-POST with 405', async () => {
    const res = mockRes();
    await delHandler({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 405);
  });

  it('answers OPTIONS preflight with 204 + no-store', async () => {
    const res = mockRes();
    await delHandler({ method: 'OPTIONS', headers: {} }, res);
    assert.equal(res.statusCode, 204);
    assert.equal(res.ended, true);
    assert.equal(res.headers['Cache-Control'], 'no-store');
  });

  it('rejects missing token with 401', async () => {
    const res = mockRes();
    await delHandler({ method: 'POST', headers: {}, body: {} }, res);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, { error: 'Unauthorized' });
  });

  it('returns 500 without server env', async () => {
    const keep = {
      url: process.env.SUPABASE_URL,
      anon: process.env.SUPABASE_ANON_KEY,
      key: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const res = mockRes();
      await delHandler(
        { method: 'POST', headers: { authorization: 'Bearer x' }, body: {} },
        res
      );
      assert.equal(res.statusCode, 500);
    } finally {
      if (keep.url !== undefined) process.env.SUPABASE_URL = keep.url;
      if (keep.anon !== undefined) process.env.SUPABASE_ANON_KEY = keep.anon;
      if (keep.key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = keep.key;
    }
  });
});

// ---- 7c. media upload doors: shared policy, signed intent + finalize ----
describe('media upload doors and policy', () => {
  let intentHandler;
  let finalizeHandler;
  let policy;
  let normalize;
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  before(async () => {
    ({ default: intentHandler } = await import('../api/media/upload-intent.js'));
    ({ default: finalizeHandler } = await import('../api/media/finalize.js'));
    policy = await import('../api/lib/mediaPolicy.js');
    normalize = await import('../api/lib/imageNormalize.js');
  });

  function mockRes() {
    const res = { statusCode: 0, body: null, headers: {}, ended: false };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.end = () => { res.ended = true; return res; };
    return res;
  }

  function withEnv(fn) {
    process.env.SUPABASE_URL = 'https://dummy.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'dummy-anon-for-tests';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-tests';
    return fn().finally(() => {
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_ANON_KEY;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    });
  }

  it('both doors answer OPTIONS preflight with 204 + no-store', async () => {
    for (const handler of [intentHandler, finalizeHandler]) {
      const res = mockRes();
      await handler({ method: 'OPTIONS', headers: {} }, res);
      assert.equal(res.statusCode, 204);
      assert.equal(res.ended, true);
      assert.equal(res.headers['Cache-Control'], 'no-store');
    }
  });

  it('both doors reject non-POST with 405', async () => {
    for (const handler of [intentHandler, finalizeHandler]) {
      const res = mockRes();
      await handler({ method: 'GET', headers: {} }, res);
      assert.equal(res.statusCode, 405);
    }
  });

  it('both doors reject a missing bearer token with 401 before touching the network', async () => {
    for (const handler of [intentHandler, finalizeHandler]) {
      const res = mockRes();
      await handler({ method: 'POST', headers: {}, body: {} }, res);
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.body, { error: 'Unauthorized' });
    }
  });

  it('both doors return 500 without server env', async () => {
    const keep = {
      url: process.env.SUPABASE_URL,
      anon: process.env.SUPABASE_ANON_KEY,
      key: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      for (const handler of [intentHandler, finalizeHandler]) {
        const res = mockRes();
        await handler(
          { method: 'POST', headers: { authorization: 'Bearer x' }, body: {} },
          res
        );
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.error, 'Server not configured');
      }
    } finally {
      if (keep.url !== undefined) process.env.SUPABASE_URL = keep.url;
      if (keep.anon !== undefined) process.env.SUPABASE_ANON_KEY = keep.anon;
      if (keep.key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = keep.key;
    }
  });

  it('upload validation: images', () => {
    const { checkFile } = policy;
    assert.equal(checkFile('image', 'photo.jpg', 'image/jpeg', 1000), '');
    assert.equal(checkFile('image', 'photo.JPG', 'image/jpeg', 8 * 1024 * 1024), '');
    assert.ok(checkFile('image', 'photo.jpg', 'image/jpeg', 8 * 1024 * 1024 + 1).includes('8 MB'));
    assert.ok(checkFile('image', 'photo.png', 'application/octet-stream', 100).includes('Only image'));
    assert.ok(checkFile('image', 'evil.svg', 'image/svg+xml', 100).includes('not allowed'));
    assert.ok(checkFile('image', 'x.jpg', 'image/jpeg', 0).includes('Bad request'));
  });

  it('upload validation: library (video 50 MB, docs, active content denied)', () => {
    const { checkFile } = policy;
    assert.equal(checkFile('library', 'clip.mp4', 'video/mp4', 50 * 1024 * 1024), '');
    assert.ok(checkFile('library', 'clip.mp4', 'video/mp4', 50 * 1024 * 1024 + 1).includes('50 MB'));
    assert.equal(checkFile('library', 'doc.pdf', 'application/pdf', 1000), '');
    assert.equal(checkFile('library', 'doc.docx', '', 1000), '');
    assert.ok(checkFile('library', 'run.sh', 'text/x-sh', 10).includes('not allowed'));
    assert.ok(checkFile('library', 'app.js', 'application/javascript', 10).includes('not allowed'));
    assert.ok(checkFile('library', 'x.mp4', 'video/mp4', 0).includes('Bad request'));
    assert.ok(checkFile('weird', 'x.jpg', 'image/jpeg', 10).includes('Bad request'));
    assert.ok(checkFile('image', 'bad\nname.jpg', 'image/jpeg', 10).includes('Bad request'));
    assert.ok(checkFile('image', 'a'.repeat(201) + '.jpg', 'image/jpeg', 10).includes('Bad request'));
  });

  it('detectMagic sniffs real bytes (AVIF before HEIC/MP4, docs, video)', () => {
    const ftyp = (brand, compat) => {
      const b = Buffer.alloc(32, 0);
      b.write('ftyp', 4, 'ascii');
      b.write(brand, 8, 'ascii');
      if (compat) b.write(compat, 16, 'ascii');
      return b;
    };
    assert.equal(policy.detectMagic(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(policy.detectMagic(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(policy.detectMagic(Buffer.from('GIF89a')), 'image/gif');
    assert.equal(policy.detectMagic(Buffer.from('RIFF\0\0\0\0WEBP')), 'image/webp');
    assert.equal(policy.detectMagic(Buffer.from('%PDF-1.7')), 'application/pdf');
    assert.equal(policy.detectMagic(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), 'application/msword');
    assert.equal(policy.detectMagic(Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'application/zip');
    assert.equal(policy.detectMagic(ftyp('avif')), 'image/avif');
    assert.equal(policy.detectMagic(ftyp('mif1', 'avif')), 'image/avif', 'compatible brand wins over generic mif1');
    assert.equal(policy.detectMagic(ftyp('heic')), 'image/heic');
    assert.equal(policy.detectMagic(ftyp('qt  ')), 'video/quicktime');
    assert.equal(policy.detectMagic(ftyp('isom')), 'video/mp4');
    assert.equal(policy.detectMagic(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0])), 'video/webm');
    assert.equal(policy.detectMagic(Buffer.from('OggS\0')), 'video/ogg');
    assert.equal(policy.detectMagic(new Uint8Array(0)), '');
    assert.equal(policy.detectMagic(Buffer.from('plain text')), '');
  });

  it('verifyContent rejects mismatches and active content; canonicalMime is server-derived', () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    assert.equal(policy.verifyContent('image', 'a.jpg', 'image/jpeg', jpeg), '');
    // Images are re-encoded by sharp in finalize, so the final type is server-derived.
    assert.equal(policy.verifyContent('image', 'a.png', 'image/png', jpeg), '');
    assert.equal(policy.verifyContent('library', 'clip.mp4', 'video/mp4', Buffer.from('%PDF-1.7')), 'File content does not match its type');
    assert.equal(policy.verifyContent('library', 'doc.pdf', 'application/pdf', jpeg), 'File content does not match its type');
    assert.equal(policy.verifyContent('image', 'a.svg', 'image/svg+xml', Buffer.from('<svg>')), 'Bad request');
    assert.equal(policy.verifyContent('image', 'a.jpg', 'image/jpeg', Uint8Array.from([1, 2, 3, 4])), 'File content is not a supported type');
    assert.equal(policy.verifyContent('library', 'clip.mp4', 'video/mp4', Buffer.from([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])), '');
    assert.equal(policy.verifyContent('library', 'doc.pdf', 'application/pdf', Buffer.from('%PDF-1.7')), '');
    assert.equal(policy.verifyContent('library', 'x.html', 'text/html', Buffer.from('<html>')), 'Bad request');
    assert.equal(policy.maxBytesFor('image', 'a.jpg', 'image/jpeg'), 8 * 1024 * 1024);
    assert.equal(policy.maxBytesFor('library', 'clip.mp4', 'video/mp4'), 50 * 1024 * 1024);
    assert.equal(policy.canonicalMime('library', 'clip.mov'), 'video/quicktime');
    assert.equal(policy.canonicalMime('library', 'doc.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.equal(policy.canonicalMime('library', 'x.pdf'), 'application/pdf');
    assert.equal(policy.canonicalMime('image', 'x.jpg'), 'application/octet-stream');
  });

  it('normalizeImage caps edge, strips EXIF/GPS and re-encodes', async () => {
    const { default: sharp } = await import('sharp');
    const input = await sharp({
      create: { width: 3000, height: 1500, channels: 3, background: { r: 20, g: 80, b: 120 } },
    }).jpeg().withExif({ IFD0: { Copyright: 'Secret', Artist: 'Tester' } }).toBuffer();
    assert.ok((await sharp(input).metadata()).exif, 'fixture carries EXIF');
    const out = await normalize.normalizeImage(input);
    assert.equal(out.width, 2000);
    assert.equal(out.height, 1000);
    assert.equal(out.mime, 'image/jpeg');
    assert.equal(out.ext, '.jpg');
    assert.ok(out.size <= policy.IMAGE_MAX_BYTES);
    const meta = await sharp(out.buffer).metadata();
    assert.ok(!meta.exif, 'EXIF/GPS stripped');
    assert.ok(!out.buffer.includes(Buffer.from('Secret')), 'no metadata payload survives');
  });

  it('normalizeImage preserves animated GIF frames and dimensions', async () => {
    const { default: sharp } = await import('sharp');
    const w = 4;
    const h = 4;
    const raw = Buffer.alloc(w * h * 4 * 2, 255);
    for (let i = 0; i < w * h; i++) { raw[i * 4] = 255; raw[i * 4 + 1] = 0; raw[i * 4 + 2] = 0; }
    for (let i = w * h; i < w * h * 2; i++) { raw[i * 4] = 0; raw[i * 4 + 1] = 0; raw[i * 4 + 2] = 255; }
    const gif = await sharp(raw, {
      raw: { width: w, height: h * 2, channels: 4, pageHeight: h },
    }).gif({ loop: 0 }).toBuffer();
    assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2);
    const out = await normalize.normalizeImage(gif);
    assert.equal(out.mime, 'image/gif');
    assert.equal(out.ext, '.gif');
    assert.equal(out.width, 4);
    assert.equal(out.height, 4);
    const meta = await sharp(out.buffer, { animated: true }).metadata();
    assert.equal(meta.pages, 2, 'animation frames preserved');
  });

  it('normalizeImage rejects non-images, non-allowlisted formats and pixel bombs', async () => {
    const { default: sharp } = await import('sharp');
    await assert.rejects(() => normalize.normalizeImage(Buffer.from('not an image')), /could not be read/);
    const tiff = await sharp({
      create: { width: 20, height: 10, channels: 3, background: '#123456' },
    }).tiff().toBuffer();
    await assert.rejects(() => normalize.normalizeImage(tiff), /Only image files/);
    const png = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#123456' },
    }).png().toBuffer();
    await assert.rejects(
      () => normalize.normalizeImage(png, { maxPixels: 1000 }),
      /could not be read|dimensions are too large/
    );
  });

  it('mediaPolicy caps mirror admin/js/admin.js exactly', () => {
    const policySrc = read('api/lib/mediaPolicy.js');
    const admin = read('admin/js/admin.js');
    for (const lit of [
      "'.jpg'", "'.jpeg'", "'.png'", "'.gif'", "'.webp'", "'.avif'",
      "'.mp4'", "'.webm'", "'.mov'", "'.m4v'", "'.ogg'",
      "'.pdf'", "'.doc'", "'.docx'",
      "'.svg'", "'.html'", "'.php'", "'.exe'", "'.sh'", "'.ps1'",
      '8 * 1024 * 1024', '50 * 1024 * 1024',
    ]) {
      assert.ok(policySrc.includes(lit), `mediaPolicy must contain ${lit}`);
      assert.ok(admin.includes(lit), `admin.js must contain ${lit}`);
    }
    assert.equal(policy.BODY_MAX_CHARS, 100000);
    assert.equal(policy.FIGURE_LIMIT, 30);
    assert.equal(policy.UPLOAD_INTENT_LIMIT, 10);
  });

  it('upload-intent door: DB role gate, durable 10/10min cap, single server-chosen path', () => {
    const src = read('api/media/upload-intent.js');
    assert.ok(!src.includes('.user_metadata'), 'metadata fallback must be gone');
    assert.ok(!src.includes('.single('), 'profile read must not swallow zero rows');
    assert.ok(src.includes('staffDecision'), 'shared decision in use');
    assert.ok(src.includes('maybeSingle'), 'missing row must be visible');
    assert.ok(src.includes("../lib/staffAccess.js"), 'imports shared module');
    assert.ok(src.includes("'JOURNALIST'") && src.includes("'VIDEOGRAPHER'"), 'all four staff roles');
    assert.ok(src.includes("from('media_upload_intents')"), 'durable intent ledger');
    assert.ok(src.includes(".gte('created_at', since)"), 'rolling window count');
    assert.ok(src.includes('UPLOAD_INTENT_LIMIT'), 'durable cap constant');
    assert.ok(src.includes("res.setHeader('Retry-After', '600')"), 'rate limit signals retry');
    assert.ok(src.includes('createSignedUploadUrl'), 'mints signed upload URL server-side');
    assert.ok(src.includes("'incoming/' + intentId + ext"), 'server-chosen incoming path');
    assert.ok(src.includes('actor_id: user.id') && src.includes("source: 'verified'"), 'audit identity stamped');
    assert.ok(src.includes("'upload_approved'") && src.includes("'upload_rejected'"));
  });

  it('finalize door: ownership + expiry + claim, sharp normalize, server-derived row', () => {
    const src = read('api/media/finalize.js');
    assert.ok(!src.includes('.user_metadata'), 'metadata fallback must be gone');
    assert.ok(!src.includes('.single('), 'profile read must not swallow zero rows');
    assert.ok(src.includes('staffDecision'), 'shared decision in use');
    assert.ok(src.includes('maybeSingle'), 'missing row must be visible');
    assert.ok(src.includes("../lib/staffAccess.js"), 'imports shared module');
    assert.ok(src.includes('UUID_RE.test(intentId)'), 'intent id validated');
    assert.ok(src.includes('intent.user_id !== user.id'), 'ownership enforced');
    assert.ok(src.includes("intent.status === 'finalized'"), 'idempotent repeat returns stored result');
    assert.ok(src.includes('expiresMs <= Date.now()'), 'expiry enforced');
    assert.ok(src.includes(".eq('status', 'pending')"), 'atomic claim');
    assert.ok(src.includes('.download(intent.storage_path)'), 'service-role download');
    assert.ok(src.includes('verifyContent('), 'magic-byte gate');
    assert.ok(src.includes('normalizeImage(bytes)'), 'sharp normalization');
    assert.ok(src.includes('.upload(finalFilename, bytes'), 'fresh server-chosen final object');
    assert.ok(src.includes("from('media').insert"), 'media row inserted server-side');
    assert.ok(src.includes('width: finalWidth') && src.includes('height: finalHeight'), 'dimensions server-derived');
    assert.ok(src.includes('mime_type: finalMime') && src.includes('size: finalSize'), 'type/size server-derived');
    assert.ok(src.includes('uploader_id: user.id'), 'uploader bound to verified caller');
    assert.ok(src.includes('removeObjects([intent.storage_path])'), 'incoming temp object cleaned up');
    assert.ok(src.includes('actor_id: user.id') && src.includes("source: 'verified'"), 'audit identity stamped');
  });

  it('admin upload flow: intent -> signed upload -> finalize, no direct browser writes', () => {
    const admin = read('admin/js/admin.js');
    assert.ok(admin.includes('/api/media/upload-intent'), 'intent door called');
    assert.ok(admin.includes('/api/media/finalize'), 'finalize door called');
    assert.ok(admin.includes('uploadToSignedUrl(intent.path, intent.token'), 'browser uses signed path only');
    assert.ok(admin.includes('uploadDoor('), 'door helper in use');
    assert.ok(!admin.includes('/api/upload-approve'), 'old advisory door removed');
    assert.ok(!/\.from\(['"]media['"]\)/.test(admin), 'no browser media writes');
    assert.ok(!/\.upload\(/.test(admin), 'no direct browser Storage upload');
    assert.ok(!admin.includes('|| me.id'), 'author/uploader from live session only');
    assert.ok(admin.includes("addEventListener('storage'"), 'cross-tab logout sync must exist');
    assert.ok(admin.includes("'Authorization': 'Bearer ' + accessToken"), 'live token rides door calls');
  });

  it('admin requireAuth gates on DB role + ACTIVE, signs out denials, keeps MFA', () => {
    const admin = read('admin/js/admin.js');
    assert.ok(admin.includes("from('users').select('role,status')"), 'DB profile read');
    assert.ok(admin.includes("profile.status !== 'ACTIVE'"), 'ACTIVE required');
    assert.ok(admin.includes('isStaffRole(profile.role)'), 'staff role required');
    assert.ok(admin.includes('sb.auth.signOut()'), 'denied session signed out');
    assert.ok(admin.includes('getAuthenticatorAssuranceLevel'), 'MFA gate preserved');
    assert.ok(!admin.includes('.user_metadata'), 'metadata role never used');
  });

  it('login page auto-redirect and sign-in gate on DB profile, audit denials, keep MFA', () => {
    const login = read('admin/login.html');
    assert.ok(login.includes("sb0.from('users').select('role,status')"), 'auto-redirect reads DB row');
    assert.ok(login.includes("sb.from('users').select('role,status,first_name,last_name')"), 'post-login reads DB row');
    assert.ok(login.includes("p.status === 'ACTIVE'"), 'ACTIVE required');
    assert.ok(login.includes("audit('login_denied', email)"), 'denial audited');
    assert.ok(login.includes('sb0.auth.signOut()') && login.includes('await sb.auth.signOut()'), 'denials signed out');
    assert.ok(login.includes('getAuthenticatorAssuranceLevel'), 'MFA gate preserved');
    assert.ok(login.includes('listFactors'), 'MFA factors inspected');
    assert.ok(!login.includes('u.user_metadata.role'), 'metadata role never used');
  });

  it('settings boss check requires DB ACTIVE OWNER/EDITOR', () => {
    const settings = read('admin/settings.html');
    assert.ok(settings.includes("from('users').select('role,status')"));
    assert.ok(settings.includes("p.status === 'ACTIVE'"));
    assert.ok(settings.includes("['OWNER', 'EDITOR']"));
  });
});

// ---- 10. drawer wiring (Phase 4) ----
describe('MinimsaahLib.wireDrawer', () => {
  function drawerStubs() {
    function mk() {
      const el = {
        classes: new Set(['hidden', 'opacity-0']),
        attrs: {},
        handlers: {},
        classList: {
          add(c) { this._s.add(c); },
          remove(c) { this._s.delete(c); },
          contains(c) { return this._s.has(c); },
          _s: null,
        },
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(ev, fn) { this.handlers[ev] = fn; },
        focus() { this.focused = true; },
        click() { if (this.handlers.click) this.handlers.click({ target: this }); },
      };
      return el;
    }
    function fin(s) {
      s.classList._s = s.classes;
      s.onclick = null;
      return s;
    }
    const t = fin(mk()), d = fin(mk()), c = fin(mk());
    const body = { style: {} };
    const docHandlers = {};
    const doc = {
      getElementById: (id) => (
        id === 'menu-toggle-detail' ? t
        : id === 'mobile-drawer-detail' ? d
        : id === 'menu-close-detail' ? c : null),
      body,
      addEventListener(ev, fn) { docHandlers[ev] = fn; },
      _handlers: docHandlers,
    };
    return { t, d, c, doc, body };
  }

  function loadLibWithDoc(doc) {
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/lib.js'), 'utf8');
    const raf = (fn) => fn();
    const fn = new Function('window', 'location', 'document', 'localStorage', 'fetch', 'requestAnimationFrame', src);
    const win = {};
    fn(win, { hostname: 't', pathname: '/', search: '' }, doc,
      { getItem: () => null, setItem() {}, removeItem() {} },
      () => { throw new Error('network disabled in tests'); }, raf);
    return win.MinimsaahLib;
  }

  it('wires toggle open and close with aria updates', () => {
    const s = drawerStubs();
    const L = loadLibWithDoc(s.doc);
    assert.equal(L.wireDrawer(), true);
    s.t.click();
    assert.ok(!s.d.classes.has('hidden'));
    assert.equal(s.t.attrs['aria-expanded'], 'true');
    assert.equal(s.body.style.overflow, 'hidden');
    s.c.click();
    assert.ok(s.d.classes.has('opacity-0'));
    assert.equal(s.t.attrs['aria-expanded'], 'false');
    assert.equal(s.body.style.overflow, '');
  });

  it('closes on Escape', () => {
    const s = drawerStubs();
    loadLibWithDoc(s.doc).wireDrawer();
    s.t.click();
    assert.equal(s.t.attrs['aria-expanded'], 'true');
    s.doc._handlers.keydown({ key: 'Escape' });
    assert.equal(s.t.attrs['aria-expanded'], 'false');
  });

  it('returns false when nodes are missing', () => {
    const s = drawerStubs();
    s.doc.getElementById = () => null;
    assert.equal(loadLibWithDoc(s.doc).wireDrawer(), false);
  });
});
// ---- 12. accessibility pass (Phase 5) ----
describe('a11y: overlay buttons, labels, focus', () => {
  function libWith(stubs) {
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/lib.js'), 'utf8');
    const fn = new Function('window', 'location', 'document', 'localStorage', 'fetch', src);
    fn(stubs.win, stubs.loc, stubs.doc, stubs.ls, () => { throw new Error('no network'); });
    return stubs.win.MinimsaahLib;
  }
  const base = () => ({
    win: {}, loc: { hostname: 't', pathname: '/', search: '' },
    doc: { getElementById: () => null },
    ls: { getItem: () => null, setItem() {}, removeItem() {} },
  });

  it('overlayHTML in-site variant is a labelled button', () => {
    const L = libWith(base());
    const h = L.overlayHTML({ videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'My <Film>' });
    assert.ok(h.startsWith('<div class="absolute inset-0'));
    assert.ok(h.includes('<button type="button"'));
    assert.ok(h.includes('aria-label="Play My &lt;Film&gt;"'));
    assert.ok(h.includes('data-video-url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"'));
    assert.ok(!h.includes('<b>') && !h.includes('<Film>'));
  });

  it('overlayHTML go-out variant stays a plain marker', () => {
    const L = libWith(base());
    const h = L.overlayHTML({ videoUrl: 'https://t.test/v/1', title: 'T', goOut: true });
    assert.ok(!h.includes('<button'));
    assert.ok(h.includes('Watch on provider'));
  });

  it('overlayHTML renders nothing without a video', () => {
    const L = libWith(base());
    assert.equal(L.overlayHTML({ title: 'T' }), '');
  });

  it('labelPlay sets a capped spoken label', () => {
    const L = libWith(base());
    let got = '';
    L.labelPlay({ setAttribute: (k, v) => { got = k + '=' + v; } }, 'A'.repeat(200));
    assert.ok(got.startsWith('aria-label=Play '));
    assert.ok(got.length < 130);
    assert.doesNotThrow(() => L.labelPlay(null, 'x'));
  });

  it('static pages carry live regions and labelled controls', () => {
    const need = {
      'videos.html': ['role="status"', 'aria-live="polite"'],
      'documentaries.html': ['role="status"', 'aria-live="polite"'],
      'articles.html': ['role="status"', 'aria-live="polite"'],
      'article.html': ['role="status"', 'aria-live="polite"', 'aria-label="Copy link"'],
      'video.html': ['role="status"', 'aria-live="polite"', 'aria-label="Copy link"'],
      'event.html': ['role="status"'],
      'documentary.html': ['role="status"'],
      'index.html': ['aria-label="Play video"', 'aria-label="Play documentary"'],
    };
    for (const [f, marks] of Object.entries(need)) {
      const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (const m of marks) assert.ok(t.includes(m), `${f} must contain ${m}`);
    }
  });
});

// ---- 13. player focus restore (Phase 5) ----
describe('MinimsaahPlayer focus', () => {
  function playerStubs() {
    function mk() {
      return {
        style: {}, innerHTML: '', textContent: '',
        dataset: {},
        kids: {},
        handlers: {},
        setAttribute() {},
        addEventListener(ev, fn) { this.handlers[ev] = fn; },
        appendChild(c) { this.appended = c; },
        querySelector(sel) { return this.kids[sel] || null; },
        removeAttribute() {},
        focus() { this.focused = true; },
      };
    }
    const modal = mk();
    ['#video-modal-close', '#video-modal-body', '#video-modal-blocked',
     '#video-modal-poster', '#video-modal-thumb', '#video-modal-retry',
     '#video-modal-watch'].forEach((s) => { modal.kids[s] = mk(); });
    modal.firstElementChild = mk();
    const opener = mk();
    const doc = {
      createElement: () => modal,
      body: { appendChild() {}, style: {} },
      activeElement: opener,
      addEventListener() {},
    };
    const win = {
      MinimsaahEmbeds: {
        thumbnailUrl: () => 'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        toEmbedUrl: (v) => v,
        isAllowedEmbedUrl: () => true,
        isNativeMedia: () => false,
        detectProvider: () => 'youtube',
        createIframe: () => mk(),
      },
    };
    return { modal, opener, doc, win };
  }

  function loadPlayer(stubs) {
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/player.js'), 'utf8');
    const fn = new Function('window', 'document', 'setTimeout', src);
    fn(stubs.win, stubs.doc, (f) => f());
    return stubs.win.MinimsaahPlayer;
  }

  it('close() gives focus back to the opener', () => {
    const s = playerStubs();
    // modal starts "created" so open() reuses our fake
    s.doc.createElement = () => s.modal;
    const P = loadPlayer(s);
    P.open({ videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'T' });
    P.close();
    assert.equal(s.opener.focused, true);
  });
});
// ---- 11. chat widget self-build (Phase 4) ----
describe('MinimsaahContact widget', () => {
  function fakeEl(id) {
    return {
      id,
      dataset: {},
      style: {},
      textContent: '',
      value: '',
      handlers: {},
      classList: {
        toggle() {}, add() {}, remove() {},
        contains: () => false,
      },
      setAttribute() {},
      addEventListener(ev, fn) { this.handlers[ev] = fn; },
      appendChild() {},
      focus() {},
    };
  }

  function widgetStubs() {
    const registry = {};
    const el = (id) => (registry[id] || (registry[id] = fakeEl(id)));
    let injected = '';
    const doc = {
      readyState: 'complete',
      getElementById: (id) => registry[id] || null,
      createElement: () => fakeEl(''),
      head: { appendChild() {} },
      body: {
        appendChild() {},
        insertAdjacentHTML(pos, html) { injected += html; },
      },
      addEventListener() {},
    };
    return { registry, el, doc, getInjected: () => injected };
  }

  function loadWidget(stubs) {
    const src = fs.readFileSync(path.join(ROOT, 'assets/js/contact.js'), 'utf8');
    const fn = new Function('window', 'location', 'document', 'localStorage', 'fetch', src);
    const win = { SupabaseDB: null };
    const loc = { hostname: 'test', pathname: '/', search: '' };
    const store = {};
    const ls = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
    fn(win, loc, stubs.doc, ls, () => { throw new Error('network disabled in tests'); });
    return win.MinimsaahContact;
  }

  it('injects identical widget markup when the page has none', () => {
    const stubs = widgetStubs();
    loadWidget(stubs);
    const html = stubs.getInjected();
    assert.ok(html.includes('id="contact-fab"'));
    assert.ok(html.includes('id="contact-panel"'));
    assert.ok(html.includes('id="contact-form"'));
    assert.ok(html.includes('Chat with MINIMSAAH'));
  });

  it('skips injection when the page already carries the widget', () => {
    const stubs = widgetStubs();
    ['contact-fab', 'contact-panel', 'contact-close', 'contact-done-close',
     'contact-form-view', 'contact-done-view', 'contact-name', 'contact-email',
     'contact-msg', 'contact-count', 'contact-err', 'contact-send',
     'contact-form'].forEach((id) => stubs.el(id));
    loadWidget(stubs);
    assert.equal(stubs.getInjected(), '');
  });

  it('blocks empty name with friendly words', () => {
    const stubs = widgetStubs();
    ['contact-fab', 'contact-panel', 'contact-close', 'contact-done-close',
     'contact-form-view', 'contact-done-view', 'contact-name', 'contact-email',
     'contact-msg', 'contact-count', 'contact-err', 'contact-send',
     'contact-form'].forEach((id) => stubs.el(id));
    stubs.el('contact-msg').value = 'Hello there, this is long enough.';
    stubs.el('contact-email').value = 'a@b.co';
    loadWidget(stubs);
    const form = stubs.el('contact-form');
    assert.ok(form.handlers.submit, 'submit wired');
    form.handlers.submit({ preventDefault() {} });
    assert.equal(stubs.el('contact-err').textContent, 'Your name is needed.');
  });

  it('blocks bad email with friendly words', () => {
    const stubs = widgetStubs();
    ['contact-fab', 'contact-panel', 'contact-close', 'contact-done-close',
     'contact-form-view', 'contact-done-view', 'contact-name', 'contact-email',
     'contact-msg', 'contact-count', 'contact-err', 'contact-send',
     'contact-form'].forEach((id) => stubs.el(id));
    stubs.el('contact-name').value = 'Ada';
    stubs.el('contact-email').value = 'not-an-email';
    stubs.el('contact-msg').value = 'Hello there, this is long enough.';
    loadWidget(stubs);
    stubs.el('contact-form').handlers.submit({ preventDefault() {} });
    assert.equal(stubs.el('contact-err').textContent, 'Email must look like name@site.');
  });
});

// ---- 14. P0-CSP static guards: headers must cover what the code fetches ----
describe('headers/CSP static guards', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

  function cspFor(source) {
    const b = vercel.headers.find((h) => h.source === source);
    const h = b.headers.find((x) => x.key === 'Content-Security-Policy');
    return h.value;
  }

  it('public connect-src covers Supabase, iconify, and TikTok oEmbed', () => {
    const csp = cspFor('/(.*)');
    assert.ok(csp.includes('https://*.supabase.co'), 'supabase wildcard');
    assert.ok(csp.includes('https://api.iconify.design'), 'iconify runtime');
    assert.ok(csp.includes('https://www.tiktok.com'), 'tiktok oembed (embeds.js fetch)');
  });

  it('admin connect-src covers TikTok and iconify', () => {
    const csp = cspFor('/admin/(.*)');
    assert.ok(csp.includes('https://www.tiktok.com'));
    assert.ok(csp.includes('https://api.iconify.design'));
  });

  it('drops deprecated X-XSS-Protection, keeps COOP + no-frame', () => {
    const top = vercel.headers.find((h) => h.source === '/(.*)').headers;
    const keys = top.map((h) => h.key);
    assert.ok(!keys.includes('X-XSS-Protection'), 'deprecated header removed');
    assert.ok(keys.includes('Cross-Origin-Opener-Policy'));
    assert.ok(cspFor('/(.*)').includes("frame-ancestors 'none'"));
  });

  it('api routes answer preflight via headers config', () => {
    const api = vercel.headers.find((h) => h.source === '/api/(.*)').headers;
    const m = Object.fromEntries(api.map((h) => [h.key, h.value]));
    assert.ok(m['Access-Control-Allow-Methods'].includes('OPTIONS'));
    assert.ok(m['Access-Control-Allow-Headers'].includes('Authorization'));
    assert.equal(m.Vary, 'Origin');
  });

  it('pre-rendered story dirs carry edge cache (browser always fresh)', () => {
    // max-age=0: readers revalidate (fresh). s-maxage=60: edge absorbs
    // traffic spikes. stale-while-revalidate: no request ever waits.
    // New publishes land within ~60s; deploys regenerate the files anyway.
    for (const src of ['/article/(.*)', '/video/(.*)', '/documentary/(.*)', '/event/(.*)']) {
      const b = vercel.headers.find((h) => h.source === src);
      assert.ok(b, `missing headers block for ${src}`);
      const cc = b.headers.find((h) => h.key === 'Cache-Control').value;
      assert.ok(cc.includes('max-age=0'), `${src} must not let browsers cache`);
      assert.ok(cc.includes('s-maxage=60'), `${src} must cache at the edge`);
      assert.ok(cc.includes('stale-while-revalidate'), `${src} must never make readers wait`);
    }
  });
});

// ---- 15. P1-RLS static guards: policies carry WITH CHECK + triggers + indexes ----
describe('supabase RLS static guards', () => {
  const rls = fs.readFileSync(path.join(ROOT, 'supabase/rls.sql'), 'utf8');
  const hardening = fs.readFileSync(path.join(ROOT, 'supabase/hardening.sql'), 'utf8');
  const audit = fs.readFileSync(path.join(ROOT, 'supabase/audit.sql'), 'utf8');

  it('staff UPDATE policies carry WITH CHECK', () => {
    for (const t of ['articles', 'videos', 'documentaries', 'events']) {
      const re = new RegExp(
        `create policy "staff_update" on public\\.${t} for update using \\(public\\.is_staff\\(\\)\\) with check \\(public\\.is_staff\\(\\)\\)`
      );
      assert.ok(re.test(rls), `${t} staff_update needs WITH CHECK`);
    }
  });

  it('updated_at trigger function + per-table triggers exist', () => {
    assert.ok(rls.includes('create or replace function public.handle_updated_at()'));
    for (const t of ['articles', 'videos', 'documentaries', 'events', 'tickers', 'sponsors']) {
      assert.ok(rls.includes(`create trigger set_updated_at before update on public.${t}`), t);
    }
  });

  it('audit throttle indexes exist', () => {
    assert.ok(audit.includes('admin_audit_created_at_idx'));
    assert.ok(audit.includes('admin_audit_email_created_idx'));
  });

  it('hardening checks open-write normalization, WITH CHECK, and triggers', () => {
    assert.ok(hardening.includes('UPDATE-WITHOUT-WITHCHECK'));
    assert.ok(hardening.includes('lock_user_role'));
    assert.ok(hardening.includes('set_updated_at'));
    assert.ok(hardening.includes('regexp_replace'));
  });

  it('increment_view is revoked from anon/authenticated (door-only counts)', () => {
    // PUBLIC must be named: Postgres grants new functions to PUBLIC by
    // default, which covers everyone even after named roles are revoked.
    // Missing PUBLIC once caused a live HARDENING GAPS: RPC-OPEN failure.
    assert.ok(
      rls.includes('revoke execute on function public.increment_view(text, text) from public, anon, authenticated;'),
      'rls.sql must revoke direct RPC access including PUBLIC'
    );
    assert.ok(
      audit.includes('revoke execute on function public.increment_view(text, text) from public, anon, authenticated;'),
      'audit.sql re-asserts the revoke after its redefine'
    );
    assert.ok(hardening.includes('RPC-OPEN:increment_view'), 'hardening must detect an open RPC');
  });

  it('browser counts through POST /api/view, never the RPC', () => {
    const lib = fs.readFileSync(path.join(ROOT, 'assets/js/lib.js'), 'utf8');
    assert.ok(lib.includes("fetch('/api/view'"), 'loadOne must count via the door');
    assert.ok(!lib.includes('increment_view'), 'no direct RPC reference may remain in lib.js');
  });
});

// ---- 16. P5 sitemap hygiene: env SITE + test-fixture exclusion ----
describe('sitemap build hygiene', () => {
  it('SITE honors SITE_URL env with production fallback', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/sitemap.js'), 'utf8');
    assert.ok(src.includes('process.env.SITE_URL'));
    assert.ok(src.includes('https://minimsaah.vercel.app'));
  });

  it('skips test- slugs and reports the skip', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/sitemap.js'), 'utf8');
    assert.ok(src.includes('/^test-/i.test(slug)'));
    assert.ok(src.includes('skippedTest'));
  });

  it('getJSON has a timeout so builds never hang', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/sitemap.js'), 'utf8');
    assert.ok(src.includes('timeout'));
    assert.ok(src.includes('15000'));
  });

  it('pages past 1000 with a stable order and a runaway cap', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/sitemap.js'), 'utf8');
    assert.ok(src.includes('&offset='));
    assert.ok(src.includes('page.length < 1000'));
    assert.ok(src.includes('offset >= 9000'));
  });

  it('list pages page through makePager behind a Load-more button', () => {
    for (const f of ['articles.html', 'videos.html', 'documentaries.html']) {
      const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(t.includes('makePager('), `${f} must page via MinimsaahLib.makePager`);
      assert.ok(t.includes('id="more"'), `${f} must carry the Load-more button`);
      assert.ok(t.includes('loadMore'), `${f} must wire the button`);
    }
  });
});

// ---- 17. Tailwind compiled-CSS guards: no Play CDN, CSS built, CSP clean ----
describe('tailwind compiled-CSS guards', () => {
  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')),
    ...fs.readdirSync(path.join(ROOT, 'admin')).filter((f) => f.endsWith('.html')).map((f) => `admin/${f}`),
  ];

  it('no tracked HTML references the Play CDN', () => {
    const hits = htmlFiles.filter((rel) => {
      try {
        return fs.readFileSync(path.join(ROOT, rel), 'utf8').includes('cdn.tailwindcss.com');
      } catch (e) { return false; }
    });
    assert.deepEqual(hits, []);
  });

  it('every tracked HTML links the compiled stylesheet', () => {
    const missing = htmlFiles.filter((rel) => {
      try {
        return !fs.readFileSync(path.join(ROOT, rel), 'utf8').includes('/assets/css/tailwind.css');
      } catch (e) { return true; }
    });
    assert.deepEqual(missing, []);
  });

  it('compiled CSS exists and carries brand tokens + utilities', () => {
    const css = fs.readFileSync(path.join(ROOT, 'assets/css/tailwind.css'), 'utf8');
    assert.ok(css.length > 10000, `tailwind.css suspiciously small (${css.length}b) — rebuild needed`);
    for (const k of ['050505', 'E63946', 'backdrop-blur', 'inset-0', 'sr-only']) {
      assert.ok(css.includes(k), `tailwind.css missing ${k}`);
    }
  });

  it('CSP no longer lists the Tailwind CDN', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    for (const b of vercel.headers) {
      for (const h of b.headers || []) {
        if (h.key === 'Content-Security-Policy') {
          assert.ok(!h.value.includes('cdn.tailwindcss.com'), `${b.source} CSP still allows Tailwind CDN`);
        }
      }
    }
  });

  it('build pipeline compiles CSS before inject + sitemap', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    assert.ok(String(pkg.scripts['build:css']).includes('tailwindcss'));
    assert.ok(String(pkg.scripts.build).includes('build:css'));
    assert.ok(String(vercel.buildCommand).includes('tailwindcss'));
  });
});

// ---- 18. Backup script safety: never writes to PROD, secrets never print ----
describe('backup-restore safety guards', () => {
  const br = require('../scripts/backup-restore.js');
  // NOTE: test URLs are built by concat so the literal `scheme://user:pass@`
  // pattern never appears in tracked source (audit-secrets stays strict).
  const U = (host, pw) => 'postgres://u:' + pw + '@' + host + '/postgres';

  it('masks passwords in logs', () => {
    const out = br.maskUrl(U('db.example.com:5432', 's3cret'));
    assert.ok(!out.includes('s3cret'));
    assert.ok(out.includes('***'));
    assert.ok(out.includes('db.example.com'));
  });

  it('refuses when TEST url is missing', () => {
    const g = br.guardWrite(U('prod.db:5432', 'p'), '', 'test');
    assert.equal(g.ok, false);
  });

  it('refuses when TEST equals PROD (even with different password)', () => {
    const g = br.guardWrite(
      U('db.ref.supabase.co:5432', 'p1'),
      U('db.ref.supabase.co:5432', 'p2'),
      'test'
    );
    assert.equal(g.ok, false);
  });

  it('refuses when TEST url lacks the tag', () => {
    const g = br.guardWrite(
      U('db.live123.supabase.co:5432', 'p'),
      U('db.other456.supabase.co:5432', 'p'),
      'restore-test'
    );
    assert.equal(g.ok, false);
  });

  it('allows a clearly separate tagged TEST target', () => {
    const g = br.guardWrite(
      U('db.live123.supabase.co:5432', 'p'),
      U('db.restore-test-789.supabase.co:5432', 'p'),
      'restore-test'
    );
    assert.equal(g.ok, true);
  });

  it('covers the content tables', () => {
    assert.deepEqual(br.TABLES, ['articles', 'videos', 'documentaries', 'events', 'tickers', 'media']);
  });
});

// ---- 19. CLS hygiene: every lazy image carries width + height ----
describe('lazy-image dimensions', () => {
  function trackedFiles(ext, dir) {
    const out = [];
    const root = dir || ROOT;
    for (const f of fs.readdirSync(root)) {
      if (f === 'node_modules' || f === '.git') continue;
      const p = path.join(root, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) out.push(...trackedFiles(ext, p));
      else if (f.endsWith(ext)) out.push(p);
    }
    return out;
  }

  it('no lazy image lacks width/height (static HTML + injected markup)', () => {
    const files = [
      ...trackedFiles('.html'),
      ...trackedFiles('.js', path.join(ROOT, 'assets', 'js')),
      ...trackedFiles('.js', path.join(ROOT, 'admin', 'js')),
    ];
    const bad = [];
    for (const p of files) {
      const t = fs.readFileSync(p, 'utf8');
      const re = /<img\b[^>]*loading="lazy"[^>]*>/g;
      let m;
      while ((m = re.exec(t))) {
        if (!/\bwidth="/.test(m[0]) || !/\bheight="/.test(m[0])) {
          bad.push(`${path.relative(ROOT, p)}: ${m[0].slice(0, 100)}`);
        }
      }
    }
    assert.deepEqual(bad, []);
  });

  it('programmatic lazy images set explicit width and height', () => {
    const files = [
      ...trackedFiles('.html'),
      ...trackedFiles('.js', path.join(ROOT, 'assets', 'js')),
      ...trackedFiles('.js', path.join(ROOT, 'admin', 'js')),
    ];
    const bad = [];
    for (const p of files) {
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (!/createElement\(\s*['"]img['"]\s*\)/.test(line)) return;
        const block = [];
        for (const l of lines.slice(i, i + 24)) {
          block.push(l);
          if (/appendChild\(/.test(l)) break;
        }
        const text = block.join('\n');
        const lazy = /\.loading\s*=\s*['"]lazy['"]|setAttribute\(\s*['"]loading['"]\s*,\s*['"]lazy['"]\s*\)/.test(text);
        if (!lazy) return;
        const hasWidth = /\.width\s*=|setAttribute\(\s*['"]width['"]/.test(text);
        const hasHeight = /\.height\s*=|setAttribute\(\s*['"]height['"]/.test(text);
        if (!hasWidth || !hasHeight) bad.push(`${path.relative(ROOT, p)}:${i + 1}`);
      });
    }
    assert.deepEqual(bad, []);
  });

  it('sponsor chips reserve dimensions before assigning the logo source', () => {
    const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'app.js'), 'utf8');
    const start = js.indexOf('function sponsorChip(');
    assert.notEqual(start, -1, 'sponsorChip exists');
    const block = js.slice(start, js.indexOf('\n  }', start));
    const widthAt = block.search(/setAttribute\(\s*['"]width['"]/);
    const heightAt = block.search(/setAttribute\(\s*['"]height['"]/);
    const srcAt = block.search(/img\.src\s*=/);
    assert.ok(widthAt !== -1 && heightAt !== -1, 'sponsor img declares width and height');
    assert.ok(widthAt < srcAt && heightAt < srcAt, 'dimensions are set before src');
    assert.ok(/setAttribute\(\s*['"]loading['"]\s*,\s*['"]lazy['"]\s*\)/.test(block), 'sponsor logo stays lazy');
  });

  it('sponsor schema and admin persist logo dimensions', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'sponsors.sql'), 'utf8');
    for (const col of ['logo_width', 'logo_height']) {
      assert.ok(sql.includes(`${col} integer`), `${col} column defined`);
      assert.ok(sql.includes(`add column if not exists ${col} integer`), `${col} migrated for existing installs`);
    }
    assert.ok(sql.includes('from public.media'), 'existing uploaded logos backfilled from media');
    assert.ok(sql.includes("'sponsor-nike', 79, 28"), 'seed logo dimensions filled');
    const admin = fs.readFileSync(path.join(ROOT, 'admin', 'sponsors.html'), 'utf8');
    assert.ok(/logo_width:\s*up\.width\s*\|\|\s*null/.test(admin), 'admin saves logo width');
    assert.ok(/logo_height:\s*up\.height\s*\|\|\s*null/.test(admin), 'admin saves logo height');
  });
});

// ---- 20. Head partial: one source of truth, no pasted copies ----
describe('head-core partial', () => {
  const bh = require('../scripts/build-head.js');

  it('partial exists and holds the tailwind link', () => {
    const p = fs.readFileSync(path.join(ROOT, 'partials/head-core.html'), 'utf8');
    assert.ok(p.includes('/assets/css/tailwind.css'));
    assert.ok(p.includes('fonts.googleapis.com'));
  });

  it('every tracked HTML carries the exact partial block', () => {
    const bad = [];
    for (const rel of bh.htmlFiles()) {
      const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const nl = t.includes('\r\n') ? '\r\n' : '\n';
      if (!t.includes(bh.renderPartial(nl))) bad.push(rel);
    }
    assert.deepEqual(bad, []);
  });

  it('no stale admin-only font URL survives anywhere', () => {
    const stale = 'family=Inter:wght@400;500&family=Space';
    const hits = [];
    for (const rel of bh.htmlFiles()) {
      const t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      if (t.includes(stale)) hits.push(rel);
    }
    assert.deepEqual(hits, []);
  });

  it('build pipeline stamps the partial before env injection', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    for (const cmd of [String(pkg.scripts.build), String(vercel.buildCommand)]) {
      const hi = cmd.indexOf('build-head');
      const ii = cmd.indexOf('inject-env');
      assert.ok(hi !== -1 && ii !== -1 && hi < ii, `head partial must run before inject-env: ${cmd}`);
    }
  });
});

// ---- reduced-motion CSS placement: carousel kill-rules stay scoped ----
describe('reduced-motion CSS placement guard', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  function reducedBlockEnd(text) {
    const start = text.indexOf('@media (prefers-reduced-motion: reduce) {');
    if (start === -1) return -1;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  it('.sponsor-track animation kill-rule sits inside the reduced-motion block', () => {
    const end = reducedBlockEnd(html);
    assert.ok(end !== -1, 'reduced-motion block exists and closes');
    const block = html.slice(html.indexOf('@media (prefers-reduced-motion: reduce) {'), end + 1);
    assert.ok(
      /\.sponsor-track\s*\{[^}]*animation:\s*none/.test(block),
      'kill-rule must be scoped to reduced-motion users only'
    );
  });

  it('no unconditional .sponsor-track animation:none outside the block', () => {
    const end = reducedBlockEnd(html);
    const after = end === -1 ? html : html.slice(end + 1);
    const stray = /\.sponsor-track\s*\{[^}]*animation:\s*none/.exec(after);
    assert.ok(!stray, `top-level kill-rule found outside reduced-motion: ${stray && stray[0]}`);
  });

  it('partners strip keeps its scroll animation for normal visitors', () => {
    const strip = html.slice(html.indexOf('/* ===== Partners strip ===== */'));
    assert.ok(
      /\.sponsor-track\s*\{[\s\S]*?animation:\s*sponsor-scroll/.test(strip),
      'scroll animation must stay active'
    );
    assert.ok(strip.includes('@keyframes sponsor-scroll'), 'keyframes defined');
  });
});

// ---- 21. Phase 1: the staff access decision (pure function, exhaustive) ----
describe('phase 1 staff access decision', () => {
  let staffDecision;
  before(async () => {
    ({ staffDecision } = await import('../api/lib/staffAccess.js'));
  });

  const STAFF = ['OWNER', 'EDITOR', 'JOURNALIST', 'VIDEOGRAPHER'];
  const profile = (role, status) => ({ role, status });

  it('allows every staff role on its own door allowlist', () => {
    for (const role of STAFF) {
      const d = staffDecision(profile(role, 'ACTIVE'), STAFF);
      assert.equal(d.allowed, true, role);
      assert.equal(d.reason, 'ok');
    }
  });

  it('OWNER and EDITOR pass the delete-door allowlist', () => {
    assert.equal(staffDecision(profile('OWNER', 'ACTIVE'), ['OWNER', 'EDITOR']).allowed, true);
    assert.equal(staffDecision(profile('EDITOR', 'ACTIVE'), ['OWNER', 'EDITOR']).allowed, true);
  });

  it('JOURNALIST and VIDEOGRAPHER are refused on the delete door', () => {
    assert.equal(staffDecision(profile('JOURNALIST', 'ACTIVE'), ['OWNER', 'EDITOR']).reason, 'role');
    assert.equal(staffDecision(profile('VIDEOGRAPHER', 'ACTIVE'), ['OWNER', 'EDITOR']).reason, 'role');
  });

  it('missing or broken profiles fail closed', () => {
    assert.equal(staffDecision(null, STAFF).reason, 'no-profile');
    assert.equal(staffDecision(undefined, STAFF).reason, 'no-profile');
    assert.equal(staffDecision('nope', STAFF).reason, 'no-profile');
    assert.equal(staffDecision([1, 2], STAFF).reason, 'no-profile');
  });

  it('blank or broken status fails closed (only explicit ACTIVE passes)', () => {
    assert.equal(staffDecision(profile('OWNER', ''), STAFF).reason, 'no-status');
    assert.equal(staffDecision(profile('OWNER', null), STAFF).reason, 'no-status');
    assert.equal(staffDecision(profile('OWNER', undefined), STAFF).reason, 'no-status');
    assert.equal(staffDecision(profile('OWNER', 5), STAFF).reason, 'no-status');
  });

  it('suspended and inactive accounts are refused', () => {
    assert.equal(staffDecision(profile('OWNER', 'SUSPENDED'), STAFF).reason, 'suspended');
    assert.equal(staffDecision(profile('EDITOR', 'INACTIVE'), STAFF).reason, 'suspended');
    assert.equal(staffDecision(profile('OWNER', 'SUSPENDED'), STAFF).allowed, false);
  });

  it('blank or non-string roles are refused', () => {
    assert.equal(staffDecision(profile('', 'ACTIVE'), STAFF).reason, 'no-role');
    assert.equal(staffDecision(profile(null, 'ACTIVE'), STAFF).reason, 'no-role');
    assert.equal(staffDecision(profile({}, 'ACTIVE'), STAFF).reason, 'no-role');
    assert.equal(staffDecision(profile(5, 'ACTIVE'), STAFF).reason, 'no-role');
  });

  it('SUBSCRIBER and unknown roles are refused', () => {
    assert.equal(staffDecision(profile('SUBSCRIBER', 'ACTIVE'), STAFF).reason, 'role');
    assert.equal(staffDecision(profile('SUPERADMIN', 'ACTIVE'), STAFF).reason, 'role');
  });

  it('role matching is exact (no case or space forgiveness)', () => {
    assert.equal(staffDecision(profile('owner', 'ACTIVE'), STAFF).reason, 'role');
    assert.equal(staffDecision(profile(' OWNER', 'ACTIVE'), STAFF).reason, 'role');
  });

  it('non-array allowlists deny everything (fail closed)', () => {
    assert.equal(staffDecision(profile('OWNER', 'ACTIVE'), undefined).allowed, false);
    assert.equal(staffDecision(profile('OWNER', 'ACTIVE'), null).allowed, false);
    assert.equal(staffDecision(profile('OWNER', 'ACTIVE'), 'OWNER').allowed, false);
  });

  it('a self-written metadata claim inside the profile object never helps', () => {
    const p = { role: 'EDITOR', status: 'ACTIVE', user_metadata: { role: 'OWNER' } };
    assert.equal(staffDecision(p, STAFF).allowed, true); // real role used
    const q = { role: 'JOURNALIST', status: 'ACTIVE', user_metadata: { role: 'OWNER' } };
    assert.equal(staffDecision(q, ['OWNER', 'EDITOR']).allowed, false); // and only it
  });
});

// ---- 22. Phase 1 static guards: doors + SQL stay fail-closed forever ----
describe('phase 1 doors and SQL guards', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const DELETE = read('api/admin/delete.js');
  const UPLOAD_INTENT = read('api/media/upload-intent.js');
  const UPLOAD_FINALIZE = read('api/media/finalize.js');
  const RLS = read('supabase/rls.sql');
  const AUDIT = read('supabase/audit.sql');
  const P1 = read('supabase/phase1_hardening.sql');

  function helperBlock(sql, name) {
    const start = sql.indexOf('create or replace function public.' + name + '()');
    if (start === -1) return '';
    const end = sql.indexOf('$$;', start);
    return end === -1 ? '' : sql.slice(start, end + 3);
  }

  it('delete door: DB profile only, no metadata fallback, no swallow-read', () => {
    assert.ok(!DELETE.includes('user.user_metadata'), 'metadata fallback must be gone');
    assert.ok(!DELETE.includes('.single('), 'profile read must not be .single() (swallows 0 rows)');
    assert.ok(DELETE.includes('staffDecision'), 'shared decision in use');
    assert.ok(DELETE.includes('maybeSingle'), 'missing row must be visible, not an exception');
    assert.ok(DELETE.includes("../lib/staffAccess.js"), 'imports the shared module');
    assert.ok(DELETE.includes("'no-status'") || DELETE.includes("decision.reason === 'suspended'"), 'suspension has its own audit outcome');
  });

  it('media doors: DB profile only, no metadata fallback, no swallow-read', () => {
    for (const [name, src] of [['upload-intent', UPLOAD_INTENT], ['finalize', UPLOAD_FINALIZE]]) {
      assert.ok(!src.includes('.user_metadata'), `${name}: metadata fallback must be gone`);
      assert.ok(!src.includes('.single('), `${name}: profile read must not be .single()`);
      assert.ok(src.includes('staffDecision'), `${name}: shared decision in use`);
      assert.ok(src.includes('maybeSingle'), `${name}: missing row must be visible`);
      assert.ok(src.includes("../lib/staffAccess.js"), `${name}: imports the shared module`);
      assert.ok(src.includes("'JOURNALIST'") && src.includes("'VIDEOGRAPHER'"), `${name}: all four staff roles allowed`);
    }
  });

  it('staffAccess is a pure function: no network, no clients', () => {
    const src = read('api/lib/staffAccess.js');
    assert.ok(!src.includes('@supabase/supabase-js'), 'no client import');
    assert.ok(!src.includes('fetch('), 'no network');
    assert.ok(src.includes('export function staffDecision'), 'exports the decision');
  });

  it('rls.sql helpers read the database, require ACTIVE, are definer+pinned', () => {
    for (const name of ['is_staff', 'is_owner_editor']) {
      const b = helperBlock(RLS, name);
      assert.ok(b, name + ' exists');
      assert.ok(b.includes('security definer'), name + ' is SECURITY DEFINER');
      assert.ok(b.includes('set search_path = public'), name + ' pins search_path');
      assert.ok(b.includes('from public.users'), name + ' reads the database row');
      assert.ok(b.includes('auth.uid()::text'), name + ' keys on the verified session id');
      assert.ok(b.includes("u.status::text = 'ACTIVE'"), name + ' requires ACTIVE status');
      assert.ok(!b.includes('user_metadata'), name + ' never reads metadata');
    }
  });

  it('rls.sql: zero user_metadata accessors anywhere', () => {
    assert.ok(!/auth\.jwt\(\)\s*->\s*'user_metadata'/.test(RLS), 'no policy may trust self-writable metadata');
    assert.ok(!RLS.includes("'user_metadata' ->> 'role'"), 'old accessor gone');
  });

  it('rls.sql: role lock OWNER check comes from the database row', () => {
    assert.ok(
      RLS.includes("where u.id = auth.uid()::text and u.role::text = 'OWNER' and u.status::text = 'ACTIVE'"),
      'lock_user_role must consult the DB row'
    );
  });

  it('rls.sql: all four content inserts are bound to the author', () => {
    const re = /create policy "staff_insert" on public\.(articles|videos|documentaries|events) for insert\s*with check \(public\.is_staff\(\) and author_id = \(auth\.uid\(\)\)::text\);/g;
    const tables = [...RLS.matchAll(re)].map((m) => m[1]);
    assert.deepEqual(tables.sort(), ['articles', 'documentaries', 'events', 'videos']);
  });

  it('rls.sql: author_id immutability trigger covers all four tables', () => {
    assert.ok(RLS.includes('create or replace function public.protect_author_id()'), 'trigger function defined');
    const re = /create trigger protect_author_id before update on public\.(articles|videos|documentaries|events)/g;
    const tables = [...RLS.matchAll(re)].map((m) => m[1]);
    assert.deepEqual(tables.sort(), ['articles', 'documentaries', 'events', 'videos']);
  });

  it('audit.sql: audit reads are boss-only', () => {
    assert.ok(
      /create policy "staff_read_audit" on public\.admin_audit for select using \(public\.is_owner_editor\(\)\);/.test(AUDIT),
      'read policy must use is_owner_editor'
    );
    assert.ok(!/staff_read_audit" on public\.admin_audit for select using \(public\.is_staff\(\)\)/.test(AUDIT), 'old all-staff read gone');
  });

  it('phase1_hardening.sql: delta carries the whole fix, backfill stays conservative', () => {
    const b = helperBlock(P1, 'is_staff');
    assert.ok(b.includes('security definer') && b.includes('from public.users'), 'delta helper reads the DB');
    assert.ok(P1.includes('SUBSCRIBER'), 'backfill must never auto-promote (SUBSCRIBER default)');
    const re = /create trigger protect_author_id before update on public\.(articles|videos|documentaries|events)/g;
    assert.equal([...P1.matchAll(re)].length, 4, 'all four triggers in the delta');
    const rei = /with check \(public\.is_staff\(\) and author_id = \(auth\.uid\(\)\)::text\);/g;
    assert.equal([...P1.matchAll(rei)].length, 4, 'all four bound inserts in the delta');
    assert.ok(P1.includes("select using (public.is_owner_editor())"), 'boss-only audit read in the delta');
    assert.ok(P1.includes("u.role::text = 'OWNER' and u.status::text = 'ACTIVE'"), 'DB-row OWNER check in the delta');
  });

  it('phase1_hardening.sql: reads the real auth metadata column', () => {
    assert.ok(P1.includes("a.raw_user_meta_data ->> 'role'"), 'pre-flight must use the real auth.users column');
    assert.ok(P1.includes("a.raw_user_meta_data ->> 'firstName'"), 'backfill must use the real auth.users column');
    assert.ok(!P1.includes('a.user_metadata'), 'a.user_metadata does not exist on the auth.users table');
  });
});

// ---- 23. Phase 2: audit identity resolution (pure function, exhaustive) ----
describe('phase 2 audit identity', () => {
  let auditIdentity, eventRequiresVerifiedToken;
  before(async () => {
    ({ auditIdentity, eventRequiresVerifiedToken } = await import('../api/lib/auditIdentity.js'));
  });

  it('only login_success requires a verified token', () => {
    assert.equal(eventRequiresVerifiedToken('login_success'), true);
    for (const ev of ['login_failed', 'login_denied', 'guard_denied', 'upload_rejected',
      'delete_blocked', 'limit_hit', 'input_blocked', 'site_error']) {
      assert.equal(eventRequiresVerifiedToken(ev), false, ev);
    }
    assert.equal(eventRequiresVerifiedToken('nope'), false);
  });

  it('a verified token binds the row to the real account', () => {
    const d = auditIdentity('login_failed', { id: 'uid-1', email: 'real@site.com' }, 'fake@attacker.com');
    assert.equal(d.ok, true);
    assert.equal(d.email, 'real@site.com');
    assert.equal(d.source, 'verified');
    assert.equal(d.actorId, 'uid-1');
  });

  it('the posted email is ignored when the token is verified', () => {
    const d = auditIdentity('delete_blocked', { id: 'uid-2', email: 'boss@site.com' }, 'victim@site.com');
    assert.equal(d.email, 'boss@site.com');
    assert.equal(d.source, 'verified');
  });

  it('login_success without a token is refused', () => {
    assert.equal(auditIdentity('login_success', null, 'any@x.com').ok, false);
    assert.equal(auditIdentity('login_success', undefined, 'any@x.com').ok, false);
    assert.equal(auditIdentity('login_success', 'junk', 'any@x.com').ok, false);
    assert.equal(auditIdentity('login_success', [], 'any@x.com').ok, false);
  });

  it('login_success without an account email is refused', () => {
    assert.equal(auditIdentity('login_success', { id: 'u' }, '').ok, false);
    assert.equal(auditIdentity('login_success', { id: 'u', email: 5 }, '').ok, false);
    assert.equal(auditIdentity('login_success', { id: 'u', email: '' }, '').ok, false);
  });

  it('no token keeps the posted email but marks the row client (untrusted)', () => {
    const d = auditIdentity('site_error', null, 'visitor@x.com');
    assert.equal(d.ok, true);
    assert.equal(d.email, 'visitor@x.com');
    assert.equal(d.source, 'client');
    assert.equal(d.actorId, null);
  });

  it('no token + no email records an anonymous client row', () => {
    const d = auditIdentity('limit_hit', null, '');
    assert.equal(d.ok, true);
    assert.equal(d.email, null);
    assert.equal(d.source, 'client');
  });

  it('broken user objects fail safe (never treated as verified)', () => {
    assert.equal(auditIdentity('site_error', 5, 'a@b.com').source, 'client');
    assert.equal(auditIdentity('site_error', [], 'a@b.com').source, 'client');
    assert.equal(auditIdentity('site_error', 'junk', 'a@b.com').source, 'client');
    assert.equal(auditIdentity('site_error', { email: 'x@y.com' }, 'a@b.com').source, 'client');
  });

  it('verified user with odd email still records the actor id', () => {
    const d = auditIdentity('guard_denied', { id: 'uid-9' }, 'x@y.com');
    assert.equal(d.ok, true);
    assert.equal(d.actorId, 'uid-9');
    assert.equal(d.email, null);
    assert.equal(d.source, 'verified');
  });
});

// ---- 24. Phase 2 static guards: forgery-proof cap, labelled rows ----
describe('phase 2 doors and SQL guards', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const DEL = read('api/admin/delete.js');
  const LOG = read('api/log-event.js');
  const UPLOAD_INTENT = read('api/media/upload-intent.js');
  const UPLOAD_FINALIZE = read('api/media/finalize.js');
  const ADMINJS = read('admin/js/admin.js');
  const LOGIN = read('admin/login.html');
  const AUDIT = read('supabase/audit.sql');
  const P2 = read('supabase/phase2_audit_integrity.sql');

  it('delete door: the durable cap counts only verified success rows', () => {
    assert.ok(DEL.includes(".eq('actor_id', user.id)"), 'cap keyed on actor_id');
    assert.ok(DEL.includes(".eq('success', true)"), 'cap counts successes only');
    assert.ok(!DEL.includes(".eq('email'"), 'cap must not count by email (forgeable)');
    assert.ok(DEL.includes('actor_id: user.id'), 'door rows carry actor_id');
    assert.ok(DEL.includes("source: 'verified'"), 'door rows are labelled verified');
  });

  it('log door: identity binding + login_success gate', () => {
    assert.ok(LOG.includes("'login_success'"), 'event added to the allowlist');
    assert.ok(LOG.includes('auditIdentity('), 'shared identity resolver in use');
    assert.ok(LOG.includes('status(403)'), 'unverified login_success is refused');
    assert.ok(LOG.includes('actor_id: identity.actorId'), 'rows carry actor identity');
    assert.ok(LOG.includes('source: identity.source'), 'rows carry provenance');
  });

  it('upload doors: rows are stamped with verified identity', () => {
    for (const [name, src] of [['upload-intent', UPLOAD_INTENT], ['finalize', UPLOAD_FINALIZE]]) {
      assert.ok(src.includes('actor_id: user.id'), `${name}: rows carry actor_id`);
      assert.ok(src.includes("source: 'verified'"), `${name}: rows are labelled verified`);
    }
  });

  it('admin client: audit calls ride the live session token', () => {
    assert.ok(ADMINJS.includes("headers['Authorization'] = authHeader"), 'token attached to the door call');
    assert.ok(ADMINJS.includes('auth.getSession'), 'token read from the live session');
  });

  it('login page: successful sign-ins are audited', () => {
    assert.ok(LOGIN.includes("audit('login_success', email, true)"));
  });

  it('audit.sql + delta: identity columns exist, RPC stays client-only', () => {
    assert.ok(AUDIT.includes('actor_id text'), 'canonical table has actor_id');
    assert.ok(AUDIT.includes('source text'), 'canonical table has source');
    assert.ok(AUDIT.includes('admin_audit_actor_created_idx'), 'cap index in canonical');
    assert.ok(AUDIT.includes("nullif(p_detail, ''), 'client'"), 'canonical RPC labels rows client');
    assert.ok(P2.includes('add column if not exists actor_id'), 'delta adds actor_id');
    assert.ok(P2.includes('add column if not exists source'), 'delta adds source');
    assert.ok(P2.includes('admin_audit_actor_created_idx'), 'delta adds the cap index');
    assert.ok(P2.includes("'client'"), 'delta RPC labels rows client');
    assert.ok(!P2.includes('login_success'), 'RPC must never accept login_success (no caller to verify)');
    assert.ok(P2.includes('cron.schedule'), 'retention scheduled');
    assert.ok(P2.includes("interval '30 days'"), 'retention window is 30 days');
  });
});

// ---- 25. Phase 3: signed media doors, SQL policies, body guard ----
describe('phase 3 media SQL and static guards', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const P3 = read('supabase/phase3_inline_media.sql');
  const SCHEMA = read('supabase/schema.sql');
  const RLS = read('supabase/rls.sql');
  const STORAGE = read('supabase/storage.sql');
  const HARDENING = read('supabase/hardening.sql');
  const AUDIT = read('supabase/audit.sql');

  it('phase3.sql defines the service-role-only upload intent ledger', () => {
    assert.ok(P3.includes('create table if not exists public.media_upload_intents'));
    assert.ok(P3.includes('user_id text not null references public.users(id)'));
    assert.ok(P3.includes('storage_path text not null unique'));
    assert.ok(P3.includes("check (status in ('pending', 'processing', 'finalized', 'rejected', 'expired'))"));
    assert.ok(P3.includes('result jsonb'));
    assert.ok(P3.includes('alter table public.media_upload_intents enable row level security;'));
    assert.ok(P3.includes('revoke all on table public.media_upload_intents from public, anon, authenticated;'));
    assert.ok(P3.includes('media_upload_intents_user_created_idx'));
    assert.ok(P3.includes('media_upload_intents_status_expires_idx'));
    assert.ok(!/create policy[^;]*media_upload_intents/.test(P3), 'intent ledger has zero browser policies');
    assert.ok(P3.includes('drop policy if exists "staff_insert_media"') && P3.includes('drop policy if exists "staff_update_media"'));
    assert.ok(P3.includes('create policy "staff_read_media" on public.media for select using (public.is_staff())'));
    assert.ok(!/create policy\s+"staff_(insert|update)_media"/.test(P3), 'no browser media writes');
  });

  it('phase3.sql removes browser Storage writes and hides incoming/', () => {
    assert.ok(P3.includes('drop policy if exists "staff_upload" on storage.objects'));
    assert.ok(P3.includes('drop policy if exists "staff_update" on storage.objects'));
    assert.ok(/create policy "public_read" on storage\.objects for select\s+using \(bucket_id = 'minimsaah-media' and name not like 'incoming\/%'\)/i.test(P3));
    assert.ok(!/create policy\s+"staff_(upload|update)"/i.test(P3));
    assert.ok(!/create policy\s+"staff_(upload|update)"/i.test(STORAGE));
  });

  it('guard_article_body enforces 100k chars and 30 figure lines, covers loose URLs', () => {
    assert.ok(P3.includes('create or replace function public.guard_article_body()'));
    assert.ok(P3.includes('body_max constant integer := 100000;'));
    assert.ok(P3.includes('figure_limit constant integer := 30;'));
    assert.ok(P3.includes("like '![%'"), 'counts markdown figure lines');
    assert.ok(P3.includes('regexp_split_to_table(NEW.body'), 'line-by-line count');
    assert.ok(P3.includes("raise exception 'body too long'"));
    assert.ok(P3.includes("raise exception 'too many inline figures'"));
    assert.ok(P3.includes('create trigger guard_article_body'));
    assert.ok(P3.includes('before insert or update of body on public.articles'));
  });

  it('canonical schema, rls, storage and hardening match the phase3 state', () => {
    assert.ok(SCHEMA.includes('media_upload_intents'), 'schema creates the intents table');
    assert.ok(RLS.includes('alter table public.media_upload_intents enable row level security'));
    assert.ok(RLS.includes('revoke all on table public.media_upload_intents from public, anon, authenticated'));
    assert.ok(RLS.includes('create policy "staff_read_media" on public.media for select using (public.is_staff())'));
    assert.ok(!/create policy\s+"staff_(insert|update)_media"/.test(RLS), 'canonical rls has no media write policy');
    assert.ok(RLS.includes('create or replace function public.guard_article_body()'));
    assert.ok(RLS.includes('body_max constant integer := 100000;'));
    assert.ok(RLS.includes('figure_limit constant integer := 30;'));
    assert.ok(RLS.includes('create trigger guard_article_body before insert or update of body on public.articles'));
    assert.ok(STORAGE.includes("bucket_id = 'minimsaah-media' and name not like 'incoming/%'"));
    assert.ok(STORAGE.includes('drop policy if exists "staff_upload"') && STORAGE.includes('drop policy if exists "staff_update"'));

    assert.ok(HARDENING.includes("'media_upload_intents'"), 'intents table included in RLS arrays');
    assert.ok(HARDENING.includes('MEDIA-WRITE-POLICY'), 'hardening rejects browser media writes');
    assert.ok(HARDENING.includes('INTENTS-POLICY'), 'hardening rejects intent policies');
    assert.ok(HARDENING.includes('INTENTS-GRANT'), 'hardening rejects browser intent grants');
    assert.ok(HARDENING.includes('STORAGE-WRITE-POLICY'), 'hardening rejects storage write policies');
    assert.ok(HARDENING.includes('STORAGE-INCOMING-PUBLIC'), 'hardening requires private incoming prefix');
    assert.ok(HARDENING.includes('guard_article_body'), 'hardening requires body guard trigger');
    assert.ok(!HARDENING.includes('MEDIA-INSERT-UNBOUND'), 'old bound-insert check removed');
    assert.ok(AUDIT.includes("'upload_approved'") && AUDIT.includes("'upload_rejected'"), 'audit allow-list unchanged');
  });
});
