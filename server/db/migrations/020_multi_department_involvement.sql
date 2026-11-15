CREATE TABLE complaint_department_involvements (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
    department_id BIGINT NOT NULL REFERENCES departments(id),
    category_id BIGINT NOT NULL REFERENCES issue_categories(id),
    assigned_officer_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested', 'accepted', 'assigned', 'in_progress', 'supervisor_review', 'closed', 'declined')),
    reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    due_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (complaint_id, department_id),
    FOREIGN KEY (category_id, department_id) REFERENCES issue_categories(id, department_id)
);

CREATE INDEX complaint_department_involvements_department_status_idx
    ON complaint_department_involvements (department_id, status, due_at);

CREATE TABLE complaint_department_involvement_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    involvement_id BIGINT NOT NULL REFERENCES complaint_department_involvements(id) ON DELETE CASCADE,
    actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('requested', 'accepted', 'declined', 'assigned', 'started', 'submitted', 'progress', 'completed', 'note')),
    note TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX complaint_department_involvement_events_history_idx
    ON complaint_department_involvement_events (involvement_id, created_at, id);
