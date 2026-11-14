ALTER TABLE complaint_support
    ADD COLUMN ward TEXT CHECK (ward IN ('north', 'south'));

ALTER TABLE complaint_comments
    ADD COLUMN ward TEXT CHECK (ward IN ('north', 'south'));
