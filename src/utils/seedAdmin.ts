import { Role } from "../../generated/prisma/enums";
import { config } from "../config";
import { prisma } from "../lib/prisma";
import bcrypt from "bcrypt";
import {
  normalizeEmail,
  validateEmail,
  validatePassword,
} from "./userValidation";

// The first admin's password must be stronger than a student's.
export const ADMIN_PASSWORD_MIN_LENGTH = 12;

/**
 * Creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD when no account
 * with that email exists yet. Without both values (or with a weak password)
 * nothing is created. An existing account is never changed, so rotating
 * ADMIN_PASSWORD later does not reset the admin's password.
 */
export const seedAdmin = async () => {
  try {
    const adminEmail = normalizeEmail(config.admin.email);
    const adminPassword = config.admin.password ?? "";

    if (!adminEmail || !adminPassword) {
      console.warn(
        "ADMIN_EMAIL or ADMIN_PASSWORD not set. Skipping admin seeding.",
      );
      return;
    }
    if (
      validateEmail(adminEmail) !== true ||
      validatePassword(adminPassword) !== true ||
      [...adminPassword].length < ADMIN_PASSWORD_MIN_LENGTH
    ) {
      console.warn(
        `ADMIN_EMAIL must be a valid email and ADMIN_PASSWORD at least ${ADMIN_PASSWORD_MIN_LENGTH} characters. Skipping admin seeding.`,
      );
      return;
    }

    const existingAdmin = await prisma.user.findUnique({
      where: { email: adminEmail },
      select: { id: true },
    });
    if (existingAdmin) return;

    const hashedPassword = await bcrypt.hash(
      adminPassword,
      Number(config.salt_rounds),
    );
    await prisma.user.create({
      data: {
        email: adminEmail,
        password: hashedPassword,
        role: Role.admin,
        admin: { create: { fullName: config.admin.name || "Admin" } },
      },
    });
    console.log("admin created successfully");
  } catch (error) {
    console.error("Error seeding admin user:", error);
  }
};
