const express = require("express");
const db = require("../config/db");
const router = express.Router();

let setupPromise;

async function ensureStyleFeedTable() {
    if (!setupPromise) {
        setupPromise = (async () => {
            await db.query(`
                CREATE TABLE IF NOT EXISTS style_feed_videos (
                    slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 3),
                    title TEXT NOT NULL DEFAULT '',
                    video_url TEXT,
                    is_published BOOLEAN NOT NULL DEFAULT FALSE,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
            `);
            await db.query(`
                INSERT INTO style_feed_videos (slot)
                VALUES (1), (2), (3)
                ON CONFLICT (slot) DO NOTHING
            `);
        })().catch(error => {
            setupPromise = null;
            throw error;
        });
    }
    return setupPromise;
}

router.get("/", async (_req, res) => {
    try {
        await ensureStyleFeedTable();
        const { rows } = await db.query(
            "SELECT slot, title, video_url, is_published FROM style_feed_videos WHERE is_published = TRUE AND video_url IS NOT NULL ORDER BY slot"
        );
        res.json({ success: true, videos: rows });
    } catch (error) {
        console.error("Public Style Feed:", error.message);
        res.status(500).json({ success: false, message: "Style Feed is temporarily unavailable." });
    }
});

module.exports = { router, ensureStyleFeedTable };
