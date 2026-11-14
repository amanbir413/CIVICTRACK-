const express = require("express");
const { requireRoles } = require("../auth");
const { findComplaint } = require("./complaints");
const { parseMultipart } = require("../upload");
const { PRIORITY_LEVELS } = require("../priority");

const TRANSITIONS = { assigned: "in_progress", in_progress: "resolution_pending_confirmation", reopened: "in_progress" };
function apiError(status, code, message) { return Object.assign(new Error(message), { statusCode: status, code }); }
function mayAccessDepartment(user, departmentId) { return user.role === "administrator" || (["officer", "supervisor", "department_head"].includes(user.role) && String(user.departmentId) === String(departmentId)); }
async function mayAccessOfficerWork(pool, user, complaintId, departmentId) {
    if (user.role !== "officer") return mayAccessDepartment(user, departmentId);
    const assigned = await pool.query("SELECT assigned_officer_id FROM complaints WHERE id=$1", [complaintId]);
    return assigned.rowCount > 0 && String(assigned.rows[0].assigned_officer_id) === String(user.sub);
}
function mediaList(rows) { return rows.map(row => ({ id: String(row.id), mimeType: row.mime_type, byteSize: row.byte_size, kind: row.media_kind, createdAt: row.created_at, captureDistanceMeters: row.capture_distance_m == null ? null : Number(row.capture_distance_m), captureAccuracyMeters: row.capture_accuracy_m == null ? null : Number(row.capture_accuracy_m) })); }
function distanceMeters(from, to) {
    const radians = value => value * Math.PI / 180;
    const dLat = radians(to.latitude - from.latitude), dLng = radians(to.longitude - from.longitude);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function createOfficerRouter(pool, authenticate, storage) {
    const router = express.Router();
    const staffOnly = [authenticate, requireRoles("officer", "supervisor", "department_head", "administrator")];
    const canManage = (req, res, next) => req.user.role === "officer" || req.user.role === "administrator"
        ? next() : res.status(403).json({ error: { code: "FORBIDDEN", message: "Only department officers can update complaint work." } });

    router.get("/rankings", async (_req, res, next) => {
        try {
            const result = await pool.query(`WITH resolved_cases AS (
                    SELECT c.id,c.closed_at,c.due_at,resolver.actor_user_id AS officer_id
                    FROM complaints c
                    JOIN LATERAL (
                        SELECT actor_user_id,actor_type FROM complaint_events
                        WHERE complaint_id=c.id AND event_type='status_changed'
                            AND new_status='resolution_pending_confirmation'
                        ORDER BY created_at DESC,id DESC LIMIT 1
                    ) resolver ON resolver.actor_user_id IS NOT NULL AND resolver.actor_type='officer'
                    WHERE c.status='closed'
                ), case_stats AS (
                    SELECT officer_id,count(*)::int AS closed_cases,
                        count(*) FILTER (WHERE closed_at<=due_at)::int AS on_time_cases
                    FROM resolved_cases GROUP BY officer_id
                ), feedback_stats AS (
                    SELECT officer_id,count(*)::int AS rating_count,
                        round(avg(rating)::numeric,1) AS average_rating
                    FROM officer_feedback GROUP BY officer_id
                )
                SELECT u.id,u.name,d.name AS department_name,
                    COALESCE(c.closed_cases,0)::int AS closed_cases,
                    COALESCE(c.on_time_cases,0)::int AS on_time_cases,
                    COALESCE(f.rating_count,0)::int AS rating_count,
                    f.average_rating
                FROM users u JOIN departments d ON d.id=u.department_id
                LEFT JOIN case_stats c ON c.officer_id=u.id
                LEFT JOIN feedback_stats f ON f.officer_id=u.id
                WHERE u.role='officer'
                ORDER BY f.average_rating DESC NULLS LAST,f.rating_count DESC,closed_cases DESC,u.name COLLATE "C"`);
            return res.json({
                rankings: result.rows.map((row, index) => ({
                    id: String(row.id), name: row.name, department: row.department_name,
                    rank: row.average_rating === null ? null : index + 1,
                    rating: row.average_rating === null ? null : Number(row.average_rating),
                    ratingCount: row.rating_count, closedCases: row.closed_cases,
                    onTimePercent: row.closed_cases ? Math.round(row.on_time_cases * 100 / row.closed_cases) : null
                }))
            });
        } catch (error) { return next(error); }
    });

    router.get("/queue", ...staffOnly, async (req, res, next) => {
        try {
            const departmentId = ["supervisor", "department_head"].includes(req.user.role) ? req.user.departmentId
                : req.user.role === "officer" ? null : req.query.departmentId;
            if (departmentId && !/^\d+$/.test(String(departmentId))) return res.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "Department ID must be numeric." } });
            const result = await pool.query(
                `SELECT c.ticket_id,
                        (SELECT count(*)::int FROM complaint_support s WHERE s.complaint_id=c.id) AS support_count,
                        (SELECT count(*)::int FROM complaint_comments cm WHERE cm.complaint_id=c.id) AS comment_count
                 FROM complaints c WHERE c.deleted_at IS NULL AND ($1::bigint IS NULL OR c.department_id = $1::bigint)
                   AND ($2::bigint IS NULL OR c.assigned_officer_id = $2::bigint)
                 ORDER BY CASE WHEN c.status IN ('assigned','in_progress','reopened') THEN 0
                               WHEN c.status='resolution_pending_confirmation' THEN 1 ELSE 2 END ASC,
                          CASE c.priority_level WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC,
                          (c.due_at > CURRENT_TIMESTAMP) ASC, c.due_at ASC`, [departmentId || null, req.user.role === "officer" ? req.user.sub : null]
            );
            const queue = [];
            for (const row of result.rows) {
                const complaint = await findComplaint(pool, row.ticket_id);
                delete complaint.ownerId;
                complaint.supportCount = row.support_count;
                complaint.commentCount = row.comment_count;
                queue.push(complaint);
            }
            return res.json({ queue, departmentId: departmentId ? String(departmentId) : null });
        } catch (error) { return next(error); }
    });

    router.get("/counts", ...staffOnly, async (req, res, next) => {
        const departmentId = ["supervisor", "department_head"].includes(req.user.role) ? req.user.departmentId
            : req.user.role === "officer" ? null : req.query.departmentId || null;
        if (departmentId && !/^\d+$/.test(String(departmentId))) return res.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "Department ID must be numeric." } });
        try {
            const result = await pool.query(`SELECT status, count(*)::int AS count FROM complaints WHERE deleted_at IS NULL
                AND ($1::bigint IS NULL OR department_id = $1::bigint)
                AND ($2::bigint IS NULL OR assigned_officer_id = $2::bigint) GROUP BY status`,
                [departmentId, req.user.role === "officer" ? req.user.sub : null]);
            return res.json({ departmentId: departmentId ? String(departmentId) : null, counts: Object.fromEntries(result.rows.map(row => [row.status, row.count])) });
        } catch (error) { return next(error); }
    });

    router.get("/complaints/:ticketId", ...staffOnly, async (req, res, next) => {
        try {
            const ticketId = req.params.ticketId.trim().toUpperCase();
            if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
            const complaint = await findComplaint(pool, ticketId);
            if (!complaint) return res.status(404).json({ error: { code: "TICKET_NOT_FOUND", message: "No saved complaint was found for that ticket ID." } });
            if (!await mayAccessOfficerWork(pool, req.user, complaint.id, complaint.department.id)) return res.status(404).json({ error: { code: "COMPLAINT_NOT_ASSIGNED", message: "This complaint is not assigned to your officer account." } });
            const media = await pool.query("SELECT id,mime_type,byte_size,created_at,media_kind,capture_distance_m,capture_accuracy_m FROM complaint_media WHERE complaint_id=$1 ORDER BY created_at,id", [complaint.id]);
            complaint.evidence = mediaList(media.rows);
            const notes = await pool.query(`SELECT n.id,n.note,n.created_at,u.name AS author
                FROM complaint_internal_notes n JOIN users u ON u.id=n.author_user_id
                WHERE n.complaint_id=$1 ORDER BY n.created_at,n.id`, [complaint.id]);
            complaint.internalNotes = notes.rows.map(note => ({ id: String(note.id), note: note.note, author: note.author, createdAt: note.created_at }));
            delete complaint.ownerId;
            return res.json({ complaint });
        } catch (error) { return next(error); }
    });

    router.post("/complaints/:ticketId/evidence", ...staffOnly, canManage, express.raw({ type: "multipart/form-data", limit: "5.2mb" }), async (req, res, next) => {
        let client, objectKey;
        try {
            const file = parseMultipart(req);
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,status,department_id,latitude,longitude FROM complaints WHERE ticket_id=$1 FOR UPDATE", [req.params.ticketId.trim().toUpperCase()]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!await mayAccessOfficerWork(client, req.user, complaint.id, complaint.department_id)) throw apiError(404, "COMPLAINT_NOT_ASSIGNED", "This complaint is not assigned to your officer account.");
            if (complaint.status !== "in_progress") throw apiError(409, "INVALID_EVIDENCE_STATE", "Evidence can be added while work is in progress.");
            if (complaint.latitude == null || complaint.longitude == null) throw apiError(409, "REPORT_LOCATION_REQUIRED", "This complaint has no GPS location, so evidence cannot be location-checked.");
            const latitude = Number(file.fields.latitude), longitude = Number(file.fields.longitude), accuracyMeters = Number(file.fields.accuracyMeters);
            if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
                || !Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100) {
                throw apiError(422, "EVIDENCE_LOCATION_REQUIRED", "Capture the evidence live with a GPS fix accurate to 100 meters or better.");
            }
            const captureDistanceMeters = distanceMeters({ latitude: Number(complaint.latitude), longitude: Number(complaint.longitude) }, { latitude, longitude });
            if (captureDistanceMeters + accuracyMeters > 100) throw apiError(422, "EVIDENCE_OUT_OF_RANGE", "Move closer to the reported issue and retry; the GPS distance plus its accuracy margin must fit within 100 meters.");
            objectKey = await storage.put(file.buffer, file.extension);
            const inserted = await client.query(
                `INSERT INTO complaint_media (complaint_id,uploader_user_id,object_key,original_name,mime_type,byte_size,capture_distance_m,capture_accuracy_m)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,mime_type,byte_size,created_at,media_kind,capture_distance_m,capture_accuracy_m`,
                [complaint.id, req.user.sub, objectKey, file.originalName, file.mimeType, file.buffer.length, Math.round(captureDistanceMeters * 10) / 10, Math.round(accuracyMeters * 10) / 10]
            );
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                VALUES ($1,'evidence_uploaded',$2,$3,$4)`, [complaint.id, req.user.role, req.user.sub, "Resolution evidence uploaded."]);
            await client.query("COMMIT");
            return res.status(201).json({ evidence: mediaList(inserted.rows)[0] });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch { } }
            if (objectKey) await storage.delete(objectKey);
            if (error.type === "entity.too.large") return res.status(413).json({ error: { code: "UPLOAD_TOO_LARGE", message: "Evidence images must be 5 MB or smaller." } });
            return next(error);
        } finally { if (client) client.release(); }
    });

    router.patch("/complaints/:ticketId/priority", ...staffOnly, canManage, async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        const { priorityLevel, reason } = req.body || {};
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        if (!PRIORITY_LEVELS.includes(priorityLevel)) return res.status(400).json({ error: { code: "INVALID_PRIORITY", message: "Choose critical, high, normal, or low priority." } });
        if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
            return res.status(400).json({ error: { code: "INVALID_PRIORITY_REASON", message: "Enter a reason of up to 500 characters for the priority change." } });
        }
        let client;
        try {
            client = await pool.connect();
            await client.query("BEGIN");
            const found = await client.query("SELECT id,status,department_id,priority_level FROM complaints WHERE ticket_id=$1 FOR UPDATE", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const current = found.rows[0];
            if (!await mayAccessOfficerWork(client, req.user, current.id, current.department_id)) throw apiError(404, "COMPLAINT_NOT_ASSIGNED", "This complaint is not assigned to your officer account.");
            if (!["assigned", "in_progress", "reopened"].includes(current.status)) {
                throw apiError(409, "INVALID_PRIORITY_STATE", "Priority can only be changed while department work is active.");
            }
            const note = `Officer changed priority from ${current.priority_level} to ${priorityLevel}. Reason: ${reason.trim()}`;
            await client.query(
                `UPDATE complaints SET priority_level=$1,priority_reason=$2,priority_source='officer',
                    priority_assessed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$3`,
                [priorityLevel, reason.trim(), current.id]
            );
            await client.query(
                `INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                 VALUES ($1,'priority_updated',$2,$3,$4)`,
                [current.id, req.user.role, req.user.sub, note]
            );
            const complaint = await findComplaint(client, ticketId);
            await client.query("COMMIT");
            delete complaint.ownerId;
            return res.json({ complaint });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch { } }
            return next(error);
        } finally { if (client) client.release(); }
    });

    router.post("/complaints/:ticketId/checklist", ...staffOnly, canManage, async (req, res, next) => {
        const eventTypes = {
            acknowledged: "officer_acknowledged",
            inspection: "inspection_progress",
            delay: "complaint_delay_reason",
            transfer: "complaint_transfer_reason"
        };
        const eventType = eventTypes[req.body?.item];
        const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
        if (!eventType || !note || note.length > 500) return res.status(400).json({ error: { code: "INVALID_CHECKLIST_UPDATE", message: "Choose a checklist item and enter a note of up to 500 characters." } });
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!/^CIV-[A-F0-9]{16}$/.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        try {
            const found = await pool.query("SELECT id,department_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!await mayAccessOfficerWork(pool, req.user, complaint.id, complaint.department_id)) throw apiError(404, "COMPLAINT_NOT_ASSIGNED", "This complaint is not assigned to your officer account.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "A closed complaint cannot be updated.");
            await pool.query("INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note) VALUES ($1,$2,$3,$4,$5)",
                [complaint.id, eventType, req.user.role, req.user.sub, note]);
            return res.json({ ok: true });
        } catch (error) { return next(error); }
    });

    router.post("/complaints/:ticketId/notes", ...staffOnly, canManage, async (req, res, next) => {
        const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
        if (!note || note.length > 2000) return res.status(400).json({ error: { code: "INVALID_NOTE", message: "Enter an internal note of up to 2000 characters." } });
        const ticketId = req.params.ticketId.trim().toUpperCase();
        try {
            const found = await pool.query("SELECT id,department_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!await mayAccessOfficerWork(pool, req.user, complaint.id, complaint.department_id)) throw apiError(404, "COMPLAINT_NOT_ASSIGNED", "This complaint is not assigned to your officer account.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "A closed complaint cannot be updated.");
            const inserted = await pool.query(`INSERT INTO complaint_internal_notes (complaint_id,author_user_id,note)
                VALUES ($1,$2,$3) RETURNING id,note,created_at`, [complaint.id, req.user.sub, note]);
            return res.status(201).json({ note: { id: String(inserted.rows[0].id), note: inserted.rows[0].note, author: req.user.name, createdAt: inserted.rows[0].created_at } });
        } catch (error) { return next(error); }
    });

    router.patch("/complaints/:ticketId/status", ...staffOnly, canManage, async (req, res, next) => {
        const nextStatus = req.body?.status;
        if (!Object.values(TRANSITIONS).includes(nextStatus)) return res.status(400).json({ error: { code: "INVALID_STATUS", message: "Choose a permitted next status." } });
        if (!/^CIV-[A-F0-9]{16}$/i.test(req.params.ticketId.trim())) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,status,department_id FROM complaints WHERE ticket_id=$1 FOR UPDATE", [req.params.ticketId.trim().toUpperCase()]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const current = found.rows[0];
            if (!await mayAccessOfficerWork(client, req.user, current.id, current.department_id)) throw apiError(404, "COMPLAINT_NOT_ASSIGNED", "This complaint is not assigned to your officer account.");
            if (TRANSITIONS[current.status] !== nextStatus) throw apiError(409, "INVALID_TRANSITION", `A complaint in ${current.status} cannot move to ${nextStatus}.`);
            if (nextStatus === "resolution_pending_confirmation") {
                const evidence = await client.query("SELECT 1 FROM complaint_media WHERE complaint_id=$1 AND media_kind='resolution' LIMIT 1", [current.id]);
                if (!evidence.rowCount) throw apiError(409, "EVIDENCE_REQUIRED", "Upload at least one resolution evidence image before submitting this work for citizen confirmation.");
            }
            await client.query("UPDATE complaints SET status=$1, closed_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$2", [nextStatus, current.id]);
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,previous_status,new_status,note)
                VALUES ($1,'status_changed',$2,$3,$4,$5,$6)`, [current.id, req.user.role, req.user.sub, current.status, nextStatus,
            nextStatus === "in_progress" ? "Department officer started or resumed work." : "Work submitted with evidence; awaiting citizen confirmation."]);
            const complaint = await findComplaint(client, req.params.ticketId.trim().toUpperCase());
            await client.query("COMMIT"); delete complaint.ownerId; return res.json({ complaint });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch { } } return next(error); }
        finally { if (client) client.release(); }
    });
    return router;
}

function createAdminRouter(pool, authenticate) {
    const router = express.Router();
    router.get("/overview", authenticate, requireRoles("administrator"), async (_req, res, next) => {
        try {
            const result = await pool.query(`SELECT
                count(*)::int AS total_complaints,
                count(*) FILTER (WHERE status IN ('assigned','in_progress','resolution_pending_confirmation','reopened'))::int AS open_complaints,
                count(*) FILTER (WHERE status <> 'closed' AND due_at < CURRENT_TIMESTAMP)::int AS overdue_complaints,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM complaint_events e WHERE e.complaint_id=complaints.id AND e.event_type='escalated'))::int AS escalated_complaints,
                count(*) FILTER (WHERE status='closed')::int AS closed_complaints,
                count(*) FILTER (WHERE status='closed' AND closed_at <= due_at)::int AS closed_within_sla,
                count(*) FILTER (WHERE status='closed' AND closed_at IS NOT NULL)::int AS closed_with_timestamp,
                count(DISTINCT department_id)::int AS departments,
                (SELECT count(*)::int FROM complaint_events WHERE event_type='citizen_confirmed') AS citizen_confirmed_closures,
                (SELECT count(DISTINCT complaint_id)::int FROM complaint_events WHERE event_type='reopened') AS reopened_complaints,
                avg(EXTRACT(EPOCH FROM (closed_at-created_at))/3600) FILTER (WHERE status='closed' AND closed_at IS NOT NULL) AS avg_resolution_hours
              FROM complaints`);
            const row = result.rows[0], denom = row.closed_with_timestamp;
            return res.json({
                overview: {
                    totalComplaints: row.total_complaints, openComplaints: row.open_complaints,
                    overdueComplaints: row.overdue_complaints, escalatedComplaints: row.escalated_complaints,
                    closedComplaints: row.closed_complaints, resolvedWithinSlaPercent: denom ? Number((row.closed_within_sla * 100 / denom).toFixed(1)) : null,
                    resolvedWithinSlaDenominator: denom, averageResolutionHours: row.avg_resolution_hours === null ? null : Number(Number(row.avg_resolution_hours).toFixed(2)),
                    citizenConfirmedClosures: row.citizen_confirmed_closures, reopenedComplaints: row.reopened_complaints, departments: row.departments,
                    slaNote: "Within-SLA percentage includes closed complaints with a recorded closed_at; average resolution time uses closed_at minus created_at."
                }
            });
        } catch (error) { return next(error); }
    });
    return router;
}

module.exports = { TRANSITIONS, createAdminRouter, createOfficerRouter, mayAccessDepartment };
