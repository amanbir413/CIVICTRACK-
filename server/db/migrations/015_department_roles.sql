ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('citizen', 'officer', 'supervisor', 'department_head', 'administrator'));

ALTER TABLE users DROP CONSTRAINT users_check;
ALTER TABLE users ADD CONSTRAINT users_department_role_check
    CHECK ((role IN ('officer', 'supervisor', 'department_head') AND department_id IS NOT NULL)
        OR (role IN ('citizen', 'administrator') AND department_id IS NULL));

ALTER TABLE complaint_events DROP CONSTRAINT complaint_events_event_type_check;
ALTER TABLE complaint_events ADD CONSTRAINT complaint_events_event_type_check
    CHECK (event_type IN ('submitted', 'status_changed', 'evidence_uploaded', 'report_photo_uploaded',
        'citizen_confirmed', 'reopened', 'escalated', 'note_added', 'priority_assessed', 'priority_updated',
        'description_updated', 'citizen_deleted',
        'officer_acknowledged', 'inspection_progress', 'complaint_delay_reason', 'complaint_transfer_reason'));
