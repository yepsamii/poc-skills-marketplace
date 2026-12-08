import { fileURLToPath } from 'node:url';
import { db, upsertSkill, saveDetail } from './db.js';
import { api } from './skillsClient.js';

export async function sync() {
  const maxPages = Number(process.env.SYNC_MAX_PAGES || 2);
  const topN = Number(process.env.SYNC_DETAIL_TOP || 50);

  for (let page = 0; page < maxPages; page++) {
    const r = await api(`/skills?per_page=500&page=${page}`);
    r.data.forEach(upsertSkill);
    console.log(`sync: page ${page} -> ${r.data.length} skills`);
    if (!r.pagination.hasMore) break;
  }

  // Detail (SKILL.md) + audits only for top skills, to stay well under rate limit.
  const top = db.prepare('SELECT id FROM skills ORDER BY installs DESC LIMIT ?').all(topN);
  for (const { id } of top) {
    try {
      const d = await api(`/skills/${id}`);
      const readme = d?.files?.find((f) => /(^|\/)SKILL\.md$/i.test(f.path))?.contents ?? null;
      const a = await api(`/skills/audit/${id}`);
      saveDetail(id, readme, a?.audits ?? null);
    } catch (e) {
      console.warn(`sync: detail failed for ${id}: ${e.message}`);
      if (e.message.startsWith('401')) throw e;
    }
  }
  console.log('sync: done');
}

// `npm run sync` runs this file directly.
if (process.argv[1] === fileURLToPath(import.meta.url)) await sync().catch((e) => (console.error(e.message), process.exit(1)));
