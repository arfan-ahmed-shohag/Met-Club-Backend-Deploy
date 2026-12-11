import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import AppError from "../app/errors/appErrors";

const imageExtensions: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

// Whether a file's first bytes match the image type its MIME type claims.
// The MIME type comes from the client, so this is what proves it's an image.
export function hasImageSignature(head: Buffer, mimetype: string) {
  switch (mimetype) {
    case "image/png":
      return head
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/jpeg":
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(head.toString("ascii", 0, 6));
    case "image/webp":
      return (
        head.toString("ascii", 0, 4) === "RIFF" &&
        head.toString("ascii", 8, 12) === "WEBP"
      );
    default:
      return false;
  }
}

function readHead(filePath: string) {
  const head = Buffer.alloc(12);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return head;
}

const uploadsRoot = path.join(process.cwd(), "uploads");
fs.mkdirSync(uploadsRoot, { recursive: true });

type ImageUploadOptions = {
  /** Sub-folder of `uploads/` the file is stored in. */
  folder: string;
  /** Multipart field name holding the image. */
  field: string;
  /** Error message for an unsupported type, or content that isn't that image type. */
  typeMessage: string;
  /** Error message for a file over 5 MB. */
  sizeMessage: string;
  /** Error message for any other multer limit (e.g. too many files). */
  limitMessage: string;
  /**
   * Accept up to this many images in `field` (multer `.array`, `req.files`)
   * instead of one (multer `.single`, `req.file`).
   */
  maxFiles?: number;
};

/**
 * Express middleware that accepts one PNG/JPEG/WEBP/GIF image (max 5 MB) in
 * `field` (or up to `maxFiles` of them), stores it under `uploads/<folder>`
 * with a random name and maps multer errors to `AppError`s. Each file's
 * first bytes must match its claimed image type; otherwise, or when a limit
 * fails, every file the request wrote is removed.
 */
export const createImageUpload = ({
  folder,
  field,
  typeMessage,
  sizeMessage,
  limitMessage,
  maxFiles,
}: ImageUploadOptions) => {
  const directory = path.join(process.cwd(), "uploads", folder);
  fs.mkdirSync(directory, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, directory),
      filename: (_req, file, callback) =>
        callback(
          null,
          randomUUID() + (imageExtensions[file.mimetype] || ".img"),
        ),
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: maxFiles ?? 1 },
    fileFilter: (_req, file, callback) => {
      if (!imageExtensions[file.mimetype])
        return callback(new AppError(400, typeMessage));
      callback(null, true);
    },
  });
  const handler = maxFiles
    ? upload.array(field, maxFiles)
    : upload.single(field);

  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, (error) => {
      const written = Array.isArray(req.files)
        ? req.files
        : req.file
          ? [req.file]
          : [];
      const removeAll = () => {
        for (const file of written) fs.rmSync(file.path, { force: true });
      };
      if (!error) {
        try {
          if (
            written.every((file) =>
              hasImageSignature(readHead(file.path), file.mimetype),
            )
          )
            return next();
        } catch {
          // Unreadable upload: treat it as not an image.
        }
        removeAll();
        return next(new AppError(400, typeMessage));
      }
      removeAll();
      if (error instanceof AppError) return next(error);
      const code = (error as { code?: string }).code;
      if (code === "LIMIT_FILE_SIZE")
        return next(new AppError(413, sizeMessage));
      if (code?.startsWith("LIMIT"))
        return next(new AppError(400, limitMessage));
      next(error);
    });
  };
};
