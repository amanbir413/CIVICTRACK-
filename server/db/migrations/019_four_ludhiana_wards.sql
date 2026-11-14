-- Split the existing approximate Ludhiana boundary into four regions.
-- The split lines intentionally reuse the frontend constants.
CREATE OR REPLACE FUNCTION civic_ludhiana_ward(latitude DOUBLE PRECISION, longitude DOUBLE PRECISION)
RETURNS TEXT LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE
        WHEN point(longitude, latitude) <@ '((75.7963,30.9846), (75.8271,30.9812), (75.8495,30.9741), (75.8655,30.9655), (75.8885,30.9638), (75.9139,30.9524), (75.931,30.9421), (75.952,30.9329), (75.955,30.9178), (75.966,30.8943), (75.969,30.8749), (75.965,30.864), (75.953,30.849), (75.946,30.837), (75.93,30.841), (75.907,30.8405), (75.892,30.838), (75.8755,30.8354), (75.8631,30.8396), (75.8528,30.8468), (75.8438,30.8408), (75.8251,30.8382), (75.8043,30.8355), (75.791,30.8385), (75.7746,30.8449), (75.7586,30.8508), (75.7446,30.8556), (75.7373,30.864), (75.7323,30.8746), (75.7386,30.8848), (75.7469,30.896), (75.7549,30.9023), (75.765,30.9172), (75.7693,30.925), (75.7675,30.9252), (75.763,30.932), (75.7727,30.9427), (75.7793,30.9529), (75.7833,30.9626), (75.791,30.9738))'::polygon THEN CASE
            WHEN latitude >= 30.91204 THEN CASE WHEN longitude >= 75.85065 THEN 'north_east' ELSE 'north_west' END
            ELSE CASE WHEN longitude >= 75.85065 THEN 'south_east' ELSE 'south_west' END
        END
        ELSE NULL
    END
$$;

-- Keep historical two-zone tags. New comments and votes use one of the four
-- quadrant values; the legacy values remain valid for existing records.
ALTER TABLE complaint_support DROP CONSTRAINT IF EXISTS complaint_support_ward_check;
ALTER TABLE complaint_comments DROP CONSTRAINT IF EXISTS complaint_comments_ward_check;

ALTER TABLE complaint_support
    ADD CONSTRAINT complaint_support_ward_check
    CHECK (ward IS NULL OR ward IN ('north', 'south', 'north_west', 'north_east', 'south_west', 'south_east'));
ALTER TABLE complaint_comments
    ADD CONSTRAINT complaint_comments_ward_check
    CHECK (ward IS NULL OR ward IN ('north', 'south', 'north_west', 'north_east', 'south_west', 'south_east'));
