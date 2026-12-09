-- Phase 45: a participation certificate belongs to a competition or event, so a child can hold one per event from the same design.
-- Existing certificates have no event, so their active key keeps exactly the value it has today.
ALTER TABLE certificates ADD COLUMN event_id VARCHAR(36) NULL;
ALTER TABLE certificates MODIFY COLUMN active_key VARCHAR(160) GENERATED ALWAYS AS (IF(revoked_at IS NULL, CONCAT(learner_id, ':', design_id, ':', IFNULL(batch_id, '-'), IF(event_id IS NULL, '', CONCAT(':e:', event_id))), NULL)) STORED;
