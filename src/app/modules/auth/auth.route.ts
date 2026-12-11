import express from "express";
import { AuthController } from "./auth.controller";

import auth from "../../middlewares/auth";
import { validateLoginRequest } from "../user/user.validation";
import {
  changePasswordLimit,
  loginEmailLimit,
  loginIpLimit,
} from "../../../utils/rateLimit";

import { changePassword } from "../user/profile.route";

const router = express.Router();
router.patch(
  "/change-password",
  auth(),
  changePasswordLimit,
  changePassword,
);

router.post(
  "/login",
  loginIpLimit,
  validateLoginRequest,
  loginEmailLimit,
  AuthController.login,
);
router.get("/me", auth(), AuthController.me);
// POST only: with the SameSite=Lax refresh cookie, another site can't sign a
// visitor out with a link or an image, as it could with GET.
router.post("/logout", AuthController.logout);
router.get(
  "/refresh-token",
  AuthController.generateAccessTokenUsingRefreshToken,
);

export const AuthRoutes = router;
