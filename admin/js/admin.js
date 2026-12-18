/**
 * MINIMSAAH — admin.js
 * Vanilla admin helpers: auth, api wrapper, guards, utils
 */
(function (global) {
  // Supabase is the sole backend. No localhost default: '' means
  // Supabase-direct only — request() throws explicitly when unconfigured.
  var API = (window.__API_BASE__ || '');

  function getToken() { return localStorage.getItem('access_token'); }
  function getRefresh() { return localStorage.getItem('refresh_token'); }
  function setTokens(at, rt) {
    if (at) localStorage.setItem('access_token', at);
    if (rt) localStorage.setItem('refresh_token', rt);
  }
  function clearTokens() {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('user');
  }
  function getUser() {
    try { return JSON.parse(localStorage.getItem('user') || 'null'); } catch { return null; }
  }
  function setUser(u) { localStorage.setItem('user', JSON.stringify(u)); }

  function authHeaders() {
    var t = getToken();
    return t ? { 'Authorization': 'Bearer ' + t } : {};
  }

  async function request(path, opts) {
    if (!useSupabase() && !API) {
      throw new Error('Supabase not configured — set Vercel env SUPABASE_URL / SUPABASE_ANON_KEY and redeploy');
    }
    opts = opts || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, authHeaders(), opts.headers || {});
    // FormData: drop JSON header
    if (opts.body instanceof FormData) delete headers['Content-Type'];
    var res = await fetch(API + path, Object.assign({}, opts, { headers: headers }));
    if (res.status === 401 && getRefresh()) {
      // try refresh once
      try {
        var r = await fetch(API + '/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: getRefresh() }) });
        if (r.ok) {
          var data = await r.json();
          setTokens(data.accessToken, data.refreshToken);
          // retry
          headers = Object.assign({ 'Content-Type': 'application/json' }, authHeaders(), opts.headers || {});
          if (opts.body instanceof FormData) delete headers['Content-Type'];
          res = await fetch(API + path, Object.assign({}, opts, { headers: headers }));
        }
      } catch {}
    }
    var text = await res.text();
    var json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (!res.ok) {
      var msg = (json && (json.message || json.error)) || ('HTTP ' + res.status);
      if (Array.isArray(msg)) msg = msg.join(', ');
      throw new Error(msg);
    }
    return json;
  }

  function useSupabase() {
    return window.SupabaseDB && window.SupabaseDB.isEnabled();
  }

  function supa() {
    return window.SupabaseDB ? window.SupabaseDB.client() : null;
  }

  var STAFF_ROLES = ['OWNER', 'EDITOR', 'JOURNALIST', 'VIDEOGRAPHER'];
  function isStaffRole(r) { return STAFF_ROLES.indexOf(r) !== -1; }
  function isLocalhost() { return location.hostname === 'localhost' || location.hostname === '127.0.0.1'; }

  async function requireAuth(opts) {
    opts = opts || {};
    var timeoutMs = opts.timeoutMs || 8000;
    function fail() { location.href = '/admin/login.html'; throw new Error('Not authenticated'); }
    function withTimeout(p) {
      return Promise.race([
        p,
        new Promise(function (_, rej) { setTimeout(function () { rej(new Error('auth timeout')); }, timeoutMs); }),
      ]);
    }
    if (useSupabase()) {
      var sb = supa();
      if (!sb) fail();
      var session = null;
      try {
        var res = await withTimeout(sb.auth.getSession());
        session = res.data && res.data.session;
      } catch (e) { fail(); }
      if (!session) fail();
      // Staff gate: role + status come from public.users (the database row
      // is the only truth). Never trust user_metadata.role — any account can
      // write it — and never trust localStorage. Fail closed on read errors,
      // missing rows, non-ACTIVE status or non-staff roles.
      var uid = session.user && session.user.id;
      if (!uid) fail();
      var profile = null;
      try {
        var pres = await withTimeout(sb.from('users').select('role,status').eq('id', uid).maybeSingle());
        if (pres && !pres.error) profile = pres.data;
      } catch (e) { fail(); }
      if (!profile || profile.status !== 'ACTIVE' || !isStaffRole(profile.role)) {
        try { await sb.auth.signOut(); } catch (e) {}
        clearTokens();
        fail();
      }
      try {
        var cached = getUser();
        if (cached && cached.id === uid && cached.role !== profile.role) {
          cached.role = profile.role;
          setUser(cached);
        }
      } catch (e) {}
      // MFA enforcement: only when the account has verified factors
      // (nextLevel==='aal2'). Factor-less staff are provably unaffected.
      try {
        if (sb.auth.mfa && typeof sb.auth.mfa.getAuthenticatorAssuranceLevel === 'function') {
          var aal = await withTimeout(sb.auth.mfa.getAuthenticatorAssuranceLevel());
          var lv = (aal.data || {});
          if (lv.nextLevel === 'aal2' && lv.currentLevel !== 'aal2') {
            try { await sb.auth.signOut(); } catch (e) {}
            clearTokens();
            fail();
          }
        }
      } catch (e) { fail(); }
      startIdleWatch();
      return session;
    }
    // Supabase not configured: localhost Nest fallback only. Prod fails closed.
    if (!isLocalhost()) fail();
    if (!getToken()) fail();
    startIdleWatch();
    return null;
  }

  async function logout() {
    stopIdleWatch();
    if (useSupabase()) {
      try { await supa().auth.signOut(); } catch {}
    }
    var rt = getRefresh();
    if (rt) fetch(API + '/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) }).catch(function(){});
    clearTokens();
    location.href = '/admin/login.html';
  }

  // Cross-tab logout: clearing tokens in one tab signs out the others.
  // Login page excluded (it writes fresh tokens; redirecting there loops).
  try {
    window.addEventListener('storage', function (e) {
      if (!e) return;
      if (e.key !== 'access_token' && e.key !== 'user') return;
      if (e.newValue) return;
      try {
        if (String(location.pathname || '').indexOf('/admin/login') !== -1) return;
        location.href = '/admin/login.html';
      } catch (err) {}
    });
  } catch (e) {}

  // Idle auto-logout: warn at 10 min idle, log out at 15 min idle.
  // Starts only after a staff login passes requireAuth (never on login page).
  // Any mouse, key, touch or scroll resets the clock. Stay extends it.
  var IDLE_WARN_MS = 10 * 60 * 1000;
  var IDLE_OUT_MS = 15 * 60 * 1000;
  var idleLast = 0, idleTickTimer = null, idleCountTimer = null, idleWarned = false, idleOn = false;

  function idleBump() {
    if (!idleOn) return;
    var now = Date.now();
    if (now - idleLast < 1000) return;
    idleLast = now;
    if (idleWarned) hideIdleWarn();
  }

  function fmtIdleLeft(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  function showIdleWarn() {
    idleWarned = true;
    var ov = document.getElementById('idle-warn');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'idle-warn';
      ov.setAttribute('role', 'alertdialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-label', 'Idle warning');
      ov.style.cssText = 'position:fixed;inset:0;z-index:10002;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);padding:16px;';
      ov.innerHTML =
        '<div style="background:#0A0A0A;border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:24px;max-width:360px;width:100%;text-align:center;">' +
        '<p style="color:#fff;font-size:15px;margin:0 0 6px;">You have been idle.</p>' +
        '<p style="color:#9ca3af;font-size:13px;margin:0 0 4px;">Logging out in <span id="idle-count" style="color:#E63946;font-weight:bold;">5:00</span></p>' +
        '<div style="display:flex;gap:8px;margin-top:16px;">' +
        '<button id="idle-stay" style="flex:1;background:#E63946;color:#fff;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;padding:12px;border-radius:4px;border:0;cursor:pointer;min-height:44px;">Stay Logged In</button>' +
        '<button id="idle-out" style="flex:1;background:transparent;color:#9ca3af;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;padding:12px;border-radius:4px;border:1px solid rgba(255,255,255,0.15);cursor:pointer;min-height:44px;">Log Out Now</button>' +
        '</div></div>';
      document.body.appendChild(ov);
      document.getElementById('idle-stay').addEventListener('click', function () { idleBump(); });
      document.getElementById('idle-out').addEventListener('click', function () { logout(); });
      ov.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') logout();
      });
    }
    ov.style.display = 'flex';
    try { document.getElementById('idle-stay').focus(); } catch (e) {}
    if (idleCountTimer) clearInterval(idleCountTimer);
    idleCountTimer = setInterval(function () {
      var left = IDLE_OUT_MS - (Date.now() - idleLast);
      var el = document.getElementById('idle-count');
      if (el) el.textContent = fmtIdleLeft(left);
      if (left <= 0) logout();
    }, 1000);
  }

  function hideIdleWarn() {
    idleWarned = false;
    if (idleCountTimer) { clearInterval(idleCountTimer); idleCountTimer = null; }
    var ov = document.getElementById('idle-warn');
    if (ov) ov.style.display = 'none';
  }

  function stopIdleWatch() {
    idleOn = false;
    if (idleTickTimer) { clearInterval(idleTickTimer); idleTickTimer = null; }
    if (idleCountTimer) { clearInterval(idleCountTimer); idleCountTimer = null; }
  }

  function startIdleWatch() {
    if (idleOn) return;
    idleOn = true;
    idleLast = Date.now();
    idleWarned = false;
    var events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach(function (ev) {
      window.addEventListener(ev, idleBump, { passive: true });
    });
    if (idleTickTimer) clearInterval(idleTickTimer);
    idleTickTimer = setInterval(function () {
      if (!idleOn) return;
      var idleFor = Date.now() - idleLast;
      if (idleFor >= IDLE_OUT_MS) { logout(); return; }
      if (idleFor >= IDLE_WARN_MS && !idleWarned) showIdleWarn();
    }, 15000);
  }

  function deletesDisabled() {
    // Beta unlock (go-live): deletes flow through the audited
    // POST /api/admin/delete door — OWNER/EDITOR only, capped
    // (10/hour, 50/day per admin) and audit-logged server-side.
    return false;
  }

  async function supaDelete(table, id) {
    // Deletes go through the audited door (was: disabled in beta).
    // Token comes from the live session only: the localStorage fallback is
    // gone (a stolen-or-stale local token must never authorize a delete).
    var sb = supa();
    var session = sb ? (await sb.auth.getSession()).data.session : null;
    if (!session || !session.access_token) throw new Error('Not authenticated — sign in again');
    var res = await fetch('/api/admin/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ table: table, id: id }),
    });
    if (!res.ok) {
      var j = await res.json().catch(function(){ return { error: res.statusText }; });
      throw new Error(j.error || ('HTTP ' + res.status));
    }
    return res.json();
  }

  function slugify(s) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  }

  function cuid() {
    // CSPRNG ids (DB keys are TEXT; UUIDs satisfy the RPC row_id shape).
    // Falls back to the legacy timestamp scheme outside secure contexts.
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
      if (window.crypto && window.crypto.getRandomValues) {
        var b = new Uint8Array(16);
        window.crypto.getRandomValues(b);
        b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
        var h = []; for (var i = 0; i < 16; i++) h.push(('0' + b[i].toString(16)).slice(-2));
        var s = h.join('');
        return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20);
      }
    } catch (e) {}
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  // Map camelCase form payloads to Supabase snake_case columns (same fix as auth-migrate first_name).
  function toSnake(payload) {
    var map = { coverImage: 'cover_image', videoUrl: 'video_url', embedUrl: 'embed_url', publishedAt: 'published_at', readingTime: 'reading_time', authorId: 'author_id', viewCount: 'view_count', ticketUrl: 'ticket_url', endDate: 'end_date', createdAt: 'created_at', updatedAt: 'updated_at', originalName: 'original_name', mimeType: 'mime_type', uploaderId: 'uploader_id', firstName: 'first_name', lastName: 'last_name', avatarUrl: 'avatar_url' };
    var o = {};
    for (var k in payload) {
      if (payload[k] === undefined) continue;
      o[map[k] || k] = payload[k];
    }
    return o;
  }

  // Load one row by id for edit forms. Returns normalized row.
  async function supaOne(table, id) {
    var sb = supa();
    if (!sb) throw new Error('Supabase not configured — set Vercel env SUPABASE_URL / SUPABASE_ANON_KEY and redeploy');
    var r = await sb.from(table).select('*').eq('id', id).single();
    if (r.error) throw new Error(r.error.message);
    return normRow(r.data);
  }

  // Create/update with Nest parity: slug fallback, author from session, readingTime calc.
  async function supaSave(table, id, isEdit, payload) {
    var sb = supa();
    if (!sb) throw new Error('Supabase not configured — set Vercel env SUPABASE_URL / SUPABASE_ANON_KEY and redeploy');
    var body = toSnake(payload);
    if (!body.slug && body.title) body.slug = slugify(body.title);
    if (isEdit) {
      var up = await sb.from(table).update(body).eq('id', id);
      if (up.error) throw new Error(up.error.message);
      return up.data;
    }
    if (table === 'articles' || table === 'videos' || table === 'documentaries' || table === 'events') {
      // Authorship comes from the live session only. The localStorage 'user'
      // object is display data — JS-readable and forgeable — so it must
      // never decide author_id, and neither may a caller payload.
      var sess = (await sb.auth.getSession()).data.session;
      var sid = sess && sess.user && sess.user.id;
      if (!sid) throw new Error('Not authenticated — sign in again');
      body.author_id = sid;
    }
    body.id = cuid();
    if (table === 'articles' && body.body && !body.reading_time) {
      body.reading_time = Math.ceil(String(body.body).split(' ').length / 200);
    }
    var ins = await sb.from(table).insert(body);
    if (ins.error) throw new Error(ins.error.message);
    return ins.data;
  }

  // Upload a File to Supabase Storage + insert media row. Returns {url, filename} like Nest.
  // opts.imagesOnly (covers/thumbnails): rejects non-images before anything
  // leaves the browser. Double gate (MIME + extension) since either alone is
  // spoofable; SVG excluded (public bucket + XML scriptability = stored XSS).
  var IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif'];
  var IMAGE_MAX_BYTES = 8 * 1024 * 1024;
  // Editorial delivery: longest edge is capped and big photos are re-encoded
  // before upload. Animated GIFs stay untouched so animation survives.
  var IMAGE_MAX_EDGE = 2000;
  var IMAGE_MAX_PIXELS = 50 * 1000 * 1000;
  var IMAGE_REENCODE_BYTES = 900 * 1024;
  var IMAGE_QUALITY = 0.86;
  // Media-library gate (NOT imagesOnly): images + video + documents stay
  // allowed, but active content is denied even when MIME is spoofed.
  var LIBRARY_VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.m4v', '.ogg'];
  var LIBRARY_DOC_EXTS = ['.pdf', '.doc', '.docx'];
  var LIBRARY_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
  var BLOCKED_EXTS = ['.svg', '.html', '.htm', '.js', '.mjs', '.php', '.exe', '.sh', '.bat', '.cmd', '.ps1'];
  function checkLibraryFile(file) {
    var mime = file.type || '';
    var ext = (file.name.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
    if (BLOCKED_EXTS.indexOf(ext) !== -1) throw new Error('File type not allowed');
    var isImg = mime.indexOf('image/') === 0 && IMAGE_EXTS.indexOf(ext) !== -1;
    var isVid = mime.indexOf('video/') === 0 && LIBRARY_VIDEO_EXTS.indexOf(ext) !== -1;
    var isDoc = LIBRARY_DOC_EXTS.indexOf(ext) !== -1 && (mime === '' || mime.indexOf('application/') === 0 || mime.indexOf('text/') === 0);
    if (!isImg && !isVid && !isDoc) throw new Error('Only images, videos and documents (PDF/DOC) are allowed');
    var cap = isVid ? LIBRARY_VIDEO_MAX_BYTES : IMAGE_MAX_BYTES;
    if (file.size > cap) throw new Error('File too large (max ' + (isVid ? '50 MB' : '8 MB') + ')');
  }
  function imageExt(name) {
    return (String(name || '').match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
  }

  // Decode a local File just far enough to learn its natural size. Same-origin
  // object URLs make this safe and canvas-free until we actually resize.
  function readImageFile(file) {
    return new Promise(function (resolve, reject) {
      if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
        reject(new Error('This browser cannot read image sizes'));
        return;
      }
      var objectUrl = URL.createObjectURL(file);
      var img = new Image();
      var settled = false;
      function finish(fn, value) {
        if (settled) return;
        settled = true;
        try { URL.revokeObjectURL(objectUrl); } catch (e) {}
        fn(value);
      }
      img.onload = function () { finish(resolve, img); };
      img.onerror = function () { finish(reject, new Error('Could not read that image file')); };
      img.src = objectUrl;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try {
        canvas.toBlob(function (blob) { resolve(blob || null); }, type, quality);
      } catch (e) { resolve(null); }
    });
  }

  // Best-effort editorial optimization before a byte leaves the browser:
  // cap the longest edge, re-encode large photos as WebP when supported, and
  // always return real dimensions. GIFs and already-small images pass through
  // untouched apart from their measured size. Never blocks the hard 8 MB gate.
  async function optimizeImage(file, opts) {
    opts = opts || {};
    if (!file || (file.type || '').indexOf('image/') !== 0) {
      return { file: file, width: null, height: null, optimized: false };
    }
    var img;
    try { img = await readImageFile(file); }
    catch (e) { return { file: file, width: null, height: null, optimized: false, unreadable: true }; }
    var width = img.naturalWidth || img.width || 0;
    var height = img.naturalHeight || img.height || 0;
    if (!width || !height) return { file: file, width: null, height: null, optimized: false, unreadable: true };
    if (width * height > (opts.maxPixels || IMAGE_MAX_PIXELS)) {
      throw new Error('Image dimensions are too large — use a smaller file');
    }
    var ext = imageExt(file.name);
    if (file.type === 'image/gif' || ext === '.gif') {
      return { file: file, width: width, height: height, optimized: false, animated: true };
    }
    var maxEdge = opts.maxEdge || IMAGE_MAX_EDGE;
    var scale = Math.min(1, maxEdge / Math.max(width, height));
    var targetWidth = Math.max(1, Math.round(width * scale));
    var targetHeight = Math.max(1, Math.round(height * scale));
    var resized = targetWidth !== width || targetHeight !== height;
    var shouldEncode = resized || file.size > (opts.reencodeBytes || IMAGE_REENCODE_BYTES);
    if (!shouldEncode || typeof document === 'undefined') {
      return { file: file, width: width, height: height, optimized: false };
    }
    var canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    var ctx = canvas.getContext('2d');
    if (!ctx) return { file: file, width: width, height: height, optimized: false };
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    try { ctx.drawImage(img, 0, 0, targetWidth, targetHeight); }
    catch (e) { return { file: file, width: width, height: height, optimized: false }; }
    var quality = opts.quality || IMAGE_QUALITY;
    var blob = await canvasToBlob(canvas, 'image/webp', quality);
    if (!blob) blob = await canvasToBlob(canvas, file.type === 'image/png' ? 'image/png' : 'image/jpeg', quality);
    if (!blob) return { file: file, width: width, height: height, optimized: false };
    // Re-encoding can grow a small image; keep the original in that case.
    if (!resized && blob.size >= file.size) {
      return { file: file, width: width, height: height, optimized: false };
    }
    var outType = blob.type || 'image/webp';
    var outExt = outType === 'image/png' ? '.png' : (outType === 'image/jpeg' ? '.jpg' : '.webp');
    var base = String(file.name || 'image')
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[^\w.-]+/g, '-')
      .slice(0, 80) || 'image';
    var out;
    try {
      out = new File([blob], base + outExt, { type: outType, lastModified: Date.now() });
    } catch (e) {
      out = blob;
      try { out.name = base + outExt; } catch (e2) {}
    }
    return {
      file: out,
      width: targetWidth,
      height: targetHeight,
      originalWidth: width,
      originalHeight: height,
      optimized: true,
    };
  }

  // Server door call for the signed-upload pair. Throws on denial or door
  // failure (fail closed). Every hosted path runs this; there is no direct
  // browser Storage/media write anymore.
  async function uploadDoor(path, accessToken, payload) {
    var res = await fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + accessToken },
      body: JSON.stringify(payload || {}),
    });
    var j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok) throw new Error((j && j.error) || 'Upload failed');
    return j;
  }

  async function supaUpload(file, meta, opts) {
    var sb = supa();
    if (!sb) throw new Error('Supabase not configured — set Vercel env SUPABASE_URL / SUPABASE_ANON_KEY and redeploy');
    if (!file) throw new Error('No file selected');
    // Max 10 uploads per 10 minutes per browser. Stops batch spam while
    // leaving room for a cover plus several inline article images. The
    // server enforces the durable version of this cap on intent rows.
    if (!budget('upload', 10, 10 * 60 * 1000)) throw new Error('Slow down. Too many uploads — wait a bit.');
    var originalName = file.name || 'upload';
    var dims = null;
    if (opts && opts.imagesOnly) {
      var mime = file.type || '';
      var imgExt = imageExt(file.name);
      if (mime.indexOf('image/') !== 0 || IMAGE_EXTS.indexOf(imgExt) === -1) {
        throw new Error('Only image files are allowed (JPG, PNG, GIF, WebP, AVIF)');
      }
      if (file.size > IMAGE_MAX_BYTES) throw new Error('Image too large (max 8 MB)');
      if (opts.optimize !== false) {
        dims = await optimizeImage(file, opts);
        file = dims.file;
      }
    }
    if (opts && opts.library) {
      checkLibraryFile(file);
      if (file.type.indexOf('image/') === 0 && opts.optimize !== false) {
        dims = await optimizeImage(file, opts);
        file = dims.file;
        checkLibraryFile(file);
      }
    }
    // Identity from the live session only (never the localStorage fallback).
    // The server re-checks the DB profile and owns the upload path.
    var sess = (await sb.auth.getSession()).data.session;
    var token = sess && sess.access_token;
    var uid = sess && sess.user && sess.user.id;
    if (!uid || !token) throw new Error('Not authenticated — sign in again');
    var kind = (opts && opts.library) ? 'library' : 'image';
    var intent = await uploadDoor('/api/media/upload-intent', token, {
      filename: file.name || originalName,
      mime: file.type || '',
      size: file.size || 0,
      kind: kind,
    });
    if (!intent || !intent.token || !intent.path) throw new Error('Upload could not be prepared');
    var bucket = intent.bucket || 'minimsaah-media';
    var up = await sb.storage.from(bucket).uploadToSignedUrl(intent.path, intent.token, file, {
      contentType: file.type || 'application/octet-stream',
      cacheControl: '3600',
      upsert: false,
    });
    if (up && up.error) throw new Error(up.error.message || 'Upload failed');
    var done = await uploadDoor('/api/media/finalize', token, {
      intentId: intent.intentId,
      alt: (meta && meta.alt) || '',
      caption: (meta && meta.caption) || '',
    });
    if (!done || !done.url) throw new Error('Upload failed');
    return {
      id: done.id || null,
      url: done.url,
      filename: done.filename || intent.path,
      width: done.width != null ? done.width : ((dims && dims.width) || null),
      height: done.height != null ? done.height : ((dims && dims.height) || null),
      mime: done.mime || file.type || '',
      size: done.size || file.size || 0,
    };
  }

  // Map Supabase snake_case rows to the camelCase fields templates use.
  // Keeps both key styles so Nest and Supabase payloads render identically.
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

  // Supabase list with pager parity to the Nest API.
  // opts: {status, active, search, searchFields, category, orderBy, asc, secondaryOrderBy, page, limit, noPager}
  // returns {items (normalized), meta:{total,page,limit,totalPages}}
  // NOTE: orderBy defaults to created_at — callers must pass a column the
  // table really has (e.g. site_settings has no created_at: pass orderBy:'key').
  async function supaList(table, opts) {
    opts = opts || {};
    // Soft guards (code only): table allow list + page caps + search slow-down.
    var allowedTables = ['articles', 'videos', 'documentaries', 'events', 'tickers', 'sponsors',
    'site_settings', 'media', 'users', 'contact_messages'];
    if (allowedTables.indexOf(table) === -1) throw new Error('Bad table');
    var page = opts.page || 1, limit = opts.limit || 10;
    if (!(page >= 1)) page = 1;
    if (!(limit >= 1)) limit = 10;
    if (limit > 50) limit = 50;
    // Max 30 searches per minute per page (soft, browser memory only).
    if (opts.search) {
      var nowS = Date.now();
      global.__msSearchTimes = global.__msSearchTimes || [];
      global.__msSearchTimes = global.__msSearchTimes.filter(function (t) { return (nowS - t) < 60 * 1000; });
      if (global.__msSearchTimes.length >= 30) {
        try { auditRemote('limit_hit', '', false, ('search cap ' + table).slice(0, 100)); } catch (e) {}
        throw new Error('Slow down. Wait a bit and try search again.');
      }
      global.__msSearchTimes.push(nowS);
    }
    var sb = supa();
    if (!sb) throw new Error('Supabase not configured — set Vercel env SUPABASE_URL / SUPABASE_ANON_KEY and redeploy');
    var q = sb.from(table).select('*', { count: 'exact' });
    if (opts.status) q = q.eq('status', opts.status);
    if (opts.active !== undefined) q = q.eq('active', opts.active);
    if (opts.category) q = q.eq('category', opts.category);
    if (opts.search) {
      var clean = String(opts.search).slice(0, 100).replace(/[%_(),<>"']/g, '');
      var fields = opts.searchFields || ['title'];
      q = q.or(fields.map(function (f) { return f + '.ilike.%' + clean + '%'; }).join(','));
    }
    q = q.order(opts.orderBy || 'created_at', { ascending: !!opts.asc });
    if (opts.secondaryOrderBy) q = q.order(opts.secondaryOrderBy, { ascending: !!opts.asc });
    if (!opts.noPager) q = q.range((page - 1) * limit, page * limit - 1);
    else if (limit) q = q.limit(limit);
    var r = await q;
    if (r.error) throw new Error(r.error.message);
    var items = (r.data || []).map(normRow);
    var total = (r.count !== null && r.count !== undefined) ? r.count : items.length;
    return { items: items, meta: { total: total, page: page, limit: limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  function fmtDate(d) {
    if (!d) return '';
    try { return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return d; }
  }

  function toast(msg, type) {
    var el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:9999;min-width:240px;max-width:360px;padding:12px 16px;border-radius:6px;font-size:13px;border:1px solid rgba(255,255,255,0.1);display:none;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.background = type === 'error' ? '#7f1d1d' : '#0A0A0A';
    el.style.borderColor = type === 'error' ? '#E63946' : 'rgba(255,255,255,0.1)';
    el.style.color = '#fff';
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.display = 'none'; }, 3000);
  }

  function escapeHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]);
    });
  }

  // Best-effort audit with caller address. Tries the server door first
  // (it stamps the real address and, when the session token rides along,
  // binds the row to the real account email); falls back to the direct
  // database writer (no address). Never throws, never blocks the caller.
  function auditRemote(event, email, success, detail) {
    try {
      var payload = {
        event: event,
        email: String(email || '').slice(0, 320),
        success: success === true,
        detail: String(detail || '').slice(0, 500),
      };
      function sendDoor(authHeader) {
        try {
          var ctl = null;
          if (typeof AbortController !== 'undefined') {
            ctl = new AbortController();
            setTimeout(function () { try { ctl.abort(); } catch (e) {} }, 6000);
          }
          var headers = { 'Content-Type': 'application/json' };
          if (authHeader) headers['Authorization'] = authHeader;
          return fetch('/api/log-event', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(payload),
            signal: ctl ? ctl.signal : undefined,
          }).then(function (res) {
            if (!res.ok) throw new Error('door ' + res.status);
            return true;
          });
        } catch (e) { return null; }
      }
      // Attach the live session token when one exists so the door can
      // verify the caller and bind the row to the real account email.
      var tokenP = null;
      try {
        if (window.SupabaseDB && window.SupabaseDB.isEnabled()) {
          var c = window.SupabaseDB.client();
          if (c && c.auth && typeof c.auth.getSession === 'function') {
            tokenP = c.auth.getSession().then(function (r) {
              var s = r && r.data && r.data.session;
              return s && s.access_token ? 'Bearer ' + s.access_token : '';
            }).catch(function () { return ''; });
          }
        }
      } catch (e) { tokenP = null; }
      Promise.resolve(tokenP).then(function (t) { return sendDoor(t || ''); }).then(
        function (ok) {
          if (ok) return;
          throw new Error('door unavailable');
        }
      ).catch(function () {
        try {
          if (window.SupabaseDB && window.SupabaseDB.isEnabled()) {
            window.SupabaseDB.client()
              .rpc('log_admin_event', { p_event: event, p_email: payload.email })
              .then(null, function () {});
          }
        } catch (e) {}
      });
    } catch (e) {}
  }

  // Shared input checker. Block-hard: returns {ok:true,value} or
  // {ok:false,message}. Call per box on submit; first bad box stops save.
  // opts: {label, max, min, allowEmpty, noCode, slug, email, urlHttps,
  //        digits, intRange:[lo,hi], oneOf:[...]}
  function cleanField(value, opts) {
    opts = opts || {};
    var label = opts.label || 'This field';
    var v = (value === null || value === undefined) ? '' : String(value);
    v = v.replace(/^\s+|\s+$/g, '');
    if (v === '') {
      if (opts.allowEmpty) return { ok: true, value: '' };
      return { ok: false, message: label + ' is needed.' };
    }
    if (opts.max && v.length > opts.max) return { ok: false, message: label + ' must be ' + opts.max + ' letters or less.' };
    if (opts.min && v.length < opts.min) return { ok: false, message: label + ' must be at least ' + opts.min + ' letters.' };
    if (opts.noCode && /[<>"']/.test(v)) return { ok: false, message: label + ' cannot hold < > " or \'.' };
    if (opts.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)) return { ok: false, message: label + ' must be small letters, numbers and dash only.' };
    if (opts.email) {
      v = v.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return { ok: false, message: label + ' must look like name@site.' };
    }
    if (opts.urlHttps && !/^https:\/\//i.test(v)) return { ok: false, message: label + ' must start with https://.' };
    if (opts.digits && !/^\d+$/.test(v)) return { ok: false, message: label + ' must be digits only.' };
    if (opts.intRange) {
      var n = parseInt(v, 10);
      if (isNaN(n) || n < opts.intRange[0] || n > opts.intRange[1]) return { ok: false, message: label + ' must be a whole number from ' + opts.intRange[0] + ' to ' + opts.intRange[1] + '.' };
      v = String(n);
    }
    if (opts.oneOf && opts.oneOf.indexOf(v) === -1) return { ok: false, message: label + ' has a bad choice.' };
    return { ok: true, value: v };
  }

  // Search-box cleaner for public and admin lists. Caps length and strips
  // database wildcard + code signs. Returns safe string (may be empty).
  function cleanSearch(q, max) {
    var v = (q === null || q === undefined) ? '' : String(q);
    v = v.replace(/^\s+|\s+$/g, '').slice(0, max || 100);
    return v.replace(/[%_(),<>"']/g, '');
  }

  // Browser-memory budget: max N actions per windowMs per key.
  // Returns true if allowed (and counts it), false if over budget.
  function budget(key, max, windowMs) {
    try {
      var now = Date.now();
      var k = 'ms_budget_' + key;
      var list = [];
      try { list = JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { list = []; }
      list = list.filter(function (t) { return (now - t) < windowMs; });
      if (list.length >= max) return false;
      list.push(now);
      localStorage.setItem(k, JSON.stringify(list));
      return true;
    } catch (e) { return true; }
  }

  // Sidebar active — works under cleanUrls (/admin, /admin/videos, /admin/videos.html)
  function setActiveNav() {
    var seg = location.pathname.split('/').pop() || '';
    var path = seg || 'index.html';
    if (path === 'admin') path = 'index.html';
    else if (path.indexOf('.') === -1) path = path + '.html';
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      if (a.getAttribute('data-nav') === path) a.classList.add('bg-white/5', 'text-white');
    });
  }

  global.Admin = {
    API: API,
    request: request,
    getToken: getToken,
    getUser: getUser,
    setUser: setUser,
    setTokens: setTokens,
    clearTokens: clearTokens,
    requireAuth: requireAuth,
    isStaffRole: isStaffRole,
    STAFF_ROLES: STAFF_ROLES,
    escapeHtml: escapeHtml,
    auditRemote: auditRemote,
    cleanField: cleanField,
    cleanSearch: cleanSearch,
    budget: budget,
    logout: logout,
    slugify: slugify,
    fmtDate: fmtDate,
    toast: toast,
    setActiveNav: setActiveNav,
    useSupabase: useSupabase,
    supa: supa,
    supaDelete: supaDelete,
    deletesDisabled: deletesDisabled,
    normRow: normRow,
    supaList: supaList,
    toSnake: toSnake,
    supaOne: supaOne,
    supaSave: supaSave,
    supaUpload: supaUpload,
    optimizeImage: optimizeImage,
    imageExt: imageExt,
  };
})(window);
