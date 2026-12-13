/*
  Reconciles canonical HRM data (idempotent for employees and organizational records).
  Usage: npm run hrm:seed [-- --admin you@email.com]
    --admin <email>  promotes an existing registered user to the admin role
  If no admin exists and none is given, a demo admin is created (change the password!).
*/
import bcrypt from "bcrypt";
import {
  sequelize,
  HRM_MODELS,
  User,
  Department,
  Position,
  Employee,
  WorkSchedule,
  Attendance,
  LeaveType,
  LeaveRequest,
} from "./index.js";
import {
  todayStr,
  addDays,
  isWorkday,
  deriveStatus,
} from "./services/hrmUtils.js";
import {
  ensureBalances,
  approveLeave,
  nextEmployeeNo,
} from "./services/hrmService.js";

for (const m of HRM_MODELS) await m.sync();
const argIdx = process.argv.indexOf("--admin");
if (argIdx > -1) {
  const u = await User.findOne({ where: { email: process.argv[argIdx + 1] } });
  if (u) {
    await u.update({ role: "admin" });
    console.log(`✅ ${u.email} is now admin`);
  } else console.log("⚠️  No user with that email. Register first.");
}
if (!(await User.findOne({ where: { role: "admin" } }))) {
  await User.create({
    name: "HR Admin",
    email: "admin@rektabuild.local",
    password: await bcrypt.hash("Rekta@Build2024", 10),
    role: "admin",
  });
  console.log(
    "✅ Demo admin: admin@rektabuild.local / Rekta@Build2024  (change this!)",
  );
}
if (!(await User.findOne({ where: { role: "hr_staff" } }))) {
  await User.create({
    name: "HR Staff",
    email: "hr@rektabuild.local",
    password: await bcrypt.hash("Rekta@HR2024", 10),
    role: "hr_staff",
  });
  console.log("✅ Demo hr_staff: hr@rektabuild.local / Rekta@HR2024");
}
// Canonical leave types — upserted on every run so allocations stay in sync
// even when demo data already exists. Unpaid is unlimited: isPaid=false skips
// balance enforcement entirely.
for (const [name, days, paid] of [
  ["Vacation", 15, true],
  ["Sick", 15, true],
  ["Maternity", 105, true],
  ["Paternity", 7, true],
  ["Emergency", 5, true],
  ["Unpaid", 0, false],
]) {
  const t = await LeaveType.findOne({ where: { name } });
  if (t)
    await t.update({ defaultDays: days, isPaid: paid, isActive: true });
  else await LeaveType.create({ name, defaultDays: days, isPaid: paid });
}

// Canonical department and employee records. Existing records are retained but
// deactivated so the agreed records replace the old directory consistently.
await Department.update({ isActive: false }, { where: {} });
await Department.update({ code: null }, { where: { isActive: false } });
await Position.update({ isActive: false }, { where: {} });
await Employee.update({ isActive: false }, { where: {} });

const dep = {};
for (const [name, code] of [
  ["Administration", "ADM"],
  ["Human Resources", "HR"],
  ["Inventory", "INV"],
  ["Supply", "SUP"],
  ["Payroll", "PAY"],
  ["Accounting", "ACC"],
  ["Sales", "SAL"],
  ["Operations", "OPS"],
]) {
  const existing = await Department.findOne({ where: { name } });
  dep[code] = existing
    ? await existing.update({ code, isActive: true })
    : await Department.create({ name, code, isActive: true });
}

const pos = {};
for (const [title, code] of [
  ["General Manager", "ADM"],
  ["HR Officer", "HR"],
  ["HR Assistant", "HR"],
  ["Inventory Officer", "INV"],
  ["Warehouse Staff", "INV"],
  ["Stock Clerk", "INV"],
  ["Purchasing Officer", "SUP"],
  ["Supplier Coordinator", "SUP"],
  ["Payroll Officer", "PAY"],
  ["Payroll Assistant", "PAY"],
  ["Accountant", "ACC"],
  ["Accounting Clerk", "ACC"],
  ["Sales Representative", "SAL"],
  ["Operations Staff", "OPS"],
  ["Delivery Driver", "OPS"],
]) {
  const existing = await Position.findOne({
    where: { title, departmentId: dep[code].id },
  });
  pos[title] = existing
    ? await existing.update({ isActive: true })
    : await Position.create({ title, departmentId: dep[code].id, isActive: true });
}

const today = todayStr();
const people = [
  ["Roberto", "Santos", null, "male", "General Manager", "ADM", "regular"],
  ["Maria", "Reyes", null, "female", "HR Officer", "HR", "regular"],
  ["Angela", "Cruz", null, "female", "HR Assistant", "HR", "regular"],
  ["Pedro", "Ramos", null, "male", "Inventory Officer", "INV", "regular"],
  ["Jose", "Bautista", null, "male", "Warehouse Staff", "INV", "regular"],
  ["Mario", "Garcia", null, "male", "Stock Clerk", "INV", "regular"],
  ["Carlo", "Mendoza", null, "male", "Purchasing Officer", "SUP", "regular"],
  ["Ana", "Flores", null, "female", "Supplier Coordinator", "SUP", "regular"],
  ["Elena", "Torres", null, "female", "Payroll Officer", "PAY", "regular"],
  ["Carla", "Flores", null, "female", "Payroll Assistant", "PAY", "regular"],
  ["Ramon", "Castillo", null, "male", "Accountant", "ACC", "regular"],
  ["Mark", "Dela Cruz", null, "male", "Accounting Clerk", "ACC", "regular"],
  ["John", "Garcia", null, "male", "Sales Representative", "SAL", "regular"],
  ["Luis", "Mendoza", null, "male", "Operations Staff", "OPS", "regular"],
  ["Noel", "Aquino", null, "male", "Delivery Driver", "OPS", "regular"],
].map(
  ([firstName, lastName, middleName, sex, position, d, employmentStatus]) => ({
    firstName,
    lastName,
    middleName,
    sex,
    position,
    d,
    employmentStatus,
  }),
);

const emps = [];
for (const [i, p] of people.entries()) {
  let emp = await Employee.findOne({
    where: { firstName: p.firstName, lastName: p.lastName },
  });
  const fields = {
    middleName: p.middleName,
    sex: p.sex,
    phone: `0917${String(1000000 + i * 1111).slice(0, 7)}`,
    email: `${p.firstName}.${p.lastName}@rektabuild.local`
      .toLowerCase()
      .replace(/ /g, ""),
    address: "Cabuyao, Laguna",
    hireDate: emp?.hireDate || addDays(today, -400 + i * 20),
    employmentStatus: p.employmentStatus,
    departmentId: dep[p.d].id,
    positionId: pos[p.position].id,
    isActive: true,
  };
  emp = emp
    ? await emp.update(fields)
    : await Employee.create({
        employeeNo: await nextEmployeeNo(),
        firstName: p.firstName,
        lastName: p.lastName,
        ...fields,
      });
  emps.push(emp);
}
await Employee.update(
  { supervisorId: emps[0].id },
  { where: { id: emps.slice(1).map((e) => e.id) } },
);
// Link the demo hr_staff login to Maria's employee record so she gets self-service + HR access
const hrUser = await User.findOne({ where: { role: "hr_staff" } });
if (hrUser) await emps[1].update({ userId: hrUser.id });

// Attendance for the past 14 days (deterministic pseudo-random pattern)
for (const [i, e] of emps.entries())
  for (let n = 14; n >= 0; n--) {
    const date = addDays(today, -n);
    if (!isWorkday(date) || (n === 0 && i % 4 === 3)) continue;
    const roll = (i * 7 + n * 3) % 10;
    if (roll === 0 && n > 0) {
      await Attendance.create({ employeeId: e.id, date, status: "absent" });
      continue;
    }
    const timeIn =
      roll < 3
        ? `08:${String(12 + roll * 6).padStart(2, "0")}:00`
        : `07:${String(40 + roll * 2).padStart(2, "0")}:00`;
    await Attendance.create({
      employeeId: e.id,
      date,
      timeIn,
      timeOut: n === 0 ? null : "17:05:00",
      ...deriveStatus(timeIn),
    });
  }

await ensureBalances(Number(today.slice(0, 4)));
const vl = await LeaveType.findOne({ where: { name: "Vacation" } }),
  sl = await LeaveType.findOne({ where: { name: "Sick" } });
await LeaveRequest.create({
  employeeId: emps[2].id,
  leaveTypeId: vl.id,
  startDate: addDays(today, 7),
  endDate: addDays(today, 9),
  days: 3,
  reason: "Family trip",
});
await LeaveRequest.create({
  employeeId: emps[6].id,
  leaveTypeId: sl.id,
  startDate: addDays(today, 3),
  endDate: addDays(today, 3),
  days: 1,
  reason: "Medical check-up",
});
const done = await LeaveRequest.create({
  employeeId: emps[8].id,
  leaveTypeId: vl.id,
  startDate: addDays(today, 14),
  endDate: addDays(today, 15),
  days: 2,
  reason: "Personal matters",
});
const admin = await User.findOne({ where: { role: "admin" } });
await approveLeave(done.id, admin.id, "Approved");

console.log(
  `✅ Seeded ${emps.length} employees, attendance, leave.`,
);
await sequelize.close();
