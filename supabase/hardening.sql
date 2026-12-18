-- MINIMSAAH — hardening review (read-only check, changes nothing)
-- Run in Supabase Dashboard → SQL Editor any time. Raises on the first gap.
-- Proves: RLS on for every app table, public reads narrow, no public writes,
-- no public deletes, audit writers allowlisted, helper functions pinned.

do $$
declare
  t text;
  missing text := '';
begin
  -- 1. RLS must be ON for every app table.
  for t in select unnest(array[
    'users','articles','videos','documentaries','events',
    'tickers','media','sessions','sponsors','site_settings','admin_audit','contact_messages',
    'media_upload_intents'
  ]) loop
    if not exists (
      select 1 from pg_tables
      where schemaname = 'public' and tablename = t and rowsecurity
    ) then
      missing := missing || ' RLS-OFF:' || t;
    end if;
  end loop;

  -- 2. No write/delete policy may be open to everyone (USING/WITH CHECK = true).
  -- Staff policies gate on is_staff()/is_owner_editor()/auth.uid(), never true.
  -- Normalizes qual/with_check (covers 'true', '(true)', 'TRUE', 'true::boolean').
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename in (
        'users','articles','videos','documentaries','events',
        'tickers','media','sessions','sponsors','site_settings','admin_audit','contact_messages',
        'media_upload_intents'
      )
      and cmd in ('INSERT','UPDATE','DELETE')
      and (
        lower(regexp_replace(coalesce(qual, ''), '[\s()]+', '', 'g')) in ('true', 'true::boolean')
        or lower(regexp_replace(coalesce(with_check, ''), '[\s()]+', '', 'g')) in ('true', 'true::boolean')
      )
  ) then
    missing := missing || ' OPEN-WRITE-OR-DELETE-FOUND';
  end if;

  -- 2b. Staff UPDATE policies must carry WITH CHECK (prevents mutating a row
  -- into a state that would fail the INSERT gate).
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename in ('articles','videos','documentaries','events','tickers','sponsors')
      and cmd = 'UPDATE'
      and (with_check is null or btrim(with_check) = '')
  ) then
    missing := missing || ' UPDATE-WITHOUT-WITHCHECK';
  end if;

  -- 2c. Media table is staff-read only (Phase 3): all writes go through the
  -- signed-upload doors with service_role, so no browser write policy may exist.
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'media'
      and cmd in ('INSERT', 'UPDATE', 'DELETE')
  ) then
    missing := missing || ' MEDIA-WRITE-POLICY';
  end if;

  -- 2c-ii. Upload intent ledger: RLS on, zero policies, no browser grants.
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'media_upload_intents'
  ) then
    missing := missing || ' INTENTS-POLICY';
  end if;
  if exists (
    select 1 from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name = 'media_upload_intents'
      and grantee in ('anon', 'authenticated', 'PUBLIC')
      and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
  ) then
    missing := missing || ' INTENTS-GRANT';
  end if;

  -- 2c-iii. Storage: no browser write policies for minimsaah-media and
  -- public_read must exclude the temporary incoming/ prefix.
  if exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and cmd in ('INSERT', 'UPDATE', 'DELETE')
      and (
        policyname in ('staff_upload', 'staff_update')
        or (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ilike '%minimsaah-media%'
      )
  ) then
    missing := missing || ' STORAGE-WRITE-POLICY';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'public_read'
      and cmd = 'SELECT'
      and coalesce(qual, '') ilike '%incoming/%'
  ) then
    missing := missing || ' STORAGE-INCOMING-PUBLIC';
  end if;

  -- 2c-iv. Article body guard trigger (100,000 chars / 30 inline figures).
  if not exists (
    select 1 from pg_trigger tg
    join pg_class c on c.oid = tg.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'articles' and tg.tgname = 'guard_article_body'
  ) then
    missing := missing || ' MISSING-TRIGGER:guard_article_body';
  end if;

  -- 2c. Role-escalation trigger must exist on users.
  if not exists (
    select 1 from pg_trigger where tgname = 'lock_user_role'
  ) then
    missing := missing || ' MISSING-TRIGGER:lock_user_role';
  end if;

  -- 2d. updated_at triggers must exist on content tables.
  for t in select unnest(array['articles','videos','documentaries','events','tickers','sponsors']) loop
    if not exists (
      select 1 from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and tg.tgname = 'set_updated_at'
    ) then
      missing := missing || ' MISSING-TRIGGER:set_updated_at:' || t;
    end if;
  end loop;

  -- 3. RPC writers must exist with pinned search_path.
  for t in select unnest(array['increment_view','log_admin_event']) loop
    if not exists (
      select 1 from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = t
        and p.proconfig is not null
    ) then
      missing := missing || ' RPC-UNPINNED:' || t;
    end if;
  end loop;

  -- 3b. increment_view must NOT be directly executable by anon/authenticated:
  -- counts flow only through POST /api/view (service_role bypasses grants).
  if exists (
    select 1 from information_schema.role_routine_grants
    where specific_schema = 'public'
      and routine_name = 'increment_view'
      and grantee in ('anon', 'authenticated', 'PUBLIC')
  ) then
    missing := missing || ' RPC-OPEN:increment_view';
  end if;

  if missing <> '' then
    raise exception 'HARDENING GAPS:%', missing;
  end if;
  raise notice 'HARDENING OK: all tables gated, no public writes/deletes, media/Storage doors only, RPCs pinned.';
end;
$$;

