-- MINIMSAAH — media backfill for the live content rows.
--
-- Why this file exists: the public pages now always render a real cover or a
-- branded MINIMSAAH fallback. This script fills the rows that have a verified
-- photo on file, removes the seed-data demo video still, and retires the two
-- test/duplicate video rows. It never overwrites an existing real cover.
--
-- Run in the Supabase SQL editor (or paste into the admin SQL door when it is
-- available). The anon key cannot write, so this is a deliberate staff step.
-- Safe to re-run: every update is guarded by an empty/known-bad condition.

begin;

-- ─── Articles ────────────────────────────────────────────────────────────
-- Derby-day report: Ghana crowd photo (verified in Storage).
update public.articles
set cover_image = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupl8gabzamhhn8s.jpg'
where slug = 'match-report-hearts-of-oak-3-1-asante-kotoko-a-derby-day-classic'
  and (cover_image is null or btrim(cover_image) = '');

-- ─── Videos ──────────────────────────────────────────────────────────────
-- Hat-trick highlights: Ghana crowd photo (verified in Storage).
-- The live row uses an older spelling of the slug, so accept both.
update public.videos
set thumbnail = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupl8gabzamhhn8s.jpg'
where slug in (
    'kwesi-afriyie-s-hat-trick-highlights-hearts-vs-kotoko',
    'kwesi-afyriye-s-hat-trick-highlights-hearts-vs-kotoko'
  )
  and (thumbnail is null or btrim(thumbnail) = '');

-- Scouting report: youth-team photo (verified in Storage).
update public.videos
set thumbnail = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupkvcuyyyskmrv7.jpg'
where slug = 'scouting-report-15-year-old-midfielder-kofi-mensah'
  and (thumbnail is null or btrim(thumbnail) = '');

-- The Black Stars TikTok row was pointing at the Rick Astley demo still.
-- Clear it; the public card now shows the branded video fallback.
update public.videos
set thumbnail = null
where slug = 'tiktok-black-stars-goal'
  and thumbnail like '%dQw4w9WgXcQ%';

-- Test row with a fake TikTok link — keep it out of the public archive.
update public.videos
set status = 'DRAFT'
where slug = 'test-tiktok-street-skills'
  and status = 'PUBLISHED';

-- The seed YouTube test row also carries the demo ID. Retire it if it is live.
update public.videos
set status = 'DRAFT'
where slug = 'test-youtube-black-stars-goal'
  and status = 'PUBLISHED';

-- This row is a duplicate of tiktok-black-stars-goal (same TikTok video).
-- Archive it until a distinct clip is supplied; do not invent a URL.
update public.videos
set status = 'ARCHIVED'
where slug = 'ghana-vs-gambia-penalty-kick'
  and status = 'PUBLISHED'
  and video_url = 'https://www.tiktok.com/@nkminimsaah/video/7691091832557587733';

-- ─── Documentaries ───────────────────────────────────────────────────────
-- 50 Years of Rivalry: floodlit pitch photo (verified in Storage).
update public.documentaries
set cover_image = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/6d72eb0f-bf54-484b-b3db-4cb187025b77.jpg'
where slug = 'kotoko-vs-hearts-50-years-of-rivalry'
  and (cover_image is null or btrim(cover_image) = '');

-- The Pitch Beyond: youth-team photo (verified in Storage).
update public.documentaries
set cover_image = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupkvcuyyyskmrv7.jpg'
where slug = 'the-pitch-beyond-grassroots-football-in-rural-ghana'
  and (cover_image is null or btrim(cover_image) = '');

-- ─── Events ──────────────────────────────────────────────────────────────
-- Ghana vs Morocco watch party: Ghana crowd photo (verified in Storage).
update public.events
set cover_image = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupl8gabzamhhn8s.jpg'
where slug = 'live-ghana-vs-morocco-world-cup-qualifier-watch-party'
  and (cover_image is null or btrim(cover_image) = '');

-- Grassroots summit: youth-team photo (verified in Storage).
update public.events
set cover_image = 'https://dndiajfohpmnmocmmokt.supabase.co/storage/v1/object/public/minimsaah-media/cmupkvcuyyyskmrv7.jpg'
where slug = 'minimsaah-grassroots-football-summit'
  and (cover_image is null or btrim(cover_image) = '');

commit;

-- ─── Verification (run after the commit) ─────────────────────────────────
-- Every published row should show either a real image or an intentional
-- branded fallback. `missing` counts rows with no stored image at all.
select 'articles' as table_name,
       count(*) filter (where cover_image is null or btrim(cover_image) = '') as missing,
       count(*) as published
from public.articles where status = 'PUBLISHED'
union all
select 'videos',
       count(*) filter (where thumbnail is null or btrim(thumbnail) = ''),
       count(*)
from public.videos where status = 'PUBLISHED'
union all
select 'documentaries',
       count(*) filter (where cover_image is null or btrim(cover_image) = ''),
       count(*)
from public.documentaries where status = 'PUBLISHED'
union all
select 'events',
       count(*) filter (where cover_image is null or btrim(cover_image) = ''),
       count(*)
from public.events where status = 'PUBLISHED';
