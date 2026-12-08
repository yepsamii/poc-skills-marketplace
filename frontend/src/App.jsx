import { useEffect, useRef, useState } from 'react';
import SkillList from './components/SkillList.jsx';
import SkillDetail from './components/SkillDetail.jsx';

// Hash routing: "#/?q=&page=" = list, "#/skill/<id>" = detail. No router dep needed.
const useHash = () => {
  const [h, setH] = useState(location.hash);
  useEffect(() => {
    const f = () => setH(location.hash);
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return h;
};

const ago = (iso) => {
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
};

export default function App() {
  const hash = useHash();
  const id = hash.startsWith('#/skill/') ? decodeURIComponent(hash.slice(8)) : null;
  const [synced, setSynced] = useState(null);
  const main = useRef(null);
  const first = useRef(true);

  useEffect(() => {
    fetch('/api/stats').then((r) => r.json()).then((s) => setSynced(s.lastSynced)).catch(() => {});
  }, []);

  // Route change: reset scroll, move focus to content, and give the page a title.
  useEffect(() => {
    if (!id) document.title = 'Skills Marketplace';
    if (first.current) { first.current = false; return; }
    scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [id]);

  return (
    <>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>Skip to content</a>
      <header className="top">
        <a href="#/" className="brand">Skills Marketplace</a>
        <span className="muted">
          Read-only mirror of skills.sh{synced && <> · synced {ago(synced)}</>}
        </span>
      </header>
      <main id="main" tabIndex={-1} ref={main}>{id ? <SkillDetail id={id} /> : <SkillList />}</main>
    </>
  );
}
