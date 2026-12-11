import { prisma } from "../../../lib/prisma";
import { parseSchool, parseStandaloneMember } from "./school.validation";

const createSchool = async (payload: unknown) => {
  const { school, members } = parseSchool(payload);
  return await prisma.school.create({
    // Required fields are enforced by Prisma (400 Validation Error).
    data: {
      ...(school as Required<typeof school>),
      ...(members && { members: { create: members as any } }),
    },
    include: { members: true },
  });
};

const getSchoolsByLocation = async (locationKey: string) => {
  return await prisma.school.findMany({
    where: { locationKey },
    include: { members: true },
  });
};

const getSchoolById = async (id: number) => {
  return await prisma.school.findUnique({
    where: { id },
    include: { members: true },
  });
};

const updateSchool = async (id: number, payload: unknown) => {
  const { school, members } = parseSchool(payload);

  if (members) {
    await prisma.clubMember.deleteMany({ where: { schoolId: id } });
  }

  return await prisma.school.update({
    where: { id },
    data: {
      ...school,
      ...(members && { members: { create: members as any } }),
    },
    include: { members: true },
  });
};

const deleteSchool = async (id: number) => {
  return await prisma.school.delete({
    where: { id },
  });
};

const createMember = async (payload: unknown) => {
  return await prisma.clubMember.create({
    data: parseStandaloneMember(payload, true) as any,
  });
};

const updateMember = async (id: number, payload: unknown) => {
  return await prisma.clubMember.update({
    where: { id },
    data: parseStandaloneMember(payload, false),
  });
};

const deleteMember = async (id: number) => {
  return await prisma.clubMember.delete({
    where: { id },
  });
};

export const SchoolService = {
  createSchool,
  getSchoolsByLocation,
  getSchoolById,
  updateSchool,
  deleteSchool,
  createMember,
  updateMember,
  deleteMember,
};
