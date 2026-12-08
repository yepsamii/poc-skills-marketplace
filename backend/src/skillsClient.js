const BASE = 'https://skills.sh/api/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns parsed JSON, or null on 404. Retries 429/503 up to 3 times.
export async function api(path, tries = 3) {
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (!token) throw new Error('VERCEL_OIDC_TOKEN missing. Run: vercel env pull .env');
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (res.status === 401) throw new Error('401: OIDC token expired/invalid. Re-run: vercel env pull .env');
  if ((res.status === 429 || res.status === 503) && tries > 1) {
    await sleep((Number(res.headers.get('retry-after')) || 2) * 1000);
    return api(path, tries - 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${path}: ${await res.text()}`);
  return res.json();
}
