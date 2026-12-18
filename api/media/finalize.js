/**
 * Vercel serverless route: POST /api/media/finalize
 * Body: { intentId, alt?, caption? }
 *
 * Signed-upload second half. Verifies the caller owns a pending, unexpired
 * intent created by the same ACTIVE staff account, downloads the uploaded
 * object with service_role, verifies its real magic bytes/size/dimensions,
 * normalizes images with sharp (resize cap, EXIF/GPS stripped, animated GIF
 * preserved) and writes the final object plus the media row with
 * service_role. Repeating the call for an already finalized intent returns
 * the stored result (idempotent). Browser roles cannot insert media rows or
 * write Storage directly; incoming/ objects are temporary and excluded from
 * public reads by the bucket policy.
 *
 * Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { staffDecision } from '../lib/staffAccess.js';
import {
  checkFile,
  fileClass,
  verifyContent,
  canonicalMime,
  maxBytesFor,
  extOf,
  BUCKET,
} from '../lib/mediaPolicy.js';
import { normalizeImage } from '../lib/imageNormalize.js';

const STAFF_ROLES = ['OWNER', 'EDITOR', 'JOURNALIST', 'VIDEOGRAPHER'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NORMALIZE_MESSAGES = [
  'Only image files are allowed (JPG, PNG, GIF, WebP, AVIF)',
  'Image dimensions are too large',
  'Image dimensions are missing',
  'Image could not be read',
  'Image too large (max 8 MB)',
];

function readBody(req) {
  try {
    if (req.body && typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') return JSON.parse(req.body);
  } catch (e) {}
  return {};
}

function cleanMeta(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function blobToBuffer(data) {
  if (!data) return null;
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data);
  if (typeof data.arrayBuffer === 'function') return Buffer.from(await data.arrayBuffer());
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function normalizeErrorMessage(err) {
  const msg = String((err && err.message) || '');
  return NORMALIZE_MESSAGES.indexOf(msg) !== -1 ? msg : 'Image could not be read';
}

export default async function handler(req, res) {
  if (res.setHeader) res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const env = process.env;
  const headers = req.headers || {};
  const auth = String(headers['authorization'] || headers['Authorization'] || '');
  if (!auth.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    res.status(500).json({ error: 'Server not configured' });
    return;
  }
  const supaUser = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: auth } },
  });
  const supaAdmin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const { data: { user }, error: uErr } = await supaUser.auth.getUser();
  if (uErr || !user) {
    res.status(401).json({ error: 'Invalid token' });
    return;
  }

  async function audit(event, success, detail) {
    try {
      await supaAdmin.from('admin_audit').insert({
        event,
        email: user.email || null,
        success: !!success,
        detail: String(detail || '').slice(0, 500),
        actor_id: user.id,
        source: 'verified',
      });
    } catch (e) {}
  }

  async function removeObjects(paths) {
    const clean = paths.filter(function (p) { return typeof p === 'string' && p.length > 0; });
    if (!clean.length) return;
    try { await supaAdmin.storage.from(BUCKET).remove(clean); } catch (e) {}
  }

  // DB profile is the ONLY truth. Fail closed; never read user_metadata.
  let decision = { allowed: false, role: '', reason: 'error' };
  try {
    const { data: profile, error: pErr } = await supaAdmin
      .from('users')
      .select('role,status')
      .eq('id', user.id)
      .maybeSingle();
    decision = staffDecision(pErr ? null : profile, STAFF_ROLES);
  } catch (e) {}
  if (!decision.allowed) {
    await audit('upload_finalize_failed', false, 'finalize:forbidden:' + decision.reason);
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const body = readBody(req);
  const intentId = typeof body.intentId === 'string' ? body.intentId.trim() : '';
  if (!UUID_RE.test(intentId)) {
    res.status(400).json({ error: 'Bad request' });
    return;
  }
  const alt = cleanMeta(body.alt, 500);
  const caption = cleanMeta(body.caption, 1000);

  async function setIntent(patch) {
    try {
      await supaAdmin.from('media_upload_intents').update(patch).eq('id', intentId);
    } catch (e) {}
  }

  let intent;
  try {
    const { data, error } = await supaAdmin
      .from('media_upload_intents')
      .select('*')
      .eq('id', intentId)
      .maybeSingle();
    if (error) {
      await audit('upload_finalize_failed', false, 'finalize:lookup-failed');
      res.status(500).json({ error: 'Server not configured' });
      return;
    }
    intent = data;
  } catch (e) {
    await audit('upload_finalize_failed', false, 'finalize:lookup-failed');
    res.status(500).json({ error: 'Server not configured' });
    return;
  }
  if (!intent) {
    await audit('upload_finalize_failed', false, 'finalize:not-found');
    res.status(404).json({ error: 'Upload not found' });
    return;
  }
  if (intent.user_id !== user.id) {
    await audit('upload_finalize_failed', false, 'finalize:owner');
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (intent.status === 'finalized' && intent.result && typeof intent.result === 'object') {
    res.status(200).json(Object.assign({ ok: true }, intent.result));
    return;
  }
  if (intent.status === 'processing') {
    await audit('upload_finalize_failed', false, 'finalize:in-progress');
    res.status(409).json({ error: 'Upload is already being finalized' });
    return;
  }
  if (intent.status !== 'pending') {
    await audit('upload_finalize_failed', false, 'finalize:status:' + String(intent.status || 'unknown'));
    res.status(409).json({ error: 'Upload is no longer valid' });
    return;
  }
  const expiresMs = Date.parse(String(intent.expires_at || ''));
  if (!isFinite(expiresMs) || expiresMs <= Date.now()) {
    await setIntent({ status: 'expired' });
    await removeObjects([intent.storage_path]);
    await audit('upload_finalize_failed', false, 'finalize:expired');
    res.status(410).json({ error: 'Upload expired' });
    return;
  }
  const metaReason = checkFile(intent.kind, intent.original_name, intent.mime_type, Number(intent.size));
  if (metaReason) {
    await setIntent({ status: 'rejected' });
    await removeObjects([intent.storage_path]);
    await audit('upload_finalize_failed', false, 'finalize:intent-invalid');
    res.status(400).json({ error: metaReason });
    return;
  }

  // Claim the intent atomically so concurrent finalize calls cannot insert
  // two media rows for the same upload.
  try {
    const { data: claimed, error: cErr } = await supaAdmin
      .from('media_upload_intents')
      .update({ status: 'processing' })
      .eq('id', intentId)
      .eq('status', 'pending')
      .select('id');
    if (cErr) {
      await audit('upload_finalize_failed', false, 'finalize:claim-failed');
      res.status(500).json({ error: 'Server not configured' });
      return;
    }
    if (!claimed || !claimed.length) {
      const { data: again } = await supaAdmin
        .from('media_upload_intents')
        .select('status,result')
        .eq('id', intentId)
        .maybeSingle();
      if (again && again.status === 'finalized' && again.result && typeof again.result === 'object') {
        res.status(200).json(Object.assign({ ok: true }, again.result));
        return;
      }
      await audit('upload_finalize_failed', false, 'finalize:already-claimed');
      res.status(409).json({ error: 'Upload is already being finalized' });
      return;
    }
  } catch (e) {
    await audit('upload_finalize_failed', false, 'finalize:claim-failed');
    res.status(500).json({ error: 'Server not configured' });
    return;
  }

  // Rejected uploads are terminal and their temporary object is removed.
  // Transient failures release the claim back to pending so the client can
  // retry finalize while the signed object still exists.
  let finalPath = null;
  async function fail(http, error, reason, opts) {
    opts = opts || {};
    if (opts.terminal) {
      await setIntent({ status: 'rejected' });
      await removeObjects([intent.storage_path]);
    } else {
      if (opts.finalPath) await removeObjects([opts.finalPath]);
      await setIntent({ status: 'pending' });
    }
    await audit('upload_finalize_failed', false, 'finalize:' + reason);
    res.status(http).json({ error });
    return;
  }

  let bytes;
  try {
    const { data: blob, error: dErr } = await supaAdmin.storage.from(BUCKET).download(intent.storage_path);
    if (dErr || !blob) {
      await fail(400, 'Upload not found in storage', 'missing-object', { terminal: true });
      return;
    }
    bytes = await blobToBuffer(blob);
    if (!bytes) throw new Error('empty');
  } catch (e) {
    await fail(400, 'Upload not found in storage', 'missing-object', { terminal: true });
    return;
  }
  if (!bytes.length) {
    await fail(400, 'Upload is empty', 'empty-object', { terminal: true });
    return;
  }

  const cls = fileClass(intent.kind, intent.original_name, intent.mime_type);
  const maxBytes = maxBytesFor(intent.kind, intent.original_name, intent.mime_type);
  if (bytes.length > maxBytes) {
    const msg = cls === 'video' ? 'File too large (max 50 MB)' : (cls === 'image' ? 'Image too large (max 8 MB)' : 'File too large (max 8 MB)');
    await fail(400, msg, 'too-large', { terminal: true });
    return;
  }
  const contentReason = verifyContent(intent.kind, intent.original_name, intent.mime_type, bytes);
  if (contentReason) {
    await fail(400, contentReason, 'magic-mismatch', { terminal: true });
    return;
  }

  let finalMime;
  let finalSize;
  let finalWidth = null;
  let finalHeight = null;
  let finalType;
  let finalExt;

  if (cls === 'image') {
    let norm;
    try {
      norm = await normalizeImage(bytes);
    } catch (e) {
      await fail(400, normalizeErrorMessage(e), 'normalize', { terminal: true });
      return;
    }
    finalExt = norm.ext;
    finalMime = norm.mime;
    finalSize = norm.size;
    finalWidth = norm.width;
    finalHeight = norm.height;
    finalType = 'IMAGE';
    bytes = norm.buffer;
  } else {
    const ext = extOf(intent.original_name);
    if (!ext) {
      await fail(400, 'Bad request', 'intent-invalid', { terminal: true });
      return;
    }
    finalExt = ext;
    finalMime = canonicalMime(intent.kind, intent.original_name);
    finalSize = bytes.length;
    finalType = cls === 'video' ? 'VIDEO' : 'DOCUMENT';
  }

  // Every finalized object gets a fresh server-chosen public path; the
  // incoming/ object stays private (bucket policy) and is deleted on success.
  const finalFilename = randomUUID() + finalExt;
  try {
    const { error: upErr } = await supaAdmin.storage.from(BUCKET).upload(finalFilename, bytes, {
      contentType: finalMime,
      cacheControl: '31536000',
      upsert: false,
    });
    if (upErr) throw new Error('upload failed');
    finalPath = finalFilename;
  } catch (e) {
    await fail(500, 'Could not save upload', 'store-failed', {});
    return;
  }

  let publicUrl = '';
  try {
    publicUrl = supaAdmin.storage.from(BUCKET).getPublicUrl(finalFilename).data.publicUrl;
  } catch (e) {}
  if (!publicUrl) {
    await fail(500, 'Could not save upload', 'url-failed', { finalPath: finalFilename });
    return;
  }

  const mediaId = randomUUID();
  const result = {
    id: mediaId,
    url: publicUrl,
    filename: finalFilename,
    width: finalWidth,
    height: finalHeight,
    mime: finalMime,
    size: finalSize,
  };
  try {
    const { error: mErr } = await supaAdmin.from('media').insert({
      id: mediaId,
      filename: finalFilename,
      original_name: intent.original_name,
      mime_type: finalMime,
      size: finalSize,
      url: publicUrl,
      alt: alt || null,
      caption: caption || null,
      width: finalWidth,
      height: finalHeight,
      type: finalType,
      uploader_id: user.id,
    });
    if (mErr) throw new Error('insert failed');
  } catch (e) {
    await fail(500, 'Could not save upload', 'media-insert-failed', { finalPath: finalFilename });
    return;
  }

  try {
    const { error: uErr2 } = await supaAdmin.from('media_upload_intents').update({
      status: 'finalized',
      media_id: mediaId,
      final_url: publicUrl,
      result,
      finalized_at: new Date().toISOString(),
    }).eq('id', intentId);
    if (uErr2) throw new Error('intent update failed');
  } catch (e) {
    try { await supaAdmin.from('media').delete().eq('id', mediaId); } catch (e2) {}
    await fail(500, 'Could not save upload', 'intent-update-failed', { finalPath: finalFilename });
    return;
  }
  await removeObjects([intent.storage_path]);

  await audit('upload_finalized', true, `finalize:${finalType}:${finalMime}:${finalSize}`);
  res.status(200).json(Object.assign({ ok: true }, result));
}
