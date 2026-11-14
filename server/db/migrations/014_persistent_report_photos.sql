ALTER TABLE complaint_media
    ADD COLUMN media_data BYTEA;

ALTER TABLE complaint_media
    ADD CONSTRAINT complaint_media_media_data_size_check
    CHECK (media_data IS NULL OR octet_length(media_data) = byte_size);
