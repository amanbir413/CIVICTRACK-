const { Pool } = require("pg");
const { databaseConfig } = require("./db-config");

const pool = new Pool({
    ...databaseConfig(),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
});

pool.on("error", error => {
    console.error("Unexpected idle PostgreSQL connection error:", error.code || error.message || error);
});

module.exports = { pool };
