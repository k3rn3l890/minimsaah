-- MINIMSAAH — Storage bucket minimsaah-media (Public ON, no card)
-- Run after creating bucket in Dashboard → Storage → New bucket → minimsaah-media → Public: ON
-- Phase 3: finalized objects are public; temporary signed-upload objects
-- under incoming/ are NOT readable publicly. Only service_role (the
-- upload-intent / finalize / delete doors) can write or delete.

-- Public read for finalized files (covers hero, covers, thumbnails, inline
-- figures). Un-finalized uploads live under incoming/ and stay private.
drop policy if exists "public_read" on storage.objects;
create policy "public_read" on storage.objects for select
using (bucket_id = 'minimsaah-media' and name not like 'incoming/%');

-- No browser INSERT/UPDATE/DELETE policies. Old direct staff policies are
-- dropped; uploads go through signed URLs minted by /api/media/upload-intent
-- and every final object is re-written by /api/media/finalize after magic-byte
-- + sharp validation (images 8MB, library video 50MB, SVG/HTML/JS/PHP/exe/
-- sh/bat/cmd/ps1 rejected, EXIF/GPS stripped).
drop policy if exists "staff_upload" on storage.objects;
drop policy if exists "staff_update" on storage.objects;
