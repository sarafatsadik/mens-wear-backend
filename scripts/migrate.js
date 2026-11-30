const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env.local") });
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const db = require("../config/db");
const schemaPath = path.join(__dirname, "..", "..", "database", "schema.sql");

(async () => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query(fs.readFileSync(schemaPath, "utf8"));
        await client.query("COMMIT");
        const { rows } = await client.query(
            "SELECT (SELECT COUNT(*) FROM categories)::integer AS categories, (SELECT COUNT(*) FROM products)::integer AS products"
        );
        console.log(`PostgreSQL schema applied: ${rows[0].categories} categories, ${rows[0].products} products.`);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
        await db.end();
    }
})().catch(error => {
    console.error("PostgreSQL migration failed:", error.message);
    process.exitCode = 1;
});
