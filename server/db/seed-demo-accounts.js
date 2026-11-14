const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env") });
const bcrypt = require("bcryptjs");
const { pool } = require("../db");

async function upsertDemoUser({ email, password, role, departmentSlug = null, name }) {
    if (!email || !password || password.length < 12) {
        throw new Error(`${role} demo account requires an email and a password of at least 12 characters.`);
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const department = departmentSlug
        ? (await pool.query("SELECT id FROM departments WHERE slug = $1", [departmentSlug])).rows[0]
        : null;
    if (departmentSlug && !department) throw new Error(`Unknown department slug: ${departmentSlug}`);
    await pool.query(
        `INSERT INTO users (name, email, password_hash, role, department_id)
         VALUES ($1, lower($2), $3, $4, $5)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash,
            role = EXCLUDED.role, department_id = EXCLUDED.department_id`,
        [name, email.trim(), passwordHash, role, department?.id ?? null]
    );
    console.log(`Configured ${role} account: ${email.trim().toLowerCase()}`);
}

async function main() {
    const production = process.env.NODE_ENV === "production";
    const productionDepartmentSeed = production && process.env.ENABLE_DEMO_DEPARTMENT_ACCOUNTS === "true";
    if (production ? !productionDepartmentSeed : process.env.ENABLE_DEMO_ACCOUNTS !== "true") {
        throw new Error("Demo accounts are disabled. Production seeding requires ENABLE_DEMO_DEPARTMENT_ACCOUNTS=true; local seeding requires ENABLE_DEMO_ACCOUNTS=true.");
    }
    const citizenEmail = process.env.DEMO_CITIZEN_EMAIL;
    const citizenPassword = process.env.DEMO_CITIZEN_PASSWORD;
    const departmentAccounts = [
        { departmentSlug: "water", name: "Asha Rao", email: "officer1@water.demo", password: "WaterOfficerDemo2026\u0021", role: "officer" },
        { departmentSlug: "water", name: "Ravi Shah", email: "officer2@water.demo", password: "WaterOfficerTwo2026\u0021", role: "officer" },
        { departmentSlug: "water", name: "Naina Kapoor", email: "officer3@water.demo", password: "WaterOfficerThree2026\u0021", role: "officer" },
        { departmentSlug: "water", name: "Kabir Das", email: "officer4@water.demo", password: "WaterOfficerFour2026\u0021", role: "officer" },
        { departmentSlug: "water", name: "Mira Nair", email: "supervisor@water.demo", password: "WaterSupervisor2026\u0021", role: "supervisor" },
        { departmentSlug: "water", name: "Dev Mehta", email: "head@water.demo", password: "WaterHeadDemo2026\u0021", role: "department_head" },
        { departmentSlug: "roads", name: "Neha Kapoor", email: "officer1@roads.demo", password: "RoadOfficerDemo2026\u0021", role: "officer" },
        { departmentSlug: "roads", name: "Arjun Gill", email: "officer2@roads.demo", password: "RoadOfficerTwo2026\u0021", role: "officer" },
        { departmentSlug: "roads", name: "Simran Kaur", email: "officer3@roads.demo", password: "RoadOfficerThree2026\u0021", role: "officer" },
        { departmentSlug: "roads", name: "Harjit Singh", email: "officer4@roads.demo", password: "RoadOfficerFour2026\u0021", role: "officer" },
        { departmentSlug: "roads", name: "Priya Sethi", email: "supervisor@roads.demo", password: "RoadSupervisor2026\u0021", role: "supervisor" },
        { departmentSlug: "roads", name: "Karan Bedi", email: "head@roads.demo", password: "RoadHeadDemo2026\u0021", role: "department_head" }
    ];
    const adminEmail = process.env.DEMO_ADMIN_EMAIL;
    const adminPassword = process.env.DEMO_ADMIN_PASSWORD;
    const configured = [];
    if (!production && (citizenEmail || citizenPassword)) {
        if (!citizenEmail || !citizenPassword) throw new Error("Set DEMO_CITIZEN_EMAIL and DEMO_CITIZEN_PASSWORD together.");
        configured.push({ name: "Demo Citizen", email: citizenEmail, password: citizenPassword, role: "citizen" });
    }
    configured.push(...departmentAccounts);
    if (!production && (adminEmail || adminPassword)) {
        if (!adminEmail || !adminPassword) throw new Error("Set DEMO_ADMIN_EMAIL and DEMO_ADMIN_PASSWORD together.");
        configured.push({ name: "Demo Administrator", email: adminEmail, password: adminPassword, role: "administrator" });
    }
    if (!configured.length) throw new Error("Configure at least one demo account in environment variables before running this command.");
    for (const account of configured) await upsertDemoUser(account);
    await pool.query(`UPDATE complaints c SET assigned_officer_id = u.id
        FROM departments d JOIN users u ON u.department_id = d.id AND u.role = 'officer'
        WHERE c.department_id = d.id AND d.slug IN ('water', 'roads')
          AND lower(u.email) = ('officer' || CASE civic_ludhiana_ward(c.latitude, c.longitude)
              WHEN 'north_west' THEN '1'
              WHEN 'north_east' THEN '2'
              WHEN 'south_west' THEN '3'
              WHEN 'south_east' THEN '4'
              ELSE '' END || '@' || d.slug || '.demo')
          AND c.deleted_at IS NULL`);
}

main().catch(error => { console.error("Demo account seeding failed:", error.message); process.exitCode = 1; }).finally(() => pool.end());
