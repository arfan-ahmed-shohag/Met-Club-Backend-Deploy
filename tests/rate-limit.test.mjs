import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { rateLimit, failedOnly, succeededOnly } = await import('../src/utils/rateLimit.ts');

// A tiny app per limiter: GET /?status=<code> answers with that status, and
// the limiter keys on the X-Key header (null when it is missing).
const servers = [];
const start = async (limiter) => {
  const app = express();
  app.set('trust proxy', true);
  app.get('/', limiter, (req, res) => res.status(Number(req.query.status ?? 200)).end());
  app.use((err, req, res, _next) => res.status(err.statusCode ?? 500).end());
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  servers.push(server);
  return (status, key = 'class-ip') =>
    fetch(`http://127.0.0.1:${server.address().port}/?status=${status}`, { headers: key ? { 'X-Key': key } : {} }).then((r) => r.status);
};
after(() => Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve)))));
const options = { limit: 3, windowMs: 60_000, key: (req) => req.get('X-Key') };

test('without counts, every request is counted', async () => {
  const hit = await start(rateLimit(options));
  for (let i = 0; i < 3; i++) assert.equal(await hit(200), 200);
  assert.equal(await hit(200), 429);
  assert.equal(await hit(200, 'other-ip'), 200, 'other keys are unaffected');
  assert.equal(await hit(200, null), 200, 'requests without a key are never limited');
});

test('failedOnly: a shared IP that signs in correctly is never limited', async () => {
  const hit = await start(rateLimit({ ...options, counts: failedOnly }));
  for (let i = 0; i < 20; i++) assert.equal(await hit(200), 200, `success ${i + 1}`);
  assert.equal(await hit(401), 401);
  assert.equal(await hit(400), 400, 'invalid input counts as a failure');
  assert.equal(await hit(200), 200, 'successes in between are still allowed');
  assert.equal(await hit(401), 401);
  assert.equal(await hit(200), 429, 'after 3 failures even a correct attempt waits');
  assert.equal(await hit(200, 'other-ip'), 200);
});

test('succeededOnly: failed form submissions never use up the limit', async () => {
  const hit = await start(rateLimit({ ...options, counts: succeededOnly }));
  for (let i = 0; i < 20; i++) assert.equal(await hit(400), 400, `failure ${i + 1}`);
  for (let i = 0; i < 3; i++) assert.equal(await hit(201), 201, `created ${i + 1}`);
  assert.equal(await hit(400), 429);
  assert.equal(await hit(201, 'other-ip'), 201);
});

test('rejected (429) requests are not counted again', async () => {
  const limiter = rateLimit({ ...options, counts: failedOnly });
  const hit = await start(limiter);
  for (let i = 0; i < 3; i++) await hit(401);
  for (let i = 0; i < 5; i++) assert.equal(await hit(401), 429);
  limiter.reset();
  assert.equal(await hit(200), 200, 'reset() forgets every count');
});
