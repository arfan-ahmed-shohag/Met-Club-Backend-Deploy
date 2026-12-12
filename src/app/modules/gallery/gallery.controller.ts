import type { Request, Response } from "express";
import { catchAsync } from "../../../utils/catchAsync";
import sendResponse from "../../../utils/responser";
import AppError from "../../errors/appErrors";
import { GalleryService } from "./gallery.service";
import { createGalleryThumbnail, removeGalleryFile } from "./gallery.thumbnail";

type UploadedFile = { filename: string };
type UploadRequest = Request & { file?: UploadedFile };

const UNREADABLE_IMAGE_MESSAGE = "This image could not be read";

const removeFiles = async (...urls: (string | null | undefined)[]) => {
  for (const url of urls) await removeGalleryFile(url);
};

/**
 * Makes the thumbnail for a new upload. If the image can't be decoded the
 * upload is removed and the request fails with 400.
 */
async function prepareUpload(file: UploadedFile) {
  const imageUrl = `/uploads/gallery/${file.filename}`;
  try {
    return { imageUrl, thumbnailUrl: await createGalleryThumbnail(imageUrl) };
  } catch {
    await removeFiles(imageUrl);
    throw new AppError(400, UNREADABLE_IMAGE_MESSAGE);
  }
}

const listGalleryImages = catchAsync(async (req: Request, res: Response) => {
  const requestedPage = Number(req.query.page ?? 1);
  const requestedLimit = Number(req.query.limit ?? 9);
  if (
    !Number.isInteger(requestedPage) ||
    requestedPage < 1 ||
    !Number.isInteger(requestedLimit) ||
    requestedLimit < 1
  ) {
    throw new AppError(400, "Page and limit must be positive integers");
  }
  const page = requestedPage;
  const limit = Math.min(requestedLimit, 9);
  const { items, total } = await GalleryService.listGalleryImages(page, limit);
  sendResponse(res, {
    statusCode: 200,
    message: "Gallery images retrieved successfully.",
    meta: { page, limit, total },
    data: items,
  });
});

const createGalleryImage = catchAsync(
  async (req: UploadRequest, res: Response) => {
    if (!req.file) throw new AppError(400, "Choose an image to upload");
    const alt = typeof req.body.alt === "string" ? req.body.alt.trim() : "";
    if (alt.length > 200) {
      await removeFiles(`/uploads/gallery/${req.file.filename}`);
      throw new AppError(
        400,
        "Image description must be 200 characters or fewer",
      );
    }
    const files = await prepareUpload(req.file);
    try {
      const result = await GalleryService.createGalleryImage(files, alt);
      sendResponse(res, {
        statusCode: 201,
        message: "Gallery image added successfully.",
        data: result,
      });
    } catch (error) {
      await removeFiles(files.imageUrl, files.thumbnailUrl);
      throw error;
    }
  },
);

const updateGalleryImage = catchAsync(
  async (req: UploadRequest, res: Response) => {
    const alt =
      typeof req.body.alt === "string" ? req.body.alt.trim() : undefined;
    if (alt !== undefined && alt.length > 200) {
      if (req.file) await removeFiles(`/uploads/gallery/${req.file.filename}`);
      throw new AppError(
        400,
        "Image description must be 200 characters or fewer",
      );
    }
    const files = req.file ? await prepareUpload(req.file) : null;
    let result;
    try {
      result = await GalleryService.updateGalleryImage(
        typeof req.params.id === "string" ? req.params.id : "",
        { ...files, ...(alt !== undefined ? { alt } : {}) },
      );
    } catch (error) {
      await removeFiles(files?.imageUrl, files?.thumbnailUrl);
      throw error;
    }
    if (!result) {
      await removeFiles(files?.imageUrl, files?.thumbnailUrl);
      throw new AppError(404, "Gallery image not found");
    }
    if (result.previous)
      await removeFiles(result.previous.imageUrl, result.previous.thumbnailUrl);
    sendResponse(res, {
      statusCode: 200,
      message: "Gallery image updated successfully.",
      data: result.image,
    });
  },
);

const deleteGalleryImage = catchAsync(async (req: Request, res: Response) => {
  const deleted = await GalleryService.deleteGalleryImage(
    typeof req.params.id === "string" ? req.params.id : "",
  );
  if (!deleted) throw new AppError(404, "Gallery image not found");
  await removeFiles(deleted.imageUrl, deleted.thumbnailUrl);
  sendResponse(res, {
    statusCode: 200,
    message: "Gallery image deleted successfully.",
    data: deleted,
  });
});

export const GalleryController = {
  listGalleryImages,
  createGalleryImage,
  updateGalleryImage,
  deleteGalleryImage,
};
