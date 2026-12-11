import AppError from "../../errors/appErrors";

// Only these fields of a school or club member may come from a request;
// anything else (id, schoolId on nested members, timestamps…) is dropped.
const SCHOOL_FIELDS = [
  "locationKey",
  "nameBn",
  "nameEn",
  "videoLink",
  "addressBn",
  "addressEn",
  "descBn",
  "descEn",
] as const;
const MEMBER_FIELDS = ["nameBn", "nameEn", "classBn", "classEn", "image"] as const;
const MAX_TEXT = 5000;

function pickStrings<K extends string>(
  input: unknown,
  fields: readonly K[],
): Partial<Record<K, string>> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new AppError(400, "Send the school details as an object");
  const body = input as Record<string, unknown>;
  const picked: Partial<Record<K, string>> = {};
  for (const field of fields) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || value.length > MAX_TEXT)
      throw new AppError(400, `${field} must be text`);
    picked[field] = value;
  }
  return picked;
}

// A member photo is an uploaded file or an http(s) avatar URL.
function checkImage(member: Partial<Record<string, string>>) {
  const image = member.image;
  if (image === undefined || image === "") return member;
  if (image.startsWith("/uploads/")) return member;
  try {
    const url = new URL(image);
    if (url.protocol === "https:" || url.protocol === "http:") return member;
  } catch {
    // fall through
  }
  throw new AppError(400, "Member image must be an uploaded file or a web URL");
}

export const parseMember = (input: unknown) =>
  checkImage(pickStrings(input, MEMBER_FIELDS));

/** School fields plus, if sent, its members (an array). */
export function parseSchool(input: unknown) {
  const school = pickStrings(input, SCHOOL_FIELDS);
  const members = (input as { members?: unknown }).members;
  if (members === undefined) return { school };
  if (!Array.isArray(members))
    throw new AppError(400, "members must be a list");
  return { school, members: members.map(parseMember) };
}

/** A standalone member also names its school by numeric id. */
export function parseStandaloneMember(input: unknown, requireSchool: boolean) {
  const member = parseMember(input);
  const schoolId = (input as { schoolId?: unknown }).schoolId;
  if (schoolId === undefined && !requireSchool) return member;
  const id = Number(schoolId);
  if (!Number.isInteger(id) || id < 1)
    throw new AppError(400, "schoolId must be a school's id");
  return { ...member, schoolId: id };
}
