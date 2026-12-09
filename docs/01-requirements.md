# 01 — Requirements

## 1. Why

Two goals, both in v1:

1. **Discovery** — Puku users find and install third-party skills (skills.sh,
   public GitHub) from one marketplace inside the app.
2. **Portability** — a user's skills (installed and self-made) follow their
   account across Cowork, Code, Desktop Chat and Web Chat.

Side goal: built-in skills (`docx`, `pptx`, `xlsx`, `pdf`, `slides`) are
served from the cloud so they update without an app release. App-size saving
is small (skills dir is ~4.8 MB vs ~853 MB VM rootfs) — the real win is
release independence.

## 2. Actors

| Actor | Description |
|-------|-------------|
| User | Signed-in Puku account (JWT from `chat.api` auth) |
| Agent | puku-cli inside Cowork VM / Code host, or Chat worker agent loop, acting for the user |
| Admin | Puku staff signed in to the **admin panel through Cloudflare Access** (Access team `poridhi`). Reviews submissions, adds curated skills, runs seed/sync. No in-app RBAC in v1: anyone the Access policy admits is a full admin (ADR-010). |
| Sync job | Scheduled ingestion from skills.sh and known GitHub sources |

## 3. Skill kinds

| Kind | Visibility | Origin | In marketplace? | Library entry holds |
|------|-----------|--------|-----------------|---------------------|
| **Built-in** | All accounts, default on, can be muted/disabled (content read-only) | Puku-curated pack | Listed as "Built-in" | Only prefs (enabled/muted) |
| **Marketplace** | Public once `published` | skills.sh sync, approved GitHub submission | Yes | Pointer: skill + pinned version |
| **Curated** | Public once `published` | Added by an admin in the admin panel (upload or GitHub URL) | Yes, badge "Puku pick" | Pointer: skill + pinned version |
| **Unverified submission** | Submitter only | Public GitHub URL added from composer | No (until approved) | Pointer: skill + version |
| **Personal** | Owner only, **never** public | Created locally (user or agent), explicitly saved to cloud | **Never** | The files (revisions) |
| **Local-only** | Device only | Created locally, not saved to cloud | n/a — service never sees it | — |

## 4. Functional requirements

### Marketplace
- **F1** Browse, search (full-text name/description/tags), filter (source,
  tag, verified), sort (popular, new). Detail view: rendered `SKILL.md`, file
  list, source repo + commit, **licence** (SPDX id or "none detected"),
  install count, verification status, versions. Skills with no/restrictive
  licence are accepted and labelled, not rejected. *(owner call)*
- **F2** Scheduled sync from skills.sh API and registered GitHub sources →
  validation → metadata in D1, files snapshotted in R2.
- **F3** Every marketplace skill version is **immutable**: pinned to source
  commit + content SHA-256. Re-sync with changed content creates a new version.

### User library & history
- **F4** Install / uninstall / delete are recorded per user. Removed entries
  stay as history with timestamps and can be re-installed ("sync later").
- **F5** Every client syncs from the library: install on one device → offered
  on the others and usable in Chat.
- **F6** Enable/disable per skill per account (replaces today's KV prefs;
  mute semantics preserved for Chat). Account value is authoritative: a
  toggle on any client is written to the server (queued if offline, last
  write wins) and pulled by the others; the local manifest `enabled` becomes
  a cache of it. Local-only skills keep a local-only toggle. *(design call)*
- **F6a** Built-in content is read-only. "Customize" copies a built-in into a
  new personal skill (new id, e.g. `pptx-custom`); cloud updates never touch
  the copy. *(design call)*
- **F7** Installed marketplace skills stay on their pinned version; client
  shows "update available" when a newer published version exists. User
  updates explicitly.

### Personal skills
- **F8** Local skills remain local by default. "Save to cloud" uploads the
  skill privately to the account. Later local edits are **not** auto-uploaded:
  the skill shows a "changed locally" badge and the user presses **Sync**.
  Agent-created skills never upload without the user's action. *(owner call)*
- **F9** Cowork, Code, Desktop Chat and Web Chat can read **and edit**
  personal skills. Concurrent edits: **last write wins**; every write is a new
  revision, previous revisions retrievable.
- **F8a** Trust warning. Every screen that creates, uploads or saves a custom
  (personal) skill shows this note above the confirm button:
  > ⚠️ Only upload plugins you trust, because Puku doesn't control what they do.

  The same note shows on the first use of an unverified submission in the
  Code tab (host-native, no VM).
- **F9a** Cross-client script safety (fixes audit B1). A personal-skill
  revision written by Chat or Web (`client = chat | web`) that changes any
  non-Markdown file (scripts, config) is **not auto-pulled** into Cowork or
  Code. The client shows "changed in Chat — review" with a file diff; the
  user accepts or keeps the local revision. Markdown-only revisions
  auto-pull as before. Chat's personal-edit tool may edit `.md` files only
  in v1; script edits come from Cowork/Code, where the user sees them.
- **F10** Personal skills never appear in marketplace search or to other users.

### Composer add ("add skill X" in Code/Cowork composer)
- **F11** Resolve against marketplace first (canonical skill key from the
  URL, then name search). Match → install as marketplace skill. No personal
  copy.
- **F11a** One skill, one listing. Every public skill has a **canonical
  key** derived from where it lives, not from who added it:
  `gh:{owner}/{repo}:{name}` (owner/repo lower-cased, `name` from
  `SKILL.md` frontmatter, lower-cased). The key is unique in the database.
  A second user adding the same skill (any URL form: `tree/main/...`,
  `blob/...`, `.git`, different case, a skills.sh link) gets the existing
  skill installed, never a second listing. A fork whose content hash
  matches an already-published skill is flagged `duplicate_of` for the
  admin and not published separately.
- **F12** No match + public GitHub URL → create **submission**: fetch,
  validate, snapshot, status `pending_review`, auto-installed for submitter
  and **usable immediately by submitter only** (Cowork, Code and Chat,
  including script execution).
- **F13** No match + not public GitHub → agent may create a local skill as
  today (outside this service).

### Admin panel (behind Cloudflare Access, design: [04](./04-admin-panel-and-seeding.md))
- **F14** Review queue: list pending submissions (any user's public GitHub
  skill), inspect files and diff vs previous version, see validation and
  skills.sh audit results, approve or reject with reason. Approve →
  `published`, visible to all. Reject → submitter sees the reason in the
  app (Skills page badge + detail), stays usable to submitter as unverified
  (ADR-007).
- **F14a** Curated skills: admin adds a skill directly to the marketplace,
  by uploading a `.zip`/`.tgz` or giving a public GitHub URL. Same
  validation and canonical-key dedupe as F11a; publishes on admin confirm
  (the admin is the reviewer).
- **F14b** Takedown: unlist (hide from search) or revoke (disable on every
  client) any marketplace skill, with reason.
- **F14c** Sources: register / pause a GitHub repo or skills.sh owner as a
  sync source.
- **F15** Review pipeline has a pluggable **check** stage so an automated
  security audit can be added later without changing state model or API.
- **F17** Seed & sync panel: first-time seed (built-ins + a chosen scope of
  skills.sh), manual "sync now" per source, progress, pause/resume/cancel,
  error list and DLQ replay. Seeding is resumable and idempotent.
- **F18** Audit log: every admin action (review, curate, takedown, seed,
  source change) is stored with the Access email, time and reason.

### Built-ins
- **F16** Built-ins served from the service (existing `/v1/skills/*` pack
  endpoints keep working for Chat). Cowork keeps a bundled fallback copy in
  app resources and prefers the cloud version when newer.

## 5. Non-functional requirements

| ID | Requirement |
|----|-------------|
| **N1** Platform | Cloudflare only: Workers, D1, R2, KV, Queues, Cron Triggers. Extend `puku-skills-service`. |
| **N2** Auth | Users: reuse existing JWT forward to `${PUKU_API_URL}/auth/verify`; `sub` is owner. Admin: Cloudflare Access; the Worker **also verifies** the `Cf-Access-Jwt-Assertion` JWT (signature via team certs, `aud` = the env's Access app tag) on every `/v1/admin/*` request, so a bypass of the Access edge (workers.dev, preview URL) still fails. Never log tokens. Dev/staging/prod tokens don't cross. |
| **N3** Isolation | Personal + unverified skills readable only by owner — enforced server-side in every query and bundle download. |
| **N4** Limits | Per skill version: ≤ 5 MB unpacked, ≤ 200 files, ≤ 1 MB per file, UTF-8 text + extension allowlist, no symlinks, no `..`/absolute paths, portable file names (no case-insensitive collisions, no Windows reserved names, NFC-normalised, path ≤ 200 chars). Per user: ≤ 200 personal skills, ≤ 50 revisions kept per skill, **≤ 250 MB total personal storage** (oldest revisions pruned first). |
| **N5** Latency | Catalog/search p95 < 200 ms (KV/edge cache for list pages); library delta sync p95 < 300 ms. |
| **N6** Offline | Cowork/Code work fully offline with already-downloaded skills; built-ins via bundled fallback on first run. |
| **N7** Rate limits | skills.sh: 600 req/min per Vercel (team, project); we budget **≤ 300/min per environment** and read `X-RateLimit-Remaining` / `Retry-After`. skills.sh sends no ETags — change detection uses the detail `hash`. GitHub: fetched only on demand (user/admin adds a repo), no bulk crawl; optional read-only PAT (5k req/h; 60/h without), conditional requests where supported. GitHub App = future scope. Backoff on 429/503. |
| **N8** Durability | No user data loss on uninstall/delete (soft delete). Personal skill revisions retained (N4 cap). |
| **N9** Scale target (v1) | ≤ 100k marketplace skills, ≤ 50k users, ≤ 1M library rows — within single D1 DB. |
| **N10** Separable | Handlers (API, sync, ingest) share code only via a domain layer and talk only via D1/R2/Queues, so any can move to its own Worker without logic change (ADR-001). |
| **N11** Observability | Structured logs per request/job (no JWTs), sync run records in D1, Sentry for errors. |
| **N12** Compute isolation | Chat script execution of unverified/personal skills requires per-run isolated sandbox: no other users' data, no secrets in env, restricted egress. **Blocker for F12-in-Chat if compute can't guarantee it.** Owner: Chat team; sign-off needed before P5. |
| **N13** Environments | `staging` first, with a limited seed scope; `production` later with the full skills.sh seed. Each env has its own D1, R2 bucket, KV, Queues, Access app, Vercel relay project and secrets. No data is copied between envs — prod is seeded by the same pipeline (design [04 §5](./04-admin-panel-and-seeding.md)). |
| **N14** Privacy | Account deletion purges the user's `user_skills`, `personal_*` rows and R2 `personal/{sub}/` within 30 days. "Save to cloud" scans for secrets (API keys, private keys, tokens) and blocks upload until the user removes them or confirms. |
| **N15** Context budget | Clients inject at most **30 enabled skills' frontmatter** into the agent prompt, ranked by recent use; the rest are reachable through a skill-search tool. |
| **N16** Operability | D1 schema via `wrangler d1 migrations` only; D1 Time Travel (30-day point-in-time restore) is the backup; every secret listed in [04 §7](./04-admin-panel-and-seeding.md); Workers Paid plan required (CPU ms, Queues). |

## 6. Scope

### In v1
F1–F18, N1–N16, admin panel (review, curated skills, takedown, sources,
seed & sync) behind Cloudflare Access, Cowork + Code client integration.
Staging launch with a limited seed scope, then production full seed.

### Ownership split
| Area | Owner |
|------|-------|
| Skills service (API, sync, ingest, review), Cowork + Code clients | This team |
| `puku-chat-worker`, Desktop/Web Chat UI, compute sandbox isolation (N12) | Chat team |
| Integration contract + migration of Chat onto this API (§13 of system design) | This team writes and supports; Chat team implements |

### Out of v1 (later)
- Automated security audit (slot exists — F15)
- Sharing personal skills with other users / teams; publishing personal skills
- Private GitHub repos, GitLab, other hosts
- Paid skills, ratings, reviews, comments
- Author accounts / author-side publishing dashboard
- Conflict detection / merge for personal skills (LWW only)
- RBAC inside the admin panel (Access policy is the only gate)
- Org / tenant policy (e.g. an enterprise admin disables third-party skills)
- Skills with binary files (images, fonts, templates) — rejected by ADR-013

### Anti-goals (fail even if it "works")
- A user's personal or unverified skill visible to anyone else.
- Uninstall/delete that destroys history.
- Cowork unusable offline or on first run without network.
- Marketplace version silently changing under an installed user.
- The same public skill listed twice in the marketplace.
- A revoked skill still enabled on any client after its next sync.

## 7. Open questions and assumptions

| # | Item | Owner | Needed by |
|---|------|-------|-----------|
| Q1 | Is "staging" the existing `env.dev` deployment (`skills.api.dev.puku.sh`, `chat.api.dev` auth) or a new `env.staging`? Design assumes **new `env.staging`** with its own bindings. | This team | P0 |
| Q2 | Skills admin UI: own Access app on `skills-admin[-staging].puku.sh` (assumed), or a section of the existing `puku-admin-panel`? API is the same either way. | This team | P4 |
| Q3 | Vercel team/project for the skills.sh relay (one project per env). | This team | P1 |
| Q4 | N12 compute isolation sign-off date. | Chat team | P5 |
| Q5 | Share of skills.sh skills rejected by ADR-013 (no binaries). Measure on the staging seed before the prod seed. | This team | Before prod seed |
| Q6 | Legal sign-off on redistributing third-party skill content from R2 (skills.sh terms defer to each repo's licence). | Product / legal | Prod seed |
