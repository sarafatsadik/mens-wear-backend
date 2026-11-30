let jose;
let jwks;

module.exports = async function verifyNeonToken(req, res, next) {
    const authorization = req.get("authorization") || "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) {
        return res.status(401).json({ success: false, message: "A Neon Auth bearer token is required." });
    }

    try {
        jose = jose || await import("jose");
        jwks = jwks || jose.createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL));
        const issuer = new URL(process.env.NEON_AUTH_BASE_URL).origin;
        const { payload } = await jose.jwtVerify(match[1], jwks, { issuer, audience: issuer });
        if (typeof payload.sub !== "string" || !payload.sub) {
            return res.status(401).json({ success: false, message: "The Neon Auth token has no user identity." });
        }
        req.authUserId = payload.sub;
        next();
    } catch (error) {
        console.error("Neon Auth token verification failed:", error.message);
        res.status(401).json({ success: false, message: "Neon Auth token is invalid or expired." });
    }
};
