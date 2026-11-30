const path = require("path");

require("dotenv").config({
    path: path.join(__dirname, "..", "..", ".env.local")
});
require("dotenv").config({
    path: path.join(__dirname, "..", ".env")
});

const db = require("../config/db");

(async () => {
    try {
        await db.query(`
            CREATE TABLE IF NOT EXISTS admin_security (
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                totp_secret_encrypted TEXT,
                pending_totp_secret_encrypted TEXT,
                totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                last_totp_step BIGINT,
                recovery_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `);

        console.log("Admin security table created or already exists.");
    } catch (error) {
        console.error("Admin security migration failed:", error.message);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
})();
