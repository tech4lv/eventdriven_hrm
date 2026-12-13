/*
  Provisions login accounts for active employees and links them via userId.

  Role mapping (position based, NOT department based):
    - position title containing "HR" (HR Officer, HR Assistant, ...)
                                    -> hr_staff
    - everyone else                 -> employee
  There is no employee-linked admin: the admin role stays on the standalone
  admin account. Employees from Payroll, Inventory, Supply, Accounting,
  Administration (non-HR), Sales, Operations, etc. always get the
  self-service "employee" role — department or title alone never grants
  administrative access.

  Passwords: accounts get a temporary credential in a fixed demo
  pattern — Firstname@Lastname2024 (e.g. Maria@Santos2024).
  Pass --reset to also reset the password of already-provisioned accounts
  back to the pattern. The credentials list is written to a
  restricted file (logs/hrm-temp-credentials-<timestamp>.txt, chmod 600)
  and never printed to the console. The standalone admin account is never
  touched. Employees should change their password after first login.

  Idempotent: safe to re-run. Existing roles are updated to the mapped role
  (except users already linked to a DIFFERENT employee, which are skipped
  with a warning). Unrelated accounts (e.g. an unlinked admin) are untouched.

  Usage: npm run hrm:accounts [-- --dry-run] [-- --reset]
*/
import bcrypt from "bcrypt";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  sequelize,
  HRM_MODELS,
  User,
  Department,
  Position,
  Employee,
} from "./index.js";

const DRY_RUN = process.argv.includes("--dry-run");
const RESET = process.argv.includes("--reset");
const here = path.dirname(fileURLToPath(import.meta.url));
const DOMAIN = "rektabuild.local";

const roleFor = (emp) =>
  /\bHR\b|Human Resource/i.test(emp.position?.title || "")
    ? "hr_staff"
    : "employee";

const emailFor = (emp) =>
  emp.email ||
  `${emp.firstName}.${emp.lastName}@${DOMAIN}`.toLowerCase().replace(/\s+/g, "");

const tempPassword = (emp) =>
  `${emp.firstName}@${emp.lastName}2024`.replace(/\s+/g, "");

for (const m of HRM_MODELS) await m.sync();

const employees = await Employee.findAll({
  where: { isActive: true },
  include: [
    { model: Department, as: "department", attributes: ["id", "name", "code"] },
    { model: Position, as: "position", attributes: ["id", "title"] },
  ],
  order: [["employeeNo", "ASC"]],
});

const created = [],
  linked = [],
  roleChanged = [],
  skipped = [],
  warnings = [];
const credentials = [];
const usedEmails = new Set();

for (const emp of employees) {
  const role = roleFor(emp);
  const label = `${emp.employeeNo} ${emp.firstName} ${emp.lastName} (${emp.department?.name || "-"})`;

  // 1) Already linked to a user account -> reuse it, don't create a duplicate.
  let user = emp.userId ? await User.findByPk(emp.userId) : null;

  // 2) Otherwise match by email.
  const email = emailFor(emp).toLowerCase();
  if (!user) {
    if (usedEmails.has(email)) {
      skipped.push(`${label}: duplicate email ${email}`);
      continue;
    }
    user = await User.findOne({ where: { email } });
  }

  if (user) {
    usedEmails.add(email);
    // Guard: account already linked to a different employee record.
    const linkedEmp = await Employee.findOne({
      where: { userId: user.id },
      attributes: ["id", "employeeNo"],
    });
    if (linkedEmp && linkedEmp.id !== emp.id) {
      warnings.push(
        `${label}: user ${user.email} already linked to ${linkedEmp.employeeNo}; skipped`,
      );
      continue;
    }
    if (emp.userId !== user.id) {
      if (DRY_RUN) linked.push(`${label} -> ${user.email} (link)`);
      else {
        await emp.update({ userId: user.id });
        linked.push(`${label} -> ${user.email}`);
      }
    }
    if (user.role !== role) {
      if (DRY_RUN)
        roleChanged.push(`${user.email}: ${user.role} -> ${role}`);
      else {
        await user.update({ role });
        roleChanged.push(`${user.email}: -> ${role}`);
      }
    }
    if (RESET) {
      const pw = tempPassword(emp);
      if (DRY_RUN) roleChanged.push(`${user.email}: password -> ${pw}`);
      else {
        await user.update({ password: await bcrypt.hash(pw, 10) });
        credentials.push(`${user.email}\t${pw}`);
        roleChanged.push(`${user.email}: password reset`);
      }
    }
    continue;
  }

  // 3) No account exists -> create with a temporary credential.
  if (usedEmails.has(email)) {
    skipped.push(`${label}: duplicate email ${email}`);
    continue;
  }
  usedEmails.add(email);
  const password = tempPassword(emp);
  if (DRY_RUN) {
    created.push(`${label} -> ${email} (${role}) [temp password hidden]`);
    continue;
  }
  const newUser = await User.create({
    name: emp.fullName || `${emp.firstName} ${emp.lastName}`,
    email,
    password: await bcrypt.hash(password, 10),
    role,
  });
  await emp.update({ userId: newUser.id });
  created.push(`${label} -> ${email} (${role})`);
  credentials.push(`${email}\t${password}`);
}

// Persist temporary credentials outside the web root, owner-only.
if (!DRY_RUN && credentials.length) {
  const dir = path.join(here, "..", "..", "logs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(
    dir,
    `hrm-temp-credentials-${new Date().toISOString().slice(0, 10)}.txt`,
  );
  fs.writeFileSync(
    file,
    [
      "# Temporary HRM login credentials — distribute privately, then delete this file.",
      "# Employees must change their password after first login (/hrm/me/password).",
      "",
      ...credentials,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log(`Temporary credentials written to: ${file}`);
}

console.log(`\n${DRY_RUN ? "[DRY RUN] " : ""}Account provisioning summary`);
console.log(`  employees scanned : ${employees.length}`);
console.log(`  accounts created  : ${created.length}`);
console.log(`  accounts linked   : ${linked.length}`);
console.log(`  roles updated     : ${roleChanged.length}`);
console.log(`  skipped           : ${skipped.length + warnings.length}`);
for (const line of [...created, ...linked, ...roleChanged, ...skipped, ...warnings])
  console.log(`   - ${line}`);

await sequelize.close();
