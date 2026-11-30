const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env.local") });
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const db = require("./config/db");
const authRoutes = require("./routes/auth");
const adminRoutes = require("./routes/admin");
const adminAuthRoutes = require("./routes/admin-auth");
const neonRoutes = require("./routes/neon");
const orderRoutes = require("./routes/orders");
const styleFeedRoutes = require("./routes/style-feed");

const app = express();
app.set("trust proxy", 1);

const allowedOrigins = (process.env.CORS_ORIGIN || "https://frontend-alpha-black-78.vercel.app")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }
        return callback(new Error("Not allowed by CORS"));
    },
    credentials: true
}));
const PORT = process.env.PORT || 4000;
const ADMIN_EMAIL = "adminmenswear@gmail.com";

if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET is missing from backend/.env.");
}

const sessionStore = new PgSession({
    pool: db,
    tableName: "sessions",
    createTableIfMissing: true
});

app.use(express.json());
function createSessionMiddleware(cookieName) {
    return session({
        name: cookieName,
        secret: process.env.SESSION_SECRET,
        store: sessionStore,
        resave: false,
        saveUninitialized: false,
        cookie: {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            maxAge: 7 * 24 * 60 * 60 * 1000
        }
    });
}

const customerSession = createSessionMiddleware("menswear.sid");
const adminSession = createSessionMiddleware("menswear.admin.sid");

// Separate administrator and customer sessions
app.use(["/admin", "/api/admin-auth", "/api/admin"], adminSession);
app.use(["/api/auth", "/api/orders"], customerSession);

app.use((req, res, next) => {
    if (req.path === "/admin" || req.path === "/api/admin/summary") {
        const hasCookie = Boolean(
            req.headers.cookie &&
            req.headers.cookie.split(";").some(item => item.trim().startsWith("menswear.admin.sid="))
        );
        console.log(
            `[SESSION CHECK] ${req.method} ${req.path} | cookie=${hasCookie} | sessionID=${Boolean(req.sessionID)} | admin=${Boolean(req.session && req.session.user)}`
        );
    }
    next();
});
app.get("/api/health", (req, res) => {
    res.json({ success: true, message: "Men's Wear server is running" });
});

app.get("/api/products", async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT p.id, p.name, p.slug, p.description, p.price, p.stock_quantity,
                    p.image_url, c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE p.status = 'active'
             ORDER BY p.created_at DESC`
        );
        res.json({ success: true, products: rows });
    } catch (error) {
        console.error("Error fetching public products:", error.message);
        res.status(500).json({ success: false, message: "Could not load products." });
    }
});

app.get("/api/db-check", async (req, res) => {
    try {
        const { rows } = await db.query(
            "SELECT current_database() AS database, COUNT(*)::integer AS products FROM products"
        );
        res.json({ success: true, database: rows[0].database, products: rows[0].products });
    } catch (error) {
        console.error("Database connection error:", error.message);
        res.status(500).json({ success: false, message: "Database connection failed" });
    }
});

app.use("/api/auth", authRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/neon", neonRoutes);
app.use("/api/style-feed", styleFeedRoutes.router);
app.use("/api/admin-auth", adminAuthRoutes);
app.use("/api/admin", adminRoutes);

app.get("/admin", (req, res) => {
    const user = req.session && req.session.user;

    if (
        user &&
        String(user.role).toLowerCase() === "admin" &&
        String(user.email).toLowerCase() === "adminmenswear@gmail.com"
    ) {
        return res.redirect("/admin/dashboard");
    }

    res.sendFile(path.join(__dirname, "..", "frontend", "admin.html"));
});

app.get("/admin/dashboard", (req, res) => {
    const user = req.session && req.session.user;

    if (
        !user ||
        String(user.role).toLowerCase() !== "admin" ||
        String(user.email).toLowerCase() !== "adminmenswear@gmail.com"
    ) {
        return res.redirect("/admin");
    }

    res.sendFile(path.join(__dirname, "..", "frontend", "admin-dashboard.html"));
});

app.use(express.static(path.join(__dirname, "..", "frontend")));

app.listen(PORT, () => {
    console.log(`Men's Wear is running at http://localhost:${PORT}`);
});






