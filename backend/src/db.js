// node:sqlite is built into Node >=22.13, no native dep to compile.
import { DatabaseSync } from 'node:sqlite';

export const db = new DatabaseSync(process.env.DB_PATH || 'data.db');

db.exec(`
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  slug TEXT, name TEXT, source TEXT, source_type TEXT,
  installs INTEGER DEFAULT 0, install_url TEXT, url TEXT, is_duplicate INTEGER DEFAULT 0,
  readme TEXT, audits_json TEXT, synced_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_skills_installs ON skills(installs DESC);
`);

const upsert = db.prepare(`
INSERT INTO skills (id, slug, name, source, source_type, installs, install_url, url, is_duplicate, synced_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, name=excluded.name, source=excluded.source,
  source_type=excluded.source_type, installs=excluded.installs, install_url=excluded.install_url,
  url=excluded.url, is_duplicate=excluded.is_duplicate, synced_at=excluded.synced_at`);

export function upsertSkill(s) {
  upsert.run(s.id, s.slug, s.name, s.source, s.sourceType, s.installs ?? 0,
    s.installUrl ?? null, s.url, s.isDuplicate ? 1 : 0, new Date().toISOString());
}

const setDetail = db.prepare('UPDATE skills SET readme = ?, audits_json = ? WHERE id = ?');
export const saveDetail = (id, readme, audits) => setDetail.run(readme, audits ? JSON.stringify(audits) : null, id);
