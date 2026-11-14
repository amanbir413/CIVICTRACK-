function createRateLimiter({ limit, windowMs, code }) {
    const windows = new Map();
    return (req, res, next) => {
        const now = Date.now();
        const key = req.ip || req.socket.remoteAddress || "unknown";
        let entry = windows.get(key);
        if (!entry || now >= entry.resetAt) entry = { count: 0, resetAt: now + windowMs };
        entry.count += 1;
        windows.set(key, entry);
        if (windows.size > 5000) for (const [ip, item] of windows) if (now >= item.resetAt) windows.delete(ip);
        if (entry.count > limit) {
            res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
            return res.status(429).json({ error: { code, message: "Too many requests. Please wait and try again." } });
        }
        return next();
    };
}

// Login attempts should only consume the limit when credentials are rejected.
// This allows normal sign-in/sign-out testing without removing protection
// against repeated password guessing from one client.
function createFailedAttemptRateLimiter({ limit, windowMs, code }) {
    const windows = new Map();
    return (req, res, next) => {
        const now = Date.now();
        const key = req.ip || req.socket.remoteAddress || "unknown";
        let entry = windows.get(key);
        if (entry && now >= entry.resetAt) {
            windows.delete(key);
            entry = null;
        }
        if (entry && entry.count >= limit) {
            res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
            return res.status(429).json({ error: { code, message: "Too many failed sign-in attempts. Please wait and try again." } });
        }

        res.once("finish", () => {
            if (res.statusCode === 200) {
                windows.delete(key);
                return;
            }
            if (res.statusCode !== 401) return;
            const finishedAt = Date.now();
            let current = windows.get(key);
            if (!current || finishedAt >= current.resetAt) current = { count: 0, resetAt: finishedAt + windowMs };
            current.count += 1;
            windows.set(key, current);
            if (windows.size > 5000) {
                for (const [ip, item] of windows) if (finishedAt >= item.resetAt) windows.delete(ip);
            }
        });
        return next();
    };
}

module.exports = { createRateLimiter, createFailedAttemptRateLimiter };
