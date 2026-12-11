import type { NextFunction, Request, Response } from "express";
import { config } from "../../config";

/**
 * Baseline security headers for every API response (JSON and /uploads).
 * The API is never meant to be framed or sniffed. HSTS is skipped in local
 * development, where the API runs on plain http://localhost.
 * /uploads adds its own Content-Security-Policy in app.ts.
 */
export function securityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (config.node_env !== "development")
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  next();
}
