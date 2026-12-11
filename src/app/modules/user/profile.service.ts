import bcrypt from "bcrypt";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { config } from "../../../config";
import { prisma } from "../../../lib/prisma";
import {
  publicUserSelect,
  toPublicUser,
} from "../../../utils/publicUserSelect";
import AppError from "../../errors/appErrors";
import { issueTokens } from "../../../utils/authTokens";
import RequestValidationError from "../../errors/requestValidationError";
import {
  parsePasswordChange,
  parseProfileUpdate,
  validateProfileAddress,
} from "./profile.validation";

const currentUser = async (email: string) => {
  const user = await prisma.user.findUnique({
    where: { email, status: "active" },
    select: publicUserSelect,
  });
  if (!user) throw new AppError(401, "Unauthorized");
  return toPublicUser(user);
};

// Profile fields an admin may change; everything else is student-only.
const adminEditableFields = new Set(["fullName"]);

export async function updateProfile(email: string, input: unknown) {
  const update = parseProfileUpdate(input);
  const user = await currentUser(email);
  if (user.role === "admin") {
    const errors = Object.fromEntries(
      Object.keys(update)
        .filter((field) => !adminEditableFields.has(field))
        .map((field) => [field, "এই তথ্য পরিবর্তন করা যাবে না"]),
    );
    if (Object.keys(errors).length) throw new RequestValidationError(errors);
    const result = await prisma.user.update({
      where: { id: user.id, status: "active" },
      data: { admin: { update: { fullName: update.fullName } } },
      select: publicUserSelect,
    });
    return toPublicUser(result);
  }
  if (
    ["division", "district", "thana"].some((field) =>
      Object.hasOwn(update, field),
    )
  )
    validateProfileAddress({ ...user, ...update });
  const result = await prisma.user.update({
    where: { id: user.id, status: "active" },
    data: { student: { update: update } },
    select: publicUserSelect,
  });
  return toPublicUser(result);
}

function imageExtension(buffer: Buffer, mime: string) {
  if (
    mime === "image/png" &&
    buffer.length >= 24 &&
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    buffer.toString("ascii", 12, 16) === "IHDR"
  )
    return "png";
  if (
    mime === "image/jpeg" &&
    buffer.length >= 4 &&
    buffer[0] === 255 &&
    buffer[1] === 216 &&
    buffer[2] === 255 &&
    buffer[buffer.length - 2] === 255 &&
    buffer[buffer.length - 1] === 217
  )
    return "jpg";
  if (
    mime === "image/webp" &&
    buffer.length >= 16 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  )
    return "webp";
  throw new RequestValidationError({
    photo: "সঠিক JPG, PNG অথবা WebP ছবি নির্বাচন করুন",
  });
}

export async function updateProfilePhoto(
  email: string,
  file?: { buffer: Buffer; mimetype: string },
) {
  if (!file?.buffer.length || file.buffer.length > 2 * 1024 * 1024)
    throw new RequestValidationError({
      photo: "সর্বোচ্চ ২ MB এর একটি ছবি নির্বাচন করুন",
    });
  const extension = imageExtension(file.buffer, file.mimetype);
  const user = await currentUser(email);
  const directory = path.join(process.cwd(), "uploads", "profiles");
  const filename = `${randomUUID()}.${extension}`;
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, filename);
  await writeFile(filePath, file.buffer, { flag: "wx" });
  let result;
  try {
    const profileImg = `/uploads/profiles/${filename}`;
    const profile = user.role === "admin" ? "admin" : "student";
    result = toPublicUser(
      await prisma.user.update({
        where: { id: user.id, status: "active" },
        data: { [profile]: { update: { profileImg } } },
        select: publicUserSelect,
      }),
    );
  } catch (error) {
    await unlink(filePath).catch(() => {});
    throw error;
  }
  // Delete only avatar files created by this endpoint, never arbitrary URLs or paths.
  if (
    user.profileImg &&
    /^\/uploads\/profiles\/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(user.profileImg)
  ) {
    await unlink(path.join(directory, path.basename(user.profileImg))).catch(
      () => {},
    );
  }
  return result;
}

/**
 * Changes the password and bumps the account's token version, which signs out
 * every other session. Returns new tokens for the session that made the change.
 */
export async function updatePassword(email: string, input: unknown) {
  const values = parsePasswordChange(input);
  const user = await prisma.user.findUnique({
    where: { email, status: "active" },
    select: {
      id: true,
      email: true,
      role: true,
      password: true,
      tokenVersion: true,
    },
  });
  if (!user) throw new AppError(401, "Unauthorized");
  if (!(await bcrypt.compare(values.currentPassword, user.password)))
    throw new RequestValidationError({
      currentPassword: "বর্তমান পাসওয়ার্ড সঠিক নয়",
    });
  if (await bcrypt.compare(values.newPassword, user.password))
    throw new RequestValidationError({
      newPassword: "নতুন পাসওয়ার্ড বর্তমান পাসওয়ার্ড থেকে আলাদা হতে হবে",
    });
  const password = await bcrypt.hash(
    values.newPassword,
    Number(config.salt_rounds),
  );
  const tokenVersion = user.tokenVersion ?? 0;
  const result = await prisma.user.updateMany({
    where: {
      id: user.id,
      status: "active",
      password: user.password,
      tokenVersion,
    },
    data: { password, tokenVersion: tokenVersion + 1 },
  });
  if (!result.count)
    throw new RequestValidationError(
      { currentPassword: "পাসওয়ার্ড পরিবর্তিত হয়েছে। আবার চেষ্টা করুন" },
      409,
    );
  return issueTokens({
    email: user.email,
    role: user.role,
    tokenVersion: tokenVersion + 1,
  });
}
