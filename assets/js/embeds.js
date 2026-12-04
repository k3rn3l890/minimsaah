/**
 * MINIMSAAH — embeds.js
 * Client-side helpers for YouTube/TikTok/Facebook/Instagram
 * No redirect: all videos play via iframe inside minimsaah_v1
 */

(function (global) {
  function extractYouTubeId(url) {
    if (!url) return null;
    var patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/,
      /youtube\.com\/watch\?.*v=([A-Za-z0-9_-]{11})/,
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = url.match(patterns[i]);
      if (m) return m[1];
    }
    return null;
  }

  function detectProvider(url) {
    if (!url) return 'unknown';
    var u = url.toLowerCase();
    if (u.indexOf('youtube.com') !== -1 || u.indexOf('youtu.be') !== -1) return 'youtube';
    if (u.indexOf('tiktok.com') !== -1) return 'tiktok';
    if (u.indexOf('facebook.com') !== -1 || u.indexOf('fb.watch') !== -1) return 'facebook';
    if (u.indexOf('instagram.com') !== -1) return 'instagram';
    if (/\.(mp4|webm|m3u8)(\?|$)/i.test(url)) return 'native';
    return 'unknown';
  }

  // Hosts we will ever place in an <iframe>. Anything else (including
  // javascript:/data:/blob:) is rejected — embedUrlFromApi is DB-controlled
  // and previously bypassed every check below.
  var EMBED_HOSTS = [
    'www.youtube-nocookie.com', 'www.youtube.com', 'youtube.com',
    'youtu.be', 'www.tiktok.com', 'tiktok.com',
    'www.facebook.com', 'facebook.com', 'fb.watch',
    'www.instagram.com', 'instagram.com',
  ];

  function isAllowedEmbedUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (url.toLowerCase().indexOf('https://') !== 0) return false;
    var host;
    try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return false; }
    return EMBED_HOSTS.indexOf(host) !== -1;
  }

  // Direct media files never go in an iframe (no controls, sandbox-hostile);
  // callers render these with a native <video> element instead.
  function isNativeMedia(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url) && /\.(mp4|webm|m3u8)(\?|$)/i.test(url);
  }

  function toEmbedUrl(videoUrl, embedUrlFromApi) {
    if (embedUrlFromApi && isAllowedEmbedUrl(embedUrlFromApi)) return embedUrlFromApi;
    if (isNativeMedia(videoUrl)) return videoUrl;
    var provider = detectProvider(videoUrl);
    var built = '';
    if (provider === 'youtube') {
      var id = extractYouTubeId(videoUrl);
      if (id) built = 'https://www.youtube-nocookie.com/embed/' + id + '?rel=0&modestbranding=1&playsinline=1&autoplay=1';
    } else if (provider === 'tiktok') {
      // TikTok embed needs video id numeric
      var m = videoUrl.match(/tiktok\.com\/.*\/video\/(\d+)/);
      if (m) built = 'https://www.tiktok.com/embed/' + m[1];
    } else if (provider === 'facebook') {
      built = 'https://www.facebook.com/plugins/video.php?href=' + encodeURIComponent(videoUrl) + '&show_text=0&width=560&height=315';
    } else if (provider === 'instagram') {
      var clean = videoUrl.split('?')[0].replace(/\/$/, '');
      if (clean.indexOf('/embed') === -1) clean += '/embed';
      built = clean;
    }
    return isAllowedEmbedUrl(built) ? built : '';
  }

  // Seed-data placeholder — never a real story image.
  var DEMO_YOUTUBE_ID = 'dQw4w9WgXcQ';

  function thumbnailUrl(video, fallback) {
    // media.js owns the full stored-cover/provider rules. When it is loaded,
    // use it so every page agrees on what counts as a real image.
    if (global.MinimsaahMedia && global.MinimsaahMedia.realCover) {
      try {
        var real = global.MinimsaahMedia.realCover(video, (video && video.coverImage) ? 'documentary' : 'video');
        return real || fallback || '';
      } catch (e) {}
    }
    var stored = (video && (video.thumbnail || video.coverImage)) || '';
    if (stored && stored.indexOf(DEMO_YOUTUBE_ID) === -1) return stored;
    // YouTube fallback
    var id = extractYouTubeId(video && video.videoUrl || '');
    if (id && id !== DEMO_YOUTUBE_ID) return 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg';
    // No fake default images: unknown means '' so cards show a clean title card.
    return fallback || '';
  }

  // Clean a social video link for outbound watching: trim, force https,
  // unify phone hosts to main hosts, drop tracking junk. Never throws.
  // Saved links stay as typed; the cleaned link is used for watching only.
  function cleanVideoUrl(videoUrl) {
    try {
      var u = String(videoUrl || '').trim();
      if (!u) return '';
      if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7);
      if (u.indexOf('https://') !== 0) return '';
      var host, rest = '';
      try {
        var parsed = new URL(u);
        host = parsed.hostname.toLowerCase();
        rest = parsed.pathname + parsed.search + parsed.hash;
      } catch (e) { return u; }
      if (host === 'm.tiktok.com' || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') host = 'www.tiktok.com';
      if (host === 'm.facebook.com' || host === 'fb.watch') host = host === 'fb.watch' ? 'fb.watch' : 'www.facebook.com';
      if (host === 'm.instagram.com') host = 'www.instagram.com';
      // Short youtu.be links carry the id in the path — rebuild as watch?v=.
      if (host === 'youtu.be') {
        var sid = rest.split('?')[0].split('#')[0].replace(/^\//, '');
        if (/^[A-Za-z0-9_-]{11}$/.test(sid)) return 'https://www.youtube.com/watch?v=' + sid;
        return '';
      }
      if (host === 'm.youtube.com') host = 'www.youtube.com';
      // Drop tracking params, keep the video path and id params only.
      var keep = '';
      var m = rest.match(/[?&](v=[A-Za-z0-9_-]{11})/);
      if (m) keep = '?' + m[1];
      var pathOnly = rest.split('?')[0].split('#')[0] || '/';
      return 'https://' + host + pathOnly + keep;
    } catch (e) { return ''; }
  }

  // Ask the provider for the real thumbnail image link.
  // YouTube: built locally, no network. TikTok: free info door, no key.
  // Anything else (Facebook/Instagram have no free door): ''.
  // Never throws, never blocks — '' means "ask staff to upload one".
  function fetchProviderThumbnail(videoUrl) {
    var provider = detectProvider(videoUrl);
    if (provider === 'youtube') {
      var id = extractYouTubeId(videoUrl);
      return Promise.resolve(id ? 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg' : '');
    }
    if (provider === 'tiktok') {
      var done = false;
      return new Promise(function (resolve) {
        var timer = setTimeout(function () { if (!done) { done = true; resolve(''); } }, 8000);
        fetch('https://www.tiktok.com/oembed?url=' + encodeURIComponent(videoUrl), { method: 'GET' })
          .then(function (res) {
            if (!res.ok) throw new Error('oembed ' + res.status);
            return res.json();
          })
          .then(function (j) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            var t = j && j.thumbnail_url;
            resolve(typeof t === 'string' && t.indexOf('https://') === 0 ? t : '');
          })
          .catch(function () {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve('');
          });
      });
    }
    return Promise.resolve('');
  }

  function createIframe(embedUrl, provider) {
    // Defense in depth: never frame a URL the allowlist rejects. Direct
    // media files get a native <video> (controls, no iframe weirdness).
    if (isNativeMedia(embedUrl)) {
      var v = document.createElement('video');
      v.src = embedUrl;
      v.setAttribute('controls', 'true');
      v.setAttribute('playsinline', 'true');
      v.setAttribute('preload', 'metadata');
      v.style.width = '100%';
      v.style.height = '100%';
      v.style.border = '0';
      v.style.background = '#000';
      return v;
    }
    if (!isAllowedEmbedUrl(embedUrl)) return null;
    var iframe = document.createElement('iframe');
    iframe.src = embedUrl;
    iframe.setAttribute('frameborder', '0');
    iframe.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    iframe.setAttribute('allowfullscreen', 'true');
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    try {
      var label = provider ? (provider.charAt(0).toUpperCase() + provider.slice(1) + ' video player') : 'Video player';
      iframe.setAttribute('title', label);
    } catch (e) { iframe.setAttribute('title', 'Video player'); }
    // Least privilege: provider embeds need scripts + same-origin for playback,
    // but never top navigation, popups, or forms.
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    // TikTok needs taller
    if (provider === 'tiktok') {
      iframe.style.minHeight = '560px';
    }
    return iframe;
  }

  // Check a video link before save. Returns { ok, message }.
  // Shape is checked at once (no wait). TikTok aliveness is checked
  // against its free info door; a dead link warns but never blocks save.
  function checkVideoLink(videoUrl) {
    var provider = detectProvider(videoUrl);
    if (provider === 'unknown') {
      return { ok: false, message: 'Paste a YouTube, TikTok, Facebook or Instagram link.' };
    }
    if (provider === 'youtube' && !extractYouTubeId(videoUrl)) {
      return { ok: false, message: 'YouTube link looks bad — open the video and copy its link again.' };
    }
    if (provider === 'tiktok' && !/tiktok\.com\/.*\/video\/(\d{8,})/.test(videoUrl || '')) {
      return { ok: false, message: 'TikTok link looks bad — open the video, use Share > Copy link.' };
    }
    return { ok: true, message: '' };
  }

  // Ask TikTok if a link points at a real video. Resolves true/false,
  // never rejects — a door failure means "unknown", not "dead".
  function tiktokLinkAlive(videoUrl) {
    return fetchProviderThumbnail(videoUrl).then(function (t) { return !!t; }).catch(function () { return false; });
  }

  global.MinimsaahEmbeds = {
    detectProvider: detectProvider,
    extractYouTubeId: extractYouTubeId,
    toEmbedUrl: toEmbedUrl,
    isAllowedEmbedUrl: isAllowedEmbedUrl,
    isNativeMedia: isNativeMedia,
    thumbnailUrl: thumbnailUrl,
    fetchProviderThumbnail: fetchProviderThumbnail,
    checkVideoLink: checkVideoLink,
    tiktokLinkAlive: tiktokLinkAlive,
    cleanVideoUrl: cleanVideoUrl,
    createIframe: createIframe,
  };
})(window);
