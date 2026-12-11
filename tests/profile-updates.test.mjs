import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { mkdtemp, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.NODE_ENV = 'test';
process.env.SALT_ROUNDS = '4';
process.env.TOKEN_SECRET = 'profile-test-access-secret';
process.env.REFRESH_TOKEN_SECRET = 'profile-test-refresh-secret';
process.env.TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
const originalDirectory = process.cwd();
const testDirectory = await mkdtemp(path.join(tmpdir(), 'met-club-profile-test-'));
process.chdir(testDirectory);
const [{ default: app }, { prisma }] = await Promise.all([import('../src/app.ts'), import('../src/lib/prisma.ts')]);
const users = [
  { id: 'one', email: 'one@example.com', fullName: 'First User', studentId: 'Met-Club-1', institution: 'Test School', class: 7, guardianPhone: '01712345678', division: 'ঢাকা', district: 'ঢাকা', thana: 'ধানমন্ডি', role: 'student', status: 'active', profileImg: null, tokenVersion: 0, password: await bcrypt.hash('abc123', 4) },
  { id: 'admin', email: 'admin@example.com', fullName: 'Site Admin', role: 'admin', status: 'active', profileImg: null, password: await bcrypt.hash('adminPassword', 4) },
  { id: 'two', email: 'two@example.com', fullName: 'Second User', studentId: 'Met-Club-2', institution: 'Other School', class: 0, guardianPhone: '01812345678', division: null, district: null, thana: null, role: 'student', status: 'active', profileImg: null, password: await bcrypt.hash('otherPassword', 4) },
];
const TWO = 2;
const writes = [];
let failUpdate = false;
// Records stay flat for easy assertions; the fakes map Prisma's nested
// student/admin profile selects and writes onto them.
const project = (record, fields) => {
  if (!fields) return { ...record };
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!value) continue;
    if (key === 'student' || key === 'admin') out[key] = record.role === key ? project(record, value.select) : null;
    else out[key] = record[key];
  }
  return out;
};
const flatten = ({ student, admin, ...rest }) => ({ ...rest, ...(student?.create ?? student?.update ?? {}), ...(admin?.create ?? admin?.update ?? {}) });
const select = project;
const matches = (user, where) => Object.entries(where).every(([key, value]) => user[key] === value);
prisma.user.findUnique = async ({ where, select: fields }) => {
  const user = users.find(item => matches(item, where));
  return user ? select(user, fields) : null;
};
prisma.user.findFirst = async ({ where }) => {
  const user = users.find(item => item.email.toLowerCase() === where.email.equals.toLowerCase() && (!where.status || item.status === where.status));
  return user ? { ...user } : null;
};
prisma.user.update = async ({ where, data, select: fields }) => {
  if (failUpdate) throw new Error('Simulated persistence failure');
  const user = users.find(item => matches(item, where));
  assert.ok(user);
  writes.push({ id: user.id, data: flatten(data) });
  Object.assign(user, flatten(data));
  return select(user, fields);
};
prisma.user.updateMany = async ({ where, data }) => {
  const matching = users.filter(item => matches(item, where));
  for (const user of matching) { writes.push({ id: user.id, data }); Object.assign(user, data); }
  return { count: matching.length };
};
const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
  process.chdir(originalDirectory);
  if (path.dirname(testDirectory) !== path.resolve(tmpdir()) || !path.basename(testDirectory).startsWith('met-club-profile-test-')) throw new Error('Invalid test cleanup target');
  await rm(testDirectory, { recursive: true, force: true });
});
const token = (email = users[0].email) => jwt.sign({ email, role: 'student' }, process.env.TOKEN_SECRET, { expiresIn: '5m' });
async function request(endpoint, body, authorization = `Bearer ${token()}`) {
  const multipart = body instanceof FormData;
  const response = await fetch(base + endpoint, { method: 'PATCH', headers: { ...(authorization ? { Authorization: authorization } : {}), ...(!multipart ? { 'Content-Type': 'application/json' } : {}) }, body: multipart ? body : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const photo = (buffer, type = 'image/png', name = 'avatar.png') => { const form = new FormData(); form.append('photo', new Blob([buffer], { type }), name); return form; };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV4sAAAAASUVORK5CYII=', 'base64');

test('all profile mutation endpoints require an authenticated active account', async () => {
  const before = writes.length;
  for (const [route, payload] of [['/user/me', { fullName: 'Injected User' }], ['/user/me/photo', photo(png)], ['/auth/change-password', {}]]) {
    assert.equal((await request(route, payload, null)).status, 401);
    assert.equal((await request(route, payload, 'Bearer invalid')).status, 401);
  }
  users[TWO].status = 'blocked';
  assert.equal((await request('/user/me', { fullName: 'Blocked User' }, `Bearer ${token(users[TWO].email)}`)).status, 401);
  users[TWO].status = 'active';
  assert.equal(writes.length, before);
});
test('email, identity, role, status, image URL and password cannot be changed through the profile endpoint', async () => {
  for (const [field, value] of [['email', 'changed@example.com'], ['email', users[0].email], ['id', 'two'], ['studentId', 'ID'], ['role', 'admin'], ['status', 'blocked'], ['password', 'injected'], ['profileImg', 'https://example.com/image.png']]) {
    const before = writes.length;
    const result = await request('/user/me', { fullName: 'Changed User', [field]: value });
    assert.equal(result.status, 400, field);
    assert.equal(typeof result.body.errors[field], 'string');
    assert.equal(writes.length, before);
  }
  assert.equal(users[0].email, 'one@example.com');
});
test('profile validates input and location hierarchy without partially saving invalid requests', async () => {
  for (const [field, value] of [['fullName', ''], ['fullName', '123'], ['guardianPhone', '01212345678'], ['institution', ''], ['class', 13], ['class', null], ['division', 'invalid'], ['district', 'কুমিল্লা'], ['thana', 'invalid']]) {
    const before = writes.length;
    const result = await request('/user/me', { [field]: value });
    assert.equal(result.status, 400, field);
    assert.equal(typeof result.body.errors[field], 'string');
    assert.equal(writes.length, before);
  }
  assert.equal((await request('/user/me', {})).status, 400);
});
test('profile saves normalized editable values only for the authenticated user', async () => {
  const result = await request('/user/me', { fullName: '  Updated   User ', guardianPhone: '+৮৮০ ১৯১২-৩৪৫৬৭৮', institution: 'New School', class: '8', division: 'ঢাকা', district: 'গাজীপুর', thana: 'কালিয়াকৈর' });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.fullName, 'Updated User');
  assert.equal(result.body.data.guardianPhone, '01912345678');
  assert.equal(result.body.data.class, 8);
  assert.equal(result.body.data.thana, 'কালিয়াকৈর'.normalize('NFC'));
  assert.equal(result.body.data.email, 'one@example.com');
  assert.equal(users[TWO].fullName, 'Second User');
  assert.ok(!Object.hasOwn(result.body.data, 'password'));
  assert.equal((await request('/user/me', { fullName: 'Legacy User' }, `Bearer ${token(users[TWO].email)}`)).status, 200);
});
test('photo uploads reject missing, spoofed, SVG and oversized images', async () => {
  const before = writes.length;
  for (const form of [new FormData(), photo(Buffer.from('<svg/>'), 'image/svg+xml'), photo(Buffer.from('not an image'), 'image/png'), photo(Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png')]) {
    const result = await request('/user/me/photo', form);
    assert.equal(result.status, 400);
    assert.equal(typeof result.body.errors.photo, 'string');
  }
  assert.equal(writes.length, before);
});
test('photo upload saves a generated filename and removes only the previous owned avatar', async () => {
  const first = await request('/user/me/photo', photo(png, 'image/png', '../../unsafe.png'));
  assert.equal(first.status, 200);
  assert.match(first.body.data.profileImg, /^\/uploads\/profiles\/[a-f0-9-]{36}\.png$/);
  const firstPath = path.join(testDirectory, first.body.data.profileImg);
  assert.deepEqual(await readFile(firstPath), png);
  const second = await request('/user/me/photo', photo(png));
  assert.equal(second.status, 200);
  assert.notEqual(second.body.data.profileImg, first.body.data.profileImg);
  await assert.rejects(access(firstPath));
  assert.equal(users[TWO].profileImg, null);
  assert.ok(!Object.hasOwn(second.body.data, 'password'));
  const { readdir } = await import('node:fs/promises');
  const before = await readdir(path.join(testDirectory, 'uploads/profiles'));
  failUpdate = true;
  const failed = await request('/user/me/photo', photo(png));
  failUpdate = false;
  assert.equal(failed.status, 500);
  assert.deepEqual(await readdir(path.join(testDirectory, 'uploads/profiles')), before, 'failed DB update cleans the new upload');
});
test('password rejects incorrect current password, weak, reused and mismatched new passwords', async () => {
  for (const [values, field] of [
    [{ currentPassword: '', newPassword: 'newPassword123', confirmPassword: 'newPassword123' }, 'currentPassword'],
    [{ currentPassword: 'wrong', newPassword: 'newPassword123', confirmPassword: 'newPassword123' }, 'currentPassword'],
    [{ currentPassword: 'abc123', newPassword: 'short', confirmPassword: 'short' }, 'newPassword'],
    [{ currentPassword: 'abc123', newPassword: 'newPassword123', confirmPassword: 'different' }, 'confirmPassword'],
    [{ currentPassword: 'oldPassword123', newPassword: 'oldPassword123', confirmPassword: 'oldPassword123' }, 'newPassword'],
  ]) {
    const before = writes.length;
    const result = await request('/auth/change-password', values);
    assert.equal(result.status, 400);
    assert.equal(typeof result.body.errors[field], 'string');
    assert.equal(writes.length, before);
  }
});
test('password is hashed, preserves email and profile, and only the new password can log in', async () => {
  const oldToken = `Bearer ${token()}`;
  const response = await fetch(base + '/auth/change-password', { method: 'PATCH', headers: { Authorization: oldToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: 'abc123', newPassword: 'newPassword123', confirmPassword: 'newPassword123', email: 'injected@example.com' }) });
  const result = { status: response.status, body: await response.json() };
  assert.equal(result.status, 200);
  assert.equal(users[0].tokenVersion, 1, 'password change bumps the token version');
  assert.equal(jwt.verify(result.body.data.accessToken, process.env.TOKEN_SECRET).tv, 1);
  const cookie = response.headers.get('set-cookie').match(/refreshToken=[^;]+/)[0];
  assert.equal(jwt.verify(cookie.split('=')[1], process.env.REFRESH_TOKEN_SECRET).tv, 1);
  // Tokens issued before the change no longer work; the new ones do.
  assert.equal((await fetch(base + '/auth/me', { headers: { Authorization: oldToken } })).status, 401);
  assert.equal((await fetch(base + '/auth/me', { headers: { Authorization: `Bearer ${result.body.data.accessToken}` } })).status, 200);
  const oldRefresh = jwt.sign({ email: users[0].email, role: 'student', tv: 0 }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: '5m' });
  assert.equal((await fetch(base + '/auth/refresh-token', { headers: { Cookie: `refreshToken=${oldRefresh}` } })).status, 401);
  assert.equal((await fetch(base + '/auth/refresh-token', { headers: { Cookie: cookie } })).status, 200);
  assert.ok(await bcrypt.compare('newPassword123', users[0].password));
  assert.equal(await bcrypt.compare('abc123', users[0].password), false);
  assert.equal(users[0].email, 'one@example.com');
  assert.ok(await bcrypt.compare('otherPassword', users[TWO].password));
  for (const [password, expected] of [['abc123', 401], ['newPassword123', 200]]) {
    const response = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: users[0].email, password }) });
    assert.equal(response.status, expected);
  }
});
test('admin profile lives in its own table: name is editable, student fields are not', async () => {
  const admin = users[1];
  const adminToken = `Bearer ${token(admin.email)}`;
  const me = await fetch(base + '/auth/me', { headers: { Authorization: adminToken } }).then(r => r.json());
  assert.equal(me.data.fullName, 'Site Admin');
  assert.equal(me.data.role, 'admin');
  for (const field of ['studentId', 'institution', 'class', 'guardianPhone', 'division', 'district', 'thana']) assert.equal(me.data[field], null, field);
  const before = writes.length;
  const rejected = await request('/user/me', { fullName: 'New Admin', institution: 'School' }, adminToken);
  assert.equal(rejected.status, 400);
  assert.equal(typeof rejected.body.errors.institution, 'string');
  assert.equal(writes.length, before);
  const updated = await request('/user/me', { fullName: '  New   Admin ' }, adminToken);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.fullName, 'New Admin');
  assert.equal(admin.fullName, 'New Admin');
  assert.equal(admin.institution, undefined);
});
