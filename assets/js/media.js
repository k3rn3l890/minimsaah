/**
 * MINIMSAAH — media.js
 * One resolver for every public image: stored cover first, then a real
 * provider thumbnail (YouTube only), then a branded MINIMSAAH fallback.
 *
 * Rules that matter:
 *  - Never show the seed-data YouTube demo video (dQw4w9WgXcQ).
 *  - Never show a YouTube thumbnail that belongs to a different video than
 *    the row's video link, or to a row whose link is another provider.
 *  - Never show a known-bad asset (the 1×1 white pixel).
 *  - Stored covers are never invented over: if a real image is stored, use it.
 *
 * Pure helpers at load: no DOM access until applyFallback/hydrate run.
 * Public pages load this before lib.js and embeds.js.
 */
(function (global) {
  var DEMO_YOUTUBE_ID = 'dQw4w9WgXcQ';

  // Files that exist in storage but are not real covers. The 1×1 white PNG
  // was uploaded by accident and must never appear as a story image.
  var BAD_COVER_TOKENS = ['b40a89a6-ff09-4fbc-bc96-a392a642e771'];

  var FALLBACKS = {
    article: '/assets/img/fallback-article.svg',
    video: '/assets/img/fallback-video.svg',
    documentary: '/assets/img/fallback-documentary.svg',
    event: '/assets/img/fallback-event.svg',
  };

  var YOUTUBE_ID_RE = /(?:youtube(?:-nocookie)?\.com\/watch\?v=|youtu\.be\/|youtube(?:-nocookie)?\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/;
  var YOUTUBE_WATCH_RE = /youtube(?:-nocookie)?\.com\/watch\?.*v=([A-Za-z0-9_-]{11})/;
  var YOUTUBE_THUMB_RE = /(?:img\.youtube\.com|i\.ytimg\.com)\/vi\/([A-Za-z0-9_-]{11})\//i;

  // Tables and singular page types both map to one of the four fallbacks.
  function typeKey(type) {
    var t = String(type || '').toLowerCase();
    if (t === 'articles' || t === 'article') return 'article';
    if (t === 'videos' || t === 'video') return 'video';
    if (t === 'documentaries' || t === 'documentary') return 'documentary';
    if (t === 'events' || t === 'event') return 'event';
    return 'article';
  }

  function fallbackFor(type) {
    return FALLBACKS[typeKey(type)];
  }

  function extractYouTubeId(url) {
    if (!url) return null;
    var m = String(url).match(YOUTUBE_ID_RE);
    if (!m) m = String(url).match(YOUTUBE_WATCH_RE);
    return m ? m[1] : null;
  }

  function youtubeThumbnail(id) {
    return id ? 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg' : '';
  }

  function providerOf(url) {
    var u = String(url || '').toLowerCase();
    if (u.indexOf('youtube.com') !== -1 || u.indexOf('youtube-nocookie.com') !== -1 || u.indexOf('youtu.be') !== -1) return 'youtube';
    if (u.indexOf('tiktok.com') !== -1) return 'tiktok';
    if (u.indexOf('facebook.com') !== -1 || u.indexOf('fb.watch') !== -1) return 'facebook';
    if (u.indexOf('instagram.com') !== -1) return 'instagram';
    if (/\.(mp4|webm|m3u8)(\?|$)/i.test(u)) return 'native';
    return 'unknown';
  }

  // A stored image must be https or a site-relative path. javascript:, data:,
  // blob:, protocol-relative URLs and control characters are rejected.
  function cleanCover(url) {
    var v = String(url == null ? '' : url).trim();
    if (!v || /[\u0000-\u001f\u007f]/.test(v)) return '';
    if (v.indexOf('https://') === 0) return v;
    if (v.charAt(0) === '/' && v.charAt(1) !== '/') return v;
    return '';
  }

  function isBadCover(url) {
    var u = String(url || '').toLowerCase();
    for (var i = 0; i < BAD_COVER_TOKENS.length; i++) {
      if (u.indexOf(BAD_COVER_TOKENS[i]) !== -1) return true;
    }
    return false;
  }

  function storedCover(row) {
    row = row || {};
    return row.cover_image || row.coverImage || row.thumbnail || '';
  }

  function rowVideoUrl(row) {
    row = row || {};
    return row.video_url || row.videoUrl || row.embed_url || row.embedUrl || '';
  }

  function rowYouTubeId(row) {
    row = row || {};
    var urls = [row.videoUrl, row.video_url, row.embedUrl, row.embed_url];
    for (var i = 0; i < urls.length; i++) {
      var id = extractYouTubeId(urls[i]);
      if (id) return id;
    }
    return null;
  }

  function hasDemoVideo(url) {
    return String(url || '').indexOf(DEMO_YOUTUBE_ID) !== -1;
  }

  // Why a stored cover cannot be trusted, or '' when it is usable/empty.
  // Admin publish guards and the media audit use this to block the exact
  // mistakes that caused the missing/wrong thumbnails: the demo video still,
  // a YouTube still on a TikTok row, a still from a different video, and the
  // accidental 1×1 white upload.
  function coverIssue(row) {
    row = row || {};
    var raw = String(storedCover(row) || '').trim();
    if (!raw) return '';
    var cover = cleanCover(raw);
    if (!cover) return 'bad-cover';
    if (isBadCover(cover)) return 'bad-cover';

    var thumbMatch = cover.match(YOUTUBE_THUMB_RE);
    if (!thumbMatch) return '';
    var coverId = thumbMatch[1];
    if (coverId === DEMO_YOUTUBE_ID) return 'demo-thumbnail';
    var provider = providerOf(rowVideoUrl(row));
    if (provider !== 'unknown' && provider !== 'youtube') return 'provider-mismatch';
    var videoId = rowYouTubeId(row);
    if (videoId && videoId !== coverId) return 'video-mismatch';
    return '';
  }

  // Real image only — '' when nothing trustworthy exists. Tests and metadata
  // use this; cards use coverFor() so they always get a branded fallback.
  function realCover(row, type) {
    row = row || {};
    var cover = cleanCover(storedCover(row));
    var videoUrl = rowVideoUrl(row);
    var provider = providerOf(videoUrl);
    var videoId = rowYouTubeId(row);

    if (cover && !coverIssue(row)) return cover;

    // Non-playable rows have no provider thumbnail to derive.
    if (typeKey(type) !== 'video' && typeKey(type) !== 'documentary' && provider === 'unknown') {
      return '';
    }
    if (videoId && videoId !== DEMO_YOUTUBE_ID) return youtubeThumbnail(videoId);
    return '';
  }

  // What the UI should show: real image or the branded fallback for its type.
  function coverFor(row, type) {
    return realCover(row, type) || fallbackFor(type);
  }

  // Wire a one-time error swap that always lands on the branded fallback.
  function applyFallback(img, type) {
    if (!img || typeof img.getAttribute !== 'function') return;
    var fb = fallbackFor(type);
    try { img.setAttribute('data-fallback', fb); } catch (e) {}
    try {
      if (img.getAttribute('data-fallback-wired') === '1') return;
      img.setAttribute('data-fallback-wired', '1');
    } catch (e) { return; }
    function swap() {
      try {
        var current = img.getAttribute('src') || '';
        if (current && current !== fb) img.src = fb;
      } catch (e) {}
    }
    img.addEventListener('error', swap);
    // A cached broken image can fail before this listener exists.
    try {
      if (img.complete && img.naturalWidth === 0) swap();
    } catch (e) {}
  }

  // Opt-in hydration for static markup: <img data-media-type="article">.
  function hydrate(scope) {
    var root = scope || (global.document || null);
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    var imgs = root.querySelectorAll('img[data-media-type]');
    var n = 0;
    for (var i = 0; i < imgs.length; i++) {
      applyFallback(imgs[i], imgs[i].getAttribute('data-media-type'));
      n++;
    }
    return n;
  }

  global.MinimsaahMedia = {
    DEMO_YOUTUBE_ID: DEMO_YOUTUBE_ID,
    FALLBACKS: FALLBACKS,
    typeKey: typeKey,
    fallbackFor: fallbackFor,
    extractYouTubeId: extractYouTubeId,
    youtubeThumbnail: youtubeThumbnail,
    providerOf: providerOf,
    cleanCover: cleanCover,
    isBadCover: isBadCover,
    hasDemoVideo: hasDemoVideo,
    coverIssue: coverIssue,
    realCover: realCover,
    coverFor: coverFor,
    applyFallback: applyFallback,
    hydrate: hydrate,
  };
})(typeof window !== 'undefined' ? window : globalThis);
