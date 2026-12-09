-- Phase 46: uploaded files can live in an S3-compatible bucket instead of the database.
-- Nothing moves by itself: existing rows keep storage = 'db' and their bytes until `npm run storage:move` copies each one to the bucket,
-- checks the copy, and only then clears the database copy. Without bucket settings everything stays exactly as before.
ALTER TABLE files MODIFY COLUMN data LONGBLOB NULL,
  ADD COLUMN storage VARCHAR(4) NOT NULL DEFAULT 'db',
  ADD COLUMN storage_key VARCHAR(255) NULL,
  ADD COLUMN upload_status VARCHAR(8) NOT NULL DEFAULT 'ready',             -- pending: a large video the browser is still sending to the bucket
  ADD CONSTRAINT chk_files_storage CHECK (storage IN ('db','s3')),
  ADD CONSTRAINT chk_files_upload CHECK (upload_status IN ('pending','ready'));
ALTER TABLE files ADD KEY idx_files_storage (storage, created_at);
ALTER TABLE wa_media ADD COLUMN storage VARCHAR(4) NOT NULL DEFAULT 'db', ADD COLUMN storage_key VARCHAR(255) NULL,
  ADD CONSTRAINT chk_wamedia_storage CHECK (storage IN ('db','s3'));
ALTER TABLE wa_media ADD KEY idx_wamedia_storage (storage, created_at);
