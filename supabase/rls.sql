-- MINIMSAAH — Supabase RLS for beta (Pages + Supabase direct)
-- Run in Supabase Dashboard → SQL Editor. Single project holds DB+Storage.
-- Roles: OWNER, EDITOR, JOURNALIST, VIDEOGRAPHER, SUBSCRIBER - stored ONLY in
-- public.users.role. The role inside auth.users.user_metadata is display data
-- and self-writable by any account (auth.updateUser), so no policy reads it.

-- 1. Enable RLS
alter table public.users enable row level security;
alter table public.articles enable row level security;
alter table public.videos enable row level security;
alter table public.documentaries enable row level security;
alter table public.events enable row level security;
alter table public.tickers enable row level security;
alter table public.media enable row level security;
alter table public.sessions enable row level security;
-- sessions: deny-all via PostgREST (no policies). Direct Postgres (Prisma/local
-- dev) bypasses RLS so backend register/login/refresh/logout keep working.

-- 2. Helpers: is staff / is owner-editor - the DATABASE is the only truth.
-- SECURITY DEFINER so they can read public.users regardless of the caller's
-- own row visibility; search_path pinned. auth.uid() is the verified session
-- id from the JWT. status must be ACTIVE, so suspension bites immediately.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.users u
    where u.id = auth.uid()::text
      and u.role::text in ('OWNER', 'EDITOR', 'JOURNALIST', 'VIDEOGRAPHER')
      and u.status::text = 'ACTIVE'
  );
$$;

create or replace function public.is_owner_editor()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.users u
    where u.id = auth.uid()::text
      and u.role::text in ('OWNER', 'EDITOR')
      and u.status::text = 'ACTIVE'
  );
$$;

-- 3. Public read: PUBLISHED only
drop policy if exists "public_read_published" on public.articles;
create policy "public_read_published" on public.articles for select using (status = 'PUBLISHED');

drop policy if exists "public_read_published" on public.videos;
create policy "public_read_published" on public.videos for select using (status = 'PUBLISHED');

drop policy if exists "public_read_published" on public.documentaries;
create policy "public_read_published" on public.documentaries for select using (status = 'PUBLISHED');

drop policy if exists "public_read_published" on public.events;
create policy "public_read_published" on public.events for select using (status = 'PUBLISHED');

drop policy if exists "public_read_active" on public.tickers;
create policy "public_read_active" on public.tickers for select using (active = true);

drop policy if exists "staff_read_all" on public.articles;
create policy "staff_read_all" on public.articles for select using (public.is_staff());

drop policy if exists "staff_read_all" on public.videos;
create policy "staff_read_all" on public.videos for select using (public.is_staff());

drop policy if exists "staff_read_all" on public.documentaries;
create policy "staff_read_all" on public.documentaries for select using (public.is_staff());

drop policy if exists "staff_read_all" on public.events;
create policy "staff_read_all" on public.events for select using (public.is_staff());

drop policy if exists "staff_read_all" on public.tickers;
create policy "staff_read_all" on public.tickers for select using (public.is_staff());

-- 4. Writes: staff via anon key (fast path for beta)
drop policy if exists "staff_insert" on public.articles;
-- Attribution bound at the database: staff can only create rows they own.
create policy "staff_insert" on public.articles for insert
with check (public.is_staff() and author_id = (auth.uid())::text);

drop policy if exists "staff_update" on public.articles;
create policy "staff_update" on public.articles for update using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff_insert" on public.videos;
create policy "staff_insert" on public.videos for insert
with check (public.is_staff() and author_id = (auth.uid())::text);

drop policy if exists "staff_update" on public.videos;
create policy "staff_update" on public.videos for update using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff_insert" on public.documentaries;
create policy "staff_insert" on public.documentaries for insert
with check (public.is_staff() and author_id = (auth.uid())::text);

drop policy if exists "staff_update" on public.documentaries;
create policy "staff_update" on public.documentaries for update using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff_insert" on public.events;
create policy "staff_insert" on public.events for insert
with check (public.is_staff() and author_id = (auth.uid())::text);

drop policy if exists "staff_update" on public.events;
create policy "staff_update" on public.events for update using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff_write_tickers" on public.tickers;
-- Split: INSERT/UPDATE stay staff-wide (ticker add/toggle for all staff roles);
-- DELETE restricted to OWNER/EDITOR. No anon delete, matching other tables.
drop policy if exists "staff_insert_tickers" on public.tickers;
create policy "staff_insert_tickers" on public.tickers for insert with check (public.is_staff());

drop policy if exists "staff_update_tickers" on public.tickers;
create policy "staff_update_tickers" on public.tickers for update using (public.is_staff()) with check (public.is_staff());

drop policy if exists "staff_delete_tickers" on public.tickers;
create policy "staff_delete_tickers" on public.tickers for delete using (public.is_owner_editor());

-- 4b. Media library rows: staff-read only (no anon access — public pages use
-- bucket URLs directly, never this table). No INSERT/UPDATE/DELETE policies:
-- every write goes through the signed-upload doors (/api/media/upload-intent
-- -> /api/media/finalize) and /api/admin/delete with service_role (Phase 3).
drop policy if exists "staff_read_media" on public.media;
create policy "staff_read_media" on public.media for select using (public.is_staff());
drop policy if exists "staff_insert_media" on public.media;
drop policy if exists "staff_update_media" on public.media;

-- 4c. Upload intent ledger: service-role only. RLS on, zero policies, no
-- grants to browser roles. Created in schema.sql / phase3_inline_media.sql.
alter table public.media_upload_intents enable row level security;
revoke all on table public.media_upload_intents from public, anon, authenticated;

-- 5. Deletes + role changes: BLOCKED via anon, must go via Pages Functions (service_role)
-- No delete policy for anon = deletes fail by default. Functions use service_role to delete.

-- 6. Profiles: users can read own profile, staff can read all
drop policy if exists "own_profile" on public.users;
create policy "own_profile" on public.users for select using (auth.uid()::text = id or public.is_staff());

drop policy if exists "staff_update_users" on public.users;
-- WITH CHECK mirrors USING (both are JWT predicates against the caller).
-- Role changes are locked separately by the lock_user_role trigger below
-- (NEW/OLD are only legal inside triggers, never in policy expressions).
create policy "staff_update_users" on public.users for update using (public.is_owner_editor()) with check (public.is_owner_editor());

-- Own-profile edit: any authenticated user may update ONLY their own row.
-- Role/status escalation stays impossible: the trigger below blocks role
-- changes (non-OWNER) and self-status changes (non-OWNER/service_role).
-- Shipping atomically with the trigger extension is mandatory.
drop policy if exists "own_profile_update" on public.users;
create policy "own_profile_update" on public.users for update to authenticated using (auth.uid()::text = id) with check (auth.uid()::text = id);

-- Role-escalation lock: the ONLY writer of public.users.role via anon key
-- paths is nonexistent in-app (role changes go through service_role
-- auth-migrate/Functions, which bypass RLS but NOT triggers). Fires only
-- when role actually changes, so status-only updates (e.g. suspend) pass
-- through untouched. Allows service_role + an ACTIVE OWNER row in the
-- database, nobody else (a self-written metadata claim does not count).
-- Self-status lock: a user may not change their OWN status (would allow
-- self-unsuspend); OWNER suspending OTHERS still passes (OLD.id is not self).
-- Direct-DB writes (NULL JWT: Prisma local dev, SQL editor, pg_dump restore)
-- bypass RLS but NOT this trigger, so NULL JWT must pass through.
create or replace function public.lock_user_role()
returns trigger language plpgsql as $$
begin
  if auth.jwt() is null then return NEW; end if;
  if NEW.role is distinct from OLD.role then
    if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then return NEW; end if;
    if exists (
      select 1 from public.users u
      where u.id = auth.uid()::text and u.role::text = 'OWNER' and u.status::text = 'ACTIVE'
    ) then return NEW; end if;
    raise exception 'role changes restricted';
  end if;
  if NEW.status is distinct from OLD.status and OLD.id::text = (auth.uid())::text then
    if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then return NEW; end if;
    if exists (
      select 1 from public.users u
      where u.id = auth.uid()::text and u.role::text = 'OWNER' and u.status::text = 'ACTIVE'
    ) then return NEW; end if;
    raise exception 'status changes restricted';
  end if;
  return NEW;
end;
$$;

drop trigger if exists lock_user_role on public.users;
create trigger lock_user_role before update of role, status on public.users
for each row execute function public.lock_user_role();

-- 6b. updated_at maintenance: staff updates via anon key cannot be trusted
-- to stamp updated_at, so the DB does it. One function, one trigger per
-- content table. Idempotent.
create or replace function public.handle_updated_at()
returns trigger language plpgsql as $$
begin
  NEW.updated_at = now();
  return NEW;
end;
$$;

drop trigger if exists set_updated_at on public.articles;
create trigger set_updated_at before update on public.articles
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.videos;
create trigger set_updated_at before update on public.videos
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.documentaries;
create trigger set_updated_at before update on public.documentaries
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.events;
create trigger set_updated_at before update on public.events
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.tickers;
create trigger set_updated_at before update on public.tickers
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.sponsors;
create trigger set_updated_at before update on public.sponsors
for each row execute function public.handle_updated_at();
drop trigger if exists set_updated_at on public.site_settings;
create trigger set_updated_at before update on public.site_settings
for each row execute function public.handle_updated_at();

-- 6c. Author attribution is immutable for per-user JWTs. Editors can edit
-- each other's content; they cannot silently re-attribute it to someone
-- else. No per-user JWT (service doors, SQL editor, migrations) passes.
create or replace function public.protect_author_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.author_id is distinct from old.author_id then
    if auth.uid() is null then return new; end if;
    raise exception 'author_id is immutable';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_author_id on public.articles;
create trigger protect_author_id before update on public.articles
for each row execute function public.protect_author_id();
drop trigger if exists protect_author_id on public.videos;
create trigger protect_author_id before update on public.videos
for each row execute function public.protect_author_id();
drop trigger if exists protect_author_id on public.documentaries;
create trigger protect_author_id before update on public.documentaries
for each row execute function public.protect_author_id();
drop trigger if exists protect_author_id on public.events;
create trigger protect_author_id before update on public.events
for each row execute function public.protect_author_id();

-- 6d. Article body guard: server-side cap matching the admin editor.
-- body <= 100,000 chars; inline figure lines (including legacy loose image
-- URL lines) <= 30. Existing rows are not rewritten by the migration; the
-- guard applies to inserts and body updates.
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
create trigger guard_article_body before insert or update of body on public.articles
for each row execute function public.guard_article_body();

-- 7. View count RPC (called ONLY by the /api/view server door via
-- service_role, which stamps per-IP caps browsers cannot forge).
-- Anonymous direct execution is revoked: browsers must go through the door.
-- Apply order: run this file, then confirm HARDENING OK. If this revoke is
-- applied before /api/view deploys, counts pause (content never breaks).
create or replace function public.increment_view(table_name text, row_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if table_name not in ('articles', 'videos', 'documentaries') then
    raise exception 'invalid table_name';
  end if;
  if row_id is null or length(row_id) > 64 or row_id !~ '^[A-Za-z0-9_-]+$' then
    raise exception 'invalid row_id';
  end if;
  if table_name = 'articles' then update public.articles set view_count = view_count + 1 where id = row_id;
  elsif table_name = 'videos' then update public.videos set view_count = view_count + 1 where id = row_id;
  elsif table_name = 'documentaries' then update public.documentaries set view_count = view_count + 1 where id = row_id;
  end if;
end;
$$;

-- Browsers count via POST /api/view only. Direct anon/authenticated
-- execution is revoked so the RPC cannot be replayed outside the door's
-- per-IP caps. PUBLIC is revoked too: Postgres grants new functions to
-- PUBLIC by default, which covers everyone even after named roles go.
-- service_role (the door) bypasses grants, unaffected.
revoke execute on function public.increment_view(text, text) from public, anon, authenticated;
