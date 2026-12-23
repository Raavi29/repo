import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { openStore, parseTicket } from '../src/store.js';

const opened = [];
let dir, store, app;

function start(options = {}) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloakroom-'));
  store = openStore(dir);
  opened.push({ dir, store });
  app = createApp({ store, maxFileBytes: 1024, maxTotalBytes: 10_000, rateLimits: false, ...options });
}

const send = (body = 'hello', name = 'notes.txt', keepHours) => {
  const r = request(app).post('/upload').attach('file', Buffer.from(body), name);
  return keepHours === undefined ? r : r.field('keepHours', String(keepHours));
};
const onDisk = () => fs.readdirSync(store.uploadsDir);

beforeEach(() => start());
after(() => opened.forEach(({ dir, store }) => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }));

test('a file comes back exactly as it was uploaded', async () => {
  const bytes = Buffer.from([0, 255, 10, 13, 0, 128, 7]);
  const up = await send(bytes, 'photo.bin').expect(201);
  assert.equal(up.body.name, 'photo.bin');
  assert.equal(up.body.size, bytes.length);

  const down = await request(app).get(`/download/${up.body.id}`).buffer(true).parse((res, done) => {
    const parts = [];
    res.on('data', (c) => parts.push(c)).on('end', () => done(null, Buffer.concat(parts)));
  }).expect(200);
  assert.deepEqual(down.body, bytes);
  assert.match(down.headers['content-disposition'], /^attachment; filename="?photo\.bin"?/);
});

test('downloads are counted and shown in the file details', async () => {
  const { body } = await send();
  await request(app).get(`/download/${body.id}`).expect(200);
  const info = await request(app).get(`/file/${body.id}`).expect(200);
  assert.equal(info.body.downloads, 1);
  assert.equal(info.body.deleteToken, undefined);
});

test('ticket numbers work in lower case and with dashes', async () => {
  const { body } = await send();
  const typed = body.id.toLowerCase().replace(/(.{4})(?=.)/g, '$1-');
  await request(app).get(`/file/${typed}`).expect(200);
});

test('Hindi file names survive the round trip', async () => {
  const { body } = await send('x', 'मेरी फ़ाइल.txt');
  assert.equal(body.name, 'मेरी फ़ाइल.txt');
  const down = await request(app).get(`/download/${body.id}`).expect(200);
  assert.ok(down.headers['content-disposition'].includes(encodeURIComponent('मेरी')));
});

test('an uploaded web page is downloaded, never displayed', async () => {
  const { body } = await send('<script>alert(1)</script>', 'page.html');
  const down = await request(app).get(`/download/${body.id}`).expect(200);
  assert.match(down.headers['content-type'], /octet-stream/);
  assert.equal(down.headers['x-content-type-options'], 'nosniff');
  assert.match(down.headers['content-disposition'], /^attachment/);
});

test('path parts in a file name are dropped and the disk name is random', async () => {
  const { body } = await send('x', '../../etc/passwd');
  assert.equal(body.name, 'passwd');
  assert.match(onDisk()[0], /^[0-9a-f-]{36}$/);
});

test('files over the limit are refused and not kept', async () => {
  const res = await send('x'.repeat(2000)).expect(413);
  assert.match(res.body.error, /too big/);
  assert.deepEqual(onDisk(), []);
});

test('uploads stop when the server is full', async () => {
  start({ maxTotalBytes: 100 });
  await send('x'.repeat(500)).expect(507);
  assert.deepEqual(onDisk(), []);
});

test('bad requests get a clear answer', async () => {
  await request(app).post('/upload').field('keepHours', '24').expect(400);
  await request(app).post('/upload').attach('other', Buffer.from('x'), 'a.txt').expect(400);
  await send('x', 'a.txt', 9999).expect(400);
  assert.deepEqual(onDisk(), []);
  await request(app).get('/file/not-a-ticket').expect(404);
  await request(app).get('/download/AAAAAAAAAAAA').expect(404);
});

test('only the holder of the delete token can delete a file', async () => {
  const { body } = await send();
  await request(app).delete(`/file/${body.id}`).expect(403);
  await request(app).delete(`/file/${body.id}`).set('x-delete-token', 'guess').expect(403);
  await request(app).delete(`/file/${body.id}`).set('x-delete-token', body.deleteToken).expect(204);
  await request(app).get(`/file/${body.id}`).expect(404);
  assert.deepEqual(onDisk(), []);
});

test('files disappear when their time is up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const short = (await send('a', 'a.txt', 1)).body;
  const long = (await send('b', 'b.txt', 168)).body;
  t.mock.timers.tick(61 * 60 * 1000);
  assert.equal(store.sweep(), 1);
  assert.equal(onDisk().length, 1);
  await request(app).get(`/file/${short.id}`).expect(404);
  await request(app).get(`/file/${long.id}`).expect(200);
});

test('too many requests in a minute are slowed down', async () => {
  start({ rateLimits: true });
  let last;
  for (let i = 0; i < 61; i++) last = await request(app).get('/file/AAAAAAAAAAAA');
  assert.equal(last.status, 429);
});

test('parseTicket only accepts characters that tickets use', () => {
  assert.equal(parseTicket(' k7qp-4m2x-9trd '), 'K7QP4M2X9TRD');
  assert.equal(parseTicket('K7QP4M2X9TR0'), null);
  assert.equal(parseTicket(undefined), null);
});
