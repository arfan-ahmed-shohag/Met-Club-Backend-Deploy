import { prisma } from "../../../lib/prisma";
import {
  createGalleryThumbnail,
  galleryFileExists,
  removeGalleryFile,
} from "./gallery.thumbnail";

export type BackfillSummary = {
  created: number;
  skipped: number;
  failed: number;
};

/**
 * Makes the missing thumbnails of gallery images uploaded before thumbnails
 * existed (or whose thumbnail file is gone). Safe to run again: images with
 * a thumbnail on disk are skipped, and a row is only updated if its image
 * didn't change meanwhile.
 */
export async function backfillGalleryThumbnails(
  log: (message: string) => void = console.log,
): Promise<BackfillSummary> {
  const summary: BackfillSummary = { created: 0, skipped: 0, failed: 0 };
  const images = await prisma.galleryImage.findMany({
    select: { id: true, imageUrl: true, thumbnailUrl: true },
    orderBy: { createdAt: "asc" },
  });

  for (const image of images) {
    if (image.thumbnailUrl && (await galleryFileExists(image.thumbnailUrl))) {
      summary.skipped++;
      continue;
    }
    if (!(await galleryFileExists(image.imageUrl))) {
      log(`! ${image.id}: original not found (${image.imageUrl})`);
      summary.failed++;
      continue;
    }
    let thumbnailUrl: string;
    try {
      thumbnailUrl = await createGalleryThumbnail(image.imageUrl);
    } catch (error) {
      log(`! ${image.id}: ${(error as Error).message}`);
      summary.failed++;
      continue;
    }
    const { count } = await prisma.galleryImage.updateMany({
      where: { id: image.id, imageUrl: image.imageUrl },
      data: { thumbnailUrl },
    });
    if (count === 0) {
      // Replaced or deleted while we worked: its new upload has its own.
      await removeGalleryFile(thumbnailUrl);
      summary.skipped++;
      continue;
    }
    log(`+ ${image.id}: ${thumbnailUrl}`);
    summary.created++;
  }
  return summary;
}
