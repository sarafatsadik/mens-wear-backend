const express = require("express");
const db = require("../config/db");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const uploadDir = path.join(__dirname, "../../frontend/uploads");
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, "product-" + Date.now() + "-" + crypto.randomBytes(5).toString("hex") + ext);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) return cb(null, true);
        cb(new Error("Only JPG, PNG, WEBP or GIF images are allowed."));
    }
});

const styleFeedDir = path.join(uploadDir, "style-feed");
fs.mkdirSync(styleFeedDir, { recursive: true });

const styleFeedStorage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, styleFeedDir),
    filename: (_req, file, cb) => {
        cb(null, "style-feed-" + Date.now() + "-" + crypto.randomBytes(6).toString("hex") + ".mp4");
    }
});

const styleFeedUpload = multer({
    storage: styleFeedStorage,
    limits: { fileSize: 100 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (file.mimetype === "video/mp4" && ext === ".mp4") return cb(null, true);
        cb(new Error("Only MP4 video files are allowed."));
    }
});

const router = express.Router();
const ADMIN_EMAIL = "adminmenswear@gmail.com";

async function requireAdmin(req, res, next) {
    const user = req.session && req.session.user;

    if (!user) {
        return res.status(401).json({
            success: false,
            message: "Administrator login required."
        });
    }

    try {
        const { rows } = await db.query(
            "SELECT id, full_name, email, role FROM users WHERE id = $1",
            [user.id]
        );

        const current = rows[0];

        if (
            !current ||
            current.role !== "admin" ||
            String(current.email).toLowerCase() !== ADMIN_EMAIL
        ) {
            return res.status(403).json({
                success: false,
                message: "Administrator access is no longer authorized."
            });
        }

        req.session.user = current;
        req.session.save(saveError => {
            if (saveError) {
                console.error("Admin session save:", saveError.message);
                return res.status(500).json({
                    success: false,
                    message: "Could not maintain administrator session."
                });
            }
            next();
        });
    } catch (error) {
        console.error("Admin authorization check:", error.message);
        return res.status(500).json({
            success: false,
            message: "Could not verify administrator access."
        });
    }
}

router.use(requireAdmin);

async function ensureStyleFeedTable() {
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
}

function removeStyleFeedFile(videoUrl) {
    if (!videoUrl || typeof videoUrl !== "string") return;
    const prefix = "/uploads/style-feed/";
    if (!videoUrl.startsWith(prefix)) return;
    const filename = path.basename(videoUrl);
    const fullPath = path.join(styleFeedDir, filename);
    if (path.dirname(fullPath) === styleFeedDir && fs.existsSync(fullPath)) {
        fs.unlink(fullPath, error => {
            if (error) console.error("Style Feed file cleanup:", error.message);
        });
    }
}

router.get("/style-feed", async (_req, res) => {
    try {
        await ensureStyleFeedTable();
        const { rows } = await db.query(
            "SELECT slot, title, video_url, is_published, updated_at FROM style_feed_videos ORDER BY slot"
        );
        res.json({ success: true, videos: rows });
    } catch (error) {
        console.error("Admin Style Feed:", error.message);
        res.status(500).json({ success: false, message: "Could not load Style Feed." });
    }
});

router.post("/style-feed/:slot", (req, res, next) => {
    const slot = Number(req.params.slot);
    if (![1, 2, 3].includes(slot)) {
        return res.status(400).json({ success: false, message: "Invalid video slot." });
    }
    next();
}, styleFeedUpload.single("video"), async (req, res) => {
    let uploadedPath = req.file ? req.file.path : null;
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "Please choose an MP4 video." });
        }
        await ensureStyleFeedTable();
        const slot = Number(req.params.slot);
        const title = String(req.body.title || "").trim().slice(0, 120);
        const published = req.body.is_published === "true";
        const old = await db.query(
            "SELECT video_url FROM style_feed_videos WHERE slot = $1",
            [slot]
        );
        const videoUrl = "/uploads/style-feed/" + path.basename(req.file.filename);

        await db.query(
            `INSERT INTO style_feed_videos (slot, title, video_url, is_published, updated_at)
             VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
             ON CONFLICT (slot) DO UPDATE SET
                title = EXCLUDED.title,
                video_url = EXCLUDED.video_url,
                is_published = EXCLUDED.is_published,
                updated_at = CURRENT_TIMESTAMP`,
            [slot, title, videoUrl, published]
        );

        const previousUrl = old.rows[0] && old.rows[0].video_url;
        if (previousUrl && previousUrl !== videoUrl) removeStyleFeedFile(previousUrl);
        res.json({ success: true, message: "Video saved.", slot });
    } catch (error) {
        if (uploadedPath && fs.existsSync(uploadedPath)) fs.unlink(uploadedPath, () => {});
        console.error("Style Feed upload:", error.message);
        res.status(500).json({ success: false, message: "Video upload failed." });
    }
});

router.patch("/style-feed/:slot", async (req, res) => {
    try {
        const slot = Number(req.params.slot);
        if (![1, 2, 3].includes(slot)) {
            return res.status(400).json({ success: false, message: "Invalid video slot." });
        }
        await ensureStyleFeedTable();
        const published = req.body.is_published === true;
        const title = typeof req.body.title === "string" ? req.body.title.trim().slice(0, 120) : null;
        await db.query(
            `UPDATE style_feed_videos
             SET is_published = $2,
                 title = COALESCE($3, title),
                 updated_at = CURRENT_TIMESTAMP
             WHERE slot = $1`,
            [slot, published, title]
        );
        res.json({ success: true, message: "Video settings updated." });
    } catch (error) {
        console.error("Style Feed update:", error.message);
        res.status(500).json({ success: false, message: "Could not update video settings." });
    }
});

router.delete("/style-feed/:slot", async (req, res) => {
    try {
        const slot = Number(req.params.slot);
        if (![1, 2, 3].includes(slot)) {
            return res.status(400).json({ success: false, message: "Invalid video slot." });
        }
        await ensureStyleFeedTable();
        const old = await db.query(
            "SELECT video_url FROM style_feed_videos WHERE slot = $1",
            [slot]
        );
        await db.query(
            "UPDATE style_feed_videos SET title = '', video_url = NULL, is_published = FALSE, updated_at = CURRENT_TIMESTAMP WHERE slot = $1",
            [slot]
        );
        if (old.rows[0]) removeStyleFeedFile(old.rows[0].video_url);
        res.json({ success: true, message: "Video removed from slot." });
    } catch (error) {
        console.error("Style Feed delete:", error.message);
        res.status(500).json({ success: false, message: "Could not remove video." });
    }
});



router.get("/summary", async (req, res) => {
    try {
        const [products, categories, customers, orders, pending] = await Promise.all([
            db.query("SELECT COUNT(*) AS total, COALESCE(SUM(stock_quantity), 0) AS stock FROM products"),
            db.query("SELECT COUNT(*) AS total FROM categories"),
            db.query("SELECT COUNT(*) AS total FROM users WHERE role = 'customer'"),
            db.query("SELECT COUNT(*) AS total, COALESCE(SUM(total_amount), 0) AS revenue FROM orders"),
            db.query("SELECT COUNT(*) AS total FROM orders WHERE order_status IN ('placed', 'processing')")
        ]);
        res.json({
            success: true,
            summary: {
                products: Number(products.rows[0].total),
                stock: Number(products.rows[0].stock),
                categories: Number(categories.rows[0].total),
                customers: Number(customers.rows[0].total),
                orders: Number(orders.rows[0].total),
                revenue: Number(orders.rows[0].revenue),
                pending: Number(pending.rows[0].total)
            }
        });
    } catch (error) {
        console.error("Admin summary:", error.message);
        res.status(500).json({ success: false, message: "Could not load dashboard summary." });
    }
});


router.get("/analytics", async (req, res) => {
    try {
        const validDate = value =>
            typeof value === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(value) &&
            !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
            new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;

        const today = new Date().toISOString().slice(0, 10);
        const defaultStart = new Date(Date.now() - 29 * 86400000)
            .toISOString().slice(0, 10);

        const from = req.query.from || defaultStart;
        const to = req.query.to || today;

        if (!validDate(from) || !validDate(to) || from > to) {
            return res.status(400).json({
                success: false,
                message: "Invalid analytics date range."
            });
        }

        const params = [from, to];

        const [
            sales,
            trend,
            topProducts,
            categories,
            inventory,
            productInsights,
            allProducts,
            customers
        ] = await Promise.all([
            db.query(
                `SELECT COUNT(*) AS total_orders,
                        COALESCE(SUM(total_amount), 0) AS revenue
                 FROM orders
                 WHERE COALESCE(order_status, '') <> 'cancelled'
                   AND created_at >= $1::date
                   AND created_at < ($2::date + INTERVAL '1 day')`,
                params
            ),

            db.query(
                `WITH daily_orders AS (
                    SELECT DATE_TRUNC('day', created_at) AS sale_day,
                           SUM(total_amount) AS revenue
                    FROM orders
                    WHERE COALESCE(order_status, '') <> 'cancelled'
                      AND created_at >= $1::date
                      AND created_at < ($2::date + INTERVAL '1 day')
                    GROUP BY DATE_TRUNC('day', created_at)
                 ),
                 daily_units AS (
                    SELECT DATE_TRUNC('day', o.created_at) AS sale_day,
                           SUM(oi.quantity) AS units_sold
                    FROM orders o
                    JOIN order_items oi ON oi.order_id = o.id
                    WHERE COALESCE(o.order_status, '') <> 'cancelled'
                      AND o.created_at >= $1::date
                      AND o.created_at < ($2::date + INTERVAL '1 day')
                    GROUP BY DATE_TRUNC('day', o.created_at)
                 )
                 SELECT TO_CHAR(d.sale_day, 'YYYY-MM-DD') AS day,
                        d.revenue,
                        COALESCE(u.units_sold, 0) AS units_sold
                 FROM daily_orders d
                 LEFT JOIN daily_units u ON u.sale_day = d.sale_day
                 ORDER BY d.sale_day`,
                params
            ),

            db.query(
                `SELECT p.id, p.name, p.image_url,
                        COALESCE(SUM(oi.quantity), 0) AS units_sold,
                        COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS sales_value
                 FROM products p
                 JOIN order_items oi ON oi.product_id = p.id
                 JOIN orders o ON o.id = oi.order_id
                 WHERE COALESCE(o.order_status, '') <> 'cancelled'
                   AND o.created_at >= $1::date
                   AND o.created_at < ($2::date + INTERVAL '1 day')
                 GROUP BY p.id, p.name, p.image_url
                 ORDER BY units_sold DESC, sales_value DESC
                 LIMIT 10`,
                params
            ),

            db.query(
                `SELECT COALESCE(c.name, 'Uncategorized') AS category,
                        COALESCE(SUM(oi.quantity), 0) AS units_sold,
                        COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS revenue
                 FROM order_items oi
                 JOIN orders o ON o.id = oi.order_id
                 JOIN products p ON p.id = oi.product_id
                 LEFT JOIN categories c ON c.id = p.category_id
                 WHERE COALESCE(o.order_status, '') <> 'cancelled'
                   AND o.created_at >= $1::date
                   AND o.created_at < ($2::date + INTERVAL '1 day')
                 GROUP BY c.name
                 ORDER BY revenue DESC`,
                params
            ),

            db.query(
                `SELECT COUNT(*) AS total_products,
                        COUNT(*) FILTER (WHERE stock_quantity > 5) AS in_stock,
                        COUNT(*) FILTER (WHERE stock_quantity > 0 AND stock_quantity <= 5) AS low_stock,
                        COUNT(*) FILTER (WHERE stock_quantity <= 0) AS out_of_stock,
                        COALESCE(SUM(stock_quantity), 0) AS stock_units
                 FROM products`
            ),

            db.query(
                `WITH period_sales AS (
                    SELECT oi.product_id, SUM(oi.quantity) AS units_sold
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE COALESCE(o.order_status, '') <> 'cancelled'
                      AND o.created_at >= $1::date
                      AND o.created_at < ($2::date + INTERVAL '1 day')
                    GROUP BY oi.product_id
                 ),
                 lifetime_sales AS (
                    SELECT oi.product_id, SUM(oi.quantity) AS units_sold
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE COALESCE(o.order_status, '') <> 'cancelled'
                    GROUP BY oi.product_id
                 )
                 SELECT p.id, p.name, p.stock_quantity,
                        COALESCE(ps.units_sold, 0) AS period_units_sold,
                        COALESCE(ls.units_sold, 0) AS lifetime_units_sold
                 FROM products p
                 LEFT JOIN period_sales ps ON ps.product_id = p.id
                 LEFT JOIN lifetime_sales ls ON ls.product_id = p.id
                 ORDER BY period_units_sold ASC, p.name ASC`,
                params
            ),

            db.query(
                `WITH period_sales AS (
                    SELECT oi.product_id,
                           SUM(oi.quantity) AS units_sold,
                           SUM(oi.quantity * oi.unit_price) AS sales_value
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE COALESCE(o.order_status, '') <> 'cancelled'
                      AND o.created_at >= $1::date
                      AND o.created_at < ($2::date + INTERVAL '1 day')
                    GROUP BY oi.product_id
                 ),
                 lifetime_sales AS (
                    SELECT oi.product_id, SUM(oi.quantity) AS units_sold
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE COALESCE(o.order_status, '') <> 'cancelled'
                    GROUP BY oi.product_id
                 )
                 SELECT p.id, p.name, p.image_url, p.price, p.discount_price,
                        p.stock_quantity, p.status,
                        COALESCE(c.name, 'Uncategorized') AS category_name,
                        COALESCE(ps.units_sold, 0) AS period_units_sold,
                        COALESCE(ps.sales_value, 0) AS period_sales_value,
                        COALESCE(ls.units_sold, 0) AS lifetime_units_sold,
                        COALESCE((
                            SELECT json_object_agg(s.size, s.stock_quantity)
                            FROM product_size_stock s
                            WHERE s.product_id = p.id
                        ), '{}'::json) AS size_stock,
                        EXISTS(
                            SELECT 1 FROM product_size_stock s
                            WHERE s.product_id = p.id
                        ) AS has_size_stock
                 FROM products p
                 LEFT JOIN categories c ON c.id = p.category_id
                 LEFT JOIN period_sales ps ON ps.product_id = p.id
                 LEFT JOIN lifetime_sales ls ON ls.product_id = p.id
                 ORDER BY p.name ASC`,
                params
            ),

            db.query(
                "SELECT COUNT(*) AS total FROM users WHERE role = 'customer'"
            )
        ]);

        const revenue = Number(sales.rows[0].revenue);
        const totalOrders = Number(sales.rows[0].total_orders);

        res.json({
            success: true,
            period: { from, to },
            metrics: {
                revenue,
                orders: totalOrders,
                productsSold: Number(
                    trend.rows.reduce((sum, row) => sum + Number(row.units_sold), 0)
                ),
                customers: Number(customers.rows[0].total),
                averageOrderValue: totalOrders ? revenue / totalOrders : 0,
                lowStock: Number(inventory.rows[0].low_stock)
            },
            trend: trend.rows.map(row => ({
                day: row.day,
                revenue: Number(row.revenue),
                unitsSold: Number(row.units_sold)
            })),
            topProducts: topProducts.rows,
            categories: categories.rows,
            inventory: inventory.rows[0],
            slowMoving: productInsights.rows.filter(
                p => Number(p.period_units_sold) > 0 &&
                     Number(p.period_units_sold) <= 2
            ),
            neverSold: productInsights.rows.filter(
                p => Number(p.lifetime_units_sold) === 0
            ),
            noSalesInPeriod: productInsights.rows.filter(
                p => Number(p.period_units_sold) === 0 &&
                     Number(p.lifetime_units_sold) > 0
            ),
            allProducts: allProducts.rows.map(p => ({
                ...p,
                price: Number(p.price),
                discount_price: p.discount_price === null ? null : Number(p.discount_price),
                stock_quantity: Number(p.stock_quantity),
                period_units_sold: Number(p.period_units_sold),
                period_sales_value: Number(p.period_sales_value),
                lifetime_units_sold: Number(p.lifetime_units_sold)
            }))
        });
    } catch (error) {
        console.error("Admin analytics:", error.message);
        res.status(500).json({
            success: false,
            message: "Could not load dashboard analytics."
        });
    }
});

router.get("/products", async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT p.id, p.name, p.slug, p.description, p.price, p.discount_price,
                    p.stock_quantity, p.image_url, p.status, p.category_id,
                    c.name AS category_name,
                    COALESCE((
                        SELECT json_object_agg(ps.size, ps.stock_quantity)
                        FROM product_size_stock ps WHERE ps.product_id = p.id
                    ), '{}'::json) AS size_stock,
                    EXISTS(SELECT 1 FROM product_size_stock ps WHERE ps.product_id = p.id) AS has_size_stock
             FROM products p LEFT JOIN categories c ON c.id = p.category_id
             ORDER BY p.created_at DESC`
        );
        res.json({ success: true, products: rows });
    } catch (error) {
        console.error("Admin products:", error.message);
        res.status(500).json({ success: false, message: "Could not load products." });
    }
});

async function saveProduct(req, res, isUpdate) {
    const client = await db.connect();
    let uploadedPath = req.file ? req.file.path : null;

    try {
        const name = String(req.body.name || "").trim();
        const price = Number(req.body.price);
        const discountRaw = String(req.body.discount_price || "").trim();
        const discount = discountRaw === "" ? null : Number(discountRaw);
        const categoryId = req.body.category_id ? Number(req.body.category_id) : null;
        const description = String(req.body.description || "").trim();
        const imageUrl = req.file
            ? "/uploads/" + path.basename(req.file.path)
            : String(req.body.image_url || "").trim();
        const status = ["active", "draft", "hidden"].includes(req.body.status)
            ? req.body.status : "draft";
        const sizeEnabled = req.body.size_stock_enabled === "true";
        const sizes = ["S", "M", "L", "XL", "XXL"];

        if (!name || !Number.isFinite(price) || price < 0 ||
            (discount !== null && (!Number.isFinite(discount) || discount < 0 || discount > price)) ||
            (categoryId !== null && !Number.isInteger(categoryId))) {
            return res.status(400).json({
                success: false,
                message: "Check the product name, category and prices. Discount cannot exceed regular price."
            });
        }

        let totalStock = Number(req.body.stock_quantity || 0);
        if (!sizeEnabled && (!Number.isInteger(totalStock) || totalStock < 0)) {
            return res.status(400).json({ success: false, message: "Invalid stock quantity." });
        }

        const sizeValues = {};
        if (sizeEnabled) {
            totalStock = 0;
            for (const size of sizes) {
                const value = Number(req.body["size_" + size] || 0);
                if (!Number.isInteger(value) || value < 0) {
                    return res.status(400).json({ success: false, message: "Size stock must be a whole number or zero." });
                }
                sizeValues[size] = value;
                totalStock += value;
            }
        }

        await client.query("BEGIN");

        let productId;
        if (isUpdate) {
            productId = Number(req.params.id);
            if (!Number.isInteger(productId)) throw new Error("Invalid product ID.");

            const result = await client.query(
                `UPDATE products
                 SET category_id=$1, name=$2, description=$3, price=$4,
                     discount_price=$5, stock_quantity=$6, image_url=$7, status=$8
                 WHERE id=$9 RETURNING id`,
                [categoryId, name, description || null, price, discount,
                 totalStock, imageUrl || null, status, productId]
            );
            if (!result.rowCount) {
                await client.query("ROLLBACK");
                return res.status(404).json({ success: false, message: "Product not found." });
            }
        } else {
            const slug = name.toLowerCase().normalize("NFKD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + Date.now();

            const result = await client.query(
                `INSERT INTO products
                 (category_id, name, slug, description, price, discount_price,
                  stock_quantity, image_url, status)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
                [categoryId, name, slug, description || null, price, discount,
                 totalStock, imageUrl || null, status]
            );
            productId = result.rows[0].id;
        }

        if (sizeEnabled) {
            for (const size of sizes) {
                await client.query(
                    `INSERT INTO product_size_stock (product_id, size, stock_quantity)
                     VALUES ($1,$2,$3)
                     ON CONFLICT (product_id, size)
                     DO UPDATE SET stock_quantity=EXCLUDED.stock_quantity`,
                    [productId, size, sizeValues[size]]
                );
            }
        }

        await client.query("COMMIT");
        res.status(isUpdate ? 200 : 201).json({
            success: true,
            id: productId,
            message: isUpdate ? "Product updated." : "Product added."
        });
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (uploadedPath) fs.unlink(uploadedPath, () => {});
        console.error("Save product:", error.message);
        res.status(500).json({ success: false, message: error.message || "Could not save product." });
    } finally {
        client.release();
    }
}

router.post("/products", upload.single("image"), (req, res) => saveProduct(req, res, false));
router.put("/products/:id", upload.single("image"), (req, res) => saveProduct(req, res, true));

router.delete("/products/:id", async (req, res) => {
    try {
        const result = await db.query("DELETE FROM products WHERE id = $1", [Number(req.params.id)]);
        if (!result.rowCount) return res.status(404).json({ success: false, message: "Product not found." });
        res.json({ success: true, message: "Product deleted." });
    } catch (error) {
        console.error("Delete product:", error.message);
        res.status(409).json({ success: false, message: "This product may be linked to an order and cannot be deleted." });
    }
});

router.get("/categories", async (req, res) => {
    try {
        const { rows } = await db.query("SELECT id, name, slug FROM categories ORDER BY name");
        res.json({ success: true, categories: rows });
    } catch (error) {
        console.error("Admin categories:", error.message);
        res.status(500).json({ success: false, message: "Could not load categories." });
    }
});

router.post("/categories", async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Enter a category name." });
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const { rows } = await db.query(
            "INSERT INTO categories (name, slug) VALUES ($1, $2) RETURNING id",
            [name, slug]
        );
        res.status(201).json({ success: true, id: rows[0].id, message: "Category added." });
    } catch (error) {
        console.error("Add category:", error.message);
        res.status(409).json({ success: false, message: "Category already exists or could not be added." });
    }
});

router.get("/orders", async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT o.id, o.user_id, o.total_amount, o.delivery_address, o.payment_method,
                    o.payment_status, o.order_status, o.created_at, u.full_name, u.email
             FROM orders o JOIN users u ON u.id = o.user_id
             ORDER BY o.created_at DESC`
        );
        res.json({ success: true, orders: rows });
    } catch (error) {
        console.error("Admin orders:", error.message);
        res.status(500).json({ success: false, message: "Could not load orders." });
    }
});

router.patch("/orders/:id/status", async (req, res) => {
    try {
        const allowed = ["placed", "processing", "shipped", "delivered", "cancelled"];
        const status = String(req.body.status || "");
        if (!allowed.includes(status)) return res.status(400).json({ success: false, message: "Invalid order status." });
        const result = await db.query(
            "UPDATE orders SET order_status = $1 WHERE id = $2",
            [status, Number(req.params.id)]
        );
        if (!result.rowCount) return res.status(404).json({ success: false, message: "Order not found." });
        res.json({ success: true, message: "Order status updated." });
    } catch (error) {
        console.error("Update order status:", error.message);
        res.status(500).json({ success: false, message: "Could not update order." });
    }
});

router.patch("/orders/:id/payment", async (req, res) => {
    try {
        const orderId = Number(req.params.id);
        if (!Number.isInteger(orderId) || orderId < 1) {
            return res.status(400).json({ success: false, message: "Invalid order ID." });
        }

        const result = await db.query(
            "UPDATE orders SET payment_status = 'paid' WHERE id = $1 AND payment_status = 'pending' RETURNING id",
            [orderId]
        );

        if (!result.rowCount) {
            return res.status(404).json({ success: false, message: "Pending order not found or already confirmed." });
        }

        res.json({ success: true, message: "Payment confirmed." });
    } catch (error) {
        console.error("Confirm payment:", error.message);
        res.status(500).json({ success: false, message: "Could not confirm payment." });
    }
});

async function ensureCustomerTables() {
    await db.query(`
        CREATE TABLE IF NOT EXISTS customer_account_restrictions (
            id BIGSERIAL PRIMARY KEY,
            user_id INTEGER NOT NULL UNIQUE,
            normalized_email TEXT NOT NULL UNIQUE,
            normalized_phone TEXT,
            banned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);
    await db.query(`
        CREATE INDEX IF NOT EXISTS customer_restrictions_phone_idx
        ON customer_account_restrictions(normalized_phone)
    `);
    await db.query(`
        CREATE TABLE IF NOT EXISTS customer_deleted_accounts (
            user_id INTEGER PRIMARY KEY,
            full_name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT,
            archived_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);
}
router.get("/customers", async (req, res) => {
    try {
        await ensureCustomerTables();
        const { rows } = await db.query(
            `SELECT u.id, u.full_name, u.email, u.phone, u.created_at,
                    COUNT(o.id) AS order_count,
                    COALESCE(SUM(o.total_amount), 0) AS total_spent,
                    (r.user_id IS NOT NULL) AS is_banned
             FROM users u
             LEFT JOIN orders o ON o.user_id = u.id
             LEFT JOIN customer_account_restrictions r ON r.user_id = u.id
             WHERE u.role = 'customer'
               AND u.email NOT LIKE 'deleted+%@deleted.invalid'
             GROUP BY u.id, r.user_id ORDER BY u.created_at DESC`
        )
        res.json({ success: true, customers: rows });
    } catch (error) {
        console.error("Admin customers:", error.message);
        res.status(500).json({ success: false, message: "Could not load customers." });
    }
});


router.patch("/customers/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const fullName = String(req.body.full_name || "").trim();
        const email = String(req.body.email || "").trim().toLowerCase();
        const phone = String(req.body.phone || "").trim() || null;

        if (!Number.isInteger(id) || id < 1 || fullName.length < 2 ||
            fullName.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, message: "Enter valid customer details." });
        }

        await ensureCustomerTables();
        const result = await db.query(
            `UPDATE users SET full_name=$1, email=$2, phone=$3
             WHERE id=$4 AND role='customer'
             RETURNING id, full_name, email, phone, created_at`,
            [fullName, email, phone, id]
        );

        if (!result.rowCount) return res.status(404).json({ success: false, message: "Customer not found." });

        await db.query(
            `UPDATE customer_account_restrictions
             SET normalized_email=LOWER(TRIM($1)),
                 normalized_phone=NULLIF(REGEXP_REPLACE(COALESCE($2,''), '[^0-9]', '', 'g'), '')
             WHERE user_id=$3`,
            [email, phone, id]
        );

        res.json({ success: true, customer: result.rows[0] });
    } catch (error) {
        if (error.code === "23505") return res.status(409).json({ success: false, message: "That email is already in use or restricted." });
        console.error("Edit customer:", error.message);
        res.status(500).json({ success: false, message: "Could not update customer." });
    }
});

router.patch("/customers/:id/ban", async (req, res) => {
    try {
        const id = Number(req.params.id);
        await ensureCustomerTables();

        const result = await db.query(
            `SELECT id, email, phone FROM users
             WHERE id=$1 AND role='customer' AND email NOT LIKE 'deleted+%@deleted.invalid'`,
            [id]
        );
        if (!result.rowCount) return res.status(404).json({ success: false, message: "Customer not found." });

        const customer = result.rows[0];
        await db.query(
            `INSERT INTO customer_account_restrictions
                (user_id, normalized_email, normalized_phone)
             VALUES ($1, LOWER(TRIM($2)),
                NULLIF(REGEXP_REPLACE(COALESCE($3,''), '[^0-9]', '', 'g'), ''))
             ON CONFLICT (user_id) DO UPDATE SET
                normalized_email=EXCLUDED.normalized_email,
                normalized_phone=EXCLUDED.normalized_phone,
                banned_at=CURRENT_TIMESTAMP`,
            [id, customer.email, customer.phone]
        );

        res.json({ success: true, message: "Customer banned." });
    } catch (error) {
        if (error.code === "23505") return res.status(409).json({ success: false, message: "This email is already restricted." });
        console.error("Ban customer:", error.message);
        res.status(500).json({ success: false, message: "Could not ban customer." });
    }
});

router.patch("/customers/:id/unban", async (req, res) => {
    try {
        const id = Number(req.params.id);
        await ensureCustomerTables();
        const result = await db.query(
            "DELETE FROM customer_account_restrictions WHERE user_id=$1",
            [id]
        );
        if (!result.rowCount) return res.status(404).json({ success: false, message: "Ban record not found." });
        res.json({ success: true, message: "Customer unbanned." });
    } catch (error) {
        console.error("Unban customer:", error.message);
        res.status(500).json({ success: false, message: "Could not unban customer." });
    }
});

router.delete("/customers/:id", async (req, res) => {
    const client = await db.connect();
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ success: false, message: "Invalid customer ID." });
        }

        await ensureCustomerTables();
        await client.query("BEGIN");

        const found = await client.query(
            `SELECT id, full_name, email, phone FROM users
             WHERE id=$1 AND role='customer' AND email NOT LIKE 'deleted+%@deleted.invalid'
             FOR UPDATE`,
            [id]
        );

        if (!found.rowCount) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Customer not found." });
        }

        const customer = found.rows[0];

        await client.query(
            `INSERT INTO customer_deleted_accounts (user_id, full_name, email, phone)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (user_id) DO UPDATE SET
                full_name=EXCLUDED.full_name, email=EXCLUDED.email,
                phone=EXCLUDED.phone, archived_at=CURRENT_TIMESTAMP`,
            [id, customer.full_name, customer.email, customer.phone]
        );

        await client.query(
            `UPDATE users SET full_name='Deleted Customer',
                email=$1, phone=NULL
             WHERE id=$2`,
            [`deleted+${id}@deleted.invalid`, id]
        );

        await client.query("COMMIT");
        res.json({ success: true, message: "Customer deleted. Order history preserved." });
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("Delete customer:", error.message);
        res.status(500).json({ success: false, message: "Delete failed: " + error.message });
    } finally {
        client.release();
    }
});
module.exports = router;


