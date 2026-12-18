/**
 * Vercel serverless route: POST /api/media/upload-intent
 * Body: { filename, mime, size, kind: 'image' | 'library' }
 *
 * Signed-upload first half. Verifies the caller is ACTIVE staff from the
 * database profile, re-checks type/size against the shared media policy,
 * enforces a durable 10-per-10-minute per-user cap on media_upload_intents,
 * creates a short-lived intent row and returns a Storage signed-upload
 * token bound to that server-chosen path. The browser uploads straight to
 * Storage for that single path; nothing becomes media until
 * POST /api/media/finalize verifies the bytes and inserts the row with
 * service_role.
 *
 * Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { staffDecision } from '../lib/staffAccess.js';
import {
  checkFile,
  extOf,
  BUCKET,
  UPLOAD_INTENT_LIMIT,
  UPLOAD_INTENT_WINDOW_MS,
  UPLOAD_INTENT_TTL_MS,
} from '../lib/mediaPolicy.js';

const STAFF_ROLES = ['OWNER', 'EDITOR', 'JOURNALIST', 'VIDEOGRAPHER'];

function readBody(req) {
  try {
    if (req.body && typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') return JSON.parse(req.body);
  } catch (e) {}
  return {};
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

  // DB profile is the ONLY truth. Fail closed on read error, missing row,
  // blank role or any non-ACTIVE status. Never read user_metadata here.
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
    await audit('upload_intent_denied', false, 'upload-intent:' + decision.reason);
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const body = readBody(req);
  const kind = body.kind === 'library' ? 'library' : body.kind === 'image' ? 'image' : '';
  const filename = typeof body.filename === 'string' ? body.filename : '';
  const mime = typeof body.mime === 'string' ? body.mime : '';
  const size = typeof body.size === 'number' ? body.size : NaN;
  const reason = checkFile(kind, filename, mime, size);
  if (reason) {
    await audit('upload_rejected', false, `upload-intent:${kind || 'unknown'}:${extOf(filename) || 'noext'}`);
    res.status(400).json({ error: reason });
    return;
  }

  // Durable cap: count all intent rows (pending or finished) for this user in
  // the rolling window. A DB error fails closed - no silent unlimited uploads.
  try {
    const since = new Date(Date.now() - UPLOAD_INTENT_WINDOW_MS).toISOString();
    const { count, error: rlErr } = await supaAdmin
      .from('media_upload_intents')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .gte('created_at', since);
    if (rlErr) {
      await audit('upload_rejected', false, 'upload-intent:rate-check-failed');
      res.status(500).json({ error: 'Server not configured' });
      return;
    }
    if (typeof count === 'number' && count >= UPLOAD_INTENT_LIMIT) {
      if (res.setHeader) res.setHeader('Retry-After', '600');
      await audit('upload_rejected', false, 'upload-intent:rate-limited');
      res.status(429).json({ error: 'Too many uploads. Wait a bit.' });
      return;
    }
  } catch (e) {
    await audit('upload_rejected', false, 'upload-intent:rate-check-failed');
    res.status(500).json({ error: 'Server not configured' });
    return;
  }

  const intentId = randomUUID();
  const ext = extOf(filename);
  const storagePath = 'incoming/' + intentId + ext;
  const expiresAt = new Date(Date.now() + UPLOAD_INTENT_TTL_MS).toISOString();
  try {
    const { error: insErr } = await supaAdmin.from('media_upload_intents').insert({
      id: intentId,
      user_id: user.id,
      kind,
      original_name: filename,
      mime_type: mime.toLowerCase().trim(),
      size: Math.round(size),
      ext,
      storage_path: storagePath,
      status: 'pending',
      expires_at: expiresAt,
    });
    if (insErr) {
      await audit('upload_rejected', false, 'upload-intent:store-failed');
      res.status(500).json({ error: 'Server not configured' });
      return;
    }
  } catch (e) {
    await audit('upload_rejected', false, 'upload-intent:store-failed');
    res.status(500).json({ error: 'Server not configured' });
    return;
  }

  let signed;
  try {
    const r = await supaAdmin.storage.from(BUCKET).createSignedUploadUrl(storagePath, { upsert: false });
    if (r.error || !r.data || !r.data.token) throw new Error('sign failed');
    signed = r.data;
  } catch (e) {
    try {
      await supaAdmin.from('media_upload_intents').update({ status: 'rejected' }).eq('id', intentId);
    } catch (e2) {}
    await audit('upload_rejected', false, `upload-intent:${kind}:${ext}:sign-failed`);
    res.status(500).json({ error: 'Upload could not be prepared' });
    return;
  }

  await audit('upload_approved', true, `upload-intent:${kind}:${ext}:${Math.round(size)}`);
  res.status(200).json({
    ok: true,
    intentId,
    bucket: BUCKET,
    path: storagePath,
    token: signed.token,
    signedUrl: signed.signedUrl,
    expiresAt,
  });
}
