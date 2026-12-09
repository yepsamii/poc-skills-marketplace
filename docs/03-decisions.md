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

## ADR-002 D1 metadata + FTS5, R2 bundles (required), KV cache (Design call)
**Context.** Need relational queries (library, history, reviews), text
search, and file storage. Whiteboard marked R2 optional.
**Decision.** D1 for all metadata and FTS5 search; R2 **required** for every
version/revision bundle; KV only for cache + legacy prefs + rate counters.
**Alternatives.** Files in D1 blobs (row-size limits, bloats DB); KV as
primary store (no queries); external Postgres (leaves Cloudflare).
**Consequences.** Single D1 limit (10 GB) ample for N9; sharding path in §10.

## ADR-003 Immutable, content-addressed versions (Design call)
**Context.** Users must never have a skill change silently; history and
re-install need exact content.
**Decision.** Version = source commit SHA + `content_sha256` of bundle.
Never mutated. Same hash → no new version.
**Consequences.** Cache bundles forever; clients verify hash; storage grows
with versions (acceptable: ≤ 5 MB each, dedupe by hash).

## ADR-004 One user library table with soft states (Owner call)
**Context.** Uninstall/delete must keep history and allow "sync later".
**Decision.** `user_skills(user_sub, skill_key)` covers built-in,
marketplace and personal; `status = installed | uninstalled | deleted`;
`updated_at` is the delta-sync cursor.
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

## ADR-010 Auth reuse; admin role (Design call)
**Decision.** Keep JWT forward to `${PUKU_API_URL}/auth/verify`. Admin =
`skills_admin` role claim from verify response, else allowlist of `sub`s in
a Worker secret until auth service exposes roles.
**Open.** Confirm verify response can carry roles.

## ADR-011 Signed bundle URLs for compute (Design call)
**Context.** Compute must fetch a user's private/unverified bundle without
holding the user's JWT.
**Decision.** `POST bundle-url` returns HMAC-signed URL (secret in Worker),
TTL 10 min, bound to `sub` + `content_sha256`.
**Alternative.** Forward JWT to compute — widens token exposure.

## ADR-012 Review gate only for composer submissions (Design call)
**Context.** Owner required human review for public GitHub submissions.
skills.sh sync and admin-registered sources were not discussed.
**Decision.** skills.sh sync and admin-registered GitHub sources publish
after validation only (skills.sh audit data shown as an informational
check). Composer submissions and their new versions require human review.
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
