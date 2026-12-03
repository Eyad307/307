// X3O7A ANALYZER HTTP server: auth, uploads, analysis status, results, actual-result entry, forecasts.
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createAuth, httpError, safeDecode } from './auth.js';
import { enqueueAnalysis } from './analyze.js';
import { forecastViews } from './forecast.js';
import { aiEnabled } from './ai.js';
import { LIMITS } from './media.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB || 200) * 1024 * 1024;
const ALLOWED_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm']);

export function createApp({ dataDir = DATA_DIR } = {}) {
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = openDb(path.join(dataDir, 'x3o7a.sqlite'));
  const auth = createAuth(db);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    next();
  });

  // Simple in-memory limiter for login/signup: 20 attempts per IP per 15 minutes.
  const attempts = new Map();
  function limitAuth(req, res, next) {
    const key = req.ip;
    const now = Date.now();
    const entry = attempts.get(key) || { count: 0, resetAt: now + 15 * 60_000 };
    if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + 15 * 60_000; }
    entry.count++;
    attempts.set(key, entry);
    if (entry.count > 20) return res.status(429).json({ error: 'محاولات كثيرة، حاول لاحقًا' });
    next();
  }

  const cookieOpts = () => ({
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.COOKIE_SECURE === '1',
    path: '/',
    maxAge: auth.SESSION_MS,
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, aiEnabled: aiEnabled(), limits: { maxDurationSec: LIMITS.maxDurationSec, maxUploadMb: MAX_UPLOAD_BYTES / 1048576 } });
  });

  app.post('/api/auth/signup', limitAuth, wrap(async (req, res) => {
    const { user, token } = await auth.signup(req.body?.email, req.body?.password);
    res.cookie(auth.COOKIE, token, cookieOpts()).status(201).json({ user });
  }));

  app.post('/api/auth/login', limitAuth, wrap(async (req, res) => {
    const { user, token } = await auth.login(req.body?.email, req.body?.password);
    res.cookie(auth.COOKIE, token, cookieOpts()).json({ user });
  }));

  app.post('/api/auth/logout', (req, res) => {
    const token = parseCookie(req.headers.cookie, auth.COOKIE);
    auth.logout(token);
    res.clearCookie(auth.COOKIE, { path: '/' }).json({ ok: true });
  });

  app.get('/api/me', auth.requireUser, (req, res) => res.json({ user: req.user }));

  // ---- Analyses ----
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        const dir = path.join(dataDir, 'uploads', req.user.id);
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase()),
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) return cb(httpError(400, 'صيغة الفيديو غير مدعومة (mp4, mov, m4v, webm)'));
      cb(null, true);
    },
  });

  app.post('/api/analyses', auth.requireUser, upload.single('video'), wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'لم يتم إرسال ملف فيديو');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const title = String(req.body?.title || path.parse(req.file.originalname).name).trim().slice(0, 120) || 'بدون عنوان';
    db.prepare(`INSERT INTO analyses (id, user_id, title, original_name, file_path, status, stage, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'queued', 'في الانتظار', ?, ?)`).run(
      id, req.user.id, title, req.file.originalname.slice(0, 200), req.file.path, now, now);
    enqueueAnalysis(db, id, dataDir);
    res.status(202).json({ id, status: 'queued' });
  }));

  app.get('/api/analyses', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT a.id, a.title, a.status, a.stage, a.error, a.created_at, a.media_json, a.result_json,
        r.views, r.avg_watch_seconds, r.completion_rate
      FROM analyses a LEFT JOIN actual_results r ON r.analysis_id = a.id
      WHERE a.user_id = ? ORDER BY a.created_at DESC LIMIT 200`).all(req.user.id);
    res.json({ analyses: rows.map(summaryRow) });
  });

  app.get('/api/analyses/:id', auth.requireUser, (req, res) => {
    const row = ownRow(req);
    const actual = db.prepare('SELECT * FROM actual_results WHERE analysis_id = ?').get(row.id) || null;
    res.json({
      id: row.id,
      title: row.title,
      status: row.status,
      stage: row.stage,
      error: row.error,
      createdAt: row.created_at,
      media: parseJson(row.media_json),
      result: parseJson(row.result_json),
      ai: parseJson(row.ai_json),
      actual: actual ? actualToApi(actual) : null,
    });
  });

  app.get('/api/analyses/:id/video', auth.requireUser, (req, res) => {
    const row = ownRow(req);
    if (!fs.existsSync(row.file_path)) return res.status(404).json({ error: 'الملف غير موجود' });
    res.sendFile(path.resolve(row.file_path));
  });

  app.delete('/api/analyses/:id', auth.requireUser, (req, res) => {
    const row = ownRow(req);
    if (row.status === 'processing') return res.status(409).json({ error: 'لا يمكن الحذف أثناء التحليل' });
    db.prepare('DELETE FROM analyses WHERE id = ?').run(row.id);
    fs.rmSync(row.file_path, { force: true });
    res.json({ ok: true });
  });

  // Record real platform numbers for a published video. Values are validated and stored as given.
  app.put('/api/analyses/:id/actual', auth.requireUser, (req, res) => {
    const row = ownRow(req);
    const b = req.body || {};
    const ints = ['views', 'likes', 'comments', 'shares', 'saves', 'new_followers'];
    const ratios = ['completion_rate', 'retention_1s', 'retention_3s', 'retention_5s'];
    const values = {};
    for (const k of ints) values[k] = optionalNumber(b[k], k, 0, 1e12, true);
    values.avg_watch_seconds = optionalNumber(b.avg_watch_seconds, 'avg_watch_seconds', 0, 3600, false);
    for (const k of ratios) {
      const v = optionalNumber(b[k], k, 0, 1, false);
      values[k] = v == null ? null : v;
    }
    if (values.views == null) return res.status(400).json({ error: 'عدد المشاهدات الفعلي مطلوب' });
    db.prepare(`INSERT INTO actual_results (analysis_id, views, avg_watch_seconds, completion_rate, retention_1s, retention_3s, retention_5s,
        likes, comments, shares, saves, new_followers, recorded_at)
      VALUES (@analysis_id, @views, @avg_watch_seconds, @completion_rate, @retention_1s, @retention_3s, @retention_5s,
        @likes, @comments, @shares, @saves, @new_followers, @recorded_at)
      ON CONFLICT(analysis_id) DO UPDATE SET views=excluded.views, avg_watch_seconds=excluded.avg_watch_seconds,
        completion_rate=excluded.completion_rate, retention_1s=excluded.retention_1s, retention_3s=excluded.retention_3s,
        retention_5s=excluded.retention_5s, likes=excluded.likes, comments=excluded.comments, shares=excluded.shares,
        saves=excluded.saves, new_followers=excluded.new_followers, recorded_at=excluded.recorded_at`)
      .run({ analysis_id: row.id, ...values, recorded_at: new Date().toISOString() });
    res.json({ ok: true });
  });

  // ---- Forecast and dashboard (only this user's data) ----
  app.get('/api/forecast/:id', auth.requireUser, (req, res) => {
    const row = ownRow(req);
    const result = parseJson(row.result_json);
    if (row.status !== 'done' || !result) return res.status(409).json({ error: 'التحليل لم يكتمل بعد' });
    const history = db.prepare(`SELECT a.result_json, r.views FROM analyses a
      JOIN actual_results r ON r.analysis_id = a.id
      WHERE a.user_id = ? AND a.status = 'done' AND a.id != ?`).all(req.user.id, row.id)
      .map((h) => ({ quality: parseJson(h.result_json)?.scaled, views: h.views }));
    res.json(forecastViews(history, { quality: result.scaled }));
  });

  app.get('/api/dashboard', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT a.id, a.title, a.status, a.result_json, a.created_at, r.views, r.completion_rate
      FROM analyses a LEFT JOIN actual_results r ON r.analysis_id = a.id
      WHERE a.user_id = ? AND a.status = 'done' ORDER BY a.created_at DESC`).all(req.user.id);
    const scored = rows.map((r) => ({ id: r.id, title: r.title, scaled: parseJson(r.result_json)?.scaled, grade: parseJson(r.result_json)?.grade, views: r.views, completion: r.completion_rate, createdAt: r.created_at }));
    const withActual = scored.filter((r) => r.views != null);
    const avgScore = scored.length ? round(scored.reduce((a, r) => a + r.scaled, 0) / scored.length, 1) : null;
    res.json({
      analysesDone: scored.length,
      withActualResults: withActual.length,
      averageScore: avgScore,
      best: scored.reduce((b, r) => (b == null || r.scaled > b.scaled ? r : b), null),
      recent: scored.slice(0, 10),
    });
  });

  // Serve the SPA.
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', fallthrough: true }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'غير موجود' }));

  // Error handler (JSON for the API).
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `حجم الملف يتجاوز ${MAX_UPLOAD_BYTES / 1048576} ميغابايت` : 'خطأ في رفع الملف';
      return res.status(413).json({ error: msg });
    }
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'حدث خطأ داخلي' : err.message });
  });

  // Mark analyses left "processing"/"queued" by a previous crash as failed.
  db.prepare(`UPDATE analyses SET status = 'failed', stage = 'فشل', error = 'انقطع الخادم أثناء التحليل', updated_at = ?
    WHERE status IN ('queued', 'processing')`).run(new Date().toISOString());

  return { app, db };

  function ownRow(req) {
    const row = db.prepare('SELECT * FROM analyses WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) throw httpError(404, 'التحليل غير موجود');
    return row;
  }
}

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function parseCookie(header, name) {
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return safeDecode(part.slice(i + 1).trim());
  }
  return null;
}

function parseJson(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

function summaryRow(r) {
  const media = parseJson(r.media_json);
  const result = parseJson(r.result_json);
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    stage: r.stage,
    error: r.error,
    createdAt: r.created_at,
    durationSec: media?.durationSec ?? null,
    scaled: result?.scaled ?? null,
    grade: result?.grade ?? null,
    partial: result?.partial ?? null,
    actualViews: r.views ?? null,
  };
}

function actualToApi(a) {
  return {
    views: a.views,
    avgWatchSeconds: a.avg_watch_seconds,
    completionRate: a.completion_rate,
    retention1s: a.retention_1s,
    retention3s: a.retention_3s,
    retention5s: a.retention_5s,
    likes: a.likes,
    comments: a.comments,
    shares: a.shares,
    saves: a.saves,
    newFollowers: a.new_followers,
    recordedAt: a.recorded_at,
  };
}

function optionalNumber(v, name, min, max, integer) {
  if (v === undefined || v === null || v === '') return null;
  // Accept only JSON numbers or numeric strings; arrays and objects must not coerce to numbers.
  if (typeof v !== 'number' && typeof v !== 'string') throw httpError(400, `قيمة غير صالحة في الحقل ${name}`);
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw httpError(400, `قيمة غير صالحة في الحقل ${name}`);
  }
  return n;
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

// Start when run directly: node src/server.js
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const { app } = createApp();
  app.listen(port, () => console.log(`X3O7A ANALYZER listening on http://localhost:${port}`));
}
