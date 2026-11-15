ALTER TABLE complaints DROP CONSTRAINT complaints_status_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_status_check
    CHECK (status IN ('submitted', 'assigned', 'in_progress', 'supervisor_review',
        'resolution_pending_confirmation', 'closed', 'reopened'));

ALTER TABLE complaint_events DROP CONSTRAINT complaint_events_event_type_check;
ALTER TABLE complaint_events ADD CONSTRAINT complaint_events_event_type_check
    CHECK (event_type IN ('submitted', 'status_changed', 'evidence_uploaded', 'report_photo_uploaded',
        'citizen_confirmed', 'reopened', 'escalated', 'note_added', 'priority_assessed', 'priority_updated',
        'description_updated', 'citizen_deleted', 'officer_acknowledged', 'inspection_progress',
        'complaint_delay_reason', 'complaint_transfer_reason', 'officer_assigned', 'supervisor_reviewed',
        'department_head_decision', 'department_head_priority_updated'));

ALTER TABLE complaint_events DROP CONSTRAINT complaint_events_actor_type_check;
ALTER TABLE complaint_events ADD CONSTRAINT complaint_events_actor_type_check
    CHECK (actor_type IN ('citizen', 'officer', 'supervisor', 'department_head', 'administrator', 'system'));
