-- MINIMSAAH - Phase 3: inline media hardening.
-- Run ONCE in Supabase Dashboard -> SQL Editor (after rls.sql / audit.sql /
-- phase2_audit_integrity.sql). Idempotent: safe to run twice.
--
-- WHY:
--   * Media rows and objects are no longer written by browsers. Uploads go
--     POST /api/media/upload-intent -> signed Storage PUT to incoming/ ->
--     POST /api/media/finalize (magic bytes + sharp normalize + media row).
--     Direct staff INSERT/UPDATE policies on public.media and Storage are
--     removed; only service_role (the two doors) can write.
--   * media_upload_intents is the durable intent ledger: it owns the signed
--     path, enforces 10 intents / 10 minutes / user across instances, and
--     records finalize status for idempotency. No browser policies, no grants.
--   * incoming/% is private so an un-finalized upload is never publicly
--     readable; finalized files live at a fresh server-chosen path.
--   * Article bodies accept at most 100,000 characters and 30 inline figure
--     lines server-side, matching the admin publish guards.

-- ─── 1. Upload intent ledger (service_role only) ───
create table if not exists public.media_upload_intents (
  id uuid primary key,
  user_id text not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('image', 'library')),
  original_name text not null,
  mime_type text not null,
  size bigint not null check (size > 0),
  ext text not null,
  storage_path text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'finalized', 'rejected', 'expired')),
  media_id text,
  final_url text,
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  finalized_at timestamptz
);

alter table public.media_upload_intents enable row level security;

-- Drop every policy a previous run or manual experiment could have added:
-- with RLS on and zero policies, anon/authenticated see nothing.
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'media_upload_intents'
  loop
    execute format('drop policy if exists %I on public.media_upload_intents', p.policyname);
  end loop;
end $$;

revoke all on table public.media_upload_intents from public, anon, authenticated;

create index if not exists media_upload_intents_user_created_idx
  on public.media_upload_intents(user_id, created_at desc);
create index if not exists media_upload_intents_status_expires_idx
  on public.media_upload_intents(status, expires_at);

-- ─── 2. Media table: read-only for staff via anon key ───
-- Every write goes through /api/media/finalize (service_role) or delete door.
drop policy if exists "staff_insert_media" on public.media;
drop policy if exists "staff_update_media" on public.media;
drop policy if exists "staff_read_media" on public.media;
create policy "staff_read_media" on public.media for select using (public.is_staff());

-- ─── 3. Storage: public read only for finalized objects ───
-- Temporary signed-upload objects live under incoming/ and stay unreadable.
drop policy if exists "staff_upload" on storage.objects;
drop policy if exists "staff_update" on storage.objects;
drop policy if exists "public_read" on storage.objects;
create policy "public_read" on storage.objects for select
using (bucket_id = 'minimsaah-media' and name not like 'incoming/%');

-- ─── 4. Server-side article body guard ───
-- Matches admin/js limits: body <= 100,000 chars, inline figures <= 30.
-- Counts both well-formed figure lines (![...) and legacy bare image URL
-- lines so the cap cannot be bypassed with malformed or loose tokens.
create or replace function public.guard_article_body()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  body_max constant integer := 100000;
  figure_limit constant integer := 30;
  fig_count integer;
begin
  if NEW.body is null then
    return NEW;
  end if;
  if char_length(NEW.body) > body_max then
    raise exception 'body too long';
  end if;
  select count(*) into fig_count
  from regexp_split_to_table(NEW.body, E'\r?\n') as fig(line)
  where btrim(fig.line) like '![%'
     or btrim(fig.line) ~* '^\(?\s*(https?://|/)[^\s()]+\.(jpe?g|png|gif|webp|avif)(\?[^\s()]*)?\s*\)?$';
  if fig_count > figure_limit then
    raise exception 'too many inline figures';
  end if;
  return NEW;
end;
$$;

drop trigger if exists guard_article_body on public.articles;
create trigger guard_article_body
before insert or update of body on public.articles
for each row execute function public.guard_article_body();

-- Verify after running:
-- select tablename, rowsecurity from pg_tables where tablename = 'media_upload_intents'; -- true
-- select policyname, cmd from pg_policies where tablename = 'media'; -- staff_read_media SELECT only
-- select policyname, cmd from pg_policies where tablename = 'objects' and schemaname = 'storage'; -- public_read SELECT
-- select tgname from pg_trigger where tgname = 'guard_article_body'; -- 1 row
