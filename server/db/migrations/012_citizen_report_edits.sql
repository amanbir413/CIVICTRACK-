ALTER TABLE complaints ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE complaint_events
    DROP CONSTRAINT IF EXISTS complaint_events_event_type_check;

ALTER TABLE complaint_events
    ADD CONSTRAINT complaint_events_event_type_check
    CHECK (event_type IN ('submitted', 'status_changed', 'evidence_uploaded', 'report_photo_uploaded',
        'citizen_confirmed', 'reopened', 'escalated', 'note_added', 'priority_assessed', 'priority_updated',
        'description_updated', 'citizen_deleted'));
