import type { JwtPayload, Secret } from "jsonwebtoken";
import type { StringValue } from "ms";
import { config } from "../config";
import { jwtGenerator } from "./jwt";

export type TokenUser = { email: string; role: string; tokenVersion: number };

/** Short-lived access token for `Authorization: Bearer`. */
export const issueAccessToken = (user: TokenUser) =>
  jwtGenerator({
    userInfo: user,
    createSecretKey: config.jwt.token_secret as Secret,
    expiresIn: config.jwt.token_expires_in as StringValue,
  });

/** Access token plus the refresh token that goes in the HTTP-only cookie. */
export const issueTokens = (user: TokenUser) => ({
  accessToken: issueAccessToken(user),
  refreshToken: jwtGenerator({
    userInfo: user,
    createSecretKey: config.jwt.refresh_token_secret as Secret,
    expiresIn: config.jwt.refresh_token_expires_in as StringValue,
  }),
});

/**
 * Whether a verified token still belongs to the account's current session
 * generation. Tokens issued before token versions existed carry no "tv" and
 * count as version 0, so they stay valid until they expire or the version is
 * bumped.
 */
export const isCurrentTokenVersion = (
  decoded: JwtPayload,
  user: { tokenVersion?: number | null },
) =>
  (typeof decoded.tv === "number" ? decoded.tv : 0) ===
  (user.tokenVersion ?? 0);
