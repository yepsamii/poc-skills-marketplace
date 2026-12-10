# 02 — System Design

Requirements: [01-requirements.md](./01-requirements.md). Decisions:
[03-decisions.md](./03-decisions.md).

## 1. System context

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Inter, sans-serif','lineColor':'#306FC7'}}}%%
flowchart LR
  subgraph clients [Puku clients]
    Cowork[Cowork Desktop<br/>VM puku-cli]
    Code[Code tab<br/>host puku-cli]
    DChat[Desktop Chat]
    WChat[Web Chat]
  end

  Admin[Admin panel<br/>skills-admin.puku.sh]
  Access[Cloudflare Access<br/>poridhi team]
  Relay[skills.sh relay<br/>Vercel Function, OIDC]

  ChatW[puku-chat-worker<br/>agent loop]
  Compute[compute.puku.sh<br/>office / script sandbox]

  subgraph cf [Cloudflare — puku-skills-service, one Worker]
    API[fetch handler<br/>HTTP API]
    Cron[scheduled handler<br/>Sync planner]
    Ingest[queue handler<br/>Ingestion + validation]
    Q[(Queue<br/>skills-ingest)]
    D1[(D1<br/>metadata + FTS search)]
    R2[(R2<br/>skill bundles)]
    KV[(KV<br/>catalog cache, prefs legacy)]
  end

  subgraph ext [Skill sources]
    SSH[skills.sh API]
    GH[GitHub public repos]
  end

  Verify[chat.api /auth/verify]

  Cowork -->|JWT| API
  Code -->|JWT| API
  Admin --> Access
  Access -->|Cf-Access-Jwt-Assertion| API
  DChat --> ChatW
  WChat --> ChatW
  ChatW -->|user JWT| API
  ChatW -->|office.run + signed bundle URL| Compute
  Compute -->|signed URL GET| API
  API --> Verify
  API --> D1
  API --> R2
  API --> KV
  API -->|submission| Q
  Cron -->|plan items| Q
  Q --> Ingest
  Cron -->|list pages| Relay
  Ingest -->|detail + audit| Relay
  Relay -->|Bearer Vercel OIDC| SSH
  Ingest --> GH
  Ingest --> D1
  Ingest --> R2

  classDef client fill:#F6C24A,stroke:#b8901f,color:#1a1a1a
  classDef svc fill:#306FC7,stroke:#1f4f94,color:#ffffff
  classDef store fill:#43938F,stroke:#2c6764,color:#ffffff
  classDef ext fill:#DA3832,stroke:#9e2420,color:#ffffff
  class Cowork,Code,DChat,WChat,Admin client
  class API,Cron,Ingest,ChatW,Compute,Verify,Access,Relay svc
  class D1,R2,KV,Q store
  class SSH,GH ext
```

Mapping to the original whiteboard diagram: *API Worker* = `fetch` handler;
*Scheduled Sync Worker* = `scheduled` handler; *Ingestion and Validation* =
`queue` handler; *cache* = KV + Cache API; *D1 Metadata + Search* = D1 with
FTS5; *R2 Skill snapshots* = R2 (now **required**, ADR-002).

Added since the whiteboard: the **admin panel** (Workers static assets on its
own hostname behind Cloudflare Access, ADR-010; detail in
[04-admin-panel-and-seeding.md](./04-admin-panel-and-seeding.md)) and the
**skills.sh relay** — a small Vercel Function that holds the Vercel OIDC
identity skills.sh requires, because a Cloudflare Worker cannot mint one
(ADR-016).

## 2. Code layout (split-ready, ADR-001)

```mermaid
%%{init: {'theme':'base'}}%%
flowchart TB
  subgraph entry [Entrypoints — thin]
    idx[src/index.ts<br/>export fetch, scheduled, queue]
  end
  subgraph handlers [Handlers — no imports between each other]
    api[src/api/*<br/>Hono routes<br/>+ src/api/admin/* Access-guarded]
    sync[src/sync/*<br/>planner per source]
    ing[src/ingest/*<br/>fetch, unpack, validate, store]
  end
  subgraph domain [src/domain — shared, binding-agnostic]
    repo[repos: skills, versions, library,<br/>personal, reviews, checks]
    val[validator + limits]
    bundle[bundle: tar.gz pack/unpack, sha256]
    authz[auth + visibility rules]
    msgs[queue message schemas]
  end
  idx --> api & sync & ing
  api --> domain
  sync --> domain
  ing --> domain

  classDef svc fill:#306FC7,stroke:#1f4f94,color:#fff
  classDef store fill:#43938F,stroke:#2c6764,color:#fff
  class idx,api,sync,ing svc
  class repo,val,bundle,authz,msgs store
```

Rules that keep it separable:
1. Handlers never call each other in-process. Cross-handler work goes through
   **Queue messages** (`domain/msgs`) or rows in D1.
2. Domain takes bindings as arguments (`env.DB`, `env.BUCKET`) — no globals.
3. Splitting = new `wrangler.toml` with the same bindings + one entrypoint
   that exports only that handler. No logic change.

## 3. Data model (D1)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#43938F','primaryTextColor':'#ffffff','primaryBorderColor':'#2c6764','lineColor':'#306FC7'}}}%%
erDiagram
  sources ||--o{ skills : "provides"
  skills ||--o{ skill_versions : "has"
  skill_versions ||--o{ version_checks : "checked by"
  skills ||--o{ user_skills : "installed as"
  skill_versions ||--o{ user_skills : "pinned"
  personal_skills ||--o{ personal_revisions : "has"
  personal_skills ||--o| user_skills : "listed as"
  sync_runs }o--|| sources : "for"
  ingest_jobs }o--o| skills : "produces"
  seed_runs ||--o{ seed_items : "plans"
  seed_items }o--o| ingest_jobs : "runs as"

  sources {
    text id PK
    text kind "skillssh | github | builtin | curated"
    text config_json "requireReview, allowlist, topN"
    text cursor "last page / last hash seen"
    text lease_owner "cron lock, null = free"
    int lease_until
    int enabled
    int last_synced_at
  }
  skills {
    text id PK "ulid, used in URLs"
    text skill_key UK "canonical key, see §3.1"
    text source_id FK
    text source_url
    text upstream_id "skills.sh id source/slug"
    text upstream_hash "skills.sh hash, change detection"
    text name
    text description
    text tags_json
    text license "SPDX id | NOASSERTION"
    text origin "builtin | skillssh | github_source | submission | curated"
    text visibility "public | owner"
    text status "pending_review | published | rejected | unlisted | upstream_gone"
    int revoked "1 = malicious, bundles 410"
    text duplicate_of FK "skills.id of original, fork with same hash"
    text submitted_by "user sub, null for sync/admin"
    text latest_published_version_id
    int install_count
    int created_at
    int updated_at
  }
  skill_versions {
    text id PK "ulid"
    text skill_id FK
    text commit_sha "null for skills.sh-files ingest"
    text upstream_hash "skills.sh hash at ingest"
    text content_sha256 "UK with skill_id"
    text r2_key
    int size_bytes
    int file_count
    text skill_md_excerpt
    text status "checking | pending_review | approved | rejected | invalid"
    int created_at
  }
  ingest_jobs {
    text id PK "jobId returned to client"
    text kind "submission | sync_item | seed_item | admin_add"
    text skill_key
    text skill_id FK
    text requested_by "user sub or admin email"
    text state "queued | fetching | invalid | ready | failed"
    text errors_json
    int attempts
    int created_at
    int updated_at
  }
  admin_audit {
    text id PK
    text actor_email "from Access JWT"
    text action "approve | reject | unlist | revoke | add_curated | seed_start | ..."
    text target "skill/version/source/seed id"
    text reason
    text before_json
    text after_json
    int created_at
  }
  seed_runs {
    text id PK
    text env "staging | production"
    text scope "builtin | allowlist | topN | full"
    text state "planning | running | paused | cancelled | done | failed"
    text started_by "admin email"
    int planned
    int done
    int failed
    int skipped
    int started_at
    int finished_at
  }
  seed_items {
    text seed_run_id PK
    text upstream_id PK "source/slug"
    text state "planned | queued | done | skipped | failed"
    text skip_reason "isDuplicate | unchanged | invalid"
    text error
    int updated_at
  }
  version_checks {
    text id PK
    text version_id FK
    text kind "validation | human_review | security_audit"
    text result "pass | fail | pending"
    text actor "reviewer sub or system"
    text details_json
    int created_at
  }
  user_skills {
    text user_sub PK
    text skill_key PK
    text kind "builtin | marketplace | personal"
    text skill_id FK "null for personal"
    text version_id FK "null for personal/builtin"
    text personal_skill_id FK
    text status "installed | uninstalled | deleted"
    int enabled
    int installed_at
    int removed_at
    int updated_at "delta-sync cursor"
  }
  personal_skills {
    text id PK
    text owner_sub
    text slug "unique per owner"
    text name
    text description
    int current_rev
    int updated_at
    int deleted_at
  }
  personal_revisions {
    text personal_skill_id PK
    int rev PK
    text content_sha256
    text r2_key
    int size_bytes
    text client "cowork | code | chat | web"
    int created_at
  }
  sync_runs {
    text id PK
    text source_id FK
    int started_at
    int finished_at
    int items_seen
    int versions_created
    text error
  }
```

Search: `skills_fts` FTS5 virtual table over `name, description, tags`,
filtered to `visibility='public' AND status='published' AND revoked=0 AND
duplicate_of IS NULL` at query time.
Indexes: `user_skills(user_sub, updated_at, rowid)`, `skills(status,
install_count)`, `skills(skill_key)` unique, `skills(upstream_id)`,
`skill_versions(skill_id, content_sha256)` unique, `skill_versions(content_sha256)`
(fork detection), `personal_skills(owner_sub, slug)` unique,
`ingest_jobs(state, updated_at)`, `seed_items(seed_run_id, state)`.

Skill and version states are **separate** (fixes the earlier single-status
model): the skill row says whether the listing is visible; each version says
whether that content passed. A skill is `published` while it has at least one
`approved` version; a rejected *new* version does not unpublish the skill.

### 3.1 Canonical skill key (F11a — one listing per GitHub skill)

| Origin | `skill_key` | Example |
|--------|-------------|---------|
| GitHub (submission, source, curated URL, skills.sh with GitHub source) | `gh:{owner}/{repo}:{name}` | `gh:anthropics/skills:pptx` |
| skills.sh, non-GitHub source | `ssh:{source}:{slug}` | `ssh:mintlify.com:docs` |
| Built-in pack | `builtin:{id}` | `builtin:pptx` |
| Curated upload (no URL) | `puku:{name}` | `puku:brand-voice` |
| Personal | `personal:{ulid}` | `personal:01JF…` |

Rules: lower-case `owner`, `repo`, `name`; `name` comes from the `SKILL.md`
frontmatter, not the folder path, so a moved folder stays one skill. Every
URL form (`github.com/o/r`, `/tree/{ref}/{path}`, `/blob/.../SKILL.md`,
`.git`, trailing `/`, skills.sh page URL) is normalised to the key **before**
lookup; `resolve` and `submissions` both look up by key, so a second user
submitting the same skill installs the existing one (F11). The `UNIQUE`
index on `skill_key` is the final guard against a race between two
submissions. Renamed or transferred repos: GitHub's redirect gives the new
`owner/repo`; ingest detects it, sets the new key, keeps the old key as an
alias row (`skill_aliases(old_key → skill_id)`, not drawn), so links still
resolve. A fork with a new key but the same `content_sha256` as an existing
public version gets `duplicate_of` set and is hidden from search (it stays
usable by its submitter).

Built-ins: one `skills` row each (`skill_key = builtin:<id>`). Users have **no
`user_skills` row by default** — absence means installed + default-enabled. A
row appears only once the user mutes/disables (ADR-008). Existing KV
`prefs:{sub}` is read as fallback and lazily migrated into `user_skills`
(key name unchanged; never renamed).

## 4. Storage layout (R2)

```text
builtin/{packVersion}/...                       existing pack layout (catalog.json, content/, full/)
market/{skillId}/{contentSha256}.tgz            immutable marketplace version bundle
personal/{ownerSub}/{personalSkillId}/{rev}.tgz personal revision bundle
curated/{skillId}/{contentSha256}.tgz           admin-uploaded curated skill (same format)
quarantine/{ingestJobId}.tgz                    failed/rejected bundle kept for review, TTL 30 days (lifecycle rule)
```

Fetched sources are not written to R2 before validation: GitHub tarballs are
streamed and unpacked in memory (§6), skills.sh items arrive as `files[]`.
Each environment (staging, production) has its **own** bucket; nothing is
copied between them (N13).

Bundle = `tar.gz` of the skill directory as the client should lay it on disk
(`SKILL.md` at root). Bucket is private; every read goes through the Worker
(authz) or a short-lived HMAC-signed URL (ADR-011).

## 5. HTTP API (v1)

All routes except `/v1/health` and `/v1/admin/*` need `Authorization:
Bearer <JWT>` (Puku user token). `/v1/admin/*` uses Cloudflare Access
instead (below). Path parameters use the skill's **ULID** (`skillId`), never
the raw `skill_key` (keys contain `/` and `:`). Existing
routes (`/v1/skills/catalog`, `/v1/skills/{id}/content`, `content-pack`,
`full-pack`, `/v1/skills/prefs`) stay unchanged for Chat backward-compat; prefs
read/write is redirected onto `user_skills` for built-ins.

### Marketplace (public catalog)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/market/skills?q=&tag=&source=&sort=popular\|new&cursor=` | Published + public, not revoked, not `duplicate_of`. Query normalised (trim, lower-case, collapse spaces, sorted params) then cached with the **Cache API**, 5 min — not KV (KV write limits, eventual consistency). |
| GET | `/v1/market/skills/{skillId}` | Detail + `SKILL.md` + file list. Owner may also read their own `pending_review`/`rejected`. |
| GET | `/v1/market/skills/{skillId}/versions` | Published versions (owner sees own unpublished too). |
| POST | `/v1/market/resolve` | `{ query? , url? }` → `{ match: Skill \| null, candidates: Skill[], submittable: bool, skillKey? }`. URL is normalised to the canonical key (§3.1) and looked up by key + aliases. Used by composer. |
| POST | `/v1/market/submissions` | `{ url }` public GitHub URL → `202 { skillId, status:'pending_review', jobId }`. Enqueues ingest; auto-installs for submitter on success. **Dedupes by canonical key**: existing skill (any state except revoked) → `200 { skillId, existing: true }`, installed for the caller, no new job. A repo with N skills creates N keys; each checked separately. |
| GET | `/v1/market/submissions/{jobId}` | Reads `ingest_jobs`: `queued \| fetching \| invalid \| ready \| failed` + validation errors + reject reason once reviewed. Client polls with backoff (2 s → 30 s), stops after 10 min and shows "still processing" (resumes on next sync). |

### Library (per user)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/me/skills?since=<cursor>&include=history` | Delta sync. Cursor is opaque base64 of the tuple `(updated_at, rowid)`; query `WHERE (updated_at, rowid) > (?, ?) ORDER BY updated_at, rowid LIMIT 500` so rows with the same millisecond are never skipped. Response also carries an **overlay for every installed row** (not just changed ones): `latestVersionId`, `status`, `revoked`, plus built-in `packVersion` — catalog-side changes (new version, revoke, unlist) do not touch `user_skills.updated_at`, so the overlay is how clients learn of them. |
| POST | `/v1/me/skills/install` | `{ skillId, versionId? }` → upsert `installed` (default latest approved; owner may pin unapproved). **Idempotent** on `(user_sub, skill_key)`: `INSERT … ON CONFLICT DO UPDATE`; `install_count` bumped only when the row is first created (not on re-install). |
| POST | `/v1/me/skills/{skillId}/uninstall` | `status=uninstalled`, `removed_at=now`. Row kept. |
| PATCH | `/v1/me/skills/{skillId}` | `{ enabled?, versionId? }` toggle / update to newer version. |
| GET | `/v1/me/skills/{skillId}/bundle` | Streams the pinned `.tgz` after visibility check. `ETag = content_sha256`. |
| POST | `/v1/me/skills/{skillId}/bundle-url` | Returns signed URL (TTL 10 min) for compute. |

### Personal skills
| Method | Path | Notes |
|--------|------|-------|
| PUT | `/v1/me/personal/{slug}` | Body: `.tgz` (`Content-Type: application/gzip`) or JSON `{ files: {path: text} }` for Chat edits. Header `X-Puku-Client`. Validates (N4, portable paths, secret scan N14) → new revision → `current_rev++` → upsert `user_skills(kind=personal)`. **LWW**: no base-rev check; response includes `rev`, `previousRev` and `changedNonMarkdown: bool`. Chat/Web clients (`X-Puku-Client: chat\|web`) may only change `*.md` files — other paths → 422 `chat_edit_scope` (F9a). Every client shows the F8a trust warning before the first save. |
| GET | `/v1/me/personal/{slug}?rev=` | Bundle (default current). |
| GET | `/v1/me/personal/{slug}/files/{path}` | Single file text (Chat reads `SKILL.md` without unpacking). |
| GET | `/v1/me/personal/{slug}/revisions` | Revision list. |
| DELETE | `/v1/me/personal/{slug}` | Soft delete: `deleted_at`, library `status=deleted`. Restorable via PUT of an old rev. |

### Admin (Cloudflare Access, ADR-010)

Served only on the admin hostname (`skills-admin.puku.sh`,
`skills-admin-staging.puku.sh`); the same paths on the public API hostname
return 404. Middleware verifies `Cf-Access-Jwt-Assertion` with `jose`
against `https://poridhi.cloudflareaccess.com/cdn-cgi/access/certs`
(`iss` = team domain, `aud` = env var `ACCESS_AUD`), takes the actor from
the `email` claim, and rejects anything else with 403. This runs even
though Access sits in front, so a request that reaches the Worker some
other way (workers.dev, preview URL, misconfigured route) still fails. No
roles: every Access-allowed email can do every admin action (RBAC later).
Full panel spec: [04-admin-panel-and-seeding.md](./04-admin-panel-and-seeding.md).

| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/admin/reviews?status=pending_review` | Queue, oldest first, with validation, skills.sh audit, licence, duplicate hints. |
| GET | `/v1/admin/versions/{versionId}/files[/{path}]` | Inspect content; diff vs previous approved version. |
| POST | `/v1/admin/versions/{versionId}/review` | `{ decision: 'approve'\|'reject', reason }` (reason required on reject) → `version_checks(human_review)` + `admin_audit` → state transition (§7). Approve registers the repo as a `github` source with `requireReview=true` so later versions are picked up (and reviewed). |
| POST | `/v1/admin/skills` | Curated add: `{ url }` (GitHub) or `.tgz` upload → ingest job, `origin=curated`, no review gate (admin is the reviewer). Same key dedupe as submissions. |
| POST | `/v1/admin/skills/{skillId}/unlist` · `/restore` · `/revoke` | Takedown actions; `revoke` needs a reason, sets `revoked=1`. |
| GET/POST/PATCH | `/v1/admin/sources[/{id}]` | List, register, enable/disable, edit `config_json`. |
| POST | `/v1/admin/sources/{id}/sync` | Sync one source now (takes the source lease). |
| POST | `/v1/admin/seed-runs` (returns at once: row + one `seed_plan` queue message, ADR-030) · GET `/v1/admin/seed-runs[/{id}]` | Start a seed (`scope`, `limit`, `allowlist`), progress, items, errors. |
| POST | `/v1/admin/seed-runs/{id}/pause` · `/resume` · `/cancel` | Seed control. |
| POST | `/v1/admin/dlq/replay` | Re-enqueue dead-lettered messages (all or by id). |
| GET | `/v1/admin/audit?actor=&action=&cursor=` | Audit log. |

Errors: `{ error, code }`. Codes: `unauthorized` 401, `forbidden` 403,
`skill_muted` 403, `not_found` 404 (also for other users' private skills — no
existence leak), `revoked` 410, `invalid_skill` 422 (with `violations[]`),
`chat_edit_scope` 422, `too_large` 413, `rate_limited` 429 (with
`Retry-After`), `upstream_unavailable` 503.

## 6. Ingestion pipeline

One queue (`skills-ingest`), one consumer, idempotent steps. Message:
`{ kind: 'sync_item' | 'submission' | 'seed_item' | 'admin_add', sourceId,
upstreamId?, url?, ref?, requestedBy?, jobId, seedRunId? }`. Every message
has an `ingest_jobs` row; the consumer exits early if the job is already
`ready`/`invalid` (at-least-once delivery → duplicates are no-ops).

```mermaid
%%{init: {'theme':'base','themeVariables':{'lineColor':'#306FC7'}}}%%
flowchart LR
  A[Cron planner<br/>takes source lease<br/>skills.sh list pages via relay<br/>GitHub sources] -->|sync_item| Q[(skills-ingest)]
  SP[seed_plan msg<br/>1 list page per msg] -->|writes seed_items, next page| Q
  SD[Seed ticker, 1 min<br/>150 seed_items] -->|seed_item| Q
  S[POST /market/submissions<br/>POST /admin/skills] -->|submission / admin_add| Q
  Q --> RL{Rate Limiting binding<br/>skills.sh ≤ 300/min<br/>GitHub ≤ 5k/h with PAT}
  RL -->|over| RQ[retry with delay]
  RL -->|ok| F[Fetch<br/>skills.sh: detail files + audit<br/>GitHub: SHA, then tarball stream]
  F --> U[Stream-unpack in memory<br/>abort at 5 MB unpacked<br/>locate SKILL.md dirs, 1 repo → N skills]
  U --> K[Canonical key §3.1<br/>alias / duplicate check]
  K --> V{Validate<br/>frontmatter, limits N4,<br/>portable paths, allowlist}
  V -->|fail| X[version invalid<br/>bundle to quarantine/]
  V -->|pass| H{skill_id + content_sha256<br/>already exists?}
  H -->|yes| N[No-op<br/>update upstream_hash]
  H -->|no| W[Write R2 bundle<br/>insert skill + version]
  W --> C[Check stage<br/>validation ✓<br/>skills.sh audit info<br/>human_review if required]
  C --> P[State transition §7]

  classDef svc fill:#306FC7,stroke:#1f4f94,color:#fff
  classDef store fill:#43938F,stroke:#2c6764,color:#fff
  classDef bad fill:#DA3832,stroke:#9e2420,color:#fff
  classDef gate fill:#F6C24A,stroke:#b8901f,color:#1a1a1a
  class A,SD,S,F,U,K,W,N,RQ svc
  class Q store
  class X bad
  class V,H,C,RL gate
```

- **skills.sh budget (ADR-022)**: the Rate Limiting binding is per-location
  and approximate, so it is only a soft guard. The hard cap is a per-minute
  counter row in D1 checked by the consumer before each relay call; over
  budget → retry with delay. 429 → honour `Retry-After` and halve the batch.
- Retries: queue default with exponential backoff, max 5; then dead-letter
  queue `skills-ingest-dlq` + `ingest_jobs.state=failed`. Admin panel can
  replay the DLQ (F17).
- **Cron lock**: the planner takes `sources.lease_owner/lease_until` with a
  conditional `UPDATE … WHERE lease_until < now`; a second overlapping cron
  run (or a manual "sync now") finds the lease taken and exits. Lease TTL
  15 min, renewed per page.
- **GitHub**: resolve ref → commit SHA via API first (so version = exact
  commit), then fetch the `codeload` tarball as a **stream** through
  `DecompressionStream('gzip')` and a streaming tar reader; abort as soon
  as compressed bytes > 10 MB or unpacked bytes > 5 MB (never buffer a whole
  large repo). Only paths under the skill's directory are kept. Fetch
  is on demand only (user adds a repo, or admin adds curated); uses an optional
  fine-grained read-only **`GITHUB_PAT`** secret (5k req/h; falls back to
  unauthenticated 60/h if unset), normal backoff (ADR-021). A GitHub App (5k req/h) is **future scope**.
- **skills.sh** (ADR-016): every call goes through the relay. List pages
  give `id`, `installs`, `isDuplicate`; detail gives `hash` + `files[]`
  (path, contents) — **ingest uses `files[]` directly**, no GitHub tarball,
  so `commit_sha` is null and `upstream_hash` identifies the version. Items
  with `isDuplicate=true` are skipped. `hash` unchanged since last ingest →
  skip without fetching files. `files` null → fall back to GitHub tarball
  when `sourceType=github`, else mark `invalid` (`no_files`). Audit
  (`/audit/{source}/{skill}`, 404 = none) is stored as
  `version_checks(kind=security_audit, actor=skills.sh, result=pass|warn|fail)`
  — informational, shown to users and admins; `riskLevel=critical` puts the
  item in the review queue instead of publishing.
- **Change detection**: skills.sh has no ETags; compare `hash`. Refresh
  cadence: top 2,000 by installs daily, the rest weekly (rolling, spread
  across the day), budget ≤ 300 req/min per environment (half the 600/min
  limit, leaving room for the PoC and retries). GitHub sources: compare
  commit SHA of the default branch.
- **Approved submissions become sources**: on approve, the repo is
  registered as a `github` source with `requireReview=true`, so the cron
  picks up new commits and routes each new version back to the review
  queue (ADR-012).
- **Upstream deleted**: skills.sh 404 on detail or GitHub 404 on repo →
  skill `upstream_gone` (hidden from search, existing installs keep the
  stored bundle). Three consecutive 404s across 3 days before acting, to
  ride out transient errors.
- Licence: detect from `LICENSE*` file / GitHub licence API / `SKILL.md`
  frontmatter `license`; store SPDX id or `NOASSERTION`. Informational, never
  blocks (ADR-014).
- CPU: unpack + hash of ≤ 5 MB fits Worker CPU limits; set
  `limits.cpu_ms = 30000` for the queue handler.

### Which versions need human review (ADR-012)

| Origin | Gate before `published` |
|--------|-------------------------|
| Built-in pack | None (Puku-authored; CI publishes) |
| skills.sh sync / seed | Validation only (its audit data shown); audit `riskLevel=critical` or any `fail` → human review |
| Registered GitHub source (admin-added) | Validation only (switchable via `requireReview`) |
| Curated (admin add / upload) | Validation only — the admin adding it is the reviewer |
| Composer submission (any public GitHub URL) | Validation **+ human review** |
| New version of an already-published submission | Validation **+ human review** (source has `requireReview=true`) |

## 7. State machines

### Version (`skill_versions.status`)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#306FC7','primaryTextColor':'#ffffff','lineColor':'#306FC7'}}}%%
stateDiagram-v2
  [*] --> checking: ingest job
  checking --> invalid: validation fail
  checking --> pending_review: valid + needs review
  checking --> approved: valid + no review needed
  pending_review --> approved: admin approve
  pending_review --> rejected: admin reject (reason)
  invalid --> [*]
```

### Skill listing (`skills.status`, plus `revoked` flag)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#43938F','primaryTextColor':'#ffffff','lineColor':'#306FC7'}}}%%
stateDiagram-v2
  [*] --> pending_review: first version not yet approved
  pending_review --> published: a version approved
  pending_review --> rejected: only version rejected
  rejected --> pending_review: new version arrives
  published --> unlisted: admin unlist
  unlisted --> published: admin restore
  published --> upstream_gone: 3× upstream 404
  upstream_gone --> published: upstream back
```

`latest_published_version_id` = newest `approved` version. A new version
waiting for review or rejected leaves the listing `published` on the older
approved version. Visibility: `published` → everyone. `pending_review` /
`rejected` → submitter only (and admins). `unlisted` / `upstream_gone` →
hidden from search and new installs; existing installs keep working.
`revoked=1` (any state, malicious content) → bundles return 410, the delta
overlay carries `revoked: true`, and every client disables and deletes the
local copy on next sync (Chat on next turn).

### Library entry (`user_skills.status`)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#43938F','primaryTextColor':'#ffffff','lineColor':'#306FC7'}}}%%
stateDiagram-v2
  [*] --> installed: install / save-to-cloud / auto (submission)
  installed --> uninstalled: uninstall
  uninstalled --> installed: re-install from history
  installed --> deleted: delete (personal only)
  deleted --> installed: restore revision
```

## 8. Key flows

### 8.1 Browse + install from Marketplace UI (Cowork / Code)

```mermaid
%%{init: {'theme':'base','themeVariables':{'actorBkg':'#F6C24A','actorTextColor':'#1a1a1a','actorBorder':'#b8901f','signalColor':'#306FC7','noteBkgColor':'#43938F','noteTextColor':'#ffffff'}}}%%
sequenceDiagram
  actor U as User
  participant App as Cowork main process
  participant API as Skills API
  participant D1
  participant R2
  U->>App: open Marketplace, search "frontend"
  App->>API: GET /v1/market/skills?q=frontend
  API->>D1: FTS query (published, public)
  API-->>App: results (Cache API, 5 min)
  U->>App: Install
  App->>API: POST /v1/me/skills/install {skillId}
  API->>D1: upsert user_skills installed, version=latest
  API-->>App: library row
  App->>API: GET /v1/me/skills/{key}/bundle
  API->>R2: get market/{skillId}/{sha}.tgz
  API-->>App: tgz (ETag sha)
  App->>App: verify sha256, unpack to ~/.puku/cowork-skills/puku-cli/skills/{id}/, manifest source=marketplace
```

### 8.2 Composer: "add skill github.com/acme/skills/tree/main/report"

```mermaid
%%{init: {'theme':'base','themeVariables':{'actorBkg':'#F6C24A','actorTextColor':'#1a1a1a','actorBorder':'#b8901f','signalColor':'#306FC7','noteBkgColor':'#43938F','noteTextColor':'#ffffff'}}}%%
sequenceDiagram
  actor U as User
  participant Ag as Agent (puku-cli)
  participant App as Cowork/Code main
  participant API as Skills API
  participant Q as Ingest queue
  participant Rv as Admin panel
  U->>Ag: add skill <url>
  Ag->>App: tool skills.add {url}
  App->>API: POST /v1/market/resolve {url}
  Note over API: normalise URL → gh:owner/repo:name, look up key + aliases
  alt found in marketplace (same key, any user added it before)
    API-->>App: match
    App->>API: POST /v1/me/skills/install
    Note over App: install as 8.1
  else public GitHub, not found
    API-->>App: match null, submittable
    App->>API: POST /v1/market/submissions {url}
    API->>Q: submission msg
    API-->>App: 202 jobId
    Q->>API: ingest → pending_review, auto-install for submitter
    App->>API: poll GET /submissions/{jobId} until ready
    App->>API: GET bundle → install, badge "Unverified"
    Ag-->>U: added (unverified, only you can use it)
    Rv->>API: approve (Access email logged)
    Note over API: version approved → skill published → in public search, repo registered as source (requireReview)
    Note over App: reject → submitter sees reason in skill detail, skill stays usable by them, badge "Rejected"
  else not GitHub / private
    API-->>App: match null, submittable=false
    Ag-->>U: offer to create local skill
  end
```

Name-only requests ("add a frontend design skill") → `resolve {query}` returns
`candidates`; the agent shows top 3 and the user picks.

### 8.3 Personal skill: save to cloud + edit in Chat (LWW)

```mermaid
%%{init: {'theme':'base','themeVariables':{'actorBkg':'#F6C24A','actorTextColor':'#1a1a1a','actorBorder':'#b8901f','signalColor':'#306FC7','noteBkgColor':'#43938F','noteTextColor':'#ffffff'}}}%%
sequenceDiagram
  participant C as Cowork
  participant API as Skills API
  participant CW as Chat worker
  C->>API: PUT /v1/me/personal/my-report (tgz)
  API-->>C: rev 1
  Note over C: manifest: cloudSynced=true, rev=1
  CW->>API: GET /v1/me/personal/my-report/files/SKILL.md
  CW->>API: PUT /v1/me/personal/my-report {files} (agent edit)
  API-->>CW: rev 2
  C->>API: GET /v1/me/skills?since=cursor (on focus / every 5 min)
  API-->>C: my-report updated, rev 2
  C->>C: local unmodified since rev 1 → pull rev 2
  Note over C: local edits are never auto-pushed. If user edited locally and server has newer rev, badge "changed locally + newer in cloud": user picks Sync (push, LWW) or Discard (pull). Overwritten rev stays in history.
```

**B1 fix — Chat edits cannot silently change code that runs on the host
(F9a).** The Code tab runs skills host-native (no VM), so a prompt-injected
Chat agent editing a personal skill's script would otherwise be pulled into
Code and run on the user's machine. Two controls:

1. Server: a `PUT` with `X-Puku-Client: chat|web` may change only `*.md`
   files (422 `chat_edit_scope` otherwise). Scripts change only from Cowork
   or Code, where the user sees the files.
2. Client: Cowork and Code auto-pull a newer revision only if every changed
   file is `.md` **and** the revision came from Cowork/Code. Otherwise the
   skill shows "changed in Chat — review" with a diff; the user accepts or
   keeps the local revision. (Rule 2 also covers a Chat client that ignores
   rule 1, e.g. an old build.)

All clients show the trust warning (F8a) — *"Only upload plugins you trust,
because Puku doesn't control what they do."* — on create / upload / first
"Save to cloud" of a custom skill and on first use of an unverified skill
in the Code tab. The warning is the UX layer; rules 1–2 are the control.

### 8.4 Chat uses a skill with scripts (incl. unverified, owner only)

```mermaid
%%{init: {'theme':'base','themeVariables':{'actorBkg':'#F6C24A','actorTextColor':'#1a1a1a','actorBorder':'#b8901f','signalColor':'#306FC7','noteBkgColor':'#DA3832','noteTextColor':'#ffffff'}}}%%
sequenceDiagram
  participant CW as Chat worker
  participant API as Skills API
  participant CP as Compute sandbox
  CW->>API: GET /v1/me/skills (enabled, installed)
  CW->>API: GET content SKILL.md for chosen skill
  CW->>API: POST /v1/me/skills/{key}/bundle-url
  API-->>CW: signed URL (10 min, bound to sub + sha)
  CW->>CP: run {bundleUrl, sha256, entry}
  CP->>API: GET signed URL
  API-->>CP: tgz
  Note over CP: fresh isolated container per run, no secrets, restricted egress (N12)
  CP-->>CW: output files
```

### 8.5 Cowork startup / sync

1. Boot: `syncBundledSkills()` copies fallback built-ins from app resources
   (unchanged behaviour) — works offline.
2. If signed in + online: `GET /v1/me/skills?since=<stored cursor>`.
3. For each `installed` row whose local copy is missing or `sha` differs from
   pinned → download bundle, verify sha, unpack. Built-ins: replace fallback
   when cloud `packVersion` is newer.
4. For each `uninstalled`/`deleted` row, and every overlay entry with
   `revoked: true` → remove local dir (keep history in server only).
   Personal revisions from Chat/Web that change non-`.md` files → hold for
   review (B1 fix, §8.3).
5. Local-only skills untouched. Store new cursor.
6. Rebuild manifest; the VM sees it via the existing `.puku-cli` mount.

### 8.6 Client integration (Cowork / Code)

- Manifest entry gains: `source: 'builtin'|'marketplace'|'personal'|'local'`,
  `skillKey`, `versionId` or `rev`, `contentSha256`, `cloudSynced`.
  `creatorType` stays for compat (`imported` ⇔ `marketplace`). Manifest
  `version` bumps to 2 with a `migrate()` step.
- New IPC (extract to `src/main/ipc/skills-cloud.ipc.ts`, plus preload +
  `window.puku` type in the same PR): `skills:market-search`,
  `skills:market-detail`, `skills:install`, `skills:uninstall`,
  `skills:save-to-cloud`, `skills:resolve-add`, `skills:sync-now`,
  `skills:history`.
- Agent tool `skills.add` (composer path) calls `skills:resolve-add`.
- **Upgrade migration (manifest v1 → v2)** *(design call)*: existing
  `creatorType: imported` skills → `resolve` by name; exact marketplace
  match → link (`source=marketplace`), else `source=local`. Existing
  `personal` → `source=local`, `cloudSynced=false`; Skills page shows a
  one-time "save your skills to the cloud?" prompt. Nothing uploads
  silently.

## 9. Security

| Threat | Control |
|--------|---------|
| Auth service outage / latency | Cache the verify result 60 s keyed on SHA-256 of the token (never store or log the token). During an outage serve cached tokens only; unknown tokens → 503 (fail closed). Clients keep working offline from local and bundled skills (ADR-027). |
| Reading another user's personal/unverified skill | Every repo query takes `principal.sub`; visibility check in `domain/authz` shared by API + bundle + signed URL. Not-owner → 404. Tests per route. |
| Malicious marketplace content | Human review for submissions; validation limits; takedown with `revoke`; security audit slot (later). Cowork: VM is the boundary. Code tab runs host-native → unverified skills there show a warning before first use (ADR-007). |
| Unverified scripts on shared compute | N12: per-run container, no secrets, egress allowlist, CPU/mem/time limits. Signed URL bound to `sub` + `sha`. |
| Chat agent edits a personal skill's script, Code tab runs it on host (B1) | Chat/Web may edit `*.md` only (server 422); Cowork/Code never auto-pull a Chat revision that changes non-`.md` files — user reviews a diff first (§8.3). Trust warning F8a on every custom-skill create/upload. |
| Zip-slip / path tricks | Reject absolute, `..`, symlinks, hardlinks, device files at unpack — server **and** client. Reject non-portable names (case collisions, Windows reserved names, non-NFC, path > 200 chars) so a bundle unpacks the same on macOS, Windows and Linux. |
| Decompression bomb / huge repo | Streamed unpack with compressed (10 MB) and unpacked (5 MB) caps; abort mid-stream. |
| Revoked skill still visible / fetchable | Bundle and signed-URL endpoints read `revoked` from D1 on every request (410 at once). Revoke/unlist purges cache keys for that skill and its detail page; other search pages may stay stale ≤ 5 min (ADR-026). |
| Tampered download | Client verifies `sha256` of bundle against library row. |
| Token leakage | Never log `Authorization` or `Cf-Access-Jwt-Assertion`; signed URLs carry no JWT. Relay secret and HMAC signing secret are Worker secrets (04 §7). |
| Secrets pushed in a personal skill | Secret scan (common key patterns: AWS, GitHub, OpenAI/Anthropic, private keys) on "Save to cloud" → warn, user must confirm (N14). |
| Abuse of submissions | **Workers Rate Limiting binding** (not KV counters — KV is eventually consistent and write-limited): 20 submissions/day, 200 personal writes/hour, 60 market searches/min per user. |
| Admin panel exposed | Cloudflare Access app per environment in front of the admin hostname; Worker also verifies the Access JWT (`aud`, `iss`, signature) on every `/v1/admin/*` call; `workers_dev = false` and preview URLs disabled; admin paths 404 on the public hostname. |
| Admin misuse | Every admin action writes `admin_audit` (Access email, action, before/after, reason). No RBAC in v1, so any admin can approve their own submission — **accepted risk** until Access emails are linked to Puku accounts (then block self-approval). |
| skills.sh relay abuse | Relay accepts only `GET` on an allowlist of `/api/v1/skills*` paths, requires `X-Relay-Secret` (constant-time compare), and has its own Vercel rate limit. It holds no Puku data. |

## 10. Scaling and splitting later

| Pressure | Response (no redesign) |
|----------|------------------------|
| Catalog read load | Cache API in front of list/detail (normalised keys); versions immutable → long cache on bundles. |
| skills.sh full-catalog refresh | Hash-based skip + rolling daily/weekly cadence keeps steady state well under budget; raise only with skills.sh agreement. |
| Ingest volume | Raise queue consumer concurrency; batch size. |
| Sync job too heavy / noisy deploys | Move `scheduled` + `queue` handlers to `puku-skills-ingest` Worker (same bindings). API untouched. |
| D1 size / write contention | Shard `user_skills` + `personal_*` to a second D1 (`DB_USERS`) — repos already split by concern. |
| Search quality | Swap FTS5 for Vectorize/AI Search behind `domain/search` interface. |

## 11. Observability

- `sync_runs` row per cron run; `seed_runs`/`seed_items` per seed;
  `ingest_jobs` per message; `version_checks` per check; `admin_audit` per
  admin action.
- Structured JSON logs: `route`, `status`, `sub_hash`, `ms`, `env`. Workers
  Logs + Sentry (tag `env=staging|production`).
- Metrics on the admin dashboard: skills.sh calls/min and 429s, queue depth,
  DLQ depth, review backlog and oldest age, seed progress.
- Alerts go to the Sentry project **`skill-svc`** (tag `env`) and show on the
  admin dashboard (ADR-023). Owner: this team. No paging at launch: relay
  401, DLQ > 0, sync failed 3× → immediate Sentry alert; 429 rate and review
  backlog → daily digest. Conditions: DLQ depth > 0, sync failed 3× in a row, pending reviews older than
  48 h, skills.sh 429 rate > 1 % over 10 min, relay 401 (OIDC broken).

## 12. Environments and rollout

| | Staging | Production |
|---|---------|------------|
| Worker env | `env.staging` (new; `env.dev` stays the dev sandbox — open Q1) | `env.production` |
| API host | `skills.api.staging.puku.sh` | `skills.api.puku.sh` |
| Admin host | `skills-admin-staging.puku.sh` (own Access app) | `skills-admin.puku.sh` (own Access app) |
| D1 / R2 / KV / Queue | own set, `-staging` suffix | own set |
| Relay | Vercel project `skills-relay-staging` | `skills-relay-prod` |
| Seed | built-ins + allowlist / top 200 (limited) | built-ins + full skills.sh (04 §5) |

Schema changes ship as `wrangler d1 migrations` files, applied to staging
first, then production. **Expand/contract rule (ADR-025)**: every migration
must work with both the previous and the new code (add first, remove in a
later release). Deploys use Workers gradual deployments
(10% → 50% → 100%); rollback = `wrangler rollback`. Procedure: 05. Production is **seeded by the
same pipeline**, never by copying staging data. D1 Time Travel (30 days on
Workers Paid) is the first restore path. **Backup and recovery (ADR-028)**:
market bundles are re-fetchable, so not backed up; weekly D1 export and a
nightly copy of `personal/` go to a second R2 bucket with 30-day retention.
Targets: **RPO 24 h, RTO 4 h**; one restore drill on staging before prod.

1. **P0** Schema (migrations dir) + R2/Queue/Rate-limit bindings; `env.staging`; migrate built-ins into `skills`; prefs → `user_skills` with KV fallback. Chat endpoints unchanged.
2. **P1** skills.sh relay + ingest pipeline + **admin panel v1 (Access, seed panel, sources)**; limited seed on staging.
3. **P2** Marketplace read API + library install/uninstall/history + Cowork/Code client sync + Marketplace UI — against staging.
4. **P3** Personal skills save/edit (Cowork + Chat) with B1 rules and trust warning.
5. **P4** Composer resolve + submissions + admin review queue / curated adds. **Prod cut-over** (needs load test §14, restore drill, runbooks 05): production env, full seed (04 §5), clients pointed at prod.
6. **P5** Chat script execution of library skills via signed URLs (gated on N12 sign-off by the Chat team).

## 13. Chat integration contract (for the Chat team)

The Chat team owns `puku-chat-worker`, Chat UIs and compute. This service
provides the contract below; we support the migration.

| Chat needs | Endpoint | Replaces today |
|------------|----------|----------------|
| Skills to inject for a user | `GET /v1/me/skills` (installed + enabled; built-ins included) | `GET /v1/skills/catalog` (kept working until migration done) |
| Skill text | `GET /v1/skills/{skillId}/content?parts=` (generalised to any library key) / `GET /v1/me/personal/{slug}/files/SKILL.md` | `GET /v1/skills/{id}/content` |
| Edit personal skill | `PUT /v1/me/personal/{slug}` JSON `{files}` | n/a |
| Toggle / mute | `PATCH /v1/me/skills/{skillId}` | `PUT /v1/skills/prefs` (kept, mapped onto library) |
| Scripts in compute | `POST /v1/me/skills/{skillId}/bundle-url` → compute fetches | baked `$SKILLS_ROOT` in office-sandbox |

Migration steps for Chat: (1) switch catalog → library endpoint, built-ins
only, no behaviour change; (2) add marketplace/personal skills to injection;
(3) personal edit tool; (4) signed-URL script execution after N12 sign-off.
Old endpoints stay until Chat confirms step 1 in production, then deprecated.

## 14. Capacity and cost (estimate, verify before prod)

Assumptions: 10k active users, library delta sync every 5 min while the app
is focused (peak 30% concurrent), 1 install/user/week, seed of 100k skills.

| Item | Estimate |
|------|----------|
| Library sync | 10k × 12/h × ~8 h/day ≈ 1M req/day ≈ 30M/month; peak ≈ 10 req/s |
| Search/detail | ≈ 10% of that, mostly Cache API hits |
| Workers Paid | $5 base, 10M req/month included; extra ≈ $0.30 per M → roughly $10 |
| D1 | delta query reads ≈ tens of rows; far below included read volume; seed writes ≈ 100k skills + versions + items, small |
| R2 | storage ≈ 100k × ≤ 5 MB worst case, most far smaller; reads on install only; backup bucket for `personal/` and D1 exports |
| Queues | ≈ 3 ops per ingest message; seed ≈ 300k–500k ops, one-off |
| Vercel | staging Hobby (free); prod Pro per seat (ADR-024) |

Treat the table as an order-of-magnitude check against current Cloudflare
pricing. **Load test (ADR-029)**: before the prod cut-over run a k6 test on
staging, 50 req/s on `/v1/me/skills` and `/v1/market/skills` for 10 min,
with a seed running; pass = error rate < 0.1 %, p95 < 300 ms, no D1
write errors. Results go in the release notes.

## 15. Identity and storage map

**Identity.** Users are not Cloudflare accounts. Identity is the existing Puku
auth service (Google sign-in). The client sends `Authorization: Bearer <JWT>`;
the Worker calls `${PUKU_API_URL}/auth/verify` and uses the returned `sub` as
the owner key on every user row (N2). The Worker stores no passwords, no user
table, no sessions; the verify result is cached 60 s (ADR-027). One `sub` =
one library across all devices and clients (Cowork, Code, Chat, Web). Staging
and prod have separate auth issuers and separate stores, so tokens and data
never cross. Admins are separate: Cloudflare Access email, re-verified from
`Cf-Access-Jwt-Assertion`, recorded as the actor in `admin_audit`.

**Uniqueness.** `user_skills` PK `(user_sub, skill_key)`; install is an
idempotent upsert on that pair. `personal_skills` is unique on
`(owner_sub, slug)`; `personal_revisions` on `(personal_skill_id, rev)`.
Built-ins have no `user_skills` row until the user disables one (ADR-008).

**Where each thing lives**

| Data | Store | Key |
|------|-------|-----|
| Library (installed, disabled, removed) | D1 `user_skills` | `(user_sub, skill_key)` |
| Personal skill metadata | D1 `personal_skills` | `(owner_sub, slug)` |
| Personal revisions | D1 `personal_revisions` + R2 `personal/{ownerSub}/{personalSkillId}/{rev}.tgz` | `(personal_skill_id, rev)` |
| Submissions | D1 `skills.submitted_by` (user `sub`) | |
| Legacy prefs | KV `prefs:{sub}`, lazily migrated into `user_skills` | |

**Which store for what**

| Store | Used for |
|-------|----------|
| D1 | Source of truth for metadata: catalog (`skills`, `skill_versions`, `sources`), `user_skills`, personal metadata, review/audit tables, `ingest_jobs`, `seed_items`, the skills.sh budget counter, FTS5 search (`skills_fts`) |
| R2 | Bundles only: `builtin/`, `market/{skillId}/{sha}.tgz` (immutable), `personal/`, `curated/`, `quarantine/` (30-day TTL); second bucket for backups |
| KV | Legacy `prefs:{sub}` and catalog cache only. Never counters or rate limits (eventually consistent, write-limited) |
| Cache API | Market search/detail responses, 5 min |
| Queues + DLQ | Ingest jobs (fetch, validate, scan, publish); failures go to DLQ for admin replay |
| Rate Limiting binding | Per-user abuse limits; soft guard only |
| Worker secrets | `RELAY_SECRET`, HMAC signing secret, `GITHUB_PAT`, `SENTRY_DSN` |

**Flow by case.** Install: upsert `user_skills` (D1) → read bundle (R2) →
signed URL, 10 min, bound to `sub` + sha. Sync: `/v1/me/skills?since=` is a D1
delta query on `(updated_at, rowid)`. Search: FTS5 in D1, response in Cache
API. Chat edit: `*.md` change → new R2 revision, D1 `current_rev++`.
**Known limit:** `user_skills` and `personal_*` grow with users; §11 plans to
shard them to a second D1 (`DB_USERS`). Not built; D1 size limits unchecked.
