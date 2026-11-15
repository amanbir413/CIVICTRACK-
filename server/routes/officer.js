const express = require("express");
const { requireRoles } = require("../auth");
const { findComplaint } = require("./complaints");
const { parseMultipart } = require("../upload");
const { PRIORITY_LEVELS } = require("../priority");

const TRANSITIONS = { assigned: "in_progress", in_progress: "supervisor_review", reopened: "in_progress" };
// Broad distance limit for the current demonstration/testing setup.
const RESOLUTION_EVIDENCE_RADIUS_METERS = 10000;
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
    const supervisorOnly = [authenticate, requireRoles("supervisor", "administrator")];
    const headOnly = [authenticate, requireRoles("department_head", "administrator")];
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
                               WHEN c.status IN ('supervisor_review','resolution_pending_confirmation') THEN 1 ELSE 2 END ASC,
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
            const assignment = await pool.query(`SELECT u.id,u.name FROM complaints c LEFT JOIN users u ON u.id=c.assigned_officer_id WHERE c.id=$1`, [complaint.id]);
            complaint.assignedOfficer = assignment.rows[0]?.id ? { id: String(assignment.rows[0].id), name: assignment.rows[0].name } : null;
            delete complaint.ownerId;
            return res.json({ complaint });
        } catch (error) { return next(error); }
    });

    router.get("/officers", ...supervisorOnly, async (req, res, next) => {
        try {
            const departmentId = req.user.role === "administrator" ? req.query.departmentId : req.user.departmentId;
            if (!departmentId || !/^\d+$/.test(String(departmentId))) return res.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "A department is required." } });
            const result = await pool.query("SELECT id,name FROM users WHERE role='officer' AND department_id=$1 ORDER BY name", [departmentId]);
            return res.json({ officers: result.rows.map(row => ({ id: String(row.id), name: row.name })) });
        } catch (error) { return next(error); }
    });

    router.get("/involvement-categories", ...staffOnly, async (req, res, next) => {
        try {
            const result = await pool.query(`SELECT cat.slug,cat.label,d.name AS department_name
                FROM issue_categories cat JOIN departments d ON d.id=cat.department_id
                WHERE cat.active=TRUE AND cat.department_id <> $1 ORDER BY d.name,cat.label`, [req.user.departmentId]);
            return res.json({ categories: result.rows });
        } catch (error) { return next(error); }
    });

    router.get("/involvements", ...staffOnly, async (req, res, next) => {
        try {
            const result = await pool.query(`SELECT i.id,i.status,i.reason,i.due_at,i.created_at,i.updated_at,
                    c.ticket_id,c.title,c.latitude,c.longitude,c.map_x,c.map_y,
                    d.name AS department_name,cat.label AS category_label,
                    u.name AS officer_name
                FROM complaint_department_involvements i
                JOIN complaints c ON c.id=i.complaint_id
                JOIN departments d ON d.id=i.department_id
                JOIN issue_categories cat ON cat.id=i.category_id
                LEFT JOIN users u ON u.id=i.assigned_officer_id
                WHERE i.department_id=$1 AND c.deleted_at IS NULL
                    AND ($2::bigint IS NULL OR i.assigned_officer_id=$2::bigint)
                ORDER BY CASE WHEN i.status IN ('requested','supervisor_review') THEN 0 WHEN i.status <> 'closed' THEN 1 ELSE 2 END,
                    i.due_at,i.created_at`, [req.user.departmentId, req.user.role === "officer" ? req.user.sub : null]);
            const involvements = [];
            for (const row of result.rows) {
                const photos = await pool.query("SELECT id,original_name,mime_type,created_at " +
                    "FROM complaint_department_involvement_media WHERE involvement_id=$1 ORDER BY created_at,id", [row.id]);
                involvements.push({ id: String(row.id), ticketId: row.ticket_id,
                    title: row.title, category: row.category_label, department: row.department_name, status: row.status,
                    reason: row.reason, dueAt: row.due_at, officer: row.officer_name,
                    photos: photos.rows.map(photo => ({ id: String(photo.id), name: photo.original_name, mimeType: photo.mime_type })),
                    location: { latitude: row.latitude, longitude: row.longitude, mapX: row.map_x, mapY: row.map_y } });
            }
            return res.json({ involvements });
        } catch (error) { return next(error); }
    });

    router.post("/complaints/:ticketId/involvements", ...staffOnly, async (req, res, next) => {
        const category = typeof req.body?.category === "string" ? req.body.category.trim().toLowerCase() : "";
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
        if (!category || reason.length < 3 || reason.length > 300 || description.length < 3 || description.length > 600) {
            return res.status(400).json({ error: { code: "INVALID_INVOLVEMENT", message: "Choose an issue type and enter a reason and description." } });
        }
        const fullReason = "Reason: " + reason + "\nDescription: " + description;
        try {
            const ticketId = req.params.ticketId.trim().toUpperCase();
            const [complaintResult, categoryResult] = await Promise.all([
                pool.query("SELECT id,department_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL", [ticketId]),
                pool.query(`SELECT cat.id,cat.department_id,cat.sla_hours,d.name AS department_name FROM issue_categories cat
                    JOIN departments d ON d.id=cat.department_id WHERE cat.slug=$1 AND cat.active=TRUE`, [category])
            ]);
            if (!complaintResult.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            if (!categoryResult.rowCount) throw apiError(400, "INVALID_CATEGORY", "Choose an active issue type.");
            const complaint = complaintResult.rows[0], secondary = categoryResult.rows[0];
            if (!await mayAccessOfficerWork(pool, req.user, complaint.id, complaint.department_id)) throw apiError(403, "FORBIDDEN", "You can only involve another department for a complaint assigned to you or in your department.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "Another department cannot be involved in a closed complaint.");
            if (String(complaint.department_id) === String(secondary.department_id)) throw apiError(400, "SAME_DEPARTMENT", "Choose an issue type handled by a different department.");
            const inserted = await pool.query(`INSERT INTO complaint_department_involvements
                (complaint_id,department_id,category_id,status,reason,due_at)
                VALUES ($1,$2,$3,'requested',$4,CURRENT_TIMESTAMP + ($5 * INTERVAL '1 hour'))
                ON CONFLICT (complaint_id,department_id) DO NOTHING RETURNING id`,
                [complaint.id, secondary.department_id, secondary.id, fullReason, secondary.sla_hours]);
            if (!inserted.rowCount) throw apiError(409, "DEPARTMENT_ALREADY_INVOLVED", "That department already has a work item for this complaint.");
            await pool.query(`INSERT INTO complaint_department_involvement_events (involvement_id,actor_user_id,event_type,note)
                VALUES ($1,$2,'requested',$3)`, [inserted.rows[0].id, req.user.sub, req.user.role + " requested " + secondary.department_name + " involvement. Reason: " + reason]);
            return res.status(201).json({ ok: true, id: String(inserted.rows[0].id), department: secondary.department_name });
        } catch (error) { return next(error); }
    });

    router.post("/involvements/:id/evidence", ...staffOnly, express.raw({ type: "multipart/form-data", limit: "5.2mb" }), async (req, res, next) => {
        let client, objectKey;
        try {
            if (!/^\d+$/.test(req.params.id)) throw apiError(400, "INVALID_INVOLVEMENT", "Invalid department request.");
            const file = parseMultipart(req);
            client = await pool.connect();
            await client.query("BEGIN");
            const found = await client.query("SELECT i.id,i.status,c.id AS complaint_id,c.department_id " +
                "FROM complaint_department_involvements i JOIN complaints c ON c.id=i.complaint_id " +
                "WHERE i.id=$1 AND c.deleted_at IS NULL FOR UPDATE OF i", [req.params.id]);
            if (!found.rowCount) throw apiError(404, "INVOLVEMENT_NOT_FOUND", "Department request was not found.");
            const item = found.rows[0];
            if (!await mayAccessOfficerWork(client, req.user, item.complaint_id, item.department_id)) {
                throw apiError(403, "FORBIDDEN", "Only the requesting department can attach supporting photos.");
            }
            if (item.status !== "requested") throw apiError(409, "INVOLVEMENT_NOT_OPEN", "Supporting photos can only be attached before the other department responds.");
            objectKey = await storage.put(file.buffer, file.extension);
            const photo = await client.query("INSERT INTO complaint_department_involvement_media " +
                "(involvement_id,uploader_user_id,object_key,original_name,mime_type,byte_size) " +
                "VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,original_name,mime_type,created_at",
                [item.id, req.user.sub, objectKey, file.originalName, file.mimeType, file.buffer.length]);
            await client.query("COMMIT");
            return res.status(201).json({ photo: { id: String(photo.rows[0].id), name: photo.rows[0].original_name, mimeType: photo.rows[0].mime_type, createdAt: photo.rows[0].created_at } });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch { } }
            if (objectKey) await storage.delete(objectKey);
            if (error.type === "entity.too.large") return res.status(413).json({ error: { code: "UPLOAD_TOO_LARGE", message: "Supporting photos must be 5 MB or smaller." } });
            return next(error);
        } finally { if (client) client.release(); }
    });

    router.get("/involvements/:id/evidence/:mediaId", ...staffOnly, async (req, res, next) => {
        try {
            if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.mediaId)) throw apiError(400, "INVALID_EVIDENCE_ID", "Invalid supporting photo.");
            const result = await pool.query("SELECT m.object_key,m.mime_type,i.department_id AS target_department_id," +
                "i.assigned_officer_id,c.id AS complaint_id,c.department_id AS source_department_id " +
                "FROM complaint_department_involvement_media m " +
                "JOIN complaint_department_involvements i ON i.id=m.involvement_id " +
                "JOIN complaints c ON c.id=i.complaint_id " +
                "WHERE i.id=$1 AND m.id=$2 AND c.deleted_at IS NULL", [req.params.id, req.params.mediaId]);
            if (!result.rowCount) throw apiError(404, "EVIDENCE_NOT_FOUND", "Supporting photo was not found.");
            const media = result.rows[0];
            const sourceAccess = await mayAccessOfficerWork(pool, req.user, media.complaint_id, media.source_department_id);
            const targetAccess = req.user.role === "officer"
                ? String(media.assigned_officer_id || "") === String(req.user.sub)
                : mayAccessDepartment(req.user, media.target_department_id);
            if (!sourceAccess && !targetAccess) throw apiError(403, "FORBIDDEN", "You cannot access this supporting photo.");
            const buffer = await storage.get(media.object_key);
            res.set({ "Content-Type": media.mime_type, "Content-Length": String(buffer.length), "Content-Disposition": "inline",
                "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
            return res.send(buffer);
        } catch (error) { return next(error); }
    });

    router.patch("/involvements/:id", ...staffOnly, async (req, res, next) => {
        if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: { code: "INVALID_INVOLVEMENT", message: "Invalid department work item." } });
        const action = req.body?.action, note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
        const supervisor = ["supervisor", "administrator"].includes(req.user.role);
        const officer = req.user.role === "officer";
        if ((!supervisor && !officer) || !["accept", "decline", "assign", "start", "progress", "delay", "submit", "approve", "return"].includes(action)) {
            return res.status(403).json({ error: { code: "FORBIDDEN", message: "This role cannot perform that department referral action." } });
        }
        if (["decline", "progress", "delay", "submit", "return"].includes(action) && !note) return res.status(400).json({ error: { code: "REASON_REQUIRED", message: "Enter a reason or progress note." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query(`SELECT id,complaint_id,department_id,status,assigned_officer_id FROM complaint_department_involvements WHERE id=$1 FOR UPDATE`, [req.params.id]);
            if (!found.rowCount) throw apiError(404, "INVOLVEMENT_NOT_FOUND", "This department work item was not found.");
            const item = found.rows[0];
            if (!mayAccessDepartment(req.user, item.department_id)) throw apiError(403, "FORBIDDEN", "This work item belongs to another department.");
            if (officer && String(item.assigned_officer_id) !== String(req.user.sub)) throw apiError(403, "FORBIDDEN", "This work item is not assigned to your officer account.");
            let nextStatus = item.status, eventType = "progress", eventNote = note;
            if (action === "accept" && supervisor && item.status === "requested") { nextStatus = "accepted"; eventType = "accepted"; eventNote = note || "Department accepted the linked work item."; }
            else if (action === "decline" && supervisor && item.status === "requested") { nextStatus = "declined"; eventType = "declined"; }
            else if (action === "assign" && supervisor && ["accepted", "assigned"].includes(item.status)) {
                const officerId = req.body?.officerId;
                if (!/^\d+$/.test(String(officerId || ""))) throw apiError(400, "INVALID_OFFICER", "Choose an officer in this department.");
                const target = await client.query("SELECT id FROM users WHERE id=$1 AND department_id=$2 AND role='officer'", [officerId,item.department_id]);
                if (!target.rowCount) throw apiError(400, "INVALID_OFFICER", "Choose an officer in this department.");
                await client.query("UPDATE complaint_department_involvements SET assigned_officer_id=$1,status='assigned',updated_at=CURRENT_TIMESTAMP WHERE id=$2", [officerId,item.id]);
                nextStatus = "assigned"; eventType = "assigned"; eventNote = note || "Linked work item assigned to a department officer.";
            } else if (action === "start" && officer && ["assigned","accepted"].includes(item.status)) { nextStatus = "in_progress"; eventType = "started"; eventNote = note || "Officer started work on this linked issue."; }
            else if (["progress","delay"].includes(action) && officer && item.status === "in_progress") { eventType = "note"; eventNote = `${action === "delay" ? "Delay reason" : "Inspection progress"}: ${note}`; }
            else if (action === "submit" && officer && item.status === "in_progress") { nextStatus = "supervisor_review"; eventType = "submitted"; eventNote = `Officer submitted linked work for supervisor review. ${note}`; }
            else if (action === "approve" && supervisor && item.status === "supervisor_review") { nextStatus = "closed"; eventType = "completed"; eventNote = note || "Supervisor approved the linked department work."; }
            else if (action === "return" && supervisor && item.status === "supervisor_review") { nextStatus = "in_progress"; eventType = "progress"; eventNote = `Supervisor returned linked work. Reason: ${note}`; }
            else throw apiError(409, "INVALID_INVOLVEMENT_TRANSITION", "That action is not available for the work item’s current status.");
            if (action !== "assign") await client.query("UPDATE complaint_department_involvements SET status=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [nextStatus,item.id]);
            await client.query(`INSERT INTO complaint_department_involvement_events (involvement_id,actor_user_id,event_type,note) VALUES ($1,$2,$3,$4)`,
                [item.id, req.user.sub, eventType, eventNote]);
            const events = await client.query("SELECT event_type,note,created_at FROM complaint_department_involvement_events WHERE involvement_id=$1 ORDER BY created_at,id", [item.id]);
            await client.query("COMMIT");
            return res.json({ involvement: { id: String(item.id), status: nextStatus,
                events: events.rows.map(row => ({ eventType: row.event_type, note: row.note, createdAt: row.created_at })) } });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.patch("/complaints/:ticketId/assignment", ...supervisorOnly, async (req, res, next) => {
        const officerId = req.body?.officerId;
        if (!/^\d+$/.test(String(officerId || ""))) return res.status(400).json({ error: { code: "INVALID_OFFICER", message: "Choose an officer from this department." } });
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const found = await client.query("SELECT id,department_id,status,assigned_officer_id FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL FOR UPDATE", [req.params.ticketId.trim().toUpperCase()]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!mayAccessDepartment(req.user, complaint.department_id)) throw apiError(403, "FORBIDDEN", "This complaint belongs to another department.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "A closed complaint cannot be assigned.");
            const officer = await client.query("SELECT id FROM users WHERE id=$1 AND department_id=$2 AND role='officer'", [officerId, complaint.department_id]);
            if (!officer.rowCount) throw apiError(400, "INVALID_OFFICER", "Choose an officer from this department.");
            await client.query("UPDATE complaints SET assigned_officer_id=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [officerId, complaint.id]);
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                VALUES ($1,'officer_assigned','supervisor',$2,$3)`, [complaint.id, req.user.sub, `Complaint ${complaint.assigned_officer_id ? "reassigned" : "assigned"} to a department officer.`]);
            const result = await findComplaint(client, req.params.ticketId.trim().toUpperCase());
            await client.query("COMMIT"); delete result.ownerId; return res.json({ complaint: result });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.patch("/complaints/:ticketId/review", ...supervisorOnly, async (req, res, next) => {
        const decision = req.body?.decision, reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        if (!["approve", "return"].includes(decision) || (decision === "return" && !reason) || reason.length > 1000) {
            return res.status(400).json({ error: { code: "INVALID_REVIEW", message: "Choose approve or return; a reason is required when returning work." } });
        }
        let client;
        try {
            client = await pool.connect(); await client.query("BEGIN");
            const ticketId = req.params.ticketId.trim().toUpperCase();
            const found = await client.query("SELECT id,department_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL FOR UPDATE", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!mayAccessDepartment(req.user, complaint.department_id)) throw apiError(403, "FORBIDDEN", "This complaint belongs to another department.");
            if (complaint.status !== "supervisor_review") throw apiError(409, "INVALID_REVIEW_STATE", "Only work awaiting supervisor review can be reviewed.");
            const nextStatus = decision === "approve" ? "resolution_pending_confirmation" : "in_progress";
            const note = decision === "approve" ? "Supervisor approved the officer's completed work for citizen review." : `Supervisor returned work to the officer. Reason: ${reason}`;
            await client.query("UPDATE complaints SET status=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [nextStatus, complaint.id]);
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,previous_status,new_status,note)
                VALUES ($1,'status_changed','supervisor',$2,'supervisor_review',$3,$4),($1,'supervisor_reviewed','supervisor',$2,'supervisor_review',$3,$4)`, [complaint.id, req.user.sub, nextStatus, note]);
            const result = await findComplaint(client, ticketId);
            await client.query("COMMIT"); delete result.ownerId; return res.json({ complaint: result });
        } catch (error) { if (client) { try { await client.query("ROLLBACK"); } catch {} } return next(error); }
        finally { if (client) client.release(); }
    });

    router.post("/complaints/:ticketId/escalate", ...supervisorOnly, async (req, res, next) => {
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        if (!reason || reason.length > 1000) return res.status(400).json({ error: { code: "INVALID_ESCALATION_REASON", message: "Enter an escalation reason of up to 1000 characters." } });
        try {
            const ticketId = req.params.ticketId.trim().toUpperCase();
            const found = await pool.query("SELECT id,department_id,status FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!mayAccessDepartment(req.user, complaint.department_id)) throw apiError(403, "FORBIDDEN", "This complaint belongs to another department.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "A closed complaint cannot be escalated.");
            await pool.query("INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note) VALUES ($1,'escalated','supervisor',$2,$3) ON CONFLICT (complaint_id) WHERE event_type='escalated' DO NOTHING", [complaint.id, req.user.sub, `Supervisor escalated this complaint to the department head. Reason: ${reason}`]);
            return res.json({ ok: true });
        } catch (error) { return next(error); }
    });

    router.get("/head/overview", ...headOnly, async (req, res, next) => {
        try {
            const departmentId = req.user.role === "administrator" ? req.query.departmentId : req.user.departmentId;
            if (!departmentId || !/^\d+$/.test(String(departmentId))) return res.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "A department is required." } });
            const [summary, wards, workload] = await Promise.all([
                pool.query(`SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
                    count(*) FILTER (WHERE status <> 'closed' AND due_at < CURRENT_TIMESTAMP)::int AS breached,
                    count(*) FILTER (WHERE status='supervisor_review')::int AS awaiting_review,
                    count(*) FILTER (WHERE status='resolution_pending_confirmation')::int AS awaiting_citizen,
                    count(*) FILTER (WHERE status='closed')::int AS closed,
                    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM complaint_events e WHERE e.complaint_id=c.id AND e.event_type='escalated'))::int AS escalated,
                    round(avg(EXTRACT(EPOCH FROM (closed_at-created_at))/3600) FILTER (WHERE status='closed' AND closed_at IS NOT NULL),1) AS avg_resolution_hours,
                    count(*) FILTER (WHERE status='closed' AND closed_at <= due_at)::int AS closed_on_time,
                    count(*) FILTER (WHERE status='closed' AND closed_at > due_at)::int AS closed_late
                    FROM complaints c WHERE deleted_at IS NULL AND department_id=$1`, [departmentId]),
                pool.query(`SELECT COALESCE(civic_ludhiana_ward(latitude,longitude),'unknown') AS ward,
                    count(*) FILTER (WHERE status <> 'closed')::int AS open,
                    count(*) FILTER (WHERE status <> 'closed' AND due_at < CURRENT_TIMESTAMP)::int AS breached,
                    count(*) FILTER (WHERE status='closed')::int AS closed
                    FROM complaints WHERE deleted_at IS NULL AND department_id=$1 GROUP BY 1`, [departmentId]),
                pool.query(`SELECT u.id,u.name,count(c.id) FILTER (WHERE c.status <> 'closed')::int AS assigned,
                    count(c.id) FILTER (WHERE c.status <> 'closed' AND c.due_at < CURRENT_TIMESTAMP)::int AS overdue
                    FROM users u LEFT JOIN complaints c ON c.assigned_officer_id=u.id AND c.deleted_at IS NULL
                    WHERE u.role='officer' AND u.department_id=$1 GROUP BY u.id,u.name ORDER BY u.name`, [departmentId])
            ]);
            const row = summary.rows[0];
            return res.json({ departmentId: String(departmentId), summary: {
                open: row.open, breached: row.breached, escalated: row.escalated,
                awaitingReview: row.awaiting_review, awaitingCitizen: row.awaiting_citizen,
                closed: row.closed, averageResolutionHours: row.avg_resolution_hours == null ? null : Number(row.avg_resolution_hours),
                closedOnTime: row.closed_on_time, closedLate: row.closed_late
            }, wards: wards.rows, officerWorkload: workload.rows.map(item => ({ officerId: String(item.id), officer: item.name, assigned: item.assigned, overdue: item.overdue })) });
        } catch (error) { return next(error); }
    });

    router.post("/complaints/:ticketId/head-decision", ...headOnly, async (req, res, next) => {
        const decision = typeof req.body?.decision === "string" ? req.body.decision.trim() : "";
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        if (!decision || !reason || decision.length > 120 || reason.length > 1000) return res.status(400).json({ error: { code: "INVALID_HEAD_DECISION", message: "Enter a decision and reason." } });
        try {
            const ticketId = req.params.ticketId.trim().toUpperCase();
            const found = await pool.query(`SELECT c.id,c.department_id,c.status FROM complaints c WHERE c.ticket_id=$1 AND c.deleted_at IS NULL
                AND EXISTS (SELECT 1 FROM complaint_events e WHERE e.complaint_id=c.id AND e.event_type='escalated')`, [ticketId]);
            if (!found.rowCount) throw apiError(404, "ESCALATION_NOT_FOUND", "No escalated complaint was found for that ticket.");
            const complaint = found.rows[0];
            if (!mayAccessDepartment(req.user, complaint.department_id)) throw apiError(403, "FORBIDDEN", "This complaint belongs to another department.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "A closed complaint cannot receive a department head decision.");
            await pool.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                VALUES ($1,'department_head_decision','department_head',$2,$3)`, [complaint.id, req.user.sub, `${decision}: ${reason}`]);
            return res.json({ ok: true });
        } catch (error) { return next(error); }
    });

    router.patch("/complaints/:ticketId/head-priority", ...headOnly, async (req, res, next) => {
        const { priorityLevel, reason } = req.body || {};
        if (!PRIORITY_LEVELS.includes(priorityLevel) || typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
            return res.status(400).json({ error: { code: "INVALID_PRIORITY", message: "Choose a priority and enter a reason of up to 500 characters." } });
        }
        try {
            const ticketId = req.params.ticketId.trim().toUpperCase();
            const found = await pool.query("SELECT id,department_id,status,priority_level FROM complaints WHERE ticket_id=$1 AND deleted_at IS NULL", [ticketId]);
            if (!found.rowCount) throw apiError(404, "TICKET_NOT_FOUND", "No saved complaint was found for that ticket ID.");
            const complaint = found.rows[0];
            if (!mayAccessDepartment(req.user, complaint.department_id)) throw apiError(403, "FORBIDDEN", "This complaint belongs to another department.");
            if (complaint.status === "closed") throw apiError(409, "COMPLAINT_CLOSED", "Priority cannot be changed on a closed complaint.");
            await pool.query(`UPDATE complaints SET priority_level=$1,priority_reason=$2,priority_source='officer',
                priority_assessed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$3`, [priorityLevel, reason.trim(), complaint.id]);
            await pool.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,note)
                VALUES ($1,'department_head_priority_updated','department_head',$2,$3)`, [complaint.id, req.user.sub, `Priority changed from ${complaint.priority_level} to ${priorityLevel}. Reason: ${reason.trim()}`]);
            return res.json({ ok: true });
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
                || !Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > RESOLUTION_EVIDENCE_RADIUS_METERS) {
                throw apiError(422, "EVIDENCE_LOCATION_REQUIRED", "Capture the evidence with a GPS fix within the 10 km testing radius.");
            }
            const captureDistanceMeters = distanceMeters({ latitude: Number(complaint.latitude), longitude: Number(complaint.longitude) }, { latitude, longitude });
            if (captureDistanceMeters + accuracyMeters > RESOLUTION_EVIDENCE_RADIUS_METERS) throw apiError(422, "EVIDENCE_OUT_OF_RANGE", "Move closer to the reported issue and retry; the GPS distance plus its accuracy margin must fit within the 10 km testing radius.");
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
            if (nextStatus === "supervisor_review") {
                const evidence = await client.query("SELECT 1 FROM complaint_media WHERE complaint_id=$1 AND media_kind='resolution' LIMIT 1", [current.id]);
                if (!evidence.rowCount) throw apiError(409, "EVIDENCE_REQUIRED", "Upload at least one resolution evidence image before submitting this work for citizen confirmation.");
            }
            await client.query("UPDATE complaints SET status=$1, closed_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$2", [nextStatus, current.id]);
            await client.query(`INSERT INTO complaint_events (complaint_id,event_type,actor_type,actor_user_id,previous_status,new_status,note)
                VALUES ($1,'status_changed',$2,$3,$4,$5,$6)`, [current.id, req.user.role, req.user.sub, current.status, nextStatus,
                nextStatus === "in_progress" ? "Department officer started or resumed work." : "Officer submitted completed work with evidence for supervisor review."]);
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
                count(*) FILTER (WHERE status IN ('assigned','in_progress','supervisor_review','resolution_pending_confirmation','reopened'))::int AS open_complaints,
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
