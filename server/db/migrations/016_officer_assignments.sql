ALTER TABLE complaints
    ADD COLUMN assigned_officer_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX complaints_assigned_officer_due_idx
    ON complaints (assigned_officer_id, due_at)
    WHERE assigned_officer_id IS NOT NULL AND status <> 'closed';

CREATE TABLE complaint_internal_notes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
    author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    note TEXT NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX complaint_internal_notes_history_idx
    ON complaint_internal_notes (complaint_id, created_at, id);
