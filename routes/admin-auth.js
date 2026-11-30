const express = require("express");
const crypto = require("crypto");
const db = require("../config/db");
const verifyNeonToken = require("../middleware/verify-neon-token");
const { generateSecret, generateURI, verify } = require("otplib");
const QRCode = require("qrcode");

const router = express.Router();
const ADMIN_EMAIL = "adminmenswear@gmail.com";

function encryptionKey() {
    const value = process.env.ADMIN_2FA_ENCRYPTION_KEY || "";
    if (!/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error("Admin 2FA encryption key is not configured correctly.");
    }
    return Buffer.from(value, "hex");
}

function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(v => v.toString("base64")).join(".");
}

function decrypt(value) {
    const [iv, tag, encrypted] = value.split(".").map(v => Buffer.from(v, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

function pendingAdmin(req, res, next) {
    if (!req.session?.adminPending?.id) {
        return res.status(401).json({ success: false, message: "Please complete administrator password login first." });
    }
    next();
}

router.post("/password", async (req, res) => {
    try {
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");
        const expectedEmail = String(process.env.ADMIN_LOGIN_EMAIL || "").trim().toLowerCase();
        const stored = String(process.env.ADMIN_LOGIN_PASSWORD_HASH || "");
        const [salt, expectedHash] = stored.split(":");

        if (!email || email !== expectedEmail || !salt || !expectedHash || !password) {
            return res.status(401).json({ success: false, message: "Invalid admin email or password." });
        }

        const actualHash = crypto.scryptSync(password, salt, 64);
        const expectedBuffer = Buffer.from(expectedHash, "hex");

        if (actualHash.length !== expectedBuffer.length ||
            !crypto.timingSafeEqual(actualHash, expectedBuffer)) {
            return res.status(401).json({ success: false, message: "Invalid admin email or password." });
        }

        const { rows } = await db.query(
            "SELECT id, full_name, email, role FROM users WHERE lower(email) = $1 AND role = 'admin'",
            [email]
        );

        const user = rows[0];
        if (!user || email !== "adminmenswear@gmail.com") {
            return res.status(403).json({ success: false, message: "Admin account is not authorized in the application database." });
        }

        req.session.regenerate(error => {
            if (error) return res.status(500).json({ success: false, message: "Could not create admin session." });

            req.session.user = user;
            req.session.save(saveError => {
                if (saveError) return res.status(500).json({ success: false, message: "Could not save admin session." });
                res.json({ success: true, redirect: "/admin" });
            });
        });
    } catch (error) {
        console.error("Local admin login:", error.message);
        res.status(500).json({ success: false, message: "Admin login failed." });
    }
});
router.post("/setup", pendingAdmin, async (req, res) => {
    try {
        const userId = req.session.adminPending.id;
        const secret = generateSecret();
        const uri = generateURI({
            issuer: "Men's Wear Admin",
            label: ADMIN_EMAIL,
            secret
        });
        const qr = await QRCode.toDataURL(uri);

        await db.query(
            `UPDATE admin_security
             SET pending_totp_secret_encrypted = $1, updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $2`,
            [encrypt(secret), userId]
        );

        res.json({ success: true, qr, secret });
    } catch (error) {
        console.error("Admin 2FA setup:", error.message);
        res.status(500).json({ success: false, message: "Could not prepare Authenticator enrollment." });
    }
});

router.post("/verify", pendingAdmin, async (req, res) => {
    try {
        const userId = req.session.adminPending.id;
        const token = String(req.body?.token || "").replace(/\s/g, "");

        if (!/^\d{6}$/.test(token)) {
            return res.status(400).json({ success: false, message: "Enter the 6-digit Authenticator code." });
        }

        const { rows } = await db.query(
            `SELECT totp_enabled, totp_secret_encrypted,
                    pending_totp_secret_encrypted, last_totp_step,
                    failed_attempts, locked_until
             FROM admin_security WHERE user_id = $1`,
            [userId]
        );

        const security = rows[0];
        if (!security) {
            return res.status(400).json({ success: false, message: "Authenticator enrollment is required." });
        }

        if (security.locked_until && new Date(security.locked_until) > new Date()) {
            return res.status(429).json({ success: false, message: "Too many attempts. Try again later." });
        }

        const encryptedSecret = security.totp_enabled
            ? security.totp_secret_encrypted
            : security.pending_totp_secret_encrypted;

        if (!encryptedSecret) {
            return res.status(400).json({ success: false, message: "Please set up Authenticator first." });
        }

        const secret = decrypt(encryptedSecret);
        const lastStep = security.last_totp_step == null ? -1 : Number(security.last_totp_step);
        const result = await verify({
            secret,
            token,
            epochTolerance: 30,
            afterTimeStep: lastStep
        });

        const valid = result === true || result?.valid === true;

        if (!valid) {
            const attempts = Number(security.failed_attempts || 0) + 1;
            await db.query(
                `UPDATE admin_security
                 SET failed_attempts = $1,
                     locked_until = CASE WHEN $1 >= 5 THEN CURRENT_TIMESTAMP + INTERVAL '10 minutes' ELSE NULL END
                 WHERE user_id = $2`,
                [attempts, userId]
            );
            return res.status(401).json({ success: false, message: "Invalid or previously used Authenticator code." });
        }

        const currentStep = Math.floor(Date.now() / 30000);

        await db.query(
            `UPDATE admin_security
             SET totp_secret_encrypted = $1,
                 pending_totp_secret_encrypted = NULL,
                 totp_enabled = TRUE,
                 last_totp_step = $2,
                 failed_attempts = 0,
                 locked_until = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $3`,
            [encryptedSecret, currentStep, userId]
        );

        const { rows: users } = await db.query(
            "SELECT id, full_name, email, role FROM users WHERE id = $1 AND role = 'admin' AND lower(email) = $2",
            [userId, ADMIN_EMAIL]
        );

        if (!users.length) {
            return res.status(403).json({ success: false, message: "Administrator permission could not be revalidated." });
        }

        const user = users[0];
        req.session.regenerate(error => {
            if (error) return res.status(500).json({ success: false, message: "Could not establish secure session." });

            req.session.user = user;
            req.session.admin2FAVerified = true;
            req.session.save(saveError => {
                if (saveError) return res.status(500).json({ success: false, message: "Could not save secure session." });
                res.json({ success: true, redirect: "/admin" });
            });
        });
    } catch (error) {
        console.error("Admin OTP verification:", error.message);
        res.status(500).json({ success: false, message: "Authenticator verification failed." });
    }
});

router.get("/status", pendingAdmin, async (req, res) => {
    const { rows } = await db.query(
        "SELECT totp_enabled FROM admin_security WHERE user_id = $1",
        [req.session.adminPending.id]
    );
    res.json({ success: true, requiresSetup: !rows[0]?.totp_enabled });
});

router.post("/logout", (req, res) => {
    req.session.destroy(() => {
        res.clearCookie("menswear.admin.sid");
        res.json({ success: true });
    });
});

module.exports = router;

