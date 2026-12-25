-- Phase 52: a team member can start a WhatsApp chat with any number from the team inbox (an approved template is the first message).
-- Such a chat shows in the inbox before the person replies; contacts who only got a campaign or broadcast do not.
ALTER TABLE wa_contacts
  ADD COLUMN started_at DATETIME(3) NULL,     -- when a team member last started a chat with this number from the inbox
  ADD COLUMN started_by VARCHAR(36) NULL;     -- who did
CREATE INDEX idx_wa_contacts_started ON wa_contacts (org_id, started_at);
