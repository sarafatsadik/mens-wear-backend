const express = require("express");

const router = express.Router();
let realtime;
let realtimeSdk;

function requiredEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is missing; run neon env pull.`);
    return value;
}

router.get("/config", (req, res) => {
    try {
        res.json({
            authBaseUrl: requiredEnv("NEON_AUTH_BASE_URL"),
            realtimeUrl: requiredEnv("NEON_REALTIME_URL")
        });
    } catch (error) {
        res.status(503).json({ success: false, message: error.message });
    }
});

router.get("/function-check", async (req, res) => {
    try {
        const branchId = requiredEnv("NEON_BRANCH_ID");
        const hostSuffix = requiredEnv("NEON_FUNCTION_HOST_SUFFIX");
        const functionUrl = `https://${branchId}-hello${hostSuffix}`;
        const response = await fetch(functionUrl, { signal: AbortSignal.timeout(10000) });
        const body = await response.text();
        if (!response.ok) {
            console.error("Neon Function returned an error:", response.status, body);
            return res.status(502).json({ success: false, message: "Neon Function invocation failed." });
        }
        res.json({ success: true, response: body });
    } catch (error) {
        console.error("Neon Function check failed:", error.message);
        res.status(502).json({ success: false, message: "Neon Function invocation failed." });
    }
});

router.get("/realtime/products", async (req, res) => {
    try {
        realtimeSdk = realtimeSdk || await import("@neon/realtime/server");
        if (!realtime) {
            realtime = realtimeSdk.createRealtime({
                url: requiredEnv("NEON_REALTIME_URL"),
                secret: requiredEnv("NEON_REALTIME_SECRET"),
                db: "neondb"
            });
        }
        const query = realtimeSdk.rawSql(
            `SELECT p.id, p.name, p.slug, p.description, p.price, p.stock_quantity,
                    p.image_url, c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE p.status = 'active'
             ORDER BY p.created_at DESC`
        );
        res.json(await realtime.seal({ query }));
    } catch (error) {
        console.error("Neon Realtime query sealing failed:", error.message);
        res.status(502).json({ success: false, message: "Could not prepare the live product feed." });
    }
});

module.exports = router;
