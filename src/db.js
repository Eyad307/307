// SQLite storage using Node's built-in node:sqlite (no native build step).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analyses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      original_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      status TEXT NOT NULL,          -- queued | processing | done | failed
      stage TEXT,                    -- human-readable progress message
      error TEXT,
      media_json TEXT,               -- extracted facts from ffprobe
      signals_json TEXT,             -- per-second measured signals
      result_json TEXT,              -- scores, retention, errors, strengths, forecast inputs
      ai_json TEXT,                  -- optional AI per-second notes (null if unavailable)
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_analyses_user ON analyses(user_id, created_at);
    CREATE TABLE IF NOT EXISTS actual_results (
      analysis_id TEXT PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE,
      views INTEGER,
      avg_watch_seconds REAL,
      completion_rate REAL,          -- 0..1
      retention_1s REAL,             -- 0..1
      retention_3s REAL,
      retention_5s REAL,
      likes INTEGER,
      comments INTEGER,
      shares INTEGER,
      saves INTEGER,
      new_followers INTEGER,
      recorded_at TEXT NOT NULL
    );
  `);
  return db;
}
