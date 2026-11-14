-- Migration 017: Public Accountability Video records
CREATE TABLE IF NOT EXISTS accountability_videos (
    id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    complaint_id       BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
    citizen_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_object_key   TEXT,
    caption            TEXT NOT NULL DEFAULT '',
    generation_status  TEXT NOT NULL DEFAULT 'pending'
        CHECK (generation_status IN ('pending', 'processing', 'completed', 'failed')),
    approval_status    TEXT NOT NULL DEFAULT 'pending'
        CHECK (approval_status IN ('pending', 'approved', 'rejected')),
    failure_reason     TEXT,
    generated_at       TIMESTAMPTZ,
    approved_at        TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS accountability_videos_complaint_idx
    ON accountability_videos (complaint_id, created_at DESC);

CREATE INDEX IF NOT EXISTS accountability_videos_citizen_idx
    ON accountability_videos (citizen_id, created_at DESC);
