import jwt, { JwtPayload, Secret } from "jsonwebtoken";
import type { StringValue } from "ms";

export const jwtGenerator = ({
  userInfo,
  createSecretKey,
  expiresIn,
}: {
  // tokenVersion goes into the token as "tv" (see utils/authTokens.ts).
  userInfo: { email: string; role: string; tokenVersion?: number };
  createSecretKey: Secret;
  expiresIn: StringValue;
}) => {
  const token = jwt.sign(
    { email: userInfo.email, role: userInfo.role, tv: userInfo.tokenVersion ?? 0 },
    createSecretKey,
    { algorithm: "HS256", expiresIn },
  );
  return token;
};

export const jwtVerifier = ({
  token,
  secretKey,
}: {
  token: string;
  secretKey: Secret;
}) => {
  // Only accept the algorithm we sign with.
  const decoded = jwt.verify(token, secretKey, {
    algorithms: ["HS256"],
  }) as JwtPayload;
  return decoded;
};
