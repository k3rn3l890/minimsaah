/**
 * MINIMSAAH — app.js
 * Hydrates minimsaah_v1/index.html with live data from Supabase direct.
 * Supabase is the sole backend (Render retired). No legacy REST fallback.
 * When Supabase is not configured, hydrators show their empty state.
 */
(function () {
  var API = (window.__API_BASE__ || '');

  function useSupabase() {
    return window.SupabaseDB && window.SupabaseDB.isEnabled();
  }

  // Map Supabase snake_case rows to the camelCase fields templates use.
  // Same pattern as admin.js normRow: keeps both key styles so every
  // existing read (a.coverImage, v.viewCount, …) works unchanged.
  function normRow(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    var o = {};
    for (var k in r) {
      o[k] = r[k];
      var ck = k.replace(/_([a-z])/g, function (m, c) { return c.toUpperCase(); });
      if (ck !== k && o[ck] === undefined) o[ck] = r[k];
    }
    return o;
  }

  async function fetchSupabase(table, opts) {
    opts = opts || {};
    try {
      var sb = window.SupabaseDB.client();
      if (!sb) return null;
      var q = sb.from(table).select(opts.select || '*');
      if (opts.status) q = q.eq('status', opts.status);
      if (opts.active !== undefined) q = q.eq('active', opts.active);
      if (opts.category) q = q.eq('category', opts.category);
      if (opts.orderBy) q = q.order(opts.orderBy, { ascending: false });
      else if (table !== 'tickers') q = q.order('published_at', { ascending: false });
      else q = q.order('priority', { ascending: false });
      if (opts.limit) q = q.limit(opts.limit);
      var res = await q;
      if (res.error) throw new Error(res.error.message);
      var items = (res.data || []).map(normRow);
      return { items: items, meta: { total: items.length, page: 1, limit: opts.limit || 10, totalPages: 1 } };
    } catch (e) {
      console.warn('[MINIMSAAH] supabase fetch failed', table, e.message);
      return null;
    }
  }

  function qs(sel, ctx) { return (ctx || document).querySelector(sel); }
  function qsa(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }

  async function fetchJSON(path) {
    // Legacy REST door retired: fail closed when no explicit API base is
    // configured. Never fetch a same-origin guess (would 404 + waste).
    if (!API) return null;
    try {
      var res = await fetch(API + path, { headers: { 'Content-Type': 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      console.warn('[MINIMSAAH] fetch failed', path, e.message);
      return null;
    }
  }

  function fmtDate(d) {
    try {
      var date = new Date(d);
      return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch { return d; }
  }

  function readingTimeLabel(n) { return (n || 5) + ' min read'; }

  // Featured rows first, then newest date, empty dates last.
  // Home only takes 3, so we fetch extra and slice after sorting —
  // a featured item is never stuck in 4th place off-screen.
  function sortFeaturedFirst(items) {
    return (items || []).slice().sort(function (a, b) {
      var fa = !!(a && a.featured), fb = !!(b && b.featured);
      if (fa !== fb) return fa ? -1 : 1;
      var ta = a && (a.publishedAt || a.createdAt) ? Date.parse(a.publishedAt || a.createdAt) : NaN;
      var tb = b && (b.publishedAt || b.createdAt) ? Date.parse(b.publishedAt || b.createdAt) : NaN;
      if (isNaN(ta) && isNaN(tb)) return 0;
      if (isNaN(ta)) return 1;
      if (isNaN(tb)) return -1;
      return tb - ta;
    });
  }

  function escapeHtml(s) {
    if (!s) return '';
    return s.replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); });
  }

  function thumbForVideo(v) {
    if (window.MinimsaahMedia) return window.MinimsaahMedia.coverFor(v, 'video');
    if (window.MinimsaahEmbeds) return window.MinimsaahEmbeds.thumbnailUrl(v);
    return v.thumbnail || v.coverImage || '';
  }

  // Real cover when one exists, branded fallback otherwise. Keeps home cards
  // honest when a story has no photo instead of leaving a stale demo image.
  function coverFor(row, type) {
    if (window.MinimsaahMedia) return window.MinimsaahMedia.coverFor(row, type);
    return (row && (row.coverImage || row.thumbnail)) || '';
  }

  // ─── Live zones: shimmer until truth, never demo ────────────────
  // Each dynamic home section is wrapped at runtime: a shimmer veil covers
  // it while live data loads, then content fades in. On failure a small
  // note + Try Again shows instead of stale demo. Text stays in the HTML
  // for crawlers and no-JS readers (see noscript rule); eyes never see it.
  var ZONE_TIMEOUT = 8000;
  var zoneRetry = {};
  var titlesReady = null;
  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error('zone timeout')); }, ms || ZONE_TIMEOUT);
    })]);
  }
  // ─── Cache-first paints (no stale flash) ───────────────────────
  // Last-known-good data for every section lives in localStorage. On
  // load the cache paints at once, then the network check runs: same
  // data → skip (no image reloads, no player rewires), changed →
  // repaint and refresh the cache. If the network is down, cached
  // visitors keep real content instead of stale defaults or errors.
  var CACHE_PREFIX = 'mscache:';
  function loadCache(key) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function saveCache(key, data) {
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(data)); } catch (e) {}
  }
  function sameData(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  }
  function armZone(id, retryFn) {
    var sec = document.getElementById(id);
    if (!sec) return null;
    if (retryFn) zoneRetry[id] = retryFn;
    if (sec.getAttribute('data-live-armed')) return sec;
    sec.setAttribute('data-live-armed', '1');
    sec.setAttribute('data-live-zone', '');
    var wrap = document.createElement('div');
    wrap.className = 'live-content';
    while (sec.firstChild) wrap.appendChild(sec.firstChild);
    sec.appendChild(wrap);
    var veil = document.createElement('div');
    veil.className = 'live-veil';
    veil.setAttribute('aria-hidden', 'true');
    sec.appendChild(veil);
    var err = document.createElement('div');
    err.className = 'live-err';
    var msg = document.createElement('p');
    msg.className = 'text-sm text-gray-400';
    msg.textContent = 'Could not load this section.';
    err.appendChild(msg);
    var btn = document.createElement('button');
    btn.textContent = 'Try Again';
    btn.className = 'bg-[#E63946] hover:bg-[#c53030] text-white text-xs font-mono tracking-widest uppercase px-5 py-3 min-h-[44px] rounded-sm transition-colors touch-manipulation';
    btn.addEventListener('click', function () {
      var fn = zoneRetry[id];
      if (fn) fn();
    });
    err.appendChild(btn);
    sec.appendChild(err);
    sec.setAttribute('data-live', 'waiting');
    return sec;
  }
  function zoneReady(id) {
    var sec = document.getElementById(id);
    if (!sec) return;
    sec.setAttribute('data-live', 'ready');
    try { if (window.ScrollTrigger) setTimeout(function () { window.ScrollTrigger.refresh(); }, 80); } catch (e) {}
  }
  // Reveal only after section titles have settled, so headings never swap visibly.
  function titlesThenReady(id) {
    try {
      Promise.resolve(titlesReady).then(function () { zoneReady(id); });
    } catch (e) { zoneReady(id); }
  }
  function zoneFail(id) {
    var sec = document.getElementById(id);
    if (!sec) return;
    sec.setAttribute('data-live', 'failed');
    try { if (window.ScrollTrigger) setTimeout(function () { window.ScrollTrigger.refresh(); }, 80); } catch (e) {}
  }
  // Swap an image without a pop: new photo fades in only when loaded.
  function setLiveImg(img, src, alt) {
    if (!img || !src) return;
    try {
      img.classList.add('live-img', 'is-loading');
      if (alt) img.alt = alt;
      var done = function () { try { img.classList.remove('is-loading'); } catch (e) {} };
      img.onload = done;
      img.onerror = done;
      if (img.getAttribute('src') !== src) img.src = src;
      else done();
    } catch (e) {}
  }

  // Same fade, plus a one-time branded swap if the stored photo 404s.
  function setLiveCover(img, row, type, alt) {
    var src = coverFor(row, type);
    if (!img || !src) return;
    setLiveImg(img, src, alt);
    try {
      if (window.MinimsaahMedia) window.MinimsaahMedia.applyFallback(img, type);
    } catch (e) {}
  }

  // ─── Hydrate Hero (featured article) ─────────────────────────────
  function applyHero(data) {
    var a = data.items[0];
    var heroTitle = qs('#hero-title');
    var heroDeck = qs('#hero-deck');
    var heroBadge = qs('#hero-badge');
    var heroMeta = qs('#hero-meta');
    var heroCta = qs('#hero-cta');
    var heroImg = qs('#hero-img');

    if (heroTitle) {
      heroTitle.textContent = a.title;
      heroTitle.style.cursor = 'pointer';
      // Wire once, read the target on click. Later paints only refresh
      // the attribute — never a stack of listeners.
      if (heroTitle.getAttribute('data-hero-wired') !== '1') {
        heroTitle.setAttribute('data-hero-wired', '1');
        heroTitle.addEventListener('click', function () { location.href = heroTitle.getAttribute('data-hero-url'); });
      }
      heroTitle.setAttribute('data-hero-url', '/article.html?slug=' + encodeURIComponent(a.slug));
    }
    if (heroDeck && a.excerpt) heroDeck.textContent = a.excerpt;
    if (heroBadge) {
      // update badge text to category
      var cat = heroBadge.querySelector('span');
      if (cat) cat.textContent = (a.category || 'Exclusive').toUpperCase();
      // update time
      var time = heroBadge.querySelectorAll('span')[1];
      if (time && a.publishedAt) time.textContent = fmtDate(a.publishedAt);
    }
    if (heroMeta) {
      heroMeta.innerHTML = '<span class="text-xs font-mono text-gray-400">By <span class="text-white">' + escapeHtml((a.author && (a.author.firstName + ' ' + a.author.lastName)) || 'MINIMSAAH') + '</span></span><span class="w-1 h-1 rounded-full bg-[#E63946]"></span><span class="text-xs font-mono text-gray-500">' + escapeHtml(readingTimeLabel(a.readingTime)) + '</span>';
    }
    if (heroCta) heroCta.href = '/article.html?slug=' + encodeURIComponent(a.slug);
    if (heroImg) setLiveCover(heroImg, a, 'article', a.title);
    // Secondary story (same hydrate pattern as side cards). Honest empty
    // state: hide the block when there is no second story instead of
    // leaving a placeholder that links nowhere.
    var sec = qs('#hero-secondary a.group\\/secgroup');
    var second = data.items[1];
    if (sec && second) {
      var secImg = sec.querySelector('img');
      if (secImg) setLiveCover(secImg, second, 'article', second.title);
      var secCat = sec.querySelector('span');
      if (secCat) secCat.textContent = (second.category || 'Feature').replace(/_/g, ' ').toUpperCase();
      var secTitle = sec.querySelector('h3');
      if (secTitle) secTitle.textContent = second.title;
      var secSpans = sec.querySelectorAll('span');
      var secMeta = secSpans[secSpans.length - 1];
      if (secMeta) secMeta.textContent = readingTimeLabel(second.readingTime);
      sec.href = '/article.html?slug=' + encodeURIComponent(second.slug);
    } else if (!second) {
      var secWrap = qs('#hero-secondary');
      if (secWrap) secWrap.style.display = 'none';
    }
    titlesThenReady('hero');
    // refresh ScrollTrigger if present
    if (window.ScrollTrigger) setTimeout(function () { window.ScrollTrigger.refresh(); }, 80);
  }

  async function hydrateHero() {
    var cached = loadCache('hero');
    if (cached && cached.items && cached.items.length) {
      try { applyHero(cached); } catch (e) {}
    } else if (!armZone('hero', hydrateHero)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('articles', { status: 'PUBLISHED', limit: 2, orderBy: 'published_at' })
        : fetchJSON('/articles?status=PUBLISHED&limit=2'));
      if (!data || !data.items || !data.items.length) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyHero(data); } catch (e) {}
        saveCache('hero', data);
      }
    } catch (e) { if (!cached) zoneFail('hero'); }
  }

  // ─── Hydrate Featured Section ────────────────────────────────────
  function applyFeatured(data) {
    try {
      var section = qs('#featured');
      if (!section) throw new Error('missing');
      var featured = data.items[0];
      var sides = data.items.slice(1, 4);

      var grid = section.querySelector('.grid');
      if (!grid) throw new Error('missing');

      // Large card (first col)
      var large = grid.children[0];
      if (large && featured) {
        var img = large.querySelector('img');
        if (img) setLiveCover(img, featured, 'article', featured.title);
        var h3 = large.querySelector('h3');
        if (h3) { h3.textContent = featured.title; large.style.cursor = 'pointer'; }
        var p = large.querySelector('p.text-gray-400');
        if (p && featured.excerpt) p.textContent = featured.excerpt;
        large.onclick = function () { location.href = '/article.html?slug=' + encodeURIComponent(featured.slug); };
      }

      // Side cards
      var sideContainer = grid.children[1];
      if (sideContainer && sides.length) {
        var cards = qsa('a.group\\/card', sideContainer);
        sides.forEach(function (art, i) {
          var card = cards[i];
          if (!card) return;
          var img = card.querySelector('img');
          if (img) setLiveCover(img, art, 'article', art.title);
          var h4 = card.querySelector('h4');
          if (h4) h4.textContent = art.title;
          var cat = card.querySelector('span.text-\\[10px\\]');
          if (cat) cat.textContent = (art.category || '').replace(/_/g, ' ');
          var meta = card.querySelector('p.text-xs');
          if (meta) meta.textContent = readingTimeLabel(art.readingTime) + ' • ' + fmtDate(art.publishedAt);
          card.href = '/article.html?slug=' + encodeURIComponent(art.slug);
        });
      }
      titlesThenReady('featured');
    } catch (e) { zoneFail('featured'); }
  }

  async function hydrateFeatured() {
    var cached = loadCache('featured');
    if (cached && cached.items && cached.items.length >= 2) {
      try { applyFeatured(cached); } catch (e) {}
    } else if (!armZone('featured', hydrateFeatured)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('articles', { status: 'PUBLISHED', limit: 4, orderBy: 'published_at' })
        : fetchJSON('/articles?status=PUBLISHED&limit=4'));
      if (!data || !data.items || data.items.length < 2) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyFeatured(data); } catch (e) {}
        saveCache('featured', data);
      }
    } catch (e) { if (!cached) zoneFail('featured'); }
  }

  // ─── Hydrate Video Stories (Docs-style grid) ────────────────────
  function applyVideos(data) {
    try {
      var section = qs('#videos');
      if (!section) throw new Error('missing');
      var videos = sortFeaturedFirst(data.items);
      var cards = qsa('#videos .grid > a', document);
      videos.slice(0, cards.length).forEach(function (v, idx) {
        try {
          var card = cards[idx];
          if (!card) return;
          var slug = null;
          try { slug = encodeURIComponent(String(v.slug || v.id || '')); } catch (e) { slug = ''; }
          if (!slug) return;
          var img = card.querySelector('img');
          if (img) setLiveCover(img, v, 'video', v.title);
          var label = card.querySelector('span.text-\\[10px\\]');
          if (label) {
            var durTxt = '';
            if (v.duration) durTxt = ' • ' + Math.floor(v.duration / 60) + ':' + String(v.duration % 60).padStart(2, '0');
            label.textContent = ((v.category || 'Feature').replace(/_/g, ' ')) + durTxt;
          }
          var h3 = card.querySelector('h3');
          if (h3) h3.textContent = v.title;
          var p = card.querySelector('p');
          if (p && v.description) p.textContent = v.description;
          // Non-YouTube goes straight to the social video (new tab). YouTube stays in-site.
          var vprov = (window.MinimsaahEmbeds && window.MinimsaahEmbeds.detectProvider(v.videoUrl)) || 'unknown';
          var vout = (window.MinimsaahEmbeds && window.MinimsaahEmbeds.cleanVideoUrl(v.videoUrl)) || v.videoUrl || '';
          if (vprov !== 'youtube' && vprov !== 'unknown' && vout) {
            card.href = vout;
            card.setAttribute('target', '_blank');
            card.setAttribute('rel', 'noopener');
          } else {
            card.href = '/video.html?slug=' + slug;
            var play = card.querySelector('[data-play]');
            if (play && v.videoUrl) {
              play.setAttribute('data-video-url', v.videoUrl);
              play.setAttribute('data-title', v.title || '');
              play.setAttribute('data-thumb', thumbForVideo(v) || '');
              try { play.setAttribute('aria-label', 'Play ' + String(v.title || 'this video').slice(0, 100)); } catch (e) {}
              if (v.embedUrl) play.setAttribute('data-embed-url', v.embedUrl);
              // Wire once. Later paints only refresh the attributes above,
              // so the player always opens the newest link and repaints
              // never stack click handlers.
              if (play.getAttribute('data-play-wired') !== '1') {
                play.setAttribute('data-play-wired', '1');
                play.addEventListener('click', function (e) {
                  e.preventDefault();
                  e.stopPropagation();
                  window.MinimsaahPlayer && window.MinimsaahPlayer.open({
                    videoUrl: play.getAttribute('data-video-url'),
                    embedUrl: play.getAttribute('data-embed-url'),
                    title: play.getAttribute('data-title'),
                    thumbnail: play.getAttribute('data-thumb')
                  });
                });
              }
            }
          }
        } catch (cardErr) {
          try { console.warn('[home videos] skip bad row', v && (v.id || v.slug)); } catch (_) {}
        }
      });
      titlesThenReady('videos');
    } catch (e) { zoneFail('videos'); }
  }

  async function hydrateVideos() {
    var cached = loadCache('videos');
    if (cached && cached.items && cached.items.length) {
      try { applyVideos(cached); } catch (e) {}
    } else if (!armZone('videos', hydrateVideos)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('videos', { status: 'PUBLISHED', limit: 20, orderBy: 'published_at' })
        : fetchJSON('/videos?status=PUBLISHED&limit=20'));
      if (!data || !data.items || !data.items.length) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyVideos(data); } catch (e) {}
        saveCache('videos', data);
      }
    } catch (e) { if (!cached) zoneFail('videos'); }
  }

  // ─── Hydrate Documentaries ──────────────────────────────────────
  function applyDocs(data) {
    try {
      var section = qs('#docs');
      if (!section) throw new Error('missing');
      var docs = sortFeaturedFirst(data.items);
      var cards = qsa('#docs .grid > a', document);
      docs.forEach(function (d, i) {
        var card = cards[i];
        if (!card) return;
        var img = card.querySelector('img');
        if (img) setLiveCover(img, d, 'documentary', d.title);
        var h3 = card.querySelector('h3');
        if (h3) h3.textContent = d.title;
        var meta = card.querySelector('span.text-\\[10px\\]');
        if (meta) meta.textContent = 'Documentary • ' + (d.duration ? Math.floor(d.duration/60) + ' min' : '');
        var p = card.querySelector('p');
        if (p && d.description) p.textContent = d.description;
        // Non-YouTube goes straight to the social video (new tab). YouTube stays in-site.
        var dprov = (window.MinimsaahEmbeds && window.MinimsaahEmbeds.detectProvider(d.videoUrl)) || 'unknown';
        var dout = (window.MinimsaahEmbeds && window.MinimsaahEmbeds.cleanVideoUrl(d.videoUrl)) || d.videoUrl || '';
        if (dprov !== 'youtube' && dprov !== 'unknown' && dout) {
          card.href = dout;
          card.setAttribute('target', '_blank');
          card.setAttribute('rel', 'noopener');
        } else {
          card.href = '/documentary.html?slug=' + encodeURIComponent(d.slug);
          // play overlay should open player modal, not navigate
          var playBtn = card.querySelector('.rounded-full');
          if (playBtn && d.videoUrl) {
            playBtn.setAttribute('data-video-url', d.videoUrl);
            try { playBtn.setAttribute('aria-label', 'Play ' + String(d.title || 'this documentary').slice(0, 100)); } catch (e) {}
            if (d.embedUrl) playBtn.setAttribute('data-embed-url', d.embedUrl);
            // Wire once. Later paints only refresh the attributes above.
            if (playBtn.getAttribute('data-play-wired') !== '1') {
              playBtn.setAttribute('data-play-wired', '1');
              playBtn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                window.MinimsaahPlayer && window.MinimsaahPlayer.open({ videoUrl: playBtn.getAttribute('data-video-url'), embedUrl: playBtn.getAttribute('data-embed-url') });
              });
            }
          }
        }
      });
      titlesThenReady('docs');
    } catch (e) { zoneFail('docs'); }
  }

  async function hydrateDocs() {
    var cached = loadCache('docs');
    if (cached && cached.items && cached.items.length) {
      try { applyDocs(cached); } catch (e) {}
    } else if (!armZone('docs', hydrateDocs)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('documentaries', { status: 'PUBLISHED', limit: 20, orderBy: 'published_at' })
        : fetchJSON('/documentaries?status=PUBLISHED&limit=20'));
      if (!data || !data.items || !data.items.length) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyDocs(data); } catch (e) {}
        saveCache('docs', data);
      }
    } catch (e) { if (!cached) zoneFail('docs'); }
  }

  // ─── Hydrate News ───────────────────────────────────────────────
  function applyNews(data) {
    try {
      var section = qs('#news');
      if (!section) throw new Error('missing');
      var items = data.items;
      var cards = qsa('#news .grid > a', document);
      // first card spans 2 cols, rest singles
      items.slice(0, cards.length).forEach(function (art, i) {
        var card = cards[i];
        if (!card) return;
        var img = card.querySelector('img');
        if (img) setLiveCover(img, art, 'article', art.title);
        var h3 = card.querySelector('h3');
        if (h3) h3.textContent = art.title;
        var cat = card.querySelector('span.text-\\[10px\\]');
        if (cat) cat.textContent = (art.category || 'Feature').replace(/_/g, ' ');
        // find meta span with "min read"
        var metas = card.querySelectorAll('span');
        metas.forEach(function (sp) {
          if (sp.textContent.indexOf('min read') !== -1) sp.textContent = readingTimeLabel(art.readingTime) + ' • ' + fmtDate(art.publishedAt);
        });
        card.href = '/article.html?slug=' + encodeURIComponent(art.slug);
      });
      titlesThenReady('news');
    } catch (e) { zoneFail('news'); }
  }

  async function hydrateNews() {
    var cached = loadCache('news');
    if (cached && cached.items && cached.items.length) {
      try { applyNews(cached); } catch (e) {}
    } else if (!armZone('news', hydrateNews)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('articles', { status: 'PUBLISHED', limit: 6, orderBy: 'published_at' })
        : fetchJSON('/articles?status=PUBLISHED&limit=6'));
      if (!data || !data.items || !data.items.length) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyNews(data); } catch (e) {}
        saveCache('news', data);
      }
    } catch (e) { if (!cached) zoneFail('news'); }
  }

  // ─── Hydrate Events ─────────────────────────────────────────────
  function applyEvents(data) {
    try {
      var section = qs('#events');
      if (!section) throw new Error('missing');
      var evs = data.items;
      var rows = qsa('#events .flex.flex-col > a', document);
      evs.forEach(function (ev, i) {
        var row = rows[i];
        if (!row) return;
        var day = row.querySelector('div.shrink-0 span');
        var mon = row.querySelector('span.text-\\[10px\\]');
        if (day) day.textContent = new Date(ev.date).getDate();
        if (mon) mon.textContent = new Date(ev.date).toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
        var h3 = row.querySelector('h3');
        if (h3) h3.textContent = ev.title;
        var p = row.querySelector('p.text-gray-500');
        if (p && ev.description) p.textContent = ev.description;
        var loc = row.querySelector('p.text-\\[10px\\].text-gray-600');
        if (loc) loc.textContent = (ev.location || ev.venue || '') + ' • ' + fmtDate(ev.date);
        row.href = '/event.html?slug=' + encodeURIComponent(ev.slug);
      });
      titlesThenReady('events');
    } catch (e) { zoneFail('events'); }
  }

  async function hydrateEvents() {
    var cached = loadCache('events');
    if (cached && cached.items && cached.items.length) {
      try { applyEvents(cached); } catch (e) {}
    } else if (!armZone('events', hydrateEvents)) return;
    try {
      var data = await withTimeout(useSupabase()
        ? fetchSupabase('events', { status: 'PUBLISHED', limit: 3, orderBy: 'date' })
        : fetchJSON('/events?status=PUBLISHED&limit=3'));
      if (!data || !data.items || !data.items.length) throw new Error('empty');
      if (!sameData(data, cached)) {
        try { applyEvents(data); } catch (e) {}
        saveCache('events', data);
      }
    } catch (e) { if (!cached) zoneFail('events'); }
  }

  // ─── Hydrate Partners strip ───────────────────────────────────
  // Shown sponsors from DB (max 12). If DB is empty/offline, the static
  // fallback logos in the HTML keep showing — never an empty strip.
  // Intrinsic sizes for built-in partner SVGs, used when a sponsor row has
  // no stored dimensions yet (legacy cache or before the SQL migration).
  var SPONSOR_LOGO_DIMS = {
    '/assets/img/partners/nike.svg': [79, 28],
    '/assets/img/partners/adidas.svg': [41, 28],
    '/assets/img/partners/puma.svg': [90, 28],
    '/assets/img/partners/fila.svg': [83, 28],
    '/assets/img/partners/under-armour.svg': [48, 28],
  };

  function sponsorLogoDims(v, logo) {
    var w = parseInt(v && (v.logoWidth != null ? v.logoWidth : v.logo_width), 10);
    var h = parseInt(v && (v.logoHeight != null ? v.logoHeight : v.logo_height), 10);
    if (w > 0 && h > 0) return [w, h];
    var known = SPONSOR_LOGO_DIMS[logo];
    if (known) return known;
    return [120, 28];
  }

  function sponsorChip(v, hideFromReader) {
    var name = (v && v.name) || 'Partner';
    var logo = (v && (v.logoUrl || v.logo_url)) || '';
    var span = document.createElement('span');
    span.className = 'shrink-0 bg-white rounded-sm px-5 py-2.5 flex items-center';
    if (hideFromReader) span.setAttribute('aria-hidden', 'true');
    if (logo) {
      var img = document.createElement('img');
      var dims = sponsorLogoDims(v, logo);
      img.setAttribute('width', String(dims[0]));
      img.setAttribute('height', String(dims[1]));
      img.src = logo;
      img.alt = hideFromReader ? '' : name;
      img.setAttribute('loading', 'lazy');
      img.className = 'h-7 w-auto';
      img.onerror = function () {
        span.textContent = hideFromReader ? '' : name;
        span.className += ' font-[Space_Grotesk,sans-serif] text-sm text-gray-800';
      };
      span.appendChild(img);
    } else {
      span.textContent = hideFromReader ? '' : name;
      span.className += ' font-[Space_Grotesk,sans-serif] text-sm text-gray-800';
    }
    return span;
  }

  function applySponsors(items) {
    var track = qs('#sponsor-track');
    if (!track) return;
    track.innerHTML = '';
    // 4 identical copies (2 twin halves) so the strip stays wider
    // than big screens — no black tail, endless loop, no jump.
    for (var copy = 0; copy < 4; copy++) {
      items.forEach(function (v) {
        try { track.appendChild(sponsorChip(v, copy > 0)); } catch (e) {}
      });
    }
  }

  async function hydrateSponsors() {
    var track = qs('#sponsor-track');
    if (!track || !useSupabase()) return;
    var cached = loadCache('sponsors');
    if (cached && cached.length) {
      try { applySponsors(cached); } catch (e) {}
    }
    try {
      var sb = window.SupabaseDB.client();
      if (!sb) return;
      var r = await sb.from('sponsors').select('*').eq('active', true).order('priority', { ascending: false }).limit(12);
      if (r.error || !r.data || !r.data.length) return;
      var items = r.data.map(normRow).slice(0, 12);
      if (sameData(items, cached)) return;
      try { applySponsors(items); } catch (e) {}
      saveCache('sponsors', items);
    } catch (e) {
      console.warn('[MINIMSAAH] sponsors using static fallback');
    }
  }

  // ─── Hydrate section titles (boss-editable) ───────────────────
  // Reads site_settings once. Missing/odd values keep the fixed words.
  var TITLE_IDS = {
    section_featured: 'title-featured',
    section_videos: 'title-videos',
    section_docs: 'title-docs',
    section_news: 'title-news',
    section_events: 'title-events',
    section_partners: 'title-partners',
  };

  function applyTitles(map) {
    Object.keys(TITLE_IDS).forEach(function (key) {
      try {
        if (!map || typeof map[key] !== 'string') return;
        var v = map[key].replace(/[<>"']/g, '').trim().replace(/\s+/g, ' ').slice(0, 40);
        if (!v) return;
        var el = document.getElementById(TITLE_IDS[key]);
        if (el) el.textContent = v;
      } catch (e) {}
    });
  }

  async function hydrateTitles() {
    if (!useSupabase()) return;
    var cached = loadCache('titles');
    if (cached) { try { applyTitles(cached); } catch (e) {} }
    try {
      var sb = window.SupabaseDB.client();
      if (!sb) return;
      var r = await sb.from('site_settings').select('key,value').in('key', Object.keys(TITLE_IDS));
      if (r.error || !r.data) return;
      var map = {};
      r.data.forEach(function (row) {
        if (!row || typeof row.key !== 'string' || typeof row.value !== 'string') return;
        map[row.key] = row.value;
      });
      if (sameData(map, cached)) return;
      try { applyTitles(map); } catch (e) {}
      saveCache('titles', map);
    } catch (e) {
      console.warn('[MINIMSAAH] titles using fixed words');
    }
  }

  // ─── Hydrate About Me section (boss-editable) ──────────────────
  // Same site_settings store. Missing/empty values keep the static copy,
  // so the section can never render blank.
  var ABOUT_IDS = {
    about_heading: { id: 'about-heading', max: 60 },
    about_para1: { id: 'about-para-1', max: 600 },
    about_para2: { id: 'about-para-2', max: 600 },
    about_stat_1_value: { id: 'about-stat-1-value', max: 12 },
    about_stat_1_label: { id: 'about-stat-1-label', max: 30 },
    about_stat_2_value: { id: 'about-stat-2-value', max: 12 },
    about_stat_2_label: { id: 'about-stat-2-label', max: 30 },
    about_stat_3_value: { id: 'about-stat-3-value', max: 12 },
    about_stat_3_label: { id: 'about-stat-3-label', max: 30 },
    about_stat_4_value: { id: 'about-stat-4-value', max: 12 },
    about_stat_4_label: { id: 'about-stat-4-label', max: 30 },
  };

  function aboutClean(v, max) {
    v = String(v == null ? '' : v).replace(/[<>"']/g, '').trim().replace(/\s+/g, ' ');
    return v.slice(0, max);
  }

  function applyAbout(vals) {
    try {
      // Text (texts set one by one; empty/missing keys keep the static copy).
      Object.keys(ABOUT_IDS).forEach(function (key) {
        var v = aboutClean(vals[key], ABOUT_IDS[key].max);
        if (!v) return;
        var el = document.getElementById(ABOUT_IDS[key].id);
        if (el) el.textContent = v;
      });
      // Tags: comma list → spans. Rebuild only when at least one valid tag.
      var wrap = document.getElementById('about-tags');
      var tagStr = aboutClean(vals.about_tags, 260);
      if (wrap && tagStr) {
        var parts = tagStr.split(',');
        var tags = [];
        for (var i = 0; i < parts.length && tags.length < 10; i++) {
          var t = aboutClean(parts[i], 40);
          if (t) tags.push(t);
        }
        if (tags.length) {
          wrap.textContent = '';
          tags.forEach(function (t) {
            var s = document.createElement('span');
            s.className = 'text-[10px] font-mono text-gray-500 border border-white/10 px-3 py-1.5 tracking-wider uppercase';
            s.textContent = t;
            wrap.appendChild(s);
          });
        }
      }
      // Portrait: only https:// or same-site /… links — never javascript:.
      // setLiveImg fades the new photo in only once it is fully loaded,
      // so painted content never shows a half-swapped picture.
      var img = document.getElementById('about-img');
      var url = aboutClean(vals.about_image_url, 1000);
      if (img && url && /^(https:\/\/|\/)/i.test(url)) setLiveImg(img, url);
    } catch (e) {
      console.warn('[MINIMSAAH] about using fixed words');
    }
  }

  async function hydrateAbout() {
    if (!useSupabase()) return;
    var cached = loadCache('about');
    if (cached) { try { applyAbout(cached); } catch (e) {} }
    try {
      var sb = window.SupabaseDB.client();
      if (!sb) return;
      var keys = Object.keys(ABOUT_IDS).concat(['about_tags', 'about_image_url']);
      var r = await sb.from('site_settings').select('key,value').in('key', keys);
      if (r.error || !r.data || !r.data.length) return;
      var vals = {};
      r.data.forEach(function (row) {
        if (row && typeof row.key === 'string' && typeof row.value === 'string') vals[row.key] = row.value;
      });
      if (sameData(vals, cached)) return;
      try { applyAbout(vals); } catch (e) {}
      saveCache('about', vals);
    } catch (e) {
      console.warn('[MINIMSAAH] about using fixed words');
    }
  }

  // ─── Fix nav hrefs (remove localhost) ───────────────────────────
  function fixNav() {
    var map = {
      'http://localhost:3001/about': '#about',
      'http://localhost:3001/videos': '#videos',
      'http://localhost:3001/articles': '#news',
      'http://localhost:3001/documentaries': '#docs',
      'http://localhost:3001/events': '#events',
    };
    qsa('a[href^="http://localhost:3001"]').forEach(function (a) {
      var h = a.getAttribute('href');
      if (map[h]) a.setAttribute('href', map[h]);
      // drawer links also
      if (h && h.indexOf('/videos') !== -1) a.addEventListener('click', function (e) { e.preventDefault(); document.querySelector('#videos') && document.querySelector('#videos').scrollIntoView({ behavior: 'smooth' }); });
    });
  }

  // ─── Init ────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', function () {
    fixNav();
    // Titles settle first so section reveals never swap headings visibly.
    try { titlesReady = hydrateTitles(); } catch (e) { titlesReady = null; }
    try { hydrateAbout(); } catch (e) {}
    hydrateHero();
    hydrateFeatured();
    hydrateVideos();
    hydrateDocs();
    hydrateNews();
    hydrateEvents();
    hydrateSponsors();

    // Expose for manual refresh
    window.MinimsaahHydrate = {
      titles: hydrateTitles,
      about: hydrateAbout,
      hero: hydrateHero,
      featured: hydrateFeatured,
      videos: hydrateVideos,
      docs: hydrateDocs,
      news: hydrateNews,
      events: hydrateEvents,
      sponsors: hydrateSponsors,
    };
  });
})();
