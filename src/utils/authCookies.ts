import type { CookieOptions } from "express";
import { config } from "../config";

// Secure everywhere except local development, so a missing or mistyped
// NODE_ENV on the server never sends the refresh cookie over plain HTTP.
// (Browsers accept Secure cookies from http://localhost too.)
export const authCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: config.node_env !== "development",
  sameSite: "lax",
  path: "/",
};
