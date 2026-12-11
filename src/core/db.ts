import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CURRENT_SCHEMA_VERSION = 4;

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id               TEXT PRIMARY KEY,
  path             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  summary          TEXT NOT NULL DEFAULT '',
  current_focus    TEXT NOT NULL DEFAULT '',
  tech_stack       TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id                     TEXT PRIMARY KEY,
  workspace_id           TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL CHECK (kind IN ('decision','note','convention','gotcha','milestone')),
  title                  TEXT NOT NULL,
  content                TEXT NOT NULL,
  rationale              TEXT NOT NULL DEFAULT '',
  tags                   TEXT NOT NULL DEFAULT '[]',
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','archived')),
  superseded_by          TEXT REFERENCES memories(id) ON DELETE SET NULL,
  pinned                 INTEGER NOT NULL DEFAULT 0,
  source_conversation_id TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_workspace_status
  ON memories(workspace_id, status, pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS tasks (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title                 TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  status                TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done')),
  priority              TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  owner_conversation_id TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_workspace_status
  ON tasks(workspace_id, status, priority, updated_at DESC);

CREATE TABLE IF NOT EXISTS session_handoffs (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id TEXT,
  title           TEXT NOT NULL,
  summary         TEXT NOT NULL,
  files_touched   TEXT NOT NULL DEFAULT '[]',
  next_steps      TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_handoffs_workspace_created
  ON session_handoffs(workspace_id, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  title,
  content,
  rationale,
  tags,
  content='memories',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, content, rationale, tags)
  VALUES (new.rowid, new.title, new.content, new.rationale, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content, rationale, tags)
  VALUES ('delete', old.rowid, old.title, old.content, old.rationale, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content, rationale, tags)
  VALUES ('delete', old.rowid, old.title, old.content, old.rationale, old.tags);
  INSERT INTO memories_fts(rowid, title, content, rationale, tags)
  VALUES (new.rowid, new.title, new.content, new.rationale, new.tags);
END;

CREATE VIRTUAL TABLE IF NOT EXISTS handoffs_fts USING fts5(
  title,
  summary,
  files_touched,
  next_steps,
  content='session_handoffs',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS handoffs_ai AFTER INSERT ON session_handoffs BEGIN
  INSERT INTO handoffs_fts(rowid, title, summary, files_touched, next_steps)
  VALUES (new.rowid, new.title, new.summary, new.files_touched, new.next_steps);
END;

CREATE TRIGGER IF NOT EXISTS handoffs_ad AFTER DELETE ON session_handoffs BEGIN
  INSERT INTO handoffs_fts(handoffs_fts, rowid, title, summary, files_touched, next_steps)
  VALUES ('delete', old.rowid, old.title, old.summary, old.files_touched, old.next_steps);
END;

CREATE TRIGGER IF NOT EXISTS handoffs_au AFTER UPDATE ON session_handoffs BEGIN
  INSERT INTO handoffs_fts(handoffs_fts, rowid, title, summary, files_touched, next_steps)
  VALUES ('delete', old.rowid, old.title, old.summary, old.files_touched, old.next_steps);
  INSERT INTO handoffs_fts(rowid, title, summary, files_touched, next_steps)
  VALUES (new.rowid, new.title, new.summary, new.files_touched, new.next_steps);
END;
`;

const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS conversation_sync (
  conversation_id TEXT NOT NULL,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  last_synced_at  TEXT NOT NULL,
  PRIMARY KEY (conversation_id, workspace_id)
);
`;

const SCHEMA_V3_SQL = `
CREATE TABLE IF NOT EXISTS recent_activity (
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  file_path       TEXT NOT NULL,
  action          TEXT NOT NULL CHECK (action IN ('write', 'edit')),
  touched_at      TEXT NOT NULL,
  PRIMARY KEY (workspace_id, conversation_id, file_path)
);

CREATE INDEX IF NOT EXISTS idx_recent_activity_workspace_time
  ON recent_activity(workspace_id, touched_at DESC);
`;

export function openMemoryDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  applyMigrations(db);
  return db;
}

function applyMigrations(db: DatabaseSync): void {
  const hasVersionTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'")
    .get();

  let version = 0;
  if (hasVersionTable) {
    const row = db
      .prepare('SELECT MAX(version) AS v FROM schema_version')
      .get() as { v: number | null } | undefined;
    version = row?.v ?? 0;
  }

  if (version < CURRENT_SCHEMA_VERSION) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      if (version < 1) {
        db.exec(SCHEMA_V1_SQL);
      }
      if (version < 2) {
        db.exec(SCHEMA_V2_SQL);
      }
      if (version < 3) {
        db.exec(SCHEMA_V3_SQL);
      }
      if (version < 4) {
        const cols = db.prepare('PRAGMA table_info(workspaces)').all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === 'additional_paths')) {
          db.exec("ALTER TABLE workspaces ADD COLUMN additional_paths TEXT NOT NULL DEFAULT '[]';");
        }
      }
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(
        CURRENT_SCHEMA_VERSION,
        new Date().toISOString(),
      );
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}
