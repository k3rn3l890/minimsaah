/**
 * MINIMSAAH — search.js
 * Multi-entity search across articles, videos, documentaries and events.
 * Public (PUBLISHED only) reads through Supabase direct with the anon key.
 * Recent searches kept in localStorage. Pure functions where possible.
 * Follows the same conventions as lib.js: snake_case DB, camelCase JS,
 * fixed error words, no raw database errors to the client.
 */
(function (global) {
  var TABLES = ['articles', 'videos', 'documentaries', 'events'];

  // Map table name to the text columns we search inside.
  var TEXT_COLUMNS = {
    articles: ['title', 'excerpt', 'body'],
    videos: ['title', 'description'],
    documentaries: ['title', 'description'],
    events: ['title', 'description'],
  };

  // Type label shown on each result card.
  var TYPE_LABEL = {
    articles: 'Article',
    videos: 'Video',
    documentaries: 'Documentary',
    events: 'Event',
  };

  // Escape Postgres ILIKE wildcards so a user typing % or _ does not
  // accidentally run a pattern match. Backslash is the default escape
  // character for ILIKE in Postgres.
  function escapeLike(term) {
    return String(term).replace(/[%_\\]/g, '\\$&');
  }

  // Clean a raw search term the same way cleanQuery does in lib.js:
  // trim, lowercase, cap at 100 chars, strip database wildcards and code
  // signs so the value is safe to interpolate into an ILIKE pattern.
  function cleanSearchTerm(q) {
    var v = (q === null || q === undefined) ? '' : String(q);
    v = v.replace(/^\s+|\s+$/g, '').toLowerCase().slice(0, 100);
    return v.replace(/[%_()<>"']/g, '');
  }

  // Build the PostgREST .or() filter string for one table.
  // Example: title.ilike.%kotoko%,excerpt.ilike.%kotoko%,body.ilike.%kotoko%
  // The Supabase client already wraps .or() values in parentheses; adding our
  // own produces "((...))" which PostgREST rejects with PGRST100.
  function buildTextFilter(table, term) {
    var cols = TEXT_COLUMNS[table] || ['title'];
    var pattern = '%' + escapeLike(term) + '%';
    var parts = cols.map(function (c) { return c + '.ilike.' + pattern; });
    return parts.join(',');
  }

  // The column each table orders by when searching. 'events' has no
  // 'published_at' column — it uses 'date'.
  function orderColumn(table) {
    return table === 'events' ? 'date' : 'published_at';
  }

  // YouTube placeholder used in seed data — never treat it as a real thumbnail.
  var DEMO_YOUTUBE_ID = 'dQw4w9WgXcQ';

  // Extract an 11-char YouTube ID from a watch / embed / shorts / youtu.be URL.
  function extractYouTubeId(url) {
    if (!url) return null;
    var m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/);
    if (!m) m = url.match(/youtube\.com\/watch\?.*v=([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  // Resolve a result's real cover image. Stored cover_image / thumbnail wins.
  // For playable rows without a stored image, derive a YouTube thumbnail from
  // video_url / embed_url — but never the seed-data demo placeholder.
  // media.js is the single source of truth when it is loaded.
  function resolveCover(row, table) {
    try {
      if (global.MinimsaahMedia) return global.MinimsaahMedia.realCover(row, table);
    } catch (e) {}
    var cover = row.cover_image || row.thumbnail || '';
    if (cover) return cover;
    var isPlayable = table === 'videos' || table === 'documentaries';
    if (!isPlayable) return '';
    var url = row.video_url || row.embed_url || '';
    var id = extractYouTubeId(url);
    if (!id || id === DEMO_YOUTUBE_ID) return '';
    return 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg';
  }

  function fallbackCover(table) {
    try {
      if (global.MinimsaahMedia) return global.MinimsaahMedia.fallbackFor(table);
    } catch (e) {}
    return '/assets/img/fallback-' + (table === 'videos' ? 'video'
      : table === 'documentaries' ? 'documentary'
      : table === 'events' ? 'event'
      : 'article') + '.svg';
  }

  // Map a Supabase row to the common result shape used by the UI.
  function toResult(row, table) {
    var r = row || {};
    var title = r.title || '';
    var excerpt = r.excerpt || r.description || '';
    var date = r.published_at || r.date || r.created_at || '';
    var slug = r.slug || r.id || '';
    var category = r.category || '';
    var tags = Array.isArray(r.tags) ? r.tags : [];
    var duration = r.duration || null;
    var cover = resolveCover(r, table);
    var image = cover || fallbackCover(table);
    var videoUrl = r.video_url || '';
    var embedUrl = r.embed_url || '';
    var type = table === 'articles' ? 'article'
      : table === 'videos' ? 'video'
      : table === 'documentaries' ? 'documentary'
      : 'event';
    var detail = table === 'articles' ? 'article'
      : table === 'videos' ? 'video'
      : table === 'documentaries' ? 'documentary'
      : 'event';
    var url = '/' + detail + '.html?slug=' + encodeURIComponent(slug);
    return {
      id: r.id || '',
      type: type,
      label: TYPE_LABEL[table] || 'Story',
      title: title,
      excerpt: excerpt,
      date: date,
      slug: slug,
      category: category,
      tags: tags,
      duration: duration,
      cover: cover,
      image: image,
      fallback: fallbackCover(table),
      videoUrl: videoUrl,
      embedUrl: embedUrl,
      url: url,
      // Relevance: 2 = title match, 1 = body/description match, 0.5 = tag match
      score: 0,
    };
  }

  // Type pills use table names (articles, videos...); result rows use the
  // singular page type (article, video...). Normalize before filtering.
  function filterByType(list, filterType) {
    var wanted = filterType === 'articles' ? 'article'
      : filterType === 'videos' ? 'video'
      : filterType === 'documentaries' ? 'documentary'
      : filterType === 'events' ? 'event'
      : filterType;
    var rows = Array.isArray(list) ? list : [];
    if (!wanted || wanted === 'all') return rows.slice();
    return rows.filter(function (r) { return r && r.type === wanted; });
  }

  // Score a result against the search term. Higher = more relevant.
  function scoreResult(res, term) {
    var s = 0;
    var t = (term || '').toLowerCase();
    var title = String(res.title || '').toLowerCase();
    var body = String(res.excerpt || '').toLowerCase();
    var tags = (res.tags || []).map(function (x) { return String(x).toLowerCase(); });
    if (title.indexOf(t) !== -1) s += 2;
    if (body.indexOf(t) !== -1) s += 1;
    if (tags.some(function (tag) { return tag.indexOf(t) !== -1; })) s += 0.5;
    res.score = s;
    return res;
  }

  // Fetch published rows from one table matching the term.
  async function fetchTable(sb, table, term, limit) {
    var filter = buildTextFilter(table, term);
    var q = sb.from(table).select('*').eq('status', 'PUBLISHED').or(filter);
    q = q.order(orderColumn(table), { ascending: false });
    if (limit) q = q.limit(limit);
    var res = await q;
    if (res.error) throw new Error(res.error.message);
    return (res.data || []).map(function (row) { return toResult(row, table); });
  }

  // Tags are stored as mixed-case free text ("TikTok", "Ghana black stars").
  // PostgREST can only match whole array elements and cannot lower() them, so
  // a server-side tag filter would miss ordinary typed terms. Inspect the
  // recent published rows' tags here instead. The scan is bounded; move it to
  // a database view if the archive grows past a few hundred rows per table.
  var TAG_SCAN_LIMIT = 200;

  function tagMatches(row, term) {
    var needle = String(term || '').toLowerCase();
    if (!needle) return false;
    var tags = row && row.tags;
    if (!Array.isArray(tags)) return false;
    for (var i = 0; i < tags.length; i++) {
      if (String(tags[i] || '').toLowerCase().indexOf(needle) !== -1) return true;
    }
    return false;
  }

  async function fetchTagTable(sb, table, term, limit) {
    var q = sb.from(table).select('*').eq('status', 'PUBLISHED')
      .not('tags', 'is', null)
      .order(orderColumn(table), { ascending: false })
      .limit(limit || TAG_SCAN_LIMIT);
    var res = await q;
    if (res.error) throw new Error(res.error.message);
    return (res.data || [])
      .filter(function (row) { return tagMatches(row, term); })
      .map(function (row) { return toResult(row, table); });
  }

  // Search every enabled table in parallel, merge, score, sort.
  // Uses Promise.allSettled so one failing table never kills all results.
  async function searchAll(sb, term, limitPerTable) {
    limitPerTable = limitPerTable || 25;
    var textTasks = TABLES.map(function (table) {
      return fetchTable(sb, table, term, limitPerTable)
        .then(function (rows) { return { table: table, rows: rows, error: null, kind: 'text' }; })
        .catch(function (err) {
          // Log per-table failure for debugging, but don't kill other tables.
          try { console.warn('[MINIMSAAH search] table "' + table + '" failed:', err && err.message ? err.message : err); } catch (e) {}
          return { table: table, rows: [], error: err, kind: 'text' };
        });
    });
    var tagTasks = TABLES.map(function (table) {
      return fetchTagTable(sb, table, term, TAG_SCAN_LIMIT)
        .then(function (rows) { return { table: table, rows: rows, error: null, kind: 'tag' }; })
        .catch(function () { return { table: table, rows: [], error: null, kind: 'tag' }; });
    });
    var resultsByTable = await Promise.allSettled(textTasks.concat(tagTasks));
    var merged = [];
    var seen = {};
    var failures = 0;
    resultsByTable.forEach(function (result) {
      var data = result.value || { rows: [], error: null, kind: 'text' };
      if (data.error && data.kind === 'text') failures += 1;
      (data.rows || []).forEach(function (row) {
        var key = data.table + ':' + (row.id || row.slug || '');
        if (key !== data.table + ':' && seen[key]) return;
        seen[key] = true;
        merged.push(scoreResult(row, term));
      });
    });
    // If every text table failed, something is wrong (config, network, schema) —
    // throw so the page shows an error state instead of a false "Nothing found".
    if (failures === TABLES.length && merged.length === 0){
      throw new Error('All search tables failed');
    }
    // Sort: relevance first, then newest date.
    merged.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var da = a.date ? new Date(a.date).getTime() : 0;
      var db = b.date ? new Date(b.date).getTime() : 0;
      return db - da;
    });
    return merged;
  }

  // --- Recent searches (localStorage) ---
  var STORAGE_KEY = 'ms_recent_searches';
  var MAX_RECENT = 8;

  function getRecentSearches() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function addRecentSearch(term) {
    var t = cleanSearchTerm(term);
    if (!t) return;
    var arr = getRecentSearches();
    var idx = arr.indexOf(t);
    if (idx !== -1) arr.splice(idx, 1);
    arr.unshift(t);
    if (arr.length > MAX_RECENT) arr.pop();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(arr)); } catch (e) {}
  }

  function clearRecentSearches() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  global.MinimsaahSearch = {
    TABLES: TABLES,
    cleanSearchTerm: cleanSearchTerm,
    buildTextFilter: buildTextFilter,
    toResult: toResult,
    filterByType: filterByType,
    scoreResult: scoreResult,
    fetchTable: fetchTable,
    tagMatches: tagMatches,
    fetchTagTable: fetchTagTable,
    searchAll: searchAll,
    getRecentSearches: getRecentSearches,
    addRecentSearch: addRecentSearch,
    clearRecentSearches: clearRecentSearches,
    extractYouTubeId: extractYouTubeId,
    resolveCover: resolveCover,
  };
})(typeof window !== 'undefined' ? window : globalThis);
