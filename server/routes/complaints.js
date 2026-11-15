const { randomUUID } = require("node:crypto");
const express = require("express");
const { parseMultipart } = require("../upload");
const { normalizeComplaintInput } = require("../validation/complaints");
const { requireRoles } = require("../auth");
const { CATEGORIES } = require("../validation/complaints");
const { createRateLimiter } = require("../rate-limit");
const { assessPriority, reviewReportContent } = require("../priority");
const LUDHIANA_BOUNDARY = require("../../images/ludhiana-boundary.json").geometry.coordinates[0];

const DEFAULT_RADIUS_METERS = 1000;
const DEFAULT_LOOKBACK_DAYS = 30;
const WARD_DIVIDER_LATITUDE = 30.91204;
const WARD_DIVIDER_LONGITUDE = 75.85065;
const MAX_WARD_LOCATION_ACCURACY_METERS = 500;
function wardFromCoordinates(latitude, longitude) {
    const north = latitude >= WARD_DIVIDER_LATITUDE;
    const east = longitude >= WARD_DIVIDER_LONGITUDE;
    return `${north ? "north" : "south"}_${east ? "east" : "west"}`;
}
function isInsideLudhianaWardArea(latitude, longitude) {
    let inside = false;
    for (let i = 0, j = LUDHIANA_BOUNDARY.length - 1; i < LUDHIANA_BOUNDARY.length; j = i++) {
        const [xi, yi] = LUDHIANA_BOUNDARY[i], [xj, yj] = LUDHIANA_BOUNDARY[j];
        if ((yi > latitude) !== (yj > latitude) && longitude < (xj - xi) * (latitude - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
async function wardOfficerId(database, latitude, longitude, departmentSlug) {
    const ward = wardFromCoordinates(latitude, longitude);
    if (!isInsideLudhianaWardArea(latitude, longitude) || !["water", "roads"].includes(departmentSlug)) return null;
    const officerByWard = { north_west: 1, north_east: 2, south_west: 3, south_east: 4 };
    const email = `officer${officerByWard[ward]}@${departmentSlug}.demo`;
    const result = await database.query(
        `SELECT u.id FROM users u JOIN departments d ON d.id=u.department_id
         WHERE lower(u.email)=$1 AND u.role='officer' AND d.slug=$2 LIMIT 1`, [email, departmentSlug]
    );
    return result.rows[0]?.id ?? null;
}
function wardFromLiveLocation(location) {
    const latitude = location?.latitude, longitude = location?.longitude, accuracy = location?.accuracyMeters;
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
        || typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
        || typeof accuracy !== "number" || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_WARD_LOCATION_ACCURACY_METERS
        || !isInsideLudhianaWardArea(latitude, longitude)) return null;
    const latitudeAccuracyDistance = Math.abs(latitude - WARD_DIVIDER_LATITUDE) * 111320;
    const longitudeAccuracyDistance = Math.abs(longitude - WARD_DIVIDER_LONGITUDE) * 111320 * Math.cos(latitude * Math.PI / 180);
    if (latitudeAccuracyDistance <= accuracy || longitudeAccuracyDistance <= accuracy) return null;
    return wardFromCoordinates(latitude, longitude);
}

function duplicateSearchConfig(env = process.env) {
    const radius = Number(env.DUPLICATE_RADIUS_METERS);
    const days = Number(env.DUPLICATE_LOOKBACK_DAYS);
    return {
        radiusMeters: Number.isFinite(radius) && radius >= 50 && radius <= 10000 ? radius : DEFAULT_RADIUS_METERS,
        lookbackDays: Number.isFinite(days) && days >= 1 && days <= 3650 ? days : DEFAULT_LOOKBACK_DAYS
    };
}

function apiError(statusCode, code, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

async function findComplaint(db, ticketId) {
    const result = await db.query(
        `SELECT c.id, c.ticket_id, c.title, c.description, c.status,
                c.created_at, c.updated_at, c.due_at,
                c.priority_level, c.priority_reason, c.priority_source, c.priority_assessed_at,c.is_demo,
                c.latitude, c.longitude, c.map_x, c.map_y, c.user_id, c.closed_at,
                (c.status <> 'closed' AND c.due_at < CURRENT_TIMESTAMP) AS is_overdue,
                EXISTS (SELECT 1 FROM complaint_events escal WHERE escal.complaint_id=c.id AND escal.event_type='escalated') AS is_escalated,
                EXISTS (SELECT 1 FROM complaint_media report_media WHERE report_media.complaint_id=c.id AND report_media.media_kind='report') AS has_report_photo,
                cat.slug AS category_slug, cat.label AS category_label,
                d.id AS department_id, d.slug AS department_slug, d.name AS department_name
         FROM complaints c
         JOIN issue_categories cat ON cat.id = c.category_id
         JOIN departments d ON d.id = c.department_id
         WHERE c.ticket_id = $1 AND c.deleted_at IS NULL`,
        [ticketId]
    );

    if (!result.rowCount) return null;
    const row = result.rows[0];
    const eventResult = await db.query(
        `SELECT event_type, previous_status, new_status, note, created_at
         FROM complaint_events
         WHERE complaint_id = $1
         ORDER BY created_at ASC, id ASC`,
        [row.id]
    );
    const involvementResult = await db.query(`SELECT i.id,i.status,i.reason,i.due_at,i.created_at,i.updated_at,
            d.slug AS department_slug,d.name AS department_name,cat.slug AS category_slug,cat.label AS category_label
        FROM complaint_department_involvements i
        JOIN departments d ON d.id=i.department_id JOIN issue_categories cat ON cat.id=i.category_id
        WHERE i.complaint_id=$1 ORDER BY i.created_at,i.id`, [row.id]);
    const involvements = [];
    for (const involvement of involvementResult.rows) {
        const events = await db.query(`SELECT event_type,note,created_at FROM complaint_department_involvement_events
            WHERE involvement_id=$1 ORDER BY created_at,id`, [involvement.id]);
        involvements.push({ id: String(involvement.id), department: { slug: involvement.department_slug, name: involvement.department_name },
            category: { slug: involvement.category_slug, label: involvement.category_label }, status: involvement.status,
            reason: involvement.reason, dueAt: involvement.due_at, createdAt: involvement.created_at, updatedAt: involvement.updated_at,
            events: events.rows.map(event => ({ eventType: event.event_type, note: event.note, createdAt: event.created_at })) });
    }

    return {
        id: String(row.id),
        ownerId: row.user_id === null ? null : String(row.user_id),
        ticketId: row.ticket_id,
        title: row.title,
        description: row.description,
        category: { slug: row.category_slug, label: row.category_label },
        department: { id: String(row.department_id), slug: row.department_slug, name: row.department_name },
        status: row.status,
        priority: {
            level: row.priority_level,
            reason: row.priority_reason,
            source: row.priority_source,
            assessedAt: row.priority_assessed_at
        },
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        dueAt: row.due_at,
        closedAt: row.closed_at,
        isOverdue: row.is_overdue,
        isEscalated: row.is_escalated,
        isDemo: row.is_demo,
        reportPhotoUrl: row.has_report_photo ? "/api/complaints/map/" + encodeURIComponent(row.ticket_id) + "/photo" : null,
        departmentInvolvements: involvements,
        location: {
            latitude: row.latitude === null ? null : Number(row.latitude),
            longitude: row.longitude === null ? null : Number(row.longitude),
            mapX: row.map_x === null ? null : Number(row.map_x),
            mapY: row.map_y === null ? null : Number(row.map_y)
        },
        events: eventResult.rows.map(event => ({
            eventType: event.event_type,
            previousStatus: event.previous_status,
            newStatus: event.new_status,
            note: event.note,
            createdAt: event.created_at
        }))
    };
}

function publicComplaint(complaint) {
    return {
        ticketId: complaint.ticketId,
        category: complaint.category,
        department: complaint.department,
        status: complaint.status,
        createdAt: complaint.createdAt,
        updatedAt: complaint.updatedAt,
        dueAt: complaint.dueAt,
        isOverdue: complaint.isOverdue,
        isEscalated: complaint.isEscalated,
        isDemo: complaint.isDemo,
        reportPhotoUrl: complaint.reportPhotoUrl,
        departmentInvolvements: (complaint.departmentInvolvements || []).map(item => ({
            id: item.id, department: item.department, category: item.category, status: item.status,
            reason: item.reason, dueAt: item.dueAt, updatedAt: item.updatedAt, events: item.events
        })),
        events: complaint.events.map(event => ({
            eventType: event.eventType,
            previousStatus: event.previousStatus,
            newStatus: event.newStatus,
            createdAt: event.createdAt,
            ...( ["officer_acknowledged", "inspection_progress", "complaint_delay_reason", "complaint_transfer_reason"].includes(event.eventType)
                ? { note: event.note } : {})
        }))
    };
}

function withoutOwner(complaint) {
    const { ownerId, ...publicFields } = complaint;
    return publicFields;
}

function createComplaintRouter(pool, authenticate, optionalAuthenticate = (_req, _res, next) => next(), storage) {
    const router = express.Router();
    router.post("/suggestions", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const category = typeof req.body?.category === "string" ? req.body.category.trim().toLowerCase() : "";
        const latitude = req.body?.location?.latitude, longitude = req.body?.location?.longitude;
        if (!CATEGORIES.has(category)) return res.status(400).json({ error: { code: "INVALID_CATEGORY", message: "Choose a valid complaint category." } });
        if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
            || typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            return res.status(400).json({ error: { code: "LOCATION_REQUIRED", message: "Select a real map location to find nearby reports." } });
        }
        const { radiusMeters, lookbackDays } = duplicateSearchConfig();
        try {
            const result = await pool.query(`WITH candidates AS (
                SELECT c.ticket_id,c.status,c.due_at,c.created_at,cat.slug AS category_slug,cat.label AS category_label,
                    2*6371000*asin(sqrt(least(1,
                        power(sin(radians(c.latitude-$2::double precision)/2),2)
                        + cos(radians($2::double precision))*cos(radians(c.latitude))
                        * power(sin(radians(c.longitude-$3::double precision)/2),2)
                    ))) AS distance_meters
                FROM complaints c JOIN issue_categories cat ON cat.id=c.category_id
                WHERE cat.slug=$1 AND c.status <> 'closed' AND c.deleted_at IS NULL
                    AND c.created_at >= CURRENT_TIMESTAMP - ($5::double precision * INTERVAL '1 day')
                    AND c.latitude BETWEEN $2::double precision-($4::double precision/111320)
                        AND $2::double precision+($4::double precision/111320)
                    AND c.longitude BETWEEN $3::double precision-($4::double precision/(111320*GREATEST(abs(cos(radians($2::double precision))),0.01)))
                        AND $3::double precision+($4::double precision/(111320*GREATEST(abs(cos(radians($2::double precision))),0.01)))
            )
            SELECT candidates.ticket_id,candidates.status,candidates.due_at,candidates.created_at,candidates.category_slug,candidates.category_label,
                round(candidates.distance_meters)::int AS distance_meters, count(s.user_id)::int AS support_count,
                bool_or(s.user_id=$6::bigint) AS supported_by_me
            FROM candidates LEFT JOIN complaint_support s ON s.complaint_id=(SELECT id FROM complaints WHERE ticket_id=candidates.ticket_id)
            WHERE candidates.distance_meters <= $4 GROUP BY candidates.ticket_id,candidates.status,candidates.due_at,candidates.created_at,candidates.category_slug,candidates.category_label,candidates.distance_meters
            ORDER BY candidates.distance_meters,candidates.created_at DESC LIMIT 8`,
            [category, latitude, longitude, radiusMeters, lookbackDays, req.user.sub]);
            return res.json({ suggestions: result.rows.map(row => ({ ticketId: row.ticket_id, category: { slug: row.category_slug, label: row.category_label },
                status: row.status, distanceMeters: row.distance_meters, createdAt: row.created_at, dueAt: row.due_at,
                supportCount: row.support_count, supportedByMe: row.supported_by_me === true })),
                radiusMeters, lookbackDays, note: "Suggestions are separate reports. They are never merged automatically." });
        } catch (error) { return next(error); }
    });

    router.post("/:ticketId/support", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        const voterWard = wardFromLiveLocation(req.body?.location);
        if (!voterWard) return res.status(400).json({ error: { code: "WARD_LOCATION_REQUIRED", message: "Allow a precise live location, away from the ward boundaries, to vote." } });
        try {
            const target = await pool.query("SELECT id,ticket_id,status,latitude,longitude FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL AND status <> 'closed'", [ticketId]);
            if (!target.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No open complaint was found for that ticket ID.");
            const complaint = target.rows[0];
            if (complaint.latitude === null || complaint.longitude === null
                || !isInsideLudhianaWardArea(Number(complaint.latitude), Number(complaint.longitude))) {
                throw apiError(409, "REPORT_WARD_UNAVAILABLE", "This report is outside the mapped Ludhiana wards, so ward voting is unavailable.");
            }
            const reportWard = wardFromCoordinates(Number(complaint.latitude), Number(complaint.longitude));
            if (voterWard !== reportWard) throw apiError(403, "WRONG_WARD", `Only residents of the ${reportWard} ward can vote on this report.`);
            await pool.query(`INSERT INTO complaint_support (complaint_id,user_id,ward)
                VALUES ($1,$2,$3) ON CONFLICT (complaint_id,user_id) DO NOTHING`, [complaint.id, req.user.sub, voterWard]);
            const result = await pool.query(`SELECT (SELECT count(*)::int FROM complaint_support WHERE complaint_id=$1) AS support_count,
                EXISTS (SELECT 1 FROM complaint_support WHERE complaint_id=$1 AND user_id=$2) AS supported_by_me`, [complaint.id, req.user.sub]);
            return res.json({ ticketId: complaint.ticket_id, status: complaint.status,
                supportCount: result.rows[0].support_count, supportedByMe: result.rows[0].supported_by_me });
        } catch (error) { return next(error); }
    });

    router.get("/map", optionalAuthenticate, async (req, res, next) => {
        const category = typeof req.query.category === "string" && req.query.category !== "all" ? req.query.category : null;
        const includeDemoReports = process.env.ENABLE_DEMO_REPORTS === "true" && process.env.NODE_ENV !== "production";
        if (category && !CATEGORIES.has(category)) return res.status(400).json({ error: { code: "INVALID_CATEGORY", message: "Unknown map category." } });
        const statuses = new Set(["assigned", "in_progress", "resolution_pending_confirmation", "reopened", "closed", "overdue", "escalated"]);
        const status = typeof req.query.status === "string" && req.query.status !== "all" ? req.query.status : null;
        if (status && !statuses.has(status)) return res.status(400).json({ error: { code: "INVALID_STATUS", message: "Unknown map status." } });
        try {
            const result = await pool.query(`SELECT c.ticket_id,c.latitude,c.longitude,c.status,c.created_at,c.due_at,c.is_demo,c.priority_level,
                cat.slug AS category_slug,cat.label AS category_label,
                (c.status <> 'closed' AND c.due_at < CURRENT_TIMESTAMP) AS is_overdue,
                EXISTS (SELECT 1 FROM complaint_events e WHERE e.complaint_id=c.id AND e.event_type='escalated') AS is_escalated,
                (SELECT m.id FROM complaint_media m WHERE m.complaint_id=c.id AND m.media_kind='report'
                 ORDER BY (m.media_data IS NOT NULL) DESC,m.created_at DESC,m.id DESC LIMIT 1) AS report_photo_id,
                (SELECT count(*)::int FROM complaint_support s WHERE s.complaint_id=c.id) AS support_count,
                EXISTS (SELECT 1 FROM complaint_support s WHERE s.complaint_id=c.id AND s.user_id=$3::bigint) AS supported_by_me,
                (SELECT count(*)::int FROM complaint_comments cm WHERE cm.complaint_id=c.id) AS comment_count
                FROM complaints c JOIN issue_categories cat ON cat.id=c.category_id
                WHERE c.latitude IS NOT NULL AND c.longitude IS NOT NULL
                    AND c.deleted_at IS NULL AND ($4::boolean=TRUE OR c.is_demo=FALSE) AND ($1::text IS NULL OR cat.slug=$1)
                    AND ($2::text IS NULL OR c.status=$2
                        OR ($2='overdue' AND c.status <> 'closed' AND c.due_at < CURRENT_TIMESTAMP)
                        OR ($2='escalated' AND EXISTS (SELECT 1 FROM complaint_events e WHERE e.complaint_id=c.id AND e.event_type='escalated')))
                ORDER BY c.created_at DESC LIMIT 1000`, [category, status, req.user?.sub || null, includeDemoReports]);
            return res.json({ reports: result.rows.map(row => ({ ticketId: row.ticket_id, latitude: Number(Number(row.latitude).toFixed(3)), longitude: Number(Number(row.longitude).toFixed(3)),
                ward: isInsideLudhianaWardArea(Number(row.latitude), Number(row.longitude))
                    ? wardFromCoordinates(Number(row.latitude), Number(row.longitude))
                    : null,
                category: { slug: row.category_slug, label: row.category_label }, status: row.status, createdAt: row.created_at, dueAt: row.due_at,
                isOverdue: row.is_overdue, isEscalated: row.is_escalated, isDemo: row.is_demo,
                priority: row.priority_level, supportCount: row.support_count, supportedByMe: row.supported_by_me,
                commentCount: row.comment_count,
                photoUrl: row.report_photo_id ? `/api/complaints/map/${encodeURIComponent(row.ticket_id)}/photo` : null })) });
        } catch (error) { return next(error); }
    });

    router.get("/metrics", async (_req, res, next) => {
        try {
            const result = await pool.query(`SELECT
                count(*)::int AS total,
                count(*) FILTER (WHERE c.status <> 'closed')::int AS open,
                count(*) FILTER (WHERE c.status <> 'closed' AND c.due_at < CURRENT_TIMESTAMP)::int AS overdue,
                count(*) FILTER (WHERE c.status = 'closed' AND EXISTS (
                    SELECT 1 FROM complaint_events e
                    WHERE e.complaint_id = c.id AND e.event_type = 'citizen_confirmed'
                ))::int AS verified_closures
                FROM complaints c
                WHERE c.deleted_at IS NULL AND c.is_demo = FALSE
                    AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL`);
            res.set("Cache-Control", "no-store");
            const row = result.rows[0];
            return res.json({ total: row.total, open: row.open, overdue: row.overdue, closed: row.verified_closures });
        } catch (error) { return next(error); }
    });

    router.get("/map/:ticketId/photo", async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        try {
            const result = await pool.query(`SELECT m.object_key,m.mime_type,m.media_data FROM complaint_media m
                JOIN complaints c ON c.id=m.complaint_id
                WHERE c.ticket_id=$1 AND c.deleted_at IS NULL AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL AND m.media_kind='report'
                ORDER BY (m.media_data IS NOT NULL) DESC,m.created_at DESC,m.id DESC LIMIT 1`, [ticketId]);
            if (!result.rowCount) return res.status(404).json({ error: { code: "REPORT_PHOTO_NOT_FOUND", message: "No public report photo is available for this ticket." } });
            const photo = result.rows[0];
            const buffer = Buffer.isBuffer(photo.media_data) ? photo.media_data : await storage.get(photo.object_key);
            res.set({ "Content-Type": photo.mime_type, "Content-Length": String(buffer.length), "Content-Disposition": "inline", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" });
            return res.send(buffer);
        } catch (error) { return next(error); }
    });

    router.get("/:ticketId/comments", optionalAuthenticate, async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        try {
            const result = await pool.query(`SELECT cm.id,cm.body,cm.created_at,cm.updated_at,cm.ward,u.id AS user_id,u.name
                FROM complaint_comments cm JOIN complaints c ON c.id=cm.complaint_id JOIN users u ON u.id=cm.user_id
                WHERE c.ticket_id=$1 AND c.deleted_at IS NULL AND c.is_demo=FALSE AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL
                ORDER BY CASE WHEN cm.ward=civic_ludhiana_ward(c.latitude,c.longitude)
                                    OR (cm.ward='north' AND c.latitude >= $2)
                                    OR (cm.ward='south' AND c.latitude < $2) THEN 0
                              WHEN cm.ward IS NULL THEN 2 ELSE 1 END, cm.created_at,cm.id`, [ticketId, WARD_DIVIDER_LATITUDE]);
            return res.json({ comments: result.rows.map(row => ({ id: String(row.id), body: row.body, createdAt: row.created_at,
                updatedAt: row.updated_at, ward: row.ward, userId: String(row.user_id), userName: row.name,
                canEdit: req.user?.role === "citizen" && req.user.sub === String(row.user_id) })) });
        } catch (error) { return next(error); }
    });

    router.post("/:ticketId/comments", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
        const commenterWard = wardFromLiveLocation(req.body?.location);
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        if (!body || body.length > 1000) return res.status(400).json({ error: { code: "INVALID_COMMENT", message: "Comment must be between 1 and 1,000 characters." } });
        try {
            const target = await pool.query("SELECT id FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL AND is_demo=FALSE AND latitude IS NOT NULL AND longitude IS NOT NULL", [ticketId]);
            if (!target.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No public mapped report was found for that ticket ID.");
            const result = await pool.query(`INSERT INTO complaint_comments (complaint_id,user_id,body,ward) VALUES ($1,$2,$3,$4)
                RETURNING id,body,created_at,updated_at,ward`, [target.rows[0].id, req.user.sub, body, commenterWard]);
            const comment = result.rows[0];
            const user = await pool.query("SELECT name FROM users WHERE id=$1", [req.user.sub]);
            return res.status(201).json({ comment: { id: String(comment.id), body: comment.body, createdAt: comment.created_at,
                updatedAt: comment.updated_at, ward: comment.ward, userId: req.user.sub, userName: user.rows[0].name, canEdit: true } });
        } catch (error) { return next(error); }
    });

    router.patch("/:ticketId/comments/:commentId", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId) || !/^\d+$/.test(req.params.commentId)) return res.status(400).json({ error: { code: "INVALID_COMMENT", message: "Invalid report or comment ID." } });
        if (!body || body.length > 1000) return res.status(400).json({ error: { code: "INVALID_COMMENT", message: "Comment must be between 1 and 1,000 characters." } });
        try {
            const result = await pool.query(`UPDATE complaint_comments cm SET body=$1,updated_at=CURRENT_TIMESTAMP
                FROM complaints c WHERE cm.complaint_id=c.id AND c.ticket_id=$2 AND cm.id=$3 AND cm.user_id=$4
                RETURNING cm.id,cm.body,cm.created_at,cm.updated_at,cm.ward`, [body, ticketId, req.params.commentId, req.user.sub]);
            if (!result.rowCount) throw apiError(404, "COMMENT_NOT_FOUND", "Comment not found or you cannot edit it.");
            const user = await pool.query("SELECT name FROM users WHERE id=$1", [req.user.sub]);
            const comment = result.rows[0];
            return res.json({ comment: { id: String(comment.id), body: comment.body, createdAt: comment.created_at,
                updatedAt: comment.updated_at, ward: comment.ward, userId: req.user.sub, userName: user.rows[0].name, canEdit: true } });
        } catch (error) { return next(error); }
    });

    router.delete("/:ticketId/comments/:commentId", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId) || !/^\d+$/.test(req.params.commentId)) return res.status(400).json({ error: { code: "INVALID_COMMENT", message: "Invalid report or comment ID." } });
        try {
            const result = await pool.query(`DELETE FROM complaint_comments cm USING complaints c
                WHERE cm.complaint_id=c.id AND c.ticket_id=$1 AND cm.id=$2 AND cm.user_id=$3 RETURNING cm.id`,
                [ticketId, req.params.commentId, req.user.sub]);
            if (!result.rowCount) throw apiError(404, "COMMENT_NOT_FOUND", "Comment not found or you cannot delete it.");
            return res.status(204).end();
        } catch (error) { return next(error); }
    });

    router.get("/mine/stats", authenticate, requireRoles("citizen"), async (req, res, next) => {
        try {
            const result = await pool.query(`SELECT
                (SELECT count(*)::int FROM complaints WHERE user_id=$1 AND deleted_at IS NULL) AS reports,
                (SELECT count(*)::int FROM complaints c JOIN complaint_support s ON s.complaint_id=c.id WHERE c.user_id=$1 AND c.deleted_at IS NULL) AS upvotes,
                (SELECT count(*)::int FROM complaint_comments WHERE user_id=$1) AS comments,
                (SELECT count(*)::int FROM complaints WHERE user_id=$1 AND deleted_at IS NULL AND status='closed') AS resolved`, [req.user.sub]);
            return res.json({ stats: { reports: result.rows[0].reports, upvotes: result.rows[0].upvotes,
                comments: result.rows[0].comments, resolved: result.rows[0].resolved } });
        } catch (error) { return next(error); }
    });

    router.post("/validate-content", authenticate, requireRoles("citizen"), express.raw({ type: "multipart/form-data", limit: "5.2mb" }), async (req, res, next) => {
        try {
            const file = parseMultipart(req);
            const result = await reviewReportContent({ title: req.query.title, description: req.query.description, category: req.query.category, image: file.buffer, mimeType: file.mimeType });
            if (!result.available) throw apiError(503, "CONTENT_REVIEW_UNAVAILABLE", "Report review is temporarily unavailable. Please try again shortly.");
            if (!result.relevant) throw apiError(422, "REPORT_NOT_RELEVANT", result.reason || "The report text and photo do not appear relevant to the selected civic issue.");
            return res.json({ valid: true, reviewPending: Boolean(result.reviewPending), message: result.reviewPending ? result.reason : undefined });
        } catch (error) { return next(error); }
    });

    router.post("/:ticketId/photo", authenticate, requireRoles("citizen"), express.raw({ type: "multipart/form-data", limit: "5.2mb" }), async (req, res, next) => {
        let client;
        try {
            if (!/^CIV-[A-F0-9]{16}$/i.test(req.params.ticketId.trim())) throw apiError(400, "INVALID_TICKET_ID", "Invalid ticket ID.");
            const file = parseMultipart(req);
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,user_id,status,title,description FROM complaints WHERE ticket_id=$1 FOR UPDATE", [req.params.ticketId.trim().toUpperCase()]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (String(complaint.user_id) !== req.user.sub) throw apiError(403, "FORBIDDEN", "Only the citizen who submitted this complaint may attach its report photo.");
            if (complaint.status !== "assigned") throw apiError(409, "INVALID_PHOTO_STATE", "A report photo can only be attached before department work begins.");
            const category = await client.query("SELECT label FROM issue_categories WHERE id=(SELECT category_id FROM complaints WHERE id=$1)", [complaint.id]);
            const contentReview = await reviewReportContent({ title: complaint.title, description: complaint.description, category: category.rows[0]?.label, image: file.buffer, mimeType: file.mimeType });
            if (!contentReview.available) throw apiError(503, "CONTENT_REVIEW_UNAVAILABLE", "Photo review is temporarily unavailable. Please try again shortly.");
            if (!contentReview.relevant) throw apiError(422, "PHOTO_NOT_RELEVANT", contentReview.reason || "This photo does not appear to show the reported civic issue.");
            const objectKey = `database:${randomUUID()}`;
            const inserted = await client.query(
                `INSERT INTO complaint_media (complaint_id,uploader_user_id,object_key,original_name,mime_type,byte_size,media_data,media_kind)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'report') RETURNING id,mime_type,byte_size,created_at,media_kind`,
                [complaint.id, req.user.sub, objectKey, file.originalName, file.mimeType, file.buffer.length, file.buffer]
            );
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                VALUES ($1,'report_photo_uploaded','citizen',$2,'Citizen attached a live report photo.')`, [complaint.id, req.user.sub]);
            await client.query("COMMIT");
            const media = inserted.rows[0];
            return res.status(201).json({ photo: { id: String(media.id), mimeType: media.mime_type, byteSize: media.byte_size, kind: media.media_kind, createdAt: media.created_at } });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch {} }
            if (error.type === "entity.too.large" || error.code === "UPLOAD_TOO_LARGE") return res.status(413).json({ error: { code: "UPLOAD_TOO_LARGE", message: "Report photos must be 5 MB or smaller." } });
            return next(error);
        } finally { if (client) client.release(); }
    });
    router.post("/", authenticate, requireRoles("citizen"), createRateLimiter({ limit: 10, windowMs: 60_000, code: "REPORT_RATE_LIMIT" }), async (req, res, next) => {
        const normalized = normalizeComplaintInput(req.body);
        if (normalized.error) {
            return res.status(400).json({ error: normalized.error });
        }

        let client;
        try {
            const { title, description, category, additionalCategories, location } = normalized.value;
            const categoryResult = await pool.query(
                `SELECT cat.id, cat.department_id, cat.sla_hours, cat.label, d.slug AS department_slug
                 FROM issue_categories cat JOIN departments d ON d.id=cat.department_id
                 WHERE cat.slug = $1 AND cat.active = TRUE`,
                [category]
            );
            if (!categoryResult.rowCount) {
                throw apiError(400, "INVALID_CATEGORY", "That complaint category is not available.");
            }

            const mapping = categoryResult.rows[0];
            const additionalMappings = additionalCategories.length ? await pool.query(
                `SELECT cat.id,cat.department_id,cat.sla_hours,cat.label,d.slug AS department_slug,d.name AS department_name
                 FROM issue_categories cat JOIN departments d ON d.id=cat.department_id
                 WHERE cat.slug=ANY($1::text[]) AND cat.active=TRUE`, [additionalCategories]
            ) : { rows: [] };
            if (additionalMappings.rows.length !== additionalCategories.length) throw apiError(400, "INVALID_CATEGORY", "One of the additional issue types is unavailable.");
            const additionalByDepartment = new Map();
            for (const item of additionalMappings.rows) {
                if (String(item.department_id) === String(mapping.department_id)) continue;
                if (!additionalByDepartment.has(String(item.department_id))) additionalByDepartment.set(String(item.department_id), item);
            }
            const reviewCategory = [mapping.label, ...[...additionalByDepartment.values()].map(item => item.label)].join(" + ");
            const textReview = await reviewReportContent({ title, description, category: reviewCategory });
            if (!textReview.available) throw apiError(503, "CONTENT_REVIEW_UNAVAILABLE", "Report review is temporarily unavailable. Please try again shortly.");
            if (!textReview.relevant) throw apiError(422, "REPORT_NOT_RELEVANT", textReview.reason || "The report text does not appear relevant to the selected civic issue.");
            const language = ["en", "hi", "pa"].includes(req.body?.language) ? req.body.language : "en";
            const priority = await assessPriority({ title, description, category: reviewCategory, language });
            client = await pool.connect();
            await client.query("BEGIN");
            const assignedOfficerId = await wardOfficerId(client, location.latitude, location.longitude, mapping.department_slug);
            const ticketId = `CIV-${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
            const inserted = await client.query(
                `INSERT INTO complaints
                    (ticket_id, title, description, category_id, department_id, user_id, assigned_officer_id, status,
                     latitude, longitude, map_x, map_y, due_at, priority_level, priority_reason, priority_source)
                 VALUES
                    ($1, $2, $3, $4, $5, $6, $7, 'assigned', $8, $9, $10, $11,
                     CURRENT_TIMESTAMP + ($12 * INTERVAL '1 hour'), $13, $14, $15)
                 RETURNING id`,
                [ticketId, title, description, mapping.id, mapping.department_id, req.user.sub,
                    assignedOfficerId, location.latitude, location.longitude, location.mapX, location.mapY, mapping.sla_hours,
                    priority.level, priority.reason, priority.source]
            );

            await client.query(
                `INSERT INTO complaint_events
                    (complaint_id, event_type, actor_type, actor_user_id, previous_status, new_status, note)
                 VALUES ($1, 'submitted', 'citizen', $2, NULL, 'assigned', $3)`,
                [inserted.rows[0].id, req.user.sub, assignedOfficerId
                    ? "Complaint submitted and assigned to the responsible department and ward officer."
                    : "Complaint submitted and assigned to the responsible department."]
            );

            await client.query(
                `INSERT INTO complaint_events (complaint_id,event_type,actor_type,note)
                 VALUES ($1,'priority_assessed','system',$2)`,
                [inserted.rows[0].id, `Priority recommendation (${priority.source}): ${priority.level}. ${priority.reason}`]
            );

            for (const secondary of additionalByDepartment.values()) {
                const reason = `Citizen selected ${secondary.label} as an additional issue type at this location.`;
                const involvement = await client.query(`INSERT INTO complaint_department_involvements
                    (complaint_id,department_id,category_id,status,reason,due_at)
                    VALUES ($1,$2,$3,'requested',$4,CURRENT_TIMESTAMP + ($5 * INTERVAL '1 hour')) RETURNING id`,
                    [inserted.rows[0].id, secondary.department_id, secondary.id, reason, secondary.sla_hours]);
                await client.query(`INSERT INTO complaint_department_involvement_events (involvement_id,actor_user_id,event_type,note)
                    VALUES ($1,$2,'requested',$3)`, [involvement.rows[0].id, req.user.sub, `Department involvement requested for ${secondary.department_name}.`]);
            }

            const complaint = await findComplaint(client, ticketId);
            await client.query("COMMIT");
            return res.status(201).json({ complaint: withoutOwner(complaint) });
        } catch (error) {
            if (client) {
                try {
                    await client.query("ROLLBACK");
                } catch {
                    // Preserve the original database error.
                }
            }
            return next(error);
        } finally {
            if (client) client.release();
        }
    });

    router.post("/:ticketId/confirmation", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const decision = req.body?.decision;
        if (!["confirm", "reject"].includes(decision)) return res.status(400).json({ error: { code: "INVALID_DECISION", message: "Decision must be confirm or reject." } });
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,user_id,status FROM complaints WHERE ticket_id=$1 FOR UPDATE", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const current = found.rows[0];
            if (String(current.user_id) !== req.user.sub) throw apiError(403, "FORBIDDEN", "Only the citizen who submitted this complaint may respond.");
            if (current.status !== "resolution_pending_confirmation") throw apiError(409, "INVALID_TRANSITION", "This complaint is not awaiting citizen confirmation.");
            if (decision === "confirm") {
                const unfinished = await client.query(`SELECT 1 FROM complaint_department_involvements
                    WHERE complaint_id=$1 AND status NOT IN ('closed','declined') LIMIT 1`, [current.id]);
                if (unfinished.rowCount) throw apiError(409, "DEPARTMENT_WORK_REMAINS", "The overall report can be confirmed after all additional departments finish their work.");
            }
            const nextStatus = decision === "confirm" ? "closed" : "reopened";
            const note = typeof req.body.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
            await client.query("UPDATE complaints SET status=$1, closed_at=CASE WHEN $1='closed' THEN CURRENT_TIMESTAMP ELSE NULL END, updated_at=CURRENT_TIMESTAMP WHERE id=$2", [nextStatus, current.id]);
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,previous_status,new_status,note)
                VALUES ($1,$2,'citizen',$3,'resolution_pending_confirmation',$4,$5)`,
                [current.id, decision === "confirm" ? "citizen_confirmed" : "reopened", req.user.sub, nextStatus,
                    decision === "confirm" ? "Citizen confirmed the resolution." : (note || "Citizen rejected the proposed resolution; work reopened.")]);
            const complaint = await findComplaint(client, ticketId);
            await client.query("COMMIT"); return res.json({ complaint: withoutOwner(complaint) });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.post("/:ticketId/feedback", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        const rating = req.body?.rating;
        const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: { code: "INVALID_RATING", message: "Choose a rating from 1 to 5." } });
        if (comment.length > 500) return res.status(400).json({ error: { code: "COMMENT_TOO_LONG", message: "Feedback must be 500 characters or fewer." } });
        try {
            const found = await pool.query("SELECT id,user_id,status FROM complaints WHERE ticket_id=$1", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (String(complaint.user_id) !== req.user.sub) throw apiError(403, "FORBIDDEN", "Only the citizen who submitted this report may leave feedback.");
            if (complaint.status !== "closed") throw apiError(409, "FEEDBACK_NOT_AVAILABLE", "Feedback is available after you confirm the resolution.");
            const resolver = await pool.query(`SELECT actor_user_id FROM complaint_events
                WHERE complaint_id=$1 AND event_type='status_changed' AND new_status='resolution_pending_confirmation'
                    AND actor_type='officer' AND actor_user_id IS NOT NULL
                ORDER BY created_at DESC,id DESC LIMIT 1`, [complaint.id]);
            if (!resolver.rowCount) throw apiError(409, "OFFICER_NOT_FOUND", "The officer for this confirmed resolution could not be verified.");
            await pool.query(`INSERT INTO officer_feedback (complaint_id,officer_id,citizen_id,rating,comment)
                VALUES ($1,$2,$3,$4,$5)`, [complaint.id, resolver.rows[0].actor_user_id, req.user.sub, rating, comment]);
            return res.status(201).json({ ok: true });
        } catch (error) {
            if (error.code === "23505") return res.status(409).json({ error: { code: "FEEDBACK_ALREADY_SUBMITTED", message: "Feedback has already been submitted for this report." } });
            return next(error);
        }
    });

    router.patch("/:ticketId/description", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        const description = typeof req.body?.description === "string" ? req.body.description.trim() : null;
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        if (description === null || description.length > 2000) return res.status(400).json({ error: { code: "INVALID_DESCRIPTION", message: "Description must be text of 2,000 characters or fewer." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,user_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL FOR UPDATE", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const current = found.rows[0];
            if (String(current.user_id) !== req.user.sub) throw apiError(403, "FORBIDDEN", "Only the citizen who submitted this report may edit it.");
            if (current.status !== "assigned") throw apiError(409, "REPORT_NOT_EDITABLE", "A report can only be edited before department work begins.");
            await client.query("UPDATE complaints SET description=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [description, current.id]);
            await client.query("INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note) VALUES ($1,'description_updated','citizen',$2,'Citizen edited the report description.')", [current.id, req.user.sub]);
            const complaint = await findComplaint(client, ticketId);
            await client.query("COMMIT");
            return res.json({ complaint: withoutOwner(complaint) });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.delete("/:ticketId", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,user_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL FOR UPDATE", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const current = found.rows[0];
            if (String(current.user_id) !== req.user.sub) throw apiError(403, "FORBIDDEN", "Only the citizen who submitted this report may delete it.");
            await client.query("UPDATE complaints SET deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [current.id]);
            await client.query("INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note) VALUES ($1,'citizen_deleted','citizen',$2,'Citizen deleted the report; it is hidden from active report views.')", [current.id, req.user.sub]);
            await client.query("COMMIT");
            return res.status(204).end();
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.get("/mine", authenticate, requireRoles("citizen"), async (req, res, next) => {
        try {
            const result = await pool.query(
                `SELECT c.ticket_id,
                    (SELECT m.id FROM complaint_media m WHERE m.complaint_id=c.id AND m.media_kind='report'
                     ORDER BY (m.media_data IS NOT NULL) DESC,m.created_at DESC,m.id DESC LIMIT 1) AS report_photo_id
                 FROM complaints c WHERE c.user_id=$1 AND c.deleted_at IS NULL ORDER BY c.created_at DESC`, [req.user.sub]
            );
            const complaints = [];
            for (const row of result.rows) {
                const complaint = withoutOwner(await findComplaint(pool, row.ticket_id));
                complaint.photoUrl = row.report_photo_id
                    ? `/api/complaints/map/${encodeURIComponent(row.ticket_id)}/photo`
                    : null;
                complaints.push(complaint);
            }
            return res.json({ complaints });
        } catch (error) { return next(error); }
    });

    router.get("/:ticketId", optionalAuthenticate, async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) {
            return res.status(400).json({
                error: { code: "INVALID_TICKET_ID", message: "Enter a ticket ID in the form CIV-XXXXXXXXXXXXXXXX." }
            });
        }

        try {
            const complaint = await findComplaint(pool, ticketId);
            if (complaint?.events.some(event => event.eventType === "citizen_deleted")) return res.status(404).json({ error: { code: "TICKET_NOT_FOUND", message: "No saved complaint was found for that ticket ID." } });
            if (!complaint) {
                return res.status(404).json({
                    error: { code: "TICKET_NOT_FOUND", message: "No saved complaint was found for that ticket ID." }
                });
            }
            if (req.user && (req.user.role === "administrator" || req.user.sub === complaint.ownerId
                || (["officer", "supervisor", "department_head"].includes(req.user.role) && String(req.user.departmentId) === String(complaint.department.id)))) {
                const media = await pool.query("SELECT id,mime_type,byte_size,created_at,media_kind,capture_distance_m,capture_accuracy_m FROM complaint_media WHERE complaint_id=$1 ORDER BY created_at,id", [complaint.id]);
                complaint.evidence = media.rows.map(row => ({ id: String(row.id), mimeType: row.mime_type, byteSize: row.byte_size, kind: row.media_kind, createdAt: row.created_at, captureDistanceMeters: row.capture_distance_m == null ? null : Number(row.capture_distance_m), captureAccuracyMeters: row.capture_accuracy_m == null ? null : Number(row.capture_accuracy_m) }));
                complaint.viewerIsOwner = req.user?.role === "citizen" && req.user.sub === complaint.ownerId;
                if (complaint.viewerIsOwner && complaint.status === "closed") {
                    const feedback = await pool.query(`SELECT f.rating,f.comment,f.created_at,u.name AS officer_name
                        FROM officer_feedback f JOIN users u ON u.id=f.officer_id
                        WHERE f.complaint_id=$1 AND f.citizen_id=$2`, [complaint.id, req.user.sub]);
                    const resolver = await pool.query(`SELECT u.name FROM complaint_events e JOIN users u ON u.id=e.actor_user_id
                        WHERE e.complaint_id=$1 AND e.event_type='status_changed'
                            AND e.new_status='resolution_pending_confirmation' AND e.actor_type='officer'
                        ORDER BY e.created_at DESC,e.id DESC LIMIT 1`, [complaint.id]);
                    complaint.feedback = feedback.rowCount ? {
                        rating: feedback.rows[0].rating, comment: feedback.rows[0].comment,
                        createdAt: feedback.rows[0].created_at, officerName: feedback.rows[0].officer_name
                    } : null;
                    complaint.resolvedByName = resolver.rows[0]?.name || null;
                }
                return res.json({ complaint: withoutOwner(complaint) });
            }
            return res.json({ complaint: publicComplaint(complaint) });
        } catch (error) {
            return next(error);
        }
    });

    return router;
}

module.exports = { createComplaintRouter, duplicateSearchConfig, findComplaint, publicComplaint, withoutOwner };
