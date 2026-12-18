/**
 * Shared media upload policy for the signed-upload doors and admin/js/admin.js.
 *
 * Caps mirror admin/js/admin.js EXACTLY (drift is a test failure):
 * IMAGE_EXTS, IMAGE_MAX_BYTES, LIBRARY_VIDEO_EXTS, LIBRARY_DOC_EXTS,
 * LIBRARY_VIDEO_MAX_BYTES, BLOCKED_EXTS.
 *
 * Pure functions only: no clients, no network, no Node-only APIs.
 */

export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif'];
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IMAGE_MAX_EDGE = 2000;
export const IMAGE_MAX_PIXELS = 50 * 1000 * 1000;
export const LIBRARY_VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.m4v', '.ogg'];
export const LIBRARY_DOC_EXTS = ['.pdf', '.doc', '.docx'];
export const LIBRARY_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const BLOCKED_EXTS = ['.svg', '.html', '.htm', '.js', '.mjs', '.php', '.exe', '.sh', '.bat', '.cmd', '.ps1'];

export const BUCKET = 'minimsaah-media';
export const BODY_MAX_CHARS = 100000;
export const FIGURE_LIMIT = 30;
export const UPLOAD_INTENT_LIMIT = 10;
export const UPLOAD_INTENT_WINDOW_MS = 10 * 60 * 1000;
export const UPLOAD_INTENT_TTL_MS = 15 * 60 * 1000;

export const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];

export function extOf(name) {
  const m = String(name || '').match(/\.[a-z0-9]+$/i);
  return (m ? m[0] : '').toLowerCase();
}

// Returns 'image' | 'video' | 'doc' | ''. Mirrors the browser pre-check.
export function fileClass(kind, filename, mime) {
  const fn = typeof filename === 'string' ? filename : '';
  const ext = extOf(fn);
  const m = typeof mime === 'string' ? mime.toLowerCase().trim() : '';
  if (fn.length === 0 || fn.length > 200) return '';
  if (BLOCKED_EXTS.indexOf(ext) !== -1) return '';
  const isImg = m.indexOf('image/') === 0 && IMAGE_EXTS.indexOf(ext) !== -1;
  if (kind === 'image') return isImg ? 'image' : '';
  if (kind === 'library') {
    if (isImg) return 'image';
    if (m.indexOf('video/') === 0 && LIBRARY_VIDEO_EXTS.indexOf(ext) !== -1) return 'video';
    if (LIBRARY_DOC_EXTS.indexOf(ext) !== -1
      && (m === '' || m.indexOf('application/') === 0 || m.indexOf('text/') === 0)) return 'doc';
    return '';
  }
  return '';
}

// Returns '' when allowed, else the fixed-word reason.
export function checkFile(kind, filename, mime, size) {
  if (typeof filename !== 'string' || !filename || filename.length > 200 || /[\u0000-\u001f\u007f]/.test(filename)) {
    return 'Bad request';
  }
  if (typeof size !== 'number' || !isFinite(size) || !(size > 0)) return 'Bad request';
  const m = typeof mime === 'string' ? mime.toLowerCase().trim() : '';
  const cls = fileClass(kind, filename, m);
  if (!cls) {
    if (BLOCKED_EXTS.indexOf(extOf(filename)) !== -1) return 'File type not allowed';
    if (kind === 'image') return 'Only image files are allowed (JPG, PNG, GIF, WebP, AVIF)';
    if (kind === 'library') {
      return 'Only images, videos and documents (PDF/DOC) are allowed';
    }
    return 'Bad request';
  }
  if (cls === 'video') {
    if (size > LIBRARY_VIDEO_MAX_BYTES) return 'File too large (max 50 MB)';
    return '';
  }
  if (size > IMAGE_MAX_BYTES) {
    return kind === 'image' ? 'Image too large (max 8 MB)' : 'File too large (max 8 MB)';
  }
  return '';
}

export function maxBytesFor(kind, filename, mime) {
  const cls = fileClass(kind, filename, mime);
  return cls === 'video' ? LIBRARY_VIDEO_MAX_BYTES : IMAGE_MAX_BYTES;
}

function ascii(bytes, start, end) {
  let out = '';
  for (let i = start; i < end && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

// Sniff the real file signature. Never trusts the browser-supplied MIME.
export function detectMagic(input) {
  if (!input) return '';
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length < 2) return '';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 6) {
    const gif = ascii(b, 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  }
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 5 && ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0
    && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1) return 'application/msword';
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b
    && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)) return 'application/zip';
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (b.length >= 4 && ascii(b, 0, 4) === 'OggS') return 'video/ogg';
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12).toLowerCase();
    const head = ascii(b, 0, Math.min(b.length, 64)).toLowerCase();
    // AVIF often uses a generic mif1 major brand with avif/avis in the
    // compatible-brands list; inspect the whole ftyp box head first.
    if (brand === 'avif' || brand === 'avis' || /\b(avif|avis)\b/.test(head.replace(/[^a-z0-9]/g, ' '))) {
      return 'image/avif';
    }
    if (brand.indexOf('qt') === 0) return 'video/quicktime';
    if (brand.indexOf('heic') === 0 || brand.indexOf('heix') === 0 || brand === 'mif1') return 'image/heic';
    if (brand.indexOf('m4a') === 0) return 'audio/mp4';
    return 'video/mp4';
  }
  return '';
}

function matchesDeclaredType(cls, filename, actual) {
  if (!actual) return false;
  if (cls === 'image') {
    return IMAGE_MIMES.indexOf(actual) !== -1;
  }
  const ext = extOf(filename);
  if (cls === 'video') {
    if (ext === '.mp4' || ext === '.m4v') return actual === 'video/mp4' || actual === 'video/quicktime';
    if (ext === '.mov') return actual === 'video/quicktime' || actual === 'video/mp4';
    if (ext === '.webm') return actual === 'video/webm';
    if (ext === '.ogg') return actual === 'video/ogg';
    return false;
  }
  if (cls === 'doc') {
    if (ext === '.pdf') return actual === 'application/pdf';
    if (ext === '.docx') return actual === 'application/zip';
    if (ext === '.doc') return actual === 'application/msword';
  }
  return false;
}

// Verify the uploaded bytes match the declared class. Images still go through
// sharp in the finalize door; this is the first magic-byte gate for all kinds.
export function verifyContent(kind, filename, mime, bytes) {
  const cls = fileClass(kind, filename, mime);
  if (!cls) return 'Bad request';
  const actual = detectMagic(bytes);
  if (!actual) return 'File content is not a supported type';
  if (!matchesDeclaredType(cls, filename, actual)) return 'File content does not match its type';
  return '';
}

// Server-derived MIME for non-image library files (images use sharp format).
export function canonicalMime(kind, filename) {
  const ext = extOf(filename);
  if (LIBRARY_VIDEO_EXTS.indexOf(ext) !== -1) {
    if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
    if (ext === '.webm') return 'video/webm';
    if (ext === '.mov') return 'video/quicktime';
    if (ext === '.ogg') return 'video/ogg';
  }
  if (LIBRARY_DOC_EXTS.indexOf(ext) !== -1) {
    if (ext === '.pdf') return 'application/pdf';
    if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (ext === '.doc') return 'application/msword';
  }
  return 'application/octet-stream';
}
