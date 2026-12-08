import { useEffect, useRef, useState } from 'react';

const fmt = (n) => Intl.NumberFormat('en', { notation: 'compact' }).format(n);
const LIMIT = 24;
const FILTERS = [
  ['', 'All skills'],
  ['audited', 'Audited'],
  ['warn', 'Has warnings'],
  ['fail', 'Has failures'],
  ['unsynced', 'Not synced'],
];

// Query state lives in the hash so Back from a detail page restores the list.
const readParams = () => new URLSearchParams(location.hash.split('?')[1] || '');

const worst = (a) => (a.fail ? 'fail' : a.warn ? 'warn' : 'pass');

function AuditCell({ s }) {
  if (!s.audit) return <span className="muted">{s.has_detail ? 'No audits' : 'Not synced'}</span>;
  const total = s.audit.pass + s.audit.warn + s.audit.fail;
  return (
    <span title={`${s.audit.pass} pass, ${s.audit.warn} warn, ${s.audit.fail} fail`}>
      <span className={`badge ${worst(s.audit)}`}>{worst(s.audit)}</span>
      <span className="muted"> {s.audit.pass}/{total} pass</span>
    </span>
  );
}

export default function SkillList() {
  const p = readParams();
  const [q, setQ] = useState(p.get('q') || '');
  const [page, setPage] = useState(Number(p.get('page')) || 0);
  const [filter, setFilter] = useState(p.get('filter') || '');
  const [sort, setSort] = useState(p.get('sort') === 'asc' ? 'asc' : 'desc');
  const [res, setRes] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [tries, setTries] = useState(0);
  const input = useRef(null);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      const params = new URLSearchParams({ q, page, filter, sort, limit: LIMIT });
      fetch(`/api/skills?${params}`, { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Backend returned ${r.status}`))))
        .then((d) => { setRes(d); setErr(null); setLoading(false); })
        .catch((e) => { if (e.name !== 'AbortError') { setErr(e.message); setLoading(false); } });
    }, 200);
    const keep = new URLSearchParams();
    if (q) keep.set('q', q);
    if (page) keep.set('page', page);
    if (filter) keep.set('filter', filter);
    if (sort === 'asc') keep.set('sort', 'asc');
    history.replaceState(null, '', `#/${keep.size ? `?${keep}` : ''}`);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, page, filter, sort, tries]);

  // "/" focuses search, like most dashboards.
  useEffect(() => {
    const f = (e) => {
      if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, []);

  const change = (setter) => (v) => { setter(v); setPage(0); };
  const pages = res ? Math.ceil(res.total / LIMIT) : 0;
  const from = res && res.total ? page * LIMIT + 1 : 0;
  const to = res ? Math.min((page + 1) * LIMIT, res.total) : 0;

  const pager = res && pages > 1 && (
    <nav className="pager" aria-label="Pagination">
      <button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <span className="muted">Page {page + 1} of {pages}</span>
      <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
    </nav>
  );

  return (
    <>
      <div className="controls">
        <div className="searchwrap">
          <input
            ref={input} className="search" type="search" aria-label="Search skills by name or source"
            placeholder="Search by name or source (press / to focus)" value={q}
            onChange={(e) => change(setQ)(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && change(setQ)('')}
          />
          {q && <button className="clear" onClick={() => { change(setQ)(''); input.current.focus(); }}>Clear</button>}
        </div>
        <select aria-label="Filter by audit status" value={filter} onChange={(e) => change(setFilter)(e.target.value)}>
          {FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {err && (
        <div className="error" role="alert">
          <p>Can't reach the skills backend. {err}.</p>
          <button onClick={() => setTries(tries + 1)}>Retry</button>
        </div>
      )}

      {!res && !err && <p className="muted">Loading…</p>}
      {res && (
        <div aria-busy={loading} className={loading ? 'stale' : ''}>
          <p className="muted" role="status">
            {res.total ? `${from.toLocaleString()}–${to.toLocaleString()} of ${res.total.toLocaleString()} skills` : '0 skills'}
          </p>
          {res.data.length === 0 ? (
            <p className="empty">
              No skills match{q && <> “{q}”</>}{filter && ' this filter'}.{' '}
              <button className="link" onClick={() => { setQ(''); setFilter(''); setPage(0); }}>Reset search</button>
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Skill</th>
                  <th className="num" aria-sort={sort === 'asc' ? 'ascending' : 'descending'}>
                    <button className="sort" onClick={() => change(setSort)(sort === 'asc' ? 'desc' : 'asc')}>
                      Installs {sort === 'asc' ? '↑' : '↓'}
                    </button>
                  </th>
                  <th>Audit</th>
                </tr>
              </thead>
              <tbody>
                {res.data.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <a className="rowlink" href={`#/skill/${encodeURIComponent(s.id)}`}>{s.name}</a>
                      <div className="muted src">{s.source}</div>
                    </td>
                    <td className="num">{fmt(s.installs)}</td>
                    <td><AuditCell s={s} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pager}
        </div>
      )}
    </>
  );
}
