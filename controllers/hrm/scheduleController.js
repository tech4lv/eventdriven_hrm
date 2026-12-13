import { Op } from "sequelize";
import { Department, Employee } from "../../models/hrm/index.js";
import { HrmError, todayStr } from "../../models/hrm/services/hrmUtils.js";
import { getScheduleMap, saveWorkSchedule } from "../../models/hrm/services/hrmService.js";
import { safe, back, plain } from "./_shared.js";

const PAGE = 10;

export const schedules = safe(async (req, res) => {
  const { q = "", departmentId = "" } = req.query;
  const page = Math.max(1, parseInt(req.query.page || "1", 10));
  const where = { isActive: true };
  if (departmentId) where.departmentId = departmentId;
  if (q.trim())
    where[Op.or] = ["firstName", "lastName", "employeeNo"].map((f) => ({
      [f]: { [Op.like]: `%${q.trim()}%` },
    }));
  const { rows: empRows, count } = await Employee.findAndCountAll({
    where,
    include: [{ model: Department, as: "department" }],
    distinct: true,
    order: [["lastName", "ASC"]],
    limit: PAGE,
    offset: (page - 1) * PAGE,
  });
  const emps = empRows;
  const map = await getScheduleMap(todayStr(), emps.map((e) => e.id));
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const rows = plain(emps).map((e) => {
    const s = map.get(e.id);
    return {
      employee: e,
      custom: !!s,
      workDays: s?.workDays || "1,2,3,4,5,6",
      shiftStart: s?.shiftStart || "08:00:00",
      shiftEnd: s?.shiftEnd || "17:00:00",
      effectiveFrom: s?.effectiveFrom || null,
      daysLabel: (s?.workDays || "1,2,3,4,5,6")
        .split(",")
        .map((d) => names[d])
        .join(" · "),
    };
  });
  const pages = Math.max(1, Math.ceil(count / PAGE));
  const qs = new URLSearchParams({ q, departmentId }).toString();
  res.render("hrm/schedules/index", {
    title: "Work Schedules",
    active: "schedules",
    rows,
    q,
    departmentId,
    count,
    page,
    pages,
    qs,
    prev: page > 1 ? page - 1 : null,
    next: page < pages ? page + 1 : null,
    today: todayStr(),
    departments: plain(await Department.findAll({ order: [["name", "ASC"]] })),
  });
});

export const saveSchedule = safe(async (req, res) => {
  const b = req.body;
  const emp = await Employee.findByPk(b.employeeId);
  if (!emp) throw new HrmError("Employee not found.");
  await saveWorkSchedule({
    employeeId: emp.id,
    workDays: b.workDays,
    shiftStart: b.shiftStart,
    shiftEnd: b.shiftEnd,
    effectiveFrom: b.effectiveFrom,
  });
  req.flash("success_msg", `Schedule saved for ${emp.fullName}.`);
  res.redirect(back(req, "/hrm/schedules"));
});
