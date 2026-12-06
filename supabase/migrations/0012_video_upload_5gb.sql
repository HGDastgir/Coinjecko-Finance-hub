-- ============================================================
-- 0012 — raise the video upload ceiling from 200 MB to 5 GB
-- ============================================================
-- Full-length episodes routinely exceed 200 MB. 5 GB is the most a
-- single standard upload to Supabase Storage can carry, which is the
-- path VideoUploader uses (one PUT to a signed upload URL).
--
-- The app enforces the same number before an upload starts
-- (VIDEO_HARD_LIMIT_BYTES in src/lib/content/video-upload.ts); this
-- bucket limit is the boundary that holds if that check is bypassed.
--
-- The MIME allow-list from 0009 is unchanged.
--
-- Note: the Supabase project also has a GLOBAL upload size limit
-- (Dashboard → Storage → Settings). A bucket limit above it has no
-- effect, so that setting must be raised to at least 5 GB as well.

update storage.buckets
set file_size_limit = 5368709120 -- 5 GB (5 * 1024^3 bytes)
where id = 'video-media';
