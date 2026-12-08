import express from 'express';
import cors from 'cors';
import { db } from './db.js';
import { sync } from './sync.js';

const app = express();
app.use(cors({ origin: /^http:\/\/localhost:\d+$/ }));

const LIST_COLS = 'id, slug, name, source, source_type, installs, install_url, url, is_duplicate, audits_json, readme IS NOT NULL AS has_detail';

// Whitelisted audit filters (never interpolate user input into SQL).
const FILTERS = {
  audited: "audits_json IS NOT NULL AND audits_json != '[]'",
  warn: `audits_json LIKE '%"status":"warn"%'`,
  fail: `audits_json LIKE '%"status":"fail"%'`,
  unsynced: 'readme IS NULL',
};

const auditCounts = (json) => {
  if (!json) return null;
  const list = JSON.parse(json);
  if (!list.length) return null;
  const c = { pass: 0, warn: 0, fail: 0 };
  for (const a of list) if (a.status in c) c[a.status]++;
  return c;
};

app.get('/api/skills', (req, res) => {
  const q = `%${req.query.q || ''}%`;
  const limit = Math.min(Number(req.query.limit) || 24, 100);
  const offset = (Math.max(Number(req.query.page) || 0, 0)) * limit;
  const extra = FILTERS[req.query.filter] ? ` AND ${FILTERS[req.query.filter]}` : '';
  const dir = req.query.sort === 'asc' ? 'ASC' : 'DESC';
  const where = `WHERE (name LIKE ? OR source LIKE ?)${extra}`;
  const total = db.prepare(`SELECT COUNT(*) n FROM skills ${where}`).get(q, q).n;
  const rows = db.prepare(`SELECT ${LIST_COLS} FROM skills ${where} ORDER BY installs ${dir} LIMIT ? OFFSET ?`)
    .all(q, q, limit, offset);
  const data = rows.map(({ audits_json, has_detail, ...s }) => ({ ...s, has_detail: !!has_detail, audit: auditCounts(audits_json) }));
  res.json({ data, total, page: Number(req.query.page) || 0, limit });
});

// source is "owner/repo" or "domain.com", so match on the full id.
app.get('/api/skills/*id', (req, res) => {
  const id = [].concat(req.params.id).join('/');
  const row = db.prepare('SELECT * FROM skills WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json({ ...row, audits: row.audits_json ? JSON.parse(row.audits_json) : [], audits_json: undefined });
});

app.get('/api/stats', (_req, res) => {
  res.json(db.prepare('SELECT COUNT(*) total, MAX(synced_at) lastSynced FROM skills').get());
});

// Read-only for the FE; this only triggers a pull from skills.sh.
app.post('/api/sync', (_req, res) => {
  sync().catch((e) => console.error('sync failed:', e.message));
  res.status(202).json({ started: true });
});

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`backend on :${port}`);
  sync().catch((e) => console.error('initial sync failed:', e.message));
});
