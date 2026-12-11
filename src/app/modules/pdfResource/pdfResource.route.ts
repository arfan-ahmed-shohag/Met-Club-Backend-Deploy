import { randomUUID } from "node:crypto";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { Role } from "../../../../generated/prisma/enums";
import AppError from "../../errors/appErrors";
import auth from "../../middlewares/auth";
import { hasImageSignature } from "../../../utils/imageUpload";
import { PdfResourceController } from "./pdfResource.controller";

const router = express.Router();
const pdfDirectory = path.join(process.cwd(), "uploads", "pdf-resources");
const imageDirectory = path.join(pdfDirectory, "images");
fs.mkdirSync(pdfDirectory, { recursive: true });
fs.mkdirSync(imageDirectory, { recursive: true });
const imageExtensions: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, file, callback) =>
      callback(
        null,
        file.fieldname === "featuredImage" ? imageDirectory : pdfDirectory,
      ),
    filename: (_req, file, callback) =>
      callback(
        null,
        `${randomUUID()}${file.fieldname === "featuredImage" ? imageExtensions[file.mimetype] || ".img" : ".pdf"}`,
      ),
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 3 },
  fileFilter: (_req, file, callback) => {
    if (file.fieldname === "featuredImage")
      return imageExtensions[file.mimetype]
        ? callback(null, true)
        : callback(
            new AppError(400, "Use a PNG, JPEG, or WEBP featured image"),
          );
    return file.mimetype === "application/pdf"
      ? callback(null, true)
      : callback(new AppError(400, "Only PDF files are supported"));
  },
});

const handlePdfUpload = (req: Request, res: Response, next: NextFunction) =>
  upload.fields([
    { name: "pdf", maxCount: 1 },
    { name: "pdfEn", maxCount: 1 },
    { name: "featuredImage", maxCount: 1 },
  ])(req, res, (error) => {
    const uploadedFiles = req.files;
    const written =
      uploadedFiles && !Array.isArray(uploadedFiles)
        ? Object.values(uploadedFiles).flat()
        : [];
    const removeAll = () =>
      written.forEach((file) => {
        try {
          fs.rmSync(file.path);
        } catch {
          /* ignore partial upload cleanup errors */
        }
      });
    if (!error) {
      // The MIME type comes from the client; check the bytes too.
      const bad = written.find((file) => {
        try {
          const head = Buffer.alloc(12);
          const fd = fs.openSync(file.path, "r");
          try {
            fs.readSync(fd, head, 0, head.length, 0);
          } finally {
            fs.closeSync(fd);
          }
          return file.fieldname === "featuredImage"
            ? !hasImageSignature(head, file.mimetype)
            : head.toString("ascii", 0, 5) !== "%PDF-";
        } catch {
          return true;
        }
      });
      if (!bad) return next();
      removeAll();
      return next(
        new AppError(
          400,
          bad.fieldname === "featuredImage"
            ? "Use a PNG, JPEG, or WEBP featured image"
            : "Only PDF files are supported",
        ),
      );
    }
    removeAll();
    if (error instanceof AppError) return next(error);
    const code = (error as { code?: string }).code;
    if (code === "LIMIT_FILE_SIZE")
      return next(
        new AppError(
          413,
          "PDF files must be 20 MB or smaller; featured images must be 5 MB or smaller",
        ),
      );
    if (code?.startsWith("LIMIT"))
      return next(
        new AppError(
          400,
          "Upload at most one Bengali PDF, one English PDF, and one featured image",
        ),
      );
    next(error);
  });

router.get("/", PdfResourceController.listPdfResources);
router.post(
  "/",
  auth(Role.admin),
  handlePdfUpload,
  PdfResourceController.createPdfResource,
);
router.patch(
  "/:id",
  auth(Role.admin),
  handlePdfUpload,
  PdfResourceController.updatePdfResource,
);
router.delete(
  "/:id",
  auth(Role.admin),
  PdfResourceController.deletePdfResource,
);

export const PdfResourceRoutes = router;
