import type { NextFunction, Request, Response } from "express";
import AppError from "../app/errors/appErrors";

// In-memory, fixed-window rate limits for the auth endpoints (brute force and
// bot sign-ups). Keys (IPs, emails) live only in this process's memory and are
// forgotten after the window or on restart. With several API processes each
// keeps its own counts, so the effective limit is per process.

export const TOO_MANY_ATTEMPTS_MESSAGE =
  "অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।";

type Bucket = { count: number; resetAt: number };
type KeyOf = (req: Request) => string | null | undefined;

const isLoopback = (ip: string) =>
  ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";

/**
 * The visitor's IP, or null when it isn't known. Behind nginx `req.ip` comes
 * from X-Forwarded-For (`trust proxy` is loopback); without that header every
 * request looks like loopback, and one shared bucket would lock out everyone,
 * so loopback is not limited by IP.
 */
export const clientIp: KeyOf = (req) =>
  req.ip && !isLoopback(req.ip) ? req.ip : null;

/**
 * Middleware allowing `limit` requests per `windowMs` for each key. A request
 * whose key is null/empty is not counted. Over the limit it answers 429 with a
 * Retry-After header through the global error handler.
 */
export function rateLimit({
  limit,
  windowMs,
  key,
  message = TOO_MANY_ATTEMPTS_MESSAGE,
}: {
  limit: number;
  windowMs: number;
  key: KeyOf;
  message?: string;
}) {
  const buckets = new Map<string, Bucket>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, bucket] of buckets)
      if (bucket.resetAt <= now) buckets.delete(k);
  }, windowMs).unref();

  const middleware = (req: Request, res: Response, next: NextFunction) => {
    const k = key(req);
    if (!k) return next();
    const now = Date.now();
    const bucket = buckets.get(k);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(k, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= limit) {
      res.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))),
      );
      return next(new AppError(429, message));
    }
    bucket.count++;
    next();
  };
  /** Forgets every count (for tests). */
  middleware.reset = () => buckets.clear();
  return middleware;
}

const MINUTE = 60 * 1000;

// Many students share one school or mobile-network IP, so the per-IP limits
// are generous; the per-account limits are what stop password guessing.

/** POST /auth/login per IP. */
export const loginIpLimit = rateLimit({
  limit: 60,
  windowMs: 15 * MINUTE,
  key: clientIp,
});

/** POST /auth/login per account. Runs after validation, so the email is normalized. */
export const loginEmailLimit = rateLimit({
  limit: 10,
  windowMs: 15 * MINUTE,
  key: (req) =>
    typeof req.body?.email === "string" ? `email:${req.body.email}` : null,
});

/** POST /user (registration) per IP. */
export const registrationIpLimit = rateLimit({
  limit: 30,
  windowMs: 60 * MINUTE,
  key: clientIp,
});

/** PATCH /auth/change-password per signed-in account. Runs after auth(). */
export const changePasswordLimit = rateLimit({
  limit: 10,
  windowMs: 15 * MINUTE,
  key: (req) => {
    const email = (req as Request & { user?: { email?: unknown } }).user?.email;
    return typeof email === "string" ? `account:${email}` : null;
  },
});
