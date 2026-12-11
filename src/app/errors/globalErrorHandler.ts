import { NextFunction, Request, Response } from "express";
import { Prisma } from "../../../generated/prisma/client";
import jwt from "jsonwebtoken";
import RequestValidationError from "./requestValidationError";
const { JsonWebTokenError, TokenExpiredError } = jwt;

interface IAppError extends Error {
  statusCode?: number;
}

const GENERIC_MESSAGE = "Something went wrong!";

// Turns any error into the JSON error response. Messages from our own
// AppErrors and other 4xx errors (e.g. malformed JSON) reach the client;
// database and unexpected errors get a fixed message so query details,
// stack traces and internal text never leave the server. 5xx errors are
// logged here instead.
export const globalErrorHandler = (
  error: IAppError,
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  let statusCode = 500;
  let message = GENERIC_MESSAGE;

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      statusCode = 409;
      message = "Duplicate entry found.";
    } else if (error.code === "P2025") {
      statusCode = 404;
      message = "Record not found";
    }
  } else if (error instanceof Prisma.PrismaClientValidationError) {
    // Bad input that reached a query, e.g. a non-numeric id.
    statusCode = 400;
    message = "Validation Error";
  } else if (error instanceof TokenExpiredError) {
    statusCode = 401;
    message = "Access token expired. Please log in again.";
  } else if (error instanceof JsonWebTokenError) {
    statusCode = 401;
    message = "Invalid token provided.";
  } else if (
    typeof error.statusCode === "number" &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    statusCode = error.statusCode;
    message = error.message;
  }

  if (statusCode >= 500)
    console.error(`${req.method} ${req.originalUrl} failed:`, error);

  res.status(statusCode).json({
    success: false,
    statusCode,
    message,
    errorMessage: message,
    ...(error instanceof RequestValidationError
      ? { errors: error.errors }
      : {}),
  });
};
