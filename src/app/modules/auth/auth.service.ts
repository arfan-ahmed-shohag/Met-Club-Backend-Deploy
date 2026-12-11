import bcrypt from "bcrypt";
import { config } from "../../../config";
import { JwtPayload, Secret } from "jsonwebtoken";
import { prisma } from "../../../lib/prisma";
import AppError from "../../errors/appErrors";
import { Status } from "../../../../generated/prisma/enums";
import { jwtVerifier } from "../../../utils/jwt";
import {
  isCurrentTokenVersion,
  issueAccessToken,
  issueTokens,
} from "../../../utils/authTokens";

import {
  publicUserSelect,
  toPublicUser,
} from "../../../utils/publicUserSelect";

const getCurrentUser = async (email: string) => {
  const user = await prisma.user.findUnique({
    where: { email, status: Status.active },
    select: publicUserSelect,
  });
  if (!user) throw new AppError(401, "Unauthorized");
  return toPublicUser(user);
};

// One message for an unknown email and a wrong password, so the response
// doesn't reveal which emails have accounts.
export const INVALID_LOGIN_MESSAGE = "ইমেইল অথবা পাসওয়ার্ড সঠিক নয়!";

// Hash compared against when the email has no account, so both cases take
// the same bcrypt time. Made once, with the configured cost.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () =>
  (dummyHash ??= bcrypt.hash(
    "met-club-no-such-account",
    Number(config.salt_rounds),
  ));

const loginUser = async (payload: { email: string; password: string }) => {
  const isUserExist = await prisma.user.findFirst({
    where: {
      email: { equals: payload.email, mode: "insensitive" },
      status: Status.active,
    },
    select: { email: true, role: true, password: true, tokenVersion: true },
  });

  const isPasswordMarched = await bcrypt.compare(
    payload.password,
    isUserExist?.password ?? (await getDummyHash()),
  );

  if (!isUserExist || !isPasswordMarched) {
    throw new AppError(401, INVALID_LOGIN_MESSAGE);
  }

  const { accessToken, refreshToken } = issueTokens({
    email: isUserExist.email,
    role: isUserExist.role,
    tokenVersion: isUserExist.tokenVersion ?? 0,
  });

  return {
    accessToken,
    refreshToken,
    user: {
      email: isUserExist.email,
      role: isUserExist.role,
    },
  };
};

const generateAccessTokenUsingRefreshToken = async (refreshToken: string) => {
  if (!refreshToken) {
    throw new AppError(401, "Unauthorized");
  }

  let decoded;

  try {
    decoded = jwtVerifier({
      token: refreshToken,
      secretKey: config.jwt.refresh_token_secret as Secret,
    }) as JwtPayload;
  } catch (err: any) {
    if (err.name === "TokenExpiredError") {
      throw new AppError(401, "Refresh token expired");
    }
    if (err.name === "JsonWebTokenError") {
      throw new AppError(401, "Invalid refresh token");
    }
    throw new AppError(401, "Unauthorized");
  }

  if (typeof decoded.email !== "string")
    throw new AppError(401, "Invalid refresh token");

  const user = await prisma.user.findUnique({
    where: {
      email: decoded.email,
      status: Status.active,
    },
    select: { email: true, role: true, tokenVersion: true },
  });

  if (!user) {
    throw new AppError(401, "Unauthorized");
  }
  // Revoked by a password change since this cookie was issued.
  if (!isCurrentTokenVersion(decoded, user)) {
    throw new AppError(401, "Invalid refresh token");
  }

  return {
    accessToken: issueAccessToken({
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion ?? 0,
    }),
  };
};

const logout = async () => {
  return null;
};

export const AuthService = {
  loginUser,
  getCurrentUser,
  logout,
  generateAccessTokenUsingRefreshToken,
};
