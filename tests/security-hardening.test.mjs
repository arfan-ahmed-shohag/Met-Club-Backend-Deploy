import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Never connect these HTTP tests to the application's configured database.
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.NODE_ENV = 'test';
process.env.SALT_ROUNDS = '4';
process.env.TOKEN_SECRET = 'security-test-access-secret';
process.env.REFRESH_TOKEN_SECRET = 'security-test-refresh-secret';
process.env.TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
const originalDirectory = process.cwd();
// Uploads go to <cwd>/uploads, so run in a throwaway directory.
const testDirectory = await mkdtemp(path.join(tmpdir(), 'met-club-security-test-'));
process.chdir(testDirectory);

const [{ default: app }, { prisma }, { config }, { seedAdmin }, limits] = await Promise.all([
  import('../src/app.ts'),
  import('../src/lib/prisma.ts'),
  import('../src/config/index.ts'),
  import('../src/utils/seedAdmin.ts'),
  import('../src/utils/rateLimit.ts'),
]);

const users = new Map();
const addUser = async (email, password, role = 'student') =>
  users.set(email, { id: email, email, role, status: 'active', password: await bcrypt.hash(password, 4) });
await addUser('student@example.com', 'studentPassword');
await addUser('admin@example.com', 'adminPassword', 'admin');

const created = [];
prisma.user.findUnique = async ({ where, select }) => {
  const user = users.get(where.email);
  if (!user || (where.status && user.status !== where.status)) return null;
  return select ? Object.fromEntries(Object.keys(select).map((key) => [key, user[key]])) : { ...user };
};
prisma.user.findFirst = async ({ where }) => {
  const user = users.get(where.email.equals.toLowerCase());
  return user && user.status === where.status ? { ...user } : null;
};
prisma.user.create = async ({ data }) => {
  created.push(data);
  return { id: 'created' };
};
const members = [];
prisma.clubMember.create = async ({ data }) => {
  members.push(data);
  return { id: members.length, ...data };
};

const server = await new Promise((resolve) => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const origin = `http://127.0.0.1:${server.address().port}`;
const base = `${origin}/api/v1`;
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
  process.chdir(originalDirectory);
  if (path.dirname(testDirectory) !== path.resolve(tmpdir()) || !path.basename(testDirectory).startsWith('met-club-security-test-')) throw new Error('Invalid test cleanup target');
  await rm(testDirectory, { recursive: true, force: true });
});
beforeEach(() => {
  for (const limit of [limits.loginIpLimit, limits.loginEmailLimit, limits.registrationIpLimit, limits.changePasswordLimit]) limit.reset();
});

const token = (email, role) => jwt.sign({ email, role }, process.env.TOKEN_SECRET, { expiresIn: '5m' });
const json = (method, endpoint, body, headers = {}) =>
  fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const login = (email, password, ip) => json('POST', '/auth/login', { email, password }, ip ? { 'X-Forwarded-For': ip } : {});

test('login is limited to 10 failed attempts per account in 15 minutes, whatever the IP', async () => {
  for (let i = 0; i < 10; i++) {
    const response = await login('student@example.com', 'wrongPassword', `203.0.113.${i + 1}`);
    assert.equal(response.status, 401, `attempt ${i + 1}`);
  }
  const blocked = await login(' STUDENT@example.com ', 'studentPassword', '203.0.113.99');
  assert.equal(blocked.status, 429, 'normalized email shares the bucket, even with the right password');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  const body = await blocked.json();
  assert.equal(body.success, false);
  assert.equal(body.errorMessage, limits.TOO_MANY_ATTEMPTS_MESSAGE);

  const other = await login('admin@example.com', 'adminPassword', '203.0.113.99');
  assert.equal(other.status, 200, 'other accounts are unaffected');
});

test('successful logins never count, so a class sharing one IP can all sign in', async () => {
  for (let i = 0; i < 150; i++) {
    const email = i % 2 ? 'student@example.com' : 'admin@example.com';
    const password = i % 2 ? 'studentPassword' : 'adminPassword';
    assert.equal((await login(email, password, '198.51.100.20')).status, 200, `login ${i + 1}`);
  }
});

test('login is limited to 100 failed attempts per client IP, including invalid ones', async () => {
  for (let i = 0; i < 100; i++) {
    const response = await login('not-an-email', '', '198.51.100.7');
    assert.equal(response.status, 400, `attempt ${i + 1}`);
  }
  assert.equal((await login('admin@example.com', 'adminPassword', '198.51.100.7')).status, 429);
  assert.equal((await login('admin@example.com', 'adminPassword', '198.51.100.8')).status, 200);
});

test('login gives the same answer for an unknown email and a wrong password', async () => {
  const unknown = await login('nobody@example.com', 'studentPassword');
  const wrong = await login('student@example.com', 'wrongPassword');
  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  assert.deepEqual(await unknown.json(), await wrong.json());
});

test('the refresh cookie is Secure outside local development', async () => {
  const response = await login('student@example.com', 'studentPassword');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /refreshToken=.*;\s*Secure/i);
});

test('requests without a forwarded client IP are not limited by IP', async () => {
  for (let i = 0; i < 101; i++) assert.equal((await login('not-an-email', '')).status, 400);
});

test('failed registrations never use up the per-IP registration limit', async () => {
  for (let i = 0; i < 250; i++) {
    const response = await json('POST', '/user', {}, { 'X-Forwarded-For': '192.0.2.10' });
    assert.equal(response.status, 400, `attempt ${i + 1}`);
  }
});

test('password change is limited to 10 attempts per signed-in account', async () => {
  const headers = { Authorization: `Bearer ${token('student@example.com', 'student')}` };
  const wrong = { currentPassword: 'wrongPassword', newPassword: 'newPassword123', confirmPassword: 'newPassword123' };
  for (let i = 0; i < 10; i++) assert.equal((await json('PATCH', '/auth/change-password', wrong, headers)).status, 400);
  assert.equal((await json('PATCH', '/auth/change-password', wrong, headers)).status, 429);
});

const upload = (field, buffer, type, name, data) => {
  const form = new FormData();
  if (data) form.append('data', JSON.stringify(data));
  form.append(field, new Blob([buffer], { type }), name);
  return fetch(`${base}/schools/members`, { method: 'POST', headers: { Authorization: `Bearer ${token('admin@example.com', 'admin')}` }, body: form });
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV4sAAAAASUVORK5CYII=', 'base64');

test('school member uploads accept only images, under random names in uploads/schools', async () => {
  const html = await upload('image', Buffer.from('<script>alert(1)</script>'), 'text/html', 'evil.html', { schoolId: 1, nameBn: 'x' });
  assert.equal(html.status, 400);
  assert.equal(members.length, 0);
  assert.deepEqual(await readdir(path.join(testDirectory, 'uploads', 'schools')), [], 'rejected file is not kept');
  assert.ok(!(await readdir(path.join(testDirectory, 'uploads'))).some((name) => name.endsWith('.html')));

  const ok = await upload('image', png, 'image/png', '../../evil name.png', { schoolId: 1, nameBn: 'সদস্য', nameEn: 'Member', classBn: '৭', classEn: '7' });
  assert.equal(ok.status, 201);
  const image = members.at(-1).image;
  assert.match(image, /^\/uploads\/schools\/[0-9a-f-]{36}\.png$/);
  assert.deepEqual(await readdir(path.join(testDirectory, 'uploads', 'schools')), [path.basename(image)]);

  const served = await fetch(origin + image);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.match(served.headers.get('content-security-policy'), /sandbox/);
});

test('admin seeding needs ADMIN_EMAIL and a strong ADMIN_PASSWORD, and never touches an existing account', async () => {
  const original = { ...config.admin };
  try {
    for (const admin of [
      { email: undefined, password: 'aStrongPassword123' },
      { email: 'boss@example.com', password: undefined },
      { email: 'boss@example.com', password: '123456' },
      { email: 'boss@example.com', password: 'elevenchars' },
      { email: 'not-an-email', password: 'aStrongPassword123' },
    ]) {
      Object.assign(config.admin, admin);
      await seedAdmin();
    }
    assert.equal(created.length, 0);

    Object.assign(config.admin, { email: 'admin@example.com', password: 'aStrongPassword123' });
    await seedAdmin();
    assert.equal(created.length, 0, 'existing admin is left alone');

    Object.assign(config.admin, { email: ' Boss@Example.com ', password: 'aStrongPassword123', name: 'Head Admin' });
    await seedAdmin();
    assert.equal(created.length, 1);
    assert.equal(created[0].email, 'boss@example.com');
    assert.equal(created[0].role, 'admin');
    assert.equal(created[0].admin.create.fullName, 'Head Admin');
    assert.ok(await bcrypt.compare('aStrongPassword123', created[0].password));
  } finally {
    Object.assign(config.admin, original);
  }
});

test('API responses carry baseline security headers and no Express banner', async () => {
  const response = await fetch(`${base}/auth/me`);
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(response.headers.get('strict-transport-security'), /max-age=\d+/);
});

test('CORS allows the Vite dev origin only in local development', async () => {
  const preflight = (originHeader) => fetch(`${base}/auth/refresh-token`, { method: 'OPTIONS', headers: { Origin: originHeader, 'Access-Control-Request-Method': 'GET' } });
  assert.equal((await preflight('http://localhost:5173')).headers.get('access-control-allow-origin'), null);
  assert.equal((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null);
  assert.equal((await preflight('https://meteorologyclub.com')).headers.get('access-control-allow-origin'), 'https://meteorologyclub.com');
});

test('database and unexpected errors never leak internal details', async () => {
  const badId = await fetch(`${base}/schools/not-a-number`);
  assert.equal(badId.status, 400);
  const badIdText = await badId.text();
  assert.doesNotMatch(badIdText, /prisma|invocation|findUnique/i);
  assert.equal(JSON.parse(badIdText).errorMessage, 'Validation Error');

  const original = prisma.gameScore.findMany;
  const originalError = console.error;
  const logged = [];
  prisma.gameScore.findMany = async () => { throw new Error('connect ECONNREFUSED db.internal:5432 password=secret'); };
  console.error = (...args) => logged.push(args);
  try {
    const crashed = await fetch(`${base}/game/leaderboard`);
    assert.equal(crashed.status, 500);
    const text = await crashed.text();
    assert.doesNotMatch(text, /ECONNREFUSED|secret|db\.internal/);
    assert.equal(JSON.parse(text).errorMessage, 'Something went wrong!');
    assert.equal(logged.length, 1, 'the real error is logged on the server');
  } finally {
    prisma.gameScore.findMany = original;
    console.error = originalError;
  }
});

test('uploads whose content is not the image type they claim are rejected and removed', async () => {
  const before = members.length;
  const schoolsDir = path.join(testDirectory, 'uploads', 'schools');
  const filesBefore = await readdir(schoolsDir);
  const disguised = await upload('image', Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 'photo.png', { schoolId: 1, nameBn: 'x' });
  assert.equal(disguised.status, 400);
  assert.equal(members.length, before);
  assert.deepEqual(await readdir(schoolsDir), filesBefore, 'the disguised file is removed');
});

test('publication uploads must really be a PDF and a featured image', async () => {
  const send = (pdf) => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ category: 'flyer', titleBn: 'শিরোনাম', titleEn: 'Title', descriptionBn: 'বর্ণনা', descriptionEn: 'Description' })) form.append(key, value);
    form.append('pdf', new Blob([pdf], { type: 'application/pdf' }), 'file.pdf');
    form.append('featuredImage', new Blob([png], { type: 'image/png' }), 'cover.png');
    return fetch(`${base}/pdf-resources`, { method: 'POST', headers: { Authorization: `Bearer ${token('admin@example.com', 'admin')}` }, body: form });
  };
  const fake = await send(Buffer.from('<html><script>alert(1)</script></html>'));
  assert.equal(fake.status, 400);
  assert.equal((await fake.json()).errorMessage, 'Only PDF files are supported');
  const dir = path.join(testDirectory, 'uploads', 'pdf-resources');
  assert.deepEqual((await readdir(dir)).filter((name) => name !== 'images'), []);
  assert.deepEqual(await readdir(path.join(dir, 'images')), []);

  const original = prisma.pdfResource.create;
  prisma.pdfResource.create = async ({ data }) => ({ id: 'p1', ...data });
  try {
    assert.equal((await send(Buffer.from('%PDF-1.7\n%%EOF'))).status, 201);
  } finally {
    prisma.pdfResource.create = original;
  }
});

test('school writes keep only known fields', async () => {
  const original = prisma.school.create;
  let saved;
  prisma.school.create = async ({ data }) => { saved = data; return { id: 9, ...data, members: [] }; };
  try {
    const body = { locationKey: 'dhaka', nameBn: 'স্কুল', nameEn: 'School', addressBn: 'ঠিকানা', addressEn: 'Address', descBn: 'বর্ণনা', descEn: 'About', id: 999, createdAt: '2000-01-01', members: [{ nameBn: 'ক', nameEn: 'A', classBn: '৭', classEn: '7', image: 'https://ui-avatars.com/api/?name=A', schoolId: 5, id: 3 }] };
    const response = await fetch(`${base}/schools`, { method: 'POST', headers: { Authorization: `Bearer ${token('admin@example.com', 'admin')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 201);
    assert.ok(!('id' in saved) && !('createdAt' in saved));
    assert.deepEqual(saved.members.create, [{ nameBn: 'ক', nameEn: 'A', classBn: '৭', classEn: '7', image: 'https://ui-avatars.com/api/?name=A' }]);

    const badImage = await fetch(`${base}/schools`, { method: 'POST', headers: { Authorization: `Bearer ${token('admin@example.com', 'admin')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, members: [{ nameBn: 'ক', image: 'javascript:alert(1)' }] }) });
    assert.equal(badImage.status, 400);
  } finally {
    prisma.school.create = original;
  }
});
