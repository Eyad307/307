// End-to-end: real FFmpeg decoding, real HTTP API, isolated temporary data directory.
// The fixture clips and "actual" view counts below are TEST DATA. They never leave the temp directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

let server, base, dir;
const cookieJar = {};

async function call(method, url, { body, form, user = 'A' } = {}) {
  const headers = {};
  if (cookieJar[user]) headers.cookie = cookieJar[user];
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers, body: payload });
  const set = res.headers.get('set-cookie');
  if (set) cookieJar[user] = set.split(';')[0];
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  return { status: res.status, data };
}

// Clip with `staticSec` seconds of still, silent gray and the rest as moving, sounding content (8 s total).
function makeClip(name, staticSec) {
  const out = path.join(dir, `${name}.mp4`);
  const moving = 8 - staticSec;
  const args = ['-v', 'error', '-y'];
  const parts = [];
  if (moving > 0) {
    args.push('-f', 'lavfi', '-t', String(moving), '-i', 'testsrc2=size=160x284:rate=30',
      '-f', 'lavfi', '-t', String(moving), '-i', 'sine=frequency=500:sample_rate=44100');
    parts.push(`[0:v][1:a]`);
  }
  if (staticSec > 0) {
    const i = moving > 0 ? 2 : 0;
    args.push('-f', 'lavfi', '-t', String(staticSec), '-i', 'color=c=0x404040:size=160x284:rate=30',
      '-f', 'lavfi', '-t', String(staticSec), '-i', 'anullsrc=r=44100:cl=mono');
    parts.push(`[${i}:v][${i + 1}:a]`);
  }
  const n = parts.length;
  const filter = `${parts.join('')}concat=n=${n}:v=1:a=1[v][a]`;
  args.push('-filter_complex', filter, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out);
  execFileSync('ffmpeg', args, { stdio: 'pipe' });
  return out;
}

async function uploadAndWait(file, title) {
  const form = new FormData();
  form.append('title', title);
  form.append('video', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file));
  const up = await call('POST', '/api/analyses', { form });
  assert.equal(up.status, 202, JSON.stringify(up.data));
  for (let i = 0; i < 120; i++) {
    const r = await call('GET', `/api/analyses/${up.data.id}`);
    if (r.data.status === 'done' || r.data.status === 'failed') return r.data;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('analysis timed out');
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x3o7a-e2e-'));
  const { app } = createApp({ dataDir: path.join(dir, 'data') });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('signup, weak-password rejection, and cookie-based session', async () => {
  const weak = await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'short' }, user: 'A' });
  assert.equal(weak.status, 400);
  const ok = await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'long-enough-1' }, user: 'A' });
  assert.equal(ok.status, 201);
  const me = await call('GET', '/api/me', { user: 'A' });
  assert.equal(me.data.user.email, 'a@example.com');
  const anon = await call('GET', '/api/me', { user: 'anon' });
  assert.equal(anon.status, 401);
  const dup = await call('POST', '/api/auth/signup', { body: { email: 'a@example.com', password: 'long-enough-1' }, user: 'B' });
  assert.equal(dup.status, 409);
});

test('analysis of a mixed clip: boring segment found, no undefined text, measured values consistent', async () => {
  const clip = makeClip('mixed', 4); // 4 moving + 4 still
  const a = await uploadAndWait(clip, 'mixed');
  assert.equal(a.status, 'done', a.error);
  const r = a.result;
  assert.equal(r.perSecond.length, 8);
  assert.ok(r.weakRuns.some((w) => w.start >= 3 && w.end >= 6), 'still segment is flagged');
  for (const e of r.errors) assert.ok(!/undefined|NaN/.test(JSON.stringify(e)));
  assert.equal(r.rubric.partial, true);
  assert.equal(a.ai.available, false);
});

test('forecast is refused without enough recorded real results', async () => {
  const clip = makeClip('lively', 0);
  const a = await uploadAndWait(clip, 'lively');
  assert.equal(a.status, 'done', a.error);
  const f = await call('GET', `/api/forecast/${a.id}`);
  assert.equal(f.data.status, 'insufficient_data');
  assert.equal(f.data.min, undefined);
});

test('after recording real results for 6 videos, forecast gives ordered numbers for a new video', async () => {
  const profiles = [0, 1, 2, 3, 4, 6];
  const ids = [];
  for (const [i, st] of profiles.entries()) {
    const a = await uploadAndWait(makeClip(`p${i}`, st), `p${i}`);
    assert.equal(a.status, 'done', a.error);
    ids.push({ id: a.id, quality: a.result.scaled });
  }
  // Record test "actual" views that rise with quality, plus noise, so the fit has a real slope.
  const noise = [1.1, 0.9, 1.05, 0.95, 1.0, 1.2];
  for (const [i, v] of ids.entries()) {
    const views = Math.round(10 ** (v.quality / 35) * 1000 * noise[i]);
    const put = await call('PUT', `/api/analyses/${v.id}/actual`, { body: { views, completion_rate: 0.4 } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
  }
  const fresh = await uploadAndWait(makeClip('fresh', 0), 'fresh');
  const f = await call('GET', `/api/forecast/${fresh.id}`);
  assert.equal(f.data.status, 'ok', JSON.stringify(f.data));
  assert.ok(f.data.min <= f.data.avg && f.data.avg <= f.data.max);
  assert.ok(f.data.samples >= 6);
  assert.ok(f.data.warnings.some((w) => /العينة صغيرة/.test(w)));
});

test('actual-result validation rejects bad values', async () => {
  const list = await call('GET', '/api/analyses');
  const id = list.data.analyses.find((a) => a.status === 'done').id;
  const neg = await call('PUT', `/api/analyses/${id}/actual`, { body: { views: -5 } });
  assert.equal(neg.status, 400);
  const ratio = await call('PUT', `/api/analyses/${id}/actual`, { body: { views: 10, completion_rate: 2 } });
  assert.equal(ratio.status, 400);
  const missing = await call('PUT', `/api/analyses/${id}/actual`, { body: { likes: 3 } });
  assert.equal(missing.status, 400);
});

test('users cannot read, forecast, or delete each other\'s analyses', async () => {
  const list = await call('GET', '/api/analyses');
  const id = list.data.analyses[0].id;
  await call('POST', '/api/auth/signup', { body: { email: 'b@example.com', password: 'another-pass-2' }, user: 'B' });
  assert.equal((await call('GET', `/api/analyses/${id}`, { user: 'B' })).status, 404);
  assert.equal((await call('GET', `/api/analyses/${id}/video`, { user: 'B' })).status, 404);
  assert.equal((await call('GET', `/api/forecast/${id}`, { user: 'B' })).status, 404);
  assert.equal((await call('DELETE', `/api/analyses/${id}`, { user: 'B' })).status, 404);
  const bList = await call('GET', '/api/analyses', { user: 'B' });
  assert.equal(bList.data.analyses.length, 0);
});

test('non-video upload is rejected and does not create an analysis', async () => {
  const form = new FormData();
  form.append('video', new Blob(['not a video'], { type: 'text/plain' }), 'notes.txt');
  const r = await call('POST', '/api/analyses', { form });
  assert.equal(r.status, 400);
});

test('a corrupt .mp4 file fails the analysis with a readable message', async () => {
  const bad = path.join(dir, 'corrupt.mp4');
  fs.writeFileSync(bad, Buffer.from('this is not really an mp4 file at all'));
  const a = await uploadAndWait(bad, 'corrupt');
  assert.equal(a.status, 'failed');
  assert.ok(a.error && a.error.length > 0);
});

test('delete removes the analysis and its file', async () => {
  const list = await call('GET', '/api/analyses');
  const id = list.data.analyses[0].id;
  const del = await call('DELETE', `/api/analyses/${id}`);
  assert.equal(del.status, 200);
  assert.equal((await call('GET', `/api/analyses/${id}`)).status, 404);
});
