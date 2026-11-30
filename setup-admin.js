const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env.local") });
require("dotenv").config({ path: path.join(__dirname, ".env") });

const db = require("./config/db");

(async () => {
    try {
        const { rows } = await db.query(
            "UPDATE users SET role = 'admin' WHERE lower(email) = $1 RETURNING id",
            ["adminmenswear@gmail.com"]
        );
        if (!rows.length) {
            throw new Error("Sign in with the designated administrator email before assigning the admin role.");
        }
        console.log("Designated administrator role enabled.");
    } finally {
        await db.end();
    }
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
