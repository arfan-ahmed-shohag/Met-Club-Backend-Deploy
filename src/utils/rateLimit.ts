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
 * from X-Forwarded-For (see `config.trust_proxy`); without that header every
 * request looks like loopback, and one shared bucket would lock out everyone,
 * so loopback is not limited by IP.
 */
export const clientIp: KeyOf = (req) =>
  req.ip && !isLoopback(req.ip) ? req.ip : null;

/** Counts wrong passwords and invalid input, never successes or 429s. */
export const failedOnly = (status: number) => status >= 400 && status !== 429;
/** Counts only requests that succeeded, e.g. accounts actually created. */
export const succeededOnly = (status: number) => status >= 200 && status < 300;

/**
 * Middleware allowing `limit` counted requests per `windowMs` for each key. A
 * request whose key is null/empty is not counted. With `counts`, a request is
 * counted once its response is sent, and only if `counts(statusCode)` is true
 * (so students sharing one school or mobile IP who sign in correctly never use
 * up the limit). Over the limit it answers 429 with a Retry-After header
 * through the global error handler.
 */
export function rateLimit({
  limit,
  windowMs,
  key,
  counts,
  message = TOO_MANY_ATTEMPTS_MESSAGE,
}: {
  limit: number;
  windowMs: number;
  key: KeyOf;
  counts?: (status: number) => boolean;
  message?: string;
}) {
  const buckets = new Map<string, Bucket>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, bucket] of buckets)
      if (bucket.resetAt <= now) buckets.delete(k);
  }, windowMs).unref();

  const add = (k: string) => {
    const now = Date.now();
    const bucket = buckets.get(k);
    if (!bucket || bucket.resetAt <= now)
      buckets.set(k, { count: 1, resetAt: now + windowMs });
    else bucket.count++;
  };

  const middleware = (req: Request, res: Response, next: NextFunction) => {
    const k = key(req);
    if (!k) return next();
    const now = Date.now();
    const bucket = buckets.get(k);
    if (bucket && bucket.resetAt > now && bucket.count >= limit) {
      res.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))),
      );
      return next(new AppError(429, message));
    }
    if (counts) res.once("finish", () => counts(res.statusCode) && add(k));
    else add(k);
    next();
  };
  /** Forgets every count (for tests). */
  middleware.reset = () => buckets.clear();
  return middleware;
}

const MINUTE = 60 * 1000;

// Many students share one school or mobile-network IP (a whole class can sit
// behind one address), so the per-IP limits count only what an attacker needs
// a lot of: failed logins and created accounts. The per-account limits are
// what stop password guessing.

/** POST /auth/login per IP: failed attempts only. */
export const loginIpLimit = rateLimit({
  limit: 100,
  windowMs: 15 * MINUTE,
  key: clientIp,
  counts: failedOnly,
});

/**
 * POST /auth/login per account: failed attempts only. Runs after validation,
 * so the email is normalized.
 */
export const loginEmailLimit = rateLimit({
  limit: 10,
  windowMs: 15 * MINUTE,
  key: (req) =>
    typeof req.body?.email === "string" ? `email:${req.body.email}` : null,
  counts: failedOnly,
});

/**
 * POST /user (registration) per IP: accounts created, so students who fix a
 * form error and resubmit don't use it up.
 */
export const registrationIpLimit = rateLimit({
  limit: 200,
  windowMs: 60 * MINUTE,
  key: clientIp,
  counts: succeededOnly,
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
