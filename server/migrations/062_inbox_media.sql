-- Inbox media: show what was actually sent and received.
-- Outgoing photos, videos and documents (bot steps, template headers) keep their link and kind, so the chat can show them.
ALTER TABLE wa_conversation
  ADD COLUMN media_url VARCHAR(1000) NULL,
  ADD COLUMN media_type VARCHAR(16) NULL;
-- Incoming media keeps Meta's media id and the number it arrived on, so a failed download can be tried again (Meta keeps files about 30 days).
ALTER TABLE wa_media
  ADD COLUMN provider_media_id VARCHAR(128) NULL,
  ADD COLUMN connection_id VARCHAR(36) NULL;
