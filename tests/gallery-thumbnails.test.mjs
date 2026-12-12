import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Never connect these HTTP tests to the application's configured database.
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.NODE_ENV = 'test';
process.env.TOKEN_SECRET = 'gallery-test-access-secret';
process.env.REFRESH_TOKEN_SECRET = 'gallery-test-refresh-secret';
process.env.TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
const originalDirectory = process.cwd();
// Uploads go to <cwd>/uploads, so run in a throwaway directory.
const testDirectory = await mkdtemp(path.join(tmpdir(), 'met-club-gallery-test-'));
process.chdir(testDirectory);

const [{ default: app }, { prisma }, { backfillGalleryThumbnails }] = await Promise.all([
  import('../src/app.ts'),
  import('../src/lib/prisma.ts'),
  import('../src/app/modules/gallery/gallery.backfill.ts'),
]);

const admin = { id: 'admin', email: 'admin@example.com', role: 'admin', tokenVersion: 0 };
prisma.user.findUnique = async ({ where }) => (where.email === admin.email ? { ...admin } : null);

// In-memory GalleryImage table.
let rows = [];
let failWrites = false;
let nextId = 1;
const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
prisma.$transaction = (queries) => Promise.all(queries);
prisma.galleryImage.findMany = async () => rows.map((row) => ({ ...row }));
prisma.galleryImage.count = async () => rows.length;
prisma.galleryImage.findUnique = async ({ where }) => {
  const row = rows.find((item) => matches(item, where));
  return row ? { ...row } : null;
};
prisma.galleryImage.create = async ({ data }) => {
  if (failWrites) throw new Error('Simulated persistence failure');
  const row = { id: `image-${nextId++}`, thumbnailUrl: null, alt: '', ...data };
  rows.push(row);
  return { ...row };
};
prisma.galleryImage.update = async ({ where, data }) => {
  if (failWrites) throw new Error('Simulated persistence failure');
  const row = rows.find((item) => matches(item, where));
  Object.assign(row, data);
  return { ...row };
};
prisma.galleryImage.updateMany = async ({ where, data }) => {
  const matching = rows.filter((item) => matches(item, where));
  for (const row of matching) Object.assign(row, data);
  return { count: matching.length };
};
prisma.galleryImage.delete = async ({ where }) => {
  const row = rows.find((item) => matches(item, where));
  rows = rows.filter((item) => item !== row);
  return { ...row };
};

const server = await new Promise((resolve) => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
const galleryDir = path.join(testDirectory, 'uploads', 'gallery');
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
  process.chdir(originalDirectory);
  if (path.dirname(testDirectory) !== path.resolve(tmpdir()) || !path.basename(testDirectory).startsWith('met-club-gallery-test-')) throw new Error('Invalid test cleanup target');
  await rm(testDirectory, { recursive: true, force: true });
});
beforeEach(async () => {
  rows = [];
  failWrites = false;
  await rm(galleryDir, { recursive: true, force: true });
  await mkdir(galleryDir, { recursive: true });
});

const adminToken = jwt.sign({ email: admin.email, role: 'admin', tv: 0 }, process.env.TOKEN_SECRET, { expiresIn: '5m' });
const send = (method, endpoint, image, alt) => {
  const form = new FormData();
  if (image) form.append('image', new Blob([image.buffer], { type: image.type }), image.name);
  if (alt !== undefined) form.append('alt', alt);
  return fetch(base + endpoint, { method, headers: { Authorization: `Bearer ${adminToken}` }, body: form });
};
const fileOf = (url) => path.join(galleryDir, path.basename(url));
const galleryFiles = async () => (await readdir(galleryDir)).sort();

// A 3000×2000 camera photo stored sideways, with EXIF orientation 6 (rotate 90°).
const sidewaysPhoto = async () => ({
  type: 'image/jpeg',
  name: 'camera.jpg',
  buffer: await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#c0392b' } })
    .jpeg({ quality: 95 })
    .withMetadata({ orientation: 6 })
    .toBuffer(),
});
const smallPng = async (color = '#2980b9') => ({
  type: 'image/png',
  name: 'small.png',
  buffer: await sharp({ create: { width: 400, height: 300, channels: 3, background: color } }).png().toBuffer(),
});

test('an upload keeps the original and adds an upright 1120 px WebP thumbnail', async () => {
  const photo = await sidewaysPhoto();
  const response = await send('POST', '/gallery', photo, 'Club day');
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.match(data.imageUrl, /^\/uploads\/gallery\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(data.thumbnailUrl, data.imageUrl.replace(/\.jpg$/, '.thumb.webp'));
  assert.deepEqual(rows.map(({ imageUrl, thumbnailUrl, alt }) => ({ imageUrl, thumbnailUrl, alt })), [{ imageUrl: data.imageUrl, thumbnailUrl: data.thumbnailUrl, alt: 'Club day' }]);

  assert.deepEqual(await readFile(fileOf(data.imageUrl)), photo.buffer, 'original is untouched');
  const thumbnail = await readFile(fileOf(data.thumbnailUrl));
  const meta = await sharp(thumbnail).metadata();
  assert.equal(meta.format, 'webp');
  // Rotated upright (portrait) and just big enough to cover 1120×720.
  assert.deepEqual([meta.width, meta.height, meta.orientation], [1120, 1680, undefined]);
  assert.ok(thumbnail.length < photo.buffer.length);
  assert.deepEqual(await galleryFiles(), [path.basename(data.imageUrl), path.basename(data.thumbnailUrl)].sort());

  const listed = await (await fetch(`${base}/gallery`)).json();
  assert.equal(listed.data[0].thumbnailUrl, data.thumbnailUrl);
});

test('small images are not enlarged', async () => {
  const response = await send('POST', '/gallery', await smallPng());
  assert.equal(response.status, 201);
  const { data } = await response.json();
  const meta = await sharp(await readFile(fileOf(data.thumbnailUrl))).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 400, 300]);
});

test('an image that passes the type check but cannot be decoded is rejected and removed', async () => {
  const broken = { type: 'image/png', name: 'broken.png', buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]) };
  const response = await send('POST', '/gallery', broken);
  assert.equal(response.status, 400);
  assert.deepEqual(rows, []);
  assert.deepEqual(await galleryFiles(), []);
});

test('a failed save removes both the upload and its thumbnail', async () => {
  failWrites = true;
  const response = await send('POST', '/gallery', await smallPng());
  assert.equal(response.status, 500);
  assert.deepEqual(await galleryFiles(), []);
});

test('replacing an image swaps both files, and deleting removes both', async () => {
  const first = (await (await send('POST', '/gallery', await smallPng())).json()).data;
  const replaced = await send('PATCH', `/gallery/${first.id}`, await smallPng('#27ae60'));
  assert.equal(replaced.status, 200);
  const second = (await replaced.json()).data;
  assert.notEqual(second.imageUrl, first.imageUrl);
  assert.equal(second.thumbnailUrl, second.imageUrl.replace(/\.png$/, '.thumb.webp'));
  assert.deepEqual(await galleryFiles(), [path.basename(second.imageUrl), path.basename(second.thumbnailUrl)].sort());

  const missing = await send('PATCH', '/gallery/nope', await smallPng());
  assert.equal(missing.status, 404);
  assert.equal((await galleryFiles()).length, 2, 'files for an unknown image are removed');

  const deleted = await fetch(`${base}/gallery/${first.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await galleryFiles(), []);
});

test('the backfill makes missing thumbnails and is safe to run again', async () => {
  const jpeg = await sidewaysPhoto();
  const png = await smallPng();
  await writeFile(path.join(galleryDir, 'old-photo.jpg'), jpeg.buffer);
  await writeFile(path.join(galleryDir, 'old-small.png'), png.buffer);
  await writeFile(path.join(galleryDir, 'done.png'), png.buffer);
  await writeFile(path.join(galleryDir, 'done.thumb.webp'), Buffer.from('existing'));
  await writeFile(path.join(galleryDir, 'stale.png'), png.buffer);
  rows = [
    { id: 'a', imageUrl: '/uploads/gallery/old-photo.jpg', thumbnailUrl: null },
    { id: 'b', imageUrl: '/uploads/gallery/old-small.png', thumbnailUrl: null },
    { id: 'c', imageUrl: '/uploads/gallery/done.png', thumbnailUrl: '/uploads/gallery/done.thumb.webp' },
    { id: 'd', imageUrl: '/uploads/gallery/gone.jpg', thumbnailUrl: null },
    // Thumbnail recorded but its file was lost: made again.
    { id: 'e', imageUrl: '/uploads/gallery/stale.png', thumbnailUrl: '/uploads/gallery/stale.thumb.webp' },
  ];
  const log = [];
  assert.deepEqual(await backfillGalleryThumbnails((line) => log.push(line)), { created: 3, skipped: 1, failed: 1 });
  assert.equal(rows.find((row) => row.id === 'a').thumbnailUrl, '/uploads/gallery/old-photo.thumb.webp');
  assert.equal(rows.find((row) => row.id === 'b').thumbnailUrl, '/uploads/gallery/old-small.thumb.webp');
  assert.equal(rows.find((row) => row.id === 'd').thumbnailUrl, null);
  assert.ok(log.some((line) => line.includes('gone.jpg')));
  const meta = await sharp(await readFile(path.join(galleryDir, 'old-photo.thumb.webp'))).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 1120, 1680]);
  assert.deepEqual(await readFile(path.join(galleryDir, 'done.thumb.webp')), Buffer.from('existing'), 'existing thumbnails are kept');
  assert.deepEqual(await readFile(path.join(galleryDir, 'old-photo.jpg')), jpeg.buffer, 'originals are untouched');

  const files = await galleryFiles();
  assert.deepEqual(await backfillGalleryThumbnails(() => {}), { created: 0, skipped: 4, failed: 1 });
  assert.deepEqual(await galleryFiles(), files, 'a second run changes nothing');
  assert.ok(!files.some((name) => name.endsWith('.tmp')));
});

test('the backfill drops a thumbnail whose image was replaced meanwhile', async () => {
  await writeFile(path.join(galleryDir, 'old.png'), (await smallPng()).buffer);
  rows = [{ id: 'a', imageUrl: '/uploads/gallery/old.png', thumbnailUrl: null }];
  const findMany = prisma.galleryImage.findMany;
  prisma.galleryImage.findMany = async (args) => {
    const result = await findMany(args);
    rows[0].imageUrl = '/uploads/gallery/new.png';
    rows[0].thumbnailUrl = '/uploads/gallery/new.thumb.webp';
    return result;
  };
  try {
    assert.deepEqual(await backfillGalleryThumbnails(() => {}), { created: 0, skipped: 1, failed: 0 });
  } finally {
    prisma.galleryImage.findMany = findMany;
  }
  assert.equal(rows[0].thumbnailUrl, '/uploads/gallery/new.thumb.webp');
  assert.deepEqual(await galleryFiles(), ['old.png']);
});
