/*
  Creates an admin user WITHOUT any demo/seed data. Use this for production —
  `npm run hrm:seed` creates demo employees and well-known demo passwords and
  must not be run on a deployed database.

  Usage:
    npm run hrm:admin
    npm run hrm:admin -- --email admin@company.com --name "HR Admin" --password 'SuppliedPrivately'

  With no flags you are prompted interactively. The password is hashed with
  bcrypt and never printed. Safe to re-run: refuses to create a duplicate email.
*/
import "../../env.js";
import bcrypt from "bcrypt";
import inquirer from "inquirer";
import { sequelize, User } from "./index.js";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

try {
  await sequelize.authenticate();

  let { name, email, password } = {
    name: arg("name"),
    email: arg("email"),
    password: arg("password"),
  };
  if (!name || !email || !password) {
    const answers = await inquirer.prompt([
      { type: "input", name: "name", message: "Full name:", when: () => !name },
      {
        type: "input",
        name: "email",
        message: "Email:",
        when: () => !email,
        validate: (v) => /\S+@\S+\.\S+/.test(v) || "Enter a valid email",
      },
      {
        type: "password",
        name: "password",
        message: "Password (min 8 chars):",
        mask: "*",
        when: () => !password,
        validate: (v) => (v || "").length >= 8 || "At least 8 characters",
      },
    ]);
    name = name || answers.name;
    email = email || answers.email;
    password = password || answers.password;
  }
  if (!name?.trim() || !email?.trim() || !password)
    throw new Error("Name, email and password are all required.");
  if (password.length < 8)
    throw new Error("Password must be at least 8 characters.");

  const existing = await User.findOne({ where: { email: email.trim() } });
  if (existing) {
    console.log(`ℹ️  ${email} already exists (role: ${existing.role}).`);
    if (existing.role !== "admin") {
      const { promote } = await inquirer.prompt([
        {
          type: "confirm",
          name: "promote",
          message: "Promote this user to admin?",
          default: false,
        },
      ]);
      if (promote) {
        await existing.update({ role: "admin" });
        console.log(`✅ ${email} is now admin.`);
      }
    }
  } else {
    await User.create({
      name: name.trim(),
      email: email.trim(),
      password: await bcrypt.hash(password, 10),
      role: "admin",
    });
    console.log(`✅ Admin created: ${email}`);
    console.log("   Sign in at /login. Link an employee record afterwards if needed.");
  }
} catch (err) {
  console.error("❌ create-admin failed:", err.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
