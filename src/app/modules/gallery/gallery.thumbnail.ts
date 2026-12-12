import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

/** Where gallery uploads and their thumbnails are stored. */
export const galleryDirectory = () =>
  path.join(process.cwd(), "uploads", "gallery");

const galleryUrlPrefix = "/uploads/gallery/";

// The Home marquee shows each photo with `object-cover` in a 560×360 box
// (255×160 on phones). A thumbnail that covers twice that box stays sharp on
// high-density screens; smaller photos are never enlarged.
const THUMBNAIL_BOX = { width: 1120, height: 720 };
const THUMBNAIL_QUALITY = 80;
// Refuse to decode anything larger, so one upload can't exhaust memory.
const MAX_INPUT_PIXELS = 100_000_000;

/** The file in `uploads/gallery` a stored gallery URL points at, or null. */
export const galleryFilePath = (url?: string | null) => {
  if (!url?.startsWith(galleryUrlPrefix)) return null;
  const name = url.slice(galleryUrlPrefix.length);
  if (!name || name !== path.basename(name)) return null;
  return path.join(galleryDirectory(), name);
};

/** The thumbnail URL for a gallery image URL: `<name>.thumb.webp`. */
export const thumbnailUrlFor = (imageUrl: string) => {
  const name = path.basename(imageUrl, path.extname(imageUrl));
  return `${galleryUrlPrefix}${name}.thumb.webp`;
};

/** Deletes a gallery file by its URL; a missing file is not an error. */
export async function removeGalleryFile(url?: string | null) {
  const filePath = galleryFilePath(url);
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function galleryFileExists(url?: string | null) {
  const filePath = galleryFilePath(url);
  if (!filePath) return false;
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Writes a resized WebP copy of a gallery image next to it and returns its
 * URL. EXIF rotation is applied, animated GIF/WebP stay animated, and the
 * original is left untouched for the lightbox. Throws if the image can't be
 * decoded.
 */
export async function createGalleryThumbnail(imageUrl: string) {
  const source = galleryFilePath(imageUrl);
  if (!source) throw new Error(`Not a gallery upload: ${imageUrl}`);
  const thumbnailUrl = thumbnailUrlFor(imageUrl);
  const target = galleryFilePath(thumbnailUrl)!;
  // Write under a temporary name so a failed or interrupted run never
  // leaves a half-written thumbnail at the real URL.
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    // Decode from memory: a path would let libvips keep the file open, which
    // blocks deleting it on Windows.
    const input = await fs.readFile(source);
    await sharp(input, { animated: true, limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({
        ...THUMBNAIL_BOX,
        fit: "outside",
        withoutEnlargement: true,
      })
      .webp({ quality: THUMBNAIL_QUALITY })
      .toFile(temporary);
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
  return thumbnailUrl;
}
