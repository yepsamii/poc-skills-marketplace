# 03 — Decision Records

Format: context → decision → alternatives → consequences. Status of all:
**Accepted 2026-12-09** unless noted. "Owner call" = decided by product owner
in design discussion; "Design call" = proposed by design, open to change.

---

## ADR-001 Single Worker, three handlers, split-ready (Owner call)
**Context.** Whiteboard shows API Worker, Scheduled Sync Worker, Ingestion
as separate boxes. `puku-skills-service` already exists as one Worker.
**Decision.** Extend `puku-skills-service`: one Worker exporting `fetch`
(API), `scheduled` (sync planner), `queue` (ingest). Handlers share only
`src/domain`, communicate only via Queues/D1/R2.
**Alternatives.** (B) three Workers now — more deploy/config/auth duplication
for no current gain. (C) new marketplace service beside existing one — two
sources of truth for the user library.
**Consequences.** One deploy, one auth path. A bad deploy affects API + sync
together. Splitting later = new wrangler config, no logic change (§10).

## ADR-002 D1 metadata + FTS5, R2 bundles (required), Cache API (Design call)
**Context.** Need relational queries (library, history, reviews), text
search, and file storage. Whiteboard marked R2 optional.
**Decision.** D1 for all metadata and FTS5 search; R2 **required** for every
version/revision bundle; KV only for legacy prefs. *(Revised 2026-12-09:)*
search cache moves to the **Cache API** and rate limits to the **Rate
Limiting binding** — KV is eventually consistent and write-limited, wrong
for counters.
**Alternatives.** Files in D1 blobs (row-size limits, bloats DB); KV as
primary store (no queries); external Postgres (leaves Cloudflare).
**Consequences.** Single D1 limit (10 GB) ample for N9; sharding path in §10.

## ADR-003 Immutable, content-addressed versions (Design call)
**Context.** Users must never have a skill change silently; history and
re-install need exact content.
**Decision.** Version = source commit SHA (or skills.sh `hash` when ingested
from skills.sh `files[]`) + `content_sha256` of bundle. Never mutated. Same
hash for the same skill → no new version (`UNIQUE(skill_id,
content_sha256)`; the same content under another skill is allowed and
flagged `duplicate_of`). Version status (`checking → approved/rejected/
invalid`) is separate from the skill listing status.
**Consequences.** Cache bundles forever; clients verify hash; storage grows
with versions (acceptable: ≤ 5 MB each, dedupe by hash).

## ADR-004 One user library table with soft states (Owner call)
**Context.** Uninstall/delete must keep history and allow "sync later".
**Decision.** `user_skills(user_sub, skill_key)` covers built-in,
marketplace and personal; `status = installed | uninstalled | deleted`;
`(updated_at, rowid)` is the delta-sync cursor; every response also carries
an overlay for all installed rows (latest version, revoked, pack version),
because catalog changes do not touch `user_skills`. Install is idempotent;
`install_count` counts first installs only.
**Alternatives.** Separate tables per kind (clients merge three lists);
event log only (harder to query current state).
**Consequences.** One delta-sync endpoint for every client.

## ADR-005 Personal skills private, last-write-wins with revisions (Owner call)
**Context.** Personal skills sync across Cowork, Code, Chat, Web; all can edit.
**Decision.** Owner-only visibility, never in marketplace. Every write = new
revision; server receive time decides "latest". Keep last 50 revisions.
**Alternatives.** Conflict detection + user prompt (UI on every client);
single editing client (Chat couldn't edit).
**Upload trigger (owner call).** Manual: after the first "Save to cloud",
local edits show "changed locally"; user presses Sync. Agent-created skills
never upload automatically.
**Consequences.** Concurrent edits can overwrite; loser recoverable from
revisions. No file watcher / offline upload queue needed in Cowork.
**Amendment (B1, 2026-12-09).** Chat/Web may change only `*.md` files of a
personal skill (server 422 otherwise). Cowork/Code never auto-pull a
revision from Chat/Web that changes non-`.md` files; the user reviews a
diff first. Reason: Code runs skills host-native, so a prompt-injected Chat
edit could otherwise run on the user's machine. Every custom-skill create /
upload / save shows: *"Only upload plugins you trust, because Puku doesn't
control what they do."*

## ADR-006 Composer add resolves marketplace first; public GitHub → submission (Owner call)
**Context.** Users add skills from the Code/Cowork composer.
**Decision.** `resolve` by URL then name. Found → install marketplace skill.
Public GitHub not found → submission → `pending_review`, auto-installed for
submitter. Not GitHub/private → local creation as today. Never auto-create a
personal copy of a public skill.
**Consequences.** Marketplace grows from real usage; reviewer workload grows
with it (alert on 48 h backlog).

## ADR-007 Unverified skills usable immediately by submitter, incl. Chat scripts (Owner call)
**Context.** Waiting for review would break the composer flow.
**Decision.** Submitter can use an unverified skill right away in Cowork,
Code and Chat, **including script execution in Chat compute**. Nobody else
can see it until approved. Rejected skills remain usable by submitter
(marked rejected) unless revoked as malicious.
**Risk.** Unreviewed code runs on shared compute (Chat) and on the host
(Code tab — no VM). Mitigations: N12 per-run isolation is a **hard
prerequisite** for Chat scripts (P5 gated); Code tab shows a one-time
"unverified skill" warning; admin `revoke` disables everywhere.
**Rejected alternative.** Markdown-only in Chat until approved — safer,
declined by owner for UX.

## ADR-008 Built-ins from cloud with bundled fallback (Owner call)
**Context.** Skills dir is ~4.8 MB of an ~853 MB app; main value of cloud
built-ins is updating without a release. First run may be offline.
**Decision.** Keep shipping built-ins in app resources as fallback; cloud
version replaces it when newer. Built-ins are implicit in every library
(no row until user mutes/disables). Existing KV prefs read as fallback and
lazily migrated; key not renamed.
**Consequences.** Two copies to keep in sync (CI publishes the same pack to
R2 and the app build).

## ADR-009 Marketplace installs pinned; update on user action (Design call)
**Decision.** Installed marketplace skills stay on their version; clients
show "update available". Built-ins auto-update.
**Alternative.** Auto-update all — violates anti-goal "version silently
changing".

## ADR-010 User auth reuse; admin via Cloudflare Access, no RBAC (Owner call, revised 2026-12-09)
**Decision.** Users: keep JWT forward to `${PUKU_API_URL}/auth/verify`.
Admins: the admin panel and `/v1/admin/*` sit on their own hostname behind
**Cloudflare Access** (team `poridhi`), one Access app per environment. The
Worker also verifies `Cf-Access-Jwt-Assertion` (`jose`, JWKS, `aud`, `iss`)
and uses the `email` claim as actor. No roles: every allowed email can do
every admin action. `workers_dev` and preview URLs off.
**Alternatives.** `skills_admin` role from auth verify (auth service has no
roles yet); allowlist of `sub`s in a secret (ties admins to app accounts,
no SSO).
**Consequences.** Admin identity is an email, not a Puku `sub`, so the
service cannot stop an admin approving their own submission — accepted
risk, audit log shows it. RBAC later = Access groups per action, or map
emails to `sub`s.

## ADR-011 Signed bundle URLs for compute (Design call)
**Context.** Compute must fetch a user's private/unverified bundle without
holding the user's JWT.
**Decision.** `POST bundle-url` returns HMAC-signed URL (secret in Worker),
TTL 10 min, bound to `sub` + `content_sha256`.
**Alternative.** Forward JWT to compute — widens token exposure.

## ADR-012 Review gate only for composer submissions (Design call)
**Context.** Owner required human review for public GitHub submissions.
skills.sh sync and admin-registered sources were not discussed.
**Decision.** skills.sh sync, admin-registered GitHub sources and admin
curated adds publish after validation only (skills.sh audit data shown as an
informational check; audit `fail` or `riskLevel=critical` → review queue).
Composer submissions and their new versions require human review; an
approved submission's repo becomes a source with `requireReview=true` so
new versions are picked up and reviewed.
**Alternative.** Review everything — reviewer load of thousands of
skills.sh items; can be switched per source via `sources.config_json.requireReview`.

## ADR-013 Validation limits and file allowlist (Design call)
**Decision.** ≤ 5 MB unpacked, ≤ 200 files, ≤ 1 MB per file; UTF-8 text;
allowed extensions: `.md .txt .json .yaml .yml .toml .py .js .mjs .ts .sh
.html .css .xml .xsd .csv .svg`; no symlinks/hardlinks/absolute/`..` paths;
`SKILL.md` with `name` + `description` frontmatter required.
**Consequences.** Skills shipping images/binaries are rejected in v1
(built-in pack exempt — published by CI, not ingested).

## ADR-014 Licence recorded and shown, never blocking (Owner call)
**Context.** We snapshot third-party content into R2 and redistribute it.
**Decision.** Detect licence at ingest, store SPDX id or `NOASSERTION`, show
it on detail page. No-licence / restrictive repos are accepted.
**Alternative.** Reject at validation — shrinks catalog, declined.
**Consequences.** Legal exposure accepted; admin `unlisted`/`revoke` handles
takedown requests.

## ADR-015 Chat side owned by Chat team; this service owns the contract (Owner call)
**Decision.** Chat worker, Chat UIs and compute isolation are built by the
Chat team. This team publishes the integration contract (system design §13)
and keeps legacy endpoints until Chat migrates.
**Consequences.** P5 (Chat scripts) depends on Chat team delivering N12.

## ADR-016 skills.sh through a Vercel OIDC relay (Design call)
**Context.** skills.sh accepts only a Vercel OIDC token; a Cloudflare Worker
cannot mint one, and a pulled dev token expires within hours (B2).
**Decision.** One tiny Vercel Function per environment proxies an allowlist
of `GET /api/v1/skills*` paths, adds its own OIDC token, passes back
rate-limit headers. Worker → relay auth = shared `RELAY_SECRET`. Budget
≤ 300 req/min per environment (limit is 600 per Vercel project).
**Alternatives.** Run the whole sync on Vercel (splits ingestion across two
platforms); refresh a pulled token by hand (breaks every few hours); scrape
the site (prohibited by skills.sh terms).
**Consequences.** One extra deployable and secret per env; relay is
stateless and holds no Puku data. Detail: 04 §4.

## ADR-017 Canonical skill key, one listing per GitHub skill (Owner call)
**Decision.** `skill_key = gh:{owner}/{repo}:{name}` (lower-case, `name`
from `SKILL.md` frontmatter), `UNIQUE` in D1. All URL forms and skills.sh
items normalise to it before lookup; second submitter installs the existing
skill. Renames keep the old key as an alias. Forks with identical content
get `duplicate_of` and are hidden from search. Non-GitHub skills.sh items:
`ssh:{source}:{slug}`.
**Alternative.** Key on folder path — breaks when a folder moves; key on
content hash — every edit would be a new listing.
**Consequences.** Two skills in one repo with the same frontmatter `name`
collide → second is `invalid` (`duplicate_name_in_repo`).

## ADR-018 Admin panel in the same Worker as static assets (Design call)
**Decision.** Admin UI = Workers static assets on the admin hostname,
same Worker and D1 as the API, `/v1/admin/*` routes only on that host.
**Alternative.** Separate Worker / Pages project — second deploy and a
service binding for no gain now; or put it into `puku-admin-panel` (open
Q2).
**Consequences.** Splits out later the same way as ADR-001.

## ADR-019 Staging first with limited seed; prod reseeded, never copied (Owner call)
**Decision.** New `env.staging` with its own D1/R2/KV/Queue, relay and
Access app; seed = built-ins + allowlist/top 200. Production gets the full
skills.sh seed through the same pipeline at P4, ordered by installs, paced
by a 1-minute ticker at ≤ 300 calls/min (~11 h for 100k skills at full speed; longer when rate limits bite, see ADR-022). Schema via
`wrangler d1 migrations` applied to staging then prod.
**Alternative.** Copy staging DB to prod — carries test data and
staging-only decisions into prod.
**Consequences.** Prod marketplace is usable after ~20 min (head of the
catalog), full in about half a day. Detail: 04 §5.

## ADR-020 Seed and sync are resumable, idempotent, admin-controlled (Design call)
**Decision.** Seeds are `seed_runs` + `seed_items` rows; a cron ticker
enqueues the next batch, so pause/resume/cancel are row updates. Ingest
dedupes by key + content hash and skips unchanged skills.sh `hash`. Cron
syncs take a per-source lease so runs never overlap.
**Alternative.** Enqueue everything at once with `delaySeconds` — cannot
pause, max delay 12 h.
**Consequences.** Safe to re-run any seed; failed items retry alone.

## ADR-021 Optional GitHub PAT; GitHub App is future scope (Owner call)
**Context.** Unauthenticated GitHub API = 60 req/h per shared egress IP; polling
registered sources and resolving SHAs would hit 429.
**Decision.** Optional fine-grained read-only `GITHUB_PAT` secret (5k req/h),
used when set. No GitHub App for now.
**Alternatives.** Unauthenticated only (429s past ~50 sources); GitHub App
(owner, key rotation, deferred).
**Consequences.** One secret to rotate. Without it the service still works at low volume.

## ADR-022 skills.sh budget enforced by a D1 counter (Design call)
**Decision.** Rate Limiting binding is a soft guard (per-location, approximate).
Hard cap = per-minute counter in D1 checked before each relay call, plus
`Retry-After` handling and batch halving on 429.
**Alternative.** Durable Object limiter (exact, new binding); binding only.
**Consequences.** Cap holds even across locations; 600/min limit gives 2× margin.

## ADR-023 Alerts to Sentry project `skill-svc` and the admin dashboard (Owner call)
**Decision.** Alerts go to a dedicated Sentry project `skill-svc` (tag `env`)
and the admin dashboard. Owner: this team. No paging in v1.
**Consequences.** Nobody is woken at night; revisit with PagerDuty once an on-call rota exists.

## ADR-024 Vercel relay: Hobby for staging, Pro for production (Owner call)
**Decision.** Staging relay on Hobby; production relay on a Pro team before the full seed.
**Reason.** Hobby is non-commercial; prod must not risk suspension mid-seed.

## ADR-025 Gradual deploys and expand/contract migrations (Design call)
**Decision.** Gradual deployments with `wrangler rollback`; migrations backward-compatible
with the previous release; staging first.
**Consequences.** Removing a column takes two releases.

## ADR-026 Revoke: re-check on use and purge cache (Design call)
**Decision.** Bundle and signed-URL endpoints always read `revoked` from D1;
revoke/unlist purges cache keys for that skill. Other search pages may be ≤ 5 min stale.

## ADR-027 Auth verify cached 60 s, fail closed (Design call)
**Decision.** Cache verify result 60 s keyed on token hash. Outage: cached tokens only,
unknown → 503. Alternative: local JWKS verify (needs auth team).

## ADR-028 Scoped backup with stated RPO/RTO (Design call)
**Decision.** Back up D1 (weekly export) and `personal/` (nightly copy) to a second
R2 bucket, 30-day retention. Market bundles are re-fetchable. RPO 24 h, RTO 4 h; staging restore drill before prod.

## ADR-029 Capacity estimate and staging load test (Design call)
**Decision.** Estimate in 02 §14; k6 load test on staging before prod cut-over.

## ADR-030 Seeding runs entirely as queue/cron background work (Owner call)
**Context.** A seed takes hours to days; it must not depend on the admin browser or the admin panel being up.
**Decision.** "Start seed" only inserts a `seed_runs` row and enqueues a `seed_plan` message. The
queue consumer plans one list page per message (writes `seed_items`, enqueues the next page); the
1-minute ticker enqueues `seed_item` messages; ingest consumes them. All state is in D1, so a
deploy, crash or closed browser resumes from `seed_items`.
**Alternative.** Plan inside the admin HTTP request (times out, dies with the tab).
**Consequences.** Pause/cancel is a D1 state flip, possible without the panel (`wrangler d1 execute`).
