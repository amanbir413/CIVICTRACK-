function databaseConfig(config = process.env) {
    if (config.DATABASE_URL) return { connectionString: config.DATABASE_URL };

    const required = ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"];
    const missing = required.filter(key => !config[key]);
    if (missing.length) {
        throw new Error(`Database settings are missing. Set DATABASE_URL or provide ${required.join(", ")}.`);
    }

    const port = Number(config.PGPORT || 5432);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PGPORT must be a valid TCP port.");
    const settings = {
        host: config.PGHOST,
        port,
        database: config.PGDATABASE,
        user: config.PGUSER,
        password: config.PGPASSWORD
    };
    if (String(config.PGSSLMODE || "").toLowerCase() === "require") settings.ssl = { rejectUnauthorized: true };
    return settings;
}

module.exports = { databaseConfig };
