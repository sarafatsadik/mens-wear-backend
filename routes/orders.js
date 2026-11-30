const express = require("express");
const db = require("../config/db");

const router = express.Router();

router.post("/", async (req, res) => {
    const user = req.session && req.session.user;

    if (!user) {
        return res.status(401).json({ success: false, message: "Please sign in first." });
    }

    if (String(user.role).toLowerCase() !== "customer") {
        return res.status(403).json({ success: false, message: "Only customer accounts can place orders." });
    }

    const fullName = String(req.body.fullName || "").trim();
    const phone = String(req.body.phone || "").trim();
    const address = String(req.body.address || "").trim();
        const paymentMethod = String(req.body.paymentMethod || "").trim();
    const items = req.body.items;

    if (fullName.length < 2 || !phone || address.length < 5) {
        return res.status(400).json({ success: false, message: "Please provide valid delivery details." });
    }

    if (!["bKash", "Nagad", "Card", "Cash on Delivery"].includes(paymentMethod)) {
            return res.status(400).json({ success: false, message: "Please select a valid payment method." });
        }

        if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
        return res.status(400).json({ success: false, message: "Your cart is empty or invalid." });
    }

    const client = await db.connect();
    let transactionStarted = false;

    try {
        await client.query("BEGIN");
        transactionStarted = true;

        const userResult = await client.query(
            "SELECT id, role FROM users WHERE id = $1",
            [user.id]
        );

        if (!userResult.rows.length || String(userResult.rows[0].role).toLowerCase() !== "customer") {
            const error = new Error("Customer account could not be verified.");
            error.statusCode = 403;
            throw error;
        }

        await client.query(
            "UPDATE users SET full_name = $1, phone = $2 WHERE id = $3",
            [fullName, phone, user.id]
        );

        let total = 0;
        const verifiedItems = [];

        for (const item of items) {
            const productId = Number(item.productId);
            const quantity = Number(item.quantity);
            const size = item.size == null ? null : String(item.size).trim();

            if (!Number.isInteger(productId) || productId < 1 ||
                !Number.isInteger(quantity) || quantity < 1 || quantity > 99 ||
                (size && size.length > 20)) {
                const error = new Error("A cart item has invalid details.");
                error.statusCode = 400;
                throw error;
            }

            const result = await client.query(
                `SELECT id, name, price, discount_price, stock_quantity
                 FROM products WHERE id = $1 FOR UPDATE`,
                [productId]
            );

            if (!result.rows.length) {
                const error = new Error("A product in your cart is no longer available.");
                error.statusCode = 400;
                throw error;
            }

            const product = result.rows[0];
            const stock = Number(product.stock_quantity || 0);

            if (stock < quantity) {
                const error = new Error(product.name + " does not have enough stock.");
                error.statusCode = 400;
                throw error;
            }

            const discount = Number(product.discount_price);
            const unitPrice = Number.isFinite(discount) && discount > 0
                ? discount
                : Number(product.price);

            if (!Number.isFinite(unitPrice) || unitPrice < 0) {
                const error = new Error("A product price is invalid.");
                error.statusCode = 400;
                throw error;
            }

            total += unitPrice * quantity;
            verifiedItems.push({ productId, quantity, size, unitPrice });
        }

        const orderResult = await client.query(
            `INSERT INTO orders
             (user_id, total_amount, delivery_address, payment_method, payment_status, order_status)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [user.id, total.toFixed(2), address, paymentMethod, "pending", "placed"]
        );

        const orderId = orderResult.rows[0].id;

        for (const item of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, quantity, unit_price, size)
                 VALUES ($1, $2, $3, $4, $5)`,
                [orderId, item.productId, item.quantity, item.unitPrice, item.size]
            );
        }

        await client.query("COMMIT");
        transactionStarted = false;

        req.session.user.fullName = fullName;
        req.session.user.phone = phone;

        await new Promise(resolve => {
            req.session.save(error => {
                if (error) {
                    console.error("Customer session save after order failed:", error.message);
                }
                resolve();
            });
        });

        return res.status(201).json({
            success: true,
            orderId,
            totalAmount: Number(total.toFixed(2))
        });
    } catch (error) {
        if (transactionStarted) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("Customer order error:", error.message);

        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : "Could not place your order. Please try again."
        });
    } finally {
        client.release();
    }
});

module.exports = router;

