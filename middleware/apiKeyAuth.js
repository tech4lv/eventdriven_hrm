import crypto from "crypto";
import { env } from "../env.js";
import { hrmContext, requireHR } from "./hrmAuth.js";
import { Op } from "sequelize";
import { HrmApiKey } from "../models/hrm/index.js";

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

const providedKey = (req) => {
  const header = req.get("X-API-Key");
  if (header) return header;
  const auth = req.get("Authorization") || "";
  return auth.replace(/^Bearer\s+/i, "");
};

const hashKey = (key) => crypto.createHash("sha256").update(key).digest("hex");

/*
  Machine-to-machine access for /api/hrm: accepts a shared HRM_API_KEY sent as
  `X-API-Key: <key>` or `Authorization: Bearer <key>`. Without a valid key it
  falls back to the normal browser session auth (hrmContext + requireHR), so
  HR staff can still test the endpoints from Postman while logged in.
*/
export async function apiKeyOrSession(req, res, next) {
  const sent = providedKey(req);
  const staticKeys = [
    env("HRM_API_KEY", ""),
    ...String(env("HRM_API_KEYS", "")).split(/[\n,]/).map((v) => v.trim()),
  ].filter(Boolean);
  const staticMatch = staticKeys.some(
    (expected) => sent && safeEqual(sent, expected),
  );
  if (staticMatch) {
    req.apiKeyAuth = true;
    return next();
  }

  if (sent) {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const record = await HrmApiKey.findOne({
        where: {
          keyHash: hashKey(sent),
          status: "active",
          [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gte]: today } }],
        },
      });
      if (record) {
        await record.update({ lastUsedAt: new Date() });
        req.apiKeyAuth = true;
        req.apiKey = record.get({ plain: true });
        return next();
      }
    } catch (err) {
      return next(err);
    }
  }

  hrmContext(req, res, (err) => {
    if (err) return next(err);
    requireHR(req, res, next);
  });
}
