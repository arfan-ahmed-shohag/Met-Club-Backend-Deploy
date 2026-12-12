// Makes the Home marquee thumbnails for gallery images uploaded before
// thumbnails existed. Safe to re-run. Run from the directory holding
// `uploads/` (the API's working directory):
//   npm run backfill:gallery-thumbnails             (development)
//   node api/scripts/backfillGalleryThumbnails.js   (production image)
import { prisma } from "../lib/prisma";
import { backfillGalleryThumbnails } from "../app/modules/gallery/gallery.backfill";

try {
  const { created, skipped, failed } = await backfillGalleryThumbnails();
  console.log(
    `Gallery thumbnails: ${created} created, ${skipped} already present, ${failed} failed.`,
  );
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
