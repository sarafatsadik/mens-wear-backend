const express = require("express");
const crypto = require("crypto");
const { promisify } = require("util");
const db = require("../config/db");

const router = express.Router();
const scrypt = promisify(crypto.scrypt);

function publicUser(user) {
    return {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role
    };
}

async function saveUserSession(req, user) {
    await new Promise((resolve, reject) => {
        req.session.regenerate(error => error ? reject(error) : resolve());
    });

    req.session.user = publicUser(user);

    await new Promise((resolve, reject) => {
        req.session.save(error => error ? reject(error) : resolve());
    });

    return req.session.user;
}

async function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const key = await scrypt(password, salt, 64);
    return "scrypt$" + salt + "$" + key.toString("hex");
}

async function verifyPassword(password, storedHash) {
    if (!storedHash) return false;

    const parts = storedHash.split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;

    const salt = parts[1];
    const original = Buffer.from(parts[2], "hex");
    if (original.length !== 64) return false;

    const derived = await scrypt(password, salt, 64);
    return crypto.timingSafeEqual(original, derived);
}

router.post("/signup", async (req, res) => {
    try {
        const fullName = String(req.body.fullName || req.body.name || "").trim();
        const email = String(req.body.email || "").trim().toLowerCase();
        const password = String(req.body.password || "");
        const phone = String(req.body.phone || "").trim();
        const normalizedPhone = phone.replace(/\D/g, "");

        if (fullName.length < 2 || fullName.length > 100) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid full name."
            });
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid email address."
            });
        }

        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({
                success: false,
                message: "Password must be between 8 and 128 characters."
            });
        }

        if (phone && (normalizedPhone.length < 8 || normalizedPhone.length > 15)) {
            return res.status(400).json({ success: false, message: "Please enter a valid phone number." });
        }

        await db.query(`
            CREATE TABLE IF NOT EXISTS customer_account_restrictions (
                id BIGSERIAL PRIMARY KEY,
                user_id INTEGER NOT NULL UNIQUE,
                normalized_email TEXT NOT NULL UNIQUE,
                normalized_phone TEXT,
                banned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `);

        const restriction = await db.query(
            `SELECT 1 FROM customer_account_restrictions
             WHERE normalized_email=$1 OR normalized_phone=$2 LIMIT 1`,
            [email, normalizedPhone || null]
        );

        if (restriction.rowCount) {
            return res.status(403).json({ success: false, message: "This email address or phone number is restricted." });
        }

        const passwordHash = await hashPassword(password);

        const result = await db.query(
            `INSERT INTO users (full_name, email, phone, password_hash, role)
             VALUES ($1, $2, $3, $4, 'customer')
             RETURNING id, full_name, email, phone, role`,
            [fullName, email, phone || null, passwordHash]
        );

        const user = await saveUserSession(req, result.rows[0]);

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            user
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                success: false,
                message: "An account with this email already exists. Please sign in instead."
            });
        }

        console.error("Customer signup failed:", error.message);
        return res.status(500).json({
            success: false,
            message: "Could not create your account. Please try again."
        });
    }
});

router.post("/login", async (req, res) => {
    try {
        const email = String(req.body.email || "").trim().toLowerCase();
        const password = String(req.body.password || "");
        const phone = String(req.body.phone || "").trim();
        const normalizedPhone = phone.replace(/\D/g, "");

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Please enter your email and password."
            });
        }

        const result = await db.query(
            `SELECT id, full_name, email, phone, role, password_hash
             FROM users
             WHERE LOWER(TRIM(email)) = $1
             LIMIT 1`,
            [email]
        );

        if (!result.rows.length || result.rows[0].role !== "customer") {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        const account = result.rows[0];

        if (!account.password_hash) {
            return res.status(409).json({
                success: false,
                code: "PASSWORD_SETUP_REQUIRED",
                message: "This existing account needs secure password setup. Please contact the store administrator."
            });
        }

        const valid = await verifyPassword(password, account.password_hash);

        if (!valid) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        const user = await saveUserSession(req, account);

        return res.json({
            success: true,
            message: "Signed in successfully.",
            user
        });

    } catch (error) {
        console.error("Customer login failed:", error.message);
        return res.status(500).json({
            success: false,
            message: "Could not sign in. Please try again."
        });
    }
});

router.get("/me", (req, res) => {
    if (!req.session || !req.session.user) {
        return res.json({ success: true, authenticated: false });
    }

    return res.json({
        success: true,
        authenticated: true,
        user: req.session.user
    });
});

router.post("/logout", (req, res) => {
    req.session.destroy(error => {
        if (error) {
            console.error("Customer logout failed:", error.message);
            return res.status(500).json({
                success: false,
                message: "Could not log out."
            });
        }

        res.clearCookie("menswear.sid");
        return res.json({ success: true, message: "Logged out successfully." });
    });
});

module.exports = router;
