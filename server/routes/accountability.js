/**
 * Public Accountability Video routes.
 *
 * POST   /api/accountability/:ticketId/video   – request video generation
 * GET    /api/accountability/:ticketId/video   – get current video record(s)
 * PATCH  /api/accountability/:videoId/approve  – citizen approves a generated video
 * PATCH  /api/accountability/:videoId/caption  – citizen edits the caption
 * GET    /api/accountability/:videoId/file     – stream the generated video file
 * POST   /api/accountability/:videoId/regenerate – request regeneration
 */
"use strict";
const express = require("express");
const { requireRoles } = require("../auth");

const TICKET_RE = /^CIV-[A-F0-9]{16}$/;
const ID_RE = /^\d+$/;

function apiError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

/** True if the complaint qualifies for accountability video generation. */
function isEligible(complaint) {
    if (!complaint) return false;
    const unresolved = complaint.status !== "closed";
    const notCancelled = complaint.deleted_at === null;
    const slaBreached = complaint.due_at && new Date(complaint.due_at) < new Date();
    return unresolved && notCancelled && slaBreached;
}

function formatDate(value) {
    if (!value) return "Unknown date";
    return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
}

function daysOverdue(dueAt) {
    if (!dueAt) return 0;
    const diff = Date.now() - new Date(dueAt).getTime();
    return diff > 0 ? Math.max(1, Math.floor(diff / 86400000)) : 0;
}

function buildDefaultCaption(complaint) {
    const category = complaint.category_label || "civic issue";
    const location = complaint.latitude && complaint.longitude
        ? `near ${Number(complaint.latitude).toFixed(4)}, ${Number(complaint.longitude).toFixed(4)}`
        : "Ludhiana";
    const overdue = daysOverdue(complaint.due_at);
    const lines = [
        `🚨 UNRESOLVED CIVIC ISSUE — ${category.toUpperCase()} ${location}`,
        ``,
        `📋 Complaint ${complaint.ticket_id} was submitted on ${formatDate(complaint.created_at)}.`,
        `⏰ The resolution deadline was ${formatDate(complaint.due_at)}.`,
        `📅 This issue is now ${overdue} day${overdue !== 1 ? "s" : ""} overdue and remains ${complaint.status?.replace(/_/g, " ")}.`,
        ``,
        `Public infrastructure deserves attention. Let's demand accountability.`,
        ``,
        `#CivicTrack #PublicAccountability #CivicIssues #${(category).replace(/\s+/g, "")}`,
    ];
    return lines.join("\n");
}

async function findComplaintForVideo(db, ticketId, citizenId) {
    const result = await db.query(
        `SELECT c.id, c.ticket_id, c.title, c.description, c.status, c.due_at, c.created_at,
                c.latitude, c.longitude, c.deleted_at, c.user_id,
                cat.slug AS category_slug, cat.label AS category_label,
                d.name AS department_name,
                (SELECT m.id FROM complaint_media m WHERE m.complaint_id = c.id AND m.media_kind = 'report'
                 ORDER BY (m.media_data IS NOT NULL) DESC, m.created_at DESC, m.id DESC LIMIT 1) AS report_photo_id
         FROM complaints c
         JOIN issue_categories cat ON cat.id = c.category_id
         JOIN departments d ON d.id = c.department_id
         WHERE c.ticket_id = $1 AND c.deleted_at IS NULL AND c.user_id = $2`,
        [ticketId, citizenId]
    );
    return result.rows[0] || null;
}

function createAccountabilityRouter(pool, authenticate, storage) {
    const router = express.Router();

    /* ------------------------------------------------------------------ */
    /*  GET /api/accountability/:ticketId/video                            */
    /*  Returns all accountability video records for this complaint.       */
    /* ------------------------------------------------------------------ */
    router.get("/:ticketId/video", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!TICKET_RE.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        try {
            const complaint = await findComplaintForVideo(pool, ticketId, req.user.sub);
            if (!complaint) return res.status(404).json({ error: { code: "TICKET_NOT_FOUND", message: "No complaint found for that ticket ID." } });

            const eligible = isEligible(complaint);
            const overdue = daysOverdue(complaint.due_at);

            const videos = await pool.query(
                `SELECT id, generation_status, approval_status, caption, failure_reason, generated_at, approved_at, created_at
                 FROM accountability_videos WHERE complaint_id = $1 AND citizen_id = $2
                 ORDER BY created_at DESC`,
                [complaint.id, req.user.sub]
            );

            return res.json({
                eligible,
                overdueDays: overdue,
                complaintSummary: {
                    ticketId: complaint.ticket_id,
                    title: complaint.title,
                    category: { slug: complaint.category_slug, label: complaint.category_label },
                    department: complaint.department_name,
                    status: complaint.status,
                    createdAt: complaint.created_at,
                    dueAt: complaint.due_at,
                    overdueDays: overdue,
                    hasReportPhoto: Boolean(complaint.report_photo_id),
                    reportPhotoId: complaint.report_photo_id ? String(complaint.report_photo_id) : null,
                    location: {
                        latitude: complaint.latitude !== null ? Number(complaint.latitude) : null,
                        longitude: complaint.longitude !== null ? Number(complaint.longitude) : null,
                    }
                },
                videos: videos.rows.map(v => ({
                    id: String(v.id),
                    generationStatus: v.generation_status,
                    approvalStatus: v.approval_status,
                    caption: v.caption,
                    failureReason: v.failure_reason,
                    generatedAt: v.generated_at,
                    approvedAt: v.approved_at,
                    createdAt: v.created_at,
                }))
            });
        } catch (error) { return next(error); }
    });

    /* ------------------------------------------------------------------ */
    /*  POST /api/accountability/:ticketId/video                           */
    /*  Request a new accountability video for an eligible complaint.      */
    /* ------------------------------------------------------------------ */
    router.post("/:ticketId/video", authenticate, requireRoles("citizen"), async (req, res, next) => {
        const ticketId = req.params.ticketId.trim().toUpperCase();
        if (!TICKET_RE.test(ticketId)) return res.status(400).json({ error: { code: "INVALID_TICKET_ID", message: "Invalid ticket ID." } });
        let client;
        try {
            client = await pool.connect();
            await client.query("BEGIN");
            const complaint = await findComplaintForVideo(client, ticketId, req.user.sub);
            if (!complaint) throw apiError(404, "TICKET_NOT_FOUND", "No complaint found for that ticket ID.");
            if (!isEligible(complaint)) throw apiError(409, "NOT_ELIGIBLE", "This complaint has not breached its SLA or is already resolved.");

            // Prevent duplicate active requests
            const existing = await client.query(
                `SELECT id, generation_status FROM accountability_videos
                 WHERE complaint_id = $1 AND citizen_id = $2 AND generation_status IN ('pending','processing')
                 LIMIT 1`,
                [complaint.id, req.user.sub]
            );
            if (existing.rowCount) {
                await client.query("ROLLBACK");
                return res.status(409).json({ error: { code: "GENERATION_IN_PROGRESS", message: "A video is already being generated for this complaint. Please wait for it to complete." } });
            }

            const caption = buildDefaultCaption(complaint);
            const inserted = await client.query(
                `INSERT INTO accountability_videos (complaint_id, citizen_id, caption, generation_status, approval_status)
                 VALUES ($1, $2, $3, 'pending', 'pending')
                 RETURNING id, generation_status, approval_status, caption, created_at`,
                [complaint.id, req.user.sub, caption]
            );
            await client.query("COMMIT");

            const video = inserted.rows[0];
            // Fire-and-forget: mark as processing immediately (actual generation happens client-side via Canvas API)
            pool.query(
                `UPDATE accountability_videos SET generation_status = 'processing', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [video.id]
            ).catch(() => {});

            return res.status(201).json({
                video: {
                    id: String(video.id),
                    generationStatus: "processing",
                    approvalStatus: video.approval_status,
                    caption: video.caption,
                    createdAt: video.created_at,
                },
                complaintSummary: {
                    ticketId: complaint.ticket_id,
                    title: complaint.title,
                    category: { slug: complaint.category_slug, label: complaint.category_label },
                    department: complaint.department_name,
                    status: complaint.status,
                    createdAt: complaint.created_at,
                    dueAt: complaint.due_at,
                    overdueDays: daysOverdue(complaint.due_at),
                    hasReportPhoto: Boolean(complaint.report_photo_id),
                    reportPhotoId: complaint.report_photo_id ? String(complaint.report_photo_id) : null,
                    location: {
                        latitude: complaint.latitude !== null ? Number(complaint.latitude) : null,
                        longitude: complaint.longitude !== null ? Number(complaint.longitude) : null,
                    }
                }
            });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch {} }
            return next(error);
        } finally { if (client) client.release(); }
    });

    /* ------------------------------------------------------------------ */
    /*  POST /api/accountability/:videoId/complete                         */
    /*  Mark a video as completed and optionally store the object key.     */
    /* ------------------------------------------------------------------ */
    router.post("/:videoId/complete", authenticate, requireRoles("citizen"), async (req, res, next) => {
        if (!ID_RE.test(req.params.videoId)) return res.status(400).json({ error: { code: "INVALID_VIDEO_ID", message: "Invalid video ID." } });
        try {
            const result = await pool.query(
                `UPDATE accountability_videos
                 SET generation_status = 'completed', generated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1 AND citizen_id = $2 AND generation_status = 'processing'
                 RETURNING id, generation_status, approval_status, caption, generated_at`,
                [req.params.videoId, req.user.sub]
            );
            if (!result.rowCount) return res.status(404).json({ error: { code: "VIDEO_NOT_FOUND", message: "Video not found or not in a state that can be completed." } });
            const v = result.rows[0];
            return res.json({ video: { id: String(v.id), generationStatus: v.generation_status, approvalStatus: v.approval_status, caption: v.caption, generatedAt: v.generated_at } });
        } catch (error) { return next(error); }
    });

    /* ------------------------------------------------------------------ */
    /*  POST /api/accountability/:videoId/fail                             */
    /*  Mark a video as failed.                                            */
    /* ------------------------------------------------------------------ */
    router.post("/:videoId/fail", authenticate, requireRoles("citizen"), async (req, res, next) => {
        if (!ID_RE.test(req.params.videoId)) return res.status(400).json({ error: { code: "INVALID_VIDEO_ID", message: "Invalid video ID." } });
        const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : "Unknown error";
        try {
            await pool.query(
                `UPDATE accountability_videos
                 SET generation_status = 'failed', failure_reason = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND citizen_id = $3`,
                [reason, req.params.videoId, req.user.sub]
            );
            return res.json({ ok: true });
        } catch (error) { return next(error); }
    });

    /* ------------------------------------------------------------------ */
    /*  PATCH /api/accountability/:videoId/approve                         */
    /*  Citizen approves the generated video.                              */
    /* ------------------------------------------------------------------ */
    router.patch("/:videoId/approve", authenticate, requireRoles("citizen"), async (req, res, next) => {
        if (!ID_RE.test(req.params.videoId)) return res.status(400).json({ error: { code: "INVALID_VIDEO_ID", message: "Invalid video ID." } });
        try {
            const result = await pool.query(
                `UPDATE accountability_videos
                 SET approval_status = 'approved', approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1 AND citizen_id = $2 AND generation_status = 'completed'
                 RETURNING id, generation_status, approval_status, approved_at`,
                [req.params.videoId, req.user.sub]
            );
            if (!result.rowCount) return res.status(404).json({ error: { code: "VIDEO_NOT_FOUND", message: "Video not found or not yet generated." } });
            const v = result.rows[0];
            return res.json({ video: { id: String(v.id), approvalStatus: v.approval_status, approvedAt: v.approved_at } });
        } catch (error) { return next(error); }
    });

    /* ------------------------------------------------------------------ */
    /*  PATCH /api/accountability/:videoId/caption                         */
    /*  Citizen edits the social-media caption.                            */
    /* ------------------------------------------------------------------ */
    router.patch("/:videoId/caption", authenticate, requireRoles("citizen"), async (req, res, next) => {
        if (!ID_RE.test(req.params.videoId)) return res.status(400).json({ error: { code: "INVALID_VIDEO_ID", message: "Invalid video ID." } });
        const caption = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
        if (caption.length > 2000) return res.status(400).json({ error: { code: "CAPTION_TOO_LONG", message: "Caption must be 2,000 characters or fewer." } });
        try {
            const result = await pool.query(
                `UPDATE accountability_videos
                 SET caption = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND citizen_id = $3
                 RETURNING id, caption`,
                [caption, req.params.videoId, req.user.sub]
            );
            if (!result.rowCount) return res.status(404).json({ error: { code: "VIDEO_NOT_FOUND", message: "Video not found or you cannot edit it." } });
            return res.json({ video: { id: String(result.rows[0].id), caption: result.rows[0].caption } });
        } catch (error) { return next(error); }
    });

    /* ------------------------------------------------------------------ */
    /*  POST /api/accountability/:videoId/regenerate                       */
    /*  Request regeneration; keeps the old record and creates a new one.  */
    /* ------------------------------------------------------------------ */
    router.post("/:videoId/regenerate", authenticate, requireRoles("citizen"), async (req, res, next) => {
        if (!ID_RE.test(req.params.videoId)) return res.status(400).json({ error: { code: "INVALID_VIDEO_ID", message: "Invalid video ID." } });
        let client;
        try {
            client = await pool.connect();
            await client.query("BEGIN");

            const existing = await client.query(
                `SELECT av.id, av.complaint_id, av.caption,
                        c.ticket_id, c.status, c.due_at, c.deleted_at, c.title, c.created_at,
                        c.latitude, c.longitude, c.user_id,
                        cat.slug AS category_slug, cat.label AS category_label,
                        d.name AS department_name,
                        (SELECT m.id FROM complaint_media m WHERE m.complaint_id = c.id AND m.media_kind = 'report'
                         ORDER BY (m.media_data IS NOT NULL) DESC, m.created_at DESC, m.id DESC LIMIT 1) AS report_photo_id
                 FROM accountability_videos av
                 JOIN complaints c ON c.id = av.complaint_id
                 JOIN issue_categories cat ON cat.id = c.category_id
                 JOIN departments d ON d.id = c.department_id
                 WHERE av.id = $1 AND av.citizen_id = $2`,
                [req.params.videoId, req.user.sub]
            );
            if (!existing.rowCount) throw apiError(404, "VIDEO_NOT_FOUND", "Video not found or you cannot regenerate it.");

            const { complaint_id, caption: oldCaption, ...c } = existing.rows[0];
            const complaint = { id: complaint_id, status: c.status, due_at: c.due_at, deleted_at: c.deleted_at, ...c };
            if (!isEligible(complaint)) throw apiError(409, "NOT_ELIGIBLE", "This complaint no longer qualifies for accountability video generation.");

            // Prevent duplicate in-progress
            const inProgress = await client.query(
                `SELECT id FROM accountability_videos WHERE complaint_id = $1 AND citizen_id = $2 AND generation_status IN ('pending','processing') LIMIT 1`,
                [complaint_id, req.user.sub]
            );
            if (inProgress.rowCount) throw apiError(409, "GENERATION_IN_PROGRESS", "A video is already being generated for this complaint.");

            const inserted = await client.query(
                `INSERT INTO accountability_videos (complaint_id, citizen_id, caption, generation_status, approval_status)
                 VALUES ($1, $2, $3, 'pending', 'pending')
                 RETURNING id, generation_status, approval_status, caption, created_at`,
                [complaint_id, req.user.sub, oldCaption]
            );
            await client.query("COMMIT");

            const video = inserted.rows[0];
            pool.query(
                `UPDATE accountability_videos SET generation_status = 'processing', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [video.id]
            ).catch(() => {});

            return res.status(201).json({
                video: {
                    id: String(video.id),
                    generationStatus: "processing",
                    approvalStatus: video.approval_status,
                    caption: video.caption,
                    createdAt: video.created_at,
                },
                complaintSummary: {
                    ticketId: c.ticket_id,
                    title: c.title,
                    category: { slug: c.category_slug, label: c.category_label },
                    department: c.department_name,
                    status: c.status,
                    createdAt: c.created_at,
                    dueAt: c.due_at,
                    overdueDays: daysOverdue(c.due_at),
                    hasReportPhoto: Boolean(c.report_photo_id),
                    reportPhotoId: c.report_photo_id ? String(c.report_photo_id) : null,
                    location: {
                        latitude: c.latitude !== null ? Number(c.latitude) : null,
                        longitude: c.longitude !== null ? Number(c.longitude) : null,
                    }
                }
            });
        } catch (error) {
            if (client) { try { await client.query("ROLLBACK"); } catch {} }
            return next(error);
        } finally { if (client) client.release(); }
    });

    return router;
}

module.exports = { createAccountabilityRouter };
