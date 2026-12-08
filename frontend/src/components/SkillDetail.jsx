import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';

// Demote readme headings so the page keeps a single h1 and a sane outline.
const demote = { h1: 'h3', h2: 'h4', h3: 'h5', h4: 'h6', h5: 'h6', h6: 'h6' };
const stripFrontmatter = (md) => md.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*(\r?\n|$)/, '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function Copy({ text }) {
  const [done, setDone] = useState(false);
  const copy = () => navigator.clipboard.writeText(text).then(() => {
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  });
  return (
    <>
      <button className="copy" onClick={copy}>{done ? 'Copied' : 'Copy'}</button>
      <span className="sr" role="status">{done ? 'Copied to clipboard' : ''}</span>
    </>
  );
}

export default function SkillDetail({ id }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    setS(null); setErr(null);
    const path = id.split('/').map(encodeURIComponent).join('/');
    fetch(`/api/skills/${path}`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? 'not_found' : `Backend returned ${r.status}`))))
      .then((d) => { setS(d); document.title = `${d.name} · Skills Marketplace`; })
      .catch((e) => { if (e.name !== 'AbortError') setErr(e.message); });
    return () => ac.abort();
  }, [id, tries]);

  const back = <a href="#/">← All skills</a>;

  if (err) {
    return (
      <>
        {back}
        <div className="error" role="alert">
          <p>{err === 'not_found' ? 'This skill is not in the mirror.' : `Can't load this skill. ${err}.`}</p>
          {err !== 'not_found' && <button onClick={() => setTries(tries + 1)}>Retry</button>}
        </div>
      </>
    );
  }
  if (!s) return <>{back}<p className="muted">Loading…</p></>;

  const count = (st) => s.audits.filter((a) => a.status === st).length;
  const cmd = s.install_url && `npx skills add ${s.install_url}`;

  return (
    <article>
      {back}
      <h1>{s.name}</h1>
      <p className="muted">
        {s.source} · {s.installs.toLocaleString()} installs · <a href={s.url} target="_blank" rel="noreferrer">View on skills.sh</a>
      </p>
      {cmd && (
        <div className="cmd">
          <code>{cmd}</code>
          <Copy text={cmd} />
        </div>
      )}

      <h2>Security audits</h2>
      {s.audits.length === 0 ? (
        <p className="muted">
          {s.readme ? 'No audits were returned for this skill.'
            : 'Detail not synced. Only the most-installed skills are synced with SKILL.md and audits.'}
        </p>
      ) : (
        <>
          <p className="verdict">
            <span className="badge pass">{count('pass')} pass</span>
            <span className="badge warn">{count('warn')} warn</span>
            <span className="badge fail">{count('fail')} fail</span>
          </p>
          <p className="muted">Status and risk level are as reported by each audit provider.</p>
          <ul className="audits">
            {s.audits.map((a) => (
              <li key={a.slug}>
                <span className={`badge ${a.status}`}>{a.status}</span> <strong>{a.provider}</strong>
                {a.riskLevel && !/^(none|safe)$/i.test(a.riskLevel) && <span className="muted"> · {cap(a.riskLevel)} risk</span>}
                {a.summary && <div className="muted">{a.summary}</div>}
              </li>
            ))}
          </ul>
        </>
      )}

      {s.readme && (
        <>
          <h2>SKILL.md</h2>
          <div className="readme"><Markdown components={demote}>{stripFrontmatter(s.readme)}</Markdown></div>
        </>
      )}
    </article>
  );
}
