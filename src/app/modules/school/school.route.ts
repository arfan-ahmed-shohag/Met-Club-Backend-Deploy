import express from "express";
import auth from "../../middlewares/auth";
import { Role } from "../../../../generated/prisma/enums";
import { SchoolController } from "./school.controller";
import { createImageUpload } from "../../../utils/imageUpload";

const router = express.Router();

// Images only, random names, 5 MB each, stored in uploads/schools.
const uploadMessages = {
  folder: "schools",
  typeMessage: "Only PNG, JPEG, WEBP and GIF images are supported",
  sizeMessage: "Member photos must be 5 MB or smaller",
};
// Member photos sent with a whole school form, matched by member.imageIndex.
export const MAX_SCHOOL_MEMBER_IMAGES = 50;
const handleSchoolImages = createImageUpload({
  ...uploadMessages,
  field: "images",
  maxFiles: MAX_SCHOOL_MEMBER_IMAGES,
  limitMessage: `Upload at most ${MAX_SCHOOL_MEMBER_IMAGES} member photos at a time`,
});
// A single member's photo.
const handleMemberImage = createImageUpload({
  ...uploadMessages,
  field: "image",
  limitMessage: "Upload one image at a time",
});

router.get("/", SchoolController.getSchoolsByLocation);
router.get("/:id", SchoolController.getSchoolById);

router.post(
  "/",
  auth(Role.admin),
  handleSchoolImages,
  SchoolController.createSchool,
);
router.patch(
  "/:id",
  auth(Role.admin),
  handleSchoolImages,
  SchoolController.updateSchool,
);
router.delete("/:id", auth(Role.admin), SchoolController.deleteSchool);

router.post(
  "/members",
  auth(Role.admin),
  handleMemberImage,
  SchoolController.createMember,
);
router.patch(
  "/members/:id",
  auth(Role.admin),
  handleMemberImage,
  SchoolController.updateMember,
);
router.delete("/members/:id", auth(Role.admin), SchoolController.deleteMember);

export const SchoolRoutes = router;
