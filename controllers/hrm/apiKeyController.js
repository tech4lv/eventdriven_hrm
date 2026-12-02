import crypto from "crypto";
import { HrmApiKey } from "../../models/hrm/index.js";
import { safe } from "./_shared.js";

const hashKey = (key) => crypto.createHash("sha256").update(key).digest("hex");

export const index = safe(async (req, res) => {
  const keys = await HrmApiKey.findAll({ order: [["createdAt", "DESC"]] });
  res.render("hrm/api-keys/index", {
    title: "API Keys",
    active: "api_keys",
    keys: keys.map((key) => key.get({ plain: true })),
  });
});

export const create = safe(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const role = req.body.role === "writer" ? "writer" : "reader";
  const expiresAt = String(req.body.expiresAt || "").trim() || null;
  if (!name) {
    req.flash("error_msg", "Key name is required.");
    return res.redirect("/hrm/api-keys");
  }
  if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    req.flash("error_msg", "Enter a valid expiration date.");
    return res.redirect("/hrm/api-keys");
  }

  const plaintext = `rkt_${crypto.randomBytes(24).toString("hex")}`;
  await HrmApiKey.create({
    name,
    prefix: plaintext.slice(0, 12),
    keyHash: hashKey(plaintext),
    role,
    status: "active",
    expiresAt,
  });
  req.flash("api_key_created", { plaintext, name, role, expiresAt });
  req.flash("success_msg", `API key "${name}" was generated.`);
  res.redirect("/hrm/api-keys/created");
});

export const created = safe(async (req, res) => {
  const records = req.flash("api_key_created");
  if (!records.length) return res.redirect("/hrm/api-keys");
  const record = records[0];
  res.render("hrm/api-keys/created", {
    title: "API Key Created",
    active: "api_keys",
    keyName: record.name,
    keyRole: record.role,
    plaintext: record.plaintext,
  });
});

export const disable = safe(async (req, res) => {
  const key = await HrmApiKey.findByPk(req.params.id);
  if (!key) return res.status(404).render("hrm/404", { title: "Not found", active: "" });
  const nextStatus = key.status === "disabled" ? "active" : "disabled";
  await key.update({ status: nextStatus });
  req.flash("success_msg", nextStatus === "active" ? "API key re-enabled." : "API key disabled.");
  res.redirect("/hrm/api-keys");
});

export const revoke = safe(async (req, res) => {
  const key = await HrmApiKey.findByPk(req.params.id);
  if (!key) return res.status(404).render("hrm/404", { title: "Not found", active: "" });
  await key.update({ status: "revoked", revokedAt: new Date() });
  req.flash("success_msg", "API key revoked.");
  res.redirect("/hrm/api-keys");
});

export { hashKey };
