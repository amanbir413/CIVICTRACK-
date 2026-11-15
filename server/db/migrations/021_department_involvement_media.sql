CREATE TABLE complaint_department_involvement_media (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    involvement_id BIGINT NOT NULL REFERENCES complaint_department_involvements(id) ON DELETE CASCADE,
    uploader_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    object_key TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX complaint_department_involvement_media_history_idx
    ON complaint_department_involvement_media (involvement_id, created_at, id);
