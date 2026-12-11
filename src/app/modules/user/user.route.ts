import express from "express";
import { userController } from "./user.controller";
import { validateRegistrationRequest } from "./user.validation";
import { ProfileRoutes } from "./profile.route";
import { registrationIpLimit } from "../../../utils/rateLimit";

const router = express.Router();
router.use("/me", ProfileRoutes);

router.post(
  "/",
  registrationIpLimit,
  validateRegistrationRequest,
  userController.createUser,
);

export const UserRoutes = router;
