# 04 — Admin Panel, skills.sh Relay and Seeding

Requirements: [01 §Admin panel](./01-requirements.md) (F14–F18, N13).
Architecture: [02](./02-system-design.md). Decisions: ADR-010, ADR-016 … ADR-020
in [03](./03-decisions.md).

## 1. Access (no RBAC)

| Item | Value |
|------|-------|
| Hostnames | `skills-admin-staging.puku.sh`, `skills-admin.puku.sh` (open Q2: or inside `puku-admin-panel`) |
| Cloudflare Access team | `poridhi` (`https://poridhi.cloudflareaccess.com`) |
| Access apps | One self-hosted app **per environment**; policy = allow Access group `skills-admins` (emails); session 24 h |
| Worker check | Every `/v1/admin/*` call: verify `Cf-Access-Jwt-Assertion` (RS256, JWKS `…/cdn-cgi/access/certs`, `iss` = team domain, `aud` = `ACCESS_AUD`), actor = `email` claim |
| Hardening | `workers_dev = false`, `preview_urls = false`; admin paths 404 on the public API host |
| Admin membership | Add/remove emails in the Cloudflare dashboard (Access group `skills-admins`). No in-app process. |
| Roles | None in v1. Every allowed email can do every action. Audit log records who did what. |

```ts
// src/api/admin/access.ts — sketch
import { createRemoteJWKSet, jwtVerify } from 'jose';
const jwks = createRemoteJWKSet(new URL(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
const { payload } = await jwtVerify(req.headers.get('cf-access-jwt-assertion') ?? '', jwks, {
  issuer: env.ACCESS_TEAM_DOMAIN,
  audience: env.ACCESS_AUD,
});
c.set('actor', payload.email as string); // else 403
```

The UI is a small static app served by the same Worker as **Workers static
assets** on the admin hostname; it calls `/v1/admin/*` on the same origin, so
the Access cookie covers both.

## 2. Screens

| Screen | Does | Req |
|--------|------|-----|
| Dashboard | Review backlog + oldest age, queue/DLQ depth, skills.sh calls/min + 429s, relay health, last sync per source | F18 |
| Review queue (own tab; this is the reviewer's worklist, no separate rota) | Pending submissions oldest first: file tree, `SKILL.md` render, diff vs last approved, validation result, skills.sh audit, licence, duplicate hint, submitter. **Approve** / **Reject (reason required)** | F14, F15 |
| Skills | Search all skills (any state, any author). Detail: versions, installs, checks. Actions: **Unlist**, **Restore**, **Revoke / take down** (reason; admin may remove any skill, no turnaround SLA), **Re-ingest** (ignore hash) | F14b |
| Add curated skill | GitHub URL or `.tgz` upload → same ingest + key dedupe; shows the F8a trust warning; badge "Puku pick" | F14a |
| Sources | List skills.sh / GitHub sources; enable/disable; edit `requireReview`, allowlist, topN; **Sync now** | F14c |
| Seed & sync | Start seed (scope), live progress, pause/resume/cancel, errors, retry failed, DLQ replay | F17 |
| Audit log | Filter by actor, action, target; before/after JSON | F18 |

Submitter sees a reject reason in the app's skill detail (from
`ingest_jobs` / `version_checks.details_json`).

## 3. Review flow

```mermaid
%%{init: {'theme':'base','themeVariables':{'actorBkg':'#F6C24A','actorTextColor':'#1a1a1a','actorBorder':'#b8901f','signalColor':'#306FC7','noteBkgColor':'#43938F','noteTextColor':'#ffffff'}}}%%
sequenceDiagram
  actor A as Admin
  participant CA as Cloudflare Access
  participant W as Worker /v1/admin
  participant D1
  A->>CA: open skills-admin.puku.sh (SSO)
  CA->>W: GET /v1/admin/reviews + Cf-Access-Jwt-Assertion
  W->>W: verify JWT (aud, iss, sig) → actor email
  W->>D1: versions pending_review
  A->>W: POST /versions/{versionId}/review approve
  W->>D1: version approved, skill published, source registered (requireReview), admin_audit
  W-->>A: 200
```

## 4. skills.sh relay (B2 fix)

**Problem.** skills.sh accepts only a **Vercel OIDC token** (no API keys).
The token is issued by Vercel to code running on Vercel; a Cloudflare Worker
cannot mint one, and a token copied from `vercel env pull` expires (hours),
so the PoC approach does not work in production.

**Fix.** A tiny Vercel Function per environment (`skills-relay-staging`,
`skills-relay-prod`) forwards allow-listed GET calls with its own OIDC token.

```ts
// Vercel: app/api/relay/[...path]/route.ts — sketch
import { getVercelOidcToken } from '@vercel/oidc';
import { timingSafeEqual } from 'node:crypto';
const ALLOW = /^\/api\/v1\/skills(\/|$)/;
const PASS = ['content-type', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

export async function GET(req: Request) {
  const got = Buffer.from(req.headers.get('x-relay-secret') ?? '');
  const want = Buffer.from(process.env.RELAY_SECRET!);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return new Response('no', { status: 401 });
  const u = new URL(req.url);
  const path = u.pathname.replace(/^\/api\/relay/, '');
  if (!ALLOW.test(path)) return new Response('no', { status: 404 });
  const r = await fetch(`https://skills.sh${path}${u.search}`, {
    headers: { Authorization: `Bearer ${await getVercelOidcToken()}` },
  });
  const h = new Headers();
  for (const k of PASS) if (r.headers.get(k)) h.set(k, r.headers.get(k)!);
  return new Response(r.body, { status: r.status, headers: h });
}
```

- Worker side: `RELAY_URL` var + `RELAY_SECRET` secret; client code = PoC
  `skillsClient.js` with base URL swapped and the header changed.
- Limits: skills.sh allows 600 req/min per (team, project). Each relay is
  its own project, so staging and prod do not share quota. Worker budget
  ≤ 300/min per env via the Rate Limiting binding; honour `Retry-After` on
  429 and back off on 503.
- Terms (skills.sh API docs): caching on our own infra is allowed; no
  scraping around rate limits; skill content stays under each repo's
  licence (ADR-014); takedowns via skills.sh contact page → admin revoke.
- Plan (ADR-024): `skills-relay-staging` on Vercel Hobby (validation only);
  `skills-relay-prod` on a Vercel **Pro** team before the full seed (Hobby is
  non-commercial). On 429 the seed ticker backs off and resumes in limited
  batches (§5.1).
- Health: Dashboard calls `/api/v1/skills/curated` through the relay every
  5 min; 401 → alert "relay OIDC broken".

## 5. Seeding

### 5.1 Mechanism (same for every scope)

```mermaid
%%{init: {'theme':'base','themeVariables':{'lineColor':'#306FC7'}}}%%
flowchart LR
  S[Admin: Start seed<br/>scope + limit<br/>only writes seed_run + 1 queue msg] --> P[Planner in queue consumer<br/>1 msg = 1 list page via relay<br/>per_page 500, by installs<br/>enqueues next page msg]
  P --> I[(seed_items<br/>planned)]
  T[Cron ticker every 1 min<br/>skip paused runs] -->|next 150 items| Q[(skills-ingest<br/>seed_item)]
  I --> T
  Q --> G[Ingest §6 of 02<br/>detail + audit = 2 calls]
  G --> R[seed_items done / skipped / failed]

  classDef svc fill:#306FC7,stroke:#1f4f94,color:#fff
  classDef store fill:#43938F,stroke:#2c6764,color:#fff
  classDef gate fill:#F6C24A,stroke:#b8901f,color:#1a1a1a
  class P,T,G svc
  class I,Q,R store
  class S gate
```

- **Background only (ADR-030)**: the admin request does no work except insert
  `seed_runs` (state `planning`) and enqueue one `seed_plan` message. Planning
  (list pages, write `seed_items`), the ticker and ingest all run in the
  Worker's `queue`/`scheduled` handlers, never in an HTTP request or the
  browser. Closing the tab, an admin-panel outage or a failed deploy of the
  panel does not stop a seed; progress is read from D1 when the panel is back.
  A `seed_plan` failure retries via the queue, then the DLQ (replay in the panel).
- **Ticker, not one big enqueue**: 150 items × 2 calls = 300 calls/min,
  matching the budget. Pause = ticker skips the run; resume = it picks up;
  cancel = remaining items `skipped`.
- **Idempotent and resumable**: `seed_items` PK `(seed_run_id, upstream_id)`;
  ingest dedupes by `skill_key` + `content_sha256`; hash unchanged → skip.
  Re-running a seed only fetches what changed.
- Skip rules: `isDuplicate=true`, unchanged hash, already revoked.
- Rate limit hit: ticker stops, cron continues the remaining `seed_items` in
  small batches after the window resets; full seed may take days.
- Every ingest job stores `seed_run_id`, so a bad run can be bulk-unlisted.

### 5.2 Staging — first seed (limited)

1. `wrangler d1 migrations apply skills-staging --remote --env staging`.
2. Deploy Worker (`--env staging`) and `skills-relay-staging`; set secrets (§7).
3. Smoke: `/v1/health` 200; admin host blocked without Access, works with
   it; Dashboard relay check green.
4. Seed **builtin** (CI pack already in R2) → `builtin:*` rows.
5. Seed **allowlist**: skills.sh `curated` endpoint + hand list, or
   **top 200** by installs (~400 calls, ~2 min).
6. Check: counts match, search works, install from Cowork/Code pointed at
   staging, invalid rate (open Q5 — share rejected by no-binaries rule).
7. Turn on staging cron with `topN=200`, daily.

### 5.3 Production — full seed (migration plan, at P4)

Preconditions: staging green for P0–P4, Q5 measured, Q6 legal sign-off,
Workers Paid, `skills-relay-prod` live, prod Access app live.

| Step | Scope | Calls | Time at 300/min |
|------|-------|-------|-----------------|
| 1 | Migrations + built-ins | – | minutes |
| 2 | Curated list | ~1k | ~4 min |
| 3 | Top 2,000 by installs | ~4k | ~14 min |
| — | **Clients cut over to prod** (marketplace useful now) | | |
| 4 | Rest of all-time list in 10k chunks | ~200k for 100k skills | ~11 h at full speed; days if the cap or Hobby limits bite |
| 5 | Switch to rolling refresh: top 2,000 daily, rest weekly | hash-skip keeps it small | |

- List paging: all-time view caps at a 100k-row window; anything past it
  is reached with `source=` listings for sources already seen. Re-check
  `total` before step 4.
- Order is by installs desc, so the useful head lands first.
- Size check: ~100k skills × small bundles (tens of KB) ≈ a few GB R2;
  D1 rows well under 10 GB.
- Rollback: seed is additive. Cancel the run; bulk-unlist by `seed_run_id`;
  worst case D1 Time Travel restore to the bookmark taken before step 1.
- Prod is never filled by copying staging (N13).

### 5.4 Manual sync

- **Sync now** per source (takes the source lease; a running cron exits).
- **Re-ingest** one skill, ignoring hash.
- **Retry failed** items of a seed run; **DLQ replay**.

## 6. Failure handling

| Failure | Behaviour |
|---------|-----------|
| skills.sh 429 | Honour `Retry-After`; ticker halves batch for 10 min |
| skills.sh 503 / relay down | Exponential backoff; after 5 tries → DLQ; Dashboard red |
| Relay 401 | Alert; ingest pauses (all skills.sh jobs would fail) |
| Item invalid | `seed_items.failed` + reason; bundle to `quarantine/` |
| Worker deploy mid-seed | Ticker resumes from `seed_items` state |
| Admin panel/website down or closed | No effect: seed runs from queue + cron. Pause/cancel needs the panel or `wrangler d1 execute` setting `seed_runs.state` (runbook 05 §4) |

## 7. Config and secrets (per environment)

| Name | Kind | Where |
|------|------|-------|
| `ACCESS_TEAM_DOMAIN` | var | Worker (`https://poridhi.cloudflareaccess.com`) |
| `ACCESS_AUD` | secret | Worker (per-env Access app AUD tag) |
| `RELAY_URL` | var | Worker |
| `RELAY_SECRET` | secret | Worker **and** Vercel relay |
| `BUNDLE_URL_HMAC_SECRET` | secret | Worker (ADR-011) |
| `GITHUB_PAT` | secret, optional | Worker (fine-grained, read-only, public repos) |
| `SENTRY_DSN` | secret | Worker, relay (Sentry project `skill-svc`) |
| Bindings `DB`, `BUCKET`, `KV`, `INGEST_QUEUE`, `RL_*`, `ASSETS` | binding | Worker, `-staging` suffix on staging |

Rotate `RELAY_SECRET` by accepting two values for one deploy, then dropping
the old one.
