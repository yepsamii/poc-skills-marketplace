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
| Reviewer | Puku staff with admin role; approves/rejects submissions |
| Sync job | Scheduled ingestion from skills.sh and known GitHub sources |

## 3. Skill kinds

| Kind | Visibility | Origin | In marketplace? | Library entry holds |
|------|-----------|--------|-----------------|---------------------|
| **Built-in** | All accounts, default on, can be muted/disabled (content read-only) | Puku-curated pack | Listed as "Built-in" | Only prefs (enabled/muted) |
| **Marketplace** | Public once `published` | skills.sh sync, approved GitHub submission | Yes | Pointer: skill + pinned version |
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
- **F10** Personal skills never appear in marketplace search or to other users.

### Composer add ("add skill X" in Code/Cowork composer)
- **F11** Resolve against marketplace first (GitHub URL exact match, then
  name search). Match → install as marketplace skill. No personal copy.
- **F12** No match + public GitHub URL → create **submission**: fetch,
  validate, snapshot, status `pending_review`, auto-installed for submitter
  and **usable immediately by submitter only** (Cowork, Code and Chat,
  including script execution).
- **F13** No match + not public GitHub → agent may create a local skill as
  today (outside this service).

### Review
- **F14** Reviewer queue: list pending, inspect files/diff, approve or reject
  with reason. Approve → `published`, visible to all. Reject → submitter
  notified, stays usable to submitter as unverified (see ADR-007).
- **F15** Review pipeline has a pluggable **check** stage so an automated
  security audit can be added later without changing state model or API.

### Built-ins
- **F16** Built-ins served from the service (existing `/v1/skills/*` pack
  endpoints keep working for Chat). Cowork keeps a bundled fallback copy in
  app resources and prefers the cloud version when newer.

## 5. Non-functional requirements

| ID | Requirement |
|----|-------------|
| **N1** Platform | Cloudflare only: Workers, D1, R2, KV, Queues, Cron Triggers. Extend `puku-skills-service`. |
| **N2** Auth | Reuse existing JWT forward to `${PUKU_API_URL}/auth/verify`; `sub` is owner. Never log tokens. Dev/prod tokens don't cross. |
| **N3** Isolation | Personal + unverified skills readable only by owner — enforced server-side in every query and bundle download. |
| **N4** Limits | Per skill version: ≤ 5 MB unpacked, ≤ 200 files, ≤ 1 MB per file, UTF-8 text + extension allowlist, no symlinks, no `..`/absolute paths. Per user: ≤ 200 personal skills, ≤ 50 revisions kept per skill. |
| **N5** Latency | Catalog/search p95 < 200 ms (KV/edge cache for list pages); library delta sync p95 < 300 ms. |
| **N6** Offline | Cowork/Code work fully offline with already-downloaded skills; built-ins via bundled fallback on first run. |
| **N7** Rate limits | Sync respects skills.sh and GitHub limits (backoff on 429/503, ETag/conditional requests). |
| **N8** Durability | No user data loss on uninstall/delete (soft delete). Personal skill revisions retained (N4 cap). |
| **N9** Scale target (v1) | ≤ 100k marketplace skills, ≤ 50k users, ≤ 1M library rows — within single D1 DB. |
| **N10** Separable | Handlers (API, sync, ingest) share code only via a domain layer and talk only via D1/R2/Queues, so any can move to its own Worker without logic change (ADR-001). |
| **N11** Observability | Structured logs per request/job (no JWTs), sync run records in D1, Sentry for errors. |
| **N12** Compute isolation | Chat script execution of unverified/personal skills requires per-run isolated sandbox: no other users' data, no secrets in env, restricted egress. **Blocker for F12-in-Chat if compute can't guarantee it.** |

## 6. Scope

### In v1
F1–F16, N1–N12, admin review page (minimal), Cowork + Code client integration.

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

### Anti-goals (fail even if it "works")
- A user's personal or unverified skill visible to anyone else.
- Uninstall/delete that destroys history.
- Cowork unusable offline or on first run without network.
- Marketplace version silently changing under an installed user.
